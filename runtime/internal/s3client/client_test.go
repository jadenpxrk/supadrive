package s3client

import (
	"bytes"
	"context"
	"io"
	"log"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

type fakeS3API struct {
	getObjectInput *s3.GetObjectInput
	body           string
}

func (f *fakeS3API) GetObject(ctx context.Context, params *s3.GetObjectInput, optFns ...func(*s3.Options)) (*s3.GetObjectOutput, error) {
	f.getObjectInput = params
	return &s3.GetObjectOutput{
		Body: io.NopCloser(strings.NewReader(f.body)),
	}, nil
}

func (f *fakeS3API) HeadObject(ctx context.Context, params *s3.HeadObjectInput, optFns ...func(*s3.Options)) (*s3.HeadObjectOutput, error) {
	return &s3.HeadObjectOutput{}, nil
}

func (f *fakeS3API) ListObjectsV2(ctx context.Context, params *s3.ListObjectsV2Input, optFns ...func(*s3.Options)) (*s3.ListObjectsV2Output, error) {
	return &s3.ListObjectsV2Output{}, nil
}

func (f *fakeS3API) PutObject(ctx context.Context, params *s3.PutObjectInput, optFns ...func(*s3.Options)) (*s3.PutObjectOutput, error) {
	return &s3.PutObjectOutput{}, nil
}

func TestReadRangeSendsRangeHeaderAndLogsProofCounters(t *testing.T) {
	api := &fakeS3API{body: "abcd"}
	var logs bytes.Buffer
	client := NewWithAPI(api, "bucket", "prefix", log.New(&logs, "", 0))

	got, err := client.ReadRange(context.Background(), "prefix/big.mov", 10, 4)
	if err != nil {
		t.Fatalf("ReadRange returned error: %v", err)
	}
	if string(got) != "abcd" {
		t.Fatalf("got body %q, want %q", got, "abcd")
	}
	if api.getObjectInput == nil {
		t.Fatalf("GetObject was not called")
	}
	if aws.ToString(api.getObjectInput.Bucket) != "bucket" {
		t.Fatalf("bucket = %q, want bucket", aws.ToString(api.getObjectInput.Bucket))
	}
	if aws.ToString(api.getObjectInput.Key) != "prefix/big.mov" {
		t.Fatalf("key = %q, want prefix/big.mov", aws.ToString(api.getObjectInput.Key))
	}
	if aws.ToString(api.getObjectInput.Range) != "bytes=10-13" {
		t.Fatalf("range = %q, want bytes=10-13", aws.ToString(api.getObjectInput.Range))
	}

	logLine := logs.String()
	for _, want := range []string{
		`bucket="bucket"`,
		`key="prefix/big.mov"`,
		`offset=10`,
		`length=4`,
		`range="bytes=10-13"`,
		`returnedBytes=4`,
		`requestCount=1`,
		`totalBackendBytes=4`,
		`largestRangeBytes=4`,
	} {
		if !strings.Contains(logLine, want) {
			t.Fatalf("log line %q does not contain %q", logLine, want)
		}
	}
}

func TestReadRangeLogsSequentialAndDiscontiguousCounters(t *testing.T) {
	api := &fakeS3API{body: "abcd"}
	var logs bytes.Buffer
	client := NewWithAPI(api, "bucket", "prefix", log.New(&logs, "", 0))

	if _, err := client.ReadRange(context.Background(), "prefix/big.mov", 0, 4); err != nil {
		t.Fatalf("first ReadRange returned error: %v", err)
	}
	if _, err := client.ReadRange(context.Background(), "prefix/big.mov", 4, 4); err != nil {
		t.Fatalf("second ReadRange returned error: %v", err)
	}
	if _, err := client.ReadRange(context.Background(), "prefix/big.mov", 100, 4); err != nil {
		t.Fatalf("third ReadRange returned error: %v", err)
	}

	logText := logs.String()
	for _, want := range []string{
		`requestCount=3`,
		`totalBackendBytes=12`,
		`sequentialFromPrevious=true`,
		`discontiguousReads=1`,
	} {
		if !strings.Contains(logText, want) {
			t.Fatalf("log text %q does not contain %q", logText, want)
		}
	}
}
