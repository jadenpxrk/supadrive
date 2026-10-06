import SwiftUI

struct BrowserGridView: View {
    @ObservedObject var model: SpaceBrowserModel
    let items: [NamespaceNode]
    let rename: (NamespaceNode) -> Void
    let move: (NamespaceNode) -> Void
    var share: ((NamespaceNode) -> Void)? = nil

    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    private var columns: [GridItem] {
        let minimum: Double = horizontalSizeClass == .regular ? 180 : 145
        return [GridItem(.adaptive(minimum: minimum), spacing: SupadriveDesign.contentPadding)]
    }

    var body: some View {
        ScrollView {
            SupadriveSearchField(text: $model.searchText, prompt: "Search this Space")
                .padding(.horizontal, SupadriveDesign.screenPadding)
                .padding(.top, SupadriveDesign.compactSpacing)
                .padding(.bottom, SupadriveDesign.standardSpacing)
            LazyVGrid(columns: columns, alignment: .leading, spacing: SupadriveDesign.looseSpacing) {
                ForEach(items) { node in
                    BrowserGridItem(model: model, node: node, rename: rename, move: move, share: share)
                }
            }
            .padding(.horizontal, SupadriveDesign.screenPadding)
            .padding(.bottom, SupadriveDesign.sectionSpacing)
        }
        .background(SupadriveDesign.pageBackground)
        .refreshable { await model.refresh(showActivity: false) }
    }
}
