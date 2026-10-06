//go:build darwin

package main

/*
#cgo LDFLAGS: -framework AppKit -framework ApplicationServices -framework CoreServices
#include <stdbool.h>
#include <stdlib.h>

bool supadriveSetFinderVolumeIcon(const char *mountPath, const char *iconPath);
bool supadrivePinFinderFavorite(const char *mountPath, const char *displayName, const char *iconPath);
void supadriveRemoveLegacyFinderFavorite(const char *mountPath, const char *displayName);
void supadriveNotifyFinderMountChanged(void);
void supadrivePostFinderPinState(const char *payload);
*/
import "C"

import "unsafe"

func setFinderVolumeIcon(mountPath, iconPath string) bool {
	mountPathCString := C.CString(mountPath)
	defer C.free(unsafe.Pointer(mountPathCString))
	iconPathCString := C.CString(iconPath)
	defer C.free(unsafe.Pointer(iconPathCString))
	return bool(C.supadriveSetFinderVolumeIcon(mountPathCString, iconPathCString))
}

func pinFinderFavorite(mountPath, displayName, iconPath string) bool {
	mountPathCString := C.CString(mountPath)
	defer C.free(unsafe.Pointer(mountPathCString))
	displayNameCString := C.CString(displayName)
	defer C.free(unsafe.Pointer(displayNameCString))
	var iconPathCString *C.char
	if iconPath != "" {
		iconPathCString = C.CString(iconPath)
		defer C.free(unsafe.Pointer(iconPathCString))
	}
	return bool(C.supadrivePinFinderFavorite(mountPathCString, displayNameCString, iconPathCString))
}

func removeLegacyFinderFavorite(mountPath, displayName string) {
	mountPathCString := C.CString(mountPath)
	defer C.free(unsafe.Pointer(mountPathCString))
	displayNameCString := C.CString(displayName)
	defer C.free(unsafe.Pointer(displayNameCString))
	C.supadriveRemoveLegacyFinderFavorite(mountPathCString, displayNameCString)
}

func notifyFinderMountChanged() {
	C.supadriveNotifyFinderMountChanged()
}

func postFinderPinState(payload string) {
	payloadCString := C.CString(payload)
	defer C.free(unsafe.Pointer(payloadCString))
	C.supadrivePostFinderPinState(payloadCString)
}
