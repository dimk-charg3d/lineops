package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// base64url({"alg":"HS256","typ":"JWT"}) — server/auth.mjs:31.
const jwtHeader = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"

const jwtMaxLen = 4096

var (
	errToken    = errors.New("auth: неверный токен")
	errTokenTyp = errors.New("auth: неверный тип токена")
)

// Claims are the session fields carried by Node's JWT payload. ParseJWT stays
// Node-equivalent and accepts refresh tokens too; use ParseAccessToken or
// ParseRefreshToken when an endpoint requires a particular typ.
type Claims struct {
	Role     string `json:"role,omitempty"`
	Login    string `json:"login,omitempty"`
	Room     string `json:"room,omitempty"`
	SID      string `json:"sid,omitempty"`
	Sub      string `json:"sub,omitempty"`
	JTI      string `json:"jti,omitempty"`
	Typ      string `json:"typ,omitempty"`
	WorkerID string `json:"workerId,omitempty"`
	Dev      string `json:"dev,omitempty"`
	DevName  string `json:"devName,omitempty"`
	DeviceID string `json:"deviceId,omitempty"`
}

type jwtPayload struct {
	Claims
	Exp *float64 `json:"exp"`
}

// IssueJWT signs claims with HS256 and adds iat/exp in seconds, like
// signToken(payload, secret, ttlSec, nowMs) in server/auth.mjs:37-42.
// Compatibility is about verification, not issuance bytes: Node spreads the
// caller's object in a caller-dependent order, so this fixed struct order does
// not reproduce Node's token string for the same claims. No consumer compares
// token strings — every token is verified by ParseJWT (or its typ wrappers).
func IssueJWT(claims Claims, secret []byte, ttl time.Duration) (string, error) {
	now := time.Now()
	body, err := json.Marshal(struct {
		Claims
		IAT int64 `json:"iat"`
		EXP int64 `json:"exp"`
	}{claims, now.Unix(), now.Add(ttl).Unix()})
	if err != nil {
		return "", fmt.Errorf("auth: JWT claims: %w", err)
	}
	encodedBody := base64.RawURLEncoding.EncodeToString(body)
	return jwtHeader + "." + encodedBody + "." + signHS256(jwtHeader+"."+encodedBody, secret), nil
}

// ParseJWT verifies the HS256 signature and expiry. It accepts both the usual
// three-part JWT and the legacy body.signature tokens still issued by Node
// (server/auth.mjs:48-77). Header validation matches Node: alg must be HS256;
// neither the header typ nor the payload typ is checked here — this is the
// Node-equivalent entry point. Endpoint code must use ParseAccessToken or
// ParseRefreshToken to enforce the payload typ.
func ParseJWT(token string, secret []byte) (Claims, error) {
	if token == "" || len(token) > jwtMaxLen {
		return Claims{}, errToken
	}
	var body, signature, signed string
	parts := strings.Split(token, ".")
	switch len(parts) {
	case 3:
		header, err := base64.RawURLEncoding.DecodeString(parts[0])
		if err != nil {
			return Claims{}, errToken
		}
		var h struct {
			Alg string `json:"alg"`
		}
		if err := json.Unmarshal(header, &h); err != nil || h.Alg != "HS256" {
			return Claims{}, errToken
		}
		body, signature, signed = parts[1], parts[2], parts[0]+"."+parts[1]
	case 2:
		body, signature, signed = parts[0], parts[1], parts[0]
	default:
		return Claims{}, errToken
	}
	if body == "" {
		return Claims{}, errToken
	}
	sig, err := base64.RawURLEncoding.DecodeString(signature)
	if err != nil || !hmac.Equal(signBytes(signed, secret), sig) {
		return Claims{}, errToken
	}
	raw, err := base64.RawURLEncoding.DecodeString(body)
	if err != nil {
		return Claims{}, errToken
	}
	var payload jwtPayload
	if err := json.Unmarshal(raw, &payload); err != nil || payload.Exp == nil {
		return Claims{}, errToken
	}
	// Node compares payload.exp * 1000 <= nowMs (millisecond precision).
	if *payload.Exp*1000 <= float64(time.Now().UnixMilli()) {
		return Claims{}, errToken
	}
	return payload.Claims, nil
}

// ParseAccessToken verifies a token for ordinary endpoints. Node's access
// tokens omit typ; an explicit "access" is accepted as well. Refresh tokens
// are rejected regardless of their signature or expiry.
func ParseAccessToken(token string, secret []byte) (Claims, error) {
	claims, err := ParseJWT(token, secret)
	if err != nil {
		return Claims{}, err
	}
	if claims.Typ != "" && claims.Typ != "access" {
		return Claims{}, errTokenTyp
	}
	return claims, nil
}

// ParseRefreshToken verifies a token for /api/refresh only; typ must be refresh.
func ParseRefreshToken(token string, secret []byte) (Claims, error) {
	claims, err := ParseJWT(token, secret)
	if err != nil {
		return Claims{}, err
	}
	if claims.Typ != "refresh" {
		return Claims{}, errTokenTyp
	}
	return claims, nil
}

func signHS256(signed string, secret []byte) string {
	return base64.RawURLEncoding.EncodeToString(signBytes(signed, secret))
}

func signBytes(signed string, secret []byte) []byte {
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(signed))
	return mac.Sum(nil)
}
