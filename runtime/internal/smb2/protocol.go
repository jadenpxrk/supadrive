package smb2

import (
	"encoding/binary"
	"errors"
	"syscall"
	"time"
	"unicode/utf16"
)

const headerSize = 64

const (
	cmdNegotiate      uint16 = 0x0000
	cmdSessionSetup   uint16 = 0x0001
	cmdLogoff         uint16 = 0x0002
	cmdTreeConnect    uint16 = 0x0003
	cmdTreeDisconnect uint16 = 0x0004
	cmdCreate         uint16 = 0x0005
	cmdClose          uint16 = 0x0006
	cmdFlush          uint16 = 0x0007
	cmdRead           uint16 = 0x0008
	cmdWrite          uint16 = 0x0009
	cmdLock           uint16 = 0x000A
	cmdIoctl          uint16 = 0x000B
	cmdCancel         uint16 = 0x000C
	cmdEcho           uint16 = 0x000D
	cmdQueryDirectory uint16 = 0x000E
	cmdChangeNotify   uint16 = 0x000F
	cmdQueryInfo      uint16 = 0x0010
	cmdSetInfo        uint16 = 0x0011
)

const (
	flagServerToRedir uint32 = 0x00000001
	flagAsync         uint32 = 0x00000002
	flagRelated       uint32 = 0x00000004
	flagSigned        uint32 = 0x00000008
)

const (
	dialect202      uint16 = 0x0202
	dialect210      uint16 = 0x0210
	dialectWildcard uint16 = 0x02FF
)

const (
	maxIOSize       = 65536
	minCreditGrant  = 64
	securityEnabled = 0x01
	signingRequired = 0x02
)

const (
	statusSuccess                uint32 = 0x00000000
	statusNoMoreFiles            uint32 = 0x80000006
	statusBufferOverflow         uint32 = 0x80000005
	statusMoreProcessingRequired uint32 = 0xC0000016
	statusInvalidParameter       uint32 = 0xC000000D
	statusNoSuchFile             uint32 = 0xC000000F
	statusInvalidDeviceRequest   uint32 = 0xC0000010
	statusEndOfFile              uint32 = 0xC0000011
	statusAccessDenied           uint32 = 0xC0000022
	statusBufferTooSmall         uint32 = 0xC0000023
	statusInfoLengthMismatch     uint32 = 0xC0000004
	statusObjectNameInvalid      uint32 = 0xC0000033
	statusObjectNameNotFound     uint32 = 0xC0000034
	statusObjectNameCollision    uint32 = 0xC0000035
	statusObjectPathNotFound     uint32 = 0xC000003A
	statusLogonFailure           uint32 = 0xC000006D
	statusDiskFull               uint32 = 0xC000007F
	statusFileIsADirectory       uint32 = 0xC00000BA
	statusNotSupported           uint32 = 0xC00000BB
	statusNetworkNameDeleted     uint32 = 0xC00000C9
	statusBadNetworkName         uint32 = 0xC00000CC
	statusUnexpectedIOError      uint32 = 0xC00000E9
	statusDirectoryNotEmpty      uint32 = 0xC0000101
	statusNotADirectory          uint32 = 0xC0000103
	statusFileClosed             uint32 = 0xC0000128
	statusUserSessionDeleted     uint32 = 0xC0000203
	statusInvalidInfoClass       uint32 = 0xC0000003
)

type header struct {
	CreditCharge uint16
	Status       uint32
	Command      uint16
	Credits      uint16
	Flags        uint32
	NextCommand  uint32
	MessageID    uint64
	ProcessID    uint32
	TreeID       uint32
	SessionID    uint64
}

var (
	smb2Magic = []byte{0xFE, 'S', 'M', 'B'}
	smb1Magic = []byte{0xFF, 'S', 'M', 'B'}
)

var errShortMessage = errors.New("smb2: short message")

func parseHeader(b []byte) (header, error) {
	if len(b) < headerSize || string(b[:4]) != string(smb2Magic) {
		return header{}, errShortMessage
	}
	return header{
		CreditCharge: le.Uint16(b[6:]),
		Status:       le.Uint32(b[8:]),
		Command:      le.Uint16(b[12:]),
		Credits:      le.Uint16(b[14:]),
		Flags:        le.Uint32(b[16:]),
		NextCommand:  le.Uint32(b[20:]),
		MessageID:    le.Uint64(b[24:]),
		ProcessID:    le.Uint32(b[32:]),
		TreeID:       le.Uint32(b[36:]),
		SessionID:    le.Uint64(b[40:]),
	}, nil
}

func (h header) encode() []byte {
	b := make([]byte, headerSize)
	copy(b, smb2Magic)
	le.PutUint16(b[4:], headerSize)
	le.PutUint16(b[6:], h.CreditCharge)
	le.PutUint32(b[8:], h.Status)
	le.PutUint16(b[12:], h.Command)
	le.PutUint16(b[14:], h.Credits)
	le.PutUint32(b[16:], h.Flags)
	le.PutUint32(b[20:], h.NextCommand)
	le.PutUint64(b[24:], h.MessageID)
	le.PutUint32(b[32:], h.ProcessID)
	le.PutUint32(b[36:], h.TreeID)
	le.PutUint64(b[40:], h.SessionID)
	return b
}

var le = binary.LittleEndian

func errorBody() []byte {
	return []byte{9, 0, 0, 0, 0, 0, 0, 0, 0}
}

func encodeUTF16(s string) []byte {
	u := utf16.Encode([]rune(s))
	b := make([]byte, 2*len(u))
	for i, v := range u {
		le.PutUint16(b[2*i:], v)
	}
	return b
}

func decodeUTF16(b []byte) string {
	u := make([]uint16, len(b)/2)
	for i := range u {
		u[i] = le.Uint16(b[2*i:])
	}
	return string(utf16.Decode(u))
}

const filetimeEpochDelta = 116444736000000000

func filetime(t time.Time) uint64 {
	if t.IsZero() {
		return 0
	}
	return uint64(t.UnixNano()/100 + filetimeEpochDelta)
}

func fromFiletime(v uint64) time.Time {
	return time.Unix(0, (int64(v)-filetimeEpochDelta)*100)
}

func slice(msg []byte, off, length int) ([]byte, bool) {
	if off < 0 || length < 0 || off+length > len(msg) {
		return nil, false
	}
	return msg[off : off+length], true
}

func align8(n int) int {
	return (n + 7) &^ 7
}

func statusFromErr(err error) uint32 {
	var errno syscall.Errno
	if !errors.As(err, &errno) {
		return statusUnexpectedIOError
	}
	switch errno {
	case syscall.ENOENT:
		return statusObjectNameNotFound
	case syscall.ENOTDIR:
		return statusObjectPathNotFound
	case syscall.EEXIST:
		return statusObjectNameCollision
	case syscall.EISDIR:
		return statusFileIsADirectory
	case syscall.ENOTEMPTY:
		return statusDirectoryNotEmpty
	case syscall.EROFS, syscall.EACCES, syscall.EPERM, syscall.EBADF:
		return statusAccessDenied
	case syscall.EINVAL:
		return statusInvalidParameter
	case syscall.ENAMETOOLONG:
		return statusObjectNameInvalid
	case syscall.ENOSPC:
		return statusDiskFull
	}
	return statusUnexpectedIOError
}
