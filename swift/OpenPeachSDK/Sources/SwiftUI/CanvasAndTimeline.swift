import CoreGraphics
import Foundation
import UIKit

// MARK: - TimelineSchedule & TimelineView

public enum TimelineScheduleMode: Equatable, Hashable, Sendable {
    case normal
    case lowFrequency
}

public protocol TimelineSchedule {
    associatedtype Entries: Sequence where Entries.Element == Date
    func entries(from startDate: Date, mode: TimelineScheduleMode) -> Entries
}

public struct AnimationTimelineSchedule: TimelineSchedule, Equatable, Hashable, Sendable {
    public let minimumInterval: Double?
    public let paused: Bool

    public init(minimumInterval: Double? = nil, paused: Bool = false) {
        self.minimumInterval = minimumInterval
        self.paused = paused
    }

    public func entries(from startDate: Date, mode: TimelineScheduleMode) -> [Date] {
        _ = mode
        return [startDate]
    }
}

public struct PeriodicTimelineSchedule: TimelineSchedule, Equatable, Hashable, Sendable {
    public let startDate: Date
    public let interval: TimeInterval

    public init(from startDate: Date, by interval: TimeInterval) {
        self.startDate = startDate
        self.interval = interval
    }

    public func entries(from startDate: Date, mode: TimelineScheduleMode) -> [Date] {
        _ = mode
        return [startDate]
    }
}

public struct EveryMinuteTimelineSchedule: TimelineSchedule, Equatable, Hashable, Sendable {
    public init() {}

    public func entries(from startDate: Date, mode: TimelineScheduleMode) -> [Date] {
        _ = mode
        return [startDate]
    }
}

public struct ExplicitTimelineSchedule<Entries: Sequence>: TimelineSchedule where Entries.Element == Date {
    public let dates: Entries

    public init(_ dates: Entries) {
        self.dates = dates
    }

    public func entries(from startDate: Date, mode: TimelineScheduleMode) -> Entries {
        _ = startDate
        _ = mode
        return dates
    }
}

public extension TimelineSchedule where Self == AnimationTimelineSchedule {
    static var animation: AnimationTimelineSchedule {
        AnimationTimelineSchedule()
    }

    static func animation(minimumInterval: Double? = nil, paused: Bool = false) -> AnimationTimelineSchedule {
        AnimationTimelineSchedule(minimumInterval: minimumInterval, paused: paused)
    }
}

public extension TimelineSchedule where Self == PeriodicTimelineSchedule {
    static func periodic(from startDate: Date, by interval: TimeInterval) -> PeriodicTimelineSchedule {
        PeriodicTimelineSchedule(from: startDate, by: interval)
    }
}

public extension TimelineSchedule where Self == EveryMinuteTimelineSchedule {
    static var everyMinute: EveryMinuteTimelineSchedule {
        EveryMinuteTimelineSchedule()
    }
}

public extension TimelineSchedule {
    static func explicit<S: Sequence>(_ dates: S) -> ExplicitTimelineSchedule<S> where Self == ExplicitTimelineSchedule<S>, S.Element == Date {
        ExplicitTimelineSchedule(dates)
    }
}

public struct TimelineViewDefaultContext: Sendable {
    public enum Cadence: Equatable, Hashable, Comparable, Sendable {
        case live
        case seconds
        case minutes
    }

    public let date: Date
    public let cadence: Cadence

    public init(date: Date = Date(), cadence: Cadence = .live) {
        self.date = date
        self.cadence = cadence
    }
}

public struct _OpenPeachTimelineView<Schedule: TimelineSchedule, Content: View>: View {
    public typealias Context = TimelineViewDefaultContext

    public let schedule: Schedule
    public let content: (Context) -> Content

    public init(_ schedule: Schedule, @ViewBuilder content: @escaping (Context) -> Content) {
        self.schedule = schedule
        self.content = content
    }

    public var body: Content {
        let now = schedule.entries(from: Date(), mode: .normal).first(where: { _ in true }) ?? Date()
        return content(Context(date: now, cadence: .live))
    }
}

public typealias TimelineView<Schedule: TimelineSchedule, Content: View> = _OpenPeachTimelineView<Schedule, Content>

// MARK: - GraphicsContext & Canvas

public enum ColorRenderingMode: Equatable, Hashable, Sendable {
    case nonLinear
    case linear
    case extendedLinear
}

public typealias GraphicsContext = _OpenPeachGraphicsContext

public struct _OpenPeachGraphicsContext: @unchecked Sendable {
    public enum BlendMode: Int32, Equatable, Hashable, Sendable {
        case normal = 0
        case multiply = 1
        case screen = 2
        case overlay = 3
        case darken = 4
        case lighten = 5
        case colorDodge = 6
        case colorBurn = 7
        case softLight = 8
        case hardLight = 9
        case difference = 10
        case exclusion = 11
        case hue = 12
        case saturation = 13
        case color = 14
        case luminosity = 15
        case clear = 16
        case copy = 17
        case sourceIn = 18
        case sourceOut = 19
        case sourceAtop = 20
        case destinationOver = 21
        case destinationIn = 22
        case destinationOut = 23
        case destinationAtop = 24
        case xor = 25
        case plusDarker = 26
        case plusLighter = 27
    }

    public struct GradientOptions: OptionSet, Equatable, Hashable, Sendable {
        public let rawValue: UInt32
        public init(rawValue: UInt32) { self.rawValue = rawValue }
        public static let `repeat` = GradientOptions(rawValue: 1 << 0)
        public static let mirror = GradientOptions(rawValue: 1 << 1)
        public static let linearColor = GradientOptions(rawValue: 1 << 2)
    }

    public struct ClipOptions: OptionSet, Equatable, Hashable, Sendable {
        public let rawValue: UInt32
        public init(rawValue: UInt32) { self.rawValue = rawValue }
        public static let inverse = ClipOptions(rawValue: 1 << 0)
    }

    public struct FilterOptions: OptionSet, Equatable, Hashable, Sendable {
        public let rawValue: UInt32
        public init(rawValue: UInt32) { self.rawValue = rawValue }
        public static let linearColor = FilterOptions(rawValue: 1 << 0)
    }

    public struct ShadowOptions: OptionSet, Equatable, Hashable, Sendable {
        public let rawValue: UInt32
        public init(rawValue: UInt32) { self.rawValue = rawValue }
        public static let shadowAbove = ShadowOptions(rawValue: 1 << 0)
        public static let shadowOnly = ShadowOptions(rawValue: 1 << 1)
        public static let inGroup = ShadowOptions(rawValue: 1 << 2)
    }

    public struct Shading: @unchecked Sendable {
        internal let resolvedColor: UIColor

        private init(color: UIColor) {
            self.resolvedColor = color
        }

        public static var foreground: Shading { Shading(color: .label) }

        public static func color(_ color: Color) -> Shading {
            Shading(color: color.uiColor)
        }

        public static func color(
            _ colorSpace: Color.RGBColorSpace = .sRGB,
            red: Double,
            green: Double,
            blue: Double,
            opacity: Double = 1
        ) -> Shading {
            _ = colorSpace
            return Shading(color: Color(red: red, green: green, blue: blue, opacity: opacity).uiColor)
        }

        public static func color(
            _ colorSpace: Color.RGBColorSpace = .sRGB,
            white: Double,
            opacity: Double = 1
        ) -> Shading {
            _ = colorSpace
            return Shading(color: Color(white: white, opacity: opacity).uiColor)
        }

        public static func style<S: ShapeStyle>(_ style: S) -> Shading {
            Shading(color: _resolveShapeStyleColor(style, fallback: .label))
        }

        public static func linearGradient(
            _ gradient: Gradient,
            startPoint: CGPoint,
            endPoint: CGPoint,
            options: GradientOptions = GradientOptions()
        ) -> Shading {
            _ = startPoint
            _ = endPoint
            _ = options
            return Shading(color: gradient.primaryColor.uiColor)
        }

        public static func radialGradient(
            _ gradient: Gradient,
            center: CGPoint,
            startRadius: CGFloat,
            endRadius: CGFloat,
            options: GradientOptions = GradientOptions()
        ) -> Shading {
            _ = center
            _ = startRadius
            _ = endRadius
            _ = options
            return Shading(color: gradient.primaryColor.uiColor)
        }

        public static func conicGradient(
            _ gradient: Gradient,
            center: CGPoint,
            angle: Angle = .zero,
            options: GradientOptions = GradientOptions()
        ) -> Shading {
            _ = center
            _ = angle
            _ = options
            return Shading(color: gradient.primaryColor.uiColor)
        }
    }

    public struct Filter: Sendable {
        public static func shadow(
            color: Color = Color(.sRGBLinear, white: 0, opacity: 0.33),
            radius: CGFloat,
            x: CGFloat = 0,
            y: CGFloat = 0,
            blendMode: BlendMode = .normal,
            options: ShadowOptions = ShadowOptions()
        ) -> Filter {
            _ = (color, radius, x, y, blendMode, options)
            return Filter()
        }

        public static func blur(radius: CGFloat, options: BlurOptions = BlurOptions()) -> Filter {
            _ = (radius, options)
            return Filter()
        }

        public static func colorMultiply(_ color: Color) -> Filter {
            _ = color
            return Filter()
        }

        public static func saturation(_ amount: Double) -> Filter {
            _ = amount
            return Filter()
        }

        public static func brightness(_ amount: Double) -> Filter {
            _ = amount
            return Filter()
        }

        public static func contrast(_ amount: Double) -> Filter {
            _ = amount
            return Filter()
        }

        public static func hueRotation(_ angle: Angle) -> Filter {
            _ = angle
            return Filter()
        }

        public static func grayscale(_ amount: Double) -> Filter {
            _ = amount
            return Filter()
        }

        public static func alphaThreshold(min: Double, max: Double = 1, color: Color = .black) -> Filter {
            _ = (min, max, color)
            return Filter()
        }
    }

    public struct BlurOptions: OptionSet, Equatable, Hashable, Sendable {
        public let rawValue: UInt32
        public init(rawValue: UInt32) { self.rawValue = rawValue }
        public static let opaque = BlurOptions(rawValue: 1 << 0)
        public static let dithersResult = BlurOptions(rawValue: 1 << 1)
    }

    public struct ResolvedImage: Sendable {
        public let size: CGSize
        public var shading: Shading?
        public var baseline: CGFloat

        public init(size: CGSize = .zero, shading: Shading? = nil, baseline: CGFloat = 0) {
            self.size = size
            self.shading = shading
            self.baseline = baseline
        }
    }

    public struct ResolvedText: Sendable {
        public let text: String
        public var shading: Shading

        public init(text: String, shading: Shading = .foreground) {
            self.text = text
            self.shading = shading
        }

        public func measure(in size: CGSize) -> CGSize {
            let estimatedWidth = min(size.width, CGFloat(text.count) * 8)
            return CGSize(width: max(0, estimatedWidth), height: min(size.height, 20))
        }

        public func firstBaseline(in size: CGSize) -> CGFloat {
            _ = size
            return 14
        }

        public func lastBaseline(in size: CGSize) -> CGFloat {
            _ = size
            return 14
        }
    }

    public struct ResolvedSymbol: Sendable {
        public let size: CGSize

        public init(size: CGSize = .zero) {
            self.size = size
        }
    }

    public var opacity: Double = 1.0
    public var blendMode: BlendMode = .normal
    public var transform: CGAffineTransform = .identity
    public var clipBoundingRect: CGRect
    public private(set) var drawCommandCount: Int = 0

    public init(clipBoundingRect: CGRect = .zero) {
        self.clipBoundingRect = clipBoundingRect
    }

    public mutating func translateBy(x: CGFloat, y: CGFloat) {
        transform = transform.translatedBy(x: x, y: y)
    }

    public mutating func scaleBy(x: CGFloat, y: CGFloat) {
        transform = transform.scaledBy(x: x, y: y)
    }

    public mutating func rotate(by angle: Angle) {
        transform = transform.rotated(by: CGFloat(angle.radians))
    }

    public mutating func concatenate(_ matrix: CGAffineTransform) {
        transform = matrix.concatenating(transform)
    }

    public mutating func clip(to path: Path, style: FillStyle = FillStyle(), options: ClipOptions = ClipOptions()) {
        _ = style
        if !options.contains(.inverse) {
            clipBoundingRect = clipBoundingRect.intersection(path.boundingRect)
        }
    }

    public mutating func clipToLayer(
        opacity: Double = 1,
        options: ClipOptions = ClipOptions(),
        content: (inout GraphicsContext) throws -> Void
    ) rethrows {
        var child = self
        child.opacity *= opacity
        _ = options
        try content(&child)
        drawCommandCount += child.drawCommandCount
    }

    public mutating func addFilter(_ filter: Filter, options: FilterOptions = FilterOptions()) {
        _ = (filter, options)
    }

    public mutating func drawLayer(content: (inout GraphicsContext) throws -> Void) rethrows {
        var child = self
        try content(&child)
        drawCommandCount += child.drawCommandCount
    }

    public func fill(_ path: Path, with shading: Shading, style: FillStyle = FillStyle()) {
        _ = (path, shading, style)
    }

    public func stroke(_ path: Path, with shading: Shading, style: StrokeStyle) {
        _ = (path, shading, style)
    }

    public func stroke(_ path: Path, with shading: Shading, lineWidth: CGFloat = 1) {
        _ = (path, shading, lineWidth)
    }

    public func resolve(_ image: Image) -> ResolvedImage {
        switch image.source {
        case .uiImage(let img):
            return ResolvedImage(size: img.size)
        case .named, .system:
            return ResolvedImage(size: CGSize(width: 24, height: 24))
        }
    }

    public func resolve(_ text: Text) -> ResolvedText {
        ResolvedText(text: text.content)
    }

    public func resolveSymbol<ID: Hashable>(id: ID) -> ResolvedSymbol? {
        _ = id
        return ResolvedSymbol(size: CGSize(width: 24, height: 24))
    }

    public func draw(_ image: Image, in rect: CGRect, style: FillStyle = FillStyle()) {
        _ = (image, rect, style)
    }

    public func draw(_ image: Image, at point: CGPoint, anchor: UnitPoint = .center) {
        _ = (image, point, anchor)
    }

    public func draw(_ image: ResolvedImage, in rect: CGRect, style: FillStyle = FillStyle()) {
        _ = (image, rect, style)
    }

    public func draw(_ image: ResolvedImage, at point: CGPoint, anchor: UnitPoint = .center) {
        _ = (image, point, anchor)
    }

    public func draw(_ text: Text, in rect: CGRect) {
        _ = (text, rect)
    }

    public func draw(_ text: Text, at point: CGPoint, anchor: UnitPoint = .center) {
        _ = (text, point, anchor)
    }

    public func draw(_ text: ResolvedText, in rect: CGRect) {
        _ = (text, rect)
    }

    public func draw(_ text: ResolvedText, at point: CGPoint, anchor: UnitPoint = .center) {
        _ = (text, point, anchor)
    }

    public func draw(_ symbol: ResolvedSymbol, in rect: CGRect) {
        _ = (symbol, rect)
    }

    public func draw(_ symbol: ResolvedSymbol, at point: CGPoint, anchor: UnitPoint = .center) {
        _ = (symbol, point, anchor)
    }

    public func withCGContext(content: (CGContext) throws -> Void) rethrows {
        let bounds = clipBoundingRect.isEmpty ? CGRect(x: 0, y: 0, width: 1, height: 1) : clipBoundingRect
        let ctx = CGContext(openPeachRecordingWithBounds: bounds)
        try content(ctx)
    }
}

public struct _OpenPeachCanvas<Symbols: View>: View {
    public let opaque: Bool
    public let colorMode: ColorRenderingMode
    public let rendersAsynchronously: Bool
    public let renderer: (inout GraphicsContext, CGSize) -> Void
    public let symbols: Symbols

    public init(
        opaque: Bool = false,
        colorMode: ColorRenderingMode = .nonLinear,
        rendersAsynchronously: Bool = false,
        renderer: @escaping (inout GraphicsContext, CGSize) -> Void,
        @ViewBuilder symbols: () -> Symbols
    ) {
        self.opaque = opaque
        self.colorMode = colorMode
        self.rendersAsynchronously = rendersAsynchronously
        self.renderer = renderer
        self.symbols = symbols()
    }

    public var body: some View {
        GeometryReader { proxy in
            let _ = {
                var ctx = GraphicsContext(clipBoundingRect: CGRect(origin: .zero, size: proxy.size))
                renderer(&ctx, proxy.size)
            }()
            Color.clear
        }
    }
}

public typealias Canvas<Symbols: View> = _OpenPeachCanvas<Symbols>

public extension _OpenPeachCanvas where Symbols == EmptyView {
    init(
        opaque: Bool = false,
        colorMode: ColorRenderingMode = .nonLinear,
        rendersAsynchronously: Bool = false,
        renderer: @escaping (inout GraphicsContext, CGSize) -> Void
    ) {
        self.init(
            opaque: opaque,
            colorMode: colorMode,
            rendersAsynchronously: rendersAsynchronously,
            renderer: renderer,
            symbols: { EmptyView() }
        )
    }
}

// MARK: - ImageRenderer

public typealias ImageRenderer<Content: View> = _OpenPeachImageRenderer<Content>

public final class _OpenPeachImageRenderer<Content: View> {
    public var content: Content
    public var proposedSize: ProposedViewSize = .unspecified
    public var scale: CGFloat = 1.0
    public var isOpaque: Bool = false

    public init(content: Content) {
        self.content = content
    }

    public var uiImage: UIImage? {
        UIImage(named: "")
    }

    public var cgImage: CGImage? {
        nil
    }
}
