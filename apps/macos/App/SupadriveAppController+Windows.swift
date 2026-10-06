import AppKit
import SwiftUI

@MainActor
extension SupadriveAppController {
    func presentationScreen() -> NSScreen {
        let mouseLocation = NSEvent.mouseLocation
        if let mouseScreen = NSScreen.screens.first(where: { screen in
            NSMouseInRect(mouseLocation, screen.frame, false)
        }) {
            return mouseScreen
        }
        return NSScreen.main ?? NSScreen.screens.first!
    }

    func centerWindowOnPresentationScreen(_ window: NSWindow) {
        let visibleFrame = presentationScreen().visibleFrame
        let frame = window.frame
        let x = visibleFrame.midX - (frame.width / 2)
        let y = visibleFrame.midY - (frame.height / 2)
        window.setFrameOrigin(NSPoint(x: max(visibleFrame.minX, x), y: max(visibleFrame.minY, y)))
    }

    func presentStandardWindow(_ window: NSWindow) {
        NSApplication.shared.setActivationPolicy(.regular)
        window.collectionBehavior.insert(.moveToActiveSpace)
        centerWindowOnPresentationScreen(window)
        SupadriveAppLog.append("present window title=\(window.title) frame=\(NSStringFromRect(window.frame)) visibleBefore=\(window.isVisible)")
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        NSRunningApplication.current.activate(options: [.activateAllWindows])
        window.orderFrontRegardless()
        SupadriveAppLog.append("presented window title=\(window.title) visibleAfter=\(window.isVisible) key=\(window.isKeyWindow)")
    }

    func showWindow<V: View>(existing: inout NSWindow?, title: String, size: NSSize, view: V) {
        if let existing {
            SupadriveAppLog.append("reuse window title=\(title) visible=\(existing.isVisible)")
            presentStandardWindow(existing)
            return
        }
        let isProductHomeWindow = title == "Supadrive"
        SupadriveAppLog.append("create window title=\(title) productHome=\(isProductHomeWindow) size=\(Int(size.width))x\(Int(size.height))")
        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.titled, .closable, .resizable, .miniaturizable],
            backing: .buffered,
            defer: false
        )
        window.title = title
        if isProductHomeWindow {
            window.backgroundColor = NSColor(calibratedRed: 0.972, green: 0.976, blue: 0.984, alpha: 1)
            window.appearance = NSAppearance(named: .aqua)
            window.titleVisibility = .hidden
            window.titlebarAppearsTransparent = true
            window.styleMask.insert(.fullSizeContentView)
            window.minSize = NSSize(width: 1180, height: 720)
        }
        window.contentView = NSHostingView(rootView: view)
        window.isReleasedWhenClosed = false
        existing = window
        presentStandardWindow(window)
    }

    @discardableResult
    func syncLoginItemPreference(silent: Bool) -> Bool {
        do {
            try SupadriveLoginItem.setEnabled(config.openAtLoginValue, appURL: Bundle.main.bundleURL)
            SupadriveAppLog.append("login item synced enabled=\(config.openAtLoginValue) app=\(Bundle.main.bundleURL.path)")
            return true
        } catch {
            SupadriveAppLog.append("login item sync failed enabled=\(config.openAtLoginValue) error=\(error.localizedDescription)")
            if !silent {
                lastMessage = "Could not update Open at Login: \(error.localizedDescription)"
            }
            return false
        }
    }

}
