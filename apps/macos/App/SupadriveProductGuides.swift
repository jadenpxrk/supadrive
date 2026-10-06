import SwiftUI

enum SupadriveTwoMacValidationChecklist {
    static func make(
        config: SupadriveAppConfig,
        runtimeStatus: SupadriveRuntimeStatus,
        releaseReadiness: SupadriveReleaseReadinessStatus
    ) -> String {
        let generatedAt = ISO8601DateFormatter().string(from: Date())
        let mountedPath = runtimeStatus.mountPath.isEmpty ? config.mountPath : runtimeStatus.mountPath
        let setupReady = config.workspaceConfigured &&
            config.objectStorageConfigured &&
            config.credentialReady &&
            config.hasCurrentStorageValidation
        let lines = [
            "Supadrive Team Invite Steps",
            "generatedAt=\(generatedAt)",
            "secretValuesIncluded=no",
            "setupLinkIncluded=no",
            "",
            "[Supadrive Team]",
            "accountEmail=\(config.accountEmailValue.isEmpty ? "-" : config.accountEmailValue)",
            "workspace=\(config.workspace)",
            "tenantID=\(config.tenantIDValue)",
            "workspaceID=\(config.workspaceIDValue)",
            "plan=\(config.planNameValue)",
            "quota=\(config.quotaText)",
            "",
            "[This Mac]",
            "deviceID=\(config.deviceID)",
            "setupReady=\(ready(setupReady))",
            "mounted=\(ready(runtimeStatus.supadriveVolumeMounted))",
            "workspaceUpdates=\(ready(runtimeStatus.syncWatcherAlive))",
            "mountPath=\(mountedPath)",
            "hiddenCache=\(runtimeStatus.displayCacheSize)",
            "packageStatus=\(releaseReadiness.title)",
            "",
            "[Mac A]",
            "1. Install and open the latest Supadrive package.",
            "2. Join or create the Supadrive team.",
            "3. Set up Supadrive Folder and confirm the Supadrive folder mounts.",
            "4. Copy or export a real media file into the Supadrive folder.",
            "5. Keep Supadrive running while file updates finish.",
            "6. Keep Supadrive running until Mac B sees the new file.",
            "",
            "[Mac B]",
            "1. Install and open the same Supadrive app on a different Mac and network if possible.",
            "2. Join with a Supadrive team invite. This Mac should get its own device identity and hidden cache.",
            "3. Set up Supadrive Folder and confirm the Supadrive folder mounts.",
            "4. Use Supadrive Spotlight to find the Mac A file before opening it.",
            "5. Confirm Finder/Get Info shows the real logical size and 0 bytes on disk.",
            "6. Open or preview the media file and seek beginning, middle, and end.",
            "7. If support asks for evidence, use Help & Support -> Save Playback Report after the playback check.",
            "",
            "[What Supadrive Should Do]",
            "sameLanRequired=no",
            "macBMountsMacA=no",
            "searchContentFetches=0",
            "visibleAllocation=0 bytes on disk",
            "backendReads=sparse byte ranges only",
            "fullObjectFetch=no",
            "hiddenCacheAccountedSeparately=yes",
            "",
            "[If Something Fails]",
            "1. Save Support Report on the failing Mac.",
            "2. If playback is the failure, save Playback Report.",
            "3. If the Supadrive Folder access step is confusing, return to Supadrive Home and choose Connect Supadrive Folder before changing System Settings.",
            "4. If Supadrive reports the installed app needs attention, install the latest Supadrive package before trying again."
        ]
        return lines.joined(separator: "\n") + "\n"
    }

    private static func ready(_ value: Bool) -> String {
        value ? "yes" : "no"
    }
}

enum SupadriveFilesystemApprovalGuide {
    static var settingsURL: URL {
        URL(string: "x-apple.systempreferences:com.apple.LoginItems-Settings.extension") ??
            URL(fileURLWithPath: "/System/Applications/System Settings.app")
    }

    static func make(
        config: SupadriveAppConfig,
        runtimeStatus: SupadriveRuntimeStatus,
        fskitStatus: SupadriveFSKitExtensionStatus,
        packageIntegrity: SupadrivePackageIntegrityStatus
    ) -> String {
        let generatedAt = ISO8601DateFormatter().string(from: Date())
        let mountedPath = runtimeStatus.mountPath.isEmpty ? config.mountPath : runtimeStatus.mountPath
        let lines = [
            "Supadrive Folder Permission",
            "generatedAt=\(generatedAt)",
            "secretValuesIncluded=no",
            "credentialsIncluded=no",
            "",
            "[Open This]",
            "systemSettingsPath=System Settings -> General -> Login Items & Extensions -> File System Extensions",
            "requiredItem=Supadrive under File System Extensions",
            "optionalItem=Supadrive under Login Items or Background Items only controls whether Supadrive opens at login",
            "",
            "[Current State]",
            "workspace=\(config.workspace)",
            "deviceID=\(config.deviceID)",
            "mountPath=\(mountedPath)",
            "mounted=\(ready(runtimeStatus.supadriveVolumeMounted))",
            "workspaceUpdates=\(ready(runtimeStatus.syncWatcherAlive))",
            "supadrivePermissionDiscovered=\(ready(fskitStatus.discovered))",
            "supadrivePermissionEnabled=\(fskitStatus.enabledText)",
            "packageReady=\(ready(packageIntegrity.ready))",
            "packageStatus=\(packageIntegrity.summary)",
            "",
            "[What To Do]",
            runtimeStatus.supadriveVolumeMounted ?
                "step1=Supadrive is already mounted. Do not change the Supadrive Folder switch for this session." :
                "step1=Set up Supadrive Folder first. Open File System Extensions only if macOS asks for approval or rejects folder setup.",
            "step2=If macOS shows Supadrive under File System Extensions, enable Supadrive there.",
            "step3=If the switch flips off, do not keep toggling. Copy Support Summary or Save Support Report and install a fixed Supadrive package if packageReady=no.",
            "step4=After approval, return to Supadrive. Supadrive watches for approval and connects Supadrive Folder automatically.",
            "",
            "[Expected Product Behavior]",
            "macFUSERequired=no",
            "recoverySecurityChangesRequired=no",
            "visibleAllocationTarget=0 bytes on disk",
            "nativePathTarget=normal Supadrive folder path"
        ]
        return lines.joined(separator: "\n") + "\n"
    }

    private static func ready(_ value: Bool) -> String {
        value ? "yes" : "no"
    }
}

enum SupadriveSetupRequest {
    static func make(
        config: SupadriveAppConfig,
        runtimeStatus: SupadriveRuntimeStatus?,
        fskitStatus: SupadriveFSKitExtensionStatus?,
        preflightStatus: SupadrivePreflightStatus?,
        packageIntegrity: SupadrivePackageIntegrityStatus?
    ) -> String {
        let generatedAt = ISO8601DateFormatter().string(from: Date())
        let mountedPath: String
        if let runtimeStatus, !runtimeStatus.mountPath.isEmpty {
            mountedPath = runtimeStatus.mountPath
        } else {
            mountedPath = config.mountPath
        }
        let setupReady = config.workspaceConfigured &&
            config.objectStorageConfigured &&
            config.credentialReady &&
            config.hasCurrentStorageValidation
        let lines = [
            "Supadrive Team Invite Request",
            "generatedAt=\(generatedAt)",
            "secretValuesIncluded=no",
            "credentialsIncluded=no",
            "teamInviteIncluded=no",
            "requestType=send-team-invite",
            "",
            "[What I Need]",
            "sendTeamInvite=yes",
            "includeWorkspaceMetadata=yes",
            "includeStorageMetadata=yes",
            "includeScopedCredentialsIfTrusted=no",
            "avoidManualAWSInstructions=yes",
            "avoidTerminalCommands=yes",
            "",
            "[Do Not Ask Me To Type]",
            "bucketNames=no",
            "awsProfiles=no",
            "endpointURLs=no",
            "controlKeys=no",
            "priorityKeys=no",
            "filesystemInternals=no",
            "",
            "[This Mac]",
            "deviceID=\(config.deviceID)",
            "mountPath=\(mountedPath)",
            "desiredWorkspace=\(config.workspace.isEmpty ? "Workspace" : config.workspace)",
            "storageMode=\(config.selectedStorageMode.title)",
            "plan=\(config.planNameValue)",
            "quota=\(config.quotaText)",
            "teamReady=\(ready(setupReady))",
            "teamConfigured=\(ready(config.workspaceConfigured))",
            "storageConfigured=\(ready(config.objectStorageConfigured))",
            "credentialReady=\(ready(config.credentialReady))",
            "connectionCheckCurrent=\(ready(config.hasCurrentStorageValidation))",
            "supadrivePermissionDiscovered=\(ready(fskitStatus?.discovered ?? false))",
            "supadrivePermissionEnabled=\(fskitStatus?.enabledText ?? "unknown")",
            "mounted=\(ready(runtimeStatus?.supadriveVolumeMounted ?? false))",
            "workspaceUpdates=\(ready(runtimeStatus?.syncWatcherAlive ?? false))",
            "packageReady=\(ready(packageIntegrity?.ready ?? false))",
            "macReady=\(ready(preflightStatus?.ready ?? false))",
            "",
            "[Expected Team Join Behavior]",
            "supadriveSavesCredentialsToKeychain=yes",
            "localSettingsContainSecrets=no",
            "teamValidationFetchesContents=no",
            "teamValidationUsesListingOnly=yes",
            "searchContentFetches=0",
            "visibleAllocationTarget=0 bytes on disk",
            "",
            "[Human Summary]",
            "Please send a Supadrive team invite for this Mac. Normal setup should join the team without making me type storage details, local credential names, internal storage keys, or terminal commands."
        ]
        return lines.joined(separator: "\n") + "\n"
    }

    private static func ready(_ value: Bool) -> String {
        value ? "yes" : "no"
    }
}

enum SupadriveMacInstallInstructions {
    static func make(
        config: SupadriveAppConfig,
        runtimeStatus: SupadriveRuntimeStatus,
        fskitStatus: SupadriveFSKitExtensionStatus,
        preflightStatus: SupadrivePreflightStatus,
        releaseReadiness: SupadriveReleaseReadinessStatus,
        packageIntegrity: SupadrivePackageIntegrityStatus
    ) -> String {
        let generatedAt = ISO8601DateFormatter().string(from: Date())
        let mountedPath = runtimeStatus.mountPath.isEmpty ? config.mountPath : runtimeStatus.mountPath
        let setupReady = config.workspaceConfigured &&
            config.objectStorageConfigured &&
            config.credentialReady &&
            config.hasCurrentStorageValidation
        let setupMethod = config.workspaceConfigured ?
            "Create a Supadrive team invite from Invite Teammate." :
	            "Join or create a Supadrive team before inviting another Mac."
        let filesystemApproval = runtimeStatus.supadriveVolumeMounted ?
            "Already working on this Mac; the Supadrive folder is mounted." :
            "Set up Supadrive Folder first. Open File System Extensions only if macOS asks for approval or rejects folder setup."

        let lines = [
            "Supadrive Mac Install Instructions",
            "generatedAt=\(generatedAt)",
            "secretValuesIncluded=no",
            "teamInviteIncluded=no",
            "credentialsIncluded=no",
            "",
            "[What To Send]",
            "app=latest Supadrive.app or Supadrive installer",
            "teamInvite=\(setupMethod)",
            "support=ask both Macs to save Support Report if support evidence is needed; use Playback Report after media open/seek",
            "",
            "[Normal User Flow]",
            "1. Copy Supadrive.app to /Applications or run the Supadrive installer.",
            "2. Open Supadrive.",
            "3. Sign in or create a Supadrive team.",
            "4. Choose Connect Supadrive Folder.",
            "5. If macOS asks, approve Supadrive under File System Extensions.",
            "6. Open the Supadrive folder and use Supadrive Spotlight.",
            "",
            "[Do Not Ask The User To Type]",
            "bucketNames=no",
            "awsProfiles=no",
            "endpointURLs=no",
            "controlKeys=no",
            "terminalCommands=no",
            "",
            "[This Mac State]",
            "workspace=\(config.workspace)",
            "tenantID=\(config.tenantIDValue)",
            "workspaceID=\(config.workspaceIDValue)",
            "deviceID=\(config.deviceID)",
            "mountPath=\(mountedPath)",
            "setupReady=\(ready(setupReady))",
            "packageReady=\(ready(packageIntegrity.ready))",
            "releaseBuyerReady=\(ready(releaseReadiness.buyerReady))",
            "preflightReady=\(ready(preflightStatus.ready))",
            "supadrivePermissionDiscovered=\(ready(fskitStatus.discovered))",
            "supadrivePermissionEnabled=\(fskitStatus.enabledText)",
            "mounted=\(ready(runtimeStatus.supadriveVolumeMounted))",
            "workspaceUpdates=\(ready(runtimeStatus.syncWatcherAlive))",
            "namespaceFiles=\(runtimeStatus.namespaceFileCount)",
            "hiddenCache=\(runtimeStatus.displayCacheSize)",
            "",
            "[Supadrive Folder Permission Guidance]",
            "instruction=\(filesystemApproval)",
            "switchFailureMeaning=If the switch flips off, save Support Report before retrying; repeated toggling will not fix a bad signature or missing entitlement.",
            "packageStatus=\(packageIntegrity.summary)",
            "preflightStatus=\(preflightStatus.summary)",
            "releaseStatus=\(releaseReadiness.summary)",
            "",
            "[Expected Product Evidence]",
            "normalFinderPath=yes",
            "realLogicalSize=yes",
            "visibleAllocation=0 bytes on disk",
            "searchContentFetches=0",
            "backendReads=sparse byte ranges only",
            "fullObjectFetch=no",
            "sameLanRequired=no",
            "macBMountsMacA=no"
        ]
        return lines.joined(separator: "\n") + "\n"
    }

    private static func ready(_ value: Bool) -> String {
        value ? "yes" : "no"
    }
}

enum SupadriveSupportSummary {
    static func make(
        config: SupadriveAppConfig,
        runtimeStatus: SupadriveRuntimeStatus,
        fskitStatus: SupadriveFSKitExtensionStatus,
        preflightStatus: SupadrivePreflightStatus,
        releaseReadiness: SupadriveReleaseReadinessStatus,
        packageIntegrity: SupadrivePackageIntegrityStatus,
        healthCheckSummary: String,
        lastMessage: String
    ) -> String {
        let generatedAt = ISO8601DateFormatter().string(from: Date())
        let mountedPath = runtimeStatus.mountPath.isEmpty ? config.mountPath : runtimeStatus.mountPath
        let blocker = nextAction(
            config: config,
            runtimeStatus: runtimeStatus,
            fskitStatus: fskitStatus,
            preflightStatus: preflightStatus,
            packageIntegrity: packageIntegrity
        )
        let lines = [
            "Supadrive Support Summary",
            "generatedAt=\(generatedAt)",
            "secretValuesIncluded=no",
            "credentialsIncluded=no",
            "setupLinkIncluded=no",
            "",
            "[Likely Blocker]",
            "category=\(blocker.category)",
            "nextStep=\(blocker.message)",
            "",
            "[Current State]",
            "workspaceConfigured=\(ready(config.workspaceConfigured))",
            "storageConfigured=\(ready(config.objectStorageConfigured))",
            "credentialReady=\(ready(config.credentialReady))",
            "connectionCheckCurrent=\(ready(config.hasCurrentStorageValidation))",
            "preflightReady=\(ready(preflightStatus.ready))",
            "packageReady=\(ready(packageIntegrity.ready))",
            "releaseBuyerReady=\(ready(releaseReadiness.buyerReady))",
            "supadrivePermissionDiscovered=\(ready(fskitStatus.discovered))",
            "supadrivePermissionEnabled=\(fskitStatus.enabledText)",
            "mounted=\(ready(runtimeStatus.supadriveVolumeMounted))",
            "workspaceUpdates=\(ready(runtimeStatus.syncWatcherAlive))",
            "mountedFilesystemMismatch=\(ready(runtimeStatus.mountedFilesystemMismatch))",
            "namespaceFiles=\(runtimeStatus.namespaceFileCount)",
            "hiddenCache=\(runtimeStatus.displayCacheSize)",
            "mountPath=\(mountedPath)",
            "supportFolder=\(SupadriveAppConfig.defaultSupportURL.path)",
            "deviceID=\(config.deviceID)",
            "workspace=\(config.workspace)",
            "plan=\(config.planNameValue)",
            "storageMode=\(config.selectedStorageMode.title)",
            "credentialMode=\(config.selectedCredentialMode.title)",
            "",
            "[App Messages]",
            "healthCheck=\(redact(healthCheckSummary))",
            "lastMessage=\(redact(lastMessage))",
            "",
            "[Package]",
            "packageIntegrity=\(redact(packageIntegrity.summary))",
            "releaseReadiness=\(redact(releaseReadiness.summary))",
            "preflight=\(redact(preflightStatus.summary))",
            "",
            "[Rules]",
            "doNotKeepFlippingSupadriveFolderSwitch=yes",
            "ifSwitchFlipsOff=copy this summary and install a fixed package if packageReady=no",
            "setupShouldAvoidManualBucketTyping=yes",
            "searchContentFetches=0",
            "visibleAllocationTarget=0 bytes on disk"
        ]
        return lines.joined(separator: "\n") + "\n"
    }

    private static func nextAction(
        config: SupadriveAppConfig,
        runtimeStatus: SupadriveRuntimeStatus,
        fskitStatus: SupadriveFSKitExtensionStatus,
        preflightStatus: SupadrivePreflightStatus,
        packageIntegrity: SupadrivePackageIntegrityStatus
    ) -> (category: String, message: String) {
        if !packageIntegrity.ready {
            return ("package", "Install a fixed Supadrive package. Repairing File System Extensions will not add missing signatures, entitlements, or embedded profiles.")
        }
        if !preflightStatus.ready {
            return ("mac-preflight", preflightStatus.summary)
        }
        if !config.workspaceConfigured {
            return ("supadrive-team", "Join with a Supadrive team invite or create a Supadrive team.")
        }
        if !config.objectStorageConfigured {
            return ("storage", config.selectedStorageMode == .supadriveHosted ? "Connect team storage." : "Connect storage in Settings.")
        }
        if !config.credentialReady {
            return ("credentials", "Add account access for this Mac. Preferred setup flow is scoped keys in Keychain, not copied local credential settings from another Mac.")
        }
        if !config.hasCurrentStorageValidation {
            return ("file-list", "Connect Supadrive Folder. Supadrive uses metadata requests and should not fetch file contents.")
        }
        if runtimeStatus.mountedFilesystemMismatch {
            return ("mount-path", "\(runtimeStatus.displayMountPath(configuredPath: config.mountPath)) is not a Supadrive mount. Reconnect Supadrive Folder after closing apps using the folder.")
        }
        if runtimeStatus.supadriveVolumeMounted && !runtimeStatus.syncWatcherAlive {
            return ("sync", "Supadrive Folder is connected but file updates are stopped. Reconnect Supadrive Folder.")
        }
        if runtimeStatus.supadriveVolumeMounted {
            return ("ready", "Supadrive Folder is connected. Use Supadrive Spotlight, open the Supadrive folder, or save Support/Playback reports from Help & Support if needed.")
        }
        if fskitStatus.ready || fskitStatus.discovered {
            return ("set-up-supadrive-folder", "Set up Supadrive Folder first. Open File System Extensions only if macOS asks or rejects folder setup.")
        }
        return ("supadrive-permission", "Reopen Supadrive from /Applications. If Supadrive is still not visible in File System Extensions, install the latest fixed package.")
    }

    private static func ready(_ value: Bool) -> String {
        value ? "yes" : "no"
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
            .split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: " | ")
    }
}

enum SupadriveMediaValidationChecklist {
    static func make(config: SupadriveAppConfig, runtimeStatus: SupadriveRuntimeStatus) -> String {
        let generatedAt = ISO8601DateFormatter().string(from: Date())
        let mountPath = runtimeStatus.mountPath.isEmpty ? config.mountPath : runtimeStatus.mountPath
        let namespacePath = runtimeStatus.namespacePath.isEmpty ? config.namespacePath : runtimeStatus.namespacePath
        let selection = selectedMediaTarget(namespacePath: namespacePath, mountPath: mountPath)
        let target = selection.result
        let sizeText = target.map { ByteCountFormatter.string(fromByteCount: $0.logicalSizeBytes, countStyle: .file) } ?? "-"
        let quarter = target.map { max(0, $0.logicalSizeBytes / 4) } ?? 0
        let middle = target.map { max(0, $0.logicalSizeBytes / 2) } ?? 0
        let end = target.map { max(0, $0.logicalSizeBytes > 1_048_576 ? $0.logicalSizeBytes - 1_048_576 : 0) } ?? 0
        let lines = [
            "Supadrive Playback Check Steps",
            "generatedAt=\(generatedAt)",
            "secretValuesIncluded=no",
            "workspaceListingOnly=yes",
            "contentFetchesDuringChecklist=0",
            "",
            "[Selected Target]",
            "selectionStatus=\(selection.status)",
            "targetPath=\(target?.path ?? "-")",
            "targetOpenPath=\(target?.openURL.path ?? "-")",
            "targetSize=\(sizeText)",
            "targetType=\(target?.type ?? "-")",
            "targetExtension=\(target?.extensionName ?? "-")",
            "mountPath=\(mountPath)",
            "namespacePath=\(namespacePath.isEmpty ? "-" : namespacePath)",
            "mounted=\(runtimeStatus.supadriveVolumeMounted ? "yes" : "no")",
            "workspaceUpdates=\(runtimeStatus.syncWatcherAlive ? "yes" : "no")",
            "",
            "[Before Opening Media]",
            "1. Save Supadrive Support Report. It reads the Supadrive file list only and should show searchContentFetches=0.",
            "2. In Finder, select the target file and open Get Info.",
            "3. Confirm logical size is \(sizeText) and physical size is exactly 0 bytes on disk.",
            "4. If support asks for allocation evidence, confirm stat blocks and du are 0.",
            "",
            "[Open And Seek]",
            "appMatrix=Quick Look, QuickTime Player, VLC, IINA, and one editing/import app when available",
            "seek0=0",
            "seek25Percent=\(quarter)",
            "seek50Percent=\(middle)",
            "seekNearEnd=\(end)",
            "expectedBehavior=Open, preview, and seek should not wait for full-file download.",
            "expectedUnavailableRangeBehavior=If upload is still progressive, unavailable ranges may return EAGAIN until priority upload completes.",
            "",
            "[After Playback Check]",
            "1. Save Supadrive Playback Report.",
            "2. Re-check Finder/Get Info. Physical size must remain exactly 0 bytes on disk.",
            "3. Backend range summary should show sparse ranges only.",
            "4. Full-object-fetch verdict must be no.",
            "5. Hidden cache should be accounted separately from the visible file.",
            "",
            "[Pass Criteria]",
            "normalFinderPath=yes",
            "realLogicalSize=yes",
            "visibleAllocation=0 bytes on disk",
            "nativeMediaOpen=yes",
            "seekBeginningMiddleEnd=yes",
            "backendReads=sparse byte ranges only",
            "fullObjectFetch=no",
            "hiddenCacheAccountedSeparately=yes"
        ]
        return lines.joined(separator: "\n") + "\n"
    }

    private static func selectedMediaTarget(namespacePath: String, mountPath: String) -> (status: String, result: SupadriveSearchResult?) {
        guard !namespacePath.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return ("missing-namespace", nil)
        }
        do {
            let rows = try SupadriveMetadataSearch.search(namespacePath: namespacePath, mountPath: mountPath, query: "")
            guard !rows.isEmpty else {
                return ("no-files-in-namespace", nil)
            }
            let mediaRows = rows.filter(isLikelyMedia)
            if let media = mediaRows.max(by: { lhs, rhs in lhs.logicalSizeBytes < rhs.logicalSizeBytes }) {
                return ("largest-media-like-file", media)
            }
            let largestFile = rows.max(by: { lhs, rhs in lhs.logicalSizeBytes < rhs.logicalSizeBytes })
            return ("largest-file", largestFile)
        } catch {
            return ("metadata-search-failed: \(error.localizedDescription)", nil)
        }
    }

    private static func isLikelyMedia(_ result: SupadriveSearchResult) -> Bool {
        let ext = result.extensionName.lowercased()
        if [
            "mp4", "mov", "m4v", "avi", "mkv", "webm", "mpg", "mpeg",
            "mp3", "m4a", "wav", "aiff", "flac", "aac"
        ].contains(ext) {
            return true
        }
        let type = result.type.lowercased()
        return type.hasPrefix("video/") || type.hasPrefix("audio/")
    }
}

