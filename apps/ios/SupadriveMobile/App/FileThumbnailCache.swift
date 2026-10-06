import AVFoundation
import Foundation
import QuickLookThumbnailing
import UIKit
import UniformTypeIdentifiers

actor FileThumbnailCache {
    static let rootDirectory = URL.cachesDirectory.appending(path: "SupadrivePreviews", directoryHint: .isDirectory)

    private let directory: URL
    private let materializer: FileMaterializer
    private let fileManager: FileManager
    private let reader: FileRangeReader
    private var materializing: [URL: Task<Void, Error>] = [:]

    init(
        userID: String,
        materializer: FileMaterializer = FileMaterializer(),
        fileManager: FileManager = .default,
        reader: FileRangeReader = FileRangeReader()
    ) {
        self.directory = Self.rootDirectory.appending(path: userID, directoryHint: .isDirectory)
        self.materializer = materializer
        self.fileManager = fileManager
        self.reader = reader
    }

    func thumbnail(file: ManifestFile, credential: MobileCredential, maximumBytes: Int64) async throws -> UIImage? {
        if let data = try? await SupadriveAPIClient().sharedThumbnail(credential: credential, path: file.path),
           let image = UIImage(data: data) {
            return image
        }
        let type = ItemMetadata.contentType(filename: file.path, mimeType: file.type)
        if type.conforms(to: .movie) {
            return try await videoPoster(file: file, credential: credential)
        }
        guard type.conforms(to: .image) || type.conforms(to: .pdf) else { return nil }
        guard file.logicalSizeBytes <= maximumBytes else { return nil }
        let url = try await materializedURL(file: file, credential: credential)
        let request = QLThumbnailGenerator.Request(
            fileAt: url,
            size: CGSize(width: 320, height: 240),
            scale: 2,
            representationTypes: .all
        )
        return try await withCheckedThrowingContinuation { continuation in
            QLThumbnailGenerator.shared.generateBestRepresentation(for: request) { representation, error in
                if let error { continuation.resume(throwing: error) }
                else { continuation.resume(returning: representation?.uiImage) }
            }
        }
    }

    func localThumbnail(url: URL) async throws -> Data? {
        let type = ItemMetadata.contentType(filename: url.path, mimeType: "application/octet-stream")
        let image: UIImage?
        if type.conforms(to: .movie) {
            let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
            generator.appliesPreferredTrackTransform = true
            generator.maximumSize = CGSize(width: 320, height: 240)
            image = UIImage(cgImage: try await generator.image(at: .zero).image)
        } else if type.conforms(to: .image) || type.conforms(to: .pdf) {
            let request = QLThumbnailGenerator.Request(fileAt: url, size: CGSize(width: 320, height: 240), scale: 1, representationTypes: .thumbnail)
            image = try await QLThumbnailGenerator.shared.generateBestRepresentation(for: request).uiImage
        } else {
            return nil
        }
        guard let data = image?.jpegData(compressionQuality: 0.7), data.count <= 128 * 1024 else { return nil }
        return data
    }

    func materializedURL(file: ManifestFile, credential: MobileCredential) async throws -> URL {
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
        let version = file.version ?? 0
        let name = "\(file.fileID)-v\(version)-\(URL(fileURLWithPath: file.path).lastPathComponent)"
        let destination = directory.appending(path: name)
        if fileManager.fileExists(atPath: destination.path) { return destination }
        // The actor is re-entrant across this await, so concurrent callers share one download.
        if let existing = materializing[destination] {
            try await existing.value
            return destination
        }
        let task = Task { [materializer] in
            try await materializer.materialize(file: file, credential: credential, destination: destination)
        }
        materializing[destination] = task
        defer { materializing[destination] = nil }
        try await task.value
        return destination
    }

    private func videoPoster(file: ManifestFile, credential: MobileCredential) async throws -> UIImage? {
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
        let poster = directory.appending(path: "\(file.fileID)-v\(file.version ?? 0)-poster.jpg")
        if let data = try? Data(contentsOf: poster), let image = UIImage(data: data) {
            return image
        }
        guard let image = try await generateVideoPoster(file: file, credential: credential) else { return nil }
        if let data = image.jpegData(compressionQuality: 0.8) {
            try? data.write(to: poster, options: .atomic)
        }
        return image
    }

    private func generateVideoPoster(file: ManifestFile, credential: MobileCredential) async throws -> UIImage? {
        let reader = self.reader
        return try await withThrowingTaskGroup(of: UIImage?.self) { group in
            group.addTask {
                let item = StreamPreviewItem(file: file, credential: credential, name: URL(fileURLWithPath: file.path).lastPathComponent)
                let loader = StreamResourceLoader(item: item, reader: reader)
                let url = StreamResourceLoader.mediaURL("supadrive-stream://thumb/\(UUID().uuidString)", file: file)
                let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
                asset.resourceLoader.setDelegate(loader, queue: loader.queue)
                let generator = AVAssetImageGenerator(asset: asset)
                generator.appliesPreferredTrackTransform = true
                generator.maximumSize = CGSize(width: 320, height: 240)
                let cgImage = try await generator.image(at: .zero).image
                _ = loader
                return UIImage(cgImage: cgImage)
            }
            group.addTask {
                try await Task.sleep(for: .seconds(8))
                return nil
            }
            let first = try await group.next() ?? nil
            group.cancelAll()
            return first
        }
    }
}
