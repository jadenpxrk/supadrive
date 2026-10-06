package pincache

import (
	"bytes"
	"io"
	"testing"
	"time"
)

type fakeClock struct {
	now time.Time
}

func (clock *fakeClock) Now() time.Time { return clock.now }

func (clock *fakeClock) Sleep(d time.Duration) { clock.now = clock.now.Add(d) }

func TestRateLimiterPacesToOneBytePerSecond(t *testing.T) {
	clock := &fakeClock{now: time.Unix(0, 0)}
	limiter := newRateLimiterWithClock(1, clock.Now, clock.Sleep)
	for range 3 {
		limiter.Wait(1)
	}
	// 3 bytes at 1 byte/second must take 3 seconds of (fake) wall time.
	if elapsed := clock.now.Sub(time.Unix(0, 0)); elapsed != 3*time.Second {
		t.Fatalf("elapsed = %s, want 3s", elapsed)
	}
}

func TestRateLimiterReaderCountsBytes(t *testing.T) {
	clock := &fakeClock{now: time.Unix(0, 0)}
	limiter := newRateLimiterWithClock(1000, clock.Now, clock.Sleep)
	data, err := io.ReadAll(limiter.Reader(bytes.NewReader(make([]byte, 500))))
	if err != nil || len(data) != 500 {
		t.Fatalf("read %d bytes, err %v", len(data), err)
	}
	if elapsed := clock.now.Sub(time.Unix(0, 0)); elapsed != 500*time.Millisecond {
		t.Fatalf("elapsed = %s, want 500ms", elapsed)
	}
}

func TestRateLimiterDoesNotAccumulateIdleCredit(t *testing.T) {
	clock := &fakeClock{now: time.Unix(0, 0)}
	limiter := newRateLimiterWithClock(1, clock.Now, clock.Sleep)
	limiter.Wait(1)
	clock.now = clock.now.Add(time.Hour)
	limiter.Wait(1)
	if elapsed := clock.now.Sub(time.Unix(0, 0)); elapsed != time.Hour+2*time.Second {
		t.Fatalf("elapsed = %s, want 1h2s (idle time must not become burst credit)", elapsed)
	}
}

func TestNilRateLimiterIsUnlimited(t *testing.T) {
	if NewRateLimiter(0) != nil {
		t.Fatal("zero rate must be unlimited (nil limiter)")
	}
	var limiter *RateLimiter
	limiter.Wait(1 << 30)
	if reader := limiter.Reader(bytes.NewReader(nil)); reader == nil {
		t.Fatal("nil limiter must pass the reader through")
	}
}
