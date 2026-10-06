import Foundation

@main
struct SupadriveProgressiveReadTests {
    static func main() {
        var failures: [String] = []

        func expect(_ condition: Bool, _ message: @autoclosure () -> String) {
            if !condition {
                failures.append(message())
            }
        }

        // Chunk geometry must work before any chunk is available, including the
        // last chunk of a file that is still uploading.
        expect(supadriveResolvedChunkSizeBytes(configured: 4096, firstAvailableChunkLength: 1 << 20) == 4096,
               "configured chunk size should win")
        expect(supadriveResolvedChunkSizeBytes(configured: nil, firstAvailableChunkLength: 1 << 20) == 1 << 20,
               "available chunk length should be the second source")
        expect(supadriveResolvedChunkSizeBytes(configured: 0, firstAvailableChunkLength: 0) == supadriveDefaultChunkSizeBytes,
               "legacy metadata should fall back to the 1 MiB default")

        let nearEnd = supadriveProgressiveChunkRequests(
            requestedOffset: 5_000_000,
            requestedLength: 131_072,
            chunkSize: 1 << 20,
            logicalSizeBytes: 5_242_880
        )
        expect(nearEnd == [SupadriveProgressiveChunkRequest(index: 4, offset: 4_194_304, length: 1_048_576)],
               "near-end read with zero available chunks mapped to \(nearEnd)")

        let shortTail = supadriveProgressiveChunkRequests(
            requestedOffset: 4_999_000,
            requestedLength: 2_000,
            chunkSize: 1 << 20,
            logicalSizeBytes: 5_000_000
        )
        expect(shortTail == [SupadriveProgressiveChunkRequest(index: 4, offset: 4_194_304, length: 805_696)],
               "short tail chunk mapped to \(shortTail)")

        let spanning = supadriveProgressiveChunkRequests(
            requestedOffset: 1_000_000,
            requestedLength: 200_000,
            chunkSize: 1 << 20,
            logicalSizeBytes: 5_242_880
        )
        expect(spanning.map(\.index) == [0, 1], "spanning read mapped to \(spanning.map(\.index))")

        // A pending read waits through unavailable attempts, asks for the missing
        // range once, and completes with the exact bytes once they arrive.
        let expected = Data("progressive-bytes".utf8)
        let missingRange = SupadriveProgressiveMissingRange(path: "/media/clip.mov", offset: 4_194_304, length: 131_072)
        let attemptCount = SupadriveTestCounter()
        let notifyCount = SupadriveTestCounter()
        let completionCount = SupadriveTestCounter()
        let callerThread = Thread.current
        let attemptOffCallerThread = SupadriveTestFlag(value: true)
        let attemptNumbersMatch = SupadriveTestFlag(value: true)
        let waiter = SupadriveProgressiveReadCoordinator(retryInterval: 0.02, timeout: 5)
        var waited: Result<Data, Error>?
        let waitedSemaphore = DispatchSemaphore(value: 0)
        waiter.read(
            attempt: { number in
                if Thread.current === callerThread {
                    attemptOffCallerThread.set(false)
                }
                let count = attemptCount.increment()
                if number != count {
                    attemptNumbersMatch.set(false)
                }
                if count < 4 {
                    return .missing(missingRange)
                }
                return .available(expected)
            },
            requestMissingRange: { _ in
                _ = notifyCount.increment()
            },
            completion: { result in
                _ = completionCount.increment()
                waited = result
                waitedSemaphore.signal()
            }
        )
        if waitedSemaphore.wait(timeout: .now() + 10) == .timedOut {
            failures.append("delayed availability never completed")
        }
        switch waited {
        case .success(let data):
            expect(data == expected, "waited read returned \(data.count) bytes")
        case .failure(let error):
            failures.append("waited read failed: \(error)")
        case nil:
            failures.append("waited read produced no result")
        }
        expect(notifyCount.value() == 1, "missing-range notifications = \(notifyCount.value()), want 1")
        expect(attemptCount.value() >= 4, "attempts = \(attemptCount.value()), want at least 4")
        expect(completionCount.value() == 1, "completions = \(completionCount.value()), want 1")
        expect(attemptOffCallerThread.value(), "attempt ran on the calling thread")
        expect(attemptNumbersMatch.value(), "attempt numbers did not increment from 1")

        // Production waits until the range exists. Tests can still opt into a
        // timeout so an unavailable read completes exactly once.
        let timeoutAttempts = SupadriveTestCounter()
        let timeoutCompletions = SupadriveTestCounter()
        let timeoutWaiter = SupadriveProgressiveReadCoordinator(retryInterval: 0.02, timeout: 0.2)
        var timedOut: Result<Data, Error>?
        let timeoutSemaphore = DispatchSemaphore(value: 0)
        timeoutWaiter.read(
            attempt: { _ in
                _ = timeoutAttempts.increment()
                return .missing(missingRange)
            },
            requestMissingRange: { _ in },
            completion: { result in
                _ = timeoutCompletions.increment()
                timedOut = result
                timeoutSemaphore.signal()
            }
        )
        if timeoutSemaphore.wait(timeout: .now() + 10) == .timedOut {
            failures.append("unavailable read never timed out")
        }
        switch timedOut {
        case .success(let data):
            failures.append("unavailable read returned \(data.count) bytes instead of timing out")
        case .failure(let error):
            expect(error as? SupadriveProgressiveReadError == .waitTimedOut(path: missingRange.path, offset: missingRange.offset, length: missingRange.length),
                   "timeout error = \(error)")
        case nil:
            failures.append("unavailable read produced no result")
        }
        let attemptsAtTimeout = timeoutAttempts.value()
        Thread.sleep(forTimeInterval: 0.4)
        expect(timeoutCompletions.value() == 1, "timeout completions = \(timeoutCompletions.value()), want 1")
        expect(timeoutAttempts.value() == attemptsAtTimeout, "attempts continued after timeout: \(attemptsAtTimeout) then \(timeoutAttempts.value())")

        // A still-waiting read republishes the missing range so a lost priority
        // request can be sent again.
        let rerequestCount = SupadriveTestCounter()
        let rerequestWaiter = SupadriveProgressiveReadCoordinator(retryInterval: 0.02, rerequestInterval: 0.05, timeout: 0.18)
        let rerequestSemaphore = DispatchSemaphore(value: 0)
        rerequestWaiter.read(
            attempt: { _ in .missing(missingRange) },
            requestMissingRange: { _ in
                _ = rerequestCount.increment()
            },
            completion: { _ in
                rerequestSemaphore.signal()
            }
        )
        if rerequestSemaphore.wait(timeout: .now() + 10) == .timedOut {
            failures.append("rerequest read never completed")
        }
        expect(rerequestCount.value() >= 2, "missing-range rerequests = \(rerequestCount.value()), want at least 2")

        // A read can advance to another missing chunk before the rerequest
        // interval expires. Request that chunk immediately so it can progress.
        let nextMissingRange = SupadriveProgressiveMissingRange(path: missingRange.path, offset: 5_242_880, length: 131_072)
        let requestedRanges = SupadriveTestCounter()
        let advancingWaiter = SupadriveProgressiveReadCoordinator(retryInterval: 0.01, rerequestInterval: 60, timeout: 0.5)
        let advancingSemaphore = DispatchSemaphore(value: 0)
        var advanced: Result<Data, Error>?
        advancingWaiter.read(
            attempt: { _ in
                switch requestedRanges.value() {
                case 0: return .missing(missingRange)
                case 1: return .missing(nextMissingRange)
                default: return .available(expected)
                }
            },
            requestMissingRange: { _ in _ = requestedRanges.increment() },
            completion: { result in
                advanced = result
                advancingSemaphore.signal()
            }
        )
        if advancingSemaphore.wait(timeout: .now() + 5) == .timedOut {
            failures.append("read advancing to a different missing range never completed")
        }
        if case .success(let data) = advanced {
            expect(data == expected, "advancing read returned the wrong bytes")
        } else {
            failures.append("new missing range waited for the old range's retry interval")
        }

        // Backend errors still surface instead of waiting.
        let failingWaiter = SupadriveProgressiveReadCoordinator(retryInterval: 0.02, timeout: 5)
        var failed: Result<Data, Error>?
        let failedSemaphore = DispatchSemaphore(value: 0)
        failingWaiter.read(
            attempt: { _ in throw SupadriveTestError.backend },
            requestMissingRange: { _ in },
            completion: { result in
                failed = result
                failedSemaphore.signal()
            }
        )
        if failedSemaphore.wait(timeout: .now() + 10) == .timedOut {
            failures.append("failing read never completed")
        }
        if case .success = failed {
            failures.append("failing read reported success")
        }

        if failures.isEmpty {
            print("supadriveProgressiveReadWait=pass")
            exit(0)
        }
        for failure in failures {
            FileHandle.standardError.write(Data("supadriveProgressiveReadWait failure: \(failure)\n".utf8))
        }
        exit(1)
    }
}

enum SupadriveTestError: Error {
    case backend
}

final class SupadriveTestCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0

    @discardableResult
    func increment() -> Int {
        lock.lock()
        defer { lock.unlock() }
        count += 1
        return count
    }

    func value() -> Int {
        lock.lock()
        defer { lock.unlock() }
        return count
    }
}

final class SupadriveTestFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var flag: Bool

    init(value: Bool) {
        self.flag = value
    }

    func set(_ next: Bool) {
        lock.lock()
        defer { lock.unlock() }
        flag = next
    }

    func value() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return flag
    }
}
