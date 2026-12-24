import CoreGraphics
import Foundation
internal import OpenPeachCommit

/// Clean-room `UITouch` representing the location, phase, and timing of a touch on the screen.
@MainActor
open class UITouch: Hashable {
    /// Touch lifecycle phases matching `OP_TOUCH_PHASE_*` in `op_commit.h`.
    public enum Phase: Int, Equatable, Hashable, Sendable {
        case began = 0
        case moved = 1
        case stationary = 2
        case ended = 3
        case cancelled = 4

        public init?(openPeachRawValue: UInt32) {
            switch Int32(openPeachRawValue) {
            case OP_TOUCH_PHASE_BEGAN: self = .began
            case OP_TOUCH_PHASE_MOVED: self = .moved
            case OP_TOUCH_PHASE_STATIONARY: self = .stationary
            case OP_TOUCH_PHASE_ENDED: self = .ended
            case OP_TOUCH_PHASE_CANCELLED: self = .cancelled
            default: return nil
            }
        }
    }

    /// Stable identifier assigned by the host engine for the lifetime of this touch.
    public let touchId: UInt32

    /// Current phase of the touch.
    public internal(set) var phase: Phase

    /// Host monotonic timestamp (seconds) of the latest update to this touch.
    public internal(set) var timestamp: TimeInterval

    /// Sequential tap count (1 for single tap, 2 for double tap, etc.).
    public internal(set) var tapCount: Int

    /// The view in which the touch initially occurred (resolved via hit-testing on `.began`).
    public internal(set) weak var view: UIView?

    /// The window in which the touch occurred.
    public internal(set) weak var window: UIWindow?

    /// Gesture recognizers currently receiving updates for this touch.
    public internal(set) var gestureRecognizers: [UIGestureRecognizer]?

    internal var _locationInWindow: CGPoint
    internal var _previousLocationInWindow: CGPoint
    internal var _cancelledInView: Bool = false

    public init(
        touchId: UInt32 = 0,
        phase: Phase = .began,
        locationInWindow: CGPoint,
        previousLocationInWindow: CGPoint? = nil,
        timestamp: TimeInterval = 0,
        tapCount: Int = 1,
        view: UIView? = nil,
        window: UIWindow? = nil
    ) {
        self.touchId = touchId
        self.phase = phase
        self._locationInWindow = locationInWindow
        self._previousLocationInWindow = previousLocationInWindow ?? locationInWindow
        self.timestamp = timestamp
        self.tapCount = tapCount
        self.view = view
        self.window = window
    }

    /// Returns the current location of the touch in the coordinate system of `view`
    /// (or in window coordinates when `view` is `nil`).
    open func location(in view: UIView?) -> CGPoint {
        guard let target = view else {
            return _locationInWindow
        }
        if let win = self.window {
            return win.convert(_locationInWindow, to: target)
        }
        return target.convert(_locationInWindow, from: nil)
    }

    /// Returns the previous location of the touch in the coordinate system of `view`
    /// (or in window coordinates when `view` is `nil`).
    open func previousLocation(in view: UIView?) -> CGPoint {
        guard let target = view else {
            return _previousLocationInWindow
        }
        if let win = self.window {
            return win.convert(_previousLocationInWindow, to: target)
        }
        return target.convert(_previousLocationInWindow, from: nil)
    }

    // MARK: - Hashable (Reference Identity)

    nonisolated public static func == (lhs: UITouch, rhs: UITouch) -> Bool {
        lhs === rhs
    }

    nonisolated public func hash(into hasher: inout Hasher) {
        hasher.combine(ObjectIdentifier(self))
    }
}
