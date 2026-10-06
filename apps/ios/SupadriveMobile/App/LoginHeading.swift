import SwiftUI

struct LoginHeading: View {
    let title: String
    let subtitle: String

    var body: some View {
        VStack(spacing: SupadriveDesign.standardSpacing) {
            Text(title)
                .font(.title2)
                .bold()
                .foregroundStyle(SupadriveDesign.primaryText)
            Text(subtitle)
                .font(.subheadline)
                .foregroundStyle(SupadriveDesign.secondaryText)
        }
        .multilineTextAlignment(.center)
    }
}
