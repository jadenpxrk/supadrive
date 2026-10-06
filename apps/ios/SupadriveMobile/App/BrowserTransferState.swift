import Foundation

enum BrowserTransferState: Equatable {
    case idle
    case refreshing
    case uploading(name: String, fraction: Double)
    case finalizing(name: String)
    case downloading(name: String)

    var active: Bool { self != .idle }
}
