import SwiftUI

struct VerificationCodeField: View {
    @Binding var code: String

    private let length = 6

    @FocusState private var editing: Bool
    @ScaledMetric(relativeTo: .title2) private var slotHeight: Double = 56

    var body: some View {
        Button(action: beginEditing) {
            HStack(spacing: SupadriveDesign.compactSpacing) {
                ForEach(0..<length, id: \.self) { index in
                    slot(at: index)
                }
            }
            .supadriveGlassCluster(spacing: SupadriveDesign.compactSpacing)
        }
        .buttonStyle(.plain)
        .background {
            TextField("", text: $code)
                .textContentType(.oneTimeCode)
                .keyboardType(.numberPad)
                .focused($editing)
                .opacity(0)
                .accessibilityHidden(true)
                .onChange(of: code) { value in
                    let digits = String(value.filter(\.isNumber).prefix(length))
                    if digits != value { code = digits }
                }
        }
        .accessibilityRepresentation {
            TextField("Six-digit code", text: $code)
        }
        .onAppear { editing = true }
    }

    private func beginEditing() {
        editing = true
    }

    private func slot(at index: Int) -> some View {
        let characters = Array(code)
        let filled = index < characters.count
        let active = editing && index == min(characters.count, length - 1)

        return Text(filled ? String(characters[index]) : " ")
            .font(.title2.monospacedDigit())
            .foregroundStyle(SupadriveDesign.primaryText)
            .frame(maxWidth: .infinity)
            .frame(height: slotHeight)
            .supadriveGlassField(focused: active)
    }
}
