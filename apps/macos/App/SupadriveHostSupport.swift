import AppKit
import ServiceManagement

enum SupadriveCommand {
    static func run(_ executable: String, _ arguments: [String], timeout: TimeInterval = 3, environment: [String: String]? = nil) throws -> String {
        try runProcess(executable, arguments, timeout: timeout, environment: environment, combinedOutputOnSuccess: false)
    }

    static func runCombined(_ executable: String, _ arguments: [String], timeout: TimeInterval = 3, environment: [String: String]? = nil) throws -> String {
        try runProcess(executable, arguments, timeout: timeout, environment: environment, combinedOutputOnSuccess: true)
    }

    private static func runProcess(_ executable: String, _ arguments: [String], timeout: TimeInterval, environment: [String: String]?, combinedOutputOnSuccess: Bool) throws -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = arguments
        if let environment {
            process.environment = environment
        }
        let stdout = Pipe()
        let stderr = Pipe()
        process.standardOutput = stdout
        process.standardError = stderr
        let group = DispatchGroup()
        group.enter()
        process.terminationHandler = { _ in
            group.leave()
        }
        try process.run()
        if group.wait(timeout: .now() + timeout) == .timedOut {
            process.terminate()
            throw SupadriveRuntime.RuntimeError(output: "\(executable) timed out")
        }
        let out = String(data: stdout.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        let err = String(data: stderr.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        guard process.terminationStatus == 0 else {
            throw SupadriveRuntime.RuntimeError(output: [out, err].filter { !$0.isEmpty }.joined(separator: "\n"))
        }
        if combinedOutputOnSuccess {
            return [out, err].filter { !$0.isEmpty }.joined(separator: "\n")
        }
        return out
    }
}

enum SupadriveLoginItem {
    static let label = "dev.supadrive.login"

    static var launchAgentURL: URL {
        URL(fileURLWithPath: NSHomeDirectory())
            .appendingPathComponent("Library/LaunchAgents", isDirectory: true)
            .appendingPathComponent("\(label).plist")
    }

    static func setEnabled(_ enabled: Bool, appURL: URL) throws {
        if #available(macOS 13.0, *), appURL.pathExtension == "app" {
            do {
                if enabled {
                    if SMAppService.mainApp.status != .enabled {
                        try SMAppService.mainApp.register()
                    }
                    try? removeLaunchAgent()
                } else {
                    if SMAppService.mainApp.status == .enabled || SMAppService.mainApp.status == .requiresApproval {
                        try SMAppService.mainApp.unregister()
                    }
                    try removeLaunchAgent()
                }
                return
            } catch {
                SupadriveAppLog.append("macOS login item update failed; falling back to LaunchAgent error=\(error.localizedDescription)")
            }
        }
        if enabled {
            try writeLaunchAgent(appURL: appURL)
        } else {
            try removeLaunchAgent()
        }
    }

    static func isEnabled(for appURL: URL) -> Bool {
        if #available(macOS 13.0, *), SMAppService.mainApp.status == .enabled {
            return true
        }
        guard let data = try? Data(contentsOf: launchAgentURL),
              let plist = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
              let arguments = plist["ProgramArguments"] as? [String] else {
            return false
        }
        return arguments.contains(appURL.path)
    }

    static func statusText(config: SupadriveAppConfig, appURL: URL) -> String {
        if !config.openAtLoginValue {
            return "Off"
        }
        if #available(macOS 13.0, *) {
            switch SMAppService.mainApp.status {
            case .enabled:
                return "On"
            case .requiresApproval:
                return "Needs approval in Login Items"
            case .notRegistered:
                break
            case .notFound:
                break
            @unknown default:
                break
            }
        }
        return isEnabled(for: appURL) ? "On" : "Needs Save"
    }

    private static func writeLaunchAgent(appURL: URL) throws {
        try FileManager.default.createDirectory(at: launchAgentURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: SupadriveAppConfig.defaultSupportURL, withIntermediateDirectories: true)
        let plist: [String: Any] = [
            "Label": label,
            "ProgramArguments": ["/usr/bin/open", appURL.path],
            "RunAtLoad": true,
            "ProcessType": "Interactive",
            "StandardOutPath": SupadriveAppConfig.defaultSupportURL.appendingPathComponent("LoginItem.log").path,
            "StandardErrorPath": SupadriveAppConfig.defaultSupportURL.appendingPathComponent("LoginItem.log").path
        ]
        let data = try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
        try data.write(to: launchAgentURL, options: [.atomic])
    }

    private static func removeLaunchAgent() throws {
        if FileManager.default.fileExists(atPath: launchAgentURL.path) {
            try FileManager.default.removeItem(at: launchAgentURL)
        }
    }
}

enum SupadriveOpenFileDiagnostics {
    static func summary(mountPath: String?) -> String {
        guard let mountPath,
              !mountPath.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return "Close apps using Supadrive files."
        }
        let output: String
        do {
            output = try SupadriveCommand.runCombined("/usr/sbin/lsof", ["+D", mountPath], timeout: 4)
        } catch {
            output = error.localizedDescription
        }
        let processes = processSummaries(from: output)
        if processes.isEmpty {
            if output.localizedCaseInsensitiveContains("timed out") {
                return "Supadrive could not list open files quickly."
            }
            return "No open Supadrive files were listed, but macOS still reports the folder as busy."
        }
        return "Likely open: \(processes.prefix(4).joined(separator: ", "))."
    }

    private static func processSummaries(from output: String) -> [String] {
        var seen = Set<String>()
        var summaries: [String] = []
        for line in output.split(separator: "\n").map(String.init) {
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty,
                  !trimmed.hasPrefix("COMMAND") else {
                continue
            }
            let fields = trimmed.split(whereSeparator: \.isWhitespace).map(String.init)
            guard fields.count >= 2,
                  Int(fields[1]) != nil else {
                continue
            }
            let summary = "\(fields[0]) (\(fields[1]))"
            if seen.insert(summary).inserted {
                summaries.append(summary)
            }
        }
        return summaries
    }
}

enum SupadriveRuntime {
    static func run(config: SupadriveAppConfig, command: String) throws -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: config.runtimeBinaryPath)
        process.arguments = arguments(config: config, command: command)
        if let environment = config.runtimeEnvironment() {
            process.environment = environment
        }

        let stdout = Pipe()
        let stderr = Pipe()
        process.standardOutput = stdout
        process.standardError = stderr
        try process.run()
        process.waitUntilExit()

        let out = String(data: stdout.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        let err = String(data: stderr.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        guard process.terminationStatus == 0 else {
            throw RuntimeError(output: [out, err].filter { !$0.isEmpty }.joined(separator: "\n"))
        }
        return out
    }

    static func startWithLaunchAgent(config: SupadriveAppConfig, appURL: URL) throws {
        if let status = try? run(config: config, command: "status"),
           SupadriveRuntimeStatus(output: status).mounted {
            SupadriveAppLog.append("Supadrive folder already mounted before deferred start")
            return
        }

        var saved = config
        saved.launchAction = nil
        saved.openSpotlightOnLaunch = false
        saved.openSetupOnLaunch = false
        saved.openFirstSpotlightResultOnLaunch = false
        saved.validateConfigOnLaunch = false
        try? saved.save()

        let supportURL = SupadriveAppConfig.defaultSupportURL
        try FileManager.default.createDirectory(at: supportURL, withIntermediateDirectories: true)
        let logURL = supportURL.appendingPathComponent("SupadriveFolderStart.log")
        let label = deferredStartLabel(config: config)
        let plistURL = supportURL.appendingPathComponent("\(label).plist")

        let runtimeCommand = ([config.runtimeBinaryPath] + arguments(config: config, command: "start"))
            .map(shellQuote)
            .joined(separator: " ")
        let statusCommand = ([config.runtimeBinaryPath] + arguments(config: config, command: "status"))
            .map(shellQuote)
            .joined(separator: " ")
        let command = """
        sleep 4
        \(runtimeCommand) >> \(shellQuote(logURL.path)) 2>&1
        status=$?
        /usr/bin/open -a \(shellQuote(appURL.path)) >> \(shellQuote(logURL.path)) 2>&1
        if [ "$status" -eq 0 ]; then
          echo "holding Supadrive filesystem launch context" >> \(shellQuote(logURL.path)) 2>&1
          while \(statusCommand) 2>/dev/null | /usr/bin/grep -F 'mounted=true' >/dev/null 2>&1; do
            sleep 5
          done
          echo "Supadrive filesystem launch context released" >> \(shellQuote(logURL.path)) 2>&1
        fi
        exit $status
        """

        let plist: [String: Any] = [
            "Label": label,
            "ProgramArguments": ["/bin/sh", "-c", command],
            "RunAtLoad": true,
            "LimitLoadToSessionType": "Aqua",
            "ProcessType": "Interactive",
            "AbandonProcessGroup": true,
            "StandardOutPath": logURL.path,
            "StandardErrorPath": logURL.path
        ]
        let data = try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
        try data.write(to: plistURL, options: [.atomic])

        _ = try SupadriveCommand.run(
            "/bin/launchctl",
            ["bootstrap", "gui/\(getuid())", plistURL.path],
            timeout: 8
        )
        SupadriveAppLog.append("Supadrive folder start launch agent scheduled label=\(label) plist=\(plistURL.path) log=\(logURL.path) binary=\(config.runtimeBinaryPath)")
    }

    private static func deferredStartLabel(config: SupadriveAppConfig) -> String {
        let safeDevice = config.deviceID.unicodeScalars.map { scalar -> String in
            CharacterSet.alphanumerics.contains(scalar) ? String(scalar) : "-"
        }.joined()
        let timestamp = Int(Date().timeIntervalSince1970)
        return "dev.supadrive.folder.deferred.\(safeDevice).\(timestamp)"
    }

    private static func shellQuote(_ value: String) -> String {
        if value.isEmpty {
            return "''"
        }
        var quoted = "'"
        for character in value {
            if character == "'" {
                quoted += "'\\''"
            } else {
                quoted.append(character)
            }
        }
        quoted += "'"
        return quoted
    }

    private static func arguments(config: SupadriveAppConfig, command: String) -> [String] {
        if command == "status" || command == "stop" {
            return [command]
        }
        var args = [
            command,
            "--device-id", config.deviceID,
            "--workspace", config.volumeDisplayName,
            "--mount", config.productMountPath,
            "--bucket", config.bucket,
            "--region", config.region,
            "--control-key", config.controlKey,
            "--priority-key", config.priorityKey,
            "--write-object-prefix", config.objectPrefixValue
        ]
        if config.shouldUseLocalProfile {
            args += ["--profile", config.profileValue]
        }
        if !config.endpointURLValue.isEmpty {
            args += ["--endpoint-url", config.endpointURLValue]
        }
        if config.shouldUseStorageGrants {
            args += [
                "--api-base-url", config.accountServiceURLValue,
                "--team-id", config.tenantIDValue,
                "--workspace-id", config.workspaceIDValue,
                "--file-space-id", config.fileSpaceIDValue
            ]
        }
        return args
    }

    struct RuntimeError: LocalizedError {
        let output: String
        var errorDescription: String? { output.isEmpty ? "Supadrive command failed" : output }
    }

    static func isFilesystemPermissionError(_ error: Error) -> Bool {
        let text = error.localizedDescription.lowercased()
        return text.contains("module com.jaehyeongpark.supadrive.filesystem is disabled") ||
            text.contains("file system named supadrive not found") ||
            text.contains("unable to invoke task") ||
            text.contains("fskit extension election did not point") ||
            text.contains("enable fskit extension")
    }

    static func userFacingMessage(for error: Error, mountPath: String? = nil) -> String {
        let text = error.localizedDescription
        let lowerText = text.lowercased()
        if text.contains("Resource busy") {
            let holders = SupadriveOpenFileDiagnostics.summary(mountPath: mountPath)
            return "Supadrive could not disconnect because a file is open in another app. \(holders) Close those apps, then try again."
        }
        if text.contains("--bucket and --region are required") {
            return "Supadrive needs storage details before Supadrive Folder can connect. Open Settings and finish Storage."
        }
        if text.localizedCaseInsensitiveContains("failed to get shared config profile") ||
            text.localizedCaseInsensitiveContains("shared config profile") {
            return "That account access is not available on this Mac. In Settings, choose Account Access in Keychain and paste access for this Mac, or create that access source first."
        }
        if text.contains("namespace did not populate") {
            return "File updates could not load Supadrive team details. Refresh the file list, then let Supadrive finish folder setup again."
        }
        if lowerText.contains("retrieving team id") ||
            lowerText.contains("team identifier") ||
            lowerText.contains("application-identifier") {
            return "macOS rejected this Supadrive package because a required Supadrive Folder access component is missing signing entitlements. Use Help & Support to check Supadrive and export a support report, then install a fixed Supadrive package; refreshing Supadrive Folder setup will not repair a bad package."
        }
        if lowerText.contains("no eligible provisioning profiles") {
            return "macOS rejected this Supadrive package because this Mac is not included in its provisioning profile. Install the normal signed Supadrive package, or rebuild this test package with this Mac registered."
        }
        if text.contains("File system named supadrive not found") ||
            lowerText.contains("module com.jaehyeongpark.supadrive.filesystem is disabled") ||
            text.contains("Unable to invoke task") ||
            text.contains("FSKit extension election did not point") ||
            text.contains("enable FSKit extension") {
            return "Supadrive Folder permission is off in macOS. Enable Supadrive under System Settings → General → Login Items & Extensions → File System Extensions, then connect Supadrive Folder again."
        }
        if text.contains("create mount path /Volumes/") && text.localizedCaseInsensitiveContains("permission denied") {
            return "Supadrive needs administrator approval to prepare Supadrive Folder. Open Supadrive Home and choose Prepare Supadrive Folder."
        }
        return text
    }
}

enum SupadriveAppLog {
    static var logURL: URL {
        URL(fileURLWithPath: NSHomeDirectory())
            .appendingPathComponent("Library/Application Support/Supadrive/MenuApp.log")
    }

    static func append(_ message: String) {
        do {
            try FileManager.default.createDirectory(at: logURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            let line = "\(ISO8601DateFormatter().string(from: Date())) \(message)\n"
            if FileManager.default.fileExists(atPath: logURL.path),
               let handle = try? FileHandle(forWritingTo: logURL) {
                try handle.seekToEnd()
                if let data = line.data(using: .utf8) {
                    try handle.write(contentsOf: data)
                }
                try handle.close()
            } else {
                try line.write(to: logURL, atomically: true, encoding: .utf8)
            }
        } catch {
            NSLog("Supadrive menu app log failed: \(String(describing: error))")
        }
    }
}

enum SupadriveDiagnosticsReport {
    static func make(
        config: SupadriveAppConfig,
        runtimeStatus: SupadriveRuntimeStatus,
        fskitStatus: SupadriveFSKitExtensionStatus,
        preflightStatus: SupadrivePreflightStatus,
        processDiagnostics: SupadriveProcessDiagnostics
    ) -> String {
        var lines: [String] = []
        let bundle = Bundle.main
        let appVersion = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "-"
        let build = bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "-"

        lines.append("Supadrive Diagnostics")
        lines.append("generatedAt=\(ISO8601DateFormatter().string(from: Date()))")
        lines.append("macOS=\(ProcessInfo.processInfo.operatingSystemVersionString)")
        lines.append("appVersion=\(appVersion)")
        lines.append("appBuild=\(build)")
        lines.append("bundleID=\(bundle.bundleIdentifier ?? "-")")
        lines.append("")

        let supportSnapshot = SupadriveSupportSnapshot.snapshot(
            config: config,
            runtimeStatus: runtimeStatus,
            fskitStatus: fskitStatus
        )
        let releaseReadiness = SupadriveReleaseReadinessStatus.snapshot()

        lines.append("[Account]")
        lines.append("accountEmail=\(config.accountEmailValue.isEmpty ? "-" : config.accountEmailValue)")
        lines.append("plan=\(config.planNameValue)")
        lines.append("quota=\(config.quotaText)")
        lines.append("tenantID=\(config.tenantIDValue)")
        lines.append("workspaceID=\(config.workspaceIDValue)")
        lines.append("workspace=\(config.workspace)")
        lines.append("deviceID=\(config.deviceID)")
        lines.append("")

        lines.append("[Storage]")
        lines.append("mode=\(config.selectedStorageMode.title)")
        lines.append("provider=\(config.selectedStorageProvider.title)")
        lines.append("bucket=\(config.bucket.isEmpty ? "-" : config.bucket)")
        lines.append("region=\(config.region.isEmpty ? "-" : config.region)")
        lines.append("endpointURL=\(config.endpointURLValue.isEmpty ? "-" : config.endpointURLValue)")
        lines.append("prefix=\(config.prefixValue.isEmpty ? "-" : config.prefixValue)")
        lines.append("controlKey=\(config.controlKey)")
        lines.append("priorityKey=\(config.priorityKey)")
        lines.append("credentialMode=\(config.selectedCredentialMode.title)")
        lines.append("credentialSource=\(config.credentialSource)")
        lines.append("keychainCredentialsPresent=\(SupadriveCredentialStore.hasAccessKeyPair(deviceID: config.deviceID) ? "yes" : "no")")
        lines.append("portableSetupExportable=\(config.canExportPortableSetup ? "yes" : "no")")
        lines.append("lastValidationAt=\(config.lastValidationAtValue.isEmpty ? "-" : config.lastValidationAtValue)")
        lines.append("lastValidationSummary=\(config.lastValidationSummaryValue.isEmpty ? "-" : config.lastValidationSummaryValue)")
        lines.append("lastValidationCurrent=\(config.hasCurrentStorageValidation ? "yes" : "no")")
        lines.append("secretValuesIncluded=no")
        lines.append("")

        lines.append("[Supadrive Folder]")
        lines.append("mounted=\(runtimeStatus.mounted ? "yes" : "no")")
        lines.append("supadriveMounted=\(runtimeStatus.supadriveVolumeMounted ? "yes" : "no")")
        lines.append("mountedFilesystemMismatch=\(runtimeStatus.mountedFilesystemMismatch ? "yes" : "no")")
        lines.append("mountFilesystemType=\(runtimeStatus.volumeFileSystemType.isEmpty ? "-" : runtimeStatus.volumeFileSystemType)")
        lines.append("syncAlive=\(runtimeStatus.syncWatcherAlive ? "yes" : "no")")
        lines.append("mountPath=\(runtimeStatus.mountPath.isEmpty ? config.mountPath : runtimeStatus.mountPath)")
        lines.append("mountSpace=\(runtimeStatus.displayVolumeSpace)")
        lines.append(contentsOf: supportSnapshot.mountFolderLines)
        lines.append("supadriveFolderComponent=\(config.engineDisplayPath)")
        lines.append("supadriveFolderComponentPath=\(config.runtimeBinaryPath)")
        lines.append("syncPID=\(runtimeStatus.syncWatcherPID.isEmpty ? "-" : runtimeStatus.syncWatcherPID)")
        lines.append("namespacePath=\(runtimeStatus.namespacePath.isEmpty ? config.namespacePath : runtimeStatus.namespacePath)")
        lines.append("namespaceFileCount=\(runtimeStatus.namespaceFileCount)")
        lines.append("cacheRoot=\(runtimeStatus.cacheRoot)")
        lines.append("cacheSize=\(ByteCountFormatter.string(fromByteCount: runtimeStatus.cacheSizeBytes, countStyle: .file))")
        lines.append("priorityRequestsDir=\(runtimeStatus.priorityRequestsDir)")
        lines.append("logRoot=\(runtimeStatus.logRoot)")
        lines.append("lastSync=\(runtimeStatus.lastSync.isEmpty ? "-" : runtimeStatus.lastSync)")
        lines.append("")

        lines.append("[Supadrive Folder Permission]")
        lines.append("discovered=\(fskitStatus.discovered ? "yes" : "no")")
        lines.append("enabled=\(fskitStatus.enabledText)")
        lines.append("pluginLine=\(fskitStatus.pluginLine.isEmpty ? "-" : fskitStatus.pluginLine)")
        lines.append("diagnostic=\(fskitStatus.diagnostic)")
        lines.append("")

        lines.append("[App Package]")
        for line in supportSnapshot.packageLines {
            lines.append(line)
        }
        lines.append("")

        lines.append("[Installed Supadrive Package]")
        for line in releaseReadiness.diagnosticsLines {
            lines.append(line)
        }
        lines.append("")

        lines.append("[Mac Readiness]")
        lines.append("ready=\(preflightStatus.ready ? "yes" : "no")")
        lines.append("summary=\(preflightStatus.summary)")
        for row in preflightStatus.rows {
            lines.append("\(row.title)=\(row.passed ? "ok" : "needs-attention") - \(row.value)")
        }
        lines.append("")

        lines.append("[Processes]")
        lines.append("staleWatcherPIDs=\(processDiagnostics.staleWatcherPIDs.isEmpty ? "none" : processDiagnostics.staleWatcherPIDs.joined(separator: ","))")
        lines.append("filesystemProcessCount=\(processDiagnostics.fskitProcessLines.count)")
        lines.append("extensionProcessCount=\(processDiagnostics.extensionProcessLines.count)")
        lines.append("diagnostic=\(processDiagnostics.diagnostic)")
        lines.append("")

        lines.append("[PluginKit]")
        if supportSnapshot.pluginKitLines.isEmpty {
            lines.append("supadriveRegistrations=none")
        } else {
            lines.append("supadriveRegistrations=\(supportSnapshot.pluginKitLines.count)")
            for line in supportSnapshot.pluginKitLines {
                lines.append("registration=\(line)")
            }
        }
        lines.append("")

        lines.append("[Recent Logs]")
        for line in supportSnapshot.recentLogLines {
            lines.append(line)
        }
        lines.append("")

        lines.append("[Support Files]")
        lines.append("config=\(SupadriveAppConfig.defaultConfigURL.path)")
        lines.append("menuLog=\(SupadriveAppLog.logURL.path)")
        lines.append("diagnosticsDir=\(diagnosticsDirectory.path)")

        return lines.joined(separator: "\n") + "\n"
    }

    static func write(_ report: String) throws -> URL {
        try FileManager.default.createDirectory(at: diagnosticsDirectory, withIntermediateDirectories: true)
        let stamp = ISO8601DateFormatter()
            .string(from: Date())
            .replacingOccurrences(of: ":", with: "-")
        let url = diagnosticsDirectory.appendingPathComponent("Supadrive-Diagnostics-\(stamp).txt")
        try report.write(to: url, atomically: true, encoding: .utf8)
        return url
    }

    private static var diagnosticsDirectory: URL {
        SupadriveAppConfig.defaultSupportURL.appendingPathComponent("Diagnostics", isDirectory: true)
    }
}

