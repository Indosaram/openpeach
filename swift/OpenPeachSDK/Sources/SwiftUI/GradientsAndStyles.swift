import CoreGraphics
import Foundation
import UIKit

// MARK: - Gradient

public struct _OpenPeachGradient: ShapeStyle, Equatable, Hashable, Sendable {
    public struct Stop: Equatable, Hashable, Sendable {
        public var color: Color
        public var location: CGFloat

        public init(color: Color, location: CGFloat) {
            self.color = color
            self.location = location
        }
    }

    public var stops: [Stop]

    public init(stops: [Stop]) {
        self.stops = stops
    }

    public init(colors: [Color]) {
        guard !colors.isEmpty else {
            self.stops = []
            return
        }
        if colors.count == 1 {
            self.stops = [Stop(color: colors[0], location: 0)]
            return
        }
        let denom = CGFloat(colors.count - 1)
        self.stops = colors.enumerated().map { idx, color in
            Stop(color: color, location: CGFloat(idx) / denom)
        }
    }

    internal var primaryColor: Color {
        stops.first?.color ?? .clear
    }
}

public typealias Gradient = _OpenPeachGradient

// MARK: - LinearGradient

public struct _OpenPeachLinearGradient: View, ShapeStyle, Equatable, Hashable, Sendable {
    public let gradient: Gradient
    public let startPoint: UnitPoint
    public let endPoint: UnitPoint

    public init(gradient: Gradient, startPoint: UnitPoint, endPoint: UnitPoint) {
        self.gradient = gradient
        self.startPoint = startPoint
        self.endPoint = endPoint
    }

    public init(colors: [Color], startPoint: UnitPoint, endPoint: UnitPoint) {
        self.init(gradient: Gradient(colors: colors), startPoint: startPoint, endPoint: endPoint)
    }

    public init(stops: [Gradient.Stop], startPoint: UnitPoint, endPoint: UnitPoint) {
        self.init(gradient: Gradient(stops: stops), startPoint: startPoint, endPoint: endPoint)
    }

    public var body: some View {
        gradient.primaryColor
    }
}

public typealias LinearGradient = _OpenPeachLinearGradient

// MARK: - RadialGradient

public struct _OpenPeachRadialGradient: View, ShapeStyle, Equatable, Hashable, Sendable {
    public let gradient: Gradient
    public let center: UnitPoint
    public let startRadius: CGFloat
    public let endRadius: CGFloat

    public init(gradient: Gradient, center: UnitPoint, startRadius: CGFloat, endRadius: CGFloat) {
        self.gradient = gradient
        self.center = center
        self.startRadius = startRadius
        self.endRadius = endRadius
    }

    public init(colors: [Color], center: UnitPoint, startRadius: CGFloat, endRadius: CGFloat) {
        self.init(gradient: Gradient(colors: colors), center: center, startRadius: startRadius, endRadius: endRadius)
    }

    public init(stops: [Gradient.Stop], center: UnitPoint, startRadius: CGFloat, endRadius: CGFloat) {
        self.init(gradient: Gradient(stops: stops), center: center, startRadius: startRadius, endRadius: endRadius)
    }

    public var body: some View {
        gradient.primaryColor
    }
}

public typealias RadialGradient = _OpenPeachRadialGradient

// MARK: - AngularGradient

public struct _OpenPeachAngularGradient: View, ShapeStyle, Equatable, Hashable, Sendable {
    public let gradient: Gradient
    public let center: UnitPoint
    public let startAngle: Angle
    public let endAngle: Angle

    public init(gradient: Gradient, center: UnitPoint, startAngle: Angle = .zero, endAngle: Angle = .zero) {
        self.gradient = gradient
        self.center = center
        self.startAngle = startAngle
        self.endAngle = endAngle
    }

    public init(gradient: Gradient, center: UnitPoint, angle: Angle = .zero) {
        self.init(gradient: gradient, center: center, startAngle: angle, endAngle: Angle(degrees: angle.degrees + 360))
    }

    public init(colors: [Color], center: UnitPoint, startAngle: Angle = .zero, endAngle: Angle = .zero) {
        self.init(gradient: Gradient(colors: colors), center: center, startAngle: startAngle, endAngle: endAngle)
    }

    public init(colors: [Color], center: UnitPoint, angle: Angle = .zero) {
        self.init(gradient: Gradient(colors: colors), center: center, angle: angle)
    }

    public init(stops: [Gradient.Stop], center: UnitPoint, startAngle: Angle = .zero, endAngle: Angle = .zero) {
        self.init(gradient: Gradient(stops: stops), center: center, startAngle: startAngle, endAngle: endAngle)
    }

    public init(stops: [Gradient.Stop], center: UnitPoint, angle: Angle = .zero) {
        self.init(gradient: Gradient(stops: stops), center: center, angle: angle)
    }

    public var body: some View {
        gradient.primaryColor
    }
}

public typealias AngularGradient = _OpenPeachAngularGradient

// MARK: - EllipticalGradient

public struct _OpenPeachEllipticalGradient: View, ShapeStyle, Equatable, Hashable, Sendable {
    public let gradient: Gradient
    public let center: UnitPoint
    public let startRadiusFraction: CGFloat
    public let endRadiusFraction: CGFloat

    public init(
        gradient: Gradient,
        center: UnitPoint = .center,
        startRadiusFraction: CGFloat = 0,
        endRadiusFraction: CGFloat = 0.5
    ) {
        self.gradient = gradient
        self.center = center
        self.startRadiusFraction = startRadiusFraction
        self.endRadiusFraction = endRadiusFraction
    }

    public init(
        colors: [Color],
        center: UnitPoint = .center,
        startRadiusFraction: CGFloat = 0,
        endRadiusFraction: CGFloat = 0.5
    ) {
        self.init(
            gradient: Gradient(colors: colors),
            center: center,
            startRadiusFraction: startRadiusFraction,
            endRadiusFraction: endRadiusFraction
        )
    }

    public init(
        stops: [Gradient.Stop],
        center: UnitPoint = .center,
        startRadiusFraction: CGFloat = 0,
        endRadiusFraction: CGFloat = 0.5
    ) {
        self.init(
            gradient: Gradient(stops: stops),
            center: center,
            startRadiusFraction: startRadiusFraction,
            endRadiusFraction: endRadiusFraction
        )
    }

    public var body: some View {
        gradient.primaryColor
    }
}

public typealias EllipticalGradient = _OpenPeachEllipticalGradient

// MARK: - ShapeStyle Extensions (Material, Hierarchical, Semantic, AnyShapeStyle)

public typealias AnyShapeStyle = _OpenPeachAnyShapeStyle

public struct _OpenPeachAnyShapeStyle: ShapeStyle, @unchecked Sendable {
    internal let base: any ShapeStyle

    public init<S: ShapeStyle>(_ style: S) {
        self.base = style
    }
}

public struct SeparatorShapeStyle: ShapeStyle, Equatable, Hashable, Sendable {
    public init() {}
}

public struct FillShapeStyle: ShapeStyle, Equatable, Hashable, Sendable {
    public init() {}
    public var primary: FillShapeStyle { self }
    public var secondary: FillShapeStyle { self }
    public var tertiary: FillShapeStyle { self }
    public var quaternary: FillShapeStyle { self }
    public var quinary: FillShapeStyle { self }
}

public extension ShapeStyle where Self == SeparatorShapeStyle {
    static var separator: SeparatorShapeStyle { SeparatorShapeStyle() }
}

public extension ShapeStyle where Self == FillShapeStyle {
    static var fill: FillShapeStyle { FillShapeStyle() }
}

public extension ShapeStyle {
    func blendMode(_ mode: BlendMode) -> AnyShapeStyle {
        _ = mode
        return AnyShapeStyle(self)
    }
}

public typealias Material = _OpenPeachMaterial

public struct _OpenPeachMaterial: ShapeStyle, Equatable, Hashable, Sendable {
    public enum Kind: String, Equatable, Hashable, Sendable {
        case ultraThin
        case thin
        case regular
        case thick
        case ultraThick
        case bar
    }

    public let kind: Kind

    public init(kind: Kind) {
        self.kind = kind
    }

    public static let ultraThinMaterial = Material(kind: .ultraThin)
    public static let thinMaterial = Material(kind: .thin)
    public static let regularMaterial = Material(kind: .regular)
    public static let thickMaterial = Material(kind: .thick)
    public static let ultraThickMaterial = Material(kind: .ultraThick)
    public static let bar = Material(kind: .bar)

    public static let ultraThin = ultraThinMaterial
    public static let thin = thinMaterial
    public static let regular = regularMaterial
    public static let thick = thickMaterial
    public static let ultraThick = ultraThickMaterial

    internal var resolvedUIColor: UIColor {
        backdropTintColor
    }

    /// Calibrated Gaussian backdrop blur sigma (points) matching iOS 27.2 system materials.
    public var backdropBlurSigma: CGFloat {
        switch kind {
        case .ultraThin: return 12
        case .thin: return 28
        case .regular: return 24
        case .thick: return 26
        case .ultraThick: return 30
        case .bar: return 24
        }
    }

    /// Adaptive backdrop tint overlay color matching iOS 27.2 light/dark appearance.
    internal var backdropTintColor: UIColor {
        switch kind {
        case .ultraThin:
            return UIColor { traits in
                traits.userInterfaceStyle == .dark
                    ? UIColor(red: 66.0 / 255.0, green: 66.0 / 255.0, blue: 70.0 / 255.0, alpha: 0.50)
                    : UIColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 0.24)
            }
        case .thin:
            return UIColor { traits in
                traits.userInterfaceStyle == .dark
                    ? UIColor(red: 50.0 / 255.0, green: 50.0 / 255.0, blue: 54.0 / 255.0, alpha: 0.60)
                    : UIColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 0.38)
            }
        case .regular:
            return UIColor { traits in
                traits.userInterfaceStyle == .dark
                    ? UIColor(red: 46.0 / 255.0, green: 46.0 / 255.0, blue: 52.0 / 255.0, alpha: 0.77)
                    : UIColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 0.54)
            }
        case .thick:
            return UIColor { traits in
                traits.userInterfaceStyle == .dark
                    ? UIColor(red: 31.0 / 255.0, green: 31.0 / 255.0, blue: 33.0 / 255.0, alpha: 0.85)
                    : UIColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 0.70)
            }
        case .ultraThick:
            return UIColor { traits in
                traits.userInterfaceStyle == .dark
                    ? UIColor(red: 34.0 / 255.0, green: 34.0 / 255.0, blue: 36.0 / 255.0, alpha: 0.87)
                    : UIColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 0.84)
            }
        case .bar:
            return UIColor { traits in
                traits.userInterfaceStyle == .dark
                    ? UIColor(red: 32.0 / 255.0, green: 32.0 / 255.0, blue: 38.0 / 255.0, alpha: 0.78)
                    : UIColor(red: 248.0 / 255.0, green: 248.0 / 255.0, blue: 248.0 / 255.0, alpha: 0.78)
            }
        }
    }

    /// System materials use frosted backdrop blur + tint without Liquid Glass specular sheen.
    public var glassSpecularOpacity: CGFloat { 0 }
}

public typealias BackgroundStyle = _OpenPeachBackgroundStyle

public struct _OpenPeachBackgroundStyle: ShapeStyle, Equatable, Hashable, Sendable {
    public init() {}

    public var primary: BackgroundStyle { BackgroundStyle() }
    public var secondary: BackgroundStyle { BackgroundStyle() }
    public var tertiary: BackgroundStyle { BackgroundStyle() }
    public var quaternary: BackgroundStyle { BackgroundStyle() }
}

public typealias ForegroundStyle = _OpenPeachForegroundStyle

public struct _OpenPeachForegroundStyle: ShapeStyle, Equatable, Hashable, Sendable {
    public init() {}
}

public typealias TintShapeStyle = _OpenPeachTintShapeStyle

public struct _OpenPeachTintShapeStyle: ShapeStyle, Equatable, Hashable, Sendable {
    public init() {}
}

public extension ShapeStyle where Self == Material {
    static var ultraThinMaterial: Material { .ultraThinMaterial }
    static var thinMaterial: Material { .thinMaterial }
    static var regularMaterial: Material { .regularMaterial }
    static var thickMaterial: Material { .thickMaterial }
    static var ultraThickMaterial: Material { .ultraThickMaterial }
    static var bar: Material { .bar }
}

public extension ShapeStyle where Self == HierarchicalShapeStyle {
    static var tertiary: HierarchicalShapeStyle { .tertiary }
    static var quaternary: HierarchicalShapeStyle { .quaternary }
}

public extension ShapeStyle where Self == BackgroundStyle {
    static var background: BackgroundStyle { BackgroundStyle() }
}

public extension ShapeStyle where Self == ForegroundStyle {
    static var foreground: ForegroundStyle { ForegroundStyle() }
}

public extension ShapeStyle where Self == TintShapeStyle {
    static var tint: TintShapeStyle { TintShapeStyle() }
}

public extension ShapeStyle where Self == Color {
    static var accent: Color { .accentColor }
}

@MainActor
public extension ShapeStyle where Self == LinearGradient {
    static func linearGradient(
        _ gradient: Gradient,
        startPoint: UnitPoint,
        endPoint: UnitPoint
    ) -> LinearGradient {
        LinearGradient(gradient: gradient, startPoint: startPoint, endPoint: endPoint)
    }

    static func linearGradient(
        colors: [Color],
        startPoint: UnitPoint,
        endPoint: UnitPoint
    ) -> LinearGradient {
        LinearGradient(colors: colors, startPoint: startPoint, endPoint: endPoint)
    }

    static func linearGradient(
        stops: [Gradient.Stop],
        startPoint: UnitPoint,
        endPoint: UnitPoint
    ) -> LinearGradient {
        LinearGradient(stops: stops, startPoint: startPoint, endPoint: endPoint)
    }
}

@MainActor
public extension ShapeStyle where Self == RadialGradient {
    static func radialGradient(
        _ gradient: Gradient,
        center: UnitPoint,
        startRadius: CGFloat,
        endRadius: CGFloat
    ) -> RadialGradient {
        RadialGradient(gradient: gradient, center: center, startRadius: startRadius, endRadius: endRadius)
    }

    static func radialGradient(
        colors: [Color],
        center: UnitPoint,
        startRadius: CGFloat,
        endRadius: CGFloat
    ) -> RadialGradient {
        RadialGradient(colors: colors, center: center, startRadius: startRadius, endRadius: endRadius)
    }
}

@MainActor
public extension ShapeStyle where Self == AngularGradient {
    static func angularGradient(
        _ gradient: Gradient,
        center: UnitPoint,
        startAngle: Angle,
        endAngle: Angle
    ) -> AngularGradient {
        AngularGradient(gradient: gradient, center: center, startAngle: startAngle, endAngle: endAngle)
    }

    static func conicGradient(
        _ gradient: Gradient,
        center: UnitPoint,
        angle: Angle = .zero
    ) -> AngularGradient {
        AngularGradient(gradient: gradient, center: center, angle: angle)
    }
}

public extension ShapeStyle {
    func opacity(_ opacity: Double) -> Color {
        Color(_resolveShapeStyleColor(self, fallback: .label).withAlphaComponent(CGFloat(opacity)))
    }
}

// MARK: - Liquid Glass (iOS 26.0+ / iOS 27.2)

public typealias Glass = _OpenPeachGlass

public struct _OpenPeachGlass: Equatable, Hashable, Sendable {
    public enum Variant: String, Equatable, Hashable, Sendable {
        case regular
        case clear
        case identity
    }

    public let variant: Variant
    public var tintColor: Color?
    public var isInteractive: Bool

    public init(variant: Variant = .regular, tintColor: Color? = nil, isInteractive: Bool = false) {
        self.variant = variant
        self.tintColor = tintColor
        self.isInteractive = isInteractive
    }

    public static let regular = Glass(variant: .regular)
    public static let clear = Glass(variant: .clear)
    public static let identity = Glass(variant: .identity)

    public func tint(_ color: Color?) -> Glass {
        var copy = self
        copy.tintColor = color
        return copy
    }

    public func interactive(_ isEnabled: Bool = true) -> Glass {
        var copy = self
        copy.isInteractive = isEnabled
        return copy
    }

    /// Calibrated Gaussian backdrop blur sigma (points) matching iOS 27.2 Liquid Glass.
    public var backdropBlurSigma: CGFloat {
        switch variant {
        case .regular: return 12
        case .clear: return 6
        case .identity: return 0
        }
    }

    /// Calibrated top specular sheen opacity (0..1) matching iOS 27.2 Liquid Glass.
    public var glassSpecularOpacity: CGFloat {
        switch variant {
        case .regular: return 0.42
        case .clear: return 0.30
        case .identity: return 0
        }
    }

    /// Resolved backdrop tint color for this Liquid Glass configuration.
    internal var resolvedBackdropTintColor: UIColor? {
        switch variant {
        case .identity:
            return nil
        case .regular, .clear:
            let defaultAlpha: CGFloat = (variant == .regular) ? 0.90 : 0.45
            if let tint = tintColor {
                let ui = tint.uiColor
                return UIColor { traits in
                    let resolved = ui.resolvedColor(with: traits)
                    let existingAlpha = resolved.cgColor.alpha
                    if existingAlpha < 0.99 {
                        return resolved
                    }
                    if traits.userInterfaceStyle == .dark && variant == .regular {
                        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 1
                        resolved.getRed(&r, green: &g, blue: &b, alpha: &a)
                        return UIColor(
                            red: min(1.0, r + 8.0 / 255.0),
                            green: min(1.0, g + 9.0 / 255.0),
                            blue: min(1.0, b + 4.0 / 255.0),
                            alpha: defaultAlpha
                        )
                    }
                    return resolved.withAlphaComponent(defaultAlpha)
                }
            }
            if variant == .clear {
                return UIColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 0.105)
            }
            return UIColor { traits in
                traits.userInterfaceStyle == .dark
                    ? UIColor(red: 120.0 / 255.0, green: 120.0 / 255.0, blue: 120.0 / 255.0, alpha: 0.40)
                    : UIColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 0.35)
            }
        }
    }
}

public struct GlassEffectContainer<Content: View>: View {
    public let spacing: CGFloat?
    public let content: Content

    @MainActor
    public init(spacing: CGFloat? = nil, @ViewBuilder content: () -> Content) {
        self.spacing = spacing
        self.content = content()
    }

    public var body: some View {
        content
    }
}

public struct GlassButtonStyle: ButtonStyle, Sendable {
    public init() {}
    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .glassEffect(.regular.interactive(), in: Capsule())
    }
}

public struct GlassProminentButtonStyle: ButtonStyle, Sendable {
    public init() {}
    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .glassEffect(.regular.tint(.accentColor).interactive(), in: Capsule())
    }
}

public extension ButtonStyle where Self == GlassButtonStyle {
    static var glass: GlassButtonStyle { .init() }
}

public extension ButtonStyle where Self == GlassProminentButtonStyle {
    static var glassProminent: GlassProminentButtonStyle { .init() }
}
