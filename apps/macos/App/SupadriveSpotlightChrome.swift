import AppKit

final class SupadriveSpotlightPanel: NSPanel {
    var closeHandler: (() -> Void)?
    var focusLossCloseHandler: (() -> Void)?
    var keyHandler: ((NSEvent) -> Bool)?
    var closesWhenKeyFocusLeaves = false

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    func requestClose() {
        closeHandler?()
    }

    override func cancelOperation(_ sender: Any?) {
        requestClose()
    }

    override func performClose(_ sender: Any?) {
        requestClose()
    }

    override func sendEvent(_ event: NSEvent) {
        if event.type == .keyDown, keyHandler?(event) == true {
            return
        }
        super.sendEvent(event)
    }

    override func keyDown(with event: NSEvent) {
        if keyHandler?(event) == true {
            return
        }
        super.keyDown(with: event)
    }

    override func resignKey() {
        super.resignKey()
        guard closesWhenKeyFocusLeaves, isVisible else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, self.closesWhenKeyFocusLeaves, self.isVisible, !self.isKeyWindow else { return }
            self.focusLossCloseHandler?()
        }
    }
}

@MainActor
final class SupadriveSpotlightCommandCenter: ObservableObject {
    var close: (() -> Void)?
    var selectNext: (() -> Void)?
    var selectPrevious: (() -> Void)?
    var openSelected: (() -> Void)?
    var revealSelected: (() -> Void)?

    func handle(_ event: NSEvent) -> Bool {
        switch event.keyCode {
        case 53:
            close?()
            return true
        case 125:
            selectNext?()
            return true
        case 126:
            selectPrevious?()
            return true
        case 36, 76:
            if event.modifierFlags.intersection(.deviceIndependentFlagsMask).contains(.command) {
                revealSelected?()
            } else {
                openSelected?()
            }
            return true
        default:
            return false
        }
    }

    func reset() {
        close = nil
        selectNext = nil
        selectPrevious = nil
        openSelected = nil
        revealSelected = nil
    }
}
