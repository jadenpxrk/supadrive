//go:build supadrive_cgofuse

package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"strings"
	"time"

	covefs "supadrive/internal/fs"
	"supadrive/internal/s3client"
	"supadrive/internal/storagegrant"
	"supadrive/internal/syncworker"

	"github.com/winfsp/cgofuse/fuse"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintf(os.Stderr, "supadrive: %v\n", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		return usage()
	}

	switch args[0] {
	case "mount":
		return runMount(args[1:])
	default:
		return usage()
	}
}

func usage() error {
	return fmt.Errorf("usage: supadrive mount --bucket BUCKET --region REGION --mount MOUNT [--prefix PREFIX | --control-key KEY]")
}

func runMount(args []string) error {
	flags := flag.NewFlagSet("mount", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	bucket := flags.String("bucket", "", "S3 bucket name")
	prefix := flags.String("prefix", "", "S3 key prefix to mount")
	region := flags.String("region", "", "AWS region")
	mountPath := flags.String("mount", "", "local mount path")
	endpointURL := flags.String("endpoint-url", "", "optional S3-compatible endpoint URL")
	controlKey := flags.String("control-key", "", "Supadrive control manifest key")
	priorityKey := flags.String("priority-key", "", "Supadrive priority manifest key")
	objectPrefix := flags.String("object-prefix", "", "Supadrive filespace object prefix")
	apiBaseURL := flags.String("api-base-url", "", "Supadrive API base URL for short-lived storage grants")
	teamID := flags.String("team-id", "", "Supadrive team ID for storage grants")
	workspaceID := flags.String("workspace-id", "", "Supadrive workspace ID for storage grants")
	fileSpaceID := flags.String("file-space-id", "", "Supadrive filespace ID for storage grants")
	deviceID := flags.String("device-id", "", "Supadrive device ID for storage grants")
	pollInterval := flags.Duration("poll-interval", 2*time.Second, "control manifest poll interval")
	if err := flags.Parse(args); err != nil {
		return err
	}

	if *bucket == "" {
		return fmt.Errorf("--bucket is required")
	}
	if *region == "" {
		return fmt.Errorf("--region is required")
	}
	if *mountPath == "" {
		return fmt.Errorf("--mount is required")
	}

	logger := log.New(os.Stderr, "supadrive ", log.LstdFlags)
	ctx := context.Background()

	if strings.TrimSpace(*apiBaseURL) != "" {
		token := strings.TrimSpace(os.Getenv("SUPADRIVE_SYNC_SESSION_TOKEN"))
		grants, err := storagegrant.New(storagegrant.Config{
			BaseURL:      *apiBaseURL,
			SessionToken: token,
			TeamID:       *teamID,
			WorkspaceID:  *workspaceID,
			FileSpaceID:  *fileSpaceID,
			DeviceID:     *deviceID,
			ControlKey:   *controlKey,
			PriorityKey:  *priorityKey,
			ObjectPrefix: *objectPrefix,
		})
		if err != nil {
			return err
		}
		fileSystem, err := prepareManifestFileSystem(ctx, grants, grants, logger, *bucket, *controlKey, *pollInterval)
		if err != nil {
			return err
		}
		return mountFileSystem(fileSystem, logger, *bucket, *prefix, *controlKey, *mountPath)
	}

	client, err := s3client.New(ctx, s3client.Options{
		Bucket:      *bucket,
		Prefix:      *prefix,
		Region:      *region,
		EndpointURL: *endpointURL,
		Logger:      logger,
	})
	if err != nil {
		return err
	}

	fileSystem, err := prepareFileSystem(ctx, client, logger, *bucket, *prefix, *controlKey, *pollInterval)
	if err != nil {
		return err
	}

	return mountFileSystem(fileSystem, logger, *bucket, *prefix, *controlKey, *mountPath)
}

func mountFileSystem(fileSystem *covefs.FileSystem, logger *log.Logger, bucket, prefix, controlKey, mountPath string) error {
	logger.Printf("mounted namespace prepared bucket=%q prefix=%q controlKey=%q mount=%q", bucket, prefix, controlKey, mountPath)
	host := fuse.NewFileSystemHost(fileSystem)
	if ok := host.Mount(mountPath, []string{"-s", "-o", "ro"}); !ok {
		return fmt.Errorf("mount failed")
	}
	return nil
}

func prepareFileSystem(ctx context.Context, client *s3client.Client, logger *log.Logger, bucket, prefix, controlKey string, pollInterval time.Duration) (*covefs.FileSystem, error) {
	if controlKey == "" {
		tree, err := client.LoadTree(ctx)
		if err != nil {
			return nil, err
		}
		return covefs.NewFileSystem(tree, client, logger), nil
	}
	return prepareManifestFileSystem(ctx, client, client, logger, bucket, controlKey, pollInterval)
}

func prepareManifestFileSystem(
	ctx context.Context,
	store syncworker.ObjectStore,
	rangeReader covefs.RangeReader,
	logger *log.Logger,
	bucket string,
	controlKey string,
	pollInterval time.Duration,
) (*covefs.FileSystem, error) {
	reader := syncworker.ControlManifestReader{Store: store}
	result, err := reader.Read(ctx, syncworker.ControlManifestReadRequest{
		Bucket: bucket,
		Key:    controlKey,
	})
	if err != nil {
		return nil, err
	}
	if result.Status == syncworker.ControlManifestMissing {
		return nil, fmt.Errorf("control manifest %q is missing", controlKey)
	}
	tree, files, err := covefs.TreeFromManifest(result.Manifest)
	if err != nil {
		return nil, err
	}
	fileSystem := covefs.NewManifestFileSystem(tree, files, rangeReader, logger)

	if pollInterval > 0 {
		go pollControlManifest(ctx, reader, fileSystem, logger, bucket, controlKey, result.ETag, pollInterval)
	}
	return fileSystem, nil
}

func pollControlManifest(ctx context.Context, reader syncworker.ControlManifestReader, fileSystem *covefs.FileSystem, logger *log.Logger, bucket, controlKey, lastETag string, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			result, err := reader.Read(ctx, syncworker.ControlManifestReadRequest{
				Bucket:   bucket,
				Key:      controlKey,
				LastETag: lastETag,
			})
			if err != nil {
				logger.Printf("control manifest poll failed key=%q err=%v", controlKey, err)
				continue
			}
			if result.Status != syncworker.ControlManifestUpdated {
				continue
			}
			tree, files, err := covefs.TreeFromManifest(result.Manifest)
			if err != nil {
				logger.Printf("control manifest update ignored key=%q err=%v", controlKey, err)
				continue
			}
			fileSystem.UpdateManifest(tree, files)
			lastETag = result.ETag
			logger.Printf("control manifest updated key=%q files=%d", controlKey, len(result.Manifest.Files))
		}
	}
}
