import SwiftUI

struct LoadingOverlay: View {
    var body: some View {
        ZStack {
            Color.black.opacity(0.12).ignoresSafeArea()
            VStack(spacing: SupadriveDesign.standardSpacing) {
                ProgressView()
                Text("Working…")
                    .font(.footnote)
                    .foregroundStyle(SupadriveDesign.secondaryText)
            }
            .padding(.horizontal, SupadriveDesign.sectionSpacing)
            .padding(.vertical, SupadriveDesign.contentPadding)
            .supadriveCard()
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Working")
    }
}
