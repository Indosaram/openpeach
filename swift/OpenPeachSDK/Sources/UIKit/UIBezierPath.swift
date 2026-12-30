import CoreGraphics
import OpenPeachFoundation

/// Raw values of UIBezierPath.h.
public struct UIRectCorner: OptionSet, Hashable, Sendable {
    public let rawValue: UInt
    public init(rawValue: UInt) { self.rawValue = rawValue }
    public static let topLeft = UIRectCorner(rawValue: 1 << 0)
    public static let topRight = UIRectCorner(rawValue: 1 << 1)
    public static let bottomLeft = UIRectCorner(rawValue: 1 << 2)
    public static let bottomRight = UIRectCorner(rawValue: 1 << 3)
    public static let allCorners = UIRectCorner(rawValue: ~0)
}

/// Line width, miter limit and flatness defaults and the corner shape were printed from Apple's
/// UIKit (Mac Catalyst, macOS 27).
open class UIBezierPath: NSObject {
    private var path = CGMutablePath()

    open var lineWidth: CGFloat = 1
    open var lineCapStyle: CGLineCap = .butt
    open var lineJoinStyle: CGLineJoin = .miter
    open var miterLimit: CGFloat = 10
    open var flatness: CGFloat = 0.6
    open var usesEvenOddFillRule = false

    public override init() { super.init() }

    public convenience init(cgPath: CGPath) {
        self.init()
        self.cgPath = cgPath
    }

    public convenience init(rect: CGRect) {
        self.init()
        path.addRect(rect)
    }

    public convenience init(ovalIn rect: CGRect) {
        self.init()
        path.addEllipse(in: rect)
    }

    public convenience init(roundedRect rect: CGRect, cornerRadius: CGFloat) {
        self.init(
            roundedRect: rect, byRoundingCorners: .allCorners,
            cornerRadii: CGSize(width: cornerRadius, height: cornerRadius))
    }

    public convenience init(roundedRect rect: CGRect, byRoundingCorners corners: UIRectCorner, cornerRadii: CGSize) {
        self.init()
        addRounded(rect, corners, min(max(cornerRadii.width, 0), min(rect.width, rect.height) / 2))
    }

    public convenience init(
        arcCenter center: CGPoint, radius: CGFloat, startAngle: CGFloat, endAngle: CGFloat, clockwise: Bool
    ) {
        self.init()
        addArc(withCenter: center, radius: radius, startAngle: startAngle, endAngle: endAngle, clockwise: clockwise)
    }

    /// How far from the corner, in radii, each point of the smoothed corner lies along the edge it
    /// leaves and into the shape.
    private enum Smooth {
        static let start: CGFloat = 1.528665
        static let first: CGFloat = 1.088493
        static let second: CGFloat = 0.868407
        static let turn = CGPoint(x: 0.631494, y: 0.0749114)
        static let bend = CGPoint(x: 0.372824, y: 0.16906)
    }

    private func addRounded(_ rect: CGRect, _ corners: UIRectCorner, _ radius: CGFloat) {
        guard radius > 0, !corners.isEmpty else { return path.addRect(rect) }
        // The smoothing reaches 1.53 radii along each edge. Where an edge is too short for that,
        // the corner is a circular arc, which is what UIKit's becomes at half the side.
        let isSmooth = Smooth.start * radius * 2 <= min(rect.width, rect.height)
        let reach = isSmooth ? Smooth.start * radius : radius
        // Clockwise from the top left: the corner, the way in and the way out.
        let all: [(UIRectCorner, CGPoint, CGVector, CGVector)] = [
            (.topRight, CGPoint(x: rect.maxX, y: rect.minY), CGVector(dx: -1, dy: 0), CGVector(dx: 0, dy: 1)),
            (.bottomRight, CGPoint(x: rect.maxX, y: rect.maxY), CGVector(dx: 0, dy: -1), CGVector(dx: -1, dy: 0)),
            (.bottomLeft, CGPoint(x: rect.minX, y: rect.maxY), CGVector(dx: 1, dy: 0), CGVector(dx: 0, dy: -1)),
            (.topLeft, CGPoint(x: rect.minX, y: rect.minY), CGVector(dx: 0, dy: 1), CGVector(dx: 1, dy: 0)),
        ]
        path.move(to: CGPoint(x: rect.minX + (corners.contains(.topLeft) ? reach : 0), y: rect.minY))
        for (which, corner, back, on) in all {
            guard corners.contains(which) else {
                path.addLine(to: corner)
                continue
            }
            func at(_ along: CGFloat, _ across: CGFloat) -> CGPoint {
                CGPoint(
                    x: corner.x + (back.dx * along + on.dx * across) * radius,
                    y: corner.y + (back.dy * along + on.dy * across) * radius)
            }
            if isSmooth {
                path.addLine(to: at(Smooth.start, 0))
                path.addCurve(
                    to: at(Smooth.turn.x, Smooth.turn.y), control1: at(Smooth.first, 0), control2: at(Smooth.second, 0))
                path.addCurve(
                    to: at(Smooth.turn.y, Smooth.turn.x), control1: at(Smooth.bend.x, Smooth.bend.y),
                    control2: at(Smooth.bend.y, Smooth.bend.x))
                path.addCurve(to: at(0, Smooth.start), control1: at(0, Smooth.second), control2: at(0, Smooth.first))
            } else {
                // The cubic closest to a quarter circle.
                let control = 1 - CGFloat(4 * (2.0.squareRoot() - 1) / 3)
                path.addLine(to: at(1, 0))
                path.addCurve(to: at(0, 1), control1: at(control, 0), control2: at(0, control))
            }
        }
        path.closeSubpath()
    }

    open var cgPath: CGPath {
        get { path.copy() ?? path }
        set { path = newValue.mutableCopy() ?? CGMutablePath() }
    }

    open var isEmpty: Bool { path.isEmpty }
    open var currentPoint: CGPoint { path.currentPoint }
    open var bounds: CGRect { path.isEmpty ? .null : path.boundingBoxOfPath }

    open func move(to point: CGPoint) { path.move(to: point) }
    open func addLine(to point: CGPoint) { path.addLine(to: point) }
    open func addCurve(to endPoint: CGPoint, controlPoint1: CGPoint, controlPoint2: CGPoint) {
        path.addCurve(to: endPoint, control1: controlPoint1, control2: controlPoint2)
    }
    open func addQuadCurve(to endPoint: CGPoint, controlPoint: CGPoint) {
        path.addQuadCurve(to: endPoint, control: controlPoint)
    }

    /// UIKit names the direction as seen with y pointing down, CGPath with y pointing up.
    open func addArc(withCenter center: CGPoint, radius: CGFloat, startAngle: CGFloat, endAngle: CGFloat, clockwise: Bool) {
        path.addArc(center: center, radius: radius, startAngle: startAngle, endAngle: endAngle, clockwise: !clockwise)
    }

    open func close() { path.closeSubpath() }
    open func removeAllPoints() { path = CGMutablePath() }
    open func append(_ bezierPath: UIBezierPath) { path.addPath(bezierPath.path) }

    open func apply(_ transform: CGAffineTransform) {
        let moved = CGMutablePath()
        moved.addPath(path, transform: transform)
        path = moved
    }

    open func contains(_ point: CGPoint) -> Bool { path.contains(point, using: usesEvenOddFillRule ? .evenOdd : .winding) }

    /// Draws with the current context's colors.
    @MainActor
    open func fill() {
        guard let context = UIGraphicsGetCurrentContext() else { return }
        context.addPath(path)
        context.fillPath(using: usesEvenOddFillRule ? .evenOdd : .winding)
    }

    @MainActor
    open func stroke() {
        guard let context = UIGraphicsGetCurrentContext() else { return }
        context.setLineWidth(lineWidth)
        context.setLineCap(lineCapStyle)
        context.setLineJoin(lineJoinStyle)
        context.addPath(path)
        context.strokePath()
    }
}
