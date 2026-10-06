import SwiftUI

struct MoveItemSheet: View {
    let node: NamespaceNode
    let folders: [NamespaceNode]
    let move: (String) -> Void

    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                destination(name: "Space root", path: nil, identifier: NamespaceTree.rootIdentifier)
                ForEach(folders) { folder in
                    destination(name: folder.name, path: folder.path, identifier: folder.identifier)
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .supadriveSheetCanvas()
            .navigationTitle("Move \(node.name)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", role: .cancel) { dismiss() }
                }
            }
        }
        .presentationDragIndicator(.visible)
    }

    private func destination(name: String, path: String?, identifier: String) -> some View {
        Button {
            move(identifier)
            dismiss()
        } label: {
            HStack(spacing: SupadriveDesign.standardSpacing) {
                Image(systemName: "folder.fill")
                    .font(.body)
                    .foregroundStyle(SupadriveDesign.secondaryText)
                    .frame(width: 24)
                VStack(alignment: .leading, spacing: 2) {
                    Text(name)
                        .font(.body)
                        .foregroundStyle(SupadriveDesign.primaryText)
                        .lineLimit(1)
                    if let path {
                        Text(path)
                            .font(.caption)
                            .foregroundStyle(SupadriveDesign.secondaryText)
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .listRowBackground(SupadriveDesign.pageBackground)
        .listRowSeparatorTint(SupadriveDesign.secondaryBorder)
        .disabled(identifier == node.parentIdentifier)
    }
}
