import SwiftUI

enum SupadriveButtonProminence {
    case primary
    case ghost
}

enum SupadriveButtonLayout {
    case fit
    case full
}

struct SupadriveButtonStyle: ButtonStyle {
    var prominence: SupadriveButtonProminence = .ghost
    var layout: SupadriveButtonLayout = .fit

    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.medium))
            .foregroundStyle(foreground)
            .padding(.horizontal, prominence == .primary ? SupadriveDesign.sectionSpacing : SupadriveDesign.standardSpacing)
            .padding(.vertical, 10)
            .frame(maxWidth: layout == .full ? .infinity : nil)
            .frame(minHeight: SupadriveDesign.minimumTapSize)
            .contentShape(.rect)
            .opacity(isEnabled ? 1 : 0.4)
            .modifier(SupadriveGlassButtonBackground(prominence: prominence, pressed: configuration.isPressed))
    }

    private var foreground: Color {
        switch prominence {
        case .primary: SupadriveDesign.onAccentText
        case .ghost: SupadriveDesign.accent
        }
    }

}

private struct SupadriveGlassButtonBackground: ViewModifier {
    var prominence: SupadriveButtonProminence
    var pressed: Bool

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: SupadriveDesign.largeRadius, style: .continuous)
        if #available(iOS 26.0, *) {
            content.glassEffect(glass, in: shape)
        } else {
            content.background(legacyFill, in: shape)
        }
    }

    @available(iOS 26.0, *)
    private var glass: Glass {
        switch prominence {
        case .primary:
            Glass.regular.tint(SupadriveDesign.accent).interactive()
        case .ghost:
            Glass.regular.interactive()
        }
    }

    private var legacyFill: Color {
        switch prominence {
        case .primary:
            SupadriveDesign.accent.opacity(pressed ? 0.85 : 1)
        case .ghost:
            SupadriveDesign.accentMuted.opacity(pressed ? 1 : 0)
        }
    }
}

extension ButtonStyle where Self == SupadriveButtonStyle {
    static var supadrivePrimary: SupadriveButtonStyle {
        SupadriveButtonStyle(prominence: .primary)
    }

    static var supadriveGhost: SupadriveButtonStyle {
        SupadriveButtonStyle(prominence: .ghost)
    }

    static var supadrivePrimaryFull: SupadriveButtonStyle {
        SupadriveButtonStyle(prominence: .primary, layout: .full)
    }
}

extension SupadriveDesign {
    static var onAccentText: Color { alwaysWhiteText }
}
