import AppKit
import SwiftUI

enum SupadriveDashboardTheme {
    static let background = Color(red: 0.972, green: 0.976, blue: 0.984)
    static let topBar = Color(red: 1.000, green: 1.000, blue: 1.000)
    static let rail = Color(red: 0.985, green: 0.987, blue: 0.992)
    static let sidebar = Color(red: 0.950, green: 0.955, blue: 0.965)
    static let contentPanel = Color(red: 1.000, green: 1.000, blue: 1.000)
    static let panel1 = Color(red: 0.980, green: 0.982, blue: 0.988)
    static let panel2 = Color(red: 0.925, green: 0.933, blue: 0.946)
    static let border = Color(red: 0.835, green: 0.850, blue: 0.875)
    static let divider = Color(red: 0.810, green: 0.825, blue: 0.855)
    static let primaryText = Color(red: 0.090, green: 0.105, blue: 0.135)
    static let secondaryText = Color(red: 0.335, green: 0.365, blue: 0.430)
    static let mutedText = Color(red: 0.555, green: 0.585, blue: 0.650)
    static let accent = Color(red: 0.180, green: 0.420, blue: 0.950)
}

struct SupadriveDashboardTextField: NSViewRepresentable {
    var placeholder: String
    @Binding var text: String

    func makeCoordinator() -> Coordinator {
        Coordinator(text: $text)
    }

    func makeNSView(context: Context) -> NSTextField {
        let field = SupadriveDashboardNSTextField(string: text)
        field.placeholderString = placeholder
        field.isEditable = true
        field.isSelectable = true
        field.isBordered = false
        field.drawsBackground = false
        field.focusRingType = .none
        field.font = NSFont.systemFont(ofSize: 16, weight: .semibold)
        field.textColor = NSColor(red: 0.090, green: 0.105, blue: 0.135, alpha: 1)
        field.placeholderAttributedString = NSAttributedString(
            string: placeholder,
            attributes: [
                .foregroundColor: NSColor(red: 0.555, green: 0.585, blue: 0.650, alpha: 1),
                .font: NSFont.systemFont(ofSize: 16, weight: .semibold)
            ]
        )
        field.delegate = context.coordinator
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return field
    }

    func updateNSView(_ field: NSTextField, context: Context) {
        if field.stringValue != text {
            field.stringValue = text
        }
        if field.placeholderString != placeholder {
            field.placeholderString = placeholder
        }
    }

    final class Coordinator: NSObject, NSTextFieldDelegate {
        @Binding var text: String

        init(text: Binding<String>) {
            _text = text
        }

        func controlTextDidChange(_ notification: Notification) {
            guard let field = notification.object as? NSTextField else {
                return
            }
            text = field.stringValue
        }
    }
}

private final class SupadriveDashboardNSTextField: NSTextField {
    override var acceptsFirstResponder: Bool { true }

    override func mouseDown(with event: NSEvent) {
        window?.makeFirstResponder(self)
        super.mouseDown(with: event)
    }
}

struct SupadriveDashboardPlainButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .contentShape(Rectangle())
            .scaleEffect(configuration.isPressed ? 0.985 : 1)
            .opacity(configuration.isPressed ? 0.82 : 1)
            .animation(.easeOut(duration: 0.08), value: configuration.isPressed)
    }
}

struct SupadrivePrimaryDashboardButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 14, weight: .bold))
            .foregroundStyle(.white)
            .padding(.horizontal, 18)
            .frame(height: 42)
            .background(SupadriveDashboardTheme.accent, in: Capsule())
            .scaleEffect(configuration.isPressed ? 0.985 : 1)
            .opacity(configuration.isPressed ? 0.86 : 1)
            .animation(.easeOut(duration: 0.08), value: configuration.isPressed)
    }
}

struct SupadriveSecondaryDashboardButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 14, weight: .bold))
            .foregroundStyle(SupadriveDashboardTheme.primaryText)
            .padding(.horizontal, 18)
            .frame(height: 42)
            .background(Color.white, in: Capsule())
            .overlay(Capsule().stroke(SupadriveDashboardTheme.border, lineWidth: 1))
            .scaleEffect(configuration.isPressed ? 0.985 : 1)
            .opacity(configuration.isPressed ? 0.86 : 1)
            .animation(.easeOut(duration: 0.08), value: configuration.isPressed)
    }
}

