package s3client

import (
	"fmt"
	"math"
)

func ByteRange(offset int64, length int) (int64, int64, error) {
	if offset < 0 {
		return 0, 0, fmt.Errorf("offset must be non-negative: %d", offset)
	}
	if length <= 0 {
		return 0, 0, fmt.Errorf("length must be positive: %d", length)
	}
	if int64(length)-1 > math.MaxInt64-offset {
		return 0, 0, fmt.Errorf("byte range overflows int64: offset=%d length=%d", offset, length)
	}

	start := offset
	end := offset + int64(length) - 1
	return start, end, nil
}

func RangeHeader(offset int64, length int) (string, error) {
	start, end, err := ByteRange(offset, length)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("bytes=%d-%d", start, end), nil
}
