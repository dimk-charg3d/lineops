package hub

import (
	"math"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

// hubGeoToMap mirrors ShiftEngine.geoToMap (src/engine/ShiftEngine.ts:559):
// SVO uses the fixed projection from src/constants/svo/geo.ts; CUSTOM uses two
// GEO_ANCHOR elements. Like Node it returns ok=false outside 0..100.
func hubGeoToMap(st engine.State, lat, lon float64) (float64, float64, bool) {
	var x, y float64
	if st.AirfieldMode == "CUSTOM" {
		geo := hubCustomGeoOf(st)
		if geo == nil {
			return 0, 0, false
		}
		x, y = geo.toMap(lat, lon)
	} else {
		x, y = hubSVOGeoToMap(lat, lon)
	}
	if x < 0 || x > 100 || y < 0 || y > 100 {
		return 0, 0, false
	}
	return x, y, true
}

type hubCustomGeo struct {
	lat0, lon0 float64
	kx         float64
	gaX, gaY   float64
	maX, maY   float64
	kre, kim   float64
	k2         float64
}

func hubCustomGeoOf(st engine.State) *hubCustomGeo {
	const minAnchorM = 50.0
	const ky = 110540.0
	anchors := make([]engine.AirportElement, 0, 2)
	for _, el := range st.CustomElements {
		if el.Kind == "GEO_ANCHOR" && el.Lat != nil && el.Lon != nil {
			anchors = append(anchors, el)
		}
	}
	if len(anchors) < 2 {
		return nil
	}
	a, b := anchors[0], anchors[1]
	lat0, lon0 := *a.Lat, *a.Lon
	kx := math.Cos(lat0*math.Pi/180) * 111320
	geo := func(lat, lon float64) (float64, float64) {
		return (lon - lon0) * kx, (lat0 - lat) * ky
	}
	gaX, gaY := geo(*a.Lat, *a.Lon)
	gbX, gbY := geo(*b.Lat, *b.Lon)
	maX, maY := a.X*40, a.Y*28
	mbX, mbY := b.X*40, b.Y*28
	dgX, dgY := gbX-gaX, gbY-gaY
	dmX, dmY := mbX-maX, mbY-maY
	len2 := dgX*dgX + dgY*dgY
	if math.Sqrt(len2) < minAnchorM || math.Hypot(dmX, dmY) < minAnchorM {
		return nil
	}
	kre := (dmX*dgX + dmY*dgY) / len2
	kim := (dmY*dgX - dmX*dgY) / len2
	return &hubCustomGeo{
		lat0: lat0, lon0: lon0, kx: kx,
		gaX: gaX, gaY: gaY, maX: maX, maY: maY,
		kre: kre, kim: kim, k2: kre*kre + kim*kim,
	}
}

func (g *hubCustomGeo) toMap(lat, lon float64) (float64, float64) {
	gx := (lon - g.lon0) * g.kx
	gy := (g.lat0 - lat) * 110540
	dx, dy := gx-g.gaX, gy-g.gaY
	return (g.maX + g.kre*dx - g.kim*dy) / 40, (g.maY + g.kim*dx + g.kre*dy) / 28
}

func hubSVOGeoToMap(lat, lon float64) (float64, float64) {
	const (
		lat0 = 55.969
		lon0 = 37.415
		k0   = 0.9709077822247146
		k1   = 0.2608451492240822
		c0   = 6191.64639750391
		c1   = -2678.1555098551266
		cx   = 6445.0
		cy   = -3065.0
	)
	gx := (lon - lon0) * math.Cos(lat0*math.Pi/180) * 111320
	gy := (lat0 - lat) * 110540
	mx := k0*gx - k1*gy + c0
	my := k1*gx + k0*gy + c1
	return 50 + (mx-cx)/40, 50 + (my-cy)/28
}
