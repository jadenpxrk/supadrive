#import <AppKit/AppKit.h>

#include "spotlight-window.h"

static NSWindow *SupadriveWindowFromNativeView(void *nativeView) {
  if (nativeView == nullptr) {
    return nil;
  }
  NSView *view = (__bridge NSView *)nativeView;
  return view.window;
}

bool SupadriveDisableWindowAnimation(void *nativeView) {
  NSWindow *window = SupadriveWindowFromNativeView(nativeView);
  if (window == nil) {
    return false;
  }

  window.animationBehavior = NSWindowAnimationBehaviorNone;
  return window.animationBehavior == NSWindowAnimationBehaviorNone;
}

bool SupadriveConfigureSpotlightPanel(void *nativeView) {
  NSWindow *window = SupadriveWindowFromNativeView(nativeView);
  if (window == nil) {
    return false;
  }

  window.styleMask = window.styleMask | NSWindowStyleMaskNonactivatingPanel;
  window.hidesOnDeactivate = NO;
  window.animationBehavior = NSWindowAnimationBehaviorNone;
  if ([window isKindOfClass:[NSPanel class]]) {
    NSPanel *panel = (NSPanel *)window;
    panel.floatingPanel = YES;
    // Chromium calls [NSApp activateIgnoringOtherApps:YES] on webContents.focus()
    // unless the window is an NSPanel with this flag.
    panel.becomesKeyOnlyIfNeeded = YES;
  }
  return YES;
}

bool SupadrivePresentSpotlightPanel(void *nativeView) {
  NSWindow *window = SupadriveWindowFromNativeView(nativeView);
  if (window == nil) {
    return false;
  }

  // Electron can reset styleMask across show cycles.
  if (!SupadriveConfigureSpotlightPanel(nativeView)) {
    return false;
  }
  // Do not makeKeyWindow. That activates a normal NSWindow, and Chromium
  // keys the panel when the search field becomes first responder.
  [window orderFrontRegardless];
  return YES;
}
