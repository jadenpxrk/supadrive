import SwiftUI

struct SpaceRow: View {
    let space: FileSpace

    var body: some View {
        HStack(spacing: SupadriveDesign.standardSpacing) {
            Image(systemName: "folder.fill")
                .font(.title3)
                .foregroundStyle(SupadriveDesign.secondaryText)
                .frame(width: 28)

            VStack(alignment: .leading, spacing: SupadriveDesign.tightSpacing) {
                Text(space.name)
                    .font(.body)
                    .foregroundStyle(SupadriveDesign.primaryText)
                    .lineLimit(1)
                Text("Browse and manage files")
                    .font(.caption)
                    .foregroundStyle(SupadriveDesign.secondaryText)
                    .lineLimit(1)
            }

            Spacer(minLength: 0)
        }
        .padding(.vertical, SupadriveDesign.compactSpacing)
        .contentShape(.rect)
    }
}
