import CoreGraphics
import Foundation
import OpenPeachFoundation

/// Clean-room discrete `UITapGestureRecognizer` supporting single/multi-tap, multi-touch,
/// and movement slop rejection.
@MainActor
open class UITapGestureRecognizer: UIGestureRecognizer {
    /// Number of sequential taps required to recognize (default `1`).
    open var numberOfTapsRequired: Int = 1

    /// Number of simultaneous touches required per tap (default `1`).
    open var numberOfTouchesRequired: Int = 1

    /// Maximum finger travel in points before the tap fails (slop threshold, default `10`).
    open var allowableMovement: CGFloat = 10

    /// Maximum time interval between consecutive taps in a multi-tap sequence (seconds).
    open var maximumIntervalBetweenTaps: TimeInterval = 0.4

    private var startLocationsByTouchId: [UInt32: CGPoint] = [:]
    private var activeTouchIds: Set<UInt32> = []
    private var maxConcurrentTouchesInCurrentTap: Int = 0
    private var completedTapCount: Int = 0
    private var lastTapEndTimestamp: TimeInterval = 0
    private var firstTapAnchorInWindow: CGPoint?
    private var nextTapTimer: OpenPeachRunLoop.Timer?

    open override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        let now = touches.map(\.timestamp).max() ?? event.timestamp

        if completedTapCount > 0 {
            let dt = now - lastTapEndTimestamp
            if dt < 0 || dt > maximumIntervalBetweenTaps {
                completedTapCount = 0
                firstTapAnchorInWindow = nil
            }
        }

        for touch in touches {
            activeTouchIds.insert(touch.touchId)
            startLocationsByTouchId[touch.touchId] = touch._locationInWindow

            if let anchor = firstTapAnchorInWindow {
                let dist = hypot(touch._locationInWindow.x - anchor.x, touch._locationInWindow.y - anchor.y)
                if dist > allowableMovement * 2.5 {
                    state = .failed
                    return
                }
            }
        }

        if activeTouchIds.count > numberOfTouchesRequired {
            state = .failed
            return
        }

        if activeTouchIds.count > maxConcurrentTouchesInCurrentTap {
            maxConcurrentTouchesInCurrentTap = activeTouchIds.count
        }
    }

    open override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        for touch in touches {
            guard let start = startLocationsByTouchId[touch.touchId] else { continue }
            let dist = hypot(touch._locationInWindow.x - start.x, touch._locationInWindow.y - start.y)
            if dist > allowableMovement {
                state = .failed
                return
            }
        }
    }

    open override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        var endTimestamp: TimeInterval = event.timestamp
        var endPoint: CGPoint = _lastCentroidInWindow

        for touch in touches {
            endTimestamp = max(endTimestamp, touch.timestamp)
            endPoint = touch._locationInWindow
            if let start = startLocationsByTouchId[touch.touchId] {
                let dist = hypot(touch._locationInWindow.x - start.x, touch._locationInWindow.y - start.y)
                if dist > allowableMovement {
                    state = .failed
                    return
                }
            }
            activeTouchIds.remove(touch.touchId)
            startLocationsByTouchId.removeValue(forKey: touch.touchId)
        }

        if activeTouchIds.isEmpty {
            if maxConcurrentTouchesInCurrentTap == numberOfTouchesRequired {
                completedTapCount += 1
                lastTapEndTimestamp = endTimestamp
                if firstTapAnchorInWindow == nil {
                    firstTapAnchorInWindow = endPoint
                }
                maxConcurrentTouchesInCurrentTap = 0

                if completedTapCount >= numberOfTapsRequired {
                    _recognize(as: .ended)
                } else {
                    // The next tap has to come in time, or whatever waits for this one goes ahead.
                    let timer = OpenPeachRunLoop.Timer(fireTime: endTimestamp + maximumIntervalBetweenTaps, interval: 0) { [weak self] _ in
                        MainActor.assumeIsolated {
                            guard let self, self.state == .possible, self.activeTouchIds.isEmpty else { return }
                            let waiting = self._competitors
                            self.state = .failed
                            waiting.forEach { $0._retryHeld() }
                            self.reset()
                        }
                    }
                    nextTapTimer?.invalidate()
                    nextTapTimer = timer
                    OpenPeachRunLoop.main.add(timer)
                }
            } else {
                state = .failed
            }
        }
    }

    open override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        state = .failed
    }

    open override func reset() {
        nextTapTimer?.invalidate()
        nextTapTimer = nil
        startLocationsByTouchId.removeAll()
        activeTouchIds.removeAll()
        maxConcurrentTouchesInCurrentTap = 0
        completedTapCount = 0
        lastTapEndTimestamp = 0
        firstTapAnchorInWindow = nil
        super.reset()
    }
}
