import Foundation
import FSKit

@main
struct EnableFSKitModule {
    static func main() {
        let identifier = CommandLine.arguments.dropFirst().first ?? "com.jaehyeongpark.supadrive.filesystem"
        let selector = NSSelectorFromString("setEnabledStateForIdentifier:newState:replyHandler:")

        guard let implementation = class_getMethodImplementation(FSClient.self, selector) else {
            fputs("missing setEnabledStateForIdentifier:newState:replyHandler:\n", stderr)
            exit(2)
        }

        typealias EnableFunction = @convention(c) (
            AnyObject,
            Selector,
            NSString,
            ObjCBool,
            @escaping (NSError?) -> Void
        ) -> Void

        let enable = unsafeBitCast(implementation, to: EnableFunction.self)
        let semaphore = DispatchSemaphore(value: 0)

        enable(FSClient.shared, selector, identifier as NSString, true) { error in
            if let error {
                fputs("enable failed: \(error)\n", stderr)
                exitCode = 1
            } else {
                print("enabled \(identifier)")
            }
            semaphore.signal()
        }

        semaphore.wait()
        exit(exitCode)
    }
}

private var exitCode: Int32 = 0
