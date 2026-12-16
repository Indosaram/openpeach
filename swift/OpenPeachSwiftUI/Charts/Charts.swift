import Foundation
import SwiftUI

// MARK: - Plottable & PlottableValue

public enum PrimitivePlottable: Equatable, Hashable, Sendable {
    case number(Double)
    case string(String)
    case date(Double)
}

public protocol Plottable {
    var primitivePlottable: PrimitivePlottable { get }
}

extension Double: Plottable {
    public var primitivePlottable: PrimitivePlottable { .number(self) }
}

extension Float: Plottable {
    public var primitivePlottable: PrimitivePlottable { .number(Double(self)) }
}

extension CGFloat: Plottable {
    public var primitivePlottable: PrimitivePlottable { .number(Double(self)) }
}

extension Int: Plottable {
    public var primitivePlottable: PrimitivePlottable { .number(Double(self)) }
}

extension Int64: Plottable {
    public var primitivePlottable: PrimitivePlottable { .number(Double(self)) }
}

extension String: Plottable {
    public var primitivePlottable: PrimitivePlottable { .string(self) }
}

extension Date: Plottable {
    public var primitivePlottable: PrimitivePlottable { .date(self.timeIntervalSince1970) }
}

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
            if n.isFinite && n == n.rounded() && abs(n) < 1e12 {
                self.stringValue = String(Int(n))
            } else if n.isFinite {
                self.stringValue = String(format: "%.2g", n)
            } else {
                self.stringValue = "0"
            }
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

    internal func toDictionary() -> [String: Any] {
        var dict: [String: Any] = [
            "label": label,
            "kind": kind,
            "stringValue": stringValue
        ]
        if let n = numericValue, n.isFinite {
            dict["numericValue"] = n
        }
        return dict
    }
}

// MARK: - Chart Configuration Enums & Dimensions

public enum MarkDimension: Equatable, Sendable {
    case automatic
    case fixed(CGFloat)
    case ratio(CGFloat)
    case inset(CGFloat)

    internal func toDictionary() -> [String: Any] {
        switch self {
        case .automatic:
            return ["kind": "automatic"]
        case .fixed(let v):
            return ["kind": "fixed", "value": Double(v)]
        case .ratio(let v):
            return ["kind": "ratio", "value": Double(v)]
        case .inset(let v):
            return ["kind": "inset", "value": Double(v)]
        }
    }
}

public enum MarkStackingMethod: String, Equatable, Sendable {
    case standard
    case normalized
    case center
    case unstacked
}

public enum InterpolationMethod: String, Equatable, Sendable {
    case linear
    case cardinal
    case catmullRom
    case monotone
    case stepStart
    case stepCenter
    case stepEnd
}

public enum BasicChartSymbolShape: String, Equatable, Sendable {
    case circle
    case square
    case diamond
    case triangle
    case cross
    case plus
}

public enum AnnotationPosition: String, Equatable, Sendable {
    case automatic
    case top
    case bottom
    case leading
    case trailing
    case overlay
    case topLeading
    case topTrailing
    case bottomLeading
    case bottomTrailing
}

// MARK: - Internal Mark Representation

public struct OpenPeachChartMark {
    public var kind: String // "bar", "line", "area", "point", "rule", "sector"
    public var x: OpenPeachPlottableBox?
    public var y: OpenPeachPlottableBox?
    public var xStart: OpenPeachPlottableBox?
    public var xEnd: OpenPeachPlottableBox?
    public var yStart: OpenPeachPlottableBox?
    public var yEnd: OpenPeachPlottableBox?
    public var angle: OpenPeachPlottableBox?
    public var innerRadius: MarkDimension?
    public var outerRadius: MarkDimension?
    public var angularInset: Double?
    public var width: MarkDimension?
    public var height: MarkDimension?
    public var stacking: MarkStackingMethod?
    public var color: String?
    public var series: String?
    public var seriesLabel: String?
    public var positionBy: String?
    public var interpolationMethod: InterpolationMethod?
    public var cornerRadius: Double?
    public var opacity: Double?
    public var lineWidth: Double?
    public var lineDash: [Double]?
    public var symbol: BasicChartSymbolShape?
    public var symbolSize: Double?

    public init(kind: String) {
        self.kind = kind
    }

    internal func toDictionary() -> [String: Any] {
        var d: [String: Any] = ["kind": kind]
        if let x { d["x"] = x.toDictionary() }
        if let y { d["y"] = y.toDictionary() }
        if let xStart { d["xStart"] = xStart.toDictionary() }
        if let xEnd { d["xEnd"] = xEnd.toDictionary() }
        if let yStart { d["yStart"] = yStart.toDictionary() }
        if let yEnd { d["yEnd"] = yEnd.toDictionary() }
        if let angle { d["angle"] = angle.toDictionary() }
        if let innerRadius { d["innerRadius"] = innerRadius.toDictionary() }
        if let outerRadius { d["outerRadius"] = outerRadius.toDictionary() }
        if let angularInset, angularInset.isFinite { d["angularInset"] = angularInset }
        if let width { d["width"] = width.toDictionary() }
        if let height { d["height"] = height.toDictionary() }
        if let stacking { d["stacking"] = stacking.rawValue }
        if let color { d["color"] = color }
        if let series { d["series"] = series }
        if let seriesLabel { d["seriesLabel"] = seriesLabel }
        if let positionBy { d["positionBy"] = positionBy }
        if let interpolationMethod { d["interpolationMethod"] = interpolationMethod.rawValue }
        if let cornerRadius, cornerRadius.isFinite { d["cornerRadius"] = cornerRadius }
        if let opacity, opacity.isFinite { d["opacity"] = opacity }
        if let lineWidth, lineWidth.isFinite { d["lineWidth"] = lineWidth }
        if let lineDash, !lineDash.isEmpty { d["lineDash"] = lineDash }
        if let symbol { d["symbol"] = symbol.rawValue }
        if let symbolSize, symbolSize.isFinite { d["symbolSize"] = symbolSize }
        return d
    }
}

// MARK: - ChartContent & @ChartContentBuilder

public protocol ChartContent {
    func _collectChartMarks(into marks: inout [OpenPeachChartMark])
}

public struct EmptyChartContent: ChartContent {
    public init() {}
    public func _collectChartMarks(into marks: inout [OpenPeachChartMark]) {}
}

public struct ArrayChartContent: ChartContent {
    private let children: [any ChartContent]
    public init(_ children: [any ChartContent]) {
        self.children = children
    }
    public func _collectChartMarks(into marks: inout [OpenPeachChartMark]) {
        for child in children {
            child._collectChartMarks(into: &marks)
        }
    }
}

public struct ConditionalChartContent<TrueContent: ChartContent, FalseContent: ChartContent>: ChartContent {
    private enum Storage {
        case first(TrueContent)
        case second(FalseContent)
    }
    private let storage: Storage

    internal init(first: TrueContent) { self.storage = .first(first) }
    internal init(second: FalseContent) { self.storage = .second(second) }

    public func _collectChartMarks(into marks: inout [OpenPeachChartMark]) {
        switch storage {
        case .first(let c): c._collectChartMarks(into: &marks)
        case .second(let c): c._collectChartMarks(into: &marks)
        }
    }
}

public struct OptionalChartContent<Wrapped: ChartContent>: ChartContent {
    private let wrapped: Wrapped?
    public init(_ wrapped: Wrapped?) {
        self.wrapped = wrapped
    }
    public func _collectChartMarks(into marks: inout [OpenPeachChartMark]) {
        wrapped?._collectChartMarks(into: &marks)
    }
}

@resultBuilder
public struct ChartContentBuilder {
    public static func buildBlock() -> EmptyChartContent {
        EmptyChartContent()
    }

    public static func buildBlock<C0: ChartContent>(_ c0: C0) -> C0 {
        c0
    }

    public static func buildBlock(_ components: any ChartContent...) -> ArrayChartContent {
        ArrayChartContent(components)
    }

    public static func buildOptional<C: ChartContent>(_ component: C?) -> OptionalChartContent<C> {
        OptionalChartContent(component)
    }

    public static func buildEither<First: ChartContent, Second: ChartContent>(
        first component: First
    ) -> ConditionalChartContent<First, Second> {
        ConditionalChartContent(first: component)
    }

    public static func buildEither<First: ChartContent, Second: ChartContent>(
        second component: Second
    ) -> ConditionalChartContent<First, Second> {
        ConditionalChartContent(second: component)
    }

    public static func buildArray<C: ChartContent>(_ components: [C]) -> ArrayChartContent {
        ArrayChartContent(components.map { $0 as any ChartContent })
    }

    public static func buildExpression<C: ChartContent>(_ expression: C) -> C {
        expression
    }
}

extension ForEach: ChartContent where Content: ChartContent {
    public init(
        _ data: Data,
        @ChartContentBuilder content: @escaping (Data.Element) -> Content
    ) where Data.Element: Identifiable, ID == Data.Element.ID {
        self.init(
            data,
            _openPeachIdExtractor: { String(describing: $0.id) },
            _openPeachContent: content
        )
    }

    public init(
        _ data: Data,
        id: KeyPath<Data.Element, ID>,
        @ChartContentBuilder content: @escaping (Data.Element) -> Content
    ) {
        self.init(
            data,
            _openPeachIdExtractor: { String(describing: $0[keyPath: id]) },
            _openPeachContent: content
        )
    }

    public func _collectChartMarks(into marks: inout [OpenPeachChartMark]) {
        for element in data {
            content(element)._collectChartMarks(into: &marks)
        }
    }
}

// MARK: - ChartContent Modifiers

public struct ModifiedChartContent<Base: ChartContent>: ChartContent {
    private let base: Base
    private let transform: (inout OpenPeachChartMark) -> Void

    public init(base: Base, transform: @escaping (inout OpenPeachChartMark) -> Void) {
        self.base = base
        self.transform = transform
    }

    public func _collectChartMarks(into marks: inout [OpenPeachChartMark]) {
        let startIdx = marks.count
        base._collectChartMarks(into: &marks)
        for i in startIdx..<marks.count {
            transform(&marks[i])
        }
    }
}

extension ChartContent {
    public func foregroundStyle(_ style: Color) -> ModifiedChartContent<Self> {
        ModifiedChartContent(base: self) { mark in
            mark.color = style.hex
        }
    }

    public func foregroundStyle<S: Plottable>(by value: PlottableValue<S>) -> ModifiedChartContent<Self> {
        let box = value.boxed()
        return ModifiedChartContent(base: self) { mark in
            mark.series = box.stringValue
            mark.seriesLabel = box.label
        }
    }

    public func interpolationMethod(_ method: InterpolationMethod) -> ModifiedChartContent<Self> {
        ModifiedChartContent(base: self) { mark in
            mark.interpolationMethod = method
        }
    }

    public func cornerRadius(_ radius: CGFloat) -> ModifiedChartContent<Self> {
        let r = Double(radius)
        return ModifiedChartContent(base: self) { mark in
            mark.cornerRadius = r
        }
    }

    public func opacity(_ opacity: Double) -> ModifiedChartContent<Self> {
        ModifiedChartContent(base: self) { mark in
            mark.opacity = opacity
        }
    }

    public func lineStyle(_ style: StrokeStyle) -> ModifiedChartContent<Self> {
        let lw = Double(style.lineWidth)
        let dash = style.dash.map { Double($0) }
        return ModifiedChartContent(base: self) { mark in
            mark.lineWidth = lw
            if !dash.isEmpty {
                mark.lineDash = dash
            }
        }
    }

    public func symbol(_ symbol: BasicChartSymbolShape) -> ModifiedChartContent<Self> {
        ModifiedChartContent(base: self) { mark in
            mark.symbol = symbol
        }
    }

    public func symbolSize(_ size: CGFloat) -> ModifiedChartContent<Self> {
        let s = Double(size)
        return ModifiedChartContent(base: self) { mark in
            mark.symbolSize = s
        }
    }

    public func position<S: Plottable>(by value: PlottableValue<S>) -> ModifiedChartContent<Self> {
        let box = value.boxed()
        return ModifiedChartContent(base: self) { mark in
            mark.positionBy = box.stringValue
        }
    }
}

// MARK: - Mark Primitives: BarMark, LineMark, AreaMark, PointMark, RuleMark, SectorMark

public struct BarMark: ChartContent {
    private var mark: OpenPeachChartMark

    public init<X: Plottable, Y: Plottable>(
        x: PlottableValue<X>,
        y: PlottableValue<Y>,
        width: MarkDimension = .automatic,
        height: MarkDimension = .automatic,
        stacking: MarkStackingMethod = .standard
    ) {
        var m = OpenPeachChartMark(kind: "bar")
        m.x = x.boxed()
        m.y = y.boxed()
        m.width = width
        m.height = height
        m.stacking = stacking
        self.mark = m
    }

    public init<X: Plottable, Y: Plottable>(
        x: PlottableValue<X>,
        yStart: PlottableValue<Y>,
        yEnd: PlottableValue<Y>,
        width: MarkDimension = .automatic
    ) {
        var m = OpenPeachChartMark(kind: "bar")
        m.x = x.boxed()
        m.yStart = yStart.boxed()
        m.yEnd = yEnd.boxed()
        m.width = width
        self.mark = m
    }

    public init<X: Plottable, Y: Plottable>(
        xStart: PlottableValue<X>,
        xEnd: PlottableValue<X>,
        y: PlottableValue<Y>,
        height: MarkDimension = .automatic
    ) {
        var m = OpenPeachChartMark(kind: "bar")
        m.xStart = xStart.boxed()
        m.xEnd = xEnd.boxed()
        m.y = y.boxed()
        m.height = height
        self.mark = m
    }

    public func _collectChartMarks(into marks: inout [OpenPeachChartMark]) {
        marks.append(mark)
    }
}

public struct LineMark: ChartContent {
    private var mark: OpenPeachChartMark

    public init<X: Plottable, Y: Plottable>(
        x: PlottableValue<X>,
        y: PlottableValue<Y>
    ) {
        var m = OpenPeachChartMark(kind: "line")
        m.x = x.boxed()
        m.y = y.boxed()
        self.mark = m
    }

    public init<X: Plottable, Y: Plottable, S: Plottable>(
        x: PlottableValue<X>,
        y: PlottableValue<Y>,
        series: PlottableValue<S>
    ) {
        var m = OpenPeachChartMark(kind: "line")
        m.x = x.boxed()
        m.y = y.boxed()
        let box = series.boxed()
        m.series = box.stringValue
        m.seriesLabel = box.label
        self.mark = m
    }

    public func _collectChartMarks(into marks: inout [OpenPeachChartMark]) {
        marks.append(mark)
    }
}

public struct AreaMark: ChartContent {
    private var mark: OpenPeachChartMark

    public init<X: Plottable, Y: Plottable>(
        x: PlottableValue<X>,
        y: PlottableValue<Y>,
        stacking: MarkStackingMethod = .standard
    ) {
        var m = OpenPeachChartMark(kind: "area")
        m.x = x.boxed()
        m.y = y.boxed()
        m.stacking = stacking
        self.mark = m
    }

    public init<X: Plottable, Y: Plottable>(
        x: PlottableValue<X>,
        yStart: PlottableValue<Y>,
        yEnd: PlottableValue<Y>
    ) {
        var m = OpenPeachChartMark(kind: "area")
        m.x = x.boxed()
        m.yStart = yStart.boxed()
        m.yEnd = yEnd.boxed()
        self.mark = m
    }

    public func _collectChartMarks(into marks: inout [OpenPeachChartMark]) {
        marks.append(mark)
    }
}

public struct PointMark: ChartContent {
    private var mark: OpenPeachChartMark

    public init<X: Plottable, Y: Plottable>(
        x: PlottableValue<X>,
        y: PlottableValue<Y>
    ) {
        var m = OpenPeachChartMark(kind: "point")
        m.x = x.boxed()
        m.y = y.boxed()
        self.mark = m
    }

    public func _collectChartMarks(into marks: inout [OpenPeachChartMark]) {
        marks.append(mark)
    }
}

public struct RuleMark: ChartContent {
    private var mark: OpenPeachChartMark

    public init<Y: Plottable>(y: PlottableValue<Y>) {
        var m = OpenPeachChartMark(kind: "rule")
        m.y = y.boxed()
        self.mark = m
    }

    public init<X: Plottable>(x: PlottableValue<X>) {
        var m = OpenPeachChartMark(kind: "rule")
        m.x = x.boxed()
        self.mark = m
    }

    public init<X: Plottable, Y: Plottable>(
        xStart: PlottableValue<X>,
        xEnd: PlottableValue<X>,
        y: PlottableValue<Y>
    ) {
        var m = OpenPeachChartMark(kind: "rule")
        m.xStart = xStart.boxed()
        m.xEnd = xEnd.boxed()
        m.y = y.boxed()
        self.mark = m
    }

    public init<X: Plottable, Y: Plottable>(
        x: PlottableValue<X>,
        yStart: PlottableValue<Y>,
        yEnd: PlottableValue<Y>
    ) {
        var m = OpenPeachChartMark(kind: "rule")
        m.x = x.boxed()
        m.yStart = yStart.boxed()
        m.yEnd = yEnd.boxed()
        self.mark = m
    }

    public func _collectChartMarks(into marks: inout [OpenPeachChartMark]) {
        marks.append(mark)
    }
}

public struct SectorMark: ChartContent {
    private var mark: OpenPeachChartMark

    public init<A: Plottable>(
        angle: PlottableValue<A>,
        innerRadius: MarkDimension = .ratio(0),
        outerRadius: MarkDimension = .inset(0),
        angularInset: CGFloat = 0
    ) {
        var m = OpenPeachChartMark(kind: "sector")
        m.angle = angle.boxed()
        m.innerRadius = innerRadius
        m.outerRadius = outerRadius
        m.angularInset = Double(angularInset)
        self.mark = m
    }

    public func _collectChartMarks(into marks: inout [OpenPeachChartMark]) {
        marks.append(mark)
    }
}

// MARK: - Chart View & Chart-Level Modifiers

public enum ChartLegendPosition: String, Equatable, Sendable {
    case automatic
    case bottom
    case top
    case leading
    case trailing
}

public struct Chart<Content: ChartContent>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let content: Content

    public init(@ChartContentBuilder content: () -> Content) {
        self.content = content()
    }

    public init<Data: RandomAccessCollection, C: ChartContent>(
        _ data: Data,
        @ChartContentBuilder content: @escaping (Data.Element) -> C
    ) where Data.Element: Identifiable, Content == ForEach<Data, Data.Element.ID, C> {
        self.content = ForEach(data, content: content)
    }

    public init<Data: RandomAccessCollection, ID: Hashable, C: ChartContent>(
        _ data: Data,
        id: KeyPath<Data.Element, ID>,
        @ChartContentBuilder content: @escaping (Data.Element) -> C
    ) where Content == ForEach<Data, ID, C> {
        self.content = ForEach(data, id: id, content: content)
    }

    public var body: Never {
        fatalError("Chart is a primitive OpenPeach Charts view")
    }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        var marks: [OpenPeachChartMark] = []
        content._collectChartMarks(into: &marks)
        let size = context.proposedSize
        let w = Double(size.width)
        let h = Double(size.height)
        var chartSpec: [String: Any] = [
            "marks": marks.map { $0.toDictionary() },
            "xAxisVisibility": "automatic",
            "yAxisVisibility": "automatic",
            "legendVisibility": "automatic",
            "legendPosition": "bottom"
        ]
        if w.isFinite && w > 0 { chartSpec["proposedWidth"] = w }
        if h.isFinite && h > 0 { chartSpec["proposedHeight"] = h }

        return OpenPeachSceneNode(
            type: "Chart",
            style: OpenPeachStyle(
                width: w.isFinite && w > 0 ? w : nil,
                height: h.isFinite && h > 0 ? h : nil
            ),
            meta: [
                "chartSpec": chartSpec
            ]
        )
    }
}

private struct ChartModifierView<Base: View>: View, OpenPeachSceneEmit {
    typealias Body = Never
    let base: Base
    let mutateSpec: (inout [String: Any]) -> Void

    var body: Never { fatalError() }

    func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        var node = evaluateOpenPeachView(base, context: context)
        applyChartSpecMutation(&node, mutate: mutateSpec)
        return node
    }
}

private func applyChartSpecMutation(
    _ node: inout OpenPeachSceneNode,
    mutate: (inout [String: Any]) -> Void
) {
    if node.type == "Chart" {
        var meta = node.meta ?? [:]
        var spec = (meta["chartSpec"] as? [String: Any]) ?? [:]
        mutate(&spec)
        meta["chartSpec"] = spec
        node.meta = meta
        return
    }
    for i in 0..<node.children.count {
        applyChartSpecMutation(&node.children[i], mutate: mutate)
    }
}

extension View {
    public func chartXAxis(_ visibility: Visibility) -> some View {
        ChartModifierView(base: self) { spec in
            spec["xAxisVisibility"] = visibility.rawValue
        }
    }

    public func chartYAxis(_ visibility: Visibility) -> some View {
        ChartModifierView(base: self) { spec in
            spec["yAxisVisibility"] = visibility.rawValue
        }
    }

    public func chartLegend(_ visibility: Visibility) -> some View {
        ChartModifierView(base: self) { spec in
            spec["legendVisibility"] = visibility.rawValue
        }
    }

    public func chartLegend(
        position: ChartLegendPosition,
        alignment: Alignment = .leading,
        spacing: CGFloat? = nil
    ) -> some View {
        _ = alignment
        _ = spacing
        return ChartModifierView(base: self) { spec in
            spec["legendVisibility"] = "visible"
            spec["legendPosition"] = position.rawValue
        }
    }

    public func chartForegroundStyleScale(_ mapping: KeyValuePairs<String, Color>) -> some View {
        var dict: [String: String] = [:]
        for (k, v) in mapping {
            dict[k] = v.hex
        }
        return ChartModifierView(base: self) { spec in
            spec["seriesColors"] = dict
        }
    }

    public func chartForegroundStyleScale(_ mapping: [String: Color]) -> some View {
        var dict: [String: String] = [:]
        for (k, v) in mapping {
            dict[k] = v.hex
        }
        return ChartModifierView(base: self) { spec in
            spec["seriesColors"] = dict
        }
    }

    public func chartForegroundStyleScale(range: [Color]) -> some View {
        let hexes = range.map { $0.hex }
        return ChartModifierView(base: self) { spec in
            spec["seriesColorRange"] = hexes
        }
    }
}
