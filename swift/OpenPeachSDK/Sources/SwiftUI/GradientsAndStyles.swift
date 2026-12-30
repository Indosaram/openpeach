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

    /// Gaussian blur in points that turns a black and white edge into the ramp an iOS 27.2 simulator shows
    /// behind the material. `thick` lets too little through to measure and takes `regular`'s.
    public var backdropBlurSigma: CGFloat {
        switch kind {
        case .ultraThin: return 22
        case .thin: return 27.5
        case .regular, .thick, .ultraThick: return 30
        case .bar: return 12
        }
    }

    /// The straight line closest to what the material makes of 17 greys, read from the screen of an iOS 27.2
    /// simulator. The painters know the measured curves behind these tints: `backdrop-materials.ts` has a row for each.
    internal var backdropTintColor: UIColor {
        let light: (level: CGFloat, alpha: CGFloat)
        let dark: (level: CGFloat, alpha: CGFloat)
        switch kind {
        case .ultraThin: (light, dark) = ((235, 0.38), (66, 0.43))
        case .thin: (light, dark) = ((243, 0.61), (48, 0.64))
        case .regular: (light, dark) = ((248, 0.79), (47, 0.82))
        case .thick, .ultraThick: (light, dark) = ((247, 0.94), (37, 0.98))
        case .bar: (light, dark) = ((255, 0.8), (49, 0.78))
        }
        return UIColor { traits in
            let tint = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(white: tint.level / 255, alpha: tint.alpha)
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
    static var primary: HierarchicalShapeStyle { .primary }
    static var secondary: HierarchicalShapeStyle { .secondary }
    static var tertiary: HierarchicalShapeStyle { .tertiary }
    static var quaternary: HierarchicalShapeStyle { .quaternary }
    static var quinary: HierarchicalShapeStyle { HierarchicalShapeStyle(level: 4) }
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

    /// Gaussian blur in points closest to the ramp a black and white edge makes behind the glass, on the screen of
    /// an iOS 27.2 simulator. Clear glass keeps the edge sharp.
    public var backdropBlurSigma: CGFloat {
        switch variant {
        case .regular: return 16.5
        case .clear: return 0.5
        case .identity: return 0
        }
    }

    /// Tells the painters that a surface is glass, not a material. They have the measured light on its edge; a painter
    /// without it draws a sheen of this opacity.
    public var glassSpecularOpacity: CGFloat {
        switch variant {
        case .regular: return 0.42
        case .clear: return 0.30
        case .identity: return 0
        }
    }

    /// Makes `layer` this glass, or no glass for `identity`.
    @MainActor
    internal func _apply(to layer: CALayer, colorScheme: ColorScheme) {
        let traits = UITraitCollection(userInterfaceStyle: colorScheme == .dark ? .dark : .light)
        let tint = resolvedBackdropTintColor?.resolvedColor(with: traits).cgColor
        // Setting a field sends it again, also when it is the same.
        if layer.backdropBlurSigma != backdropBlurSigma { layer.backdropBlurSigma = backdropBlurSigma }
        if layer.backdropTint != tint { layer.backdropTint = tint }
        if layer.glassSpecularOpacity != glassSpecularOpacity { layer.glassSpecularOpacity = glassSpecularOpacity }
    }

    /// The glass of a sheet of half height: in light mode black, 102 and 204 behind it become 133, 183 and 231 in an
    /// iOS 27.2 simulator, where `regular` of that size makes 136, 190 and 237.
    @MainActor
    internal static func _applySheet(to layer: CALayer, colorScheme: ColorScheme) {
        regular._apply(to: layer, colorScheme: colorScheme)
        if colorScheme != .dark { layer.backdropTint = UIColor(white: 1, alpha: 0.52).cgColor }
    }

    /// Resolved backdrop tint color for this Liquid Glass configuration.
    internal var resolvedBackdropTintColor: UIColor? {
        switch variant {
        case .identity:
            return nil
        case .regular, .clear:
            if let tint = tintColor {
                let ui = tint.uiColor
                return UIColor { traits in
                    let resolved = ui.resolvedColor(with: traits)
                    let existingAlpha = resolved.cgColor.alpha
                    if existingAlpha < 0.99 {
                        return resolved
                    }
                    // Clear glass with the system blue or red over black, grey and white, in the same simulator.
                    guard variant == .regular else { return resolved.withAlphaComponent(0.77) }
                    // What is left of a black and white ground behind blue glass in an iOS 27.2 simulator is a tenth
                    // in light mode and a twentieth in dark mode.
                    return resolved.withAlphaComponent(traits.userInterfaceStyle == .dark ? 0.95 : 0.9)
                }
            }
            // The straight lines closest to 17 greys behind the glass, as for materials.
            if variant == .clear {
                return UIColor(white: 1, alpha: 0.2)
            }
            return UIColor { traits in
                traits.userInterfaceStyle == .dark
                    ? UIColor(white: 119 / 255, alpha: 0.4)
                    : UIColor(white: 254 / 255, alpha: 0.53)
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
