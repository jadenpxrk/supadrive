import SwiftUI

struct BrowserListView: View {
    @ObservedObject var model: SpaceBrowserModel
    let items: [NamespaceNode]
    let rename: (NamespaceNode) -> Void
    let move: (NamespaceNode) -> Void
    var share: ((NamespaceNode) -> Void)? = nil

    var body: some View {
        List {
            SupadriveSearchField(text: $model.searchText, prompt: "Search this Space")
                .padding(.horizontal, SupadriveDesign.screenPadding)
                .padding(.top, SupadriveDesign.compactSpacing)
                .padding(.bottom, SupadriveDesign.standardSpacing)
                .listRowInsets(EdgeInsets())
                .listRowSeparator(.hidden)
                .listRowBackground(SupadriveDesign.pageBackground)
            ForEach(items) { node in
                BrowserListRow(model: model, node: node, rename: rename, move: move, share: share)
                    .listRowBackground(SupadriveDesign.pageBackground)
                    .listRowSeparatorTint(SupadriveDesign.secondaryBorder)
                    .listRowInsets(EdgeInsets(
                        top: SupadriveDesign.rowPadding,
                        leading: SupadriveDesign.screenPadding,
                        bottom: SupadriveDesign.rowPadding,
                        trailing: SupadriveDesign.screenPadding
                    ))
                    .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(SupadriveDesign.pageBackground)
        .refreshable { await model.refresh(showActivity: false) }
    }
}
