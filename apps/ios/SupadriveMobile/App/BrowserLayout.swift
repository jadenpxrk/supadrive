import Foundation

enum BrowserLayout: String, CaseIterable, Identifiable {
    case grid
    case list

    var id: Self { self }
}
