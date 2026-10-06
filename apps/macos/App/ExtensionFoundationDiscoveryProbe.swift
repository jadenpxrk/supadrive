import ExtensionFoundation

@main
struct ExtensionFoundationDiscoveryProbe {
    static func main() async {
        let extensionPointID = "com.apple.fskit.fsmodule"

        do {
            let identities = try AppExtensionIdentity.matching(appExtensionPointIDs: extensionPointID)
            var iterator = identities.makeAsyncIterator()
            let firstBatch = await iterator.next() ?? []

            print("matching.status=ok")
            print("matching.count=\(firstBatch.count)")
            for identity in firstBatch {
                print("matching.identity.bundleIdentifier=\(identity.bundleIdentifier)")
                print("matching.identity.extensionPointIdentifier=\(identity.extensionPointIdentifier)")
                print("matching.identity.localizedName=\(identity.localizedName)")
            }
        } catch {
            print("matching.status=error")
            print("matching.error=\(error)")
        }

        if #available(macOS 26.0, *) {
            do {
                let extensionPoint = try AppExtensionPoint(identifier: "com.apple.fskit.fsmodule")
                let monitor = try await AppExtensionPoint.Monitor(appExtensionPoint: extensionPoint)

                print("monitor.status=ok")
                print("monitor.identities.count=\(monitor.identities.count)")
                print("monitor.state.identities.count=\(monitor.state.identities.count)")
                print("monitor.state.unapprovedCount=\(monitor.state.unapprovedCount)")
                print("monitor.state.disabledCount=\(monitor.state.disabledCount)")
                for identity in monitor.identities {
                    print("monitor.identity.bundleIdentifier=\(identity.bundleIdentifier)")
                    print("monitor.identity.extensionPointIdentifier=\(identity.extensionPointIdentifier)")
                    print("monitor.identity.localizedName=\(identity.localizedName)")
                }
            } catch {
                print("monitor.status=error")
                print("monitor.error=\(error)")
            }
        } else {
            print("monitor.status=unavailable")
        }
    }
}
