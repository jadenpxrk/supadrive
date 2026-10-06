import QuickLook
import SwiftUI

struct SpaceBrowserView: View {
    @StateObject private var model: SpaceBrowserModel
    @ObservedObject private var appModel: AppModel

    init(space: FileSpace, credential: MobileCredential, appModel: AppModel) {
        _model = StateObject(wrappedValue: SpaceBrowserModel(
            space: space,
            credential: credential,
            thumbnailCache: FileThumbnailCache(userID: appModel.userID ?? "signed-out")
        ))
        self.appModel = appModel
    }

    var body: some View {
        SpaceBrowserFolderView(
            model: model,
            appModel: appModel,
            folder: BrowserFolder(identifier: NamespaceTree.rootIdentifier, name: model.space.name)
        )
        .navigationDestination(for: BrowserFolder.self) { folder in
            SpaceBrowserFolderView(model: model, appModel: appModel, folder: folder)
        }
        .task {
            appModel.selectWorkspace(for: model.space)
            await model.start()
        }
        .onDisappear(perform: model.stop)
        .quickLookPreview($model.previewURL)
        .fullScreenCover(item: $model.streamPreview) { item in
            NavigationStack {
                StreamPreviewView(item: item) {
                    model.streamPreview = nil
                }
            }
        }
        .alert(item: $model.presentedError) { error in
            Alert(title: Text("Supadrive couldn’t finish that"), message: Text(error.message))
        }
    }
}
