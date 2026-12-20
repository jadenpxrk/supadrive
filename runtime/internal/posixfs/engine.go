package posixfs

import (
	"context"
	crand "crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"sort"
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

func (e *Engine) touchCacheLocked(n *node, size int64) {
	e.cacheClock++
	n.lastUsed = e.cacheClock
	e.totalCacheBytes += size - n.cacheBytes
	n.cacheBytes = size
	e.evictCacheLocked(n)
}

func (e *Engine) dropCacheLocked(n *node) {
	n.cache.remove()
	e.totalCacheBytes -= n.cacheBytes
	n.cacheBytes = 0
}

func (e *Engine) evictCacheLocked(keep *node) {
	if e.opts.MaxCacheBytes <= 0 || e.totalCacheBytes <= e.opts.MaxCacheBytes {
		return
	}
	var candidates []*node
	for _, n := range e.nodes {
		if n == keep || n.kind != "file" || n.cacheBytes <= 0 || !n.cache.loaded || !n.hasRemoteContent ||
			n.dirty || n.unlinked || n.openHandles > 0 || e.inFlightInos[n.ino] {
			continue
		}
		candidates = append(candidates, n)
	}
	sort.Slice(candidates, func(i, j int) bool { return candidates[i].lastUsed < candidates[j].lastUsed })
	for _, n := range candidates {
		if e.totalCacheBytes <= e.opts.MaxCacheBytes {
			return
		}
		e.dropCacheLocked(n)
	}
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

func (e *Engine) nodeAttrLocked(n *node) Attr {
	nlink := uint32(1 + len(n.extraLinks))
	if n.nlink > int(nlink) {
		nlink = uint32(n.nlink)
	}
	if n.kind == "folder" {
		nlink = 2
		for _, childIno := range n.children {
			if child, ok := e.nodes[childIno]; ok && child.kind == "folder" {
				nlink++
			}
		}
	}
	blocks := (n.size + 511) / 512
	return Attr{
		Ino:        n.ino,
		Mode:       n.mode,
		Nlink:      nlink,
		Size:       n.size,
		UID:        e.opts.UID,
		GID:        e.opts.GID,
		Atime:      n.atime,
		Mtime:      n.mtime,
		Ctime:      n.ctime,
		Blksize:    4096,
		Blocks:     blocks,
		IsDir:      n.kind == "folder",
		IsSymlink:  n.kind == "symlink",
		IsFile:     n.kind == "file",
		Version:    n.version,
		LinkTarget: n.linkTarget,
	}
}

func (e *Engine) nodePathLocked(n *node) (string, bool) {
	if n.ino == RootIno {
		return "/", true
	}
	if n.unlinked || n.parentIno == 0 {
		return "", false
	}
	var parts []string
	cur := n
	seen := 0
	for cur.ino != RootIno {
		if cur.unlinked || cur.parentIno == 0 || seen > 512 {
			return "", false
		}
		parts = append(parts, cur.name)
		parent, ok := e.nodes[cur.parentIno]
		if !ok {
			return "", false
		}
		cur = parent
		seen++
	}
	for i, j := 0, len(parts)-1; i < j; i, j = i+1, j-1 {
		parts[i], parts[j] = parts[j], parts[i]
	}
	return "/" + strings.Join(parts, "/"), true
}

func joinSpacePath(dirPath, name string) string {
	if dirPath == "" || dirPath == "/" {
		return "/" + name
	}
	return strings.TrimRight(dirPath, "/") + "/" + name
}

func (e *Engine) upsertItemLocked(parentIno uint64, item spaceapi.FileSpaceItem) *node {
	key := e.nameKey(item.Name)
	var n *node
	if existingIno, ok := e.itemIDToIno[item.ID]; ok {
		n = e.nodes[existingIno]
	}
	if n == nil && item.InodeID != "" && item.Kind == "file" {
		if ino, ok := e.inodeIDToIno[item.InodeID]; ok {
			if cand := e.nodes[ino]; cand != nil && !cand.unlinked {
				n = cand
				e.itemIDToIno[item.ID] = ino
			}
		}
	}
	if n == nil {
		if parent, ok := e.nodes[parentIno]; ok {
			if existingIno, ok := parent.children[key]; ok {
				cand := e.nodes[existingIno]
				if cand != nil && (cand.dirty || isProvisionalID(cand.itemID)) {
					return cand
				}
			}
		}
	}
	modTime := parseTime(item.ModifiedAt)
	if n == nil {
		ino := e.nextIno
		e.nextIno++
		n = &node{
			ino:        ino,
			itemID:     item.ID,
			parentIno:  parentIno,
			name:       item.Name,
			kind:       item.Kind,
			mode:       defaultMode(item.Kind, item.Mode),
			version:    item.Version,
			linkTarget: item.LinkTarget,
			atime:      modTime,
			mtime:      modTime,
			ctime:      modTime,
			cache:      nodeCache{cacheDir: e.opts.CacheDir},
			inodeID:    item.InodeID,
			nlink:      item.Nlink,
		}
		if item.Kind == "folder" {
			n.children = make(map[string]uint64)
			n.childNames = make(map[string]string)
		}
		if item.SizeBytes != nil {
			n.size = *item.SizeBytes
		} else if item.Kind == "symlink" {
			n.size = uint64(len(item.LinkTarget))
		}
		n.contentType = item.ContentType
		n.objectKey = item.ObjectKey
		n.objectETag = item.ObjectETag
		n.objectVersionID = item.ObjectVersionID
		n.slabOffset = cloneInt64Ptr(item.SlabOffset)
		n.slabLength = cloneInt64Ptr(item.SlabLength)
		n.encrypted = item.Encrypted
		n.dekVersion = itemDekVersion(item)
		n.hasRemoteContent = item.Kind == "file" && (item.ObjectKey != "" || n.size > 0)
		e.nodes[ino] = n
		e.itemIDToIno[item.ID] = ino
		if item.InodeID != "" && item.Kind == "file" {
			e.inodeIDToIno[item.InodeID] = ino
		}
	} else if n.itemID != item.ID && !n.unlinked {
		e.placeExtraLinkLocked(n, parentIno, item.Name, item.ID)
		if !n.dirty {
			e.applyRemoteItemLocked(n, item, modTime)
		}
		return n
	} else if !n.dirty && !n.unlinked {
		if n.parentIno != parentIno || e.nameKey(n.name) != key {
			if oldParent, ok := e.nodes[n.parentIno]; ok {
				oldKey := e.nameKey(n.name)
				if oldParent.children[oldKey] == n.ino {
					delete(oldParent.children, oldKey)
					delete(oldParent.childNames, oldKey)
				}
			}
			n.parentIno = parentIno
			n.name = item.Name
		}
		n.kind = item.Kind
		n.mode = defaultMode(item.Kind, item.Mode)
		n.linkTarget = item.LinkTarget
		e.applyRemoteItemLocked(n, item, modTime)
	}

	if parent, ok := e.nodes[parentIno]; ok && !n.unlinked {
		parent.children[key] = n.ino
		parent.childNames[key] = n.name
	}
	return n
}

func (e *Engine) applyRemoteItemLocked(n *node, item spaceapi.FileSpaceItem, modTime time.Time) {
	if item.Nlink > 0 {
		n.nlink = item.Nlink
	}
	if item.InodeID != "" && n.inodeID == "" && item.Kind == "file" {
		n.inodeID = item.InodeID
		e.inodeIDToIno[item.InodeID] = n.ino
	}
	if item.Version >= n.version {
		changedContent := item.ObjectKey != n.objectKey ||
			item.ObjectETag != n.objectETag ||
			item.ObjectVersionID != n.objectVersionID ||
			!int64PtrEqual(item.SlabOffset, n.slabOffset) ||
			!int64PtrEqual(item.SlabLength, n.slabLength) ||
			item.Encrypted != n.encrypted ||
			itemDekVersion(item) != n.dekVersion ||
			item.Version > n.version
		n.version = item.Version
		n.contentType = item.ContentType
		n.objectKey = item.ObjectKey
		n.objectETag = item.ObjectETag
		n.objectVersionID = item.ObjectVersionID
		n.slabOffset = cloneInt64Ptr(item.SlabOffset)
		n.slabLength = cloneInt64Ptr(item.SlabLength)
		n.encrypted = item.Encrypted
		n.dekVersion = itemDekVersion(item)
		if item.SizeBytes != nil {
			n.size = *item.SizeBytes
		} else if item.Kind == "symlink" {
			n.size = uint64(len(item.LinkTarget))
		}
		n.hasRemoteContent = item.Kind == "file" && (item.ObjectKey != "" || n.size > 0)
		if changedContent && !n.dirtyContent {
			e.dropCacheLocked(n)
		}
	}
	if !modTime.IsZero() {
		n.mtime = modTime
		n.atime = modTime
	}
}

func (e *Engine) placeExtraLinkLocked(n *node, parentIno uint64, name, itemID string) {
	key := e.nameKey(name)
	for i := range n.extraLinks {
		l := &n.extraLinks[i]
		if l.itemID != itemID {
			continue
		}
		if l.parentIno != parentIno || e.nameKey(l.name) != key {
			if oldParent, ok := e.nodes[l.parentIno]; ok {
				oldKey := e.nameKey(l.name)
				if oldParent.children[oldKey] == n.ino {
					delete(oldParent.children, oldKey)
					delete(oldParent.childNames, oldKey)
				}
			}
			l.parentIno = parentIno
			l.name = name
		}
		e.attachChildLocked(parentIno, name, n.ino)
		return
	}
	if n.parentIno == parentIno && e.nameKey(n.name) == key {
		return
	}
	n.extraLinks = append(n.extraLinks, linkRef{parentIno: parentIno, name: name, itemID: itemID})
	e.attachChildLocked(parentIno, name, n.ino)
}

func (e *Engine) attachChildLocked(parentIno uint64, name string, ino uint64) {
	if parent, ok := e.nodes[parentIno]; ok && parent.children != nil {
		key := e.nameKey(name)
		parent.children[key] = ino
		parent.childNames[key] = name
	}
}

func (e *Engine) isPrimaryLinkLocked(n *node, parentIno uint64, key string) bool {
	return n.parentIno == parentIno && e.nameKey(n.name) == key
}

func (e *Engine) detachLinkLocked(n *node, parentIno uint64, key string) bool {
	if e.isPrimaryLinkLocked(n, parentIno, key) {
		if len(n.extraLinks) == 0 {
			return false
		}
		next := n.extraLinks[0]
		n.extraLinks = n.extraLinks[1:]
		if old, ok := e.itemIDToIno[n.itemID]; ok && old == n.ino && !isProvisionalID(n.itemID) {
			delete(e.itemIDToIno, n.itemID)
		}
		n.parentIno = next.parentIno
		n.name = next.name
		if next.itemID != "" {
			n.itemID = next.itemID
		}
		return true
	}
	for i, l := range n.extraLinks {
		if l.parentIno == parentIno && e.nameKey(l.name) == key {
			n.extraLinks = append(n.extraLinks[:i:i], n.extraLinks[i+1:]...)
			if l.itemID != "" {
				delete(e.itemIDToIno, l.itemID)
			}
			return true
		}
	}
	return true
}

func (e *Engine) forgetNodeLocked(n *node) {
	e.dropCacheLocked(n)
	delete(e.nodes, n.ino)
	if e.itemIDToIno[n.itemID] == n.ino {
		delete(e.itemIDToIno, n.itemID)
	}
	for _, l := range n.extraLinks {
		if l.itemID != "" && e.itemIDToIno[l.itemID] == n.ino {
			delete(e.itemIDToIno, l.itemID)
		}
	}
	if n.inodeID != "" && e.inodeIDToIno[n.inodeID] == n.ino {
		delete(e.inodeIDToIno, n.inodeID)
	}
}

func (e *Engine) ensureDirHydrated(ctx context.Context, dirIno uint64) error {
	e.mu.Lock()
	dir, ok := e.nodes[dirIno]
	if !ok {
		e.mu.Unlock()
		return syscall.ENOENT
	}
	if dir.kind != "folder" {
		e.mu.Unlock()
		return syscall.ENOTDIR
	}
	if dir.hydrated || isProvisionalID(dir.itemID) {
		e.mu.Unlock()
		return nil
	}
	dirPath, ok := e.nodePathLocked(dir)
	if !ok {
		e.mu.Unlock()
		return syscall.ENOENT
	}
	e.mu.Unlock()

	remoteDirPath, err := e.encodeRemotePath(dirPath)
	if err != nil {
		return mapError(err)
	}
	var allItems []spaceapi.FileSpaceItem
	var maxRev int64
	cursor := ""
	for {
		resp, err := e.opts.Backend.Tree(ctx, remoteDirPath, e.opts.Branch, cursor, treePageLimit)
		if err != nil {
			return mapError(err)
		}
		if resp.Revision > maxRev {
			maxRev = resp.Revision
		}
		allItems = append(allItems, resp.Items...)
		if resp.NextCursor == nil || *resp.NextCursor == "" {
			break
		}
		cursor = *resp.NextCursor
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	dir, ok = e.nodes[dirIno]
	if !ok {
		return syscall.ENOENT
	}
	if e.lastRevision == 0 && maxRev > 0 {
		e.lastRevision = maxRev
	}
	remoteKeys := make(map[string]bool, len(allItems))
	for _, item := range allItems {
		item.Name = e.decodeRemoteName(item.Name)
		remoteKeys[e.nameKey(item.Name)] = true
		e.upsertItemLocked(dirIno, item)
	}
	for k, childIno := range dir.children {
		if remoteKeys[k] {
			continue
		}
		child := e.nodes[childIno]
		if child == nil || child.dirty || isProvisionalID(child.itemID) {
			continue
		}
		delete(dir.children, k)
		delete(dir.childNames, k)
		if child.nlink > 0 {
			child.nlink--
		}
		if !e.detachLinkLocked(child, dirIno, k) {
			child.unlinked = true
			child.parentIno = 0
			if child.openHandles == 0 {
				e.forgetNodeLocked(child)
			}
		}
	}
	dir.hydrated = true
	return nil
}

func (e *Engine) Lookup(ctx context.Context, parentIno uint64, name string) (Attr, error) {
	if name == "" || name == "." {
		return e.Getattr(ctx, parentIno)
	}
	if name == ".." {
		e.mu.Lock()
		defer e.mu.Unlock()
		n, ok := e.nodes[parentIno]
		if !ok {
			return Attr{}, syscall.ENOENT
		}
		if n.parentIno == 0 {
			return e.nodeAttrLocked(e.nodes[RootIno]), nil
		}
		return e.nodeAttrLocked(e.nodes[n.parentIno]), nil
	}
	if err := e.ensureDirHydrated(ctx, parentIno); err != nil {
		return Attr{}, err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	dir, ok := e.nodes[parentIno]
	if !ok {
		return Attr{}, syscall.ENOENT
	}
	childIno, ok := dir.children[e.nameKey(name)]
	if !ok {
		return Attr{}, syscall.ENOENT
	}
	child, ok := e.nodes[childIno]
	if !ok || child.unlinked {
		return Attr{}, syscall.ENOENT
	}
	return e.nodeAttrLocked(child), nil
}

func (e *Engine) Getattr(_ context.Context, ino uint64) (Attr, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	n, ok := e.nodes[ino]
	if !ok {
		return Attr{}, syscall.ENOENT
	}
	return e.nodeAttrLocked(n), nil
}

func (e *Engine) Setattr(ctx context.Context, ino uint64, req SetAttrRequest) (Attr, error) {
	if e.opts.ReadOnly {
		return Attr{}, syscall.EROFS
	}
	if req.HasSize {
		e.mu.Lock()
		n, ok := e.nodes[ino]
		if !ok {
			e.mu.Unlock()
			return Attr{}, syscall.ENOENT
		}
		if n.kind == "folder" {
			e.mu.Unlock()
			return Attr{}, syscall.EISDIR
		}
		needLoad := req.Size > 0 && n.hasRemoteContent && !n.cache.loaded && !n.dirtyContent
		e.mu.Unlock()
		if needLoad {
			if err := e.ensureContentLoaded(ctx, ino); err != nil {
				return Attr{}, err
			}
		}
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	n, ok := e.nodes[ino]
	if !ok {
		return Attr{}, syscall.ENOENT
	}
	now := time.Now()
	path, hasPath := e.nodePathLocked(n)

	if req.HasMode {
		newMode := (n.mode & syscall.S_IFMT) | (req.Mode & 0o7777)
		if newMode != n.mode {
			n.mode = newMode
			n.ctime = now
			if hasPath {
				n.dirty = true
				n.dirtyMeta = true
				m := n.mode & 0o7777
				e.enqueueLocked(dirtyOp{op: opChmod, ino: n.ino, path: path, mode: &m})
			}
		}
	}
	if req.HasSize {
		if n.kind == "folder" {
			return Attr{}, syscall.EISDIR
		}
		if err := n.cache.truncate(n.ino, req.Size); err != nil {
			return Attr{}, mapError(err)
		}
		e.touchCacheLocked(n, int64(req.Size))
		n.size = req.Size
		n.mtime = now
		n.ctime = now
		n.writeGen++
		if hasPath {
			n.dirty = true
			n.dirtyContent = true
			e.enqueuePutLocked(n, path)
		}
	}
	if req.HasAtime {
		n.atime = req.Atime
	}
	if req.HasMtime {
		n.mtime = req.Mtime
	}
	return e.nodeAttrLocked(n), nil
}

func (e *Engine) Readdir(ctx context.Context, dirIno uint64) ([]DirEntry, error) {
	if err := e.ensureDirHydrated(ctx, dirIno); err != nil {
		return nil, err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	dir, ok := e.nodes[dirIno]
	if !ok {
		return nil, syscall.ENOENT
	}
	if dir.kind != "folder" {
		return nil, syscall.ENOTDIR
	}
	entries := make([]DirEntry, 0, len(dir.children))
	for k, childIno := range dir.children {
		child, ok := e.nodes[childIno]
		if !ok || child.unlinked {
			continue
		}
		entries = append(entries, DirEntry{
			Name:      dir.childNames[k],
			Ino:       child.ino,
			Mode:      child.mode,
			IsDir:     child.kind == "folder",
			IsSymlink: child.kind == "symlink",
		})
	}
	sort.Slice(entries, func(i, j int) bool {
		return entries[i].Name < entries[j].Name
	})
	return entries, nil
}

func (e *Engine) Mkdir(ctx context.Context, parentIno uint64, name string, mode uint32) (Attr, error) {
	if e.opts.ReadOnly {
		return Attr{}, syscall.EROFS
	}
	if err := validateName(name); err != nil {
		return Attr{}, err
	}
	if err := e.ensureDirHydrated(ctx, parentIno); err != nil {
		return Attr{}, err
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	parent, ok := e.nodes[parentIno]
	if !ok {
		return Attr{}, syscall.ENOENT
	}
	if parent.kind != "folder" {
		return Attr{}, syscall.ENOTDIR
	}
	key := e.nameKey(name)
	if _, exists := parent.children[key]; exists {
		return Attr{}, syscall.EEXIST
	}
	parentPath, ok := e.nodePathLocked(parent)
	if !ok {
		return Attr{}, syscall.ENOENT
	}
	now := time.Now()
	ino := e.nextIno
	e.nextIno++
	m := mode & 0o7777
	if m == 0 {
		m = 0o755
	}
	n := &node{
		ino:        ino,
		itemID:     fmt.Sprintf("local-%d", ino),
		parentIno:  parentIno,
		name:       name,
		kind:       "folder",
		mode:       syscall.S_IFDIR | m,
		version:    1,
		atime:      now,
		mtime:      now,
		ctime:      now,
		hydrated:   true,
		children:   make(map[string]uint64),
		childNames: make(map[string]string),
		dirty:      true,
		dirtyMeta:  true,
		cache:      nodeCache{cacheDir: e.opts.CacheDir},
	}
	e.nodes[ino] = n
	e.itemIDToIno[n.itemID] = ino
	parent.children[key] = ino
	parent.childNames[key] = name
	parent.mtime = now
	parent.ctime = now

	modeCopy := m
	e.enqueueLocked(dirtyOp{
		op:      opMkdir,
		ino:     ino,
		path:    joinSpacePath(parentPath, name),
		mode:    &modeCopy,
		parents: true,
	})
	return e.nodeAttrLocked(n), nil
}

func (e *Engine) Create(ctx context.Context, parentIno uint64, name string, flags uint32, mode uint32) (Attr, uint64, error) {
	if e.opts.ReadOnly {
		return Attr{}, 0, syscall.EROFS
	}
	if err := validateName(name); err != nil {
		return Attr{}, 0, err
	}
	if err := e.ensureDirHydrated(ctx, parentIno); err != nil {
		return Attr{}, 0, err
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	parent, ok := e.nodes[parentIno]
	if !ok {
		return Attr{}, 0, syscall.ENOENT
	}
	if parent.kind != "folder" {
		return Attr{}, 0, syscall.ENOTDIR
	}
	key := e.nameKey(name)
	if existingIno, exists := parent.children[key]; exists {
		if flags&uint32(syscall.O_EXCL) != 0 {
			return Attr{}, 0, syscall.EEXIST
		}
		existing := e.nodes[existingIno]
		if existing == nil || existing.unlinked {
			return Attr{}, 0, syscall.ENOENT
		}
		if existing.kind == "folder" {
			return Attr{}, 0, syscall.EISDIR
		}
		if flags&uint32(syscall.O_TRUNC) != 0 {
			if err := existing.cache.truncate(existing.ino, 0); err != nil {
				return Attr{}, 0, mapError(err)
			}
			e.touchCacheLocked(existing, 0)
			existing.size = 0
			existing.mtime = time.Now()
			existing.ctime = existing.mtime
			existing.writeGen++
			existing.dirty = true
			existing.dirtyContent = true
			fh := e.openHandleLocked(existing, flags)
			if p, ok := e.nodePathLocked(existing); ok {
				e.enqueuePutLocked(existing, p)
			}
			return e.nodeAttrLocked(existing), fh.id, nil
		}
		fh := e.openHandleLocked(existing, flags)
		return e.nodeAttrLocked(existing), fh.id, nil
	}

	parentPath, ok := e.nodePathLocked(parent)
	if !ok {
		return Attr{}, 0, syscall.ENOENT
	}
	now := time.Now()
	ino := e.nextIno
	e.nextIno++
	m := mode & 0o7777
	if m == 0 {
		m = 0o644
	}
	n := &node{
		ino:          ino,
		itemID:       fmt.Sprintf("local-%d", ino),
		parentIno:    parentIno,
		name:         name,
		kind:         "file",
		mode:         syscall.S_IFREG | m,
		version:      1,
		contentType:  "application/octet-stream",
		atime:        now,
		mtime:        now,
		ctime:        now,
		dirty:        true,
		dirtyContent: true,
		cache:        nodeCache{cacheDir: e.opts.CacheDir, loaded: true},
	}
	if err := n.cache.setBytes(ino, nil); err != nil {
		return Attr{}, 0, mapError(err)
	}
	e.nodes[ino] = n
	e.itemIDToIno[n.itemID] = ino
	parent.children[key] = ino
	parent.childNames[key] = name
	parent.mtime = now
	parent.ctime = now

	fh := e.openHandleLocked(n, flags)
	e.enqueuePutLocked(n, joinSpacePath(parentPath, name))
	e.recordActivityLocked("create", joinSpacePath(parentPath, name), 0)
	return e.nodeAttrLocked(n), fh.id, nil
}

func (e *Engine) Open(_ context.Context, ino uint64, flags uint32) (uint64, error) {
	writable := isWriteFlag(flags)
	if writable && e.opts.ReadOnly {
		return 0, syscall.EROFS
	}
	e.mu.Lock()
	n, ok := e.nodes[ino]
	if !ok {
		e.mu.Unlock()
		return 0, syscall.ENOENT
	}
	if n.kind == "folder" && writable {
		e.mu.Unlock()
		return 0, syscall.EISDIR
	}
	if flags&uint32(syscall.O_TRUNC) != 0 && writable {
		if err := n.cache.truncate(n.ino, 0); err != nil {
			e.mu.Unlock()
			return 0, mapError(err)
		}
		e.touchCacheLocked(n, 0)
		n.size = 0
		n.mtime = time.Now()
		n.ctime = n.mtime
		n.writeGen++
		fh := e.openHandleLocked(n, flags)
		if p, ok := e.nodePathLocked(n); ok {
			n.dirty = true
			n.dirtyContent = true
			e.enqueuePutLocked(n, p)
		}
		e.mu.Unlock()
		return fh.id, nil
	}
	fh := e.openHandleLocked(n, flags)
	e.mu.Unlock()
	return fh.id, nil
}

func (e *Engine) openHandleLocked(n *node, flags uint32) *fileHandle {
	id := e.nextHandle
	e.nextHandle++
	fh := &fileHandle{
		id:    id,
		ino:   n.ino,
		flags: flags,
	}
	e.handles[id] = fh
	n.openHandles++
	return fh
}

type contentRef struct {
	objectKey  string
	slabOffset *int64
	slabLength *int64
	encrypted  bool
	dekVersion int
}

func (e *Engine) ensureContentLoaded(ctx context.Context, ino uint64) error {
	e.mu.Lock()
	n, ok := e.nodes[ino]
	if !ok {
		e.mu.Unlock()
		return syscall.ENOENT
	}
	if n.kind != "file" {
		e.mu.Unlock()
		return syscall.EISDIR
	}
	if n.cache.loaded || !n.hasRemoteContent || n.size == 0 {
		if !n.cache.loaded && n.size == 0 {
			n.cache.loaded = true
		}
		e.mu.Unlock()
		return nil
	}
	path, hasPath := e.nodePathLocked(n)
	if !hasPath {
		e.mu.Unlock()
		return syscall.EIO
	}
	gen := n.writeGen
	ref := contentRef{
		objectKey:  n.objectKey,
		slabOffset: cloneInt64Ptr(n.slabOffset),
		slabLength: cloneInt64Ptr(n.slabLength),
		encrypted:  n.encrypted,
		dekVersion: n.dekVersion,
	}
	e.mu.Unlock()

	res, ref, err := e.resolveContent(ctx, path, ref)
	if err != nil {
		return mapError(err)
	}
	if dl, ok := e.opts.Backend.(streamDownloader); ok && e.opts.CacheDir != "" && res.URL != "" &&
		ref.slabOffset == nil && !ref.encrypted && !e.hasEncryption() {
		return e.streamContentToCache(ctx, dl, ino, gen, res.URL)
	}
	data, err := e.decodeContent(ctx, res, ref)
	if err != nil {
		return mapError(err)
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	n, ok = e.nodes[ino]
	if !ok {
		return syscall.ENOENT
	}
	if n.writeGen != gen || n.dirtyContent {
		return nil
	}
	if err := n.cache.setBytes(ino, data); err != nil {
		return mapError(err)
	}
	n.size = uint64(len(data))
	e.touchCacheLocked(n, int64(len(data)))
	return nil
}

func (e *Engine) streamContentToCache(ctx context.Context, dl streamDownloader, ino, gen uint64, rawURL string) error {
	tmp, err := os.CreateTemp(e.opts.CacheDir, "download-*")
	if err != nil {
		return mapError(err)
	}
	tmpPath := tmp.Name()
	size, err := dl.DownloadToWriter(ctx, rawURL, tmp)
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = os.Remove(tmpPath)
		return mapError(err)
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	n, ok := e.nodes[ino]
	if !ok {
		_ = os.Remove(tmpPath)
		return syscall.ENOENT
	}
	if n.writeGen != gen || n.dirtyContent || n.cache.loaded {
		_ = os.Remove(tmpPath)
		return nil
	}
	if err := n.cache.adopt(ino, tmpPath); err != nil {
		_ = os.Remove(tmpPath)
		return mapError(err)
	}
	n.size = uint64(size)
	e.touchCacheLocked(n, size)
	return nil
}

func (e *Engine) resolveContent(ctx context.Context, path string, ref contentRef) (*spaceapi.ContentURLResponse, contentRef, error) {
	remotePath, err := e.encodeRemotePath(path)
	if err != nil {
		return nil, ref, err
	}
	res, err := e.opts.Backend.ContentURL(ctx, remotePath, e.opts.Branch)
	if err != nil {
		return nil, ref, err
	}
	if res.SlabOffset != nil {
		ref.slabOffset = res.SlabOffset
	} else if res.Item.SlabOffset != nil {
		ref.slabOffset = res.Item.SlabOffset
	}
	if res.SlabLength != nil {
		ref.slabLength = res.SlabLength
	} else if res.Item.SlabLength != nil {
		ref.slabLength = res.Item.SlabLength
	}
	if res.Item.ObjectKey != "" {
		ref.objectKey = res.Item.ObjectKey
	}
	if res.Item.Encrypted {
		ref.encrypted = true
	}
	if res.Item.DekVersion != nil {
		ref.dekVersion = *res.Item.DekVersion
	}
	return res, ref, nil
}

func (e *Engine) decodeContent(ctx context.Context, res *spaceapi.ContentURLResponse, ref contentRef) ([]byte, error) {
	var raw []byte
	var err error
	if res.URL == "" {
		raw = res.RawBytes
	} else if ref.slabOffset != nil && ref.slabLength != nil {
		raw, err = e.opts.Backend.FetchContent(ctx, res.URL, *ref.slabOffset, *ref.slabLength)
	} else {
		raw, err = e.opts.Backend.FetchContent(ctx, res.URL, 0, 0)
	}
	if err != nil {
		return nil, err
	}

	shouldDecrypt := ref.encrypted ||
		(len(e.opts.EncryptionKey) == crypto.DEKLength && crypto.IsEncryptedEnvelope(raw))
	if !shouldDecrypt {
		return raw, nil
	}
	if len(e.opts.EncryptionKey) != crypto.DEKLength {
		return nil, crypto.ErrInvalidKeyLength
	}
	key, err := e.resolveDek(ctx, ref.dekVersion)
	if err != nil {
		return nil, err
	}
	spaceID := res.Item.FileSpaceID
	if spaceID == "" {
		spaceID = e.opts.FileSpaceID
	}
	aad := fmt.Sprintf("%s:%s", spaceID, ref.objectKey)
	if ref.slabOffset != nil {
		aad = fmt.Sprintf("%s:%s:%d", spaceID, ref.objectKey, *ref.slabOffset)
	}
	return crypto.DecryptEnvelope(key, raw, aad)
}

func (e *Engine) Read(ctx context.Context, fhID uint64, off int64, length int) ([]byte, error) {
	if off < 0 {
		return nil, syscall.EINVAL
	}
	if length <= 0 {
		return []byte{}, nil
	}

	e.mu.Lock()
	fh, ok := e.handles[fhID]
	if !ok {
		e.mu.Unlock()
		return nil, syscall.EBADF
	}
	n, ok := e.nodes[fh.ino]
	if !ok {
		e.mu.Unlock()
		return nil, syscall.ENOENT
	}
	if n.kind != "file" {
		e.mu.Unlock()
		return nil, syscall.EISDIR
	}
	p, _ := e.nodePathLocked(n)
	e.recordActivityLocked("read", p, int64(length))
	if n.cache.loaded || !n.hasRemoteContent {
		e.touchCacheLocked(n, n.cacheBytes)
		data, err := n.cache.readAt(off, length)
		e.mu.Unlock()
		if err != nil {
			return nil, mapError(err)
		}
		return data, nil
	}
	if uint64(off) >= n.size {
		e.mu.Unlock()
		return []byte{}, nil
	}
	if n.size <= DefaultCacheReadLimit || n.encrypted || n.slabOffset != nil || e.hasEncryption() {
		ino := n.ino
		e.mu.Unlock()
		if err := e.ensureContentLoaded(ctx, ino); err != nil {
			return nil, err
		}
		e.mu.Lock()
		n, ok = e.nodes[ino]
		if !ok {
			e.mu.Unlock()
			return nil, syscall.ENOENT
		}
		data, err := n.cache.readAt(off, length)
		e.mu.Unlock()
		if err != nil {
			return nil, mapError(err)
		}
		return data, nil
	}
	path, hasPath := e.nodePathLocked(n)
	e.mu.Unlock()
	if !hasPath {
		return nil, syscall.EIO
	}
	remotePath, err := e.encodeRemotePath(path)
	if err != nil {
		return nil, mapError(err)
	}
	res, err := e.opts.Backend.ContentURL(ctx, remotePath, e.opts.Branch)
	if err != nil {
		return nil, mapError(err)
	}
	if res.URL == "" {
		if off >= int64(len(res.RawBytes)) {
			return []byte{}, nil
		}
		end := off + int64(length)
		if end > int64(len(res.RawBytes)) {
			end = int64(len(res.RawBytes))
		}
		return append([]byte(nil), res.RawBytes[off:end]...), nil
	}
	data, err := e.opts.Backend.FetchContent(ctx, res.URL, off, int64(length))
	if err != nil {
		return nil, mapError(err)
	}
	return data, nil
}

func (e *Engine) Write(ctx context.Context, fhID uint64, data []byte, off int64) (int, error) {
	if e.opts.ReadOnly {
		return 0, syscall.EROFS
	}
	if off < 0 {
		return 0, syscall.EINVAL
	}

	e.mu.Lock()
	fh, ok := e.handles[fhID]
	if !ok {
		e.mu.Unlock()
		return 0, syscall.EBADF
	}
	n, ok := e.nodes[fh.ino]
	if !ok {
		e.mu.Unlock()
		return 0, syscall.ENOENT
	}
	if n.kind != "file" {
		e.mu.Unlock()
		return 0, syscall.EISDIR
	}
	needLoad := n.hasRemoteContent && !n.cache.loaded && !n.dirtyContent && (off > 0 || uint64(len(data)) < n.size || fh.flags&uint32(syscall.O_APPEND) != 0)
	ino := n.ino
	e.mu.Unlock()

	if needLoad {
		if err := e.ensureContentLoaded(ctx, ino); err != nil {
			return 0, err
		}
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	fh, ok = e.handles[fhID]
	if !ok {
		return 0, syscall.EBADF
	}
	n, ok = e.nodes[fh.ino]
	if !ok {
		return 0, syscall.ENOENT
	}
	writeOff := off
	if fh.flags&uint32(syscall.O_APPEND) != 0 {
		writeOff = int64(n.size)
	}
	newSize, err := n.cache.writeAt(n.ino, writeOff, data)
	if err != nil {
		return 0, mapError(err)
	}
	e.touchCacheLocked(n, int64(newSize))
	n.size = newSize
	now := time.Now()
	n.mtime = now
	n.ctime = now
	n.writeGen++
	if p, ok := e.nodePathLocked(n); ok {
		n.dirty = true
		n.dirtyContent = true
		e.enqueuePutLocked(n, p)
		e.recordActivityLocked("write", p, int64(len(data)))
	}
	return len(data), nil
}

func (e *Engine) Flush(_ context.Context, fhID uint64) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	fh, ok := e.handles[fhID]
	if !ok {
		return syscall.EBADF
	}
	n, ok := e.nodes[fh.ino]
	if !ok {
		return nil
	}
	if n.dirty && !n.unlinked && !e.opts.ReadOnly && n.size > 0 {
		e.signalFlushLocked()
	}
	return nil
}

func (e *Engine) Fsync(ctx context.Context, fhID uint64) error {
	if e.opts.ReadOnly {
		return nil
	}
	e.mu.Lock()
	fh, ok := e.handles[fhID]
	if !ok {
		e.mu.Unlock()
		return syscall.EBADF
	}
	ino := fh.ino
	n, ok := e.nodes[ino]
	if !ok {
		e.mu.Unlock()
		return syscall.ENOENT
	}
	if n.unlinked {
		e.mu.Unlock()
		return nil
	}
	if e.opts.RelaxedFsync {
		if n.dirty {
			e.signalFlushLocked()
		}
		e.mu.Unlock()
		return nil
	}
	e.mu.Unlock()
	return e.syncQueue(ctx, true)
}

func (e *Engine) Release(ctx context.Context, fhID uint64) error {
	e.mu.Lock()
	fh, ok := e.handles[fhID]
	if !ok {
		e.mu.Unlock()
		return nil
	}
	delete(e.handles, fhID)
	remote := e.dropHandleLocksLocked(fhID, fh.ino)
	n, ok := e.nodes[fh.ino]
	if ok {
		if n.openHandles > 0 {
			n.openHandles--
		}
		if n.unlinked && n.openHandles == 0 {
			e.forgetNodeLocked(n)
		} else if n.openHandles == 0 && n.dirty && !e.opts.ReadOnly {
			e.signalFlushLocked()
		} else if n.openHandles == 0 {
			e.evictCacheLocked(nil)
		}
	}
	e.mu.Unlock()
	e.releaseRemoteLocks(context.WithoutCancel(ctx), remote)
	return nil
}

func (e *Engine) Unlink(ctx context.Context, parentIno uint64, name string) error {
	if e.opts.ReadOnly {
		return syscall.EROFS
	}
	if err := e.ensureDirHydrated(ctx, parentIno); err != nil {
		return err
	}

	e.mu.Lock()
	parent, ok := e.nodes[parentIno]
	if !ok {
		e.mu.Unlock()
		return syscall.ENOENT
	}
	key := e.nameKey(name)
	childIno, exists := parent.children[key]
	if !exists {
		e.mu.Unlock()
		return syscall.ENOENT
	}
	child := e.nodes[childIno]
	if child == nil {
		e.mu.Unlock()
		return syscall.ENOENT
	}
	if child.kind == "folder" {
		e.mu.Unlock()
		return syscall.EISDIR
	}
	needSnapshot := child.openHandles > 0 && child.hasRemoteContent && !child.cache.loaded && !child.dirtyContent
	e.mu.Unlock()

	if needSnapshot {
		if err := e.ensureContentLoaded(ctx, childIno); err != nil {
			return err
		}
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	parent, ok = e.nodes[parentIno]
	if !ok {
		return syscall.ENOENT
	}
	childIno, exists = parent.children[key]
	if !exists {
		return syscall.ENOENT
	}
	child = e.nodes[childIno]
	if child == nil {
		return syscall.ENOENT
	}
	if child.kind == "folder" {
		return syscall.EISDIR
	}
	parentPath, ok := e.nodePathLocked(parent)
	if !ok {
		return syscall.ENOENT
	}
	entryName := parent.childNames[key]
	if entryName == "" {
		entryName = child.name
	}
	childPath := joinSpacePath(parentPath, entryName)

	delete(parent.children, key)
	delete(parent.childNames, key)
	now := time.Now()
	parent.mtime = now
	parent.ctime = now
	child.ctime = now
	e.recordActivityLocked("unlink", childPath, 0)

	if child.nlink > 0 {
		child.nlink--
	}
	if e.detachLinkLocked(child, parentIno, key) {
		e.enqueueLocked(dirtyOp{op: opDelete, ino: child.ino, path: childPath})
		return nil
	}

	child.unlinked = true
	child.parentIno = 0

	if isProvisionalID(child.itemID) && !e.inFlightInos[child.ino] {
		e.cancelOpsForInoLocked(child.ino)
		child.dirty = false
		child.dirtyContent = false
		child.dirtyMeta = false
	} else {
		e.enqueueLocked(dirtyOp{op: opDelete, ino: child.ino, path: childPath})
	}

	if child.openHandles == 0 {
		e.forgetNodeLocked(child)
	}
	return nil
}

func (e *Engine) Rmdir(ctx context.Context, parentIno uint64, name string) error {
	if e.opts.ReadOnly {
		return syscall.EROFS
	}
	if err := e.ensureDirHydrated(ctx, parentIno); err != nil {
		return err
	}
	e.mu.Lock()
	parent, ok := e.nodes[parentIno]
	if !ok {
		e.mu.Unlock()
		return syscall.ENOENT
	}
	key := e.nameKey(name)
	childIno, exists := parent.children[key]
	if !exists {
		e.mu.Unlock()
		return syscall.ENOENT
	}
	child := e.nodes[childIno]
	if child == nil {
		e.mu.Unlock()
		return syscall.ENOENT
	}
	if child.kind != "folder" {
		e.mu.Unlock()
		return syscall.ENOTDIR
	}
	e.mu.Unlock()

	if err := e.ensureDirHydrated(ctx, childIno); err != nil {
		return err
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	parent, ok = e.nodes[parentIno]
	if !ok {
		return syscall.ENOENT
	}
	childIno, exists = parent.children[key]
	if !exists {
		return syscall.ENOENT
	}
	child = e.nodes[childIno]
	if child == nil {
		return syscall.ENOENT
	}
	if len(child.children) > 0 {
		return syscall.ENOTEMPTY
	}
	parentPath, ok := e.nodePathLocked(parent)
	if !ok {
		return syscall.ENOENT
	}
	childPath := joinSpacePath(parentPath, child.name)

	delete(parent.children, key)
	delete(parent.childNames, key)
	now := time.Now()
	parent.mtime = now
	parent.ctime = now

	child.unlinked = true
	child.parentIno = 0

	if isProvisionalID(child.itemID) && !e.inFlightInos[child.ino] {
		e.cancelOpsForInoLocked(child.ino)
	} else {
		e.enqueueLocked(dirtyOp{op: opDelete, ino: child.ino, path: childPath})
	}
	e.forgetNodeLocked(child)
	return nil
}

func (e *Engine) Rename(ctx context.Context, oldParentIno uint64, oldName string, newParentIno uint64, newName string) error {
	return e.RenameWithFlags(ctx, oldParentIno, oldName, newParentIno, newName, false)
}

func (e *Engine) RenameWithFlags(ctx context.Context, oldParentIno uint64, oldName string, newParentIno uint64, newName string, noReplace bool) error {
	if e.opts.ReadOnly {
		return syscall.EROFS
	}
	if err := validateName(newName); err != nil {
		return err
	}
	if err := e.ensureDirHydrated(ctx, oldParentIno); err != nil {
		return err
	}
	if newParentIno != oldParentIno {
		if err := e.ensureDirHydrated(ctx, newParentIno); err != nil {
			return err
		}
	}

	e.mu.Lock()
	newParent, ok := e.nodes[newParentIno]
	if !ok {
		e.mu.Unlock()
		return syscall.ENOENT
	}
	newKey := e.nameKey(newName)
	var replacedIno uint64
	var needReplacedSnapshot bool
	if targetIno, exists := newParent.children[newKey]; exists {
		if noReplace {
			e.mu.Unlock()
			return syscall.EEXIST
		}
		target := e.nodes[targetIno]
		if target != nil && target.kind == "folder" {
			e.mu.Unlock()
			if err := e.ensureDirHydrated(ctx, targetIno); err != nil {
				return err
			}
			e.mu.Lock()
			target = e.nodes[targetIno]
			if target != nil && len(target.children) > 0 {
				e.mu.Unlock()
				return syscall.ENOTEMPTY
			}
		} else if target != nil && target.openHandles > 0 && target.hasRemoteContent && !target.cache.loaded && !target.dirtyContent {
			replacedIno = targetIno
			needReplacedSnapshot = true
		}
	}
	e.mu.Unlock()

	if needReplacedSnapshot {
		if err := e.ensureContentLoaded(ctx, replacedIno); err != nil {
			return err
		}
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	oldParent, ok := e.nodes[oldParentIno]
	if !ok {
		return syscall.ENOENT
	}
	newParent, ok = e.nodes[newParentIno]
	if !ok {
		return syscall.ENOENT
	}
	oldKey := e.nameKey(oldName)
	srcIno, exists := oldParent.children[oldKey]
	if !exists {
		return syscall.ENOENT
	}
	src := e.nodes[srcIno]
	if src == nil || src.unlinked {
		return syscall.ENOENT
	}
	if oldParentIno == newParentIno && oldName == newName {
		return nil
	}

	oldParentPath, ok := e.nodePathLocked(oldParent)
	if !ok {
		return syscall.ENOENT
	}
	newParentPath, ok := e.nodePathLocked(newParent)
	if !ok {
		return syscall.ENOENT
	}
	srcName := oldParent.childNames[oldKey]
	if srcName == "" {
		srcName = src.name
	}
	fromPath := joinSpacePath(oldParentPath, srcName)
	toPath := joinSpacePath(newParentPath, newName)

	replace := false
	if targetIno, targetExists := newParent.children[newKey]; targetExists && targetIno != srcIno {
		if noReplace {
			return syscall.EEXIST
		}
		target := e.nodes[targetIno]
		if target != nil {
			if src.kind == "folder" && target.kind != "folder" {
				return syscall.ENOTDIR
			}
			if src.kind != "folder" && target.kind == "folder" {
				return syscall.EISDIR
			}
			if target.kind == "folder" && len(target.children) > 0 {
				return syscall.ENOTEMPTY
			}
			replace = true
			if target.nlink > 0 {
				target.nlink--
			}
			if !e.detachLinkLocked(target, newParentIno, newKey) {
				target.unlinked = true
				target.parentIno = 0
				if isProvisionalID(target.itemID) && !e.inFlightInos[target.ino] {
					e.cancelOpsForInoLocked(target.ino)
				}
				if target.openHandles == 0 {
					e.forgetNodeLocked(target)
				}
			}
		}
	}

	delete(oldParent.children, oldKey)
	delete(oldParent.childNames, oldKey)
	newParent.children[newKey] = srcIno
	newParent.childNames[newKey] = newName
	if e.isPrimaryLinkLocked(src, oldParentIno, oldKey) {
		src.parentIno = newParentIno
		src.name = newName
	} else {
		for i := range src.extraLinks {
			l := &src.extraLinks[i]
			if l.parentIno == oldParentIno && e.nameKey(l.name) == oldKey {
				l.parentIno = newParentIno
				l.name = newName
				break
			}
		}
	}
	now := time.Now()
	src.ctime = now
	oldParent.mtime = now
	newParent.mtime = now
	e.recordActivityLocked("rename", toPath, 0)

	e.enqueueLocked(dirtyOp{
		op:       opRename,
		ino:      srcIno,
		fromPath: fromPath,
		toPath:   toPath,
		replace:  replace,
	})
	return nil
}

func (e *Engine) Symlink(ctx context.Context, parentIno uint64, name, target string) (Attr, error) {
	if e.opts.ReadOnly {
		return Attr{}, syscall.EROFS
	}
	if err := validateName(name); err != nil {
		return Attr{}, err
	}
	if target == "" {
		return Attr{}, syscall.EINVAL
	}
	if err := e.ensureDirHydrated(ctx, parentIno); err != nil {
		return Attr{}, err
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	parent, ok := e.nodes[parentIno]
	if !ok {
		return Attr{}, syscall.ENOENT
	}
	if parent.kind != "folder" {
		return Attr{}, syscall.ENOTDIR
	}
	key := e.nameKey(name)
	if _, exists := parent.children[key]; exists {
		return Attr{}, syscall.EEXIST
	}
	parentPath, ok := e.nodePathLocked(parent)
	if !ok {
		return Attr{}, syscall.ENOENT
	}
	now := time.Now()
	ino := e.nextIno
	e.nextIno++
	m := uint32(0o777)
	n := &node{
		ino:        ino,
		itemID:     fmt.Sprintf("local-%d", ino),
		parentIno:  parentIno,
		name:       name,
		kind:       "symlink",
		mode:       syscall.S_IFLNK | m,
		size:       uint64(len(target)),
		version:    1,
		linkTarget: target,
		atime:      now,
		mtime:      now,
		ctime:      now,
		dirty:      true,
		dirtyMeta:  true,
		cache:      nodeCache{cacheDir: e.opts.CacheDir},
	}
	e.nodes[ino] = n
	e.itemIDToIno[n.itemID] = ino
	parent.children[key] = ino
	parent.childNames[key] = name
	parent.mtime = now
	parent.ctime = now

	fullMode := uint32(syscall.S_IFLNK | m)
	e.enqueueLocked(dirtyOp{
		op:      opSymlink,
		ino:     ino,
		path:    joinSpacePath(parentPath, name),
		target:  target,
		mode:    &fullMode,
		parents: true,
	})
	return e.nodeAttrLocked(n), nil
}

func (e *Engine) Readlink(_ context.Context, ino uint64) (string, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	n, ok := e.nodes[ino]
	if !ok {
		return "", syscall.ENOENT
	}
	if n.kind != "symlink" {
		return "", syscall.EINVAL
	}
	return n.linkTarget, nil
}

func (e *Engine) Link(ctx context.Context, targetIno uint64, newParentIno uint64, newName string) (Attr, error) {
	if e.opts.ReadOnly {
		return Attr{}, syscall.EROFS
	}
	if _, ok := e.opts.Backend.(linkBackend); !ok {
		return Attr{}, syscall.EPERM
	}
	if err := validateName(newName); err != nil {
		return Attr{}, err
	}
	if err := e.ensureDirHydrated(ctx, newParentIno); err != nil {
		return Attr{}, err
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	target, ok := e.nodes[targetIno]
	if !ok || target.unlinked {
		return Attr{}, syscall.ENOENT
	}
	if target.kind == "folder" {
		return Attr{}, syscall.EPERM
	}
	parent, ok := e.nodes[newParentIno]
	if !ok || parent.unlinked {
		return Attr{}, syscall.ENOENT
	}
	if parent.kind != "folder" {
		return Attr{}, syscall.ENOTDIR
	}
	key := e.nameKey(newName)
	if _, exists := parent.children[key]; exists {
		return Attr{}, syscall.EEXIST
	}
	fromPath, ok := e.nodePathLocked(target)
	if !ok {
		return Attr{}, syscall.ENOENT
	}
	parentPath, ok := e.nodePathLocked(parent)
	if !ok {
		return Attr{}, syscall.ENOENT
	}
	if target.nlink < 1+len(target.extraLinks) {
		target.nlink = 1 + len(target.extraLinks)
	}
	target.nlink++
	target.extraLinks = append(target.extraLinks, linkRef{parentIno: newParentIno, name: newName})
	parent.children[key] = target.ino
	parent.childNames[key] = newName
	now := time.Now()
	parent.mtime = now
	parent.ctime = now
	target.ctime = now
	e.enqueueLocked(dirtyOp{
		op:       opLink,
		ino:      target.ino,
		fromPath: fromPath,
		toPath:   joinSpacePath(parentPath, newName),
		linkDir:  newParentIno,
		linkName: newName,
	})
	return e.nodeAttrLocked(target), nil
}

func (e *Engine) Statfs(_ context.Context, _ uint64) StatfsResult {
	const blockSize = uint32(4096)
	const totalBytes = uint64(1 << 40)
	blocks := totalBytes / uint64(blockSize)
	return StatfsResult{
		Blocks:  blocks,
		Bfree:   blocks / 2,
		Bavail:  blocks / 2,
		Files:   1_000_000,
		Ffree:   900_000,
		Bsize:   blockSize,
		Frsize:  blockSize,
		Namemax: 255,
	}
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
