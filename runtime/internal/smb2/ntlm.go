package smb2

import (
	"bytes"
	"crypto/hmac"
	"crypto/md5"
	"crypto/rc4"
	"encoding/binary"
	"errors"
	"math/bits"
	"strings"
	"time"
)

const (
	ntlmNegotiateUnicode     uint32 = 0x00000001
	ntlmRequestTarget        uint32 = 0x00000004
	ntlmNegotiateSign        uint32 = 0x00000010
	ntlmNegotiateNTLM        uint32 = 0x00000200
	ntlmAlwaysSign           uint32 = 0x00008000
	ntlmTargetTypeServer     uint32 = 0x00020000
	ntlmExtendedSecurity     uint32 = 0x00080000
	ntlmNegotiateTargetInfo  uint32 = 0x00800000
	ntlmNegotiateVersion     uint32 = 0x02000000
	ntlmNegotiate128         uint32 = 0x20000000
	ntlmNegotiateKeyExchange uint32 = 0x40000000
	ntlmNegotiate56          uint32 = 0x80000000
)

var (
	ntlmSignature = []byte("NTLMSSP\x00")
	oidSPNEGO     = []byte{0x06, 0x06, 0x2b, 0x06, 0x01, 0x05, 0x05, 0x02}
	oidNTLMSSP    = []byte{0x06, 0x0a, 0x2b, 0x06, 0x01, 0x04, 0x01, 0x82, 0x37, 0x02, 0x02, 0x0a}
)

const (
	spnegoAcceptCompleted  = 0
	spnegoAcceptIncomplete = 1
)

const ntlmTargetName = "SUPADRIVE"

var errBadNTLM = errors.New("smb2: malformed NTLMSSP message")

func der(tag byte, content ...[]byte) []byte {
	body := bytes.Join(content, nil)
	n := len(body)
	out := []byte{tag}
	switch {
	case n < 0x80:
		out = append(out, byte(n))
	case n < 0x100:
		out = append(out, 0x81, byte(n))
	default:
		out = append(out, 0x82, byte(n>>8), byte(n))
	}
	return append(out, body...)
}

func spnegoInitToken() []byte {
	mechTypes := der(0xA0, der(0x30, oidNTLMSSP))
	return der(0x60, oidSPNEGO, der(0xA0, der(0x30, mechTypes)))
}

func spnegoResponse(state byte, token []byte) []byte {
	fields := [][]byte{der(0xA0, der(0x0A, []byte{state}))}
	if state == spnegoAcceptIncomplete {
		fields = append(fields, der(0xA1, oidNTLMSSP))
	}
	if len(token) > 0 {
		fields = append(fields, der(0xA2, der(0x04, token)))
	}
	return der(0xA1, der(0x30, fields...))
}

func unwrapSecurityBlob(blob []byte) (ntlm []byte, spnego bool, err error) {
	if bytes.HasPrefix(blob, ntlmSignature) {
		return blob, false, nil
	}
	if len(blob) == 0 || (blob[0] != 0x60 && blob[0] != 0xA1) {
		return nil, false, errBadNTLM
	}
	i := bytes.Index(blob, ntlmSignature)
	if i < 0 {
		return nil, true, errBadNTLM
	}
	return blob[i:], true, nil
}

func ntlmMessageType(msg []byte) uint32 {
	if len(msg) < 12 || !bytes.HasPrefix(msg, ntlmSignature) {
		return 0
	}
	return binary.LittleEndian.Uint32(msg[8:])
}

func ntlmField(msg []byte, at int) ([]byte, bool) {
	if len(msg) < at+8 {
		return nil, false
	}
	l := int(binary.LittleEndian.Uint16(msg[at:]))
	off := int(binary.LittleEndian.Uint32(msg[at+4:]))
	return slice(msg, off, l)
}

func ntlmChallenge(negotiate []byte, serverChallenge [8]byte, now time.Time) []byte {
	clientFlags := uint32(0)
	if len(negotiate) >= 16 {
		clientFlags = binary.LittleEndian.Uint32(negotiate[12:])
	}
	flags := ntlmNegotiateUnicode | ntlmRequestTarget | ntlmNegotiateNTLM | ntlmAlwaysSign | ntlmTargetTypeServer |
		ntlmExtendedSecurity | ntlmNegotiateTargetInfo | ntlmNegotiateVersion
	flags |= clientFlags & (ntlmNegotiateSign | ntlmNegotiate128 | ntlmNegotiate56 | ntlmNegotiateKeyExchange)

	target := encodeUTF16(ntlmTargetName)
	var info []byte
	av := func(id uint16, value []byte) {
		info = binary.LittleEndian.AppendUint16(info, id)
		info = binary.LittleEndian.AppendUint16(info, uint16(len(value)))
		info = append(info, value...)
	}
	av(2, target)
	av(1, target)
	av(4, encodeUTF16("localhost"))
	av(3, encodeUTF16("localhost"))
	av(7, binary.LittleEndian.AppendUint64(nil, filetime(now)))
	av(0, nil)

	const fixed = 56
	msg := make([]byte, fixed, fixed+len(target)+len(info))
	copy(msg, ntlmSignature)
	binary.LittleEndian.PutUint32(msg[8:], 2)
	binary.LittleEndian.PutUint16(msg[12:], uint16(len(target)))
	binary.LittleEndian.PutUint16(msg[14:], uint16(len(target)))
	binary.LittleEndian.PutUint32(msg[16:], fixed)
	binary.LittleEndian.PutUint32(msg[20:], flags)
	copy(msg[24:32], serverChallenge[:])
	binary.LittleEndian.PutUint16(msg[40:], uint16(len(info)))
	binary.LittleEndian.PutUint16(msg[42:], uint16(len(info)))
	binary.LittleEndian.PutUint32(msg[44:], uint32(fixed+len(target)))
	copy(msg[48:56], []byte{6, 1, 0, 0, 0, 0, 0, 15})
	msg = append(msg, target...)
	return append(msg, info...)
}

type ntlmAuth struct {
	user       string
	domain     string
	ntResponse []byte
	sessionKey []byte
	flags      uint32
}

func parseNTLMAuthenticate(msg []byte) (ntlmAuth, error) {
	if ntlmMessageType(msg) != 3 || len(msg) < 64 {
		return ntlmAuth{}, errBadNTLM
	}
	nt, ok1 := ntlmField(msg, 20)
	domain, ok2 := ntlmField(msg, 28)
	user, ok3 := ntlmField(msg, 36)
	key, ok4 := ntlmField(msg, 52)
	if !ok1 || !ok2 || !ok3 || !ok4 {
		return ntlmAuth{}, errBadNTLM
	}
	return ntlmAuth{
		user:       decodeUTF16(user),
		domain:     decodeUTF16(domain),
		ntResponse: nt,
		sessionKey: key,
		flags:      binary.LittleEndian.Uint32(msg[60:]),
	}, nil
}

func hmacMD5(key []byte, data ...[]byte) []byte {
	m := hmac.New(md5.New, key)
	for _, d := range data {
		m.Write(d)
	}
	return m.Sum(nil)
}

func ntowfV2(password, user, domain string) []byte {
	hash := md4Sum(encodeUTF16(password))
	return hmacMD5(hash[:], encodeUTF16(strings.ToUpper(user)+domain))
}

func verifyNTLMv2(a ntlmAuth, password string, serverChallenge [8]byte) ([]byte, bool) {
	if len(a.ntResponse) <= 24 {
		return nil, false
	}
	key := ntowfV2(password, a.user, a.domain)
	proof := a.ntResponse[:16]
	if !hmac.Equal(proof, hmacMD5(key, serverChallenge[:], a.ntResponse[16:])) {
		return nil, false
	}
	base := hmacMD5(key, proof)
	if a.flags&ntlmNegotiateKeyExchange != 0 && len(a.sessionKey) == 16 {
		c, err := rc4.NewCipher(base)
		if err != nil {
			return nil, false
		}
		exported := make([]byte, 16)
		c.XORKeyStream(exported, a.sessionKey)
		return exported, true
	}
	return base, true
}

func md4Sum(data []byte) [16]byte {
	v := [4]uint32{0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476}
	msg := append(append([]byte{}, data...), 0x80)
	for len(msg)%64 != 56 {
		msg = append(msg, 0)
	}
	msg = binary.LittleEndian.AppendUint64(msg, uint64(len(data))*8)
	f := func(x, y, z uint32) uint32 { return x&y | ^x&z }
	g := func(x, y, z uint32) uint32 { return x&y | x&z | y&z }
	h := func(x, y, z uint32) uint32 { return x ^ y ^ z }
	rounds := []struct {
		fn     func(x, y, z uint32) uint32
		add    uint32
		shifts [4]int
		order  [16]int
	}{
		{f, 0, [4]int{3, 7, 11, 19}, [16]int{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15}},
		{g, 0x5A827999, [4]int{3, 5, 9, 13}, [16]int{0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15}},
		{h, 0x6ED9EBA1, [4]int{3, 9, 11, 15}, [16]int{0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15}},
	}
	for blk := 0; blk < len(msg); blk += 64 {
		var x [16]uint32
		for j := range x {
			x[j] = binary.LittleEndian.Uint32(msg[blk+4*j:])
		}
		s := v
		for _, r := range rounds {
			for i, k := range r.order {
				t := (4 - i%4) % 4
				s[t] = bits.RotateLeft32(s[t]+r.fn(s[(t+1)%4], s[(t+2)%4], s[(t+3)%4])+x[k]+r.add, r.shifts[i%4])
			}
		}
		for i := range v {
			v[i] += s[i]
		}
	}
	var out [16]byte
	for i, w := range v {
		binary.LittleEndian.PutUint32(out[4*i:], w)
	}
	return out
}
