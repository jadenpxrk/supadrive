import FSKit
import Foundation
import OSLog

final class SupadriveUnaryFileSystemProbe: FSUnaryFileSystem, FSUnaryFileSystemOperations {
    private static let fallbackVolumeUUID = UUID(uuidString: "2A860B5A-985A-49B6-BE12-A65602084747")!
    private var loadedResource: FSGenericURLResource?

    private func displayName(for resource: FSGenericURLResource) -> String {
        guard let components = URLComponents(url: resource.url, resolvingAgainstBaseURL: false),
              let raw = components.queryItems?.first(where: { $0.name == "name" })?.value else {
            return "Supadrive"
        }

        // Go's url.Values.Encode uses '+' for spaces. URLComponents leaves that literal,
        // which Finder then shows as Cross+Platform+Test.
        let name = raw
            .replacingOccurrences(of: "+", with: " ")
            .removingPercentEncoding?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            ?? raw
                .replacingOccurrences(of: "+", with: " ")
                .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else {
            return "Supadrive"
        }

        return name
    }

    private func validateSupadriveResource(_ resource: FSResource) -> FSGenericURLResource? {
        guard #available(macOS 26.0, *), let urlResource = resource as? FSGenericURLResource else {
            return nil
        }

        guard urlResource.url.scheme == "supadrive" || urlResource.url.scheme == "file" else {
            return nil
        }

        return urlResource
    }

    private func volumeIdentifier(for resource: FSGenericURLResource) -> FSVolume.Identifier {
        let uuid = configuredVolumeID(for: resource).flatMap(UUID.init(uuidString:)) ?? Self.fallbackVolumeUUID
        return FSVolume.Identifier(uuid: uuid)
    }

    private func configuredVolumeID(for resource: FSGenericURLResource) -> String? {
        URLComponents(url: resource.url, resolvingAgainstBaseURL: false)?
            .queryItems?
            .first(where: { $0.name == "id" })?
            .value
    }

    func probeResource(
        resource: FSResource,
        replyHandler reply: @escaping (FSProbeResult?, Error?) -> Void
    ) {
        guard let urlResource = validateSupadriveResource(resource) else {
            reply(nil, POSIXError(.EINVAL))
            return
        }

        reply(
            .usable(name: displayName(for: urlResource), containerID: FSContainerIdentifier()),
            nil
        )
    }

    func loadResource(
        resource: FSResource,
        options: FSTaskOptions,
        replyHandler reply: @escaping (FSVolume?, Error?) -> Void
    ) {
        guard let urlResource = validateSupadriveResource(resource) else {
            reply(nil, POSIXError(.EINVAL))
            return
        }

        for option in options.taskOptions {
            if option.contains("-f") {
                reply(nil, POSIXError(.ENOTSUP))
                return
            }
        }

        loadedResource = urlResource
        self.containerStatus = .ready
        reply(
            SupadriveFSKitVolumeProbe(
                volumeID: volumeIdentifier(for: urlResource),
                volumeName: FSFileName(string: displayName(for: urlResource)),
                backend: SupadriveFSKitRangeBackend(volumeID: configuredVolumeID(for: urlResource))
            ),
            nil
        )
    }

    func unloadResource(
        resource: FSResource,
        options: FSTaskOptions,
        replyHandler reply: @escaping (Error?) -> Void
    ) {
        guard validateSupadriveResource(resource) != nil else {
            reply(POSIXError(.EINVAL))
            return
        }

        loadedResource = nil
        reply(nil)
    }
}
