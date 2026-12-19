package crypto

import (
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const RecoveryFileVersion = 1

const (
	deviceWrapInfo  = "supadrive-e2ee-device-wrap-v1"
	grantSignPrefix = "supadrive-e2ee-grant-v1\n"
)

var (
	ErrInvalidWrappedKey   = errors.New("crypto: invalid wrapped drive key")
	ErrInvalidGrant        = errors.New("crypto: invalid grant signature")
	ErrInvalidRecoveryFile = errors.New("crypto: invalid recovery file")
	ErrNoDeviceKey         = errors.New("crypto: no device key in keystore")
	ErrNoDriveKey          = errors.New("crypto: no drive key in keystore")
)

type RecoveryFile struct {
	Version                 int    `json:"version"`
	FileSpaceID             string `json:"fileSpaceID"`
	DriveKeyBase64          string `json:"driveKeyBase64"`
	OwnerFingerprint        string `json:"ownerFingerprint"`
	SigningPublicKeyBase64  string `json:"signingPublicKeyBase64"`
	SigningPrivateKeyBase64 string `json:"signingPrivateKeyBase64"`
	SigningGeneration       int    `json:"signingGeneration"`
	CreatedAt               string `json:"createdAt"`
}

func (r *RecoveryFile) DriveKey() ([]byte, error) {
	key, err := base64.StdEncoding.DecodeString(r.DriveKeyBase64)
	if err != nil {
		return nil, fmt.Errorf("%w: drive key: %v", ErrInvalidRecoveryFile, err)
	}
	if len(key) != DEKLength {
		return nil, ErrInvalidKeyLength
	}
	return key, nil
}

func (r *RecoveryFile) SigningKey() (ed25519.PrivateKey, error) {
	raw, err := base64.StdEncoding.DecodeString(r.SigningPrivateKeyBase64)
	if err != nil {
		return nil, fmt.Errorf("%w: signing key: %v", ErrInvalidRecoveryFile, err)
	}
	if len(raw) != ed25519.PrivateKeySize {
		return nil, fmt.Errorf("%w: signing key length", ErrInvalidRecoveryFile)
	}
	return ed25519.PrivateKey(raw), nil
}

func NewRecoveryFile(fileSpaceID, ownerFingerprint string) (*RecoveryFile, error) {
	driveKey, err := GenerateDEK()
	if err != nil {
		return nil, err
	}
	rec := &RecoveryFile{
		Version:          RecoveryFileVersion,
		FileSpaceID:      fileSpaceID,
		DriveKeyBase64:   base64.StdEncoding.EncodeToString(driveKey),
		OwnerFingerprint: ownerFingerprint,
		CreatedAt:        time.Now().UTC().Format(time.RFC3339),
	}
	if err := setSigningKey(rec); err != nil {
		return nil, err
	}
	rec.SigningGeneration = 1
	return rec, nil
}

func setSigningKey(r *RecoveryFile) error {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return fmt.Errorf("crypto: generate signing key: %w", err)
	}
	r.SigningPublicKeyBase64 = base64.StdEncoding.EncodeToString(pub)
	r.SigningPrivateKeyBase64 = base64.StdEncoding.EncodeToString(priv)
	return nil
}

func RotateSigningKey(r *RecoveryFile) error {
	if err := setSigningKey(r); err != nil {
		return err
	}
	r.SigningGeneration++
	return nil
}

func writeJSONAtomic(path string, v any) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(append(data, '\n')); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpPath, path)
}

func SaveRecoveryFile(path string, rec *RecoveryFile) error {
	return writeJSONAtomic(path, rec)
}

func LoadRecoveryFile(path string) (*RecoveryFile, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var rec RecoveryFile
	if err := json.Unmarshal(data, &rec); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidRecoveryFile, err)
	}
	if rec.Version != RecoveryFileVersion {
		return nil, fmt.Errorf("%w: unsupported version %d", ErrInvalidRecoveryFile, rec.Version)
	}
	if _, err := rec.DriveKey(); err != nil {
		return nil, err
	}
	if _, err := rec.SigningKey(); err != nil {
		return nil, err
	}
	return &rec, nil
}

type DeviceKeyPair struct {
	Private *ecdh.PrivateKey
	Public  []byte
}

func GenerateDeviceKeyPair() (*DeviceKeyPair, error) {
	priv, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return nil, fmt.Errorf("crypto: generate device key: %w", err)
	}
	return &DeviceKeyPair{Private: priv, Public: priv.PublicKey().Bytes()}, nil
}

func DeviceKeyPairFromPrivate(raw []byte) (*DeviceKeyPair, error) {
	priv, err := ecdh.X25519().NewPrivateKey(raw)
	if err != nil {
		return nil, fmt.Errorf("crypto: device key: %w", err)
	}
	return &DeviceKeyPair{Private: priv, Public: priv.PublicKey().Bytes()}, nil
}

func DeviceFingerprint(publicKey []byte) string {
	sum := sha256.Sum256(publicKey)
	h := hex.EncodeToString(sum[:16])
	groups := make([]string, 0, 8)
	for i := 0; i < len(h); i += 4 {
		groups = append(groups, h[i:i+4])
	}
	return strings.Join(groups, ":")
}

func (k *DeviceKeyPair) Fingerprint() string {
	return DeviceFingerprint(k.Public)
}

func hkdfSHA256(secret, salt, info []byte, length int) []byte {
	extractor := hmac.New(sha256.New, salt)
	extractor.Write(secret)
	prk := extractor.Sum(nil)
	var out, prev []byte
	for counter := byte(1); len(out) < length; counter++ {
		expander := hmac.New(sha256.New, prk)
		expander.Write(prev)
		expander.Write(info)
		expander.Write([]byte{counter})
		prev = expander.Sum(nil)
		out = append(out, prev...)
	}
	return out[:length]
}

func deviceWrapKey(shared, ephemeralPub, recipientPub []byte) []byte {
	salt := make([]byte, 0, len(ephemeralPub)+len(recipientPub))
	salt = append(salt, ephemeralPub...)
	salt = append(salt, recipientPub...)
	return hkdfSHA256(shared, salt, []byte(deviceWrapInfo), DEKLength)
}

func WrapDriveKeyForDevice(driveKey []byte, recipientPubKey []byte) (string, error) {
	if len(driveKey) != DEKLength {
		return "", ErrInvalidKeyLength
	}
	recipient, err := ecdh.X25519().NewPublicKey(recipientPubKey)
	if err != nil {
		return "", fmt.Errorf("crypto: recipient key: %w", err)
	}
	ephemeral, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return "", fmt.Errorf("crypto: ephemeral key: %w", err)
	}
	shared, err := ephemeral.ECDH(recipient)
	if err != nil {
		return "", err
	}
	ephemeralPub := ephemeral.PublicKey().Bytes()
	aead, err := newAESGCM(deviceWrapKey(shared, ephemeralPub, recipientPubKey))
	if err != nil {
		return "", err
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", fmt.Errorf("crypto: generate nonce: %w", err)
	}
	sealed := aead.Seal(nil, nonce, driveKey, recipientPubKey)
	enc := base64.RawURLEncoding
	return enc.EncodeToString(ephemeralPub) + "." + enc.EncodeToString(nonce) + "." + enc.EncodeToString(sealed), nil
}

func UnwrapDriveKeyForDevice(wrapped string, recipientPrivKey *ecdh.PrivateKey) ([]byte, error) {
	if recipientPrivKey == nil {
		return nil, ErrNoDeviceKey
	}
	parts := strings.Split(strings.TrimSpace(wrapped), ".")
	if len(parts) != 3 {
		return nil, ErrInvalidWrappedKey
	}
	enc := base64.RawURLEncoding
	ephemeralPub, err1 := enc.DecodeString(parts[0])
	nonce, err2 := enc.DecodeString(parts[1])
	sealed, err3 := enc.DecodeString(parts[2])
	if err1 != nil || err2 != nil || err3 != nil {
		return nil, ErrInvalidWrappedKey
	}
	ephemeral, err := ecdh.X25519().NewPublicKey(ephemeralPub)
	if err != nil {
		return nil, ErrInvalidWrappedKey
	}
	shared, err := recipientPrivKey.ECDH(ephemeral)
	if err != nil {
		return nil, ErrInvalidWrappedKey
	}
	recipientPub := recipientPrivKey.PublicKey().Bytes()
	aead, err := newAESGCM(deviceWrapKey(shared, ephemeralPub, recipientPub))
	if err != nil {
		return nil, err
	}
	if len(nonce) != aead.NonceSize() {
		return nil, ErrInvalidWrappedKey
	}
	key, err := aead.Open(nil, nonce, sealed, recipientPub)
	if err != nil {
		return nil, ErrInvalidWrappedKey
	}
	if len(key) != DEKLength {
		return nil, ErrInvalidKeyLength
	}
	return key, nil
}

func grantMessage(deviceFingerprint, wrapped string) []byte {
	return []byte(grantSignPrefix + deviceFingerprint + "\n" + wrapped)
}

func SignGrant(signingKey ed25519.PrivateKey, deviceFingerprint, wrapped string) string {
	sig := ed25519.Sign(signingKey, grantMessage(deviceFingerprint, wrapped))
	return wrapped + "." + base64.RawURLEncoding.EncodeToString(sig)
}

func OpenGrant(signingPublicKeyBase64, deviceFingerprint, sealed string) (string, error) {
	pub, err := base64.StdEncoding.DecodeString(strings.TrimSpace(signingPublicKeyBase64))
	if err != nil || len(pub) != ed25519.PublicKeySize {
		return "", fmt.Errorf("%w: signing public key", ErrInvalidGrant)
	}
	idx := strings.LastIndex(sealed, ".")
	if idx < 0 {
		return "", ErrInvalidGrant
	}
	wrapped := sealed[:idx]
	if strings.Count(wrapped, ".") != 2 {
		return "", ErrInvalidGrant
	}
	sig, err := base64.RawURLEncoding.DecodeString(sealed[idx+1:])
	if err != nil || len(sig) != ed25519.SignatureSize {
		return "", ErrInvalidGrant
	}
	if !ed25519.Verify(ed25519.PublicKey(pub), grantMessage(deviceFingerprint, wrapped), sig) {
		return "", ErrInvalidGrant
	}
	return wrapped, nil
}

type Keystore struct {
	FileSpaceID            string `json:"fileSpaceID"`
	DriveKeyBase64         string `json:"driveKeyBase64,omitempty"`
	DevicePrivateKeyBase64 string `json:"devicePrivateKeyBase64,omitempty"`
	DeviceFingerprint      string `json:"deviceFingerprint,omitempty"`
	UpdatedAt              string `json:"updatedAt,omitempty"`
}

func sanitizeKeystoreID(id string) string {
	var b strings.Builder
	for _, r := range id {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-', r == '_':
			b.WriteRune(r)
		default:
			b.WriteByte('_')
		}
	}
	if b.Len() == 0 {
		return "_"
	}
	return b.String()
}

func KeystorePath(stateDir, fileSpaceID string) string {
	return filepath.Join(stateDir, "e2ee", sanitizeKeystoreID(fileSpaceID)+".json")
}

func LoadKeystore(stateDir, fileSpaceID string) (*Keystore, error) {
	data, err := os.ReadFile(KeystorePath(stateDir, fileSpaceID))
	if errors.Is(err, os.ErrNotExist) {
		return &Keystore{FileSpaceID: fileSpaceID}, nil
	}
	if err != nil {
		return nil, err
	}
	var ks Keystore
	if err := json.Unmarshal(data, &ks); err != nil {
		return nil, fmt.Errorf("crypto: keystore: %w", err)
	}
	if ks.FileSpaceID == "" {
		ks.FileSpaceID = fileSpaceID
	}
	return &ks, nil
}

func SaveKeystore(stateDir string, ks *Keystore) error {
	ks.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	return writeJSONAtomic(KeystorePath(stateDir, ks.FileSpaceID), ks)
}

func (ks *Keystore) DriveKey() ([]byte, error) {
	if ks.DriveKeyBase64 == "" {
		return nil, ErrNoDriveKey
	}
	key, err := base64.StdEncoding.DecodeString(ks.DriveKeyBase64)
	if err != nil {
		return nil, fmt.Errorf("crypto: keystore drive key: %w", err)
	}
	if len(key) != DEKLength {
		return nil, ErrInvalidKeyLength
	}
	return key, nil
}

func (ks *Keystore) Device() (*DeviceKeyPair, error) {
	if ks.DevicePrivateKeyBase64 == "" {
		return nil, ErrNoDeviceKey
	}
	raw, err := base64.StdEncoding.DecodeString(ks.DevicePrivateKeyBase64)
	if err != nil {
		return nil, fmt.Errorf("crypto: keystore device key: %w", err)
	}
	return DeviceKeyPairFromPrivate(raw)
}

func (ks *Keystore) EnsureDevice() (*DeviceKeyPair, error) {
	if ks.DevicePrivateKeyBase64 != "" {
		return ks.Device()
	}
	kp, err := GenerateDeviceKeyPair()
	if err != nil {
		return nil, err
	}
	ks.DevicePrivateKeyBase64 = base64.StdEncoding.EncodeToString(kp.Private.Bytes())
	ks.DeviceFingerprint = kp.Fingerprint()
	return kp, nil
}
