import SwiftUI

struct SpaceTile: View {
    let space: FileSpace

    @ScaledMetric(relativeTo: .largeTitle) private var glyphSize: Double = 42

    var body: some View {
        VStack(spacing: SupadriveDesign.compactSpacing) {
            Image(systemName: "folder.fill")
                .font(.system(size: glyphSize))
                .foregroundStyle(SupadriveDesign.secondaryText)
                .frame(maxWidth: .infinity)
                .frame(height: glyphSize * 1.5)

            Text(space.name)
                .font(.footnote)
                .foregroundStyle(SupadriveDesign.primaryText)
                .lineLimit(2)
                .minimumScaleFactor(0.8)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity, minHeight: 36, maxHeight: 36, alignment: .top)
        }
        .padding(.vertical, SupadriveDesign.contentPadding)
        .padding(.horizontal, SupadriveDesign.standardSpacing)
        .frame(maxWidth: .infinity, alignment: .top)
        .supadriveCard()
        .contentShape(.rect)
    }
}
