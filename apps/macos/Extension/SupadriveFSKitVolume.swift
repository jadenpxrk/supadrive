import FSKit
import Foundation
import OSLog

final class SupadriveFSKitVolumeProbe: FSVolume, FSVolume.Operations, FSVolume.ReadWriteOperations, FSVolume.XattrOperations {
    private static let virtualVolumeBytes: UInt64 = 1_125_899_906_842_624 // 1 PiB
    private static let virtualBlockSize: UInt64 = 4096
    private let backend: SupadriveFSKitRangeBackend

    var maximumLinkCount: Int { 1 }
    var maximumNameLength: Int { 255 }
    var restrictsOwnershipChanges: Bool { true }
    var truncatesLongNames: Bool { false }
    var maximumFileSize: UInt64 { UInt64.max }
    var maximumXattrSize: Int { 64 * 1024 }
    var supportedVolumeCapabilities: FSVolume.SupportedCapabilities { supadriveSupportedCapabilities() }
    var volumeStatistics: FSStatFSResult {
        let stats = FSStatFSResult(fileSystemTypeName: "supadrive")
        stats.blockSize = Int(Self.virtualBlockSize)
        stats.ioSize = 1_048_576
        stats.totalBytes = Self.virtualVolumeBytes
        stats.availableBytes = Self.virtualVolumeBytes
        stats.freeBytes = Self.virtualVolumeBytes
        stats.usedBytes = 0
        stats.totalBlocks = Self.virtualVolumeBytes / Self.virtualBlockSize
        stats.availableBlocks = stats.totalBlocks
        stats.freeBlocks = stats.totalBlocks
        stats.usedBlocks = 0
        stats.totalFiles = 1_000_000_000
        stats.freeFiles = 1_000_000_000
        return stats
    }

    convenience init() {
        self.init(volumeName: "Supadrive")
    }

    convenience init(volumeName: String) {
        self.init(
            volumeID: FSVolume.Identifier(),
            volumeName: FSFileName(string: volumeName)
        )
    }

    override init(volumeID: FSVolume.Identifier, volumeName: FSFileName) {
        self.backend = SupadriveFSKitRangeBackend()
        super.init(volumeID: volumeID, volumeName: volumeName)
    }

    init(volumeID: FSVolume.Identifier, volumeName: FSFileName, backend: SupadriveFSKitRangeBackend) {
        self.backend = backend
        super.init(volumeID: volumeID, volumeName: volumeName)
    }

    func mount(options: FSTaskOptions, replyHandler reply: @escaping (Error?) -> Void) {
        reply(nil)
    }

    func unmount(replyHandler reply: @escaping () -> Void) {
        reply()
    }

    func synchronize(flags: FSSyncFlags, replyHandler reply: @escaping (Error?) -> Void) {
        reply(nil)
    }

    func getAttributes(
        _ desiredAttributes: FSItem.GetAttributesRequest,
        of item: FSItem,
        replyHandler reply: @escaping (FSItem.Attributes?, Error?) -> Void
    ) {
        guard let supadriveItem = item as? SupadriveFSKitItem else {
            reply(nil, POSIXError(.EINVAL))
            return
        }

        let liveItem = backend.currentItem(matching: supadriveItem) ?? supadriveItem
        reply(liveItem.attributes, nil)
    }

    func setAttributes(
        _ newAttributes: FSItem.SetAttributesRequest,
        on item: FSItem,
        replyHandler reply: @escaping (FSItem.Attributes?, Error?) -> Void
    ) {
        guard let supadriveItem = item as? SupadriveFSKitItem else {
            reply(nil, POSIXError(.EINVAL))
            return
        }

        do {
            let attributes = try backend.setLocalAttributes(
                item: supadriveItem,
                newAttributes: newAttributes
            )
            reply(attributes, nil)
        } catch {
            reply(nil, error)
        }
    }

    func lookupItem(
        named name: FSFileName,
        inDirectory directory: FSItem,
        replyHandler reply: @escaping (FSItem?, FSFileName?, Error?) -> Void
    ) {
        guard let directory = directory as? SupadriveFSKitItem,
              let liveDirectory = backend.currentItem(matching: directory),
              liveDirectory.type == .directory else {
            reply(nil, nil, POSIXError(.ENOTDIR))
            return
        }
        backend.debugVolumeOperation("lookup directory=\(directory.path) live=\(liveDirectory.path) name=\(name.string ?? "<nonutf8>") children=\(liveDirectory.children.map { $0.name }.joined(separator: ","))")
        guard let childName = name.string, let item = liveDirectory.child(named: childName) else {
            reply(nil, nil, POSIXError(.ENOENT))
            return
        }

        reply(item, name, nil)
    }

    func reclaimItem(_ item: FSItem, replyHandler reply: @escaping (Error?) -> Void) {
        reply(nil)
    }

    func readSymbolicLink(_ item: FSItem, replyHandler reply: @escaping (FSFileName?, Error?) -> Void) {
        reply(nil, POSIXError(.EINVAL))
    }

    func createItem(
        named name: FSFileName,
        type: FSItem.ItemType,
        inDirectory directory: FSItem,
        attributes newAttributes: FSItem.SetAttributesRequest,
        replyHandler reply: @escaping (FSItem?, FSFileName?, Error?) -> Void
    ) {
        guard let directory = directory as? SupadriveFSKitItem,
              let liveDirectory = backend.currentItem(matching: directory),
              liveDirectory.type == .directory else {
            reply(nil, nil, POSIXError(.ENOTDIR))
            return
        }
        guard let childName = name.string, !childName.isEmpty, liveDirectory.child(named: childName) == nil else {
            reply(nil, nil, POSIXError(.EEXIST))
            return
        }

        let childPath = liveDirectory.path == "/" ? "/\(childName)" : "\(liveDirectory.path)/\(childName)"
        do {
            if type == .directory {
                try backend.prepareLocalDirectory(path: childPath)
                let item = SupadriveFSKitItem(
                    id: supadriveStableID(for: "local-dir:\(childPath)"),
                    parentID: liveDirectory.id.rawValue,
                    name: childName,
                    path: childPath,
                    type: .directory,
                    modifiedTime: timespec(tv_sec: Int(Date().timeIntervalSince1970), tv_nsec: 0),
                    localOnly: true
                )
                liveDirectory.children.append(item)
                liveDirectory.children.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
                reply(item, name, nil)
                return
            }
            guard type == .file else {
                reply(nil, nil, POSIXError(.EROFS))
                return
            }
            let stagedURL = try backend.prepareStagedFile(path: childPath)
            let item = SupadriveFSKitItem(
                id: supadriveStableID(for: "file:\(childPath)"),
                parentID: liveDirectory.id.rawValue,
                name: childName,
                path: childPath,
                type: .file,
                size: 0,
                modifiedTime: timespec(tv_sec: Int(Date().timeIntervalSince1970), tv_nsec: 0),
                flagsOverride: (supadriveIsVolumeIconName(childName)
                    || supadriveIsAppleDoubleName(childName)
                    || supadriveIsFinderDesktopServicesName(childName))
                    ? supadriveUFHidden
                    : nil,
                stagedURL: stagedURL,
                localOnly: true
            )
            if supadriveIsVolumeIconName(childName), liveDirectory.path == "/" {
                backend.applyCustomIconMetadata(to: liveDirectory)
            }
            liveDirectory.children.append(item)
            liveDirectory.children.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
            reply(item, name, nil)
        } catch {
            supadriveFSKitLogger.error("supadrive-fskit staged create failed name=\(childName, privacy: .public) error=\(String(describing: error), privacy: .public)")
            reply(nil, nil, error)
        }
    }

    func createSymbolicLink(
        named name: FSFileName,
        inDirectory directory: FSItem,
        attributes newAttributes: FSItem.SetAttributesRequest,
        linkContents contents: FSFileName,
        replyHandler reply: @escaping (FSItem?, FSFileName?, Error?) -> Void
    ) {
        reply(nil, nil, POSIXError(.EROFS))
    }

    func createLink(
        to item: FSItem,
        named name: FSFileName,
        inDirectory directory: FSItem,
        replyHandler reply: @escaping (FSFileName?, Error?) -> Void
    ) {
        reply(nil, POSIXError(.EROFS))
    }

    func removeItem(
        _ item: FSItem,
        named name: FSFileName,
        fromDirectory directory: FSItem,
        replyHandler reply: @escaping (Error?) -> Void
    ) {
        guard let directory = directory as? SupadriveFSKitItem,
              let liveDirectory = backend.currentItem(matching: directory),
              liveDirectory.type == .directory,
              let childName = name.string,
              let liveItem = liveDirectory.child(named: childName) else {
            reply(POSIXError(.ENOENT))
            return
        }
        do {
            try backend.deleteItemTree(liveItem)
            liveDirectory.children.removeAll { $0.name.caseInsensitiveCompare(childName) == .orderedSame }
            liveDirectory.modifiedTime = timespec(tv_sec: Int(Date().timeIntervalSince1970), tv_nsec: 0)
            reply(nil)
        } catch {
            supadriveFSKitLogger.error("supadrive-fskit local remove failed path=\(liveItem.path, privacy: .public) error=\(String(describing: error), privacy: .public)")
            reply(error)
        }
    }

    func renameItem(
        _ item: FSItem,
        inDirectory sourceDirectory: FSItem,
        named sourceName: FSFileName,
        to destinationName: FSFileName,
        inDirectory destinationDirectory: FSItem,
        overItem: FSItem?,
        replyHandler reply: @escaping (FSFileName?, Error?) -> Void
    ) {
        guard let sourceDirectory = sourceDirectory as? SupadriveFSKitItem,
              let destinationDirectory = destinationDirectory as? SupadriveFSKitItem,
              let liveSourceDirectory = backend.currentItem(matching: sourceDirectory),
              let liveDestinationDirectory = backend.currentItem(matching: destinationDirectory),
              liveSourceDirectory.type == .directory,
              liveDestinationDirectory.type == .directory,
              let sourceName = sourceName.string,
              let destinationName = destinationName.string,
              !destinationName.isEmpty,
              let liveItem = liveSourceDirectory.child(named: sourceName) else {
            reply(nil, POSIXError(.ENOENT))
            return
        }
        guard liveItem.canModifyLocalTree else {
            reply(nil, POSIXError(.EROFS))
            return
        }

        let existingDestination = liveDestinationDirectory.child(named: destinationName)
        if let existingDestination {
            let replacingRemoteFile = liveItem.type == .file && existingDestination.type == .file
                && existingDestination.backing != nil && existingDestination.stagedURL == nil
            guard existingDestination.canModifyLocalTree || replacingRemoteFile else {
                reply(nil, POSIXError(.EROFS))
                return
            }
            do {
                try backend.removeLocalItem(existingDestination)
                liveDestinationDirectory.children.removeAll { $0.name.caseInsensitiveCompare(destinationName) == .orderedSame }
            } catch {
                supadriveFSKitLogger.error("supadrive-fskit rename remove destination failed path=\(existingDestination.path, privacy: .public) error=\(String(describing: error), privacy: .public)")
                reply(nil, error)
                return
            }
        } else if overItem != nil {
            reply(nil, POSIXError(.ENOENT))
            return
        }

        let destinationPath = liveDestinationDirectory.path == "/" ? "/\(destinationName)" : "\(liveDestinationDirectory.path)/\(destinationName)"
        do {
            liveSourceDirectory.children.removeAll { $0.name.caseInsensitiveCompare(sourceName) == .orderedSame }
            try backend.renameLocalItem(
                liveItem,
                toName: destinationName,
                path: destinationPath,
                parentID: liveDestinationDirectory.id.rawValue,
                replacing: existingDestination?.backing
            )
            liveDestinationDirectory.children.append(liveItem)
            liveDestinationDirectory.children.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
            liveSourceDirectory.modifiedTime = timespec(tv_sec: Int(Date().timeIntervalSince1970), tv_nsec: 0)
            liveDestinationDirectory.modifiedTime = liveSourceDirectory.modifiedTime
            reply(FSFileName(string: destinationName), nil)
        } catch {
            supadriveFSKitLogger.error("supadrive-fskit local rename failed source=\(liveItem.path, privacy: .public) destination=\(destinationPath, privacy: .public) error=\(String(describing: error), privacy: .public)")
            reply(nil, error)
        }
    }

    func enumerateDirectory(
        _ directory: FSItem,
        startingAt cookie: FSDirectoryCookie,
        verifier: FSDirectoryVerifier,
        attributes: FSItem.GetAttributesRequest?,
        packer: FSDirectoryEntryPacker,
        replyHandler reply: @escaping (FSDirectoryVerifier, Error?) -> Void
    ) {
        guard let directory = directory as? SupadriveFSKitItem,
              let liveDirectory = backend.currentItem(matching: directory),
              liveDirectory.type == .directory else {
            reply(FSDirectoryVerifier(rawValue: 1), POSIXError(.ENOTDIR))
            return
        }
        let visibleChildren = liveDirectory.visibleChildren
        backend.debugVolumeOperation("enumerate directory=\(directory.path) live=\(liveDirectory.path) cookie=\(cookie.rawValue) verifier=\(verifier.rawValue) children=\(visibleChildren.map { $0.name }.joined(separator: ",")) hiddenSidecars=\(liveDirectory.children.count - visibleChildren.count)")

        let startIndex = Int(cookie.rawValue)
        for (index, item) in visibleChildren.enumerated().dropFirst(startIndex) {
            let nextCookie = UInt64(index + 1)
            let didPack = packSupadriveFileEntry(
                name: FSFileName(string: item.name),
                itemID: item.id,
                itemType: item.type,
                nextCookie: nextCookie,
                attributes: item.attributes,
                packer: packer
            )
            if !didPack {
                break
            }
        }

        reply(backend.currentDirectoryVerifier(), nil)
    }

    func activate(options: FSTaskOptions, replyHandler reply: @escaping (FSItem?, Error?) -> Void) {
        backend.ensureVolumeBranding()
        reply(backend.currentRoot(), nil)
    }

    func deactivate(options: FSDeactivateOptions, replyHandler reply: @escaping (Error?) -> Void) {
        reply(nil)
    }

    func getXattr(
        named name: FSFileName,
        of item: FSItem,
        replyHandler reply: @escaping (Data?, Error?) -> Void
    ) {
        guard let supadriveItem = item as? SupadriveFSKitItem else {
            reply(nil, POSIXError(.EINVAL))
            return
        }
        let liveItem = backend.currentItem(matching: supadriveItem) ?? supadriveItem
        guard let attrName = name.string else {
            reply(nil, POSIXError(.EINVAL))
            return
        }
        guard let value = liveItem.xattrs[attrName] else {
            reply(nil, POSIXError(.ENOATTR))
            return
        }
        reply(value, nil)
    }

    func setXattr(
        named name: FSFileName,
        to value: Data?,
        on item: FSItem,
        policy: FSVolume.SetXattrPolicy,
        replyHandler reply: @escaping (Error?) -> Void
    ) {
        guard let supadriveItem = item as? SupadriveFSKitItem else {
            reply(POSIXError(.EINVAL))
            return
        }
        let liveItem = backend.currentItem(matching: supadriveItem) ?? supadriveItem
        guard let attrName = name.string else {
            reply(POSIXError(.EINVAL))
            return
        }
        do {
            try backend.setXattr(
                named: attrName,
                value: value,
                on: liveItem,
                policy: policy
            )
            reply(nil)
        } catch {
            reply(error)
        }
    }

    func listXattrs(
        of item: FSItem,
        replyHandler reply: @escaping ([FSFileName]?, Error?) -> Void
    ) {
        guard let supadriveItem = item as? SupadriveFSKitItem else {
            reply(nil, POSIXError(.EINVAL))
            return
        }
        let liveItem = backend.currentItem(matching: supadriveItem) ?? supadriveItem
        let names = liveItem.xattrs.keys.sorted().map { FSFileName(string: $0) }
        reply(names, nil)
    }

    func read(
        from item: FSItem,
        at offset: off_t,
        length: Int,
        into buffer: FSMutableFileDataBuffer,
        replyHandler reply: @escaping (Int, Error?) -> Void
    ) {
        guard let staleItem = item as? SupadriveFSKitItem,
              let supadriveItem = backend.currentItem(matching: staleItem),
              supadriveItem.type == .file else {
            reply(0, POSIXError(.EINVAL))
            return
        }

        let remaining = max(0, Int64(supadriveItem.size) - Int64(offset))
        let bytesToRead = max(0, min(length, Int(remaining)))
        guard bytesToRead > 0 else {
            reply(0, nil)
            return
        }

        // The reply stays pending while a progressive range is still uploading,
        // and the backend work happens off this callback thread.
        backend.readProgressively(
            item: supadriveItem,
            offset: offset,
            length: bytesToRead
        ) { result in
            switch result {
            case .success(let data):
                guard data.count <= bytesToRead else {
                    reply(0, POSIXError(.EIO))
                    return
                }

                buffer.withUnsafeMutableBytes { rawBufferPointer in
                    guard let baseAddress = rawBufferPointer.baseAddress else {
                        return
                    }
                    data.copyBytes(to: baseAddress.assumingMemoryBound(to: UInt8.self), count: data.count)
                }
                reply(data.count, nil)
            case .failure(let error):
                // Tests can still opt into a wait timeout; production waits
                // until the range exists or the backend returns a real error.
                let replyError: Error = error is SupadriveProgressiveReadError ? POSIXError(.ETIMEDOUT) : error
                supadriveFSKitLogger.error("supadrive-fskit read failed item=\(supadriveItem.name, privacy: .public) offset=\(Int64(offset), privacy: .public) length=\(bytesToRead, privacy: .public) error=\(String(describing: error), privacy: .public)")
                reply(0, replyError)
            }
        }
    }

    func write(
        contents: Data,
        to item: FSItem,
        at offset: off_t,
        replyHandler reply: @escaping (Int, Error?) -> Void
    ) {
        guard let supadriveItem = item as? SupadriveFSKitItem, supadriveItem.type == .file else {
            reply(0, POSIXError(.EINVAL))
            return
        }
        do {
            let written = try backend.writeStaged(item: supadriveItem, contents: contents, offset: offset)
            reply(written, nil)
        } catch {
            supadriveFSKitLogger.error("supadrive-fskit write failed path=\(supadriveItem.path, privacy: .public) offset=\(Int64(offset), privacy: .public) length=\(contents.count, privacy: .public) error=\(String(describing: error), privacy: .public)")
            reply(0, error)
        }
    }
}
