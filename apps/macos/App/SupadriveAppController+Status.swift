import AppKit
import SwiftUI

@MainActor
extension SupadriveAppController {
    func startStatusRefreshTimer() {
        statusRefreshTimer?.invalidate()
        statusRefreshTimer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.refreshStatus(silent: true)
            }
        }
    }

    func refreshStatus(silent: Bool = false, allowAutoConnect: Bool = true) {
        do {
            let output = try SupadriveRuntime.run(config: config, command: "status")
            status = SupadriveRuntimeStatus(output: output)
            lastStatusRefreshText = Self.statusRefreshFormatter.string(from: Date())
            if !silent {
                lastMessage = "Status refreshed"
            }
        } catch {
            status = SupadriveRuntimeStatus()
            lastStatusRefreshText = "\(Self.statusRefreshFormatter.string(from: Date())) - failed"
            if !silent {
                lastMessage = "Status failed: \(error.localizedDescription)"
            }
        }
        if status.supadriveVolumeMounted {
            lastAutoConnectAttemptSignature = nil
        } else if allowAutoConnect {
            autoConnectSupadriveIfReady(reason: silent ? "status-refresh" : "check-supadrive")
        }
        if status.pendingWriteCount > 0 {
            scheduleUploadProgressRefresh(reason: "pending-uploads")
        }
        rebuildMenu()
    }

    func scheduleUploadProgressRefresh(reason: String) {
        guard uploadProgressRefreshTask == nil else {
            return
        }
        SupadriveAppLog.append("upload progress refresh scheduled reason=\(reason)")
        uploadProgressRefreshTask = Task { [weak self] in
            for _ in 0..<30 {
                if Task.isCancelled {
                    break
                }
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                if Task.isCancelled {
                    break
                }
                await MainActor.run {
                    guard let self else { return }
                    self.refreshStatus(silent: true, allowAutoConnect: false)
                }
                let shouldStop = await MainActor.run { [weak self] in
                    guard let self else { return true }
                    return self.status.pendingWriteCount <= 0
                }
                if shouldStop {
                    break
                }
            }
            await MainActor.run { [weak self] in
                guard let self else { return }
                self.uploadProgressRefreshTask = nil
                if self.status.pendingWriteCount <= 0, self.status.supadriveVolumeMounted {
                    self.lastMessage = "Supadrive uploads are up to date."
                }
                self.rebuildMenu()
            }
        }
    }

    func scheduleFilesystemApprovalWatch(reason: String) {
        guard filesystemApprovalWatchTask == nil else {
            SupadriveAppLog.append("filesystem approval watch already running reason=\(reason)")
            return
        }
        SupadriveAppLog.append("filesystem approval watch scheduled reason=\(reason)")
        filesystemApprovalWatchTask = Task { [weak self] in
            for _ in 0..<60 {
                if Task.isCancelled {
                    break
                }
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                if Task.isCancelled {
                    break
                }
                let shouldStop = await MainActor.run { [weak self] in
                    guard let self else { return true }
                    self.refreshStatus(silent: true, allowAutoConnect: false)
                    if self.status.supadriveVolumeMounted {
                        SupadriveAppLog.append("filesystem approval watch finished because Supadrive is mounted")
                        return true
                    }
                    let fskitReady = SupadriveFSKitExtensionStatus.detect().ready
                    if fskitReady {
                        self.lastMessage = "Supadrive Folder access is enabled. Connecting Supadrive Folder..."
                        SupadriveAppLog.append("filesystem approval detected; auto-connect starting")
                        self.autoConnectSupadriveIfReady(reason: "folder-approval")
                        return true
                    }
                    return false
                }
                if shouldStop {
                    break
                }
            }
            await MainActor.run { [weak self] in
                guard let self else { return }
                self.filesystemApprovalWatchTask = nil
                if !self.status.supadriveVolumeMounted && !SupadriveFSKitExtensionStatus.detect().ready {
                    self.lastMessage = "Supadrive is still waiting for macOS folder access. Open macOS Settings and enable Supadrive."
                }
                self.rebuildMenu()
            }
        }
    }

    func refreshStatusAfterRuntimeLaunch(action: String) {
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 7_000_000_000)
            await MainActor.run {
                guard let self else { return }
                self.refreshStatus(silent: true)
                if self.status.supadriveVolumeMounted {
                    let path = self.status.mountPath.isEmpty ? self.config.mountPath : self.status.mountPath
                    self.lastMessage = action == "restarted" ?
                        "Supadrive Folder is ready again at \(path)." :
                        "Supadrive Folder is ready at \(path)."
                } else if self.status.mountedFilesystemMismatch {
                    let path = self.status.mountPath.isEmpty ? self.config.mountPath : self.status.mountPath
                    self.lastMessage = "\(path) is \(self.status.volumeFileSystemType), not Supadrive. Open Supadrive Home and reconnect the folder."
                } else if self.showFolderAccessIfNeededAfterLaunch(action: action) {
                    return
                } else {
                    self.lastMessage = "Supadrive is still finishing setup. Open Help & Support if this takes more than a few seconds."
                }
                self.rebuildMenu()
            }
        }
    }

    private func showFolderAccessIfNeededAfterLaunch(action: String) -> Bool {
        let fskit = SupadriveFSKitExtensionStatus.detect()
        guard fskit.discovered, !fskit.ready else {
            return false
        }
        lastMessage = "Supadrive needs macOS folder access before it can connect Supadrive Folder."
        SupadriveAppLog.append("post-launch Supadrive Folder access needed action=\(action) discovered=\(fskit.discovered) electedMatchesBundled=\(fskit.electedMatchesBundled) diagnostic=\(fskit.diagnostic)")
        scheduleFilesystemApprovalWatch(reason: "post-launch-permission-needed")
        showFilesystemApproval()
        return true
    }

    func runRuntimeInBackground(_ message: String, work: @escaping @Sendable () throws -> String) {
        lastMessage = message
        SupadriveAppLog.append(message)
        Task.detached {
            let result = Result { try work() }
            await MainActor.run {
                switch result {
                case .success(let output):
                    self.status = SupadriveRuntimeStatus(output: output)
                    self.refreshStatus()
                    if message.localizedCaseInsensitiveContains("Stopping") {
                        self.lastMessage = "Supadrive Folder disconnected."
                    } else if self.status.supadriveVolumeMounted {
                        let path = self.status.mountPath.isEmpty ? self.config.mountPath : self.status.mountPath
                        self.lastMessage = "Supadrive Folder is ready at \(path)."
                    } else {
                        self.lastMessage = "Supadrive Folder updated."
                    }
                    SupadriveAppLog.append("Supadrive folder action succeeded output=\(self.lastMessage)")
                case .failure(let error):
                    self.refreshStatus()
                    self.lastMessage = SupadriveRuntime.userFacingMessage(
                        for: error,
                        mountPath: self.status.mountPath.isEmpty ? self.config.mountPath : self.status.mountPath
                    )
                    SupadriveAppLog.append("Supadrive folder action failed error=\(self.lastMessage)")
                }
                self.rebuildMenu()
            }
        }
    }

    private static let statusRefreshFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateStyle = .none
        formatter.timeStyle = .medium
        return formatter
    }()
}
