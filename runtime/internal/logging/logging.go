package logging

import "log"

// LogRangeRequest records the non-secret facts needed to verify range streaming.
func LogRangeRequest(logger *log.Logger, bucket, key string, offset int64, length int, rangeHeader string) {
	if logger == nil {
		logger = log.Default()
	}
	logger.Printf("s3 range request bucket=%q key=%q offset=%d length=%d range=%q", bucket, key, offset, length, rangeHeader)
}

func LogRangeResponse(
	logger *log.Logger,
	bucket, key string,
	offset int64,
	length int,
	rangeHeader string,
	returnedBytes int,
	requestCount int64,
	totalBackendBytes int64,
	largestRangeBytes int,
	sequentialFromPrevious bool,
	discontiguousReads int64,
) {
	if logger == nil {
		logger = log.Default()
	}
	logger.Printf(
		"s3 range response bucket=%q key=%q offset=%d length=%d range=%q returnedBytes=%d requestCount=%d totalBackendBytes=%d largestRangeBytes=%d sequentialFromPrevious=%t discontiguousReads=%d",
		bucket,
		key,
		offset,
		length,
		rangeHeader,
		returnedBytes,
		requestCount,
		totalBackendBytes,
		largestRangeBytes,
		sequentialFromPrevious,
		discontiguousReads,
	)
}
