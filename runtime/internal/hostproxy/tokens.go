package hostproxy

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const tokenPrefix = "sd_h_"

var (
	ErrTokenNotFound = errors.New("hostproxy: host token not found")
	ErrTokenRevoked  = errors.New("hostproxy: host token revoked")
	ErrTokenExpired  = errors.New("hostproxy: host token expired")
	ErrInvalidToken  = errors.New("hostproxy: invalid host token")
)

type Token struct {
	ID        string     `json:"id"`
	Name      string     `json:"name"`
	ReadOnly  bool       `json:"readOnly"`
	CreatedAt time.Time  `json:"createdAt"`
	ExpiresAt *time.Time `json:"expiresAt,omitempty"`
	Revoked   bool       `json:"revoked"`
}

type CreatedToken struct {
	Token
	Secret string `json:"token"`
}

type tokenEntry struct {
	token Token
	hash  [32]byte
	seq   uint64
}

type TokenManager struct {
	mu     sync.Mutex
	tokens map[string]*tokenEntry
	seq    uint64
	now    func() time.Time
}

func NewTokenManager() *TokenManager {
	return &TokenManager{tokens: make(map[string]*tokenEntry), now: time.Now}
}

func (m *TokenManager) Create(name string, readOnly bool, ttl time.Duration) (CreatedToken, error) {
	var secretRaw [32]byte
	var idRaw [4]byte
	if _, err := rand.Read(secretRaw[:]); err != nil {
		return CreatedToken{}, fmt.Errorf("hostproxy: generate token: %w", err)
	}
	if _, err := rand.Read(idRaw[:]); err != nil {
		return CreatedToken{}, fmt.Errorf("hostproxy: generate token id: %w", err)
	}
	secret := tokenPrefix + base64.RawURLEncoding.EncodeToString(secretRaw[:])
	now := m.now().UTC()
	tok := Token{ID: "ht_" + hex.EncodeToString(idRaw[:]), Name: strings.TrimSpace(name), ReadOnly: readOnly, CreatedAt: now}
	if tok.Name == "" {
		tok.Name = tok.ID
	}
	if ttl > 0 {
		exp := now.Add(ttl)
		tok.ExpiresAt = &exp
	}
	m.mu.Lock()
	m.seq++
	m.tokens[tok.ID] = &tokenEntry{token: tok, hash: sha256.Sum256([]byte(secret)), seq: m.seq}
	m.mu.Unlock()
	return CreatedToken{Token: tok, Secret: secret}, nil
}

func (m *TokenManager) List() []Token {
	m.mu.Lock()
	entries := make([]*tokenEntry, 0, len(m.tokens))
	for _, e := range m.tokens {
		entries = append(entries, e)
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].seq < entries[j].seq })
	out := make([]Token, len(entries))
	for i, e := range entries {
		out[i] = e.token
	}
	m.mu.Unlock()
	return out
}

func (m *TokenManager) Revoke(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	e, ok := m.tokens[id]
	if !ok {
		return ErrTokenNotFound
	}
	e.token.Revoked = true
	return nil
}

func (m *TokenManager) Authenticate(secret string) (Token, error) {
	if !strings.HasPrefix(secret, tokenPrefix) {
		return Token{}, ErrInvalidToken
	}
	hash := sha256.Sum256([]byte(secret))
	m.mu.Lock()
	var found *tokenEntry
	for _, e := range m.tokens {
		if subtle.ConstantTimeCompare(e.hash[:], hash[:]) == 1 {
			found = e
		}
	}
	var tok Token
	if found != nil {
		tok = found.token
	}
	m.mu.Unlock()
	if found == nil {
		return Token{}, ErrInvalidToken
	}
	return tok, m.validate(tok)
}

func (m *TokenManager) status(id string) (Token, error) {
	m.mu.Lock()
	e, ok := m.tokens[id]
	var tok Token
	if ok {
		tok = e.token
	}
	m.mu.Unlock()
	if !ok {
		return Token{}, ErrTokenNotFound
	}
	return tok, m.validate(tok)
}

func (m *TokenManager) validate(tok Token) error {
	if tok.Revoked {
		return ErrTokenRevoked
	}
	if tok.ExpiresAt != nil && !m.now().Before(*tok.ExpiresAt) {
		return ErrTokenExpired
	}
	return nil
}

type TokenFile struct {
	URL       string     `json:"url"`
	Token     string     `json:"token"`
	ID        string     `json:"id"`
	Name      string     `json:"name,omitempty"`
	ReadOnly  bool       `json:"readOnly"`
	ExpiresAt *time.Time `json:"expiresAt,omitempty"`
}

func WriteTokenFile(path string, tf TokenFile) error {
	data, err := json.MarshalIndent(tf, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".hosttoken-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(append(data, '\n')); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

func ReadTokenFile(path string) (TokenFile, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return TokenFile{}, err
	}
	var tf TokenFile
	if err := json.Unmarshal(data, &tf); err != nil {
		return TokenFile{}, fmt.Errorf("hostproxy: parse token file: %w", err)
	}
	if strings.TrimSpace(tf.URL) == "" || strings.TrimSpace(tf.Token) == "" {
		return TokenFile{}, fmt.Errorf("hostproxy: token file needs url and token")
	}
	return tf, nil
}
