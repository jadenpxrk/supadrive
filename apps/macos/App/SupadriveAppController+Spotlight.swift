import AppKit
import Carbon
import SwiftUI

@MainActor
extension SupadriveAppController {
    @objc func openSpotlight() {
        if let spotlightWindow {
            if spotlightWindow.isVisible {
                closeSpotlightWindow(restorePreviousApplication: true)
                return
            }
            closeSpotlightWindow(restorePreviousApplication: false)
        }
        let previousApplication = NSWorkspace.shared.frontmostApplication
        let commandCenter = SupadriveSpotlightCommandCenter()
        let window = SupadriveSpotlightPanel(
            contentRect: NSRect(origin: .zero, size: NSSize(width: 760, height: 560)),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        var isClosing = false
        var shouldRestorePreviousApplication = previousApplication?.bundleIdentifier != Bundle.main.bundleIdentifier
        let closePanel: () -> Void = { [weak self, weak window] in
            guard !isClosing else { return }
            isClosing = true
            commandCenter.reset()
            window?.keyHandler = nil
            window?.closeHandler = nil
            window?.focusLossCloseHandler = nil
            window?.closesWhenKeyFocusLeaves = false
            window?.orderOut(nil)
            window?.close()
            if let current = self?.spotlightWindow, let window, current === window {
                self?.spotlightWindow = nil
            }
            self?.removeSpotlightEventMonitors()
            if shouldRestorePreviousApplication {
                previousApplication?.activate(options: [])
            }
        }
        let closeForResultAction: () -> Void = {
            shouldRestorePreviousApplication = false
            closePanel()
        }
        let closeForFocusLoss: () -> Void = {
            shouldRestorePreviousApplication = false
            closePanel()
        }
        let view = SupadriveSpotlightView(
            config: config,
            commandCenter: commandCenter,
            onClose: closePanel,
            onResultAction: closeForResultAction
        )
        window.title = "Supadrive Spotlight"
        window.closeHandler = closePanel
        window.focusLossCloseHandler = closeForFocusLoss
        window.keyHandler = { event in
            commandCenter.handle(event)
        }
        window.isMovableByWindowBackground = true
        window.isReleasedWhenClosed = false
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = true
        window.hidesOnDeactivate = true
        window.becomesKeyOnlyIfNeeded = false
        window.isFloatingPanel = true
        window.level = .modalPanel
        window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        window.contentView = NSHostingView(rootView: view)
        centerWindowOnPresentationScreen(window)
        window.makeKeyAndOrderFront(nil)
        window.orderFrontRegardless()
        window.makeFirstResponder(window.contentView)
        window.closesWhenKeyFocusLeaves = true
        installSpotlightLocalEventMonitor(window: window, commandCenter: commandCenter)
        spotlightWindow = window
        logSpotlightMetadataSearch()
    }

    func closeSpotlightWindow(restorePreviousApplication: Bool) {
        guard let panel = spotlightWindow as? SupadriveSpotlightPanel else {
            spotlightWindow?.close()
            spotlightWindow = nil
            removeSpotlightLocalEventMonitor()
            return
        }
        if restorePreviousApplication {
            panel.requestClose()
        } else {
            panel.closeHandler = nil
            panel.focusLossCloseHandler = nil
            panel.keyHandler = nil
            panel.closesWhenKeyFocusLeaves = false
            panel.orderOut(nil)
            panel.close()
            spotlightWindow = nil
            removeSpotlightEventMonitors()
        }
    }

    func installSpotlightLocalEventMonitor(window: SupadriveSpotlightPanel, commandCenter: SupadriveSpotlightCommandCenter) {
        removeSpotlightEventMonitors()
        spotlightLocalEventMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak window] event in
            guard let window, window.isVisible else { return event }
            if (event.window.map { $0 === window } ?? false) || NSApp.keyWindow === window {
                return commandCenter.handle(event) ? nil : event
            }
            if event.keyCode == 53 {
                return commandCenter.handle(event) ? nil : event
            }
            return event
        }
        spotlightGlobalEscapeMonitor = NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { [weak self, weak commandCenter] event in
            guard event.keyCode == 53 else { return }
            Task { @MainActor in
                guard let self,
                      let window = self.spotlightWindow,
                      window.isVisible else { return }
                SupadriveAppLog.append("spotlight global escape pressed")
                commandCenter?.close?()
            }
        }
    }

    private func removeSpotlightEventMonitors() {
        removeSpotlightLocalEventMonitor()
        removeSpotlightGlobalEscapeMonitor()
    }

    func removeSpotlightLocalEventMonitor() {
        if let monitor = spotlightLocalEventMonitor {
            NSEvent.removeMonitor(monitor)
            spotlightLocalEventMonitor = nil
        }
    }

    func removeSpotlightGlobalEscapeMonitor() {
        if let monitor = spotlightGlobalEscapeMonitor {
            NSEvent.removeMonitor(monitor)
            spotlightGlobalEscapeMonitor = nil
        }
    }

    func installSpotlightHotKey() {
        guard spotlightHotKeyRef == nil else { return }
        if let staleHandler = spotlightHotKeyHandler {
            RemoveEventHandler(staleHandler)
            spotlightHotKeyHandler = nil
        }
        let eventTarget = GetApplicationEventTarget()
        var eventSpec = EventTypeSpec(
            eventClass: OSType(kEventClassKeyboard),
            eventKind: UInt32(kEventHotKeyPressed)
        )
        let callback: EventHandlerUPP = { _, event, userData in
            guard let event, let userData else { return noErr }
            var hotKeyID = EventHotKeyID()
            let status = GetEventParameter(
                event,
                EventParamName(kEventParamDirectObject),
                EventParamType(typeEventHotKeyID),
                nil,
                MemoryLayout<EventHotKeyID>.size,
                nil,
                &hotKeyID
            )
            guard status == noErr,
                  hotKeyID.signature == SupadriveAppController.hotKeySignature,
                  hotKeyID.id == SupadriveAppController.spotlightHotKeyID else {
                return noErr
            }
            let controller = Unmanaged<SupadriveAppController>.fromOpaque(userData).takeUnretainedValue()
            Task { @MainActor in
                SupadriveAppLog.append("spotlight hotkey pressed")
                controller.openSpotlight()
            }
            return noErr
        }
        let handlerStatus = InstallEventHandler(
            eventTarget,
            callback,
            1,
            &eventSpec,
            UnsafeMutableRawPointer(Unmanaged.passUnretained(self).toOpaque()),
            &spotlightHotKeyHandler
        )
        guard handlerStatus == noErr else {
            spotlightShortcutStatus = "Option+Space unavailable; use the menu bar"
            SupadriveAppLog.append("spotlight hotkey handler install failed status=\(handlerStatus)")
            return
        }
        let hotKeyID = EventHotKeyID(signature: Self.hotKeySignature, id: Self.spotlightHotKeyID)
        let registerStatus = RegisterEventHotKey(
            UInt32(kVK_Space),
            UInt32(optionKey),
            hotKeyID,
            eventTarget,
            0,
            &spotlightHotKeyRef
        )
        if registerStatus == noErr {
            spotlightShortcutStatus = "Option+Space"
            SupadriveAppLog.append("spotlight hotkey registered shortcut=Option+Space")
        } else {
            if let handler = spotlightHotKeyHandler {
                RemoveEventHandler(handler)
                spotlightHotKeyHandler = nil
            }
            spotlightShortcutStatus = "Option+Space unavailable; use the menu bar"
            SupadriveAppLog.append("spotlight hotkey registration failed status=\(registerStatus)")
        }
    }

    @objc private func repairSpotlightShortcut() {
        uninstallSpotlightHotKey()
        spotlightShortcutStatus = "Option+Space is registering"
        installSpotlightHotKey()
        lastMessage = spotlightShortcutStatus
        SupadriveAppLog.append("spotlight hotkey repair requested result=\(spotlightShortcutStatus)")
        rebuildMenu()
    }

    func uninstallSpotlightHotKey() {
        if let hotKeyRef = spotlightHotKeyRef {
            UnregisterEventHotKey(hotKeyRef)
            spotlightHotKeyRef = nil
        }
        if let handler = spotlightHotKeyHandler {
            RemoveEventHandler(handler)
            spotlightHotKeyHandler = nil
        }
    }

    static let hotKeySignature: OSType = fourCharCode("SUPADRIVE")
    static let spotlightHotKeyID: UInt32 = 1

    static func fourCharCode(_ string: String) -> OSType {
        var result: UInt32 = 0
        for scalar in string.unicodeScalars.prefix(4) {
            result = (result << 8) + UInt32(scalar.value)
        }
        return result
    }

    func openFirstSpotlightResult() {
        do {
            let rows = try SupadriveMetadataSearch.search(
                namespacePath: config.namespacePath,
                mountPath: config.mountPath,
                query: config.spotlightQuery ?? ""
            )
            guard let first = rows.first else {
                SupadriveAppLog.append("spotlight open skipped: no metadata results")
                return
            }
            NSWorkspace.shared.open(first.openURL)
            SupadriveAppLog.append("spotlight opened \(first.openURL.path)")
        } catch {
            SupadriveAppLog.append("spotlight open failed: \(error.localizedDescription)")
        }
    }

    func logSpotlightMetadataSearch() {
        do {
            let rows = try SupadriveMetadataSearch.search(
                namespacePath: config.namespacePath,
                mountPath: config.mountPath,
                query: config.spotlightQuery ?? ""
            )
            let firstPath = rows.first?.openURL.path ?? "none"
            SupadriveAppLog.append("spotlight metadata search query=\(config.spotlightQuery ?? "") results=\(rows.count) firstPath=\(firstPath) contentFetches=0")
        } catch {
            SupadriveAppLog.append("spotlight metadata search failed: \(error.localizedDescription)")
        }
    }
    func requestOpenSpotlight() {
        openSpotlight()
    }

    func requestRepairSpotlightShortcut() {
        repairSpotlightShortcut()
    }
}
