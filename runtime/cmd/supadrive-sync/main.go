package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"supadrive/internal/filemutation"
	"supadrive/internal/pincache"
	"supadrive/internal/syncworker"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"
)

type fsNamespace = syncworker.Namespace
type fsFile = syncworker.File
type remoteManifest = syncworker.RemoteManifest
type manifestFile = syncworker.ManifestFile
type fsChunk = syncworker.Chunk
type priorityManifest = syncworker.PriorityManifest
type priorityRequest = syncworker.PriorityRequest
type priorityRequestedChunk = syncworker.PriorityRequestedChunk
type writeManifest = syncworker.WriteManifest
type writtenFile = syncworker.WrittenFile
type autoWritePublishSummary = syncworker.AutoWritePublishSummary

type revisionEventSubscriber interface {
	SubscribeRevisions(context.Context, int64, func(filemutation.RevisionEvent)) error
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintf(os.Stderr, "%s: %v\n", commandName(), err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		return usage()
	}
	switch args[0] {
	case "publish":
		return runPublish(args[1:])
	case "publish-progressive":
		return runPublishProgressive(args[1:])
	case "publish-priority":
		return runPublishPriority(args[1:])
	case "publish-write":
		return runPublishWrite(args[1:])
	case "subscribe":
		return runSubscribe(args[1:])
	case "watch":
		return runWatch(args[1:])
	default:
		return usage()
	}
}

func usage() error {
	return fmt.Errorf("usage: %s publish|publish-write|publish-progressive|publish-priority|subscribe|watch [flags]", commandName())
}

func commandName() string {
	name := filepath.Base(os.Args[0])
	if name == "" || name == "." {
		return "supadrive-sync"
	}
	return name
}

func stdoutLogf(format string, args ...any) {
	fmt.Printf(format, args...)
}

func runPublish(args []string) error {
	flags := flag.NewFlagSet("publish", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	deviceID := flags.String("device-id", "", "publishing Supadrive device ID")
	namespacePath := flags.String("namespace", "", "local namespace DB JSON to publish")
	bucket := flags.String("bucket", "", "S3 bucket for Supadrive control object")
	region := flags.String("region", "", "AWS region")
	controlKey := flags.String("control-key", "", "S3 key for Supadrive namespace manifest/control object")
	endpointURL := flags.String("endpoint-url", "", "optional S3-compatible endpoint URL")
	profile := flags.String("profile", "", "optional AWS shared config profile")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *deviceID == "" || *namespacePath == "" || *bucket == "" || *region == "" || *controlKey == "" {
		return fmt.Errorf("--device-id, --namespace, --bucket, --region, and --control-key are required")
	}

	namespace, err := readNamespace(*namespacePath)
	if err != nil {
		return err
	}
	manifest := manifestFromNamespace(namespace, *deviceID)

	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return fmt.Errorf("encode remote manifest: %w", err)
	}
	data = append(data, '\n')

	ctx := context.Background()
	client, err := newS3Client(ctx, *region, *endpointURL, *profile)
	if err != nil {
		return err
	}
	start := time.Now()
	_, err = client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:      aws.String(*bucket),
		Key:         aws.String(*controlKey),
		Body:        bytes.NewReader(data),
		ContentType: aws.String("application/vnd.supadrive.namespace+json"),
	})
	if err != nil {
		return fmt.Errorf("put control manifest: %w", err)
	}

	fmt.Printf("publisherDeviceID=%s\n", *deviceID)
	fmt.Printf("remoteControl=s3://%s/%s\n", *bucket, *controlKey)
	fmt.Printf("objectsPublished=%d\n", len(manifest.Files))
	for _, file := range manifest.Files {
		fmt.Printf("published fileID=%s key=%q path=%q size=%d type=%q\n", file.FileID, file.Key, file.Path, file.LogicalSizeBytes, file.Type)
	}
	fmt.Printf("backendRequests controlPut=1 controlGet=0 rangeGet=0 contentBytes=0 elapsedMs=%d\n", time.Since(start).Milliseconds())
	return nil
}

func runPublishWrite(args []string) error {
	flags := flag.NewFlagSet("publish-write", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	deviceID := flags.String("device-id", "", "publishing Supadrive device ID")
	namespacePath := flags.String("namespace", "", "local namespace DB JSON to update and publish")
	writeManifestPath := flags.String("write-manifest", "", "FSKit local write manifest JSON")
	bucket := flags.String("bucket", "", "S3 bucket for written objects and Supadrive control object")
	region := flags.String("region", "", "AWS region")
	controlKey := flags.String("control-key", "", "S3 key for Supadrive namespace manifest/control object")
	objectPrefix := flags.String("object-prefix", "_supadrive/objects/workspaces/default/uploads", "S3 prefix for uploaded Supadrive objects")
	endpointURL := flags.String("endpoint-url", "", "optional S3-compatible endpoint URL")
	profile := flags.String("profile", "", "optional AWS shared config profile")
	presignExpires := flags.Duration("presign-expires", time.Hour, "presigned read URL lifetime")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *deviceID == "" || *namespacePath == "" || *writeManifestPath == "" || *bucket == "" || *region == "" || *controlKey == "" {
		return fmt.Errorf("--device-id, --namespace, --write-manifest, --bucket, --region, and --control-key are required")
	}

	namespace, err := readNamespace(*namespacePath)
	if err != nil {
		return err
	}
	writes, err := readWriteManifest(*writeManifestPath)
	if err != nil {
		return err
	}

	ctx := context.Background()
	client, err := newS3Client(ctx, *region, *endpointURL, *profile)
	if err != nil {
		return err
	}
	presigner := s3.NewPresignClient(client)
	start := time.Now()
	var uploadedBytes int64
	for _, written := range writes.Files {
		staged, err := os.ReadFile(written.StagedPath)
		if err != nil {
			return fmt.Errorf("read staged file %q: %w", written.StagedPath, err)
		}
		objectKey := pathJoinS3(*objectPrefix, strings.TrimPrefix(written.Path, "/"))
		_, err = client.PutObject(ctx, &s3.PutObjectInput{
			Bucket:      aws.String(*bucket),
			Key:         aws.String(objectKey),
			Body:        bytes.NewReader(staged),
			ContentType: aws.String(firstNonEmpty(written.Type, "application/octet-stream")),
		})
		if err != nil {
			return fmt.Errorf("put written object %q: %w", objectKey, err)
		}
		presigned, err := presigner.PresignGetObject(ctx, &s3.GetObjectInput{
			Bucket: aws.String(*bucket),
			Key:    aws.String(objectKey),
		}, s3.WithPresignExpires(*presignExpires))
		if err != nil {
			return fmt.Errorf("presign written object %q: %w", objectKey, err)
		}
		uploadedBytes += int64(len(staged))
		upsertNamespaceFile(&namespace, fsFile{
			Path:             written.Path,
			LogicalSizeBytes: int64(len(staged)),
			ModifiedTime:     written.ModifiedTime,
			Workspace:        firstNonEmpty(written.Workspace, namespace.Workspace),
			Source:           "s3://" + *bucket,
			Type:             firstNonEmpty(written.Type, "application/octet-stream"),
			BackendType:      "presigned-url",
			URL:              presigned.URL,
			Bucket:           *bucket,
			Region:           *region,
			Key:              objectKey,
			Endpoint:         *endpointURL,
			Tags:             tagsForWrittenFile(written.Path, written.Type),
		})
		fmt.Printf("uploaded path=%q key=%q bytes=%d contentType=%q\n", written.Path, objectKey, len(staged), written.Type)
	}
	if err := writeNamespace(*namespacePath, namespace); err != nil {
		return err
	}

	manifest := manifestFromNamespace(namespace, *deviceID)
	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return fmt.Errorf("encode remote manifest: %w", err)
	}
	data = append(data, '\n')
	_, err = client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:      aws.String(*bucket),
		Key:         aws.String(*controlKey),
		Body:        bytes.NewReader(data),
		ContentType: aws.String("application/vnd.supadrive.namespace+json"),
	})
	if err != nil {
		return fmt.Errorf("put control manifest: %w", err)
	}

	fmt.Printf("publisherDeviceID=%s\n", *deviceID)
	fmt.Printf("remoteControl=s3://%s/%s\n", *bucket, *controlKey)
	fmt.Printf("objectsUploaded=%d\n", len(writes.Files))
	fmt.Printf("uploadedBytes=%d\n", uploadedBytes)
	fmt.Printf("objectsPublished=%d\n", len(manifest.Files))
	fmt.Printf("backendRequests objectPut=%d controlPut=1 controlGet=0 rangeGet=0 elapsedMs=%d\n", len(writes.Files), time.Since(start).Milliseconds())
	return nil
}

func runPublishProgressive(args []string) error {
	flags := flag.NewFlagSet("publish-progressive", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	deviceID := flags.String("device-id", "", "publishing Supadrive device ID")
	namespacePath := flags.String("namespace", "", "local namespace DB JSON to update and publish")
	writeManifestPath := flags.String("write-manifest", "", "FSKit local write manifest JSON")
	bucket := flags.String("bucket", "", "S3 bucket for written chunks and Supadrive control object")
	region := flags.String("region", "", "AWS region")
	controlKey := flags.String("control-key", "", "S3 key for Supadrive namespace manifest/control object")
	priorityKey := flags.String("priority-key", "", "optional S3 key for Supadrive priority request control object")
	objectPrefix := flags.String("object-prefix", "_supadrive/objects/workspaces/default/progressive", "S3 prefix for uploaded progressive chunks")
	endpointURL := flags.String("endpoint-url", "", "optional S3-compatible endpoint URL")
	profile := flags.String("profile", "", "optional AWS shared config profile")
	chunkSize := flags.Int64("chunk-size", 8<<20, "progressive upload chunk size in bytes")
	throttle := flags.Duration("throttle", 2*time.Second, "delay after each chunk manifest update")
	priorityPoll := flags.Duration("priority-poll", time.Second, "maximum wait while polling priority requests before choosing next normal chunk")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *deviceID == "" || *namespacePath == "" || *writeManifestPath == "" || *bucket == "" || *region == "" || *controlKey == "" {
		return fmt.Errorf("--device-id, --namespace, --write-manifest, --bucket, --region, and --control-key are required")
	}
	if *chunkSize <= 0 {
		return fmt.Errorf("--chunk-size must be positive")
	}

	namespace, err := readNamespace(*namespacePath)
	if err != nil {
		return err
	}
	writes, err := readWriteManifest(*writeManifestPath)
	if err != nil {
		return err
	}
	written, skippedSidecars, ok := firstProgressiveWrittenFile(writes.Files)
	if !ok {
		return fmt.Errorf("no non-AppleDouble staged file found in %s", *writeManifestPath)
	}

	staged, err := os.Open(written.StagedPath)
	if err != nil {
		return fmt.Errorf("open staged file %q: %w", written.StagedPath, err)
	}
	defer staged.Close()
	stat, err := staged.Stat()
	if err != nil {
		return fmt.Errorf("stat staged file %q: %w", written.StagedPath, err)
	}
	logicalSize := stat.Size()
	objectBase := pathJoinS3(*objectPrefix, strings.TrimPrefix(written.Path, "/"))
	now := time.Now().UTC()
	progressFile := fsFile{
		Path:             written.Path,
		LogicalSizeBytes: logicalSize,
		ModifiedTime:     firstNonEmpty(written.ModifiedTime, now.Format(time.RFC3339)),
		Workspace:        firstNonEmpty(written.Workspace, namespace.Workspace),
		Source:           "s3://" + *bucket,
		Type:             firstNonEmpty(written.Type, "application/octet-stream"),
		BackendType:      "chunked-s3",
		Bucket:           *bucket,
		Region:           *region,
		Key:              objectBase,
		Endpoint:         *endpointURL,
		Tags:             append(tagsForWrittenFile(written.Path, written.Type), "progressive-upload"),
		UploadStatus:     "uploading",
		ChunkSizeBytes:   *chunkSize,
		Chunks:           nil,
	}

	ctx := context.Background()
	client, err := newS3Client(ctx, *region, *endpointURL, *profile)
	if err != nil {
		return err
	}
	start := time.Now()
	upsertNamespaceFile(&namespace, progressFile)
	if err := writeNamespace(*namespacePath, namespace); err != nil {
		return err
	}
	if err := putControlManifest(ctx, client, *bucket, *controlKey, namespace, *deviceID); err != nil {
		return err
	}
	firstPublish := time.Now()
	fmt.Printf("progressiveFile=%q\n", written.Path)
	fmt.Printf("logicalSize=%d\n", logicalSize)
	fmt.Printf("chunkSize=%d\n", *chunkSize)
	fmt.Printf("appleDoubleSidecarsSkipped=%d\n", skippedSidecars)
	fmt.Printf("initialStatus=uploading\n")
	fmt.Printf("firstMetadataPublishedAt=%s\n", firstPublish.UTC().Format(time.RFC3339Nano))

	chunkCount := int((logicalSize + *chunkSize - 1) / *chunkSize)
	buffer := make([]byte, *chunkSize)
	var uploadedBytes int64
	var objectPutCount int
	uploadedChunks := make(map[int]bool, chunkCount)
	priorityHandled := make(map[string]bool)
	for len(uploadedChunks) < chunkCount {
		index, priorityRequestID, err := nextUploadIndex(ctx, client, *bucket, *priorityKey, written.Path, chunkCount, uploadedChunks, priorityHandled)
		if err != nil {
			return err
		}
		if index < 0 && *priorityKey != "" && *priorityPoll > 0 {
			time.Sleep(*priorityPoll)
			index, priorityRequestID, err = nextUploadIndex(ctx, client, *bucket, *priorityKey, written.Path, chunkCount, uploadedChunks, priorityHandled)
			if err != nil {
				return err
			}
		}
		if index < 0 {
			index = nextSequentialUploadIndex(chunkCount, uploadedChunks)
		}
		if index < 0 {
			break
		}
		offset := int64(index) * *chunkSize
		want := *chunkSize
		if remaining := logicalSize - offset; remaining < want {
			want = remaining
		}
		chunk := buffer[:want]
		if _, err := staged.ReadAt(chunk, offset); err != nil && err != io.EOF {
			return fmt.Errorf("read staged chunk index=%d offset=%d: %w", index, offset, err)
		}
		chunkKey := fmt.Sprintf("%s.chunk-%06d", objectBase, index)
		_, err = client.PutObject(ctx, &s3.PutObjectInput{
			Bucket:      aws.String(*bucket),
			Key:         aws.String(chunkKey),
			Body:        bytes.NewReader(chunk),
			ContentType: aws.String(firstNonEmpty(written.Type, "application/octet-stream")),
		})
		if err != nil {
			return fmt.Errorf("put progressive chunk %q: %w", chunkKey, err)
		}
		objectPutCount++
		uploadedBytes += want
		uploadedChunks[index] = true
		progressFile.Chunks = append(progressFile.Chunks, fsChunk{
			Index:      index,
			Offset:     offset,
			Length:     want,
			Bucket:     *bucket,
			Region:     *region,
			Key:        chunkKey,
			Endpoint:   *endpointURL,
			Status:     "available",
			UploadedAt: time.Now().UTC().Format(time.RFC3339Nano),
		})
		progressFile.UploadStatus = "uploading"
		upsertNamespaceFile(&namespace, progressFile)
		if err := writeNamespace(*namespacePath, namespace); err != nil {
			return err
		}
		if err := putControlManifest(ctx, client, *bucket, *controlKey, namespace, *deviceID); err != nil {
			return err
		}
		fmt.Printf("chunkAvailable index=%d offset=%d length=%d key=%q availableChunks=%d uploadedBytes=%d publishedAt=%s elapsedMs=%d\n",
			index, offset, want, chunkKey, len(progressFile.Chunks), uploadedBytes, time.Now().UTC().Format(time.RFC3339Nano), time.Since(start).Milliseconds())
		if priorityRequestID != "" {
			fmt.Printf("priorityUpload requestID=%s index=%d offset=%d length=%d elapsedMs=%d\n", priorityRequestID, index, offset, want, time.Since(start).Milliseconds())
		}
		if len(uploadedChunks) < chunkCount && *throttle > 0 {
			time.Sleep(*throttle)
		}
	}

	progressFile.UploadStatus = "complete"
	upsertNamespaceFile(&namespace, progressFile)
	if err := writeNamespace(*namespacePath, namespace); err != nil {
		return err
	}
	if err := putControlManifest(ctx, client, *bucket, *controlKey, namespace, *deviceID); err != nil {
		return err
	}
	fmt.Printf("completeStatus=complete\n")
	fmt.Printf("fullUploadCompletedAt=%s\n", time.Now().UTC().Format(time.RFC3339Nano))
	fmt.Printf("backendRequests objectPut=%d controlPut=%d controlGet=0 rangeGet=0 uploadedBytes=%d elapsedMs=%d\n",
		objectPutCount, objectPutCount+2, uploadedBytes, time.Since(start).Milliseconds())
	return nil
}

func runSubscribe(args []string) error {
	flags := flag.NewFlagSet("subscribe", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	deviceID := flags.String("device-id", "", "subscribing Supadrive device ID")
	outPath := flags.String("out", "", "local namespace DB JSON output path")
	cacheRoot := flags.String("cache-root", "", "hidden FSKit range cache root for this device")
	bucket := flags.String("bucket", "", "S3 bucket for Supadrive control object")
	region := flags.String("region", "", "AWS region")
	controlKey := flags.String("control-key", "", "S3 key for Supadrive namespace manifest/control object")
	endpointURL := flags.String("endpoint-url", "", "optional S3-compatible endpoint URL")
	profile := flags.String("profile", "", "optional AWS shared config profile")
	presignExpires := flags.Duration("presign-expires", time.Hour, "presigned read URL lifetime")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *deviceID == "" || *outPath == "" || *bucket == "" || *region == "" || *controlKey == "" {
		return fmt.Errorf("--device-id, --out, --bucket, --region, and --control-key are required")
	}

	ctx := context.Background()
	client, err := newS3Client(ctx, *region, *endpointURL, *profile)
	if err != nil {
		return err
	}
	start := time.Now()
	out, err := client.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(*bucket),
		Key:    aws.String(*controlKey),
	})
	if err != nil {
		return fmt.Errorf("get control manifest: %w", err)
	}
	defer out.Body.Close()
	data, err := io.ReadAll(out.Body)
	if err != nil {
		return fmt.Errorf("read control manifest: %w", err)
	}

	var manifest remoteManifest
	if err := json.Unmarshal(data, &manifest); err != nil {
		return fmt.Errorf("decode control manifest: %w", err)
	}

	readURLSigner := s3ReadURLSigner{presigner: s3.NewPresignClient(client)}
	namespace, skippedAppleDouble, err := namespaceFromManifest(ctx, readURLSigner, manifest, nil, *bucket, *region, *endpointURL, *cacheRoot, *presignExpires, time.Now())
	if err != nil {
		return err
	}
	namespace.DeviceID = *deviceID
	if err := writeNamespace(*outPath, namespace); err != nil {
		return err
	}

	fmt.Printf("subscriberDeviceID=%s\n", *deviceID)
	fmt.Printf("remoteControl=s3://%s/%s\n", *bucket, *controlKey)
	fmt.Printf("publisherDeviceID=%s\n", manifest.Publisher)
	fmt.Printf("publishedAt=%s\n", manifest.PublishedAt)
	fmt.Printf("localNamespaceDB=%s\n", *outPath)
	fmt.Printf("objectsReceived=%d\n", len(namespace.Files))
	fmt.Printf("appleDoubleSidecarsSkipped=%d\n", skippedAppleDouble)
	for _, file := range namespace.Files {
		fmt.Printf("received fileID=%s key=%q path=%q size=%d type=%q\n", stableFileID(file.Path), file.Key, file.Path, file.LogicalSizeBytes, file.Type)
	}
	fmt.Printf("backendRequests controlPut=0 controlGet=1 rangeGet=0 contentBytes=%d elapsedMs=%d\n", len(data), time.Since(start).Milliseconds())
	return nil
}

func runWatch(args []string) error {
	flags := flag.NewFlagSet("watch", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	deviceID := flags.String("device-id", "", "subscribing Supadrive device ID")
	outPath := flags.String("out", "", "local namespace DB JSON output path")
	cacheRoot := flags.String("cache-root", "", "hidden FSKit range cache root for this device")
	mountPath := flags.String("mount-path", "", "mount path of this Space, used to scope Finder pin notifications")
	bucket := flags.String("bucket", "", "S3 bucket for Supadrive control object")
	region := flags.String("region", "", "AWS region")
	controlKey := flags.String("control-key", "", "S3 key for Supadrive namespace manifest/control object")
	priorityKey := flags.String("priority-key", "", "optional S3 key for Supadrive priority request control object")
	priorityRequestsDir := flags.String("priority-requests-dir", "", "local FSKit priority request directory; defaults to sibling PriorityRequests next to --cache-root")
	writeManifestPath := flags.String("write-manifest", "", "local FSKit write manifest JSON; when set, staged writes are uploaded and published automatically")
	writeObjectPrefix := flags.String("write-object-prefix", "", "S3 prefix for objects written through Supadrive")
	writeChunkSize := flags.Int64("write-chunk-size", 8<<20, "chunk size for automatic staged-write uploads")
	apiBaseURL := flags.String("api-base-url", "", "Supadrive API base URL for short-lived storage grants")
	teamID := flags.String("team-id", "", "Supadrive team ID for storage grants")
	workspaceID := flags.String("workspace-id", "", "Supadrive workspace ID for storage grants")
	fileSpaceID := flags.String("file-space-id", "", "Supadrive filespace ID for storage grants")
	endpointURL := flags.String("endpoint-url", "", "optional S3-compatible endpoint URL")
	profile := flags.String("profile", "", "optional AWS shared config profile")
	presignExpires := flags.Duration("presign-expires", time.Hour, "presigned read URL lifetime")
	interval := flags.Duration("interval", 2*time.Second, "fallback poll interval when revision notifications are unavailable")
	maxUpdates := flags.Int("max-updates", 0, "stop after this many manifest updates; 0 means run until interrupted")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *deviceID == "" || *outPath == "" || *bucket == "" || *region == "" || *controlKey == "" {
		return fmt.Errorf("--device-id, --out, --bucket, --region, and --control-key are required")
	}
	if *interval <= 0 {
		return fmt.Errorf("--interval must be positive")
	}
	if *writeChunkSize <= 0 {
		return fmt.Errorf("--write-chunk-size must be positive")
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	// The desktop writes bandwidth limits into CachePolicy.json on connect, so
	// the throttle is fixed for the lifetime of this watcher.
	uploadLimiter := pincache.NewRateLimiter(pincache.ReadCachePolicy(pincache.CachePolicyPath(*outPath)).UploadBytesPerSecond)
	store, readURLSigner, err := watchStorage(ctx, watchStorageConfig{
		APIBaseURL:        *apiBaseURL,
		TeamID:            *teamID,
		WorkspaceID:       *workspaceID,
		FileSpaceID:       *fileSpaceID,
		DeviceID:          *deviceID,
		Bucket:            *bucket,
		Region:            *region,
		EndpointURL:       *endpointURL,
		Profile:           *profile,
		ControlKey:        *controlKey,
		PriorityKey:       *priorityKey,
		WriteObjectPrefix: firstNonEmpty(*writeObjectPrefix, defaultWriteObjectPrefix(*controlKey)),
		UploadLimiter:     uploadLimiter,
	})
	if err != nil {
		return err
	}
	controlReader := syncworker.ControlManifestReader{Store: store}
	var mutationClient syncworker.FileMutationClient
	var progressiveClient syncworker.ProgressiveFileMutationClient
	var priorityPublisher syncworker.PriorityManifestPublisher
	var revisionSubscriber revisionEventSubscriber
	if strings.TrimSpace(*apiBaseURL) != "" {
		client, clientErr := newFileMutationClient(storageGrantConfig{
			BaseURL: *apiBaseURL, TeamID: *teamID, WorkspaceID: *workspaceID, FileSpaceID: *fileSpaceID,
			DeviceID: *deviceID, ControlKey: *controlKey, PriorityKey: *priorityKey,
			ObjectPrefix:  firstNonEmpty(*writeObjectPrefix, defaultWriteObjectPrefix(*controlKey)),
			UploadLimiter: uploadLimiter,
		})
		if clientErr != nil {
			return clientErr
		}
		mutationClient = client
		progressiveClient = client
		priorityPublisher = client
		revisionSubscriber = client
	}

	var lastETag string
	var lastPublishedAt string
	var updates int
	var headCount int
	var controlGetCount int
	var contentBytes int
	var lastPrioritySignature string
	var priorityPutCount int
	var previousNamespace *fsNamespace
	if existing, readErr := readNamespace(*outPath); readErr == nil {
		previousNamespace = &existing
	}
	var lastAppliedRevision atomic.Int64
	if previousNamespace != nil {
		lastAppliedRevision.Store(previousNamespace.Revision)
	}
	revisionWake := make(chan struct{}, 1)
	if revisionSubscriber != nil {
		go subscribeToRevisionWakeups(ctx, revisionSubscriber, &lastAppliedRevision, revisionWake)
	}
	var writeManifestWake <-chan struct{}
	if *writeManifestPath != "" {
		writeManifestWake, err = watchWriteManifest(ctx, *writeManifestPath)
		if err != nil {
			fmt.Printf("writeManifestWatchUnavailable path=%s error=%q fallbackIntervalMs=%d\n", *writeManifestPath, err.Error(), interval.Milliseconds())
		}
	}
	resolvedPriorityRequestsDir := *priorityRequestsDir
	if resolvedPriorityRequestsDir == "" && *cacheRoot != "" {
		resolvedPriorityRequestsDir = filepath.Join(filepath.Dir(*cacheRoot), "PriorityRequests")
	}
	var priorityWake <-chan struct{}
	if resolvedPriorityRequestsDir != "" {
		priorityWatch, watchErr := watchWriteManifest(ctx, filepath.Join(resolvedPriorityRequestsDir, ".priority-wake"))
		if watchErr != nil {
			fmt.Printf("priorityRequestWatchUnavailable path=%s error=%q fallbackIntervalMs=%d\n", resolvedPriorityRequestsDir, watchErr.Error(), interval.Milliseconds())
		} else {
			priorityWake = priorityWatch
		}
	}
	var copyLink func(ctx context.Context, namespacePath, relPath string) error
	if strings.TrimSpace(*apiBaseURL) != "" {
		copyLink = newCopyLinkPoster(storageGrantConfig{
			BaseURL: *apiBaseURL, TeamID: *teamID, WorkspaceID: *workspaceID, FileSpaceID: *fileSpaceID,
			DeviceID: *deviceID, ControlKey: *controlKey, PriorityKey: *priorityKey,
			ObjectPrefix: firstNonEmpty(*writeObjectPrefix, defaultWriteObjectPrefix(*controlKey)),
		}).copyLink
	}
	pins := startPinCoordinator(*mountPath, *outPath, *cacheRoot, copyLink)
	start := time.Now()
	var missingControlStreak int
	for {
		headStart := time.Now()
		result, err := controlReader.Read(ctx, syncworker.ControlManifestReadRequest{
			Bucket:   *bucket,
			Key:      *controlKey,
			LastETag: lastETag,
		})
		headCount++
		if err != nil {
			return err
		}
		switch result.Status {
		case syncworker.ControlManifestMissing:
			missingControlStreak++
			if !confirmControlManifestMissing(missingControlStreak) {
				fmt.Printf("watchEmptyRetry deviceID=%s control=s3://%s/%s reason=missing-control-manifest attempt=%d localNamespaceDB=%s headElapsedMs=%d\n",
					*deviceID, *bucket, *controlKey, missingControlStreak, *outPath, time.Since(headStart).Milliseconds())
				continue
			}
			if err := writeEmptyNamespace(*outPath, *deviceID, *cacheRoot); err != nil {
				return err
			}
			fmt.Printf("watchEmpty deviceID=%s control=s3://%s/%s reason=missing-control-manifest localNamespaceDB=%s headElapsedMs=%d totalHead=%d controlGet=%d rangeGet=0\n",
				*deviceID, *bucket, *controlKey, *outPath, time.Since(headStart).Milliseconds(), headCount, controlGetCount)
		case syncworker.ControlManifestNoChange:
			missingControlStreak = 0
			fmt.Printf("watchNoChange deviceID=%s etag=%s headElapsedMs=%d totalHead=%d controlGet=%d rangeGet=0\n",
				*deviceID, result.ETag, time.Since(headStart).Milliseconds(), headCount, controlGetCount)
		case syncworker.ControlManifestUpdated:
			missingControlStreak = 0
			controlGetCount++
			contentBytes += result.ContentBytes

			manifest := result.Manifest
			listing, skippedListing := namespaceListingFromManifest(manifest, *deviceID, *cacheRoot)
			if *writeManifestPath != "" {
				if writes, err := syncworker.ReadWriteManifest(*writeManifestPath); err == nil {
					syncworker.OverlayPendingStagedSizes(&listing, writes.Files)
				}
			}
			if err := writeNamespace(*outPath, listing); err != nil {
				return err
			}
			previousNamespace = &listing
			lastAppliedRevision.Store(manifest.Revision)

			namespace, skippedAppleDouble, err := namespaceFromManifest(ctx, readURLSigner, manifest, previousNamespace, *bucket, *region, *endpointURL, *cacheRoot, *presignExpires, time.Now())
			if err != nil {
				return err
			}
			if skippedAppleDouble < skippedListing {
				skippedAppleDouble = skippedListing
			}
			namespace.DeviceID = *deviceID
			if *writeManifestPath != "" {
				if writes, err := syncworker.ReadWriteManifest(*writeManifestPath); err == nil {
					syncworker.OverlayPendingStagedSizes(&namespace, writes.Files)
				}
			}
			if err := writeNamespace(*outPath, namespace); err != nil {
				return err
			}
			previousNamespace = &namespace
			updates++
			lastETag = result.ETag
			lastPublishedAt = manifest.PublishedAt
			fmt.Printf("watchUpdate deviceID=%s publisherDeviceID=%s publishedAt=%s etag=%s files=%d skippedAppleDouble=%d localNamespaceDB=%s updateElapsedMs=%d sinceStartMs=%d\n",
				*deviceID, manifest.Publisher, manifest.PublishedAt, result.ETag, len(namespace.Files), skippedAppleDouble, *outPath, time.Since(headStart).Milliseconds(), time.Since(start).Milliseconds())
			fmt.Printf("backendRequests head=%d controlGet=%d rangeGet=0 contentBytes=%d lastPublishedAt=%s\n",
				headCount, controlGetCount, contentBytes, lastPublishedAt)
			if *maxUpdates > 0 && updates >= *maxUpdates {
				return nil
			}
		default:
			return fmt.Errorf("unknown control manifest read status: %s", result.Status)
		}
		if *priorityKey != "" && resolvedPriorityRequestsDir != "" {
			requests, signature, err := readPriorityRequestsWithSignature(resolvedPriorityRequestsDir)
			if err != nil {
				fmt.Printf("priorityAutoPublishFailed deviceID=%s requestsDir=%s error=%q retry=yes\n", *deviceID, resolvedPriorityRequestsDir, err.Error())
			} else if len(requests) == 0 {
				lastPrioritySignature = ""
			} else if signature != lastPrioritySignature {
				priorityStart := time.Now()
				if err := publishPriorityRequests(ctx, store, priorityPublisher, *bucket, *priorityKey, *deviceID, requests); err != nil {
					fmt.Printf("priorityAutoPublishFailed deviceID=%s priorityKey=%s requests=%d error=%q retry=yes\n", *deviceID, *priorityKey, len(requests), err.Error())
				} else {
					priorityPutCount++
					lastPrioritySignature = signature
					fmt.Printf("priorityAutoPublish deviceID=%s priorityKey=s3://%s/%s requests=%d priorityPut=%d elapsedMs=%d signature=%s rangeGet=0\n",
						*deviceID, *bucket, *priorityKey, len(requests), priorityPutCount, time.Since(priorityStart).Milliseconds(), signature)
					for _, request := range requests {
						var chunks []string
						for _, chunk := range request.Chunks {
							chunks = append(chunks, fmt.Sprintf("%d@%d+%d", chunk.Index, chunk.Offset, chunk.Length))
						}
						fmt.Printf("priorityAutoRequest requestID=%s path=%q offset=%d length=%d chunks=%s requestingDeviceID=%s createdAt=%s\n",
							request.RequestID, request.Path, request.RequestedOffset, request.RequestedLength, strings.Join(chunks, ","), request.RequestingDeviceID, request.CreatedAt)
					}
					if archived, err := archivePriorityRequests(resolvedPriorityRequestsDir, requests); err != nil {
						fmt.Printf("priorityArchiveFailed deviceID=%s requestsDir=%s error=%q retry=no\n", *deviceID, resolvedPriorityRequestsDir, err.Error())
					} else {
						fmt.Printf("priorityArchive deviceID=%s requestsDir=%s archived=%d\n", *deviceID, resolvedPriorityRequestsDir, archived)
					}
				}
			}
		}
		if *writeManifestPath != "" {
			resolvedWriteObjectPrefix := *writeObjectPrefix
			if resolvedWriteObjectPrefix == "" {
				resolvedWriteObjectPrefix = defaultWriteObjectPrefix(*controlKey)
			}
			writeStart := time.Now()
			summary, err := publishPendingWrites(ctx, store, mutationClient, progressiveClient, *bucket, *region, *endpointURL, *controlKey, *priorityKey, *deviceID, *outPath, *writeManifestPath, resolvedWriteObjectPrefix, *writeChunkSize)
			if err != nil {
				fmt.Printf("writeAutoPublishFailed deviceID=%s writeManifest=%s error=%q retry=yes rangeGet=0\n", *deviceID, *writeManifestPath, err.Error())
			} else if summary.FilesPublished > 0 || summary.SidecarsSkipped > 0 {
				fmt.Printf("writeAutoPublish deviceID=%s files=%d sidecarsSkipped=%d objectPut=%d controlPut=%d uploadedBytes=%d elapsedMs=%d rangeGet=0 paths=%s\n",
					*deviceID, summary.FilesPublished, summary.SidecarsSkipped, summary.ObjectPut, summary.ControlPut, summary.UploadedBytes, time.Since(writeStart).Milliseconds(), strings.Join(summary.PublishedPaths, ","))
			}
		}
		pins.prefetchTick(ctx)
		timer := time.NewTimer(*interval)
		select {
		case <-revisionWake:
			if !timer.Stop() {
				<-timer.C
			}
		case <-writeManifestWake:
			if !timer.Stop() {
				<-timer.C
			}
		case <-priorityWake:
			if !timer.Stop() {
				<-timer.C
			}
		case <-pins.wake:
			if !timer.Stop() {
				<-timer.C
			}
		case <-timer.C:
		case <-ctx.Done():
			if !timer.Stop() {
				<-timer.C
			}
			return ctx.Err()
		}
	}
}

func subscribeToRevisionWakeups(
	ctx context.Context,
	client revisionEventSubscriber,
	lastAppliedRevision *atomic.Int64,
	wake chan<- struct{},
) {
	retryDelay := time.Second
	for ctx.Err() == nil {
		err := client.SubscribeRevisions(ctx, lastAppliedRevision.Load(), func(event filemutation.RevisionEvent) {
			if event.Revision <= lastAppliedRevision.Load() {
				return
			}
			select {
			case wake <- struct{}{}:
			default:
			}
		})
		if ctx.Err() != nil {
			return
		}
		fmt.Printf("revisionSubscriptionDisconnected error=%q retryInMs=%d\n", err, retryDelay.Milliseconds())
		timer := time.NewTimer(retryDelay)
		select {
		case <-timer.C:
		case <-ctx.Done():
			if !timer.Stop() {
				<-timer.C
			}
			return
		}
		if retryDelay < 15*time.Second {
			retryDelay *= 2
			if retryDelay > 15*time.Second {
				retryDelay = 15 * time.Second
			}
		}
	}
}

func publishPriorityRequests(
	ctx context.Context,
	store syncworker.ObjectStore,
	publisher syncworker.PriorityManifestPublisher,
	bucket string,
	priorityKey string,
	deviceID string,
	requests []priorityRequest,
) error {
	if publisher != nil {
		for _, request := range requests {
			if err := syncworker.PublishPriorityRequest(ctx, publisher, deviceID, "priority-"+request.RequestID, request); err != nil {
				return err
			}
		}
		return nil
	}
	return syncworker.PutPriorityManifest(ctx, store, bucket, priorityKey, deviceID, requests)
}

func confirmControlManifestMissing(consecutiveMissing int) bool {
	return consecutiveMissing >= 2
}

func writeEmptyNamespace(path, deviceID, cacheRoot string) error {
	namespace := fsNamespace{
		SchemaVersion: 1,
		Workspace:     "supadrive-workspace",
		DeviceID:      deviceID,
		CacheRoot:     cacheRoot,
		Files:         []fsFile{},
	}
	return writeNamespace(path, namespace)
}

func writeEmptyNamespaceIfMissing(path, deviceID, cacheRoot string) error {
	if data, err := os.ReadFile(path); err == nil {
		var existing fsNamespace
		if json.Unmarshal(data, &existing) == nil && existing.DeviceID == deviceID {
			return nil
		}
	}
	return writeEmptyNamespace(path, deviceID, cacheRoot)
}

func isS3NotFound(err error) bool {
	var apiErr smithy.APIError
	return errors.As(err, &apiErr) && (apiErr.ErrorCode() == "NoSuchKey" || apiErr.ErrorCode() == "NotFound" || apiErr.ErrorCode() == "NotFoundException")
}

type s3ObjectStore struct {
	client *s3.Client
}

type objectReadURLSigner interface {
	PresignGetObject(ctx context.Context, bucket, key string, expires time.Duration) (string, error)
}

type s3ReadURLSigner struct {
	presigner *s3.PresignClient
}

func (signer s3ReadURLSigner) PresignGetObject(ctx context.Context, bucket, key string, expires time.Duration) (string, error) {
	presigned, err := signer.presigner.PresignGetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(bucket),
		Key:    aws.String(key),
	}, s3.WithPresignExpires(expires))
	if err != nil {
		return "", err
	}
	return presigned.URL, nil
}

type watchStorageConfig struct {
	APIBaseURL        string
	TeamID            string
	WorkspaceID       string
	FileSpaceID       string
	DeviceID          string
	Bucket            string
	Region            string
	EndpointURL       string
	Profile           string
	ControlKey        string
	PriorityKey       string
	WriteObjectPrefix string
	UploadLimiter     *pincache.RateLimiter
}

func runPublishPriority(args []string) error {
	flags := flag.NewFlagSet("publish-priority", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	deviceID := flags.String("device-id", "", "requesting Supadrive device ID")
	requestsDir := flags.String("requests-dir", "", "local FSKit priority request directory")
	bucket := flags.String("bucket", "", "S3 bucket for Supadrive priority control object")
	region := flags.String("region", "", "AWS region")
	priorityKey := flags.String("priority-key", "", "S3 key for Supadrive priority request control object")
	endpointURL := flags.String("endpoint-url", "", "optional S3-compatible endpoint URL")
	profile := flags.String("profile", "", "optional AWS shared config profile")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *deviceID == "" || *requestsDir == "" || *bucket == "" || *region == "" || *priorityKey == "" {
		return fmt.Errorf("--device-id, --requests-dir, --bucket, --region, and --priority-key are required")
	}

	requests, err := readPriorityRequests(*requestsDir)
	if err != nil {
		return err
	}

	ctx := context.Background()
	client, err := newS3Client(ctx, *region, *endpointURL, *profile)
	if err != nil {
		return err
	}
	start := time.Now()
	if err := putPriorityManifest(ctx, client, *bucket, *priorityKey, *deviceID, requests); err != nil {
		return err
	}
	fmt.Printf("priorityPublisherDeviceID=%s\n", *deviceID)
	fmt.Printf("priorityControl=s3://%s/%s\n", *bucket, *priorityKey)
	fmt.Printf("priorityRequestsPublished=%d\n", len(requests))
	for _, request := range requests {
		var chunks []string
		for _, chunk := range request.Chunks {
			chunks = append(chunks, fmt.Sprintf("%d@%d+%d", chunk.Index, chunk.Offset, chunk.Length))
		}
		fmt.Printf("priorityRequest requestID=%s path=%q offset=%d length=%d chunks=%s requestingDeviceID=%s createdAt=%s\n",
			request.RequestID, request.Path, request.RequestedOffset, request.RequestedLength, strings.Join(chunks, ","), request.RequestingDeviceID, request.CreatedAt)
	}
	fmt.Printf("backendRequests priorityPut=1 rangeGet=0 contentBytes=0 elapsedMs=%d\n", time.Since(start).Milliseconds())
	return nil
}
