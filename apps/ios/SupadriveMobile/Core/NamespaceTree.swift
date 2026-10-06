import Foundation

public struct NamespaceTree: Sendable {
    public static let rootIdentifier = "root"
    private let nodes: [String: NamespaceNode]
    private let childrenByParent: [String: [NamespaceNode]]

    public init(manifest: RemoteManifest) {
        var nodes: [String: NamespaceNode] = [:]
        var directoriesByPath: [String: String] = ["/": Self.rootIdentifier]

        for directory in (manifest.directories ?? []).sorted(by: { $0.path.count < $1.path.count }) where !Self.hidden(directory.path) {
            let components = directory.path.split(separator: "/").map(String.init)
            guard let name = components.last, !name.isEmpty else { continue }
            let parentPath = components.dropLast().isEmpty ? "/" : "/" + components.dropLast().joined(separator: "/")
            let parentID = directoriesByPath[parentPath] ?? Self.rootIdentifier
            let path = "/" + components.joined(separator: "/")
            let id = "item:\(directory.itemID)"
            nodes[id] = NamespaceNode(
                identifier: id,
                parentIdentifier: parentID,
                name: name,
                path: path,
                kind: .directory,
                remoteID: directory.itemID,
                version: directory.version ?? manifest.revision
            )
            directoriesByPath[path] = id
        }

        for file in manifest.files where !Self.hidden(file.path) {
            let components = file.path.split(separator: "/").map(String.init)
            guard let name = components.last, !name.isEmpty else { continue }
            var parentID = Self.rootIdentifier
            var parentPath = ""
            for component in components.dropLast() {
                parentPath += "/\(component)"
                if let existing = directoriesByPath[parentPath] { parentID = existing; continue }
                let id = "directory:\(Self.encode(parentPath))"
                let node = NamespaceNode(identifier: id, parentIdentifier: parentID, name: component, path: parentPath, kind: .directory, remoteID: nil, version: nil)
                nodes[id] = node
                directoriesByPath[parentPath] = id
                parentID = id
            }
            let path = "/" + components.joined(separator: "/")
            let id = "item:\(file.fileID.isEmpty ? Self.encode(path) : file.fileID)"
            nodes[id] = NamespaceNode(identifier: id, parentIdentifier: parentID, name: name, path: path, kind: .file(file), remoteID: file.fileID.isEmpty ? nil : file.fileID, version: file.version ?? manifest.revision)
        }

        self.nodes = nodes
        self.childrenByParent = Dictionary(grouping: nodes.values, by: \.parentIdentifier)
            .mapValues { $0.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending } }
    }

    public func node(identifier: String) -> NamespaceNode? { nodes[identifier] }
    public func children(of identifier: String) -> [NamespaceNode] { childrenByParent[identifier] ?? [] }
    public func search(_ query: String) -> [NamespaceNode] {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !term.isEmpty else { return [] }
        return nodes.values
            .filter { $0.name.localizedStandardContains(term) }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }
    public func moveDestinations(excluding node: NamespaceNode?) -> [NamespaceNode] {
        nodes.values
            .filter { item in
                guard case .directory = item.kind else { return false }
                guard let node else { return true }
                return item.identifier != node.identifier && !item.path.hasPrefix(node.path + "/")
            }
            .sorted { $0.path.localizedStandardCompare($1.path) == .orderedAscending }
    }
    public var allNodes: [NamespaceNode] { Array(nodes.values) }

    public func displayed(_ items: [NamespaceNode], filter: BrowserItemFilter, sort: BrowserItemSort) -> [NamespaceNode] {
        let filtered: [NamespaceNode]
        switch filter {
        case .all: filtered = items
        case .folders: filtered = items.filter(\.isDirectory)
        case .files: filtered = items.filter { !$0.isDirectory }
        }
        return filtered.sorted { left, right in
            if left.isDirectory != right.isDirectory { return left.isDirectory }
            switch sort {
            case .nameAscending:
                return left.name.localizedStandardCompare(right.name) == .orderedAscending
            case .nameDescending:
                return left.name.localizedStandardCompare(right.name) == .orderedDescending
            case .sizeAscending:
                return left.sizeBytes < right.sizeBytes
            case .sizeDescending:
                return left.sizeBytes > right.sizeBytes
            }
        }
    }

    private static func hidden(_ path: String) -> Bool {
        let name = URL(fileURLWithPath: path).lastPathComponent
        return name == ".DS_Store" || name.hasPrefix("._")
    }

    private static func encode(_ value: String) -> String {
        Data(value.utf8).base64EncodedString().replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "=", with: "")
    }
}
