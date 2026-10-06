import SwiftUI

struct ShareFolderSheet: View {
    @ObservedObject var model: SpaceBrowserModel
    let node: NamespaceNode
    let members: [TeamMember]

    @Environment(\.dismiss) private var dismiss
    @State private var grants: [ItemGrant] = []
    @State private var loading = true

    var body: some View {
        NavigationStack {
            Group {
                if loading {
                    ProgressView()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if shareableMembers.isEmpty {
                    BrowserEmptyView(
                        title: "No members to share with",
                        description: "Invite members in Settings, then share this folder with them.",
                        systemImage: "person.2"
                    )
                } else {
                    List(shareableMembers) { member in
                        HStack {
                            Text(member.email)
                                .foregroundStyle(SupadriveDesign.primaryText)
                            Spacer()
                            Picker("Access", selection: accessBinding(for: member.userID)) {
                                Text("No access").tag("none")
                                Text("Can view").tag("read")
                                Text("Can edit").tag("write")
                            }
                            .labelsHidden()
                        }
                    }
                    .listStyle(.plain)
                    .scrollContentBackground(.hidden)
                }
            }
            .supadriveSheetCanvas()
            .navigationTitle("Share “\(node.name)”")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .task { await load() }
        }
    }

    private var shareableMembers: [TeamMember] {
        members.filter { $0.role != "owner" }
    }

    private func accessBinding(for userID: String) -> Binding<String> {
        Binding(
            get: { grants.first(where: { $0.userID == userID })?.access ?? "none" },
            set: { access in
                Task {
                    await model.setItemGrant(for: node, userID: userID, access: access)
                    await load()
                }
            }
        )
    }

    private func load() async {
        grants = await model.loadItemGrants(for: node)
        loading = false
    }
}
