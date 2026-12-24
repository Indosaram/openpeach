import CoreGraphics
import Foundation
internal import OpenPeachCommit

// MARK: - CAAction

/// Core Animation action protocol (implemented by `CAAnimation` and `NSNull`).
public protocol CAAction {
    func run(forKey event: String, object anObject: Any, arguments dict: [AnyHashable: Any]?)
}

extension NSNull: CAAction {
    public func run(forKey event: String, object anObject: Any, arguments dict: [AnyHashable: Any]?) {
        // Explicit suppression of implicit animation.
        _ = event
        _ = anObject
        _ = dict
    }
}

extension CAAnimation: CAAction {
    public func run(forKey event: String, object anObject: Any, arguments dict: [AnyHashable: Any]?) {
        _ = dict
        guard let layer = anObject as? CALayer else { return }
        layer.add(self, forKey: event)
    }
}

// MARK: - Active Animation Metadata

struct OPActiveAnimationRecord {
    let key: String
    let animation: CAAnimation
    var resolvedBeginTime: CFTimeInterval
    let defaultDuration: CFTimeInterval
    let defaultTimingFunction: CAMediaTimingFunction?
    var isCommitted: Bool
}

// MARK: - Compositor-Matching Animation Evaluator & Host Presentation Reader

enum OPAnimationEvaluator {
    struct ActiveState {
        let fraction: Double
        let iterationTime: Double
        let iteration: Int
    }

    static let identity3D: [Double] = [
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
    ]

    // MARK: Timing Curves (Mirrors packages/core/src/scene-commit.ts)

    static func animationState(
        animation: CAAnimation,
        beginTime: Double,
        duration: Double,
        time: Double
    ) -> ActiveState? {
        let local = (time - beginTime) * Double(animation.speed) + animation.timeOffset
        let iterDuration = duration * (animation.autoreverses ? 2.0 : 1.0)
        let activeDuration: Double
        if animation.repeatDuration > 0 {
            activeDuration = animation.repeatDuration
        } else {
            let repeats = animation.repeatCount > 0 ? Double(animation.repeatCount) : 1.0
            activeDuration = iterDuration * repeats
        }

        let fillsBackwards = animation.fillMode == .backwards || animation.fillMode == .both
        let fillsForwards = animation.fillMode == .forwards || animation.fillMode == .both

        let t: Double
        if local < 0 {
            guard fillsBackwards else { return nil }
            t = 0
        } else if local >= activeDuration {
            if animation.isRemovedOnCompletion || !fillsForwards {
                return nil
            }
            t = activeDuration
        } else {
            t = local
        }

        guard duration > 0 else {
            return ActiveState(fraction: 1, iterationTime: 0, iteration: 0)
        }

        var iteration = Int(floor(t / iterDuration))
        var within = t - Double(iteration) * iterDuration
        if t >= activeDuration && t > 0 && within == 0 {
            iteration -= 1
            within = iterDuration
        }
        if animation.autoreverses && within > duration {
            within = iterDuration - within
        }
        return ActiveState(fraction: within / duration, iterationTime: within, iteration: iteration)
    }

    /// WebKit UnitBezier solver matching `cubicBezierEase` in `packages/core/src/scene-commit.ts`.
    static func cubicBezierEase(_ x: Double, _ quad: (Double, Double, Double, Double)) -> Double {
        if x <= 0 { return 0 }
        if x >= 1 { return 1 }
        let (x1, y1, x2, y2) = quad
        if x1 == y1 && x2 == y2 { return x }

        let cx = 3.0 * x1
        let bx = 3.0 * (x2 - x1) - cx
        let ax = 1.0 - cx - bx
        let cy = 3.0 * y1
        let by = 3.0 * (y2 - y1) - cy
        let ay = 1.0 - cy - by

        @inline(__always)
        func sampleX(_ t: Double) -> Double { ((ax * t + bx) * t + cx) * t }
        @inline(__always)
        func sampleY(_ t: Double) -> Double { ((ay * t + by) * t + cy) * t }
        @inline(__always)
        func slopeX(_ t: Double) -> Double { (3.0 * ax * t + 2.0 * bx) * t + cx }

        let epsilon = 1e-7
        var t = x
        for _ in 0..<8 {
            let error = sampleX(t) - x
            if abs(error) < epsilon { return sampleY(t) }
            let slope = slopeX(t)
            if abs(slope) < 1e-6 { break }
            t -= error / slope
        }

        var lo = 0.0
        var hi = 1.0
        t = x
        while lo < hi {
            let value = sampleX(t)
            if abs(value - x) < epsilon { break }
            if x > value {
                lo = t
            } else {
                hi = t
            }
            t = (lo + hi) * 0.5
            if hi - lo < epsilon { break }
        }
        return sampleY(t)
    }

    /// WebKit SpringSolver closed-form damped harmonic oscillator matching `springProgress` in `scene-commit.ts`.
    static func springProgress(
        t: Double,
        mass: Double,
        stiffness: Double,
        damping: Double,
        initialVelocity: Double
    ) -> Double {
        let m = max(mass, 1e-6)
        let k = max(stiffness, 1e-6)
        let d = max(damping, 0)
        let w0 = (k / m).squareRoot()
        let zeta = d / (2.0 * (k * m).squareRoot())
        if zeta < 1.0 {
            let wd = w0 * (1.0 - zeta * zeta).squareRoot()
            let b = (zeta * w0 - initialVelocity) / wd
            return 1.0 - exp(-t * zeta * w0) * (cos(wd * t) + b * sin(wd * t))
        }
        let b = w0 - initialVelocity
        return 1.0 - (1.0 + b * t) * exp(-t * w0)
    }

    // MARK: Value Conversion Helpers

    static func vector(from commitValue: OPCommitValue) -> [Double] {
        switch commitValue {
        case let .u32(v):
            return [Double(v)]
        case let .f64(v):
            return [v]
        case let .vec2(x, y):
            return [x, y]
        case let .rect(x, y, w, h):
            return [x, y, w, h]
        case let .color(r, g, b, a):
            return [r, g, b, a]
        case let .transform3D(m):
            return m.count == 16 ? m : identity3D
        case .bytes:
            return []
        }
    }

    static func componentIndex(field: UInt16, component: UInt8) -> Int? {
        switch Int32(field) {
        case OP_FIELD_POSITION, OP_FIELD_ANCHOR_POINT, OP_FIELD_SHADOW_OFFSET:
            if component == UInt8(OP_COMPONENT_X) || component == UInt8(OP_COMPONENT_WIDTH) { return 0 }
            if component == UInt8(OP_COMPONENT_Y) || component == UInt8(OP_COMPONENT_HEIGHT) { return 1 }
            return nil
        case OP_FIELD_BOUNDS, OP_FIELD_CONTENTS_RECT:
            if component <= UInt8(OP_COMPONENT_HEIGHT) { return Int(component) }
            return nil
        default:
            return nil
        }
    }

    // MARK: Evaluation Entry Point

    static func apply(
        record: OPActiveAnimationRecord,
        at time: CFTimeInterval,
        modelVector: [Double],
        currentVector: [Double]
    ) -> [Double]? {
        guard let propAnim = record.animation as? CAPropertyAnimation,
              let keyPath = propAnim.keyPath,
              let target = OPAnimationEncoder.resolve(keyPath: keyPath)
        else {
            return nil
        }

        let resolvedDuration: Double
        if propAnim.duration > 0 {
            resolvedDuration = propAnim.duration
        } else if let spring = propAnim as? CASpringAnimation {
            resolvedDuration = spring.settlingDuration
        } else {
            resolvedDuration = record.defaultDuration
        }

        let beginTime = propAnim.beginTime == 0 ? record.resolvedBeginTime : propAnim.beginTime
        guard let state = animationState(
            animation: propAnim,
            beginTime: beginTime,
            duration: resolvedDuration,
            time: time
        ) else {
            return nil
        }

        let timingQuad = (propAnim.timingFunction ?? record.defaultTimingFunction)?.openPeachQuad ?? (0, 0, 1, 1)
        let isTransform = Int32(target.field) == OP_FIELD_TRANSFORM || Int32(target.field) == OP_FIELD_SUBLAYER_TRANSFORM

        var out = currentVector
        if target.component != UInt8(OP_COMPONENT_ALL) {
            let idx = componentIndex(field: target.field, component: target.component)
            let modelScalar: Double
            if let idx, idx < modelVector.count {
                modelScalar = modelVector[idx]
            } else if isTransform {
                modelScalar = transformFunctionValue(model: modelVector, component: target.component)
            } else {
                return nil
            }
            let evaluated = evaluateVector(
                animation: propAnim,
                state: state,
                timingQuad: timingQuad,
                valueType: target.valueType,
                modelValue: [modelScalar],
                isTransform: false
            )
            guard let scalar = evaluated.first else { return nil }
            if let idx, idx < out.count {
                out[idx] = propAnim.isAdditive ? (out[idx] + scalar) : scalar
                return out
            }
            if isTransform && out.count == 16 {
                let matrix = transformFunctionMatrix(component: target.component, value: scalar)
                return propAnim.isAdditive ? concat3D(matrix, out) : matrix
            }
            return nil
        }

        let value = evaluateVector(
            animation: propAnim,
            state: state,
            timingQuad: timingQuad,
            valueType: target.valueType,
            modelValue: modelVector,
            isTransform: isTransform
        )
        guard value.count == out.count else { return nil }
        if !propAnim.isAdditive {
            return value
        }
        if isTransform {
            return concat3D(value, out)
        }
        for i in 0..<out.count {
            out[i] += value[i]
        }
        return out
    }

    private static func evaluateVector(
        animation: CAPropertyAnimation,
        state: ActiveState,
        timingQuad: (Double, Double, Double, Double),
        valueType: UInt8,
        modelValue: [Double],
        isTransform: Bool
    ) -> [Double] {
        let useTransformInterp = isTransform && modelValue.count == 16
        let interpolate: ([Double], [Double], Double) -> [Double] = { from, to, t in
            useTransformInterp ? interpolateTransform(from, to, t) : lerpVector(from, to, t)
        }

        if let keyframe = animation as? CAKeyframeAnimation {
            let values: [[Double]] = (keyframe.values ?? []).compactMap { raw in
                guard let converted = OPAnimationEncoder.convertValue(raw, expectedType: valueType) else { return nil }
                return vector(from: converted)
            }
            let result = evaluateKeyframe(
                keyframe: keyframe,
                state: state,
                timingQuad: timingQuad,
                values: values,
                interpolate: interpolate
            )
            if keyframe.isCumulative, let first = values.first, let last = values.last, values.count > 1 {
                return accumulate(result, from: first, to: last, iteration: state.iteration, isTransform: isTransform)
            }
            return result.isEmpty ? modelValue : result
        }

        if let basic = animation as? CABasicAnimation {
            let fromVal = OPAnimationEncoder.convertValue(basic.fromValue, expectedType: valueType).map(vector(from:))
            let toVal = OPAnimationEncoder.convertValue(basic.toValue, expectedType: valueType).map(vector(from:))
            let byVal = OPAnimationEncoder.convertValue(basic.byValue, expectedType: valueType).map(vector(from:))
            let (from, to) = resolveEndpoints(from: fromVal, to: toVal, by: byVal, model: modelValue)

            let progress: Double
            if let spring = basic as? CASpringAnimation {
                progress = springProgress(
                    t: state.iterationTime,
                    mass: Double(spring.mass),
                    stiffness: Double(spring.stiffness),
                    damping: Double(spring.damping),
                    initialVelocity: Double(spring.initialVelocity)
                )
            } else {
                progress = cubicBezierEase(state.fraction, timingQuad)
            }

            let result = interpolate(from, to, progress)
            if basic.isCumulative {
                return accumulate(result, from: from, to: to, iteration: state.iteration, isTransform: isTransform)
            }
            return result
        }

        return modelValue
    }

    private static func resolveEndpoints(
        from: [Double]?,
        to: [Double]?,
        by: [Double]?,
        model: [Double]
    ) -> ([Double], [Double]) {
        @inline(__always)
        func add(_ a: [Double], _ b: [Double]) -> [Double] {
            zip(a, b).map(+)
        }
        @inline(__always)
        func sub(_ a: [Double], _ b: [Double]) -> [Double] {
            zip(a, b).map(-)
        }

        if let from, let to { return (from, to) }
        if let from, let by { return (from, add(from, by)) }
        if let by, let to { return (sub(to, by), to) }
        if let from { return (from, model) }
        if let to { return (model, to) }
        if let by { return (model, add(model, by)) }
        return (model, model)
    }

    private static func evaluateKeyframe(
        keyframe: CAKeyframeAnimation,
        state: ActiveState,
        timingQuad: (Double, Double, Double, Double),
        values: [[Double]],
        interpolate: ([Double], [Double], Double) -> [Double]
    ) -> [Double] {
        let n = values.count
        if n == 0 { return [] }
        if n == 1 { return values[0] }

        let progress = cubicBezierEase(state.fraction, timingQuad)
        let mode = keyframe.calculationMode

        var times = keyframe.keyTimes
        if mode == .paced || mode == .cubicPaced {
            var lengths: [Double] = [0]
            for i in 1..<n {
                lengths.append(lengths[i - 1] + distance(values[i - 1], values[i]))
            }
            let total = lengths[n - 1]
            times = total > 0 ? lengths.map { $0 / total } : nil
        }

        if mode == .discrete {
            let steps = times ?? (0..<n).map { Double($0) / Double(n) }
            var index = 0
            for i in 0..<min(n, steps.count) {
                if progress >= steps[i] { index = i }
            }
            return values[index]
        }

        let keyTimes = times ?? (0..<n).map { Double($0) / Double(n - 1) }
        var segment = 0
        while segment < n - 2 && segment + 1 < keyTimes.count && progress > keyTimes[segment + 1] {
            segment += 1
        }
        let start = segment < keyTimes.count ? keyTimes[segment] : 0
        let end = (segment + 1) < keyTimes.count ? keyTimes[segment + 1] : 1
        var local = end > start ? (progress - start) / (end - start) : 1
        local = min(1.0, max(0.0, local))

        if let segTimings = keyframe.timingFunctions, segment < segTimings.count {
            local = cubicBezierEase(local, segTimings[segment].openPeachQuad)
        }

        if mode == .cubic || mode == .cubicPaced {
            let p0 = values[max(0, segment - 1)]
            let p1 = values[segment]
            let p2 = values[segment + 1]
            let p3 = values[min(n - 1, segment + 2)]
            let t = local
            let t2 = t * t
            let t3 = t2 * t
            return (0..<p1.count).map { i in
                let m1 = (p2[i] - p0[i]) * 0.5
                let m2 = (p3[i] - p1[i]) * 0.5
                return (2 * t3 - 3 * t2 + 1) * p1[i]
                    + (t3 - 2 * t2 + t) * m1
                    + (-2 * t3 + 3 * t2) * p2[i]
                    + (t3 - t2) * m2
            }
        }

        return interpolate(values[segment], values[segment + 1], local)
    }

    private static func accumulate(
        _ value: [Double],
        from: [Double],
        to: [Double],
        iteration: Int,
        isTransform: Bool
    ) -> [Double] {
        guard iteration > 0 else { return value }
        if isTransform && value.count == 16 && from.count == 16 && to.count == 16 {
            var step = value
            let delta = concat3D(to, invert2DOrIdentity(from))
            for _ in 0..<iteration {
                step = concat3D(step, delta)
            }
            return step
        }
        return (0..<value.count).map { i in
            value[i] + Double(iteration) * (to[i] - from[i])
        }
    }

    private static func distance(_ a: [Double], _ b: [Double]) -> Double {
        var sum = 0.0
        for (x, y) in zip(a, b) {
            let d = y - x
            sum += d * d
        }
        return sum.squareRoot()
    }

    private static func lerpVector(_ from: [Double], _ to: [Double], _ t: Double) -> [Double] {
        zip(from, to).map { a, b in a + (b - a) * t }
    }

    // MARK: 3D Transform Helpers (Mirrors scene-commit.ts)

    private struct AffineDecomposition {
        let scaleX: Double
        let scaleY: Double
        let rotate: Double
        let translateX: Double
        let translateY: Double
    }

    private static func decomposeAffine(_ m: [Double]) -> AffineDecomposition? {
        guard m.count == 16 else { return nil }
        // Must be pure 2D affine with no perspective or Z components.
        if abs(m[2]) > 1e-6 || abs(m[3]) > 1e-6 || abs(m[6]) > 1e-6 || abs(m[7]) > 1e-6
            || abs(m[8]) > 1e-6 || abs(m[9]) > 1e-6 || abs(m[10] - 1) > 1e-6 || abs(m[11]) > 1e-6
            || abs(m[14]) > 1e-6 || abs(m[15] - 1) > 1e-6
        {
            return nil
        }
        let a = m[0], b = m[1], c = m[4], d = m[5]
        // Reject skew (dot product of columns non-zero).
        if abs(a * c + b * d) > 1e-5 { return nil }
        let sx = hypot(a, b)
        let sy = hypot(c, d)
        let det = a * d - b * c
        let signedSy = det < 0 ? -sy : sy
        let rotate = atan2(b, a)
        return AffineDecomposition(
            scaleX: sx,
            scaleY: signedSy,
            rotate: rotate,
            translateX: m[12],
            translateY: m[13]
        )
    }

    private static func interpolateTransform(_ from: [Double], _ to: [Double], _ t: Double) -> [Double] {
        guard let a = decomposeAffine(from), let b = decomposeAffine(to) else {
            return lerpVector(from, to, t)
        }
        var delta = b.rotate - a.rotate
        if delta > .pi { delta -= 2.0 * .pi }
        if delta < -.pi { delta += 2.0 * .pi }
        let rotate = a.rotate + delta * t
        let sx = a.scaleX + (b.scaleX - a.scaleX) * t
        let sy = a.scaleY + (b.scaleY - a.scaleY) * t
        let tx = a.translateX + (b.translateX - a.translateX) * t
        let ty = a.translateY + (b.translateY - a.translateY) * t
        let c = cos(rotate)
        let s = sin(rotate)
        return [
            sx * c, sx * s, 0, 0,
            -sy * s, sy * c, 0, 0,
            0, 0, 1, 0,
            tx, ty, 0, 1,
        ]
    }

    static func concat3D(_ a: [Double], _ b: [Double]) -> [Double] {
        var out = [Double](repeating: 0, count: 16)
        for r in 0..<4 {
            for c in 0..<4 {
                var sum = 0.0
                for k in 0..<4 {
                    sum += a[r * 4 + k] * b[k * 4 + c]
                }
                out[r * 4 + c] = sum
            }
        }
        return out
    }

    private static func invert2DOrIdentity(_ m: [Double]) -> [Double] {
        guard decomposeAffine(m) != nil else { return identity3D }
        let det = m[0] * m[5] - m[1] * m[4]
        guard abs(det) > 1e-12 else { return identity3D }
        let a = m[5] / det
        let b = -m[1] / det
        let c = -m[4] / det
        let d = m[0] / det
        return [
            a, b, 0, 0,
            c, d, 0, 0,
            0, 0, 1, 0,
            -(m[12] * a + m[13] * c), -(m[12] * b + m[13] * d), 0, 1,
        ]
    }

    static func transformFunctionMatrix(component: UInt8, value: Double) -> [Double] {
        var m = identity3D
        let c = cos(value)
        let s = sin(value)
        switch Int32(component) {
        case OP_COMPONENT_ROTATION_X:
            m[5] = c; m[6] = s; m[9] = -s; m[10] = c
        case OP_COMPONENT_ROTATION_Y:
            m[0] = c; m[2] = -s; m[8] = s; m[10] = c
        case OP_COMPONENT_ROTATION_Z:
            m[0] = c; m[1] = s; m[4] = -s; m[5] = c
        case OP_COMPONENT_SCALE:
            m[0] = value; m[5] = value; m[10] = value
        case OP_COMPONENT_SCALE_X:
            m[0] = value
        case OP_COMPONENT_SCALE_Y:
            m[5] = value
        case OP_COMPONENT_SCALE_Z:
            m[10] = value
        case OP_COMPONENT_TRANSLATION_X:
            m[12] = value
        case OP_COMPONENT_TRANSLATION_Y:
            m[13] = value
        case OP_COMPONENT_TRANSLATION_Z:
            m[14] = value
        default:
            break
        }
        return m
    }

    static func transformFunctionValue(model: [Double], component: UInt8) -> Double {
        guard model.count == 16 else { return 0 }
        switch Int32(component) {
        case OP_COMPONENT_ROTATION_Z:
            return atan2(model[1], model[0])
        case OP_COMPONENT_SCALE, OP_COMPONENT_SCALE_X:
            return (model[0] * model[0] + model[1] * model[1] + model[2] * model[2]).squareRoot()
        case OP_COMPONENT_SCALE_Y:
            return (model[4] * model[4] + model[5] * model[5] + model[6] * model[6]).squareRoot()
        case OP_COMPONENT_SCALE_Z:
            return (model[8] * model[8] + model[9] * model[9] + model[10] * model[10]).squareRoot()
        case OP_COMPONENT_TRANSLATION_X:
            return model[12]
        case OP_COMPONENT_TRANSLATION_Y:
            return model[13]
        case OP_COMPONENT_TRANSLATION_Z:
            return model[14]
        default:
            return 0
        }
    }

    // MARK: Host op_presentation_value Decoding

    static func readHostPresentation(layerId: UInt32, fieldId: UInt16, valueType: Int32) -> [Double]? {
        let byteSize: Int
        switch valueType {
        case OP_VT_U32: byteSize = Int(OP_VT_U32_SIZE)
        case OP_VT_F64: byteSize = Int(OP_VT_F64_SIZE)
        case OP_VT_VEC2: byteSize = Int(OP_VT_VEC2_SIZE)
        case OP_VT_RECT: byteSize = Int(OP_VT_RECT_SIZE)
        case OP_VT_COLOR: byteSize = Int(OP_VT_COLOR_SIZE)
        case OP_VT_TRANSFORM3D: byteSize = Int(OP_VT_TRANSFORM3D_SIZE)
        default: return nil
        }

        var buffer = [UInt8](repeating: 0, count: byteSize)
        let written = buffer.withUnsafeMutableBufferPointer { ptr -> Int32 in
            op_presentation_value(layerId, UInt32(fieldId), ptr.baseAddress, UInt32(ptr.count))
        }
        guard written == Int32(byteSize) else { return nil }

        if valueType == OP_VT_U32 {
            let v = UInt32(buffer[0])
                | (UInt32(buffer[1]) << 8)
                | (UInt32(buffer[2]) << 16)
                | (UInt32(buffer[3]) << 24)
            return [Double(v)]
        }

        let count = byteSize / 8
        var result: [Double] = []
        result.reserveCapacity(count)
        for i in 0..<count {
            let offset = i * 8
            let lo = UInt64(buffer[offset])
                | (UInt64(buffer[offset + 1]) << 8)
                | (UInt64(buffer[offset + 2]) << 16)
                | (UInt64(buffer[offset + 3]) << 24)
            let hi = UInt64(buffer[offset + 4])
                | (UInt64(buffer[offset + 5]) << 8)
                | (UInt64(buffer[offset + 6]) << 16)
                | (UInt64(buffer[offset + 7]) << 24)
            result.append(Double(bitPattern: lo | (hi << 32)))
        }
        return result
    }
}
