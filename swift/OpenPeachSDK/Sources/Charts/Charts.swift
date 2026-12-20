import CoreGraphics
import Foundation
import QuartzCore
import SwiftUI
import UIKit

// MARK: - Plottable & PlottableValue

public enum PrimitivePlottable: Equatable, Hashable, Sendable {
    case number(Double)
    case string(String)
    case date(Double)
}

public protocol Plottable {
    var primitivePlottable: PrimitivePlottable { get }
}

extension Double: Plottable { public var primitivePlottable: PrimitivePlottable { .number(self) } }
extension Float: Plottable { public var primitivePlottable: PrimitivePlottable { .number(Double(self)) } }
extension CGFloat: Plottable { public var primitivePlottable: PrimitivePlottable { .number(Double(self)) } }
extension Int: Plottable { public var primitivePlottable: PrimitivePlottable { .number(Double(self)) } }
extension Int64: Plottable { public var primitivePlottable: PrimitivePlottable { .number(Double(self)) } }
extension String: Plottable { public var primitivePlottable: PrimitivePlottable { .string(self) } }
extension Date: Plottable { public var primitivePlottable: PrimitivePlottable { .date(self.timeIntervalSince1970) } }

public struct PlottableValue<Value: Plottable> {
    public let label: String
    public let value: Value

    public init(label: String, value: Value) {
        self.label = label
        self.value = value
    }

    public static func value(_ label: String, _ value: Value) -> PlottableValue<Value> {
        PlottableValue(label: label, value: value)
    }

    internal func boxed() -> OpenPeachPlottableBox {
        OpenPeachPlottableBox(label: label, primitive: value.primitivePlottable)
    }
}

public struct OpenPeachPlottableBox: Equatable, Sendable {
    public let label: String
    public let kind: String
    public let numericValue: Double?
    public let stringValue: String

    public init(label: String, primitive: PrimitivePlottable) {
        self.label = label
        switch primitive {
        case .number(let n):
            self.kind = "number"
            self.numericValue = n.isFinite ? n : 0.0
            self.stringValue = n.isFinite ? String(format: "%.2g", n) : "0"
        case .string(let s):
            self.kind = "string"
            self.numericValue = nil
            self.stringValue = s
        case .date(let ts):
            self.kind = "date"
            self.numericValue = ts.isFinite ? ts : 0.0
            self.stringValue = String(Int(ts.isFinite ? ts : 0.0))
        }
    }
}

// MARK: - Chart Configuration Enums

public enum MarkDimension: Equatable, Sendable {
    case automatic
    case fixed(CGFloat)
    case ratio(CGFloat)
    case inset(CGFloat)
}

public enum MarkStackingMethod: String, Equatable, Sendable {
    case standard, normalized, center, unstacked
}

public enum InterpolationMethod: String, Equatable, Sendable {
    case linear, cardinal, catmullRom, monotone, stepStart, stepCenter, stepEnd
}

public enum BasicChartSymbolShape: String, Equatable, Sendable {
    case circle, square, diamond, triangle, cross, plus
}

public enum ChartLegendPosition: String, Equatable, Sendable {
    case top, bottom, leading, trailing, automatic
}

// MARK: - Chart Marks & ChartContent

public struct OpenPeachChartMark: Sendable {
    public var kind: String
    public var x: OpenPeachPlottableBox?
    public var y: OpenPeachPlottableBox?
    public var angle: OpenPeachPlottableBox?
    public var color: Color?
    public var series: String?
    public var cornerRadius: CGFloat
    public var lineWidth: CGFloat

    public init(
        kind: String,
        x: OpenPeachPlottableBox? = nil,
        y: OpenPeachPlottableBox? = nil,
        angle: OpenPeachPlottableBox? = nil,
        color: Color? = nil,
        series: String? = nil,
        cornerRadius: CGFloat = 0,
        lineWidth: CGFloat = 2
    ) {
        self.kind = kind
        self.x = x
        self.y = y
        self.angle = angle
        self.color = color
        self.series = series
        self.cornerRadius = cornerRadius
        self.lineWidth = lineWidth
    }
}

public protocol ChartContent {
    func collectOpenPeachMarks() -> [OpenPeachChartMark]
}

public enum AnnotationPosition: Equatable, Hashable, Sendable {
    case automatic
    case top
    case bottom
    case leading
    case trailing
    case topLeading
    case topTrailing
    case bottomLeading
    case bottomTrailing
    case overlay
}

public extension ChartContent {
    func foregroundStyle<S: ShapeStyle>(_ style: S) -> _ChartContentArray {
        let color = style as? Color
        let updated = collectOpenPeachMarks().map { mark -> OpenPeachChartMark in
            var copy = mark
            if let color { copy.color = color }
            return copy
        }
        return _ChartContentArray(marks: updated)
    }

    func foregroundStyle<V: Plottable>(by value: PlottableValue<V>) -> _ChartContentArray {
        let series = value.boxed().stringValue
        let updated = collectOpenPeachMarks().map { mark -> OpenPeachChartMark in
            var copy = mark
            copy.series = series
            return copy
        }
        return _ChartContentArray(marks: updated)
    }

    func cornerRadius(_ radius: CGFloat, style: RoundedCornerStyle = .continuous) -> _ChartContentArray {
        _ = style
        let updated = collectOpenPeachMarks().map { mark -> OpenPeachChartMark in
            var copy = mark
            copy.cornerRadius = radius
            return copy
        }
        return _ChartContentArray(marks: updated)
    }

    func interpolationMethod(_ method: InterpolationMethod) -> _ChartContentArray {
        _ = method
        return _ChartContentArray(marks: collectOpenPeachMarks())
    }

    func symbol(_ symbol: BasicChartSymbolShape) -> _ChartContentArray {
        _ = symbol
        return _ChartContentArray(marks: collectOpenPeachMarks())
    }

    func symbol<V: Plottable>(by value: PlottableValue<V>) -> _ChartContentArray {
        _ = value
        return _ChartContentArray(marks: collectOpenPeachMarks())
    }

    func symbol<Content: View>(@ViewBuilder content: () -> Content) -> _ChartContentArray {
        _ = content()
        return _ChartContentArray(marks: collectOpenPeachMarks())
    }

    func lineStyle(_ style: StrokeStyle) -> _ChartContentArray {
        let updated = collectOpenPeachMarks().map { mark -> OpenPeachChartMark in
            var copy = mark
            copy.lineWidth = style.lineWidth
            return copy
        }
        return _ChartContentArray(marks: updated)
    }

    func opacity(_ opacity: Double) -> _ChartContentArray {
        _ = opacity
        return _ChartContentArray(marks: collectOpenPeachMarks())
    }

    func annotation<Content: View>(
        position: AnnotationPosition = .automatic,
        alignment: Alignment = .center,
        spacing: CGFloat? = nil,
        @ViewBuilder content: () -> Content
    ) -> _ChartContentArray {
        _ = (position, alignment, spacing, content())
        return _ChartContentArray(marks: collectOpenPeachMarks())
    }
}

extension SwiftUI.ForEach: ChartContent where Content: ChartContent {
    public init(
        _ data: Data,
        id: KeyPath<Data.Element, ID>,
        @ChartContentBuilder content: @escaping (Data.Element) -> Content
    ) {
        self.init(data, id: id, _content: content)
    }

    public init(
        _ data: Data,
        @ChartContentBuilder content: @escaping (Data.Element) -> Content
    ) where Data.Element: Identifiable, ID == Data.Element.ID {
        self.init(data, id: \.id, _content: content)
    }

    public func collectOpenPeachMarks() -> [OpenPeachChartMark] {
        data.flatMap { content($0).collectOpenPeachMarks() }
    }
}

public struct _ChartContentArray: ChartContent {
    public let marks: [OpenPeachChartMark]
    public init(marks: [OpenPeachChartMark]) { self.marks = marks }
    public func collectOpenPeachMarks() -> [OpenPeachChartMark] { marks }
}

@resultBuilder
public struct ChartContentBuilder {
    public static func buildBlock() -> _ChartContentArray { _ChartContentArray(marks: []) }
    public static func buildBlock(_ components: ChartContent...) -> _ChartContentArray {
        _ChartContentArray(marks: components.flatMap { $0.collectOpenPeachMarks() })
    }
    public static func buildOptional(_ component: ChartContent?) -> _ChartContentArray {
        _ChartContentArray(marks: component?.collectOpenPeachMarks() ?? [])
    }
    public static func buildEither(first component: ChartContent) -> _ChartContentArray {
        _ChartContentArray(marks: component.collectOpenPeachMarks())
    }
    public static func buildEither(second component: ChartContent) -> _ChartContentArray {
        _ChartContentArray(marks: component.collectOpenPeachMarks())
    }
    public static func buildArray(_ components: [ChartContent]) -> _ChartContentArray {
        _ChartContentArray(marks: components.flatMap { $0.collectOpenPeachMarks() })
    }
}

public struct BarMark: ChartContent {
    private var mark: OpenPeachChartMark

    public init<X: Plottable, Y: Plottable>(
        x: PlottableValue<X>,
        y: PlottableValue<Y>,
        width: MarkDimension = .automatic,
        height: MarkDimension = .automatic,
        stacking: MarkStackingMethod = .standard
    ) {
        _ = width; _ = height; _ = stacking
        self.mark = OpenPeachChartMark(kind: "bar", x: x.boxed(), y: y.boxed())
    }

    public func collectOpenPeachMarks() -> [OpenPeachChartMark] { [mark] }

    public func foregroundStyle(_ color: Color) -> BarMark {
        var copy = self; copy.mark.color = color; return copy
    }

    public func foregroundStyle<V: Plottable>(by value: PlottableValue<V>) -> BarMark {
        var copy = self; copy.mark.series = value.boxed().stringValue; return copy
    }

    public func cornerRadius(_ radius: CGFloat, style: RoundedCornerStyle = .continuous) -> BarMark {
        _ = style
        var copy = self; copy.mark.cornerRadius = radius; return copy
    }
}

public struct LineMark: ChartContent {
    private var mark: OpenPeachChartMark

    public init<X: Plottable, Y: Plottable>(
        x: PlottableValue<X>,
        y: PlottableValue<Y>
    ) {
        self.mark = OpenPeachChartMark(kind: "line", x: x.boxed(), y: y.boxed())
    }

    public init<X: Plottable, Y: Plottable, S: Plottable>(
        x: PlottableValue<X>,
        y: PlottableValue<Y>,
        series: PlottableValue<S>
    ) {
        self.mark = OpenPeachChartMark(kind: "line", x: x.boxed(), y: y.boxed(), series: series.boxed().stringValue)
    }

    public func collectOpenPeachMarks() -> [OpenPeachChartMark] { [mark] }

    public func foregroundStyle(_ color: Color) -> LineMark {
        var copy = self; copy.mark.color = color; return copy
    }

    public func interpolationMethod(_ method: InterpolationMethod) -> LineMark {
        _ = method; return self
    }
}

public struct AreaMark: ChartContent {
    private var mark: OpenPeachChartMark

    public init<X: Plottable, Y: Plottable>(
        x: PlottableValue<X>,
        y: PlottableValue<Y>
    ) {
        self.mark = OpenPeachChartMark(kind: "area", x: x.boxed(), y: y.boxed())
    }

    public init<X: Plottable, Y: Plottable, S: Plottable>(
        x: PlottableValue<X>,
        y: PlottableValue<Y>,
        series: PlottableValue<S>
    ) {
        self.mark = OpenPeachChartMark(kind: "area", x: x.boxed(), y: y.boxed(), series: series.boxed().stringValue)
    }

    public init<X: Plottable, Y: Plottable>(
        x: PlottableValue<X>,
        yStart: PlottableValue<Y>,
        yEnd: PlottableValue<Y>
    ) {
        _ = yStart
        self.mark = OpenPeachChartMark(kind: "area", x: x.boxed(), y: yEnd.boxed())
    }

    public init<X: Plottable, Y: Plottable, S: Plottable>(
        x: PlottableValue<X>,
        yStart: PlottableValue<Y>,
        yEnd: PlottableValue<Y>,
        series: PlottableValue<S>
    ) {
        _ = yStart
        self.mark = OpenPeachChartMark(kind: "area", x: x.boxed(), y: yEnd.boxed(), series: series.boxed().stringValue)
    }

    public func collectOpenPeachMarks() -> [OpenPeachChartMark] { [mark] }

    public func foregroundStyle(_ color: Color) -> AreaMark {
        var copy = self; copy.mark.color = color; return copy
    }
}

public struct RectangleMark: ChartContent {
    private var mark: OpenPeachChartMark

    public init<X: Plottable, Y: Plottable>(
        x: PlottableValue<X>,
        y: PlottableValue<Y>,
        width: MarkDimension = .automatic,
        height: MarkDimension = .automatic
    ) {
        _ = (width, height)
        self.mark = OpenPeachChartMark(kind: "rectangle", x: x.boxed(), y: y.boxed())
    }

    public init<X: Plottable, Y: Plottable>(
        x: PlottableValue<X>,
        yStart: PlottableValue<Y>,
        yEnd: PlottableValue<Y>,
        width: MarkDimension = .automatic
    ) {
        _ = (yStart, width)
        self.mark = OpenPeachChartMark(kind: "rectangle", x: x.boxed(), y: yEnd.boxed())
    }

    public init<X: Plottable, Y: Plottable>(
        xStart: PlottableValue<X>,
        xEnd: PlottableValue<X>,
        y: PlottableValue<Y>,
        height: MarkDimension = .automatic
    ) {
        _ = (xEnd, height)
        self.mark = OpenPeachChartMark(kind: "rectangle", x: xStart.boxed(), y: y.boxed())
    }

    public init<X: Plottable, Y: Plottable>(
        xStart: PlottableValue<X>? = nil,
        xEnd: PlottableValue<X>? = nil,
        yStart: PlottableValue<Y>? = nil,
        yEnd: PlottableValue<Y>? = nil
    ) {
        _ = (xEnd, yStart)
        self.mark = OpenPeachChartMark(kind: "rectangle", x: xStart?.boxed(), y: yEnd?.boxed())
    }

    public init<X: Plottable>(
        xStart: PlottableValue<X>,
        xEnd: PlottableValue<X>,
        yStart: CGFloat? = nil,
        yEnd: CGFloat? = nil
    ) {
        _ = (xEnd, yStart, yEnd)
        self.mark = OpenPeachChartMark(kind: "rectangle", x: xStart.boxed())
    }

    public init<Y: Plottable>(
        xStart: CGFloat? = nil,
        xEnd: CGFloat? = nil,
        yStart: PlottableValue<Y>,
        yEnd: PlottableValue<Y>
    ) {
        _ = (xStart, xEnd, yEnd)
        self.mark = OpenPeachChartMark(kind: "rectangle", y: yStart.boxed())
    }

    public func collectOpenPeachMarks() -> [OpenPeachChartMark] { [mark] }
}

public struct PointMark: ChartContent {
    private var mark: OpenPeachChartMark

    public init<X: Plottable, Y: Plottable>(
        x: PlottableValue<X>,
        y: PlottableValue<Y>
    ) {
        self.mark = OpenPeachChartMark(kind: "point", x: x.boxed(), y: y.boxed())
    }

    public func collectOpenPeachMarks() -> [OpenPeachChartMark] { [mark] }

    public func foregroundStyle(_ color: Color) -> PointMark {
        var copy = self; copy.mark.color = color; return copy
    }
}

public struct RuleMark: ChartContent {
    private var mark: OpenPeachChartMark

    public init<Y: Plottable>(y: PlottableValue<Y>) {
        self.mark = OpenPeachChartMark(kind: "rule", y: y.boxed())
    }

    public init<X: Plottable>(x: PlottableValue<X>) {
        self.mark = OpenPeachChartMark(kind: "rule", x: x.boxed())
    }

    public func collectOpenPeachMarks() -> [OpenPeachChartMark] { [mark] }

    public func foregroundStyle(_ color: Color) -> RuleMark {
        var copy = self; copy.mark.color = color; return copy
    }
}

public struct SectorMark: ChartContent {
    private var mark: OpenPeachChartMark

    public init<A: Plottable>(
        angle: PlottableValue<A>,
        innerRadius: MarkDimension = .ratio(0),
        outerRadius: MarkDimension = .ratio(1),
        angularInset: CGFloat = 0
    ) {
        _ = innerRadius; _ = outerRadius; _ = angularInset
        self.mark = OpenPeachChartMark(kind: "sector", angle: angle.boxed())
    }

    public func collectOpenPeachMarks() -> [OpenPeachChartMark] { [mark] }

    public func foregroundStyle(_ color: Color) -> SectorMark {
        var copy = self; copy.mark.color = color; return copy
    }

    public func foregroundStyle<V: Plottable>(by value: PlottableValue<V>) -> SectorMark {
        var copy = self; copy.mark.series = value.boxed().stringValue; return copy
    }
}

// MARK: - Chart UIKit Host View (CAShapeLayer backed, zero JSON)

@MainActor
public final class _OpenPeachChartView: UIView {
    public var marks: [OpenPeachChartMark] = [] {
        didSet { setNeedsLayout() }
    }

    private var _shapeLayers: [CAShapeLayer] = []

    public override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
    }

    public override func layoutSubviews() {
        super.layoutSubviews()
        for sl in _shapeLayers { sl.removeFromSuperlayer() }
        _shapeLayers.removeAll()
        guard !marks.isEmpty, bounds.width > 0, bounds.height > 0 else { return }

        let insetRect = CGRect(
            x: 12,
            y: 12,
            width: max(1, bounds.width - 24),
            height: max(1, bounds.height - 24)
        )
        let maxY = max(1.0, marks.compactMap { $0.y?.numericValue }.max() ?? 1.0)
        let count = CGFloat(marks.count)
        let stepW = insetRect.width / max(1, count)

        let linePath = CGMutablePath()
        var hasLine = false

        for (idx, mark) in marks.enumerated() {
            let yVal = mark.y?.numericValue ?? 0
            let ratio = CGFloat(max(0, min(1, yVal / maxY)))
            let barH = insetRect.height * ratio
            let x = insetRect.minX + CGFloat(idx) * stepW
            let y = insetRect.maxY - barH
            let fillColor = (mark.color ?? .blue).uiColor.cgColor

            switch mark.kind {
            case "bar":
                let barW = max(2, stepW * 0.7)
                let rect = CGRect(x: x + (stepW - barW) / 2, y: y, width: barW, height: barH)
                let p = CGMutablePath()
                if mark.cornerRadius > 0 {
                    p.addRoundedRect(in: rect, cornerWidth: mark.cornerRadius, cornerHeight: mark.cornerRadius)
                } else {
                    p.addRect(rect)
                }
                let sl = CAShapeLayer()
                sl.frame = bounds
                sl.path = p
                sl.fillColor = fillColor
                layer.addSublayer(sl)
                _shapeLayers.append(sl)

            case "line", "area":
                let pt = CGPoint(x: x + stepW / 2, y: y)
                if !hasLine {
                    linePath.move(to: pt)
                    hasLine = true
                } else {
                    linePath.addLine(to: pt)
                }

            case "point":
                let r: CGFloat = 4
                let pt = CGPoint(x: x + stepW / 2, y: y)
                let p = CGMutablePath()
                p.addEllipse(in: CGRect(x: pt.x - r, y: pt.y - r, width: r * 2, height: r * 2))
                let sl = CAShapeLayer()
                sl.frame = bounds
                sl.path = p
                sl.fillColor = fillColor
                layer.addSublayer(sl)
                _shapeLayers.append(sl)

            default:
                break
            }
        }

        if hasLine {
            let sl = CAShapeLayer()
            sl.frame = bounds
            sl.path = linePath
            sl.fillColor = nil
            sl.strokeColor = (marks.first?.color ?? .blue).uiColor.cgColor
            sl.lineWidth = 2
            layer.addSublayer(sl)
            _shapeLayers.append(sl)
        }
    }
}

// MARK: - Chart View

public struct Chart<Content: ChartContent>: UIViewRepresentable {
    public typealias UIViewType = _OpenPeachChartView
    public let marks: [OpenPeachChartMark]

    public init(@ChartContentBuilder content: () -> Content) {
        self.marks = content().collectOpenPeachMarks()
    }

    public init<Data: RandomAccessCollection>(
        _ data: Data,
        @ChartContentBuilder content: (Data.Element) -> Content
    ) {
        self.marks = data.flatMap { content($0).collectOpenPeachMarks() }
    }

    @MainActor
    public func makeUIView(context: Context) -> _OpenPeachChartView {
        _ = context
        let v = _OpenPeachChartView()
        v.marks = marks
        return v
    }

    @MainActor
    public func updateUIView(_ uiView: _OpenPeachChartView, context: Context) {
        _ = context
        uiView.marks = marks
        uiView.layoutIfNeeded()
    }
}

// MARK: - Chart Axes & Bins

public protocol AxisContent {}
public protocol AxisMark {}

public struct _AxisContentGroup: AxisContent {
    public init() {}
}

public struct _AxisMarkGroup: AxisMark {
    public init() {}
}

@MainActor @preconcurrency
@resultBuilder
public struct AxisContentBuilder {
    public static func buildBlock() -> _AxisContentGroup { .init() }
    public static func buildBlock(_ components: AxisContent...) -> _AxisContentGroup { .init() }
    public static func buildOptional(_ component: AxisContent?) -> _AxisContentGroup { .init() }
    public static func buildEither(first component: AxisContent) -> _AxisContentGroup { .init() }
    public static func buildEither(second component: AxisContent) -> _AxisContentGroup { .init() }
}

@MainActor @preconcurrency
@resultBuilder
public struct AxisMarkBuilder {
    public static func buildBlock() -> _AxisMarkGroup { .init() }
    public static func buildBlock<C: AxisMark>(_ component: C) -> C { component }
    public static func buildBlock(_ components: AxisMark...) -> _AxisMarkGroup { .init() }
    public static func buildOptional(_ component: AxisMark?) -> _AxisMarkGroup { .init() }
    public static func buildEither(first component: AxisMark) -> _AxisMarkGroup { .init() }
    public static func buildEither(second component: AxisMark) -> _AxisMarkGroup { .init() }
}

public struct AxisValue: @unchecked Sendable {
    public let index: Int
    public let count: Int
    private let _raw: Any?

    public init(index: Int = 0, count: Int = 0, raw: Any? = nil) {
        self.index = index
        self.count = count
        self._raw = raw
    }

    public func `as`<T: Plottable>(_ type: T.Type) -> T? {
        _raw as? T
    }
}

public enum AxisMarkPreset: Sendable {
    case automatic
    case aligned
    case extended
    case inset
}

public enum AxisMarkPosition: Sendable {
    case automatic
    case leading
    case trailing
    case top
    case bottom
}

public struct AxisMarkValues: Sendable {
    public static var automatic: AxisMarkValues { .init() }
    public static func automatic(
        desiredCount: Int? = nil,
        roundLowerBound: Bool = true,
        roundUpperBound: Bool = true
    ) -> AxisMarkValues {
        _ = (desiredCount, roundLowerBound, roundUpperBound)
        return .init()
    }
    public static func automatic<T>(
        minimumStride: T,
        desiredCount: Int? = nil,
        roundLowerBound: Bool = true,
        roundUpperBound: Bool = true
    ) -> AxisMarkValues {
        _ = (minimumStride, desiredCount, roundLowerBound, roundUpperBound)
        return .init()
    }
    public static func stride<T>(by step: T, roundLowerBound: Bool = true, roundUpperBound: Bool = true) -> AxisMarkValues {
        _ = (step, roundLowerBound, roundUpperBound)
        return .init()
    }
    public static func stride(by component: Calendar.Component, count: Int = 1, roundLowerBound: Bool = false, roundUpperBound: Bool = false, calendar: Calendar = .current) -> AxisMarkValues {
        _ = (component, count, roundLowerBound, roundUpperBound, calendar)
        return .init()
    }
    public init() {}
}

public struct AxisMarks<Content: AxisMark>: AxisContent {
    @MainActor @preconcurrency
    public init(
        preset: AxisMarkPreset = .automatic,
        position: AxisMarkPosition = .automatic,
        @AxisMarkBuilder content: @MainActor (AxisValue) -> Content
    ) {
        _ = (preset, position, content)
    }

    @MainActor @preconcurrency
    public init(
        preset: AxisMarkPreset = .automatic,
        position: AxisMarkPosition = .automatic,
        values: AxisMarkValues,
        @AxisMarkBuilder content: @MainActor (AxisValue) -> Content
    ) {
        _ = (preset, position, values, content)
    }

    @MainActor @preconcurrency
    public init<Data: RandomAccessCollection>(
        preset: AxisMarkPreset = .automatic,
        position: AxisMarkPosition = .automatic,
        values: Data,
        @AxisMarkBuilder content: @MainActor (AxisValue) -> Content
    ) {
        _ = (preset, position, values, content)
    }

    public init(
        preset: AxisMarkPreset = .automatic,
        position: AxisMarkPosition = .automatic,
        values: AxisMarkValues = .automatic
    ) where Content == _AxisMarkGroup {
        _ = (preset, position, values)
    }

    @_disfavoredOverload
    public init<Data: RandomAccessCollection>(
        preset: AxisMarkPreset = .automatic,
        position: AxisMarkPosition = .automatic,
        values: Data
    ) where Content == _AxisMarkGroup {
        _ = (preset, position, values)
    }
}

public struct AxisGridLine: AxisMark {
    public init(centered: Bool? = nil, stroke: StrokeStyle? = nil) {
        _ = (centered, stroke)
    }
    public func foregroundStyle<S: ShapeStyle>(_ style: S) -> Self { _ = style; return self }
}

public struct AxisTick: AxisMark {
    public init(centered: Bool? = nil, length: MarkDimension? = nil, stroke: StrokeStyle? = nil) {
        _ = (centered, length, stroke)
    }
    public func foregroundStyle<S: ShapeStyle>(_ style: S) -> Self { _ = style; return self }
}

public struct AxisValueLabel<Content: View>: AxisMark {
    @MainActor @preconcurrency
    public init(
        centered: Bool? = nil,
        anchor: UnitPoint? = nil,
        multiLabelAlignment: Alignment? = nil,
        collisionResolution: AxisValueLabelCollisionResolution = .automatic,
        horizontalSpacing: CGFloat? = nil,
        verticalSpacing: CGFloat? = nil,
        @ViewBuilder content: @MainActor () -> Content
    ) {
        _ = (centered, anchor, multiLabelAlignment, collisionResolution, horizontalSpacing, verticalSpacing, content())
    }

    public init(
        centered: Bool? = nil,
        anchor: UnitPoint? = nil,
        multiLabelAlignment: Alignment? = nil,
        collisionResolution: AxisValueLabelCollisionResolution = .automatic,
        horizontalSpacing: CGFloat? = nil,
        verticalSpacing: CGFloat? = nil
    ) where Content == EmptyView {
        _ = (centered, anchor, multiLabelAlignment, collisionResolution, horizontalSpacing, verticalSpacing)
    }

    public init<F: FormatStyle>(
        format: F,
        centered: Bool? = nil,
        anchor: UnitPoint? = nil,
        multiLabelAlignment: Alignment? = nil,
        collisionResolution: AxisValueLabelCollisionResolution = .automatic,
        horizontalSpacing: CGFloat? = nil,
        verticalSpacing: CGFloat? = nil
    ) where Content == EmptyView {
        _ = (format, centered, anchor, multiLabelAlignment, collisionResolution, horizontalSpacing, verticalSpacing)
    }

    public init(
        _ title: String,
        centered: Bool? = nil,
        anchor: UnitPoint? = nil,
        multiLabelAlignment: Alignment? = nil,
        collisionResolution: AxisValueLabelCollisionResolution = .automatic,
        horizontalSpacing: CGFloat? = nil,
        verticalSpacing: CGFloat? = nil
    ) where Content == Text {
        _ = (title, centered, anchor, multiLabelAlignment, collisionResolution, horizontalSpacing, verticalSpacing)
    }

    @_disfavoredOverload
    public init(
        _ titleKey: LocalizedStringKey,
        centered: Bool? = nil,
        anchor: UnitPoint? = nil,
        multiLabelAlignment: Alignment? = nil,
        collisionResolution: AxisValueLabelCollisionResolution = .automatic,
        horizontalSpacing: CGFloat? = nil,
        verticalSpacing: CGFloat? = nil
    ) where Content == Text {
        _ = (titleKey, centered, anchor, multiLabelAlignment, collisionResolution, horizontalSpacing, verticalSpacing)
    }

    public func foregroundStyle<S: ShapeStyle>(_ style: S) -> Self { _ = style; return self }
    public func font(_ font: Font?) -> Self { _ = font; return self }
}

public enum AxisValueLabelCollisionResolution: Sendable {
    case automatic
    case greedy
    case disabled
}

public struct DateBins: Sendable {
    public let thresholds: [Date]

    public init(unit: Calendar.Component, by count: Int = 1, range: ClosedRange<Date>, calendar: Calendar = .current) {
        var result: [Date] = []
        var current = range.lowerBound
        while current <= range.upperBound && result.count < 256 {
            result.append(current)
            guard let next = calendar.date(byAdding: unit, value: max(1, count), to: current), next > current else {
                break
            }
            current = next
        }
        self.thresholds = result
    }
}

public protocol ScaleDomain {}

public struct AutomaticScaleDomain: ScaleDomain, Sendable {
    public let includesZero: Bool?
    public let reversed: Bool

    public init(includesZero: Bool? = nil, reversed: Bool = false) {
        self.includesZero = includesZero
        self.reversed = reversed
    }

    public static var automatic: AutomaticScaleDomain {
        AutomaticScaleDomain()
    }

    public static func automatic(
        includesZero: Bool? = nil,
        reversed: Bool = false
    ) -> AutomaticScaleDomain {
        AutomaticScaleDomain(includesZero: includesZero, reversed: reversed)
    }
}

public extension ChartContent {
    func mask<Content: ChartContent>(@ChartContentBuilder content: () -> Content) -> Self {
        _ = content()
        return self
    }
}

public struct ChartProxy: Sendable {
    public var plotSize: CGSize { .zero }
    public var plotAreaSize: CGSize { .zero }
    public init() {}
}

public struct ChartPlotContent: View {
    public init() {}
    public var body: some View { EmptyView() }
}

// MARK: - Chart View Modifiers

public extension View {
    func chartOverlay<Content: View>(
        alignment: Alignment = .center,
        @ViewBuilder content: @escaping (ChartProxy) -> Content
    ) -> Self {
        _ = (alignment, content)
        return self
    }
    func chartBackground<Content: View>(
        alignment: Alignment = .center,
        @ViewBuilder content: @escaping (ChartProxy) -> Content
    ) -> Self {
        _ = (alignment, content)
        return self
    }
    func chartPlotStyle<Content: View>(@ViewBuilder content: @escaping (ChartPlotContent) -> Content) -> Self {
        _ = content(ChartPlotContent())
        return self
    }
    func chartXAxis(_ visibility: Visibility) -> Self { _ = visibility; return self }
    func chartYAxis(_ visibility: Visibility) -> Self { _ = visibility; return self }
    func chartXAxis<Content: AxisContent>(@AxisContentBuilder content: () -> Content) -> Self {
        _ = content()
        return self
    }
    func chartYAxis<Content: AxisContent>(@AxisContentBuilder content: () -> Content) -> Self {
        _ = content()
        return self
    }
    func chartXScale(domain: AutomaticScaleDomain) -> Self { _ = domain; return self }
    func chartYScale(domain: AutomaticScaleDomain) -> Self { _ = domain; return self }
    func chartXScale<Domain>(domain: Domain) -> Self { _ = domain; return self }
    func chartYScale<Domain>(domain: Domain) -> Self { _ = domain; return self }
    func chartLegend(_ visibility: Visibility) -> Self { _ = visibility; return self }
    func chartLegend(
        position: ChartLegendPosition,
        alignment: Alignment = .leading,
        spacing: CGFloat? = nil
    ) -> Self {
        _ = position; _ = alignment; _ = spacing; return self
    }
    func chartForegroundStyleScale(_ mapping: KeyValuePairs<String, Color>) -> Self { _ = mapping; return self }
    func chartForegroundStyleScale(_ mapping: [String: Color]) -> Self { _ = mapping; return self }
    func chartForegroundStyleScale(range: [Color]) -> Self { _ = range; return self }
}
