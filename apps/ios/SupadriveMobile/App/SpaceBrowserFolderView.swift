import SwiftUI
import UniformTypeIdentifiers

struct SpaceBrowserFolderView: View {
    @ObservedObject var model: SpaceBrowserModel
    @ObservedObject var appModel: AppModel
    let folder: BrowserFolder

    @State private var showingCreateFolder = false
    @State private var showingImporter = false
    @State private var renamingNode: NamespaceNode?
    @State private var movingNode: NamespaceNode?
    @State private var sharingNode: NamespaceNode?
    @State private var showingTrash = false

    private var items: [NamespaceNode] { model.items(in: folder.identifier) }

    var body: some View {
        Group {
            if model.tree == nil {
                BrowserEmptyView(
                    title: "Loading Space…",
                    description: "Supadrive is fetching the latest file list for this Space.",
                    systemImage: "arrow.clockwise",
                    loading: true
                )
            } else if items.isEmpty {
                VStack(spacing: 0) {
                    searchBar
                    emptyState
                }
            } else if model.layout == .grid {
                BrowserGridView(model: model, items: items, rename: beginRename, move: beginMove, share: appModel.isOwner ? beginShare : nil)
            } else {
                BrowserListView(model: model, items: items, rename: beginRename, move: beginMove, share: appModel.isOwner ? beginShare : nil)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(SupadriveDesign.pageBackground)
        .navigationTitle(folder.name)
        .safeAreaInset(edge: .bottom) {
            if model.transferState.active {
                BrowserSyncStatusView(state: model.transferState, revision: model.manifest?.revision)
            }
        }
        .toolbar {
            ToolbarItem(placement: .principal) {
                Picker("Layout", selection: $model.layout) {
                    Image(systemName: "square.grid.2x2").tag(BrowserLayout.grid)
                    Image(systemName: "list.bullet").tag(BrowserLayout.list)
                }
                .pickerStyle(.segmented)
                .frame(width: 96)
                .accessibilityLabel("Layout")
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                Menu {
                    Picker("Show", selection: $model.itemFilter) {
                        Text("All items").tag(BrowserItemFilter.all)
                        Text("Folders").tag(BrowserItemFilter.folders)
                        Text("Files").tag(BrowserItemFilter.files)
                    }
                    Picker("Sort", selection: $model.itemSort) {
                        Text("Name (A–Z)").tag(BrowserItemSort.nameAscending)
                        Text("Name (Z–A)").tag(BrowserItemSort.nameDescending)
                        Text("Size (largest)").tag(BrowserItemSort.sizeDescending)
                        Text("Size (smallest)").tag(BrowserItemSort.sizeAscending)
                    }
                } label: {
                    Image(systemName: "line.3.horizontal.decrease")
                }
                .accessibilityLabel("Filter")
                Menu("Add", systemImage: "plus") {
                    Button("New Folder", systemImage: "folder.badge.plus", action: showCreateFolder)
                    Button("Upload Files", systemImage: "square.and.arrow.up", action: showImporter)
                }
                Menu {
                    Button("Refresh", systemImage: "arrow.clockwise", action: refresh)
                    Button("Trash", systemImage: "trash") { showingTrash = true }
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .accessibilityLabel("More")
            }
        }
        .fileImporter(
            isPresented: $showingImporter,
            allowedContentTypes: [.item],
            allowsMultipleSelection: true,
            onCompletion: importFiles
        )
        .sheet(isPresented: $showingCreateFolder) {
            CreateFolderSheet { name in
                Task { await model.createFolder(named: name, in: folder.identifier) }
            }
        }
        .sheet(item: $renamingNode) { node in
            RenameItemSheet(node: node) { name in
                Task { await model.rename(node, to: name) }
            }
        }
        .sheet(item: $movingNode) { node in
            MoveItemSheet(node: node, folders: model.folders(excluding: node)) { parentIdentifier in
                Task { await model.move(node, to: parentIdentifier) }
            }
        }
        .sheet(item: $sharingNode) { node in
            ShareFolderSheet(model: model, node: node, members: appModel.directory?.members ?? [])
        }
        .sheet(isPresented: $showingTrash) {
            SpaceTrashView(model: model)
        }
    }

    private var isRoot: Bool { folder.identifier == NamespaceTree.rootIdentifier }

    private var searchBar: some View {
        SupadriveSearchField(text: $model.searchText, prompt: "Search this Space")
            .padding(.horizontal, SupadriveDesign.screenPadding)
            .padding(.top, SupadriveDesign.compactSpacing)
            .padding(.bottom, SupadriveDesign.standardSpacing)
    }

    @ViewBuilder private var emptyState: some View {
        if model.hasActiveFilters {
            BrowserEmptyView(
                title: "No matching items",
                description: "Try a different search or filter.",
                systemImage: "magnifyingglass"
            )
        } else {
            BrowserEmptyView(
                title: isRoot ? "This Space is empty" : "This folder is empty",
                description: "Create a folder or add files to this Space.",
                systemImage: "folder"
            ) {
                HStack(spacing: SupadriveDesign.compactSpacing) {
                    Button("New Folder", action: showCreateFolder)
                        .buttonStyle(.supadriveGhost)
                    Button("Add files", action: showImporter)
                        .buttonStyle(.supadrivePrimary)
                }
            }
        }
    }

    private func showCreateFolder() {
        showingCreateFolder = true
    }

    private func showImporter() {
        showingImporter = true
    }

    private func beginRename(_ node: NamespaceNode) {
        renamingNode = node
    }

    private func beginMove(_ node: NamespaceNode) {
        movingNode = node
    }

    private func beginShare(_ node: NamespaceNode) {
        sharingNode = node
    }

    private func refresh() {
        Task { await model.refresh() }
    }

    private func importFiles(_ result: Result<[URL], any Error>) {
        do {
            let urls = try result.get()
            Task { await model.upload(urls, to: folder.identifier) }
        } catch {
            model.presentedError = BrowserPresentedError(message: error.localizedDescription)
        }
    }
}
