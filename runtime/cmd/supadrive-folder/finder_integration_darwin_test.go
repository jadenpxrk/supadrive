//go:build darwin

package main

import "testing"

func TestSetFinderVolumeIconUsesNativeAppKit(t *testing.T) {
	const iconPath = "/System/Library/CoreServices/CoreTypes.bundle/Contents/Resources/GenericFolderIcon.icns"
	dir := t.TempDir()
	if !setFinderVolumeIcon(dir, iconPath) {
		t.Fatal("native AppKit icon registration failed")
	}
	const favoriteName = "Supadrive Folder Test Pin"
	t.Cleanup(func() {
		removeLegacyFinderFavorite("", favoriteName)
		removeLegacyFinderFavorite(dir, favoriteName)
	})
	if !pinFinderFavorite(dir, favoriteName, iconPath) {
		t.Fatal("native Finder favorite pin failed")
	}
}
