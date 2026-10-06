import SwiftUI

struct SettingsSection<Content: View>: View {
    let title: String
    var description: String?
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: SupadriveDesign.standardSpacing) {
            VStack(alignment: .leading, spacing: SupadriveDesign.tightSpacing) {
                Text(title)
                    .font(.body)
                    .foregroundStyle(SupadriveDesign.primaryText)
                if let description {
                    Text(description)
                        .font(.subheadline)
                        .foregroundStyle(SupadriveDesign.secondaryText)
                }
            }
            .padding(.horizontal, SupadriveDesign.tightSpacing)

            VStack(spacing: 0) { content }
                .supadriveCard()
        }
    }
}
