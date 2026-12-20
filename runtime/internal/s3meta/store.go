package s3meta

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
	smithyhttp "github.com/aws/smithy-go/transport/http"
	"github.com/google/uuid"

	"supadrive/internal/s3client"
)

var (
	ErrNotFound           = errors.New("s3meta: object not found")
	ErrPreconditionFailed = errors.New("s3meta: precondition failed")
)

type ObjectStore interface {
	Get(ctx context.Context, key string) ([]byte, string, error)
	GetRange(ctx context.Context, key string, offset, length int64) ([]byte, error)
	GetToWriter(ctx context.Context, key string, dst io.Writer) (int64, error)
	Put(ctx context.Context, key, contentType string, body io.Reader, size int64) (string, error)
	PutIfNoneMatch(ctx context.Context, key, contentType string, data []byte) (string, error)
	ListAfter(ctx context.Context, prefix, startAfter string, maxKeys int32) ([]string, error)
}

type S3Config struct {
	Bucket          string
	Prefix          string
	Region          string
	EndpointURL     string
	AccessKeyID     string
	SecretAccessKey string
	SessionToken    string
}

func ParseS3URL(raw string) (bucket, prefix string, err error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", "", fmt.Errorf("s3meta: s3 url is required")
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return "", "", fmt.Errorf("s3meta: parse s3 url: %w", err)
	}
	if u.Scheme != "s3" {
		return "", "", fmt.Errorf("s3meta: unsupported scheme %q", u.Scheme)
	}
	bucket = strings.TrimSpace(u.Host)
	if bucket == "" {
		return "", "", fmt.Errorf("s3meta: bucket is required in s3 url")
	}
	prefix = normalizePrefix(u.Path)
	return bucket, prefix, nil
}

type S3ObjectStore struct {
	api    *s3.Client
	bucket string
}

func NewS3Store(ctx context.Context, cfg S3Config) (*S3ObjectStore, error) {
	bucket := strings.TrimSpace(cfg.Bucket)
	if bucket == "" {
		return nil, fmt.Errorf("s3meta: bucket is required")
	}
	var loadOpts []func(*config.LoadOptions) error
	if region := strings.TrimSpace(cfg.Region); region != "" {
		loadOpts = append(loadOpts, config.WithRegion(region))
	}
	if cfg.AccessKeyID != "" {
		loadOpts = append(loadOpts, config.WithCredentialsProvider(
			credentials.NewStaticCredentialsProvider(cfg.AccessKeyID, cfg.SecretAccessKey, cfg.SessionToken),
		))
	}
	awsCfg, err := config.LoadDefaultConfig(ctx, loadOpts...)
	if err != nil {
		return nil, fmt.Errorf("s3meta: load aws config: %w", err)
	}
	if awsCfg.Region == "" {
		awsCfg.Region = "us-east-1"
	}
	api := s3.NewFromConfig(awsCfg, func(o *s3.Options) {
		s3client.Configure(o, strings.TrimSpace(cfg.EndpointURL))
	})
	return &S3ObjectStore{
		api:    api,
		bucket: bucket,
	}, nil
}

func (s *S3ObjectStore) Get(ctx context.Context, key string) ([]byte, string, error) {
	out, err := s.api.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(s.bucket),
		Key:    aws.String(key),
	})
	if err != nil {
		return nil, "", classifyS3Error(err)
	}
	defer out.Body.Close()
	data, err := io.ReadAll(out.Body)
	if err != nil {
		return nil, "", err
	}
	return data, strings.Trim(aws.ToString(out.ETag), `"`), nil
}

func (s *S3ObjectStore) GetRange(ctx context.Context, key string, offset, length int64) ([]byte, error) {
	if offset < 0 {
		offset = 0
	}
	if length == 0 {
		return []byte{}, nil
	}
	input := &s3.GetObjectInput{
		Bucket: aws.String(s.bucket),
		Key:    aws.String(key),
	}
	if length > 0 {
		end := offset + length - 1
		input.Range = aws.String(fmt.Sprintf("bytes=%d-%d", offset, end))
	} else if offset > 0 {
		input.Range = aws.String(fmt.Sprintf("bytes=%d-", offset))
	}
	out, err := s.api.GetObject(ctx, input)
	if err != nil {
		if isInvalidRangeError(err) {
			return []byte{}, nil
		}
		return nil, classifyS3Error(err)
	}
	defer out.Body.Close()
	return io.ReadAll(out.Body)
}

func (s *S3ObjectStore) GetToWriter(ctx context.Context, key string, dst io.Writer) (int64, error) {
	out, err := s.api.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(s.bucket),
		Key:    aws.String(key),
	})
	if err != nil {
		return 0, classifyS3Error(err)
	}
	defer out.Body.Close()
	return io.Copy(dst, out.Body)
}

func (s *S3ObjectStore) Put(ctx context.Context, key, contentType string, body io.Reader, size int64) (string, error) {
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	if body == nil {
		body = bytes.NewReader(nil)
		size = 0
	}
	input := &s3.PutObjectInput{
		Bucket:      aws.String(s.bucket),
		Key:         aws.String(key),
		ContentType: aws.String(contentType),
		Body:        body,
	}
	if size >= 0 {
		input.ContentLength = aws.Int64(size)
	}
	out, err := s.api.PutObject(ctx, input)
	if err != nil {
		return "", classifyS3Error(err)
	}
	return strings.Trim(aws.ToString(out.ETag), `"`), nil
}

func (s *S3ObjectStore) PutIfNoneMatch(ctx context.Context, key, contentType string, data []byte) (string, error) {
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	out, err := s.api.PutObject(ctx, &s3.PutObjectInput{
		Bucket:        aws.String(s.bucket),
		Key:           aws.String(key),
		ContentType:   aws.String(contentType),
		ContentLength: aws.Int64(int64(len(data))),
		Body:          bytes.NewReader(data),
		IfNoneMatch:   aws.String("*"),
	})
	if err != nil {
		return "", classifyS3Error(err)
	}
	return strings.Trim(aws.ToString(out.ETag), `"`), nil
}

func (s *S3ObjectStore) ListAfter(ctx context.Context, prefix, startAfter string, maxKeys int32) ([]string, error) {
	var keys []string
	var token *string
	remaining := int(maxKeys)
	bounded := maxKeys > 0
	for {
		pageSize := int32(1000)
		if bounded && remaining < int(pageSize) {
			pageSize = int32(remaining)
		}
		if bounded && pageSize <= 0 {
			break
		}
		input := &s3.ListObjectsV2Input{
			Bucket:  aws.String(s.bucket),
			MaxKeys: aws.Int32(pageSize),
		}
		if prefix != "" {
			input.Prefix = aws.String(prefix)
		}
		if startAfter != "" && token == nil {
			input.StartAfter = aws.String(startAfter)
		}
		if token != nil {
			input.ContinuationToken = token
		}
		out, err := s.api.ListObjectsV2(ctx, input)
		if err != nil {
			return nil, classifyS3Error(err)
		}
		for _, obj := range out.Contents {
			if obj.Key == nil {
				continue
			}
			k := *obj.Key
			if startAfter != "" && k <= startAfter {
				continue
			}
			keys = append(keys, k)
			if bounded {
				remaining--
				if remaining <= 0 {
					break
				}
			}
		}
		if !aws.ToBool(out.IsTruncated) || out.NextContinuationToken == nil || (bounded && remaining <= 0) {
			break
		}
		token = out.NextContinuationToken
	}
	sort.Strings(keys)
	return keys, nil
}

func classifyS3Error(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrPreconditionFailed) {
		return err
	}
	var noSuchKey *types.NoSuchKey
	if errors.As(err, &noSuchKey) {
		return fmt.Errorf("%w: %v", ErrNotFound, err)
	}
	var notFound *types.NotFound
	if errors.As(err, &notFound) {
		return fmt.Errorf("%w: %v", ErrNotFound, err)
	}
	var apiErr smithy.APIError
	if errors.As(err, &apiErr) {
		switch apiErr.ErrorCode() {
		case "NoSuchKey", "NotFound", "404":
			return fmt.Errorf("%w: %v", ErrNotFound, err)
		case "PreconditionFailed", "ConditionalRequestConflict", "412":
			return fmt.Errorf("%w: %v", ErrPreconditionFailed, err)
		}
	}
	var respErr *smithyhttp.ResponseError
	if errors.As(err, &respErr) {
		switch respErr.HTTPStatusCode() {
		case http.StatusNotFound:
			return fmt.Errorf("%w: %v", ErrNotFound, err)
		case http.StatusPreconditionFailed:
			return fmt.Errorf("%w: %v", ErrPreconditionFailed, err)
		}
	}
	return err
}

func isInvalidRangeError(err error) bool {
	var apiErr smithy.APIError
	if errors.As(err, &apiErr) {
		if apiErr.ErrorCode() == "InvalidRange" {
			return true
		}
	}
	var respErr *smithyhttp.ResponseError
	if errors.As(err, &respErr) {
		if respErr.HTTPStatusCode() == http.StatusRequestedRangeNotSatisfiable {
			return true
		}
	}
	return false
}

type memoryObject struct {
	data        []byte
	etag        string
	contentType string
}

type MemoryObjectStore struct {
	mu      sync.RWMutex
	objects map[string]memoryObject
}

func NewMemoryStore() *MemoryObjectStore {
	return &MemoryObjectStore{
		objects: make(map[string]memoryObject),
	}
}

func (m *MemoryObjectStore) Get(ctx context.Context, key string) ([]byte, string, error) {
	if err := ctx.Err(); err != nil {
		return nil, "", err
	}
	m.mu.RLock()
	obj, ok := m.objects[key]
	m.mu.RUnlock()
	if !ok {
		return nil, "", ErrNotFound
	}
	cp := make([]byte, len(obj.data))
	copy(cp, obj.data)
	return cp, obj.etag, nil
}

func (m *MemoryObjectStore) GetRange(ctx context.Context, key string, offset, length int64) ([]byte, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	m.mu.RLock()
	obj, ok := m.objects[key]
	m.mu.RUnlock()
	if !ok {
		return nil, ErrNotFound
	}
	if offset < 0 {
		offset = 0
	}
	if length == 0 {
		return []byte{}, nil
	}
	total := int64(len(obj.data))
	if offset >= total {
		return []byte{}, nil
	}
	var end int64
	if length < 0 {
		end = total
	} else {
		end = offset + length
		if end > total {
			end = total
		}
	}
	cp := make([]byte, end-offset)
	copy(cp, obj.data[offset:end])
	return cp, nil
}

func (m *MemoryObjectStore) GetToWriter(ctx context.Context, key string, dst io.Writer) (int64, error) {
	data, _, err := m.Get(ctx, key)
	if err != nil {
		return 0, err
	}
	n, err := dst.Write(data)
	return int64(n), err
}

func (m *MemoryObjectStore) Put(ctx context.Context, key, contentType string, body io.Reader, size int64) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	var data []byte
	var err error
	if body != nil {
		data, err = io.ReadAll(body)
		if err != nil {
			return "", err
		}
	}
	etag := uuid.NewString()
	m.mu.Lock()
	m.objects[key] = memoryObject{
		data:        data,
		etag:        etag,
		contentType: contentType,
	}
	m.mu.Unlock()
	return etag, nil
}

func (m *MemoryObjectStore) PutIfNoneMatch(ctx context.Context, key, contentType string, data []byte) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	cp := make([]byte, len(data))
	copy(cp, data)
	etag := uuid.NewString()
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, exists := m.objects[key]; exists {
		return "", ErrPreconditionFailed
	}
	m.objects[key] = memoryObject{
		data:        cp,
		etag:        etag,
		contentType: contentType,
	}
	return etag, nil
}

func (m *MemoryObjectStore) ListAfter(ctx context.Context, prefix, startAfter string, maxKeys int32) ([]string, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	m.mu.RLock()
	var keys []string
	for k := range m.objects {
		if prefix != "" && !strings.HasPrefix(k, prefix) {
			continue
		}
		if startAfter != "" && k <= startAfter {
			continue
		}
		keys = append(keys, k)
	}
	m.mu.RUnlock()
	sort.Strings(keys)
	if maxKeys > 0 && len(keys) > int(maxKeys) {
		keys = keys[:maxKeys]
	}
	return keys, nil
}
