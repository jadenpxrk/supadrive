import SwiftUI

struct SettingsRow<Accessory: View>: View {
    let label: String
    let value: String
    var first: Bool = false
    @ViewBuilder var accessory: Accessory

    var body: some View {
        HStack(spacing: SupadriveDesign.contentPadding) {
            VStack(alignment: .leading, spacing: SupadriveDesign.tightSpacing) {
                Text(label)
                    .font(.body)
                    .foregroundStyle(SupadriveDesign.primaryText)
                if !value.isEmpty {
                    Text(value)
                        .font(.subheadline)
                        .foregroundStyle(SupadriveDesign.secondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 0)
            accessory
        }
        .padding(SupadriveDesign.contentPadding)
        .overlay(alignment: .top) {
            if !first {
                Rectangle()
                    .fill(SupadriveDesign.secondaryBorder)
                    .frame(height: SupadriveDesign.hairline)
            }
        }
    }
}

extension SettingsRow where Accessory == EmptyView {
    init(label: String, value: String, first: Bool = false) {
        self.init(label: label, value: value, first: first, accessory: { EmptyView() })
    }
}
