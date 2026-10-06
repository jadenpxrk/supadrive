package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"mime"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"supadrive/internal/meta"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

type namespaceConfig struct {
	SchemaVersion int             `json:"schemaVersion"`
	Workspace     string          `json:"workspace"`
	CacheRoot     string          `json:"cacheRoot,omitempty"`
	Files         []namespaceFile `json:"files"`
}

type namespaceFile struct {
	Path             string   `json:"path"`
	LogicalSizeBytes int64    `json:"logicalSizeBytes"`
	ModifiedTime     string   `json:"modifiedTime"`
	Workspace        string   `json:"workspace"`
	Source           string   `json:"source"`
	Type             string   `json:"type"`
	BackendType      string   `json:"backendType"`
	URL              string   `json:"url"`
	Bucket           string   `json:"bucket"`
	Region           string   `json:"region"`
	Key              string   `json:"key"`
	Endpoint         string   `json:"endpoint,omitempty"`
	Tags             []string `json:"tags,omitempty"`
}

type counters struct {
	listRequests  int
	headRequests  int
	rangeRequests int
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintf(os.Stderr, "%s: %v\n", commandName(), err)
		os.Exit(1)
	}
}

func run(args []string) error {
	flags := flag.NewFlagSet(commandName(), flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	bucket := flags.String("bucket", "", "S3 bucket name")
	region := flags.String("region", "", "AWS region")
	prefix := flags.String("prefix", "", "S3 key prefix/root path")
	endpointURL := flags.String("endpoint-url", "", "optional S3-compatible endpoint URL")
	profile := flags.String("profile", "", "optional AWS shared config profile")
	workspace := flags.String("workspace", "supadrive-dev", "Supadrive workspace/source name")
	outPath := flags.String("out", "", "namespace DB/cache JSON output path")
	cacheRoot := flags.String("cache-root", "", "hidden FSKit range cache root")
	presignExpires := flags.Duration("presign-expires", time.Hour, "presigned read URL lifetime")
	groupRootObjects := flags.Bool("group-root-objects-by-type", false, "place root-level objects in generic metadata-derived folders")
	if err := flags.Parse(args); err != nil {
		return err
	}

	if *bucket == "" {
		return fmt.Errorf("--bucket is required")
	}
	if *region == "" {
		return fmt.Errorf("--region is required")
	}
	if *outPath == "" {
		return fmt.Errorf("--out is required")
	}

	ctx := context.Background()
	loadOptions := []func(*config.LoadOptions) error{config.WithRegion(*region)}
	if *profile != "" {
		loadOptions = append(loadOptions, config.WithSharedConfigProfile(*profile))
	}
	cfg, err := config.LoadDefaultConfig(ctx, loadOptions...)
	if err != nil {
		return fmt.Errorf("load AWS config: %w", err)
	}

	client := s3.NewFromConfig(cfg, func(options *s3.Options) {
		if *endpointURL != "" {
			options.BaseEndpoint = aws.String(*endpointURL)
			options.UsePathStyle = true
		}
	})
	presigner := s3.NewPresignClient(client)

	var counts counters
	objects, err := listObjects(ctx, client, *bucket, *prefix, &counts)
	if err != nil {
		return err
	}

	namespace := namespaceConfig{
		SchemaVersion: 1,
		Workspace:     *workspace,
		CacheRoot:     *cacheRoot,
		Files:         make([]namespaceFile, 0, len(objects)),
	}

	source := "s3://" + *bucket
	if normalizedPrefix := meta.NormalizePrefix(*prefix); normalizedPrefix != "" {
		source += "/" + normalizedPrefix
	}

	for _, object := range objects {
		if strings.HasSuffix(object.key, "/") {
			continue
		}
		head, err := headObject(ctx, client, *bucket, object.key, &counts)
		if err != nil {
			return err
		}
		contentType := aws.ToString(head.ContentType)
		if contentType == "" {
			contentType = mime.TypeByExtension(strings.ToLower(filepath.Ext(object.key)))
		}
		if contentType == "" {
			contentType = "application/octet-stream"
		}

		localPath, err := meta.KeyToPath(*prefix, object.key)
		if err != nil {
			return err
		}
		localPath = mapIngestedPath(localPath, contentType, *groupRootObjects)

		presigned, err := presigner.PresignGetObject(ctx, &s3.GetObjectInput{
			Bucket: aws.String(*bucket),
			Key:    aws.String(object.key),
		}, s3.WithPresignExpires(*presignExpires))
		if err != nil {
			return fmt.Errorf("presign object %q: %w", object.key, err)
		}

		modTime := object.modTime
		if modTime.IsZero() && head.LastModified != nil {
			modTime = *head.LastModified
		}
		if modTime.IsZero() {
			modTime = time.Unix(0, 0).UTC()
		}

		namespace.Files = append(namespace.Files, namespaceFile{
			Path:             localPath,
			LogicalSizeBytes: object.size,
			ModifiedTime:     modTime.UTC().Format(time.RFC3339),
			Workspace:        *workspace,
			Source:           source,
			Type:             contentType,
			BackendType:      "presigned-url",
			URL:              presigned.URL,
			Bucket:           *bucket,
			Region:           *region,
			Key:              object.key,
			Endpoint:         *endpointURL,
			Tags:             tagsForObject(localPath, contentType),
		})
	}

	if err := writeNamespace(*outPath, namespace); err != nil {
		return err
	}

	fmt.Printf("namespaceDB=%s\n", *outPath)
	fmt.Printf("objectsDiscovered=%d\n", len(namespace.Files))
	for _, file := range namespace.Files {
		fmt.Printf("object key=%q path=%q size=%d type=%q modified=%s\n", file.Key, file.Path, file.LogicalSizeBytes, file.Type, file.ModifiedTime)
	}
	fmt.Printf("backendRequests list=%d head=%d rangeGet=%d contentBytes=0\n", counts.listRequests, counts.headRequests, counts.rangeRequests)
	return nil
}

func commandName() string {
	name := filepath.Base(os.Args[0])
	if name == "" || name == "." {
		return "supadrive-ingest-namespace"
	}
	return name
}

type listedObject struct {
	key     string
	size    int64
	modTime time.Time
}

func listObjects(ctx context.Context, client *s3.Client, bucket, prefix string, counts *counters) ([]listedObject, error) {
	normalizedPrefix := meta.NormalizePrefix(prefix)
	input := &s3.ListObjectsV2Input{
		Bucket: aws.String(bucket),
		Prefix: aws.String(normalizedPrefix),
	}
	if normalizedPrefix != "" {
		input.Prefix = aws.String(normalizedPrefix + "/")
	}

	paginator := s3.NewListObjectsV2Paginator(client, input)
	var objects []listedObject
	for paginator.HasMorePages() {
		counts.listRequests++
		page, err := paginator.NextPage(ctx)
		if err != nil {
			return nil, fmt.Errorf("list s3 objects: %w", err)
		}
		for _, item := range page.Contents {
			key := aws.ToString(item.Key)
			if key == "" {
				continue
			}
			if strings.HasPrefix(key, "_supadrive/") {
				continue
			}
			if strings.HasPrefix(filepath.Base(key), "._") {
				continue
			}
			var modTime time.Time
			if item.LastModified != nil {
				modTime = *item.LastModified
			}
			var size int64
			if item.Size != nil {
				size = *item.Size
			}
			objects = append(objects, listedObject{
				key:     key,
				size:    size,
				modTime: modTime,
			})
		}
	}
	return objects, nil
}

func headObject(ctx context.Context, client *s3.Client, bucket, key string, counts *counters) (*s3.HeadObjectOutput, error) {
	counts.headRequests++
	head, err := client.HeadObject(ctx, &s3.HeadObjectInput{
		Bucket: aws.String(bucket),
		Key:    aws.String(key),
	})
	if err != nil {
		return nil, fmt.Errorf("head s3 object %q: %w", key, err)
	}
	return head, nil
}

func mapIngestedPath(localPath, contentType string, groupRootObjects bool) string {
	localPath = path.Clean("/" + strings.TrimPrefix(localPath, "/"))
	if !groupRootObjects || strings.Count(strings.Trim(localPath, "/"), "/") > 0 {
		return localPath
	}
	return "/" + typeFolder(contentType) + localPath
}

func typeFolder(contentType string) string {
	switch {
	case strings.HasPrefix(contentType, "video/"):
		return "media"
	case contentType == "application/zip" || contentType == "application/x-zip-compressed":
		return "archives"
	case strings.HasPrefix(contentType, "image/"):
		return "images"
	case strings.HasPrefix(contentType, "audio/"):
		return "audio"
	default:
		return "files"
	}
}

func tagsForObject(localPath, contentType string) []string {
	tags := []string{"s3", typeFolder(contentType)}
	if ext := strings.TrimPrefix(filepath.Ext(localPath), "."); ext != "" {
		tags = append(tags, ext)
	}
	return tags
}

func writeNamespace(outPath string, namespace namespaceConfig) error {
	data, err := json.MarshalIndent(namespace, "", "  ")
	if err != nil {
		return fmt.Errorf("encode namespace: %w", err)
	}
	data = append(data, '\n')
	if err := os.MkdirAll(filepath.Dir(outPath), 0o700); err != nil {
		return fmt.Errorf("create namespace directory: %w", err)
	}
	if err := os.WriteFile(outPath, data, 0o600); err != nil {
		return fmt.Errorf("write namespace: %w", err)
	}
	return nil
}
