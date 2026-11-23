import json, math, os

lat0 = 55.833005
lon0 = 37.628713
kx = math.cos(math.radians(lat0)) * 111320
ky = 110540
M_PER_PCT_X = 40
M_PER_PCT_Y = 28

def to_map(lat, lon):
    gx = (lon - lon0) * kx
    gy = (lat0 - lat) * ky
    return round(50 + gx / M_PER_PCT_X, 4), round(50 + gy / M_PER_PCT_Y, 4)

def to_geo(x, y):
    gx = (x - 50) * M_PER_PCT_X
    gy = (y - 50) * M_PER_PCT_Y
    return round(lat0 - gy / ky, 6), round(lon0 + gx / kx, 6)

def get_centroid(geom):
    coords = geom['coordinates']
    pts = []
    def fl(c):
        if isinstance(c[0], (int, float)): pts.append(c)
        else:
            for s in c: fl(s)
    fl(coords)
    return sum(p[0] for p in pts)/len(pts), sum(p[1] for p in pts)/len(pts)

def get_ring_coords(geom):
    # Returns outer ring as list of [lon, lat]
    coords = geom['coordinates']
    if geom['type'] == 'MultiPolygon':
        return coords[0][0]
    elif geom['type'] == 'Polygon':
        return coords[0]
    return []

with open('/tmp/aero_geodata/objects.geojson') as f: objs = json.load(f)
with open('/tmp/aero_geodata/service_zones.geojson') as f: zones = json.load(f)
with open('/tmp/aero_geodata/roads.geojson') as f: roads = json.load(f)
with open('/tmp/aero_geodata/airport_boundaries.geojson') as f: bnd = json.load(f)

# 1. Process Objects
obj_defs = []
# Map object id to kind
# 0: Terminal, 1: Hangar, 2: Runway, 3: Parking, 4: Store 1, 5: Store 2
kind_map = {
    0: ('TERMINAL', 'TERM_MAIN', 'Терминал'),
    1: ('HANGAR', 'HANGAR_MAIN', 'Ангар'),
    2: ('RUNWAY', 'RUNWAY_MAIN', 'Взлётно-посадочная полоса'),
    3: ('PARKING', 'PARK_APRON', 'Стоянка спецтехники'),
    4: ('STORE', 'STORE_1', 'Склад №1'),
    5: ('STORE', 'STORE_2', 'Склад №2'),
}

elements = []

for feat in objs['features']:
    p = feat['properties']
    oid = p['id']
    name = p['name']
    kind, elem_id, label = kind_map.get(oid, ('TERMINAL', f'OBJ_{oid}', name))
    lon, lat = get_centroid(feat['geometry'])
    mx, my = to_map(lat, lon)
    ring = get_ring_coords(feat['geometry'])
    pts = [{'x': to_map(pt[1], pt[0])[0], 'y': to_map(pt[1], pt[0])[1]} for pt in ring]
    
    elem = {
        'id': elem_id,
        'kind': kind,
        'label': label,
        'x': mx,
        'y': my,
        'lat': round(lat, 6),
        'lon': round(lon, 6),
        'points': pts,
        'complex': 'NORTH' if my < 50 else 'SOUTH'
    }
    if kind == 'STORE':
        elem['shuttles'] = 1
    if kind == 'PARKING':
        elem['code'] = 'АВТОПАРК'
    if kind == 'HANGAR':
        elem['code'] = 'АК'
    if kind == 'TERMINAL':
        elem['code'] = 'ТЕРМ'
    elements.append(elem)

# Add Duty Station at Terminal
term = next(e for e in elements if e['id'] == 'TERM_MAIN')
elements.append({
    'id': 'DUTY_MAIN',
    'kind': 'DUTY_STATION',
    'label': 'Пункт дежурной смены ОТО',
    'code': 'ПТО',
    'x': term['x'],
    'y': term['y'],
    'lat': term['lat'],
    'lon': term['lon'],
    'complex': 'NORTH'
})

# Add Geo Anchors for customGeoOf
elements.append({
    'id': 'GEO_ANCHOR_1',
    'kind': 'GEO_ANCHOR',
    'label': 'Якорь 1 (Центр)',
    'x': 50.0,
    'y': 50.0,
    'lat': lat0,
    'lon': lon0
})
a2_lat = lat0 + 0.005
a2_lon = lon0 + 0.005
a2_x, a2_y = to_map(a2_lat, a2_lon)
elements.append({
    'id': 'GEO_ANCHOR_2',
    'kind': 'GEO_ANCHOR',
    'label': 'Якорь 2',
    'x': a2_x,
    'y': a2_y,
    'lat': round(a2_lat, 6),
    'lon': round(a2_lon, 6)
})

# 2. Process Service Zones (Stands 1..10)
stands = []
service_zones_data = []

# Sort zones by id
sorted_zones = sorted(zones['features'], key=lambda f: f['properties']['id'])
for feat in sorted_zones:
    zid = feat['properties']['id']
    lon, lat = get_centroid(feat['geometry'])
    mx, my = to_map(lat, lon)
    ring = get_ring_coords(feat['geometry'])
    map_ring = [{'x': to_map(pt[1], pt[0])[0], 'y': to_map(pt[1], pt[0])[1]} for pt in ring]
    geo_ring = [{'lat': round(pt[1], 6), 'lon': round(pt[0], 6)} for pt in ring]
    
    stand_id = f'MS-{zid:02d}'
    stand_elem = {
        'id': stand_id,
        'kind': 'STAND',
        'label': f'МС-{zid:02d}',
        'x': mx,
        'y': my,
        'lat': round(lat, 6),
        'lon': round(lon, 6),
        'aircraftType': 'Airbus A320-200',
        'complex': 'NORTH' if my < 50 else 'SOUTH',
        'points': map_ring
    }
    elements.append(stand_elem)
    
    service_zones_data.append({
        'id': zid,
        'code': stand_id,
        'label': f'МС-{zid:02d}',
        'lat': round(lat, 6),
        'lon': round(lon, 6),
        'x': mx,
        'y': my,
        'geoPolygon': geo_ring,
        'mapPolygon': map_ring
    })

# 3. Process Roads
connections = []
aprons = []
taxiways = []

# Boundary context
bnd_ring = get_ring_coords(bnd['features'][0]['geometry'])
context_bnd = [{'x': to_map(pt[1], pt[0])[0], 'y': to_map(pt[1], pt[0])[1]} for pt in bnd_ring]

for feat in roads['features']:
    p = feat['properties']
    fid = p['fid']
    rtype = p['type']
    spd = float(p.get('spd_kmh', 20.0))
    comm = p.get('commentary', '')
    coords = feat['geometry']['coordinates']
    pts = [{'x': to_map(pt[1], pt[0])[0], 'y': to_map(pt[1], pt[0])[1]} for pt in coords]
    
    # Kind in LineOps:
    if rtype == 'pedestrian':
        ckind = 'ROAD'
    elif rtype == 'service':
        ckind = 'SERVICE'
    elif rtype == 'taxi':
        ckind = 'TAXIWAY'
        taxiways.append(pts)
    elif rtype == 'runway':
        ckind = 'TAXIWAY'
    else:
        ckind = 'SERVICE'
        
    conn = {
        'id': f'road_{fid}',
        'kind': ckind,
        'points': pts,
        'spdKmh': spd,
        'roadType': rtype,
        'commentary': comm
    }
    connections.append(conn)

# Aprons = service zone polygons
for sz in service_zones_data:
    aprons.append(sz['mapPolygon'])

# Generate Decor
decor = {
    'name': 'ВДНХ (Аэропорт)',
    'aprons': aprons,
    'taxiways': taxiways,
    'context': [context_bnd],
    'stands': {
        sz['code']: {
            'x': sz['x'],
            'y': sz['y'],
            'heading': 0.0,
            'wide': False,
            'lead': [{'x': sz['x'], 'y': sz['y']}]
        } for sz in service_zones_data
    }
}

# Runway element for decor
rw_elem = next(e for e in elements if e['id'] == 'RUNWAY_MAIN')
decor['runways'] = {
    'RUNWAY_MAIN': {
        'a': rw_elem['points'][0] if len(rw_elem['points']) > 0 else {'x': rw_elem['x']-10, 'y': rw_elem['y']},
        'b': rw_elem['points'][2] if len(rw_elem['points']) > 2 else {'x': rw_elem['x']+10, 'y': rw_elem['y']},
        'width': 45
    }
}

out_ts = f"""/**
 * ============================================================================
 * ПОЛИГОН ВДНХ (ИТ-2026 ФИНАЛ: АЭРОПОРТ НА ТЕРРИТОРИИ ВДНХ)
 * ----------------------------------------------------------------------------
 * Полная геометрия, объекты, зоны обслуживания, дорожная сеть со скоростями
 * и проекция координат WGS-84 для испытаний LineOps.
 * Сгенерировано из официального набора it2026_aero_geodata.zip.
 * ============================================================================
 */
import type {{ AirportElement, AirportConnection, Stand, Facility }} from '../types';
import type {{ AirfieldDecor }} from '../services/airportBuilder';

export const VDNKH_NAME = 'ВДНХ (Аэропорт)';

export const VDNKH_GEO = {{
  lat0: {lat0},
  lon0: {lon0},
  kx: {kx},
  ky: {ky},
  mPerPctX: {M_PER_PCT_X},
  mPerPctY: {M_PER_PCT_Y},
  latLonToMap(lat: number, lon: number): {{ x: number; y: number }} {{
    const gx = (lon - {lon0}) * {kx};
    const gy = ({lat0} - lat) * {ky};
    return {{ x: 50 + gx / {M_PER_PCT_X}, y: 50 + gy / {M_PER_PCT_Y} }};
  }},
  mapToLatLon(x: number, y: number): {{ lat: number; lon: number }} {{
    const gx = (x - 50) * {M_PER_PCT_X};
    const gy = (y - 50) * {M_PER_PCT_Y};
    return {{ lat: {lat0} - gy / {ky}, lon: {lon0} + gx / {kx} }};
  }}
}};

export interface VdnkhServiceZone {{
  id: number;
  code: string;
  label: string;
  lat: number;
  lon: number;
  x: number;
  y: number;
  geoPolygon: Array<{{ lat: number; lon: number }}>;
  mapPolygon: Array<{{ x: number; y: number }}>;
}}

export const VDNKH_SERVICE_ZONES: VdnkhServiceZone[] = {json.dumps(service_zones_data, ensure_ascii=False, indent=2)};

export function findVdnkhZoneContaining(lat: number, lon: number): VdnkhServiceZone | null {{
  for (const z of VDNKH_SERVICE_ZONES) {{
    if (pointInPolygon({{ lat, lon }}, z.geoPolygon)) return z;
  }}
  // Также проверяем радиус 25м до центра стоянки
  for (const z of VDNKH_SERVICE_ZONES) {{
    const d = Math.hypot((lon - z.lon) * VDNKH_GEO.kx, (lat - z.lat) * VDNKH_GEO.ky);
    if (d <= 25) return z;
  }}
  return null;
}}

export function pointInPolygon(pt: {{ lat: number; lon: number }}, poly: {{ lat: number; lon: number }}[]): boolean {{
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {{
    const xi = poly[i].lon, yi = poly[i].lat;
    const xj = poly[j].lon, yj = poly[j].lat;
    const intersect = ((yi > pt.lat) !== (yj > pt.lat)) &&
      (pt.lon < ((xj - xi) * (pt.lat - yi)) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }}
  return inside;
}}

export function pointInMapPolygon(pt: {{ x: number; y: number }}, poly: {{ x: number; y: number }}[]): boolean {{
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {{
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect = ((yi > pt.y) !== (yj > pt.y)) &&
      (pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }}
  return inside;
}}

export const VDNKH_ELEMENTS: AirportElement[] = {json.dumps(elements, ensure_ascii=False, indent=2)};

export const VDNKH_CONNECTIONS: AirportConnection[] = {json.dumps(connections, ensure_ascii=False, indent=2)};

export const VDNKH_DECOR: AirfieldDecor = {json.dumps(decor, ensure_ascii=False, indent=2)};

export const VDNKH_STANDS: Stand[] = VDNKH_SERVICE_ZONES.map(z => ({{
  id: z.code,
  label: z.label,
  complex: z.y < 50 ? 'NORTH' : 'SOUTH',
  x: z.x,
  y: z.y,
  aircraftType: 'Airbus A320-200',
  airline: 'Аэрофлот (ВДНХ)',
  status: 'IDLE'
}}));

export const VDNKH_FACILITIES: Facility[] = [
  {{ id: 'DUTY_MAIN', name: 'Пункт дежурной смены ОТО', code: 'ПТО', complex: 'NORTH', x: {term['x']}, y: {term['y']}, type: 'DUTY_STATION' }},
  {{ id: 'PARK_APRON', name: 'Стоянка спецтехники', code: 'АВТОПАРК', complex: 'NORTH', x: {next(e['x'] for e in elements if e['id'] == 'PARK_APRON')}, y: {next(e['y'] for e in elements if e['id'] == 'PARK_APRON')}, type: 'PARKING' }},
  {{ id: 'HANGAR_MAIN', name: 'Ангар', code: 'АК', complex: 'SOUTH', x: {next(e['x'] for e in elements if e['id'] == 'HANGAR_MAIN')}, y: {next(e['y'] for e in elements if e['id'] == 'HANGAR_MAIN')}, type: 'HANGAR_BASE' }}
];

export const VDNKH_PARTS_STORES = [
  {{ id: 'STORE_1', label: 'Склад №1', x: {next(e['x'] for e in elements if e['id'] == 'STORE_1')}, y: {next(e['y'] for e in elements if e['id'] == 'STORE_1')}, capacity: 50, shuttles: 1 }},
  {{ id: 'STORE_2', label: 'Склад №2', x: {next(e['x'] for e in elements if e['id'] == 'STORE_2')}, y: {next(e['y'] for e in elements if e['id'] == 'STORE_2')}, capacity: 50, shuttles: 1 }}
];
"""

with open('src/constants/vdnkh.ts', 'w') as f:
    f.write(out_ts)

print(f'Successfully generated src/constants/vdnkh.ts with {len(elements)} elements and {len(connections)} connections.')
