import Foundation
import OpenPeachCommit
import XCTest
@testable import CoreGraphics
@testable import OpenPeachFoundation
@testable import QuartzCore
@testable import SwiftUI
@testable import UIKit

// MARK: - Deterministic Host Clock & Commit Capture for SwiftUIAnimationTests

private final class AnimTestHostState: @unchecked Sendable {
    static let shared = AnimTestHostState()
    var hostTable = op_host_imports_t()
    var commits: [[UInt8]] = []
    var nowSec: Double = 100.0
    var frameDurationSec: Double = 1.0 / 120.0

    func reset() {
        commits.removeAll()
        nowSec = 100.0
        frameDurationSec = 1.0 / 120.0
    }
}

private func animHostCommit(_ bytes: UnsafePointer<UInt8>?, _ length: UInt32) -> Int32 {
    if let bytes, length > 0 {
        AnimTestHostState.shared.commits.append(
            Array(UnsafeBufferPointer(start: bytes, count: Int(length)))
        )
    }
    return Int32(OP_STATUS_OK)
}

private func animHostClockNow() -> Double {
    AnimTestHostState.shared.nowSec
}

private func animHostFrameClock(_ outClock: UnsafeMutablePointer<op_frame_clock_t>?) -> Int32 {
    guard let outClock else { return Int32(OP_STATUS_INVALID) }
    let t = AnimTestHostState.shared.nowSec
    let dt = AnimTestHostState.shared.frameDurationSec
    outClock.pointee = op_frame_clock_t(
        timestamp: t,
        target_timestamp: t + dt,
        duration: dt,
        frame_index: 0,
        reserved: 0
    )
    return Int32(OP_STATUS_OK)
}

// MARK: - Binary OPCM Animation Record Inspector

private struct ParsedAddAnim {
    let layerId: UInt32
    let key: String
    let fieldId: UInt16
    let component: UInt8
    let kind: UInt8
    let flags: UInt32
    let fillMode: UInt32
    let beginTime: Double
    let duration: Double
    let speed: Double
    let repeatCount: Double
}

private struct ParsedRemoveAnim {
    let layerId: UInt32
    let key: String
}

private func readU16(_ b: [UInt8], _ o: Int) -> UInt16 {
    UInt16(b[o]) | (UInt16(b[o + 1]) << 8)
}

private func readU32(_ b: [UInt8], _ o: Int) -> UInt32 {
    UInt32(b[o])
        | (UInt32(b[o + 1]) << 8)
        | (UInt32(b[o + 2]) << 16)
        | (UInt32(b[o + 3]) << 24)
}

private func readF64(_ b: [UInt8], _ o: Int) -> Double {
    var bits: UInt64 = 0
    for i in 0..<8 {
        bits |= UInt64(b[o + i]) << (UInt64(i) * 8)
    }
    return Double(bitPattern: bits)
}

private func readOpcmString(_ b: [UInt8], _ cursor: inout Int) -> String {
    guard cursor + 4 <= b.count else { return "" }
    let len = Int(readU32(b, cursor))
    cursor += 4
    guard cursor + len <= b.count else { return "" }
    let s = String(decoding: b[cursor..<(cursor + len)], as: UTF8.self)
    cursor += (len + 3) & ~3
    return s
}

private func parseAnimOps(from commits: [[UInt8]]) -> (adds: [ParsedAddAnim], removes: [ParsedRemoveAnim]) {
    var adds: [ParsedAddAnim] = []
    var removes: [ParsedRemoveAnim] = []

    for bytes in commits {
        guard bytes.count >= Int(OP_COMMIT_HEADER_SIZE) else { continue }
        let headerSize = Int(readU32(bytes, Int(OP_COMMIT_HEADER_OFFSET_HEADER_SIZE)))
        let opCount = readU32(bytes, Int(OP_COMMIT_HEADER_OFFSET_OP_COUNT))
        var cursor = headerSize
        for _ in 0..<opCount {
            guard cursor + Int(OP_COMMIT_RECORD_HEADER_SIZE) <= bytes.count else { break }
            let opcode = Int32(readU16(bytes, cursor + Int(OP_COMMIT_RECORD_OFFSET_OPCODE)))
            let recLen = Int(readU32(bytes, cursor + Int(OP_COMMIT_RECORD_OFFSET_LENGTH)))
            var p = cursor + Int(OP_COMMIT_RECORD_HEADER_SIZE)

            if opcode == OP_CODE_ADD_ANIMATION, p + 4 <= bytes.count {
                let layerId = readU32(bytes, p); p += 4
                let key = readOpcmString(bytes, &p)
                if p + 64 <= bytes.count {
                    let fieldId = readU16(bytes, p); p += 2
                    let component = bytes[p]; p += 1
                    let kind = bytes[p]; p += 1
                    let flags = readU32(bytes, p); p += 4
                    let fillMode = readU32(bytes, p); p += 4
                    p += 4 // calculation_mode
                    let beginTime = readF64(bytes, p); p += 8
                    let duration = readF64(bytes, p); p += 8
                    let speed = readF64(bytes, p); p += 8
                    p += 8 // time_offset
                    let repeatCount = readF64(bytes, p); p += 8
                    adds.append(ParsedAddAnim(
                        layerId: layerId,
                        key: key,
                        fieldId: fieldId,
                        component: component,
                        kind: kind,
                        flags: flags,
                        fillMode: fillMode,
                        beginTime: beginTime,
                        duration: duration,
                        speed: speed,
                        repeatCount: repeatCount
                    ))
                }
            } else if opcode == OP_CODE_REMOVE_ANIMATION, p + 4 <= bytes.count {
                let layerId = readU32(bytes, p); p += 4
                let key = readOpcmString(bytes, &p)
                removes.append(ParsedRemoveAnim(layerId: layerId, key: key))
            }
            cursor += recLen
        }
    }
    return (adds, removes)
}

// MARK: - Test Views

private final class AnimBoxModel {
    var shifted: Bool = false
    var step: Int = 0
    var visible: Bool = false
}

private struct SpringOffsetOpacityView: View {
    let model: AnimBoxModel

    var body: some View {
        Text("Spring Box")
            .frame(width: 120, height: 48)
            .opacity(model.shifted ? 0.35 : 1.0)
            .offset(x: model.shifted ? 80 : 0, y: 0)
    }
}

private struct ValueAnimationView: View {
    let model: AnimBoxModel
    let animation: Animation?

    var body: some View {
        Text("Step \(model.step)")
            .frame(width: 100, height: 40)
            .opacity(model.step % 2 == 0 ? 1.0 : 0.4)
            .animation(animation, value: model.step)
    }
}

private struct TransitionHostView: View {
    let model: AnimBoxModel
    let transition: AnyTransition

    var body: some View {
        VStack {
            if model.visible {
                Text("Transitioning")
                    .frame(width: 140, height: 50)
                    .transition(transition)
            }
        }
    }
}

// MARK: - SwiftUIAnimationTests

@MainActor
final class SwiftUIAnimationTests: XCTestCase {
    override func setUp() {
        super.setUp()
        AnimTestHostState.shared.reset()
        AnimTestHostState.shared.hostTable = op_host_imports_t()
        AnimTestHostState.shared.hostTable.commit = animHostCommit
        AnimTestHostState.shared.hostTable.clock_now = animHostClockNow
        AnimTestHostState.shared.hostTable.frame_clock = animHostFrameClock
        withUnsafePointer(to: &AnimTestHostState.shared.hostTable) { op_host_set_imports($0) }
        CATransaction._resetForTesting()
        CADisplayLink._resetForTesting()
        _OpenPeachAnimationTransactionStack.shared.resetForTesting()
        AnimTestHostState.shared.commits.removeAll()
    }

    override func tearDown() {
        CADisplayLink._resetForTesting()
        _OpenPeachAnimationTransactionStack.shared.resetForTesting()
        super.tearDown()
    }

    func testAnimationPreservesCurveSpringDelaySpeedAndRepeatParameters() {
        let linear = Animation.linear(duration: 0.5).delay(0.1).speed(2.0).repeatCount(3, autoreverses: true)
        XCTAssertEqual(linear.duration, 0.5, accuracy: 1e-6)
        XCTAssertEqual(linear.delay, 0.1, accuracy: 1e-6)
        XCTAssertEqual(linear.speed, 2.0, accuracy: 1e-6)
        XCTAssertEqual(linear.repeatCount, 3, accuracy: 1e-6)
        XCTAssertTrue(linear.autoreverses)
        XCTAssertEqual(linear.kind, .timingCurve(c1x: 0.0, c1y: 0.0, c2x: 1.0, c2y: 1.0))

        let custom = Animation.timingCurve(0.1, 0.2, 0.8, 0.9, duration: 0.4).repeatForever(autoreverses: false)
        XCTAssertEqual(custom.kind, .timingCurve(c1x: 0.1, c1y: 0.2, c2x: 0.8, c2y: 0.9))
        XCTAssertEqual(custom.repeatCount, .greatestFiniteMagnitude)
        XCTAssertFalse(custom.autoreverses)

        let spring = Animation.spring(response: 0.4, dampingFraction: 0.75)
        if case let .spring(mass, stiffness, damping, velocity) = spring.kind {
            XCTAssertEqual(mass, 1.0, accuracy: 1e-6)
            XCTAssertGreaterThan(stiffness, 200.0)
            XCTAssertGreaterThan(damping, 10.0)
            XCTAssertEqual(velocity, 0.0, accuracy: 1e-6)
        } else {
            XCTFail("Expected .spring curve kind")
        }

        let caSpring = spring.makeCAAnimation(keyPath: "opacity", from: 1.0, to: 0.2)
        XCTAssertTrue(caSpring is CASpringAnimation)
        XCTAssertGreaterThan(caSpring.duration, 0.0)
    }

    func testWithAnimationSpringEmitsRealOpCodeAddAnimation() {
        let model = AnimBoxModel()
        let host = _UIHostingView(rootView: SpringOffsetOpacityView(model: model))
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 240)
        host.renderNow(flush: true)
        AnimTestHostState.shared.commits.removeAll()

        var completed = false
        withAnimation(.spring(response: 0.45, dampingFraction: 0.8), {
            model.shifted = true
            host.renderNow(flush: false)
        }, completion: {
            completed = true
        })

        XCTAssertTrue(completed)
        let parsed = parseAnimOps(from: AnimTestHostState.shared.commits)
        XCTAssertFalse(parsed.adds.isEmpty, "withAnimation(.spring()) must emit OP_CODE_ADD_ANIMATION")
        XCTAssertTrue(parsed.adds.contains { $0.kind == UInt8(OP_ANIM_SPRING) && $0.fieldId == UInt16(OP_FIELD_OPACITY) })
        XCTAssertTrue(parsed.adds.contains { $0.kind == UInt8(OP_ANIM_SPRING) && $0.fieldId == UInt16(OP_FIELD_TRANSFORM) })
    }

    func testValueAnimationModifierEmitsOnlyOnValueChangeAndRespectsNil() {
        let model = AnimBoxModel()
        let host = _UIHostingView(rootView: ValueAnimationView(model: model, animation: .easeInOut(duration: 0.3)))
        host.frame = CGRect(x: 0, y: 0, width: 200, height: 100)
        host.renderNow(flush: true)
        AnimTestHostState.shared.commits.removeAll()

        // Re-render without changing `step` -> zero animations
        host.renderNow(flush: true)
        XCTAssertTrue(parseAnimOps(from: AnimTestHostState.shared.commits).adds.isEmpty)

        // Mutate `step` -> emits OP_CODE_ADD_ANIMATION (OP_ANIM_BASIC)
        model.step = 1
        host.renderNow(flush: true)
        let parsed = parseAnimOps(from: AnimTestHostState.shared.commits)
        XCTAssertTrue(parsed.adds.contains { $0.kind == UInt8(OP_ANIM_BASIC) && $0.fieldId == UInt16(OP_FIELD_OPACITY) && abs($0.duration - 0.3) < 1e-6 })

        // `.animation(nil, value:)` suppresses animation even when value changes
        let nilModel = AnimBoxModel()
        let nilHost = _UIHostingView(rootView: ValueAnimationView(model: nilModel, animation: nil))
        nilHost.frame = CGRect(x: 0, y: 0, width: 200, height: 100)
        nilHost.renderNow(flush: true)
        AnimTestHostState.shared.commits.removeAll()

        nilModel.step = 1
        nilHost.renderNow(flush: true)
        XCTAssertTrue(parseAnimOps(from: AnimTestHostState.shared.commits).adds.isEmpty)
    }

    func testTransitionsEmitAnimationsForOpacityScaleSlideMoveAndCombined() {
        let cases: [(String, AnyTransition, [String])] = [
            ("opacity", .opacity, ["swiftui.transition.opacity"]),
            ("scale", .scale, ["swiftui.transition.scale"]),
            ("slide", .slide, ["swiftui.transition.translation.x"]),
            ("moveBottom", .move(edge: .bottom), ["swiftui.transition.translation.y"]),
            ("combined", AnyTransition.opacity.combined(with: .scale), ["swiftui.transition.opacity", "swiftui.transition.scale"]),
        ]

        for (label, transition, expectedKeys) in cases {
            let model = AnimBoxModel()
            let host = _UIHostingView(rootView: TransitionHostView(model: model, transition: transition))
            host.frame = CGRect(x: 0, y: 0, width: 320, height: 240)
            host.renderNow(flush: true)
            AnimTestHostState.shared.commits.removeAll()

            withAnimation(.easeInOut(duration: 0.4)) {
                model.visible = true
                host.renderNow(flush: false)
            }

            let parsed = parseAnimOps(from: AnimTestHostState.shared.commits)
            for key in expectedKeys {
                XCTAssertTrue(
                    parsed.adds.contains { $0.key == key },
                    "Transition '\(label)' must emit OP_CODE_ADD_ANIMATION for key '\(key)'"
                )
            }
        }
    }

    func testMidFlightSlideTransitionCancelAndRetargetAtT03LeavesZeroOrphansOrNaN() {
        let model = AnimBoxModel()
        let host = _UIHostingView(rootView: TransitionHostView(model: model, transition: .slide))
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 240)
        host.renderNow(flush: true)

        // 1. Insert with slide transition at t = 100.0
        AnimTestHostState.shared.nowSec = 100.0
        withAnimation(.linear(duration: 1.0)) {
            model.visible = true
            host.renderNow(flush: false)
        }
        AnimTestHostState.shared.commits.removeAll()

        // 2. Start removal at t = 100.1
        AnimTestHostState.shared.nowSec = 100.1
        withAnimation(.linear(duration: 1.0)) {
            model.visible = false
            host.renderNow(flush: false)
        }
        XCTAssertEqual(host._stateStore.exitingTransitions.count, 1)

        // 3. Interrupt mid-flight at t = 100.4 (elapsed 0.3s into removal!) and re-insert
        AnimTestHostState.shared.commits.removeAll()
        AnimTestHostState.shared.nowSec = 100.4
        withAnimation(.linear(duration: 0.5)) {
            model.visible = true
            host.renderNow(flush: false)
        }

        let parsed = parseAnimOps(from: AnimTestHostState.shared.commits)
        XCTAssertFalse(parsed.removes.isEmpty, "Interrupting mid-flight transition must emit OP_CODE_REMOVE_ANIMATION")
        XCTAssertTrue(
            parsed.adds.contains { $0.key == "swiftui.transition.translation.x" },
            "Interrupted transition must emit retargeted OP_CODE_ADD_ANIMATION"
        )
        XCTAssertEqual(host._stateStore.exitingTransitions.count, 0, "Zero orphan exiting transition views may remain after mid-flight re-insertion")

        // Verify all subviews have finite transforms (zero NaN)
        func assertFiniteTransforms(_ view: UIView) {
            let t = view.layer.transform
            XCTAssertTrue(t.m11.isFinite && t.m22.isFinite && t.m41.isFinite && t.m42.isFinite)
            if let pres = view.layer.presentation() {
                let pt = pres.transform
                XCTAssertTrue(pt.m11.isFinite && pt.m22.isFinite && pt.m41.isFinite && pt.m42.isFinite)
            }
            for sub in view.subviews {
                assertFiniteTransforms(sub)
            }
        }
        assertFiniteTransforms(host)
    }

    func testTimelineViewAnimationAndPeriodicSchedulesDriveViaCADisplayLink() {
        var observedDates: [Date] = []
        let view = TimelineView(.animation) { context in
            observedDates.append(context.date)
            return Text("t=\(context.date.timeIntervalSince1970)")
        }

        let host = _UIHostingView(rootView: view)
        host.frame = CGRect(x: 0, y: 0, width: 200, height: 80)
        host.renderNow(flush: true)

        XCTAssertEqual(observedDates.count, 1)
        XCTAssertTrue(CADisplayLink._hasActiveLinks, "TimelineView(.animation) must register an active CADisplayLink")

        // Advance 5 frames at 120Hz (8.33ms each)
        for frame in 1...5 {
            AnimTestHostState.shared.nowSec = 100.0 + Double(frame) * (1.0 / 120.0)
            CADisplayLink._tick()
            host.layoutIfNeeded()
        }

        XCTAssertGreaterThanOrEqual(observedDates.count, 5, "TimelineView(.animation) must re-evaluate on CADisplayLink ticks")
        XCTAssertGreaterThan(
            observedDates.last!.timeIntervalSince1970,
            observedDates.first!.timeIntervalSince1970,
            "TimelineView context.date must advance monotonically with host op_frame_clock"
        )

        // Throttled animation schedule (0.5s minimumInterval) only advances when interval boundary crosses
        CADisplayLink._resetForTesting()
        AnimTestHostState.shared.nowSec = 100.0
        var periodicDates: [Date] = []
        let periodicView = TimelineView(.animation(minimumInterval: 0.5, paused: false)) { ctx in
            periodicDates.append(ctx.date)
            return Text("p")
        }
        let periodicHost = _UIHostingView(rootView: periodicView)
        periodicHost.frame = CGRect(x: 0, y: 0, width: 200, height: 80)
        periodicHost.renderNow(flush: true)
        let initialCount = periodicDates.count

        // 0.1s later -> within 0.5s minimumInterval -> should NOT fire yet
        AnimTestHostState.shared.nowSec = 100.1
        CADisplayLink._tick()
        periodicHost.layoutIfNeeded()
        XCTAssertEqual(periodicDates.count, initialCount)

        // 0.6s later -> exceeds 0.5s minimumInterval -> advances
        AnimTestHostState.shared.nowSec = 100.7
        CADisplayLink._tick()
        periodicHost.layoutIfNeeded()

        XCTAssertGreaterThan(periodicDates.count, initialCount, "Throttled TimelineView must advance when interval elapses")
    }
}
