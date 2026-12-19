package crypto

import (
	"bytes"
	"encoding/base64"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
)

func mustDevice(t *testing.T) *DeviceKeyPair {
	t.Helper()
	kp, err := GenerateDeviceKeyPair()
	if err != nil {
		t.Fatal(err)
	}
	return kp
}

func TestWrapUnwrapDriveKey(t *testing.T) {
	driveKey, _ := GenerateDEK()
	device := mustDevice(t)
	wrapped, err := WrapDriveKeyForDevice(driveKey, device.Public)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(wrapped, ".") != 2 {
		t.Fatalf("wrapped format: %q", wrapped)
	}
	got, err := UnwrapDriveKeyForDevice(wrapped, device.Private)
	if err != nil || !bytes.Equal(got, driveKey) {
		t.Fatalf("unwrap mismatch err=%v", err)
	}

	other := mustDevice(t)
	if _, err := UnwrapDriveKeyForDevice(wrapped, other.Private); err == nil {
		t.Fatal("wrong recipient unwrapped")
	}

	parts := strings.Split(wrapped, ".")
	ct, _ := base64.RawURLEncoding.DecodeString(parts[2])
	ct[0] ^= 1
	tampered := parts[0] + "." + parts[1] + "." + base64.RawURLEncoding.EncodeToString(ct)
	if _, err := UnwrapDriveKeyForDevice(tampered, device.Private); err == nil {
		t.Fatal("tampered ciphertext unwrapped")
	}

	for _, bad := range []string{"", "a.b", "a.b.c.d", "!!.!!.!!", parts[0] + ".AA." + parts[2], "AAAA." + parts[1] + "." + parts[2]} {
		if _, err := UnwrapDriveKeyForDevice(bad, device.Private); err == nil {
			t.Fatalf("malformed %q accepted", bad)
		}
	}
	if _, err := WrapDriveKeyForDevice(driveKey[:5], device.Public); err == nil {
		t.Fatal("short drive key accepted")
	}
	if _, err := WrapDriveKeyForDevice(driveKey, []byte{1, 2}); err == nil {
		t.Fatal("bad recipient accepted")
	}
}

func TestDeviceFingerprint(t *testing.T) {
	device := mustDevice(t)
	fp := device.Fingerprint()
	if fp != DeviceFingerprint(device.Public) {
		t.Fatal("fingerprint not deterministic")
	}
	if !regexp.MustCompile(`^([0-9a-f]{4}:){7}[0-9a-f]{4}$`).MatchString(fp) {
		t.Fatalf("fingerprint format %q", fp)
	}
	restored, err := DeviceKeyPairFromPrivate(device.Private.Bytes())
	if err != nil || restored.Fingerprint() != fp {
		t.Fatalf("restored fingerprint mismatch err=%v", err)
	}
	if mustDevice(t).Fingerprint() == fp {
		t.Fatal("distinct keys share fingerprint")
	}
}

func TestRecoveryFileRoundTrip(t *testing.T) {
	rec, err := NewRecoveryFile("fs1", "owner-fp")
	if err != nil {
		t.Fatal(err)
	}
	if rec.Version != RecoveryFileVersion || rec.SigningGeneration != 1 || rec.CreatedAt == "" {
		t.Fatalf("unexpected recovery file %+v", rec)
	}
	path := filepath.Join(t.TempDir(), "nested", "recovery.json")
	if err := SaveRecoveryFile(path, rec); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil || (runtime.GOOS != "windows" && info.Mode().Perm() != 0o600) {
		t.Fatalf("perm %v err=%v", info.Mode().Perm(), err)
	}
	loaded, err := LoadRecoveryFile(path)
	if err != nil || *loaded != *rec {
		t.Fatalf("load mismatch err=%v", err)
	}
	k1, _ := rec.DriveKey()
	k2, _ := loaded.DriveKey()
	if !bytes.Equal(k1, k2) || len(k1) != DEKLength {
		t.Fatal("drive key mismatch")
	}

	oldPub := rec.SigningPublicKeyBase64
	if err := RotateSigningKey(rec); err != nil {
		t.Fatal(err)
	}
	if rec.SigningGeneration != 2 || rec.SigningPublicKeyBase64 == oldPub {
		t.Fatalf("rotate did not change key: %+v", rec)
	}

	bad := *rec
	bad.Version = 9
	badPath := filepath.Join(t.TempDir(), "bad.json")
	if err := SaveRecoveryFile(badPath, &bad); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadRecoveryFile(badPath); err == nil {
		t.Fatal("bad version accepted")
	}
	bad = *rec
	bad.DriveKeyBase64 = base64.StdEncoding.EncodeToString([]byte("short"))
	if err := SaveRecoveryFile(badPath, &bad); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadRecoveryFile(badPath); err == nil {
		t.Fatal("short drive key accepted")
	}
}

func TestSignAndOpenGrant(t *testing.T) {
	rec, _ := NewRecoveryFile("fs1", "owner")
	signer, err := rec.SigningKey()
	if err != nil {
		t.Fatal(err)
	}
	driveKey, _ := rec.DriveKey()
	device := mustDevice(t)
	wrapped, _ := WrapDriveKeyForDevice(driveKey, device.Public)
	sealed := SignGrant(signer, device.Fingerprint(), wrapped)

	got, err := OpenGrant(rec.SigningPublicKeyBase64, device.Fingerprint(), sealed)
	if err != nil || got != wrapped {
		t.Fatalf("open grant err=%v", err)
	}
	key, err := UnwrapDriveKeyForDevice(got, device.Private)
	if err != nil || !bytes.Equal(key, driveKey) {
		t.Fatalf("grant unwrap err=%v", err)
	}

	other, _ := NewRecoveryFile("fs1", "owner")
	if _, err := OpenGrant(other.SigningPublicKeyBase64, device.Fingerprint(), sealed); err == nil {
		t.Fatal("wrong signer accepted")
	}
	if _, err := OpenGrant(rec.SigningPublicKeyBase64, "other-fp", sealed); err == nil {
		t.Fatal("wrong fingerprint accepted")
	}
	otherWrapped, _ := WrapDriveKeyForDevice(driveKey, device.Public)
	sig := sealed[strings.LastIndex(sealed, ".")+1:]
	if _, err := OpenGrant(rec.SigningPublicKeyBase64, device.Fingerprint(), otherWrapped+"."+sig); err == nil {
		t.Fatal("tampered grant accepted")
	}
	if _, err := OpenGrant(rec.SigningPublicKeyBase64, device.Fingerprint(), wrapped); err == nil {
		t.Fatal("unsigned grant accepted")
	}
}

func TestKeystore(t *testing.T) {
	dir := t.TempDir()
	ks, err := LoadKeystore(dir, "fs1")
	if err != nil || ks.FileSpaceID != "fs1" {
		t.Fatalf("empty keystore err=%v", err)
	}
	if _, err := ks.DriveKey(); err == nil {
		t.Fatal("empty drive key accepted")
	}
	if _, err := ks.Device(); err == nil {
		t.Fatal("empty device accepted")
	}
	kp, err := ks.EnsureDevice()
	if err != nil {
		t.Fatal(err)
	}
	again, err := ks.EnsureDevice()
	if err != nil || again.Fingerprint() != kp.Fingerprint() {
		t.Fatal("EnsureDevice regenerated key")
	}
	driveKey, _ := GenerateDEK()
	ks.DriveKeyBase64 = base64.StdEncoding.EncodeToString(driveKey)
	if err := SaveKeystore(dir, ks); err != nil {
		t.Fatal(err)
	}
	path := KeystorePath(dir, "fs1")
	if path != filepath.Join(dir, "e2ee", "fs1.json") {
		t.Fatalf("path %q", path)
	}
	info, err := os.Stat(path)
	if err != nil || (runtime.GOOS != "windows" && info.Mode().Perm() != 0o600) {
		t.Fatalf("keystore perm err=%v", err)
	}
	loaded, err := LoadKeystore(dir, "fs1")
	if err != nil {
		t.Fatal(err)
	}
	dev, err := loaded.Device()
	if err != nil || dev.Fingerprint() != kp.Fingerprint() || loaded.DeviceFingerprint != kp.Fingerprint() {
		t.Fatalf("reloaded device mismatch err=%v", err)
	}
	got, err := loaded.DriveKey()
	if err != nil || !bytes.Equal(got, driveKey) {
		t.Fatalf("reloaded drive key err=%v", err)
	}

	unsafe := KeystorePath(dir, "../../etc/passwd")
	if filepath.Dir(unsafe) != filepath.Join(dir, "e2ee") || strings.Contains(filepath.Base(unsafe), "..") {
		t.Fatalf("unsafe id escaped: %q", unsafe)
	}
}
