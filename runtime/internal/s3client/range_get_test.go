package s3client

import (
	"math"
	"testing"
)

func TestRangeHeader(t *testing.T) {
	got, err := RangeHeader(524288000, 4194304)
	if err != nil {
		t.Fatalf("RangeHeader returned error: %v", err)
	}
	want := "bytes=524288000-528482303"
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestByteRange(t *testing.T) {
	tests := []struct {
		name      string
		offset    int64
		length    int
		wantStart int64
		wantEnd   int64
		wantErr   bool
	}{
		{name: "single byte", offset: 0, length: 1, wantStart: 0, wantEnd: 0},
		{name: "middle range", offset: 10, length: 5, wantStart: 10, wantEnd: 14},
		{name: "negative offset", offset: -1, length: 5, wantErr: true},
		{name: "zero length", offset: 0, length: 0, wantErr: true},
		{name: "overflow", offset: math.MaxInt64, length: 2, wantErr: true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			start, end, err := ByteRange(tt.offset, tt.length)
			if tt.wantErr {
				if err == nil {
					t.Fatalf("expected error")
				}
				return
			}
			if err != nil {
				t.Fatalf("ByteRange returned error: %v", err)
			}
			if start != tt.wantStart || end != tt.wantEnd {
				t.Fatalf("got %d-%d, want %d-%d", start, end, tt.wantStart, tt.wantEnd)
			}
		})
	}
}
