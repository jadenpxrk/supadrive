package smb2

import (
	"bufio"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"supadrive/internal/posixfs"
)

const (
	DefaultShare = "drive"
	ipcShare     = "IPC$"
	maxFrameSize = 1 << 24
)

type Options struct {
	Engine         *posixfs.Engine
	User           string
	Password       string
	Share          string
	AllowAnonymous bool
}

type Server struct {
	opts        Options
	engine      *posixfs.Engine
	guid        [16]byte
	volumeID    uint64
	started     time.Time
	ctx         context.Context
	cancel      context.CancelFunc
	ln          net.Listener
	mu          sync.Mutex
	conns       map[net.Conn]struct{}
	wg          sync.WaitGroup
	nextSession atomic.Uint64
	nextFile    atomic.Uint64
	done        chan struct{}
	closeOnce   sync.Once
}

func NewCredentials() (user, password string, err error) {
	b := make([]byte, 22)
	if _, err := rand.Read(b); err != nil {
		return "", "", err
	}
	return "sd" + hex.EncodeToString(b[:6]), hex.EncodeToString(b[6:]), nil
}

func NewServer(opts Options) (*Server, error) {
	if opts.Engine == nil {
		return nil, errors.New("smb2: engine is required")
	}
	if !opts.AllowAnonymous && opts.User == "" {
		return nil, errors.New("smb2: user is required")
	}
	if opts.Share == "" {
		opts.Share = DefaultShare
	}
	s := &Server{opts: opts, engine: opts.Engine, started: time.Now(), conns: map[net.Conn]struct{}{}, done: make(chan struct{})}
	var seed [24]byte
	if _, err := rand.Read(seed[:]); err != nil {
		return nil, err
	}
	copy(s.guid[:], seed[:16])
	s.volumeID = le.Uint64(seed[16:])
	s.nextSession.Store(uint64(le.Uint32(seed[16:])) << 16)
	s.ctx, s.cancel = context.WithCancel(context.Background())
	return s, nil
}

func (s *Server) Listen(addr string) error {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	s.ln = ln
	s.wg.Add(1)
	go s.acceptLoop()
	return nil
}

func (s *Server) Addr() *net.TCPAddr {
	return s.ln.Addr().(*net.TCPAddr)
}

func (s *Server) Done() <-chan struct{} {
	return s.done
}

func (s *Server) Close() error {
	var err error
	s.closeOnce.Do(func() {
		s.cancel()
		if s.ln != nil {
			err = s.ln.Close()
		}
		s.mu.Lock()
		for c := range s.conns {
			_ = c.Close()
		}
		s.mu.Unlock()
		s.wg.Wait()
		close(s.done)
	})
	return err
}

func (s *Server) acceptLoop() {
	defer s.wg.Done()
	for {
		nc, err := s.ln.Accept()
		if err != nil {
			return
		}
		s.mu.Lock()
		if s.ctx.Err() != nil {
			s.mu.Unlock()
			_ = nc.Close()
			return
		}
		s.conns[nc] = struct{}{}
		s.wg.Add(1)
		s.mu.Unlock()
		go func() {
			defer s.wg.Done()
			c := &conn{s: s, nc: nc, sessions: map[uint64]*session{}}
			c.serve()
			s.mu.Lock()
			delete(s.conns, nc)
			s.mu.Unlock()
			c.releaseAll()
			_ = nc.Close()
		}()
	}
}

type conn struct {
	s        *Server
	nc       net.Conn
	dialect  uint16
	sessions map[uint64]*session
}

type session struct {
	id         uint64
	authed     bool
	spnego     bool
	challenge  [8]byte
	signingKey []byte
	signing    bool
	trees      map[uint32]*tree
	nextTree   uint32
	opens      map[[16]byte]*openFile
}

type tree struct {
	id  uint32
	ipc bool
}

type chainState struct {
	sessionID uint64
	treeID    uint32
	fileID    [16]byte
	status    uint32
}

type request struct {
	hdr     header
	msg     []byte
	body    []byte
	related bool
	chain   *chainState
	sess    *session
	tree    *tree
	resp    header
}

type response struct {
	hdr  header
	body []byte
	key  []byte
}

func (c *conn) serve() {
	r := bufio.NewReader(c.nc)
	var lenBuf [4]byte
	for {
		if _, err := io.ReadFull(r, lenBuf[:]); err != nil {
			return
		}
		n := int(lenBuf[1])<<16 | int(lenBuf[2])<<8 | int(lenBuf[3])
		if lenBuf[0] != 0 || n > maxFrameSize {
			return
		}
		frame := make([]byte, n)
		if _, err := io.ReadFull(r, frame); err != nil {
			return
		}
		out := c.handleFrame(frame)
		if len(out) == 0 {
			continue
		}
		pkt := make([]byte, 4, 4+len(out))
		pkt[1], pkt[2], pkt[3] = byte(len(out)>>16), byte(len(out)>>8), byte(len(out))
		if _, err := c.nc.Write(append(pkt, out...)); err != nil {
			return
		}
	}
}

func (c *conn) releaseAll() {
	for _, sess := range c.sessions {
		c.closeOpens(sess)
	}
}

func (c *conn) handleFrame(frame []byte) []byte {
	if len(frame) >= 5 && string(frame[:4]) == string(smb1Magic) {
		if frame[4] != 0x72 {
			return nil
		}
		return c.smb1Negotiate(frame)
	}
	var out []*response
	chain := &chainState{}
	for off := 0; off < len(frame); {
		msg := frame[off:]
		h, err := parseHeader(msg)
		if err != nil {
			break
		}
		if h.NextCommand != 0 {
			if int(h.NextCommand) < headerSize || int(h.NextCommand) > len(msg) {
				break
			}
			msg = msg[:h.NextCommand]
		}
		if r := c.dispatch(h, msg, chain); r != nil {
			out = append(out, r)
		}
		if h.NextCommand == 0 {
			break
		}
		off += int(h.NextCommand)
	}
	return joinResponses(out)
}

func joinResponses(rs []*response) []byte {
	var buf []byte
	for i, r := range rs {
		msg := append(r.hdr.encode(), r.body...)
		if i < len(rs)-1 {
			padded := align8(len(msg))
			msg = append(msg, make([]byte, padded-len(msg))...)
			le.PutUint32(msg[20:], uint32(padded))
		}
		if r.key != nil {
			signMessage(r.key, msg)
		}
		buf = append(buf, msg...)
	}
	return buf
}

func signMessage(key, msg []byte) {
	le.PutUint32(msg[16:], le.Uint32(msg[16:])|flagSigned)
	clear(msg[48:64])
	m := hmac.New(sha256.New, key)
	m.Write(msg)
	copy(msg[48:64], m.Sum(nil))
}

func (c *conn) dispatch(h header, msg []byte, chain *chainState) *response {
	if h.Command == cmdCancel {
		return nil
	}
	req := &request{hdr: h, msg: msg, body: msg[headerSize:], related: h.Flags&flagRelated != 0, chain: chain}
	if req.related {
		req.hdr.SessionID = chain.sessionID
		req.hdr.TreeID = chain.treeID
	}
	credits := h.Credits
	if credits < minCreditGrant {
		credits = minCreditGrant
	}
	req.resp = header{
		CreditCharge: h.CreditCharge,
		Command:      h.Command,
		Credits:      credits,
		Flags:        flagServerToRedir | h.Flags&flagRelated,
		MessageID:    h.MessageID,
		ProcessID:    h.ProcessID,
		TreeID:       req.hdr.TreeID,
		SessionID:    req.hdr.SessionID,
	}
	var status uint32
	var body []byte
	if req.related && chain.status != statusSuccess && chain.status != statusMoreProcessingRequired {
		status = chain.status
	} else {
		status, body = c.exec(req)
	}
	if body == nil {
		body = errorBody()
	}
	req.resp.Status = status
	chain.sessionID = req.resp.SessionID
	chain.treeID = req.resp.TreeID
	chain.status = status
	r := &response{hdr: req.resp, body: body}
	if sess := c.sessions[req.resp.SessionID]; sess != nil && sess.signingKey != nil && (sess.signing || h.Flags&flagSigned != 0) {
		if h.Command != cmdSessionSetup || status == statusSuccess {
			r.key = sess.signingKey
		}
	}
	return r
}

func (c *conn) exec(req *request) (uint32, []byte) {
	switch req.hdr.Command {
	case cmdNegotiate:
		return c.negotiate(req)
	case cmdSessionSetup:
		return c.sessionSetup(req)
	case cmdEcho:
		return statusSuccess, []byte{4, 0, 0, 0}
	}
	sess := c.sessions[req.hdr.SessionID]
	if sess == nil || !sess.authed {
		return statusUserSessionDeleted, nil
	}
	req.sess = sess
	switch req.hdr.Command {
	case cmdLogoff:
		c.closeOpens(sess)
		delete(c.sessions, sess.id)
		return statusSuccess, []byte{4, 0, 0, 0}
	case cmdTreeConnect:
		return c.treeConnect(req)
	}
	t := sess.trees[req.hdr.TreeID]
	if t == nil {
		return statusNetworkNameDeleted, nil
	}
	req.tree = t
	switch req.hdr.Command {
	case cmdTreeDisconnect:
		delete(sess.trees, t.id)
		return statusSuccess, []byte{4, 0, 0, 0}
	case cmdIoctl:
		return c.ioctl(req)
	case cmdChangeNotify:
		return statusNotSupported, nil
	}
	if t.ipc {
		if req.hdr.Command == cmdCreate {
			return statusObjectNameNotFound, nil
		}
		return statusNotSupported, nil
	}
	switch req.hdr.Command {
	case cmdCreate:
		return c.create(req)
	case cmdClose:
		return c.close(req)
	case cmdFlush:
		return c.flush(req)
	case cmdRead:
		return c.read(req)
	case cmdWrite:
		return c.write(req)
	case cmdLock:
		if _, st := c.lookupOpen(req, req.body, 8); st != statusSuccess {
			return st, nil
		}
		return statusSuccess, []byte{4, 0, 0, 0}
	case cmdQueryDirectory:
		return c.queryDirectory(req)
	case cmdQueryInfo:
		return c.queryInfo(req)
	case cmdSetInfo:
		return c.setInfo(req)
	}
	return statusNotSupported, nil
}

func (c *conn) negotiateBody(dialect uint16) []byte {
	sec := spnegoInitToken()
	b := make([]byte, 64, 64+len(sec))
	le.PutUint16(b[0:], 65)
	le.PutUint16(b[2:], securityEnabled)
	le.PutUint16(b[4:], dialect)
	copy(b[8:24], c.s.guid[:])
	le.PutUint32(b[24:], 0)
	le.PutUint32(b[28:], maxIOSize)
	le.PutUint32(b[32:], maxIOSize)
	le.PutUint32(b[36:], maxIOSize)
	le.PutUint64(b[40:], filetime(time.Now()))
	le.PutUint64(b[48:], filetime(c.s.started))
	le.PutUint16(b[56:], headerSize+64)
	le.PutUint16(b[58:], uint16(len(sec)))
	return append(b, sec...)
}

func (c *conn) smb1Negotiate(frame []byte) []byte {
	dialect := dialect202
	if strings.Contains(string(frame), "SMB 2.???") {
		dialect = dialectWildcard
	} else if !strings.Contains(string(frame), "SMB 2.002") {
		return nil
	}
	c.dialect = dialect
	h := header{Command: cmdNegotiate, Credits: 1, Flags: flagServerToRedir}
	return append(h.encode(), c.negotiateBody(dialect)...)
}

func (c *conn) negotiate(req *request) (uint32, []byte) {
	b := req.body
	if len(b) < 36 {
		return statusInvalidParameter, nil
	}
	count := int(le.Uint16(b[2:]))
	dialects, ok := slice(b, 36, 2*count)
	if !ok {
		return statusInvalidParameter, nil
	}
	chosen := uint16(0)
	for i := 0; i < count; i++ {
		d := le.Uint16(dialects[2*i:])
		if d == dialect210 || (d == dialect202 && chosen == 0) {
			chosen = d
		}
	}
	if chosen == 0 {
		return statusNotSupported, nil
	}
	c.dialect = chosen
	return statusSuccess, c.negotiateBody(chosen)
}

func (c *conn) sessionSetup(req *request) (uint32, []byte) {
	b := req.body
	if len(b) < 24 {
		return statusInvalidParameter, nil
	}
	clientSecurityMode := b[3]
	blob, ok := slice(req.msg, int(le.Uint16(b[12:])), int(le.Uint16(b[14:])))
	if !ok {
		return statusInvalidParameter, nil
	}
	ntlm, spnego, err := unwrapSecurityBlob(blob)
	if err != nil {
		return statusLogonFailure, nil
	}
	reply := func(status uint32, token []byte, state byte) (uint32, []byte) {
		if spnego {
			token = spnegoResponse(state, token)
		}
		out := make([]byte, 8, 8+len(token))
		le.PutUint16(out[0:], 9)
		le.PutUint16(out[4:], headerSize+8)
		le.PutUint16(out[6:], uint16(len(token)))
		return status, append(out, token...)
	}
	switch ntlmMessageType(ntlm) {
	case 1:
		sess := &session{id: c.s.nextSession.Add(1), spnego: spnego, trees: map[uint32]*tree{}, opens: map[[16]byte]*openFile{}}
		if _, err := rand.Read(sess.challenge[:]); err != nil {
			return statusUnexpectedIOError, nil
		}
		c.sessions[sess.id] = sess
		req.resp.SessionID = sess.id
		return reply(statusMoreProcessingRequired, ntlmChallenge(ntlm, sess.challenge, time.Now()), spnegoAcceptIncomplete)
	case 3:
		sess := c.sessions[req.hdr.SessionID]
		if sess == nil || sess.authed {
			return statusUserSessionDeleted, nil
		}
		auth, err := parseNTLMAuthenticate(ntlm)
		if err != nil || !c.authorize(sess, auth) {
			delete(c.sessions, sess.id)
			return statusLogonFailure, nil
		}
		sess.authed = true
		sess.signing = clientSecurityMode&signingRequired != 0 && sess.signingKey != nil
		return reply(statusSuccess, nil, spnegoAcceptCompleted)
	}
	return statusLogonFailure, nil
}

func (c *conn) authorize(sess *session, auth ntlmAuth) bool {
	if c.s.opts.AllowAnonymous {
		if key, ok := verifyNTLMv2(auth, c.s.opts.Password, sess.challenge); ok {
			sess.signingKey = key
		}
		return true
	}
	if !strings.EqualFold(auth.user, c.s.opts.User) {
		return false
	}
	if c.s.opts.Password == "" {
		return true
	}
	key, ok := verifyNTLMv2(auth, c.s.opts.Password, sess.challenge)
	if !ok {
		return false
	}
	sess.signingKey = key
	return true
}

func (c *conn) treeConnect(req *request) (uint32, []byte) {
	b := req.body
	if len(b) < 8 {
		return statusInvalidParameter, nil
	}
	raw, ok := slice(req.msg, int(le.Uint16(b[4:])), int(le.Uint16(b[6:])))
	if !ok {
		return statusInvalidParameter, nil
	}
	p := decodeUTF16(raw)
	share := p[strings.LastIndex(p, `\`)+1:]
	t := &tree{}
	shareType := byte(0x01)
	access := uint32(0x001F01FF)
	switch {
	case strings.EqualFold(share, ipcShare):
		t.ipc = true
		shareType = 0x02
	case strings.EqualFold(share, c.s.opts.Share):
		if c.s.engine.ReadOnly() {
			access = 0x001200A9
		}
	default:
		return statusBadNetworkName, nil
	}
	req.sess.nextTree++
	t.id = req.sess.nextTree
	req.sess.trees[t.id] = t
	req.resp.TreeID = t.id
	out := make([]byte, 16)
	le.PutUint16(out[0:], 16)
	out[2] = shareType
	le.PutUint32(out[12:], access)
	return statusSuccess, out
}

const fsctlValidateNegotiateInfo = 0x00140204

func (c *conn) ioctl(req *request) (uint32, []byte) {
	b := req.body
	if len(b) < 56 {
		return statusInvalidParameter, nil
	}
	code := le.Uint32(b[4:])
	if code != fsctlValidateNegotiateInfo {
		return statusNotSupported, nil
	}
	output := make([]byte, 24)
	copy(output[4:20], c.s.guid[:])
	le.PutUint16(output[20:], securityEnabled)
	le.PutUint16(output[22:], c.dialect)
	out := make([]byte, 48, 48+len(output))
	le.PutUint16(out[0:], 49)
	le.PutUint32(out[4:], code)
	copy(out[8:24], b[8:24])
	le.PutUint32(out[24:], headerSize+48)
	le.PutUint32(out[32:], headerSize+48)
	le.PutUint32(out[36:], uint32(len(output)))
	return statusSuccess, append(out, output...)
}
