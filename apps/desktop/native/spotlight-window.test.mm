#import <AppKit/AppKit.h>

#include "spotlight-window.h"

int main() {
  @autoreleasepool {
    [NSApplication sharedApplication];
    NSPanel *panel = [[NSPanel alloc]
        initWithContentRect:NSMakeRect(0, 0, 640, 480)
                  styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                    backing:NSBackingStoreBuffered
                      defer:NO];
    NSView *contentView = [[NSView alloc] initWithFrame:panel.contentView.bounds];
    panel.contentView = contentView;
    panel.animationBehavior = NSWindowAnimationBehaviorDocumentWindow;

    if (!SupadriveDisableWindowAnimation((__bridge void *)contentView)) {
      return 1;
    }
    if (panel.animationBehavior != NSWindowAnimationBehaviorNone) {
      return 2;
    }

    NSPanel *plain = [[NSPanel alloc]
        initWithContentRect:NSMakeRect(0, 0, 640, 480)
                  styleMask:NSWindowStyleMaskBorderless
                    backing:NSBackingStoreBuffered
                      defer:NO];
    NSView *plainView = [[NSView alloc] initWithFrame:plain.contentView.bounds];
    plain.contentView = plainView;
    if (!SupadriveConfigureSpotlightPanel((__bridge void *)plainView)) {
      return 3;
    }
    if ((plain.styleMask & NSWindowStyleMaskNonactivatingPanel) == 0) {
      return 4;
    }
    if (!plain.floatingPanel || plain.hidesOnDeactivate || !plain.becomesKeyOnlyIfNeeded) {
      return 5;
    }
    if (!SupadrivePresentSpotlightPanel((__bridge void *)plainView)) {
      return 6;
    }
  }
  return 0;
}
