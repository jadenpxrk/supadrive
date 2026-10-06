import SwiftUI

struct BrowserItemActionsMenu: View {
    let node: NamespaceNode
    let canModify: Bool
    let canDelete: Bool
    let rename: (NamespaceNode) -> Void
    let move: (NamespaceNode) -> Void
    let copyLink: () -> Void
    var share: (() -> Void)? = nil
    let delete: () -> Void

    @State private var confirmingDelete = false

    var body: some View {
        Menu {
            Button("Rename", systemImage: "pencil", action: beginRename)
                .disabled(!canModify)
            Button("Move", systemImage: "folder", action: beginMove)
                .disabled(!canModify)
            Button("Copy Link", systemImage: "link", action: copyLink)
                .disabled(node.remoteID == nil)
            if let share, node.isDirectory {
                Button("Share…", systemImage: "person.crop.circle.badge.plus", action: share)
                    .disabled(node.remoteID == nil)
            }
            Divider()
            Button("Delete", systemImage: "trash", role: .destructive, action: confirmDelete)
                .disabled(!canModify || !canDelete)
        } label: {
            Label("Actions for \(node.name)", systemImage: "ellipsis")
                .labelStyle(.iconOnly)
                .font(.footnote)
                .foregroundStyle(SupadriveDesign.secondaryText)
                .frame(width: 30, height: 30)
                .background(.thinMaterial, in: .circle)
                .frame(width: SupadriveDesign.minimumTapSize, height: SupadriveDesign.minimumTapSize)
                .contentShape(.rect)
        }
        .confirmationDialog(
            "Delete “\(node.name)”?",
            isPresented: $confirmingDelete,
            titleVisibility: .visible
        ) {
            Button("Delete", role: .destructive, action: delete)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This removes the item from this Space on every connected device.")
        }
    }

    private func beginRename() {
        rename(node)
    }

    private func beginMove() {
        move(node)
    }

    private func confirmDelete() {
        confirmingDelete = true
    }
}
