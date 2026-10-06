import SwiftUI

struct SpaceTrashView: View {
    @ObservedObject var model: SpaceBrowserModel

    @Environment(\.dismiss) private var dismiss
    @State private var emptying = false

    var body: some View {
        NavigationStack {
            Group {
                if items.isEmpty {
                    BrowserEmptyView(
                        title: "Trash is empty",
                        description: "Deleted items from this Space show up here until you restore them or empty the trash.",
                        systemImage: "trash"
                    )
                } else {
                    List {
                        ForEach(items) { item in
                            HStack {
                                VStack(alignment: .leading, spacing: SupadriveDesign.tightSpacing) {
                                    Text(item.name)
                                        .foregroundStyle(SupadriveDesign.primaryText)
                                    Text(item.kind == "folder" ? "Folder" : "File")
                                        .font(.caption)
                                        .foregroundStyle(SupadriveDesign.secondaryText)
                                }
                                Spacer()
                                Button("Restore") {
                                    Task { await model.restoreTrashItem(item) }
                                }
                                .font(.subheadline)
                            }
                        }
                    }
                    .listStyle(.plain)
                    .scrollContentBackground(.hidden)
                }
            }
            .supadriveSheetCanvas()
            .navigationTitle("Trash")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
                ToolbarItem(placement: .destructiveAction) {
                    if !items.isEmpty {
                        Button("Empty", role: .destructive) {
                            emptying = true
                        }
                    }
                }
            }
            .confirmationDialog("Empty the trash?", isPresented: $emptying, titleVisibility: .visible) {
                Button("Empty Trash", role: .destructive) {
                    Task { await model.emptyTrash() }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("This permanently removes deleted items from this Space.")
            }
            .task { await model.loadTrash() }
        }
    }

    private var items: [TrashItem] { model.trash?.items ?? [] }
}
