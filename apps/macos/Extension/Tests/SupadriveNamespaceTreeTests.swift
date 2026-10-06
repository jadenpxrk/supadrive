import Foundation

final class SupadriveRangeTestProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool {
        request.url?.host == "supadrive-range.test"
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard request.value(forHTTPHeaderField: "Range") == "bytes=2-5" else {
            fatalError("backend did not request the exact range")
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: 206, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Range": "bytes 2-5/8", "Content-Length": "4"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data([2, 3, 4, 5]))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

final class SupadriveChunkTestProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool {
        request.url?.host == "supadrive-chunk.test"
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let contents = request.url?.path == "/first" ? Data("abcd".utf8) : Data("ef".utf8)
        let range = request.value(forHTTPHeaderField: "Range")!.replacingOccurrences(of: "bytes=", with: "")
            .split(separator: "-").compactMap { Int($0) }
        guard range.count == 2, range[0] >= 0, range[1] < contents.count else {
            fatalError("invalid test chunk range")
        }
        let data = contents.subdata(in: range[0]..<(range[1] + 1))
        let response = HTTPURLResponse(url: request.url!, statusCode: 206, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Range": "bytes \(range[0])-\(range[1])/\(contents.count)",
                                                      "Content-Length": "\(data.count)"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

@main
struct SupadriveNamespaceTreeTests {
    static func main() {
        let namespace = SupadriveFSKitNamespaceConfig(
            schemaVersion: 1,
            workspace: "Cross Platform Test",
            deviceID: "ios-test",
            cacheRoot: nil,
            revision: 77,
            directories: [
                SupadriveFSKitDirectoryConfig(
                    itemID: "item-empty-folder",
                    version: 1,
                    path: "Supadrive Write Test",
                    modifiedTime: "2026-08-14T07:43:34Z"
                )
            ],
            files: []
        )

        let root = supadriveBuildNamespaceRoot(from: namespace)
        guard let directory = root.child(named: "Supadrive Write Test") else {
            fatalError("explicit empty directory is missing from the mounted namespace")
        }
        guard directory.type == .directory else {
            fatalError("explicit directory has the wrong item type")
        }
        guard directory.id.rawValue == supadriveStableID(for: "item:item-empty-folder") else {
            fatalError("explicit directory did not preserve its server item identity")
        }
        guard directory.directoryBacking?.itemID == "item-empty-folder" else {
            fatalError("explicit directory did not keep its server item ID for delete")
        }
        guard directory.remoteItemID == "item-empty-folder", directory.remoteVersion == 1 else {
            fatalError("explicit directory is missing remote identity for delete")
        }

        runPinCacheChecks()
        runStagedSizeOverlayChecks()
        runWriteManifestLoadChecks()
        runRangeBackendChecks()
        runSparseEditChecks()
        runRemoteReplacementChecks()
    }

    static func runRangeBackendChecks() {
        let manager = FileManager.default
        let dir = manager.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try! manager.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? manager.removeItem(at: dir) }
        let config = dir.appendingPathComponent("namespace.json")
        let cache = dir.appendingPathComponent("cache")
        // A regular file where the cache directory belongs reproduces an
        // unavailable cache without needing privileged permission changes.
        try! Data().write(to: cache)
        let originalConfig = ProcessInfo.processInfo.environment["SUPADRIVE_FSKIT_NAMESPACE_CONFIG"]
        setenv("SUPADRIVE_FSKIT_NAMESPACE_CONFIG", config.path, 1)
        defer {
            if let originalConfig {
                setenv("SUPADRIVE_FSKIT_NAMESPACE_CONFIG", originalConfig, 1)
            } else {
                unsetenv("SUPADRIVE_FSKIT_NAMESPACE_CONFIG")
            }
        }
        let fixedDate = Date(timeIntervalSince1970: 1_700_000_000)
        func writeNamespace(_ name: String) {
            let json: [String: Any] = [
                "schemaVersion": 1, "cacheRoot": cache.path,
                "files": [["path": "/\(name)", "logicalSizeBytes": 8,
                           "backendType": "presigned-url", "url": "https://supadrive-range.test/object"]]
            ]
            try! JSONSerialization.data(withJSONObject: json).write(to: config, options: [.atomic])
            try! manager.setAttributes([.modificationDate: fixedDate], ofItemAtPath: config.path)
        }
        writeNamespace("first")
        let backend = SupadriveFSKitRangeBackend()
        guard backend.currentRoot().child(named: "first") != nil else {
            fatalError("initial namespace did not load")
        }
        // Same length and mtime, different atomic replacement must still reload.
        writeNamespace("other")
        guard let item = backend.currentRoot().child(named: "other"),
              backend.currentRoot().child(named: "first") == nil else {
            fatalError("atomic namespace replacement was missed")
        }
        URLProtocol.registerClass(SupadriveRangeTestProtocol.self)
        defer { URLProtocol.unregisterClass(SupadriveRangeTestProtocol.self) }
        do {
            guard case .available(let data) = try backend.readAttempt(item: item, offset: 2, length: 4),
                  data == Data([2, 3, 4, 5]) else {
                fatalError("remote read did not return the requested bytes")
            }
        } catch {
            fatalError("an unavailable cache must not fail a successful read: \(error)")
        }
    }

    static func runRemoteReplacementChecks() {
        let manager = FileManager.default
        let dir = manager.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try! manager.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? manager.removeItem(at: dir) }
        let config = dir.appendingPathComponent("namespace.json")
        let originalConfig = ProcessInfo.processInfo.environment["SUPADRIVE_FSKIT_NAMESPACE_CONFIG"]
        setenv("SUPADRIVE_FSKIT_NAMESPACE_CONFIG", config.path, 1)
        defer {
            if let originalConfig {
                setenv("SUPADRIVE_FSKIT_NAMESPACE_CONFIG", originalConfig, 1)
            } else {
                unsetenv("SUPADRIVE_FSKIT_NAMESPACE_CONFIG")
            }
        }
        let json: [String: Any] = [
            "schemaVersion": 1, "workspace": "test", "revision": 7,
            "cacheRoot": dir.appendingPathComponent("cache").path,
            "files": [["fileID": "item-video", "version": 1, "path": "/video.mov",
                       "logicalSizeBytes": 10, "backendType": "chunked-s3", "uploadStatus": "uploading"]]
        ]
        try! JSONSerialization.data(withJSONObject: json).write(to: config)
        let backend = SupadriveFSKitRangeBackend()
        let original = backend.currentRoot().child(named: "video.mov")!
        let stagedURL = try! backend.prepareStagedFile(path: "/video.tmp")
        try! Data("edited".utf8).write(to: stagedURL)
        let replacement = SupadriveFSKitItem(
            id: supadriveStableID(for: "file:/video.tmp"), parentID: 2,
            name: "video.tmp", path: "/video.tmp", type: .file,
            size: 6, stagedURL: stagedURL, localOnly: true
        )
        try! backend.renameLocalItem(replacement, toName: "video.mov", path: "/video.mov", parentID: 2,
                                     replacing: original.backing)
        guard replacement.backing?.fileID == "item-video", !replacement.localOnly else {
            fatalError("atomic save lost the original file identity")
        }
        let manifest = try! supadriveLoadWriteManifest(from: dir.appendingPathComponent("WriteManifest.local.json"))
        guard manifest.files.count == 1,
              manifest.files[0].operation == "replace",
              manifest.files[0].itemID == "item-video",
              manifest.files[0].baseVersion == 1,
              manifest.files[0].path == "/video.mov" else {
            fatalError("atomic save was not queued as a versioned replacement")
        }
        try! supadriveUpdateWriteManifest(at: dir.appendingPathComponent("WriteManifest.local.json")) { manifest in
            let written = manifest.files.removeFirst()
            manifest.files.append(SupadriveFSKitWrittenFile(
                operation: "create", itemID: nil, parentItemID: written.parentItemID,
                baseRevision: 9, baseVersion: nil, idempotencyKey: nil,
                path: "/video (conflicted copy abc).mov", stagedPath: written.stagedPath,
                logicalSizeBytes: written.logicalSizeBytes, modifiedTime: written.modifiedTime,
                workspace: written.workspace, type: written.type
            ))
        }
        guard backend.currentRoot().child(named: "video.mov")?.backing?.fileID == "item-video",
              backend.currentRoot().child(named: "video (conflicted copy abc).mov")?.stagedURL == stagedURL else {
            fatalError("conflict copy did not become visible beside the original")
        }
    }

    static func runSparseEditChecks() {
        let manager = FileManager.default
        let dir = manager.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try! manager.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? manager.removeItem(at: dir) }
        let config = dir.appendingPathComponent("namespace.json")
        let originalConfig = ProcessInfo.processInfo.environment["SUPADRIVE_FSKIT_NAMESPACE_CONFIG"]
        setenv("SUPADRIVE_FSKIT_NAMESPACE_CONFIG", config.path, 1)
        defer {
            if let originalConfig { setenv("SUPADRIVE_FSKIT_NAMESPACE_CONFIG", originalConfig, 1) }
            else { unsetenv("SUPADRIVE_FSKIT_NAMESPACE_CONFIG") }
        }
        func writeNamespace(complete: Bool) {
            var chunks: [[String: Any]] = [[
                "index": 0, "offset": 0, "length": 4, "status": "available",
                "url": "https://supadrive-chunk.test/first", "key": "first"
            ]]
            if complete {
                chunks.append(["index": 1, "offset": 4, "length": 2, "status": "available",
                               "url": "https://supadrive-chunk.test/second", "key": "second"])
            }
            let json: [String: Any] = ["schemaVersion": 1, "revision": complete ? 3 : 1,
                "cacheRoot": dir.appendingPathComponent("cache").path,
                "files": [["fileID": "file-1", "version": 1, "path": "/video.mov",
                           "logicalSizeBytes": 6, "backendType": "chunked-s3",
                           "uploadStatus": complete ? "complete" : "uploading",
                           "chunkSizeBytes": 4, "chunks": chunks]]]
            try! JSONSerialization.data(withJSONObject: json).write(to: config, options: [.atomic])
        }
        writeNamespace(complete: false)
        URLProtocol.registerClass(SupadriveChunkTestProtocol.self)
        defer { URLProtocol.unregisterClass(SupadriveChunkTestProtocol.self) }
        let backend = SupadriveFSKitRangeBackend()
        let item = backend.currentRoot().child(named: "video.mov")!
        guard item.attributes.mode == 0o666 else { fatalError("chunked file is not writable") }
        guard (try? backend.writeStaged(item: item, contents: Data("Z".utf8), offset: 4)) == 1 else {
            fatalError("in-place edit was not staged")
        }
        guard case .available(let edited) = try! backend.readAttempt(item: item, offset: 4, length: 1),
              edited == Data("Z".utf8) else { fatalError("sparse edit was not visible before the source chunk arrived") }
        guard case .missing = try! backend.readAttempt(item: item, offset: 4, length: 2) else {
            fatalError("clean bytes in an unfinished chunk must wait")
        }
        writeNamespace(complete: true)
        let live = backend.currentItem(matching: item)!
        guard case .available(let combined) = try! backend.readAttempt(item: live, offset: 3, length: 3),
              combined == Data("dZf".utf8) else { fatalError("sparse edit did not merge with newly uploaded source bytes") }
        let manifest = try! supadriveLoadWriteManifest(from: dir.appendingPathComponent("WriteManifest.local.json"))
        guard manifest.files.count == 1, manifest.files[0].dirtyRanges?.count == 1,
              manifest.files[0].dirtyRanges?[0].start == 4,
              manifest.files[0].dirtyRanges?[0].end == 5 else {
            fatalError("sparse edit range was not persisted")
        }
        try! supadriveUpdateWriteManifest(at: dir.appendingPathComponent("WriteManifest.local.json")) { manifest in
            manifest.files[0].sparseReady = true
            manifest.files[0].dirtyRanges = [SupadriveFSKitDirtyRange(start: 4, end: 6)]
            manifest.files[0].snapshotPath = dir.appendingPathComponent("snapshot").path
        }
        let stagedFile = try! FileHandle(forUpdating: URL(fileURLWithPath: manifest.files[0].stagedPath))
        try! stagedFile.seek(toOffset: 5)
        try! stagedFile.write(contentsOf: Data("f".utf8))
        try! stagedFile.close()
        let preparedNamespace: [String: Any] = ["schemaVersion": 1, "revision": 4,
            "cacheRoot": dir.appendingPathComponent("cache").path,
            "files": [["fileID": "file-1", "version": 2, "path": "/video.mov",
                       "logicalSizeBytes": 6, "backendType": "chunked-s3",
                       "uploadStatus": "uploading", "chunkSizeBytes": 4,
                       "chunks": [["index": 0, "offset": 0, "length": 4, "status": "available",
                                   "url": "https://supadrive-chunk.test/first", "key": "first"]]]]]
        try! JSONSerialization.data(withJSONObject: preparedNamespace).write(to: config, options: [.atomic])
        let preparedItem = backend.currentItem(matching: item)!
        guard case .available(let stagedChunk) = try! backend.readAttempt(item: preparedItem, offset: 3, length: 3),
              stagedChunk == Data("dZf".utf8) else {
            fatalError("prepared replacement did not serve its materialized chunk while uploading")
        }
        guard (try? backend.writeStaged(item: item, contents: Data("Q".utf8), offset: 0)) == 1 else {
            fatalError("later in-place edit failed")
        }
        let queued = try! supadriveLoadWriteManifest(from: dir.appendingPathComponent("WriteManifest.local.json"))
        guard queued.files.count == 2, queued.files[0].sparseReady == true,
              queued.files[1].sparseReady != true,
              queued.files[1].dirtyRanges?.count == 2 else {
            fatalError("later edit replaced the in-flight sparse upload")
        }
    }

    static func runWriteManifestLoadChecks() {
        let fileManager = FileManager.default
        let dir = fileManager.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try! fileManager.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? fileManager.removeItem(at: dir) }
        let url = dir.appendingPathComponent("WriteManifest.local.json")

        let missing = try! supadriveLoadWriteManifest(from: url, fileManager: fileManager)
        guard missing.files.isEmpty else {
            fatalError("missing write manifest must load as empty")
        }

        try! Data("not-json".utf8).write(to: url)
        do {
            _ = try supadriveLoadWriteManifest(from: url, fileManager: fileManager)
            fatalError("corrupt write manifest must throw instead of wiping pending writes")
        } catch {}

        let valid = SupadriveFSKitWriteManifest(schemaVersion: 1, files: [])
        try! JSONEncoder().encode(valid).write(to: url)
        let loaded = try! supadriveLoadWriteManifest(from: url, fileManager: fileManager)
        guard loaded.schemaVersion == 1, loaded.files.isEmpty else {
            fatalError("valid write manifest must load")
        }

        DispatchQueue.concurrentPerform(iterations: 32) { index in
            try! supadriveUpdateWriteManifest(at: url) { manifest in
                manifest.files.append(SupadriveFSKitWrittenFile(
                    operation: "create", itemID: nil, parentItemID: nil, baseRevision: nil,
                    baseVersion: nil, idempotencyKey: "write-\(index)", path: "/file-\(index)",
                    stagedPath: "/staged-\(index)", logicalSizeBytes: 1, modifiedTime: "", workspace: "test", type: ""
                ))
            }
        }
        let concurrent = try! supadriveLoadWriteManifest(from: url)
        guard Set(concurrent.files.map(\.path)).count == 32 else {
            fatalError("concurrent filesystem queue updates lost files")
        }
    }

    static func runPinCacheChecks() {
        guard supadriveIsPathPinned("/Shoots/day1/a.mov", pinnedPaths: ["/Shoots"]) else {
            fatalError("pinned folder must cover its children")
        }
        guard supadriveIsPathPinned("/clip.mov", pinnedPaths: ["clip.mov"]) else {
            fatalError("pin matching must normalize paths")
        }
        guard !supadriveIsPathPinned("/Shoots2/a.mov", pinnedPaths: ["/Shoots"]) else {
            fatalError("pin prefix match must stop at a path boundary")
        }

        let pinnedFile = SupadriveFSKitFileConfig(
            fileID: nil,
            version: nil,
            path: "/Shoots/a.mov",
            logicalSizeBytes: 100,
            modifiedTime: nil,
            workspace: nil,
            source: nil,
            type: nil,
            backendType: "chunked-s3",
            url: nil,
            bucket: "bucket",
            region: nil,
            key: "objects/a.mov",
            endpoint: nil,
            tags: nil,
            uploadStatus: nil,
            chunkSizeBytes: nil,
            chunks: [SupadriveFSKitChunkConfig(
                index: 0,
                offset: 0,
                length: 10,
                bucket: "bucket",
                region: nil,
                key: "objects/a.mov.chunk-000000",
                endpoint: nil,
                url: nil,
                status: nil,
                uploadedAt: nil
            )]
        )
        let otherFile = SupadriveFSKitFileConfig(
            fileID: nil,
            version: nil,
            path: "/other.mov",
            logicalSizeBytes: 100,
            modifiedTime: nil,
            workspace: nil,
            source: nil,
            type: nil,
            backendType: "url",
            url: nil,
            bucket: "bucket",
            region: nil,
            key: "objects/other.mov",
            endpoint: nil,
            tags: nil,
            uploadStatus: nil,
            chunkSizeBytes: nil,
            chunks: nil
        )
        let pinNamespace = SupadriveFSKitNamespaceConfig(
            schemaVersion: 1,
            workspace: "Cross Platform Test",
            deviceID: "ios-test",
            cacheRoot: nil,
            revision: 1,
            directories: nil,
            files: [pinnedFile, otherFile]
        )
        let pinnedDirs = supadrivePinnedCacheDirectoryNames(namespace: pinNamespace, pinnedPaths: ["/Shoots"])
        let wholeDir = String(supadriveStableID(for: "bucket|objects/a.mov|/Shoots/a.mov"), radix: 16)
        let chunkDir = String(supadriveStableID(for: "bucket|objects/a.mov.chunk-000000|chunk|0"), radix: 16)
        guard pinnedDirs.contains(wholeDir), pinnedDirs.contains(chunkDir) else {
            fatalError("pinned cache directories must cover whole-file and chunk identities")
        }
        guard !pinnedDirs.contains(String(supadriveStableID(for: "bucket|objects/other.mov|/other.mov"), radix: 16)) else {
            fatalError("unpinned files must not be protected from eviction")
        }

        let now = Date()
        let cacheFiles = [
            SupadriveCacheFileState(directoryName: "pinned", fileName: "range-0-100.bin", sizeBytes: 100, modifiedAt: now.addingTimeInterval(-3_600 * 3)),
            SupadriveCacheFileState(directoryName: "old", fileName: "range-0-100.bin", sizeBytes: 100, modifiedAt: now.addingTimeInterval(-3_600 * 2)),
            SupadriveCacheFileState(directoryName: "new", fileName: "range-0-100.bin", sizeBytes: 100, modifiedAt: now.addingTimeInterval(-3_600))
        ]
        let plan = supadriveCacheEvictionPlan(
            files: cacheFiles,
            pinnedDirectoryNames: ["pinned"],
            cacheSizeBytes: 250,
            incomingBytes: 50
        )
        guard plan.fits, plan.victims.count == 1, plan.victims.first?.directoryName == "old" else {
            fatalError("eviction must remove the oldest unpinned range file first")
        }
        let fullPlan = supadriveCacheEvictionPlan(
            files: cacheFiles,
            pinnedDirectoryNames: ["pinned"],
            cacheSizeBytes: 100,
            incomingBytes: 50
        )
        guard !fullPlan.fits, fullPlan.victims.allSatisfy({ $0.directoryName != "pinned" }) else {
            fatalError("eviction must never delete pinned range files")
        }

        runCoveringRangeCacheChecks()
    }

    static func runCoveringRangeCacheChecks() {
        guard supadriveParseRangeCacheName("range-0-8388608.bin")?.offset == 0,
              supadriveParseRangeCacheName("range-0-8388608.bin")?.length == 8_388_608 else {
            fatalError("prefetch piece names must parse")
        }
        guard supadriveParseRangeCacheName("notes.txt") == nil else {
            fatalError("non-range cache files must be ignored")
        }
        let cover = supadriveCoveringRangeName(
            names: ["range-0-8388608.bin", "range-8388608-8388608.bin"],
            offset: 0,
            length: 4096
        )
        guard cover?.name == "range-0-8388608.bin", cover?.fileOffset == 0 else {
            fatalError("an 8 MiB prefetch piece must cover a 4 KiB Finder read")
        }
        guard supadriveCoveringRangeName(
            names: ["range-0-8388608.bin"],
            offset: 8_388_608,
            length: 4096
        ) == nil else {
            fatalError("a piece must not cover reads past its end")
        }
        let data = Data((0..<16).map { UInt8($0) })
        guard supadriveCoveringRangeSlice(
            offset: 4,
            length: 4,
            fileOffset: 0,
            fileLength: 16,
            data: data
        ) == Data([4, 5, 6, 7]) else {
            fatalError("covering slice must return the requested bytes")
        }

        guard supadriveParseHTTPRangeHeader("bytes=0-4095")?.length == 4096 else {
            fatalError("HTTP range header must parse inclusive end")
        }
        let object = Data((0..<16).map { UInt8($0) })
        guard supadriveHTTPRangeBody(status: 206, body: Data([4, 5, 6, 7]), rangeHeader: "bytes=4-7", contentRange: "bytes 4-7/8") == Data([4, 5, 6, 7]) else {
            fatalError("206 body of the requested length is already the slice")
        }
        guard supadriveHTTPRangeBody(status: 200, body: object, rangeHeader: "bytes=4-7") == Data([4, 5, 6, 7]) else {
            fatalError("200 whole-object body must be sliced to the Range")
        }
        guard supadriveHTTPRangeBody(status: 200, body: Data([1, 2]), rangeHeader: "bytes=0-4095") == nil else {
            fatalError("short object must not be treated as a valid range")
        }
        guard supadriveHTTPRangeBody(status: 200, body: Data([0, 1, 2, 3]), rangeHeader: "bytes=4-7") == nil else {
            fatalError("a full response of the requested length must not masquerade as a nonzero range")
        }
        guard supadriveHTTPRangeBody(status: 206, body: Data([0, 1, 2, 3]), rangeHeader: "bytes=4-7", contentRange: "bytes 0-3/8") == nil else {
            fatalError("a response for the wrong offset must not be served or cached")
        }
        guard supadriveHTTPRangeBody(status: 206, body: Data([4, 5]), rangeHeader: "bytes=4-7", contentRange: "bytes 4-7/8") == nil else {
            fatalError("a truncated response must not be served or cached")
        }
        guard supadriveParseHTTPRangeHeader("bytes=0-9223372036854775807") == nil,
              supadriveHTTPRangeBody(status: 200, body: object, rangeHeader: "bytes=9223372036854775807-9223372036854775807") == nil else {
            fatalError("unrepresentable ranges must fail without integer overflow")
        }
    }

    static func runStagedSizeOverlayChecks() {
        guard supadriveOverlayStagedSize(namespaceSize: 53_477_376, stagedSize: 157_575_883) == 157_575_883 else {
            fatalError("a larger staged copy must win over a truncated namespace size")
        }
        guard supadriveOverlayStagedSize(namespaceSize: 157_575_883, stagedSize: 53_477_376) == 157_575_883 else {
            fatalError("namespace size must win when it is already complete")
        }

        let staged = FileManager.default.temporaryDirectory.appendingPathComponent("supadrive-staged-range.mp4")
        try! Data((0..<32).map { UInt8($0) }).write(to: staged)
        defer { try? FileManager.default.removeItem(at: staged) }
        guard try! supadriveReadFileRange(url: staged, offset: 8, length: 4) == Data([8, 9, 10, 11]) else {
            fatalError("staged video reads must be range reads, not the whole file")
        }
    }
}
