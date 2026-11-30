package auth

import (
	"bytes"
	"encoding/base64"
	"encoding/hex"
	"strings"
	"testing"
	"time"
)

// Vectors below were produced by the tracked Node implementation in
// server/auth.mjs and server/seal.mjs (Node v26.8.1). The exact generation
// script and its output are recorded in .superpowers/sdd/.../task-4-report.md.
const (
	nodeSecret = "lineops-vector-secret"
	nodeKeyHex = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" // LINEOPS_DATA_KEY in server/seal.test.mjs

	// hashPassword('pw-c', Buffer.from('000102...0f', 'hex')) — auth.mjs:9-12.
	nodePasswordASCII = "scrypt$000102030405060708090a0b0c0d0e0f$94db439dedfc7f76574c7c42be364a2b4d02b35d393e5db179686c013e89cb29"
	// hashPassword('секрет', same salt) — UTF-8 password encoding.
	nodePasswordUnicode = "scrypt$000102030405060708090a0b0c0d0e0f$b9be0421aace8208b47ef8c313e2ed1f57d0a399f504a1267a02fb9d25561341"

	// signToken(claims, nodeSecret, 3600, 1_800_000_000_000) — auth.mjs:37-42.
	nodeJWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiU0hJRlRfTEVBRCIsImxvZ2luIjoiY2hpZWYiLCJyb29tIjoiSzdRMiIsInNpZCI6IjAxMjM0NTY3ODlhYmNkZWYiLCJzdWIiOiJjaGllZiIsImp0aSI6ImFhYmJjY2RkZWVmZjAwMTEiLCJ3b3JrZXJJZCI6IiIsImRldiI6IkExQjIiLCJkZXZOYW1lIjoiQ2hyb21lIMK3IExpbnV4IiwiZGV2aWNlSWQiOiIwMTIzNDU2Nzg5YWJjZGVmMDEyMzQ1NjciLCJpYXQiOjE4MDAwMDAwMDAsImV4cCI6MTgwMDAwMzYwMH0.VcfMpD6DGICy-1ETKqKxOXz6krHtfQXWj30yipBmifQ"
	// Same payload signed without the header — auth.mjs:61-66 legacy form.
	nodeJWTlegacy = "eyJyb2xlIjoiU0hJRlRfTEVBRCIsImxvZ2luIjoiY2hpZWYiLCJyb29tIjoiSzdRMiIsInNpZCI6IjAxMjM0NTY3ODlhYmNkZWYiLCJzdWIiOiJjaGllZiIsImp0aSI6ImFhYmJjY2RkZWVmZjAwMTEiLCJ3b3JrZXJJZCI6IiIsImRldiI6IkExQjIiLCJkZXZOYW1lIjoiQ2hyb21lIMK3IExpbnV4IiwiZGV2aWNlSWQiOiIwMTIzNDU2Nzg5YWJjZGVmMDEyMzQ1NjciLCJpYXQiOjE4MDAwMDAwMDAsImV4cCI6MTgwMDAwMzYwMH0.Ft-nLtWyNwmmfIG4A4w1wZpdcZjAa5vpi_2dzJZqHpg"
	// signToken(..., typ: 'refresh', 3600, 1_800_000_000_000).
	nodeJWTRefresh = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiU0hJRlRfTEVBRCIsImxvZ2luIjoiY2hpZWYiLCJyb29tIjoiSzdRMiIsInNpZCI6IjAxMjM0NTY3ODlhYmNkZWYiLCJzdWIiOiJjaGllZiIsImp0aSI6ImFhYmJjY2RkZWVmZjAwMTEiLCJ3b3JrZXJJZCI6IiIsImRldiI6IkExQjIiLCJkZXZOYW1lIjoiQ2hyb21lIMK3IExpbnV4IiwiZGV2aWNlSWQiOiIwMTIzNDU2Nzg5YWJjZGVmMDEyMzQ1NjciLCJ0eXAiOiJyZWZyZXNoIiwiaWF0IjoxODAwMDAwMDAwLCJleHAiOjE4MDAwMDM2MDB9.oR2tKYnkq9BomojqTQi5EZ6JO0LwDYKrLoOUvlhcwy4"
	// signToken(..., ttl 60, 1_700_000_000_000): exp = 1_700_000_060 < now (Nov 2026).
	nodeJWTExpired = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiRElTUEFUQ0hFUiIsImxvZ2luIjoib2xkIiwicm9vbSI6IlIxIiwic2lkIjoiYWEiLCJzdWIiOiJvbGQiLCJqdGkiOiJleHBpcmVkMDAwMDAwMDEiLCJpYXQiOjE3MDAwMDAwMDAsImV4cCI6MTcwMDAwMDA2MH0.AKIzpprXdwNetNZnQt-TSC4P2SNv2KbJL_RwVKOAs6g"
	// signToken({...dispatcherClaims, typ: 'access'|'other'}, secret, 3600, 1_800_000_000_000).
	nodeJWTExplicitAccess = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiRElTUEFUQ0hFUiIsImxvZ2luIjoiZCIsInJvb20iOiJSMSIsInNpZCI6ImFiY2QiLCJzdWIiOiJkIiwianRpIjoiajEiLCJ0eXAiOiJhY2Nlc3MiLCJpYXQiOjE4MDAwMDAwMDAsImV4cCI6MTgwMDAwMzYwMH0.BSqmolMUHNG2GaKKyHG-94whIqdpqeSBRbpZIR_LPDY"
	nodeJWTUnknownTyp     = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiRElTUEFUQ0hFUiIsImxvZ2luIjoiZCIsInJvb20iOiJSMSIsInNpZCI6ImFiY2QiLCJzdWIiOiJkIiwianRpIjoiajEiLCJ0eXAiOiJvdGhlciIsImlhdCI6MTgwMDAwMDAwMCwiZXhwIjoxODAwMDAzNjAwfQ.zMWAzGk0t-xRDhhaEIa6rEvjgQzNWDuExa49wzu3CMw"
	// HS256-signed token with header alg:none — auth.mjs:55 rejects it.
	nodeJWTAlgNone = "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJyb2xlIjoiRElTUEFUQ0hFUiIsImxvZ2luIjoieCIsInJvb20iOiJSMSIsImlhdCI6MTgwMDAwMDAwMCwiZXhwIjoxODAwMDAzNjAwfQ.YYGtijJmUR4qkB1wj2gL3CWM-POE9O44Yt-AUNfsUNw"
	// HS256-signed token with a header lacking typ — auth.mjs accepts it (alg only is checked).
	nodeJWTNoHeaderTyp = "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiRElTUEFUQ0hFUiIsImxvZ2luIjoieCIsInJvb20iOiJSMSIsImlhdCI6MTgwMDAwMDAwMCwiZXhwIjoxODAwMDAzNjAwfQ.D35Xai-cEMiSFfCo1qPaItMXpXajfWWt_-596SIoizY"

	// AES-256-GCM with fixed 12-byte IV 000102...0b (never used by production code):
	// 'enc1:' + base64url(IV || tag || ciphertext), AAD = field name.
	nodeSealEvents = "enc1:AAECAwQFBgcICQoLmU6ERyd1XzReT3zFn7yDHkpAAEYkPCFbZ_jW1N7sYvetz0N7kGeWRw"              // "Иванов И. И., B1", events.data
	nodeSealMeta   = "enc1:AAECAwQFBgcICQoLEjsrCkBsay7ycJ_umkwAEOH6opuY6dPclRVOL7hopZXIXp93kGWnE0J4otGAR0MlzGo" // `{"role":"SHIFT_LEAD","secret":"s"}`, meta.value

	nodePassphrase = "длинная парольная фраза для базы"
	// scryptSync(nodePassphrase, 'lineops-data-key-v1', 32) — seal.mjs:29.
	nodeDerivedKeyHex = "e9f36dc9ce843184a7c830c3e8fe1acbf68adca5866286372c8687ceb3fa8d87"
	// sealFixed('секрет', 'rooms.summary', derived key).
	nodeSealPassphrase = "enc1:AAECAwQFBgcICQoLUu8jjxoK7GNXv6Eqx15ad6VqCxIvobOPtlWtTQ"
)

func nodeClaims() Claims {
	return Claims{
		Role:     "SHIFT_LEAD",
		Login:    "chief",
		Room:     "K7Q2",
		SID:      "0123456789abcdef",
		Sub:      "chief",
		JTI:      "aabbccddeeff0011",
		Dev:      "A1B2",
		DevName:  "Chrome · Linux",
		DeviceID: "0123456789abcdef01234567",
	}
}

func mustKey(t *testing.T) []byte {
	t.Helper()
	key, err := hex.DecodeString(nodeKeyHex)
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func TestHashPassword_NodeFormat(t *testing.T) {
	got, err := HashPassword("pw-c")
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(got, "$")
	if len(parts) != 3 || parts[0] != "scrypt" {
		t.Fatalf("format: %q", got)
	}
	salt, err := hex.DecodeString(parts[1])
	if err != nil || len(salt) != 16 {
		t.Fatalf("salt: %q (%v)", parts[1], err)
	}
	hash, err := hex.DecodeString(parts[2])
	if err != nil || len(hash) != 32 {
		t.Fatalf("hash: %q (%v)", parts[2], err)
	}
	if !VerifyPassword(got, "pw-c") || VerifyPassword(got, "pw-x") {
		t.Fatal("round-trip failed")
	}
	other, _ := HashPassword("pw-c")
	if other == got {
		t.Fatal("salt is not random")
	}
}

func TestVerifyPassword_NodeVector(t *testing.T) {
	for _, tc := range []struct {
		name, stored, pass string
	}{
		{"ascii", nodePasswordASCII, "pw-c"},
		{"utf8", nodePasswordUnicode, "секрет"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if !VerifyPassword(tc.stored, tc.pass) {
				t.Fatalf("Node vector rejected: %s", tc.stored)
			}
			if VerifyPassword(tc.stored, tc.pass+"!") {
				t.Fatal("wrong password accepted")
			}
		})
	}
}

func TestVerifyPassword_RejectsMalformed(t *testing.T) {
	for _, stored := range []string{
		"", "plain-text", "scrypt$00$zz", "scrypt$$" + strings.Repeat("00", 32),
		"scrypt$" + strings.Repeat("00", 16) + "$",
		"scrypt$" + strings.Repeat("00", 16) + "$" + strings.Repeat("zz", 32),
		"scrypt$" + strings.Repeat("00", 17) + "$" + strings.Repeat("00", 32),
	} {
		if VerifyPassword(stored, "pw-c") {
			t.Errorf("accepted malformed record %q", stored)
		}
	}
}

func TestIssueJWT_ClaimsAndHeader(t *testing.T) {
	token, err := IssueJWT(nodeClaims(), []byte(nodeSecret), time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	got, err := ParseJWT(token, []byte(nodeSecret))
	if err != nil {
		t.Fatal(err)
	}
	if got != nodeClaims() {
		t.Fatalf("claims: got %+v want %+v", got, nodeClaims())
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 || parts[0] != "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9" {
		t.Fatalf("header: %q", token)
	}
	if _, err := ParseJWT(token, []byte("other-secret")); err == nil {
		t.Fatal("wrong secret accepted")
	}
	refresh := nodeClaims()
	refresh.Typ = "refresh"
	token, err = IssueJWT(refresh, []byte(nodeSecret), time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	got, err = ParseJWT(token, []byte(nodeSecret))
	if err != nil || got.Typ != "refresh" {
		t.Fatalf("refresh typ: %+v, %v", got, err)
	}
}

func TestParseJWT_NodeVector(t *testing.T) {
	got, err := ParseJWT(nodeJWT, []byte(nodeSecret))
	if err != nil {
		t.Fatal(err)
	}
	if got != nodeClaims() {
		t.Fatalf("claims: got %+v want %+v", got, nodeClaims())
	}
}

func TestParseJWT_NodeCompatibility(t *testing.T) {
	legacy, err := ParseJWT(nodeJWTlegacy, []byte(nodeSecret))
	if err != nil || legacy != nodeClaims() {
		t.Fatalf("legacy token: %+v, %v", legacy, err)
	}
	// ParseJWT is deliberately Node-equivalent: verifyToken checks signature
	// and expiry only, so it also parses refresh tokens. Endpoint code must
	// use the typ wrappers below instead.
	refresh, err := ParseJWT(nodeJWTRefresh, []byte(nodeSecret))
	if err != nil || refresh.Typ != "refresh" || refresh.JTI != nodeClaims().JTI {
		t.Fatalf("refresh token: %+v, %v", refresh, err)
	}
	if _, err := ParseAccessToken(nodeJWTRefresh, []byte(nodeSecret)); err == nil {
		t.Fatal("ParseAccessToken accepted a refresh token")
	}
	if _, err := ParseRefreshToken(nodeJWT, []byte(nodeSecret)); err == nil {
		t.Fatal("ParseRefreshToken accepted an access token")
	}
	// Node's header check is alg-only: typ is optional, alg:none is rejected.
	if _, err := ParseJWT(nodeJWTNoHeaderTyp, []byte(nodeSecret)); err != nil {
		t.Fatalf("header without typ rejected: %v", err)
	}
	for name, token := range map[string]string{
		"expired":     nodeJWTExpired,
		"alg-none":    nodeJWTAlgNone,
		"bad-secret":  nodeJWT[:len(nodeJWT)-2] + "xx", // signature no longer matches
		"junk":        "not-a-token",
		"empty":       "",
		"four-parts":  nodeJWT + ".extra",
		"long":        strings.Repeat("x", 4097),
		"bad-payload": "eyJhbGciOiJIUzI1NiJ9.!!!" + "." + strings.Split(nodeJWT, ".")[2],
	} {
		if _, err := ParseJWT(token, []byte(nodeSecret)); err == nil {
			t.Errorf("%s: token accepted", name)
		}
	}
}

func TestParseTokenWrappers(t *testing.T) {
	secret := []byte(nodeSecret)
	for _, tc := range []struct {
		name, token string
		want        Claims
	}{
		{"access", nodeJWT, nodeClaims()},
		{"legacy-access", nodeJWTlegacy, nodeClaims()},
		{"explicit-access", nodeJWTExplicitAccess, Claims{Role: "DISPATCHER", Login: "d", Room: "R1", SID: "abcd", Sub: "d", JTI: "j1", Typ: "access"}},
		{"no-header-typ", nodeJWTNoHeaderTyp, Claims{Role: "DISPATCHER", Login: "x", Room: "R1"}},
	} {
		got, err := ParseAccessToken(tc.token, secret)
		if err != nil || got != tc.want {
			t.Errorf("ParseAccessToken(%s): %+v, %v (want %+v)", tc.name, got, err, tc.want)
		}
	}
	if _, err := ParseAccessToken(nodeJWTRefresh, secret); err == nil {
		t.Error("ParseAccessToken accepted typ:refresh")
	}
	if _, err := ParseAccessToken(nodeJWTUnknownTyp, secret); err == nil {
		t.Error("ParseAccessToken accepted an unknown typ")
	}
	refresh, err := ParseRefreshToken(nodeJWTRefresh, secret)
	if err != nil || refresh.Typ != "refresh" || refresh.JTI != "aabbccddeeff0011" {
		t.Fatalf("ParseRefreshToken: %+v, %v", refresh, err)
	}
	for name, token := range map[string]string{
		"access":          nodeJWT,
		"explicit-access": nodeJWTExplicitAccess,
		"no-header-typ":   nodeJWTNoHeaderTyp,
		"unknown-typ":     nodeJWTUnknownTyp,
		"expired":         nodeJWTExpired,
		"alg-none":        nodeJWTAlgNone,
	} {
		if _, err := ParseRefreshToken(token, secret); err == nil {
			t.Errorf("ParseRefreshToken accepted %s", name)
		}
	}
	for name, token := range map[string]string{"expired": nodeJWTExpired, "alg-none": nodeJWTAlgNone, "bad-secret": nodeJWT} {
		s := secret
		if name == "bad-secret" {
			s = []byte("other-secret")
		}
		if _, err := ParseAccessToken(token, s); err == nil {
			t.Errorf("ParseAccessToken accepted %s", name)
		}
		if _, err := ParseRefreshToken(token, s); err == nil {
			t.Errorf("ParseRefreshToken accepted %s", name)
		}
	}
}

func TestSealRoundTrip(t *testing.T) {
	key := mustKey(t)
	want := `{"fio":"Иванов И. И."}`
	for _, aad := range []string{"events.data", "commands.payload", "decisions.data", "snapshots.data", "rooms.summary", "tg_links.title", "meta.value", "handled_cids.result"} {
		t.Run(aad, func(t *testing.T) {
			sealed, err := Seal([]byte(want), aad, key)
			if err != nil {
				t.Fatal(err)
			}
			if !strings.HasPrefix(sealed, "enc1:") {
				t.Fatalf("prefix: %q", sealed)
			}
			plain, err := Open(sealed, aad, key)
			if err != nil || string(plain) != want {
				t.Fatalf("open: %q, %v", plain, err)
			}
			// IV is random: equal plaintexts must not produce equal records.
			again, _ := Seal([]byte(want), aad, key)
			if again == sealed {
				t.Fatal("IV reused")
			}
		})
	}
	if _, err := Seal(nil, "events.data", []byte("short")); err == nil {
		t.Fatal("short key accepted")
	}
	// No LINEOPS_DATA_KEY: Node's createSealer(null) stores values verbatim.
	plain, err := Seal([]byte("открыто"), "events.data", nil)
	if err != nil || plain != "открыто" {
		t.Fatalf("disabled sealer: %q, %v", plain, err)
	}
}

func TestOpen_SealVector(t *testing.T) {
	key := mustKey(t)
	for _, tc := range []struct{ sealed, aad, want string }{
		{nodeSealEvents, "events.data", "Иванов И. И., B1"},
		{nodeSealMeta, "meta.value", `{"role":"SHIFT_LEAD","secret":"s"}`},
	} {
		plain, err := Open(tc.sealed, tc.aad, key)
		if err != nil || string(plain) != tc.want {
			t.Fatalf("open %s: %q, %v", tc.aad, plain, err)
		}
	}
	if _, err := Open(nodeSealEvents, "commands.payload", key); err == nil {
		t.Fatal("wrong AAD accepted")
	}
	wrongKey, _ := hex.DecodeString(strings.Repeat("bb", 32))
	if _, err := Open(nodeSealEvents, "events.data", wrongKey); err == nil {
		t.Fatal("wrong key accepted")
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(nodeSealEvents, "enc1:"))
	if err != nil {
		t.Fatal(err)
	}
	raw[len(raw)-1] ^= 1
	if _, err := Open("enc1:"+base64.RawURLEncoding.EncodeToString(raw), "events.data", key); err == nil {
		t.Fatal("tampered ciphertext accepted")
	}
	for _, bad := range []string{"enc1:", "enc1:!!!!", "enc1:" + base64.RawURLEncoding.EncodeToString(make([]byte, 28))} {
		if _, err := Open(bad, "events.data", key); err == nil {
			t.Errorf("accepted malformed record %q", bad)
		}
	}
	if _, err := Open(nodeSealEvents, "events.data", nil); err == nil {
		t.Fatal("sealed value opened without a key")
	}
	// Values written before encryption was enabled are read verbatim (seal.mjs:47).
	open, err := Open("обычная строка", "events.data", nil)
	if err != nil || string(open) != "обычная строка" {
		t.Fatalf("plain pass-through: %q, %v", open, err)
	}
}

func TestDeriveKey(t *testing.T) {
	key, err := DeriveKey("")
	if err != nil || key != nil {
		t.Fatalf("empty key: %x, %v", key, err)
	}
	key, err = DeriveKey(nodeKeyHex)
	if err != nil || !bytes.Equal(key, mustKey(t)) {
		t.Fatalf("hex key: %x, %v", key, err)
	}
	key, err = DeriveKey("  " + strings.ToUpper(nodeKeyHex) + "  ")
	if err != nil || !bytes.Equal(key, mustKey(t)) {
		t.Fatalf("trimmed/upper key: %x, %v", key, err)
	}
	key, err = DeriveKey(nodePassphrase)
	if err != nil {
		t.Fatal(err)
	}
	want, _ := hex.DecodeString(nodeDerivedKeyHex)
	if !bytes.Equal(key, want) {
		t.Fatalf("scrypt key: got %x want %x", key, want)
	}
	plain, err := Open(nodeSealPassphrase, "rooms.summary", key)
	if err != nil || string(plain) != "секрет" {
		t.Fatalf("passphrase-sealed vector: %q, %v", plain, err)
	}
	if _, err := DeriveKey("короткий"); err == nil {
		t.Fatal("short passphrase accepted")
	}
}
