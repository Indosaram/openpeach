import CoreGraphics
import Foundation
import OpenPeachFoundation

/// Recognizes fingers that stay down. The defaults were printed from Apple's UIKit.
@MainActor
open class UILongPressGestureRecognizer: UIGestureRecognizer {
    open var minimumPressDuration: TimeInterval = 0.5
    open var allowableMovement: CGFloat = 10
    open var numberOfTouchesRequired = 1
    open var numberOfTapsRequired = 0
    private var start: CGPoint?
    private var timer: OpenPeachRunLoop.Timer?

    open override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard state == .possible else { return }
        guard numberOfTouches <= numberOfTouchesRequired else {
            state = .failed
            return
        }
        guard numberOfTouches == numberOfTouchesRequired else { return }
        guard touches.map(\.tapCount).max() ?? 1 > numberOfTapsRequired else {
            state = .failed
            return
        }
        start = _lastCentroidInWindow
        let timer = OpenPeachRunLoop.Timer(fireTime: _lastTouchTimestamp + minimumPressDuration, interval: 0) { [weak self] _ in
            MainActor.assumeIsolated { self?.held() }
        }
        self.timer = timer
        OpenPeachRunLoop.main.add(timer)
    }

    private func held() {
        guard state == .possible, _hasActiveTouches else { return }
        _recognize(as: .began)
        guard state == .began, cancelsTouchesInView else { return }
        for touch in _trackedTouches where !touch._cancelledInView {
            touch._cancelledInView = true
            touch.view?.touchesCancelled([touch], with: nil)
        }
    }

    open override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        if state == .possible, let start,
            hypot(_lastCentroidInWindow.x - start.x, _lastCentroidInWindow.y - start.y) > allowableMovement {
            state = .failed
        } else if state == .began || state == .changed {
            state = .changed
        }
    }

    open override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        state = state == .possible ? .failed : .ended
    }

    open override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        state = state == .possible ? .failed : .cancelled
    }

    open override func reset() {
        timer?.invalidate()
        (timer, start) = (nil, nil)
        super.reset()
    }
}

/// The ratio of the distance between two fingers to where it started.
@MainActor
open class UIPinchGestureRecognizer: UIGestureRecognizer {
    /// Fingers have to move apart or together by this much first, as a pan has to.
    private static let hysteresis: CGFloat = 5
    private var start: CGFloat?
    private var distance: CGFloat = 0
    private var last: (scale: CGFloat, time: TimeInterval) = (1, 0)
    private var factor: CGFloat = 1

    open var scale: CGFloat {
        get { factor }
        set {
            factor = newValue
            if newValue != 0, distance > 0 { start = distance / newValue }
            last = (newValue, _lastTouchTimestamp)
            velocity = 0
        }
    }
    /// Scale per second.
    public private(set) var velocity: CGFloat = 0

    private func measured() -> CGFloat {
        guard _trackedTouches.count > 1 else { return distance }
        let (a, b) = (_trackedTouches[0]._locationInWindow, _trackedTouches[1]._locationInWindow)
        return hypot(a.x - b.x, a.y - b.y)
    }

    open override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard numberOfTouches == 2 else { return }
        distance = measured()
        start = distance / factor
        last = (factor, _lastTouchTimestamp)
    }

    open override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard numberOfTouches > 1, let start, start > 0 else { return }
        distance = measured()
        if state == .possible {
            guard abs(distance - start) >= Self.hysteresis else { return }
            _recognize(as: .began)
            return
        }
        factor = distance / start
        let time = _lastTouchTimestamp - last.time
        if time > 0 { velocity = (factor - last.scale) / CGFloat(time) }
        last = (factor, _lastTouchTimestamp)
        state = .changed
    }

    open override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        guard numberOfTouches - touches.count < 2 else { return }
        if state == .began || state == .changed {
            state = .ended
        } else if numberOfTouches == touches.count {
            state = .failed
        }
    }

    open override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        state = state == .possible ? .failed : .cancelled
    }

    open override func reset() {
        (start, distance, factor, velocity, last) = (nil, 0, 1, 0, (1, 0))
        super.reset()
    }
}

/// A pan that has to start at an edge of the window.
@MainActor
open class UIScreenEdgePanGestureRecognizer: UIPanGestureRecognizer {
    /// How close to the edge a finger has to land. UIKit's own distance is private; 20 pt covers the
    /// default layout margin beside the edge.
    private static let reach: CGFloat = 20
    open var edges: UIRectEdge = []

    open override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        if state == .possible, let window = view?.window, !touches.allSatisfy({ isAtEdge($0._locationInWindow, window.bounds) }) {
            state = .failed
            return
        }
        super.touchesBegan(touches, with: event)
    }

    private func isAtEdge(_ point: CGPoint, _ bounds: CGRect) -> Bool {
        edges.contains(.left) && point.x < Self.reach || edges.contains(.right) && point.x > bounds.maxX - Self.reach
            || edges.contains(.top) && point.y < Self.reach || edges.contains(.bottom) && point.y > bounds.maxY - Self.reach
    }
}
