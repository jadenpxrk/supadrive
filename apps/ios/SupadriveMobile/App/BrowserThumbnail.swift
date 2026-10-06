import SwiftUI
import UniformTypeIdentifiers

struct BrowserThumbnail: View {
    let node: NamespaceNode
    let image: UIImage?
    let compact: Bool

    var body: some View {
        Group {
            if case .directory = node.kind {
                Image(systemName: "folder.fill")
                    .font(compact ? .title2 : .largeTitle)
                    .foregroundStyle(SupadriveDesign.secondaryText)
            } else if let image, isMovie {
                ZStack {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFill()
                    Image(systemName: "play.circle.fill")
                        .font(compact ? .title3 : .title)
                        .foregroundStyle(SupadriveDesign.alwaysWhiteText)
                }
            } else if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .padding(compact ? 2 : SupadriveDesign.compactSpacing)
            } else {
                fileTypeTile
            }
        }
        .modifier(ThumbnailFrame(compact: compact))
        .supadriveTile(radius: compact ? SupadriveDesign.largeRadius : SupadriveDesign.thumbnailRadius)
        .clipShape(RoundedRectangle(cornerRadius: compact ? SupadriveDesign.largeRadius : SupadriveDesign.thumbnailRadius, style: .continuous))
        .contentShape(.rect)
        .accessibilityHidden(true)
    }

    @ViewBuilder private var fileTypeTile: some View {
        if compact {
            Image(systemName: symbolName)
                .font(.title3)
                .foregroundStyle(typeColor)
        } else {
            VStack(spacing: SupadriveDesign.tightSpacing) {
                Image(systemName: symbolName)
                    .font(.largeTitle)
                Text(fileExtension)
                    .font(.caption)
                    .textCase(.uppercase)
                    .lineLimit(1)
            }
            .foregroundStyle(typeColor)
        }
    }

    private var fileExtension: String {
        let value = URL(fileURLWithPath: node.name).pathExtension
        return value.isEmpty ? "FILE" : value
    }

    private var contentType: UTType? {
        guard case .file(let file) = node.kind else { return nil }
        return ItemMetadata.contentType(filename: file.path, mimeType: file.type)
    }

    private var isMovie: Bool {
        contentType?.conforms(to: .movie) == true
    }

    private var symbolName: String {
        guard let type = contentType else { return "doc" }
        if type.conforms(to: .image) { return "photo" }
        if type.conforms(to: .movie) { return "play.rectangle" }
        if type.conforms(to: .audio) { return "waveform" }
        if type.conforms(to: .archive) { return "archivebox" }
        return "doc.text"
    }

    private var typeColor: Color {
        guard let type = contentType else { return SupadriveDesign.secondaryText }
        if type.conforms(to: .image) { return SupadriveDesign.purple }
        if type.conforms(to: .movie) { return SupadriveDesign.info }
        if type.conforms(to: .audio) { return SupadriveDesign.warning }
        if type.conforms(to: .pdf) { return SupadriveDesign.destructive }
        return SupadriveDesign.secondaryText
    }
}

private struct ThumbnailFrame: ViewModifier {
    let compact: Bool

    @ScaledMetric(relativeTo: .body) private var compactSize: Double = 44

    func body(content: Content) -> some View {
        if compact {
            content
                .frame(width: compactSize, height: compactSize)
                .clipped()
        } else {
            Color.clear
                .aspectRatio(4.0 / 3.0, contentMode: .fit)
                .overlay { content }
                .clipped()
        }
    }
}
