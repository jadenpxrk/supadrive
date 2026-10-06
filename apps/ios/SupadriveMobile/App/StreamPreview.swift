import AVFoundation
import AVKit
import SwiftUI

struct StreamPreviewItem: Identifiable {
    let id: String
    let name: String
    let file: ManifestFile
    let credential: MobileCredential

    init(file: ManifestFile, credential: MobileCredential, name: String) {
        self.id = file.fileID.isEmpty ? file.path : file.fileID
        self.name = name
        self.file = file
        self.credential = credential
    }
}

struct StreamPreviewView: View {
    let item: StreamPreviewItem
    let onClose: () -> Void

    @StateObject private var session: StreamPlaybackSession

    init(item: StreamPreviewItem, onClose: @escaping () -> Void) {
        self.item = item
        self.onClose = onClose
        _session = StateObject(wrappedValue: StreamPlaybackSession(item: item))
    }

    var body: some View {
        ZStack {
            VideoPlayer(player: session.player)
            if let message = session.errorMessage {
                VStack(spacing: SupadriveDesign.standardSpacing) {
                    Text("Supadrive couldn’t play this")
                        .font(.headline)
                        .foregroundStyle(SupadriveDesign.primaryText)
                    Text(message)
                        .font(.subheadline)
                        .foregroundStyle(SupadriveDesign.secondaryText)
                        .multilineTextAlignment(.center)
                }
                .padding(SupadriveDesign.sectionSpacing)
            }
        }
        .ignoresSafeArea()
        .background(SupadriveDesign.pageBackground)
        .navigationTitle(item.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("Done", action: onClose)
            }
        }
        .onAppear(perform: session.play)
        .onDisappear(perform: session.stop)
    }
}

@MainActor
final class StreamPlaybackSession: ObservableObject {
    let player: AVPlayer
    @Published var errorMessage: String?
    private let loader: StreamResourceLoader
    private var statusObserver: NSKeyValueObservation?

    init(item: StreamPreviewItem) {
        let loader = StreamResourceLoader(item: item)
        let url = StreamResourceLoader.mediaURL("supadrive-stream://preview", file: item.file)
        let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
        asset.resourceLoader.setDelegate(loader, queue: loader.queue)
        let playerItem = AVPlayerItem(asset: asset)
        self.loader = loader
        self.player = AVPlayer(playerItem: playerItem)
        statusObserver = playerItem.observe(\.status, options: [.new]) { [weak self] playerItem, _ in
            guard playerItem.status == .failed else { return }
            let message = playerItem.error?.localizedDescription ?? "Supadrive could not play this file."
            Task { @MainActor in
                self?.errorMessage = message
            }
        }
    }

    func play() {
        player.play()
    }

    func stop() {
        player.pause()
        player.replaceCurrentItem(with: nil)
        statusObserver = nil
    }
}

final class StreamResourceLoader: NSObject, AVAssetResourceLoaderDelegate, @unchecked Sendable {
    let queue = DispatchQueue(label: "app.supadrive.mobile.stream")
    private let item: StreamPreviewItem
    private let reader: FileRangeReader
    private let lock = NSLock()
    private var tasks: [ObjectIdentifier: Task<Void, Never>] = [:]

    init(item: StreamPreviewItem, reader: FileRangeReader = FileRangeReader()) {
        self.item = item
        self.reader = reader
    }

    func resourceLoader(
        _ resourceLoader: AVAssetResourceLoader,
        shouldWaitForLoadingOfRequestedResource loadingRequest: AVAssetResourceLoadingRequest
    ) -> Bool {
        let key = ObjectIdentifier(loadingRequest)
        // Inserting under the lock that the task also takes on exit keeps a fast-finishing task from leaving a stale entry.
        lock.lock()
        defer { lock.unlock() }
        tasks[key] = Task { [reader, item] in
            defer { self.lock.withLock { _ = self.tasks.removeValue(forKey: key) } }
            do {
                if let info = loadingRequest.contentInformationRequest {
                    info.contentLength = item.file.logicalSizeBytes
                    info.isByteRangeAccessSupported = true
                    info.contentType = Self.contentType(for: item.file, allowed: info.allowedContentTypes)
                }
                if let dataRequest = loadingRequest.dataRequest {
                    try await fulfill(dataRequest, loadingRequest: loadingRequest, reader: reader, file: item.file, credential: item.credential)
                }
                if !loadingRequest.isCancelled {
                    loadingRequest.finishLoading()
                }
            } catch {
                if !loadingRequest.isCancelled {
                    loadingRequest.finishLoading(with: error)
                }
            }
        }
        return true
    }

    func resourceLoader(
        _ resourceLoader: AVAssetResourceLoader,
        didCancel loadingRequest: AVAssetResourceLoadingRequest
    ) {
        lock.withLock { tasks.removeValue(forKey: ObjectIdentifier(loadingRequest)) }?.cancel()
    }

    private func fulfill(
        _ dataRequest: AVAssetResourceLoadingDataRequest,
        loadingRequest: AVAssetResourceLoadingRequest,
        reader: FileRangeReader,
        file: ManifestFile,
        credential: MobileCredential
    ) async throws {
        let maxChunk = 1_024 * 1_024
        var offset = dataRequest.requestedOffset
        let end: Int64
        if dataRequest.requestsAllDataToEndOfResource {
            end = min(file.logicalSizeBytes, offset + Int64(maxChunk * 2))
        } else {
            end = min(file.logicalSizeBytes, offset + Int64(dataRequest.requestedLength))
        }
        while offset < end {
            try Task.checkCancellation()
            if loadingRequest.isCancelled { return }
            let length = Int(min(Int64(maxChunk), end - offset))
            let data = try await reader.read(file: file, credential: credential, offset: offset, length: length)
            if data.isEmpty { return }
            dataRequest.respond(with: data)
            offset += Int64(data.count)
        }
        let prefetchOffset = offset
        let prefetchLength = Int(min(Int64(maxChunk), file.logicalSizeBytes - prefetchOffset))
        if prefetchLength > 0, !loadingRequest.isCancelled {
            Task {
                _ = try? await reader.read(file: file, credential: credential, offset: prefetchOffset, length: prefetchLength)
            }
        }
    }

    static func mediaURL(_ prefix: String, file: ManifestFile) -> URL {
        let ext = URL(fileURLWithPath: file.path).pathExtension.filter { $0.isASCII && ($0.isLetter || $0.isNumber) }
        // Unreachable with an alphanumeric extension; a failed load beats a crash if it ever happens.
        return URL(string: "\(prefix)/media.\(ext.isEmpty ? "bin" : ext)") ?? URL(fileURLWithPath: "/dev/null")
    }

    private static func contentType(for file: ManifestFile, allowed: [String]?) -> String {
        let preferred = ItemMetadata.contentType(filename: file.path, mimeType: file.type).identifier
        guard let allowed, !allowed.isEmpty else { return preferred }
        if allowed.contains(preferred) { return preferred }
        return allowed[0]
    }
}
