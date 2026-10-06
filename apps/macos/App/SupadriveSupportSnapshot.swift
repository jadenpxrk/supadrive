import Foundation

struct SupadriveSupportSnapshot {
    var packageLines: [String]
    var mountFolderLines: [String]
    var pluginKitLines: [String]
    var recentLogLines: [String]

    static func snapshot(
        config: SupadriveAppConfig,
        runtimeStatus: SupadriveRuntimeStatus,
        fskitStatus: SupadriveFSKitExtensionStatus
    ) -> SupadriveSupportSnapshot {
        let appURL = Bundle.main.bundleURL
        let appPath = appURL.path
        let appexURL = appURL
            .appendingPathComponent("Contents", isDirectory: true)
            .appendingPathComponent("Extensions", isDirectory: true)
            .appendingPathComponent("SupadriveFilesystem.appex", isDirectory: true)
        let helperAppURL = appURL
            .appendingPathComponent("Contents", isDirectory: true)
            .appendingPathComponent("Helpers", isDirectory: true)
            .appendingPathComponent("SupadriveFilesystemHelper.app", isDirectory: true)
        let supadriveFolderComponentPath = config.runtimeBinaryPath
        let metadataPath = config.ingestHelperPathValue

        var packageLines: [String] = []
        packageLines.append("appPath=\(appPath)")
        packageLines.append("appexPath=\(appexURL.path)")
        packageLines.append("supadriveFolderComponentAppPath=\(helperAppURL.path)")
        packageLines.append("supadriveFolderComponentPath=\(supadriveFolderComponentPath)")
        packageLines.append("workspaceUpdateComponentPath=\(metadataPath)")
        packageLines.append("appExists=\(FileManager.default.fileExists(atPath: appPath) ? "yes" : "no")")
        packageLines.append("appexExists=\(FileManager.default.fileExists(atPath: appexURL.path) ? "yes" : "no")")
        packageLines.append("supadriveFolderComponentAppExists=\(FileManager.default.fileExists(atPath: helperAppURL.path) ? "yes" : "no")")
        packageLines.append("supadriveFolderComponentExecutable=\(FileManager.default.isExecutableFile(atPath: supadriveFolderComponentPath) ? "yes" : "no")")
        packageLines.append("workspaceUpdateComponentExecutable=\(FileManager.default.isExecutableFile(atPath: metadataPath) ? "yes" : "no")")
        packageLines.append("appTranslocated=\(appPath.contains("/AppTranslocation/") ? "yes" : "no")")
        let setupFiles = SupadriveSetupFileHandlingStatus.snapshot(appURL: appURL)
        packageLines.append("setupFileHandling=\(setupFiles.ready ? "ready" : "needs-attention") - \(setupFiles.summary)")
        packageLines.append("spctl=\(singleLine(commandOutput("/usr/sbin/spctl", ["-a", "-vv", appPath], timeout: 8)))")
        packageLines.append("hostSignature=\(singleLine(commandOutput("/usr/bin/codesign", ["-dv", appPath], timeout: 8)))")
        packageLines.append(contentsOf: entitlementSummary(label: "hostEntitlements", path: appPath))
        packageLines.append(contentsOf: entitlementSummary(label: "appexEntitlements", path: appexURL.path))
        packageLines.append(contentsOf: entitlementSummary(label: "supadriveFolderComponentAppEntitlements", path: helperAppURL.path))
        packageLines.append(contentsOf: entitlementSummary(label: "supadriveFolderComponentEntitlements", path: supadriveFolderComponentPath))

        let mountFolderLines = mountFolderDiagnostics(configuredMountPath: runtimeStatus.mountPath.isEmpty ? config.mountPath : runtimeStatus.mountPath)
        let pluginKitLines = pluginKitRegistrations(bundleIdentifiers: [SupadriveFSKitExtensionStatus.bundleIdentifier])
        var logLines: [String] = []
        logLines.append("menuLog=\(SupadriveAppLog.logURL.path)")
        logLines.append(contentsOf: tailLines(label: "menuLogTail", url: SupadriveAppLog.logURL, maxLines: 12))
        logLines.append("supadriveFolderDeferredLog=\(SupadriveAppConfig.defaultSupportURL.appendingPathComponent("SupadriveFolderStart.log").path)")
        logLines.append(contentsOf: tailLines(
            label: "supadriveFolderDeferredTail",
            url: SupadriveAppConfig.defaultSupportURL.appendingPathComponent("SupadriveFolderStart.log"),
            maxLines: 12
        ))
        if !runtimeStatus.logRoot.isEmpty {
            logLines.append("supadriveFolderLogRoot=\(runtimeStatus.logRoot)")
            logLines.append(contentsOf: recentFileTail(label: "supadriveFolderLogTail", directoryPath: runtimeStatus.logRoot, maxLines: 12))
        }
        logLines.append(contentsOf: recentSystemLogLines(maxLines: 16))
        logLines.append("filesystemReady=\((fskitStatus.ready || runtimeStatus.supadriveVolumeMounted) ? "yes" : "no")")
        logLines.append("filesystemReadySource=\(runtimeStatus.supadriveVolumeMounted ? "mounted-supadrive-volume" : (fskitStatus.ready ? "extension-status" : "not-ready"))")
        logLines.append("filesystemDiagnostic=\(fskitStatus.diagnostic)")

        return SupadriveSupportSnapshot(
            packageLines: packageLines,
            mountFolderLines: mountFolderLines,
            pluginKitLines: pluginKitLines,
            recentLogLines: logLines
        )
    }

    private static func mountFolderDiagnostics(configuredMountPath: String) -> [String] {
        let mountPath = configuredMountPath.trimmingCharacters(in: .whitespacesAndNewlines)
        let productURL = mountPath.isEmpty ?
            SupadriveAppConfig.mountURL(forDisplayName: "Supadrive") :
            URL(fileURLWithPath: mountPath, isDirectory: true)
        let productStatus = SupadriveAppConfig.mountDirectoryStatus(productURL)
        var productIsDirectory: ObjCBool = false
        let productExists = FileManager.default.fileExists(atPath: productURL.path, isDirectory: &productIsDirectory)
        let productIsSymlink = (try? FileManager.default.destinationOfSymbolicLink(atPath: productURL.path)) != nil

        return [
            "configuredMountPath=\(mountPath.isEmpty ? "-" : mountPath)",
            "requiredMountPath=\(productURL.path)",
            "productMountPath=\(productURL.path)",
            "productMountExists=\(productExists ? "yes" : "no")",
            "productMountDirectory=\(productIsDirectory.boolValue ? "yes" : "no")",
            "productMountWritable=\(FileManager.default.isWritableFile(atPath: productURL.path) ? "yes" : "no")",
            "productMountSymlink=\(productIsSymlink ? "yes" : "no")",
            "productMountStatus=\(productStatus.usable ? "ready" : "not-ready") - \(productStatus.message)"
        ]
    }

    private static func entitlementSummary(label: String, path: String) -> [String] {
        let text = commandOutput("/usr/bin/codesign", ["-d", "--entitlements", "-", path], timeout: 8)
        return [
            "\(label).teamIdentifier=\(text.contains("com.apple.developer.team-identifier") ? "yes" : "no")",
            "\(label).applicationIdentifier=\(text.contains("com.apple.application-identifier") ? "yes" : "no")",
            "\(label).fskitModule=\(text.contains("com.apple.developer.fskit.fsmodule") ? "yes" : "no")",
            "\(label).sandbox=\(text.contains("com.apple.security.app-sandbox") ? "yes" : "no")"
        ]
    }

    private static func pluginKitRegistrations(bundleIdentifiers: [String]) -> [String] {
        let output = commandOutput("/usr/bin/pluginkit", ["-m", "-v", "-p", SupadriveFSKitExtensionStatus.extensionPointID], timeout: 8)
        return output
            .split(separator: "\n")
            .map(String.init)
            .filter { line in bundleIdentifiers.contains(where: { line.contains($0) }) }
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
    }

    private static func recentFileTail(label: String, directoryPath: String, maxLines: Int) -> [String] {
        let directory = URL(fileURLWithPath: directoryPath, isDirectory: true)
        guard let urls = try? FileManager.default.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: [.contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) else {
            return ["\(label)=unavailable"]
        }
        let recent = urls
            .filter { !$0.hasDirectoryPath }
            .sorted { lhs, rhs in
                let lhsDate = (try? lhs.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                let rhsDate = (try? rhs.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                return lhsDate > rhsDate
            }
            .first
        guard let recent else {
            return ["\(label)=none"]
        }
        var lines = ["\(label).file=\(recent.path)"]
        lines.append(contentsOf: tailLines(label: label, url: recent, maxLines: maxLines))
        return lines
    }

    private static func tailLines(label: String, url: URL, maxLines: Int) -> [String] {
        guard let text = try? String(contentsOf: url, encoding: .utf8), !text.isEmpty else {
            return ["\(label)=unavailable"]
        }
        return text
            .split(separator: "\n", omittingEmptySubsequences: false)
            .suffix(maxLines)
            .enumerated()
            .map { index, line in "\(label)[\(index)]=\(redact(String(line)))" }
    }

    private static func recentSystemLogLines(maxLines: Int) -> [String] {
        let predicate = #"process == "fskitd" OR process == "fskit_agent" OR process == "extensionkitservice" OR process == "taskgated" OR process == "taskgated-helper" OR eventMessage CONTAINS[c] "team ID""#
        let output = commandOutput(
            "/usr/bin/log",
            ["show", "--last", "10m", "--style", "compact", "--predicate", predicate],
            timeout: 8
        )
        let lowerOutput = output.lowercased()
        if lowerOutput.contains("operation not permitted") || lowerOutput.contains("not authorized") {
            return ["systemLogTail=unavailable - macOS denied access to recent system logs"]
        }
        let relevant = output
            .split(separator: "\n")
            .map(String.init)
            .filter { line in
                let lower = line.lowercased()
                guard !lower.contains("runningboardd") else {
                    return false
                }
                return lower.contains("supadrive") ||
                    lower.contains("fskit") ||
                    lower.contains("team id") ||
                    lower.contains("extensionkit") ||
                    lower.contains("taskgated")
            }
            .suffix(maxLines)
        guard !relevant.isEmpty else {
            return ["systemLogTail=none in last 10m"]
        }
        return relevant
            .enumerated()
            .map { index, line in
                let compactLine = line.count > 900 ? String(line.prefix(900)) + "..." : line
                return "systemLogTail[\(index)]=\(redact(compactLine))"
            }
    }

    private static func commandOutput(_ executable: String, _ arguments: [String], timeout: TimeInterval) -> String {
        do {
            return try SupadriveCommand.runCombined(executable, arguments, timeout: timeout)
        } catch {
            return error.localizedDescription
        }
    }

    private static func singleLine(_ text: String) -> String {
        let collapsed = text
            .split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: " | ")
        return redact(collapsed.isEmpty ? "-" : collapsed)
    }

    private static func redact(_ text: String) -> String {
        var redacted = text
        redacted = redacted.replacingOccurrences(
            of: #"SUPADRIVE-SETUP-1:[A-Za-z0-9_-]+"#,
            with: "SUPADRIVE-SETUP-1:<redacted>",
            options: .regularExpression
        )
        redacted = redacted.replacingOccurrences(
            of: #"supadrive://(?:setup|join)[^\s"']+"#,
            with: "supadrive://setup?<redacted>",
            options: .regularExpression
        )
        let sensitiveKeys = [
            "AWS_ACCESS_KEY_ID",
            "AWS_SECRET_ACCESS_KEY",
            "AWS_SESSION_TOKEN",
            "accessKeyID",
            "secretAccessKey",
            "sessionToken"
        ]
        for key in sensitiveKeys {
            redacted = redacted.replacingOccurrences(
                of: #"(?i)(\"?\#(key)\"?\s*[:=]\s*)\"?[^",\s}\]]+\"?"#,
                with: "$1<redacted>",
                options: .regularExpression
            )
        }
        return redacted
    }
}
