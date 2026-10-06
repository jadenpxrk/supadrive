import AppKit

@MainActor
extension SupadriveAppController {
    func requestAddFilesToSupadriveFolder() {
        refreshStatus(silent: true)
        let path = status.mountPath.isEmpty ? config.mountPath : status.mountPath
        guard status.supadriveVolumeMounted else {
            lastMessage = "Supadrive Folder is still preparing. Open Supadrive Home and try again when the Supadrive Folder is ready."
            showAccount()
            rebuildMenu()
            return
        }

        let panel = NSOpenPanel()
        panel.title = "Add Files to Supadrive"
        panel.prompt = "Add"
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        guard panel.runModal() == .OK else {
            return
        }

        copyFilesToSupadriveFolder(panel.urls, mountPath: path, source: "picker")
    }

    func requestAddDroppedFilesToSupadriveFolder(_ urls: [URL]) {
        refreshStatus(silent: true)
        let path = status.mountPath.isEmpty ? config.mountPath : status.mountPath
        guard status.supadriveVolumeMounted else {
            lastMessage = "Supadrive Folder is still preparing. Open Supadrive Home and try again when the Supadrive Folder is ready."
            showAccount()
            rebuildMenu()
            return
        }
        copyFilesToSupadriveFolder(urls, mountPath: path, source: "drop")
    }

    private func copyFilesToSupadriveFolder(_ urls: [URL], mountPath: String, source: String) {
        let fileURLs = urls.filter { !$0.hasDirectoryPath }
        guard !fileURLs.isEmpty else {
            lastMessage = "Drop files to add them to Supadrive."
            rebuildMenu()
            return
        }
        let destinationRoot = URL(fileURLWithPath: mountPath, isDirectory: true)
        var added = 0
        var failures: [String] = []
        for sourceURL in fileURLs {
            let didAccess = sourceURL.startAccessingSecurityScopedResource()
            defer {
                if didAccess {
                    sourceURL.stopAccessingSecurityScopedResource()
                }
            }
            do {
                let destinationURL = try uniqueSupadriveDestinationURL(for: sourceURL, in: destinationRoot)
                try FileManager.default.copyItem(at: sourceURL, to: destinationURL)
                added += 1
                SupadriveAppLog.append("file added to Supadrive source=\(source) sourceName=\(sourceURL.lastPathComponent) destination=\(destinationURL.path)")
            } catch {
                failures.append("\(sourceURL.lastPathComponent): \(error.localizedDescription)")
                SupadriveAppLog.append("file add to Supadrive failed source=\(source) sourcePath=\(sourceURL.path) error=\(error.localizedDescription)")
            }
        }

        refreshStatus(silent: true)
        if failures.isEmpty {
            lastMessage = added == 1 ? "Added 1 file to Supadrive. Upload appears in Supadrive Home." : "Added \(added) files to Supadrive. Uploads appear in Supadrive Home."
        } else if added > 0 {
            lastMessage = "Added \(added) file\(added == 1 ? "" : "s") to Supadrive. \(failures.count) failed."
        } else {
            lastMessage = "Could not add files to Supadrive: \(failures.prefix(2).joined(separator: "; "))"
        }
        rebuildMenu()
        scheduleUploadProgressRefresh(reason: "files-added")
    }

    private func uniqueSupadriveDestinationURL(for sourceURL: URL, in destinationRoot: URL) throws -> URL {
        let fileManager = FileManager.default
        let originalName = sourceURL.deletingPathExtension().lastPathComponent
        let ext = sourceURL.pathExtension
        var candidate = destinationRoot.appendingPathComponent(sourceURL.lastPathComponent)
        var index = 2
        while fileManager.fileExists(atPath: candidate.path) {
            let suffix = " \(index)"
            let filename = ext.isEmpty ? "\(originalName)\(suffix)" : "\(originalName)\(suffix).\(ext)"
            candidate = destinationRoot.appendingPathComponent(filename)
            index += 1
        }
        return candidate
    }
}
