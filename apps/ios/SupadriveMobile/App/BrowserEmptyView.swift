import SwiftUI

struct BrowserEmptyView<Actions: View>: View {
    let title: String
    let description: String
    let systemImage: String
    var loading: Bool = false
    var tint: Color = SupadriveDesign.secondaryText
    @ViewBuilder var actions: Actions

    var body: some View {
        VStack(spacing: SupadriveDesign.sectionSpacing) {
            media
            VStack(spacing: SupadriveDesign.compactSpacing) {
                Text(title)
                    .font(.headline)
                    .foregroundStyle(SupadriveDesign.primaryText)
                Text(description)
                    .font(.subheadline)
                    .foregroundStyle(SupadriveDesign.secondaryText)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            actions
                .padding(.top, SupadriveDesign.tightSpacing)
        }
        .frame(maxWidth: 360)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(SupadriveDesign.looseSpacing)
        .accessibilityElement(children: .contain)
    }

    private var media: some View {
        Group {
            if loading {
                ProgressView()
            } else {
                Image(systemName: systemImage)
                    .font(.title2)
                    .foregroundStyle(tint)
                    .accessibilityHidden(true)
            }
        }
        .frame(width: 56, height: 56)
        .supadriveTile(radius: SupadriveDesign.extraLargeRadius)
    }
}

extension BrowserEmptyView where Actions == EmptyView {
    init(
        title: String,
        description: String,
        systemImage: String,
        loading: Bool = false,
        tint: Color = SupadriveDesign.secondaryText
    ) {
        self.init(
            title: title,
            description: description,
            systemImage: systemImage,
            loading: loading,
            tint: tint,
            actions: { EmptyView() }
        )
    }
}
