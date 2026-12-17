import CoreGraphics
import Foundation
import QuartzCore
import UIKit

// MARK: - Color & ShapeStyle

public protocol ShapeStyle {}

public struct Color: View, ShapeStyle, Equatable, Hashable, Sendable {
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

    public init(_ name: String, bundle: Bundle? = nil) {
        _ = (name, bundle)
        self.uiColor = .label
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
    static var primary: Color { .primary }
    static var secondary: Color { .secondary }
}

internal func _resolveShapeStyleColor(_ style: any ShapeStyle, fallback: UIColor = .label) -> UIColor {
    if let color = style as? Color {
        return color.uiColor
    }
    if let hierarchical = style as? HierarchicalShapeStyle {
        switch hierarchical.level {
        case 0: return .label
        case 1: return .secondaryLabel
        case 2: return .tertiaryLabel
        default: return .quaternaryLabel
        }
    }
    if let material = style as? Material {
        return material.resolvedUIColor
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
    public var customName: String?

    public init(
        size: CGFloat = 17,
        weight: Weight = .regular,
        design: Design = .default,
        isItalic: Bool = false,
        customName: String? = nil
    ) {
        self.size = size
        self.weight = weight
        self.design = design
        self.isItalic = isItalic
        self.customName = customName
    }

    public var uiFont: UIFont {
        if let customName, let f = UIFont(name: customName, size: size) {
            return f
        }
        if design == .monospaced {
            return UIFont.monospacedSystemFont(ofSize: size, weight: weight.uiWeight)
        }
        if isItalic {
            return UIFont.italicSystemFont(ofSize: size)
        }
        return UIFont.systemFont(ofSize: size, weight: weight.uiWeight)
    }

    public static let largeTitle = Font(size: 34, weight: .regular)
    public static let title = Font(size: 28, weight: .regular)
    public static let title2 = Font(size: 22, weight: .regular)
    public static let title3 = Font(size: 20, weight: .regular)
    public static let headline = Font(size: 17, weight: .semibold)
    public static let subheadline = Font(size: 15, weight: .regular)
    public static let body = Font(size: 17, weight: .regular)
    public static let callout = Font(size: 16, weight: .regular)
    public static let footnote = Font(size: 13, weight: .regular)
    public static let caption = Font(size: 12, weight: .regular)
    public static let caption2 = Font(size: 11, weight: .regular)

    public static func system(
        size: CGFloat,
        weight: Weight = .regular,
        design: Design = .default
    ) -> Font {
        Font(size: size, weight: weight, design: design)
    }

    public static func custom(_ name: String, size: CGFloat) -> Font {
        Font(size: size, customName: name)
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

public struct Edge: Equatable, Hashable, Sendable {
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

public struct EdgeInsets: Equatable, Hashable, Sendable {
    public var top: CGFloat
    public var leading: CGFloat
    public var bottom: CGFloat
    public var trailing: CGFloat

    public init(top: CGFloat = 0, leading: CGFloat = 0, bottom: CGFloat = 0, trailing: CGFloat = 0) {
        self.top = top
        self.leading = leading
        self.bottom = bottom
        self.trailing = trailing
    }
}

public struct Axis: Equatable, Hashable, Sendable {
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

public protocol ViewModifier {
    associatedtype Body: View
    typealias Content = _ViewModifier_Content<Self>
    @ViewBuilder func body(content: Self.Content) -> Self.Body
}

public struct _ViewModifier_Content<Modifier: ViewModifier>: View {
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
    public let background: Background
    public let alignment: Alignment
    public var body: Never { fatalError() }
}

public struct _OverlayModifierView<Content: View, Overlay: View>: View {
    public typealias Body = Never
    public let content: Content
    public let overlay: Overlay
    public let alignment: Alignment
    public var body: Never { fatalError() }
}

public struct _ContextModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    internal let mutateContext: @MainActor (inout _OpenPeachRenderContext) -> Void
    public var body: Never { fatalError() }
}

public struct _LayerModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let applyToView: @MainActor (UIView, CGSize) -> Void
    public var body: Never { fatalError() }
}

public struct _ClipShapeModifierView<Content: View, S: Shape>: View {
    public typealias Body = Never
    public let content: Content
    public let shape: S
    public var body: Never { fatalError() }
}

public struct _TapGestureModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let count: Int
    public let action: () -> Void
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

public struct _SheetModifierView<Content: View, SheetContent: View>: View {
    public typealias Body = Never
    public let content: Content
    public let isPresented: Binding<Bool>
    public let sheetContent: () -> SheetContent
    public var body: Never { fatalError() }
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

    func foregroundColor(_ color: Color?) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            if let color {
                ctx.foregroundColor = color.uiColor
            }
        }
    }

    func foregroundStyle<S: ShapeStyle>(_ style: S) -> _ContextModifierView<Self> {
        let resolved = _resolveShapeStyleColor(style, fallback: .label)
        return _ContextModifierView(content: self) { ctx in
            ctx.foregroundColor = resolved
        }
    }

    func tint(_ tint: Color?) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            if let tint {
                ctx.tintColor = tint.uiColor
            }
        }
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
        }
    }

    func cornerRadius(_ radius: CGFloat, antialiased: Bool = true) -> _LayerModifierView<Self> {
        _ = antialiased
        return _LayerModifierView(content: self) { view, _ in
            view.layer.cornerRadius = radius
            view.clipsToBounds = true
        }
    }

    func clipShape<S: Shape>(_ shape: S) -> _ClipShapeModifierView<Self, S> {
        _ClipShapeModifierView(content: self, shape: shape)
    }

    func clipped(antialiased: Bool = false) -> _LayerModifierView<Self> {
        _ = antialiased
        return _LayerModifierView(content: self) { view, _ in
            view.clipsToBounds = true
        }
    }

    func shadow(
        color: Color = Color.black.opacity(0.33),
        radius: CGFloat,
        x: CGFloat = 0,
        y: CGFloat = 0
    ) -> _LayerModifierView<Self> {
        _LayerModifierView(content: self) { view, _ in
            view.layer.shadowColor = color.uiColor.cgColor
            view.layer.shadowOpacity = 1.0
            view.layer.shadowRadius = radius
            view.layer.shadowOffset = CGSize(width: x, height: y)
        }
    }

    func opacity(_ opacity: Double) -> _LayerModifierView<Self> {
        _LayerModifierView(content: self) { view, _ in
            view.alpha = CGFloat(opacity)
        }
    }

    func offset(x: CGFloat = 0, y: CGFloat = 0) -> _LayerModifierView<Self> {
        _LayerModifierView(content: self) { view, _ in
            view.transform = view.transform.translatedBy(x: x, y: y)
        }
    }

    func offset(_ offset: CGSize) -> _LayerModifierView<Self> {
        self.offset(x: offset.width, y: offset.height)
    }

    func scaleEffect(_ s: CGFloat, anchor: UnitPoint = .center) -> _LayerModifierView<Self> {
        _ = anchor
        return _LayerModifierView(content: self) { view, _ in
            view.transform = view.transform.scaledBy(x: s, y: s)
        }
    }

    func scaleEffect(x: CGFloat = 1.0, y: CGFloat = 1.0, anchor: UnitPoint = .center) -> _LayerModifierView<Self> {
        _ = anchor
        return _LayerModifierView(content: self) { view, _ in
            view.transform = view.transform.scaledBy(x: x, y: y)
        }
    }

    func border<S: ShapeStyle>(_ content: S, width: CGFloat = 1) -> _LayerModifierView<Self> {
        let borderColor = _resolveShapeStyleColor(content, fallback: .separator)
        return _LayerModifierView(content: self) { view, _ in
            view.layer.borderColor = borderColor.cgColor
            view.layer.borderWidth = width
        }
    }

    func zIndex(_ value: Double) -> _LayerModifierView<Self> {
        _LayerModifierView(content: self) { view, _ in
            view.layer.zPosition = CGFloat(value)
        }
    }

    func accessibilityIdentifier(_ identifier: String) -> _LayerModifierView<Self> {
        _LayerModifierView(content: self) { view, _ in
            view.accessibilityIdentifier = identifier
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

    func id<ID: Hashable>(_ id: ID) -> _ContextModifierView<Self> {
        let token = String(describing: id)
        return _ContextModifierView(content: self) { ctx in
            ctx.structuralPath += "#\(token)"
        }
    }

    func onTapGesture(count: Int = 1, perform action: @escaping () -> Void) -> _TapGestureModifierView<Self> {
        _TapGestureModifierView(content: self, count: count, action: action)
    }

    func navigationTitle(_ title: String) -> _NavigationTitleModifierView<Self> {
        _NavigationTitleModifierView(content: self, title: title)
    }

    func navigationBarTitleDisplayMode(
        _ displayMode: NavigationBarItem.TitleDisplayMode
    ) -> _NavigationDisplayModeModifierView<Self> {
        _NavigationDisplayModeModifierView(content: self, mode: displayMode)
    }

    func toolbar(@ToolbarContentBuilder content: () -> [ToolbarItem]) -> _ToolbarModifierView<Self> {
        _ToolbarModifierView(content: self, items: content())
    }

    func sheet<SheetContent: View>(
        isPresented: Binding<Bool>,
        onDismiss: (() -> Void)? = nil,
        @ViewBuilder content: @escaping () -> SheetContent
    ) -> _SheetModifierView<Self, SheetContent> {
        _ = onDismiss
        return _SheetModifierView(content: self, isPresented: isPresented, sheetContent: content)
    }

    func ignoresSafeArea() -> Self { self }
    func ignoresSafeArea(_ regions: SafeAreaRegions = .all, edges: Edge.Set = .all) -> Self {
        _ = (regions, edges)
        return self
    }
    func aspectRatio(_ aspectRatio: CGFloat? = nil, contentMode: ContentMode) -> Self {
        _ = (aspectRatio, contentMode)
        return self
    }
    func aspectRatio(_ aspectRatio: CGSize, contentMode: ContentMode) -> Self {
        _ = (aspectRatio, contentMode)
        return self
    }
    func scaledToFit() -> Self { self }
    func scaledToFill() -> Self { self }
    func background<S: ShapeStyle>(
        _ style: S,
        ignoresSafeAreaEdges edges: Edge.Set = .all
    ) -> _BackgroundModifierView<Self, Color> {
        _ = edges
        return _BackgroundModifierView(
            content: self,
            background: Color(_resolveShapeStyleColor(style, fallback: .clear)),
            alignment: .center
        )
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
        _ = secondary
        return foregroundStyle(primary)
    }
    func foregroundStyle<S1: ShapeStyle, S2: ShapeStyle, S3: ShapeStyle>(
        _ primary: S1,
        _ secondary: S2,
        _ tertiary: S3
    ) -> _ContextModifierView<Self> {
        _ = (secondary, tertiary)
        return foregroundStyle(primary)
    }
    func onAppear(perform action: (() -> Void)? = nil) -> Self {
        action?()
        return self
    }
    func onDisappear(perform action: (() -> Void)? = nil) -> Self {
        _ = action
        return self
    }
    func controlSize(_ controlSize: ControlSize) -> Self {
        _ = controlSize
        return self
    }
    func compositingGroup() -> Self { self }
    func drawingGroup(opaque: Bool = false, colorMode: ColorRenderingMode = .nonLinear) -> Self {
        _ = (opaque, colorMode)
        return self
    }
    func task(
        priority: TaskPriority = .userInitiated,
        _ action: @escaping @Sendable () async -> Void
    ) -> Self {
        _ = (priority, action)
        return self
    }
    func task<T: Equatable>(
        id value: T,
        priority: TaskPriority = .userInitiated,
        _ action: @escaping @Sendable () async -> Void
    ) -> Self {
        _ = (value, priority, action)
        return self
    }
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
