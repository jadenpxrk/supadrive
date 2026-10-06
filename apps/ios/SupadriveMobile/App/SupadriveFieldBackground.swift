import SwiftUI

struct SupadriveFieldBackground: ViewModifier {
    var focused: Bool = false

    func body(content: Content) -> some View {
        content
            .padding(.horizontal, SupadriveDesign.contentPadding)
            .frame(minHeight: SupadriveDesign.minimumTapSize + 4)
            .supadriveGlassField(focused: focused)
            .animation(.easeOut(duration: 0.15), value: focused)
    }
}

extension View {
    func supadriveField(focused: Bool = false) -> some View {
        modifier(SupadriveFieldBackground(focused: focused))
    }
}

struct SupadriveSearchField: View {
    @Binding var text: String
    var prompt: String

    @FocusState private var focused: Bool

    var body: some View {
        HStack(spacing: SupadriveDesign.compactSpacing) {
            Image(systemName: "magnifyingglass")
                .font(.subheadline)
                .foregroundStyle(SupadriveDesign.secondaryText)
            TextField(prompt, text: $text)
                .font(.subheadline)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .focused($focused)
            if !text.isEmpty {
                Button {
                    text = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.subheadline)
                        .foregroundStyle(SupadriveDesign.secondaryText)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, SupadriveDesign.standardSpacing)
        .frame(minHeight: 36)
        .supadriveGlassField(focused: focused)
        .accessibilityLabel(prompt)
    }
}
