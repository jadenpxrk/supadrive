import ExtensionFoundation
import Foundation
import FSKit

@main
struct SupadriveFSKitExtensionProbe: UnaryFileSystemExtension {
    var fileSystem: FSUnaryFileSystem & FSUnaryFileSystemOperations {
        SupadriveUnaryFileSystemProbe()
    }
}
