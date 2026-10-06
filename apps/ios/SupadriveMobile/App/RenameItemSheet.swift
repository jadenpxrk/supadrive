import SwiftUI

struct RenameItemSheet: View {
    let node: NamespaceNode
    let rename: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @FocusState private var editing: Bool

    init(node: NamespaceNode, rename: @escaping (String) -> Void) {
        self.node = node
        self.rename = rename
        _name = State(initialValue: node.name)
    }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: SupadriveDesign.compactSpacing) {
                Text("Name")
                    .font(.subheadline)
                    .foregroundStyle(SupadriveDesign.secondaryText)
                TextField("Name", text: $name)
                    .autocorrectionDisabled()
                    .submitLabel(.done)
                    .focused($editing)
                    .onSubmit(save)
                    .supadriveField(focused: editing)
                Spacer(minLength: 0)
            }
            .padding(SupadriveDesign.screenPadding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .supadriveSheetCanvas()
            .navigationTitle("Rename")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", role: .cancel) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save", action: save)
                        .disabled(cleanName.isEmpty || cleanName == node.name)
                }
            }
        }
        .presentationDetents([.height(200)])
        .presentationDragIndicator(.visible)
        .onAppear { editing = true }
    }

    private var cleanName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func save() {
        guard !cleanName.isEmpty, cleanName != node.name else { return }
        rename(cleanName)
        dismiss()
    }
}
