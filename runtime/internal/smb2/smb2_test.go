package smb2

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"io"
	"net"
	"strings"
	"testing"
	"time"

	"supadrive/internal/posixfs"
)

const (
	testUser     = "sdabcdef012345"
	testPassword = "secret-for-tests"
)

type testClient struct {
	t         *testing.T
	nc        net.Conn
	msgID     uint64
	sessionID uint64
	treeID    uint32
	signKey   []byte
}

func newEngine(t *testing.T, mem *memBackend, readOnly bool) *posixfs.Engine {
	t.Helper()
	e, err := posixfs.New(posixfs.Options{Backend: mem, CacheDir: t.TempDir(), CaseSensitive: true, FileSpaceID: "s-smb",
		ReadOnly: readOnly, FlushInterval: -1, PollInterval: -1, InlineMaxBytes: 8 << 20})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = e.Close() })
	return e
}

func startServer(t *testing.T, e *posixfs.Engine) *Server {
	t.Helper()
	s, err := NewServer(Options{Engine: e, User: testUser, Password: testPassword})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Listen("127.0.0.1:0"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

func dial(t *testing.T, s *Server) *testClient {
	t.Helper()
	nc, err := net.Dial("tcp", s.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	_ = nc.SetDeadline(time.Now().Add(20 * time.Second))
	t.Cleanup(func() { _ = nc.Close() })
	return &testClient{t: t, nc: nc}
}

func (c *testClient) send(frame []byte) [][]byte {
	c.t.Helper()
	pkt := []byte{0, byte(len(frame) >> 16), byte(len(frame) >> 8), byte(len(frame))}
	if _, err := c.nc.Write(append(pkt, frame...)); err != nil {
		c.t.Fatal(err)
	}
	var lenBuf [4]byte
	if _, err := io.ReadFull(c.nc, lenBuf[:]); err != nil {
		c.t.Fatal(err)
	}
	resp := make([]byte, int(lenBuf[1])<<16|int(lenBuf[2])<<8|int(lenBuf[3]))
	if _, err := io.ReadFull(c.nc, resp); err != nil {
		c.t.Fatal(err)
	}
	var out [][]byte
	for {
		next := binary.LittleEndian.Uint32(resp[20:])
		if next == 0 {
			return append(out, resp)
		}
		if next%8 != 0 {
			c.t.Fatalf("compound response not 8-byte aligned: %d", next)
		}
		out = append(out, resp[:next])
		resp = resp[next:]
	}
}

func (c *testClient) msg(cmd uint16, body []byte, related bool) []byte {
	h := header{Command: cmd, Credits: 1, MessageID: c.msgID, SessionID: c.sessionID, TreeID: c.treeID}
	c.msgID++
	if related {
		h.Flags |= flagRelated
		h.SessionID = ^uint64(0)
		h.TreeID = ^uint32(0)
	}
	return append(h.encode(), body...)
}

func compound(msgs ...[]byte) []byte {
	var out []byte
	for i, m := range msgs {
		if i < len(msgs)-1 {
			padded := align8(len(m))
			m = append(m, make([]byte, padded-len(m))...)
			binary.LittleEndian.PutUint32(m[20:], uint32(padded))
		}
		out = append(out, m...)
	}
	return out
}

func (c *testClient) call(cmd uint16, body []byte) []byte {
	c.t.Helper()
	return c.send(c.msg(cmd, body, false))[0]
}

func status(resp []byte) uint32 {
	return binary.LittleEndian.Uint32(resp[8:])
}

func respBody(resp []byte) []byte {
	return resp[headerSize:]
}

func expectStatus(t *testing.T, resp []byte, want uint32) {
	t.Helper()
	if got := status(resp); got != want {
		t.Fatalf("command 0x%x status = 0x%08x, want 0x%08x", binary.LittleEndian.Uint16(resp[12:]), got, want)
	}
}

func negotiateBody(dialects ...uint16) []byte {
	b := make([]byte, 36)
	binary.LittleEndian.PutUint16(b[0:], 36)
	binary.LittleEndian.PutUint16(b[2:], uint16(len(dialects)))
	binary.LittleEndian.PutUint16(b[4:], securityEnabled)
	for _, d := range dialects {
		b = binary.LittleEndian.AppendUint16(b, d)
	}
	return b
}

func sessionSetupBody(blob []byte, securityMode byte) []byte {
	b := make([]byte, 24)
	binary.LittleEndian.PutUint16(b[0:], 25)
	b[3] = securityMode
	binary.LittleEndian.PutUint16(b[12:], headerSize+24)
	binary.LittleEndian.PutUint16(b[14:], uint16(len(blob)))
	return append(b, blob...)
}

func ntlmNegotiateMsg() []byte {
	b := make([]byte, 32)
	copy(b, ntlmSignature)
	binary.LittleEndian.PutUint32(b[8:], 1)
	binary.LittleEndian.PutUint32(b[12:], ntlmNegotiateUnicode|ntlmExtendedSecurity|ntlmNegotiateSign|ntlmNegotiate128)
	return b
}

func ntlmAuthenticateMsg(challenge []byte, user, password string) ([]byte, []byte) {
	var serverChallenge [8]byte
	copy(serverChallenge[:], challenge[24:32])
	info, _ := ntlmField(challenge, 40)
	blob := []byte{1, 1, 0, 0, 0, 0, 0, 0}
	blob = binary.LittleEndian.AppendUint64(blob, filetime(time.Now()))
	blob = append(blob, []byte("clientch")...)
	blob = append(blob, 0, 0, 0, 0)
	blob = append(append(blob, info...), 0, 0, 0, 0)
	key := ntowfV2(password, user, "")
	nt := append(hmacMD5(key, serverChallenge[:], blob), blob...)
	fields := [][]byte{make([]byte, 24), nt, nil, encodeUTF16(user), encodeUTF16("WS")}
	b := make([]byte, 64)
	copy(b, ntlmSignature)
	binary.LittleEndian.PutUint32(b[8:], 3)
	binary.LittleEndian.PutUint32(b[60:], ntlmNegotiateUnicode|ntlmExtendedSecurity)
	for i, f := range fields {
		at := 12 + 8*i
		binary.LittleEndian.PutUint16(b[at:], uint16(len(f)))
		binary.LittleEndian.PutUint16(b[at+2:], uint16(len(f)))
		binary.LittleEndian.PutUint32(b[at+4:], uint32(len(b)))
		b = append(b, f...)
	}
	binary.LittleEndian.PutUint32(b[52+4:], uint32(len(b)))
	return b, hmacMD5(key, nt[:16])
}

func spnegoWrap(token []byte, initial bool) []byte {
	if initial {
		return der(0x60, oidSPNEGO, der(0xA0, der(0x30, der(0xA0, der(0x30, oidNTLMSSP)), der(0xA2, der(0x04, token)))))
	}
	return der(0xA1, der(0x30, der(0xA2, der(0x04, token))))
}

func (c *testClient) negotiate() {
	c.t.Helper()
	resp := c.call(cmdNegotiate, negotiateBody(dialect202, dialect210, 0x0300))
	expectStatus(c.t, resp, statusSuccess)
	if d := binary.LittleEndian.Uint16(respBody(resp)[4:]); d != dialect210 {
		c.t.Fatalf("dialect = 0x%x", d)
	}
}

func (c *testClient) login(user, password string, spnego bool, securityMode byte) uint32 {
	c.t.Helper()
	first := ntlmNegotiateMsg()
	if spnego {
		first = spnegoWrap(first, true)
	}
	resp := c.call(cmdSessionSetup, sessionSetupBody(first, securityMode))
	expectStatus(c.t, resp, statusMoreProcessingRequired)
	c.sessionID = binary.LittleEndian.Uint64(resp[40:])
	if c.sessionID == 0 {
		c.t.Fatal("session id is zero")
	}
	b := respBody(resp)
	blob := b[8 : 8+binary.LittleEndian.Uint16(b[6:])]
	if spnego != (blob[0] == 0xA1) {
		c.t.Fatalf("spnego wrapping mismatch: first byte 0x%x", blob[0])
	}
	challenge := blob[bytes.Index(blob, ntlmSignature):]
	if ntlmMessageType(challenge) != 2 {
		c.t.Fatal("expected NTLM challenge")
	}
	auth, signKey := ntlmAuthenticateMsg(challenge, user, password)
	c.signKey = signKey
	if spnego {
		auth = spnegoWrap(auth, false)
	}
	resp = c.call(cmdSessionSetup, sessionSetupBody(auth, securityMode))
	return status(resp)
}

func (c *testClient) connect(share string) uint32 {
	c.t.Helper()
	name := encodeUTF16(`\\127.0.0.1\` + share)
	b := make([]byte, 8)
	binary.LittleEndian.PutUint16(b[0:], 9)
	binary.LittleEndian.PutUint16(b[4:], headerSize+8)
	binary.LittleEndian.PutUint16(b[6:], uint16(len(name)))
	resp := c.call(cmdTreeConnect, append(b, name...))
	if status(resp) == statusSuccess {
		c.treeID = binary.LittleEndian.Uint32(resp[36:])
	}
	return status(resp)
}

func ready(t *testing.T, s *Server) *testClient {
	t.Helper()
	c := dial(t, s)
	c.negotiate()
	if st := c.login(testUser, testPassword, true, securityEnabled); st != statusSuccess {
		t.Fatalf("login status 0x%08x", st)
	}
	if st := c.connect(DefaultShare); st != statusSuccess {
		t.Fatalf("tree connect status 0x%08x", st)
	}
	return c
}

var relatedFID = bytes.Repeat([]byte{0xFF}, 16)

func createBody(name string, disposition, options, access uint32, contexts ...string) []byte {
	n := encodeUTF16(strings.ReplaceAll(name, "/", `\`))
	b := make([]byte, 56)
	binary.LittleEndian.PutUint16(b[0:], 57)
	binary.LittleEndian.PutUint32(b[24:], access)
	binary.LittleEndian.PutUint32(b[32:], 7)
	binary.LittleEndian.PutUint32(b[36:], disposition)
	binary.LittleEndian.PutUint32(b[40:], options)
	binary.LittleEndian.PutUint16(b[44:], headerSize+56)
	binary.LittleEndian.PutUint16(b[46:], uint16(len(n)))
	b = append(b, n...)
	if len(contexts) == 0 {
		return b
	}
	b = append(b, make([]byte, align8(len(b))-len(b))...)
	start := len(b)
	var ctx []byte
	last := -1
	for _, name := range append(contexts, "AAPL") {
		at := align8(len(ctx))
		ctx = append(ctx, make([]byte, at-len(ctx))...)
		if last >= 0 {
			binary.LittleEndian.PutUint32(ctx[last:], uint32(at-last))
		}
		e := make([]byte, 24)
		binary.LittleEndian.PutUint16(e[4:], 16)
		binary.LittleEndian.PutUint16(e[6:], 4)
		copy(e[16:], name)
		if name == "AAPL" {
			binary.LittleEndian.PutUint16(e[10:], 24)
			binary.LittleEndian.PutUint32(e[12:], 8)
			e = append(e, 1, 0, 0, 0, 0, 0, 0, 0)
		}
		ctx = append(ctx, e...)
		last = at
	}
	binary.LittleEndian.PutUint32(b[48:], uint32(headerSize+start))
	binary.LittleEndian.PutUint32(b[52:], uint32(len(ctx)))
	return append(b, ctx...)
}

func fidBody(size, structSize int, at int, fid []byte) []byte {
	b := make([]byte, size)
	binary.LittleEndian.PutUint16(b[0:], uint16(structSize))
	copy(b[at:], fid)
	return b
}

func writeBody(fid []byte, off uint64, data []byte) []byte {
	b := fidBody(48, 49, 16, fid)
	binary.LittleEndian.PutUint16(b[2:], headerSize+48)
	binary.LittleEndian.PutUint32(b[4:], uint32(len(data)))
	binary.LittleEndian.PutUint64(b[8:], off)
	return append(b, data...)
}

func readBody(fid []byte, off uint64, length uint32) []byte {
	b := fidBody(49, 49, 16, fid)
	binary.LittleEndian.PutUint32(b[4:], length)
	binary.LittleEndian.PutUint64(b[8:], off)
	return b
}

func closeBody(fid []byte, flags uint16) []byte {
	b := fidBody(24, 24, 8, fid)
	binary.LittleEndian.PutUint16(b[2:], flags)
	return b
}

func queryDirBody(fid []byte, class, flags byte, pattern string, outLen uint32) []byte {
	p := encodeUTF16(pattern)
	b := fidBody(32, 33, 8, fid)
	b[2], b[3] = class, flags
	binary.LittleEndian.PutUint16(b[24:], headerSize+32)
	binary.LittleEndian.PutUint16(b[26:], uint16(len(p)))
	binary.LittleEndian.PutUint32(b[28:], outLen)
	return append(b, p...)
}

func queryInfoBody(fid []byte, infoType, class byte, outLen uint32) []byte {
	b := fidBody(40, 41, 24, fid)
	b[2], b[3] = infoType, class
	binary.LittleEndian.PutUint32(b[4:], outLen)
	return b
}

func setInfoBody(fid []byte, class byte, data []byte) []byte {
	b := fidBody(32, 33, 16, fid)
	b[2], b[3] = 1, class
	binary.LittleEndian.PutUint32(b[4:], uint32(len(data)))
	binary.LittleEndian.PutUint16(b[8:], headerSize+32)
	return append(b, data...)
}

func (c *testClient) open(name string, disposition, options, access uint32) []byte {
	c.t.Helper()
	resp := c.call(cmdCreate, createBody(name, disposition, options, access))
	expectStatus(c.t, resp, statusSuccess)
	return append([]byte(nil), respBody(resp)[64:80]...)
}

func (c *testClient) closeFile(fid []byte) {
	c.t.Helper()
	expectStatus(c.t, c.call(cmdClose, closeBody(fid, 0)), statusSuccess)
}

func (c *testClient) readAll(name string) (string, uint32) {
	c.t.Helper()
	rs := c.send(compound(
		c.msg(cmdCreate, createBody(name, dispOpen, optNonDirectoryFile, 0x00120089), false),
		c.msg(cmdRead, readBody(relatedFID, 0, 4096), true),
		c.msg(cmdClose, closeBody(relatedFID, 0), true),
	))
	if len(rs) != 3 {
		c.t.Fatalf("compound read returned %d responses", len(rs))
	}
	if status(rs[1]) != statusSuccess {
		return "", status(rs[1])
	}
	b := respBody(rs[1])
	return string(b[16 : 16+binary.LittleEndian.Uint32(b[4:])]), statusSuccess
}

type dirEntry struct {
	name string
	size uint64
	ino  uint64
	attr uint32
}

func parseIDBoth(buf []byte) []dirEntry {
	var out []dirEntry
	for {
		nameLen := binary.LittleEndian.Uint32(buf[60:])
		out = append(out, dirEntry{
			name: decodeUTF16(buf[104 : 104+nameLen]),
			size: binary.LittleEndian.Uint64(buf[40:]),
			attr: binary.LittleEndian.Uint32(buf[56:]),
			ino:  binary.LittleEndian.Uint64(buf[96:]),
		})
		next := binary.LittleEndian.Uint32(buf)
		if next == 0 {
			return out
		}
		buf = buf[next:]
	}
}

func (c *testClient) list(fid []byte, flags byte, pattern string, outLen uint32) ([]dirEntry, uint32) {
	c.t.Helper()
	resp := c.call(cmdQueryDirectory, queryDirBody(fid, 37, flags, pattern, outLen))
	if status(resp) != statusSuccess {
		return nil, status(resp)
	}
	b := respBody(resp)
	return parseIDBoth(b[8 : 8+binary.LittleEndian.Uint32(b[4:])]), statusSuccess
}

func names(entries []dirEntry) []string {
	out := make([]string, len(entries))
	for i, e := range entries {
		out[i] = e.name
	}
	return out
}

func TestMD4AndNTOWFv2Vectors(t *testing.T) {
	sum := md4Sum([]byte("abc"))
	if got := hex.EncodeToString(sum[:]); got != "a448017aaf21d8525fc10ae87aa6729d" {
		t.Fatalf("md4(abc) = %s", got)
	}
	sum = md4Sum(encodeUTF16("Password"))
	if got := hex.EncodeToString(sum[:]); got != "a4f49c406510bdcab6824ee7c30fd852" {
		t.Fatalf("NT hash = %s", got)
	}
	got := hex.EncodeToString(ntowfV2("Password", "User", "Domain"))
	if got != "0c868a403bfd7a93a3001ef22ef02e3f" {
		t.Fatalf("NTOWFv2 = %s", got)
	}
}

func TestNegotiateSMB1ThenSMB2(t *testing.T) {
	s := startServer(t, newEngine(t, newMemBackend(), false))
	c := dial(t, s)
	smb1 := append([]byte{0xFF, 'S', 'M', 'B', 0x72}, make([]byte, 27)...)
	smb1 = append(smb1, []byte("\x02NT LM 0.12\x00\x02SMB 2.002\x00\x02SMB 2.???\x00")...)
	resp := c.send(smb1)[0]
	expectStatus(t, resp, statusSuccess)
	b := respBody(resp)
	if d := binary.LittleEndian.Uint16(b[4:]); d != dialectWildcard {
		t.Fatalf("smb1 negotiate dialect = 0x%x", d)
	}
	if mode := binary.LittleEndian.Uint16(b[2:]); mode != securityEnabled {
		t.Fatalf("security mode = %d", mode)
	}
	for _, at := range []int{28, 32, 36} {
		if v := binary.LittleEndian.Uint32(b[at:]); v != maxIOSize {
			t.Fatalf("max size at %d = %d", at, v)
		}
	}
	c.msgID = 1
	resp = c.call(cmdNegotiate, negotiateBody(dialect202))
	expectStatus(t, resp, statusSuccess)
	if d := binary.LittleEndian.Uint16(respBody(resp)[4:]); d != dialect202 {
		t.Fatalf("dialect = 0x%x", d)
	}
	if credits := binary.LittleEndian.Uint16(resp[14:]); credits < minCreditGrant {
		t.Fatalf("credits = %d", credits)
	}
	c.negotiate()
}

func TestSessionSetupAuth(t *testing.T) {
	s := startServer(t, newEngine(t, newMemBackend(), false))
	cases := []struct {
		name, user, password string
		spnego               bool
		want                 uint32
	}{
		{"spnego", testUser, testPassword, true, statusSuccess},
		{"raw", strings.ToUpper(testUser), testPassword, false, statusSuccess},
		{"wrong user", "intruder", testPassword, true, statusLogonFailure},
		{"wrong password", testUser, "guess", true, statusLogonFailure},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c := dial(t, s)
			c.negotiate()
			if got := c.login(tc.user, tc.password, tc.spnego, securityEnabled); got != tc.want {
				t.Fatalf("status = 0x%08x, want 0x%08x", got, tc.want)
			}
			want := statusSuccess
			if tc.want != statusSuccess {
				want = statusUserSessionDeleted
			}
			if got := c.connect(DefaultShare); got != want {
				t.Fatalf("tree connect = 0x%08x, want 0x%08x", got, want)
			}
		})
	}
}

func TestSignedRequestsGetSignedResponses(t *testing.T) {
	s := startServer(t, newEngine(t, newMemBackend(), false))
	c := dial(t, s)
	c.negotiate()
	if st := c.login(testUser, testPassword, true, securityEnabled|signingRequired); st != statusSuccess {
		t.Fatalf("login = 0x%08x", st)
	}
	resp := c.call(cmdEcho, []byte{4, 0, 0, 0})
	if binary.LittleEndian.Uint32(resp[16:])&flagSigned == 0 {
		t.Fatal("echo response is not signed")
	}
	sig := append([]byte(nil), resp[48:64]...)
	clear(resp[48:64])
	m := hmac.New(sha256.New, c.signKey)
	m.Write(resp)
	if !bytes.Equal(sig, m.Sum(nil)[:16]) {
		t.Fatal("bad response signature")
	}
}

func TestTreeConnectShares(t *testing.T) {
	s := startServer(t, newEngine(t, newMemBackend(), false))
	c := dial(t, s)
	c.negotiate()
	c.login(testUser, testPassword, true, securityEnabled)
	if st := c.connect("IPC$"); st != statusSuccess {
		t.Fatalf("IPC$ = 0x%08x", st)
	}
	if st := c.connect("nope"); st != statusBadNetworkName {
		t.Fatalf("unknown share = 0x%08x", st)
	}
	name := encodeUTF16(`\\127.0.0.1\drive`)
	b := make([]byte, 8)
	binary.LittleEndian.PutUint16(b[0:], 9)
	binary.LittleEndian.PutUint16(b[4:], headerSize+8)
	binary.LittleEndian.PutUint16(b[6:], uint16(len(name)))
	resp := c.call(cmdTreeConnect, append(b, name...))
	expectStatus(t, resp, statusSuccess)
	body := respBody(resp)
	if body[2] != 0x01 || binary.LittleEndian.Uint32(body[12:]) != accessFullRW {
		t.Fatalf("disk share type=%d access=0x%x", body[2], binary.LittleEndian.Uint32(body[12:]))
	}
	c.treeID = binary.LittleEndian.Uint32(resp[36:])
	expectStatus(t, c.call(cmdTreeDisconnect, []byte{4, 0, 0, 0}), statusSuccess)
	expectStatus(t, c.call(cmdCreate, createBody("x", dispOpen, 0, 0x80)), statusNetworkNameDeleted)
}

func TestFileOperations(t *testing.T) {
	mem := newMemBackend()
	e := newEngine(t, mem, false)
	s := startServer(t, e)
	c := ready(t, s)

	rs := c.send(compound(
		c.msg(cmdCreate, createBody("docs/hello.txt", dispCreate, optNonDirectoryFile, 0x0012019F), false),
		c.msg(cmdWrite, writeBody(relatedFID, 0, []byte("hello world")), true),
		c.msg(cmdClose, closeBody(relatedFID, closeFlagPostQuery), true),
	))
	expectStatus(t, rs[0], statusObjectPathNotFound)
	expectStatus(t, rs[1], statusObjectPathNotFound)
	expectStatus(t, rs[2], statusObjectPathNotFound)

	dir := c.open("docs", dispCreate, optDirectoryFile, 0x00100081)
	c.closeFile(dir)

	rs = c.send(compound(
		c.msg(cmdCreate, createBody("docs/hello.txt", dispCreate, optNonDirectoryFile, 0x0012019F, "MxAc", "QFid"), false),
		c.msg(cmdWrite, writeBody(relatedFID, 0, []byte("hello world")), true),
		c.msg(cmdClose, closeBody(relatedFID, closeFlagPostQuery), true),
	))
	if len(rs) != 3 {
		t.Fatalf("got %d responses", len(rs))
	}
	for _, r := range rs {
		expectStatus(t, r, statusSuccess)
	}
	cb := respBody(rs[0])
	if action := binary.LittleEndian.Uint32(cb[4:]); action != 2 {
		t.Fatalf("create action = %d", action)
	}
	ctxLen := binary.LittleEndian.Uint32(cb[84:])
	ctxs := parseCreateContexts(rs[0][binary.LittleEndian.Uint32(cb[80:]) : binary.LittleEndian.Uint32(cb[80:])+ctxLen])
	if !ctxs["MxAc"] || !ctxs["QFid"] || ctxs["AAPL"] {
		t.Fatalf("create contexts = %v", ctxs)
	}
	if n := binary.LittleEndian.Uint32(respBody(rs[1])[4:]); n != 11 {
		t.Fatalf("wrote %d bytes", n)
	}
	closeResp := respBody(rs[2])
	if binary.LittleEndian.Uint16(closeResp[2:]) != closeFlagPostQuery || binary.LittleEndian.Uint64(closeResp[48:]) != 11 {
		t.Fatalf("close post-query = %x", closeResp)
	}

	if got, st := c.readAll("docs/hello.txt"); st != statusSuccess || got != "hello world" {
		t.Fatalf("read = %q 0x%08x", got, st)
	}
	fid := c.open("docs/hello.txt", dispOpen, 0, 0x00120089)
	expectStatus(t, c.call(cmdRead, readBody(fid, 11, 10)), statusEndOfFile)
	c.closeFile(fid)

	expectStatus(t, c.call(cmdCreate, createBody("docs/hello.txt", dispCreate, 0, 0x0012019F)), statusObjectNameCollision)
	expectStatus(t, c.call(cmdCreate, createBody("docs/missing.txt", dispOpen, 0, 0x00120089)), statusObjectNameNotFound)
	expectStatus(t, c.call(cmdCreate, createBody("docs", dispOpen, optNonDirectoryFile, 0x00120089)), statusFileIsADirectory)
	expectStatus(t, c.call(cmdCreate, createBody("docs/hello.txt", dispOpen, optDirectoryFile, 0x00120089)), statusNotADirectory)
	expectStatus(t, c.call(cmdCreate, createBody("docs/hello.txt:com.apple.ResourceFork", dispOpen, 0, 0x00120089)), statusObjectNameNotFound)

	for i := 0; i < 5; i++ {
		f := c.open("docs/n"+string(rune('a'+i))+".md", dispOverwriteIf, 0, 0x0012019F)
		c.closeFile(f)
	}

	dir = c.open("docs", dispOpen, optDirectoryFile, 0x00100081)
	all, st := c.list(dir, 0, "*", 65536)
	if st != statusSuccess {
		t.Fatalf("query dir 0x%08x", st)
	}
	if got := strings.Join(names(all), ","); got != ".,..,hello.txt,na.md,nb.md,nc.md,nd.md,ne.md" {
		t.Fatalf("listing = %s", got)
	}
	for _, ent := range all {
		if ent.name == "hello.txt" && (ent.size != 11 || ent.ino == 0 || ent.attr != attrNormal) {
			t.Fatalf("hello entry = %+v", ent)
		}
		if ent.name == "." && ent.attr != attrDirectory {
			t.Fatalf("dot entry = %+v", ent)
		}
	}
	if _, st := c.list(dir, 0, "*", 65536); st != statusNoMoreFiles {
		t.Fatalf("second query = 0x%08x", st)
	}
	var paged []string
	flags := byte(queryRestartScans)
	for {
		page, st := c.list(dir, flags, "n?.md", 230)
		flags = 0
		if st == statusNoMoreFiles {
			break
		}
		if st != statusSuccess || len(page) == 0 || len(page) > 2 {
			t.Fatalf("page status 0x%08x len %d", st, len(page))
		}
		paged = append(paged, names(page)...)
	}
	if got := strings.Join(paged, ","); got != "na.md,nb.md,nc.md,nd.md,ne.md" {
		t.Fatalf("paged = %s", got)
	}
	single, _ := c.list(dir, queryRestartScans|queryReturnSingle, "*.txt", 65536)
	if len(single) != 1 || single[0].name != "hello.txt" {
		t.Fatalf("single = %v", names(single))
	}
	if _, st := c.list(dir, queryReopen, "zzz*", 65536); st != statusNoSuchFile {
		t.Fatalf("no match = 0x%08x", st)
	}
	resp := c.call(cmdQueryDirectory, queryDirBody(dir, 12, queryRestartScans, "hello.txt", 1024))
	expectStatus(t, resp, statusSuccess)
	if nb := respBody(resp)[8:]; decodeUTF16(nb[12:12+binary.LittleEndian.Uint32(nb[8:])]) != "hello.txt" {
		t.Fatal("names information mismatch")
	}
	c.closeFile(dir)

	fid = c.open("docs/hello.txt", dispOpen, 0, 0x0012019F)
	info := func(infoType, class byte, outLen uint32) ([]byte, uint32) {
		resp := c.call(cmdQueryInfo, queryInfoBody(fid, infoType, class, outLen))
		b := respBody(resp)
		if status(resp) != statusSuccess && status(resp) != statusBufferOverflow {
			return nil, status(resp)
		}
		return b[8 : 8+binary.LittleEndian.Uint32(b[4:])], status(resp)
	}
	std, _ := info(1, 5, 1024)
	if binary.LittleEndian.Uint64(std[8:]) != 11 || std[21] != 0 {
		t.Fatalf("standard = %x", std)
	}
	all18, _ := info(1, 18, 4096)
	if decodeUTF16(all18[100:]) != `\docs\hello.txt` || binary.LittleEndian.Uint64(all18[48:]) != 11 {
		t.Fatalf("all info = %x", all18)
	}
	if _, st := info(1, 18, 40); st != statusBufferOverflow {
		t.Fatalf("truncated all info = 0x%08x", st)
	}
	if _, st := info(1, 5, 4); st != statusInfoLengthMismatch {
		t.Fatalf("short standard = 0x%08x", st)
	}
	stream, _ := info(1, 22, 1024)
	if decodeUTF16(stream[24:]) != "::$DATA" {
		t.Fatalf("stream = %x", stream)
	}
	for _, class := range []byte{4, 6, 7, 8, 14, 16, 17, 34, 35} {
		if _, st := info(1, class, 1024); st != statusSuccess {
			t.Fatalf("file class %d = 0x%08x", class, st)
		}
	}
	attrInfo, _ := info(2, 5, 1024)
	if binary.LittleEndian.Uint32(attrInfo) != fsCaseSensitiveSearch|fsCasePreservedNames|fsUnicodeOnDisk|fsNamedStreams || decodeUTF16(attrInfo[12:]) != "Supadrive" {
		t.Fatalf("fs attribute = %x", attrInfo)
	}
	for _, class := range []byte{1, 3, 4, 7, 11} {
		if _, st := info(2, class, 1024); st != statusSuccess {
			t.Fatalf("fs class %d = 0x%08x", class, st)
		}
	}
	sd, _ := info(3, 0, 1024)
	if len(sd) != 44 || binary.LittleEndian.Uint16(sd[2:]) != 0x8004 {
		t.Fatalf("security = %x", sd)
	}
	resp = c.call(cmdQueryInfo, queryInfoBody(fid, 3, 0, 8))
	expectStatus(t, resp, statusBufferTooSmall)
	if binary.LittleEndian.Uint32(respBody(resp)[8:]) != 44 {
		t.Fatal("security buffer-too-small size missing")
	}

	eof := binary.LittleEndian.AppendUint64(nil, 5)
	expectStatus(t, c.call(cmdSetInfo, setInfoBody(fid, 20, eof)), statusSuccess)
	alloc := binary.LittleEndian.AppendUint64(nil, 4096)
	expectStatus(t, c.call(cmdSetInfo, setInfoBody(fid, 19, alloc)), statusSuccess)
	mtime := time.Date(2024, 5, 6, 7, 8, 9, 0, time.UTC)
	basic := make([]byte, 40)
	binary.LittleEndian.PutUint64(basic[8:], ^uint64(0))
	binary.LittleEndian.PutUint64(basic[16:], filetime(mtime))
	expectStatus(t, c.call(cmdSetInfo, setInfoBody(fid, 4, basic)), statusSuccess)
	expectStatus(t, c.call(cmdFlush, fidBody(24, 24, 8, fid)), statusSuccess)

	newName := encodeUTF16(`\docs\renamed.txt`)
	ren := make([]byte, 20)
	binary.LittleEndian.PutUint32(ren[16:], uint32(len(newName)))
	expectStatus(t, c.call(cmdSetInfo, setInfoBody(fid, 10, append(ren, newName...))), statusSuccess)
	all18, _ = info(1, 18, 4096)
	if decodeUTF16(all18[100:]) != `\docs\renamed.txt` {
		t.Fatalf("renamed path = %s", decodeUTF16(all18[100:]))
	}
	c.closeFile(fid)

	attr, err := e.ResolvePath(context.Background(), "/docs/renamed.txt")
	if err != nil || attr.Size != 5 || !attr.Mtime.Equal(mtime) {
		t.Fatalf("renamed attr = %+v %v", attr, err)
	}
	if got, _ := c.readAll("docs/renamed.txt"); got != "hello" {
		t.Fatalf("truncated content = %q", got)
	}

	fid = c.open("docs/na.md", dispOpen, 0, 0x0012019F)
	ren = make([]byte, 20)
	target := encodeUTF16(`docs\nb.md`)
	binary.LittleEndian.PutUint32(ren[16:], uint32(len(target)))
	expectStatus(t, c.call(cmdSetInfo, setInfoBody(fid, 10, append(ren, target...))), statusObjectNameCollision)
	ren[0] = 1
	expectStatus(t, c.call(cmdSetInfo, setInfoBody(fid, 10, append(ren, target...))), statusSuccess)
	c.closeFile(fid)

	dir = c.open("docs", dispOpen, optDirectoryFile, 0x00110081)
	expectStatus(t, c.call(cmdSetInfo, setInfoBody(dir, 13, []byte{1})), statusDirectoryNotEmpty)
	expectStatus(t, c.call(cmdFlush, fidBody(24, 24, 8, dir)), statusSuccess)
	c.closeFile(dir)

	fid = c.open("docs/nb.md", dispOpen, 0, 0x00110081)
	expectStatus(t, c.call(cmdSetInfo, setInfoBody(fid, 13, []byte{1})), statusSuccess)
	c.closeFile(fid)
	fid = c.open("docs/nc.md", dispOpen, optDeleteOnClose, 0x00110081)
	c.closeFile(fid)
	for _, gone := range []string{"/docs/nb.md", "/docs/nc.md", "/docs/na.md"} {
		if _, err := e.ResolvePath(context.Background(), gone); err == nil {
			t.Fatalf("%s still exists", gone)
		}
	}

	expectStatus(t, c.call(cmdClose, closeBody(fid, 0)), statusFileClosed)
	expectStatus(t, c.call(cmdLock, fidBody(48, 48, 8, c.open("docs/nd.md", dispOpen, 0, 0x00120089))), statusSuccess)
	expectStatus(t, c.call(cmdChangeNotify, fidBody(32, 32, 8, relatedFID)), statusNotSupported)
	expectStatus(t, c.call(cmdIoctl, fidBody(56, 57, 8, relatedFID)), statusNotSupported)
	expectStatus(t, c.call(cmdLogoff, []byte{4, 0, 0, 0}), statusSuccess)
	expectStatus(t, c.call(cmdEcho, []byte{4, 0, 0, 0}), statusSuccess)
	expectStatus(t, c.call(cmdCreate, createBody("docs", dispOpen, 0, 0x80)), statusUserSessionDeleted)

	if err := e.FlushAll(context.Background()); err != nil {
		t.Fatal(err)
	}
	mem.mu.Lock()
	defer mem.mu.Unlock()
	if got := string(mem.entries["/docs/renamed.txt"].data); got != "hello" {
		t.Fatalf("backend content = %q", got)
	}
}

func TestReadOnlyMount(t *testing.T) {
	mem := newMemBackend()
	mem.putLocked("/readme.txt", "file", []byte("read me"), 0o644)
	s := startServer(t, newEngine(t, mem, true))
	c := dial(t, s)
	c.negotiate()
	c.login(testUser, testPassword, true, securityEnabled)
	name := encodeUTF16(`\\127.0.0.1\drive`)
	b := make([]byte, 8)
	binary.LittleEndian.PutUint16(b[0:], 9)
	binary.LittleEndian.PutUint16(b[4:], headerSize+8)
	binary.LittleEndian.PutUint16(b[6:], uint16(len(name)))
	resp := c.call(cmdTreeConnect, append(b, name...))
	expectStatus(t, resp, statusSuccess)
	if access := binary.LittleEndian.Uint32(respBody(resp)[12:]); access != accessFullReadOnly {
		t.Fatalf("read-only maximal access = 0x%x", access)
	}
	c.treeID = binary.LittleEndian.Uint32(resp[36:])

	if got, st := c.readAll("readme.txt"); st != statusSuccess || got != "read me" {
		t.Fatalf("read = %q 0x%08x", got, st)
	}
	expectStatus(t, c.call(cmdCreate, createBody("new.txt", dispCreate, 0, 0x0012019F)), statusAccessDenied)
	expectStatus(t, c.call(cmdCreate, createBody("readme.txt", dispOpen, 0, 0x0012019F)), statusAccessDenied)
	expectStatus(t, c.call(cmdCreate, createBody("readme.txt", dispOverwriteIf, 0, 0x00120089)), statusAccessDenied)
	fid := c.open("readme.txt", dispOpen, 0, 0x00120089)
	expectStatus(t, c.call(cmdWrite, writeBody(fid, 0, []byte("x"))), statusAccessDenied)
	expectStatus(t, c.call(cmdSetInfo, setInfoBody(fid, 13, []byte{1})), statusAccessDenied)
	expectStatus(t, c.call(cmdSetInfo, setInfoBody(fid, 20, binary.LittleEndian.AppendUint64(nil, 0))), statusAccessDenied)
	c.closeFile(fid)
}

func TestServerCloseStopsConnections(t *testing.T) {
	s := startServer(t, newEngine(t, newMemBackend(), false))
	c := ready(t, s)
	_ = c.open("held.txt", dispCreate, 0, 0x0012019F)
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-s.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("server did not stop")
	}
	if _, err := c.nc.Read(make([]byte, 1)); err == nil {
		t.Fatal("connection still open")
	}
}

func TestNamedStreamsBackedByXattr(t *testing.T) {
	mem := newMemBackend()
	e := newEngine(t, mem, false)
	s := startServer(t, e)
	c := ready(t, s)

	queryData := func(fid []byte, infoType, class byte) []byte {
		t.Helper()
		resp := c.call(cmdQueryInfo, queryInfoBody(fid, infoType, class, 4096))
		expectStatus(t, resp, statusSuccess)
		b := respBody(resp)
		return b[8 : 8+binary.LittleEndian.Uint32(b[4:])]
	}

	root := c.open("", dispOpen, optDirectoryFile, 0x00120089)
	fsAttr := queryData(root, 2, 5)
	if flags := binary.LittleEndian.Uint32(fsAttr[0:]); flags&fsNamedStreams == 0 {
		t.Fatalf("FileFsAttributeInformation missing FILE_NAMED_STREAMS: 0x%x", flags)
	}
	c.closeFile(root)

	doc := c.open("doc.txt", dispCreate, optNonDirectoryFile, 0x0012019F)
	expectStatus(t, c.call(cmdWrite, writeBody(doc, 0, []byte("body"))), statusSuccess)
	c.closeFile(doc)
	dir := c.open("sub", dispCreate, optDirectoryFile, 0x0012019F)
	c.closeFile(dir)

	expectStatus(t, c.call(cmdCreate, createBody("doc.txt:com.apple.provenance:$DATA", dispOpen, 0, 0x00120089)), statusObjectNameNotFound)
	sf := c.open("doc.txt:com.apple.provenance:$DATA", dispCreate, 0, 0x0012019F)
	expectStatus(t, c.call(cmdWrite, writeBody(sf, 0, []byte("prov-data"))), statusSuccess)
	expectStatus(t, c.call(cmdSetInfo, setInfoBody(sf, 20, binary.LittleEndian.AppendUint64(nil, 4))), statusSuccess)
	expectStatus(t, c.call(cmdFlush, fidBody(24, 24, 8, sf)), statusSuccess)
	c.closeFile(sf)

	sf = c.open("doc.txt:com.apple.provenance:$DATA", dispOpen, 0, 0x00120089)
	readResp := c.call(cmdRead, readBody(sf, 0, 64))
	expectStatus(t, readResp, statusSuccess)
	rb := respBody(readResp)
	got := string(readResp[rb[2] : int(rb[2])+int(binary.LittleEndian.Uint32(rb[4:]))])
	if got != "prov" {
		t.Fatalf("stream read = %q, want prov", got)
	}
	std := queryData(sf, 1, 5)
	if sz := binary.LittleEndian.Uint64(std[8:]); sz != 4 {
		t.Fatalf("stream standard size = %d, want 4", sz)
	}
	c.closeFile(sf)

	df := c.open("sub:com.apple.FinderInfo:$DATA", dispOpenIf, 0, 0x0012019F)
	expectStatus(t, c.call(cmdWrite, writeBody(df, 0, []byte("dir-meta"))), statusSuccess)
	c.closeFile(df)

	base := c.open("doc.txt", dispOpen, 0, 0x00120089)
	streamsBuf := queryData(base, 1, 22)
	var streamNames []string
	for off := 0; off < len(streamsBuf); {
		next := int(binary.LittleEndian.Uint32(streamsBuf[off:]))
		nlen := int(binary.LittleEndian.Uint32(streamsBuf[off+4:]))
		streamNames = append(streamNames, decodeUTF16(streamsBuf[off+24:off+24+nlen]))
		if next == 0 {
			break
		}
		off += next
	}
	c.closeFile(base)
	if len(streamNames) != 2 || streamNames[0] != "::$DATA" || streamNames[1] != ":com.apple.provenance:$DATA" {
		t.Fatalf("FileStreamInformation = %v", streamNames)
	}

	sf = c.open("doc.txt:com.apple.provenance:$DATA", dispOpen, 0, 0x00110081)
	expectStatus(t, c.call(cmdSetInfo, setInfoBody(sf, 13, []byte{1})), statusSuccess)
	c.closeFile(sf)
	expectStatus(t, c.call(cmdCreate, createBody("doc.txt:com.apple.provenance:$DATA", dispOpen, 0, 0x00120089)), statusObjectNameNotFound)

	if body, st := c.readAll("doc.txt"); st != statusSuccess || body != "body" {
		t.Fatalf("base file damaged after stream delete: %q 0x%08x", body, st)
	}
	if err := e.FlushAll(context.Background()); err != nil {
		t.Fatal(err)
	}
	mem.mu.Lock()
	defer mem.mu.Unlock()
	for p := range mem.entries {
		if strings.Contains(p, "._") || strings.Contains(p, ":") {
			t.Fatalf("unexpected sidecar or stream object in backend: %s", p)
		}
	}
}
