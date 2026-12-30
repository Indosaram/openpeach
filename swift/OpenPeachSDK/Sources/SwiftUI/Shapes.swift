import CoreGraphics
import Foundation
import QuartzCore
import UIKit

// MARK: - Path

public struct Path: Equatable, Sendable {
    public typealias Body = Never
    /// Copied before every mutation, so no other value sees a change.
    nonisolated(unsafe) private var _cgPath: CGMutablePath

    public init() {
        self._cgPath = CGMutablePath()
    }

    public init(_ rect: CGRect) {
        self._cgPath = CGMutablePath()
        self._cgPath.addRect(rect)
    }

    public init(roundedRect rect: CGRect, cornerSize: CGSize) {
        self._cgPath = CGMutablePath()
        self._cgPath.addRoundedRect(
            in: rect,
            cornerWidth: cornerSize.width,
            cornerHeight: cornerSize.height
        )
    }

    public init(roundedRect rect: CGRect, cornerRadius: CGFloat) {
        self.init(roundedRect: rect, cornerSize: CGSize(width: cornerRadius, height: cornerRadius))
    }

    public init(ellipseIn rect: CGRect) {
        self._cgPath = CGMutablePath()
        self._cgPath.addEllipse(in: rect)
    }

    public init(_ callback: (inout Path) -> Void) {
        var p = Path()
        callback(&p)
        self = p
    }

    public var cgPath: CGPath {
        _cgPath.copy() ?? _cgPath
    }

    public var isEmpty: Bool {
        _cgPath.isEmpty
    }

    public var boundingRect: CGRect {
        _cgPath.boundingBox
    }

    private mutating func ensureUnique() {
        _cgPath = _cgPath.mutableCopy() ?? CGMutablePath()
    }

    public mutating func move(to p: CGPoint) {
        ensureUnique()
        _cgPath.move(to: p)
    }

    public mutating func addLine(to p: CGPoint) {
        ensureUnique()
        _cgPath.addLine(to: p)
    }

    public mutating func addQuadCurve(to p: CGPoint, control cp: CGPoint) {
        ensureUnique()
        _cgPath.addQuadCurve(to: p, control: cp)
    }

    public mutating func addCurve(to p: CGPoint, control1 cp1: CGPoint, control2 cp2: CGPoint) {
        ensureUnique()
        _cgPath.addCurve(to: p, control1: cp1, control2: cp2)
    }

    public mutating func closeSubpath() {
        ensureUnique()
        _cgPath.closeSubpath()
    }

    public mutating func addRect(_ rect: CGRect, transform: CGAffineTransform = .identity) {
        ensureUnique()
        _cgPath.addRect(rect, transform: transform)
    }

    public mutating func addRoundedRect(
        in rect: CGRect,
        cornerSize: CGSize,
        transform: CGAffineTransform = .identity
    ) {
        ensureUnique()
        _cgPath.addRoundedRect(
            in: rect,
            cornerWidth: cornerSize.width,
            cornerHeight: cornerSize.height,
            transform: transform
        )
    }

    public mutating func addEllipse(in rect: CGRect, transform: CGAffineTransform = .identity) {
        ensureUnique()
        _cgPath.addEllipse(in: rect, transform: transform)
    }

    public mutating func addArc(
        center: CGPoint,
        radius: CGFloat,
        startAngle: Angle,
        endAngle: Angle,
        clockwise: Bool,
        transform: CGAffineTransform = .identity
    ) {
        ensureUnique()
        _cgPath.addArc(
            center: center,
            radius: radius,
            startAngle: CGFloat(startAngle.radians),
            endAngle: CGFloat(endAngle.radians),
            clockwise: clockwise,
            transform: transform
        )
    }

    public func path(in rect: CGRect) -> Path {
        _ = rect
        return self
    }

    public static func == (lhs: Path, rhs: Path) -> Bool {
        lhs.cgPath == rhs.cgPath
    }
}

extension Path: Shape {}

// MARK: - Shape Protocol

/// Shapes are plain values: unlike other views they are not tied to the main actor.
nonisolated public protocol Shape: Sendable, Animatable, View {
    func path(in rect: CGRect) -> Path
}

public extension Shape {
    var body: Never { fatalError("Shape is a primitive view") }

    func fill<S: ShapeStyle>(_ content: S, style: FillStyle = FillStyle()) -> _StyledShapeView<Self> {
        _StyledShapeView(
            shape: self,
            fillColor: _resolveShapeStyleColor(content, fallback: .label),
            fillStyle: style,
            strokeColor: nil,
            strokeStyle: nil,
            material: content as? Material,
            anyGradient: content as? AnyGradient,
            linearGradient: content as? LinearGradient
        )
    }

    func stroke<S: ShapeStyle>(_ content: S, lineWidth: CGFloat = 1) -> _StyledShapeView<Self> {
        _StyledShapeView(
            shape: self,
            fillColor: nil,
            fillStyle: FillStyle(),
            strokeColor: _resolveShapeStyleColor(content, fallback: .label),
            strokeStyle: StrokeStyle(lineWidth: lineWidth)
        )
    }

    func stroke<S: ShapeStyle>(_ content: S, style: StrokeStyle) -> _StyledShapeView<Self> {
        _StyledShapeView(
            shape: self,
            fillColor: nil,
            fillStyle: FillStyle(),
            strokeColor: _resolveShapeStyleColor(content, fallback: .label),
            strokeStyle: style
        )
    }

    func stroke(style: StrokeStyle) -> _StrokedShape<Self> {
        _StrokedShape(shape: self, style: style)
    }

    func stroke(lineWidth: CGFloat = 1) -> _StrokedShape<Self> {
        _StrokedShape(shape: self, style: StrokeStyle(lineWidth: lineWidth))
    }

    func scale(_ scale: CGFloat, anchor: UnitPoint = .center, _op: _OpenPeachInitTag = .init()) -> ScaledShape<Self> {
        _ = _op
        return ScaledShape(shape: self, scale: CGSize(width: scale, height: scale), anchor: anchor)
    }

    func scale(x: CGFloat = 1, y: CGFloat = 1, anchor: UnitPoint = .center, _op: _OpenPeachInitTag = .init()) -> ScaledShape<Self> {
        _ = _op
        return ScaledShape(shape: self, scale: CGSize(width: x, height: y), anchor: anchor)
    }
}

public struct _StrokedShape<Content: Shape>: Shape {
    public typealias Body = Never
    public var shape: Content
    public var style: StrokeStyle

    public init(shape: Content, style: StrokeStyle) {
        self.shape = shape
        self.style = style
    }

    /// The path being stroked. The renderer strokes it; it does not fill it.
    public func path(in rect: CGRect) -> Path {
        shape.path(in: rect)
    }

    public func fill<S: ShapeStyle>(_ content: S, style _: FillStyle = FillStyle()) -> _StyledShapeView<Content> {
        shape.stroke(content, style: style)
    }
}

extension _StrokedShape: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        _renderShape(
            shape,
            fillColor: nil,
            fillStyle: FillStyle(),
            strokeColor: context.foregroundColor,
            strokeStyle: style,
            context: context
        )
    }
}

public struct ScaledShape<Content: Shape>: Shape {
    public typealias Body = Never
    public var shape: Content
    public var scale: CGSize
    public var anchor: UnitPoint

    public init(shape: Content, scale: CGSize, anchor: UnitPoint = .center) {
        self.shape = shape
        self.scale = scale
        self.anchor = anchor
    }

    public func path(in rect: CGRect) -> Path {
        let scaledRect = CGRect(
            x: rect.minX + rect.width * anchor.x * (1 - scale.width),
            y: rect.minY + rect.height * anchor.y * (1 - scale.height),
            width: rect.width * scale.width,
            height: rect.height * scale.height
        )
        return shape.path(in: scaledRect)
    }
}

extension ScaledShape: InsettableShape where Content: InsettableShape {
    public func inset(by amount: CGFloat) -> ScaledShape<Content.InsetShape> {
        ScaledShape<Content.InsetShape>(shape: shape.inset(by: amount), scale: scale, anchor: anchor)
    }
}

public struct _StyledShapeView<S: Shape>: View {
    public typealias Body = Never
    public let shape: S
    public let fillColor: UIColor?
    public let fillStyle: FillStyle
    public let strokeColor: UIColor?
    public let strokeStyle: StrokeStyle?
    public let material: Material?
    public let anyGradient: AnyGradient?
    public let linearGradient: LinearGradient?

    public init(
        shape: S,
        fillColor: UIColor?,
        fillStyle: FillStyle,
        strokeColor: UIColor?,
        strokeStyle: StrokeStyle?,
        material: Material? = nil,
        anyGradient: AnyGradient? = nil,
        linearGradient: LinearGradient? = nil
    ) {
        self.shape = shape
        self.fillColor = fillColor
        self.fillStyle = fillStyle
        self.strokeColor = strokeColor
        self.strokeStyle = strokeStyle
        self.material = material
        self.anyGradient = anyGradient
        self.linearGradient = linearGradient
    }

    public var body: Never { fatalError() }
}

public enum RoundedCornerStyle: Equatable, Hashable, Sendable {
    case circular
    case continuous
}

public protocol InsettableShape: Shape {
    associatedtype InsetShape: InsettableShape
    func inset(by amount: CGFloat) -> Self.InsetShape
}

public extension InsettableShape {
    func strokeBorder<S: ShapeStyle>(
        _ content: S,
        style: StrokeStyle,
        antialiased: Bool = true
    ) -> _StyledShapeView<Self> {
        _ = antialiased
        return stroke(content, style: style)
    }

    func strokeBorder<S: ShapeStyle>(
        _ content: S,
        lineWidth: CGFloat = 1,
        antialiased: Bool = true
    ) -> _StyledShapeView<Self> {
        _ = antialiased
        return stroke(content, lineWidth: lineWidth)
    }

    func strokeBorder(
        style: StrokeStyle,
        antialiased: Bool = true
    ) -> _StyledShapeView<Self> {
        strokeBorder(Color.primary, style: style, antialiased: antialiased)
    }

    func strokeBorder(
        lineWidth: CGFloat = 1,
        antialiased: Bool = true
    ) -> _StyledShapeView<Self> {
        strokeBorder(Color.primary, lineWidth: lineWidth, antialiased: antialiased)
    }
}

// MARK: - Concrete Shapes

public struct Rectangle: InsettableShape, Equatable, Sendable {
    public typealias Body = Never
    private var insetAmount: CGFloat = 0
    public init(_op: _OpenPeachInitTag = .init()) { _ = _op }

    public func inset(by amount: CGFloat) -> Rectangle {
        var copy = self
        copy.insetAmount += amount
        return copy
    }

    public func path(in rect: CGRect) -> Path {
        Path(rect.insetBy(dx: insetAmount, dy: insetAmount))
    }
}

public struct RoundedRectangle: InsettableShape, Equatable, Sendable {
    public typealias Body = Never
    public var cornerSize: CGSize
    public var style: RoundedCornerStyle
    private var insetAmount: CGFloat = 0

    public init(cornerRadius: CGFloat, style: RoundedCornerStyle = .circular, _op: _OpenPeachInitTag = .init()) {
        _ = _op
        self.cornerSize = CGSize(width: cornerRadius, height: cornerRadius)
        self.style = style
    }

    public init(cornerSize: CGSize, style: RoundedCornerStyle = .continuous, _op: _OpenPeachInitTag = .init()) {
        _ = _op
        self.cornerSize = cornerSize
        self.style = style
    }

    public func inset(by amount: CGFloat) -> RoundedRectangle {
        var copy = self
        copy.insetAmount += amount
        return copy
    }

    public func path(in rect: CGRect) -> Path {
        let insetRect = rect.insetBy(dx: insetAmount, dy: insetAmount)
        let clampedW = min(max(0, cornerSize.width - insetAmount), insetRect.width / 2)
        let clampedH = min(max(0, cornerSize.height - insetAmount), insetRect.height / 2)
        return Path(roundedRect: insetRect, cornerSize: CGSize(width: clampedW, height: clampedH))
    }
}

/// The radii of the four corners of a rectangle.
public struct RectangleCornerRadii: Equatable, Hashable, Sendable, Animatable {
    public var topLeading: CGFloat
    public var bottomLeading: CGFloat
    public var bottomTrailing: CGFloat
    public var topTrailing: CGFloat

    public init(
        topLeading: CGFloat = 0, bottomLeading: CGFloat = 0, bottomTrailing: CGFloat = 0, topTrailing: CGFloat = 0, _op: _OpenPeachInitTag = .init()
    ) {
        _ = _op
        self.topLeading = topLeading
        self.bottomLeading = bottomLeading
        self.bottomTrailing = bottomTrailing
        self.topTrailing = topTrailing
    }

    public var animatableData: AnimatablePair<AnimatablePair<CGFloat, CGFloat>, AnimatablePair<CGFloat, CGFloat>> {
        get {
            AnimatablePair(AnimatablePair(topLeading, bottomLeading), AnimatablePair(bottomTrailing, topTrailing))
        }
        set {
            (topLeading, bottomLeading) = (newValue.first.first, newValue.first.second)
            (bottomTrailing, topTrailing) = (newValue.second.first, newValue.second.second)
        }
    }
}

public struct UnevenRoundedRectangle: InsettableShape, Equatable, Sendable, Animatable {
    public typealias Body = Never
    public var cornerRadii: RectangleCornerRadii
    public var style: RoundedCornerStyle
    internal var insetAmount: CGFloat = 0

    nonisolated public init(
        cornerRadii: RectangleCornerRadii, style: RoundedCornerStyle = .continuous, _op: _OpenPeachInitTag = .init()
    ) {
        _ = _op
        self.cornerRadii = cornerRadii
        self.style = style
    }

    nonisolated public init(
        topLeadingRadius: CGFloat = 0,
        bottomLeadingRadius: CGFloat = 0,
        bottomTrailingRadius: CGFloat = 0,
        topTrailingRadius: CGFloat = 0,
        style: RoundedCornerStyle = .continuous,
        _op: _OpenPeachInitTag = .init()
    ) {
        self.init(
            cornerRadii: RectangleCornerRadii(
                topLeading: topLeadingRadius,
                bottomLeading: bottomLeadingRadius,
                bottomTrailing: bottomTrailingRadius,
                topTrailing: topTrailingRadius
            ),
            style: style
        )
    }

    nonisolated public var animatableData: RectangleCornerRadii.AnimatableData {
        get { cornerRadii.animatableData }
        set { cornerRadii.animatableData = newValue }
    }

    public func inset(by amount: CGFloat) -> UnevenRoundedRectangle {
        var copy = self
        copy.insetAmount += amount
        return copy
    }

    public func path(in rect: CGRect) -> Path {
        let r = rect.insetBy(dx: insetAmount, dy: insetAmount)
        guard r.width > 0, r.height > 0 else { return Path() }
        let inset = insetAmount
        func shrunk(_ radius: CGFloat) -> CGFloat { max(0, radius - inset) }
        var (tl, bl) = (shrunk(cornerRadii.topLeading), shrunk(cornerRadii.bottomLeading))
        var (br, tr) = (shrunk(cornerRadii.bottomTrailing), shrunk(cornerRadii.topTrailing))
        // Radii that would overlap along a side shrink together.
        let across = max(tl + tr, bl + br, .leastNonzeroMagnitude)
        let down = max(tl + bl, tr + br, .leastNonzeroMagnitude)
        let fit = min(1, r.width / across, r.height / down)
        (tl, bl, br, tr) = (tl * fit, bl * fit, br * fit, tr * fit)
        // Offset of a cubic's control points from the corner, in radii, for a quarter circle:
        // 1 - 4/3 (sqrt(2) - 1).
        let reach = 1 - 4.0 / 3.0 * (CGFloat(2).squareRoot() - 1)
        return Path { p in
            /// Draws the corner at `(x, y)` between the sides that lie in directions `from` and `to`.
            func corner(_ x: CGFloat, _ y: CGFloat, _ radius: CGFloat, from: CGPoint, to: CGPoint) {
                func at(_ direction: CGPoint, _ distance: CGFloat) -> CGPoint {
                    CGPoint(x: x + direction.x * distance, y: y + direction.y * distance)
                }
                p.addLine(to: at(from, radius))
                guard radius > 0 else { return }
                p.addCurve(to: at(to, radius), control1: at(from, radius * reach), control2: at(to, radius * reach))
            }
            let (left, right) = (CGPoint(x: -1, y: 0), CGPoint(x: 1, y: 0))
            let (up, below) = (CGPoint(x: 0, y: -1), CGPoint(x: 0, y: 1))
            p.move(to: CGPoint(x: r.minX + tl, y: r.minY))
            corner(r.maxX, r.minY, tr, from: left, to: below)
            corner(r.maxX, r.maxY, br, from: up, to: left)
            corner(r.minX, r.maxY, bl, from: right, to: up)
            corner(r.minX, r.minY, tl, from: below, to: right)
            p.closeSubpath()
        }
    }
}

public extension Shape where Self == UnevenRoundedRectangle {
    static func rect(cornerRadii: RectangleCornerRadii, style: RoundedCornerStyle = .continuous) -> Self {
        UnevenRoundedRectangle(cornerRadii: cornerRadii, style: style)
    }

    static func rect(
        topLeadingRadius: CGFloat = 0,
        bottomLeadingRadius: CGFloat = 0,
        bottomTrailingRadius: CGFloat = 0,
        topTrailingRadius: CGFloat = 0,
        style: RoundedCornerStyle = .continuous
    ) -> Self {
        UnevenRoundedRectangle(
            topLeadingRadius: topLeadingRadius,
            bottomLeadingRadius: bottomLeadingRadius,
            bottomTrailingRadius: bottomTrailingRadius,
            topTrailingRadius: topTrailingRadius,
            style: style
        )
    }
}

public struct Capsule: InsettableShape, Equatable, Sendable {
    public typealias Body = Never
    public var style: RoundedCornerStyle
    private var insetAmount: CGFloat = 0

    public init(style: RoundedCornerStyle = .circular, _op: _OpenPeachInitTag = .init()) {
        _ = _op
        self.style = style
    }

    public func inset(by amount: CGFloat) -> Capsule {
        var copy = self
        copy.insetAmount += amount
        return copy
    }

    public func path(in rect: CGRect) -> Path {
        let insetRect = rect.insetBy(dx: insetAmount, dy: insetAmount)
        let r = min(insetRect.width, insetRect.height) / 2
        return Path(roundedRect: insetRect, cornerRadius: r)
    }
}

public struct Circle: InsettableShape, Equatable, Sendable {
    public typealias Body = Never
    private var insetAmount: CGFloat = 0
    public init(_op: _OpenPeachInitTag = .init()) { _ = _op }

    public func inset(by amount: CGFloat) -> Circle {
        var copy = self
        copy.insetAmount += amount
        return copy
    }

    public func path(in rect: CGRect) -> Path {
        let insetRect = rect.insetBy(dx: insetAmount, dy: insetAmount)
        let diameter = min(insetRect.width, insetRect.height)
        let circleRect = CGRect(
            x: insetRect.midX - diameter / 2,
            y: insetRect.midY - diameter / 2,
            width: diameter,
            height: diameter
        )
        return Path(ellipseIn: circleRect)
    }
}

public struct Ellipse: InsettableShape, Equatable, Sendable {
    public typealias Body = Never
    private var insetAmount: CGFloat = 0
    public init(_op: _OpenPeachInitTag = .init()) { _ = _op }

    public func inset(by amount: CGFloat) -> Ellipse {
        var copy = self
        copy.insetAmount += amount
        return copy
    }

    public func path(in rect: CGRect) -> Path {
        Path(ellipseIn: rect.insetBy(dx: insetAmount, dy: insetAmount))
    }
}

public struct ContainerRelativeShape: InsettableShape, Equatable, Sendable {
    public typealias Body = Never
    private var insetAmount: CGFloat = 0
    public init(_op: _OpenPeachInitTag = .init()) { _ = _op }

    public func inset(by amount: CGFloat) -> ContainerRelativeShape {
        var copy = self
        copy.insetAmount += amount
        return copy
    }

    public func path(in rect: CGRect) -> Path {
        Path(roundedRect: rect.insetBy(dx: insetAmount, dy: insetAmount), cornerRadius: 8)
    }
}

public extension Shape where Self == ContainerRelativeShape {
    static var containerRelative: ContainerRelativeShape { ContainerRelativeShape() }
}

public struct RotatedShape<Content: Shape>: Shape {
    public typealias Body = Never
    public let shape: Content
    public let angle: Angle
    public let anchor: UnitPoint

    public init(shape: Content, angle: Angle, anchor: UnitPoint = .center) {
        self.shape = shape
        self.angle = angle
        self.anchor = anchor
    }

    public func path(in rect: CGRect) -> Path {
        shape.path(in: rect)
    }
}

public extension Shape {
    func rotation(_ angle: Angle, anchor: UnitPoint = .center) -> RotatedShape<Self> {
        RotatedShape(shape: self, angle: angle, anchor: anchor)
    }
}

// MARK: - UIKit Shape Host View (backed by CAShapeLayer)

@MainActor
internal final class _OpenPeachShapeView: UIView {
    public let shapeLayer = CAShapeLayer()
    private var pathProvider: ((CGRect) -> CGPath)?

    public override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isOpaque = false
        layer.addSublayer(shapeLayer)
    }

    public func configure(
        pathProvider: @escaping (CGRect) -> CGPath,
        fillColor: UIColor?,
        fillRule: CAShapeLayerFillRule = .nonZero,
        strokeColor: UIColor?,
        strokeStyle: StrokeStyle?
    ) {
        self.pathProvider = pathProvider
        shapeLayer.fillColor = fillColor?.resolvedColor(with: traitCollection).cgColor
        shapeLayer.fillRule = fillRule
        shapeLayer.strokeColor = strokeColor?.resolvedColor(with: traitCollection).cgColor
        if let strokeStyle {
            shapeLayer.lineWidth = strokeStyle.lineWidth
            switch strokeStyle.lineCap {
            case .round: shapeLayer.lineCap = .round
            case .square: shapeLayer.lineCap = .square
            default: shapeLayer.lineCap = .butt
            }
            switch strokeStyle.lineJoin {
            case .round: shapeLayer.lineJoin = .round
            case .bevel: shapeLayer.lineJoin = .bevel
            default: shapeLayer.lineJoin = .miter
            }
            shapeLayer.miterLimit = strokeStyle.miterLimit
            shapeLayer.lineDashPhase = strokeStyle.dashPhase
            shapeLayer.lineDashPattern = strokeStyle.dash.isEmpty ? nil : strokeStyle.dash
        }
        _updatePath()
    }

    public override func layoutSubviews() {
        super.layoutSubviews()
        _updatePath()
    }

    private func _updatePath() {
        shapeLayer.frame = bounds
        if let pathProvider {
            shapeLayer.path = pathProvider(bounds)
        }
    }
}

// MARK: - Shape Static Factories (iOS 17+)

public extension Shape where Self == Rectangle {
    static var rect: Rectangle { Rectangle() }
}

public extension Shape where Self == RoundedRectangle {
    static func rect(cornerRadius: CGFloat, style: RoundedCornerStyle = .continuous) -> RoundedRectangle {
        RoundedRectangle(cornerRadius: cornerRadius, style: style)
    }

    static func rect(cornerSize: CGSize, style: RoundedCornerStyle = .continuous) -> RoundedRectangle {
        RoundedRectangle(cornerSize: cornerSize, style: style)
    }
}

public extension Shape where Self == Circle {
    static var circle: Circle { Circle() }
}

public extension Shape where Self == Capsule {
    static var capsule: Capsule { Capsule() }

    static func capsule(style: RoundedCornerStyle) -> Capsule {
        Capsule(style: style)
    }
}

public extension Shape where Self == Ellipse {
    static var ellipse: Ellipse { Ellipse() }
}
