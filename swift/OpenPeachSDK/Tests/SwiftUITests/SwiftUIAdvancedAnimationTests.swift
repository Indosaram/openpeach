import CoreGraphics
import Foundation
import OpenPeachCommit
import XCTest
@testable import OpenPeachFoundation
@testable import QuartzCore
@testable import SwiftUI
@testable import UIKit

// MARK: - Deterministic Host Clock & Commit Capture

private final class AdvAnimHostState: @unchecked Sendable {
    static let shared = AdvAnimHostState()
    var hostTable = op_host_imports_t()
    var commits: [[UInt8]] = []
    var nowSec: Double = 200.0
    var frameDurationSec: Double = 1.0 / 60.0

    func reset() {
        commits.removeAll()
        nowSec = 200.0
        frameDurationSec = 1.0 / 60.0
    }
}

private func advAnimHostCommit(_ bytes: UnsafePointer<UInt8>?, _ length: UInt32) -> Int32 {
    if let bytes, length > 0 {
        AdvAnimHostState.shared.commits.append(
            Array(UnsafeBufferPointer(start: bytes, count: Int(length)))
        )
    }
    return Int32(OP_STATUS_OK)
}

private func advAnimHostClockNow() -> Double {
    AdvAnimHostState.shared.nowSec
}

private func advAnimHostFrameClock(_ outClock: UnsafeMutablePointer<op_frame_clock_t>?) -> Int32 {
    guard let outClock else { return Int32(OP_STATUS_INVALID) }
    let t = AdvAnimHostState.shared.nowSec
    let dt = AdvAnimHostState.shared.frameDurationSec
    outClock.pointee = op_frame_clock_t(
        timestamp: t,
        target_timestamp: t + dt,
        duration: dt,
        frame_index: 0,
        reserved: 0
    )
    return Int32(OP_STATUS_OK)
}

private struct ParsedAdvAddAnim {
    let layerId: UInt32
    let key: String
    let fieldId: UInt16
    let kind: UInt8
    let duration: Double
}

private func advReadU16(_ b: [UInt8], _ o: Int) -> UInt16 {
    UInt16(b[o]) | (UInt16(b[o + 1]) << 8)
}

private func advReadU32(_ b: [UInt8], _ o: Int) -> UInt32 {
    UInt32(b[o])
        | (UInt32(b[o + 1]) << 8)
        | (UInt32(b[o + 2]) << 16)
        | (UInt32(b[o + 3]) << 24)
}

private func advReadF64(_ b: [UInt8], _ o: Int) -> Double {
    var bits: UInt64 = 0
    for i in 0..<8 {
        bits |= UInt64(b[o + i]) << (UInt64(i) * 8)
    }
    return Double(bitPattern: bits)
}

private func advReadString(_ b: [UInt8], _ cursor: inout Int) -> String {
    guard cursor + 4 <= b.count else { return "" }
    let len = Int(advReadU32(b, cursor))
    cursor += 4
    guard cursor + len <= b.count else { return "" }
    let s = String(decoding: b[cursor..<(cursor + len)], as: UTF8.self)
    cursor += (len + 3) & ~3
    return s
}

private func parseAdvAddAnims(from commits: [[UInt8]]) -> [ParsedAdvAddAnim] {
    var adds: [ParsedAdvAddAnim] = []
    for bytes in commits {
        guard bytes.count >= Int(OP_COMMIT_HEADER_SIZE) else { continue }
        let headerSize = Int(advReadU32(bytes, Int(OP_COMMIT_HEADER_OFFSET_HEADER_SIZE)))
        let opCount = advReadU32(bytes, Int(OP_COMMIT_HEADER_OFFSET_OP_COUNT))
        var cursor = headerSize
        for _ in 0..<opCount {
            guard cursor + Int(OP_COMMIT_RECORD_HEADER_SIZE) <= bytes.count else { break }
            let opcode = Int32(advReadU16(bytes, cursor + Int(OP_COMMIT_RECORD_OFFSET_OPCODE)))
            let recLen = Int(advReadU32(bytes, cursor + Int(OP_COMMIT_RECORD_OFFSET_LENGTH)))
            var p = cursor + Int(OP_COMMIT_RECORD_HEADER_SIZE)
            if opcode == OP_CODE_ADD_ANIMATION, p + 4 <= bytes.count {
                let layerId = advReadU32(bytes, p); p += 4
                let key = advReadString(bytes, &p)
                if p + 64 <= bytes.count {
                    let fieldId = advReadU16(bytes, p); p += 2
                    p += 1 // component
                    let kind = bytes[p]; p += 1
                    p += 4 // flags
                    p += 4 // fillMode
                    p += 4 // calcMode
                    p += 8 // beginTime
                    let duration = advReadF64(bytes, p); p += 8
                    adds.append(ParsedAdvAddAnim(
                        layerId: layerId,
                        key: key,
                        fieldId: fieldId,
                        kind: kind,
                        duration: duration
                    ))
                }
            }
            cursor += recLen
        }
    }
    return adds
}

// MARK: - SwiftUIAdvancedAnimationTests

@MainActor
final class SwiftUIAdvancedAnimationTests: XCTestCase {
    override func setUp() {
        super.setUp()
        AdvAnimHostState.shared.reset()
        AdvAnimHostState.shared.hostTable = op_host_imports_t()
        AdvAnimHostState.shared.hostTable.commit = advAnimHostCommit
        AdvAnimHostState.shared.hostTable.clock_now = advAnimHostClockNow
        AdvAnimHostState.shared.hostTable.frame_clock = advAnimHostFrameClock
        withUnsafePointer(to: &AdvAnimHostState.shared.hostTable) { op_host_set_imports($0) }
        CATransaction._resetForTesting()
        CADisplayLink._resetForTesting()
        _OpenPeachAnimationTransactionStack.shared.resetForTesting()
        AdvAnimHostState.shared.commits.removeAll()
    }

    override func tearDown() {
        CADisplayLink._resetForTesting()
        _OpenPeachAnimationTransactionStack.shared.resetForTesting()
        super.tearDown()
    }

    func testNamespaceStableIdentityAndMatchedGeometryEffectHeroCAAnimations() {
        final class Model {
            var expanded = false
            var observedNamespaces: [Namespace.ID] = []
        }

        struct HeroSwapView: View {
            @Namespace private var heroNS
            let model: Model

            var body: some View {
                let _ = model.observedNamespaces.append(heroNS)
                ZStack(alignment: .topLeading) {
                    if !model.expanded {
                        Color.blue
                            .frame(width: 60, height: 60)
                            .matchedGeometryEffect(id: "card", in: heroNS)
                            .padding(.leading, 10)
                            .padding(.top, 10)
                    } else {
                        Color.blue
                            .frame(width: 180, height: 120)
                            .matchedGeometryEffect(id: "card", in: heroNS)
                            .padding(.leading, 80)
                            .padding(.top, 90)
                    }
                }
                .frame(width: 320, height: 240, alignment: .topLeading)
            }
        }

        let model = Model()
        let host = _UIHostingView(rootView: HeroSwapView(model: model))
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 240)
        host.renderNow(flush: true)
        AdvAnimHostState.shared.commits.removeAll()

        // Swap hero branch inside animated transaction
        withAnimation(.spring(response: 0.4, dampingFraction: 0.8)) {
            model.expanded = true
            host.renderNow(flush: false)
        }

        // @Namespace must retain the exact same Namespace.ID across re-renders
        XCTAssertEqual(model.observedNamespaces.count, 2)
        XCTAssertEqual(model.observedNamespaces[0], model.observedNamespaces[1])

        // Must emit real OP_CODE_ADD_ANIMATION for both position and bounds
        let adds = parseAdvAddAnims(from: AdvAnimHostState.shared.commits)
        XCTAssertTrue(
            adds.contains { $0.key == "swiftui.matchedGeometry.position" && $0.fieldId == UInt16(OP_FIELD_POSITION) && $0.kind == UInt8(OP_ANIM_SPRING) },
            "matchedGeometryEffect hero swap must emit spring position CA animation"
        )
        XCTAssertTrue(
            adds.contains { $0.key == "swiftui.matchedGeometry.bounds" && $0.fieldId == UInt16(OP_FIELD_BOUNDS) && $0.kind == UInt8(OP_ANIM_SPRING) },
            "matchedGeometryEffect hero swap must emit spring bounds CA animation"
        )
    }

    func testMatchedGeometryEffectNonSourceFollowerAndPropertiesFiltering() {
        final class Model {
            var activeTab = 0
        }

        struct TabIndicatorView: View {
            @Namespace private var tabNS
            let model: Model

            var body: some View {
                ZStack(alignment: .topLeading) {
                    HStack(spacing: 20) {
                        Color.gray
                            .frame(width: 80, height: 30)
                            .matchedGeometryEffect(id: model.activeTab == 0 ? "activeTab" : "tab0", in: tabNS, isSource: true)
                        Color.gray
                            .frame(width: 100, height: 30)
                            .matchedGeometryEffect(id: model.activeTab == 1 ? "activeTab" : "tab1", in: tabNS, isSource: true)
                    }
                    Color.orange
                        .frame(width: 20, height: 4)
                        .matchedGeometryEffect(id: "activeTab", in: tabNS, properties: .position, anchor: .bottom, isSource: false)
                }
                .frame(width: 300, height: 100, alignment: .topLeading)
            }
        }

        let model = Model()
        let host = _UIHostingView(rootView: TabIndicatorView(model: model))
        host.frame = CGRect(x: 0, y: 0, width: 300, height: 100)
        host.renderNow(flush: true)

        // Switch activeTab to 1 inside easeInOut animation
        AdvAnimHostState.shared.commits.removeAll()
        withAnimation(.easeInOut(duration: 0.25)) {
            model.activeTab = 1
            host.renderNow(flush: false)
        }

        let adds = parseAdvAddAnims(from: AdvAnimHostState.shared.commits)
        XCTAssertTrue(
            adds.contains { $0.key == "swiftui.matchedGeometry.position" && $0.fieldId == UInt16(OP_FIELD_POSITION) && abs($0.duration - 0.25) < 1e-6 },
            "Non-source matchedGeometryEffect follower must emit position animation on source switch"
        )
        // Because properties == .position only on follower, bounds animation should NOT be emitted for follower
        let boundsCount = adds.filter { $0.key == "swiftui.matchedGeometry.bounds" }.count
        // Source itself changed width 80 -> 100 so source emits 1 bounds anim, follower emits 0
        XCTAssertEqual(boundsCount, 1)
    }

    func testVectorArithmeticAnimatablePairAndStandardGeometricConformances() {
        var pair = AnimatablePair(10.0, AnimatablePair(CGFloat(20.0), Float(30.0)))
        let other = AnimatablePair(30.0, AnimatablePair(CGFloat(60.0), Float(70.0)))
        let mid = pair.interpolated(towards: other, amount: 0.5)
        XCTAssertEqual(mid.first, 20.0, accuracy: 1e-6)
        XCTAssertEqual(mid.second.first, 40.0, accuracy: 1e-6)
        XCTAssertEqual(mid.second.second, 50.0, accuracy: 1e-5)

        pair.scale(by: 2.0)
        XCTAssertEqual(pair.first, 20.0, accuracy: 1e-6)
        XCTAssertEqual(pair.magnitudeSquared, 400.0 + 1600.0 + 3600.0, accuracy: 1e-4)

        XCTAssertEqual(EmptyAnimatableData.zero.magnitudeSquared, 0.0)
        XCTAssertEqual(EmptyAnimatableData.zero + EmptyAnimatableData.zero, .zero)

        var rect = CGRect(x: 10, y: 20, width: 100, height: 200)
        let targetRect = CGRect(x: 30, y: 60, width: 200, height: 400)
        rect.animatableData = rect.animatableData.interpolated(towards: targetRect.animatableData, amount: 0.5)
        XCTAssertEqual(rect, CGRect(x: 20, y: 40, width: 150, height: 300))

        func interpolateVector<V: SwiftUI.VectorArithmetic>(_ from: V, towards to: V, amount: Double) -> V {
            from.interpolated(towards: to, amount: amount)
        }

        var angle = Angle.degrees(0)
        angle.animatableData = interpolateVector(angle.animatableData, towards: Angle.degrees(180).animatableData, amount: 0.25)
        XCTAssertEqual(angle.degrees, 45.0, accuracy: 1e-6)

        var insets = _makeEdgeInsets(top: 0, leading: 10, bottom: 20, trailing: 30)
        let targetInsets = _makeEdgeInsets(top: 10, leading: 20, bottom: 40, trailing: 50)
        insets.animatableData = insets.animatableData.interpolated(towards: targetInsets.animatableData, amount: 0.5)
        XCTAssertEqual(insets.top, 5, accuracy: 1e-6)
        XCTAssertEqual(insets.leading, 15, accuracy: 1e-6)
        XCTAssertEqual(insets.bottom, 30, accuracy: 1e-6)
        XCTAssertEqual(insets.trailing, 40, accuracy: 1e-6)
    }

    func testPhaseAnimatorContinuousAndTriggerDrivenCyclesEmitRealCAAnimations() {
        // 1. Continuous PhaseAnimator
        final class ContinuousCapture {
            var phases: [Int] = []
        }

        let contCap = ContinuousCapture()
        let contView = PhaseAnimator([0, 1, 2]) { phase in
            let _ = contCap.phases.append(phase)
            Text("Phase \(phase)")
                .frame(width: 100, height: 40)
                .opacity(phase == 0 ? 1.0 : (phase == 1 ? 0.5 : 0.2))
        } animation: { _ in
            .linear(duration: 0.2)
        }

        let contHost = _UIHostingView(rootView: contView)
        contHost.frame = CGRect(x: 0, y: 0, width: 200, height: 100)
        contHost.renderNow(flush: true)
        XCTAssertEqual(contCap.phases, [0])

        AdvAnimHostState.shared.commits.removeAll()
        // Advance past 0.2s -> transitions to phase 1
        AdvAnimHostState.shared.nowSec = 200.25
        CADisplayLink._tick()
        contHost.renderNow(flush: true)
        XCTAssertEqual(contCap.phases.last, 1)

        let contAdds = parseAdvAddAnims(from: AdvAnimHostState.shared.commits)
        XCTAssertTrue(
            contAdds.contains { $0.fieldId == UInt16(OP_FIELD_OPACITY) && abs($0.duration - 0.2) < 1e-6 },
            "Continuous PhaseAnimator transition must emit real opacity CA animation"
        )

        // Advance another 0.25s -> phase 2, then another 0.25s -> wraps back to 0
        AdvAnimHostState.shared.nowSec = 200.50
        CADisplayLink._tick()
        contHost.renderNow(flush: true)
        XCTAssertEqual(contCap.phases.last, 2)

        AdvAnimHostState.shared.nowSec = 200.75
        CADisplayLink._tick()
        contHost.renderNow(flush: true)
        XCTAssertEqual(contCap.phases.last, 0)

        // 2. Trigger-driven View.phaseAnimator modifier
        CADisplayLink._resetForTesting()
        AdvAnimHostState.shared.nowSec = 210.0

        final class TriggerModel {
            var trigger = 0
            var observed: [Bool] = []
        }

        struct TriggerPhaseView: View {
            let model: TriggerModel
            var body: some View {
                Text("Pulse")
                    .frame(width: 80, height: 30)
                    .phaseAnimator([false, true], trigger: model.trigger) { content, active in
                        let _ = model.observed.append(active)
                        content.opacity(active ? 0.3 : 1.0)
                    } animation: { _ in
                        .easeInOut(duration: 0.3)
                    }
            }
        }

        let tModel = TriggerModel()
        let tHost = _UIHostingView(rootView: TriggerPhaseView(model: tModel))
        tHost.frame = CGRect(x: 0, y: 0, width: 200, height: 100)
        tHost.renderNow(flush: true)
        XCTAssertEqual(tModel.observed, [false])

        // Tick without changing trigger -> remains idle at false
        AdvAnimHostState.shared.nowSec = 211.0
        CADisplayLink._tick()
        tHost.renderNow(flush: true)
        XCTAssertEqual(tModel.observed.last, false)

        // Increment trigger -> immediately transitions to `true` and emits CA animation
        AdvAnimHostState.shared.commits.removeAll()
        tModel.trigger += 1
        tHost.renderNow(flush: true)
        XCTAssertEqual(tModel.observed.last, true)
        let trigAdds = parseAdvAddAnims(from: AdvAnimHostState.shared.commits)
        XCTAssertTrue(
            trigAdds.contains { $0.fieldId == UInt16(OP_FIELD_OPACITY) },
            "Triggered phaseAnimator must emit CA animation on trigger change"
        )

        // After 0.35s, completes cycle back to `false` and stops
        AdvAnimHostState.shared.nowSec = 211.35
        CADisplayLink._tick()
        tHost.renderNow(flush: true)
        XCTAssertEqual(tModel.observed.last, false)
    }

    func testKeyframeTimelineMathForLinearCubicSpringAndMoveKeyframes() {
        struct AnimState {
            var x: Double = 0.0
            var scale: Double = 1.0
            var y: Double = 0.0
            var jump: Double = 0.0
        }

        let timeline = KeyframeTimeline(initialValue: AnimState()) {
            KeyframeTrack(\.x) {
                LinearKeyframe(100.0, duration: 1.0)
                LinearKeyframe(200.0, duration: 1.0)
            }
            KeyframeTrack(\.scale) {
                CubicKeyframe(2.0, duration: 1.0)
            }
            KeyframeTrack(\.y) {
                SpringKeyframe(100.0, duration: 1.0, spring: Spring(duration: 0.4, bounce: 0.35))
            }
            KeyframeTrack(\.jump) {
                LinearKeyframe(10.0, duration: 0.5)
                MoveKeyframe(50.0)
                LinearKeyframe(70.0, duration: 0.5)
            }
        }

        XCTAssertEqual(timeline.duration, 2.0, accuracy: 1e-6)

        // t = 0
        let v0 = timeline.value(time: 0.0)
        XCTAssertEqual(v0.x, 0.0, accuracy: 1e-6)
        XCTAssertEqual(v0.scale, 1.0, accuracy: 1e-6)
        XCTAssertEqual(v0.y, 0.0, accuracy: 1e-6)
        XCTAssertEqual(v0.jump, 0.0, accuracy: 1e-6)

        // LinearKeyframe exact midpoint at t = 0.5
        let v05 = timeline.value(time: 0.5)
        XCTAssertEqual(v05.x, 50.0, accuracy: 1e-6)
        // CubicKeyframe smoothstep at u = 0.5 -> 3(0.25) - 2(0.125) = 0.5 -> scale = 1.5
        XCTAssertEqual(v05.scale, 1.5, accuracy: 1e-6)
        // CubicKeyframe at u = 0.25 -> 3(0.0625) - 2(0.015625) = 0.15625 (non-linear!)
        let v025 = timeline.value(time: 0.25)
        XCTAssertEqual(v025.scale, 1.15625, accuracy: 1e-5)

        // MoveKeyframe instantaneous jump at t = 0.5 -> 50.0, and t = 0.75 -> 60.0
        XCTAssertEqual(v05.jump, 50.0, accuracy: 1e-6)
        XCTAssertEqual(timeline.value(time: 0.75).jump, 60.0, accuracy: 1e-6)

        // Underdamped SpringKeyframe overshoots target 100.0 during response window and settles near 100.0
        let springSamples = stride(from: 0.05, through: 0.95, by: 0.05).map { timeline.value(time: $0).y }
        XCTAssertTrue(springSamples.contains { $0 > 100.5 }, "Bouncy SpringKeyframe must exhibit analytical overshoot")
        XCTAssertEqual(timeline.value(time: 1.0).y, 100.0, accuracy: 2.0)

        // Progress helper
        let vEnd = timeline.value(progress: 1.0)
        XCTAssertEqual(vEnd.x, 200.0, accuracy: 1e-6)
    }

    func testKeyframeAnimatorDrivesViewUpdatesViaCADisplayLinkRepeatingAndTriggered() {
        struct Values {
            var opacity: Double = 0.2
            var offsetX: Double = 0.0
        }

        final class Capture {
            var sampledValues: [Values] = []
        }

        let cap = Capture()
        let view = KeyframeAnimator(initialValue: Values(), repeating: true) { values in
            let _ = cap.sampledValues.append(values)
            Text("KF")
                .frame(width: 80, height: 30)
                .opacity(values.opacity)
                .offset(x: values.offsetX, y: 0)
        } keyframes: { _ in
            KeyframeTrack(\.opacity) {
                LinearKeyframe(1.0, duration: 0.4)
            }
            KeyframeTrack(\.offsetX) {
                LinearKeyframe(80.0, duration: 0.4)
            }
        }

        let host = _UIHostingView(rootView: view)
        host.frame = CGRect(x: 0, y: 0, width: 200, height: 100)
        host.renderNow(flush: true)

        XCTAssertEqual(cap.sampledValues.count, 1)
        XCTAssertEqual(cap.sampledValues[0].opacity, 0.2, accuracy: 1e-5)
        XCTAssertEqual(cap.sampledValues[0].offsetX, 0.0, accuracy: 1e-5)

        // Advance to t = 0.2s (50% of 0.4s)
        AdvAnimHostState.shared.nowSec = 200.2
        CADisplayLink._tick()
        host.renderNow(flush: true)
        XCTAssertEqual(cap.sampledValues.last?.opacity ?? -1, 0.6, accuracy: 1e-4)
        XCTAssertEqual(cap.sampledValues.last?.offsetX ?? -1, 40.0, accuracy: 1e-4)

        // Advance to t = 0.5s -> repeating wraps to 0.1s (25% of 0.4s)
        AdvAnimHostState.shared.nowSec = 200.5
        CADisplayLink._tick()
        host.renderNow(flush: true)
        XCTAssertEqual(cap.sampledValues.last?.opacity ?? -1, 0.4, accuracy: 1e-4)
        XCTAssertEqual(cap.sampledValues.last?.offsetX ?? -1, 20.0, accuracy: 1e-4)

        // Trigger-driven View.keyframeAnimator modifier
        CADisplayLink._resetForTesting()
        AdvAnimHostState.shared.nowSec = 220.0

        final class TrigModel {
            var trigger = 0
            var sampledX: [Double] = []
        }

        struct TrigKFView: View {
            let model: TrigModel
            var body: some View {
                Text("Bounce")
                    .frame(width: 60, height: 30)
                    .keyframeAnimator(initialValue: 0.0, trigger: model.trigger) { content, x in
                        let _ = model.sampledX.append(x)
                        content.offset(x: x, y: 0)
                    } keyframes: { _ in
                        KeyframeTrack {
                            LinearKeyframe(100.0, duration: 0.5)
                        }
                    }
            }
        }

        let tm = TrigModel()
        let tHost = _UIHostingView(rootView: TrigKFView(model: tm))
        tHost.frame = CGRect(x: 0, y: 0, width: 200, height: 100)
        tHost.renderNow(flush: true)
        XCTAssertEqual(tm.sampledX, [0.0])

        // Trigger change starts playback
        tm.trigger = 1
        tHost.renderNow(flush: true)

        AdvAnimHostState.shared.nowSec = 220.25
        CADisplayLink._tick()
        tHost.renderNow(flush: true)
        XCTAssertEqual(tm.sampledX.last ?? -1, 50.0, accuracy: 1e-4)

        // Advance past duration -> clamps at 100.0 and stops
        AdvAnimHostState.shared.nowSec = 220.8
        CADisplayLink._tick()
        tHost.renderNow(flush: true)
        XCTAssertEqual(tm.sampledX.last ?? -1, 100.0, accuracy: 1e-4)
    }

    func testLinearKeyframeRespectsUnitCurveTimingCurve() {
        let easeInTimeline = KeyframeTimeline(initialValue: 0.0) {
            KeyframeTrack {
                LinearKeyframe(100.0, duration: 1.0, timingCurve: .easeIn)
            }
        }
        let easeOutTimeline = KeyframeTimeline(initialValue: 0.0) {
            KeyframeTrack {
                LinearKeyframe(100.0, duration: 1.0, timingCurve: .easeOut)
            }
        }
        // At t = 0.5, easeIn should be < 50 and easeOut should be > 50
        XCTAssertLessThan(easeInTimeline.value(time: 0.5), 40.0)
        XCTAssertGreaterThan(easeOutTimeline.value(time: 0.5), 60.0)
        XCTAssertEqual(easeInTimeline.value(time: 0.0), 0.0, accuracy: 1e-6)
        XCTAssertEqual(easeInTimeline.value(time: 1.0), 100.0, accuracy: 1e-6)
    }
}
