package engine

import (
	_ "embed"
	"encoding/json"
	"math"
	"strings"
)

// The SVO off-stand classifier needs the runway centre lines, taxiway
// polylines and apron polygons from src/constants/svo/uuee.ts. They are
// generated into a compact JSON asset so the Go engine can label phantoms the
// same way Node does without duplicating thousands of coordinates by hand.

//go:embed data/offstand.json
var offstandJSON []byte

const (
	offstandMX          = 40.0
	offstandMY          = 28.0
	offstandRunwayHalfM = 35.0
	offstandTaxiwayHalf = 30.0
	offstandStandReachM = 35.0
)

type offstandSegment struct {
	Ref    string  `json:"ref"`
	Name   string  `json:"name"`
	Points []Point `json:"points"`
}

type offstandData struct {
	Runways  []offstandSegment `json:"runways"`
	Taxiways []offstandSegment `json:"taxiways"`
	Aprons   [][]Point         `json:"aprons"`
}

var offstandModel = func() offstandData {
	var data offstandData
	_ = json.Unmarshal(offstandJSON, &data)
	return data
}()

func offstandSegmentDist(px, py float64, a, b Point) (dist, heading float64) {
	ax, ay := a.X*offstandMX, a.Y*offstandMY
	bx, by := b.X*offstandMX, b.Y*offstandMY
	dx, dy := bx-ax, by-ay
	l2 := dx*dx + dy*dy
	t := 0.0
	if l2 > 0 {
		t = math.Max(0, math.Min(1, ((px-ax)*dx+(py-ay)*dy)/l2))
	}
	return math.Hypot(px-(ax+t*dx), py-(ay+t*dy)), math.Atan2(dy, dx)
}

func offstandInPolygon(x, y float64, poly []Point) bool {
	inside := false
	for i, j := 0, len(poly)-1; i < len(poly); j, i = i, i+1 {
		a, b := poly[i], poly[j]
		if (a.Y > y) != (b.Y > y) && x < (b.X-a.X)*(y-a.Y)/(b.Y-a.Y)+a.X {
			inside = !inside
		}
	}
	return inside
}

func offstandTaxiwayRef(ref string) string {
	if ref == "" {
		return ""
	}
	if strings.HasPrefix(strings.ToUpper(ref), "TWY") {
		return ref[3:]
	}
	return ref
}

// ClassifySVOPlace is classifySvoPoint() from src/services/offStand.ts:75-98.
func ClassifySVOPlace(x, y float64) OffStandInfo {
	px, py := x*offstandMX, y*offstandMY
	for _, runway := range offstandModel.Runways {
		if len(runway.Points) < 2 {
			continue
		}
		d, heading := offstandSegmentDist(px, py, runway.Points[0], runway.Points[1])
		if d <= offstandRunwayHalfM {
			return OffStandInfo{
				Zone: "RUNWAY", Ref: runway.Name, Label: "ВПП " + runway.Name,
				Heading: heading, Clearance: true,
			}
		}
	}
	onStand := false
	for _, stand := range BuiltinStands("SVO") {
		if math.Hypot(stand.X*offstandMX-px, stand.Y*offstandMY-py) <= offstandStandReachM {
			onStand = true
			break
		}
	}
	bestDist := math.Inf(1)
	bestHeading := 0.0
	bestRef := ""
	for _, taxiway := range offstandModel.Taxiways {
		for i := 1; i < len(taxiway.Points); i++ {
			d, heading := offstandSegmentDist(px, py, taxiway.Points[i-1], taxiway.Points[i])
			if d < bestDist {
				bestDist, bestHeading, bestRef = d, heading, offstandTaxiwayRef(taxiway.Ref)
			}
		}
	}
	if bestDist <= offstandTaxiwayHalf && !onStand {
		label := "Рулёжка"
		if bestRef != "" {
			label = "РД " + bestRef
		}
		return OffStandInfo{
			Zone: "TAXIWAY", Ref: bestRef, Label: label,
			Heading: bestHeading, Clearance: true,
		}
	}
	for _, apron := range offstandModel.Aprons {
		if offstandInPolygon(x, y, apron) {
			return OffStandInfo{Zone: "APRON", Label: "Перрон", Heading: bestHeading, Clearance: false}
		}
	}
	return OffStandInfo{Zone: "FIELD", Label: "Вне покрытий", Heading: bestHeading, Clearance: false}
}

// CustomOffStandPlace is customPlace() from src/services/offStand.ts:101.
func CustomOffStandPlace() OffStandInfo {
	return OffStandInfo{Zone: "APRON", Label: "Вне стоянки", Clearance: false}
}
