import CoreGraphics
import Foundation
import QuartzCore
import UIKit

// MARK: - Color & ShapeStyle

public protocol ShapeStyle {}

public struct ShadowStyle: Equatable, Hashable, Sendable {
    public enum Kind: Equatable, Hashable, Sendable {
        case drop
        case inner
    }
    public let kind: Kind
    public let color: Color
    public let radius: CGFloat
    public let x: CGFloat
    public let y: CGFloat

    public static func drop(
        color: Color = Color(.sRGBLinear, white: 0, opacity: 0.33),
        radius: CGFloat,
        x: CGFloat = 0,
        y: CGFloat = 0
    ) -> ShadowStyle {
        ShadowStyle(kind: .drop, color: color, radius: radius, x: x, y: y)
    }

    public static func inner(
        color: Color = Color(.sRGBLinear, white: 0, opacity: 0.55),
        radius: CGFloat,
        x: CGFloat = 0,
        y: CGFloat = 0
    ) -> ShadowStyle {
        ShadowStyle(kind: .inner, color: color, radius: radius, x: x, y: y)
    }
}

public extension ShapeStyle {
    func shadow(_ style: ShadowStyle) -> AnyShapeStyle {
        _ = style
        return AnyShapeStyle(self)
    }
}

public extension ShapeStyle where Self == AnyShapeStyle {
    static func shadow(_ style: ShadowStyle) -> AnyShapeStyle {
        _ = style
        return AnyShapeStyle(Color.clear)
    }
}

public struct AnyGradient: ShapeStyle, Equatable, Hashable, Sendable {
    public let color: Color
    public init(_ color: Color) {
        self.color = color
    }
}

public extension UIColor {
    convenience init(_ color: Color) {
        let resolved = color.uiColor
        let light = resolved.resolvedColor(with: UITraitCollection(userInterfaceStyle: .light))
        if light == resolved.resolvedColor(with: UITraitCollection(userInterfaceStyle: .dark)) {
            // One color for every appearance stays comparable with others made from the same value.
            self.init(cgColor: light.cgColor)
        } else {
            self.init { traits in resolved.resolvedColor(with: traits) }
        }
    }
}

public struct Color: ShapeStyle, Equatable, Hashable, Sendable {
    public typealias Body = Never

    public enum RGBColorSpace: Equatable, Hashable, Sendable {
        case sRGB
        case sRGBLinear
        case displayP3
    }

    public let uiColor: UIColor

    public init(_ uiColor: UIColor) {
        self.uiColor = uiColor
    }

    public init(uiColor: UIColor) {
        self.uiColor = uiColor
    }

    public var gradient: AnyGradient {
        AnyGradient(self)
    }

    public init(_ name: String, bundle: Bundle? = nil) {
        _ = bundle
        self.uiColor = UIColor._openPeachResolveNamedColor(name) ?? .label
    }

    public init(_ resource: ColorResource) {
        self.uiColor = resource._openPeachColor
            ?? UIColor._openPeachResolveNamedColor(resource.name)
            ?? .label
    }

    public init(cgColor: CGColor) {
        self.uiColor = UIColor(cgColor: cgColor)
    }

    public init(red: Double, green: Double, blue: Double, opacity: Double = 1.0) {
        self.uiColor = UIColor(
            red: CGFloat(red),
            green: CGFloat(green),
            blue: CGFloat(blue),
            alpha: CGFloat(opacity)
        )
    }

    public init(_ colorSpace: RGBColorSpace, red: Double, green: Double, blue: Double, opacity: Double = 1.0) {
        _ = colorSpace
        self.init(red: red, green: green, blue: blue, opacity: opacity)
    }

    public init(white: Double, opacity: Double = 1.0) {
        self.uiColor = UIColor(white: CGFloat(white), alpha: CGFloat(opacity))
    }

    public init(_ colorSpace: RGBColorSpace, white: Double, opacity: Double = 1.0) {
        _ = colorSpace
        self.init(white: white, opacity: opacity)
    }

    public init(hue: Double, saturation: Double, brightness: Double, opacity: Double = 1.0) {
        self.uiColor = UIColor(
            hue: CGFloat(hue),
            saturation: CGFloat(saturation),
            brightness: CGFloat(brightness),
            alpha: CGFloat(opacity)
        )
    }

    public var body: Never { fatalError("Color is a primitive view") }

    public func opacity(_ opacity: Double) -> Color {
        Color(uiColor.withAlphaComponent(CGFloat(opacity)))
    }

    public var hex: String {
        let comps = uiColor.cgColor.extendedSRGBComponents
        let r = Int((max(0, min(1, comps.count > 0 ? comps[0] : 0)) * 255).rounded())
        let g = Int((max(0, min(1, comps.count > 1 ? comps[1] : 0)) * 255).rounded())
        let b = Int((max(0, min(1, comps.count > 2 ? comps[2] : 0)) * 255).rounded())
        return String(format: "#%02X%02X%02X", r, g, b)
    }

    public static let red = Color(.systemRed)
    public static let orange = Color(.systemOrange)
    public static let yellow = Color(.systemYellow)
    public static let green = Color(.systemGreen)
    public static let mint = Color(.systemMint)
    public static let teal = Color(.systemTeal)
    public static let cyan = Color(.systemCyan)
    public static let blue = Color(.systemBlue)
    public static let indigo = Color(.systemIndigo)
    public static let purple = Color(.systemPurple)
    public static let pink = Color(.systemPink)
    public static let brown = Color(.systemBrown)
    public static let white = Color(.white)
    public static let gray = Color(.systemGray)
    public static let black = Color(.black)
    public static let clear = Color(.clear)
    public static let primary = Color(.label)
    public static let secondary = Color(.secondaryLabel)
    public static let accentColor = Color(.systemBlue)
}

public typealias HierarchicalShapeStyle = _OpenPeachHierarchicalShapeStyle

public struct _OpenPeachHierarchicalShapeStyle: ShapeStyle, Sendable {
    public let level: Int
    public static let primary = HierarchicalShapeStyle(level: 0)
    public static let secondary = HierarchicalShapeStyle(level: 1)
    public static let tertiary = HierarchicalShapeStyle(level: 2)
    public static let quaternary = HierarchicalShapeStyle(level: 3)
}

public extension ShapeStyle where Self == Color {
    static var red: Color { .red }
    static var orange: Color { .orange }
    static var yellow: Color { .yellow }
    static var green: Color { .green }
    static var mint: Color { .mint }
    static var teal: Color { .teal }
    static var cyan: Color { .cyan }
    static var blue: Color { .blue }
    static var indigo: Color { .indigo }
    static var purple: Color { .purple }
    static var pink: Color { .pink }
    static var brown: Color { .brown }
    static var white: Color { .white }
    static var gray: Color { .gray }
    static var black: Color { .black }
    static var clear: Color { .clear }
}

/// A level below the primary style. By itself it has the value of a label color; after another foreground style it is
/// a share of that style. `_OpenPeachRenderContext.foreground(_:)` decides.
internal final class _HierarchicalColor: UIColor, @unchecked Sendable {
    /// Measured in an iOS 27.2 simulator, in light and dark mode: what remains of the color set around the level.
    private static let shares: [CGFloat] = [1, 0.5, 0.25, 0.18, 0.18]
    let share: CGFloat

    init(level: Int) {
        let level = min(max(level, 0), Self.shares.count - 1)
        share = Self.shares[level]
        super.init(dynamicProvider: { traits in
            switch level {
            case 0: return UIColor.label.resolvedColor(with: traits)
            case 1: return UIColor.secondaryLabel.resolvedColor(with: traits)
            case 2: return UIColor.tertiaryLabel.resolvedColor(with: traits)
            case 3: return UIColor.quaternaryLabel.resolvedColor(with: traits)
            default: return UIColor.quaternaryLabel.resolvedColor(with: traits)._faded(by: 0.5)
            }
        })
    }
}

extension UIColor {
    internal func _lightened(by amount: CGFloat) -> UIColor {
        var (red, green, blue, alpha): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        return UIColor(red: min(1, red + amount), green: min(1, green + amount), blue: min(1, blue + amount), alpha: alpha)
    }

    internal func _faded(by share: CGFloat) -> UIColor {
        UIColor { traits in
            let color = self.resolvedColor(with: traits)
            return color.withAlphaComponent(color.cgColor.alpha * share)
        }
    }

    /// The color of `Divider` and `ShapeStyle.separator`, measured in an iOS 27.2 simulator. UIKit's own is lighter.
    internal static let _separatorStyle = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 84 / 255, green: 84 / 255, blue: 88 / 255, alpha: 0.6)
            : UIColor(red: 60 / 255, green: 60 / 255, blue: 67 / 255, alpha: 0.29)
    }
}

extension _OpenPeachRenderContext {
    /// The color to draw for `color`: a hierarchical one depends on the foreground style around it.
    func foreground(_ color: UIColor, isText: Bool = false) -> UIColor {
        guard let level = color as? _HierarchicalColor else { return color }
        if let foregroundBase { return foregroundBase._faded(by: level.share) }
        // Measured the same way: in a list, texts take a share of the label color, and images and shapes do not.
        return isText && inListOrForm ? UIColor.label._faded(by: level.share) : level
    }

    mutating func setForeground(_ color: UIColor) {
        foregroundColor = foreground(color)
        hasExplicitForegroundColor = true
        if !(color is _HierarchicalColor) { foregroundBase = color }
    }
}

internal func _resolveShapeStyleColor(_ style: any ShapeStyle, fallback: UIColor = .label) -> UIColor {
    if let color = style as? Color {
        return color.uiColor
    }
    if let hierarchical = style as? HierarchicalShapeStyle {
        return _HierarchicalColor(level: hierarchical.level)
    }
    if style is SeparatorShapeStyle { return ._separatorStyle }
    if let material = style as? Material {
        return material.resolvedUIColor
    }
    if let anyGrad = style as? AnyGradient {
        return anyGrad.color.uiColor
    }
    if let gradient = style as? Gradient {
        return gradient.primaryColor.uiColor
    }
    if let linear = style as? LinearGradient {
        return linear.gradient.primaryColor.uiColor
    }
    if let radial = style as? RadialGradient {
        return radial.gradient.primaryColor.uiColor
    }
    if let angular = style as? AngularGradient {
        return angular.gradient.primaryColor.uiColor
    }
    if let elliptical = style as? EllipticalGradient {
        return elliptical.gradient.primaryColor.uiColor
    }
    if let erased = style as? AnyShapeStyle {
        return _resolveShapeStyleColor(erased.base, fallback: fallback)
    }
    if style is BackgroundStyle {
        return .systemBackground
    }
    if style is ForegroundStyle {
        return .label
    }
    if style is TintShapeStyle {
        return .systemBlue
    }
    return fallback
}

// MARK: - Font

public struct Font: Equatable, Hashable, Sendable {
    public enum TextStyle: CaseIterable, Equatable, Hashable, Sendable {
        case largeTitle
        case title
        case title2
        case title3
        case headline
        case subheadline
        case body
        case callout
        case footnote
        case caption
        case caption2
    }

    public enum Weight: Equatable, Hashable, Sendable {
        case ultraLight, thin, light, regular, medium, semibold, bold, heavy, black

        public var uiWeight: UIFont.Weight {
            switch self {
            case .ultraLight: return .ultraLight
            case .thin: return .thin
            case .light: return .light
            case .regular: return .regular
            case .medium: return .medium
            case .semibold: return .semibold
            case .bold: return .bold
            case .heavy: return .heavy
            case .black: return .black
            }
        }
    }

    public enum Design: Equatable, Hashable, Sendable {
        case `default`, serif, rounded, monospaced
    }

    public var size: CGFloat
    public var weight: Weight
    public var design: Design
    public var isItalic: Bool
    public var isMonospacedDigit: Bool
    public var defaultLineSpacing: CGFloat
    public var customName: String?
    /// The text style whose Dynamic Type sizes this font follows. Nil for a size that stays as it is.
    internal var scalesWith: TextStyle?

    internal init(size: CGFloat, weight: Weight, defaultLineSpacing: CGFloat, scalesWith: TextStyle) {
        self.init(size: size, weight: weight, defaultLineSpacing: defaultLineSpacing)
        self.scalesWith = scalesWith
    }

    public init(
        size: CGFloat = 17,
        weight: Weight = .regular,
        design: Design = .default,
        isItalic: Bool = false,
        isMonospacedDigit: Bool = false,
        defaultLineSpacing: CGFloat = 0,
        customName: String? = nil
    ) {
        self.size = size
        self.weight = weight
        self.design = design
        self.isItalic = isItalic
        self.isMonospacedDigit = isMonospacedDigit
        self.defaultLineSpacing = defaultLineSpacing
        self.customName = customName
    }

    public var uiFont: UIFont {
        if let customName, !customName.isEmpty {
            return UIFont._openPeachCustomFont(
                name: customName, size: size, weight: weight.uiWeight, isItalic: isItalic,
                isMonospacedDigit: isMonospacedDigit)
        }
        if design == .monospaced {
            return UIFont.monospacedSystemFont(ofSize: size, weight: weight.uiWeight)
        }
        if isMonospacedDigit {
            return UIFont.monospacedDigitSystemFont(ofSize: size, weight: weight.uiWeight)
        }
        if isItalic {
            return UIFont.italicSystemFont(ofSize: size)
        }
        return UIFont.systemFont(ofSize: size, weight: weight.uiWeight)
    }

    public static let largeTitle = Font(size: 34, weight: .regular, defaultLineSpacing: 0.43, scalesWith: .largeTitle)
    public static let title = Font(size: 28, weight: .regular, defaultLineSpacing: 0.59, scalesWith: .title)
    public static let title2 = Font(size: 22, weight: .regular, defaultLineSpacing: 1.75, scalesWith: .title2)
    public static let title3 = Font(size: 20, weight: .regular, defaultLineSpacing: 1.13, scalesWith: .title3)
    public static let headline = Font(size: 17, weight: .semibold, defaultLineSpacing: 1.71, scalesWith: .headline)
    public static let subheadline = Font(size: 15, weight: .regular, defaultLineSpacing: 2.10, scalesWith: .subheadline)
    public static let body = Font(size: 17, weight: .regular, defaultLineSpacing: 1.71, scalesWith: .body)
    public static let callout = Font(size: 16, weight: .regular, defaultLineSpacing: 1.91, scalesWith: .callout)
    public static let footnote = Font(size: 13, weight: .regular, defaultLineSpacing: 2.49, scalesWith: .footnote)
    public static let caption = Font(size: 12, weight: .regular, defaultLineSpacing: 1.67, scalesWith: .caption)
    public static let caption2 = Font(size: 11, weight: .regular, defaultLineSpacing: 0, scalesWith: .caption2)

    public static func system(
        size: CGFloat,
        weight: Weight = .regular,
        design: Design = .default
    ) -> Font {
        Font(size: size, weight: weight, design: design)
    }

    public static func custom(_ name: String, size: CGFloat) -> Font {
        custom(name, size: size, relativeTo: .body)
    }

    public static func custom(_ name: String, fixedSize: CGFloat) -> Font {
        Font(size: fixedSize, customName: name)
    }

    public static func custom(_ name: String, size: CGFloat, relativeTo textStyle: Font.TextStyle) -> Font {
        var font = Font(size: size, customName: name)
        font.scalesWith = textStyle
        return font
    }

    public func bold() -> Font {
        var copy = self
        copy.weight = .bold
        return copy
    }

    public func italic() -> Font {
        var copy = self
        copy.isItalic = true
        return copy
    }

    public func weight(_ weight: Weight) -> Font {
        var copy = self
        copy.weight = weight
        return copy
    }

    public func monospaced() -> Font {
        var copy = self
        copy.design = .monospaced
        return copy
    }

    public func monospacedDigit() -> Font {
        var copy = self
        copy.isMonospacedDigit = true
        return copy
    }
}

// MARK: - Geometry, Alignment, Edge & Visibility Types

public enum HorizontalAlignment: Equatable, Hashable, Sendable {
    case leading
    case center
    case trailing
}

public enum VerticalAlignment: Equatable, Hashable, Sendable {
    case top
    case center
    case bottom
    case firstTextBaseline
    case lastTextBaseline
}

public struct Alignment: Equatable, Hashable, Sendable {
    public var horizontal: HorizontalAlignment
    public var vertical: VerticalAlignment

    public init(horizontal: HorizontalAlignment, vertical: VerticalAlignment) {
        self.horizontal = horizontal
        self.vertical = vertical
    }

    public static let center = Alignment(horizontal: .center, vertical: .center)
    public static let leading = Alignment(horizontal: .leading, vertical: .center)
    public static let trailing = Alignment(horizontal: .trailing, vertical: .center)
    public static let top = Alignment(horizontal: .center, vertical: .top)
    public static let bottom = Alignment(horizontal: .center, vertical: .bottom)
    public static let topLeading = Alignment(horizontal: .leading, vertical: .top)
    public static let topTrailing = Alignment(horizontal: .trailing, vertical: .top)
    public static let bottomLeading = Alignment(horizontal: .leading, vertical: .bottom)
    public static let bottomTrailing = Alignment(horizontal: .trailing, vertical: .bottom)
}

public enum Edge: Int8, CaseIterable, Codable, Equatable, Hashable, Sendable {
    case top
    case leading
    case bottom
    case trailing

    public struct Set: OptionSet, Equatable, Hashable, Sendable {
        public let rawValue: Int
        public init(rawValue: Int) { self.rawValue = rawValue }

        public static let top = Set(rawValue: 1 << 0)
        public static let leading = Set(rawValue: 1 << 1)
        public static let bottom = Set(rawValue: 1 << 2)
        public static let trailing = Set(rawValue: 1 << 3)
        public static let horizontal: Set = [.leading, .trailing]
        public static let vertical: Set = [.top, .bottom]
        public static let all: Set = [.top, .leading, .bottom, .trailing]
    }
}

public enum HorizontalEdge: Int8, CaseIterable, Codable, Equatable, Hashable, Sendable {
    case leading
    case trailing

    public struct Set: OptionSet, Equatable, Hashable, Sendable {
        public let rawValue: Int8
        public init(rawValue: Int8) { self.rawValue = rawValue }

        public static let leading = Set(rawValue: 1 << 0)
        public static let trailing = Set(rawValue: 1 << 1)
        public static let all: Set = [.leading, .trailing]
    }
}

public enum VerticalEdge: Int8, CaseIterable, Codable, Equatable, Hashable, Sendable {
    case top
    case bottom

    public struct Set: OptionSet, Equatable, Hashable, Sendable {
        public let rawValue: Int8
        public init(rawValue: Int8) { self.rawValue = rawValue }

        public static let top = Set(rawValue: 1 << 0)
        public static let bottom = Set(rawValue: 1 << 1)
        public static let all: Set = [.top, .bottom]
    }
}

@dynamicMemberLookup
public struct ImageResource: Equatable, Hashable, Sendable {
    public let name: String

    public init(name: String, bundle: Bundle = .main) {
        _ = bundle
        self.name = name
    }

    public static subscript(dynamicMember name: String) -> ImageResource {
        ImageResource(name: name)
    }

    public subscript(dynamicMember name: String) -> ImageResource {
        ImageResource(name: "\(self.name)/\(name)")
    }
}

@dynamicMemberLookup
public struct ColorResource: Equatable, Hashable, Sendable {
    public let name: String
    public let _openPeachColor: UIColor?

    public init(name: String, bundle: Bundle = .main, _openPeachColor: UIColor? = nil) {
        _ = bundle
        self.name = name
        self._openPeachColor = _openPeachColor
    }

    public static func == (lhs: ColorResource, rhs: ColorResource) -> Bool {
        lhs.name == rhs.name
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(name)
    }

    public static subscript(dynamicMember name: String) -> ColorResource {
        ColorResource(name: name)
    }

    public subscript(dynamicMember name: String) -> ColorResource {
        ColorResource(name: "\(self.name)/\(name)")
    }
}

public struct EdgeInsets: Equatable, Hashable, Sendable {
    public var top: CGFloat
    public var leading: CGFloat
    public var bottom: CGFloat
    public var trailing: CGFloat

    public init(top: CGFloat = 0, leading: CGFloat = 0, bottom: CGFloat = 0, trailing: CGFloat = 0, _op: _OpenPeachInitTag = .init()) {
        _ = _op
        self.top = top
        self.leading = leading
        self.bottom = bottom
        self.trailing = trailing
    }
}

public enum Axis: Int8, CaseIterable, Equatable, Hashable, Sendable {
    case horizontal
    case vertical

    public struct Set: OptionSet, Equatable, Hashable, Sendable {
        public let rawValue: Int
        public init(rawValue: Int) { self.rawValue = rawValue }

        public static let horizontal = Set(rawValue: 1 << 0)
        public static let vertical = Set(rawValue: 1 << 1)
    }
}

public enum Visibility: String, Equatable, Hashable, Sendable {
    case automatic
    case visible
    case hidden
}

public enum CoordinateSpace: Equatable, Hashable, @unchecked Sendable {
    case global
    case local
    case named(AnyHashable)

    public static let scrollView: CoordinateSpace = .named("scrollView")
    public static func scrollView(axis: Axis) -> CoordinateSpace {
        _ = axis
        return .named("scrollView")
    }
}

public enum ScrollTransitionPhase: Equatable, Hashable, Sendable {
    case topLeading
    case identity
    case bottomTrailing

    public var isIdentity: Bool { self == .identity }
    public var value: Double {
        switch self {
        case .topLeading: return -1
        case .identity: return 0
        case .bottomTrailing: return 1
        }
    }
}

public struct ScenePadding: Equatable, Hashable, Sendable {
    public static let minimum = ScenePadding()
    public static let navigationBar = ScenePadding()
    public init() {}
}

public struct TextInputAutocapitalization: Equatable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let never = TextInputAutocapitalization(rawValue: "never")
    public static let words = TextInputAutocapitalization(rawValue: "words")
    public static let sentences = TextInputAutocapitalization(rawValue: "sentences")
    public static let characters = TextInputAutocapitalization(rawValue: "characters")
}

public struct ToolbarRole: Equatable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let automatic = ToolbarRole(rawValue: "automatic")
    public static let navigationStack = ToolbarRole(rawValue: "navigationStack")
    public static let browser = ToolbarRole(rawValue: "browser")
    public static let editor = ToolbarRole(rawValue: "editor")
}

public struct ToolbarTitleDisplayMode: Equatable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let automatic = ToolbarTitleDisplayMode(rawValue: "automatic")
    public static let inline = ToolbarTitleDisplayMode(rawValue: "inline")
    public static let inlineLarge = ToolbarTitleDisplayMode(rawValue: "inlineLarge")
    public static let large = ToolbarTitleDisplayMode(rawValue: "large")
}

public struct ContentMarginPlacement: Equatable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let automatic = ContentMarginPlacement(rawValue: "automatic")
    public static let scrollContent = ContentMarginPlacement(rawValue: "scrollContent")
    public static let scrollIndicators = ContentMarginPlacement(rawValue: "scrollIndicators")
}

public struct HoverEffect: Equatable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let automatic = HoverEffect(rawValue: "automatic")
    public static let highlight = HoverEffect(rawValue: "highlight")
    public static let lift = HoverEffect(rawValue: "lift")
}

public protocol ScrollTargetBehavior: Sendable {}

public struct ViewAlignedScrollTargetBehavior: ScrollTargetBehavior, Equatable, Hashable, Sendable {
    public enum LimitBehavior: Equatable, Hashable, Sendable {
        case automatic
        case always
        case never
    }
    public init(limitBehavior: LimitBehavior = .automatic) { _ = limitBehavior }
}

public struct PagingScrollTargetBehavior: ScrollTargetBehavior, Equatable, Hashable, Sendable {
    public init() {}
}

public extension ScrollTargetBehavior where Self == ViewAlignedScrollTargetBehavior {
    static var viewAligned: ViewAlignedScrollTargetBehavior { ViewAlignedScrollTargetBehavior() }
    static func viewAligned(limitBehavior: ViewAlignedScrollTargetBehavior.LimitBehavior) -> ViewAlignedScrollTargetBehavior {
        ViewAlignedScrollTargetBehavior(limitBehavior: limitBehavior)
    }
}

public extension ScrollTargetBehavior where Self == PagingScrollTargetBehavior {
    static var paging: PagingScrollTargetBehavior { PagingScrollTargetBehavior() }
}

public enum TextAlignment: Equatable, Hashable, Sendable {
    case leading
    case center
    case trailing

    public var nsTextAlignment: NSTextAlignment {
        switch self {
        case .leading: return .left
        case .center: return .center
        case .trailing: return .right
        }
    }
}

public enum ContentMode: Equatable, Hashable, Sendable {
    case fit
    case fill
}

public struct _OpenPeachAngle: Equatable, Hashable, Comparable, AdditiveArithmetic, Sendable {
    public var radians: Double
    public var degrees: Double {
        get { radians * 180.0 / .pi }
        set { radians = newValue * .pi / 180.0 }
    }

    public init() { self.radians = 0 }
    public init(radians: Double) { self.radians = radians }
    public init(degrees: Double) { self.radians = degrees * .pi / 180.0 }

    public static func degrees(_ degrees: Double) -> _OpenPeachAngle { _OpenPeachAngle(degrees: degrees) }
    public static func radians(_ radians: Double) -> _OpenPeachAngle { _OpenPeachAngle(radians: radians) }
    public static let zero = _OpenPeachAngle(radians: 0)

    public static func < (lhs: _OpenPeachAngle, rhs: _OpenPeachAngle) -> Bool {
        lhs.radians < rhs.radians
    }

    public static prefix func - (angle: _OpenPeachAngle) -> _OpenPeachAngle {
        _OpenPeachAngle(radians: -angle.radians)
    }

    public static func + (lhs: _OpenPeachAngle, rhs: _OpenPeachAngle) -> _OpenPeachAngle {
        _OpenPeachAngle(radians: lhs.radians + rhs.radians)
    }

    public static func - (lhs: _OpenPeachAngle, rhs: _OpenPeachAngle) -> _OpenPeachAngle {
        _OpenPeachAngle(radians: lhs.radians - rhs.radians)
    }
}

public typealias Angle = _OpenPeachAngle

public struct UnitPoint: Equatable, Hashable, Sendable {
    public var x: CGFloat
    public var y: CGFloat

    public init(x: CGFloat, y: CGFloat) {
        self.x = x
        self.y = y
    }

    public static let zero = UnitPoint(x: 0, y: 0)
    public static let center = UnitPoint(x: 0.5, y: 0.5)
    public static let leading = UnitPoint(x: 0, y: 0.5)
    public static let trailing = UnitPoint(x: 1, y: 0.5)
    public static let top = UnitPoint(x: 0.5, y: 0)
    public static let bottom = UnitPoint(x: 0.5, y: 1)
    public static let topLeading = UnitPoint(x: 0, y: 0)
    public static let topTrailing = UnitPoint(x: 1, y: 0)
    public static let bottomLeading = UnitPoint(x: 0, y: 1)
    public static let bottomTrailing = UnitPoint(x: 1, y: 1)
}

public struct StrokeStyle: Equatable, Hashable, Sendable {
    public var lineWidth: CGFloat
    public var lineCap: CGLineCap
    public var lineJoin: CGLineJoin
    public var miterLimit: CGFloat
    public var dash: [CGFloat]
    public var dashPhase: CGFloat

    public init(
        lineWidth: CGFloat = 1,
        lineCap: CGLineCap = .butt,
        lineJoin: CGLineJoin = .miter,
        miterLimit: CGFloat = 10,
        dash: [CGFloat] = [],
        dashPhase: CGFloat = 0,
        _op: _OpenPeachInitTag = .init()
    ) {
        _ = _op
        self.lineWidth = lineWidth
        self.lineCap = lineCap
        self.lineJoin = lineJoin
        self.miterLimit = miterLimit
        self.dash = dash
        self.dashPhase = dashPhase
    }
}

public struct FillStyle: Equatable, Hashable, Sendable {
    public var isEOFilled: Bool
    public var isAntialiased: Bool

    public init(eoFill: Bool = false, antialiased: Bool = true, _op: _OpenPeachInitTag = .init()) {
        _ = _op
        self.isEOFilled = eoFill
        self.isAntialiased = antialiased
    }
}

// MARK: - ViewModifier & ModifiedContent

@MainActor
@preconcurrency
public protocol ViewModifier {
    associatedtype Body: View
    typealias Content = _ViewModifier_Content<Self>
    @ViewBuilder @MainActor @preconcurrency func body(content: Self.Content) -> Self.Body
}

public struct _ViewModifier_Content<Modifier: ViewModifier>: View {
    nonisolated internal init(_renderContent: @escaping @MainActor (_OpenPeachRenderContext) -> _RenderedNode) {
        self._renderContent = _renderContent
    }

    public typealias Body = Never
    internal let _renderContent: @MainActor (_OpenPeachRenderContext) -> _RenderedNode
    public var body: Never { fatalError("_ViewModifier_Content is a primitive view") }
}

public struct ModifiedContent<Content: View, Modifier: ViewModifier>: View {
    public typealias Body = Never
    public let content: Content
    public let modifier: Modifier

    public init(content: Content, modifier: Modifier) {
        self.content = content
        self.modifier = modifier
    }

    public var body: Never { fatalError("ModifiedContent is a primitive view") }
}

// MARK: - Built-in Modifier Storage Views

public struct _FrameModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let width: CGFloat?
    public let height: CGFloat?
    public let minWidth: CGFloat?
    public let idealWidth: CGFloat?
    public let maxWidth: CGFloat?
    public let minHeight: CGFloat?
    public let idealHeight: CGFloat?
    public let maxHeight: CGFloat?
    public let alignment: Alignment
    public var body: Never { fatalError() }
}

public struct _PaddingModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let insets: EdgeInsets
    public var body: Never { fatalError() }
}

public struct _BackgroundModifierView<Content: View, Background: View>: View {
    public typealias Body = Never
    public let content: Content
    internal let _background: Background
    public let alignment: Alignment
    /// Where the background reaches the border of the safe area, it goes on to the edge of the screen.
    internal var ignoredEdges: Edge.Set = []
    public init(content: Content, background: Background, alignment: Alignment) {
        self.content = content
        self._background = background
        self.alignment = alignment
    }
    public var body: Never { fatalError() }
}

public struct _OverlayModifierView<Content: View, Overlay: View>: View {
    public typealias Body = Never
    public let content: Content
    public let overlay: Overlay
    public let alignment: Alignment
    public var body: Never { fatalError() }
}

nonisolated public struct _ContextModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    internal let mutateContext: @MainActor (inout _OpenPeachRenderContext) -> Void
    /// The identity a `ScrollViewProxy` can scroll to, set by `id(_:)`.
    internal let scrollID: AnyHashable?

    nonisolated internal init(
        content: Content, scrollID: AnyHashable? = nil,
        mutateContext: @escaping @MainActor (inout _OpenPeachRenderContext) -> Void
    ) {
        self.content = content
        self.scrollID = scrollID
        self.mutateContext = mutateContext
    }

    public var body: Never { fatalError() }
}

public struct _TaggedView<Content: View, TagValue: Hashable>: View {
    public typealias Body = Never
    public let content: Content
    public let tagValue: TagValue
    public var body: Never { fatalError() }
}

extension CGAffineTransform {
    /// This transform around `anchor`, for a layer that applies transforms around its middle.
    internal func _about(_ anchor: UnitPoint, in size: CGSize) -> CGAffineTransform {
        let (x, y) = ((anchor.x - 0.5) * size.width, (anchor.y - 0.5) * size.height)
        return CGAffineTransform(translationX: -x, y: -y).concatenating(self).concatenating(CGAffineTransform(translationX: x, y: y))
    }
}

public struct _LayerModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let applyToView: @MainActor (UIView, CGSize) -> Void
    internal let transformEffect: ((CGSize) -> CGAffineTransform)?

    public init(
        content: Content,
        transformEffect: ((CGSize) -> CGAffineTransform)? = nil,
        applyToView: @escaping @MainActor (UIView, CGSize) -> Void
    ) {
        self.content = content
        self.transformEffect = transformEffect
        self.applyToView = applyToView
    }

    public var body: Never { fatalError() }
}

public struct _ClipShapeModifierView<Content: View, S: Shape>: View {
    public typealias Body = Never
    public let content: Content
    public let shape: S
    public var body: Never { fatalError() }
}

public struct _GlassEffectModifierView<Content: View, S: Shape>: View {
    public typealias Body = Never
    public let content: Content
    public let glass: Glass
    public let shape: S
    public var body: Never { fatalError() }
}

public struct _MaterialBackgroundView: View {
    public typealias Body = Never
    public let material: Material
    public var body: Never { fatalError() }
}

public struct _TapGestureModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let count: Int
    public let action: () -> Void
    /// Called instead of `action` with where in the view the tap was.
    internal var located: ((CGPoint, UIView) -> Void)?
    public var body: Never { fatalError() }
}

/// Hosts `.gesture(DragGesture())`. Other gesture kinds resolve to `drag == nil` and stay inert.
public struct _DragGestureModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    internal let drag: _ResolvedDragGesture?
    public var body: Never { fatalError() }
}

public struct _NavigationTitleModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let title: String
    public var body: Never { fatalError() }
}

public struct _NavigationDisplayModeModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let mode: NavigationBarItem.TitleDisplayMode
    public var body: Never { fatalError() }
}

public struct _ToolbarModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let items: [ToolbarItem]
    public var body: Never { fatalError() }
}

public struct _TagModifierView<Content: View, TagValue: Hashable>: View {
    public typealias Body = Never
    public let content: Content
    public let tag: TagValue
    public var body: Never { fatalError() }
}

public struct _NavigationDestinationForModifierView<Content: View, Data: Hashable, Destination: View>: View {
    public typealias Body = Never
    public let content: Content
    public let dataType: Data.Type
    public let destination: (Data) -> Destination
    public var body: Never { fatalError() }
}

public struct _NavigationDestinationPresentedModifierView<Content: View, Destination: View>: View {
    public typealias Body = Never
    public let content: Content
    public let isPresented: Binding<Bool>
    public let destination: () -> Destination
    public var body: Never { fatalError() }
}

public struct _NavigationDestinationItemModifierView<Content: View, Data: Hashable, Destination: View>: View {
    public typealias Body = Never
    public let content: Content
    public let item: Binding<Data?>
    public let destination: (Data) -> Destination
    public var body: Never { fatalError() }
}

public struct _SearchableModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let text: Binding<String>
    public let placement: SearchFieldPlacement
    public let prompt: String
    public var body: Never { fatalError() }
}

public struct _SheetModifierView<Content: View, SheetContent: View>: View {
    public typealias Body = Never
    public let content: Content
    public let isPresented: Binding<Bool>
    public let onDismiss: (() -> Void)?
    public let sheetContent: () -> SheetContent
    public init(
        content: Content,
        isPresented: Binding<Bool>,
        onDismiss: (() -> Void)? = nil,
        sheetContent: @escaping () -> SheetContent
    ) {
        self.content = content
        self.isPresented = isPresented
        self.onDismiss = onDismiss
        self.sheetContent = sheetContent
    }
    public var body: Never { fatalError() }
}

public struct _ItemSheetModifierView<Content: View, Item: Identifiable, SheetContent: View>: View {
    public typealias Body = Never
    public let content: Content
    public let item: Binding<Item?>
    public let onDismiss: (() -> Void)?
    public let sheetContent: (Item) -> SheetContent
    public init(
        content: Content,
        item: Binding<Item?>,
        onDismiss: (() -> Void)? = nil,
        sheetContent: @escaping (Item) -> SheetContent
    ) {
        self.content = content
        self.item = item
        self.onDismiss = onDismiss
        self.sheetContent = sheetContent
    }
    public var body: Never { fatalError() }
}

public struct _FullScreenCoverModifierView<Content: View, CoverContent: View>: View {
    public typealias Body = Never
    public let content: Content
    public let isPresented: Binding<Bool>
    public let onDismiss: (() -> Void)?
    public let coverContent: () -> CoverContent
    public init(
        content: Content,
        isPresented: Binding<Bool>,
        onDismiss: (() -> Void)? = nil,
        coverContent: @escaping () -> CoverContent
    ) {
        self.content = content
        self.isPresented = isPresented
        self.onDismiss = onDismiss
        self.coverContent = coverContent
    }
    public var body: Never { fatalError() }
}

public struct _ItemFullScreenCoverModifierView<Content: View, Item: Identifiable, CoverContent: View>: View {
    public typealias Body = Never
    public let content: Content
    public let item: Binding<Item?>
    public let onDismiss: (() -> Void)?
    public let coverContent: (Item) -> CoverContent
    public init(
        content: Content,
        item: Binding<Item?>,
        onDismiss: (() -> Void)? = nil,
        coverContent: @escaping (Item) -> CoverContent
    ) {
        self.content = content
        self.item = item
        self.onDismiss = onDismiss
        self.coverContent = coverContent
    }
    public var body: Never { fatalError() }
}

public struct _ListRowInsetsModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let insets: EdgeInsets?
    public init(content: Content, insets: EdgeInsets?) {
        self.content = content
        self.insets = insets
    }
    public var body: Never { fatalError() }
}

public struct _SafeAreaInsetModifierView<Content: View, InsetContent: View>: View {
    public typealias Body = Never
    public let content: Content
    public let edge: Edge
    public let alignment: Alignment
    public let spacing: CGFloat?
    public let insetContent: InsetContent
    public init(
        content: Content,
        edge: Edge,
        alignment: Alignment,
        spacing: CGFloat?,
        insetContent: InsetContent
    ) {
        self.content = content
        self.edge = edge
        self.alignment = alignment
        self.spacing = spacing
        self.insetContent = insetContent
    }
    public var body: Never { fatalError() }
}

/// A height a sheet can rest at, set with `presentationDetents(_:)`.
public struct PresentationDetent: Hashable, Sendable {
    internal enum _Kind: Hashable, Sendable {
        case large
        case fraction(CGFloat)
        case height(CGFloat)
    }

    internal let _kind: _Kind

    /// Half the available height.
    public static let medium = PresentationDetent(_kind: .fraction(0.5))
    /// The full available height.
    public static let large = PresentationDetent(_kind: .large)

    public static func fraction(_ fraction: CGFloat) -> PresentationDetent {
        PresentationDetent(_kind: .fraction(fraction))
    }

    public static func height(_ height: CGFloat) -> PresentationDetent {
        PresentationDetent(_kind: .height(height))
    }

    /// The sheet height for this detent, at most `available`.
    internal func _resolvedHeight(in available: CGFloat) -> CGFloat {
        switch _kind {
        case .large: return available
        case .fraction(let f): return min(available, max(0, available * f))
        case .height(let h): return min(available, max(0, h))
        }
    }
}

public struct _PresentationDetentsKey: PreferenceKey {
    public static var defaultValue: Set<PresentationDetent>? { nil }
    public static func reduce(value: inout Set<PresentationDetent>?, nextValue: () -> Set<PresentationDetent>?) {
        value = value ?? nextValue()
    }
}

public struct _PresentationDragIndicatorKey: PreferenceKey {
    public static var defaultValue: Visibility? { nil }
    public static func reduce(value: inout Visibility?, nextValue: () -> Visibility?) {
        value = value ?? nextValue()
    }
}

public struct ToolbarPlacement: Equatable, Hashable, Sendable {
    private enum Kind: Hashable { case automatic, navigationBar, tabBar, bottomBar }
    private let kind: Kind
    public static let automatic = ToolbarPlacement(kind: .automatic)
    public static let navigationBar = ToolbarPlacement(kind: .navigationBar)
    public static let tabBar = ToolbarPlacement(kind: .tabBar)
    public static let bottomBar = ToolbarPlacement(kind: .bottomBar)
}

nonisolated public struct _ToolbarVisibilityModifierView<Content: View>: View {
    public typealias Body = Never
    internal let content: Content
    internal let visibility: Visibility
    internal let bars: [ToolbarPlacement]
    public var body: Never { fatalError("_ToolbarVisibilityModifierView is a primitive view") }
}

public extension View {
    /// Shows or hides the navigation bar.
    nonisolated func toolbar(_ visibility: Visibility, for bars: ToolbarPlacement...) -> _ToolbarVisibilityModifierView<Self> {
        _ToolbarVisibilityModifierView(content: self, visibility: visibility, bars: bars)
    }

    nonisolated func toolbarVisibility(_ visibility: Visibility, for bars: ToolbarPlacement...) -> _ToolbarVisibilityModifierView<Self> {
        _ToolbarVisibilityModifierView(content: self, visibility: visibility, bars: bars)
    }
}

public enum NavigationBarItem {
    public enum TitleDisplayMode: Int, Equatable, Hashable, Sendable {
        case automatic = 0
        case inline = 1
        case large = 2
    }
}

// MARK: - View Modifier Extensions

public extension View {
    func modifier<T: ViewModifier>(_ modifier: T) -> ModifiedContent<Self, T> {
        ModifiedContent(content: self, modifier: modifier)
    }

    func frame(
        width: CGFloat? = nil,
        height: CGFloat? = nil,
        alignment: Alignment = .center
    ) -> _FrameModifierView<Self> {
        _FrameModifierView(
            content: self,
            width: width,
            height: height,
            minWidth: nil,
            idealWidth: nil,
            maxWidth: nil,
            minHeight: nil,
            idealHeight: nil,
            maxHeight: nil,
            alignment: alignment
        )
    }

    func frame(
        minWidth: CGFloat? = nil,
        idealWidth: CGFloat? = nil,
        maxWidth: CGFloat? = nil,
        minHeight: CGFloat? = nil,
        idealHeight: CGFloat? = nil,
        maxHeight: CGFloat? = nil,
        alignment: Alignment = .center
    ) -> _FrameModifierView<Self> {
        _FrameModifierView(
            content: self,
            width: nil,
            height: nil,
            minWidth: minWidth,
            idealWidth: idealWidth,
            maxWidth: maxWidth,
            minHeight: minHeight,
            idealHeight: idealHeight,
            maxHeight: maxHeight,
            alignment: alignment
        )
    }

    func padding(_ insets: EdgeInsets) -> _PaddingModifierView<Self> {
        _PaddingModifierView(content: self, insets: insets)
    }

    func padding(_ edges: Edge.Set = .all, _ length: CGFloat? = nil) -> _PaddingModifierView<Self> {
        let v = length ?? 16
        return _PaddingModifierView(
            content: self,
            insets: EdgeInsets(
                top: edges.contains(.top) ? v : 0,
                leading: edges.contains(.leading) ? v : 0,
                bottom: edges.contains(.bottom) ? v : 0,
                trailing: edges.contains(.trailing) ? v : 0
            )
        )
    }

    func padding(_ length: CGFloat) -> _PaddingModifierView<Self> {
        padding(.all, length)
    }

    func background<Background: View>(
        alignment: Alignment = .center,
        @ViewBuilder content: () -> Background
    ) -> _BackgroundModifierView<Self, Background> {
        _BackgroundModifierView(content: self, background: content(), alignment: alignment)
    }

    @_disfavoredOverload
    func background<Background: View>(
        _ background: Background,
        alignment: Alignment = .center
    ) -> _BackgroundModifierView<Self, Background> {
        _BackgroundModifierView(content: self, background: background, alignment: alignment)
    }

    func overlay<Overlay: View>(
        alignment: Alignment = .center,
        @ViewBuilder content: () -> Overlay
    ) -> _OverlayModifierView<Self, Overlay> {
        _OverlayModifierView(content: self, overlay: content(), alignment: alignment)
    }

    func overlay<Overlay: View>(
        _ overlay: Overlay,
        alignment: Alignment = .center
    ) -> _OverlayModifierView<Self, Overlay> {
        _OverlayModifierView(content: self, overlay: overlay, alignment: alignment)
    }

    func overlay<S: ShapeStyle, T: Shape>(
        _ style: S,
        in shape: T,
        fillStyle: FillStyle = FillStyle()
    ) -> _OverlayModifierView<Self, _StyledShapeView<T>> {
        _OverlayModifierView(
            content: self,
            overlay: shape.fill(style, style: fillStyle),
            alignment: .center
        )
    }

    func scrollClipDisabled(_ disabled: Bool = true) -> Self {
        _ = disabled
        return self
    }

    func fontDesign(_ design: Font.Design?) -> Self {
        _ = design
        return self
    }

    func hueRotation(_ angle: Angle) -> Self {
        _ = angle
        return self
    }

    func foregroundColor(_ color: Color?) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            if let color {
                ctx.setForeground(color.uiColor)
            }
        }
    }

    func foregroundStyle<S: ShapeStyle>(_ style: S) -> _ContextModifierView<Self> {
        let resolved = _resolveShapeStyleColor(style, fallback: .label)
        return _ContextModifierView(content: self) { ctx in
            ctx.setForeground(resolved)
        }
    }

    func tint(_ tint: Color?) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            if let tint {
                ctx.tintColor = tint.uiColor
                ctx.hasExplicitTintColor = true
            }
        }
    }

    func tint<S: ShapeStyle>(_ tint: S?) -> _ContextModifierView<Self> {
        self.tint(tint.map { Color(_resolveShapeStyleColor($0, fallback: .tintColor)) })
    }

    func accentColor(_ accentColor: Color?) -> _ContextModifierView<Self> {
        tint(accentColor)
    }

    func font(_ font: Font?) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            if let font {
                ctx.font = font
            }
        }
    }

    func fontWeight(_ weight: Font.Weight?) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            if let weight {
                ctx.font = ctx.font.weight(weight)
            }
        }
    }

    func bold(_ isActive: Bool = true) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            if isActive {
                ctx.font = ctx.font.bold()
            }
        }
    }

    func italic(_ isActive: Bool = true) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            if isActive {
                ctx.font = ctx.font.italic()
            }
        }
    }

    func multilineTextAlignment(_ alignment: TextAlignment) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            ctx.multilineTextAlignment = alignment.nsTextAlignment
        }
    }

    func lineLimit(_ number: Int?) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            ctx.lineLimit = number
            ctx.minimumLines = 0
        }
    }

    func lineLimit(_ limit: Int, reservesSpace: Bool) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            ctx.lineLimit = limit
            ctx.minimumLines = reservesSpace ? limit : 0
        }
    }

    func lineLimit(_ limit: ClosedRange<Int>) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            ctx.minimumLines = limit.lowerBound
            ctx.lineLimit = limit.upperBound
        }
    }

    func lineLimit(_ limit: PartialRangeThrough<Int>) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            ctx.minimumLines = 0
            ctx.lineLimit = limit.upperBound
        }
    }

    func lineLimit(_ limit: PartialRangeFrom<Int>) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            ctx.minimumLines = limit.lowerBound
            ctx.lineLimit = nil
        }
    }

    func cornerRadius(_ radius: CGFloat, antialiased: Bool = true) -> _LayerModifierView<Self> {
        _ = antialiased
        return _LayerModifierView(content: self) { view, _ in
            if abs(view.layer.cornerRadius - radius) > 1e-6 {
                view.layer.cornerRadius = radius
            }
            if !view.clipsToBounds {
                view.clipsToBounds = true
            }
        }
    }

    func clipShape<S: Shape>(_ shape: S) -> _ClipShapeModifierView<Self, S> {
        _ClipShapeModifierView(content: self, shape: shape)
    }

    func clipped(antialiased: Bool = false) -> _LayerModifierView<Self> {
        _ = antialiased
        return _LayerModifierView(content: self) { view, _ in
            if !view.clipsToBounds {
                view.clipsToBounds = true
            }
        }
    }

    func shadow(
        color: Color = Color.black.opacity(0.33),
        radius: CGFloat,
        x: CGFloat = 0,
        y: CGFloat = 0
    ) -> _LayerModifierView<Self> {
        _LayerModifierView(content: self) { view, _ in
            let cgColor = color.uiColor.cgColor
            let offset = CGSize(width: x, height: y)
            if view.layer.shadowColor != cgColor {
                view.layer.shadowColor = cgColor
            }
            if abs(view.layer.shadowOpacity - 1.0) > 1e-6 {
                view.layer.shadowOpacity = 1.0
            }
            if abs(view.layer.shadowRadius - radius) > 1e-6 {
                view.layer.shadowRadius = radius
            }
            if view.layer.shadowOffset != offset {
                view.layer.shadowOffset = offset
            }
        }
    }

    func opacity(_ opacity: Double) -> _LayerModifierView<Self> {
        _LayerModifierView(content: self) { view, _ in
            let target = Float(opacity)
            if abs(view.layer.opacity - target) > 1e-6 {
                view.alpha = CGFloat(opacity)
            }
        }
    }

    func offset(x: CGFloat = 0, y: CGFloat = 0) -> _LayerModifierView<Self> {
        _LayerModifierView(
            content: self,
            transformEffect: { _ in CGAffineTransform(translationX: x, y: y) },
            applyToView: { _, _ in }
        )
    }

    func offset(_ offset: CGSize) -> _LayerModifierView<Self> {
        self.offset(x: offset.width, y: offset.height)
    }

    func scaleEffect(_ s: CGFloat, anchor: UnitPoint = .center) -> _LayerModifierView<Self> {
        scaleEffect(x: s, y: s, anchor: anchor)
    }

    func scaleEffect(x: CGFloat = 1.0, y: CGFloat = 1.0, anchor: UnitPoint = .center) -> _LayerModifierView<Self> {
        _LayerModifierView(
            content: self,
            transformEffect: { CGAffineTransform(scaleX: x, y: y)._about(anchor, in: $0) },
            applyToView: { _, _ in }
        )
    }

    func rotationEffect(_ angle: Angle, anchor: UnitPoint = .center) -> _LayerModifierView<Self> {
        _LayerModifierView(
            content: self,
            transformEffect: { CGAffineTransform(rotationAngle: CGFloat(angle.radians))._about(anchor, in: $0) },
            applyToView: { _, _ in }
        )
    }

    func allowsHitTesting(_ enabled: Bool) -> _LayerModifierView<Self> {
        _LayerModifierView(content: self) { view, _ in
            view.isUserInteractionEnabled = enabled
        }
    }

    func onDelete(perform action: ((IndexSet) -> Void)?) -> Self {
        _ = action
        return self
    }

    func onMove(perform action: ((IndexSet, Int) -> Void)?) -> Self {
        _ = action
        return self
    }

    func onLongPressGesture(
        minimumDuration: Double = 0.5,
        maximumDistance: CGFloat = 10,
        perform action: @escaping () -> Void,
        onPressingChanged: ((Bool) -> Void)? = nil
    ) -> Self {
        _ = (minimumDuration, maximumDistance, action, onPressingChanged)
        return self
    }

    func onLongPressGesture(
        minimumDuration: Double = 0.5,
        perform action: @escaping () -> Void
    ) -> Self {
        _ = (minimumDuration, action)
        return self
    }

    func containerRelativeFrame(
        _ axes: Axis.Set,
        alignment: Alignment = .center,
        _ length: @escaping (CGFloat, Axis) -> CGFloat
    ) -> Self {
        _ = (axes, alignment, length)
        return self
    }

    func containerRelativeFrame(
        _ axes: Axis.Set,
        alignment: Alignment = .center
    ) -> Self {
        _ = (axes, alignment)
        return self
    }

    func containerRelativeFrame(
        _ axes: Axis.Set,
        count: Int,
        span: Int = 1,
        spacing: CGFloat,
        alignment: Alignment = .center
    ) -> Self {
        _ = (axes, count, span, spacing, alignment)
        return self
    }

    func accessibilityLabel(_ label: Text) -> _LayerModifierView<Self> {
        _accessibility(label, \.accessibilityLabel)
    }

    @_disfavoredOverload
    func accessibilityLabel(_ label: String) -> _LayerModifierView<Self> {
        _accessibility(Text(verbatim: label), \.accessibilityLabel)
    }

    func accessibilityLabel(_ labelKey: LocalizedStringKey) -> _LayerModifierView<Self> {
        _accessibility(Text(labelKey), \.accessibilityLabel)
    }

    func accessibilityHint(_ hint: Text) -> _LayerModifierView<Self> {
        _accessibility(hint, \.accessibilityHint)
    }

    func accessibilityHint(_ hint: String) -> _LayerModifierView<Self> {
        _accessibility(Text(verbatim: hint), \.accessibilityHint)
    }

    func accessibilityValue(_ value: Text) -> _LayerModifierView<Self> {
        _accessibility(value, \.accessibilityValue)
    }

    @_disfavoredOverload
    func accessibilityValue(_ value: String) -> _LayerModifierView<Self> {
        _accessibility(Text(verbatim: value), \.accessibilityValue)
    }

    func accessibilityValue(_ valueKey: LocalizedStringKey) -> _LayerModifierView<Self> {
        _accessibility(Text(valueKey), \.accessibilityValue)
    }

    func accessibilityHidden(_ hidden: Bool) -> _LayerModifierView<Self> {
        _LayerModifierView(content: self) { view, _ in view.accessibilityElementsHidden = hidden }
    }

    internal func _accessibility(
        _ text: Text, _ property: ReferenceWritableKeyPath<UIView, String?>
    ) -> _LayerModifierView<Self> {
        nonisolated(unsafe) let property = property
        return _LayerModifierView(content: self) { view, _ in view[keyPath: property] = text.content }
    }

    func border<S: ShapeStyle>(_ content: S, width: CGFloat = 1) -> _LayerModifierView<Self> {
        let borderColor = _resolveShapeStyleColor(content, fallback: .separator)
        return _LayerModifierView(content: self) { view, _ in
            let cgColor = borderColor.cgColor
            if view.layer.borderColor != cgColor {
                view.layer.borderColor = cgColor
            }
            if abs(view.layer.borderWidth - width) > 1e-6 {
                view.layer.borderWidth = width
            }
        }
    }

    func zIndex(_ value: Double) -> _LayerModifierView<Self> {
        _LayerModifierView(content: self) { view, _ in
            let target = CGFloat(value)
            if abs(view.layer.zPosition - target) > 1e-6 {
                view.layer.zPosition = target
            }
        }
    }

    func accessibilityIdentifier(_ identifier: String) -> _LayerModifierView<Self> {
        _LayerModifierView(content: self) { view, _ in
            if view.accessibilityIdentifier != identifier {
                view.accessibilityIdentifier = identifier
            }
        }
    }

    func disabled(_ disabled: Bool) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            ctx.environment.isEnabled = !disabled
        }
    }

    func environment<V>(_ keyPath: WritableKeyPath<EnvironmentValues, V>, _ value: V) -> _ContextModifierView<Self> {
        nonisolated(unsafe) let kp = keyPath
        nonisolated(unsafe) let val = value
        return _ContextModifierView(content: self) { ctx in
            ctx.environment[keyPath: kp] = val
        }
    }

    func environment<T: AnyObject & Observable>(_ object: T?) -> _ContextModifierView<Self> {
        nonisolated(unsafe) let obj = object
        return _ContextModifierView(content: self) { ctx in
            ctx.environment.setObservableObject(obj)
        }
    }

    func id<ID: Hashable>(_ id: ID) -> _ContextModifierView<Self> {
        let token = "id:\(String(reflecting: ID.self)):\(String(describing: id))"
        return _ContextModifierView(content: self, scrollID: AnyHashable(id)) { ctx in
            ctx.structuralID = ctx.structuralID.explicit(token)
        }
    }

    func onTapGesture(count: Int = 1, perform action: @escaping () -> Void) -> _TapGestureModifierView<Self> {
        _TapGestureModifierView(content: self, count: count, action: action)
    }

    func onTapGesture(
        count: Int = 1,
        coordinateSpace: CoordinateSpace = .local,
        perform action: @escaping (CGPoint) -> Void
    ) -> _TapGestureModifierView<Self> {
        _TapGestureModifierView(content: self, count: count, action: {}, located: { action(coordinateSpace._convert($0, from: $1)) })
    }

    func navigationTitle(_ title: String) -> _NavigationTitleModifierView<Self> {
        _NavigationTitleModifierView(content: self, title: title)
    }

    func navigationBarTitle(
        _ title: Text,
        displayMode: NavigationBarItem.TitleDisplayMode = .automatic
    ) -> _NavigationDisplayModeModifierView<_NavigationTitleModifierView<Self>> {
        _NavigationDisplayModeModifierView(
            content: _NavigationTitleModifierView(content: self, title: title.content),
            mode: displayMode
        )
    }

    func navigationBarTitle(
        _ title: String,
        displayMode: NavigationBarItem.TitleDisplayMode = .automatic
    ) -> _NavigationDisplayModeModifierView<_NavigationTitleModifierView<Self>> {
        _NavigationDisplayModeModifierView(
            content: _NavigationTitleModifierView(content: self, title: title),
            mode: displayMode
        )
    }

    func navigationBarTitle(
        _ titleKey: LocalizedStringKey,
        displayMode: NavigationBarItem.TitleDisplayMode = .automatic
    ) -> _NavigationDisplayModeModifierView<_NavigationTitleModifierView<Self>> {
        _NavigationDisplayModeModifierView(
            content: _NavigationTitleModifierView(content: self, title: titleKey.key),
            mode: displayMode
        )
    }

    func navigationBarItems<L: View>(leading: L) -> Self {
        _ = leading
        return self
    }

    func navigationBarItems<T: View>(trailing: T) -> Self {
        _ = trailing
        return self
    }

    func navigationBarItems<L: View, T: View>(leading: L, trailing: T) -> Self {
        _ = leading
        _ = trailing
        return self
    }

    func popover<PopoverContent: View>(
        isPresented: Binding<Bool>,
        @ViewBuilder content: @escaping () -> PopoverContent
    ) -> _SheetModifierView<Self, PopoverContent> {
        _SheetModifierView(content: self, isPresented: isPresented, sheetContent: content)
    }

    func actionSheet(
        isPresented: Binding<Bool>,
        content: @escaping () -> ActionSheet
    ) -> Self {
        _ = isPresented
        _ = content
        return self
    }

    func blur(radius: CGFloat, opaque: Bool = false) -> _LayerModifierView<Self> {
        _LayerModifierView(content: self) { view, _ in
            let sigma: CGFloat = (radius.isFinite && radius > 0) ? radius : 0
            if abs(view.layer.backdropBlurSigma - sigma) > 1e-6 {
                view.layer.backdropBlurSigma = sigma
            }
            if opaque && !view.clipsToBounds {
                view.clipsToBounds = true
            }
        }
    }

    func textFieldStyle<S: TextFieldStyle>(_ style: S) -> _ContextModifierView<Self> {
        let isRoundedBorder = style is RoundedBorderTextFieldStyle
        return _ContextModifierView(content: self) { $0.hasRoundedBorderTextFields = isRoundedBorder }
    }

    func navigationBarTitleDisplayMode(
        _ displayMode: NavigationBarItem.TitleDisplayMode
    ) -> _NavigationDisplayModeModifierView<Self> {
        _NavigationDisplayModeModifierView(content: self, mode: displayMode)
    }

    func toolbar(@ToolbarContentBuilder content: () -> [ToolbarItem]) -> _ToolbarModifierView<Self> {
        _ToolbarModifierView(content: self, items: content())
    }

    func toolbar<Content: ToolbarContent>(@ToolbarContentBuilder content: () -> Content) -> _ToolbarModifierView<Self> {
        _ToolbarModifierView(content: self, items: content()._toolbarItems)
    }

    func navigationTitle(_ title: Text) -> _NavigationTitleModifierView<Self> {
        _NavigationTitleModifierView(content: self, title: title.content)
    }

    func toolbarTitleDisplayMode(_ mode: ToolbarTitleDisplayMode) -> Self {
        _ = mode
        return self
    }

    func alert<E: LocalizedError, A: View, M: View>(
        isPresented: Binding<Bool>,
        error: E?,
        @ViewBuilder actions: (E) -> A,
        @ViewBuilder message: (E) -> M
    ) -> _AlertModifierView<Self> {
        let presented = isPresented.wrappedValue && error != nil
        let buttons: [_AlertButtonSpec] = (presented && error != nil) ? _extractAlertButtons(from: actions(error!)) : []
        let msg: String? = (presented && error != nil) ? _extractAlertMessage(from: message(error!)) : nil
        return _AlertModifierView(
            content: self,
            isPresented: { isPresented.wrappedValue && error != nil },
            dismiss: { isPresented.wrappedValue = false },
            title: error?.errorDescription ?? error?.localizedDescription ?? "Error",
            message: msg,
            buttons: buttons
        )
    }

    func sheet<SheetContent: View>(
        isPresented: Binding<Bool>,
        onDismiss: (() -> Void)? = nil,
        @ViewBuilder content: @escaping () -> SheetContent
    ) -> _SheetModifierView<Self, SheetContent> {
        _SheetModifierView(
            content: self,
            isPresented: isPresented,
            onDismiss: onDismiss,
            sheetContent: content
        )
    }

    /// Sets the heights the enclosing sheet can rest at. The sheet opens at the smallest one.
    func presentationDetents(_ detents: Set<PresentationDetent>) -> _PreferenceModifierView<Self, _PresentationDetentsKey> {
        _PreferenceModifierView(content: self, value: detents)
    }

    /// Shows or hides the enclosing sheet's grabber. `.automatic` shows it when the sheet has more than one detent.
    func presentationDragIndicator(_ visibility: Visibility) -> _PreferenceModifierView<Self, _PresentationDragIndicatorKey> {
        _PreferenceModifierView(content: self, value: visibility)
    }

    func sheet<Item: Identifiable, SheetContent: View>(
        item: Binding<Item?>,
        onDismiss: (() -> Void)? = nil,
        @ViewBuilder content: @escaping (Item) -> SheetContent
    ) -> _ItemSheetModifierView<Self, Item, SheetContent> {
        _ItemSheetModifierView(
            content: self,
            item: item,
            onDismiss: onDismiss,
            sheetContent: content
        )
    }

    func labelsHidden() -> Self { self }

    func fixedSize() -> _FixedSizeModifierView<Self> { fixedSize(horizontal: true, vertical: true) }

    func fixedSize(horizontal: Bool, vertical: Bool) -> _FixedSizeModifierView<Self> {
        _FixedSizeModifierView(content: self, horizontal: horizontal, vertical: vertical)
    }

    func ignoresSafeArea() -> _IgnoresSafeAreaView<Self> {
        _IgnoresSafeAreaView(content: self, regions: .all, edges: .all)
    }
    func ignoresSafeArea(_ regions: SafeAreaRegions = .all, edges: Edge.Set = .all) -> _IgnoresSafeAreaView<Self> {
        _IgnoresSafeAreaView(content: self, regions: regions, edges: edges)
    }
    func scaledToFit() -> _AspectRatioModifierView<Self> { aspectRatio(contentMode: .fit) }
    func scaledToFill() -> _AspectRatioModifierView<Self> { aspectRatio(contentMode: .fill) }
    func background(ignoresSafeAreaEdges edges: Edge.Set = .all) -> _BackgroundModifierView<Self, Color> {
        background(BackgroundStyle(), ignoresSafeAreaEdges: edges)
    }
    func background<S: Shape>(
        in shape: S,
        fillStyle: FillStyle = FillStyle()
    ) -> _BackgroundModifierView<Self, _StyledShapeView<S>> {
        background(BackgroundStyle(), in: shape, fillStyle: fillStyle)
    }
    func background(
        _ material: Material,
        ignoresSafeAreaEdges edges: Edge.Set = .all
    ) -> _BackgroundModifierView<Self, _MaterialBackgroundView> {
        var view = _BackgroundModifierView(
            content: self,
            background: _MaterialBackgroundView(material: material),
            alignment: .center
        )
        view.ignoredEdges = edges
        return view
    }
    func background<S: ShapeStyle>(
        _ style: S,
        ignoresSafeAreaEdges edges: Edge.Set = .all
    ) -> _BackgroundModifierView<Self, Color> {
        var view = _BackgroundModifierView(
            content: self,
            background: Color(_resolveShapeStyleColor(style, fallback: .clear)),
            alignment: .center
        )
        view.ignoredEdges = edges
        return view
    }
    func background<S: ShapeStyle, T: Shape>(
        _ style: S,
        in shape: T,
        fillStyle: FillStyle = FillStyle()
    ) -> _BackgroundModifierView<Self, _StyledShapeView<T>> {
        _BackgroundModifierView(
            content: self,
            background: shape.fill(style, style: fillStyle),
            alignment: .center
        )
    }
    func foregroundStyle<S1: ShapeStyle, S2: ShapeStyle>(
        _ primary: S1,
        _ secondary: S2
    ) -> _ContextModifierView<Self> {
        let p = _resolveShapeStyleColor(primary, fallback: .label)
        let s = _resolveShapeStyleColor(secondary, fallback: .secondaryLabel)
        return _ContextModifierView(content: self) { ctx in
            ctx.setForeground(p)
            ctx.foregroundPalette = [p, s]
        }
    }
    func foregroundStyle<S1: ShapeStyle, S2: ShapeStyle, S3: ShapeStyle>(
        _ primary: S1,
        _ secondary: S2,
        _ tertiary: S3
    ) -> _ContextModifierView<Self> {
        let p = _resolveShapeStyleColor(primary, fallback: .label)
        let s = _resolveShapeStyleColor(secondary, fallback: .secondaryLabel)
        let t = _resolveShapeStyleColor(tertiary, fallback: .tertiaryLabel)
        return _ContextModifierView(content: self) { ctx in
            ctx.setForeground(p)
            ctx.foregroundPalette = [p, s, t]
        }
    }
    func controlSize(_ controlSize: ControlSize) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            ctx.controlSize = controlSize
        }
    }
    func compositingGroup() -> Self { self }
    func drawingGroup(opaque: Bool = false, colorMode: ColorRenderingMode = .nonLinear) -> Self {
        _ = (opaque, colorMode)
        return self
    }
    func colorMultiply(_ color: Color) -> Self {
        _ = color
        return self
    }
    func flipsForRightToLeftLayoutDirection(_ enabled: Bool) -> Self {
        _ = enabled
        return self
    }

    func imageScale(_ scale: Image.Scale) -> Self {
        _ = scale
        return self
    }

    func symbolRenderingMode(_ mode: SymbolRenderingMode?) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            ctx.symbolRenderingMode = mode
        }
    }

    func glassEffect(_ glass: Glass = .regular) -> _GlassEffectModifierView<Self, Capsule> {
        _GlassEffectModifierView(content: self, glass: glass, shape: Capsule())
    }

    func glassEffect<S: Shape>(_ glass: Glass = .regular, in shape: S) -> _GlassEffectModifierView<Self, S> {
        _GlassEffectModifierView(content: self, glass: glass, shape: shape)
    }

    func layoutPriority(_ value: Double) -> _LayoutPriorityView<Self> {
        _LayoutPriorityView(content: self, priority: value)
    }

    func listRowInsets(_ insets: EdgeInsets?) -> _ListRowInsetsModifierView<Self> {
        _ListRowInsetsModifierView(content: self, insets: insets)
    }

    func safeAreaInset<V: View>(
        edge: VerticalEdge,
        alignment: HorizontalAlignment = .center,
        spacing: CGFloat? = nil,
        @ViewBuilder content: () -> V
    ) -> _SafeAreaInsetModifierView<Self, V> {
        _SafeAreaInsetModifierView(
            content: self,
            edge: edge == .top ? .top : .bottom,
            alignment: Alignment(horizontal: alignment, vertical: edge == .top ? .top : .bottom),
            spacing: spacing,
            insetContent: content()
        )
    }

    func safeAreaInset<V: View>(
        edge: HorizontalEdge,
        alignment: VerticalAlignment = .center,
        spacing: CGFloat? = nil,
        @ViewBuilder content: () -> V
    ) -> _SafeAreaInsetModifierView<Self, V> {
        _SafeAreaInsetModifierView(
            content: self,
            edge: edge == .leading ? .leading : .trailing,
            alignment: Alignment(horizontal: edge == .leading ? .leading : .trailing, vertical: alignment),
            spacing: spacing,
            insetContent: content()
        )
    }

    func backgroundStyle<S: ShapeStyle>(_ style: S) -> Self {
        _ = style
        return self
    }

    func headerProminence(_ prominence: Prominence) -> Self {
        _ = prominence
        return self
    }

    func scenePadding(_ edges: Edge.Set = .all) -> Self {
        _ = edges
        return self
    }

    func scenePadding(_ padding: ScenePadding, edges: Edge.Set = .all) -> Self {
        _ = (padding, edges)
        return self
    }

    func textInputAutocapitalization(_ autocapitalization: TextInputAutocapitalization?) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { context in
            context.autocapitalizationType = switch autocapitalization {
            case .never?: .none
            case .words?: .words
            case .characters?: .allCharacters
            default: .sentences
            }
        }
    }

    func toolbarRole(_ role: ToolbarRole) -> Self {
        _ = role
        return self
    }

    func mask<Mask: View>(
        alignment: Alignment = .center, @ViewBuilder _ mask: () -> Mask
    ) -> _MaskModifierView<Self, Mask> {
        _MaskModifierView(content: self, mask: mask(), alignment: alignment)
    }

    func mask<Mask: View>(_ mask: Mask) -> _MaskModifierView<Self, Mask> {
        _MaskModifierView(content: self, mask: mask, alignment: .center)
    }

    func disableAutocorrection(_ disable: Bool?) -> Self {
        _ = disable
        return self
    }

    func contentMargins(
        _ edges: Edge.Set = .all,
        _ length: CGFloat?,
        for placement: ContentMarginPlacement = .automatic
    ) -> Self {
        _ = (edges, length, placement)
        return self
    }

    func contentMargins(
        _ length: CGFloat,
        for placement: ContentMarginPlacement = .automatic
    ) -> Self {
        _ = (length, placement)
        return self
    }

    func contentMargins(
        _ edges: Edge.Set = .all,
        _ insets: EdgeInsets,
        for placement: ContentMarginPlacement = .automatic
    ) -> Self {
        _ = (edges, insets, placement)
        return self
    }

    func hoverEffect(_ effect: HoverEffect = .automatic) -> Self {
        _ = effect
        return self
    }

    func searchCompletion(_ completion: String) -> Self {
        _ = completion
        return self
    }

    func searchSuggestions<S: View>(@ViewBuilder _ suggestions: () -> S) -> Self {
        _ = suggestions()
        return self
    }

    func scrollTargetLayout(isEnabled: Bool = true) -> Self {
        _ = isEnabled
        return self
    }

    func scrollTargetBehavior<S: ScrollTargetBehavior>(_ behavior: S) -> Self {
        _ = behavior
        return self
    }

    func navigationDestination<D: Hashable, C: View>(
        for data: D.Type,
        @ViewBuilder destination: @escaping (D) -> C
    ) -> _NavigationDestinationForModifierView<Self, D, C> {
        _NavigationDestinationForModifierView(content: self, dataType: data, destination: destination)
    }

    func navigationDestination<V: View>(
        isPresented: Binding<Bool>,
        @ViewBuilder destination: @escaping () -> V
    ) -> _NavigationDestinationPresentedModifierView<Self, V> {
        _NavigationDestinationPresentedModifierView(content: self, isPresented: isPresented, destination: destination)
    }

    func navigationDestination<D: Hashable, C: View>(
        item: Binding<D?>,
        @ViewBuilder destination: @escaping (D) -> C
    ) -> _NavigationDestinationItemModifierView<Self, D, C> {
        _NavigationDestinationItemModifierView(content: self, item: item, destination: destination)
    }
    func tag<V: Hashable>(_ tag: V) -> _TagModifierView<Self, V> {
        _TagModifierView(content: self, tag: tag)
    }
    func searchable(
        text: Binding<String>,
        placement: SearchFieldPlacement = .automatic,
        prompt: Text? = nil
    ) -> _SearchableModifierView<Self> {
        _SearchableModifierView(
            content: self,
            text: text,
            placement: placement,
            prompt: prompt?.content ?? "Search"
        )
    }
    func searchable(
        text: Binding<String>,
        placement: SearchFieldPlacement = .automatic,
        prompt: String
    ) -> _SearchableModifierView<Self> {
        _SearchableModifierView(
            content: self,
            text: text,
            placement: placement,
            prompt: prompt
        )
    }
    func searchable(
        text: Binding<String>,
        placement: SearchFieldPlacement = .automatic,
        prompt: LocalizedStringKey
    ) -> _SearchableModifierView<Self> {
        _SearchableModifierView(
            content: self,
            text: text,
            placement: placement,
            prompt: prompt.key
        )
    }
    func textContentType(_ textContentType: UITextContentType?) -> Self {
        _ = textContentType
        return self
    }
    func listItemTint(_ tint: Color?) -> Self {
        _ = tint
        return self
    }
    func listItemTint(_ tint: ListItemTint?) -> Self {
        _ = tint
        return self
    }
    func symbolVariant(_ variant: SymbolVariants) -> Self {
        _ = variant
        return self
    }
    func contentTransition(_ transition: ContentTransition) -> Self {
        _ = transition
        return self
    }
    func blendMode(_ blendMode: BlendMode) -> Self {
        _ = blendMode
        return self
    }
    func navigationTitle(_ titleKey: LocalizedStringKey) -> _NavigationTitleModifierView<Self> {
        _NavigationTitleModifierView(content: self, title: titleKey.key)
    }
    func containerShape<T: InsettableShape>(_ shape: T) -> Self {
        _ = shape
        return self
    }
}

extension Color: View {}

public struct SearchFieldPlacement: Equatable, Hashable, Sendable {
    public enum NavigationBarDrawerDisplayMode: Sendable {
        case automatic
        case always
    }
    internal let rawValue: String
    private init(_ rawValue: String) { self.rawValue = rawValue }
    public static let automatic = SearchFieldPlacement("automatic")
    public static let toolbar = SearchFieldPlacement("toolbar")
    public static let sidebar = SearchFieldPlacement("sidebar")
    public static let navigationBarDrawer = SearchFieldPlacement("navigationBarDrawer")
    public static func navigationBarDrawer(displayMode: NavigationBarDrawerDisplayMode) -> SearchFieldPlacement {
        _ = displayMode
        return .navigationBarDrawer
    }
}

public extension UITextContentType {
    static let namePrefix = UITextContentType(rawValue: "namePrefix")
    static let givenName = UITextContentType(rawValue: "givenName")
    static let middleName = UITextContentType(rawValue: "middleName")
    static let familyName = UITextContentType(rawValue: "familyName")
    static let nameSuffix = UITextContentType(rawValue: "nameSuffix")
    static let nickname = UITextContentType(rawValue: "nickname")
    static let organizationName = UITextContentType(rawValue: "organizationName")
    static let jobTitle = UITextContentType(rawValue: "jobTitle")
    static let location = UITextContentType(rawValue: "location")
    static let fullStreetAddress = UITextContentType(rawValue: "fullStreetAddress")
    static let streetAddressLine1 = UITextContentType(rawValue: "streetAddressLine1")
    static let streetAddressLine2 = UITextContentType(rawValue: "streetAddressLine2")
    static let addressCity = UITextContentType(rawValue: "addressCity")
    static let addressState = UITextContentType(rawValue: "addressState")
    static let addressCityAndState = UITextContentType(rawValue: "addressCityAndState")
    static let sublocality = UITextContentType(rawValue: "sublocality")
    static let countryName = UITextContentType(rawValue: "countryName")
    static let postalCode = UITextContentType(rawValue: "postalCode")
    static let creditCardNumber = UITextContentType(rawValue: "creditCardNumber")
}

public struct ListItemTint: Sendable {
    internal enum Storage: Sendable {
        case fixed(Color)
        case preferred(Color)
        case monochrome
    }
    internal let storage: Storage
    public static func fixed(_ tint: Color) -> ListItemTint { ListItemTint(storage: .fixed(tint)) }
    public static func preferred(_ tint: Color) -> ListItemTint { ListItemTint(storage: .preferred(tint)) }
    public static let monochrome = ListItemTint(storage: .monochrome)
}

public struct SymbolVariants: Equatable, Hashable, Sendable {
    internal let rawValue: Int
    private init(_ rawValue: Int) { self.rawValue = rawValue }
    public static let none = SymbolVariants(0)
    public static let fill = SymbolVariants(1 << 0)
    public static let circle = SymbolVariants(1 << 1)
    public static let square = SymbolVariants(1 << 2)
    public static let rectangle = SymbolVariants(1 << 3)
    public static let slash = SymbolVariants(1 << 4)
    public var fill: SymbolVariants { SymbolVariants(rawValue | SymbolVariants.fill.rawValue) }
    public var circle: SymbolVariants { SymbolVariants(rawValue | SymbolVariants.circle.rawValue) }
    public var square: SymbolVariants { SymbolVariants(rawValue | SymbolVariants.square.rawValue) }
    public var rectangle: SymbolVariants { SymbolVariants(rawValue | SymbolVariants.rectangle.rawValue) }
    public var slash: SymbolVariants { SymbolVariants(rawValue | SymbolVariants.slash.rawValue) }
    public func contains(_ other: SymbolVariants) -> Bool {
        (rawValue & other.rawValue) == other.rawValue
    }
}

public struct ContentTransition: Equatable, Sendable {
    internal let rawValue: String
    private init(_ rawValue: String) { self.rawValue = rawValue }
    public static let identity = ContentTransition("identity")
    public static let interpolate = ContentTransition("interpolate")
    public static let opacity = ContentTransition("opacity")
    public static func numericText(countsDown: Bool = false) -> ContentTransition {
        ContentTransition(countsDown ? "numericTextDown" : "numericTextUp")
    }
    public static func numericText(value: Double) -> ContentTransition {
        _ = value
        return ContentTransition("numericTextValue")
    }
}

public enum BlendMode: Equatable, Hashable, Sendable {
    case normal
    case multiply
    case screen
    case overlay
    case darken
    case lighten
    case colorDodge
    case colorBurn
    case softLight
    case hardLight
    case difference
    case exclusion
    case hue
    case saturation
    case color
    case luminosity
    case sourceAtop
    case destinationOver
    case destinationOut
    case plusDarker
    case plusLighter
}

public enum Prominence: Equatable, Hashable, Sendable {
    case standard
    case increased
}

public struct SymbolRenderingMode: Equatable, Hashable, Sendable {
    internal let rawValue: String
    private init(_ rawValue: String) { self.rawValue = rawValue }
    public static let monochrome = SymbolRenderingMode("monochrome")
    public static let multicolor = SymbolRenderingMode("multicolor")
    public static let hierarchical = SymbolRenderingMode("hierarchical")
    public static let palette = SymbolRenderingMode("palette")
}

public enum ControlSize: CaseIterable, Equatable, Hashable, Sendable {
    case mini
    case small
    case regular
    case large
    case extraLarge
}

public struct SafeAreaRegions: OptionSet, Equatable, Hashable, Sendable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let container = SafeAreaRegions(rawValue: 1 << 0)
    public static let keyboard = SafeAreaRegions(rawValue: 1 << 1)
    public static let all: SafeAreaRegions = [.container, .keyboard]
}

public extension View {
    func preferredColorScheme(_ colorScheme: ColorScheme?) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            if let scheme = colorScheme {
                ctx.environment.colorScheme = scheme
                // It holds for the whole presentation: the container above reads it back after this render.
                ctx.navigationSink?.preferredColorScheme = scheme
            }
        }
    }

    func colorScheme(_ colorScheme: ColorScheme) -> some View {
        environment(\.colorScheme, colorScheme)
    }

    func keyboardType(_ type: UIKeyboardType) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { $0.keyboardType = type }
    }

    func gesture<T: Gesture>(_ gesture: T, including mask: GestureMask = .all) -> _DragGestureModifierView<Self> {
        _DragGestureModifierView(content: self, drag: mask.contains(.gesture) ? _resolvedDragGesture(gesture) : nil)
    }

    func highPriorityGesture<T: Gesture>(_ gesture: T, including mask: GestureMask = .all) -> _DragGestureModifierView<Self> {
        _DragGestureModifierView(content: self, drag: mask.contains(.gesture) ? _resolvedDragGesture(gesture) : nil)
    }

    func simultaneousGesture<T: Gesture>(_ gesture: T, including mask: GestureMask = .all) -> _DragGestureModifierView<Self> {
        _DragGestureModifierView(content: self, drag: mask.contains(.gesture) ? _resolvedDragGesture(gesture) : nil)
    }
}

public struct GestureMask: OptionSet, Equatable, Hashable, Sendable {
    public let rawValue: UInt32
    public init(rawValue: UInt32) { self.rawValue = rawValue }
    public static let none = GestureMask([])
    public static let gesture = GestureMask(rawValue: 1 << 0)
    public static let subviews = GestureMask(rawValue: 1 << 1)
    public static let all: GestureMask = [.gesture, .subviews]
}

@MainActor
@preconcurrency
public protocol Gesture<Value> {
    associatedtype Value
    associatedtype Body: Gesture
    @MainActor @preconcurrency var body: Self.Body { get }
}

extension Never: Gesture {
    public typealias Value = Never
}

public extension Gesture where Body == Never {
    /// Primitive gestures have no body; the renderer handles them by type.
    var body: Never { fatalError("\(Self.self) is a primitive gesture") }
}

public struct _ChangedGesture<Base: Gesture>: Gesture {
    public typealias Value = Base.Value
    public let base: Base
    public let action: (Base.Value) -> Void
    public init(base: Base, action: @escaping (Base.Value) -> Void) {
        self.base = base
        self.action = action
    }
}

public struct _EndedGesture<Base: Gesture>: Gesture {
    public typealias Value = Base.Value
    public let base: Base
    public let action: (Base.Value) -> Void
    public init(base: Base, action: @escaping (Base.Value) -> Void) {
        self.base = base
        self.action = action
    }
}

public extension Gesture {
    func onChanged(_ action: @escaping (Value) -> Void) -> _ChangedGesture<Self> {
        _ChangedGesture(base: self, action: action)
    }

    func onEnded(_ action: @escaping (Value) -> Void) -> _EndedGesture<Self> {
        _EndedGesture(base: self, action: action)
    }
}

public struct DragGesture: Gesture {
    public struct Value: Equatable, Sendable {
        public var time: Date
        public var location: CGPoint
        public var startLocation: CGPoint
        public var translation: CGSize
        public var velocity: CGSize
        public var predictedEndLocation: CGPoint
        public var predictedEndTranslation: CGSize

        public init(
            time: Date = Date(),
            location: CGPoint = .zero,
            startLocation: CGPoint = .zero,
            translation: CGSize = .zero,
            velocity: CGSize = .zero,
            predictedEndLocation: CGPoint = .zero,
            predictedEndTranslation: CGSize = .zero
        ) {
            self.time = time
            self.location = location
            self.startLocation = startLocation
            self.translation = translation
            self.velocity = velocity
            self.predictedEndLocation = predictedEndLocation
            self.predictedEndTranslation = predictedEndTranslation
        }
    }

    public var minimumDistance: CGFloat
    public var coordinateSpace: CoordinateSpace

    public init(minimumDistance: CGFloat = 10, coordinateSpace: CoordinateSpace = .local) {
        self.minimumDistance = minimumDistance
        self.coordinateSpace = coordinateSpace
    }
}

/// A `DragGesture` with its `onChanged`/`onEnded` handlers collected in declaration order.
internal struct _ResolvedDragGesture {
    var minimumDistance: CGFloat
    var coordinateSpace: CoordinateSpace = .local
    var onChanged: [(DragGesture.Value) -> Void] = []
    var onEnded: [(DragGesture.Value) -> Void] = []
    /// Runs when the gesture stops for any reason, after `onEnded` if it ended.
    var onReset: [() -> Void] = []
}

@MainActor
internal protocol _DragGestureResolvable {
    var _resolvedDrag: _ResolvedDragGesture { get }
}

extension DragGesture: _DragGestureResolvable {
    var _resolvedDrag: _ResolvedDragGesture {
        _ResolvedDragGesture(minimumDistance: minimumDistance, coordinateSpace: coordinateSpace)
    }
}

extension _ChangedGesture: _DragGestureResolvable where Base: _DragGestureResolvable, Base.Value == DragGesture.Value {
    var _resolvedDrag: _ResolvedDragGesture {
        var resolved = base._resolvedDrag
        resolved.onChanged.append(action)
        return resolved
    }
}

extension _EndedGesture: _DragGestureResolvable where Base: _DragGestureResolvable, Base.Value == DragGesture.Value {
    var _resolvedDrag: _ResolvedDragGesture {
        var resolved = base._resolvedDrag
        resolved.onEnded.append(action)
        return resolved
    }
}

@MainActor
internal func _resolvedDragGesture<T: Gesture>(_ gesture: T) -> _ResolvedDragGesture? {
    (gesture as? any _DragGestureResolvable)?._resolvedDrag
}

public struct TapGesture: Gesture {
    public typealias Value = Void
    public var count: Int
    public init(count: Int = 1) {
        self.count = count
    }
}

public struct LongPressGesture: Gesture {
    public typealias Value = Bool
    public var minimumDuration: Double
    public var maximumDistance: CGFloat
    public init(minimumDuration: Double = 0.5, maximumDistance: CGFloat = 10) {
        self.minimumDuration = minimumDuration
        self.maximumDistance = maximumDistance
    }
}

public struct AccessibilityTraits: OptionSet, Equatable, Hashable, Sendable {
    public let rawValue: UInt64
    public init(rawValue: UInt64) { self.rawValue = rawValue }
    public static let isButton = AccessibilityTraits(rawValue: 1 << 0)
    public static let isHeader = AccessibilityTraits(rawValue: 1 << 1)
    public static let isSelected = AccessibilityTraits(rawValue: 1 << 2)
    public static let isLink = AccessibilityTraits(rawValue: 1 << 3)
    public static let isSearchField = AccessibilityTraits(rawValue: 1 << 4)
    public static let isImage = AccessibilityTraits(rawValue: 1 << 5)
    public static let playsSound = AccessibilityTraits(rawValue: 1 << 6)
    public static let isKeyboardKey = AccessibilityTraits(rawValue: 1 << 7)
    public static let isStaticText = AccessibilityTraits(rawValue: 1 << 8)
    public static let isSummaryElement = AccessibilityTraits(rawValue: 1 << 9)
    public static let updatesFrequently = AccessibilityTraits(rawValue: 1 << 10)
    public static let startsMediaSession = AccessibilityTraits(rawValue: 1 << 11)
    public static let allowsDirectInteraction = AccessibilityTraits(rawValue: 1 << 12)
    public static let causesPageTurn = AccessibilityTraits(rawValue: 1 << 13)
    public static let isModal = AccessibilityTraits(rawValue: 1 << 14)
    public static let isToggle = AccessibilityTraits(rawValue: 1 << 15)
}

public enum AccessibilityChildBehavior: Equatable, Hashable, Sendable {
    case ignore
    case contain
    case combine
}

public extension RangeReplaceableCollection {
    mutating func remove(atOffsets offsets: IndexSet) {
        for offset in offsets.sorted(by: >) {
            if offset >= 0, offset < count {
                let idx = index(startIndex, offsetBy: offset)
                remove(at: idx)
            }
        }
    }
}

public extension MutableCollection where Self: RangeReplaceableCollection {
    mutating func move(fromOffsets source: IndexSet, toOffset destination: Int) {
        let sorted = source.sorted()
        var moved: [Element] = []
        for offset in sorted.reversed() {
            if offset >= 0, offset < count {
                let idx = index(startIndex, offsetBy: offset)
                moved.insert(remove(at: idx), at: 0)
            }
        }
        let removedBeforeDest = sorted.filter { $0 < destination }.count
        let target = Swift.max(0, Swift.min(count, destination - removedBeforeDest))
        let insertIdx = index(startIndex, offsetBy: target)
        insert(contentsOf: moved, at: insertIdx)
    }
}

@MainActor
public struct ActionSheet {
    @MainActor
    public struct Button {
        public let label: Text
        public let action: (() -> Void)?

        public static func `default`(_ label: Text, action: (() -> Void)? = nil) -> Button {
            Button(label: label, action: action)
        }
        public static func cancel(_ label: Text, action: (() -> Void)? = nil) -> Button {
            Button(label: label, action: action)
        }
        public static func cancel(_ action: (() -> Void)? = nil) -> Button {
            Button(label: Text("Cancel"), action: action)
        }
        public static func destructive(_ label: Text, action: (() -> Void)? = nil) -> Button {
            Button(label: label, action: action)
        }
    }

    public let title: Text
    public let message: Text?
    public let buttons: [Button]

    public init(title: Text, message: Text? = nil, buttons: [Button] = [.cancel()]) {
        self.title = title
        self.message = message
        self.buttons = buttons
    }
}

public protocol TextFieldStyle {}
public struct DefaultTextFieldStyle: TextFieldStyle { public init() {} }
public struct PlainTextFieldStyle: TextFieldStyle { public init() {} }
public struct RoundedBorderTextFieldStyle: TextFieldStyle { public init() {} }

extension TextFieldStyle where Self == DefaultTextFieldStyle {
    public static var automatic: DefaultTextFieldStyle { DefaultTextFieldStyle() }
}
extension TextFieldStyle where Self == PlainTextFieldStyle {
    public static var plain: PlainTextFieldStyle { PlainTextFieldStyle() }
}
extension TextFieldStyle where Self == RoundedBorderTextFieldStyle {
    public static var roundedBorder: RoundedBorderTextFieldStyle { RoundedBorderTextFieldStyle() }
}


