import AppKit
import Carbon

@main
@MainActor
final class SupadriveMenuApp: NSObject, NSApplicationDelegate {
    private let controller = SupadriveAppController()

    static func main() {
        let app = NSApplication.shared
        let delegate = SupadriveMenuApp()
        app.delegate = delegate
        app.run()
        _ = delegate
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApplication.shared.setActivationPolicy(.accessory)
        controller.installMenuBarItem()
        controller.performProductLaunchFlow()
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        controller.openWorkspaceFiles(urls)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        controller.requestShowAccount()
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        controller.closeWindows()
        SupadriveAccountBackendRuntime.stop()
    }
}

@MainActor
final class SupadriveAppController: NSObject, ObservableObject {
    @Published var status = SupadriveRuntimeStatus()
    @Published var config: SupadriveAppConfig
    @Published var spotlightShortcutStatus = "Option+Space is registering"
    @Published var healthCheckSummary = "Not run yet"
    @Published var isHealthChecking = false
    @Published var lastStatusRefreshText = "Not refreshed yet"
    @Published var teamInvites: [SupadriveAccountTeamInvite] = []
    @Published var teamMembers: [SupadriveAccountTeamMember] = []
    @Published var teamDevices: [SupadriveAccountDevice] = []
    @Published var fileSpaces: [SupadriveAccountFileSpace] = []
    @Published var lastMessage = "Ready"

    var statusItem: NSStatusItem?
    var spotlightWindow: NSWindow?
    var statusWindow: NSWindow?
    var accountWindow: NSWindow?
    var preferencesWindow: NSWindow?
    var shareSetupWindow: NSWindow?
    var filesystemApprovalWindow: NSWindow?
    var spotlightHotKeyRef: EventHotKeyRef?
    var spotlightHotKeyHandler: EventHandlerRef?
    var spotlightLocalEventMonitor: Any?
    var spotlightGlobalEscapeMonitor: Any?
    var statusRefreshTimer: Timer?
    var uploadProgressRefreshTask: Task<Void, Never>?
    var filesystemApprovalWatchTask: Task<Void, Never>?
    var didShowSetupOnLaunch = false
    var lastAutoConnectAttemptSignature: String?

    override init() {
        self.config = SupadriveAppConfig.load()
        super.init()
        persistResolvedConfigIfNeeded()
        SupadriveAppLog.append("loaded config engine=\(config.runtimeBinaryPath) mount=\(config.mountPath) device=\(config.deviceID) bucket=\(config.bucket) region=\(config.region) controlKey=\(config.controlKey) launchAction=\(config.launchAction ?? "none")")
        refreshStatus()
        syncLoginItemPreference(silent: true)
    }
}

extension SupadriveAppController: NSMenuDelegate {
    func menuWillOpen(_ menu: NSMenu) {
        refreshStatus(silent: true)
    }
}
