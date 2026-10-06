import Foundation

/// Chunk size used when a publisher predates `chunkSizeBytes` metadata and no
/// chunk has been published yet.
let supadriveDefaultChunkSizeBytes: Int64 = 1 << 20

struct SupadriveProgressiveChunkRequest: Equatable {
    let index: Int
    let offset: Int64
    let length: Int64
}

struct SupadriveProgressiveMissingRange: Equatable {
    let path: String
    let offset: Int64
    let length: Int64
}

enum SupadriveProgressiveReadAttempt {
    case available(Data)
    case missing(SupadriveProgressiveMissingRange)
}

enum SupadriveProgressiveReadError: Error, Equatable {
    case waitTimedOut(path: String, offset: Int64, length: Int64)
}

func supadriveResolvedChunkSizeBytes(configured: Int64?, firstAvailableChunkLength: Int64?) -> Int64 {
    if let configured, configured > 0 {
        return configured
    }
    if let firstAvailableChunkLength, firstAvailableChunkLength > 0 {
        return firstAvailableChunkLength
    }
    return supadriveDefaultChunkSizeBytes
}

/// Maps a byte range onto publisher chunk indexes. This works before any chunk
/// is available, so a read past the first chunk can request what it needs.
func supadriveProgressiveChunkRequests(
    requestedOffset: Int64,
    requestedLength: Int64,
    chunkSize: Int64,
    logicalSizeBytes: Int64
) -> [SupadriveProgressiveChunkRequest] {
    let chunkSize = chunkSize > 0 ? chunkSize : supadriveDefaultChunkSizeBytes
    let startOffset = max(0, requestedOffset)
    var lastOffset = startOffset + max(1, requestedLength) - 1
    if logicalSizeBytes > 0 {
        if startOffset >= logicalSizeBytes {
            return []
        }
        lastOffset = min(lastOffset, logicalSizeBytes - 1)
    }
    let startIndex = Int(startOffset / chunkSize)
    let endIndex = Int(lastOffset / chunkSize)
    return (startIndex...max(startIndex, endIndex)).map { index in
        let offset = Int64(index) * chunkSize
        var length = chunkSize
        if logicalSizeBytes > 0 {
            length = min(chunkSize, logicalSizeBytes - offset)
        }
        return SupadriveProgressiveChunkRequest(index: index, offset: offset, length: max(0, length))
    }
}

/// Holds a read that landed on a range the publisher has not uploaded yet: it
/// asks for the missing range, retries on a background queue, and answers the
/// caller once the range arrives. Production waits until the bytes exist.
final class SupadriveProgressiveReadCoordinator: @unchecked Sendable {
    static let defaultRetryInterval: TimeInterval = 0.25
    static let defaultRerequestInterval: TimeInterval = 2

    private let queue: DispatchQueue
    private let retryInterval: TimeInterval
    private let rerequestInterval: TimeInterval
    private let timeout: TimeInterval?
    private let log: (String) -> Void

    init(
        queue: DispatchQueue = DispatchQueue(label: "dev.supadrive.fskit.progressive.read", attributes: .concurrent),
        retryInterval: TimeInterval = SupadriveProgressiveReadCoordinator.defaultRetryInterval,
        rerequestInterval: TimeInterval = SupadriveProgressiveReadCoordinator.defaultRerequestInterval,
        timeout: TimeInterval? = nil,
        log: @escaping (String) -> Void = { _ in }
    ) {
        self.queue = queue
        self.retryInterval = retryInterval
        self.rerequestInterval = rerequestInterval
        self.timeout = timeout
        self.log = log
    }

    /// `attempt` receives the 1-based attempt number so callers can log a read
    /// once instead of once per retry.
    func read(
        attempt: @escaping (Int) throws -> SupadriveProgressiveReadAttempt,
        requestMissingRange: @escaping (SupadriveProgressiveMissingRange) -> Void,
        completion: @escaping (Result<Data, Error>) -> Void
    ) {
        let deadline = timeout.map { Date().addingTimeInterval($0) }
        let pending = PendingRead(startedAt: Date(), deadline: deadline, completion: completion)
        // Held strongly on purpose: a dropped retry would leave the caller's
        // reply pending forever.
        queue.async {
            self.runAttempt(pending: pending, number: 1, attempt: attempt, requestMissingRange: requestMissingRange)
        }
    }

    private func runAttempt(
        pending: PendingRead,
        number: Int,
        attempt: @escaping (Int) throws -> SupadriveProgressiveReadAttempt,
        requestMissingRange: @escaping (SupadriveProgressiveMissingRange) -> Void
    ) {
        guard !pending.isFinished else {
            return
        }
        do {
            switch try attempt(number) {
            case .available(let data):
                let waitedFor = pending.missingRange()
                guard pending.finish(.success(data)) else {
                    return
                }
                if let waitedFor {
                    log("progressiveWaitSuccess path=\(waitedFor.path) offset=\(waitedFor.offset) length=\(waitedFor.length) waitedMs=\(pending.elapsedMilliseconds()) bytes=\(data.count)")
                }
            case .missing(let missing):
                let firstRequest = pending.missingRange() == nil
                if pending.shouldRequest(missing, interval: rerequestInterval) {
                    if firstRequest {
                        log("progressiveWaitStart path=\(missing.path) offset=\(missing.offset) length=\(missing.length) wait=until-available")
                    } else {
                        log("progressiveWaitRerequest path=\(missing.path) offset=\(missing.offset) length=\(missing.length) waitedMs=\(pending.elapsedMilliseconds())")
                    }
                    requestMissingRange(missing)
                }
                if let deadline = pending.deadline, Date() >= deadline {
                    if pending.finish(.failure(SupadriveProgressiveReadError.waitTimedOut(path: missing.path, offset: missing.offset, length: missing.length))) {
                        log("progressiveWaitTimeout path=\(missing.path) offset=\(missing.offset) length=\(missing.length) waitedMs=\(pending.elapsedMilliseconds())")
                    }
                    return
                }
                queue.asyncAfter(deadline: .now() + retryInterval) {
                    self.runAttempt(pending: pending, number: number + 1, attempt: attempt, requestMissingRange: requestMissingRange)
                }
            }
        } catch {
            _ = pending.finish(.failure(error))
        }
    }
}

private final class PendingRead: @unchecked Sendable {
    let startedAt: Date
    let deadline: Date?

    private let lock = NSLock()
    private var completion: ((Result<Data, Error>) -> Void)?
    private var requestedMissingRange: SupadriveProgressiveMissingRange?
    private var lastRequestedAt: Date?

    init(startedAt: Date, deadline: Date?, completion: @escaping (Result<Data, Error>) -> Void) {
        self.startedAt = startedAt
        self.deadline = deadline
        self.completion = completion
    }

    var isFinished: Bool {
        lock.lock()
        defer { lock.unlock() }
        return completion == nil
    }

    func missingRange() -> SupadriveProgressiveMissingRange? {
        lock.lock()
        defer { lock.unlock() }
        return requestedMissingRange
    }

    /// First missing range, then again every `interval` so a lost priority
    /// request is republished while the read is still waiting.
    func shouldRequest(_ missing: SupadriveProgressiveMissingRange, interval: TimeInterval, now: Date = Date()) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if requestedMissingRange != missing {
            requestedMissingRange = missing
            lastRequestedAt = now
            return true
        }
        if interval > 0, let lastRequestedAt, now.timeIntervalSince(lastRequestedAt) >= interval {
            self.lastRequestedAt = now
            return true
        }
        return false
    }

    /// Returns true for the call that owns the completion, so the caller is
    /// answered exactly once.
    func finish(_ result: Result<Data, Error>) -> Bool {
        lock.lock()
        guard let completion else {
            lock.unlock()
            return false
        }
        self.completion = nil
        lock.unlock()
        completion(result)
        return true
    }

    func elapsedMilliseconds() -> Int {
        Int(Date().timeIntervalSince(startedAt) * 1000)
    }
}
