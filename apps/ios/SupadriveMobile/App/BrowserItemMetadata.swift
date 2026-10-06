import SwiftUI

struct BrowserItemMetadata: View {
    let node: NamespaceNode

    var body: some View {
        Text(summary)
            .font(.caption)
            .foregroundStyle(SupadriveDesign.secondaryText)
            .lineLimit(1)
    }

    private var summary: String {
        switch node.kind {
        case .directory:
            return "Folder"
        case .file(let file):
            let size = ByteCountFormatter.string(fromByteCount: file.logicalSizeBytes, countStyle: .file)
            guard let date = try? Date(file.modifiedTime, strategy: .iso8601) else { return size }
            return "\(size) · \(date.formatted(date: .abbreviated, time: .omitted))"
        }
    }
}
