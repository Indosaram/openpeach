// Clean-room OpenPeachObservation bridge that re-exports the Swift toolchain's `Observation`
// module (`@Observable`, `@ObservationTracked`, `@ObservationIgnored`, `Observable`,
// `ObservationRegistrar`, `withObservationTracking`) on both Darwin hosts and wasm32 targets
// without shadowing `Observation` or the compiler's `ObservationMacros` plugin.
@_exported import Observation
import Foundation

/// Cancellable one-shot token bridging `Observation.withObservationTracking` `onChange` callbacks
/// to view subtree invalidation, guaranteeing zero dangling callbacks after unmount.
public final class OpenPeachObservationToken: @unchecked Sendable {
    private let lock = NSLock()
    private var isCancelled: Bool = false
    private var hasTriggered: Bool = false
    private var onTrigger: (@Sendable () -> Void)?

    public init(onTrigger: @escaping @Sendable () -> Void) {
        self.onTrigger = onTrigger
    }

    public var cancelled: Bool {
        lock.lock()
        defer { lock.unlock() }
        return isCancelled
    }

    public var triggered: Bool {
        lock.lock()
        defer { lock.unlock() }
        return hasTriggered
    }

    public func trigger() {
        lock.lock()
        guard !isCancelled, !hasTriggered, let handler = onTrigger else {
            lock.unlock()
            return
        }
        hasTriggered = true
        onTrigger = nil
        lock.unlock()
        handler()
    }

    public func cancel() {
        lock.lock()
        isCancelled = true
        onTrigger = nil
        lock.unlock()
    }
}

/// Evaluates `apply` inside `Observation.withObservationTracking`, routing `onChange` through
/// `token` so unmounted or superseded views deterministically drop stale observation callbacks.
@available(macOS 14.0, iOS 17.0, watchOS 10.0, tvOS 17.0, *)
public func withCancellableObservationTracking<T>(
    token: OpenPeachObservationToken,
    _ apply: () -> T
) -> T {
    Observation.withObservationTracking(apply, onChange: {
        token.trigger()
    })
}
