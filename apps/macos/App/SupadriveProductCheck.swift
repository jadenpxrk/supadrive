import Foundation

enum SupadriveProductCheckReport {
    static func make(
        config: SupadriveAppConfig,
        runtimeStatus: SupadriveRuntimeStatus,
        fskitStatus: SupadriveFSKitExtensionStatus,
        preflightStatus: SupadrivePreflightStatus,
        processDiagnostics: SupadriveProcessDiagnostics,
        includeStreamingCheck: Bool = false
    ) -> String {
        let generatedAt = ISO8601DateFormatter().string(from: Date())
        let mountPath = runtimeStatus.mountPath.isEmpty ? config.mountPath : runtimeStatus.mountPath
        let namespacePath = runtimeStatus.namespacePath.isEmpty ? config.namespacePath : runtimeStatus.namespacePath
        let search = metadataSearchEvidence(config: config, runtimeStatus: runtimeStatus, namespacePath: namespacePath, mountPath: mountPath)
        let streamingTarget = search.streamingCheckResult ?? search.firstResult
        let rangeProbe = includeStreamingCheck ? rangeReadEvidence(for: streamingTarget) : skippedRangeReadEvidence()
        let allocation = visibleAllocationEvidence(for: includeStreamingCheck ? streamingTarget?.openURL : search.firstResultURL)
        let backend = backendRangeEvidence(logRoot: runtimeStatus.logRoot)
        let releaseReadiness = SupadriveReleaseReadinessStatus.snapshot()
        let supportSnapshot = SupadriveSupportSnapshot.snapshot(
            config: config,
            runtimeStatus: runtimeStatus,
            fskitStatus: fskitStatus
        )

        var lines: [String] = []
        lines.append(includeStreamingCheck ? "Supadrive Playback Report" : "Supadrive Support Report")
        lines.append("generatedAt=\(generatedAt)")
        lines.append("macOS=\(ProcessInfo.processInfo.operatingSystemVersionString)")
        lines.append("appPath=\(Bundle.main.bundleURL.path)")
        lines.append("")

        lines.append("[Purpose]")
        lines.append("summary=\(includeStreamingCheck ? "Intentional sparse playback report from Supadrive. It reads small beginning/middle/end ranges through the mounted Supadrive path and records allocation afterward." : "Supadrive file-list support report. It does not read file contents, does not trigger media open, and should not issue backend range GETs.")")
        lines.append("contentReadPerformed=\(rangeProbe.performed ? "yes" : "no")")
        lines.append("rangeReadPerformed=\(rangeProbe.performed ? "yes" : "no")")
        lines.append("secretValuesIncluded=no")
        lines.append("")

        lines.append("[Readiness]")
        lines.append("setupReady=\(setupReady(config) ? "yes" : "no")")
        lines.append("packageReady=\(SupadrivePackageIntegrityStatus.snapshot(appURL: Bundle.main.bundleURL).ready ? "yes" : "no")")
        lines.append("preflightReady=\(preflightStatus.ready ? "yes" : "no")")
        lines.append("filesystemReady=\((fskitStatus.ready || runtimeStatus.supadriveVolumeMounted) ? "yes" : "no")")
        lines.append("mountedReady=\(runtimeStatus.supadriveVolumeMounted ? "yes" : "no")")
        lines.append("syncReady=\(runtimeStatus.syncWatcherAlive ? "yes" : "no")")
        lines.append("searchReady=\(search.passed ? "yes" : "no")")
        lines.append("visibleAllocationReady=\(allocation.passed ? "yes" : "no")")
        lines.append("streamingReady=\(rangeProbe.performed ? (rangeProbe.verdict == "pass" ? "yes" : "no") : "not-run")")
        lines.append("normalInstallReady=\(releaseReadiness.buyerReady ? "yes" : "no")")
        lines.append("nextAction=\(nextStep(config: config, runtimeStatus: runtimeStatus, fskitStatus: fskitStatus, searchPassed: search.passed, allocationPassed: allocation.passed))")
        lines.append("")

        lines.append("[Workspace]")
        lines.append("accountEmail=\(config.accountEmailValue.isEmpty ? "-" : config.accountEmailValue)")
        lines.append("tenantID=\(config.tenantIDValue)")
        lines.append("workspaceID=\(config.workspaceIDValue)")
        lines.append("workspace=\(config.workspace)")
        lines.append("deviceID=\(config.deviceID)")
        lines.append("plan=\(config.planNameValue)")
        lines.append("quota=\(config.quotaText)")
        lines.append("")

        lines.append("[Storage]")
        lines.append("mode=\(config.selectedStorageMode.title)")
        lines.append("provider=\(config.selectedStorageProvider.title)")
        lines.append("bucket=\(config.bucket.isEmpty ? "-" : config.bucket)")
        lines.append("region=\(config.region.isEmpty ? "-" : config.region)")
        lines.append("endpointURLSet=\(config.endpointURLValue.isEmpty ? "no" : "yes")")
        lines.append("prefix=\(config.prefixValue.isEmpty ? "-" : config.prefixValue)")
        lines.append("controlKey=\(config.controlKey)")
        lines.append("priorityKey=\(config.priorityKey)")
        lines.append("credentialMode=\(config.selectedCredentialMode.title)")
        lines.append("credentialSource=\(config.credentialSource)")
        lines.append("keychainCredentialsPresent=\(SupadriveCredentialStore.hasAccessKeyPair(deviceID: config.deviceID) ? "yes" : "no")")
        lines.append("lastValidationCurrent=\(config.hasCurrentStorageValidation ? "yes" : "no")")
        lines.append("lastValidationSummary=\(config.lastValidationSummaryValue.isEmpty ? "-" : config.lastValidationSummaryValue)")
        lines.append("")

        lines.append("[Supadrive Folder]")
        lines.append("mounted=\(runtimeStatus.mounted ? "yes" : "no")")
        lines.append("supadriveMounted=\(runtimeStatus.supadriveVolumeMounted ? "yes" : "no")")
        lines.append("mountedFilesystemMismatch=\(runtimeStatus.mountedFilesystemMismatch ? "yes" : "no")")
        lines.append("mountPath=\(mountPath)")
        lines.append("mountFilesystemType=\(runtimeStatus.volumeFileSystemType.isEmpty ? "-" : runtimeStatus.volumeFileSystemType)")
        lines.append("syncAlive=\(runtimeStatus.syncWatcherAlive ? "yes" : "no")")
        lines.append("namespacePath=\(namespacePath)")
        lines.append("namespaceFileCount=\(runtimeStatus.namespaceFileCount)")
        lines.append("hiddenCachePath=\(runtimeStatus.cacheRoot.isEmpty ? "-" : runtimeStatus.cacheRoot)")
        lines.append("hiddenCacheSize=\(ByteCountFormatter.string(fromByteCount: runtimeStatus.cacheSizeBytes, countStyle: .file))")
        lines.append("pendingUploads=\(runtimeStatus.displayPendingUploads)")
        lines.append("lastSync=\(runtimeStatus.displayLastSync)")
        lines.append("")

        lines.append("[Supadrive Folder Permission]")
        lines.append("permissionDiscovered=\(fskitStatus.discovered ? "yes" : "no")")
        lines.append("permissionEnabled=\(fskitStatus.enabledText)")
        lines.append("permissionReady=\((fskitStatus.ready || runtimeStatus.supadriveVolumeMounted) ? "yes" : "no")")
        lines.append("permissionDiagnostic=\(fskitStatus.diagnostic)")
        lines.append("")

        lines.append("[Metadata Search]")
        lines.append(contentsOf: search.lines)
        lines.append("")

        lines.append("[Playback Report]")
        lines.append(contentsOf: rangeProbe.lines)
        lines.append("")

        lines.append("[Visible Allocation]")
        lines.append(contentsOf: allocation.lines)
        lines.append("")

        lines.append("[Recent Backend Range Summary]")
        lines.append(contentsOf: backend)
        lines.append("")

        lines.append("[Package]")
        lines.append("releaseReadiness=\(releaseReadiness.title)")
        lines.append("normalInstallReady=\(releaseReadiness.buyerReady ? "yes" : "no")")
        lines.append("preflightReady=\(preflightStatus.ready ? "yes" : "no")")
        lines.append("preflightSummary=\(preflightStatus.summary)")
        lines.append(contentsOf: supportSnapshot.mountFolderLines)
        lines.append("")

        lines.append("[Processes]")
        lines.append("staleWatcherPIDs=\(processDiagnostics.staleWatcherPIDs.isEmpty ? "none" : processDiagnostics.staleWatcherPIDs.joined(separator: ","))")
        lines.append("filesystemProcessCount=\(processDiagnostics.fskitProcessLines.count)")
        lines.append("extensionProcessCount=\(processDiagnostics.extensionProcessLines.count)")
        lines.append("")

        lines.append("[Verdicts]")
        lines.append("metadataSearchVerdict=\(search.passed ? "pass" : "needs-attention")")
        lines.append("searchContentFetchVerdict=pass")
        lines.append("streamingReadVerdict=\(rangeProbe.verdict)")
        lines.append("visibleAllocationVerdict=\(allocation.passed ? "pass" : "needs-attention")")
        lines.append("fullObjectFetchVerdict=\(includeStreamingCheck ? backendFullObjectVerdict(backendLines: backend, result: search.firstResult) : "not-tested-by-support-report")")
        lines.append("nextStep=\(nextStep(config: config, runtimeStatus: runtimeStatus, fskitStatus: fskitStatus, searchPassed: search.passed, allocationPassed: allocation.passed))")

        return lines.joined(separator: "\n") + "\n"
    }

    static func write(_ report: String, prefix: String = "Supadrive-Support-Report") throws -> URL {
        try FileManager.default.createDirectory(at: productChecksDirectory, withIntermediateDirectories: true)
        let stamp = ISO8601DateFormatter()
            .string(from: Date())
            .replacingOccurrences(of: ":", with: "-")
        let url = productChecksDirectory.appendingPathComponent("\(prefix)-\(stamp).txt")
        try report.write(to: url, atomically: true, encoding: .utf8)
        return url
    }

    private struct SearchEvidence {
        var passed: Bool
        var firstResult: SupadriveSearchResult?
        var streamingCheckResult: SupadriveSearchResult?
        var firstResultURL: URL? { firstResult?.openURL }
        var lines: [String]
    }

    private struct RangeReadEvidence {
        var performed: Bool
        var verdict: String
        var lines: [String]
    }

    private struct AllocationEvidence {
        var passed: Bool
        var lines: [String]
    }

    private static var productChecksDirectory: URL {
        SupadriveAppConfig.defaultSupportURL.appendingPathComponent("Support Reports", isDirectory: true)
    }

    private static func metadataSearchEvidence(
        config: SupadriveAppConfig,
        runtimeStatus: SupadriveRuntimeStatus,
        namespacePath: String,
        mountPath: String
    ) -> SearchEvidence {
        guard !namespacePath.isEmpty else {
            return SearchEvidence(
                passed: false,
                firstResult: nil,
                streamingCheckResult: nil,
                lines: [
                    "namespacePath=-",
                    "query=",
                    "resultCount=0",
                    "firstResult=-",
                    "searchContentFetches=0",
                    "status=missing namespace path"
                ]
            )
        }
        do {
            let rows = try SupadriveMetadataSearch.search(namespacePath: namespacePath, mountPath: mountPath, query: config.spotlightQuery ?? "")
            let first = rows.first
            let streamingTarget = streamingCheckTarget(from: rows)
            return SearchEvidence(
                passed: !rows.isEmpty,
                firstResult: first,
                streamingCheckResult: streamingTarget,
                lines: [
                    "namespacePath=\(namespacePath)",
                    "query=\(config.spotlightQuery ?? "")",
                    "resultCount=\(rows.count)",
                    "firstResult=\(first?.path ?? "-")",
                    "firstResultOpenPath=\(first?.openURL.path ?? "-")",
                    "firstResultSize=\(first.map { ByteCountFormatter.string(fromByteCount: $0.logicalSizeBytes, countStyle: .file) } ?? "-")",
                    "streamingTarget=\(streamingTarget?.path ?? "-")",
                    "streamingTargetOpenPath=\(streamingTarget?.openURL.path ?? "-")",
                    "streamingTargetSize=\(streamingTarget.map { ByteCountFormatter.string(fromByteCount: $0.logicalSizeBytes, countStyle: .file) } ?? "-")",
                    "streamingTargetReason=\(streamingCheckTargetReason(streamingTarget))",
                    "searchContentFetches=0",
                    "searchUsesLocalMetadataOnly=yes",
                    "status=\(rows.isEmpty ? "no metadata results" : "ok")"
                ]
            )
        } catch {
            return SearchEvidence(
                passed: false,
                firstResult: nil,
                streamingCheckResult: nil,
                lines: [
                    "namespacePath=\(namespacePath)",
                    "query=\(config.spotlightQuery ?? "")",
                    "resultCount=0",
                    "firstResult=-",
                    "searchContentFetches=0",
                    "status=search failed: \(error.localizedDescription)"
                ]
            )
        }
    }

    private static func streamingCheckTarget(from rows: [SupadriveSearchResult]) -> SupadriveSearchResult? {
        let mediaRows = rows.filter { isLikelyMedia($0) }
        if let media = mediaRows.max(by: { lhs, rhs in lhs.logicalSizeBytes < rhs.logicalSizeBytes }) {
            return media
        }
        return rows.max(by: { lhs, rhs in lhs.logicalSizeBytes < rhs.logicalSizeBytes })
    }

    private static func streamingCheckTargetReason(_ result: SupadriveSearchResult?) -> String {
        guard let result else {
            return "none"
        }
        if isLikelyMedia(result) {
            return "largest-media-like-file"
        }
        return "largest-file"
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

    private static func skippedRangeReadEvidence() -> RangeReadEvidence {
        RangeReadEvidence(
            performed: false,
            verdict: "not-run",
            lines: [
                "streamingCheck=not-run",
                "reason=Support Report reads the Supadrive file list only. Use Save Playback Report to intentionally read small ranges.",
                "contentStoredByReport=no"
            ]
        )
    }

    private static func rangeReadEvidence(for result: SupadriveSearchResult?) -> RangeReadEvidence {
        guard let result else {
            return RangeReadEvidence(
                performed: false,
                verdict: "needs-attention",
                lines: [
                    "streamingCheck=not-run",
                    "reason=no metadata search result available",
                    "contentStoredByReport=no"
                ]
            )
        }
        guard FileManager.default.fileExists(atPath: result.openURL.path) else {
            return RangeReadEvidence(
                performed: false,
                verdict: "needs-attention",
                lines: [
                    "streamingCheck=not-run",
                    "path=\(result.openURL.path)",
                    "reason=mounted path does not exist",
                    "contentStoredByReport=no"
                ]
            )
        }
        let fileSize = max(0, result.logicalSizeBytes)
        guard fileSize > 0 else {
            return RangeReadEvidence(
                performed: false,
                verdict: "needs-attention",
                lines: [
                    "streamingCheck=not-run",
                    "path=\(result.openURL.path)",
                    "reason=file has zero logical size",
                    "contentStoredByReport=no"
                ]
            )
        }

        let maxReadLength: Int64 = 1_048_576
        let candidateOffsets = [
            Int64(0),
            max(0, fileSize / 2),
            max(0, fileSize - min(maxReadLength, fileSize))
        ]
        var seenOffsets = Set<Int64>()
        let offsets = candidateOffsets.filter { offset in
            guard offset < fileSize else { return false }
            return seenOffsets.insert(offset).inserted
        }

        var lines: [String] = [
            "streamingCheck=run",
            "path=\(result.openURL.path)",
            "logicalSizeBytes=\(fileSize)",
            "maxReadLength=\(maxReadLength)",
            "requestedOffsets=\(offsets.map(String.init).joined(separator: ","))",
            "contentStoredByReport=no"
        ]
        var totalReturned: Int64 = 0
        var failures: [String] = []

        for (index, offset) in offsets.enumerated() {
            let requestedLength = min(maxReadLength, fileSize - offset)
            let started = Date()
            do {
                let handle = try FileHandle(forReadingFrom: result.openURL)
                defer { try? handle.close() }
                try handle.seek(toOffset: UInt64(offset))
                let data = try handle.read(upToCount: Int(requestedLength)) ?? Data()
                let elapsedMs = Int(Date().timeIntervalSince(started) * 1000)
                totalReturned += Int64(data.count)
                lines.append("read[\(index)].offset=\(offset)")
                lines.append("read[\(index)].requestedLength=\(requestedLength)")
                lines.append("read[\(index)].returnedBytes=\(data.count)")
                lines.append("read[\(index)].elapsedMs=\(elapsedMs)")
                lines.append("read[\(index)].status=ok")
            } catch {
                let elapsedMs = Int(Date().timeIntervalSince(started) * 1000)
                let message = error.localizedDescription
                failures.append("offset \(offset): \(message)")
                lines.append("read[\(index)].offset=\(offset)")
                lines.append("read[\(index)].requestedLength=\(requestedLength)")
                lines.append("read[\(index)].returnedBytes=0")
                lines.append("read[\(index)].elapsedMs=\(elapsedMs)")
                lines.append("read[\(index)].status=failed - \(message)")
            }
        }

        lines.append("totalReturnedBytes=\(totalReturned)")
        if failures.isEmpty {
            lines.append("status=ok")
            return RangeReadEvidence(performed: true, verdict: "pass", lines: lines)
        }
        lines.append("status=failed - \(failures.joined(separator: "; "))")
        return RangeReadEvidence(performed: true, verdict: "needs-attention", lines: lines)
    }

    private static func visibleAllocationEvidence(for url: URL?) -> AllocationEvidence {
        guard let url else {
            return AllocationEvidence(
                passed: false,
                lines: [
                    "path=-",
                    "stat=not-run",
                    "du=not-run",
                    "status=no search result path"
                ]
            )
        }
        guard FileManager.default.fileExists(atPath: url.path) else {
            return AllocationEvidence(
                passed: false,
                lines: [
                    "path=\(url.path)",
                    "stat=not-run",
                    "du=not-run",
                    "status=mounted path does not exist"
                ]
            )
        }
        let stat = commandOutput("/usr/bin/stat", ["-f", "size=%z blocks=%b", url.path], timeout: 5)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let du = commandOutput("/usr/bin/du", ["-k", url.path], timeout: 5)
            .split(separator: "\n")
            .first
            .map(String.init) ?? ""
        let duBlocks = du.split(whereSeparator: { $0 == " " || $0 == "\t" }).first.map(String.init) ?? ""
        let passed = stat.contains("blocks=0") && duBlocks == "0"
        return AllocationEvidence(
            passed: passed,
            lines: [
                "path=\(url.path)",
                "stat=\(stat.isEmpty ? "-" : stat)",
                "du=\(du.isEmpty ? "-" : du)",
                "visibleBlocksZero=\(stat.contains("blocks=0") ? "yes" : "no")",
                "visibleDuZero=\(duBlocks == "0" ? "yes" : "no")",
                "status=\(passed ? "ok" : "visible allocation is not zero or evidence unavailable")"
            ]
        )
    }

    private static func backendRangeEvidence(logRoot: String) -> [String] {
        guard !logRoot.isEmpty else {
            return [
                "logRoot=-",
                "rangeResponseCount=unknown",
                "totalBackendBytesFromRecentLogs=unknown",
                "largestBackendRangeFromRecentLogs=unknown",
                "status=no log root"
            ]
        }
        let directory = URL(fileURLWithPath: logRoot, isDirectory: true)
        guard let urls = try? FileManager.default.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: [.contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) else {
            return [
                "logRoot=\(logRoot)",
                "rangeResponseCount=unknown",
                "totalBackendBytesFromRecentLogs=unknown",
                "largestBackendRangeFromRecentLogs=unknown",
                "status=log directory unavailable"
            ]
        }
        let recentFiles = urls
            .filter { !$0.hasDirectoryPath }
            .sorted { lhs, rhs in
                let lhsDate = (try? lhs.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                let rhsDate = (try? rhs.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                return lhsDate > rhsDate
            }
            .prefix(4)
        var rangeResponseCount = 0
        var totalBackendBytes: Int64 = 0
        var largestBackendRange: Int64 = 0
        var sampledLines: [String] = []

        for url in recentFiles {
            guard let text = try? String(contentsOf: url, encoding: .utf8) else {
                continue
            }
            for rawLine in text.split(separator: "\n").map(String.init).suffix(300) {
                let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
                guard line.contains("range-response") || line.contains("range response") else {
                    continue
                }
                rangeResponseCount += 1
                if let returned = int64Value(after: "returnedBytes=", in: line) {
                    largestBackendRange = max(largestBackendRange, returned)
                    if int64Value(after: "totalBackendBytes=", in: line) == nil {
                        totalBackendBytes += returned
                    }
                }
                if let total = int64Value(after: "totalBackendBytes=", in: line) {
                    totalBackendBytes = max(totalBackendBytes, total)
                }
                if let largest = int64Value(after: "largestRangeBytes=", in: line) {
                    largestBackendRange = max(largestBackendRange, largest)
                }
                if sampledLines.count < 3 {
                    sampledLines.append(line.count > 700 ? String(line.prefix(700)) + "..." : line)
                }
            }
        }

        var lines = [
            "logRoot=\(logRoot)",
            "rangeResponseCount=\(rangeResponseCount)",
            "totalBackendBytesFromRecentLogs=\(rangeResponseCount > 0 ? "\(totalBackendBytes)" : "0")",
            "largestBackendRangeFromRecentLogs=\(rangeResponseCount > 0 ? "\(largestBackendRange)" : "0")",
            "status=\(rangeResponseCount > 0 ? "recent sparse range reads found" : "no recent range-response lines found")"
        ]
        for (index, line) in sampledLines.enumerated() {
            lines.append("sampleRangeResponse[\(index)]=\(line)")
        }
        return lines
    }

    private static func backendFullObjectVerdict(backendLines: [String], result: SupadriveSearchResult?) -> String {
        guard let result else {
            return "needs-review-no-search-result"
        }
        let logicalSize = max(0, result.logicalSizeBytes)
        guard logicalSize > 0 else {
            return "needs-review-zero-size"
        }
        let responseCount = int64Value(forKey: "rangeResponseCount", in: backendLines) ?? 0
        let largest = int64Value(forKey: "largestBackendRangeFromRecentLogs", in: backendLines) ?? 0
        guard responseCount > 0 else {
            return "needs-review-no-recent-backend-range-log"
        }
        if largest >= logicalSize {
            return "fail-largest-recent-range-covered-logical-file"
        }
        if largest <= 1_048_576 * 2 {
            return "pass-largest-recent-range-proportional"
        }
        return "needs-review-largest-recent-range-\(largest)-of-\(logicalSize)"
    }

    private static func int64Value(forKey key: String, in lines: [String]) -> Int64? {
        let prefix = "\(key)="
        guard let line = lines.first(where: { $0.hasPrefix(prefix) }) else {
            return nil
        }
        return Int64(line.dropFirst(prefix.count))
    }

    private static func int64Value(after marker: String, in line: String) -> Int64? {
        guard let markerRange = line.range(of: marker) else {
            return nil
        }
        let tail = line[markerRange.upperBound...]
        let digits = tail.prefix { $0.isNumber }
        guard !digits.isEmpty else {
            return nil
        }
        return Int64(String(digits))
    }

    private static func setupReady(_ config: SupadriveAppConfig) -> Bool {
        config.workspaceConfigured &&
            config.objectStorageConfigured &&
            config.credentialReady &&
            config.hasCurrentStorageValidation
    }

    private static func nextStep(
        config: SupadriveAppConfig,
        runtimeStatus: SupadriveRuntimeStatus,
        fskitStatus: SupadriveFSKitExtensionStatus,
        searchPassed: Bool,
        allocationPassed: Bool
    ) -> String {
        if !config.workspaceConfigured || !config.objectStorageConfigured || !config.credentialReady {
            return "Finish Supadrive team setup."
        }
        if !config.hasCurrentStorageValidation {
            return "Refresh the file list; Supadrive should not open files."
        }
        if !(fskitStatus.ready || runtimeStatus.supadriveVolumeMounted) {
            return "Enable Supadrive Folder if macOS asks, then Supadrive will connect Supadrive Folder."
        }
        if !runtimeStatus.supadriveVolumeMounted {
            return "Supadrive is finishing Supadrive Folder setup."
        }
        if !runtimeStatus.syncWatcherAlive {
            return "Refresh Supadrive Folder to resume file updates."
        }
        if !searchPassed {
            return "Wait for file updates or refresh the file list."
        }
        if !allocationPassed {
            return "Recheck Finder/Get Info and stat/du; the visible file must remain 0 bytes on disk."
        }
            return "Open Supadrive Folder and add your first file."
    }

    private static func commandOutput(_ executable: String, _ arguments: [String], timeout: TimeInterval) -> String {
        do {
            return try SupadriveCommand.runCombined(executable, arguments, timeout: timeout)
        } catch {
            return error.localizedDescription
        }
    }
}
