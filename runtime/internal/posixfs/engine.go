package posixfs

import (
	"context"
	crand "crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"syscall"
	"time"

	"supadrive/internal/crypto"
	"supadrive/internal/spaceapi"
)

const (
	RootIno                 uint64 = 1
	DefaultFlushInterval           = 50 * time.Millisecond
	DefaultPollInterval            = 2 * time.Second
	DefaultMaxBatchOps             = 100
	DefaultInlineMaxBytes          = 256 * 1024
	DefaultCacheReadLimit          = 4 * 1024 * 1024
	DefaultFsyncGroupWindow        = 5 * time.Millisecond
	DefaultMaxCacheBytes    int64  = 512 * 1024 * 1024
	DefaultPackBytes        int64  = 4 * 1024 * 1024
	MinPackBytes            int64  = 1 * 1024 * 1024
	MaxPackBytes            int64  = 64 * 1024 * 1024
	activityRingSize               = 50
	treePageLimit                  = 1000
)

type Options struct {
	Backend        spaceapi.Backend
	Branch         string
	CacheDir       string
	ReadOnly       bool
	CaseSensitive  bool
	TeamID         string
	WorkspaceID    string
	FileSpaceID    string
	EncryptionMode string
	EncryptionKey  []byte
	FlushInterval  time.Duration
	PollInterval   time.Duration
	MaxBatchOps    int
	InlineMaxBytes int
	UID            uint32
	GID            uint32

	EncryptionKeyVersion int
	FsyncGroupWindow     time.Duration
	MaxCacheBytes        int64
	PackBytes            int64
	KeyID                string
	RelaxedFsync         bool
	OnCutoff             func(reason string)
}

type Attr struct {
	Ino        uint64
	Mode       uint32
	Nlink      uint32
	Size       uint64
	UID        uint32
	GID        uint32
	Atime      time.Time
	Mtime      time.Time
	Ctime      time.Time
	Blksize    uint32
	Blocks     uint64
	IsDir      bool
	IsSymlink  bool
	IsFile     bool
	Version    int
	LinkTarget string
}

type SetAttrRequest struct {
	HasMode  bool
	Mode     uint32
	HasSize  bool
	Size     uint64
	HasAtime bool
	Atime    time.Time
	HasMtime bool
	Mtime    time.Time
}

type DirEntry struct {
	Name      string
	Ino       uint64
	Mode      uint32
	IsDir     bool
	IsSymlink bool
}

type StatfsResult struct {
	Blocks  uint64
	Bfree   uint64
	Bavail  uint64
	Files   uint64
	Ffree   uint64
	Bsize   uint32
	Frsize  uint32
	Namemax uint32
}

type node struct {
	ino              uint64
	itemID           string
	parentIno        uint64
	name             string
	kind             string
	mode             uint32
	size             uint64
	version          int
	contentType      string
	linkTarget       string
	atime            time.Time
	mtime            time.Time
	ctime            time.Time
	objectKey        string
	objectETag       string
	objectVersionID  string
	slabOffset       *int64
	slabLength       *int64
	encrypted        bool
	unlinked         bool
	openHandles      int
	hydrated         bool
	children         map[string]uint64
	childNames       map[string]string
	dirty            bool
	dirtyContent     bool
	dirtyMeta        bool
	hasRemoteContent bool
	cache            nodeCache
	writeGen         uint64
	cacheBytes       int64
	lastUsed         uint64
	dekVersion       int
	xattrs           map[string][]byte
	inodeID          string
	nlink            int
	extraLinks       []linkRef
}

type linkRef struct {
	parentIno uint64
	name      string
	itemID    string
}

type fileHandle struct {
	id    uint64
	ino   uint64
	flags uint32
}

type Invalidation struct {
	Ino       uint64
	ParentIno uint64
	Name      string
}

type Engine struct {
	opts Options

	mu           sync.Mutex
	nextIno      uint64
	nextHandle   uint64
	nextSeq      uint64
	lastRevision int64
	nodes        map[uint64]*node
	itemIDToIno  map[string]uint64
	inodeIDToIno map[string]uint64
	handles      map[uint64]*fileHandle
	queue        []dirtyOp
	inFlightInos map[uint64]bool
	onInvalidate func(Invalidation)
	closed       bool

	flushing     bool
	flushDone    chan struct{}
	lastFlushErr error

	totalCacheBytes int64
	cacheClock      uint64

	dekCache          map[int][]byte
	currentDekVersion int

	mountID  string
	locks    map[uint64]map[uint64]heldLock
	fhOwners map[uint64]map[uint64]bool

	accessCutoff string
	totalReads   uint64
	totalWrites  uint64
	activity     []ActivityEntry

	flushSignal chan struct{}
	stopCh      chan struct{}
	sseCancel   context.CancelFunc
	wg          sync.WaitGroup
}

func New(opts Options) (*Engine, error) {
	if opts.Backend == nil {
		return nil, fmt.Errorf("posixfs: backend is required")
	}
	if opts.FlushInterval == 0 {
		opts.FlushInterval = DefaultFlushInterval
	}
	if opts.PollInterval == 0 {
		opts.PollInterval = DefaultPollInterval
	}
	if opts.MaxBatchOps <= 0 {
		opts.MaxBatchOps = DefaultMaxBatchOps
	}
	if opts.InlineMaxBytes <= 0 {
		opts.InlineMaxBytes = DefaultInlineMaxBytes
	}
	if opts.FsyncGroupWindow == 0 {
		opts.FsyncGroupWindow = DefaultFsyncGroupWindow
	} else if opts.FsyncGroupWindow < 0 {
		opts.FsyncGroupWindow = 0
	}
	if opts.MaxCacheBytes == 0 {
		opts.MaxCacheBytes = DefaultMaxCacheBytes
	}
	if opts.PackBytes == 0 {
		opts.PackBytes = DefaultPackBytes
	} else if opts.PackBytes < MinPackBytes || opts.PackBytes > MaxPackBytes {
		return nil, fmt.Errorf("posixfs: pack size must be between 1M and 64M")
	}
	if opts.CacheDir != "" {
		if err := os.MkdirAll(opts.CacheDir, 0o700); err != nil {
			return nil, fmt.Errorf("posixfs: create cache dir: %w", err)
		}
	}
	if opts.UID == 0 {
		opts.UID = uint32(os.Getuid())
	}
	if opts.GID == 0 {
		opts.GID = uint32(os.Getgid())
	}
	if opts.EncryptionMode == "client_e2ee" && len(opts.EncryptionKey) != crypto.DEKLength {
		return nil, fmt.Errorf("posixfs: client_e2ee requires a 32-byte encryption key (--e2ee-key or SUPADRIVE_E2EE_KEY)")
	}
	if len(opts.EncryptionKey) != 0 && len(opts.EncryptionKey) != crypto.DEKLength {
		return nil, crypto.ErrInvalidKeyLength
	}
	if len(opts.EncryptionKey) > 0 {
		copied := make([]byte, len(opts.EncryptionKey))
		copy(copied, opts.EncryptionKey)
		opts.EncryptionKey = copied
		if opts.EncryptionKeyVersion <= 0 {
			opts.EncryptionKeyVersion = 1
		}
	}
	var mountRand [8]byte
	if _, err := crand.Read(mountRand[:]); err != nil {
		return nil, fmt.Errorf("posixfs: mount id: %w", err)
	}

	now := time.Now()
	root := &node{
		ino:        RootIno,
		itemID:     "root",
		name:       "/",
		kind:       "folder",
		mode:       syscall.S_IFDIR | 0o755,
		version:    1,
		atime:      now,
		mtime:      now,
		ctime:      now,
		children:   make(map[string]uint64),
		childNames: make(map[string]string),
	}

	e := &Engine{
		opts:         opts,
		nextIno:      RootIno + 1,
		nextHandle:   1,
		nextSeq:      1,
		nodes:        map[uint64]*node{RootIno: root},
		itemIDToIno:  map[string]uint64{"root": RootIno},
		inodeIDToIno: make(map[string]uint64),
		handles:      make(map[uint64]*fileHandle),
		inFlightInos: make(map[uint64]bool),
		flushSignal:  make(chan struct{}, 1),
		stopCh:       make(chan struct{}),
		dekCache:     make(map[int][]byte),
		mountID:      fmt.Sprintf("mnt-%x", mountRand),
		locks:        make(map[uint64]map[uint64]heldLock),
		fhOwners:     make(map[uint64]map[uint64]bool),
	}
	if len(opts.EncryptionKey) > 0 {
		e.dekCache[opts.EncryptionKeyVersion] = opts.EncryptionKey
		e.currentDekVersion = opts.EncryptionKeyVersion
	}

	if !opts.ReadOnly && opts.FlushInterval > 0 {
		e.wg.Add(1)
		go e.flushLoop()
	}
	if opts.PollInterval > 0 && opts.TeamID != "" && opts.WorkspaceID != "" && opts.FileSpaceID != "" {
		e.wg.Add(1)
		go e.pollLoop()
		var subscribe subscribeFunc
		if sub, ok := opts.Backend.(handlerSubscriber); ok {
			subscribe = sub.SubscribeEventsWithHandlers
		} else if sub, ok := opts.Backend.(eventSubscriber); ok {
			subscribe = func(ctx context.Context, afterRev int64, branch string, handlers spaceapi.EventHandlers) error {
				return sub.SubscribeEvents(ctx, afterRev, branch, handlers.OnRevision)
			}
		}
		if subscribe != nil {
			sseCtx, cancel := context.WithCancel(context.Background())
			e.sseCancel = cancel
			e.wg.Add(1)
			go e.sseLoop(sseCtx, subscribe)
		}
	}
	if _, ok := opts.Backend.(lockBackend); ok {
		e.wg.Add(1)
		go e.lockHeartbeatLoop()
	}
	return e, nil
}

func (e *Engine) Close() error {
	e.mu.Lock()
	if e.closed {
		e.mu.Unlock()
		return nil
	}
	e.closed = true
	cancel := e.sseCancel
	close(e.stopCh)
	e.mu.Unlock()
	if cancel != nil {
		cancel()
	}

	e.wg.Wait()

	var flushErr error
	if !e.opts.ReadOnly {
		flushErr = e.FlushAll(context.Background())
	}

	e.releaseAllRemoteLocks()

	e.mu.Lock()
	for _, n := range e.nodes {
		e.dropCacheLocked(n)
	}
	e.mu.Unlock()
	return flushErr
}

func (e *Engine) SetInvalidator(fn func(Invalidation)) {
	e.mu.Lock()
	e.onInvalidate = fn
	e.mu.Unlock()
}

func (e *Engine) ReadOnly() bool {
	return e.opts.ReadOnly
}

func (e *Engine) hasEncryption() bool {
	return len(e.opts.EncryptionKey) == crypto.DEKLength &&
		(e.opts.EncryptionMode == "managed_kms" || e.opts.EncryptionMode == "client_e2ee")
}

func (e *Engine) currentDek() ([]byte, int) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.opts.EncryptionMode != "managed_kms" {
		return e.opts.EncryptionKey, 0
	}
	return e.dekCache[e.currentDekVersion], e.currentDekVersion
}

func (e *Engine) resolveDek(ctx context.Context, version int) ([]byte, error) {
	if e.opts.EncryptionMode != "managed_kms" {
		return e.opts.EncryptionKey, nil
	}
	if version <= 0 {
		version = 1
	}
	e.mu.Lock()
	key, ok := e.dekCache[version]
	e.mu.Unlock()
	if ok {
		return key, nil
	}
	fetcher, ok := e.opts.Backend.(encryptionKeyFetcher)
	if !ok {
		return nil, fmt.Errorf("posixfs: encryption key version %d is unavailable", version)
	}
	resp, err := fetcher.EncryptionKeyVersion(ctx, version)
	if err != nil {
		return nil, err
	}
	if resp.DekVersion != version {
		return nil, fmt.Errorf("posixfs: requested encryption key version %d, got %d", version, resp.DekVersion)
	}
	key, err = base64.StdEncoding.DecodeString(resp.DekBase64)
	if err != nil {
		return nil, err
	}
	if len(key) != crypto.DEKLength {
		return nil, crypto.ErrInvalidKeyLength
	}
	e.mu.Lock()
	e.dekCache[version] = key
	if version > e.currentDekVersion {
		e.currentDekVersion = version
	}
	e.mu.Unlock()
	return key, nil
}

type encryptionKeyFetcher interface {
	EncryptionKeyVersion(ctx context.Context, version int) (*spaceapi.EncryptionKeyInfo, error)
}

func (e *Engine) isClientE2EE() bool {
	return e.opts.EncryptionMode == "client_e2ee" && len(e.opts.EncryptionKey) == crypto.DEKLength
}

func (e *Engine) encodeRemotePath(plainPath string) (string, error) {
	if !e.isClientE2EE() || plainPath == "" || plainPath == "/" {
		return plainPath, nil
	}
	parts := strings.Split(plainPath, "/")
	encoded := make([]string, 0, len(parts))
	for _, seg := range parts {
		if seg == "" {
			continue
		}
		enc, err := crypto.EncryptFileName(e.opts.EncryptionKey, seg)
		if err != nil {
			return "", err
		}
		encoded = append(encoded, enc)
	}
	if len(encoded) == 0 {
		return "/", nil
	}
	return "/" + strings.Join(encoded, "/"), nil
}

func (e *Engine) decodeRemoteName(name string) string {
	if !e.isClientE2EE() || name == "" {
		return name
	}
	plain, err := crypto.DecryptFileName(e.opts.EncryptionKey, name)
	if err != nil {
		return name
	}
	return plain
}

func itemDekVersion(item spaceapi.FileSpaceItem) int {
	if item.DekVersion != nil {
		return *item.DekVersion
	}
	return 0
}

func cloneInt64Ptr(v *int64) *int64 {
	if v == nil {
		return nil
	}
	c := *v
	return &c
}

func int64PtrEqual(a, b *int64) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	return *a == *b
}

func (e *Engine) nameKey(name string) string {
	if e.opts.CaseSensitive {
		return name
	}
	return strings.ToLower(name)
}

func isProvisionalID(id string) bool {
	return strings.HasPrefix(id, "local-")
}

func defaultMode(kind string, raw *uint32) uint32 {
	var typ, def uint32 = syscall.S_IFREG, 0o644
	switch kind {
	case "folder":
		typ, def = syscall.S_IFDIR, 0o755
	case "symlink":
		typ, def = syscall.S_IFLNK, 0o777
	}
	if raw != nil {
		return typ | (*raw & 0o7777)
	}
	return typ | def
}

func joinSpacePath(dirPath, name string) string {
	if dirPath == "" || dirPath == "/" {
		return "/" + name
	}
	return strings.TrimRight(dirPath, "/") + "/" + name
}

func validateName(name string) error {
	if name == "" || name == "." || name == ".." || len(name) > 255 || strings.ContainsAny(name, "/\\\x00") {
		return syscall.EINVAL
	}
	return nil
}

func isWriteFlag(flags uint32) bool {
	acc := flags & openAccMode
	return acc == uint32(syscall.O_WRONLY) || acc == uint32(syscall.O_RDWR)
}

func parseTime(raw string) time.Time {
	if raw == "" {
		return time.Now()
	}
	if t, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		return t
	}
	return time.Now()
}

func mapError(err error) error {
	if err == nil {
		return nil
	}
	var errno syscall.Errno
	if errors.As(err, &errno) {
		return errno
	}
	var apiErr *spaceapi.APIError
	if errors.As(err, &apiErr) {
		switch apiErr.StatusCode {
		case 400:
			return syscall.EINVAL
		case 401, 403:
			return syscall.EACCES
		case 404:
			return syscall.ENOENT
		case 409:
			switch apiErr.Code {
			case "filename_collision", "resource_conflict":
				return syscall.EEXIST
			case "directory_not_empty":
				return syscall.ENOTEMPTY
			default:
				return syscall.EIO
			}
		default:
			return syscall.EIO
		}
	}
	return syscall.EIO
}
