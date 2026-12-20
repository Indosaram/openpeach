import CoreGraphics
import Foundation
import QuartzCore

// MARK: - PreviewProvider & Preview Modifiers

public enum PreviewPlatform: Equatable, Hashable, Sendable {
    case iOS
    case macOS
    case tvOS
    case watchOS
}

public enum PreviewLayout: Equatable, Hashable, Sendable {
    case device
    case sizeThatFits
    case fixed(width: CGFloat, height: CGFloat)
}

public struct PreviewDevice: RawRepresentable, ExpressibleByStringLiteral, Equatable, Hashable, Sendable {
    public let rawValue: String

    public init(rawValue: String) {
        self.rawValue = rawValue
    }

    public init(stringLiteral value: String) {
        self.rawValue = value
    }
}

public enum InterfaceOrientation: Equatable, Hashable, Sendable {
    case portrait
    case portraitUpsideDown
    case landscapeLeft
    case landscapeRight
}

@MainActor @preconcurrency
public protocol PreviewProvider {
    associatedtype Previews: View
    @MainActor @preconcurrency @ViewBuilder static var previews: Self.Previews { get }
    static var platform: PreviewPlatform? { get }
}

public extension PreviewProvider {
    static var platform: PreviewPlatform? { nil }
}

// MARK: - #Preview Macro & Traits

public enum Preview {
    public enum ViewTraits {}
}

public struct PreviewTrait<T>: Sendable {
    public init() {}
}

public extension PreviewTrait where T == Preview.ViewTraits {
    static var sizeThatFitsLayout: PreviewTrait<Preview.ViewTraits> { .init() }
    static var landscapeLeft: PreviewTrait<Preview.ViewTraits> { .init() }
    static var landscapeRight: PreviewTrait<Preview.ViewTraits> { .init() }
    static var portrait: PreviewTrait<Preview.ViewTraits> { .init() }
    static var portraitUpsideDown: PreviewTrait<Preview.ViewTraits> { .init() }
    static func fixedLayout(width: CGFloat, height: CGFloat) -> PreviewTrait<Preview.ViewTraits> {
        _ = (width, height)
        return .init()
    }
}

@freestanding(declaration)
public macro Preview(
    _ name: String? = nil,
    traits: PreviewTrait<Preview.ViewTraits>...,
    body: @escaping @MainActor () -> any View
) = #externalMacro(module: "OpenPeachPreviewMacros", type: "PreviewMacro")

@freestanding(declaration)
public macro Preview(
    _ name: String? = nil,
    body: @escaping @MainActor () -> any View
) = #externalMacro(module: "OpenPeachPreviewMacros", type: "PreviewMacro")

public extension View {
    func previewDisplayName(_ value: String?) -> Self {
        _ = value
        return self
    }

    func previewLayout(_ value: PreviewLayout) -> Self {
        _ = value
        return self
    }

    func previewDevice(_ value: PreviewDevice?) -> Self {
        _ = value
        return self
    }

    func previewInterfaceOrientation(_ value: InterfaceOrientation) -> Self {
        _ = value
        return self
    }
}

// MARK: - Animation & withAnimation

public struct _OpenPeachAnimation: Equatable, Hashable, Sendable {
    public enum _CurveKind: Equatable, Hashable, Sendable {
        case timingCurve(c1x: Double, c1y: Double, c2x: Double, c2y: Double)
        case spring(mass: Double, stiffness: Double, damping: Double, initialVelocity: Double)
    }

    public let kind: _CurveKind
    public let duration: Double
    public let delay: Double
    public let speed: Double
    public let repeatCount: Float
    public let autoreverses: Bool

    public init(
        duration: Double = 0.35,
        kind: _CurveKind = .timingCurve(c1x: 0.25, c1y: 0.1, c2x: 0.25, c2y: 1.0),
        delay: Double = 0.0,
        speed: Double = 1.0,
        repeatCount: Float = 0,
        autoreverses: Bool = false
    ) {
        self.kind = kind
        self.duration = max(0.0, duration.isFinite ? duration : 0.35)
        self.delay = max(0.0, delay.isFinite ? delay : 0.0)
        self.speed = (speed.isFinite && speed > 0) ? speed : 1.0
        self.repeatCount = (repeatCount.isFinite && repeatCount >= 0) ? repeatCount : 0
        self.autoreverses = autoreverses
    }

    public static let `default` = _OpenPeachAnimation(
        duration: 0.35,
        kind: .timingCurve(c1x: 0.25, c1y: 0.1, c2x: 0.25, c2y: 1.0)
    )
    public static let linear = _OpenPeachAnimation(
        duration: 0.35,
        kind: .timingCurve(c1x: 0.0, c1y: 0.0, c2x: 1.0, c2y: 1.0)
    )
    public static let easeIn = _OpenPeachAnimation(
        duration: 0.35,
        kind: .timingCurve(c1x: 0.42, c1y: 0.0, c2x: 1.0, c2y: 1.0)
    )
    public static let easeOut = _OpenPeachAnimation(
        duration: 0.35,
        kind: .timingCurve(c1x: 0.0, c1y: 0.0, c2x: 0.58, c2y: 1.0)
    )
    public static let easeInOut = _OpenPeachAnimation(
        duration: 0.35,
        kind: .timingCurve(c1x: 0.42, c1y: 0.0, c2x: 0.58, c2y: 1.0)
    )
    public static let bouncy = _OpenPeachAnimation.spring(duration: 0.5, bounce: 0.3)
    public static let smooth = _OpenPeachAnimation.spring(duration: 0.4, bounce: 0.0)
    public static let snappy = _OpenPeachAnimation.spring(duration: 0.3, bounce: 0.15)

    public static func bouncy(duration: Double = 0.5, extraBounce: Double = 0.0) -> _OpenPeachAnimation {
        _OpenPeachAnimation.spring(duration: duration, bounce: 0.3 + extraBounce)
    }

    public static func smooth(duration: Double = 0.4, extraBounce: Double = 0.0) -> _OpenPeachAnimation {
        _OpenPeachAnimation.spring(duration: duration, bounce: extraBounce)
    }

    public static func snappy(duration: Double = 0.3, extraBounce: Double = 0.0) -> _OpenPeachAnimation {
        _OpenPeachAnimation.spring(duration: duration, bounce: 0.15 + extraBounce)
    }

    public static func linear(duration: Double) -> _OpenPeachAnimation {
        _OpenPeachAnimation(
            duration: duration,
            kind: .timingCurve(c1x: 0.0, c1y: 0.0, c2x: 1.0, c2y: 1.0)
        )
    }

    public static func easeIn(duration: Double) -> _OpenPeachAnimation {
        _OpenPeachAnimation(
            duration: duration,
            kind: .timingCurve(c1x: 0.42, c1y: 0.0, c2x: 1.0, c2y: 1.0)
        )
    }

    public static func easeOut(duration: Double) -> _OpenPeachAnimation {
        _OpenPeachAnimation(
            duration: duration,
            kind: .timingCurve(c1x: 0.0, c1y: 0.0, c2x: 0.58, c2y: 1.0)
        )
    }

    public static func easeInOut(duration: Double) -> _OpenPeachAnimation {
        _OpenPeachAnimation(
            duration: duration,
            kind: .timingCurve(c1x: 0.42, c1y: 0.0, c2x: 0.58, c2y: 1.0)
        )
    }

    public static func spring(
        response: Double = 0.55,
        dampingFraction: Double = 0.825,
        blendDuration: TimeInterval = 0
    ) -> _OpenPeachAnimation {
        _ = blendDuration
        let safeResponse = max(0.01, response.isFinite ? response : 0.55)
        let safeDamping = max(0.01, dampingFraction.isFinite ? dampingFraction : 0.825)
        let omega = (2.0 * Double.pi) / safeResponse
        let stiffness = omega * omega
        let damping = 2.0 * safeDamping * omega
        return _OpenPeachAnimation(
            duration: safeResponse,
            kind: .spring(mass: 1.0, stiffness: stiffness, damping: damping, initialVelocity: 0.0)
        )
    }

    public static func spring(
        duration: TimeInterval,
        bounce: Double = 0.0,
        blendDuration: TimeInterval = 0
    ) -> _OpenPeachAnimation {
        _ = blendDuration
        let safeDuration = max(0.01, duration.isFinite ? duration : 0.5)
        let clampedBounce = min(max(bounce.isFinite ? bounce : 0.0, -0.99), 0.99)
        let dampingFraction = max(0.01, 1.0 - clampedBounce)
        return .spring(response: safeDuration, dampingFraction: dampingFraction, blendDuration: blendDuration)
    }

    public static func interactiveSpring(
        response: Double = 0.15,
        dampingFraction: Double = 0.86,
        blendDuration: TimeInterval = 0.25
    ) -> _OpenPeachAnimation {
        .spring(response: response, dampingFraction: dampingFraction, blendDuration: blendDuration)
    }

    public static func interpolatingSpring(
        mass: Double = 1.0,
        stiffness: Double,
        damping: Double,
        initialVelocity: Double = 0.0
    ) -> _OpenPeachAnimation {
        let safeMass = max(1e-4, mass.isFinite ? mass : 1.0)
        let safeStiff = max(1e-3, stiffness.isFinite ? stiffness : 100.0)
        let safeDamp = max(1e-3, damping.isFinite ? damping : 10.0)
        let safeVel = initialVelocity.isFinite ? initialVelocity : 0.0
        let probe = CASpringAnimation()
        probe.mass = CGFloat(safeMass)
        probe.stiffness = CGFloat(safeStiff)
        probe.damping = CGFloat(safeDamp)
        probe.initialVelocity = CGFloat(safeVel)
        return _OpenPeachAnimation(
            duration: probe.settlingDuration,
            kind: .spring(mass: safeMass, stiffness: safeStiff, damping: safeDamp, initialVelocity: safeVel)
        )
    }

    public static func timingCurve(
        _ c0x: Double,
        _ c0y: Double,
        _ c1x: Double,
        _ c1y: Double,
        duration: Double = 0.35
    ) -> _OpenPeachAnimation {
        _OpenPeachAnimation(
            duration: duration,
            kind: .timingCurve(c1x: c0x, c1y: c0y, c2x: c1x, c2y: c1y)
        )
    }

    public func delay(_ delay: Double) -> _OpenPeachAnimation {
        _OpenPeachAnimation(
            duration: duration,
            kind: kind,
            delay: self.delay + max(0.0, delay.isFinite ? delay : 0.0),
            speed: speed,
            repeatCount: repeatCount,
            autoreverses: autoreverses
        )
    }

    public func speed(_ speed: Double) -> _OpenPeachAnimation {
        guard speed.isFinite, speed > 0 else { return self }
        return _OpenPeachAnimation(
            duration: duration,
            kind: kind,
            delay: delay,
            speed: self.speed * speed,
            repeatCount: repeatCount,
            autoreverses: autoreverses
        )
    }

    public func repeatCount(_ repeatCount: Int, autoreverses: Bool = true) -> _OpenPeachAnimation {
        _OpenPeachAnimation(
            duration: duration,
            kind: kind,
            delay: delay,
            speed: speed,
            repeatCount: Float(max(1, repeatCount)),
            autoreverses: autoreverses
        )
    }

    public func repeatForever(autoreverses: Bool = true) -> _OpenPeachAnimation {
        _OpenPeachAnimation(
            duration: duration,
            kind: kind,
            delay: delay,
            speed: speed,
            repeatCount: .greatestFiniteMagnitude,
            autoreverses: autoreverses
        )
    }

    internal var caTimingFunction: CAMediaTimingFunction {
        switch kind {
        case let .timingCurve(c1x, c1y, c2x, c2y):
            return CAMediaTimingFunction(controlPoints: c1x, c1y, c2x, c2y)
        case .spring:
            return CAMediaTimingFunction(name: .default)
        }
    }

    internal func makeCAAnimation(
        keyPath: String,
        from fromValue: Any?,
        to toValue: Any?,
        beginTime: CFTimeInterval? = nil
    ) -> CABasicAnimation {
        let anim: CABasicAnimation
        switch kind {
        case let .spring(mass, stiffness, damping, initialVelocity):
            let springAnim = CASpringAnimation(keyPath: keyPath)
            springAnim.mass = CGFloat(mass)
            springAnim.stiffness = CGFloat(stiffness)
            springAnim.damping = CGFloat(damping)
            springAnim.initialVelocity = CGFloat(initialVelocity)
            springAnim.duration = max(duration, springAnim.settlingDuration)
            anim = springAnim
        case let .timingCurve(c1x, c1y, c2x, c2y):
            let basic = CABasicAnimation(keyPath: keyPath)
            basic.duration = duration
            basic.timingFunction = CAMediaTimingFunction(controlPoints: c1x, c1y, c2x, c2y)
            anim = basic
        }
        anim.fromValue = fromValue
        anim.toValue = toValue
        anim.speed = Float(speed)
        anim.repeatCount = repeatCount
        anim.autoreverses = autoreverses
        anim.isRemovedOnCompletion = true
        if delay > 0 {
            let baseTime = beginTime ?? CACurrentMediaTime()
            anim.beginTime = baseTime + delay
            anim.fillMode = .backwards
        } else if let explicitBegin = beginTime {
            anim.beginTime = explicitBegin
        }
        return anim
    }
}

public typealias Animation = _OpenPeachAnimation

public enum AnimationCompletionCriteria: Equatable, Hashable, Sendable {
    case logicallyComplete
    case removed
}

// MARK: - Active SwiftUI Animation Transaction Stack

internal final class _OpenPeachAnimationTransactionStack: @unchecked Sendable {
    static let shared = _OpenPeachAnimationTransactionStack()

    private struct Entry {
        var animation: Animation?
        var disablesAnimation: Bool
    }

    #if !os(WASI)
    private let lock = NSRecursiveLock()
    #endif
    private var stack: [Entry] = []

    private init() {}

    @inline(__always)
    private func withLock<T>(_ body: () -> T) -> T {
        #if !os(WASI)
        lock.lock()
        defer { lock.unlock() }
        #endif
        return body()
    }

    var isActive: Bool {
        withLock { !stack.isEmpty }
    }

    var currentAnimation: Animation? {
        withLock {
            guard let top = stack.last, !top.disablesAnimation else { return nil }
            return top.animation
        }
    }

    func push(_ animation: Animation?) {
        withLock {
            stack.append(Entry(animation: animation, disablesAnimation: animation == nil))
        }
    }

    func pop() {
        withLock {
            _ = stack.popLast()
        }
    }

    func resetForTesting() {
        withLock {
            stack.removeAll()
        }
    }
}

public func withAnimation<Result>(
    _ animation: Animation? = .default,
    _ body: () throws -> Result
) rethrows -> Result {
    CATransaction.begin()
    if let animation {
        CATransaction.setDisableActions(false)
        CATransaction.setAnimationDuration(animation.duration)
        CATransaction.setAnimationTimingFunction(animation.caTimingFunction)
    } else {
        CATransaction.setDisableActions(true)
    }
    _OpenPeachAnimationTransactionStack.shared.push(animation)
    defer {
        _OpenPeachAnimationTransactionStack.shared.pop()
        CATransaction.commit()
    }
    return try body()
}

public func withAnimation<Result>(
    _ animation: Animation? = .default,
    completionCriteria: AnimationCompletionCriteria = .logicallyComplete,
    _ body: () throws -> Result,
    completion: @escaping () -> Void
) rethrows -> Result {
    _ = completionCriteria
    CATransaction.begin()
    if let animation {
        CATransaction.setDisableActions(false)
        CATransaction.setAnimationDuration(animation.duration)
        CATransaction.setAnimationTimingFunction(animation.caTimingFunction)
    } else {
        CATransaction.setDisableActions(true)
    }
    CATransaction.setCompletionBlock(completion)
    _OpenPeachAnimationTransactionStack.shared.push(animation)
    defer {
        _OpenPeachAnimationTransactionStack.shared.pop()
        CATransaction.commit()
    }
    return try body()
}

// MARK: - Animation & Transition Modifier Views

public struct _AnimationModifierView<Content: View, Value: Equatable>: View {
    public typealias Body = Never
    public let content: Content
    public let animation: Animation?
    public let value: Value
    public var body: Never { fatalError() }
}

public struct _ImplicitAnimationModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let animation: Animation?
    public var body: Never { fatalError() }
}

public struct _TransitionModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let transition: AnyTransition
    public var body: Never { fatalError() }
}

public extension View {
    func animation<V: Equatable>(_ animation: Animation?, value: V) -> _AnimationModifierView<Self, V> {
        _AnimationModifierView(content: self, animation: animation, value: value)
    }

    func animation(_ animation: Animation?) -> _ImplicitAnimationModifierView<Self> {
        _ImplicitAnimationModifierView(content: self, animation: animation)
    }

    func transition(_ t: AnyTransition) -> _TransitionModifierView<Self> {
        _TransitionModifierView(content: self, transition: t)
    }
}

// MARK: - AnyTransition

public typealias AnyTransition = _OpenPeachAnyTransition

public struct _OpenPeachAnyTransition: Sendable {
    public enum _Effect: Equatable, Hashable, Sendable {
        case identity
        case opacity
        case slide
        case scale(CGFloat, UnitPoint)
        case move(Edge)
        case offset(CGFloat, CGFloat)
    }

    public let insertionEffects: [_Effect]
    public let removalEffects: [_Effect]
    public let associatedAnimation: Animation?

    public static let identity = AnyTransition(insertion: [.identity], removal: [.identity])
    public static let opacity = AnyTransition(insertion: [.opacity], removal: [.opacity])
    public static let slide = AnyTransition(insertion: [.slide], removal: [.slide])
    public static let scale = AnyTransition(insertion: [.scale(0.01, .center)], removal: [.scale(0.01, .center)])

    public init() {
        self.insertionEffects = [.identity]
        self.removalEffects = [.identity]
        self.associatedAnimation = nil
    }

    public init(insertion: [_Effect], removal: [_Effect], animation: Animation? = nil) {
        self.insertionEffects = insertion
        self.removalEffects = removal
        self.associatedAnimation = animation
    }

    public static func scale(scale: CGFloat, anchor: UnitPoint = .center) -> AnyTransition {
        let safeScale = scale.isFinite ? max(0.001, scale) : 0.01
        return AnyTransition(insertion: [.scale(safeScale, anchor)], removal: [.scale(safeScale, anchor)])
    }

    public static func scale(_ scale: CGFloat, anchor: UnitPoint = .center) -> AnyTransition {
        .scale(scale: scale, anchor: anchor)
    }

    public static func move(edge: Edge) -> AnyTransition {
        AnyTransition(insertion: [.move(edge)], removal: [.move(edge)])
    }

    public static func offset(_ offset: CGSize) -> AnyTransition {
        let dx = offset.width.isFinite ? offset.width : 0
        let dy = offset.height.isFinite ? offset.height : 0
        return AnyTransition(insertion: [.offset(dx, dy)], removal: [.offset(dx, dy)])
    }

    public static func offset(x: CGFloat = 0, y: CGFloat = 0) -> AnyTransition {
        let dx = x.isFinite ? x : 0
        let dy = y.isFinite ? y : 0
        return AnyTransition(insertion: [.offset(dx, dy)], removal: [.offset(dx, dy)])
    }

    public static func asymmetric(insertion: AnyTransition, removal: AnyTransition) -> AnyTransition {
        AnyTransition(
            insertion: insertion.insertionEffects,
            removal: removal.removalEffects,
            animation: insertion.associatedAnimation ?? removal.associatedAnimation
        )
    }

    public func combined(with other: AnyTransition) -> AnyTransition {
        let ins = (insertionEffects + other.insertionEffects).filter { $0 != .identity }
        let rem = (removalEffects + other.removalEffects).filter { $0 != .identity }
        return AnyTransition(
            insertion: ins.isEmpty ? [.identity] : ins,
            removal: rem.isEmpty ? [.identity] : rem,
            animation: associatedAnimation ?? other.associatedAnimation
        )
    }

    public func animation(_ animation: Animation?) -> AnyTransition {
        AnyTransition(
            insertion: insertionEffects,
            removal: removalEffects,
            animation: animation
        )
    }
}
