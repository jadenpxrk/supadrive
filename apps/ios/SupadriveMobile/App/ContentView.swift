import SwiftUI

struct ContentView: View {
    @ObservedObject var model: AppModel

    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @State private var selectedSpaceID: FileSpace.ID?
    @State private var columnVisibility: NavigationSplitViewVisibility = .all

    var body: some View {
        content
            .tint(SupadriveDesign.accent)
            .disabled(model.loading)
            .overlay {
                if model.loading {
                    LoadingOverlay()
                }
            }
    }

    @ViewBuilder private var content: some View {
#if DEBUG
        if SupadrivePreviewMode.isActive {
            previewContent
        } else {
            signedInContent
        }
#else
        signedInContent
#endif
    }

    @ViewBuilder private var signedInContent: some View {
        if !model.sessionReady {
            SessionRestoreView()
        } else if !model.signedIn {
            NavigationStack { LoginView(model: model) }
        } else if horizontalSizeClass == .regular {
            splitLayout
        } else {
            NavigationStack { SpacesView(model: model) }
        }
    }

    private var splitLayout: some View {
        NavigationSplitView(columnVisibility: $columnVisibility) {
            SpacesView(model: model, selection: $selectedSpaceID)
        } detail: {
            if let space = model.selectedSpaces.first(where: { $0.id == selectedSpaceID }),
               let credential = model.credential(for: space) {
                NavigationStack {
                    SpaceBrowserView(space: space, credential: credential, appModel: model)
                }
                .id(space.id)
            } else {
                BrowserEmptyView(
                    title: "No Space selected",
                    description: "Choose a Space on the left to browse its files.",
                    systemImage: "folder"
                )
                .background(SupadriveDesign.pageBackground)
            }
        }
        .navigationSplitViewStyle(.balanced)
        .onAppear {
            if selectedSpaceID == nil { selectedSpaceID = model.selectedSpaces.first?.id }
        }
        .onChange(of: model.selectedSpaces.map(\.id)) { ids in
            if selectedSpaceID == nil || !ids.contains(where: { $0 == selectedSpaceID }) {
                selectedSpaceID = ids.first
            }
        }
    }

#if DEBUG
    @ViewBuilder private var previewContent: some View {
        switch SupadrivePreviewMode.screen {
        case .none:
            EmptyView()
        case .login:
            NavigationStack { LoginView(model: model) }
        case .settings:
            NavigationStack { AccountSettingsView(model: model) }
        case .browserGallery, .browserList, .browserEmpty, .browserLoading, .browserUploading:
            if let space = model.selectedSpaces.first, let credential = model.credential(for: space) {
                NavigationStack {
                    SpaceBrowserView(space: space, credential: credential, appModel: model)
                }
            }
        case .spaces, .spacesList, .spacesEmpty:
            signedInContent
        }
    }
#endif
}

private struct SessionRestoreView: View {
    var body: some View {
        VStack(spacing: SupadriveDesign.sectionSpacing) {
            SupadriveMark()
            ProgressView()
                .controlSize(.regular)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(SupadriveDesign.pageBackground)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Signing in")
    }
}
