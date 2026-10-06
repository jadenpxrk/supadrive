import AppKit

struct SupadriveProcessDiagnostics {
    var staleWatcherPIDs: [String] = []
    var fskitProcessLines: [String] = []
    var extensionProcessLines: [String] = []
    var diagnostic = ""

    var hasStaleRuntimeProcess: Bool {
        !staleWatcherPIDs.isEmpty
    }

    static func snapshot(expectedWatcherPID: String) -> SupadriveProcessDiagnostics {
        do {
            let output = try SupadriveCommand.run("/bin/ps", ["-axo", "pid,args"])
            let lines = output.split(separator: "\n").map(String.init)
            let expected = expectedWatcherPID.trimmingCharacters(in: .whitespacesAndNewlines)
            var staleWatchers: [String] = []
            var fskitLines: [String] = []
            var extensionLines: [String] = []
            for line in lines {
                let trimmed = line.trimmingCharacters(in: .whitespaces)
                guard !trimmed.isEmpty else { continue }
                let pid = trimmed.split(separator: " ").first.map(String.init) ?? ""
                if trimmed.contains("supadrive-sync"), pid != expected {
                    staleWatchers.append(pid)
                }
                if trimmed.contains("fskit_agent") || trimmed.contains("SupadriveFolder") {
                    fskitLines.append(trimmed)
                }
                if trimmed.contains("SupadriveFilesystem") || trimmed.contains("ExtensionKit") {
                    extensionLines.append(trimmed)
                }
            }
            return SupadriveProcessDiagnostics(
                staleWatcherPIDs: staleWatchers,
                fskitProcessLines: fskitLines,
                extensionProcessLines: extensionLines,
                diagnostic: "Process scan completed."
            )
        } catch {
            return SupadriveProcessDiagnostics(diagnostic: "Process scan unavailable: \(error.localizedDescription)")
        }
    }
}

struct SupadriveMountpointRepair {
    static func prepareProductMountpoint(displayName: String = "Supadrive") throws {
        let mountPath = SupadriveAppConfig.mountURL(forDisplayName: displayName).path
        let currentUser = NSUserName().trimmingCharacters(in: .whitespacesAndNewlines)
        guard !currentUser.isEmpty, currentUser != "root" else {
            throw SupadriveRuntime.RuntimeError(output: "Supadrive cannot determine the current Mac user for /Volumes ownership.")
        }

        let owner = "\(currentUser):staff"
        let shell = """
        mount_path="$1"
        owner="$2"
        /usr/sbin/diskutil unmount force "$mount_path" >/dev/null 2>&1 || true
        /sbin/umount -f "$mount_path" >/dev/null 2>&1 || true
        if [ -L "$mount_path" ]; then
          /bin/rm -f "$mount_path"
        elif [ -e "$mount_path" ] && [ ! -d "$mount_path" ]; then
          echo "$mount_path exists and is not a folder"
          exit 73
        fi
        /bin/mkdir -p "$mount_path"
        /usr/sbin/chown "$owner" "$mount_path"
        /bin/chmod 0755 "$mount_path"
        """
        let appleScript = """
        on run argv
          set shellScript to item 1 of argv
          set mountPath to item 2 of argv
          set ownerSpec to item 3 of argv
          do shell script "/bin/sh -c " & quoted form of shellScript & " -- " & quoted form of mountPath & " " & quoted form of ownerSpec with administrator privileges
        end run
        """
        let clearShell = """
        mount_path="$1"
        /usr/sbin/diskutil unmount force "$mount_path" >/dev/null 2>&1 || true
        /sbin/umount -f "$mount_path" >/dev/null 2>&1 || true
        """
        _ = try? SupadriveCommand.run("/bin/sh", ["-c", clearShell, "supadrive-clear-mount", mountPath], timeout: 30)
        if SupadriveAppConfig.isUsableMountDirectory(SupadriveAppConfig.mountURL(forDisplayName: displayName)) {
            return
        }
        _ = try SupadriveCommand.run("/usr/bin/osascript", ["-e", appleScript, shell, mountPath, owner], timeout: 120)

        let status = SupadriveAppConfig.mountDirectoryStatus(SupadriveAppConfig.mountURL(forDisplayName: displayName))
        guard status.usable else {
            throw SupadriveRuntime.RuntimeError(output: status.message)
        }
    }
}

struct SupadrivePreflightRow {
    var title: String
    var value: String
    var passed: Bool
}

struct SupadrivePreflightStatus {
    static let minimumMajorVersion = 26
    static let minimumMinorVersion = 0
    static let minimumVersionLabel = "macOS Tahoe 26.0"

    var rows: [SupadrivePreflightRow]
    var summary: String

    var ready: Bool {
        rows.allSatisfy(\.passed)
    }

    static func snapshot(config: SupadriveAppConfig) -> SupadrivePreflightStatus {
        var rows: [SupadrivePreflightRow] = []
        let os = ProcessInfo.processInfo.operatingSystemVersion
        let osText = ProcessInfo.processInfo.operatingSystemVersionString
        let osSupported = supportsFSKit(os)
        rows.append(SupadrivePreflightRow(
            title: "macOS",
            value: osSupported ? "\(osText)" : "\(osText) - \(minimumVersionLabel)+ required",
            passed: osSupported
        ))

        let appURL = Bundle.main.bundleURL
        let appPath = appURL.path
        let installedInApplications = appPath == "/Applications/Supadrive.app" || appPath.hasPrefix("/Applications/")
        let installedInUserApplications = appPath == "\(NSHomeDirectory())/Applications/Supadrive.app" || appPath.hasPrefix("\(NSHomeDirectory())/Applications/")
        let installLocationValue: String
        if installedInApplications {
            installLocationValue = appPath
        } else if installedInUserApplications {
            installLocationValue = "Running from ~/Applications; the Supadrive installer uses /Applications"
        } else {
            installLocationValue = "Running from this app bundle; the Supadrive installer uses /Applications"
        }
        rows.append(SupadrivePreflightRow(
            title: "Install Location",
            value: installLocationValue,
            passed: appPath.hasSuffix("/Supadrive.app")
        ))

        let signature = signatureStatus(appPath: appPath)
        rows.append(SupadrivePreflightRow(
            title: "App Signature",
            value: signature.value,
            passed: signature.passed
        ))

        let runtimeExists = FileManager.default.isExecutableFile(atPath: config.runtimeBinaryPath)
        rows.append(SupadrivePreflightRow(
            title: "Supadrive Folder Readiness",
            value: runtimeExists ? config.engineDisplayPath : "Supadrive app is incomplete",
            passed: runtimeExists
        ))

        let ingestExists = FileManager.default.isExecutableFile(atPath: config.ingestHelperPathValue)
        rows.append(SupadrivePreflightRow(
            title: "File Updates",
            value: ingestExists ? config.metadataHelperDisplayPath : "Supadrive app is incomplete",
            passed: ingestExists
        ))

        let extensionURL = appURL
            .appendingPathComponent("Contents", isDirectory: true)
            .appendingPathComponent("Extensions", isDirectory: true)
            .appendingPathComponent("SupadriveFilesystem.appex", isDirectory: true)
        let extensionExists = FileManager.default.fileExists(atPath: extensionURL.path)
        rows.append(SupadrivePreflightRow(
            title: "Supadrive Permission",
            value: extensionExists ? "Bundled" : "Missing from app bundle",
            passed: extensionExists
        ))

        let packageIntegrity = SupadrivePackageIntegrityStatus.snapshot(appURL: appURL)
        rows.append(SupadrivePreflightRow(
            title: "Package Contents",
            value: packageIntegrity.summary,
            passed: packageIntegrity.ready
        ))

        let setupFiles = SupadriveSetupFileHandlingStatus.snapshot(appURL: appURL)
        rows.append(SupadrivePreflightRow(
            title: "Invite Files",
            value: setupFiles.summary,
            passed: setupFiles.ready
        ))

        let supportReady = ensureDirectoryWritable(SupadriveAppConfig.defaultSupportURL)
        rows.append(SupadrivePreflightRow(
            title: "Local App Data",
            value: supportReady ? "Application Support/Supadrive is writable" : "Cannot write Application Support/Supadrive",
            passed: supportReady
        ))

        let mount = mountPathStatus(config.mountPath)
        rows.append(SupadrivePreflightRow(
            title: "Supadrive Folder",
            value: mount.value,
            passed: mount.passed
        ))

        let failed = rows.filter { !$0.passed }.map(\.title)
        let summary = failed.isEmpty ? "This Mac is ready to finish Supadrive Folder setup." : "Needs attention: \(failed.joined(separator: ", "))."
        return SupadrivePreflightStatus(rows: rows, summary: summary)
    }

    private static func supportsFSKit(_ version: OperatingSystemVersion) -> Bool {
        if version.majorVersion > minimumMajorVersion {
            return true
        }
        if version.majorVersion < minimumMajorVersion {
            return false
        }
        return version.minorVersion >= minimumMinorVersion
    }

    private static func signatureStatus(appPath: String) -> (passed: Bool, value: String) {
        guard !appPath.isEmpty else {
            return (false, "App path unavailable")
        }
        if let output = try? SupadriveCommand.run("/usr/sbin/spctl", ["-a", "-vv", appPath], timeout: 8),
           output.localizedCaseInsensitiveContains("accepted") {
            if output.localizedCaseInsensitiveContains("notarized developer id") {
                return (true, "Signed and notarized")
            }
            return (true, "Accepted by macOS")
        }
        if (try? SupadriveCommand.run("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--verbose=2", appPath], timeout: 8)) != nil {
            return (true, "Code signature valid")
        }
        return (false, "macOS did not accept the app signature")
    }

    private static func ensureDirectoryWritable(_ url: URL) -> Bool {
        do {
            try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            let writeTestURL = url.appendingPathComponent(".supadrive-write-test")
            try "ok".write(to: writeTestURL, atomically: true, encoding: .utf8)
            try? FileManager.default.removeItem(at: writeTestURL)
            return true
        } catch {
            return false
        }
    }

    private static func mountPathStatus(_ path: String) -> (passed: Bool, value: String) {
        let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return (false, "Create a filespace so Supadrive can prepare /Volumes/<filespace>")
        }
        let volumesRoot = SupadriveAppConfig.volumesRootURL.path
        guard trimmed.hasPrefix(volumesRoot + "/") || trimmed == volumesRoot else {
            return (false, "Supadrive mounts under /Volumes/<filespace-name>")
        }
        let status = SupadriveAppConfig.mountDirectoryStatus(URL(fileURLWithPath: trimmed, isDirectory: true))
        return (status.usable, status.usable ? "Prepared \(trimmed)" : status.message)
    }
}

struct SupadriveSetupFileHandlingStatus {
    var ready: Bool
    var summary: String

    static func snapshot(appURL: URL = Bundle.main.bundleURL) -> SupadriveSetupFileHandlingStatus {
        guard let info = infoDictionary(appURL: appURL) else {
            return SupadriveSetupFileHandlingStatus(ready: false, summary: "Cannot read Supadrive app invite-file information.")
        }

        let documentTypes = info["CFBundleDocumentTypes"] as? [[String: Any]] ?? []
        let exportedTypes = info["UTExportedTypeDeclarations"] as? [[String: Any]] ?? []
        let urlTypes = info["CFBundleURLTypes"] as? [[String: Any]] ?? []

        var failures: [String] = []
        if !documentTypes.contains(where: { documentType($0, handles: "dev.supadrive.setup") }) {
            failures.append(".supadrive-setup is not registered")
        }
        if !documentTypes.contains(where: { documentType($0, handles: "dev.supadrive.workspace") }) {
            failures.append(".supadrive-workspace is not registered")
        }
        if !exportedTypes.contains(where: { exportedType($0, identifier: "dev.supadrive.setup", extensionName: "supadrive-setup") }) {
            failures.append(".supadrive-setup type is missing")
        }
        if !exportedTypes.contains(where: { exportedType($0, identifier: "dev.supadrive.workspace", extensionName: "supadrive-workspace") }) {
            failures.append(".supadrive-workspace type is missing")
        }
        if !urlTypes.contains(where: { urlType($0, handles: "supadrive") }) {
            failures.append("supadrive:// invite links are not registered")
        }

        if failures.isEmpty {
            return SupadriveSetupFileHandlingStatus(ready: true, summary: ".supadrive-setup, .supadrive-workspace, and supadrive:// invite links open with Supadrive.")
        }
        return SupadriveSetupFileHandlingStatus(ready: false, summary: failures.joined(separator: "; "))
    }

    private static func infoDictionary(appURL: URL) -> [String: Any]? {
        if appURL == Bundle.main.bundleURL {
            return Bundle.main.infoDictionary
        }
        if let bundle = Bundle(url: appURL),
           let dictionary = bundle.infoDictionary {
            return dictionary
        }
        let infoURL = appURL
            .appendingPathComponent("Contents", isDirectory: true)
            .appendingPathComponent("Info.plist")
        return NSDictionary(contentsOf: infoURL) as? [String: Any]
    }

    private static func documentType(_ dictionary: [String: Any], handles identifier: String) -> Bool {
        let contentTypes = dictionary["LSItemContentTypes"] as? [String] ?? []
        return contentTypes.contains(identifier)
    }

    private static func exportedType(_ dictionary: [String: Any], identifier: String, extensionName: String) -> Bool {
        guard dictionary["UTTypeIdentifier"] as? String == identifier,
              let tags = dictionary["UTTypeTagSpecification"] as? [String: Any] else {
            return false
        }
        if let extensions = tags["public.filename-extension"] as? [String] {
            return extensions.contains(extensionName)
        }
        if let singleExtension = tags["public.filename-extension"] as? String {
            return singleExtension == extensionName
        }
        return false
    }

    private static func urlType(_ dictionary: [String: Any], handles scheme: String) -> Bool {
        let schemes = dictionary["CFBundleURLSchemes"] as? [String] ?? []
        return schemes.contains(where: { $0.caseInsensitiveCompare(scheme) == .orderedSame })
    }
}
