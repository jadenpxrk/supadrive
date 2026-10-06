import Foundation

public struct ObjectRange: Equatable, Sendable {
    public let key: String
    public let objectOffset: Int64
    public let destinationOffset: Int
    public let length: Int
}

public enum RangePlanner {
    public static func plan(file: ManifestFile, offset: Int64, length: Int) throws -> [ObjectRange] {
        if offset < 0 || length < 0 {
            throw SupadriveMobileError.invalidConfiguration("Supadrive received an invalid file range.")
        }
        let available = max(0, file.logicalSizeBytes - offset)
        let count = Int(min(Int64(length), available))
        if count == 0 { return [] }

        let chunks = (file.chunks ?? []).filter { !$0.key.isEmpty }
        if chunks.isEmpty {
            guard !file.key.isEmpty else {
                throw SupadriveMobileError.incompleteFile("\(file.path) has no object in cloud storage.")
            }
            return [ObjectRange(key: file.key, objectOffset: offset, destinationOffset: 0, length: count)]
        }

        var ranges: [ObjectRange] = []
        var position = offset
        let end = offset + Int64(count)
        var destination = 0
        while position < end {
            guard let chunk = chunks.first(where: { position >= $0.offset && position < $0.offset + $0.length }),
                  chunk.status.isEmpty || chunk.status == "available"
            else {
                throw SupadriveMobileError.incompleteFile("\(file.path) is still uploading. Try again after all chunks are available.")
            }
            let span = Int(min(end - position, chunk.offset + chunk.length - position))
            ranges.append(
                ObjectRange(
                    key: chunk.key,
                    objectOffset: position - chunk.offset,
                    destinationOffset: destination,
                    length: span
                )
            )
            position += Int64(span)
            destination += span
        }
        return ranges
    }
}
