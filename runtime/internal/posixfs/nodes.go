package posixfs

import (
	"context"
	"sort"
	"strings"
	"syscall"
	"time"

	"supadrive/internal/spaceapi"
)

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
