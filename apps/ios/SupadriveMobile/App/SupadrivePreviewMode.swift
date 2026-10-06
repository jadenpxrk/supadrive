#if DEBUG
import Foundation

enum SupadrivePreviewMode {
    enum Screen: String {
        case login
        case spaces
        case spacesList
        case spacesEmpty
        case browserGallery
        case browserList
        case browserEmpty
        case browserLoading
        case browserUploading
        case settings
    }

    static let screen: Screen? = ProcessInfo.processInfo.environment["SUPADRIVE_UI_PREVIEW_SCREEN"]
        .flatMap(Screen.init(rawValue:))
        ?? UserDefaults.standard.string(forKey: "SupadriveUIPreviewScreen").flatMap(Screen.init(rawValue:))

    static var isActive: Bool { screen != nil }

    static let accountEmail = "avery@northwind.studio"

    static var spaces: [FileSpace] {
        guard screen != .spacesEmpty else { return [] }
        return [
            space(id: "space-design", name: "Design Assets"),
            space(id: "space-deliverables", name: "Client Deliverables"),
            space(id: "space-marketing", name: "Marketing"),
            space(id: "space-engineering", name: "Engineering"),
            space(id: "space-research", name: "Research Archive"),
        ]
    }

    static var credential: MobileCredential {
        MobileCredential(
            sessionToken: "preview",
            deviceID: "preview-device",
            teamID: "preview-team",
            workspaceID: "preview-workspace",
            fileSpaceID: "space-design",
            objectPrefix: "preview/"
        )
    }

    static var manifest: RemoteManifest? {
        switch screen {
        case .browserLoading: return nil
        case .browserEmpty: return RemoteManifest(
            schemaVersion: 1,
            workspace: "preview",
            publisherDeviceID: "preview-device",
            publishedAt: "2026-08-17T12:00:00Z",
            revision: 184,
            files: [],
            directories: []
        )
        default: return populatedManifest
        }
    }

    private static var populatedManifest: RemoteManifest {
        RemoteManifest(
            schemaVersion: 1,
            workspace: "preview",
            publisherDeviceID: "preview-device",
            publishedAt: "2026-08-17T12:00:00Z",
            revision: 184,
            files: [
                file(id: "f1", path: "/Brand Guidelines.pdf", size: 4_812_004, type: "application/pdf", modified: "2026-08-11T09:24:00Z"),
                file(id: "f2", path: "/Homepage Hero.png", size: 2_140_998, type: "image/png", modified: "2026-08-14T16:02:00Z"),
                file(id: "f3", path: "/Launch Video.mp4", size: 184_223_110, type: "video/mp4", modified: "2026-08-09T11:41:00Z"),
                file(id: "f4", path: "/Podcast Intro.mp3", size: 6_004_221, type: "audio/mpeg", modified: "2026-07-30T08:12:00Z"),
                file(id: "f5", path: "/Q3 Roadmap.key", size: 18_442_100, type: "application/vnd.apple.keynote", modified: "2026-08-15T18:35:00Z"),
                file(id: "f6", path: "/Release Notes.txt", size: 8_412, type: "text/plain", modified: "2026-08-16T07:55:00Z"),
                file(id: "f7", path: "/Design Tokens.zip", size: 942_180, type: "application/zip", modified: "2026-08-02T13:07:00Z"),
                file(id: "f8", path: "/Brand/Logo Primary.svg", size: 24_881, type: "image/svg+xml", modified: "2026-06-21T10:00:00Z"),
                file(id: "f9", path: "/Brand/Logo Monochrome.svg", size: 21_004, type: "image/svg+xml", modified: "2026-06-21T10:02:00Z"),
                file(id: "f10", path: "/Exports/Web/hero@2x.png", size: 3_884_120, type: "image/png", modified: "2026-08-14T16:10:00Z"),
                file(id: "f11", path: "/Photography/Team Offsite.jpg", size: 7_221_884, type: "image/jpeg", modified: "2026-05-18T14:30:00Z"),
            ],
            directories: [
                directory(id: "d1", path: "/Brand"),
                directory(id: "d2", path: "/Exports"),
                directory(id: "d3", path: "/Exports/Web"),
                directory(id: "d4", path: "/Photography"),
            ]
        )
    }

    static var transferState: BrowserTransferState {
        switch screen {
        case .browserUploading: .uploading(name: "Launch Video.mp4", fraction: 0.62)
        case .browserLoading: .refreshing
        default: .idle
        }
    }

    static var layout: BrowserLayout {
        screen == .browserList ? .list : .grid
    }

    static var status: String {
        if screen == .login { return "" }
        return spaces.isEmpty
            ? "No existing Spaces are available for this account."
            : "Choose a Space to browse its files."
    }

    private static func space(id: String, name: String) -> FileSpace {
        FileSpace(
            id: id,
            teamID: "preview-team",
            workspaceID: "preview-workspace",
            name: name,
            appConfig: AppConfig(
                accountEmail: accountEmail,
                tenantID: "preview-tenant",
                workspaceID: "preview-workspace",
                workspace: "Northwind Studio",
                fileSpaceID: id,
                fileSpace: name,
                deviceID: "preview-device",
                controlKey: nil,
                objectPrefix: "preview/\(id)/"
            )
        )
    }

    private static func file(id: String, path: String, size: Int64, type: String, modified: String) -> ManifestFile {
        ManifestFile(
            fileID: id,
            path: path,
            logicalSizeBytes: size,
            modifiedTime: modified,
            type: type,
            key: "preview/\(id)",
            uploadStatus: "complete",
            chunks: nil,
            version: 1
        )
    }

    private static func directory(id: String, path: String) -> ManifestDirectory {
        ManifestDirectory(itemID: id, path: path, modifiedTime: "2026-08-01T00:00:00Z", version: 1)
    }
}
#endif
