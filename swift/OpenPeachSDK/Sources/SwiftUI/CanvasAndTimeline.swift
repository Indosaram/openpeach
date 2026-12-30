import CoreGraphics
import CoreText
import Foundation
internal import OpenPeachCommit
import OpenPeachFoundation
import QuartzCore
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
        guard !paused else { return [startDate] }
        let step = max(1.0 / 120.0, minimumInterval ?? (mode == .lowFrequency ? 1.0 : 1.0 / 120.0))
        return (0..<4).map { startDate.addingTimeInterval(Double($0) * step) }
    }
}

public struct PeriodicTimelineSchedule: TimelineSchedule, Equatable, Hashable, Sendable {
    public let startDate: Date
    public let interval: TimeInterval

    public init(from startDate: Date, by interval: TimeInterval) {
        self.startDate = startDate
        self.interval = max(1e-3, interval.isFinite ? interval : 1.0)
    }

    public func entries(from startDate: Date, mode: TimelineScheduleMode) -> [Date] {
        _ = mode
        let base = max(self.startDate.timeIntervalSince1970, startDate.timeIntervalSince1970)
        let elapsed = base - self.startDate.timeIntervalSince1970
        let k = floor(elapsed / interval)
        let first = self.startDate.addingTimeInterval(k * interval)
        return (0..<4).map { first.addingTimeInterval(Double($0) * interval) }
    }
}

public struct EveryMinuteTimelineSchedule: TimelineSchedule, Equatable, Hashable, Sendable {
    public init() {}

    public func entries(from startDate: Date, mode: TimelineScheduleMode) -> [Date] {
        _ = mode
        let t = startDate.timeIntervalSince1970
        let minuteFloor = floor(t / 60.0) * 60.0
        return (0..<4).map { Date(timeIntervalSince1970: minuteFloor + Double($0) * 60.0) }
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

@MainActor
internal final class _TimelineViewDriver {
    internal enum Mode {
        case animation(minimumInterval: Double?, paused: Bool)
        case periodic(startDate: Date, interval: TimeInterval)
        case everyMinute
        case explicit([Date])
        case custom
    }

    private var displayLink: CADisplayLink?
    private var anchorDate: Date
    private var anchorMediaTime: CFTimeInterval?
    private var lastEmittedMediaTime: CFTimeInterval?
    private var lastPeriodicBucket: Int64?
    private var lastMinuteBucket: Int64?
    private var explicitIndex: Int = 0
    private var mode: Mode = .animation(minimumInterval: nil, paused: false)
    internal private(set) var currentDate: Date
    internal private(set) var currentCadence: TimelineViewDefaultContext.Cadence = .live
    internal private(set) var tickCount: Int = 0
    internal var onInvalidate: (@MainActor () -> Void)?

    init(initialDate: Date) {
        self.anchorDate = initialDate
        self.currentDate = initialDate
        let nowMedia = CACurrentMediaTime()
        self.anchorMediaTime = nowMedia
        self.lastEmittedMediaTime = nowMedia
    }

    deinit {
        displayLink?.invalidate()
    }

    func invalidate() {
        displayLink?.invalidate()
        displayLink = nil
        onInvalidate = nil
    }

    func configure<S: TimelineSchedule>(
        schedule: S,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        self.onInvalidate = onInvalidate

        if let anim = schedule as? AnimationTimelineSchedule {
            self.mode = .animation(minimumInterval: anim.minimumInterval, paused: anim.paused)
            self.currentCadence = .live
        } else if let periodic = schedule as? PeriodicTimelineSchedule {
            self.mode = .periodic(startDate: periodic.startDate, interval: periodic.interval)
            self.currentCadence = periodic.interval >= 60.0 ? .minutes : (periodic.interval >= 1.0 ? .seconds : .live)
        } else if schedule is EveryMinuteTimelineSchedule {
            self.mode = .everyMinute
            self.currentCadence = .minutes
        } else {
            let entries = Array(schedule.entries(from: currentDate, mode: .normal).prefix(256))
            if !entries.isEmpty {
                self.mode = .explicit(entries)
            } else {
                self.mode = .custom
            }
            self.currentCadence = .live
        }

        let isPaused: Bool
        let preferredFps: Float?
        switch mode {
        case let .animation(minInterval, paused):
            isPaused = paused
            if let minInterval, minInterval > 0 {
                preferredFps = Float(1.0 / minInterval)
            } else {
                preferredFps = nil
            }
        case let .periodic(_, interval):
            isPaused = false
            preferredFps = interval >= 1.0 ? Float(max(1.0, min(120.0, 1.0 / interval))) : nil
        case .everyMinute:
            isPaused = false
            preferredFps = nil
        case let .explicit(dates):
            isPaused = dates.count <= 1
            preferredFps = nil
        case .custom:
            isPaused = false
            preferredFps = nil
        }

        if isPaused {
            displayLink?.isPaused = true
            return
        }

        if displayLink == nil || displayLink?.isInvalidated == true {
            let link = CADisplayLink { [weak self] link in
                MainActor.assumeIsolated {
                    self?.handleDisplayLinkTick(link)
                }
            }
            if let fps = preferredFps {
                link.preferredFrameRateRange = CAFrameRateRange(minimum: min(fps, 1), maximum: max(fps, 1), preferred: fps)
            }
            link.add(to: OpenPeachRunLoop.main, forMode: .common)
            displayLink = link
        } else if let link = displayLink {
            link.isPaused = false
            if let fps = preferredFps {
                link.preferredFrameRateRange = CAFrameRateRange(minimum: min(fps, 1), maximum: max(fps, 1), preferred: fps)
            } else {
                link.preferredFrameRateRange = .default
            }
        }
    }

    private func handleDisplayLinkTick(_ link: CADisplayLink) {
        let nowMedia = link.timestamp
        if anchorMediaTime == nil {
            anchorMediaTime = nowMedia
        }
        let elapsed = max(0.0, nowMedia - (anchorMediaTime ?? nowMedia))
        let candidateDate = anchorDate.addingTimeInterval(elapsed)

        var shouldEmit = false
        var emittedDate = candidateDate

        switch mode {
        case let .animation(minInterval, paused):
            guard !paused else { return }
            if let minInterval, minInterval > 0, let last = lastEmittedMediaTime {
                if (nowMedia - last) + 1e-6 < minInterval {
                    return
                }
            }
            shouldEmit = true
            emittedDate = candidateDate
        case let .periodic(startDate, interval):
            let delta = candidateDate.timeIntervalSince1970 - startDate.timeIntervalSince1970
            let bucket = Int64(floor(delta / interval))
            if lastPeriodicBucket == nil || bucket > (lastPeriodicBucket ?? Int64.min) {
                lastPeriodicBucket = bucket
                emittedDate = startDate.addingTimeInterval(Double(bucket) * interval)
                shouldEmit = true
            }
        case .everyMinute:
            let bucket = Int64(floor(candidateDate.timeIntervalSince1970 / 60.0))
            if lastMinuteBucket == nil || bucket > (lastMinuteBucket ?? Int64.min) {
                lastMinuteBucket = bucket
                emittedDate = Date(timeIntervalSince1970: Double(bucket) * 60.0)
                shouldEmit = true
            }
        case let .explicit(dates):
            while explicitIndex + 1 < dates.count && candidateDate >= dates[explicitIndex + 1] {
                explicitIndex += 1
                emittedDate = dates[explicitIndex]
                shouldEmit = true
            }
        case .custom:
            shouldEmit = true
            emittedDate = candidateDate
        }

        if shouldEmit {
            lastEmittedMediaTime = nowMedia
            currentDate = emittedDate
            tickCount += 1
            onInvalidate?()
        }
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
        internal enum GradientGeometry {
            case linear(start: CGPoint, end: CGPoint)
            case radial(center: CGPoint, startRadius: CGFloat, endRadius: CGFloat)
        }

        internal let resolvedColor: UIColor
        internal let gradientFill: (gradient: Gradient, geometry: GradientGeometry)?

        private init(color: UIColor) {
            self.resolvedColor = color
            self.gradientFill = nil
        }

        private init(gradient: Gradient, geometry: GradientGeometry) {
            self.resolvedColor = gradient.primaryColor.uiColor
            self.gradientFill = gradient.stops.count > 1 ? (gradient, geometry) : nil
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
            _ = options
            return Shading(gradient: gradient, geometry: .linear(start: startPoint, end: endPoint))
        }

        public static func radialGradient(
            _ gradient: Gradient,
            center: CGPoint,
            startRadius: CGFloat,
            endRadius: CGFloat,
            options: GradientOptions = GradientOptions()
        ) -> Shading {
            _ = options
            return Shading(
                gradient: gradient,
                geometry: .radial(center: center, startRadius: startRadius, endRadius: endRadius)
            )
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
        public let openPeachImageId: UInt32
        internal let renderingMode: UInt32

        public init(
            size: CGSize = .zero,
            shading: Shading? = nil,
            baseline: CGFloat = 0,
            openPeachImageId: UInt32 = 0,
            renderingMode: UInt32 = 0 // OP_IMAGE_RENDERING_ORIGINAL
        ) {
            self.size = size
            self.shading = shading
            self.baseline = baseline
            self.openPeachImageId = openPeachImageId
            self.renderingMode = renderingMode
        }
    }

    public struct ResolvedText: Sendable {
        public let text: String
        public var shading: Shading
        internal let fontFamily: String
        internal let fontSize: Double
        internal let fontWeight: Double
        internal let fontTraits: UInt32

        public init(
            text: String,
            shading: Shading = .foreground,
            fontFamily: String = "",
            fontSize: Double = 17.0,
            fontWeight: Double = 0.0,
            fontTraits: UInt32 = 0
        ) {
            self.text = text
            self.shading = shading
            self.fontFamily = fontFamily
            self.fontSize = fontSize
            self.fontWeight = fontWeight
            self.fontTraits = fontTraits
        }

        internal func makeCommitText() -> OPCommitText {
            let comps = shading.resolvedColor.cgColor.extendedSRGBComponents
            let rgba = (
                comps.count > 0 ? comps[0] : 0.0,
                comps.count > 1 ? comps[1] : 0.0,
                comps.count > 2 ? comps[2] : 0.0,
                comps.count > 3 ? comps[3] : 1.0
            )
            let run = OPCommitTextRun(
                text: text,
                fontFamily: fontFamily,
                fontSize: fontSize,
                fontWeight: fontWeight,
                fontTraits: fontTraits,
                color: rgba
            )
            return OPCommitText(runs: [run])
        }

        private func makeAttributedString() -> NSAttributedString {
            var attrs: [NSAttributedString.Key: Any] = [:]
            attrs[NSAttributedString.Key("NSFont")] = UIFont.systemFont(
                ofSize: CGFloat(fontSize),
                weight: UIFont.Weight(rawValue: CGFloat(fontWeight))
            )
            return NSAttributedString(string: text, attributes: attrs)
        }

        public func measure(in size: CGSize) -> CGSize {
            guard !text.isEmpty else { return .zero }
            let maxW = size.width.isFinite && size.width > 0 ? size.width : CGFloat.greatestFiniteMagnitude
            let maxH = size.height.isFinite && size.height > 0 ? size.height : CGFloat.greatestFiniteMagnitude
            let framesetter = CTFramesetterCreateWithAttributedString(makeAttributedString())
            let suggested = CTFramesetterSuggestFrameSizeWithConstraints(
                framesetter,
                CFRange(location: 0, length: 0),
                nil,
                CGSize(width: maxW, height: maxH),
                nil
            )
            if suggested.width > 0 && suggested.height > 0 {
                return CGSize(
                    width: min(maxW, suggested.width),
                    height: min(maxH, suggested.height)
                )
            }
            let estW = CGFloat(text.count) * CGFloat(fontSize) * 0.56
            let estH = CGFloat(fontSize) * 1.25
            return CGSize(width: max(0, min(maxW, estW)), height: max(0, min(maxH, estH)))
        }

        public func firstBaseline(in size: CGSize) -> CGFloat {
            _ = size
            guard !text.isEmpty else { return 0 }
            let line = CTLineCreateWithAttributedString(makeAttributedString())
            var ascent: CGFloat = 0
            var descent: CGFloat = 0
            var leading: CGFloat = 0
            let width = CTLineGetTypographicBounds(line, &ascent, &descent, &leading)
            if width > 0 && ascent > 0 {
                return ascent
            }
            return CGFloat(fontSize) * 0.8
        }

        public func lastBaseline(in size: CGSize) -> CGFloat {
            firstBaseline(in: size)
        }
    }

    public struct ResolvedSymbol: Sendable {
        public let size: CGSize

        public init(size: CGSize = .zero) {
            self.size = size
        }
    }

    internal struct _ClipEntry: @unchecked Sendable {
        let path: CGPath
        let fillRule: CGPathFillRule
        let inverse: Bool
    }

    public final class _GraphicsContextBuffer: @unchecked Sendable {
        public private(set) var commands: [OPCommitVectorCommand] = []
        public private(set) var drawCount: Int = 0

        public init() {}

        internal func append(_ command: OPCommitVectorCommand, countsAsDraw: Bool = false) {
            commands.append(command)
            if countsAsDraw {
                drawCount += 1
            }
        }
    }

    internal let _buffer: _GraphicsContextBuffer
    internal var _clipStack: [_ClipEntry] = []
    public var opacity: Double = 1.0
    public var blendMode: BlendMode = .normal
    public var transform: CGAffineTransform = .identity
    public var clipBoundingRect: CGRect

    public var drawCommandCount: Int {
        _buffer.drawCount
    }

    public var recordedCommands: [OPCommitVectorCommand] {
        _buffer.commands
    }

    public init(clipBoundingRect: CGRect = .zero) {
        self.clipBoundingRect = clipBoundingRect
        self._buffer = _GraphicsContextBuffer()
    }

    internal init(clipBoundingRect: CGRect, buffer: _GraphicsContextBuffer) {
        self.clipBoundingRect = clipBoundingRect
        self._buffer = buffer
    }

    private static func rgbaTuple(_ color: UIColor) -> (Double, Double, Double, Double) {
        let c = color.cgColor.extendedSRGBComponents
        return (
            c.count > 0 ? c[0] : 0.0,
            c.count > 1 ? c[1] : 0.0,
            c.count > 2 ? c[2] : 0.0,
            c.count > 3 ? c[3] : 1.0
        )
    }

    private static func transformedPath(_ cgPath: CGPath, by transform: CGAffineTransform) -> CGPath {
        if transform == .identity { return cgPath }
        let mutable = CGMutablePath()
        mutable.addPath(cgPath, transform: transform)
        return mutable.copy() ?? mutable
    }

    private func emitScopedDraw(_ draw: () -> Void) {
        _buffer.append(.save)
        for clip in _clipStack {
            _buffer.append(.clipPath(path: clip.path, fillRule: clip.fillRule, inverse: clip.inverse))
        }
        if transform != .identity {
            _buffer.append(.transform(
                a: Double(transform.a),
                b: Double(transform.b),
                c: Double(transform.c),
                d: Double(transform.d),
                tx: Double(transform.tx),
                ty: Double(transform.ty)
            ))
        }
        if abs(opacity - 1.0) > 1e-9 {
            _buffer.append(.setOpacity(max(0.0, min(1.0, opacity.isFinite ? opacity : 1.0))))
        }
        if blendMode != .normal {
            _buffer.append(.setBlendMode(UInt32(blendMode.rawValue)))
        }
        draw()
        _buffer.append(.restore)
    }

    public mutating func translateBy(x: CGFloat, y: CGFloat) {
        guard x.isFinite && y.isFinite else { return }
        transform = transform.translatedBy(x: x, y: y)
    }

    public mutating func scaleBy(x: CGFloat, y: CGFloat) {
        guard x.isFinite && y.isFinite else { return }
        transform = transform.scaledBy(x: x, y: y)
    }

    public mutating func rotate(by angle: Angle) {
        guard angle.radians.isFinite else { return }
        transform = transform.rotated(by: CGFloat(angle.radians))
    }

    public mutating func concatenate(_ matrix: CGAffineTransform) {
        transform = matrix.concatenating(transform)
    }

    public mutating func clip(to path: Path, style: FillStyle = FillStyle(), options: ClipOptions = ClipOptions()) {
        let cgPath = path.cgPath
        let worldClip = Self.transformedPath(cgPath, by: transform)
        let rule: CGPathFillRule = style.isEOFilled ? .evenOdd : .winding
        let inverse = options.contains(.inverse)
        _clipStack.append(_ClipEntry(path: worldClip, fillRule: rule, inverse: inverse))
        if !inverse {
            let clipBounds = worldClip.boundingBox
            if clipBounds.isEmpty {
                clipBoundingRect = .zero
            } else if !clipBoundingRect.isEmpty {
                clipBoundingRect = clipBoundingRect.intersection(clipBounds)
            }
        }
    }

    public mutating func clipToLayer(
        opacity: Double = 1,
        options: ClipOptions = ClipOptions(),
        content: (inout GraphicsContext) throws -> Void
    ) rethrows {
        let safeOpacity = opacity.isFinite ? max(0.0, min(1.0, opacity)) : 1.0
        _ = options
        _buffer.append(.saveLayer(opacity: safeOpacity, blendMode: UInt32(blendMode.rawValue)))
        var child = self
        child.opacity = 1.0
        child.blendMode = .normal
        do {
            try content(&child)
        } catch {
            _buffer.append(.restore)
            throw error
        }
        _buffer.append(.restore)
    }

    public mutating func addFilter(_ filter: Filter, options: FilterOptions = FilterOptions()) {
        _ = (filter, options)
    }

    public mutating func drawLayer(content: (inout GraphicsContext) throws -> Void) rethrows {
        _buffer.append(.saveLayer(opacity: 1.0, blendMode: UInt32(blendMode.rawValue)))
        var child = self
        do {
            try content(&child)
        } catch {
            _buffer.append(.restore)
            throw error
        }
        _buffer.append(.restore)
    }

    public func fill(_ path: Path, with shading: Shading, style: FillStyle = FillStyle()) {
        let cgPath = path.cgPath
        guard !cgPath.isEmpty else { return }
        let rule: CGPathFillRule = style.isEOFilled ? .evenOdd : .winding
        if let gradientFill = shading.gradientFill {
            let bands = Self.gradientBands(
                gradientFill.gradient,
                geometry: gradientFill.geometry,
                covering: cgPath.boundingBox
            )
            emitScopedDraw {
                _buffer.append(.clipPath(path: cgPath, fillRule: rule, inverse: false))
                for band in bands {
                    _buffer.append(.fillPath(path: band.path, color: band.color, fillRule: .evenOdd), countsAsDraw: true)
                }
            }
            return
        }
        let color = Self.rgbaTuple(shading.resolvedColor)
        emitScopedDraw {
            _buffer.append(.fillPath(path: cgPath, color: color, fillRule: rule), countsAsDraw: true)
        }
    }

    private typealias _RGBA = (Double, Double, Double, Double)

    private static func gradientColor(_ stops: [(location: Double, color: _RGBA)], at t: Double) -> _RGBA {
        guard let upper = stops.firstIndex(where: { $0.location >= t }) else { return stops[stops.count - 1].color }
        guard upper > 0 else { return stops[0].color }
        let (a, b) = (stops[upper - 1], stops[upper])
        let span = b.location - a.location
        let f = span > 1e-9 ? (t - a.location) / span : 1.0
        return (
            a.color.0 + (b.color.0 - a.color.0) * f,
            a.color.1 + (b.color.1 - a.color.1) * f,
            a.color.2 + (b.color.2 - a.color.2) * f,
            a.color.3 + (b.color.3 - a.color.3) * f
        )
    }

    /// The OPCM canvas stream carries only solid fills, so a gradient is lowered to flat bands.
    /// The band count follows the color distance: one band per ~3/255 step, capped at 48.
    /// Linear bands never overlap, so translucent gradients composite once per pixel. Radial bands are
    /// nested discs where the colors allow it, because abutting antialiased rings leave visible seams.
    private static func gradientBands(
        _ gradient: Gradient,
        geometry: Shading.GradientGeometry,
        covering bounds: CGRect
    ) -> [(path: CGPath, color: _RGBA)] {
        let stops = gradient.stops
            .map { (location: Double($0.location), color: rgbaTuple($0.color.uiColor)) }
            .sorted { $0.location < $1.location }
        var colorDistance = 0.0
        for (a, b) in zip(stops, stops.dropFirst()) {
            colorDistance += max(
                abs(b.color.0 - a.color.0), abs(b.color.1 - a.color.1),
                abs(b.color.2 - a.color.2), abs(b.color.3 - a.color.3)
            )
        }
        let count = max(2, min(48, Int((colorDistance * 255.0 / 3.0).rounded(.up))))
        let corners = [
            CGPoint(x: bounds.minX, y: bounds.minY), CGPoint(x: bounds.maxX, y: bounds.minY),
            CGPoint(x: bounds.maxX, y: bounds.maxY), CGPoint(x: bounds.minX, y: bounds.maxY),
        ]
        var bands: [(path: CGPath, color: _RGBA)] = []

        switch geometry {
        case let .linear(start, end):
            let dx = Double(end.x - start.x), dy = Double(end.y - start.y)
            let length = (dx * dx + dy * dy).squareRoot()
            guard length > 1e-6 else {
                return [(CGPath(rect: bounds, transform: nil), stops[stops.count - 1].color)]
            }
            let ux = dx / length, uy = dy / length
            let along = corners.map { Double($0.x - start.x) * ux + Double($0.y - start.y) * uy }
            let across = corners.map { Double($0.y - start.y) * ux - Double($0.x - start.x) * uy }
            let (lo, hi) = (along.min()!, along.max()!)
            let (sideLo, sideHi) = (across.min()!, across.max()!)
            // Whole-point edges keep axis-aligned bands free of antialiasing seams.
            let snaps = abs(ux) < 1e-9 || abs(uy) < 1e-9
            let origin = abs(ux) < 1e-9 ? Double(start.y) * uy : Double(start.x) * ux
            var edges = [lo]
            for i in 0...count {
                var edge = length * Double(i) / Double(count)
                if snaps { edge = (edge + origin).rounded() - origin }
                if edge > edges[edges.count - 1] && edge < hi { edges.append(edge) }
            }
            edges.append(hi)
            for (a, b) in zip(edges, edges.dropFirst()) where b > a {
                let color = gradientColor(stops, at: max(0, min(1, (a + b) / 2 / length)))
                guard color.3 > 0 else { continue }
                let quad = CGMutablePath()
                for (i, p) in [(a, sideLo), (b, sideLo), (b, sideHi), (a, sideHi)].enumerated() {
                    let point = CGPoint(
                        x: Double(start.x) + p.0 * ux - p.1 * uy,
                        y: Double(start.y) + p.0 * uy + p.1 * ux
                    )
                    if i == 0 { quad.move(to: point) } else { quad.addLine(to: point) }
                }
                quad.closeSubpath()
                bands.append((quad, color))
            }
        case let .radial(center, startRadius, endRadius):
            func circle(_ radius: Double) -> CGRect {
                CGRect(x: Double(center.x) - radius, y: Double(center.y) - radius, width: radius * 2, height: radius * 2)
            }
            let inner = max(0, Double(startRadius))
            let outer = max(inner + 1e-6, Double(endRadius))
            let last = stops[stops.count - 1].color
            if last.3 > 0 {
                let outside = CGMutablePath()
                outside.addRect(bounds.union(circle(outer)))
                outside.addEllipse(in: circle(outer))
                bands.append((outside, last))
            }
            let isOpaque = stops.allSatisfy { $0.color.3 >= 1 }
            let first = stops[0].color
            let isFade = last.3 == 0
                && stops.allSatisfy { ($0.color.0, $0.color.1, $0.color.2) == (first.0, first.1, first.2) }
                && zip(stops, stops.dropFirst()).allSatisfy { $0.color.3 >= $1.color.3 }
            if isOpaque || isFade {
                var covered = 0.0
                for i in stride(from: count - 1, through: 0, by: -1) {
                    let color = gradientColor(stops, at: (Double(i) + 0.5) / Double(count))
                    // Each disc adds only what the discs under it have not covered yet.
                    let alpha = isOpaque ? 1 : 1 - (1 - color.3) / max(1e-9, 1 - covered)
                    covered = color.3
                    guard alpha > 0 else { continue }
                    let radius = inner + (outer - inner) * Double(i + 1) / Double(count)
                    bands.append((CGPath(ellipseIn: circle(radius), transform: nil), (color.0, color.1, color.2, alpha)))
                }
                return bands
            }
            for i in 0..<count {
                let a = i == 0 ? 0 : inner + (outer - inner) * Double(i) / Double(count)
                let b = inner + (outer - inner) * Double(i + 1) / Double(count)
                let color = gradientColor(stops, at: (Double(i) + 0.5) / Double(count))
                guard color.3 > 0 else { continue }
                let ring = CGMutablePath()
                ring.addEllipse(in: circle(b))
                if a > 0 { ring.addEllipse(in: circle(a)) }
                bands.append((ring, color))
            }
        }
        return bands
    }

    public func stroke(_ path: Path, with shading: Shading, style: StrokeStyle) {
        let cgPath = path.cgPath
        guard !cgPath.isEmpty, style.lineWidth.isFinite, style.lineWidth > 0 else { return }
        let color = Self.rgbaTuple(shading.resolvedColor)
        let dashes = style.dash.map { Double($0) }
        emitScopedDraw {
            _buffer.append(
                .strokePath(
                    path: cgPath,
                    color: color,
                    lineWidth: Double(style.lineWidth),
                    lineCap: style.lineCap,
                    lineJoin: style.lineJoin,
                    miterLimit: Double(style.miterLimit),
                    dashPhase: Double(style.dashPhase),
                    dashes: dashes
                ),
                countsAsDraw: true
            )
        }
    }

    public func stroke(_ path: Path, with shading: Shading, lineWidth: CGFloat = 1) {
        stroke(path, with: shading, style: StrokeStyle(lineWidth: lineWidth))
    }

    public func resolve(_ image: Image) -> ResolvedImage {
        let uiImg: UIImage?
        switch image.source {
        case .uiImage(let img):
            uiImg = img
        case .named(let name):
            uiImg = UIImage(named: name)
        case .system(let name):
            uiImg = UIImage(systemName: name)
        }
        let resolvedSize: CGSize
        if let s = uiImg?.size, s.width > 0 && s.height > 0 {
            resolvedSize = s
        } else {
            resolvedSize = CGSize(width: 24, height: 24)
        }
        let mode: UInt32
        if let m = image.renderingMode, m == .alwaysTemplate {
            mode = UInt32(OP_IMAGE_RENDERING_TEMPLATE)
        } else if let m = uiImg?.renderingMode, m == .alwaysTemplate {
            mode = UInt32(OP_IMAGE_RENDERING_TEMPLATE)
        } else {
            mode = UInt32(OP_IMAGE_RENDERING_ORIGINAL)
        }
        return ResolvedImage(
            size: resolvedSize,
            shading: nil,
            baseline: resolvedSize.height,
            openPeachImageId: uiImg?.openPeachImageId ?? 0,
            renderingMode: mode
        )
    }

    public func resolve(_ text: Text) -> ResolvedText {
        var font = text.fontOverride ?? .body
        if let weight = text.weight { font = font.weight(weight) }
        if text.isItalic { font = font.italic() }
        let color = text.foregroundColorOverride ?? .label
        var traits: UInt32 = 0
        if text.isItalic { traits |= UInt32(OP_FONT_TRAIT_ITALIC) }
        return ResolvedText(
            text: text.content,
            shading: .color(Color(uiColor: color)),
            fontFamily: font.uiFont.familyName,
            fontSize: Double(font.size),
            fontWeight: Double(font.weight.uiWeight.rawValue),
            fontTraits: traits
        )
    }

    public func resolveSymbol<ID: Hashable>(id: ID) -> ResolvedSymbol? {
        _ = id
        return ResolvedSymbol(size: CGSize(width: 24, height: 24))
    }

    public func draw(_ image: Image, in rect: CGRect, style: FillStyle = FillStyle()) {
        draw(resolve(image), in: rect, style: style)
    }

    public func draw(_ image: Image, at point: CGPoint, anchor: UnitPoint = .center) {
        draw(resolve(image), at: point, anchor: anchor)
    }

    public func draw(_ image: ResolvedImage, in rect: CGRect, style: FillStyle = FillStyle()) {
        _ = style
        guard rect.width.isFinite && rect.height.isFinite && rect.width > 0 && rect.height > 0 else { return }
        let tintColor = image.shading?.resolvedColor ?? .clear
        let mode = image.shading != nil ? UInt32(OP_IMAGE_RENDERING_TEMPLATE) : image.renderingMode
        emitScopedDraw {
            _buffer.append(
                .drawImage(
                    imageId: image.openPeachImageId,
                    renderingMode: mode,
                    tint: Self.rgbaTuple(tintColor),
                    rect: rect
                ),
                countsAsDraw: true
            )
        }
    }

    public func draw(_ image: ResolvedImage, at point: CGPoint, anchor: UnitPoint = .center) {
        let origin = CGPoint(
            x: point.x - image.size.width * anchor.x,
            y: point.y - image.size.height * anchor.y
        )
        draw(image, in: CGRect(origin: origin, size: image.size))
    }

    public func draw(_ text: Text, in rect: CGRect) {
        draw(resolve(text), in: rect)
    }

    public func draw(_ text: Text, at point: CGPoint, anchor: UnitPoint = .center) {
        draw(resolve(text), at: point, anchor: anchor)
    }

    public func draw(_ text: ResolvedText, in rect: CGRect) {
        guard !text.text.isEmpty, rect.origin.x.isFinite, rect.origin.y.isFinite else { return }
        let commitText = text.makeCommitText()
        emitScopedDraw {
            _buffer.append(.drawText(rect: rect, text: commitText), countsAsDraw: true)
        }
    }

    public func draw(_ text: ResolvedText, at point: CGPoint, anchor: UnitPoint = .center) {
        let measured = text.measure(in: CGSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude))
        let origin = CGPoint(
            x: point.x - measured.width * anchor.x,
            y: point.y - measured.height * anchor.y
        )
        draw(text, in: CGRect(origin: origin, size: measured))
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
        for shape in ctx.recordedShapes {
            if let fill = shape.fillColor {
                let c = fill.extendedSRGBComponents
                let rgba = (
                    c.count > 0 ? c[0] : 0.0,
                    c.count > 1 ? c[1] : 0.0,
                    c.count > 2 ? c[2] : 0.0,
                    c.count > 3 ? c[3] : 1.0
                )
                emitScopedDraw {
                    _buffer.append(.fillPath(path: shape.path, color: rgba, fillRule: shape.fillRule), countsAsDraw: true)
                }
            }
            if let stroke = shape.strokeColor, shape.lineWidth > 0 {
                let c = stroke.extendedSRGBComponents
                let rgba = (
                    c.count > 0 ? c[0] : 0.0,
                    c.count > 1 ? c[1] : 0.0,
                    c.count > 2 ? c[2] : 0.0,
                    c.count > 3 ? c[3] : 1.0
                )
                emitScopedDraw {
                    _buffer.append(
                        .strokePath(
                            path: shape.path,
                            color: rgba,
                            lineWidth: Double(shape.lineWidth),
                            lineCap: shape.lineCap,
                            lineJoin: shape.lineJoin,
                            miterLimit: Double(shape.miterLimit),
                            dashPhase: Double(shape.lineDashPhase),
                            dashes: shape.lineDashPattern.map { Double($0) }
                        ),
                        countsAsDraw: true
                    )
                }
            }
        }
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
