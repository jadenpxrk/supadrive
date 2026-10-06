package main

import (
	"bytes"
	"context"
	"io"
	"strings"

	"supadrive/internal/syncworker"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

func watchStorage(ctx context.Context, config watchStorageConfig) (syncworker.ObjectStore, objectReadURLSigner, error) {
	if strings.TrimSpace(config.APIBaseURL) != "" {
		grants, err := newStorageGrantClient(storageGrantConfig{
			BaseURL:       config.APIBaseURL,
			TeamID:        config.TeamID,
			WorkspaceID:   config.WorkspaceID,
			FileSpaceID:   config.FileSpaceID,
			DeviceID:      config.DeviceID,
			ControlKey:    config.ControlKey,
			PriorityKey:   config.PriorityKey,
			ObjectPrefix:  config.WriteObjectPrefix,
			UploadLimiter: config.UploadLimiter,
		})
		if err != nil {
			return nil, nil, err
		}
		return grantObjectStore{grants: grants}, grantReadURLSigner{grants: grants}, nil
	}

	client, err := newS3Client(ctx, config.Region, config.EndpointURL, config.Profile)
	if err != nil {
		return nil, nil, err
	}
	return s3ObjectStore{client: client}, s3ReadURLSigner{presigner: s3.NewPresignClient(client)}, nil
}

func (store s3ObjectStore) HeadObject(ctx context.Context, bucket, key string) (syncworker.ObjectHead, error) {
	head, err := store.client.HeadObject(ctx, &s3.HeadObjectInput{
		Bucket: aws.String(bucket),
		Key:    aws.String(key),
	})
	if err != nil {
		if isS3NotFound(err) {
			return syncworker.ObjectHead{}, syncworker.ErrObjectNotFound
		}
		return syncworker.ObjectHead{}, err
	}
	return syncworker.ObjectHead{ETag: strings.Trim(aws.ToString(head.ETag), "\"")}, nil
}

func (store s3ObjectStore) GetObject(ctx context.Context, bucket, key string) ([]byte, error) {
	out, err := store.client.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(bucket),
		Key:    aws.String(key),
	})
	if err != nil {
		if isS3NotFound(err) {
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

func (store s3ObjectStore) PutObject(ctx context.Context, bucket, key, contentType string, data []byte) error {
	_, err := store.client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:      aws.String(bucket),
		Key:         aws.String(key),
		Body:        bytes.NewReader(data),
		ContentType: aws.String(contentType),
	})
	return err
}
