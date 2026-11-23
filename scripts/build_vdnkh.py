import json, math, os, zipfile

lat0 = 55.833005
lon0 = 37.628713
kx = round(math.cos(math.radians(lat0)) * 111320, 4)
ky = 110540.0

geodata_dir = '/tmp/aero_geodata'
if not os.path.exists(geodata_dir):
    geodata_dir = '/tmp/vdnh_geodata'

with open(os.path.join(geodata_dir, 'objects.geojson')) as f: objs = json.load(f)
with open(os.path.join(geodata_dir, 'service_zones.geojson')) as f: zones = json.load(f)
with open(os.path.join(geodata_dir, 'roads.geojson')) as f: roads = json.load(f)
with open(os.path.join(geodata_dir, 'airport_boundaries.geojson')) as f: bnd = json.load(f)

RW_A_GEO = (55.832655, 37.627330)
RW_B_GEO = (55.826443, 37.637387)

# Поворот ВПП 14/32 в строгую горизонталь (торец 14 слева, торец 32 справа)
dx_rw = (RW_B_GEO[1] - RW_A_GEO[1]) * kx
dy_rw = (RW_A_GEO[0] - RW_B_GEO[0]) * ky
theta = round(-math.atan2(dy_rw, dx_rw), 6)
cos_t = math.cos(theta)
sin_t = math.sin(theta)

M_PER_PCT_X = 40.0
M_PER_PCT_Y = 28.0

# Центрирование полигона по границам аэродрома
bnd_pts = []
for feat in bnd['features']:
    coords = feat['geometry']['coordinates']
    p_list = []
    def fl(c):
        if isinstance(c[0], (int, float)): p_list.append(c)
        else:
            for s in c: fl(s)
    fl(coords)
    for p in p_list:
        gx = (p[0] - lon0) * kx
        gy = (lat0 - p[1]) * ky
        rx = gx * cos_t - gy * sin_t
        ry = gx * sin_t + gy * cos_t
        bnd_pts.append((rx, ry))

center_rx = round((min(p[0] for p in bnd_pts) + max(p[0] for p in bnd_pts)) / 2, 4)
center_ry = round((min(p[1] for p in bnd_pts) + max(p[1] for p in bnd_pts)) / 2, 4)

def to_map(lat, lon):
    gx = (lon - lon0) * kx
    gy = (lat0 - lat) * ky
    rx = gx * cos_t - gy * sin_t - center_rx
    ry = gx * sin_t + gy * cos_t - center_ry
    return round(50 + rx / M_PER_PCT_X, 4), round(50 + ry / M_PER_PCT_Y, 4)

def to_geo(x, y):
    rx = (x - 50) * M_PER_PCT_X + center_rx
    ry = (y - 50) * M_PER_PCT_Y + center_ry
    gx = rx * cos_t + ry * sin_t
    gy = -rx * sin_t + ry * cos_t
    return round(lat0 - gy / ky, 6), round(lon0 + gx / kx, 6)

def get_ring_coords(geom):
    # Returns outer ring as list of [lon, lat]
    coords = geom['coordinates']
    if geom['type'] == 'MultiPolygon':
        return coords[0][0]
    elif geom['type'] == 'Polygon':
        return coords[0]
    return []

def get_centroid(geom):
    ring = get_ring_coords(geom)
    if ring:
        verts = ring[:-1] if len(ring) > 1 and ring[0] == ring[-1] else ring
        return sum(p[0] for p in verts)/len(verts), sum(p[1] for p in verts)/len(verts)
    coords = geom['coordinates']
    pts = []
    def fl(c):
        if isinstance(c[0], (int, float)): pts.append(c)
        else:
            for s in c: fl(s)
    fl(coords)
    return sum(p[0] for p in pts)/len(pts), sum(p[1] for p in pts)/len(pts)



# 1. Process Objects
obj_defs = []
# Map object id to kind
# 0: Terminal, 1: Hangar, 2: Runway, 3: Parking, 4: Store 1, 5: Store 2
kind_map = {
    0: ('TERMINAL', 'TERM_MAIN', 'Терминал'),
    1: ('HANGAR', 'HANGAR_MAIN', 'Ангар'),
    2: ('RUNWAY', 'RUNWAY_MAIN', 'ВПП 14/32'),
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
a1_lat, a1_lon = to_geo(50.0, 50.0)
elements.append({
    'id': 'GEO_ANCHOR_1',
    'kind': 'GEO_ANCHOR',
    'label': 'Якорь 1 (Центр)',
    'x': 50.0,
    'y': 50.0,
    'lat': a1_lat,
    'lon': a1_lon
})
a2_lat, a2_lon = to_geo(60.0, 60.0)
elements.append({
    'id': 'GEO_ANCHOR_2',
    'kind': 'GEO_ANCHOR',
    'label': 'Якорь 2',
    'x': 60.0,
    'y': 60.0,
    'lat': a2_lat,
    'lon': a2_lon
})

# 2. Process Service Zones & Stands (Stands 1..10)
# Координаты стоянки точно выровнены по оси заруливания (lead-in line)
zone_lead_fids = {
    1: [28], 2: [27], 3: [26], 4: [29], 5: [62],
    6: [59], 7: [67, 196], 8: [128], 9: [149], 10: [148]
}
roads_by_fid = {r['properties']['fid']: r for r in roads['features']}
decor_stands = {}
service_zones_data = []

# Sort zones by id
sorted_zones = sorted(zones['features'], key=lambda f: f['properties']['id'])
for feat in sorted_zones:
    zid = feat['properties']['id']
    stand_id = f'MS-{zid:02d}'
    ring = get_ring_coords(feat['geometry'])
    map_ring = [{'x': to_map(pt[1], pt[0])[0], 'y': to_map(pt[1], pt[0])[1]} for pt in ring]
    geo_ring = [{'lat': round(pt[1], 6), 'lon': round(pt[0], 6)} for pt in ring]
    
    # Линия заруливания
    fids = zone_lead_fids.get(zid, [])
    raw_coords = []
    for fid in fids:
        c = roads_by_fid[fid]['geometry']['coordinates']
        if not raw_coords:
            raw_coords.extend(c)
        else:
            if math.hypot(c[0][0] - raw_coords[-1][0], c[0][1] - raw_coords[-1][1]) < 1e-5:
                raw_coords.extend(c[1:])
            else:
                raw_coords.extend(c)
    map_lead = [{'x': to_map(pt[1], pt[0])[0], 'y': to_map(pt[1], pt[0])[1]} for pt in raw_coords]
    log_lead = [{'x': p['x'] * 10, 'y': p['y'] * 7} for p in map_lead]
    p_last = log_lead[-1]
    k = len(log_lead) - 2
    while k > 0:
        if math.hypot(log_lead[k]['x'] - p_last['x'], log_lead[k]['y'] - p_last['y']) >= 3.0:
            break
        k -= 1
    heading = round(math.atan2(p_last['y'] - log_lead[k]['y'], p_last['x'] - log_lead[k]['x']), 4)

    # Точная точка парковки (носовой обтекатель касается стоп-линии lead[-1])
    # A320 length = 37.57m. В лог. пикселях: 37.57 * 0.25 = 9.3925 px.
    half_l_px = 37.57 * 0.25 * 0.5
    park_lx = p_last['x'] - math.cos(heading) * half_l_px
    park_ly = p_last['y'] - math.sin(heading) * half_l_px
    park_mx = round(park_lx / 10.0, 4)
    park_my = round(park_ly / 7.0, 4)
    park_lat, park_lon = to_geo(park_mx, park_my)

    stand_elem = {
        'id': stand_id,
        'kind': 'STAND',
        'label': f'МС-{zid:02d}',
        'x': park_mx,
        'y': park_my,
        'lat': park_lat,
        'lon': park_lon,
        'aircraftType': 'Airbus A320-200',
        'complex': 'NORTH' if park_my < 50 else 'SOUTH',
        'points': map_ring
    }
    elements.append(stand_elem)

    decor_stands[stand_id] = {
        'x': park_mx,
        'y': park_my,
        'heading': heading,
        'wide': False,
        'lead': map_lead
    }
    
    service_zones_data.append({
        'id': zid,
        'code': stand_id,
        'label': f'МС-{zid:02d}',
        'lat': park_lat,
        'lon': park_lon,
        'x': park_mx,
        'y': park_my,
        'geoPolygon': geo_ring,
        'mapPolygon': map_ring
    })

# 3. Process Roads
connections = []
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

# 4. Process Aprons (Service Zones + Object outlines from WGS84)
obj_aprons = []
for feat in objs['features']:
    if feat['properties']['id'] != 2:  # не полоса (терминал, ангар, автопарк, склады)
        ring = get_ring_coords(feat['geometry'])
        obj_aprons.append([{'x': to_map(pt[1], pt[0])[0], 'y': to_map(pt[1], pt[0])[1]} for pt in ring])

aprons = obj_aprons + [sz['mapPolygon'] for sz in service_zones_data]

# 5. Generate Decor

decor = {
    'name': 'ВДНХ (Аэропорт)',
    'aprons': aprons,
    'taxiways': taxiways,
    'context': [context_bnd],
    'stands': decor_stands,
    'runways': {
        'RUNWAY_MAIN': {
            'a': {'x': to_map(RW_A_GEO[0], RW_A_GEO[1])[0], 'y': to_map(RW_A_GEO[0], RW_A_GEO[1])[1]},
            'b': {'x': to_map(RW_B_GEO[0], RW_B_GEO[1])[0], 'y': to_map(RW_B_GEO[0], RW_B_GEO[1])[1]},
            'width': 60
        }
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
  theta: {theta},
  centerRx: {center_rx},
  centerRy: {center_ry},
  mPerPctX: {M_PER_PCT_X},
  mPerPctY: {M_PER_PCT_Y},
  latLonToMap(lat: number, lon: number): {{ x: number; y: number }} {{
    const gx = (lon - {lon0}) * {kx};
    const gy = ({lat0} - lat) * {ky};
    const rx = gx * Math.cos({theta}) - gy * Math.sin({theta}) - ({center_rx});
    const ry = gx * Math.sin({theta}) + gy * Math.cos({theta}) - ({center_ry});
    return {{ x: 50 + rx / {M_PER_PCT_X}, y: 50 + ry / {M_PER_PCT_Y} }};
  }},
  mapToLatLon(x: number, y: number): {{ lat: number; lon: number }} {{
    const rx = (x - 50) * {M_PER_PCT_X} + ({center_rx});
    const ry = (y - 50) * {M_PER_PCT_Y} + ({center_ry});
    const cosT = Math.cos({-theta});
    const sinT = Math.sin({-theta});
    const gx = rx * cosT - ry * sinT;
    const gy = rx * sinT + ry * cosT;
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

/** Расстояние от точки (px, py) в единицах карты до отрезка (ax, ay)-(bx, by) в метрах */
export function distanceToSegmentM(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {{
  const scaleX = VDNKH_GEO.mPerPctX;
  const scaleY = VDNKH_GEO.mPerPctY;
  const dx = (bx - ax) * scaleX;
  const dy = (by - ay) * scaleY;
  const segLen2 = dx * dx + dy * dy;
  if (segLen2 < 1e-6) {{
    return Math.hypot((px - ax) * scaleX, (py - ay) * scaleY);
  }}
  const dot = ((px - ax) * scaleX) * dx + ((py - ay) * scaleY) * dy;
  const t = Math.max(0, Math.min(1, dot / segLen2));
  const projX = (ax * scaleX) + t * dx;
  const projY = (ay * scaleY) + t * dy;
  return Math.hypot((px * scaleX) - projX, (py * scaleY) - projY);
}}

/** Расстояние в метрах от точки карты до границы полигона */
export function distanceToMapPolygonM(pt: {{ x: number; y: number }}, poly: {{ x: number; y: number }}[]): number {{
  if (!poly || poly.length === 0) return Infinity;
  let minDist = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {{
    const d = distanceToSegmentM(pt.x, pt.y, poly[j].x, poly[j].y, poly[i].x, poly[i].y);
    if (d < minDist) minDist = d;
  }}
  return minDist;
}}

/**
 * Проверка нахождения точки внутри зоны стоянки полигона ВДНХ.
 * Включает точный ray-casting полигона и адаптивный буфер погрешности GPS (toleranceM, по умолчанию 8 м).
 */
export function isPointInVdnkhZone(
  standId: string,
  pt: {{ x: number; y: number }} | {{ lat: number; lon: number }},
  toleranceM = 8.0
): boolean {{
  const zone = VDNKH_SERVICE_ZONES.find(z => z.code === standId || z.label === standId || standId.includes(z.code));
  if (!zone) return false;

  if ('lat' in pt && 'lon' in pt) {{
    if (pointInPolygon(pt, zone.geoPolygon)) return true;
    const mapPt = VDNKH_GEO.latLonToMap(pt.lat, pt.lon);
    if (!mapPt) return false;
    return distanceToMapPolygonM(mapPt, zone.mapPolygon) <= toleranceM;
  }}

  if (pointInMapPolygon(pt, zone.mapPolygon)) return true;
  return distanceToMapPolygonM(pt, zone.mapPolygon) <= toleranceM;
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

script_dir = os.path.dirname(os.path.abspath(__file__))
target_ts = os.path.join(script_dir, '../src/constants/vdnkh.ts')
with open(target_ts, 'w') as f:
    f.write(out_ts)

print(f'Successfully generated {target_ts} with {len(elements)} elements, {len(connections)} connections, {len(aprons)} aprons, {len(decor_stands)} stands.')
