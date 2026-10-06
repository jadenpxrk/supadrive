import SwiftUI

struct CreateFolderSheet: View {
    let create: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @FocusState private var editing: Bool

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: SupadriveDesign.compactSpacing) {
                Text("Folder name")
                    .font(.subheadline)
                    .foregroundStyle(SupadriveDesign.secondaryText)
                TextField("Untitled folder", text: $name)
                    .textInputAutocapitalization(.words)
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
            .navigationTitle("New Folder")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", role: .cancel) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create", action: save)
                        .disabled(cleanName.isEmpty)
                }
            }
        }
        .presentationDetents([.height(200)])
        .presentationDragIndicator(.visible)
        .onAppear { editing = true }
    }

    private var cleanName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func save() {
        guard !cleanName.isEmpty else { return }
        create(cleanName)
        dismiss()
    }
}
