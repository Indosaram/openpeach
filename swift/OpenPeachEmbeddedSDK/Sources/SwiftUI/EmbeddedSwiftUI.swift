import OpenPeachCommit

// MARK: - Core Geometry Types (Embedded-Safe, Zero Foundation)

public typealias CGFloat = Double

public struct CGPoint: Sendable {
    public var x: CGFloat
    public var y: CGFloat
    public static let zero = CGPoint(x: 0, y: 0)
    public init(x: CGFloat = 0, y: CGFloat = 0) {
        self.x = x
        self.y = y
    }
}

public struct CGSize: Sendable {
    public var width: CGFloat
    public var height: CGFloat
    public static let zero = CGSize(width: 0, height: 0)
    public init(width: CGFloat = 0, height: CGFloat = 0) {
        self.width = width
        self.height = height
    }
}

public struct CGRect: Sendable {
    public var origin: CGPoint
    public var size: CGSize
    public static let zero = CGRect(x: 0, y: 0, width: 0, height: 0)
    public var width: CGFloat { size.width }
    public var height: CGFloat { size.height }
    public var minX: CGFloat { origin.x }
    public var minY: CGFloat { origin.y }
    public var maxX: CGFloat { origin.x + size.width }
    public var maxY: CGFloat { origin.y + size.height }

    public init(origin: CGPoint, size: CGSize) {
        self.origin = origin
        self.size = size
    }

    public init(x: CGFloat, y: CGFloat, width: CGFloat, height: CGFloat) {
        self.origin = CGPoint(x: x, y: y)
        self.size = CGSize(width: width, height: height)
    }

    public func contains(_ point: CGPoint) -> Bool {
        point.x >= minX && point.x <= maxX && point.y >= minY && point.y <= maxY
    }
}

// MARK: - Color (Exact iOS sRGB values matching OpenPeachSDK UIColor.swift)

public struct _RGBA: Sendable {
    public var r: Double
    public var g: Double
    public var b: Double
    public var a: Double
    public init(_ r: Double, _ g: Double, _ b: Double, _ a: Double = 1.0) {
        self.r = r
        self.g = g
        self.b = b
        self.a = a
    }
}

public struct Color: View, Sendable {
    public typealias Body = Never
    public let light: _RGBA
    public let dark: _RGBA

    public init(red: Double, green: Double, blue: Double, opacity: Double = 1.0) {
        let c = _RGBA(red, green, blue, opacity)
        self.light = c
        self.dark = c
    }

    public init(white: Double, opacity: Double = 1.0) {
        let c = _RGBA(white, white, white, opacity)
        self.light = c
        self.dark = c
    }

    internal init(light: _RGBA, dark: _RGBA) {
        self.light = light
        self.dark = dark
    }

    public func opacity(_ opacity: Double) -> Color {
        Color(
            light: _RGBA(light.r, light.g, light.b, light.a * opacity),
            dark: _RGBA(dark.r, dark.g, dark.b, dark.a * opacity)
        )
    }

    internal func resolved(isDark: Bool) -> _RGBA {
        isDark ? dark : light
    }

    private static func rgba(_ r: Double, _ g: Double, _ b: Double, _ a: Double = 1.0) -> _RGBA {
        _RGBA(r / 255.0, g / 255.0, b / 255.0, a)
    }

    public static let red = Color(light: rgba(255, 56, 60), dark: rgba(255, 66, 69))
    public static let orange = Color(light: rgba(255, 141, 40), dark: rgba(255, 146, 48))
    public static let yellow = Color(light: rgba(255, 204, 0), dark: rgba(255, 214, 10))
    public static let green = Color(light: rgba(52, 199, 89), dark: rgba(48, 209, 88))
    public static let mint = Color(light: rgba(0, 199, 190), dark: rgba(99, 230, 226))
    public static let teal = Color(light: rgba(0, 195, 208), dark: rgba(0, 210, 224))
    public static let cyan = Color(light: rgba(50, 173, 230), dark: rgba(100, 210, 255))
    public static let blue = Color(light: rgba(0, 136, 255), dark: rgba(0, 145, 255))
    public static let indigo = Color(light: rgba(97, 85, 245), dark: rgba(109, 124, 255))
    public static let purple = Color(light: rgba(203, 48, 224), dark: rgba(219, 52, 242))
    public static let pink = Color(light: rgba(255, 45, 85), dark: rgba(255, 55, 95))
    public static let brown = Color(light: rgba(162, 132, 94), dark: rgba(172, 142, 104))
    public static let gray = Color(light: rgba(142, 142, 147), dark: rgba(142, 142, 147))
    public static let white = Color(red: 1, green: 1, blue: 1, opacity: 1)
    public static let black = Color(red: 0, green: 0, blue: 0, opacity: 1)
    public static let clear = Color(red: 0, green: 0, blue: 0, opacity: 0)
    public static let primary = Color(light: rgba(0, 0, 0, 1), dark: rgba(255, 255, 255, 1))
    public static let secondary = Color(light: rgba(60, 60, 67, 0.6), dark: rgba(235, 235, 245, 0.6))
    public static let accentColor = blue
    public static let systemBackground = Color(light: rgba(255, 255, 255, 1), dark: rgba(0, 0, 0, 1))
    public static let secondarySystemBackground = Color(light: rgba(242, 242, 247, 1), dark: rgba(28, 28, 30, 1))
    public static let tertiarySystemBackground = Color(light: rgba(255, 255, 255, 1), dark: rgba(44, 44, 46, 1))

    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        let w = proposal.width ?? 0
        let h = proposal.height ?? 0
        var box = _LayoutBox(size: CGSize(width: w, height: h))
        box.backgroundColor = resolved(isDark: context.isDark)
        box.isFlexibleWidth = proposal.width == nil
        box.isFlexibleHeight = proposal.height == nil
        return box
    }
}

// MARK: - Font

public struct Font: Sendable {
    public struct Weight: Sendable {
        public let rawValue: Double
        public init(_ rawValue: Double) { self.rawValue = rawValue }
        public static let ultraLight = Weight(-0.8)
        public static let thin = Weight(-0.6)
        public static let light = Weight(-0.4)
        public static let regular = Weight(0.0)
        public static let medium = Weight(0.23)
        public static let semibold = Weight(0.3)
        public static let bold = Weight(0.4)
        public static let heavy = Weight(0.56)
        public static let black = Weight(0.62)
    }

    public var size: Double
    public var weight: Weight
    public var family: String

    public init(size: Double = 17, weight: Weight = .regular, family: String = "") {
        self.size = size
        self.weight = weight
        self.family = family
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

    public enum Design: Sendable {
        case `default`, rounded, monospaced, serif
    }

    public static func system(size: CGFloat, weight: Weight = .regular, design: Design = .default) -> Font {
        let fam: String
        switch design {
        case .default: fam = ""
        case .rounded: fam = "SF Pro Rounded"
        case .monospaced: fam = "SF Mono"
        case .serif: fam = "New York"
        }
        return Font(size: size, weight: weight, family: fam)
    }

    public func bold() -> Font { Font(size: size, weight: .bold, family: family) }
    public func weight(_ weight: Weight) -> Font { Font(size: size, weight: weight, family: family) }
    public func monospaced() -> Font { Font(size: size, weight: weight, family: "SF Mono") }
}

// MARK: - Alignment, Edge, TextAlignment

public struct EdgeInsets: Sendable {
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

public enum Edge: Sendable {
    case top, leading, bottom, trailing

    public struct Set: OptionSet, Sendable {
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

public enum HorizontalAlignment: Sendable {
    case leading, center, trailing
}

public enum VerticalAlignment: Sendable {
    case top, center, bottom
}

public struct Alignment: Sendable {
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

public enum TextAlignment: UInt32, Sendable {
    case leading = 0
    case center = 1
    case trailing = 2
}

public enum Axis: Sendable {
    case horizontal, vertical

    public struct Set: OptionSet, Sendable {
        public let rawValue: Int
        public init(rawValue: Int) { self.rawValue = rawValue }
        public static let horizontal = Set(rawValue: 1 << 0)
        public static let vertical = Set(rawValue: 1 << 1)
    }
}

public enum ContentMode: Sendable {
    case fit, fill
}

// MARK: - Render Environment & Concrete Layout Box

public struct _ProposedSize {
    public var width: CGFloat?
    public var height: CGFloat?
    public init(width: CGFloat? = nil, height: CGFloat? = nil) {
        self.width = width
        self.height = height
    }
}

public struct _RenderEnv {
    public var isDark: Bool = false
    public var font: Font = .body
    public var foregroundColor: Color = .primary
    public var tintColor: Color = .blue
    public var textAlignment: TextAlignment = .leading
    public var lineLimit: Int? = nil
    public var isDisabled: Bool = false
    public init() {}
}

public struct _TextContent {
    public var text: String
    public var font: Font
    public var color: _RGBA
    public var alignment: UInt32
    public var numberOfLines: UInt32
}

public struct _ImageContent {
    public var imageId: UInt32
    public var renderingMode: UInt32
    public var tint: _RGBA
    public var contentsGravity: UInt32
}

public struct _LayoutBox {
    public var origin: CGPoint = .zero
    public var size: CGSize = .zero
    public var kind: UInt32 = UInt32(OP_KIND_LAYER)
    public var backgroundColor: _RGBA? = nil
    public var cornerRadius: Double = 0
    public var cornerCurve: UInt32 = UInt32(OP_CORNER_CURVE_CIRCULAR)
    public var borderWidth: Double = 0
    public var borderColor: _RGBA? = nil
    public var opacity: Double = 1.0
    public var masksToBounds: Bool = false
    public var shadowColor: _RGBA? = nil
    public var shadowOpacity: Double = 0
    public var shadowRadius: Double = 0
    public var shadowOffset: CGSize = .zero
    public var textContent: _TextContent? = nil
    public var imageContent: _ImageContent? = nil
    public var children: [_LayoutBox] = []
    public var isSpacer: Bool = false
    public var isFlexibleWidth: Bool = false
    public var isFlexibleHeight: Bool = false
    public var tapAction: (() -> Void)? = nil

    public init(size: CGSize = .zero) {
        self.size = size
    }
}

// MARK: - View Protocol (Pure Monomorphized Generics, Zero Existentials)

public protocol View {
    associatedtype Body: View
    @ViewBuilder var body: Self.Body { get }
    func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox
    func _embeddedCollectChildren(in proposal: _ProposedSize, context: _RenderEnv, into out: inout [_LayoutBox])
}

extension View {
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        body._embeddedBuild(in: proposal, context: context)
    }

    public func _embeddedCollectChildren(in proposal: _ProposedSize, context: _RenderEnv, into out: inout [_LayoutBox]) {
        out.append(_embeddedBuild(in: proposal, context: context))
    }
}

extension Never: View {
    public typealias Body = Never
    public var body: Never { fatalError() }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        _LayoutBox()
    }
}

public struct EmptyView: View {
    public typealias Body = Never
    public init() {}
    public var body: Never { fatalError() }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        _LayoutBox()
    }
    public func _embeddedCollectChildren(in proposal: _ProposedSize, context: _RenderEnv, into out: inout [_LayoutBox]) {}
}

// MARK: - TupleView Specializations (Zero Existentials)

public struct TupleView2<C0: View, C1: View>: View {
    public typealias Body = Never
    public let c0: C0
    public let c1: C1
    public init(_ c0: C0, _ c1: C1) { self.c0 = c0; self.c1 = c1 }
    public var body: Never { fatalError() }
    public func _embeddedCollectChildren(in proposal: _ProposedSize, context: _RenderEnv, into out: inout [_LayoutBox]) {
        c0._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c1._embeddedCollectChildren(in: proposal, context: context, into: &out)
    }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        VStack { self }._embeddedBuild(in: proposal, context: context)
    }
}

public struct TupleView3<C0: View, C1: View, C2: View>: View {
    public typealias Body = Never
    public let c0: C0; public let c1: C1; public let c2: C2
    public init(_ c0: C0, _ c1: C1, _ c2: C2) { self.c0 = c0; self.c1 = c1; self.c2 = c2 }
    public var body: Never { fatalError() }
    public func _embeddedCollectChildren(in proposal: _ProposedSize, context: _RenderEnv, into out: inout [_LayoutBox]) {
        c0._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c1._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c2._embeddedCollectChildren(in: proposal, context: context, into: &out)
    }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        VStack { self }._embeddedBuild(in: proposal, context: context)
    }
}

public struct TupleView4<C0: View, C1: View, C2: View, C3: View>: View {
    public typealias Body = Never
    public let c0: C0; public let c1: C1; public let c2: C2; public let c3: C3
    public init(_ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3) { self.c0 = c0; self.c1 = c1; self.c2 = c2; self.c3 = c3 }
    public var body: Never { fatalError() }
    public func _embeddedCollectChildren(in proposal: _ProposedSize, context: _RenderEnv, into out: inout [_LayoutBox]) {
        c0._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c1._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c2._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c3._embeddedCollectChildren(in: proposal, context: context, into: &out)
    }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        VStack { self }._embeddedBuild(in: proposal, context: context)
    }
}

public struct TupleView5<C0: View, C1: View, C2: View, C3: View, C4: View>: View {
    public typealias Body = Never
    public let c0: C0; public let c1: C1; public let c2: C2; public let c3: C3; public let c4: C4
    public init(_ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4) { self.c0 = c0; self.c1 = c1; self.c2 = c2; self.c3 = c3; self.c4 = c4 }
    public var body: Never { fatalError() }
    public func _embeddedCollectChildren(in proposal: _ProposedSize, context: _RenderEnv, into out: inout [_LayoutBox]) {
        c0._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c1._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c2._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c3._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c4._embeddedCollectChildren(in: proposal, context: context, into: &out)
    }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        VStack { self }._embeddedBuild(in: proposal, context: context)
    }
}

public struct TupleView6<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View>: View {
    public typealias Body = Never
    public let c0: C0; public let c1: C1; public let c2: C2; public let c3: C3; public let c4: C4; public let c5: C5
    public init(_ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5) {
        self.c0 = c0; self.c1 = c1; self.c2 = c2; self.c3 = c3; self.c4 = c4; self.c5 = c5
    }
    public var body: Never { fatalError() }
    public func _embeddedCollectChildren(in proposal: _ProposedSize, context: _RenderEnv, into out: inout [_LayoutBox]) {
        c0._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c1._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c2._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c3._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c4._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c5._embeddedCollectChildren(in: proposal, context: context, into: &out)
    }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        VStack { self }._embeddedBuild(in: proposal, context: context)
    }
}

public struct TupleView7<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View, C6: View>: View {
    public typealias Body = Never
    public let c0: C0; public let c1: C1; public let c2: C2; public let c3: C3; public let c4: C4; public let c5: C5; public let c6: C6
    public init(_ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5, _ c6: C6) {
        self.c0 = c0; self.c1 = c1; self.c2 = c2; self.c3 = c3; self.c4 = c4; self.c5 = c5; self.c6 = c6
    }
    public var body: Never { fatalError() }
    public func _embeddedCollectChildren(in proposal: _ProposedSize, context: _RenderEnv, into out: inout [_LayoutBox]) {
        c0._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c1._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c2._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c3._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c4._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c5._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c6._embeddedCollectChildren(in: proposal, context: context, into: &out)
    }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        VStack { self }._embeddedBuild(in: proposal, context: context)
    }
}

public struct TupleView8<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View, C6: View, C7: View>: View {
    public typealias Body = Never
    public let c0: C0; public let c1: C1; public let c2: C2; public let c3: C3; public let c4: C4; public let c5: C5; public let c6: C6; public let c7: C7
    public init(_ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5, _ c6: C6, _ c7: C7) {
        self.c0 = c0; self.c1 = c1; self.c2 = c2; self.c3 = c3; self.c4 = c4; self.c5 = c5; self.c6 = c6; self.c7 = c7
    }
    public var body: Never { fatalError() }
    public func _embeddedCollectChildren(in proposal: _ProposedSize, context: _RenderEnv, into out: inout [_LayoutBox]) {
        c0._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c1._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c2._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c3._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c4._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c5._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c6._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c7._embeddedCollectChildren(in: proposal, context: context, into: &out)
    }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        VStack { self }._embeddedBuild(in: proposal, context: context)
    }
}

public struct TupleView9<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View, C6: View, C7: View, C8: View>: View {
    public typealias Body = Never
    public let c0: C0; public let c1: C1; public let c2: C2; public let c3: C3; public let c4: C4; public let c5: C5; public let c6: C6; public let c7: C7; public let c8: C8
    public init(_ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5, _ c6: C6, _ c7: C7, _ c8: C8) {
        self.c0 = c0; self.c1 = c1; self.c2 = c2; self.c3 = c3; self.c4 = c4; self.c5 = c5; self.c6 = c6; self.c7 = c7; self.c8 = c8
    }
    public var body: Never { fatalError() }
    public func _embeddedCollectChildren(in proposal: _ProposedSize, context: _RenderEnv, into out: inout [_LayoutBox]) {
        c0._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c1._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c2._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c3._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c4._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c5._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c6._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c7._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c8._embeddedCollectChildren(in: proposal, context: context, into: &out)
    }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        VStack { self }._embeddedBuild(in: proposal, context: context)
    }
}

public struct TupleView10<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View, C6: View, C7: View, C8: View, C9: View>: View {
    public typealias Body = Never
    public let c0: C0; public let c1: C1; public let c2: C2; public let c3: C3; public let c4: C4; public let c5: C5; public let c6: C6; public let c7: C7; public let c8: C8; public let c9: C9
    public init(_ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5, _ c6: C6, _ c7: C7, _ c8: C8, _ c9: C9) {
        self.c0 = c0; self.c1 = c1; self.c2 = c2; self.c3 = c3; self.c4 = c4; self.c5 = c5; self.c6 = c6; self.c7 = c7; self.c8 = c8; self.c9 = c9
    }
    public var body: Never { fatalError() }
    public func _embeddedCollectChildren(in proposal: _ProposedSize, context: _RenderEnv, into out: inout [_LayoutBox]) {
        c0._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c1._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c2._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c3._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c4._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c5._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c6._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c7._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c8._embeddedCollectChildren(in: proposal, context: context, into: &out)
        c9._embeddedCollectChildren(in: proposal, context: context, into: &out)
    }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        VStack { self }._embeddedBuild(in: proposal, context: context)
    }
}

public struct _ConditionalContent<TrueContent: View, FalseContent: View>: View {
    public typealias Body = Never
    public enum Storage {
        case trueContent(TrueContent)
        case falseContent(FalseContent)
    }
    public let storage: Storage
    public init(storage: Storage) { self.storage = storage }
    public var body: Never { fatalError() }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        switch storage {
        case .trueContent(let v): return v._embeddedBuild(in: proposal, context: context)
        case .falseContent(let v): return v._embeddedBuild(in: proposal, context: context)
        }
    }
    public func _embeddedCollectChildren(in proposal: _ProposedSize, context: _RenderEnv, into out: inout [_LayoutBox]) {
        switch storage {
        case .trueContent(let v): v._embeddedCollectChildren(in: proposal, context: context, into: &out)
        case .falseContent(let v): v._embeddedCollectChildren(in: proposal, context: context, into: &out)
        }
    }
}

extension Optional: View where Wrapped: View {
    public typealias Body = Never
    public var body: Never { fatalError() }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        if let v = self { return v._embeddedBuild(in: proposal, context: context) }
        return _LayoutBox()
    }
    public func _embeddedCollectChildren(in proposal: _ProposedSize, context: _RenderEnv, into out: inout [_LayoutBox]) {
        if let v = self { v._embeddedCollectChildren(in: proposal, context: context, into: &out) }
    }
}

@resultBuilder
public struct ViewBuilder {
    public static func buildBlock() -> EmptyView { EmptyView() }
    public static func buildBlock<C0: View>(_ c0: C0) -> C0 { c0 }
    public static func buildBlock<C0: View, C1: View>(_ c0: C0, _ c1: C1) -> TupleView2<C0, C1> {
        TupleView2(c0, c1)
    }
    public static func buildBlock<C0: View, C1: View, C2: View>(_ c0: C0, _ c1: C1, _ c2: C2) -> TupleView3<C0, C1, C2> {
        TupleView3(c0, c1, c2)
    }
    public static func buildBlock<C0: View, C1: View, C2: View, C3: View>(_ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3) -> TupleView4<C0, C1, C2, C3> {
        TupleView4(c0, c1, c2, c3)
    }
    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View>(_ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4) -> TupleView5<C0, C1, C2, C3, C4> {
        TupleView5(c0, c1, c2, c3, c4)
    }
    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View>(_ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5) -> TupleView6<C0, C1, C2, C3, C4, C5> {
        TupleView6(c0, c1, c2, c3, c4, c5)
    }
    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View, C6: View>(_ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5, _ c6: C6) -> TupleView7<C0, C1, C2, C3, C4, C5, C6> {
        TupleView7(c0, c1, c2, c3, c4, c5, c6)
    }
    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View, C6: View, C7: View>(_ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5, _ c6: C6, _ c7: C7) -> TupleView8<C0, C1, C2, C3, C4, C5, C6, C7> {
        TupleView8(c0, c1, c2, c3, c4, c5, c6, c7)
    }
    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View, C6: View, C7: View, C8: View>(_ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5, _ c6: C6, _ c7: C7, _ c8: C8) -> TupleView9<C0, C1, C2, C3, C4, C5, C6, C7, C8> {
        TupleView9(c0, c1, c2, c3, c4, c5, c6, c7, c8)
    }
    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View, C6: View, C7: View, C8: View, C9: View>(_ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5, _ c6: C6, _ c7: C7, _ c8: C8, _ c9: C9) -> TupleView10<C0, C1, C2, C3, C4, C5, C6, C7, C8, C9> {
        TupleView10(c0, c1, c2, c3, c4, c5, c6, c7, c8, c9)
    }
    public static func buildOptional<C: View>(_ content: C?) -> C? { content }
    public static func buildEither<T: View, F: View>(first: T) -> _ConditionalContent<T, F> {
        _ConditionalContent(storage: .trueContent(first))
    }
    public static func buildEither<T: View, F: View>(second: F) -> _ConditionalContent<T, F> {
        _ConditionalContent(storage: .falseContent(second))
    }
}

// MARK: - State & Binding

public final class _EmbeddedStateBox<Value> {
    public var value: Value
    public init(_ value: Value) { self.value = value }
}

@propertyWrapper
public struct State<Value> {
    private let box: _EmbeddedStateBox<Value>
    public init(wrappedValue: Value) {
        self.box = _EmbeddedStateBox(wrappedValue)
    }
    public var wrappedValue: Value {
        get { box.value }
        nonmutating set {
            box.value = newValue
            _EmbeddedRuntime.shared.markDirty()
        }
    }
    public var projectedValue: Binding<Value> {
        Binding(
            get: { box.value },
            set: { newVal in
                box.value = newVal
                _EmbeddedRuntime.shared.markDirty()
            }
        )
    }
}

@propertyWrapper
public struct Binding<Value> {
    private let getter: () -> Value
    private let setter: (Value) -> Void
    public init(get: @escaping () -> Value, set: @escaping (Value) -> Void) {
        self.getter = get
        self.setter = set
    }
    public var wrappedValue: Value {
        get { getter() }
        nonmutating set { setter(newValue) }
    }
}

// MARK: - Primitives: Text, Shapes, Spacer, Divider, Button

public struct Text: View {
    public typealias Body = Never
    public let content: String
    private var localFont: Font? = nil
    private var localColor: Color? = nil

    public init(_ content: String) {
        self.content = content
    }

    public func font(_ font: Font) -> Text {
        var copy = self
        copy.localFont = font
        return copy
    }

    public func foregroundColor(_ color: Color?) -> Text {
        var copy = self
        copy.localColor = color
        return copy
    }

    public func foregroundStyle(_ color: Color) -> Text {
        foregroundColor(color)
    }

    public func bold() -> Text {
        var copy = self
        let base = copy.localFont ?? .body
        copy.localFont = base.bold()
        return copy
    }

    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        let font = localFont ?? context.font
        let color = (localColor ?? context.foregroundColor).resolved(isDark: context.isDark)
        let lines = UInt32(max(0, context.lineLimit ?? 0))
        let payload = _TextContent(
            text: content,
            font: font,
            color: color,
            alignment: context.textAlignment.rawValue,
            numberOfLines: lines
        )
        let measured = _EmbeddedOPCMWriter.measureText(payload, maxWidth: proposal.width ?? 0)
        var box = _LayoutBox(size: measured)
        box.kind = UInt32(OP_KIND_TEXT)
        box.textContent = payload
        return box
    }
}

public struct Rectangle: View {
    public typealias Body = Never
    private var fillColor: Color? = nil
    public init() {}
    public func fill(_ color: Color) -> Rectangle {
        var copy = self
        copy.fillColor = color
        return copy
    }
    public var body: Never { fatalError() }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        var box = _LayoutBox(size: CGSize(width: proposal.width ?? 0, height: proposal.height ?? 0))
        box.backgroundColor = (fillColor ?? context.foregroundColor).resolved(isDark: context.isDark)
        return box
    }
}

public struct RoundedRectangle: View {
    public typealias Body = Never
    public let cornerRadius: CGFloat
    private var fillColor: Color? = nil
    public init(cornerRadius: CGFloat) {
        self.cornerRadius = cornerRadius
    }
    public func fill(_ color: Color) -> RoundedRectangle {
        var copy = self
        copy.fillColor = color
        return copy
    }
    public var body: Never { fatalError() }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        var box = _LayoutBox(size: CGSize(width: proposal.width ?? 0, height: proposal.height ?? 0))
        box.backgroundColor = (fillColor ?? context.foregroundColor).resolved(isDark: context.isDark)
        box.cornerRadius = cornerRadius
        box.cornerCurve = UInt32(OP_CORNER_CURVE_CIRCULAR)
        box.masksToBounds = true
        return box
    }
}

public struct Circle: View {
    public typealias Body = Never
    private var fillColor: Color? = nil
    public init() {}
    public func fill(_ color: Color) -> Circle {
        var copy = self
        copy.fillColor = color
        return copy
    }
    public var body: Never { fatalError() }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        let side = min(proposal.width ?? 0, proposal.height ?? 0)
        var box = _LayoutBox(size: CGSize(width: side, height: side))
        box.backgroundColor = (fillColor ?? context.foregroundColor).resolved(isDark: context.isDark)
        box.cornerRadius = side * 0.5
        box.masksToBounds = true
        return box
    }
}

public struct Spacer: View {
    public typealias Body = Never
    public let minLength: CGFloat
    public init(minLength: CGFloat = 0) { self.minLength = minLength }
    public var body: Never { fatalError() }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        var box = _LayoutBox(size: CGSize(width: minLength, height: minLength))
        box.isSpacer = true
        return box
    }
}

public struct Divider: View {
    public typealias Body = Never
    public init() {}
    public var body: Never { fatalError() }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        var box = _LayoutBox(size: CGSize(width: proposal.width ?? 100, height: 1.0))
        box.backgroundColor = _RGBA(0.235, 0.235, 0.263, 0.29)
        return box
    }
}

public struct Button<Label: View>: View {
    public typealias Body = Never
    public let action: () -> Void
    public let label: Label

    public init(action: @escaping () -> Void, @ViewBuilder label: () -> Label) {
        self.action = action
        self.label = label()
    }

    public init(_ title: String, action: @escaping () -> Void) where Label == Text {
        self.action = action
        self.label = Text(title)
    }

    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        var btnEnv = context
        btnEnv.foregroundColor = context.isDisabled ? .secondary : context.tintColor
        var box = label._embeddedBuild(in: proposal, context: btnEnv)
        if !context.isDisabled {
            box.tapAction = action
        }
        return box
    }
}

public struct Capsule: View {
    public typealias Body = Never
    private var fillColor: Color? = nil
    public init() {}
    public func fill(_ color: Color) -> Capsule {
        var copy = self
        copy.fillColor = color
        return copy
    }
    public var body: Never { fatalError() }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        let w = proposal.width ?? 0
        let h = proposal.height ?? 0
        var box = _LayoutBox(size: CGSize(width: w, height: h))
        box.backgroundColor = (fillColor ?? context.foregroundColor).resolved(isDark: context.isDark)
        box.cornerRadius = min(w, h) * 0.5
        box.cornerCurve = UInt32(OP_CORNER_CURVE_CONTINUOUS)
        box.masksToBounds = true
        return box
    }
}

public struct Image: View {
    public typealias Body = Never

    public enum TemplateRenderingMode: Sendable {
        case original
        case template
    }

    private let name: String
    private let isSystemSymbol: Bool
    private var isResizable: Bool = false
    private var contentMode: ContentMode = .fit
    private var modeOverride: TemplateRenderingMode? = nil

    public init(systemName: String) {
        self.name = systemName
        self.isSystemSymbol = true
    }

    public init(_ name: String) {
        self.name = name
        self.isSystemSymbol = false
    }

    public func resizable() -> Image {
        var copy = self
        copy.isResizable = true
        return copy
    }

    public func aspectRatio(contentMode: ContentMode) -> Image {
        var copy = self
        copy.contentMode = contentMode
        return copy
    }

    public func scaledToFit() -> Image {
        aspectRatio(contentMode: .fit)
    }

    public func scaledToFill() -> Image {
        aspectRatio(contentMode: .fill)
    }

    public func renderingMode(_ renderingMode: TemplateRenderingMode?) -> Image {
        var copy = self
        copy.modeOverride = renderingMode
        return copy
    }

    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        let lookupName = isSystemSymbol ? "sf:\(name)" : name
        var info = op_image_info_t()
        let imgId: Int32 = lookupName.utf8.withContiguousStorageIfAvailable { buf -> Int32 in
            guard let base = buf.baseAddress else { return -1 }
            return op_image_info(base, UInt32(buf.count), &info)
        } ?? {
            let bytes = Array(lookupName.utf8)
            return bytes.withUnsafeBufferPointer { buf -> Int32 in
                guard let base = buf.baseAddress else { return -1 }
                return op_image_info(base, UInt32(buf.count), &info)
            }
        }()

        let resolvedTint = context.foregroundColor.resolved(isDark: context.isDark)
        let renderingMode: UInt32
        if let explicit = modeOverride {
            renderingMode = explicit == .template ? UInt32(OP_IMAGE_RENDERING_TEMPLATE) : UInt32(OP_IMAGE_RENDERING_ORIGINAL)
        } else {
            renderingMode = isSystemSymbol ? UInt32(OP_IMAGE_RENDERING_TEMPLATE) : UInt32(OP_IMAGE_RENDERING_ORIGINAL)
        }

        if imgId > 0 {
            let intrinsicW = info.width > 0 ? info.width : context.font.size
            let intrinsicH = info.height > 0 ? info.height : context.font.size
            let targetW = isResizable ? (proposal.width ?? intrinsicW) : intrinsicW
            let targetH = isResizable ? (proposal.height ?? intrinsicH) : intrinsicH
            var box = _LayoutBox(size: CGSize(width: targetW, height: targetH))
            box.kind = UInt32(OP_KIND_IMAGE)
            box.masksToBounds = contentMode == .fill
            box.imageContent = _ImageContent(
                imageId: UInt32(imgId),
                renderingMode: renderingMode,
                tint: resolvedTint,
                contentsGravity: contentMode == .fill
                    ? UInt32(OP_GRAVITY_RESIZE_ASPECT_FILL)
                    : UInt32(OP_GRAVITY_RESIZE_ASPECT)
            )
            return box
        }

        // Deterministic fallback for SF Symbols / unresolved images:
        // render a clean icon badge / glyph sized to the active font or proposed frame.
        let glyphSize = isResizable
            ? min(proposal.width ?? context.font.size, proposal.height ?? context.font.size)
            : max(16.0, context.font.size)
        let fallbackGlyph = Self.fallbackSymbolGlyph(for: name)
        let payload = _TextContent(
            text: fallbackGlyph,
            font: Font(size: glyphSize, weight: context.font.weight),
            color: resolvedTint,
            alignment: UInt32(OP_TEXT_ALIGN_CENTER),
            numberOfLines: 1
        )
        let targetW = isResizable ? (proposal.width ?? glyphSize) : glyphSize
        let targetH = isResizable ? (proposal.height ?? glyphSize) : glyphSize
        var box = _LayoutBox(size: CGSize(width: targetW, height: targetH))
        box.kind = UInt32(OP_KIND_TEXT)
        box.textContent = payload
        return box
    }

    private static func utf8Equals(_ a: String, _ b: StaticString) -> Bool {
        let aUtf8 = a.utf8
        if aUtf8.count != b.utf8CodeUnitCount { return false }
        var idx = 0
        let base = b.utf8Start
        for byte in aUtf8 {
            if byte != base[idx] { return false }
            idx += 1
        }
        return true
    }

    private static func fallbackSymbolGlyph(for symbolName: String) -> String {
        if utf8Equals(symbolName, "star") || utf8Equals(symbolName, "star.fill") { return "★" }
        if utf8Equals(symbolName, "heart") || utf8Equals(symbolName, "heart.fill") { return "♥" }
        if utf8Equals(symbolName, "checkmark") || utf8Equals(symbolName, "checkmark.circle") || utf8Equals(symbolName, "checkmark.circle.fill") { return "✓" }
        if utf8Equals(symbolName, "xmark") || utf8Equals(symbolName, "xmark.circle") || utf8Equals(symbolName, "xmark.circle.fill") { return "✕" }
        if utf8Equals(symbolName, "plus") || utf8Equals(symbolName, "plus.circle") || utf8Equals(symbolName, "plus.circle.fill") { return "+" }
        if utf8Equals(symbolName, "minus") || utf8Equals(symbolName, "minus.circle") || utf8Equals(symbolName, "minus.circle.fill") { return "−" }
        if utf8Equals(symbolName, "chevron.right") { return "›" }
        if utf8Equals(symbolName, "chevron.left") { return "‹" }
        if utf8Equals(symbolName, "magnifyingglass") { return "⌕" }
        if utf8Equals(symbolName, "gear") || utf8Equals(symbolName, "gearshape") || utf8Equals(symbolName, "gearshape.fill") { return "⚙" }
        if utf8Equals(symbolName, "bell") || utf8Equals(symbolName, "bell.fill") { return "🔔" }
        if utf8Equals(symbolName, "person") || utf8Equals(symbolName, "person.fill") || utf8Equals(symbolName, "person.circle") || utf8Equals(symbolName, "person.circle.fill") { return "●" }
        return "◆"
    }
}

public struct Toggle<Label: View>: View {
    public typealias Body = Never
    public let isOn: Binding<Bool>
    public let label: Label

    public init(isOn: Binding<Bool>, @ViewBuilder label: () -> Label) {
        self.isOn = isOn
        self.label = label()
    }

    public init(_ title: String, isOn: Binding<Bool>) where Label == Text {
        self.isOn = isOn
        self.label = Text(title)
    }

    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        let trackW: CGFloat = 51
        let trackH: CGFloat = 31
        let thumbSize: CGFloat = 27
        let thumbInset: CGFloat = 2
        let spacing: CGFloat = 12

        let labelMaxW = proposal.width.map { max(0, $0 - trackW - spacing) }
        var labelBox = label._embeddedBuild(
            in: _ProposedSize(width: labelMaxW, height: proposal.height),
            context: context
        )

        let totalW = proposal.width ?? (labelBox.size.width + spacing + trackW)
        let totalH = max(labelBox.size.height, trackH)
        labelBox.origin = CGPoint(x: 0, y: (totalH - labelBox.size.height) * 0.5)

        let on = isOn.wrappedValue
        var thumb = _LayoutBox(size: CGSize(width: thumbSize, height: thumbSize))
        thumb.backgroundColor = Color.white.resolved(isDark: context.isDark)
        thumb.cornerRadius = thumbSize * 0.5
        thumb.masksToBounds = true
        thumb.origin = CGPoint(
            x: on ? (trackW - thumbSize - thumbInset) : thumbInset,
            y: thumbInset
        )

        var track = _LayoutBox(size: CGSize(width: trackW, height: trackH))
        track.origin = CGPoint(x: max(labelBox.size.width + spacing, totalW - trackW), y: (totalH - trackH) * 0.5)
        track.backgroundColor = (on ? Color.green : Color.gray.opacity(0.35)).resolved(isDark: context.isDark)
        track.cornerRadius = trackH * 0.5
        track.cornerCurve = UInt32(OP_CORNER_CURVE_CONTINUOUS)
        track.masksToBounds = true
        track.children = [thumb]

        var container = _LayoutBox(size: CGSize(width: totalW, height: totalH))
        container.children = [labelBox, track]
        if !context.isDisabled {
            let binding = isOn
            container.tapAction = {
                binding.wrappedValue = !binding.wrappedValue
            }
        }
        return container
    }
}

public struct TextField: View {
    public typealias Body = Never
    public let title: String
    public let text: Binding<String>

    public init(_ title: String, text: Binding<String>) {
        self.title = title
        self.text = text
    }

    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        let current = text.wrappedValue
        let isPlaceholder = current.isEmpty
        let displayText = isPlaceholder ? title : current
        let padH: CGFloat = 12
        let padV: CGFloat = 8
        let fieldW = proposal.width ?? 240
        let innerW = max(0, fieldW - padH * 2)

        let payload = _TextContent(
            text: displayText,
            font: context.font,
            color: (isPlaceholder ? Color.secondary : context.foregroundColor).resolved(isDark: context.isDark),
            alignment: context.textAlignment.rawValue,
            numberOfLines: 1
        )
        let measured = _EmbeddedOPCMWriter.measureText(payload, maxWidth: innerW)
        let fieldH = max(36.0, measured.height + padV * 2)

        var textBox = _LayoutBox(size: CGSize(width: innerW, height: measured.height))
        textBox.kind = UInt32(OP_KIND_TEXT)
        textBox.textContent = payload
        textBox.origin = CGPoint(x: padH, y: (fieldH - measured.height) * 0.5)

        var box = _LayoutBox(size: CGSize(width: fieldW, height: fieldH))
        box.backgroundColor = Color.secondarySystemBackground.resolved(isDark: context.isDark)
        box.cornerRadius = 8
        box.cornerCurve = UInt32(OP_CORNER_CURVE_CONTINUOUS)
        box.borderWidth = 1
        box.borderColor = Color.gray.opacity(0.35).resolved(isDark: context.isDark)
        box.masksToBounds = true
        box.children = [textBox]

        if !context.isDisabled {
            let binding = text
            box.tapAction = {
                _EmbeddedRuntime.shared.focusTextInput(
                    get: { binding.wrappedValue },
                    set: { binding.wrappedValue = $0 }
                )
            }
        }
        return box
    }
}

public struct ScrollView<Content: View>: View {
    public typealias Body = Never
    public let axes: Axis.Set
    public let showsIndicators: Bool
    public let content: Content

    public init(
        _ axes: Axis.Set = .vertical,
        showsIndicators: Bool = true,
        @ViewBuilder content: () -> Content
    ) {
        self.axes = axes
        self.showsIndicators = showsIndicators
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        let isHorizontal = axes.contains(.horizontal) && !axes.contains(.vertical)
        let childProposal = _ProposedSize(
            width: isHorizontal ? nil : proposal.width,
            height: isHorizontal ? proposal.height : nil
        )
        var child = content._embeddedBuild(in: childProposal, context: context)
        child.origin = .zero
        let viewportW = proposal.width ?? child.size.width
        let viewportH = proposal.height ?? child.size.height
        var box = _LayoutBox(size: CGSize(
            width: min(viewportW, max(child.size.width, proposal.width ?? child.size.width)),
            height: min(viewportH, child.size.height)
        ))
        box.masksToBounds = true
        box.children = [child]
        return box
    }
}

public struct Group<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }
    public var body: Never { fatalError() }
    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        content._embeddedBuild(in: proposal, context: context)
    }
    public func _embeddedCollectChildren(in proposal: _ProposedSize, context: _RenderEnv, into out: inout [_LayoutBox]) {
        content._embeddedCollectChildren(in: proposal, context: context, into: &out)
    }
}

public struct Section<Header: View, Content: View>: View {
    public typealias Body = Never
    public let header: Header
    public let content: Content

    public init(@ViewBuilder content: () -> Content, @ViewBuilder header: () -> Header) {
        self.header = header()
        self.content = content()
    }

    public init(_ title: String, @ViewBuilder content: () -> Content) where Header == Text {
        self.header = Text(title).font(.footnote).foregroundStyle(.secondary)
        self.content = content()
    }

    public init(@ViewBuilder content: () -> Content) where Header == EmptyView {
        self.header = EmptyView()
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        VStack(alignment: .leading, spacing: 8) {
            header
            content
        }._embeddedBuild(in: proposal, context: context)
    }
}

public struct List<Content: View>: View {
    public typealias Body = Never
    public let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        ScrollView(.vertical) {
            VStack(alignment: .leading, spacing: 10) {
                content
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }._embeddedBuild(in: proposal, context: context)
    }
}

public struct ForEach<Data: RandomAccessCollection, Content: View>: View {
    public typealias Body = Never
    public let data: Data
    public let content: (Data.Element) -> Content

    public init(_ data: Data, @ViewBuilder content: @escaping (Data.Element) -> Content) {
        self.data = data
        self.content = content
    }

    public var body: Never { fatalError() }

    public func _embeddedCollectChildren(in proposal: _ProposedSize, context: _RenderEnv, into out: inout [_LayoutBox]) {
        for element in data {
            content(element)._embeddedCollectChildren(in: proposal, context: context, into: &out)
        }
    }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        VStack(alignment: .leading, spacing: 8) { self }._embeddedBuild(in: proposal, context: context)
    }
}

// MARK: - Containers: VStack, HStack, ZStack

public struct VStack<Content: View>: View {
    public typealias Body = Never
    public let alignment: HorizontalAlignment
    public let spacing: CGFloat
    public let content: Content

    public init(
        alignment: HorizontalAlignment = .center,
        spacing: CGFloat? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.alignment = alignment
        self.spacing = spacing ?? 8.0
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        var rawChildren: [_LayoutBox] = []
        let childProposal = _ProposedSize(width: proposal.width, height: nil)
        content._embeddedCollectChildren(in: childProposal, context: context, into: &rawChildren)

        if rawChildren.isEmpty { return _LayoutBox() }

        var spacerCount = 0
        var fixedHeight: CGFloat = 0
        var maxWidth: CGFloat = 0
        for child in rawChildren {
            if child.isSpacer {
                spacerCount += 1
            } else {
                fixedHeight += child.size.height
                if child.size.width > maxWidth { maxWidth = child.size.width }
            }
        }
        let totalSpacing = rawChildren.count > 1 ? spacing * Double(rawChildren.count - 1) : 0
        let containerWidth = proposal.width != nil ? min(maxWidth, proposal.width!) : maxWidth
        let availableForSpacers = max(0, (proposal.height ?? (fixedHeight + totalSpacing)) - fixedHeight - totalSpacing)
        let eachSpacerHeight = spacerCount > 0 ? availableForSpacers / Double(spacerCount) : 0

        var y: CGFloat = 0
        var positioned: [_LayoutBox] = []
        positioned.reserveCapacity(rawChildren.count)
        for i in 0..<rawChildren.count {
            var child = rawChildren[i]
            if child.isSpacer {
                child.size.height = max(child.size.height, eachSpacerHeight)
                child.size.width = 0
            }
            let x: CGFloat
            switch alignment {
            case .leading: x = 0
            case .center: x = (containerWidth - child.size.width) * 0.5
            case .trailing: x = containerWidth - child.size.width
            }
            child.origin = CGPoint(x: x, y: y)
            y += child.size.height
            if i + 1 < rawChildren.count { y += spacing }
            positioned.append(child)
        }

        var box = _LayoutBox(size: CGSize(width: containerWidth, height: y))
        box.children = positioned
        return box
    }
}

public struct HStack<Content: View>: View {
    public typealias Body = Never
    public let alignment: VerticalAlignment
    public let spacing: CGFloat
    public let content: Content

    public init(
        alignment: VerticalAlignment = .center,
        spacing: CGFloat? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.alignment = alignment
        self.spacing = spacing ?? 8.0
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        var rawChildren: [_LayoutBox] = []
        let childProposal = _ProposedSize(width: nil, height: proposal.height)
        content._embeddedCollectChildren(in: childProposal, context: context, into: &rawChildren)

        if rawChildren.isEmpty { return _LayoutBox() }

        var spacerCount = 0
        var fixedWidth: CGFloat = 0
        var maxHeight: CGFloat = 0
        for child in rawChildren {
            if child.isSpacer {
                spacerCount += 1
            } else {
                fixedWidth += child.size.width
                if child.size.height > maxHeight { maxHeight = child.size.height }
            }
        }
        let totalSpacing = rawChildren.count > 1 ? spacing * Double(rawChildren.count - 1) : 0
        let containerHeight = proposal.height != nil ? min(maxHeight, proposal.height!) : maxHeight
        let availableForSpacers = max(0, (proposal.width ?? (fixedWidth + totalSpacing)) - fixedWidth - totalSpacing)
        let eachSpacerWidth = spacerCount > 0 ? availableForSpacers / Double(spacerCount) : 0

        var x: CGFloat = 0
        var positioned: [_LayoutBox] = []
        positioned.reserveCapacity(rawChildren.count)
        for i in 0..<rawChildren.count {
            var child = rawChildren[i]
            if child.isSpacer {
                child.size.width = max(child.size.width, eachSpacerWidth)
                child.size.height = 0
            }
            let y: CGFloat
            switch alignment {
            case .top: y = 0
            case .center: y = (containerHeight - child.size.height) * 0.5
            case .bottom: y = containerHeight - child.size.height
            }
            child.origin = CGPoint(x: x, y: y)
            x += child.size.width
            if i + 1 < rawChildren.count { x += spacing }
            positioned.append(child)
        }

        var box = _LayoutBox(size: CGSize(width: x, height: containerHeight))
        box.children = positioned
        return box
    }
}

public struct ZStack<Content: View>: View {
    public typealias Body = Never
    public let alignment: Alignment
    public let content: Content

    public init(alignment: Alignment = .center, @ViewBuilder content: () -> Content) {
        self.alignment = alignment
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        var rawChildren: [_LayoutBox] = []
        content._embeddedCollectChildren(in: proposal, context: context, into: &rawChildren)
        if rawChildren.isEmpty { return _LayoutBox() }

        var maxW: CGFloat = 0
        var maxH: CGFloat = 0
        for child in rawChildren {
            if child.size.width > maxW { maxW = child.size.width }
            if child.size.height > maxH { maxH = child.size.height }
        }

        var positioned: [_LayoutBox] = []
        positioned.reserveCapacity(rawChildren.count)
        for var child in rawChildren {
            let x: CGFloat
            switch alignment.horizontal {
            case .leading: x = 0
            case .center: x = (maxW - child.size.width) * 0.5
            case .trailing: x = maxW - child.size.width
            }
            let y: CGFloat
            switch alignment.vertical {
            case .top: y = 0
            case .center: y = (maxH - child.size.height) * 0.5
            case .bottom: y = maxH - child.size.height
            }
            child.origin = CGPoint(x: x, y: y)
            positioned.append(child)
        }

        var box = _LayoutBox(size: CGSize(width: maxW, height: maxH))
        box.children = positioned
        return box
    }
}

// MARK: - View Modifiers

public struct _PaddingView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let insets: EdgeInsets
    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        let innerProposal = _ProposedSize(
            width: proposal.width.map { max(0, $0 - insets.leading - insets.trailing) },
            height: proposal.height.map { max(0, $0 - insets.top - insets.bottom) }
        )
        var child = content._embeddedBuild(in: innerProposal, context: context)
        child.origin = CGPoint(x: insets.leading, y: insets.top)
        var box = _LayoutBox(size: CGSize(
            width: child.size.width + insets.leading + insets.trailing,
            height: child.size.height + insets.top + insets.bottom
        ))
        box.children = [child]
        return box
    }
}

public struct _FrameView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let width: CGFloat?
    public let height: CGFloat?
    public let maxWidth: CGFloat?
    public let maxHeight: CGFloat?
    public let alignment: Alignment
    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        let targetW: CGFloat? = width ?? (maxWidth == .infinity ? proposal.width : maxWidth)
        let targetH: CGFloat? = height ?? (maxHeight == .infinity ? proposal.height : maxHeight)
        let childProposal = _ProposedSize(
            width: targetW ?? proposal.width,
            height: targetH ?? proposal.height
        )
        var child = content._embeddedBuild(in: childProposal, context: context)
        let finalW = targetW ?? child.size.width
        let finalH = targetH ?? child.size.height

        let x: CGFloat
        switch alignment.horizontal {
        case .leading: x = 0
        case .center: x = (finalW - child.size.width) * 0.5
        case .trailing: x = finalW - child.size.width
        }
        let y: CGFloat
        switch alignment.vertical {
        case .top: y = 0
        case .center: y = (finalH - child.size.height) * 0.5
        case .bottom: y = finalH - child.size.height
        }
        child.origin = CGPoint(x: x, y: y)
        var box = _LayoutBox(size: CGSize(width: finalW, height: finalH))
        box.children = [child]
        return box
    }
}

public struct _BackgroundColorView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let color: Color
    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        var child = content._embeddedBuild(in: proposal, context: context)
        child.origin = .zero
        var box = _LayoutBox(size: child.size)
        box.backgroundColor = color.resolved(isDark: context.isDark)
        box.children = [child]
        return box
    }
}

public struct _BackgroundView<Content: View, BG: View>: View {
    public typealias Body = Never
    public let content: Content
    public let bg: BG
    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        var child = content._embeddedBuild(in: proposal, context: context)
        var bgBox = bg._embeddedBuild(
            in: _ProposedSize(width: child.size.width, height: child.size.height),
            context: context
        )
        bgBox.origin = .zero
        child.origin = .zero
        var box = _LayoutBox(size: child.size)
        box.children = [bgBox, child]
        return box
    }
}

public struct _CornerRadiusView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let radius: CGFloat
    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        var box = content._embeddedBuild(in: proposal, context: context)
        box.cornerRadius = radius
        box.cornerCurve = UInt32(OP_CORNER_CURVE_CIRCULAR)
        box.masksToBounds = true
        return box
    }
}

public struct _OpacityView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let opacity: Double
    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        var box = content._embeddedBuild(in: proposal, context: context)
        box.opacity *= opacity
        return box
    }
}

public struct _BorderView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let color: Color
    public let width: CGFloat
    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        var box = content._embeddedBuild(in: proposal, context: context)
        box.borderWidth = width
        box.borderColor = color.resolved(isDark: context.isDark)
        return box
    }
}

public struct _ShadowView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let color: Color
    public let radius: CGFloat
    public let x: CGFloat
    public let y: CGFloat
    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        var box = content._embeddedBuild(in: proposal, context: context)
        let resolved = color.resolved(isDark: context.isDark)
        box.shadowColor = _RGBA(resolved.r, resolved.g, resolved.b, 1.0)
        box.shadowOpacity = resolved.a
        box.shadowRadius = radius
        box.shadowOffset = CGSize(width: x, height: y)
        return box
    }
}

public struct _OverlayView<Content: View, Overlay: View>: View {
    public typealias Body = Never
    public let content: Content
    public let overlay: Overlay
    public let alignment: Alignment
    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        var child = content._embeddedBuild(in: proposal, context: context)
        var overlayBox = overlay._embeddedBuild(
            in: _ProposedSize(width: child.size.width, height: child.size.height),
            context: context
        )
        let ox: CGFloat
        switch alignment.horizontal {
        case .leading: ox = 0
        case .center: ox = (child.size.width - overlayBox.size.width) * 0.5
        case .trailing: ox = child.size.width - overlayBox.size.width
        }
        let oy: CGFloat
        switch alignment.vertical {
        case .top: oy = 0
        case .center: oy = (child.size.height - overlayBox.size.height) * 0.5
        case .bottom: oy = child.size.height - overlayBox.size.height
        }
        child.origin = .zero
        overlayBox.origin = CGPoint(x: ox, y: oy)
        var box = _LayoutBox(size: child.size)
        box.children = [child, overlayBox]
        return box
    }
}

public struct _TapGestureView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let action: () -> Void
    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        var box = content._embeddedBuild(in: proposal, context: context)
        if !context.isDisabled {
            box.tapAction = action
        }
        return box
    }
}

public struct _ClippedView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        var box = content._embeddedBuild(in: proposal, context: context)
        box.masksToBounds = true
        return box
    }
}

public struct _EnvModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    public let font: Font?
    public let foregroundColor: Color?
    public let tintColor: Color?
    public let textAlignment: TextAlignment?
    public let lineLimit: Int?
    public let isDisabled: Bool?
    public var body: Never { fatalError() }

    public func _embeddedBuild(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        var next = context
        if let f = font { next.font = f }
        if let c = foregroundColor { next.foregroundColor = c }
        if let t = tintColor { next.tintColor = t }
        if let a = textAlignment { next.textAlignment = a }
        if let l = lineLimit { next.lineLimit = l }
        if let d = isDisabled { next.isDisabled = d }
        return content._embeddedBuild(in: proposal, context: next)
    }
}

extension View {
    public func padding(_ length: CGFloat = 16) -> _PaddingView<Self> {
        _PaddingView(content: self, insets: EdgeInsets(top: length, leading: length, bottom: length, trailing: length))
    }

    public func padding(_ edges: Edge.Set, _ length: CGFloat = 16) -> _PaddingView<Self> {
        _PaddingView(
            content: self,
            insets: EdgeInsets(
                top: edges.contains(.top) ? length : 0,
                leading: edges.contains(.leading) ? length : 0,
                bottom: edges.contains(.bottom) ? length : 0,
                trailing: edges.contains(.trailing) ? length : 0
            )
        )
    }

    public func padding(_ insets: EdgeInsets) -> _PaddingView<Self> {
        _PaddingView(content: self, insets: insets)
    }

    public func frame(width: CGFloat? = nil, height: CGFloat? = nil, alignment: Alignment = .center) -> _FrameView<Self> {
        _FrameView(content: self, width: width, height: height, maxWidth: nil, maxHeight: nil, alignment: alignment)
    }

    public func frame(
        minWidth: CGFloat? = nil,
        idealWidth: CGFloat? = nil,
        maxWidth: CGFloat? = nil,
        minHeight: CGFloat? = nil,
        idealHeight: CGFloat? = nil,
        maxHeight: CGFloat? = nil,
        alignment: Alignment = .center
    ) -> _FrameView<Self> {
        _FrameView(content: self, width: idealWidth ?? minWidth, height: idealHeight ?? minHeight, maxWidth: maxWidth, maxHeight: maxHeight, alignment: alignment)
    }

    public func background(_ color: Color) -> _BackgroundColorView<Self> {
        _BackgroundColorView(content: self, color: color)
    }

    public func background<BG: View>(@ViewBuilder _ background: () -> BG) -> _BackgroundView<Self, BG> {
        _BackgroundView(content: self, bg: background())
    }

    public func overlay<Overlay: View>(alignment: Alignment = .center, @ViewBuilder _ overlay: () -> Overlay) -> _OverlayView<Self, Overlay> {
        _OverlayView(content: self, overlay: overlay(), alignment: alignment)
    }

    public func cornerRadius(_ radius: CGFloat) -> _CornerRadiusView<Self> {
        _CornerRadiusView(content: self, radius: radius)
    }

    public func clipped() -> _ClippedView<Self> {
        _ClippedView(content: self)
    }

    public func opacity(_ opacity: Double) -> _OpacityView<Self> {
        _OpacityView(content: self, opacity: opacity)
    }

    public func border(_ color: Color, width: CGFloat = 1) -> _BorderView<Self> {
        _BorderView(content: self, color: color, width: width)
    }

    public func shadow(
        color: Color = Color(white: 0, opacity: 0.33),
        radius: CGFloat,
        x: CGFloat = 0,
        y: CGFloat = 0
    ) -> _ShadowView<Self> {
        _ShadowView(content: self, color: color, radius: radius, x: x, y: y)
    }

    public func onTapGesture(perform action: @escaping () -> Void) -> _TapGestureView<Self> {
        _TapGestureView(content: self, action: action)
    }

    public func font(_ font: Font) -> _EnvModifierView<Self> {
        _EnvModifierView(content: self, font: font, foregroundColor: nil, tintColor: nil, textAlignment: nil, lineLimit: nil, isDisabled: nil)
    }

    public func foregroundColor(_ color: Color?) -> _EnvModifierView<Self> {
        _EnvModifierView(content: self, font: nil, foregroundColor: color, tintColor: nil, textAlignment: nil, lineLimit: nil, isDisabled: nil)
    }

    public func foregroundStyle(_ color: Color) -> _EnvModifierView<Self> {
        _EnvModifierView(content: self, font: nil, foregroundColor: color, tintColor: nil, textAlignment: nil, lineLimit: nil, isDisabled: nil)
    }

    public func tint(_ color: Color?) -> _EnvModifierView<Self> {
        _EnvModifierView(content: self, font: nil, foregroundColor: nil, tintColor: color, textAlignment: nil, lineLimit: nil, isDisabled: nil)
    }

    public func multilineTextAlignment(_ alignment: TextAlignment) -> _EnvModifierView<Self> {
        _EnvModifierView(content: self, font: nil, foregroundColor: nil, tintColor: nil, textAlignment: alignment, lineLimit: nil, isDisabled: nil)
    }

    public func lineLimit(_ number: Int?) -> _EnvModifierView<Self> {
        _EnvModifierView(content: self, font: nil, foregroundColor: nil, tintColor: nil, textAlignment: nil, lineLimit: number, isDisabled: nil)
    }

    public func disabled(_ disabled: Bool) -> _EnvModifierView<Self> {
        _EnvModifierView(content: self, font: nil, foregroundColor: nil, tintColor: nil, textAlignment: nil, lineLimit: nil, isDisabled: disabled)
    }
}

// MARK: - App & Scene

public protocol Scene {
    func _embeddedRenderRoot(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox
}

public struct WindowGroup<Content: View>: Scene {
    public let content: () -> Content
    public init(@ViewBuilder content: @escaping () -> Content) {
        self.content = content
    }
    public func _embeddedRenderRoot(in proposal: _ProposedSize, context: _RenderEnv) -> _LayoutBox {
        content()._embeddedBuild(in: proposal, context: context)
    }
}

public protocol App {
    associatedtype Body: Scene
    init()
    var body: Self.Body { get }
}

extension App {
    public static func main() {
        let app = Self()
        _EmbeddedRuntime.shared.installRoot { proposal, env in
            app.body._embeddedRenderRoot(in: proposal, context: env)
        }
    }
}

// MARK: - OPCM Binary Commit Encoder (Exact op_commit.h v1.1 Wire Format)

internal struct _EmbeddedOPCMWriter {
    private var bytes: [UInt8] = []

    init() {
        bytes.reserveCapacity(1024)
    }

    mutating func u8(_ v: UInt8) { bytes.append(v) }

    mutating func u16(_ v: UInt16) {
        bytes.append(UInt8(v & 0xFF))
        bytes.append(UInt8((v >> 8) & 0xFF))
    }

    mutating func u32(_ v: UInt32) {
        bytes.append(UInt8(v & 0xFF))
        bytes.append(UInt8((v >> 8) & 0xFF))
        bytes.append(UInt8((v >> 16) & 0xFF))
        bytes.append(UInt8((v >> 24) & 0xFF))
    }

    mutating func f64(_ v: Double) {
        let bits = v.bitPattern
        bytes.append(UInt8(bits & 0xFF))
        bytes.append(UInt8((bits >> 8) & 0xFF))
        bytes.append(UInt8((bits >> 16) & 0xFF))
        bytes.append(UInt8((bits >> 24) & 0xFF))
        bytes.append(UInt8((bits >> 32) & 0xFF))
        bytes.append(UInt8((bits >> 40) & 0xFF))
        bytes.append(UInt8((bits >> 48) & 0xFF))
        bytes.append(UInt8((bits >> 56) & 0xFF))
    }

    mutating func pad4() {
        while (bytes.count & 3) != 0 {
            bytes.append(0)
        }
    }

    mutating func string(_ s: String) {
        let utf8 = s.utf8
        u32(UInt32(utf8.count))
        for b in utf8 { bytes.append(b) }
        pad4()
    }

    mutating func color(_ c: _RGBA) {
        f64(c.r); f64(c.g); f64(c.b); f64(c.a)
    }

    mutating func writeTextPayload(_ t: _TextContent) {
        u32(t.alignment)
        u32(0) // NSLineBreakByWordWrapping
        u32(t.numberOfLines)
        u32(1) // run_count = 1
        f64(0) // line_spacing
        f64(0) // minimum_line_height
        f64(0) // maximum_line_height
        f64(0) // line_height_multiple
        // Run 0
        string(t.text)
        string(t.font.family)
        f64(t.font.size)
        f64(t.font.weight.rawValue)
        u32(0) // font_traits
        color(t.color)
        f64(0) // kern
        u32(0) // underline_style
        u32(0) // strikethrough_style
        f64(0) // baseline_offset
    }

    static func measureText(_ t: _TextContent, maxWidth: Double) -> CGSize {
        var w = _EmbeddedOPCMWriter()
        w.writeTextPayload(t)
        var metrics = op_text_metrics_t()
        let status = w.bytes.withUnsafeBufferPointer { buf -> Int32 in
            guard let base = buf.baseAddress else { return -1 }
            return op_text_measure(base, UInt32(buf.count), maxWidth, &metrics)
        }
        if status == OP_STATUS_OK && metrics.width > 0 && metrics.height > 0 {
            return CGSize(width: Double(Float(metrics.width)), height: Double(Float(metrics.height)))
        }
        // Deterministic fallback if host does not return positive metrics
        let estW = Double(t.text.utf8.count) * t.font.size * 0.56
        let clampedW = maxWidth > 0 ? min(estW, maxWidth) : estW
        return CGSize(width: clampedW, height: t.font.size * 1.25)
    }

    mutating func writeRecord(opcode: UInt16, body: (inout _EmbeddedOPCMWriter) -> Void) {
        let start = bytes.count
        u16(opcode)
        u16(0) // flags
        u32(0) // length placeholder
        body(&self)
        pad4()
        let len = UInt32(bytes.count - start)
        bytes[start + 4] = UInt8(len & 0xFF)
        bytes[start + 5] = UInt8((len >> 8) & 0xFF)
        bytes[start + 6] = UInt8((len >> 16) & 0xFF)
        bytes[start + 7] = UInt8((len >> 24) & 0xFF)
    }

    mutating func emitCommit(root: _LayoutBox, screenW: Double, screenH: Double, safeTop: Double = 0.0, safeBottom: Double = 0.0, isDark: Bool, sequence: UInt32) -> [UInt8] {
        // Reserve 24-byte header
        for _ in 0..<Int(OP_COMMIT_HEADER_SIZE) { bytes.append(0) }

        var opCount: UInt32 = 0
        var nextLayerId: UInt32 = 2

        // Root window layer (id = 1)
        let bg = Color.systemBackground.resolved(isDark: isDark)
        writeRecord(opcode: UInt16(OP_CODE_CREATE)) { w in
            w.u32(1)
            w.u32(UInt32(OP_KIND_ROOT))
        }
        opCount += 1

        writeRecord(opcode: UInt16(OP_CODE_SET_LAYER)) { w in
            w.u32(1)
            w.u32(3) // bounds, position, backgroundColor
            // bounds
            w.u16(UInt16(OP_FIELD_BOUNDS)); w.u8(UInt8(OP_VT_RECT)); w.u8(0)
            w.f64(0); w.f64(0); w.f64(screenW); w.f64(screenH)
            // position
            w.u16(UInt16(OP_FIELD_POSITION)); w.u8(UInt8(OP_VT_VEC2)); w.u8(0)
            w.f64(screenW * 0.5); w.f64(screenH * 0.5)
            // backgroundColor
            w.u16(UInt16(OP_FIELD_BACKGROUND_COLOR)); w.u8(UInt8(OP_VT_COLOR)); w.u8(0)
            w.color(bg)
        }
        opCount += 1

        // Center root view inside safe area bounds (matching UIHostingController)
        var centeredRoot = root
        let safeH = max(0.0, screenH - safeTop - safeBottom)
        let centeredY = (safeTop > 0 || safeBottom > 0)
            ? safeTop + (safeH - root.size.height) * 0.5
            : (screenH - root.size.height) * 0.5
        centeredRoot.origin = CGPoint(
            x: (screenW - root.size.width) * 0.5,
            y: centeredY
        )
        emitNode(centeredRoot, parentId: 1, childIndex: 0, nextLayerId: &nextLayerId, opCount: &opCount)

        // Patch 24-byte header
        let totalLen = UInt32(bytes.count)
        writeU32At(0, UInt32(OP_COMMIT_MAGIC))
        writeU16At(4, UInt16(OP_COMMIT_VERSION_MAJOR))
        writeU16At(6, UInt16(OP_COMMIT_VERSION_MINOR))
        writeU32At(8, UInt32(OP_COMMIT_HEADER_SIZE))
        writeU32At(12, totalLen)
        writeU32At(16, opCount)
        writeU32At(20, sequence)
        return bytes
    }

    private mutating func emitNode(
        _ node: _LayoutBox,
        parentId: UInt32,
        childIndex: UInt32,
        nextLayerId: inout UInt32,
        opCount: inout UInt32
    ) {
        let id = nextLayerId
        nextLayerId += 1

        writeRecord(opcode: UInt16(OP_CODE_CREATE)) { w in
            w.u32(id)
            w.u32(node.kind)
        }
        opCount += 1

        writeRecord(opcode: UInt16(OP_CODE_INSERT)) { w in
            w.u32(parentId)
            w.u32(id)
            w.u32(childIndex)
        }
        opCount += 1

        var fieldCount: UInt32 = 2 // bounds + position
        if node.backgroundColor != nil { fieldCount += 1 }
        if node.cornerRadius > 0 { fieldCount += 2 }
        if node.borderWidth > 0 { fieldCount += 1 }
        if node.borderColor != nil { fieldCount += 1 }
        if node.opacity != 1.0 { fieldCount += 1 }
        if node.masksToBounds { fieldCount += 1 }
        if node.shadowColor != nil && node.shadowRadius > 0 { fieldCount += 4 }
        if node.imageContent != nil { fieldCount += 1 }

        writeRecord(opcode: UInt16(OP_CODE_SET_LAYER)) { w in
            w.u32(id)
            w.u32(fieldCount)
            // bounds
            w.u16(UInt16(OP_FIELD_BOUNDS)); w.u8(UInt8(OP_VT_RECT)); w.u8(0)
            w.f64(0); w.f64(0); w.f64(Double(Float(node.size.width))); w.f64(Double(Float(node.size.height)))
            // position (center of frame relative to parent)
            w.u16(UInt16(OP_FIELD_POSITION)); w.u8(UInt8(OP_VT_VEC2)); w.u8(0)
            w.f64(Double(Float(node.origin.x + node.size.width * 0.5)))
            w.f64(Double(Float(node.origin.y + node.size.height * 0.5)))
            if let bg = node.backgroundColor {
                w.u16(UInt16(OP_FIELD_BACKGROUND_COLOR)); w.u8(UInt8(OP_VT_COLOR)); w.u8(0)
                w.color(bg)
            }
            if node.cornerRadius > 0 {
                w.u16(UInt16(OP_FIELD_CORNER_RADIUS)); w.u8(UInt8(OP_VT_F64)); w.u8(0)
                w.f64(node.cornerRadius)
                w.u16(UInt16(OP_FIELD_CORNER_CURVE)); w.u8(UInt8(OP_VT_U32)); w.u8(0)
                w.u32(node.cornerCurve)
            }
            if node.borderWidth > 0 {
                w.u16(UInt16(OP_FIELD_BORDER_WIDTH)); w.u8(UInt8(OP_VT_F64)); w.u8(0)
                w.f64(node.borderWidth)
            }
            if let bc = node.borderColor {
                w.u16(UInt16(OP_FIELD_BORDER_COLOR)); w.u8(UInt8(OP_VT_COLOR)); w.u8(0)
                w.color(bc)
            }
            if node.opacity != 1.0 {
                w.u16(UInt16(OP_FIELD_OPACITY)); w.u8(UInt8(OP_VT_F64)); w.u8(0)
                w.f64(node.opacity)
            }
            if node.masksToBounds {
                w.u16(UInt16(OP_FIELD_MASKS_TO_BOUNDS)); w.u8(UInt8(OP_VT_U32)); w.u8(0)
                w.u32(1)
            }
            if let sc = node.shadowColor, node.shadowRadius > 0 {
                w.u16(UInt16(OP_FIELD_SHADOW_COLOR)); w.u8(UInt8(OP_VT_COLOR)); w.u8(0)
                w.color(sc)
                w.u16(UInt16(OP_FIELD_SHADOW_OPACITY)); w.u8(UInt8(OP_VT_F64)); w.u8(0)
                w.f64(node.shadowOpacity)
                w.u16(UInt16(OP_FIELD_SHADOW_RADIUS)); w.u8(UInt8(OP_VT_F64)); w.u8(0)
                w.f64(node.shadowRadius)
                w.u16(UInt16(OP_FIELD_SHADOW_OFFSET)); w.u8(UInt8(OP_VT_VEC2)); w.u8(0)
                w.f64(node.shadowOffset.width); w.f64(node.shadowOffset.height)
            }
            if let img = node.imageContent {
                w.u16(UInt16(OP_FIELD_CONTENTS_GRAVITY)); w.u8(UInt8(OP_VT_U32)); w.u8(0)
                w.u32(img.contentsGravity)
            }
        }
        opCount += 1

        if let text = node.textContent {
            writeRecord(opcode: UInt16(OP_CODE_SET_CONTENT)) { w in
                w.u32(id)
                w.u32(UInt32(OP_CONTENT_TEXT))
                w.writeTextPayload(text)
            }
            opCount += 1
        } else if let img = node.imageContent {
            writeRecord(opcode: UInt16(OP_CODE_SET_CONTENT)) { w in
                w.u32(id)
                w.u32(UInt32(OP_CONTENT_IMAGE))
                w.u32(img.imageId)
                w.u32(img.renderingMode)
                w.color(img.tint)
            }
            opCount += 1
        }

        for idx in 0..<node.children.count {
            emitNode(
                node.children[idx],
                parentId: id,
                childIndex: UInt32(idx),
                nextLayerId: &nextLayerId,
                opCount: &opCount
            )
        }
    }

    private mutating func writeU16At(_ offset: Int, _ v: UInt16) {
        bytes[offset] = UInt8(v & 0xFF)
        bytes[offset + 1] = UInt8((v >> 8) & 0xFF)
    }

    private mutating func writeU32At(_ offset: Int, _ v: UInt32) {
        bytes[offset] = UInt8(v & 0xFF)
        bytes[offset + 1] = UInt8((v >> 8) & 0xFF)
        bytes[offset + 2] = UInt8((v >> 16) & 0xFF)
        bytes[offset + 3] = UInt8((v >> 24) & 0xFF)
    }
}

// MARK: - Embedded Host Runtime & Strict C-ABI Entry Points

internal struct _HitTarget {
    var rect: CGRect
    var action: () -> Void
}

internal final class _EmbeddedRuntime: @unchecked Sendable {
    static let shared = _EmbeddedRuntime()

    private var rootBuilder: ((_ProposedSize, _RenderEnv) -> _LayoutBox)? = nil
    private var dirty: Bool = true
    private var sequence: UInt32 = 0
    private var hitTargets: [_HitTarget] = []
    private var focusedTextGetter: (() -> String)? = nil
    private var focusedTextSetter: ((String) -> Void)? = nil

    func installRoot(_ builder: @escaping (_ProposedSize, _RenderEnv) -> _LayoutBox) {
        self.rootBuilder = builder
        self.dirty = true
    }

    func markDirty() {
        self.dirty = true
    }

    func focusTextInput(get: @escaping () -> String, set: @escaping (String) -> Void) {
        self.focusedTextGetter = get
        self.focusedTextSetter = set
    }

    func insertText(_ text: String) {
        guard let get = focusedTextGetter, let set = focusedTextSetter else { return }
        set(get() + text)
        dirty = true
    }

    func deleteBackward() {
        guard let get = focusedTextGetter, let set = focusedTextSetter else { return }
        var bytes = Array(get().utf8)
        guard !bytes.isEmpty else { return }
        // Pop UTF-8 continuation bytes (10xxxxxx) and the leading byte of the last scalar
        while let last = bytes.last, (last & 0xC0) == 0x80 {
            bytes.removeLast()
        }
        if !bytes.isEmpty {
            bytes.removeLast()
        }
        set(String(decoding: bytes, as: UTF8.self))
        dirty = true
    }

    func runLoopTick() -> UInt32 {
        guard dirty, let rootBuilder else { return 0 }
        dirty = false

        var metrics = op_screen_metrics_t()
        let status = op_screen_metrics(&metrics)
        let screenW = (status == OP_STATUS_OK && metrics.width > 0) ? metrics.width : 393.0
        let screenH = (status == OP_STATUS_OK && metrics.height > 0) ? metrics.height : 852.0
        let safeTop = (status == OP_STATUS_OK && metrics.safe_area_top > 0) ? metrics.safe_area_top : 0.0
        let safeBottom = (status == OP_STATUS_OK && metrics.safe_area_bottom > 0) ? metrics.safe_area_bottom : 0.0
        let isDark = (status == OP_STATUS_OK && metrics.user_interface_style == UInt32(OP_STYLE_DARK))

        var env = _RenderEnv()
        env.isDark = isDark
        let rootBox = rootBuilder(_ProposedSize(width: screenW, height: screenH), env)

        hitTargets.removeAll(keepingCapacity: true)
        let rootOffsetX = (screenW - rootBox.size.width) * 0.5
        let safeH = max(0.0, screenH - safeTop - safeBottom)
        let rootOffsetY = (safeTop > 0 || safeBottom > 0)
            ? safeTop + (safeH - rootBox.size.height) * 0.5
            : (screenH - rootBox.size.height) * 0.5
        collectHitTargets(rootBox, offsetX: rootOffsetX, offsetY: rootOffsetY)

        sequence &+= 1
        var writer = _EmbeddedOPCMWriter()
        let commitBytes = writer.emitCommit(
            root: rootBox,
            screenW: screenW,
            screenH: screenH,
            safeTop: safeTop,
            safeBottom: safeBottom,
            isDark: isDark,
            sequence: sequence
        )
        commitBytes.withUnsafeBufferPointer { buf in
            if let base = buf.baseAddress {
                _ = op_commit(base, UInt32(buf.count))
            }
        }
        return UInt32(OP_TICK_COMMITTED)
    }

    private func collectHitTargets(_ box: _LayoutBox, offsetX: Double, offsetY: Double) {
        let absX = offsetX + box.origin.x
        let absY = offsetY + box.origin.y
        if let action = box.tapAction {
            hitTargets.append(_HitTarget(
                rect: CGRect(x: absX, y: absY, width: box.size.width, height: box.size.height),
                action: action
            ))
        }
        for child in box.children {
            collectHitTargets(child, offsetX: absX, offsetY: absY)
        }
    }

    func dispatchTouch(phase: UInt32, x: Double, y: Double) -> UInt32 {
        if phase == UInt32(OP_TOUCH_PHASE_ENDED) {
            let pt = CGPoint(x: x, y: y)
            for idx in stride(from: hitTargets.count - 1, through: 0, by: -1) {
                if hitTargets[idx].rect.contains(pt) {
                    hitTargets[idx].action()
                    return 1
                }
            }
        }
        return 0
    }
}

@_cdecl("op_alloc")
public func op_alloc(_ size: UInt32) -> UnsafeMutablePointer<UInt8>? {
    let count = max(1, Int(size))
    return UnsafeMutablePointer<UInt8>.allocate(capacity: count)
}

@_cdecl("op_free")
public func op_free(_ ptr: UnsafeMutablePointer<UInt8>?) {
    ptr?.deallocate()
}

@_cdecl("op_run_loop_tick")
public func op_run_loop_tick() -> UInt32 {
    _EmbeddedRuntime.shared.runLoopTick()
}

@_cdecl("op_dispatch_touch")
public func op_dispatch_touch(
    _ phase: UInt32,
    _ x: Double,
    _ y: Double,
    _ timestamp: Double,
    _ touchId: UInt32
) -> UInt32 {
    _ = timestamp
    _ = touchId
    return _EmbeddedRuntime.shared.dispatchTouch(phase: phase, x: x, y: y)
}

@_cdecl("op_dispatch_key")
public func op_dispatch_key(
    _ phase: UInt32,
    _ keyCode: UInt32,
    _ modifiers: UInt32,
    _ timestamp: Double
) -> UInt32 {
    _ = phase; _ = keyCode; _ = modifiers; _ = timestamp
    return 0
}

@_cdecl("op_insert_text")
public func op_insert_text(_ utf8: UnsafePointer<UInt8>?, _ length: UInt32) {
    guard let utf8, length > 0 else { return }
    let buf = UnsafeBufferPointer(start: utf8, count: Int(length))
    let str = String(decoding: buf, as: UTF8.self)
    _EmbeddedRuntime.shared.insertText(str)
}

@_cdecl("op_delete_backward")
public func op_delete_backward() {
    _EmbeddedRuntime.shared.deleteBackward()
}

@_cdecl("op_screen_did_change")
public func op_screen_did_change() {
    _EmbeddedRuntime.shared.markDirty()
}
