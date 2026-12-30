import Foundation
internal import OpenPeachCommit
import OpenPeachFoundation

// MARK: - CAFrameRateRange

/// Frame-rate bounds for ProMotion / variable refresh rate `CADisplayLink` callbacks.
public struct CAFrameRateRange: Equatable, Hashable, Sendable {
    public var minimum: Float
    public var maximum: Float
    public var preferred: Float?

    public init(minimum: Float, maximum: Float, preferred: Float? = nil) {
        self.minimum = minimum
        self.maximum = maximum
        self.preferred = preferred
    }

    public static let `default` = CAFrameRateRange(minimum: 0, maximum: 0, preferred: nil)
}

// MARK: - CADisplayLink

/// Synchronizes drawing and animation callbacks to the host display's refresh clock (`op_frame_clock`).
open class CADisplayLink: @unchecked Sendable {
    /// Preferred frame-rate range (iOS 15+ ProMotion API). `.default` uses the display's native rate.
    public var preferredFrameRateRange: CAFrameRateRange = .default

    /// Legacy preferred frame rate in frames per second (`0` = display native rate).
    public var preferredFramesPerSecond: Int = 0

    /// Timestamp of the current display frame in `CACurrentMediaTime()` seconds.
    public private(set) var timestamp: CFTimeInterval = 0

    /// Target presentation timestamp for the next frame (`timestamp + duration`).
    public private(set) var targetTimestamp: CFTimeInterval = 0

    /// Duration of one display frame in seconds (e.g. `1.0 / 120.0` on 120Hz ProMotion displays).
    public private(set) var duration: CFTimeInterval = 0

    /// When `true`, the display link is temporarily suspended and does not invoke its callback.
    public var isPaused: Bool = false

    /// `true` after `invalidate()` has been called. An invalidated link never fires again.
    public private(set) var isInvalidated: Bool = false

    private var callback: ((CADisplayLink) -> Void)?
    private var retainedTarget: AnyObject?
    private var registeredModes: Set<RunLoop.Mode> = []
    private var lastFiredTimestamp: CFTimeInterval?

    // MARK: Initializers

    /// Closure-based initializer that works identically on native Darwin and `wasm32-unknown-wasip1`.
    public init(handler: @escaping (CADisplayLink) -> Void) {
        self.callback = handler
    }

    /// Target + closure initializer (retains `target` until `invalidate()`, matching Core Animation).
    public convenience init(target: AnyObject, handler: @escaping (AnyObject, CADisplayLink) -> Void) {
        self.init { link in
            guard let target = link.retainedTarget else { return }
            handler(target, link)
        }
        self.retainedTarget = target
    }

    #if canImport(ObjectiveC)
    /// Objective-C target/selector initializer (available on Darwin hosts).
    public convenience init(target: Any, selector sel: Selector) {
        let obj = target as AnyObject
        self.init { link in
            guard let retained = link.retainedTarget as? NSObject else { return }
            _ = retained.perform(sel, with: link)
        }
        self.retainedTarget = obj
    }
    #else
    /// Target/selector initializer. The link retains its target until `invalidate()`.
    @MainActor
    public convenience init(target: Any, selector sel: Selector) {
        self.init(target: target as AnyObject) { target, link in
            nonisolated(unsafe) let (receiver, sender) = (target, link)
            MainActor.assumeIsolated { _ = sel.send(to: receiver, with: sender) }
        }
    }
    #endif

    // MARK: RunLoop Registration

    public func add(to runloop: RunLoop, forMode mode: RunLoop.Mode) {
        _ = runloop
        guard !isInvalidated else { return }
        let wasEmpty = registeredModes.isEmpty
        registeredModes.insert(mode)
        if wasEmpty {
            OPDisplayLinkScheduler.shared.register(self)
        }
    }

    public func remove(from runloop: RunLoop, forMode mode: RunLoop.Mode) {
        _ = runloop
        registeredModes.remove(mode)
        if registeredModes.isEmpty {
            OPDisplayLinkScheduler.shared.unregister(self)
        }
    }

    /// OpenPeachRunLoop convenience overload for direct integration with `OpenPeachRunLoop.main`.
    public func add(to runloop: OpenPeachRunLoop, forMode mode: RunLoop.Mode = .default) {
        guard !isInvalidated else { return }
        let wasEmpty = registeredModes.isEmpty
        registeredModes.insert(mode)
        if wasEmpty {
            OPDisplayLinkScheduler.shared.register(self, on: runloop)
        }
    }

    public func remove(from runloop: OpenPeachRunLoop, forMode mode: RunLoop.Mode = .default) {
        _ = runloop
        registeredModes.remove(mode)
        if registeredModes.isEmpty {
            OPDisplayLinkScheduler.shared.unregister(self)
        }
    }

    /// Permanently removes the display link from all run loops and releases its callback/target immediately.
    public func invalidate() {
        guard !isInvalidated else { return }
        isInvalidated = true
        registeredModes.removeAll()
        callback = nil
        retainedTarget = nil
        lastFiredTimestamp = nil
        OPDisplayLinkScheduler.shared.unregister(self)
    }

    // MARK: Frame Delivery

    fileprivate func shouldFire(at frameTimestamp: CFTimeInterval, frameDuration: CFTimeInterval) -> Bool {
        guard !isInvalidated, !isPaused, !registeredModes.isEmpty else { return false }

        let effectiveFps: Double
        if let preferred = preferredFrameRateRange.preferred, preferred > 0 {
            effectiveFps = Double(preferred)
        } else if preferredFrameRateRange.maximum > 0 {
            effectiveFps = Double(preferredFrameRateRange.maximum)
        } else if preferredFramesPerSecond > 0 {
            effectiveFps = Double(preferredFramesPerSecond)
        } else {
            return true
        }

        guard let last = lastFiredTimestamp else { return true }
        let targetInterval = 1.0 / effectiveFps
        if frameDuration > 0 && targetInterval <= frameDuration + 1e-6 {
            return true
        }
        return (frameTimestamp - last) + 1e-6 >= (targetInterval - frameDuration * 0.5)
    }

    fileprivate func fire(timestamp: CFTimeInterval, targetTimestamp: CFTimeInterval, duration: CFTimeInterval) {
        guard !isInvalidated, !isPaused else { return }
        self.timestamp = timestamp
        self.duration = duration
        self.targetTimestamp = targetTimestamp
        self.lastFiredTimestamp = timestamp
        callback?(self)
    }

    // MARK: Deterministic Tick Driver & Host Clock Integration

    /// Whether any non-invalidated, non-paused display link is currently scheduled.
    public static var _hasActiveLinks: Bool {
        OPDisplayLinkScheduler.shared.hasActiveLinks
    }

    /// Advances all registered `CADisplayLink` instances by one display frame.
    ///
    /// When `timestamp` or `duration` is `nil`, reads the host `op_frame_clock` import (falling back to
    /// `op_clock_now()` and `1.0 / 120.0` when `op_frame_clock` is unavailable).
    public static func _tick(timestamp: CFTimeInterval? = nil, duration: CFTimeInterval? = nil) {
        let frame = OPDisplayLinkScheduler.resolveFrameClock(
            overrideTimestamp: timestamp,
            overrideDuration: duration
        )
        OPDisplayLinkScheduler.shared.dispatchFrame(
            timestamp: frame.timestamp,
            targetTimestamp: frame.targetTimestamp,
            duration: frame.duration
        )
    }

    /// Clears all scheduled display links and resets the internal run-loop observer for deterministic tests.
    public static func _resetForTesting() {
        OPDisplayLinkScheduler.shared.resetForTesting()
    }
}

// MARK: - Internal Scheduler

final class OPDisplayLinkScheduler: @unchecked Sendable {
    static let shared = OPDisplayLinkScheduler()

    #if !os(WASI)
    private let lock = NSRecursiveLock()
    #endif

    private var links: [CADisplayLink] = []
    private var attachedRunLoops: [ObjectIdentifier: OpenPeachRunLoop.Observer] = [:]

    private init() {}

    @inline(__always)
    private func withLock<T>(_ body: () -> T) -> T {
        #if !os(WASI)
        lock.lock()
        defer { lock.unlock() }
        #endif
        return body()
    }

    var hasActiveLinks: Bool {
        withLock {
            links.contains { !$0.isInvalidated && !$0.isPaused }
        }
    }

    func register(_ link: CADisplayLink, on runloop: OpenPeachRunLoop = OpenPeachRunLoop.main) {
        withLock {
            if !links.contains(where: { $0 === link }) {
                links.append(link)
            }
            ensureObserverLocked(on: runloop)
        }
    }

    func unregister(_ link: CADisplayLink) {
        withLock {
            links.removeAll { $0 === link || $0.isInvalidated }
        }
    }

    private func ensureObserverLocked(on runloop: OpenPeachRunLoop) {
        let key = ObjectIdentifier(runloop)
        if let existing = attachedRunLoops[key], existing.isValid {
            return
        }
        let observer = OpenPeachRunLoop.Observer(
            activities: .beforeTimers,
            repeats: true,
            order: -1_000_000
        ) { _, _ in
            let frame = OPDisplayLinkScheduler.resolveFrameClock(
                overrideTimestamp: nil,
                overrideDuration: nil
            )
            OPDisplayLinkScheduler.shared.dispatchFrame(
                timestamp: frame.timestamp,
                targetTimestamp: frame.targetTimestamp,
                duration: frame.duration
            )
        }
        attachedRunLoops[key] = observer
        runloop.add(observer)
    }

    static func resolveFrameClock(
        overrideTimestamp: CFTimeInterval?,
        overrideDuration: CFTimeInterval?
    ) -> (timestamp: CFTimeInterval, targetTimestamp: CFTimeInterval, duration: CFTimeInterval) {
        var hostClock = op_frame_clock_t()
        let hasHostClock = op_frame_clock(&hostClock) == Int32(OP_STATUS_OK)

        let duration: CFTimeInterval
        if let overrideDuration, overrideDuration > 0 {
            duration = overrideDuration
        } else if hasHostClock, hostClock.duration > 0 {
            duration = hostClock.duration
        } else {
            var metrics = op_screen_metrics_t()
            if op_screen_metrics(&metrics) == Int32(OP_STATUS_OK), metrics.maximum_frames_per_second > 0 {
                duration = 1.0 / Double(metrics.maximum_frames_per_second)
            } else {
                duration = 1.0 / 120.0
            }
        }

        let timestamp: CFTimeInterval
        if let overrideTimestamp {
            timestamp = overrideTimestamp
        } else if hasHostClock {
            timestamp = hostClock.timestamp
        } else {
            timestamp = op_clock_now()
        }

        let targetTimestamp: CFTimeInterval
        if overrideTimestamp == nil && overrideDuration == nil && hasHostClock && hostClock.target_timestamp > hostClock.timestamp {
            targetTimestamp = hostClock.target_timestamp
        } else {
            targetTimestamp = timestamp + duration
        }

        return (timestamp, targetTimestamp, duration)
    }

    func dispatchFrame(
        timestamp: CFTimeInterval,
        targetTimestamp: CFTimeInterval,
        duration: CFTimeInterval
    ) {
        let snapshot: [CADisplayLink] = withLock {
            links.removeAll { $0.isInvalidated }
            return links
        }
        for link in snapshot {
            guard link.shouldFire(at: timestamp, frameDuration: duration) else { continue }
            link.fire(timestamp: timestamp, targetTimestamp: targetTimestamp, duration: duration)
        }
        withLock {
            links.removeAll { $0.isInvalidated }
        }
    }

    func resetForTesting() {
        let oldLinks: [CADisplayLink] = withLock {
            let existing = links
            links.removeAll()
            for (_, observer) in attachedRunLoops {
                observer.invalidate()
            }
            attachedRunLoops.removeAll()
            return existing
        }
        for link in oldLinks {
            link.invalidate()
        }
    }
}
