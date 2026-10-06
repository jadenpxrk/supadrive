package s3client

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"sync"

	"supadrive/internal/logging"
	"supadrive/internal/meta"
	"supadrive/internal/syncworker"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

type Client struct {
	api    S3API
	bucket string
	prefix string
	logger *log.Logger
	stats  rangeStats
}

type rangeStats struct {
	mu                 sync.Mutex
	requestCount       int64
	totalBackendBytes  int64
	largestRangeBytes  int
	lastEnd            int64
	haveLastEnd        bool
	discontiguousReads int64
}

type rangeStatsSnapshot struct {
	requestCount           int64
	totalBackendBytes      int64
	largestRangeBytes      int
	sequentialFromPrevious bool
	discontiguousReads     int64
}

type S3API interface {
	GetObject(ctx context.Context, params *s3.GetObjectInput, optFns ...func(*s3.Options)) (*s3.GetObjectOutput, error)
	HeadObject(ctx context.Context, params *s3.HeadObjectInput, optFns ...func(*s3.Options)) (*s3.HeadObjectOutput, error)
	ListObjectsV2(ctx context.Context, params *s3.ListObjectsV2Input, optFns ...func(*s3.Options)) (*s3.ListObjectsV2Output, error)
	PutObject(ctx context.Context, params *s3.PutObjectInput, optFns ...func(*s3.Options)) (*s3.PutObjectOutput, error)
}

type Options struct {
	Bucket      string
	Prefix      string
	Region      string
	EndpointURL string
	Logger      *log.Logger
}

func New(ctx context.Context, opts Options) (*Client, error) {
	if opts.Bucket == "" {
		return nil, fmt.Errorf("bucket is required")
	}
	if opts.Region == "" {
		return nil, fmt.Errorf("region is required")
	}

	cfg, err := config.LoadDefaultConfig(ctx, config.WithRegion(opts.Region))
	if err != nil {
		return nil, fmt.Errorf("load AWS config: %w", err)
	}

	api := s3.NewFromConfig(cfg, func(options *s3.Options) {
		Configure(options, opts.EndpointURL)
	})

	return NewWithAPI(api, opts.Bucket, opts.Prefix, opts.Logger), nil
}

// Checksums stay opt-in so Cloudflare R2 and similar hosts do not reject
// AWS default checksum headers.
func Configure(options *s3.Options, endpointURL string) {
	options.RequestChecksumCalculation = aws.RequestChecksumCalculationWhenRequired
	options.ResponseChecksumValidation = aws.ResponseChecksumValidationWhenRequired
	if endpointURL != "" {
		options.BaseEndpoint = aws.String(endpointURL)
		options.UsePathStyle = true
	}
}

func NewWithAPI(api S3API, bucket, prefix string, logger *log.Logger) *Client {
	return &Client{
		api:    api,
		bucket: bucket,
		prefix: meta.NormalizePrefix(prefix),
		logger: logger,
	}
}

func (c *Client) LoadTree(ctx context.Context) (*meta.Tree, error) {
	input := &s3.ListObjectsV2Input{
		Bucket: aws.String(c.bucket),
	}
	if c.prefix != "" {
		input.Prefix = aws.String(c.prefix + "/")
	}

	paginator := s3.NewListObjectsV2Paginator(c.api, input)
	var objects []meta.Object
	for paginator.HasMorePages() {
		page, err := paginator.NextPage(ctx)
		if err != nil {
			return nil, fmt.Errorf("list s3 objects: %w", err)
		}
		for _, item := range page.Contents {
			if item.Key == nil {
				continue
			}
			object := meta.Object{
				Key: *item.Key,
			}
			if item.Size != nil {
				object.Size = *item.Size
			}
			if item.LastModified != nil {
				object.ModTime = *item.LastModified
			}
			objects = append(objects, object)
		}
	}

	tree, err := meta.NewTree(c.bucket, c.prefix, objects)
	if err != nil {
		return nil, fmt.Errorf("build metadata tree: %w", err)
	}
	return tree, nil
}

func (c *Client) HeadObject(ctx context.Context, bucket, key string) (syncworker.ObjectHead, error) {
	out, err := c.api.HeadObject(ctx, &s3.HeadObjectInput{
		Bucket: aws.String(bucket),
		Key:    aws.String(key),
	})
	if err != nil {
		if isNotFoundError(err) {
			return syncworker.ObjectHead{}, syncworker.ErrObjectNotFound
		}
		return syncworker.ObjectHead{}, err
	}
	return syncworker.ObjectHead{ETag: aws.ToString(out.ETag)}, nil
}

func (c *Client) GetObject(ctx context.Context, bucket, key string) ([]byte, error) {
	out, err := c.api.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(bucket),
		Key:    aws.String(key),
	})
	if err != nil {
		if isNotFoundError(err) {
			return nil, syncworker.ErrObjectNotFound
		}
		return nil, err
	}
	defer out.Body.Close()

	data, err := io.ReadAll(out.Body)
	if err != nil {
		return nil, err
	}
	return data, nil
}

func (c *Client) PutObject(ctx context.Context, bucket, key, contentType string, data []byte) error {
	_, err := c.api.PutObject(ctx, &s3.PutObjectInput{
		Bucket:      aws.String(bucket),
		Key:         aws.String(key),
		ContentType: aws.String(contentType),
		Body:        bytes.NewReader(data),
	})
	return err
}

func (c *Client) ReadRange(ctx context.Context, key string, offset int64, length int) ([]byte, error) {
	if length == 0 {
		return nil, nil
	}

	rangeHeader, err := RangeHeader(offset, length)
	if err != nil {
		return nil, err
	}

	logging.LogRangeRequest(c.logger, c.bucket, key, offset, length, rangeHeader)

	out, err := c.api.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(c.bucket),
		Key:    aws.String(key),
		Range:  aws.String(rangeHeader),
	})
	if err != nil {
		return nil, fmt.Errorf("get s3 range: %w", err)
	}
	defer out.Body.Close()

	body, err := io.ReadAll(out.Body)
	if err != nil {
		return nil, fmt.Errorf("read s3 response body: %w", err)
	}
	stats := c.recordRange(offset, length, len(body))
	logging.LogRangeResponse(
		c.logger,
		c.bucket,
		key,
		offset,
		length,
		rangeHeader,
		len(body),
		stats.requestCount,
		stats.totalBackendBytes,
		stats.largestRangeBytes,
		stats.sequentialFromPrevious,
		stats.discontiguousReads,
	)
	return body, nil
}

func isNotFoundError(err error) bool {
	var noSuchKey *types.NoSuchKey
	if errors.As(err, &noSuchKey) {
		return true
	}
	var notFound *types.NotFound
	return errors.As(err, &notFound)
}

func (c *Client) recordRange(offset int64, requestedLength int, returnedBytes int) rangeStatsSnapshot {
	c.stats.mu.Lock()
	defer c.stats.mu.Unlock()

	sequential := false
	if c.stats.haveLastEnd {
		sequential = offset == c.stats.lastEnd+1
		if !sequential {
			c.stats.discontiguousReads++
		}
	}

	c.stats.requestCount++
	c.stats.totalBackendBytes += int64(returnedBytes)
	if requestedLength > c.stats.largestRangeBytes {
		c.stats.largestRangeBytes = requestedLength
	}
	c.stats.lastEnd = offset + int64(returnedBytes) - 1
	c.stats.haveLastEnd = returnedBytes > 0

	return rangeStatsSnapshot{
		requestCount:           c.stats.requestCount,
		totalBackendBytes:      c.stats.totalBackendBytes,
		largestRangeBytes:      c.stats.largestRangeBytes,
		sequentialFromPrevious: sequential,
		discontiguousReads:     c.stats.discontiguousReads,
	}
}
