import AppKit

struct SupadrivePackageIntegrityStatus {
    var ready: Bool
    var summary: String

    static func snapshot(appURL: URL) -> SupadrivePackageIntegrityStatus {
        let appPath = appURL.path
        let appBundleID = Bundle(url: appURL)?.bundleIdentifier ?? "com.jaehyeongpark.supadrive"
        let appexPath = appURL
            .appendingPathComponent("Contents", isDirectory: true)
            .appendingPathComponent("Extensions", isDirectory: true)
            .appendingPathComponent("SupadriveFilesystem.appex", isDirectory: true)
            .path
        let appexBundleID = Bundle(url: URL(fileURLWithPath: appexPath, isDirectory: true))?.bundleIdentifier ?? "com.jaehyeongpark.supadrive.filesystem"
        let helperAppPath = appURL
            .appendingPathComponent("Contents", isDirectory: true)
            .appendingPathComponent("Helpers", isDirectory: true)
            .appendingPathComponent("SupadriveFilesystemHelper.app", isDirectory: true)
            .path
        let helpersURL = appURL
            .appendingPathComponent("Contents", isDirectory: true)
            .appendingPathComponent("Helpers", isDirectory: true)
        let directProductHelperPath = helpersURL
            .appendingPathComponent("SupadriveFolder")
            .path
        let helperBundleID = Bundle(url: URL(fileURLWithPath: helperAppPath, isDirectory: true))?.bundleIdentifier ?? appexBundleID
        let productHelperBinaryPath = URL(fileURLWithPath: helperAppPath, isDirectory: true)
            .appendingPathComponent("Contents", isDirectory: true)
            .appendingPathComponent("MacOS", isDirectory: true)
            .appendingPathComponent("SupadriveFolder")
            .path

        var failures: [String] = []
        guard FileManager.default.fileExists(atPath: appPath) else {
            return SupadrivePackageIntegrityStatus(ready: false, summary: "Supadrive.app is missing.")
        }
        if !FileManager.default.fileExists(atPath: appexPath) {
            failures.append("Supadrive Folder permission component missing")
        }
        if !FileManager.default.fileExists(atPath: helperAppPath) {
            failures.append("Supadrive folder component missing")
        }
        if !FileManager.default.isExecutableFile(atPath: productHelperBinaryPath) {
            failures.append("Supadrive folder component executable missing")
        }
        if FileManager.default.fileExists(atPath: directProductHelperPath) {
            failures.append("Supadrive folder component must be inside SupadriveFilesystemHelper.app, not directly under Contents/Helpers")
        }
        let hostEntitlements = entitlementText(path: appPath)
        let appexEntitlements = entitlementText(path: appexPath)
        let helperAppEntitlements = entitlementText(path: helperAppPath)
        let helperBinaryEntitlements = entitlementText(path: productHelperBinaryPath)

        if hostEntitlements.contains("com.apple.application-identifier") {
            failures.append("host app has distribution-blocking application identifier entitlement")
        }
        if Self.isPrototypeIdentifier(appBundleID) {
            failures.append("host app still uses a prototype bundle identifier")
        }
        if Self.isPrototypeIdentifier(appexBundleID) {
            failures.append("Supadrive Folder permission component still uses a prototype bundle identifier")
        }
        if Self.isPrototypeIdentifier(helperBundleID) {
            failures.append("Supadrive folder component still uses a prototype bundle identifier")
        }
        if !appexEntitlements.contains("com.apple.developer.fskit.fsmodule") {
            failures.append("Supadrive Folder permission component missing FSKit entitlement")
        }
        if !applicationIdentifierMatches(appexEntitlements, bundleID: appexBundleID) {
            failures.append("Supadrive Folder permission component application identifier does not match \(appexBundleID)")
        }
        if !appexEntitlements.contains("com.apple.developer.team-identifier") {
            failures.append("Supadrive Folder permission component missing team identifier")
        }
        if !applicationIdentifierMatches(helperAppEntitlements, bundleID: helperBundleID) {
            failures.append("Supadrive folder component application identifier does not match \(helperBundleID)")
        }
        if !helperAppEntitlements.contains("com.apple.developer.team-identifier") {
            failures.append("Supadrive folder component missing team identifier")
        }
        if !applicationIdentifierMatches(helperBinaryEntitlements, bundleID: helperBundleID) {
            failures.append("Supadrive folder component executable application identifier does not match \(helperBundleID)")
        }
        if !helperBinaryEntitlements.contains("com.apple.developer.team-identifier") {
            failures.append("Supadrive folder component executable missing team identifier")
        }

        if failures.isEmpty {
            return SupadrivePackageIntegrityStatus(ready: true, summary: "App, Supadrive Folder permission, and Supadrive folder component signatures look correct.")
        }
        return SupadrivePackageIntegrityStatus(ready: false, summary: failures.joined(separator: "; "))
    }

    private static func entitlementText(path: String) -> String {
        guard !path.isEmpty else { return "" }
        return (try? SupadriveCommand.runCombined("/usr/bin/codesign", ["-d", "--entitlements", "-", path], timeout: 8)) ?? ""
    }

    private static func applicationIdentifierMatches(_ entitlementText: String, bundleID: String) -> Bool {
        entitlementText.contains("com.apple.application-identifier") &&
            entitlementText.contains(".\(bundleID)")
    }

    private static func isPrototypeIdentifier(_ identifier: String) -> Bool {
        let lower = identifier.lowercased()
        return lower.contains("runtime-probe") ||
            lower.contains("runtimeprobe") ||
            lower.contains("proof")
    }
}

struct SupadriveReleaseReadinessStatus {
    var title: String
    var summary: String
    var buyerReady: Bool
    var rows: [SupadrivePreflightRow]

    var diagnosticsLines: [String] {
        var lines = [
            "buyerReady=\(buyerReady ? "yes" : "no")",
            "classification=\(title)",
            "summary=\(summary)"
        ]
        for row in rows {
            let key = row.title
                .lowercased()
                .replacingOccurrences(of: " ", with: "")
            lines.append("\(key)=\(row.passed ? "ok" : "needs-attention") - \(row.value)")
        }
        return lines
    }

    static func snapshot(appURL: URL = Bundle.main.bundleURL) -> SupadriveReleaseReadinessStatus {
        let appPath = appURL.path
        let appexPath = appURL
            .appendingPathComponent("Contents", isDirectory: true)
            .appendingPathComponent("Extensions", isDirectory: true)
            .appendingPathComponent("SupadriveFilesystem.appex", isDirectory: true)
            .path
        let appexBundleID = Bundle(url: URL(fileURLWithPath: appexPath, isDirectory: true))?.bundleIdentifier ?? "com.jaehyeongpark.supadrive.filesystem"
        let helperAppPath = appURL
            .appendingPathComponent("Contents", isDirectory: true)
            .appendingPathComponent("Helpers", isDirectory: true)
            .appendingPathComponent("SupadriveFilesystemHelper.app", isDirectory: true)
            .path
        let helperBundleID = Bundle(url: URL(fileURLWithPath: helperAppPath, isDirectory: true))?.bundleIdentifier ?? appexBundleID
        let helperBinaryPath = URL(fileURLWithPath: helperAppPath, isDirectory: true)
            .appendingPathComponent("Contents", isDirectory: true)
            .appendingPathComponent("MacOS", isDirectory: true)
            .appendingPathComponent("SupadriveFolder")
            .path

        let package = SupadrivePackageIntegrityStatus.snapshot(appURL: appURL)
        let setupFiles = SupadriveSetupFileHandlingStatus.snapshot(appURL: appURL)
        let signature = signatureClassification(appPath: appPath)
        let appProfile = profileClassification(
            URL(fileURLWithPath: appPath, isDirectory: true)
                .appendingPathComponent("Contents", isDirectory: true)
                .appendingPathComponent("embedded.provisionprofile")
                .path
        )
        let appexProfile = profileClassification(
            URL(fileURLWithPath: appexPath, isDirectory: true)
                .appendingPathComponent("Contents", isDirectory: true)
                .appendingPathComponent("embedded.provisionprofile")
                .path
        )
        let helperProfile = profileClassification(
            URL(fileURLWithPath: helperAppPath, isDirectory: true)
                .appendingPathComponent("Contents", isDirectory: true)
                .appendingPathComponent("embedded.provisionprofile")
                .path
        )
        let productIdentity = productIdentityClassification(
            appURL: appURL,
            appexPath: appexPath,
            helperAppPath: helperAppPath
        )

        let appexEntitlements = entitlementText(path: appexPath)
        let helperAppEntitlements = entitlementText(path: helperAppPath)
        let helperBinaryEntitlements = entitlementText(path: helperBinaryPath)
        let filesystemEntitlementsReady = appexEntitlements.contains("com.apple.developer.fskit.fsmodule") &&
            applicationIdentifierMatches(appexEntitlements, bundleID: appexBundleID) &&
            appexEntitlements.contains("com.apple.developer.team-identifier")
        let helperEntitlementsReady = applicationIdentifierMatches(helperAppEntitlements, bundleID: helperBundleID) &&
            helperAppEntitlements.contains("com.apple.developer.team-identifier") &&
            applicationIdentifierMatches(helperBinaryEntitlements, bundleID: helperBundleID) &&
            helperBinaryEntitlements.contains("com.apple.developer.team-identifier")

        let installedInApplications = appPath == "/Applications/Supadrive.app" || appPath.hasPrefix("/Applications/")
        let translocated = appPath.contains("/AppTranslocation/")
        let deviceLimited = appProfile.deviceLimited || appexProfile.deviceLimited || helperProfile.deviceLimited
        let volumesRootReady = FileManager.default.fileExists(atPath: SupadriveAppConfig.volumesRootURL.path)
        let buyerReady = package.ready &&
            setupFiles.ready &&
            signature.notarizedDeveloperID &&
            productIdentity.ready &&
            !deviceLimited &&
            installedInApplications &&
            !translocated &&
            volumesRootReady

        let title: String
        let summary: String
        if buyerReady {
            title = "Ready"
            summary = "Supadrive is signed, notarized, installed from /Applications, mounts each filespace under /Volumes/<filespace>, and can run on normal Macs."
        } else if !package.ready {
            title = "Package needs signing fix"
            summary = package.summary
        } else if !productIdentity.ready {
            title = "Package needs Supadrive identifiers"
            summary = productIdentity.summary
        } else if !volumesRootReady && installedInApplications {
            title = "Volumes root unavailable"
            summary = "/Volumes is not available. Supadrive mounts each filespace under /Volumes/<filespace-name> after connect."
        } else if deviceLimited {
            title = "Install limited to approved Macs"
            summary = "This copy is limited to Macs in its provisioning profile. Install the normal Supadrive package for other Macs."
        } else if signature.developerID && !signature.notarizedDeveloperID {
            title = "Install needs notarization"
            summary = "This copy is signed but macOS has not confirmed notarization."
        } else if signature.appleDevelopment {
            title = "Install limited to this Mac"
            summary = "This copy is for registered Macs only. Install the normal Supadrive package for other Macs."
        } else {
            title = "Install not ready"
            summary = "This copy is not a signed and notarized Supadrive package."
        }

        let profileSummary = [
            "host: \(appProfile.summary)",
            "filesystem: \(appexProfile.summary)",
            "Supadrive folder: \(helperProfile.summary)"
        ].joined(separator: "; ")

        let rows = [
            SupadrivePreflightRow(title: "Install Type", value: title, passed: true),
            SupadrivePreflightRow(title: "Normal Install", value: buyerReady ? "Ready for normal Macs" : "Needs package attention", passed: buyerReady),
            SupadrivePreflightRow(title: "macOS Trust", value: signature.summary, passed: signature.accepted || signature.appleDevelopment),
            SupadrivePreflightRow(title: "Mac Access", value: profileSummary, passed: !deviceLimited),
            SupadrivePreflightRow(title: "Install Location", value: installedInApplications ? appPath : "Outside /Applications", passed: installedInApplications),
            SupadrivePreflightRow(title: "Supadrive Folder Mountpoint", value: volumesRootReady ? "Mounts under /Volumes/<filespace>" : "/Volumes unavailable", passed: volumesRootReady),
            SupadrivePreflightRow(title: "Run Location", value: translocated ? "Running from a temporary app location" : "Normal app location", passed: !translocated),
            SupadrivePreflightRow(title: "Supadrive Package IDs", value: productIdentity.summary, passed: productIdentity.ready),
            SupadrivePreflightRow(title: "Setup Links & Files", value: setupFiles.summary, passed: setupFiles.ready),
            SupadrivePreflightRow(title: "Folder Permission", value: filesystemEntitlementsReady ? "Ready" : "Missing required folder permission", passed: filesystemEntitlementsReady),
            SupadrivePreflightRow(title: "Supadrive Folder Readiness", value: helperEntitlementsReady ? "Ready" : "Missing required Supadrive folder permission", passed: helperEntitlementsReady),
            SupadrivePreflightRow(title: "Package Contents", value: package.summary, passed: package.ready)
        ]

        return SupadriveReleaseReadinessStatus(
            title: title,
            summary: summary,
            buyerReady: buyerReady,
            rows: rows
        )
    }

    private struct SignatureClassification {
        var summary: String
        var accepted: Bool
        var notarizedDeveloperID: Bool
        var developerID: Bool
        var appleDevelopment: Bool
    }

    private struct ProfileClassification {
        var summary: String
        var deviceLimited: Bool
    }

    private struct ProductIdentityClassification {
        var summary: String
        var ready: Bool
    }

    private static func signatureClassification(appPath: String) -> SignatureClassification {
        let spctl = commandOutput("/usr/sbin/spctl", ["-a", "-vv", appPath], timeout: 8)
        let signature = commandOutput("/usr/bin/codesign", ["-dv", appPath], timeout: 8)
        let combined = "\(spctl)\n\(signature)"
        let accepted = spctl.localizedCaseInsensitiveContains("accepted")
        let notarized = combined.localizedCaseInsensitiveContains("notarized developer id")
        let developerID = combined.localizedCaseInsensitiveContains("Developer ID Application") ||
            combined.localizedCaseInsensitiveContains("source=Developer ID")
        let appleDevelopment = combined.localizedCaseInsensitiveContains("Apple Development")

        if notarized {
            return SignatureClassification(
                summary: "Signed and notarized",
                accepted: true,
                notarizedDeveloperID: true,
                developerID: true,
                appleDevelopment: false
            )
        }
        if developerID {
            let summary = accepted ? "Signed app accepted by macOS" : "Signed app; notarization not accepted"
            return SignatureClassification(
                summary: summary,
                accepted: accepted,
                notarizedDeveloperID: false,
                developerID: true,
                appleDevelopment: false
            )
        }
        if appleDevelopment {
            return SignatureClassification(
                summary: "Limited Mac signing",
                accepted: accepted,
                notarizedDeveloperID: false,
                developerID: false,
                appleDevelopment: true
            )
        }
        return SignatureClassification(
            summary: accepted ? "Accepted by macOS" : "Not accepted by macOS",
            accepted: accepted,
            notarizedDeveloperID: false,
            developerID: false,
            appleDevelopment: false
        )
    }

    private static func productIdentityClassification(
        appURL: URL,
        appexPath: String,
        helperAppPath: String
    ) -> ProductIdentityClassification {
        let appID = Bundle(url: appURL)?.bundleIdentifier ?? "-"
        let appexID = Bundle(url: URL(fileURLWithPath: appexPath, isDirectory: true))?.bundleIdentifier ?? "-"
        let helperID = Bundle(url: URL(fileURLWithPath: helperAppPath, isDirectory: true))?.bundleIdentifier ?? "-"
        let IDs = [
            "app: \(appID)",
            "filesystem: \(appexID)",
            "Supadrive folder: \(helperID)"
        ]
        let prototypeShaped = [appID, appexID, helperID].filter { id in
            let lower = id.lowercased()
            return lower.contains("runtime-probe") ||
                lower.contains("runtimeprobe") ||
                lower.contains("proof")
        }
        if prototypeShaped.isEmpty {
            return ProductIdentityClassification(summary: IDs.joined(separator: "; "), ready: true)
        }
        return ProductIdentityClassification(
            summary: "Replace old bundle IDs before release. \(IDs.joined(separator: "; "))",
            ready: false
        )
    }

    private static func profileClassification(_ profilePath: String) -> ProfileClassification {
        guard FileManager.default.fileExists(atPath: profilePath) else {
            return ProfileClassification(summary: "no embedded profile", deviceLimited: false)
        }
        let profile = commandOutput("/usr/bin/security", ["cms", "-D", "-i", profilePath], timeout: 8)
        if profile.contains("ProvisionedDevices") {
            let devices = profile
                .split(separator: "\n")
                .filter { $0.contains("<string>") }
                .count
            let countText = devices > 0 ? "\(devices) provisioned Mac\(devices == 1 ? "" : "s")" : "provisioned Macs"
            return ProfileClassification(summary: "device-limited profile (\(countText))", deviceLimited: true)
        }
        if profile.contains("ProvisionsAllDevices") {
            return ProfileClassification(summary: "all-Mac distribution profile", deviceLimited: false)
        }
        return ProfileClassification(summary: "embedded profile", deviceLimited: false)
    }

    private static func entitlementText(path: String) -> String {
        guard !path.isEmpty else { return "" }
        return (try? SupadriveCommand.runCombined("/usr/bin/codesign", ["-d", "--entitlements", "-", path], timeout: 8)) ?? ""
    }

    private static func applicationIdentifierMatches(_ entitlementText: String, bundleID: String) -> Bool {
        entitlementText.contains("com.apple.application-identifier") &&
            entitlementText.contains(".\(bundleID)")
    }

    private static func commandOutput(_ executable: String, _ arguments: [String], timeout: TimeInterval) -> String {
        (try? SupadriveCommand.runCombined(executable, arguments, timeout: timeout)) ?? ""
    }
}
