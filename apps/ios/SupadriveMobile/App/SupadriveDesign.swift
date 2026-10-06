import SwiftUI

enum SupadriveDesign {
    static let tightSpacing: Double = 4
    static let compactSpacing: Double = 8
    static let standardSpacing: Double = 12
    static let sectionSpacing: Double = 24
    static let contentPadding: Double = 16

    static let screenPadding: Double = 20
    static let looseSpacing: Double = 32
    static let rowPadding: Double = 12

    static let smallRadius: Double = 4
    static let mediumRadius: Double = 6
    static let largeRadius: Double = 8
    static let extraLargeRadius: Double = 12

    static let cardRadius: Double = 12
    static let thumbnailRadius: Double = 10
    static let hairline: Double = 1
    static let minimumTapSize: Double = 44

    static let pageBackground = color(light: 0xFCFCFC, dark: 0x141414)
    static let washBackground = color(light: 0xF8F8F8, dark: 0x191919)
    static let elevatedBackground = color(light: 0xFFFFFF, dark: 0x1F1F1F)

    static let tintSecondary = color(light: 0x000000, lightAlpha: 0.06, dark: 0xFFFFFF, darkAlpha: 0.05)
    static let tintTertiary = color(light: 0x000000, lightAlpha: 0.04, dark: 0xFFFFFF, darkAlpha: 0.03)

    static let primaryText = color(light: 0x191919, dark: 0xFFFFFF)
    static let secondaryText = color(light: 0x7D7D7D, dark: 0x8E8E8E)
    static let alwaysWhiteText = color(light: 0xFFFFFF, dark: 0xFFFFFF)

    static let secondaryBorder = color(light: 0x000000, lightAlpha: 0.08, dark: 0xFFFFFF, darkAlpha: 0.04)
    static let primaryBorder = color(light: 0x000000, lightAlpha: 0.10, dark: 0xFFFFFF, darkAlpha: 0.08)

    static let accent = color(light: 0x7B83EB, dark: 0x7B83EB)
    static let accentMuted = color(light: 0x7B83EB, lightAlpha: 0.18, dark: 0x7B83EB, darkAlpha: 0.12)

    static let success = color(light: 0x00A558, dark: 0x00EC7E)
    static let destructive = color(light: 0xF53B3A, dark: 0xF53B3A)
    static let warning = color(light: 0xF58E3A, dark: 0xF58E3A)
    static let info = color(light: 0x337DF4, dark: 0x337DF4)
    static let purple = color(light: 0x956CDE, dark: 0x956CDE)

    private static func color(light: UInt32, dark: UInt32) -> Color {
        color(light: light, lightAlpha: 1, dark: dark, darkAlpha: 1)
    }

    private static func color(light: UInt32, lightAlpha: Double, dark: UInt32, darkAlpha: Double) -> Color {
        Color(uiColor: UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: dark, alpha: darkAlpha)
                : UIColor(hex: light, alpha: lightAlpha)
        })
    }
}

private extension UIColor {
    convenience init(hex: UInt32, alpha: Double) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: CGFloat(alpha)
        )
    }
}

extension View {
    func supadriveCard(radius: Double = SupadriveDesign.cardRadius) -> some View {
        modifier(SupadriveGlassSurface(
            radius: radius,
            interactive: false,
            fallback: .elevated
        ))
    }

    func supadriveTile(radius: Double = SupadriveDesign.thumbnailRadius) -> some View {
        modifier(SupadriveGlassSurface(
            radius: radius,
            interactive: false,
            fallback: .tint
        ))
    }

    func supadriveGlassField(focused: Bool, radius: Double = SupadriveDesign.largeRadius) -> some View {
        modifier(SupadriveGlassSurface(
            radius: radius,
            interactive: true,
            tinted: focused,
            fallback: .elevated
        ))
    }

    func supadriveSheetCanvas() -> some View {
        modifier(SupadriveSheetCanvas())
    }

    @ViewBuilder
    func supadriveGlassCluster(spacing: Double = SupadriveDesign.standardSpacing) -> some View {
        if #available(iOS 26.0, *) {
            GlassEffectContainer(spacing: spacing) { self }
        } else {
            self
        }
    }

    func hiddenNavigationLink<Destination: View>(@ViewBuilder destination: () -> Destination) -> some View {
        overlay {
            hiddenLink(
                NavigationLink(destination: destination) {
                    Color.clear.contentShape(.rect)
                }
            )
        }
    }

    func hiddenNavigationValue<Value: Hashable>(_ value: Value) -> some View {
        overlay {
            hiddenLink(
                NavigationLink(value: value) {
                    Color.clear.contentShape(.rect)
                }
            )
        }
    }

    @ViewBuilder
    private func hiddenLink<Link: View>(_ link: Link) -> some View {
        if #available(iOS 17.0, *) {
            link
                .buttonStyle(.plain)
                .navigationLinkIndicatorVisibility(.hidden)
                .accessibilityHidden(true)
        } else {
            link
                .buttonStyle(.plain)
                .accessibilityHidden(true)
        }
    }

    func supadriveBorder(_ edge: Edge) -> some View {
        overlay(alignment: edge.alignment) {
            Rectangle()
                .fill(SupadriveDesign.secondaryBorder)
                .frame(
                    width: edge == .leading || edge == .trailing ? SupadriveDesign.hairline : nil,
                    height: edge == .top || edge == .bottom ? SupadriveDesign.hairline : nil
                )
        }
    }
}

private extension Edge {
    var alignment: Alignment {
        switch self {
        case .top: .top
        case .bottom: .bottom
        case .leading: .leading
        case .trailing: .trailing
        }
    }
}

private struct SupadriveGlassSurface: ViewModifier {
    enum Fallback {
        case elevated
        case tint
        case wash
    }

    var radius: Double
    var interactive: Bool
    var tinted: Bool = false
    var fallback: Fallback

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        if #available(iOS 26.0, *) {
            content.glassEffect(glass, in: shape)
        } else {
            content
                .background(fallbackFill, in: shape)
                .overlay {
                    shape.strokeBorder(
                        tinted ? SupadriveDesign.accent : SupadriveDesign.secondaryBorder,
                        lineWidth: tinted ? 2 : SupadriveDesign.hairline
                    )
                }
        }
    }

    @available(iOS 26.0, *)
    private var glass: Glass {
        var value = interactive ? Glass.regular.interactive() : Glass.regular
        if tinted { value = value.tint(SupadriveDesign.accent) }
        return value
    }

    private var fallbackFill: Color {
        switch fallback {
        case .elevated: SupadriveDesign.elevatedBackground
        case .tint: SupadriveDesign.tintSecondary
        case .wash: SupadriveDesign.washBackground
        }
    }
}

private struct SupadriveSheetCanvas: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content
        } else {
            content.background(SupadriveDesign.pageBackground)
        }
    }
}
