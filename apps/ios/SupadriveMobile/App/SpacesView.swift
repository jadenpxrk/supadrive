import SwiftUI

struct SpacesView: View {
    @ObservedObject var model: AppModel
    var selection: Binding<FileSpace.ID?>?

    @State private var search = ""
    @State private var layout: BrowserLayout = SpacesView.initialLayout
    @State private var showingAccount = false
    @State private var showingNewSpace = false

    init(model: AppModel, selection: Binding<FileSpace.ID?>? = nil) {
        self.model = model
        self.selection = selection
    }

    private static var initialLayout: BrowserLayout {
#if DEBUG
        if SupadrivePreviewMode.screen == .spacesList { return .list }
#endif
        return .grid
    }

    private var filteredSpaces: [FileSpace] {
        let term = search.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !term.isEmpty else { return model.selectedSpaces }
        return model.selectedSpaces.filter { $0.name.localizedStandardContains(term) }
    }

    var body: some View {
        content
            .background(SupadriveDesign.pageBackground)
            .navigationTitle("Spaces")
            .toolbar {
                ToolbarItem(placement: .principal) {
                    layoutPicker
                }
                ToolbarItem(placement: .topBarTrailing) {
                    if model.canCreateSpace {
                        Button {
                            showingNewSpace = true
                        } label: {
                            Image(systemName: "plus")
                        }
                        .accessibilityLabel("New Space")
                    }
                }
                if model.workspaceChoices.count > 1 {
                    ToolbarItem(placement: .topBarTrailing) {
                        workspacePicker
                    }
                }
                accountToolbarItem
            }
            .safeAreaInset(edge: .bottom) { statusBar }
            .sheet(isPresented: $showingAccount) {
                NavigationStack { AccountSettingsView(model: model) }
            }
            .sheet(isPresented: $showingNewSpace) {
                NewSpaceSheet { name in
                    Task { await model.createSpace(named: name) }
                }
            }
    }

    @ViewBuilder private var content: some View {
        if model.selectedTeamID == nil, model.workspaceChoices.count > 1 {
            BrowserEmptyView(
                title: "Select a workspace",
                description: "Choose a workspace to view its Spaces.",
                systemImage: "building.2"
            )
        } else if model.selectedSpaces.isEmpty {
            BrowserEmptyView(
                title: "No spaces yet",
                description: "Create a Space to start storing files with Supadrive.",
                systemImage: "folder.badge.plus"
            ) {
                if model.canCreateSpace {
                    Button("New Space") { showingNewSpace = true }
                        .buttonStyle(.supadrivePrimary)
                }
            }
        } else if filteredSpaces.isEmpty {
            VStack(spacing: 0) {
                searchBar
                BrowserEmptyView(
                    title: "No matching spaces",
                    description: "Try a different search.",
                    systemImage: "magnifyingglass"
                )
            }
        } else if layout == .grid {
            gallery
        } else {
            list
        }
    }

    private var searchBar: some View {
        SupadriveSearchField(text: $search, prompt: "Search spaces")
            .padding(.horizontal, SupadriveDesign.screenPadding)
            .padding(.top, SupadriveDesign.compactSpacing)
            .padding(.bottom, SupadriveDesign.standardSpacing)
    }

    private var gallery: some View {
        ScrollView {
            searchBar
            LazyVGrid(
                columns: [GridItem(.adaptive(minimum: 120), spacing: SupadriveDesign.standardSpacing)],
                alignment: .leading,
                spacing: SupadriveDesign.contentPadding
            ) {
                ForEach(filteredSpaces) { space in
                    destination(for: space) {
                        SpaceTile(space: space)
                    }
                }
            }
            .supadriveGlassCluster()
            .padding(.horizontal, SupadriveDesign.screenPadding)
            .padding(.bottom, SupadriveDesign.sectionSpacing)
        }
    }

    private var list: some View {
        List {
            searchBar
                .listRowInsets(EdgeInsets())
                .listRowSeparator(.hidden)
                .listRowBackground(SupadriveDesign.pageBackground)
            ForEach(filteredSpaces) { space in
                destination(for: space) {
                    SpaceRow(space: space)
                }
                .listRowBackground(SupadriveDesign.pageBackground)
                .listRowSeparatorTint(SupadriveDesign.secondaryBorder)
                .listRowInsets(EdgeInsets(
                    top: SupadriveDesign.rowPadding,
                    leading: SupadriveDesign.screenPadding,
                    bottom: SupadriveDesign.rowPadding,
                    trailing: SupadriveDesign.screenPadding
                ))
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
    }

    @ViewBuilder private func destination<Label: View>(
        for space: FileSpace,
        @ViewBuilder label: () -> Label
    ) -> some View {
        if let credential = model.credential(for: space) {
            if let selection {
                Button {
                    model.selectWorkspace(for: space)
                    selection.wrappedValue = space.id
                } label: {
                    label()
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("space-\(space.id)")
            } else {
                label()
                    .contentShape(.rect)
                    .simultaneousGesture(TapGesture().onEnded {
                        model.selectWorkspace(for: space)
                    })
                    .hiddenNavigationLink {
                        SpaceBrowserView(space: space, credential: credential, appModel: model)
                    }
                    .accessibilityIdentifier("space-\(space.id)")
                    .accessibilityAddTraits(.isButton)
            }
        }
    }

    private var layoutPicker: some View {
        Picker("Layout", selection: $layout) {
            Image(systemName: "square.grid.2x2").tag(BrowserLayout.grid)
            Image(systemName: "list.bullet").tag(BrowserLayout.list)
        }
        .pickerStyle(.segmented)
        .frame(width: 96)
        .accessibilityLabel("Space layout")
    }

    private var workspacePicker: some View {
        Menu {
            ForEach(model.workspaceChoices, id: \.workspace.id) { membership in
                Button {
                    model.selectWorkspace(teamID: membership.team.id, workspaceID: membership.workspace.id)
                } label: {
                    if membership.team.id == model.selectedTeamID && membership.workspace.id == model.selectedWorkspaceID {
                        Label(membership.workspace.name, systemImage: "checkmark")
                    } else {
                        Text(membership.workspace.name)
                    }
                }
            }
        } label: {
            Label(model.selectedWorkspaceName, systemImage: "building.2")
        }
        .accessibilityLabel("Workspace")
    }

    @ToolbarContentBuilder
    private var accountToolbarItem: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            accountButton
        }
    }

    private var accountButton: some View {
        Button {
            showingAccount = true
        } label: {
            AccountAvatar(initials: AccountName.initials(from: model.email), size: 32)
        }
        .accessibilityLabel("Account")
    }

    @ViewBuilder private var statusBar: some View {
        if !model.status.isEmpty {
            Text(model.status)
                .font(.footnote)
                .foregroundStyle(SupadriveDesign.secondaryText)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, SupadriveDesign.screenPadding)
                .padding(.vertical, SupadriveDesign.contentPadding)
                .supadriveCard(radius: 0)
        }
    }
}
