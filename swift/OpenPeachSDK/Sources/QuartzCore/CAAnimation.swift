import CoreGraphics
import Foundation
internal import OpenPeachCommit

// MARK: - Timing Enums & Functions

public struct CAMediaTimingFillMode: RawRepresentable, Equatable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }

    public static let removed = CAMediaTimingFillMode(rawValue: "removed")
    public static let forwards = CAMediaTimingFillMode(rawValue: "forwards")
    public static let backwards = CAMediaTimingFillMode(rawValue: "backwards")
    public static let both = CAMediaTimingFillMode(rawValue: "both")

    var openPeachRawValue: UInt32 {
        switch self {
        case .forwards: return UInt32(OP_FILL_MODE_FORWARDS)
        case .backwards: return UInt32(OP_FILL_MODE_BACKWARDS)
        case .both: return UInt32(OP_FILL_MODE_BOTH)
        default: return UInt32(OP_FILL_MODE_REMOVED)
        }
    }
}

public struct CAMediaTimingFunctionName: RawRepresentable, Equatable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }

    public static let linear = CAMediaTimingFunctionName(rawValue: "linear")
    public static let easeIn = CAMediaTimingFunctionName(rawValue: "easeIn")
    public static let easeOut = CAMediaTimingFunctionName(rawValue: "easeOut")
    public static let easeInEaseOut = CAMediaTimingFunctionName(rawValue: "easeInEaseOut")
    public static let `default` = CAMediaTimingFunctionName(rawValue: "default")
}

/// Cubic Bezier timing curve with endpoints (0, 0) and (1, 1) and control points (c1x, c1y), (c2x, c2y).
/// Control points are stored as `Double` so standard named curves match `op_commit.h` IEEE-754 binary64
/// fixtures without Float32 rounding drift.
public final class CAMediaTimingFunction: Equatable, Hashable, Sendable {
    public let controlPoint1: (Double, Double)
    public let controlPoint2: (Double, Double)

    public init(controlPoints c1x: Float, _ c1y: Float, _ c2x: Float, _ c2y: Float) {
        self.controlPoint1 = (Double(c1x), Double(c1y))
        self.controlPoint2 = (Double(c2x), Double(c2y))
    }

    public init(controlPoints c1x: Double, _ c1y: Double, _ c2x: Double, _ c2y: Double) {
        self.controlPoint1 = (c1x, c1y)
        self.controlPoint2 = (c2x, c2y)
    }

    public convenience init(name: CAMediaTimingFunctionName) {
        switch name {
        case .linear:
            self.init(controlPoints: 0.0, 0.0, 1.0, 1.0)
        case .easeIn:
            self.init(controlPoints: 0.42, 0.0, 1.0, 1.0)
        case .easeOut:
            self.init(controlPoints: 0.0, 0.0, 0.58, 1.0)
        case .easeInEaseOut:
            self.init(controlPoints: 0.42, 0.0, 0.58, 1.0)
        default:
            self.init(controlPoints: 0.25, 0.1, 0.25, 1.0)
        }
    }

    public var openPeachQuad: (Double, Double, Double, Double) {
        (controlPoint1.0, controlPoint1.1, controlPoint2.0, controlPoint2.1)
    }

    public func getControlPoint(at idx: Int, values ptr: UnsafeMutablePointer<Float>) {
        switch idx {
        case 0:
            ptr[0] = 0; ptr[1] = 0
        case 1:
            ptr[0] = Float(controlPoint1.0); ptr[1] = Float(controlPoint1.1)
        case 2:
            ptr[0] = Float(controlPoint2.0); ptr[1] = Float(controlPoint2.1)
        case 3:
            ptr[0] = 1; ptr[1] = 1
        default:
            break
        }
    }

    public static func == (lhs: CAMediaTimingFunction, rhs: CAMediaTimingFunction) -> Bool {
        lhs.controlPoint1.0 == rhs.controlPoint1.0
            && lhs.controlPoint1.1 == rhs.controlPoint1.1
            && lhs.controlPoint2.0 == rhs.controlPoint2.0
            && lhs.controlPoint2.1 == rhs.controlPoint2.1
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(controlPoint1.0)
        hasher.combine(controlPoint1.1)
        hasher.combine(controlPoint2.0)
        hasher.combine(controlPoint2.1)
    }
}

public struct CAAnimationCalculationMode: RawRepresentable, Equatable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }

    public static let linear = CAAnimationCalculationMode(rawValue: "linear")
    public static let discrete = CAAnimationCalculationMode(rawValue: "discrete")
    public static let paced = CAAnimationCalculationMode(rawValue: "paced")
    public static let cubic = CAAnimationCalculationMode(rawValue: "cubic")
    public static let cubicPaced = CAAnimationCalculationMode(rawValue: "cubicPaced")

    var openPeachRawValue: UInt32 {
        switch self {
        case .discrete: return UInt32(OP_CALCULATION_DISCRETE)
        case .paced: return UInt32(OP_CALCULATION_PACED)
        case .cubic: return UInt32(OP_CALCULATION_CUBIC)
        case .cubicPaced: return UInt32(OP_CALCULATION_CUBIC_PACED)
        default: return UInt32(OP_CALCULATION_LINEAR)
        }
    }
}

// MARK: - CAMediaTiming & CAAnimation Hierarchy

public protocol CAMediaTiming: AnyObject {
    var beginTime: CFTimeInterval { get set }
    var duration: CFTimeInterval { get set }
    var speed: Float { get set }
    var timeOffset: CFTimeInterval { get set }
    var repeatCount: Float { get set }
    var repeatDuration: CFTimeInterval { get set }
    var autoreverses: Bool { get set }
    var fillMode: CAMediaTimingFillMode { get set }
}

open class CAAnimation: CAMediaTiming {
    public var beginTime: CFTimeInterval = 0
    public var duration: CFTimeInterval = 0
    public var speed: Float = 1
    public var timeOffset: CFTimeInterval = 0
    public var repeatCount: Float = 0
    public var repeatDuration: CFTimeInterval = 0
    public var autoreverses: Bool = false
    public var fillMode: CAMediaTimingFillMode = .removed
    public var timingFunction: CAMediaTimingFunction?
    public var isRemovedOnCompletion: Bool = true

    public init() {}

    func copyBaseFields(into target: CAAnimation) {
        target.beginTime = beginTime
        target.duration = duration
        target.speed = speed
        target.timeOffset = timeOffset
        target.repeatCount = repeatCount
        target.repeatDuration = repeatDuration
        target.autoreverses = autoreverses
        target.fillMode = fillMode
        target.timingFunction = timingFunction
        target.isRemovedOnCompletion = isRemovedOnCompletion
    }

    open func copy() -> CAAnimation {
        let clone = CAAnimation()
        copyBaseFields(into: clone)
        return clone
    }
}

open class CAPropertyAnimation: CAAnimation {
    public var keyPath: String?
    public var isAdditive: Bool = false
    public var isCumulative: Bool = false

    public override init() {
        super.init()
    }

    public convenience init(keyPath path: String?) {
        self.init()
        self.keyPath = path
    }

    func copyPropertyFields(into target: CAPropertyAnimation) {
        copyBaseFields(into: target)
        target.keyPath = keyPath
        target.isAdditive = isAdditive
        target.isCumulative = isCumulative
    }

    open override func copy() -> CAAnimation {
        let clone = CAPropertyAnimation()
        copyPropertyFields(into: clone)
        return clone
    }
}

open class CABasicAnimation: CAPropertyAnimation {
    public var fromValue: Any?
    public var toValue: Any?
    public var byValue: Any?

    public override init() {
        super.init()
    }

    public convenience init(keyPath path: String?) {
        self.init()
        self.keyPath = path
    }

    func copyBasicFields(into target: CABasicAnimation) {
        copyPropertyFields(into: target)
        target.fromValue = fromValue
        target.toValue = toValue
        target.byValue = byValue
    }

    open override func copy() -> CAAnimation {
        let clone = CABasicAnimation()
        copyBasicFields(into: clone)
        return clone
    }
}

open class CASpringAnimation: CABasicAnimation {
    public var mass: CGFloat = 1
    public var stiffness: CGFloat = 100
    public var damping: CGFloat = 10
    public var initialVelocity: CGFloat = 0

    public override init() {
        super.init()
    }

    public convenience init(keyPath path: String?) {
        self.init()
        self.keyPath = path
    }

    /// Approximate settling duration when the spring envelope falls below 0.001.
    public var settlingDuration: CFTimeInterval {
        let m = max(Double(mass), 1e-6)
        let k = max(Double(stiffness), 1e-6)
        let d = max(Double(damping), 0)
        let omega0 = (k / m).squareRoot()
        let zeta = d / (2.0 * (m * k).squareRoot())
        if zeta <= 1e-6 { return 10.0 }
        let decayRate = zeta < 1.0 ? zeta * omega0 : omega0 * (zeta - (zeta * zeta - 1.0).squareRoot())
        if decayRate <= 1e-6 { return 10.0 }
        return max(0.01, -log(0.001) / decayRate)
    }

    open override func copy() -> CAAnimation {
        let clone = CASpringAnimation()
        copyBasicFields(into: clone)
        clone.mass = mass
        clone.stiffness = stiffness
        clone.damping = damping
        clone.initialVelocity = initialVelocity
        return clone
    }
}

open class CAKeyframeAnimation: CAPropertyAnimation {
    public var values: [Any]?
    public var keyTimes: [Double]?
    public var timingFunctions: [CAMediaTimingFunction]?
    public var calculationMode: CAAnimationCalculationMode = .linear

    public override init() {
        super.init()
    }

    public convenience init(keyPath path: String?) {
        self.init()
        self.keyPath = path
    }

    open override func copy() -> CAAnimation {
        let clone = CAKeyframeAnimation()
        copyPropertyFields(into: clone)
        clone.values = values
        clone.keyTimes = keyTimes
        clone.timingFunctions = timingFunctions
        clone.calculationMode = calculationMode
        return clone
    }
}

// MARK: - KeyPath & Value Encoding Helpers

enum OPAnimationEncoder {
    struct Target {
        let field: UInt16
        let component: UInt8
        let valueType: UInt8
    }

    static func resolve(keyPath: String) -> Target? {
        switch keyPath {
        case "bounds":
            return Target(field: UInt16(OP_FIELD_BOUNDS), component: UInt8(OP_COMPONENT_ALL), valueType: UInt8(OP_VT_RECT))
        case "bounds.origin.x":
            return Target(field: UInt16(OP_FIELD_BOUNDS), component: UInt8(OP_COMPONENT_X), valueType: UInt8(OP_VT_F64))
        case "bounds.origin.y":
            return Target(field: UInt16(OP_FIELD_BOUNDS), component: UInt8(OP_COMPONENT_Y), valueType: UInt8(OP_VT_F64))
        case "bounds.size.width":
            return Target(field: UInt16(OP_FIELD_BOUNDS), component: UInt8(OP_COMPONENT_WIDTH), valueType: UInt8(OP_VT_F64))
        case "bounds.size.height":
            return Target(field: UInt16(OP_FIELD_BOUNDS), component: UInt8(OP_COMPONENT_HEIGHT), valueType: UInt8(OP_VT_F64))

        case "position":
            return Target(field: UInt16(OP_FIELD_POSITION), component: UInt8(OP_COMPONENT_ALL), valueType: UInt8(OP_VT_VEC2))
        case "position.x":
            return Target(field: UInt16(OP_FIELD_POSITION), component: UInt8(OP_COMPONENT_X), valueType: UInt8(OP_VT_F64))
        case "position.y":
            return Target(field: UInt16(OP_FIELD_POSITION), component: UInt8(OP_COMPONENT_Y), valueType: UInt8(OP_VT_F64))

        case "anchorPoint":
            return Target(field: UInt16(OP_FIELD_ANCHOR_POINT), component: UInt8(OP_COMPONENT_ALL), valueType: UInt8(OP_VT_VEC2))
        case "anchorPoint.x":
            return Target(field: UInt16(OP_FIELD_ANCHOR_POINT), component: UInt8(OP_COMPONENT_X), valueType: UInt8(OP_VT_F64))
        case "anchorPoint.y":
            return Target(field: UInt16(OP_FIELD_ANCHOR_POINT), component: UInt8(OP_COMPONENT_Y), valueType: UInt8(OP_VT_F64))

        case "zPosition":
            return Target(field: UInt16(OP_FIELD_Z_POSITION), component: UInt8(OP_COMPONENT_ALL), valueType: UInt8(OP_VT_F64))

        case "transform":
            return Target(field: UInt16(OP_FIELD_TRANSFORM), component: UInt8(OP_COMPONENT_ALL), valueType: UInt8(OP_VT_TRANSFORM3D))
        case "transform.rotation.x":
            return Target(field: UInt16(OP_FIELD_TRANSFORM), component: UInt8(OP_COMPONENT_ROTATION_X), valueType: UInt8(OP_VT_F64))
        case "transform.rotation.y":
            return Target(field: UInt16(OP_FIELD_TRANSFORM), component: UInt8(OP_COMPONENT_ROTATION_Y), valueType: UInt8(OP_VT_F64))
        case "transform.rotation", "transform.rotation.z":
            return Target(field: UInt16(OP_FIELD_TRANSFORM), component: UInt8(OP_COMPONENT_ROTATION_Z), valueType: UInt8(OP_VT_F64))
        case "transform.scale":
            return Target(field: UInt16(OP_FIELD_TRANSFORM), component: UInt8(OP_COMPONENT_SCALE), valueType: UInt8(OP_VT_F64))
        case "transform.scale.x":
            return Target(field: UInt16(OP_FIELD_TRANSFORM), component: UInt8(OP_COMPONENT_SCALE_X), valueType: UInt8(OP_VT_F64))
        case "transform.scale.y":
            return Target(field: UInt16(OP_FIELD_TRANSFORM), component: UInt8(OP_COMPONENT_SCALE_Y), valueType: UInt8(OP_VT_F64))
        case "transform.scale.z":
            return Target(field: UInt16(OP_FIELD_TRANSFORM), component: UInt8(OP_COMPONENT_SCALE_Z), valueType: UInt8(OP_VT_F64))
        case "transform.translation.x":
            return Target(field: UInt16(OP_FIELD_TRANSFORM), component: UInt8(OP_COMPONENT_TRANSLATION_X), valueType: UInt8(OP_VT_F64))
        case "transform.translation.y":
            return Target(field: UInt16(OP_FIELD_TRANSFORM), component: UInt8(OP_COMPONENT_TRANSLATION_Y), valueType: UInt8(OP_VT_F64))
        case "transform.translation.z":
            return Target(field: UInt16(OP_FIELD_TRANSFORM), component: UInt8(OP_COMPONENT_TRANSLATION_Z), valueType: UInt8(OP_VT_F64))

        case "sublayerTransform":
            return Target(field: UInt16(OP_FIELD_SUBLAYER_TRANSFORM), component: UInt8(OP_COMPONENT_ALL), valueType: UInt8(OP_VT_TRANSFORM3D))
        case "sublayerTransform.rotation.x":
            return Target(field: UInt16(OP_FIELD_SUBLAYER_TRANSFORM), component: UInt8(OP_COMPONENT_ROTATION_X), valueType: UInt8(OP_VT_F64))
        case "sublayerTransform.rotation.y":
            return Target(field: UInt16(OP_FIELD_SUBLAYER_TRANSFORM), component: UInt8(OP_COMPONENT_ROTATION_Y), valueType: UInt8(OP_VT_F64))
        case "sublayerTransform.rotation", "sublayerTransform.rotation.z":
            return Target(field: UInt16(OP_FIELD_SUBLAYER_TRANSFORM), component: UInt8(OP_COMPONENT_ROTATION_Z), valueType: UInt8(OP_VT_F64))
        case "sublayerTransform.scale":
            return Target(field: UInt16(OP_FIELD_SUBLAYER_TRANSFORM), component: UInt8(OP_COMPONENT_SCALE), valueType: UInt8(OP_VT_F64))
        case "sublayerTransform.scale.x":
            return Target(field: UInt16(OP_FIELD_SUBLAYER_TRANSFORM), component: UInt8(OP_COMPONENT_SCALE_X), valueType: UInt8(OP_VT_F64))
        case "sublayerTransform.scale.y":
            return Target(field: UInt16(OP_FIELD_SUBLAYER_TRANSFORM), component: UInt8(OP_COMPONENT_SCALE_Y), valueType: UInt8(OP_VT_F64))
        case "sublayerTransform.scale.z":
            return Target(field: UInt16(OP_FIELD_SUBLAYER_TRANSFORM), component: UInt8(OP_COMPONENT_SCALE_Z), valueType: UInt8(OP_VT_F64))
        case "sublayerTransform.translation.x":
            return Target(field: UInt16(OP_FIELD_SUBLAYER_TRANSFORM), component: UInt8(OP_COMPONENT_TRANSLATION_X), valueType: UInt8(OP_VT_F64))
        case "sublayerTransform.translation.y":
            return Target(field: UInt16(OP_FIELD_SUBLAYER_TRANSFORM), component: UInt8(OP_COMPONENT_TRANSLATION_Y), valueType: UInt8(OP_VT_F64))
        case "sublayerTransform.translation.z":
            return Target(field: UInt16(OP_FIELD_SUBLAYER_TRANSFORM), component: UInt8(OP_COMPONENT_TRANSLATION_Z), valueType: UInt8(OP_VT_F64))

        case "opacity":
            return Target(field: UInt16(OP_FIELD_OPACITY), component: UInt8(OP_COMPONENT_ALL), valueType: UInt8(OP_VT_F64))
        case "hidden":
            return Target(field: UInt16(OP_FIELD_HIDDEN), component: UInt8(OP_COMPONENT_ALL), valueType: UInt8(OP_VT_U32))
        case "backgroundColor":
            return Target(field: UInt16(OP_FIELD_BACKGROUND_COLOR), component: UInt8(OP_COMPONENT_ALL), valueType: UInt8(OP_VT_COLOR))
        case "cornerRadius":
            return Target(field: UInt16(OP_FIELD_CORNER_RADIUS), component: UInt8(OP_COMPONENT_ALL), valueType: UInt8(OP_VT_F64))
        case "borderWidth":
            return Target(field: UInt16(OP_FIELD_BORDER_WIDTH), component: UInt8(OP_COMPONENT_ALL), valueType: UInt8(OP_VT_F64))
        case "borderColor":
            return Target(field: UInt16(OP_FIELD_BORDER_COLOR), component: UInt8(OP_COMPONENT_ALL), valueType: UInt8(OP_VT_COLOR))
        case "shadowColor":
            return Target(field: UInt16(OP_FIELD_SHADOW_COLOR), component: UInt8(OP_COMPONENT_ALL), valueType: UInt8(OP_VT_COLOR))
        case "shadowOpacity":
            return Target(field: UInt16(OP_FIELD_SHADOW_OPACITY), component: UInt8(OP_COMPONENT_ALL), valueType: UInt8(OP_VT_F64))
        case "shadowRadius":
            return Target(field: UInt16(OP_FIELD_SHADOW_RADIUS), component: UInt8(OP_COMPONENT_ALL), valueType: UInt8(OP_VT_F64))
        case "shadowOffset":
            return Target(field: UInt16(OP_FIELD_SHADOW_OFFSET), component: UInt8(OP_COMPONENT_ALL), valueType: UInt8(OP_VT_VEC2))
        case "shadowOffset.width":
            return Target(field: UInt16(OP_FIELD_SHADOW_OFFSET), component: UInt8(OP_COMPONENT_X), valueType: UInt8(OP_VT_F64))
        case "shadowOffset.height":
            return Target(field: UInt16(OP_FIELD_SHADOW_OFFSET), component: UInt8(OP_COMPONENT_Y), valueType: UInt8(OP_VT_F64))
        case "contentsRect":
            return Target(field: UInt16(OP_FIELD_CONTENTS_RECT), component: UInt8(OP_COMPONENT_ALL), valueType: UInt8(OP_VT_RECT))
        case "contentsScale":
            return Target(field: UInt16(OP_FIELD_CONTENTS_SCALE), component: UInt8(OP_COMPONENT_ALL), valueType: UInt8(OP_VT_F64))
        default:
            return nil
        }
    }

    static func convertValue(_ any: Any?, expectedType: UInt8) -> OPCommitValue? {
        guard let any else { return nil }
        if let already = any as? OPCommitValue { return already }
        switch Int32(expectedType) {
        case OP_VT_U32:
            if let v = any as? UInt32 { return .u32(v) }
            if let v = any as? Int { return .u32(UInt32(max(0, v))) }
            if let v = any as? Bool { return .u32(v ? 1 : 0) }
            return nil
        case OP_VT_F64:
            if let v = any as? Double { return .f64(v) }
            if let v = any as? CGFloat { return .f64(Double(v)) }
            if let v = any as? Float { return .f64(Double(v)) }
            if let v = any as? Int { return .f64(Double(v)) }
            if let v = any as? NSNumber { return .f64(v.doubleValue) }
            return nil
        case OP_VT_VEC2:
            if let p = any as? CGPoint { return .fromPoint(p) }
            if let s = any as? CGSize { return .fromSize(s) }
            if let v = any as? CGVector { return .vec2(Double(v.dx), Double(v.dy)) }
            return nil
        case OP_VT_RECT:
            if let r = any as? CGRect { return .fromRect(r) }
            return nil
        case OP_VT_COLOR:
            if let c = any as? CGColor { return .fromColor(c) }
            return nil
        case OP_VT_TRANSFORM3D:
            if let t = any as? CATransform3D { return .fromTransform3D(t) }
            if let a = any as? CGAffineTransform { return .fromTransform3D(CATransform3DMakeAffineTransform(a)) }
            return nil
        default:
            return nil
        }
    }

    static func makeCommitAnimation(
        layerId: UInt32,
        key: String,
        animation: CAAnimation,
        commitTime: Double,
        defaultDuration: Double,
        defaultTimingFunction: CAMediaTimingFunction?
    ) -> OPCommitAnimation? {
        guard let propAnim = animation as? CAPropertyAnimation,
              let keyPath = propAnim.keyPath,
              let target = resolve(keyPath: keyPath)
        else {
            return nil
        }

        var flags: UInt32 = 0
        if propAnim.autoreverses { flags |= UInt32(OP_ANIM_FLAG_AUTOREVERSES) }
        if propAnim.isAdditive { flags |= UInt32(OP_ANIM_FLAG_ADDITIVE) }
        if propAnim.isCumulative { flags |= UInt32(OP_ANIM_FLAG_CUMULATIVE) }
        if propAnim.isRemovedOnCompletion { flags |= UInt32(OP_ANIM_FLAG_REMOVED_ON_COMPLETION) }

        let resolvedBeginTime = propAnim.beginTime == 0 ? commitTime : propAnim.beginTime
        let timingQuad = (propAnim.timingFunction ?? defaultTimingFunction)?.openPeachQuad ?? (0, 0, 1, 1)

        if let keyframe = propAnim as? CAKeyframeAnimation {
            let duration = keyframe.duration > 0 ? keyframe.duration : defaultDuration
            let encodedValues = (keyframe.values ?? []).compactMap { convertValue($0, expectedType: target.valueType) }
            let encodedTimings = (keyframe.timingFunctions ?? []).map(\.openPeachQuad)
            return OPCommitAnimation(
                layerId: layerId,
                key: key,
                field: target.field,
                component: target.component,
                kind: UInt8(OP_ANIM_KEYFRAME),
                flags: flags,
                fillMode: keyframe.fillMode.openPeachRawValue,
                calculationMode: keyframe.calculationMode.openPeachRawValue,
                beginTime: resolvedBeginTime,
                duration: duration,
                speed: Double(keyframe.speed),
                timeOffset: keyframe.timeOffset,
                repeatCount: Double(keyframe.repeatCount),
                repeatDuration: keyframe.repeatDuration,
                timing: timingQuad,
                spring: (0, 0, 0, 0),
                keyframes: OPCommitKeyframes(
                    values: encodedValues,
                    keyTimes: keyframe.keyTimes,
                    timings: encodedTimings
                )
            )
        }

        if let spring = propAnim as? CASpringAnimation {
            let duration = spring.duration > 0 ? spring.duration : spring.settlingDuration
            return OPCommitAnimation(
                layerId: layerId,
                key: key,
                field: target.field,
                component: target.component,
                kind: UInt8(OP_ANIM_SPRING),
                flags: flags,
                fillMode: spring.fillMode.openPeachRawValue,
                calculationMode: UInt32(OP_CALCULATION_LINEAR),
                beginTime: resolvedBeginTime,
                duration: duration,
                speed: Double(spring.speed),
                timeOffset: spring.timeOffset,
                repeatCount: Double(spring.repeatCount),
                repeatDuration: spring.repeatDuration,
                timing: timingQuad,
                spring: (Double(spring.mass), Double(spring.stiffness), Double(spring.damping), Double(spring.initialVelocity)),
                from: convertValue(spring.fromValue, expectedType: target.valueType),
                to: convertValue(spring.toValue, expectedType: target.valueType),
                by: convertValue(spring.byValue, expectedType: target.valueType)
            )
        }

        if let basic = propAnim as? CABasicAnimation {
            let duration = basic.duration > 0 ? basic.duration : defaultDuration
            return OPCommitAnimation(
                layerId: layerId,
                key: key,
                field: target.field,
                component: target.component,
                kind: UInt8(OP_ANIM_BASIC),
                flags: flags,
                fillMode: basic.fillMode.openPeachRawValue,
                calculationMode: UInt32(OP_CALCULATION_LINEAR),
                beginTime: resolvedBeginTime,
                duration: duration,
                speed: Double(basic.speed),
                timeOffset: basic.timeOffset,
                repeatCount: Double(basic.repeatCount),
                repeatDuration: basic.repeatDuration,
                timing: timingQuad,
                spring: (0, 0, 0, 0),
                from: convertValue(basic.fromValue, expectedType: target.valueType),
                to: convertValue(basic.toValue, expectedType: target.valueType),
                by: convertValue(basic.byValue, expectedType: target.valueType)
            )
        }

        return nil
    }
}
