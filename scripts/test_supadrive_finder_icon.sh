#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEST_DIR="$(mktemp -d)"
trap 'rm -rf "$TEST_DIR"' EXIT

cat > "$TEST_DIR/test.m" <<'OBJC'
static NSData *pixels(NSImage *image) {
    NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc]
        initWithBitmapDataPlanes:NULL pixelsWide:32 pixelsHigh:32
        bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO
        colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
    [NSGraphicsContext saveGraphicsState];
    [NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap]];
    [image drawInRect:NSMakeRect(0, 0, 32, 32)];
    [NSGraphicsContext restoreGraphicsState];
    return [NSData dataWithBytes:bitmap.bitmapData length:bitmap.bytesPerRow * bitmap.pixelsHigh];
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSString *path = [NSString stringWithUTF8String:argv[1]];
        IconRef icon = supadriveCopyIconRef(path);
        if (!icon) {
            fprintf(stderr, "error: Finder icon failed to load\n");
            return 1;
        }
        NSData *actual = pixels([[NSImage alloc] initWithIconRef:icon]);
        NSData *expected = pixels([[NSImage alloc] initWithContentsOfFile:path]);
        ReleaseIconRef(icon);
        const unsigned char *actualBytes = actual.bytes;
        const unsigned char *expectedBytes = expected.bytes;
        NSUInteger difference = 0;
        for (NSUInteger i = 0; i < expected.length; i++) {
            difference += abs((int)actualBytes[i] - (int)expectedBytes[i]);
        }
        double meanDifference = (double)difference / expected.length;
        // Icon Services and NSImage can rasterize the same artwork slightly differently.
        if (meanDifference > 5) {
            fprintf(stderr, "error: Finder icon does not match the bundled artwork (mean pixel difference %.2f)\n", meanDifference);
            return 1;
        }
        if (supadriveCopyIconRef(@"") || supadriveCopyIconRef(@"/nonexistent/Supadrive.icns") ||
            supadriveCopyIconRef([NSString stringWithUTF8String:argv[2]])) {
            fprintf(stderr, "error: missing or invalid icon must not produce a generic document icon\n");
            return 1;
        }
        puts("Finder icon matches bundled artwork");
    }
    return 0;
}
OBJC

xcrun clang -fobjc-arc -Wno-deprecated-declarations \
  -framework AppKit -framework CoreServices -framework ApplicationServices \
  -include "$ROOT/runtime/cmd/supadrive-folder/finder_integration_darwin.m" \
  "$TEST_DIR/test.m" -o "$TEST_DIR/test"
"$TEST_DIR/test" "$ROOT/apps/desktop/resources/icon.icns" "$ROOT/scripts/test_supadrive_finder_icon.sh"
