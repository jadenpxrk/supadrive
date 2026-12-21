package posixfs

import (
	"context"
	"errors"
	"net/http"
	"time"

	"supadrive/internal/spaceapi"
)

const (
	sseInitialBackoff = 250 * time.Millisecond
	sseMaxBackoff     = 5 * time.Second
)

type eventSubscriber interface {
	SubscribeEvents(ctx context.Context, afterRev int64, branch string, onRevision func(int64)) error
}

type handlerSubscriber interface {
	SubscribeEventsWithHandlers(ctx context.Context, afterRev int64, branch string, handlers spaceapi.EventHandlers) error
}

type subscribeFunc func(ctx context.Context, afterRev int64, branch string, handlers spaceapi.EventHandlers) error

func (e *Engine) pollLoop() {
	defer e.wg.Done()
	ticker := time.NewTicker(e.opts.PollInterval)
	defer ticker.Stop()

	for {
		select {
		case <-e.stopCh:
			return
		case <-ticker.C:
			if e.checkAuthCutoff(e.PollChanges(context.Background())) {
				return
			}
		}
	}
}

func (e *Engine) sseLoop(ctx context.Context, subscribe subscribeFunc) {
	defer e.wg.Done()
	backoff := sseInitialBackoff

	for {
		if ctx.Err() != nil || e.AccessCutoff() != "" {
			return
		}
		e.mu.Lock()
		after := e.lastRevision
		e.mu.Unlock()

		err := subscribe(ctx, after, e.opts.Branch, spaceapi.EventHandlers{
			OnRevision: func(rev int64) {
				e.mu.Lock()
				stale := rev <= e.lastRevision
				e.mu.Unlock()
				if stale {
					return
				}
				_ = e.PollChanges(ctx)
			},
			OnKeyRevoked: func(ev spaceapi.KeyRevokedEvent) {
				e.handleKeyRevoked(ctx, ev)
			},
		})
		if ctx.Err() != nil {
			return
		}
		if e.checkAuthCutoff(err) {
			return
		}
		if err == nil {
			backoff = sseInitialBackoff
		}
		timer := time.NewTimer(backoff)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		if backoff < sseMaxBackoff {
			backoff *= 2
			if backoff > sseMaxBackoff {
				backoff = sseMaxBackoff
			}
		}
	}
}

func (e *Engine) handleKeyRevoked(ctx context.Context, ev spaceapi.KeyRevokedEvent) {
	if ev.FileSpaceID != "" && e.opts.FileSpaceID != "" && ev.FileSpaceID != e.opts.FileSpaceID {
		return
	}
	if e.opts.KeyID != "" {
		for _, id := range ev.KeyIDs {
			if id == e.opts.KeyID {
				e.triggerCutoff("MountGrantRevoked")
				return
			}
		}
		return
	}
	e.checkAuthCutoff(e.PollChanges(ctx))
}

func (e *Engine) checkAuthCutoff(err error) bool {
	var apiErr *spaceapi.APIError
	if !errors.As(err, &apiErr) {
		return false
	}
	switch apiErr.StatusCode {
	case http.StatusUnauthorized:
		e.triggerCutoff("MountAuthorizationExpired")
		return true
	case http.StatusForbidden:
		e.triggerCutoff("MountGrantRevoked")
		return true
	}
	return false
}

func (e *Engine) triggerCutoff(reason string) {
	e.mu.Lock()
	if e.accessCutoff != "" {
		e.mu.Unlock()
		return
	}
	e.accessCutoff = reason
	e.mu.Unlock()
	if e.opts.OnCutoff != nil {
		e.opts.OnCutoff(reason)
	}
}

func (e *Engine) AccessCutoff() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.accessCutoff
}

func (e *Engine) PollChanges(ctx context.Context) error {
	if e.opts.TeamID == "" || e.opts.WorkspaceID == "" || e.opts.FileSpaceID == "" {
		return nil
	}
	e.mu.Lock()
	after := e.lastRevision
	e.mu.Unlock()

	resp, err := e.opts.Backend.Changes(ctx, e.opts.TeamID, e.opts.WorkspaceID, e.opts.FileSpaceID, after, 100)
	if err != nil {
		return err
	}

	e.mu.Lock()
	var invalidations []Invalidation
	if resp.SnapshotRequired {
		for _, n := range e.nodes {
			if n.kind == "folder" && !isProvisionalID(n.itemID) {
				n.hydrated = false
			}
			if !n.dirty && !isProvisionalID(n.itemID) {
				if n.kind == "file" {
					e.dropCacheLocked(n)
				}
				invalidations = append(invalidations, Invalidation{Ino: n.ino, ParentIno: n.parentIno, Name: n.name})
			}
		}
	} else {
		targetBranch := e.opts.Branch
		if targetBranch == "" {
			targetBranch = "main"
		}
		startRev := e.lastRevision
		maxRev := startRev
		for _, ch := range resp.Changes {
			if ch.Revision <= startRev {
				continue
			}
			if ch.Revision > maxRev {
				maxRev = ch.Revision
			}
			switch ch.Operation {
			case "upsert":
				if ch.Item == nil {
					continue
				}
				chBranch := ch.Item.BranchID
				if chBranch == "" {
					chBranch = "main"
				}
				if chBranch != targetBranch {
					continue
				}
				parentIno := RootIno
				if ch.Item.ParentItemID != nil && *ch.Item.ParentItemID != "" {
					if pIno, ok := e.itemIDToIno[*ch.Item.ParentItemID]; ok {
						parentIno = pIno
					} else {
						for _, n := range e.nodes {
							if n.kind == "folder" && !isProvisionalID(n.itemID) {
								n.hydrated = false
							}
						}
						continue
					}
				}
				parent := e.nodes[parentIno]
				if parent != nil && parent.kind == "folder" {
					parent.hydrated = false
				}
				decodedName := e.decodeRemoteName(ch.Item.Name)
				if existingIno, ok := e.itemIDToIno[ch.Item.ID]; ok {
					if existing := e.nodes[existingIno]; existing != nil && !existing.dirty {
						itemCopy := *ch.Item
						itemCopy.Name = decodedName
						e.upsertItemLocked(parentIno, itemCopy)
						invalidations = append(invalidations, Invalidation{Ino: existingIno, ParentIno: parentIno, Name: decodedName})
					}
				} else {
					invalidations = append(invalidations, Invalidation{ParentIno: parentIno, Name: decodedName})
				}
			case "delete":
				if existingIno, ok := e.itemIDToIno[ch.ItemID]; ok {
					existing := e.nodes[existingIno]
					if existing == nil || existing.dirty {
						continue
					}
					if ch.ItemID != existing.itemID {
						for _, l := range existing.extraLinks {
							if l.itemID == ch.ItemID {
								if parent, ok := e.nodes[l.parentIno]; ok {
									key := e.nameKey(l.name)
									if parent.children[key] == existingIno {
										delete(parent.children, key)
										delete(parent.childNames, key)
									}
									parent.hydrated = false
								}
								e.detachLinkLocked(existing, l.parentIno, e.nameKey(l.name))
								if existing.nlink > 0 {
									existing.nlink--
								}
								invalidations = append(invalidations, Invalidation{Ino: existingIno, ParentIno: l.parentIno, Name: l.name})
								break
							}
						}
						continue
					}
					parentIno := existing.parentIno
					oldName := existing.name
					if parent, ok := e.nodes[parentIno]; ok {
						key := e.nameKey(oldName)
						if parent.children[key] == existingIno {
							delete(parent.children, key)
							delete(parent.childNames, key)
						}
						parent.hydrated = false
					}
					if e.detachLinkLocked(existing, parentIno, e.nameKey(oldName)) {
						if existing.nlink > 0 {
							existing.nlink--
						}
					} else {
						existing.unlinked = true
						existing.parentIno = 0
						if existing.openHandles == 0 {
							e.forgetNodeLocked(existing)
						}
					}
					invalidations = append(invalidations, Invalidation{Ino: existingIno, ParentIno: parentIno, Name: oldName})
				}
			}
		}
		if maxRev > e.lastRevision {
			e.lastRevision = maxRev
		}
	}
	if (resp.SnapshotRequired || !resp.HasMore) && resp.Revision > e.lastRevision {
		e.lastRevision = resp.Revision
	}
	fn := e.onInvalidate
	e.mu.Unlock()
	if fn != nil {
		for _, inv := range invalidations {
			fn(inv)
		}
	}
	return nil
}
