import Cocoa
import FinderSync

private let supadrivePinChangedNotification = Notification.Name("dev.supadrive.pin-path-changed")
private let supadriveCopyLinkNotification = Notification.Name("dev.supadrive.copy-link")
private let supadrivePinStateNotification = Notification.Name("dev.supadrive.pin-state-changed")
private let supadrivePinStateRequestNotification = Notification.Name("dev.supadrive.pin-state-request")

struct SupadriveFinderPinTarget: Equatable {
    let mountPath: String
    let relativePath: String
}

/// Maps a Finder item path to its Space mount and Space-relative path.
/// Returns nil for the volumes root, Space roots, AppleDouble sidecars, and
/// the hidden volume icon.
func supadriveFinderPinTarget(forItemPath path: String, volumesRoot: String) -> SupadriveFinderPinTarget? {
    let root = volumesRoot.hasSuffix("/") ? String(volumesRoot.dropLast()) : volumesRoot
    guard path.hasPrefix(root + "/") else {
        return nil
    }
    let components = path.dropFirst(root.count + 1).split(separator: "/").map(String.init)
    guard components.count >= 2 else {
        return nil
    }
    let relativeComponents = Array(components.dropFirst())
    guard !relativeComponents.contains(where: {
        $0.hasPrefix("._") || $0 == ".VolumeIcon.icns" || $0 == ".DS_Store" || $0 == ".localized" || $0 == "Icon\r"
    }) else {
        return nil
    }
    return SupadriveFinderPinTarget(
        mountPath: root + "/" + components[0],
        relativePath: "/" + relativeComponents.joined(separator: "/")
    )
}

func supadriveFinderIsPathPinned(_ path: String, pinnedPaths: [String]) -> Bool {
    for pinned in pinnedPaths {
        if path == pinned || (pinned != "/" && path.hasPrefix(pinned + "/")) {
            return true
        }
    }
    return false
}

struct SupadriveFinderPinState: Decodable {
    let mountPath: String?
    let paths: [String]?
    let pinning: [String]?
    let failed: [String]?

    static let empty = SupadriveFinderPinState(mountPath: nil, paths: nil, pinning: nil, failed: nil)
}

let supadriveFinderBadgePinning = "pinning"
let supadriveFinderBadgePinned = "pinned"
let supadriveFinderBadgeFailed = "failed"

/// Chooses a Finder badge for a Space-relative path. Unpinned files get no
/// badge; failed wins over still-downloading so a stuck pin stays visible.
func supadriveFinderBadgeIdentifier(forRelativePath path: String, state: SupadriveFinderPinState) -> String {
    guard supadriveFinderIsPathPinned(path, pinnedPaths: state.paths ?? []) else {
        return ""
    }
    if supadriveFinderIsPathPinned(path, pinnedPaths: state.failed ?? []) {
        return supadriveFinderBadgeFailed
    }
    if supadriveFinderIsPathPinned(path, pinnedPaths: state.pinning ?? []) {
        return supadriveFinderBadgePinning
    }
    return supadriveFinderBadgePinned
}

func supadriveFinderDecodePinState(_ object: String) -> SupadriveFinderPinState? {
    guard let data = object.data(using: .utf8),
          let state = try? JSONDecoder().decode(SupadriveFinderPinState.self, from: data),
          let mountPath = state.mountPath, !mountPath.isEmpty else {
        return nil
    }
    return state
}

final class SupadriveFinderSync: FIFinderSync {
    private let volumesRoot = URL(fileURLWithPath: "/Volumes/Supadrive", isDirectory: true)
    private var pinStateByMount: [String: SupadriveFinderPinState] = [:]
    // Finder only updates badges for URLs it has already asked about.
    private var badgedPaths: [String: String] = [:]

    override init() {
        super.init()
        registerBadges()
        refreshMonitoredDirectories()
        let center = DistributedNotificationCenter.default()
        center.addObserver(
            self,
            selector: #selector(refreshMonitoredDirectories),
            name: Notification.Name("dev.supadrive.finder.mount-path-changed"),
            object: nil
        )
        center.addObserver(
            self,
            selector: #selector(handlePinStateChanged(_:)),
            name: supadrivePinStateNotification,
            object: nil
        )
        requestPinState()
    }

    @objc private func refreshMonitoredDirectories() {
        var directories: Set<URL> = []
        if FileManager.default.fileExists(atPath: volumesRoot.path) {
            directories.insert(volumesRoot)
            directories.formUnion(spaceMountURLs())
        }
        FIFinderSyncController.default().directoryURLs = directories
        requestPinState()
    }

    private func spaceMountURLs() -> [URL] {
        guard let children = try? FileManager.default.contentsOfDirectory(
            at: volumesRoot,
            includingPropertiesForKeys: [.isDirectoryKey],
            options: [.skipsHiddenFiles]
        ) else {
            return []
        }
        return children.filter { url in
            (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
        }
    }

    override func menu(for menuKind: FIMenuKind) -> NSMenu {
        let menu = NSMenu(title: "Supadrive")
        guard menuKind == .contextualMenuForItems else {
            return menu
        }
        let targets = selectedPinTargets()
        guard !targets.isEmpty else {
            return menu
        }
        menu.autoenablesItems = false
        let pinItem = NSMenuItem(title: "Pin", action: #selector(pinSelection(_:)), keyEquivalent: "")
        pinItem.target = self
        pinItem.isEnabled = targets.contains { !isCoveredByPin($0) }
        menu.addItem(pinItem)
        let unpinItem = NSMenuItem(title: "Unpin", action: #selector(unpinSelection(_:)), keyEquivalent: "")
        unpinItem.target = self
        unpinItem.isEnabled = targets.contains { isPinnedExactly($0) }
        menu.addItem(unpinItem)
        let copyLinkItem = NSMenuItem(title: "Copy Link", action: #selector(copyLinkSelection(_:)), keyEquivalent: "")
        copyLinkItem.target = self
        menu.addItem(copyLinkItem)
        return menu
    }

    @objc private func copyLinkSelection(_ sender: AnyObject?) {
        // The sandboxed appex has no session token; the sync helper creates the
        // link and copies it via pbcopy.
        for target in selectedPinTargets() {
            let payload: [String: Any] = [
                "mountPath": target.mountPath,
                "path": target.relativePath
            ]
            guard let data = try? JSONSerialization.data(withJSONObject: payload),
                  let object = String(data: data, encoding: .utf8) else {
                continue
            }
            DistributedNotificationCenter.default().postNotificationName(
                supadriveCopyLinkNotification,
                object: object,
                userInfo: nil,
                deliverImmediately: true
            )
        }
    }

    @objc private func pinSelection(_ sender: AnyObject?) {
        for target in selectedPinTargets() where !isCoveredByPin(target) {
            postPinChange(action: "pin", target: target)
        }
    }

    @objc private func unpinSelection(_ sender: AnyObject?) {
        for target in selectedPinTargets() where isPinnedExactly(target) {
            postPinChange(action: "unpin", target: target)
        }
    }

    private func selectedPinTargets() -> [SupadriveFinderPinTarget] {
        let urls = FIFinderSyncController.default().selectedItemURLs() ?? []
        return urls.compactMap { url in
            supadriveFinderPinTarget(forItemPath: url.path, volumesRoot: volumesRoot.path)
        }
    }

    private func isCoveredByPin(_ target: SupadriveFinderPinTarget) -> Bool {
        supadriveFinderIsPathPinned(
            target.relativePath,
            pinnedPaths: pinStateByMount[target.mountPath]?.paths ?? []
        )
    }

    // Unpin applies only to exact pins; children of a pinned folder are
    // covered by the folder pin and cannot be unpinned individually.
    private func isPinnedExactly(_ target: SupadriveFinderPinTarget) -> Bool {
        (pinStateByMount[target.mountPath]?.paths ?? []).contains(target.relativePath)
    }

    private func registerBadges() {
        let controller = FIFinderSyncController.default()
        let badges: [(identifier: String, symbol: String, label: String)] = [
            (supadriveFinderBadgePinning, "icloud.and.arrow.down", "Downloading"),
            (supadriveFinderBadgePinned, "pin", "Kept on this Mac"),
            (supadriveFinderBadgeFailed, "exclamationmark.triangle", "Couldn’t keep on this Mac"),
        ]
        for badge in badges {
            guard let image = NSImage(systemSymbolName: badge.symbol, accessibilityDescription: badge.label) else {
                continue
            }
            // Template images let Finder tint the badge to match the system.
            image.isTemplate = true
            controller.setBadgeImage(image, label: badge.label, forBadgeIdentifier: badge.identifier)
        }
    }

    override func requestBadgeIdentifier(for url: URL) {
        let identifier = badgeIdentifier(forItemPath: url.path)
        badgedPaths[url.path] = identifier
        FIFinderSyncController.default().setBadgeIdentifier(identifier, for: url)
    }

    private func badgeIdentifier(forItemPath path: String) -> String {
        guard let target = supadriveFinderPinTarget(forItemPath: path, volumesRoot: volumesRoot.path) else {
            return ""
        }
        return supadriveFinderBadgeIdentifier(
            forRelativePath: target.relativePath,
            state: pinStateByMount[target.mountPath] ?? .empty
        )
    }

    private func refreshTrackedBadges() {
        let controller = FIFinderSyncController.default()
        for (path, current) in badgedPaths {
            let next = badgeIdentifier(forItemPath: path)
            guard next != current else {
                continue
            }
            badgedPaths[path] = next
            controller.setBadgeIdentifier(next, for: URL(fileURLWithPath: path))
        }
    }

    private func postPinChange(action: String, target: SupadriveFinderPinTarget) {
        let payload: [String: Any] = [
            "action": action,
            "mountPath": target.mountPath,
            "path": target.relativePath
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let object = String(data: data, encoding: .utf8) else {
            return
        }
        // Sandboxed appexes may not attach userInfo to distributed
        // notifications, so the payload travels in the object string.
        DistributedNotificationCenter.default().postNotificationName(
            supadrivePinChangedNotification,
            object: object,
            userInfo: nil,
            deliverImmediately: true
        )
    }

    private func requestPinState() {
        DistributedNotificationCenter.default().postNotificationName(
            supadrivePinStateRequestNotification,
            object: nil,
            userInfo: nil,
            deliverImmediately: true
        )
    }

    @objc private func handlePinStateChanged(_ notification: Notification) {
        guard let object = notification.object as? String,
              let state = supadriveFinderDecodePinState(object),
              let mountPath = state.mountPath else {
            return
        }
        pinStateByMount[mountPath] = state
        refreshTrackedBadges()
    }
}
