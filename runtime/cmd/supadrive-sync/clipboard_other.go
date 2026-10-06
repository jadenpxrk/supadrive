//go:build !darwin

package main

func writeClipboard(string) error { return nil }
