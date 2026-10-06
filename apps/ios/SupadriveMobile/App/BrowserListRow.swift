import SwiftUI

struct BrowserListRow: View {
    @ObservedObject var model: SpaceBrowserModel
    let node: NamespaceNode
    let rename: (NamespaceNode) -> Void
    let move: (NamespaceNode) -> Void
    var share: ((NamespaceNode) -> Void)? = nil

    var body: some View {
        HStack(alignment: .center, spacing: SupadriveDesign.contentPadding) {
            openControl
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
        }
        .task(id: model.thumbnailKey(for: node)) { await model.loadThumbnail(for: node) }
    }

    @ViewBuilder private var openControl: some View {
        let label = rowLabel
        if case .directory = node.kind {
            label
                .hiddenNavigationValue(BrowserFolder(identifier: node.identifier, name: node.name))
        } else {
            Button(action: preview) { label }
                .buttonStyle(.plain)
        }
    }

    private var rowLabel: some View {
        HStack(alignment: .center, spacing: SupadriveDesign.contentPadding) {
            BrowserThumbnail(node: node, image: model.thumbnails[model.thumbnailKey(for: node)], compact: true)
            VStack(alignment: .leading, spacing: SupadriveDesign.tightSpacing) {
                Text(node.name)
                    .font(.body)
                    .foregroundStyle(SupadriveDesign.primaryText)
                    .lineLimit(1)
                BrowserItemMetadata(node: node)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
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
