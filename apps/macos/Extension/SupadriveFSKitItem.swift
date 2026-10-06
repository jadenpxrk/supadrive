import FSKit
import Foundation
import OSLog

final class SupadriveFSKitItem: FSItem {
    let id: FSItem.Identifier
    var parentID: FSItem.Identifier
    var name: String
    var path: String
    let type: FSItem.ItemType
    var size: UInt64
    var modifiedTime: timespec
    var accessTime: timespec
    var changeTime: timespec
    var birthTime: timespec
    var modeOverride: UInt32?
    var flagsOverride: UInt32?
    var xattrs: [String: Data] = [:]
    var backing: SupadriveFSKitFileConfig?
    var directoryBacking: SupadriveFSKitDirectoryConfig?
    var stagedURL: URL?
    var dirtyRanges: [SupadriveFSKitDirtyRange]?
    var localOnly: Bool
    var children: [SupadriveFSKitItem]

    init(
        id: UInt64,
        parentID: UInt64,
        name: String,
        path: String,
        type: FSItem.ItemType,
        size: UInt64 = 0,
        modifiedTime: timespec = timespec(tv_sec: 1_715_000_000, tv_nsec: 0),
        accessTime: timespec? = nil,
        changeTime: timespec? = nil,
        birthTime: timespec? = nil,
        modeOverride: UInt32? = nil,
        flagsOverride: UInt32? = nil,
        xattrs: [String: Data] = [:],
        backing: SupadriveFSKitFileConfig? = nil,
        directoryBacking: SupadriveFSKitDirectoryConfig? = nil,
        stagedURL: URL? = nil,
        dirtyRanges: [SupadriveFSKitDirtyRange]? = nil,
        localOnly: Bool = false,
        children: [SupadriveFSKitItem] = []
    ) {
        self.id = FSItem.Identifier(rawValue: id) ?? .invalid
        self.parentID = FSItem.Identifier(rawValue: parentID) ?? .invalid
        self.name = name
        self.path = path
        self.type = type
        self.size = size
        self.modifiedTime = modifiedTime
        self.accessTime = accessTime ?? modifiedTime
        self.changeTime = changeTime ?? modifiedTime
        self.birthTime = birthTime ?? modifiedTime
        self.modeOverride = modeOverride
        self.flagsOverride = flagsOverride
        self.xattrs = xattrs
        self.backing = backing
        self.directoryBacking = directoryBacking
        self.stagedURL = stagedURL
        self.dirtyRanges = dirtyRanges
        self.localOnly = localOnly
        self.children = children
        super.init()
    }

    var remoteItemID: String? {
        backing?.fileID ?? directoryBacking?.itemID
    }

    var remoteVersion: Int64? {
        backing?.version ?? directoryBacking?.version
    }

    var attributes: FSItem.Attributes {
        let attributes = FSItem.Attributes()
        attributes.type = type
        attributes.uid = getuid()
        attributes.gid = getgid()
        if let modeOverride {
            attributes.mode = modeOverride
        } else if type == .directory {
            attributes.mode = 0o777
        } else if stagedURL != nil {
            attributes.mode = 0o666
        } else if type == .file && backing?.backendType == "chunked-s3" {
            attributes.mode = 0o666
        } else {
            attributes.mode = 0o444
        }
        attributes.flags = flagsOverride ?? 0
        attributes.linkCount = type == .directory ? UInt32(2 + visibleChildren.filter { $0.type == .directory }.count) : 1
        attributes.size = size
        attributes.allocSize = stagedURL == nil ? 0 : size
        attributes.fileID = id
        attributes.parentID = parentID
        attributes.accessTime = accessTime
        attributes.modifyTime = modifiedTime
        attributes.changeTime = changeTime
        attributes.birthTime = birthTime
        return attributes
    }

    func child(named childName: String) -> SupadriveFSKitItem? {
        children.first { $0.name.caseInsensitiveCompare(childName) == .orderedSame }
    }

    var isAppleDoubleSidecar: Bool {
        supadriveIsAppleDoublePath(path)
    }

    var isHiddenVolumeMeta: Bool {
        supadriveIsHiddenVolumeMetaPath(path)
    }

    var visibleChildren: [SupadriveFSKitItem] {
        // Keep .VolumeIcon.icns in readdir so Icon Services can discover it.
        // UF_HIDDEN still hides it from normal Finder folder views.
        children.filter { !$0.isAppleDoubleSidecar }
    }

    var canModifyLocally: Bool {
        localOnly || stagedURL != nil
    }

    var canModifyLocalTree: Bool {
        canModifyLocally && children.allSatisfy(\.canModifyLocalTree)
    }

    func flattened() -> [SupadriveFSKitItem] {
        [self] + children.flatMap { $0.flattened() }
    }

    func rename(toName newName: String, path newPath: String, parentID newParentID: UInt64) {
        let oldPath = path
        name = newName
        path = newPath
        parentID = FSItem.Identifier(rawValue: newParentID) ?? .invalid
        modifiedTime = timespec(tv_sec: Int(Date().timeIntervalSince1970), tv_nsec: 0)
        changeTime = modifiedTime
        for child in children {
            let childPath: String
            if oldPath == "/" {
                childPath = newPath == "/" ? "/\(child.name)" : "\(newPath)/\(child.name)"
            } else {
                childPath = child.path.replacingOccurrences(of: oldPath + "/", with: newPath + "/", options: [.anchored])
            }
            child.rename(toName: child.name, path: childPath, parentID: id.rawValue)
        }
    }
}

func supadriveBuildNamespaceRoot(from namespace: SupadriveFSKitNamespaceConfig) -> SupadriveFSKitItem {
    let defaultTimestamp = timespec(tv_sec: 1_715_000_000, tv_nsec: 0)
    let root = SupadriveFSKitItem(
        id: 2,
        parentID: 2,
        name: ".",
        path: "/",
        type: .directory,
        modifiedTime: defaultTimestamp
    )
    var directories: [String: SupadriveFSKitItem] = ["/": root]

    for configuredDirectory in (namespace.directories ?? []).sorted(by: {
        supadriveNormalizePath($0.path).split(separator: "/").count
            < supadriveNormalizePath($1.path).split(separator: "/").count
    }) {
        let components = supadriveNormalizePath(configuredDirectory.path)
            .split(separator: "/")
            .map(String.init)
        guard !components.isEmpty else {
            continue
        }

        var parentPath = "/"
        var parent = root
        for (index, directoryName) in components.enumerated() {
            let childPath = parentPath == "/" ? "/\(directoryName)" : "\(parentPath)/\(directoryName)"
            if let existing = directories[childPath] {
                parent = existing
                parentPath = childPath
                continue
            }
            let isConfiguredDirectory = index == components.count - 1
            let directory = SupadriveFSKitItem(
                id: supadriveStableID(
                    for: isConfiguredDirectory ? "item:\(configuredDirectory.itemID)" : "dir:\(childPath)"
                ),
                parentID: parent.id.rawValue,
                name: directoryName,
                path: childPath,
                type: .directory,
                modifiedTime: isConfiguredDirectory
                    ? supadriveTimespec(from: configuredDirectory.modifiedTime)
                    : defaultTimestamp,
                directoryBacking: isConfiguredDirectory ? configuredDirectory : nil
            )
            parent.children.append(directory)
            directories[childPath] = directory
            parent = directory
            parentPath = childPath
        }
    }

    for file in namespace.files {
        let normalizedPath = supadriveNormalizePath(file.path)
        let components = normalizedPath
            .split(separator: "/")
            .map(String.init)
        guard let fileName = components.last, !fileName.isEmpty else {
            continue
        }
        guard !supadriveIsAppleDoublePath(normalizedPath),
              !supadriveIsFinderDesktopServicesName(fileName) else {
            continue
        }

        var parentPath = "/"
        var parent = root
        if components.count > 1 {
            for directoryName in components.dropLast() {
                let childPath = parentPath == "/" ? "/\(directoryName)" : "\(parentPath)/\(directoryName)"
                if let existing = directories[childPath] {
                    parent = existing
                    parentPath = childPath
                    continue
                }
                let directory = SupadriveFSKitItem(
                    id: supadriveStableID(for: "dir:\(childPath)"),
                    parentID: parent.id.rawValue,
                    name: directoryName,
                    path: childPath,
                    type: .directory,
                    modifiedTime: defaultTimestamp
                )
                parent.children.append(directory)
                directories[childPath] = directory
                parent = directory
                parentPath = childPath
            }
        }

        let fileItem = SupadriveFSKitItem(
            id: supadriveStableID(for: "file:\(normalizedPath)"),
            parentID: parent.id.rawValue,
            name: fileName,
            path: normalizedPath,
            type: .file,
            size: UInt64(max(0, file.logicalSizeBytes)),
            modifiedTime: supadriveTimespec(from: file.modifiedTime),
            backing: file
        )
        parent.children.removeAll { $0.name.caseInsensitiveCompare(fileName) == .orderedSame }
        parent.children.append(fileItem)
    }

    func sortChildren(_ item: SupadriveFSKitItem) {
        item.children.sort { left, right in
            if left.type != right.type {
                return left.type == .directory
            }
            return left.name.localizedStandardCompare(right.name) == .orderedAscending
        }
        for child in item.children where child.type == .directory {
            sortChildren(child)
        }
    }
    sortChildren(root)
    supadriveFSKitLogger.info("supadrive-fskit namespace tree built files=\(namespace.files.count, privacy: .public) rootChildren=\(root.children.count, privacy: .public)")
    return root
}
