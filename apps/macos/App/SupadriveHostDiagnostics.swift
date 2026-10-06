import AppKit

struct SupadriveFSKitExtensionStatus {
    static let extensionPointID = "com.apple.fskit.fsmodule"
    static let bundleIdentifier = "com.jaehyeongpark.supadrive.filesystem"
    static let oldSupadriveFolderBundleIdentifiers = [
        "dev.supadrive.fskit.runtime" + "-probe-host.SupadriveFSKitRuntime" + "Probe",
        "dev.supadrive.fskit.runtime" + "-probe"
    ]

    var discovered = false
    var enabled: Bool?
    var pluginLine = ""
    var expectedPath = ""
    var electedPath = ""
    var electedMatchesBundled = false
    var staleRegistrationCount = 0
    var diagnostic = ""

    var enabledText: String {
        guard let enabled else { return "Unknown" }
        return enabled ? "Yes" : "No"
    }

    var ready: Bool {
        discovered && enabled == true
    }

    var userFacingSummary: String {
        if ready {
            return "Supadrive Folder access is enabled and ready."
        }
        if discovered, enabled == false {
            if !diagnostic.isEmpty && diagnostic != "Supadrive Folder access is visible but not enabled yet." {
                return "Supadrive is visible to macOS, but the installed package needs attention. \(diagnostic)"
            }
            return "Supadrive is visible to macOS. Let Supadrive connect the folder first; use the System Settings switch only if macOS asks for approval or rejects the folder."
        }
        return diagnostic
    }

    static func detect() -> SupadriveFSKitExtensionStatus {
        do {
            let output = try SupadriveCommand.run("/usr/bin/pluginkit", ["-m", "-v", "-p", extensionPointID])
            let expectedPath = Bundle.main.bundleURL
                .appendingPathComponent("Contents", isDirectory: true)
                .appendingPathComponent("Extensions", isDirectory: true)
                .appendingPathComponent("SupadriveFilesystem.appex", isDirectory: true)
                .standardizedFileURL.path
            let lines = output
                .split(separator: "\n")
                .map(String.init)
            let supadriveLines = lines.filter { $0.contains(bundleIdentifier) }
            let legacyLines = lines.filter { line in
                oldSupadriveFolderBundleIdentifiers.contains { line.contains($0) }
            }
            let staleLegacyCount = legacyLines
                .map(pluginKitPath(from:))
                .filter { !$0.isEmpty }
                .count
            guard !supadriveLines.isEmpty else {
                let diagnostic = staleLegacyCount > 0 ?
                    "macOS is still holding an older Supadrive Folder registration. Reopen Supadrive from /Applications so Supadrive can refresh folder access." :
                    "Supadrive was not found by macOS. Reinstall Supadrive, then open System Settings if prompted."
                return SupadriveFSKitExtensionStatus(
                    discovered: false,
                    enabled: false,
                    pluginLine: legacyLines.first?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "",
                    expectedPath: expectedPath,
                    staleRegistrationCount: staleLegacyCount,
                    diagnostic: diagnostic
                )
            }
            let matchingLine = supadriveLines.first { pluginKitPath(from: $0) == expectedPath }
            let electedLine = supadriveLines.first { $0.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("+") }
            let line = matchingLine ?? electedLine ?? supadriveLines[0]
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            let path = pluginKitPath(from: trimmed)
            let electedPath = electedLine.map(pluginKitPath(from:)) ?? ""
            let staleCount = supadriveLines
                .map(pluginKitPath(from:))
                .filter { !$0.isEmpty && $0 != expectedPath }
                .count + staleLegacyCount
            let packageIntegrity = SupadrivePackageIntegrityStatus.snapshot(appURL: Bundle.main.bundleURL)
            let registered = trimmed.hasPrefix("+")
            let approved = enabledModulesContains(bundleIdentifier)
            let enabled = registered && approved
            let matchesBundled = registered && path == expectedPath
            return SupadriveFSKitExtensionStatus(
                discovered: true,
                enabled: enabled,
                pluginLine: trimmed,
                expectedPath: expectedPath,
                electedPath: electedPath,
                electedMatchesBundled: matchesBundled,
                staleRegistrationCount: staleCount,
                diagnostic: enabled ?
                    (matchesBundled ? "macOS reports Supadrive." : "macOS is using an older Supadrive Folder component. Refresh Supadrive Folder setup.") :
                    (registered && matchesBundled && !approved ? "Supadrive is registered, but macOS has not approved Supadrive Folder access yet. Enable Supadrive under File System Extensions." :
                    (packageIntegrity.ready ? "Supadrive Folder access is visible but not enabled yet." : packageIntegrity.summary)
                    )
            )
        } catch {
            return SupadriveFSKitExtensionStatus(discovered: false, enabled: nil, pluginLine: "", diagnostic: "Supadrive Folder access status unavailable: \(error.localizedDescription)")
        }
    }

    private static func enabledModulesContains(_ bundleIdentifier: String) -> Bool {
        let url = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library", isDirectory: true)
            .appendingPathComponent("Group Containers", isDirectory: true)
            .appendingPathComponent("group.com.apple.fskit.settings", isDirectory: true)
            .appendingPathComponent("enabledModules.plist")
        guard let data = try? Data(contentsOf: url),
              let value = try? PropertyListSerialization.propertyList(from: data, options: [], format: nil),
              let modules = value as? [String] else {
            return false
        }
        return modules.contains(bundleIdentifier)
    }

    private static func pluginKitPath(from line: String) -> String {
        let fields = line.split(whereSeparator: { $0 == " " || $0 == "\t" }).map(String.init)
        guard let last = fields.last, last.hasPrefix("/") else {
            return ""
        }
        return URL(fileURLWithPath: last).standardizedFileURL.path
    }

    static func ensureRegisteredAndEnabled(resetFirst: Bool = false) throws {
        let appexURL = try bundledExtensionURL()
        if resetFirst {
            SupadriveAppLog.append("waiting for user FSKit/PluginKit agents before registration retry")
            waitForUserAgentsToSettle()
            Thread.sleep(forTimeInterval: 2)
        }
        try registerAndEnable(appexURL: appexURL)
        var status = detect()
        if !(status.discovered && status.enabled == true) {
            SupadriveAppLog.append("fskit PluginKit state unavailable; waiting and retrying diagnostic=\(status.diagnostic)")
            waitForUserAgentsToSettle()
            Thread.sleep(forTimeInterval: 2)
            try registerAndEnable(appexURL: appexURL)
            status = detect()
        }
        guard status.discovered, status.enabled == true else {
            throw SupadriveRuntime.RuntimeError(output: "Supadrive Folder permission did not stay enabled: \(status.diagnostic) \(status.pluginLine)")
        }
        SupadriveAppLog.append("fskit extension registered and enabled via PluginKit line=\(status.pluginLine)")
    }

    static func registerBundledExtension() throws {
        let appexURL = try bundledExtensionURL()
        removeStaleRegistrations(expectedPath: appexURL.standardizedFileURL.path)
        _ = try SupadriveCommand.run("/usr/bin/pluginkit", ["-a", appexURL.path], timeout: 8)
    }

    private static func removeStaleRegistrations(expectedPath: String) {
        guard let output = try? SupadriveCommand.run("/usr/bin/pluginkit", ["-m", "-v", "-p", extensionPointID], timeout: 8) else {
            return
        }
        let allBundleIDs = [bundleIdentifier] + oldSupadriveFolderBundleIdentifiers
        let lines = output
            .split(separator: "\n")
            .map(String.init)
        for line in lines {
            guard allBundleIDs.contains(where: { line.contains($0) }) else { continue }
            let path = pluginKitPath(from: line)
            guard !path.isEmpty, path != expectedPath else { continue }
            do {
                _ = try SupadriveCommand.run("/usr/bin/pluginkit", ["-r", path], timeout: 8)
                SupadriveAppLog.append("removed stale Supadrive Folder registration path=\(path)")
            } catch {
                SupadriveAppLog.append("could not remove stale Supadrive Folder registration path=\(path) error=\(error.localizedDescription)")
            }
        }
    }

    private static func bundledExtensionURL() throws -> URL {
        let appexURL = Bundle.main.bundleURL
            .appendingPathComponent("Contents", isDirectory: true)
            .appendingPathComponent("Extensions", isDirectory: true)
            .appendingPathComponent("SupadriveFilesystem.appex", isDirectory: true)
        guard FileManager.default.fileExists(atPath: appexURL.path) else {
            throw SupadriveRuntime.RuntimeError(output: "Supadrive Folder permission component is missing at \(appexURL.path)")
        }
        return appexURL
    }

    private static func registerAndEnable(appexURL: URL) throws {
        removeStaleRegistrations(expectedPath: appexURL.standardizedFileURL.path)
        _ = try SupadriveCommand.run("/usr/bin/pluginkit", ["-a", appexURL.path], timeout: 8)
        _ = try SupadriveCommand.run(
            "/usr/bin/pluginkit",
            ["-e", "use", "-i", bundleIdentifier, "-p", extensionPointID],
            timeout: 8
        )
    }

    private static func waitForUserAgentsToSettle() {
        SupadriveAppLog.append("waiting for user FSKit/PluginKit agents to settle")
    }
}
