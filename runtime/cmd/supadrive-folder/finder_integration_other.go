//go:build !darwin

package main

func setFinderVolumeIcon(_, _ string) bool { return false }

func pinFinderFavorite(_, _, _ string) bool { return false }

func removeLegacyFinderFavorite(_, _ string) {}

func notifyFinderMountChanged() {}

func postFinderPinState(_ string) {}
