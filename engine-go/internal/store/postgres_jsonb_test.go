package store

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
)

func TestPGJSONParamAndValue(t *testing.T) {
	sealed := "enc1:AAAA"
	quoted := `"enc1:AAAA"`

	cases := []struct {
		name string
		in   string
		want string
	}{
		{"plain object stays JSON", `{"a":1}`, `{"a":1}`},
		{"plain JSON string stays quoted", `"hello"`, `"hello"`},
		{"bare sealed passes through", sealed, sealed},
		{"quoted sealed unwraps", quoted, sealed},
		{"empty stays empty", "", ""},
	}
	for _, tc := range cases {
		if got := pgJSONValue(tc.in); got != tc.want {
			t.Errorf("pgJSONValue(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
	if got := pgJSONParam(`{"a":1}`); got != `{"a":1}` {
		t.Errorf("pgJSONParam(object) = %q, want unchanged", got)
	}
	if got := pgJSONParam(sealed); !json.Valid([]byte(got)) {
		t.Errorf("pgJSONParam(sealed) = %q, want valid JSON", got)
	} else if got != quoted {
		t.Errorf("pgJSONParam(sealed) = %q, want %q", got, quoted)
	}
}

// TestPostgresSealJSONWrapsForJSONB is the write half of JSONB parity: the
// value stored in events.data/commands.payload/... must be valid JSON for
// PostgreSQL, and openJSON must return the original object.
func TestPostgresSealJSONWrapsForJSONB(t *testing.T) {
	key := []byte("0123456789abcdef0123456789abcdef")
	s := &postgresStore{key: key}
	raw := json.RawMessage(`{"taskId":"T1","elapsedSec":10}`)

	stored, err := s.sealJSON(raw, AADEventsData)
	if err != nil {
		t.Fatalf("sealJSON: %v", err)
	}
	if !json.Valid([]byte(stored)) {
		t.Fatalf("sealJSON produced invalid JSON for a JSONB column: %q", stored)
	}
	var text string
	if err := json.Unmarshal([]byte(stored), &text); err != nil {
		t.Fatalf("stored value is not a JSON string: %q", stored)
	}
	if !strings.HasPrefix(text, sealedValuePrefix) {
		t.Fatalf("stored string %q does not carry the seal prefix", text)
	}

	got, err := s.openJSON(stored, AADEventsData)
	if err != nil {
		t.Fatalf("openJSON(wrapped): %v", err)
	}
	if string(got) != string(raw) {
		t.Fatalf("openJSON(wrapped) = %s, want %s", got, raw)
	}
}

// TestPostgresOpenJSONAcceptsBareSealed covers rows written by the previous Go
// schema (bare enc1: string in a TEXT column).
func TestPostgresOpenJSONAcceptsBareSealed(t *testing.T) {
	key := []byte("0123456789abcdef0123456789abcdef")
	sealed, err := auth.Seal([]byte(`{"a":1}`), AADEventsData, key)
	if err != nil {
		t.Fatalf("auth.Seal: %v", err)
	}
	s := &postgresStore{key: key}
	got, err := s.openJSON(sealed, AADEventsData)
	if err != nil {
		t.Fatalf("openJSON(bare): %v", err)
	}
	if string(got) != `{"a":1}` {
		t.Fatalf("openJSON(bare) = %s, want {\"a\":1}", got)
	}
}
