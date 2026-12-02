package main

import "testing"

func TestProductionMode(t *testing.T) {
	t.Setenv("LINEOPS_PROD", "")
	t.Setenv("NODE_ENV", "")
	if productionMode() {
		t.Fatal("productionMode = true, want false with no env")
	}

	t.Setenv("LINEOPS_PROD", "1")
	if !productionMode() {
		t.Fatal("productionMode = false, want true with LINEOPS_PROD=1")
	}

	// Older deployments and local scripts still set NODE_ENV=production.
	t.Setenv("LINEOPS_PROD", "")
	t.Setenv("NODE_ENV", "production")
	if !productionMode() {
		t.Fatal("productionMode = false, want true with NODE_ENV=production")
	}
}
