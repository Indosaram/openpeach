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

    public func cornerRadius(_ radius: CGFloat) -> BarMark {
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

    public func collectOpenPeachMarks() -> [OpenPeachChartMark] { [mark] }

    public func foregroundStyle(_ color: Color) -> AreaMark {
        var copy = self; copy.mark.color = color; return copy
    }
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

// MARK: - Chart View Modifiers

public extension View {
    func chartXAxis(_ visibility: Visibility) -> Self { _ = visibility; return self }
    func chartYAxis(_ visibility: Visibility) -> Self { _ = visibility; return self }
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
