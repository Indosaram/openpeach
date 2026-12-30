import Foundation

/// An image resolved by the engine (op_image_info). Pixels stay on the engine side; the SDK only
/// carries the image id and its pixel size.
public final class CGImage: Equatable, Sendable {
    public let width: Int
    public let height: Int
    public let openPeachImageId: UInt32
    /// The file the image was read from, when it came as data rather than by name.
    public let _encoded: [UInt8]?

    public init(openPeachImageId: UInt32, width: Int, height: Int, _encoded: [UInt8]? = nil) {
        self.openPeachImageId = openPeachImageId
        self._encoded = _encoded
        self.width = width
        self.height = height
    }

    public static func == (lhs: CGImage, rhs: CGImage) -> Bool {
        lhs.openPeachImageId == rhs.openPeachImageId && lhs.width == rhs.width && lhs.height == rhs.height
            && lhs._encoded == rhs._encoded
    }
}

/// One filled and/or stroked path: the `shape` encoding of op_commit.h. CAShapeLayer content is one
/// shape; a recorded CGContext (CALayer.draw(in:)) yields a list of them (OP_CONTENT_VECTOR).
public struct OPShape: Equatable {
    public var path: CGPath
    public var fillColor: CGColor?
    public var strokeColor: CGColor?
    public var lineWidth: CGFloat
    public var fillRule: CGPathFillRule
    public var lineCap: CGLineCap
    public var lineJoin: CGLineJoin
    public var miterLimit: CGFloat
    public var strokeStart: CGFloat
    public var strokeEnd: CGFloat
    public var lineDashPhase: CGFloat
    public var lineDashPattern: [CGFloat]

    public init(
        path: CGPath, fillColor: CGColor?, strokeColor: CGColor?, lineWidth: CGFloat, fillRule: CGPathFillRule,
        lineCap: CGLineCap, lineJoin: CGLineJoin, miterLimit: CGFloat, strokeStart: CGFloat, strokeEnd: CGFloat,
        lineDashPhase: CGFloat, lineDashPattern: [CGFloat]
    ) {
        self.path = path
        self.fillColor = fillColor
        self.strokeColor = strokeColor
        self.lineWidth = lineWidth
        self.fillRule = fillRule
        self.lineCap = lineCap
        self.lineJoin = lineJoin
        self.miterLimit = miterLimit
        self.strokeStart = strokeStart
        self.strokeEnd = strokeEnd
        self.lineDashPhase = lineDashPhase
        self.lineDashPattern = lineDashPattern
    }
}

public enum CGPathDrawingMode: Int32 {
    case fill = 0
    case eoFill = 1
    case stroke = 2
    case fillStroke = 3
    case eoFillStroke = 4
}

/// A recording graphics context: path construction, graphics state and fill/stroke calls become
/// `OPShape`s in the context's user space at the time of drawing. Defaults follow the Core Graphics
/// reference: black fill and stroke, line width 1, butt cap, miter join, miter limit 10, no dash.
public final class CGContext {
    struct GState {
        var ctm = CGAffineTransform.identity
        var fillColor: CGColor = .black
        var strokeColor: CGColor = .black
        var lineWidth: CGFloat = 1
        var lineCap: CGLineCap = .butt
        var lineJoin: CGLineJoin = .miter
        var miterLimit: CGFloat = 10
        var dashPhase: CGFloat = 0
        var dashes: [CGFloat] = []
        var alpha: CGFloat = 1
    }

    private var state = GState()
    private var stack: [GState] = []
    private var path = CGMutablePath()
    public private(set) var recordedShapes: [OPShape] = []

    /// Images drawn so far. A recording holds shapes only, so whoever made the context decides what
    /// becomes of them.
    public private(set) var _drawnImages: [(image: AnyObject, rect: CGRect)] = []
    public func _drawImage(_ image: AnyObject, in rect: CGRect) { _drawnImages.append((image, rect.applying(state.ctm))) }

    /// Draws recorded shapes again under this context's transform.
    public func _replay(_ shapes: [OPShape], in transform: CGAffineTransform) {
        let all = transform.concatenating(state.ctm)
        let scale = CGFloat(abs(Double(all.a * all.d - all.b * all.c)).squareRoot())
        for var shape in shapes {
            let path = CGMutablePath()
            path.addPath(shape.path, transform: all)
            shape.path = path
            shape.lineWidth *= scale
            shape.lineDashPhase *= scale
            shape.lineDashPattern = shape.lineDashPattern.map { $0 * scale }
            recordedShapes.append(shape)
        }
    }

    public init(openPeachRecordingWithBounds bounds: CGRect) {
        self.boundingBoxOfClipPath = bounds
    }

    public let boundingBoxOfClipPath: CGRect

    public var ctm: CGAffineTransform { state.ctm }
    public var isPathEmpty: Bool { path.isEmpty }
    public var currentPointOfPath: CGPoint { path.currentPoint.applying(state.ctm.inverted()) }
    public var boundingBoxOfPath: CGRect { path.boundingBoxOfPath.applying(state.ctm.inverted()) }

    public func saveGState() { stack.append(state) }
    public func restoreGState() {
        if let saved = stack.popLast() { state = saved }
    }

    public func translateBy(x: CGFloat, y: CGFloat) { state.ctm = CGAffineTransform(translationX: x, y: y).concatenating(state.ctm) }
    public func scaleBy(x: CGFloat, y: CGFloat) { state.ctm = CGAffineTransform(scaleX: x, y: y).concatenating(state.ctm) }
    public func rotate(by angle: CGFloat) { state.ctm = CGAffineTransform(rotationAngle: angle).concatenating(state.ctm) }
    public func concatenate(_ transform: CGAffineTransform) { state.ctm = transform.concatenating(state.ctm) }

    public func setFillColor(_ color: CGColor) { state.fillColor = color }
    public func setStrokeColor(_ color: CGColor) { state.strokeColor = color }
    public func setLineWidth(_ width: CGFloat) { state.lineWidth = width }
    public func setLineCap(_ cap: CGLineCap) { state.lineCap = cap }
    public func setLineJoin(_ join: CGLineJoin) { state.lineJoin = join }
    public func setMiterLimit(_ limit: CGFloat) { state.miterLimit = limit }
    public func setLineDash(phase: CGFloat, lengths: [CGFloat]) {
        state.dashPhase = phase
        state.dashes = lengths
    }
    public func setAlpha(_ alpha: CGFloat) { state.alpha = alpha }

    public func beginPath() { path = CGMutablePath() }
    public func move(to point: CGPoint) { path.move(to: point, transform: state.ctm) }
    public func addLine(to point: CGPoint) { path.addLine(to: point, transform: state.ctm) }
    public func addLines(between points: [CGPoint]) { path.addLines(between: points, transform: state.ctm) }
    public func addQuadCurve(to end: CGPoint, control: CGPoint) { path.addQuadCurve(to: end, control: control, transform: state.ctm) }
    public func addCurve(to end: CGPoint, control1: CGPoint, control2: CGPoint) {
        path.addCurve(to: end, control1: control1, control2: control2, transform: state.ctm)
    }
    public func addRect(_ rect: CGRect) { path.addRect(rect, transform: state.ctm) }
    public func addRects(_ rects: [CGRect]) { path.addRects(rects, transform: state.ctm) }
    public func addEllipse(in rect: CGRect) { path.addEllipse(in: rect, transform: state.ctm) }
    public func addArc(center: CGPoint, radius: CGFloat, startAngle: CGFloat, endAngle: CGFloat, clockwise: Bool) {
        path.addArc(center: center, radius: radius, startAngle: startAngle, endAngle: endAngle, clockwise: clockwise, transform: state.ctm)
    }
    public func addPath(_ other: CGPath) { path.addPath(other, transform: state.ctm) }
    public func closePath() { path.closeSubpath() }

    public func drawPath(using mode: CGPathDrawingMode) {
        let fills = mode != .stroke, strokes = mode == .stroke || mode == .fillStroke || mode == .eoFillStroke
        let evenOdd = mode == .eoFill || mode == .eoFillStroke
        record(path, fill: fills, stroke: strokes, rule: evenOdd ? .evenOdd : .winding)
        beginPath()
    }

    public func fillPath(using rule: CGPathFillRule = .winding) { drawPath(using: rule == .evenOdd ? .eoFill : .fill) }
    public func strokePath() { drawPath(using: .stroke) }

    public func fill(_ rect: CGRect) { record(shapePath { $0.addRect(rect, transform: state.ctm) }, fill: true, stroke: false, rule: .winding) }
    public func fill(_ rects: [CGRect]) { for rect in rects { fill(rect) } }
    public func stroke(_ rect: CGRect) { record(shapePath { $0.addRect(rect, transform: state.ctm) }, fill: false, stroke: true, rule: .winding) }
    public func stroke(_ rect: CGRect, width: CGFloat) {
        saveGState()
        setLineWidth(width)
        stroke(rect)
        restoreGState()
    }
    public func fillEllipse(in rect: CGRect) { record(shapePath { $0.addEllipse(in: rect, transform: state.ctm) }, fill: true, stroke: false, rule: .winding) }
    public func strokeEllipse(in rect: CGRect) { record(shapePath { $0.addEllipse(in: rect, transform: state.ctm) }, fill: false, stroke: true, rule: .winding) }
    public func strokeLineSegments(between points: [CGPoint]) {
        let segments = shapePath { path in
            var index = 0
            while index + 1 < points.count {
                path.move(to: points[index], transform: state.ctm)
                path.addLine(to: points[index + 1], transform: state.ctm)
                index += 2
            }
        }
        record(segments, fill: false, stroke: true, rule: .winding)
    }

    private func shapePath(_ build: (CGMutablePath) -> Void) -> CGPath {
        let shape = CGMutablePath()
        build(shape)
        return shape
    }

    private func record(_ shapePath: CGPath, fill: Bool, stroke: Bool, rule: CGPathFillRule) {
        guard !shapePath.isEmpty else { return }
        let t = state.ctm
        let userToDevice = CGFloat((abs(Double(t.a * t.d - t.b * t.c))).squareRoot())
        recordedShapes.append(OPShape(
            path: CGPath(elements: shapePath.elements),
            fillColor: fill ? applyingAlpha(state.fillColor) : nil,
            strokeColor: stroke ? applyingAlpha(state.strokeColor) : nil,
            lineWidth: state.lineWidth * userToDevice,
            fillRule: rule, lineCap: state.lineCap, lineJoin: state.lineJoin, miterLimit: state.miterLimit,
            strokeStart: 0, strokeEnd: 1,
            lineDashPhase: state.dashPhase * userToDevice, lineDashPattern: state.dashes.map { $0 * userToDevice }))
    }

    private func applyingAlpha(_ color: CGColor) -> CGColor {
        state.alpha == 1 ? color : (color.copy(alpha: color.alpha * state.alpha) ?? color)
    }
}
