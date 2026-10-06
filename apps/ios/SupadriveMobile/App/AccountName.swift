import Foundation
import SwiftUI

enum AccountName {
    static func initials(from email: String) -> String {
        let letters = parts(of: email).prefix(2).compactMap(\.first)
        guard !letters.isEmpty else { return "?" }
        return String(letters).uppercased()
    }

    static func display(from email: String) -> String {
        let words = parts(of: email).map { $0.prefix(1).uppercased() + $0.dropFirst() }
        return words.isEmpty ? email : words.joined(separator: " ")
    }

    private static func parts(of email: String) -> [Substring] {
        let name = email.split(separator: "@").first ?? Substring(email)
        return name.split { $0 == "." || $0 == "-" || $0 == "_" }
    }
}

struct AccountAvatar: View {
    let initials: String
    var size: Double = 32

    var body: some View {
        Text(initials)
            .font(size >= 36 ? .subheadline.weight(.medium) : .footnote.weight(.medium))
            .foregroundStyle(SupadriveDesign.alwaysWhiteText)
            .frame(width: size, height: size)
            .background(SupadriveDesign.accent, in: Circle())
            .overlay {
                Circle().strokeBorder(SupadriveDesign.secondaryBorder, lineWidth: SupadriveDesign.hairline)
            }
            .clipShape(Circle())
            .contentShape(Circle())
            .accessibilityHidden(true)
    }
}
