//go:build !darwin

package main

func startPinNotificationObserver(_ func(name, object string)) bool { return false }

func postPinStateChanged(_ string) {}
