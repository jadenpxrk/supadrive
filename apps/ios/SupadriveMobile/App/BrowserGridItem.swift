import SwiftUI

struct BrowserGridItem: View {
    @ObservedObject var model: SpaceBrowserModel
    let node: NamespaceNode
    let rename: (NamespaceNode) -> Void
    let move: (NamespaceNode) -> Void
    var share: ((NamespaceNode) -> Void)? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: SupadriveDesign.compactSpacing) {
            BrowserThumbnail(node: node, image: model.thumbnails[model.thumbnailKey(for: node)], compact: false)
            VStack(alignment: .leading, spacing: SupadriveDesign.tightSpacing) {
                Text(node.name)
                    .font(.subheadline)
                    .foregroundStyle(SupadriveDesign.primaryText)
                    .lineLimit(2)
                BrowserItemMetadata(node: node)
            }
            .padding(.horizontal, SupadriveDesign.tightSpacing / 2)
        }
        .contentShape(.rect)
        .modifier(GridItemOpen(node: node, preview: preview))
        .overlay(alignment: .topTrailing) {
            BrowserItemActionsMenu(
                node: node,
                canModify: node.remoteID != nil,
                canDelete: canDelete,
                rename: rename,
                move: move,
                copyLink: copyLink,
                share: share.map { callback in { callback(node) } },
                delete: delete
            )
            .padding(SupadriveDesign.tightSpacing)
        }
        .task(id: model.thumbnailKey(for: node)) { await model.loadThumbnail(for: node) }
    }

    private var canDelete: Bool {
        guard case .directory = node.kind else { return true }
        return model.tree?.children(of: node.identifier).isEmpty == true
    }

    private func preview() {
        Task { await model.preview(node) }
    }

    private func copyLink() {
        Task { await model.copyLink(node) }
    }

    private func delete() {
        Task { await model.delete(node) }
    }
}

private struct GridItemOpen: ViewModifier {
    let node: NamespaceNode
    let preview: () -> Void

    func body(content: Content) -> some View {
        if case .directory = node.kind {
            content.hiddenNavigationValue(BrowserFolder(identifier: node.identifier, name: node.name))
        } else {
            content.onTapGesture(perform: preview)
        }
    }
}
