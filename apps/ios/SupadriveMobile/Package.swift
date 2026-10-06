// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "SupadriveMobileCore",
    platforms: [.macOS(.v13), .iOS(.v16)],
    products: [.library(name: "SupadriveMobileCore", targets: ["SupadriveMobileCore"])],
    targets: [
        .target(
            name: "SupadriveMobileCore",
            path: ".",
            exclude: ["App", "README.md", "Resources", "Tests", "project.yml"],
            sources: ["Core"]
        ),
        .testTarget(name: "SupadriveMobileCoreTests", dependencies: ["SupadriveMobileCore"], path: "Tests"),
    ]
)
