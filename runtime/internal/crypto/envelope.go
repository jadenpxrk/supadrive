package crypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
)

const (
	EnvelopeMagic     = "SDE1"
	MagicLength       = 4
	IVLength          = 12
	TagLength         = 16
	HeaderLength      = MagicLength + IVLength + TagLength
	DEKLength         = 32
	EncryptedOverhead = HeaderLength
)

var (
	ErrInvalidKeyLength = errors.New("crypto: data encryption key must be 32 bytes")
	ErrInvalidEnvelope  = errors.New("crypto: invalid encrypted envelope")
	ErrInvalidFileName  = errors.New("crypto: invalid file name")
)

var nameAAD = []byte("supadrive-name")

func GenerateDEK() ([]byte, error) {
	key := make([]byte, DEKLength)
	if _, err := rand.Read(key); err != nil {
		return nil, fmt.Errorf("crypto: generate key: %w", err)
	}
	return key, nil
}

func IsEncryptedEnvelope(payload []byte) bool {
	return len(payload) >= HeaderLength && string(payload[:MagicLength]) == EnvelopeMagic
}

func EncryptEnvelope(dek, plaintext []byte, aad string) ([]byte, error) {
	aead, err := newAESGCM(dek)
	if err != nil {
		return nil, err
	}
	iv := make([]byte, IVLength)
	if _, err := rand.Read(iv); err != nil {
		return nil, fmt.Errorf("crypto: generate nonce: %w", err)
	}
	sealed := aead.Seal(nil, iv, plaintext, []byte(aad))
	ctLen := len(plaintext)
	tag := sealed[ctLen:]
	ciphertext := sealed[:ctLen]

	out := make([]byte, HeaderLength+ctLen)
	copy(out[:MagicLength], EnvelopeMagic)
	copy(out[MagicLength:MagicLength+IVLength], iv)
	copy(out[MagicLength+IVLength:HeaderLength], tag)
	copy(out[HeaderLength:], ciphertext)
	return out, nil
}

func DecryptEnvelope(dek, payload []byte, aad string) ([]byte, error) {
	aead, err := newAESGCM(dek)
	if err != nil {
		return nil, err
	}
	if !IsEncryptedEnvelope(payload) {
		return nil, ErrInvalidEnvelope
	}
	plaintext, err := openGCM(aead, payload[MagicLength:], []byte(aad))
	if err != nil {
		return nil, fmt.Errorf("crypto: decrypt envelope: %w", err)
	}
	if plaintext == nil {
		return []byte{}, nil
	}
	return plaintext, nil
}

func EncryptFileName(dek []byte, name string) (string, error) {
	aead, err := newAESGCM(dek)
	if err != nil {
		return "", err
	}
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, "/\\\x00") {
		return "", ErrInvalidFileName
	}
	mac := hmac.New(sha256.New, dek)
	_, _ = mac.Write([]byte("name:"))
	_, _ = mac.Write([]byte(name))
	iv := mac.Sum(nil)[:IVLength]

	sealed := aead.Seal(nil, iv, []byte(name), nameAAD)
	ctLen := len(name)
	tag := sealed[ctLen:]
	ciphertext := sealed[:ctLen]

	raw := make([]byte, IVLength+TagLength+ctLen)
	copy(raw[:IVLength], iv)
	copy(raw[IVLength:IVLength+TagLength], tag)
	copy(raw[IVLength+TagLength:], ciphertext)
	return base64.RawURLEncoding.EncodeToString(raw), nil
}

func DecryptFileName(dek []byte, encoded string) (string, error) {
	aead, err := newAESGCM(dek)
	if err != nil {
		return "", err
	}
	raw, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		return "", fmt.Errorf("crypto: decode file name: %w", err)
	}
	if len(raw) < IVLength+TagLength {
		return "", ErrInvalidFileName
	}
	plaintext, err := openGCM(aead, raw, nameAAD)
	if err != nil {
		return "", fmt.Errorf("crypto: decrypt file name: %w", err)
	}
	return string(plaintext), nil
}

func openGCM(aead cipher.AEAD, payload, aad []byte) ([]byte, error) {
	iv := payload[:IVLength]
	tag := payload[IVLength : IVLength+TagLength]
	ct := payload[IVLength+TagLength:]
	sealed := make([]byte, len(ct)+TagLength)
	copy(sealed, ct)
	copy(sealed[len(ct):], tag)
	return aead.Open(nil, iv, sealed, aad)
}

func newAESGCM(dek []byte) (cipher.AEAD, error) {
	if len(dek) != DEKLength {
		return nil, ErrInvalidKeyLength
	}
	block, err := aes.NewCipher(dek)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}
