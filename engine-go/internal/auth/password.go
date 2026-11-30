// Package auth implements the byte-compatible password, JWT and database
// sealing formats used by the Node backend (server/auth.mjs, server/seal.mjs).
package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"strings"

	"golang.org/x/crypto/scrypt"
)

const (
	passwordScheme = "scrypt"
	passwordSalt   = 16
	passwordHash   = 32

	scryptN = 16384
	scryptR = 8
	scryptP = 1
)

// HashPassword returns scrypt$<16B hex salt>$<32B hex hash>.
func HashPassword(pass string) (string, error) {
	salt := make([]byte, passwordSalt)
	if _, err := rand.Read(salt); err != nil {
		return "", fmt.Errorf("auth: парольная соль: %w", err)
	}
	hash, err := scrypt.Key([]byte(pass), salt, scryptN, scryptR, scryptP, passwordHash)
	if err != nil {
		return "", fmt.Errorf("auth: scrypt: %w", err)
	}
	return passwordScheme + "$" + hex.EncodeToString(salt) + "$" + hex.EncodeToString(hash), nil
}

// VerifyPassword checks a stored scrypt record in constant time.
// Malformed records are rejected instead of being treated as a password mismatch
// after silently decoding partial hex (as Buffer.from(..., 'hex') does).
func VerifyPassword(stored, pass string) bool {
	parts := strings.Split(stored, "$")
	if len(parts) != 3 || parts[0] != passwordScheme {
		return false
	}
	salt, err := hex.DecodeString(parts[1])
	if err != nil || len(salt) != passwordSalt {
		return false
	}
	want, err := hex.DecodeString(parts[2])
	if err != nil || len(want) != passwordHash {
		return false
	}
	got, err := scrypt.Key([]byte(pass), salt, scryptN, scryptR, scryptP, len(want))
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(got, want) == 1
}
