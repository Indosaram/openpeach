import CoreGraphics
import Foundation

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
    public let duration: Double

    public init(duration: Double = 0.35) {
        self.duration = duration
    }

    public static let `default` = _OpenPeachAnimation(duration: 0.35)
    public static let linear = _OpenPeachAnimation(duration: 0.35)
    public static let easeIn = _OpenPeachAnimation(duration: 0.35)
    public static let easeOut = _OpenPeachAnimation(duration: 0.35)
    public static let easeInOut = _OpenPeachAnimation(duration: 0.35)
    public static let bouncy = _OpenPeachAnimation(duration: 0.5)
    public static let smooth = _OpenPeachAnimation(duration: 0.4)
    public static let snappy = _OpenPeachAnimation(duration: 0.3)

    public static func linear(duration: Double) -> _OpenPeachAnimation { _OpenPeachAnimation(duration: duration) }
    public static func easeIn(duration: Double) -> _OpenPeachAnimation { _OpenPeachAnimation(duration: duration) }
    public static func easeOut(duration: Double) -> _OpenPeachAnimation { _OpenPeachAnimation(duration: duration) }
    public static func easeInOut(duration: Double) -> _OpenPeachAnimation { _OpenPeachAnimation(duration: duration) }

    public static func spring(
        response: Double = 0.55,
        dampingFraction: Double = 0.825,
        blendDuration: TimeInterval = 0
    ) -> _OpenPeachAnimation {
        _ = (dampingFraction, blendDuration)
        return _OpenPeachAnimation(duration: response)
    }

    public static func spring(
        duration: TimeInterval,
        bounce: Double = 0.0,
        blendDuration: TimeInterval = 0
    ) -> _OpenPeachAnimation {
        _ = (bounce, blendDuration)
        return _OpenPeachAnimation(duration: duration)
    }

    public static func interactiveSpring(
        response: Double = 0.15,
        dampingFraction: Double = 0.86,
        blendDuration: TimeInterval = 0.25
    ) -> _OpenPeachAnimation {
        _ = (dampingFraction, blendDuration)
        return _OpenPeachAnimation(duration: response)
    }

    public static func interpolatingSpring(
        mass: Double = 1.0,
        stiffness: Double,
        damping: Double,
        initialVelocity: Double = 0.0
    ) -> _OpenPeachAnimation {
        _ = (mass, stiffness, damping, initialVelocity)
        return _OpenPeachAnimation(duration: 0.4)
    }

    public static func timingCurve(
        _ c0x: Double,
        _ c0y: Double,
        _ c1x: Double,
        _ c1y: Double,
        duration: Double = 0.35
    ) -> _OpenPeachAnimation {
        _ = (c0x, c0y, c1x, c1y)
        return _OpenPeachAnimation(duration: duration)
    }

    public func delay(_ delay: Double) -> _OpenPeachAnimation {
        _OpenPeachAnimation(duration: duration + delay)
    }

    public func speed(_ speed: Double) -> _OpenPeachAnimation {
        guard speed > 0 else { return self }
        return _OpenPeachAnimation(duration: duration / speed)
    }

    public func repeatCount(_ repeatCount: Int, autoreverses: Bool = true) -> _OpenPeachAnimation {
        _ = (repeatCount, autoreverses)
        return self
    }

    public func repeatForever(autoreverses: Bool = true) -> _OpenPeachAnimation {
        _ = autoreverses
        return self
    }
}

public typealias Animation = _OpenPeachAnimation

public enum AnimationCompletionCriteria: Equatable, Hashable, Sendable {
    case logicallyComplete
    case removed
}

public func withAnimation<Result>(
    _ animation: Animation? = .default,
    _ body: () throws -> Result
) rethrows -> Result {
    _ = animation
    return try body()
}

public func withAnimation<Result>(
    _ animation: Animation? = .default,
    completionCriteria: AnimationCompletionCriteria = .logicallyComplete,
    _ body: () throws -> Result,
    completion: @escaping () -> Void
) rethrows -> Result {
    _ = (animation, completionCriteria)
    let result = try body()
    completion()
    return result
}

public extension View {
    func animation<V: Equatable>(_ animation: Animation?, value: V) -> Self {
        _ = (animation, value)
        return self
    }

    func animation(_ animation: Animation?) -> Self {
        _ = animation
        return self
    }

    func transition(_ t: AnyTransition) -> Self {
        _ = t
        return self
    }
}

// MARK: - AnyTransition

public typealias AnyTransition = _OpenPeachAnyTransition

public struct _OpenPeachAnyTransition: Sendable {
    public static let identity = AnyTransition()
    public static let opacity = AnyTransition()
    public static let slide = AnyTransition()
    public static let scale = AnyTransition()

    public init() {}

    public static func scale(scale: CGFloat, anchor: UnitPoint = .center) -> AnyTransition {
        _ = (scale, anchor)
        return AnyTransition()
    }

    public static func move(edge: Edge) -> AnyTransition {
        _ = edge
        return AnyTransition()
    }

    public static func offset(_ offset: CGSize) -> AnyTransition {
        _ = offset
        return AnyTransition()
    }

    public static func offset(x: CGFloat = 0, y: CGFloat = 0) -> AnyTransition {
        _ = (x, y)
        return AnyTransition()
    }

    public static func asymmetric(insertion: AnyTransition, removal: AnyTransition) -> AnyTransition {
        _ = (insertion, removal)
        return AnyTransition()
    }

    public func combined(with other: AnyTransition) -> AnyTransition {
        _ = other
        return AnyTransition()
    }

    public func animation(_ animation: Animation?) -> AnyTransition {
        _ = animation
        return AnyTransition()
    }
}
