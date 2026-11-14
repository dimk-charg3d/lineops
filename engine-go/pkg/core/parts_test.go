package core

import (
	"testing"
)

func TestComputeJointArrival(t *testing.T) {
	cases := []struct {
		name       string
		crewEta    float64
		partEta    float64
		wantReady  float64
		wantBottle BottleneckSource
	}{
		{"Synchronized", 10.0, 10.1, 10.1, BottleneckSynchronized},
		{"CrewIsBottleneck", 15.5, 8.0, 15.5, BottleneckCrew},
		{"PartIsBottleneck", 6.2, 22.0, 22.0, BottleneckPart},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			plan := ComputeJointArrival(c.crewEta, c.partEta)
			if plan.ReadyAtMinutes != c.wantReady {
				t.Errorf("got ready %.1f, want %.1f", plan.ReadyAtMinutes, c.wantReady)
			}
			if plan.Bottleneck != c.wantBottle {
				t.Errorf("got bottleneck %s, want %s", plan.Bottleneck, c.wantBottle)
			}
		})
	}
}
