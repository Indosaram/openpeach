import CoreGraphics
import Foundation
import QuartzCore
import UIKit

// MARK: - Path

public struct Path: Shape, Equatable {
    public typealias Body = Never
    private var _cgPath: CGMutablePath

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

// MARK: - Shape Protocol

public protocol Shape: View {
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
            strokeStyle: nil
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
}

public struct _StyledShapeView<S: Shape>: View {
    public typealias Body = Never
    public let shape: S
    public let fillColor: UIColor?
    public let fillStyle: FillStyle
    public let strokeColor: UIColor?
    public let strokeStyle: StrokeStyle?
    public var body: Never { fatalError() }
}

// MARK: - Concrete Shapes

public struct Rectangle: Shape, Equatable, Sendable {
    public typealias Body = Never
    public init(_op: _OpenPeachInitTag = .init()) { _ = _op }

    public func path(in rect: CGRect) -> Path {
        Path(rect)
    }
}

public struct RoundedRectangle: Shape, Equatable, Sendable {
    public typealias Body = Never
    public var cornerSize: CGSize

    public init(cornerRadius: CGFloat, _op: _OpenPeachInitTag = .init()) {
        _ = _op
        self.cornerSize = CGSize(width: cornerRadius, height: cornerRadius)
    }

    public init(cornerSize: CGSize, _op: _OpenPeachInitTag = .init()) {
        _ = _op
        self.cornerSize = cornerSize
    }

    public func path(in rect: CGRect) -> Path {
        let clampedW = min(cornerSize.width, rect.width / 2)
        let clampedH = min(cornerSize.height, rect.height / 2)
        return Path(roundedRect: rect, cornerSize: CGSize(width: clampedW, height: clampedH))
    }
}

public struct Capsule: Shape, Equatable, Sendable {
    public typealias Body = Never
    public init(_op: _OpenPeachInitTag = .init()) { _ = _op }

    public func path(in rect: CGRect) -> Path {
        let r = min(rect.width, rect.height) / 2
        return Path(roundedRect: rect, cornerRadius: r)
    }
}

public struct Circle: Shape, Equatable, Sendable {
    public typealias Body = Never
    public init(_op: _OpenPeachInitTag = .init()) { _ = _op }

    public func path(in rect: CGRect) -> Path {
        let diameter = min(rect.width, rect.height)
        let circleRect = CGRect(
            x: rect.midX - diameter / 2,
            y: rect.midY - diameter / 2,
            width: diameter,
            height: diameter
        )
        return Path(ellipseIn: circleRect)
    }
}

public struct Ellipse: Shape, Equatable, Sendable {
    public typealias Body = Never
    public init(_op: _OpenPeachInitTag = .init()) { _ = _op }

    public func path(in rect: CGRect) -> Path {
        Path(ellipseIn: rect)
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
