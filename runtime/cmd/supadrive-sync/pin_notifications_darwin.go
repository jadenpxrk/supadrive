//go:build darwin

package main

/*
#cgo LDFLAGS: -framework Foundation
#include <stdlib.h>
void supadriveRunPinNotificationObserver(void);
void supadrivePostPinStateChanged(const char *payload);
*/
import "C"

import (
	"runtime"
	"sync/atomic"
	"unsafe"
)

var pinNotificationHandler atomic.Value

//export supadriveGoHandlePinNotification
func supadriveGoHandlePinNotification(name, object *C.char) {
	handler, _ := pinNotificationHandler.Load().(func(name, object string))
	if handler == nil {
		return
	}
	handler(C.GoString(name), C.GoString(object))
}

func startPinNotificationObserver(handler func(name, object string)) bool {
	pinNotificationHandler.Store(handler)
	go func() {
		runtime.LockOSThread()
		C.supadriveRunPinNotificationObserver()
	}()
	return true
}

func postPinStateChanged(payload string) {
	cPayload := C.CString(payload)
	defer C.free(unsafe.Pointer(cPayload))
	C.supadrivePostPinStateChanged(cPayload)
}
