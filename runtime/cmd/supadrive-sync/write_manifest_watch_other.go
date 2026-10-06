//go:build !darwin

package main

import "context"

func watchWriteManifest(context.Context, string) (<-chan struct{}, error) {
	return nil, nil
}
