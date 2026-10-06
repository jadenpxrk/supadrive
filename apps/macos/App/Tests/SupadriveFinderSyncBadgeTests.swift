import Foundation

@main
struct SupadriveFinderSyncBadgeTests {
    static func main() {
        runBadgeIdentifierChecks()
        runPinStateDecodeChecks()
        print("Finder Sync badge tests passed")
    }

    static func runBadgeIdentifierChecks() {
        let state = SupadriveFinderPinState(
            mountPath: "/Volumes/Supadrive/R2",
            paths: ["/clip.mov", "/Shoots", "/broken.mov"],
            pinning: ["/Shoots"],
            failed: ["/broken.mov"]
        )
        guard supadriveFinderBadgeIdentifier(forRelativePath: "/other.mov", state: state) == "" else {
            fatalError("unpinned files must not be badged")
        }
        guard supadriveFinderBadgeIdentifier(forRelativePath: "/clip.mov", state: state) == supadriveFinderBadgePinned else {
            fatalError("fully cached pins must badge as pinned")
        }
        guard supadriveFinderBadgeIdentifier(forRelativePath: "/Shoots/day1/a.mov", state: state) == supadriveFinderBadgePinning else {
            fatalError("children of a downloading pin must badge as pinning")
        }
        guard supadriveFinderBadgeIdentifier(forRelativePath: "/broken.mov", state: state) == supadriveFinderBadgeFailed else {
            fatalError("failed pins must badge as failed")
        }
        guard supadriveFinderBadgeIdentifier(forRelativePath: "/clip.mov", state: .empty) == "" else {
            fatalError("empty state must clear badges")
        }
    }

    static func runPinStateDecodeChecks() {
        let object = """
        {"mountPath":"/Volumes/Supadrive/R2","paths":["/clip.mov"],"pinning":["/clip.mov"],"failed":[]}
        """
        guard let state = supadriveFinderDecodePinState(object) else {
            fatalError("pin state payload must decode")
        }
        guard state.mountPath == "/Volumes/Supadrive/R2",
              state.paths == ["/clip.mov"],
              state.pinning == ["/clip.mov"],
              state.failed == [] else {
            fatalError("pin state payload decoded the wrong fields")
        }
        // Older helpers omit pinning/failed; decode must stay compatible.
        guard let legacy = supadriveFinderDecodePinState("{\"mountPath\":\"/Volumes/Supadrive/R2\",\"paths\":[]}") else {
            fatalError("legacy pin state payload must decode")
        }
        guard legacy.pinning == nil, legacy.failed == nil else {
            fatalError("legacy pin state payload must leave badge arrays nil")
        }
        guard supadriveFinderDecodePinState("{\"paths\":[]}") == nil else {
            fatalError("pin state without a mount path must be rejected")
        }
        guard supadriveFinderDecodePinState("not json") == nil else {
            fatalError("malformed pin state must be rejected")
        }
    }
}
