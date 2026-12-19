package crypto

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"encoding/hex"
	"errors"
	"strings"
	"testing"
)

func TestEnvelopeRoundtripAndWireLayout(t *testing.T) {
	dek, err := GenerateDEK()
	if err != nil {
		t.Fatalf("GenerateDEK: %v", err)
	}
	if len(dek) != DEKLength {
		t.Fatalf("unexpected DEK length: %d", len(dek))
	}

	cases := []struct {
		name      string
		plaintext []byte
		aad       string
	}{
		{"empty", []byte{}, "space1:obj1"},
		{"short", []byte("hello supadrive"), "space1:slab1:0"},
		{"binary", bytes.Repeat([]byte{0x00, 0xff, 0x7f, 0x10}, 512), "space1:obj2"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			enc, err := EncryptEnvelope(dek, tc.plaintext, tc.aad)
			if err != nil {
				t.Fatalf("EncryptEnvelope: %v", err)
			}
			if !IsEncryptedEnvelope(enc) {
				t.Fatalf("expected IsEncryptedEnvelope true")
			}
			if len(enc) != HeaderLength+len(tc.plaintext) {
				t.Fatalf("length mismatch: got %d want %d", len(enc), HeaderLength+len(tc.plaintext))
			}
			if string(enc[:4]) != "SDE1" {
				t.Fatalf("magic mismatch: %q", enc[:4])
			}

			block, _ := aes.NewCipher(dek)
			aead, _ := cipher.NewGCM(block)
			iv := enc[4:16]
			tag := enc[16:32]
			ct := enc[32:]
			nodeCombined := append(append([]byte(nil), ct...), tag...)
			opened, err := aead.Open(nil, iv, nodeCombined, []byte(tc.aad))
			if err != nil {
				t.Fatalf("wire layout verification failed: %v", err)
			}
			if !bytes.Equal(opened, tc.plaintext) {
				t.Fatalf("plaintext mismatch after raw GCM open")
			}

			dec, err := DecryptEnvelope(dek, enc, tc.aad)
			if err != nil {
				t.Fatalf("DecryptEnvelope: %v", err)
			}
			if !bytes.Equal(dec, tc.plaintext) {
				t.Fatalf("DecryptEnvelope mismatch: got %q want %q", dec, tc.plaintext)
			}
		})
	}
}

func TestEnvelopeTamperAADAndKeyErrors(t *testing.T) {
	dek, _ := GenerateDEK()
	otherDek, _ := GenerateDEK()
	enc, err := EncryptEnvelope(dek, []byte("secret payload"), "s1:o1:12")
	if err != nil {
		t.Fatalf("EncryptEnvelope: %v", err)
	}

	if _, err := DecryptEnvelope(dek, enc, "s1:o1:13"); err == nil {
		t.Fatalf("expected error on AAD mismatch")
	}
	if _, err := DecryptEnvelope(otherDek, enc, "s1:o1:12"); err == nil {
		t.Fatalf("expected error on wrong key")
	}

	for _, pos := range []int{4, 16, len(enc) - 1} {
		tampered := append([]byte(nil), enc...)
		tampered[pos] ^= 0x01
		if _, err := DecryptEnvelope(dek, tampered, "s1:o1:12"); err == nil {
			t.Fatalf("expected error when byte %d is tampered", pos)
		}
	}

	if IsEncryptedEnvelope([]byte("SDE1short")) {
		t.Fatalf("short payload should not be recognized as envelope")
	}
	if _, err := DecryptEnvelope(dek, []byte("plain"), "s1:o1"); !errors.Is(err, ErrInvalidEnvelope) {
		t.Fatalf("expected ErrInvalidEnvelope, got %v", err)
	}
	if _, err := EncryptEnvelope([]byte("short"), []byte("x"), "a"); !errors.Is(err, ErrInvalidKeyLength) {
		t.Fatalf("expected ErrInvalidKeyLength, got %v", err)
	}
	if _, err := DecryptEnvelope([]byte("short"), enc, "a"); !errors.Is(err, ErrInvalidKeyLength) {
		t.Fatalf("expected ErrInvalidKeyLength on decrypt, got %v", err)
	}
}

func TestDecryptNodeSDE1Vector(t *testing.T) {
	dek := bytes.Repeat([]byte{0x11}, DEKLength)
	payload, err := hex.DecodeString("534445312222222222222222222222220fde677159baee0fe05920c0bc592b657485683ab3e2f33e8b58fe5f20c38abe3e")
	if err != nil {
		t.Fatalf("hex decode: %v", err)
	}
	got, err := DecryptEnvelope(dek, payload, "space1:slab1:0")
	if err != nil {
		t.Fatalf("DecryptEnvelope on Node SDE1 vector failed: %v", err)
	}
	if string(got) != "cross-lang check!" {
		t.Fatalf("got %q want %q", got, "cross-lang check!")
	}
}

func TestFileNameEncryptionDeterministicAndSafe(t *testing.T) {
	dek, _ := GenerateDEK()
	otherDek, _ := GenerateDEK()

	enc1, err := EncryptFileName(dek, "report-2026.pdf")
	if err != nil {
		t.Fatalf("EncryptFileName: %v", err)
	}
	enc2, err := EncryptFileName(dek, "report-2026.pdf")
	if err != nil {
		t.Fatalf("EncryptFileName second: %v", err)
	}
	if enc1 != enc2 {
		t.Fatalf("expected deterministic output: %q != %q", enc1, enc2)
	}
	if strings.Contains(enc1, "report") || strings.ContainsAny(enc1, "/\\+=") {
		t.Fatalf("encoded filename leaked plaintext or unsafe chars: %q", enc1)
	}

	dec, err := DecryptFileName(dek, enc1)
	if err != nil || dec != "report-2026.pdf" {
		t.Fatalf("DecryptFileName: got %q err=%v", dec, err)
	}

	encOther, err := EncryptFileName(otherDek, "report-2026.pdf")
	if err != nil {
		t.Fatalf("EncryptFileName otherDek: %v", err)
	}
	if encOther == enc1 {
		t.Fatalf("expected different keys to produce different encodings")
	}
	if _, err := DecryptFileName(otherDek, enc1); err == nil {
		t.Fatalf("expected error decrypting filename with wrong key")
	}

	for _, bad := range []string{"", ".", "..", "a/b", "a\\b", "a\x00b"} {
		if _, err := EncryptFileName(dek, bad); !errors.Is(err, ErrInvalidFileName) {
			t.Fatalf("expected ErrInvalidFileName for %q, got %v", bad, err)
		}
	}
}
