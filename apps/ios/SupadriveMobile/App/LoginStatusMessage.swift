import SwiftUI

struct LoginStatusMessage: View {
    let status: String

    var body: some View {
        if !status.isEmpty {
            Text(status)
                .font(.footnote)
                .foregroundStyle(SupadriveDesign.secondaryText)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
        }
    }
}
