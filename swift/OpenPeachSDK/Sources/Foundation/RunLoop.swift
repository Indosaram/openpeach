// The main run loop with CFRunLoop observer phases (plan: .omo/plans/architecture-switch.md, T3).
//
// iOS drives UIKit from CFRunLoop: observers see entry, before-timers, before-sources,
// before-waiting and after-waiting, ordered by their `order`; UIKit lays out and Core Animation
// commits from before-waiting observers. Here the engine's frame tick is the wake-up, so one
// `runTurn(now:)` is one CFRunLoop iteration rotated to start at the wake-up:
//
//   [entry, first turn only] -> after-waiting (later turns) -> due timers -> blocks
//   -> before-timers -> before-sources -> blocks -> sources -> blocks -> before-waiting
//
// That is __CFRunLoopRun's order (timers fire after waking, then the loop goes around and notifies
// before-timers/before-sources/before-waiting), so work done by a timer or an input source is
// committed by the before-waiting observers of the same turn. The main run loop never exits, so
// `exit` is never posted. The type is not named `RunLoop`/`CFRunLoop*` because Foundation and
// CoreFoundation already declare those names and an app's unqualified use would be ambiguous.

public final class OpenPeachRunLoop: @unchecked Sendable {
    /// CFRunLoopActivity; the raw values are CoreFoundation's (CFRunLoop.h, kCFRunLoopEntry ...).
    public struct Activity: OptionSet, Hashable, Sendable {
        public let rawValue: UInt
        public init(rawValue: UInt) { self.rawValue = rawValue }

        public static let entry = Activity(rawValue: 1 << 0)
        public static let beforeTimers = Activity(rawValue: 1 << 1)
        public static let beforeSources = Activity(rawValue: 1 << 2)
        public static let beforeWaiting = Activity(rawValue: 1 << 5)
        public static let afterWaiting = Activity(rawValue: 1 << 6)
        public static let exit = Activity(rawValue: 1 << 7)
        public static let allActivities = Activity(rawValue: 0x0FFF_FFFF)
    }

    /// CFRunLoopObserver. Observers run in ascending `order`, ties in insertion order.
    public final class Observer {
        public let activities: Activity
        public let repeats: Bool
        public let order: Int
        public private(set) var isValid = true
        let handler: (Observer, Activity) -> Void
        fileprivate var sequence = 0

        public init(activities: Activity, repeats: Bool, order: Int, handler: @escaping (Observer, Activity) -> Void) {
            self.activities = activities
            self.repeats = repeats
            self.order = order
            self.handler = handler
        }

        public func invalidate() { isValid = false }
    }

    /// CFRunLoopTimer. `interval` <= 0 fires once; a repeating timer skips fire dates it missed,
    /// as CFRunLoopTimer does, so a late turn fires it once.
    public final class Timer {
        public private(set) var fireTime: Double
        public let interval: Double
        public private(set) var isValid = true
        let handler: (Timer) -> Void

        public init(fireTime: Double, interval: Double, handler: @escaping (Timer) -> Void) {
            self.fireTime = fireTime
            self.interval = interval
            self.handler = handler
        }

        public func invalidate() { isValid = false }

        fileprivate func advance(past now: Double) {
            guard interval > 0 else {
                isValid = false
                return
            }
            let missed = ((now - fireTime) / interval).rounded(.down)
            fireTime += (missed + 1) * interval
        }
    }

    public static let main = OpenPeachRunLoop()

    private var observers: [Observer] = []
    private var timers: [Timer] = []
    private var blocks: [() -> Void] = []
    private var observerSequence = 0
    private var hasEntered = false

    public init() {}

    public func add(_ observer: Observer) {
        observerSequence += 1
        observer.sequence = observerSequence
        observers.append(observer)
        observers.sort { ($0.order, $0.sequence) < ($1.order, $1.sequence) }
    }

    public func remove(_ observer: Observer) {
        observers.removeAll { $0 === observer }
    }

    public func add(_ timer: Timer) {
        timers.append(timer)
    }

    public func remove(_ timer: Timer) {
        timers.removeAll { $0 === timer }
    }

    /// Posts `.exit` if the loop has entered and resets entry state.
    public func stop() {
        guard hasEntered else { return }
        hasEntered = false
        notify(.exit)
    }

    /// Resets observers, timers, queued blocks, and entry state for deterministic unit tests.
    public func _resetForTesting() {
        observers.removeAll()
        timers.removeAll()
        blocks.removeAll()
        observerSequence = 0
        hasEntered = false
        currentTime = 0
    }

    /// Host time of the turn being run, or of the last one. Delays are measured from it so that a
    /// driven clock (tests, frame capture) also drives them.
    public private(set) var currentTime: Double = 0

    /// Runs `block` once, in the first turn at or after host time `time`.
    public func perform(at time: Double, _ block: @escaping () -> Void) {
        add(Timer(fireTime: time, interval: 0) { _ in block() })
    }

    /// CFRunLoopPerformBlock: runs `block` at the next block-draining point of a turn.
    public func perform(_ block: @escaping () -> Void) {
        blocks.append(block)
    }

    /// The earliest fire time of a valid timer.
    public var nextTimerFireTime: Double? {
        timers.lazy.filter(\.isValid).map(\.fireTime).min()
    }

    /// True when blocks are queued, i.e. the next turn has work regardless of the clock.
    public var hasPendingBlocks: Bool { !blocks.isEmpty }

    /// Runs one iteration at host time `now` (seconds). `sources` handles version-0 sources
    /// (input queued by the host) and returns whether it handled anything.
    @discardableResult
    public func runTurn(now: Double, sources: () -> Bool = { false }) -> Bool {
        var handled = false
        currentTime = now
        if hasEntered {
            notify(.afterWaiting)
        } else {
            hasEntered = true
            notify(.entry)
        }
        handled = fireTimers(now: now) || handled
        handled = drainBlocks() || handled
        notify(.beforeTimers)
        notify(.beforeSources)
        handled = drainBlocks() || handled
        handled = sources() || handled
        handled = drainBlocks() || handled
        notify(.beforeWaiting)
        return handled
    }

    private func notify(_ activity: Activity) {
        for observer in observers where observer.isValid && observer.activities.contains(activity) {
            observer.handler(observer, activity)
            if !observer.repeats { observer.invalidate() }
        }
        observers.removeAll { !$0.isValid }
    }

    private func fireTimers(now: Double) -> Bool {
        let due = timers.filter { $0.isValid && $0.fireTime <= now }.sorted { $0.fireTime < $1.fireTime }
        for timer in due where timer.isValid {
            timer.advance(past: now)
            timer.handler(timer)
        }
        timers.removeAll { !$0.isValid }
        return !due.isEmpty
    }

    private func drainBlocks() -> Bool {
        guard !blocks.isEmpty else { return false }
        let pending = blocks
        blocks.removeAll()
        for block in pending { block() }
        return true
    }
}
