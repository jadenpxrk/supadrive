package main

import (
	"context"
	"fmt"
	"path/filepath"
	"sync"

	"supadrive/internal/pincache"
)

type pinCoordinator struct {
	mountPath   string
	pinListPath string
	policyPath  string
	outPath     string
	cacheRoot   string
	// nil when the watcher runs without API credentials.
	copyLink   func(ctx context.Context, namespacePath, relPath string) error
	mu         sync.Mutex
	lastFailed []string
	wake       chan struct{}
}

func startPinCoordinator(mountPath, outPath, cacheRoot string, copyLink func(ctx context.Context, namespacePath, relPath string) error) *pinCoordinator {
	coordinator := &pinCoordinator{
		mountPath:   mountPath,
		pinListPath: pincache.PinListPath(outPath),
		policyPath:  pincache.CachePolicyPath(outPath),
		outPath:     outPath,
		cacheRoot:   cacheRoot,
		copyLink:    copyLink,
		wake:        make(chan struct{}, 1),
	}
	if startPinNotificationObserver(coordinator.handleNotification) {
		coordinator.broadcastState()
	}
	return coordinator
}

func (coordinator *pinCoordinator) handleNotification(name, object string) {
	switch name {
	case pincache.PinChangedNotification:
		event, err := pincache.ParsePinEvent(object)
		if err != nil {
			fmt.Printf("pinEventRejected object=%q error=%q\n", object, err.Error())
			return
		}
		if coordinator.mountPath != "" && event.MountPath != "" &&
			filepath.Clean(event.MountPath) != filepath.Clean(coordinator.mountPath) {
			return
		}
		coordinator.mu.Lock()
		changed, err := pincache.ApplyPinEvent(coordinator.pinListPath, event)
		coordinator.mu.Unlock()
		if err != nil {
			fmt.Printf("pinEventApplyFailed action=%s path=%q error=%q\n", event.Action, event.Path, err.Error())
			return
		}
		fmt.Printf("pinEvent action=%s path=%q mountPath=%q changed=%t pinList=%s\n", event.Action, event.Path, event.MountPath, changed, coordinator.pinListPath)
		coordinator.broadcastState()
		if changed {
			select {
			case coordinator.wake <- struct{}{}:
			default:
			}
		}
	case pincache.PinStateRequestNotification:
		coordinator.broadcastState()
	case pincache.CopyLinkNotification:
		event, err := pincache.ParseCopyLinkEvent(object)
		if err != nil {
			fmt.Printf("copyLinkRejected object=%q error=%q\n", object, err.Error())
			return
		}
		if coordinator.mountPath != "" && event.MountPath != "" &&
			filepath.Clean(event.MountPath) != filepath.Clean(coordinator.mountPath) {
			return
		}
		if coordinator.copyLink == nil {
			fmt.Printf("copyLinkUnavailable path=%q reason=no-api-config\n", event.Path)
			return
		}
		if err := coordinator.copyLink(context.Background(), coordinator.outPath, event.Path); err != nil {
			fmt.Printf("copyLinkFailed path=%q error=%q\n", event.Path, err.Error())
			return
		}
		fmt.Printf("copyLink path=%q mountPath=%q\n", event.Path, event.MountPath)
	}
}

func (coordinator *pinCoordinator) broadcastState() {
	coordinator.mu.Lock()
	list, err := pincache.ReadPinList(coordinator.pinListPath)
	lastFailed := append([]string(nil), coordinator.lastFailed...)
	coordinator.mu.Unlock()
	if err != nil {
		fmt.Printf("pinStateReadFailed pinList=%s error=%q\n", coordinator.pinListPath, err.Error())
		return
	}
	var pinning, failed []string
	if namespace, err := readNamespace(coordinator.outPath); err == nil {
		pinning, failed = pincache.PinStateArrays(namespace, list.Paths, coordinator.cacheRoot, lastFailed)
	}
	postPinStateChanged(pincache.PinStatePayload(coordinator.mountPath, list.Paths, pinning, failed))
}

func (coordinator *pinCoordinator) prefetchTick(ctx context.Context) {
	if coordinator.cacheRoot == "" {
		return
	}
	coordinator.mu.Lock()
	list, err := pincache.ReadPinList(coordinator.pinListPath)
	coordinator.mu.Unlock()
	if err != nil || len(list.Paths) == 0 {
		return
	}
	namespace, err := readNamespace(coordinator.outPath)
	if err != nil {
		return
	}
	policy := pincache.ReadCachePolicy(coordinator.policyPath)
	cacheSizeBytes := policy.CacheSizeBytes
	logf := func(format string, args ...any) { fmt.Printf(format, args...) }
	summary := pincache.Prefetch(ctx, namespace, list.Paths, coordinator.cacheRoot, cacheSizeBytes,
		pincache.NewRateLimiter(policy.DownloadBytesPerSecond), logf)
	if summary.PiecesFetched > 0 || summary.EvictedFiles > 0 || summary.Failures > 0 {
		fmt.Printf("pinPrefetch pinnedFiles=%d pieces=%d fetchedBytes=%d evicted=%d failures=%d budgetExceeded=%t cacheSizeBytes=%d\n",
			summary.FilesChecked, summary.PiecesFetched, summary.FetchedBytes, summary.EvictedFiles, summary.Failures, summary.BudgetExceeded, cacheSizeBytes)
	}
	coordinator.mu.Lock()
	coordinator.lastFailed = summary.FailedPaths
	coordinator.mu.Unlock()
	// Finder badges follow prefetch progress, not only pin/unpin events.
	coordinator.broadcastState()
}
