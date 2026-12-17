import Foundation
import OpenPeachCommit
import XCTest
@testable import CoreGraphics
@testable import OpenPeachFoundation
@testable import QuartzCore
@testable import UIKit

// MARK: - Host Import Mock Harness for Input & Scroll Tests

private final class InputScrollTestHostState: @unchecked Sendable {
    static let shared = InputScrollTestHostState()

    var hostTable = op_host_imports_t()
    var commits: [[UInt8]] = []
    var clockNow: Double = 0
    /// Map from `(layerId, fieldId)` to raw encoded value bytes for `op_presentation_value`.
    var presentationValues: [UInt64: [UInt8]] = [:]

    func reset() {
        commits.removeAll()
        clockNow = 0
        presentationValues.removeAll()
    }

    func setPresentationVec2(layerId: UInt32, fieldId: Int32, point: CGPoint) {
        var bytes = [UInt8](repeating: 0, count: 16)
        writeF64(Double(point.x), into: &bytes, at: 0)
        writeF64(Double(point.y), into: &bytes, at: 8)
        presentationValues[key(layerId, UInt32(fieldId))] = bytes
    }

    func setPresentationRect(layerId: UInt32, fieldId: Int32, rect: CGRect) {
        var bytes = [UInt8](repeating: 0, count: 32)
        writeF64(Double(rect.origin.x), into: &bytes, at: 0)
        writeF64(Double(rect.origin.y), into: &bytes, at: 8)
        writeF64(Double(rect.size.width), into: &bytes, at: 16)
        writeF64(Double(rect.size.height), into: &bytes, at: 24)
        presentationValues[key(layerId, UInt32(fieldId))] = bytes
    }

    func setPresentationU32(layerId: UInt32, fieldId: Int32, value: UInt32) {
        var bytes = [UInt8](repeating: 0, count: 4)
        bytes[0] = UInt8(value & 0xFF)
        bytes[1] = UInt8((value >> 8) & 0xFF)
        bytes[2] = UInt8((value >> 16) & 0xFF)
        bytes[3] = UInt8((value >> 24) & 0xFF)
        presentationValues[key(layerId, UInt32(fieldId))] = bytes
    }

    func key(_ layerId: UInt32, _ fieldId: UInt32) -> UInt64 {
        (UInt64(layerId) << 32) | UInt64(fieldId)
    }

    private func writeF64(_ value: Double, into bytes: inout [UInt8], at offset: Int) {
        let bits = value.bitPattern
        for i in 0..<8 {
            bytes[offset + i] = UInt8((bits >> (i * 8)) & 0xFF)
        }
    }
}

private func inputTestCommit(_ bytes: UnsafePointer<UInt8>?, _ length: UInt32) -> Int32 {
    if let bytes, length > 0 {
        InputScrollTestHostState.shared.commits.append(Array(UnsafeBufferPointer(start: bytes, count: Int(length))))
    }
    return Int32(OP_STATUS_OK)
}

private func inputTestClockNow() -> Double {
    InputScrollTestHostState.shared.clockNow
}

private func inputTestPresentationValue(
    _ layerId: UInt32,
    _ fieldId: UInt32,
    _ out: UnsafeMutablePointer<UInt8>?,
    _ capacity: UInt32
) -> Int32 {
    let state = InputScrollTestHostState.shared
    guard let data = state.presentationValues[state.key(layerId, fieldId)] else {
        return Int32(OP_STATUS_NOT_FOUND)
    }
    guard let out, Int(capacity) >= data.count else {
        return Int32(OP_STATUS_BUFFER_TOO_SMALL)
    }
    for i in 0..<data.count {
        out[i] = data[i]
    }
    return Int32(data.count)
}

// MARK: - Delegate Recorder

@MainActor
private final class ScrollDelegateRecorder: UIScrollViewDelegate {
    var events: [String] = []
    var didScrollOffsets: [CGPoint] = []
    var lastWillDecelerate: Bool?

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        didScrollOffsets.append(scrollView.contentOffset)
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        events.append("willBeginDragging")
    }

    func scrollViewWillEndDragging(
        _ scrollView: UIScrollView,
        withVelocity velocity: CGPoint,
        targetContentOffset: inout CGPoint
    ) {
        events.append("willEndDragging")
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        lastWillDecelerate = decelerate
        events.append("didEndDragging(\(decelerate))")
    }

    func scrollViewWillBeginDecelerating(_ scrollView: UIScrollView) {
        events.append("willBeginDecelerating")
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        events.append("didEndDecelerating")
    }

    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
        events.append("didEndScrollingAnimation")
    }
}

// MARK: - Input & UIScrollView Unit Tests

@MainActor
final class InputScrollTests: XCTestCase {
    override func setUp() {
        super.setUp()
        let state = InputScrollTestHostState.shared
        state.reset()
        state.hostTable = op_host_imports_t(
            commit: inputTestCommit,
            screen_metrics: nil,
            text_measure: nil,
            image_info: nil,
            font_register: nil,
            clock_now: inputTestClockNow,
            frame_clock: nil,
            presentation_value: inputTestPresentationValue
        )
        withUnsafePointer(to: &state.hostTable) { ptr in
            op_host_set_imports(ptr)
        }
        CATransaction._resetForTesting()
        MainActor.assumeIsolated {
            UIApplication.shared._resetForTesting()
            UIEvent._resetInputStateForTesting()
        }
    }

    override func tearDown() {
        MainActor.assumeIsolated {
            UIEvent._resetInputStateForTesting()
            UIApplication.shared._resetForTesting()
        }
        CATransaction._resetForTesting()
        op_host_set_imports(nil)
        super.tearDown()
    }

    // MARK: - Hit Testing & op_dispatch_touch

    func testDispatchTouchHitTestingAndCoordinateConversion() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let backView = UIView(frame: CGRect(x: 20, y: 40, width: 200, height: 200))
        let frontView = UIView(frame: CGRect(x: 50, y: 50, width: 100, height: 100))
        let disabledView = UIView(frame: CGRect(x: 50, y: 50, width: 100, height: 100))
        disabledView.isUserInteractionEnabled = false

        backView.addSubview(frontView)
        backView.addSubview(disabledView)
        window.addSubview(backView)
        window.makeKeyAndVisible()

        var beganTouch: UITouch?
        var beganEvent: UIEvent?
        frontView.setTouchHandlers(began: { touches, event in
            beganTouch = touches.first
            beganEvent = event
        })

        // Window point (100, 120) -> backView (80, 80) -> frontView (30, 30)
        // disabledView is on top of frontView, but userInteractionEnabled == false so frontView wins.
        let handled = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 100, 120, 1.0, 42)
        XCTAssertEqual(handled, 1)
        XCTAssertTrue(beganTouch?.view === frontView)
        XCTAssertTrue(beganTouch?.window === window)
        XCTAssertEqual(beganTouch?.touchId, 42)
        XCTAssertEqual(beganTouch?.phase, .began)
        XCTAssertEqual(beganTouch?.timestamp, 1.0)
        XCTAssertEqual(beganTouch?.tapCount, 1)
        XCTAssertEqual(beganTouch?.location(in: nil), CGPoint(x: 100, y: 120))
        XCTAssertEqual(beganTouch?.location(in: frontView), CGPoint(x: 30, y: 30))
        XCTAssertEqual(beganEvent?.type, .touches)
        XCTAssertEqual(beganEvent?.touches(for: frontView)?.count, 1)

        // Move and end
        let moved = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_MOVED), 110, 125, 1.016, 42)
        XCTAssertEqual(moved, 1)
        XCTAssertEqual(beganTouch?.previousLocation(in: nil), CGPoint(x: 100, y: 120))
        XCTAssertEqual(beganTouch?.location(in: nil), CGPoint(x: 110, y: 125))

        let ended = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 110, 125, 1.05, 42)
        XCTAssertEqual(ended, 1)
        XCTAssertEqual(beganTouch?.phase, .ended)

        // Touch outside window bounds returns 0
        let missed = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 500, 500, 2.0, 43)
        XCTAssertEqual(missed, 0)
    }

    func testHitTestUsesPresentationFramesFromHost() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let animatedView = UIView(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
        window.addSubview(animatedView)
        window.makeKeyAndVisible()

        // Model position is (50, 50). Simulate an in-flight animation moving presentation position to (250, 50).
        InputScrollTestHostState.shared.setPresentationVec2(
            layerId: animatedView.layer.openPeachLayerId,
            fieldId: OP_FIELD_POSITION,
            point: CGPoint(x: 250, y: 50)
        )

        var hitCount = 0
        let tap = UITapGestureRecognizer { _ in hitCount += 1 }
        animatedView.addGestureRecognizer(tap)

        // Tapping old model location (50, 50) should NOT hit animatedView (hits window instead).
        XCTAssertEqual(op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 50, 50, 0.1, 1), 1)
        XCTAssertEqual(op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 50, 50, 0.12, 1), 1)
        XCTAssertEqual(hitCount, 0)

        // Tapping live presentation location (250, 50) SHOULD hit animatedView.
        XCTAssertEqual(op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 250, 50, 0.5, 2), 1)
        XCTAssertEqual(op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 250, 50, 0.52, 2), 1)
        XCTAssertEqual(hitCount, 1)
        XCTAssertEqual(tap.state, .ended)
    }

    // MARK: - UITapGestureRecognizer

    func testTapGestureRecognizerSingleDoubleAndSlopRejection() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let target = UIView(frame: CGRect(x: 0, y: 0, width: 300, height: 300))
        window.addSubview(target)
        window.makeKeyAndVisible()

        var tapStates: [UIGestureRecognizer.State] = []
        let singleTap = UITapGestureRecognizer { gr in
            tapStates.append(gr.state)
        }
        target.addGestureRecognizer(singleTap)
        XCTAssertEqual(target.gestureRecognizers?.count, 1)
        XCTAssertTrue(singleTap.view === target)

        // Valid tap within slop (3pt drift)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 100, 100, 1.0, 1)
        XCTAssertEqual(singleTap.state, .possible)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_MOVED), 103, 100, 1.02, 1)
        XCTAssertEqual(singleTap.state, .possible)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 103, 100, 1.05, 1)
        XCTAssertEqual(singleTap.state, .ended)
        XCTAssertEqual(tapStates, [.ended])

        // Exceeding slop (> 10pt) fails tap and does not fire action
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 100, 100, 2.0, 2)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_MOVED), 120, 100, 2.02, 2)
        XCTAssertEqual(singleTap.state, .failed)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 120, 100, 2.05, 2)
        XCTAssertEqual(tapStates, [.ended])

        // Double tap recognizer
        target.removeGestureRecognizer(singleTap)
        XCTAssertNil(singleTap.view)
        XCTAssertNil(target.gestureRecognizers)

        var doubleTapCount = 0
        let doubleTap = UITapGestureRecognizer { _ in doubleTapCount += 1 }
        doubleTap.numberOfTapsRequired = 2
        target.addGestureRecognizer(doubleTap)

        // First tap keeps state .possible
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 150, 150, 3.0, 3)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 150, 150, 3.05, 3)
        XCTAssertEqual(doubleTap.state, .possible)
        XCTAssertEqual(doubleTapCount, 0)

        // Second tap within 0.4s recognizes
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 152, 150, 3.15, 4)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 152, 150, 3.20, 4)
        XCTAssertEqual(doubleTap.state, .ended)
        XCTAssertEqual(doubleTapCount, 1)
    }

    // MARK: - UIPanGestureRecognizer

    func testPanGestureRecognizerTransitionsTranslationAndVelocity() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let canvas = UIView(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.addSubview(canvas)
        window.makeKeyAndVisible()

        var states: [UIGestureRecognizer.State] = []
        var recordedTranslations: [CGPoint] = []
        var endVelocity: CGPoint = .zero

        let pan = UIPanGestureRecognizer { gr in
            guard let p = gr as? UIPanGestureRecognizer else { return }
            states.append(p.state)
            recordedTranslations.append(p.translation(in: canvas))
            if p.state == .ended {
                endVelocity = p.velocity(in: canvas)
            }
        }
        canvas.addGestureRecognizer(pan)

        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 100, 200, 1.00, 10)
        XCTAssertEqual(pan.state, .possible)

        // Move by (0, -20) in 0.02s -> transitions to .began
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_MOVED), 100, 180, 1.02, 10)
        XCTAssertEqual(pan.state, .began)
        XCTAssertEqual(recordedTranslations.last, CGPoint(x: 0, y: -20))

        // Reset translation to zero mid-pan
        pan.setTranslation(.zero, in: canvas)
        XCTAssertEqual(pan.translation(in: canvas), .zero)

        // Move by (0, -30) in 0.03s -> .changed, cumulative velocity = -50 / 0.05 = -1000 pt/s
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_MOVED), 100, 150, 1.05, 10)
        XCTAssertEqual(pan.state, .changed)
        XCTAssertEqual(recordedTranslations.last, CGPoint(x: 0, y: -30))

        // End at same point 0.01s later -> .ended, preserves flick velocity
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 100, 150, 1.06, 10)
        XCTAssertEqual(pan.state, .ended)
        XCTAssertEqual(states, [.began, .changed, .ended])
        XCTAssertEqual(endVelocity.x, 0, accuracy: 0.1)
        XCTAssertEqual(endVelocity.y, -1000, accuracy: 1.0)
    }

    // MARK: - UIScrollView: Rest, Scrolled, Overscrolled Rubber-Banding

    func testScrollViewAtRestAndInteractiveScrollingUpdatesBoundsOrigin() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let scrollView = UIScrollView(frame: CGRect(x: 0, y: 0, width: 390, height: 400))
        scrollView.contentSize = CGSize(width: 390, height: 1200)
        let child = UIView(frame: CGRect(x: 16, y: 100, width: 358, height: 80))
        scrollView.addSubview(child)
        window.addSubview(scrollView)
        window.makeKeyAndVisible()

        // Default `.automatic` incorporates window's safeAreaInsets into adjustedContentInset
        XCTAssertEqual(scrollView.adjustedContentInset.top, scrollView.safeAreaInsets.top)
        scrollView.contentInsetAdjustmentBehavior = .never
        XCTAssertEqual(scrollView.adjustedContentInset, .zero)

        let delegate = ScrollDelegateRecorder()
        scrollView.delegate = delegate

        // At rest
        XCTAssertTrue(scrollView.clipsToBounds)
        XCTAssertEqual(scrollView.contentOffset, .zero)
        XCTAssertEqual(scrollView.bounds.origin, .zero)
        XCTAssertFalse(scrollView.isDragging)
        XCTAssertFalse(scrollView.isDecelerating)
        XCTAssertEqual(scrollView.minimumContentOffset, .zero)
        XCTAssertEqual(scrollView.maximumContentOffset, CGPoint(x: 0, y: 800))

        // Drag finger up by 150pt -> contentOffset.y becomes +150, bounds.origin.y == 150, child.frame unchanged
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 200, 300, 1.00, 1)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_MOVED), 200, 250, 1.05, 1)
        XCTAssertTrue(scrollView.isDragging)
        XCTAssertEqual(scrollView.contentOffset.y, 50, accuracy: 0.01)
        XCTAssertEqual(scrollView.bounds.origin.y, 50, accuracy: 0.01)

        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_MOVED), 200, 150, 1.15, 1)
        XCTAssertEqual(scrollView.contentOffset.y, 150, accuracy: 0.01)
        XCTAssertEqual(scrollView.bounds.origin.y, 150, accuracy: 0.01)
        XCTAssertEqual(child.frame, CGRect(x: 16, y: 100, width: 358, height: 80))

        // Hold for 0.15s so velocity zeros, then release -> no deceleration
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 200, 150, 1.30, 1)
        XCTAssertFalse(scrollView.isDragging)
        XCTAssertFalse(scrollView.isDecelerating)
        XCTAssertEqual(delegate.lastWillDecelerate, false)
        XCTAssertEqual(delegate.events, ["willBeginDragging", "willEndDragging", "didEndDragging(false)"])

        // Commit flushes updated bounds.origin to the engine
        CATransaction.flush()
        XCTAssertFalse(InputScrollTestHostState.shared.commits.isEmpty)
    }

    func testScrollViewOverscrollRubberBandingMatchesTypeScriptPhysics() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let scrollView = UIScrollView(frame: CGRect(x: 0, y: 0, width: 390, height: 400))
        scrollView.contentSize = CGSize(width: 390, height: 1000)
        scrollView.contentInsetAdjustmentBehavior = .never
        window.addSubview(scrollView)
        window.makeKeyAndVisible()

        // Expected rubber-band formula from packages/core/src/scroll-physics.ts:
        // f(-200, d=400, c=0.55) = -(1 - 1 / ((200 * 0.55 / 400) + 1)) * 400
        // = -(1 - 1 / 1.275) * 400 = -86.2745... -> round3 = -86.275
        let expectedOverscroll = OpenPeachScrollPhysics.applyRubberBand(overscroll: -200, dimension: 400, factor: 0.55)
        XCTAssertEqual(expectedOverscroll, -86.275, accuracy: 0.001)

        // Path independence: dragging 200pt downward past top in 10 steps of 20pt lands on exact same offset
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 200, 100, 1.0, 1)
        for step in 1...10 {
            _ = op_dispatch_touch(
                UInt32(OP_TOUCH_PHASE_MOVED),
                200,
                100 + Double(step * 20),
                1.0 + Double(step) * 0.016,
                1
            )
        }
        XCTAssertEqual(scrollView.contentOffset.y, CGFloat(expectedOverscroll), accuracy: 0.01)

        // Release at t = 1.30 (after brief hold) -> bounces back deterministically to 0
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 200, 300, 1.30, 1)
        XCTAssertTrue(scrollView.isDecelerating)

        var t = 1.30
        var steps = 0
        var active = true
        while active && steps < 180 {
            t += 1.0 / 60.0
            active = scrollView.stepScrollPhysics(at: t)
            steps += 1
        }
        XCTAssertFalse(active, "Bounce-back spring should settle within 3 seconds")
        XCTAssertFalse(scrollView.isDecelerating)
        XCTAssertEqual(scrollView.contentOffset.y, 0, accuracy: 0.001)
    }

    func testScrollViewDecelerationCurveAndDeterministicReplay() {
        let scrollA = UIScrollView(frame: CGRect(x: 0, y: 0, width: 390, height: 400))
        scrollA.contentSize = CGSize(width: 390, height: 3000)
        let scrollB = UIScrollView(frame: CGRect(x: 0, y: 0, width: 390, height: 400))
        scrollB.contentSize = CGSize(width: 390, height: 3000)

        let delegateA = ScrollDelegateRecorder()
        scrollA.delegate = delegateA

        // Start identical flicks at t = 0 with +1500 pt/s vertical velocity
        scrollA.beginDecelerating(velocity: CGPoint(x: 0, y: 1500), at: 0.0)
        scrollB.beginDecelerating(velocity: CGPoint(x: 0, y: 1500), at: 0.0)

        var snapshotsA: [CGFloat] = []
        var snapshotsB: [CGFloat] = []

        for frame in 1...180 {
            let t = Double(frame) / 60.0
            _ = scrollA.stepScrollPhysics(at: t)
            _ = scrollB.stepScrollPhysics(at: t)
            if frame == 10 || frame == 30 || frame == 60 || frame == 120 {
                snapshotsA.append(scrollA.contentOffset.y)
                snapshotsB.append(scrollB.contentOffset.y)
            }
        }

        // Exact determinism across replays
        XCTAssertEqual(snapshotsA, snapshotsB)
        // Strictly monotonic forward progress during deceleration
        XCTAssertGreaterThan(snapshotsA[0], 0)
        XCTAssertGreaterThan(snapshotsA[1], snapshotsA[0])
        XCTAssertGreaterThan(snapshotsA[2], snapshotsA[1])

        // Fast deceleration rate stops much shorter than normal
        let fastScroll = UIScrollView(frame: CGRect(x: 0, y: 0, width: 390, height: 400))
        fastScroll.contentSize = CGSize(width: 390, height: 3000)
        fastScroll.decelerationRate = .fast
        fastScroll.beginDecelerating(velocity: CGPoint(x: 0, y: 1500), at: 0.0)
        for frame in 1...180 {
            _ = fastScroll.stepScrollPhysics(at: Double(frame) / 60.0)
        }
        XCTAssertLessThan(fastScroll.contentOffset.y, scrollA.contentOffset.y)
        XCTAssertFalse(fastScroll.isDecelerating)
        XCTAssertTrue(delegateA.events.contains("willBeginDecelerating"))
    }

    func testScrollViewBounceDisabledClampsAndAnimatedSetContentOffset() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let scrollView = UIScrollView(frame: CGRect(x: 0, y: 0, width: 390, height: 400))
        scrollView.contentSize = CGSize(width: 390, height: 800)
        scrollView.contentInsetAdjustmentBehavior = .never
        scrollView.bounces = false
        window.addSubview(scrollView)
        window.makeKeyAndVisible()

        // Drag downward at top -> stays clamped at 0 when bounces == false
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 100, 100, 1.0, 1)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_MOVED), 100, 220, 1.05, 1)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 100, 220, 1.20, 1)
        XCTAssertEqual(scrollView.contentOffset.y, 0, accuracy: 0.001)

        // Programmatic animated setContentOffset
        let delegate = ScrollDelegateRecorder()
        scrollView.delegate = delegate
        InputScrollTestHostState.shared.clockNow = 2.0
        scrollView.setContentOffset(CGPoint(x: 0, y: 300), animated: true)

        XCTAssertTrue(scrollView.stepScrollPhysics(at: 2.15))
        XCTAssertGreaterThan(scrollView.contentOffset.y, 150)
        XCTAssertLessThan(scrollView.contentOffset.y, 300)

        XCTAssertFalse(scrollView.stepScrollPhysics(at: 2.35))
        XCTAssertEqual(scrollView.contentOffset.y, 300, accuracy: 0.001)
        XCTAssertEqual(delegate.events, ["didEndScrollingAnimation"])
    }

    func testScrollViewPagingSnapsToPageBoundary() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 300, height: 400))
        let scrollView = UIScrollView(frame: CGRect(x: 0, y: 0, width: 300, height: 400))
        scrollView.contentSize = CGSize(width: 900, height: 400)
        scrollView.contentInsetAdjustmentBehavior = .never
        scrollView.isPagingEnabled = true
        window.addSubview(scrollView)
        window.makeKeyAndVisible()

        // Swipe left by 180pt (> half page width of 300) -> snaps to page 1 (x = 300)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 250, 200, 1.0, 1)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_MOVED), 70, 200, 1.1, 1)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 70, 200, 1.25, 1)
        XCTAssertTrue(scrollView.isDecelerating)

        XCTAssertFalse(scrollView.stepScrollPhysics(at: 1.6))
        XCTAssertEqual(scrollView.contentOffset.x, 300, accuracy: 0.01)
    }

    // MARK: - Scroll-Coasting Tap Parity (Fling -> Tap While Coasting -> Tap at Rest)

    @MainActor
    private final class CoastingTableHarness: NSObject, UITableViewDataSource, UITableViewDelegate {
        let rowCount: Int
        let rowHeight: CGFloat
        var selectedIndexPaths: [IndexPath] = []
        var scrollEvents: [String] = []

        init(rowCount: Int = 30, rowHeight: CGFloat = 50) {
            self.rowCount = rowCount
            self.rowHeight = rowHeight
        }

        func numberOfSections(in tableView: UITableView) -> Int { 1 }

        func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
            rowCount
        }

        func tableView(_ tableView: UITableView, heightForRowAt indexPath: IndexPath) -> CGFloat {
            rowHeight
        }

        func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
            let cell = tableView.dequeueReusableCell(withIdentifier: "RowCell", for: indexPath)
            cell.textLabel?.text = "Row \(indexPath.row)"
            return cell
        }

        func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
            selectedIndexPaths.append(indexPath)
        }

        func scrollViewWillBeginDecelerating(_ scrollView: UIScrollView) {
            scrollEvents.append("willBeginDecelerating")
        }

        func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
            scrollEvents.append("didEndDecelerating")
        }
    }

    func testTableViewFlingTapWhileCoastingArrestsScrollWithoutActivatingRowThenTapAtRestActivates() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let tableView = UITableView(frame: CGRect(x: 0, y: 0, width: 390, height: 500), style: .plain)
        tableView.contentInsetAdjustmentBehavior = .never
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "RowCell")

        let harness = CoastingTableHarness(rowCount: 30, rowHeight: 50)
        tableView.dataSource = harness
        tableView.tableDelegate = harness
        window.addSubview(tableView)
        window.makeKeyAndVisible()
        tableView.reloadData()

        XCTAssertEqual(tableView.contentSize.height, 1500, accuracy: 0.01)
        XCTAssertFalse(tableView.isDecelerating)
        XCTAssertTrue(harness.selectedIndexPaths.isEmpty)

        // 1. Fling the table upward (drag finger up fast -> positive scroll velocity)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 195, 380, 1.00, 1)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_MOVED), 195, 300, 1.02, 1)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_MOVED), 195, 200, 1.04, 1)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 195, 200, 1.05, 1)

        XCTAssertTrue(tableView.isDecelerating, "Fling must enter decelerating/coasting state")
        XCTAssertGreaterThan(tableView.currentScrollVelocity.y, 100)
        XCTAssertTrue(harness.selectedIndexPaths.isEmpty, "Fling itself must not select a row")

        // 2. Advance several frames while coasting
        let offsetAfterFling = tableView.contentOffset.y
        var t = 1.05
        for _ in 0..<8 {
            t += 1.0 / 60.0
            XCTAssertTrue(tableView.stepScrollPhysics(at: t))
        }
        let coastingOffset = tableView.contentOffset.y
        XCTAssertGreaterThan(coastingOffset, offsetAfterFling + 20, "List should be actively coasting")
        XCTAssertTrue(tableView.isDecelerating)

        // 3. Tap a visible row while still coasting -> touch-down immediately arrests scroll
        //    and touch-up MUST NOT activate the row.
        let tapX = 195.0
        let tapY = 175.0
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), tapX, tapY, t + 0.01, 2)

        XCTAssertFalse(tableView.isDecelerating, "Touch-down while coasting must immediately arrest deceleration")
        XCTAssertEqual(tableView.currentScrollVelocity, .zero, "Velocity must drop to 0 on arresting touch-down")
        XCTAssertEqual(tableView.contentOffset.y, coastingOffset, accuracy: 0.001)

        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), tapX, tapY, t + 0.05, 2)

        XCTAssertTrue(harness.selectedIndexPaths.isEmpty, "Tap while coasting must NOT fire didSelectRowAt")
        XCTAssertNil(tableView.indexPathForSelectedRow, "Tap while coasting must NOT select any row")

        // 4. Subsequent physics ticks must NOT move contentOffset further
        for i in 1...10 {
            let stillMoving = tableView.stepScrollPhysics(at: t + 0.05 + Double(i) / 60.0)
            XCTAssertFalse(stillMoving)
            XCTAssertEqual(tableView.contentOffset.y, coastingOffset, accuracy: 0.001)
        }
        XCTAssertFalse(tableView.isDecelerating)

        // 5. Subsequent tap at rest MUST activate the tapped row exactly once
        let expectedRow = Int((coastingOffset + CGFloat(tapY)) / 50.0)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), tapX, tapY, t + 0.50, 3)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), tapX, tapY, t + 0.54, 3)

        XCTAssertEqual(harness.selectedIndexPaths, [IndexPath(row: expectedRow, section: 0)])
        XCTAssertEqual(tableView.indexPathForSelectedRow, IndexPath(row: expectedRow, section: 0))
    }

    func testScrollViewCoastingArrestSwallowsChildControlAndTapGestureThenRestActivates() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let headerButton = UIView(frame: CGRect(x: 0, y: 0, width: 390, height: 60))
        var headerTaps = 0
        headerButton.addGestureRecognizer(UITapGestureRecognizer { _ in headerTaps += 1 })
        window.addSubview(headerButton)

        let scrollView = UIScrollView(frame: CGRect(x: 0, y: 60, width: 390, height: 500))
        scrollView.contentInsetAdjustmentBehavior = .never
        scrollView.contentSize = CGSize(width: 390, height: 2000)
        window.addSubview(scrollView)

        // Child view with custom touchUpInside-style responder handlers AND a UITapGestureRecognizer
        let childControl = UIView(frame: CGRect(x: 0, y: 200, width: 390, height: 100))
        var controlTouchBeganCount = 0
        var controlTouchEndedCount = 0
        var childTapCount = 0
        childControl.setTouchHandlers(
            began: { _, _ in controlTouchBeganCount += 1 },
            ended: { _, _ in controlTouchEndedCount += 1 }
        )
        childControl.addGestureRecognizer(UITapGestureRecognizer { _ in childTapCount += 1 })
        scrollView.addSubview(childControl)
        window.makeKeyAndVisible()

        // Start coasting and advance a few ticks so childControl is in the viewport
        scrollView.beginDecelerating(velocity: CGPoint(x: 0, y: 1200), at: 1.0)
        XCTAssertTrue(scrollView.stepScrollPhysics(at: 1.10))
        XCTAssertTrue(scrollView.isDecelerating)
        let offsetBeforeHeaderTap = scrollView.contentOffset.y
        XCTAssertGreaterThan(offsetBeforeHeaderTap, 80)

        // Tapping sibling header OUTSIDE the coasting scroll view activates header and does NOT arrest scroll
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 100, 30, 1.11, 10)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 100, 30, 1.13, 10)
        XCTAssertEqual(headerTaps, 1)
        XCTAssertTrue(scrollView.isDecelerating, "Tap outside scroll view must not arrest scroll")

        // Compute window Y inside childControl at current scroll offset
        let arrestedOffset = scrollView.contentOffset.y
        let childWindowY = Double(60 + (250 - arrestedOffset))

        // Tap childControl while coasting -> arrests scroll, swallows BOTH tap recognizer and view touches
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 195, childWindowY, 1.15, 11)
        XCTAssertFalse(scrollView.isDecelerating)
        XCTAssertEqual(scrollView.currentScrollVelocity, .zero)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 195, childWindowY, 1.18, 11)

        XCTAssertEqual(childTapCount, 0, "Child tap recognizer must not fire on coast-arresting tap")
        XCTAssertEqual(controlTouchBeganCount, 0, "Child touchesBegan must not fire on coast-arresting tap")
        XCTAssertEqual(controlTouchEndedCount, 0, "Child touchesEnded must not fire on coast-arresting tap")

        // Subsequent ticks keep offset frozen
        XCTAssertFalse(scrollView.stepScrollPhysics(at: 1.25))
        XCTAssertEqual(scrollView.contentOffset.y, arrestedOffset, accuracy: 0.001)

        // Subsequent tap at rest activates childControl
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 195, childWindowY, 1.30, 12)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 195, childWindowY, 1.33, 12)
        XCTAssertEqual(childTapCount, 1)
    }

    func testTableViewCoastingCatchAndDragContinuesScrollingWithoutActivatingRow() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let tableView = UITableView(frame: CGRect(x: 0, y: 0, width: 390, height: 500), style: .plain)
        tableView.contentInsetAdjustmentBehavior = .never
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "RowCell")

        let harness = CoastingTableHarness(rowCount: 30, rowHeight: 50)
        tableView.dataSource = harness
        tableView.tableDelegate = harness
        window.addSubview(tableView)
        window.makeKeyAndVisible()
        tableView.reloadData()

        tableView.beginDecelerating(velocity: CGPoint(x: 0, y: 1200), at: 1.0)
        XCTAssertTrue(tableView.stepScrollPhysics(at: 1.05))
        let caughtOffset = tableView.contentOffset.y
        XCTAssertTrue(tableView.isDecelerating)

        // Catch while coasting and drag upward 60pt -> should scroll further without selecting any row
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_BEGAN), 195, 300, 1.06, 20)
        XCTAssertFalse(tableView.isDecelerating)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_MOVED), 195, 240, 1.12, 20)
        XCTAssertTrue(tableView.isDragging)
        XCTAssertGreaterThan(tableView.contentOffset.y, caughtOffset + 40)
        _ = op_dispatch_touch(UInt32(OP_TOUCH_PHASE_ENDED), 195, 240, 1.30, 20)

        XCTAssertTrue(harness.selectedIndexPaths.isEmpty)
    }
}
