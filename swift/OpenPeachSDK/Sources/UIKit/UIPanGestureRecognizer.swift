import CoreGraphics
import Foundation

public struct UIScrollTypeMask: OptionSet, Sendable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let discrete = UIScrollTypeMask(rawValue: 1 << 0)
    public static let continuous = UIScrollTypeMask(rawValue: 1 << 1)
    public static let all: UIScrollTypeMask = [.discrete, .continuous]
}

/// Clean-room continuous `UIPanGestureRecognizer` tracking translation and instantaneous velocity.
@MainActor
open class UIPanGestureRecognizer: UIGestureRecognizer {
    private struct VelocitySample {
        let pointInWindow: CGPoint
        let timestamp: TimeInterval
    }

    /// Minimum number of touches required to recognize a pan (default `1`).
    open var minimumNumberOfTouches: Int = 1

    /// Maximum number of touches allowed for a pan.
    open var maximumNumberOfTouches: Int = 1_000_000

    /// Whether a wheel or trackpad also pans. The engine turns those into scrolling of its own, so
    /// no pan gets them yet.
    open var allowedScrollTypesMask: UIScrollTypeMask = []

    /// Minimum drag distance in points before transitioning from `.possible` to `.began`.
    open var minimumMovement: CGFloat = 5

    private var initialCentroidInWindow: CGPoint = .zero
    private var translationOriginInWindow: CGPoint = .zero
    private var currentCentroidInWindow: CGPoint = .zero
    private var hasInitialCentroid: Bool = false
    private var samples: [VelocitySample] = []
    private var cachedVelocityInWindow: CGPoint = .zero
    private var lastSampleTimestamp: TimeInterval = 0

    // MARK: - Translation & Velocity

    /// Returns the pan translation in the coordinate system of `view` (or window coordinates if `nil`).
    open func translation(in view: UIView?) -> CGPoint {
        guard hasInitialCentroid else { return .zero }
        if let target = view, let win = self.view?.window {
            let start = win.convert(translationOriginInWindow, to: target)
            let current = win.convert(currentCentroidInWindow, to: target)
            return CGPoint(x: current.x - start.x, y: current.y - start.y)
        }
        return CGPoint(
            x: currentCentroidInWindow.x - translationOriginInWindow.x,
            y: currentCentroidInWindow.y - translationOriginInWindow.y
        )
    }

    /// Resets the translation origin so that `translation(in: view)` immediately equals `translation`.
    open func setTranslation(_ translation: CGPoint, in view: UIView?) {
        if let target = view, let win = self.view?.window {
            let currentInView = win.convert(currentCentroidInWindow, to: target)
            let newOriginInView = CGPoint(
                x: currentInView.x - translation.x,
                y: currentInView.y - translation.y
            )
            translationOriginInWindow = target.convert(newOriginInView, to: win)
        } else {
            translationOriginInWindow = CGPoint(
                x: currentCentroidInWindow.x - translation.x,
                y: currentCentroidInWindow.y - translation.y
            )
        }
    }

    /// Returns the pan velocity in points per second in `view`'s coordinate system.
    open func velocity(in view: UIView?) -> CGPoint {
        if let target = view, let win = self.view?.window {
            let p0 = win.convert(CGPoint.zero, to: target)
            let p1 = win.convert(cachedVelocityInWindow, to: target)
            return CGPoint(x: p1.x - p0.x, y: p1.y - p0.y)
        }
        return cachedVelocityInWindow
    }

    // MARK: - Touch Handling

    open override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        let count = _trackedTouches.count
        if count > maximumNumberOfTouches {
            state = (state == .began || state == .changed) ? .cancelled : .failed
            return
        }

        let centroid = _centroidInWindow()
        let timestamp = touches.map(\.timestamp).max() ?? event.timestamp

        if !hasInitialCentroid {
            initialCentroidInWindow = centroid
            translationOriginInWindow = centroid
            currentCentroidInWindow = centroid
            hasInitialCentroid = true
            samples = [VelocitySample(pointInWindow: centroid, timestamp: timestamp)]
            cachedVelocityInWindow = .zero
            lastSampleTimestamp = timestamp
        } else {
            // Preserve existing translation when an additional finger joins.
            let deltaX = currentCentroidInWindow.x - translationOriginInWindow.x
            let deltaY = currentCentroidInWindow.y - translationOriginInWindow.y
            currentCentroidInWindow = centroid
            translationOriginInWindow = CGPoint(x: centroid.x - deltaX, y: centroid.y - deltaY)
            _recordSample(point: centroid, timestamp: timestamp)
        }
    }

    open override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard hasInitialCentroid else { return }
        let centroid = _centroidInWindow()
        let timestamp = touches.map(\.timestamp).max() ?? event.timestamp

        currentCentroidInWindow = centroid
        _recordSample(point: centroid, timestamp: timestamp)

        switch state {
        case .possible:
            guard _trackedTouches.count >= minimumNumberOfTouches else { return }
            let dist = hypot(
                centroid.x - initialCentroidInWindow.x,
                centroid.y - initialCentroidInWindow.y
            )
            if dist >= minimumMovement {
                _recognize(as: .began)
            }
        case .began, .changed:
            state = .changed
        case .ended, .cancelled, .failed:
            break
        }
    }

    open override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        let timestamp = touches.map(\.timestamp).max() ?? event.timestamp
        let centroid = _centroidInWindow()
        currentCentroidInWindow = centroid

        // If the user lifted at the same position as the final move within 100ms, keep the
        // flick velocity; if they paused >= 100ms before lifting, zero velocity.
        let pauseDuration = timestamp - lastSampleTimestamp
        if pauseDuration >= 0.1 {
            cachedVelocityInWindow = .zero
        } else if pauseDuration > 1e-6 {
            let movedDist = hypot(
                centroid.x - (samples.last?.pointInWindow.x ?? centroid.x),
                centroid.y - (samples.last?.pointInWindow.y ?? centroid.y)
            )
            if movedDist > 0.5 {
                _recordSample(point: centroid, timestamp: timestamp)
            }
        }

        let remainingCount = _trackedTouches.count - touches.count
        if remainingCount < minimumNumberOfTouches {
            if state == .began || state == .changed {
                state = .ended
            } else if state == .possible {
                state = .failed
            }
        }
    }

    open override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        if state == .began || state == .changed {
            state = .cancelled
        } else {
            state = .failed
        }
    }

    open override func reset() {
        initialCentroidInWindow = .zero
        translationOriginInWindow = .zero
        currentCentroidInWindow = .zero
        hasInitialCentroid = false
        samples.removeAll()
        cachedVelocityInWindow = .zero
        lastSampleTimestamp = 0
        super.reset()
    }

    // MARK: - Helpers

    private func _centroidInWindow() -> CGPoint {
        guard !_trackedTouches.isEmpty else { return currentCentroidInWindow }
        var sumX: CGFloat = 0
        var sumY: CGFloat = 0
        for touch in _trackedTouches {
            sumX += touch._locationInWindow.x
            sumY += touch._locationInWindow.y
        }
        let count = CGFloat(_trackedTouches.count)
        return CGPoint(x: sumX / count, y: sumY / count)
    }

    private func _recordSample(point: CGPoint, timestamp: TimeInterval) {
        samples.append(VelocitySample(pointInWindow: point, timestamp: timestamp))
        if samples.count > 8 {
            samples.removeFirst(samples.count - 8)
        }
        lastSampleTimestamp = timestamp

        // Compute velocity over the recent ~100ms window.
        let windowStart = timestamp - 0.1
        var anchor = samples[0]
        for sample in samples {
            if sample.timestamp >= windowStart && (timestamp - sample.timestamp) > 1e-6 {
                anchor = sample
                break
            }
        }
        let dt = timestamp - anchor.timestamp
        if dt > 1e-6 {
            cachedVelocityInWindow = CGPoint(
                x: (point.x - anchor.pointInWindow.x) / CGFloat(dt),
                y: (point.y - anchor.pointInWindow.y) / CGFloat(dt)
            )
        }
    }
}
