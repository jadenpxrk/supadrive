import AVFoundation
import AppKit

@main
struct VideoThumbnail {
    static func main() async {
        guard CommandLine.arguments.count == 2 else { exit(1) }
        do {
            let asset = AVURLAsset(url: URL(fileURLWithPath: CommandLine.arguments[1]))
            let generator = AVAssetImageGenerator(asset: asset)
            generator.appliesPreferredTrackTransform = true
            generator.maximumSize = CGSize(width: 320, height: 240)
            let image = try await generator.image(at: .zero).image
            let bitmap = NSBitmapImageRep(cgImage: image)
            guard let data = bitmap.representation(using: .jpeg, properties: [.compressionFactor: 0.8]) else { exit(1) }
            print("data:image/jpeg;base64,\(data.base64EncodedString())")
        } catch {
            exit(1)
        }
    }
}
