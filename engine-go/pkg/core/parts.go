package core

import "math"

// PartsStore склад ЗИП на территории аэродрома
type PartsStore struct {
	ID    string  `json:"id"`
	Label string  `json:"label"`
	X     float64 `json:"x"`
	Y     float64 `json:"y"`
}

// SVOСтандартные склады ЗИП Шереметьево
var SVOPartsStores = []PartsStore{
	{ID: "AK_NW", Label: "Склад ЗИП АК-Северо-Запад", X: 35.2, Y: 42.1},
	{ID: "AK_NE", Label: "Склад ЗИП АК-Северо-Восток", X: 68.4, Y: 38.6},
}

// PartStatus фаза доставки или заказа компонента
type PartStatus string

const (
	PartStatusInStock   PartStatus = "IN_STOCK"
	PartStatusQueued    PartStatus = "QUEUED"
	PartStatusInTransit PartStatus = "IN_TRANSIT"
	PartStatusDelivered PartStatus = "DELIVERED"
	PartStatusOrder     PartStatus = "ORDER"
)

// DeliveryMethod способ доставки детали к борту
type DeliveryMethod string

const (
	DeliveryViaStore DeliveryMethod = "VIA_STORE" // инженер заходит на склад по пути к борту
	DeliveryCourier  DeliveryMethod = "COURIER"   // шаттл/курьер везет деталь независимо
)

// PartDeliveryPlan план подвоза запчасти
type PartDeliveryPlan struct {
	PartName   string         `json:"partName"`
	StoreID    string         `json:"storeId"`
	Method     DeliveryMethod `json:"method"`
	Status     PartStatus     `json:"status"`
	EtaMinutes float64        `json:"etaMinutes"`
	ShuttleID  string         `json:"shuttleId,omitempty"`
}

// BottleneckSource определяющий фактор задержки готовности к работе
type BottleneckSource string

const (
	BottleneckCrew         BottleneckSource = "CREW"
	BottleneckPart         BottleneckSource = "PART"
	BottleneckSynchronized BottleneckSource = "SYNCHRONIZED"
)

// JointArrivalPlan скоординированный план готовности персонала и детали
type JointArrivalPlan struct {
	CrewEtaMinutes float64          `json:"crewEtaMinutes"`
	PartEtaMinutes float64          `json:"partEtaMinutes"`
	ReadyAtMinutes float64          `json:"readyAtMinutes"`
	Bottleneck     BottleneckSource `json:"bottleneck"`
	WaitMinutes    float64          `json:"waitMinutes"` // сколько времени первый прибывший ждет второго
}

// ComputeJointArrival вычисляет скоординированное время начала работ
// и выявляет узкое горлышко (люди или деталь)
func ComputeJointArrival(crewEta, partEta float64) JointArrivalPlan {
	ready := math.Max(crewEta, partEta)
	diff := math.Abs(crewEta - partEta)

	var bottleneck BottleneckSource
	switch {
	case diff < 0.2:
		bottleneck = BottleneckSynchronized
	case crewEta > partEta:
		bottleneck = BottleneckCrew
	default:
		bottleneck = BottleneckPart
	}

	return JointArrivalPlan{
		CrewEtaMinutes: crewEta,
		PartEtaMinutes: partEta,
		ReadyAtMinutes: ready,
		Bottleneck:     bottleneck,
		WaitMinutes:    diff,
	}
}
