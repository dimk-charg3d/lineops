package auth

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"unicode/utf16"

	"golang.org/x/crypto/scrypt"
)

const (
	sealPrefix = "enc1:"
	keySalt    = "lineops-data-key-v1"

	keySize   = 32
	nonceSize = 12
	tagSize   = 16
	// A record holds nonce || tag || ciphertext; an empty plaintext still has 28 bytes.
	minSealedSize = nonceSize + tagSize
)

// DeriveKey reads LINEOPS_DATA_KEY: 64 hex digits (32-byte key) or a passphrase
// of at least 16 UTF-16 code units, derived with scrypt(keySalt). An empty
// setting means encryption is disabled and returns a nil key.
func DeriveKey(secret string) ([]byte, error) {
	s := strings.TrimSpace(secret)
	if s == "" {
		return nil, nil
	}
	if len(s) == 64 {
		if key, err := hex.DecodeString(s); err == nil {
			return key, nil
		}
	}
	if len(utf16.Encode([]rune(s))) < 16 {
		return nil, errors.New("LINEOPS_DATA_KEY: нужны 64 шестнадцатеричных знака или фраза от 16 знаков")
	}
	key, err := scrypt.Key([]byte(s), []byte(keySalt), scryptN, scryptR, scryptP, keySize)
	if err != nil {
		return nil, fmt.Errorf("LINEOPS_DATA_KEY: %w", err)
	}
	return key, nil
}

// Seal encrypts plain with AES-256-GCM and returns
// "enc1:" + base64url(nonce || tag || ciphertext). The field name is used as
// AAD so a value cannot be moved to another column. With a nil key values are
// stored verbatim, matching createSealer(null) in server/seal.mjs:34-44.
func Seal(plain []byte, aad string, key []byte) (string, error) {
	if len(key) == 0 {
		return string(plain), nil
	}
	gcm, err := newGCM(key)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, nonceSize)
	if _, err := rand.Read(nonce); err != nil {
		return "", fmt.Errorf("auth: IV: %w", err)
	}
	// Go appends the tag to the ciphertext; Node stores it before the ciphertext.
	sealed := gcm.Seal(nil, nonce, plain, []byte(aad))
	record := make([]byte, 0, nonceSize+len(sealed))
	record = append(record, nonce...)
	record = append(record, sealed[len(sealed)-tagSize:]...)
	record = append(record, sealed[:len(sealed)-tagSize]...)
	return sealPrefix + base64.RawURLEncoding.EncodeToString(record), nil
}

// Open reverses Seal. Unprefixed values predate encryption and pass through.
func Open(sealed, aad string, key []byte) ([]byte, error) {
	if !strings.HasPrefix(sealed, sealPrefix) {
		return []byte(sealed), nil
	}
	if len(key) == 0 {
		return nil, fmt.Errorf("auth: %s: данные зашифрованы, а LINEOPS_DATA_KEY не задан", aad)
	}
	record, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(sealed, sealPrefix))
	if err != nil || len(record) < minSealedSize {
		return nil, fmt.Errorf("auth: %s: запись повреждена", aad)
	}
	gcm, err := newGCM(key)
	if err != nil {
		return nil, err
	}
	// Put the tag back at the end, where Go's GCM expects it.
	auth := make([]byte, 0, len(record)-nonceSize)
	auth = append(auth, record[nonceSize+tagSize:]...)
	auth = append(auth, record[nonceSize:nonceSize+tagSize]...)
	plain, err := gcm.Open(nil, record[:nonceSize], auth, []byte(aad))
	if err != nil {
		return nil, fmt.Errorf("auth: %s: не удалось расшифровать (неверный ключ или запись подменена): %w", aad, err)
	}
	return plain, nil
}

func newGCM(key []byte) (cipher.AEAD, error) {
	if len(key) != keySize {
		return nil, fmt.Errorf("auth: LINEOPS_DATA_KEY: нужен ключ из %d байт, получено %d", keySize, len(key))
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("auth: AES-256: %w", err)
	}
	gcm, err := cipher.NewGCMWithNonceSize(block, nonceSize)
	if err != nil {
		return nil, fmt.Errorf("auth: GCM: %w", err)
	}
	return gcm, nil
}
