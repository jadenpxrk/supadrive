package pincache

import (
	"io"
	"sync"
	"time"
)

// RateLimiter paces byte transfers with an elapsed-time budget: after each
// chunk it sleeps until totalBytes/bytesPerSecond of wall time has passed.
// A nil limiter is valid and never throttles.
type RateLimiter struct {
	bytesPerSecond int64
	mu             sync.Mutex
	start          time.Time
	consumed       int64
	now            func() time.Time
	sleep          func(time.Duration)
}

// NewRateLimiter returns nil for a non-positive rate (unlimited).
func NewRateLimiter(bytesPerSecond int64) *RateLimiter {
	return newRateLimiterWithClock(bytesPerSecond, time.Now, time.Sleep)
}

func newRateLimiterWithClock(bytesPerSecond int64, now func() time.Time, sleep func(time.Duration)) *RateLimiter {
	if bytesPerSecond <= 0 {
		return nil
	}
	return &RateLimiter{bytesPerSecond: bytesPerSecond, now: now, sleep: sleep}
}

func (limiter *RateLimiter) Wait(n int64) {
	if limiter == nil || n <= 0 {
		return
	}
	limiter.mu.Lock()
	now := limiter.now()
	budget := time.Duration(float64(limiter.consumed) / float64(limiter.bytesPerSecond) * float64(time.Second))
	// Idle time must not accumulate burst credit; restart the pacing window.
	if limiter.start.IsZero() || now.Sub(limiter.start) > budget {
		limiter.start = now
		limiter.consumed = 0
	}
	limiter.consumed += n
	target := time.Duration(float64(limiter.consumed) / float64(limiter.bytesPerSecond) * float64(time.Second))
	delay := target - limiter.now().Sub(limiter.start)
	limiter.mu.Unlock()
	if delay > 0 {
		limiter.sleep(delay)
	}
}

func (limiter *RateLimiter) Reader(reader io.Reader) io.Reader {
	if limiter == nil {
		return reader
	}
	return &limitedReader{reader: reader, limiter: limiter}
}

type limitedReader struct {
	reader  io.Reader
	limiter *RateLimiter
}

func (reader *limitedReader) Read(buffer []byte) (int, error) {
	n, err := reader.reader.Read(buffer)
	reader.limiter.Wait(int64(n))
	return n, err
}
