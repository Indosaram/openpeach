import Foundation

public enum CGPathElementType: Int32, Sendable {
    case moveToPoint = 0
    case addLineToPoint = 1
    case addQuadCurveToPoint = 2
    case addCurveToPoint = 3
    case closeSubpath = 4

    public var pointCount: Int {
        switch self {
        case .moveToPoint, .addLineToPoint: return 1
        case .addQuadCurveToPoint: return 2
        case .addCurveToPoint: return 3
        case .closeSubpath: return 0
        }
    }
}

public struct CGPathElement {
    public var type: CGPathElementType
    public var points: UnsafeMutablePointer<CGPoint>
    public init(type: CGPathElementType, points: UnsafeMutablePointer<CGPoint>) {
        self.type = type
        self.points = points
    }
}

public enum CGPathFillRule: Int, Sendable {
    case winding = 0
    case evenOdd = 1
}

public enum CGLineCap: Int32, Sendable {
    case butt = 0
    case round = 1
    case square = 2
}

public enum CGLineJoin: Int32, Sendable {
    case miter = 0
    case round = 1
    case bevel = 2
}

/// An immutable path. Elements keep CGPathElementType order and point counts, which is exactly the
/// `path` encoding of op_commit.h (verb = CGPathElementType raw value).
open class CGPath: Equatable {
    public struct Element: Equatable {
        public var type: CGPathElementType
        public var points: [CGPoint]
        public init(type: CGPathElementType, points: [CGPoint]) {
            self.type = type
            self.points = points
        }
    }

    public internal(set) var elements: [Element]

    init(elements: [Element]) { self.elements = elements }

    public convenience init(rect: CGRect, transform: UnsafePointer<CGAffineTransform>?) {
        let path = CGMutablePath()
        path.addRect(rect, transform: transform?.pointee ?? .identity)
        self.init(elements: path.elements)
    }

    public convenience init(ellipseIn rect: CGRect, transform: UnsafePointer<CGAffineTransform>?) {
        let path = CGMutablePath()
        path.addEllipse(in: rect, transform: transform?.pointee ?? .identity)
        self.init(elements: path.elements)
    }

    public convenience init(roundedRect rect: CGRect, cornerWidth: CGFloat, cornerHeight: CGFloat, transform: UnsafePointer<CGAffineTransform>?) {
        let path = CGMutablePath()
        path.addRoundedRect(in: rect, cornerWidth: cornerWidth, cornerHeight: cornerHeight, transform: transform?.pointee ?? .identity)
        self.init(elements: path.elements)
    }

    public var isEmpty: Bool { elements.isEmpty }

    public var currentPoint: CGPoint {
        var start = CGPoint.zero, current = CGPoint.zero
        for element in elements {
            switch element.type {
            case .moveToPoint:
                start = element.points[0]
                current = start
            case .closeSubpath: current = start
            default: current = element.points[element.points.count - 1]
            }
        }
        return current
    }

    /// The bounding box of all points, control points included (CGPathGetBoundingBox).
    public var boundingBox: CGRect {
        boundingRect(of: elements.flatMap(\.points))
    }

    /// The tight bounding box of the drawn path, curve extrema included (CGPathGetPathBoundingBox).
    public var boundingBoxOfPath: CGRect {
        var points: [CGPoint] = []
        var current = CGPoint.zero, start = CGPoint.zero
        for element in elements {
            let p = element.points
            switch element.type {
            case .moveToPoint:
                current = p[0]
                start = current
                points.append(current)
            case .addLineToPoint:
                current = p[0]
                points.append(current)
            case .addQuadCurveToPoint:
                points.append(contentsOf: Bezier.quadExtrema(current, p[0], p[1]))
                current = p[1]
                points.append(current)
            case .addCurveToPoint:
                points.append(contentsOf: Bezier.cubicExtrema(current, p[0], p[1], p[2]))
                current = p[2]
                points.append(current)
            case .closeSubpath:
                current = start
            }
        }
        return boundingRect(of: points)
    }

    public func applyWithBlock(_ block: (UnsafePointer<CGPathElement>) -> Void) {
        for element in elements {
            var points = element.points
            points.withUnsafeMutableBufferPointer { buffer in
                let storage = buffer.baseAddress ?? UnsafeMutablePointer<CGPoint>.allocate(capacity: 0)
                var cElement = CGPathElement(type: element.type, points: storage)
                withUnsafePointer(to: &cElement) { block($0) }
                if buffer.baseAddress == nil { storage.deallocate() }
            }
        }
    }

    public func copy() -> CGPath? { CGPath(elements: elements) }
    public func mutableCopy() -> CGMutablePath? { CGMutablePath(elements: elements) }

    public func copy(using transform: UnsafePointer<CGAffineTransform>?) -> CGPath? {
        guard let t = transform?.pointee else { return copy() }
        return CGPath(elements: elements.map { Element(type: $0.type, points: $0.points.map { $0.applying(t) }) })
    }

    public static func == (lhs: CGPath, rhs: CGPath) -> Bool { lhs.elements == rhs.elements }

    /// Counts signed crossings of a ray from the point to the right; open subpaths count as closed.
    public func contains(_ point: CGPoint, using rule: CGPathFillRule = .winding, transform: CGAffineTransform = .identity) -> Bool {
        let (x, y) = (Double(point.x), Double(point.y))
        typealias Place = (x: Double, y: Double)

        func crossings(_ curve: [Place], _ depth: Int) -> Int {
            guard curve.contains(where: { $0.y > y }), curve.contains(where: { $0.y <= y }), curve.contains(where: { $0.x > x })
            else { return 0 }
            let isUp = curve[0].y <= y && curve[curve.count - 1].y > y
            let isDown = curve[0].y > y && curve[curve.count - 1].y <= y
            // With every control point on the right, only which side of the ray the ends are on matters.
            if curve.allSatisfy({ $0.x > x }) { return isUp ? 1 : isDown ? -1 : 0 }
            if curve.count == 2 {
                guard isUp || isDown else { return 0 }
                let at = curve[0].x + (y - curve[0].y) / (curve[1].y - curve[0].y) * (curve[1].x - curve[0].x)
                return at > x ? (isUp ? 1 : -1) : 0
            }
            // Halving 30 times leaves a billionth of the curve, which is a line for any use.
            if depth == 30 { return crossings([curve[0], curve[curve.count - 1]], 0) }
            var (rest, left, right) = (curve, [curve[0]], [curve[curve.count - 1]])
            while rest.count > 1 {
                rest = zip(rest, rest.dropFirst()).map { (($0.x + $1.x) / 2, ($0.y + $1.y) / 2) }
                left.append(rest[0])
                right.insert(rest[rest.count - 1], at: 0)
            }
            return crossings(left, depth + 1) + crossings(right, depth + 1)
        }

        var total = 0
        var start: Place = (0, 0)
        var current = start
        for element in elements {
            let points = element.points.map { point -> Place in
                let moved = point.applying(transform)
                return (Double(moved.x), Double(moved.y))
            }
            switch element.type {
            case .moveToPoint:
                total += crossings([current, start], 0)
                start = points[0]
                current = start
            case .closeSubpath:
                total += crossings([current, start], 0)
                current = start
            default:
                total += crossings([current] + points, 0)
                current = points[points.count - 1]
            }
        }
        total += crossings([current, start], 0)
        return rule == .evenOdd ? total % 2 != 0 : total != 0
    }

    private func boundingRect(of points: [CGPoint]) -> CGRect {
        guard let first = points.first else { return .null }
        var minX = first.x, minY = first.y, maxX = first.x, maxY = first.y
        for point in points.dropFirst() {
            minX = min(minX, point.x)
            minY = min(minY, point.y)
            maxX = max(maxX, point.x)
            maxY = max(maxY, point.y)
        }
        return CGRect(x: minX, y: minY, width: maxX - minX, height: maxY - minY)
    }
}

open class CGMutablePath: CGPath {
    public init() { super.init(elements: []) }
    override init(elements: [Element]) { super.init(elements: elements) }

    private func append(_ type: CGPathElementType, _ points: [CGPoint], _ transform: CGAffineTransform) {
        elements.append(Element(type: type, points: transform.isIdentity ? points : points.map { $0.applying(transform) }))
    }

    public func move(to point: CGPoint, transform: CGAffineTransform = .identity) {
        append(.moveToPoint, [point], transform)
    }

    public func addLine(to point: CGPoint, transform: CGAffineTransform = .identity) {
        append(.addLineToPoint, [point], transform)
    }

    public func addQuadCurve(to end: CGPoint, control: CGPoint, transform: CGAffineTransform = .identity) {
        append(.addQuadCurveToPoint, [control, end], transform)
    }

    public func addCurve(to end: CGPoint, control1: CGPoint, control2: CGPoint, transform: CGAffineTransform = .identity) {
        append(.addCurveToPoint, [control1, control2, end], transform)
    }

    public func closeSubpath() {
        elements.append(Element(type: .closeSubpath, points: []))
    }

    public func addLines(between points: [CGPoint], transform: CGAffineTransform = .identity) {
        guard let first = points.first else { return }
        move(to: first, transform: transform)
        for point in points.dropFirst() { addLine(to: point, transform: transform) }
    }

    /// A closed subpath starting at the origin corner (CGPathAddRect).
    public func addRect(_ rect: CGRect, transform: CGAffineTransform = .identity) {
        let r = rect.standardized
        addLines(between: [
            CGPoint(x: r.minX, y: r.minY), CGPoint(x: r.maxX, y: r.minY),
            CGPoint(x: r.maxX, y: r.maxY), CGPoint(x: r.minX, y: r.maxY),
        ], transform: transform)
        closeSubpath()
    }

    public func addRects(_ rects: [CGRect], transform: CGAffineTransform = .identity) {
        for rect in rects { addRect(rect, transform: transform) }
    }

    /// Four cubic quarter arcs starting at (maxX, midY), as CGPathAddEllipseInRect.
    public func addEllipse(in rect: CGRect, transform: CGAffineTransform = .identity) {
        let r = rect.standardized
        let rx = r.width / 2, ry = r.height / 2
        let center = CGPoint(x: r.midX, y: r.midY)
        let unit = CGAffineTransform(a: rx, b: 0, c: 0, d: ry, tx: center.x, ty: center.y).concatenating(transform)
        move(to: CGPoint(x: 1, y: 0), transform: unit)
        for quarter in 0..<4 {
            let start = Double(quarter) * Double.pi / 2
            appendUnitArc(from: start, to: start + Double.pi / 2, transform: unit)
        }
        closeSubpath()
    }

    public func addRoundedRect(in rect: CGRect, cornerWidth: CGFloat, cornerHeight: CGFloat, transform: CGAffineTransform = .identity) {
        let r = rect.standardized
        let cw = min(cornerWidth, r.width / 2), ch = min(cornerHeight, r.height / 2)
        if cw <= 0 || ch <= 0 {
            addRect(r, transform: transform)
            return
        }
        move(to: CGPoint(x: r.minX + cw, y: r.minY), transform: transform)
        let corners: [(CGPoint, Double)] = [
            (CGPoint(x: r.maxX - cw, y: r.minY + ch), -Double.pi / 2),
            (CGPoint(x: r.maxX - cw, y: r.maxY - ch), 0),
            (CGPoint(x: r.minX + cw, y: r.maxY - ch), Double.pi / 2),
            (CGPoint(x: r.minX + cw, y: r.minY + ch), Double.pi),
        ]
        for (center, start) in corners {
            let lineEnd = CGPoint(x: center.x + cw * CGFloat(cos(start)), y: center.y + ch * CGFloat(sin(start)))
            addLine(to: lineEnd, transform: transform)
            let unit = CGAffineTransform(a: cw, b: 0, c: 0, d: ch, tx: center.x, ty: center.y).concatenating(transform)
            appendUnitArc(from: start, to: start + Double.pi / 2, transform: unit)
        }
        closeSubpath()
    }

    /// A circular arc; angles in radians, `clockwise` in the default (y-up) Core Graphics sense, so
    /// clockwise = decreasing angle (CGPathAddArc).
    public func addArc(center: CGPoint, radius: CGFloat, startAngle: CGFloat, endAngle: CGFloat, clockwise: Bool, transform: CGAffineTransform = .identity) {
        let start = Double(startAngle)
        var end = Double(endAngle)
        let fullTurn = 2 * Double.pi
        if clockwise {
            while end > start { end -= fullTurn }
            if start - end > fullTurn { end = start - fullTurn }
        } else {
            while end < start { end += fullTurn }
            if end - start > fullTurn { end = start + fullTurn }
        }
        let unit = CGAffineTransform(a: radius, b: 0, c: 0, d: radius, tx: center.x, ty: center.y).concatenating(transform)
        let startPoint = CGPoint(x: CGFloat(cos(start)), y: CGFloat(sin(start)))
        if elements.isEmpty || elements.last?.type == .closeSubpath {
            move(to: startPoint, transform: unit)
        } else {
            addLine(to: startPoint, transform: unit)
        }
        let segments = max(1, Int((abs(end - start) / (Double.pi / 2)).rounded(.up)))
        let step = (end - start) / Double(segments)
        for index in 0..<segments {
            let from = start + step * Double(index)
            appendUnitArc(from: from, to: from + step, transform: unit)
        }
    }

    public func addArc(center: CGPoint, radius: CGFloat, startAngle: CGFloat, delta: CGFloat, transform: CGAffineTransform = .identity) {
        addArc(center: center, radius: radius, startAngle: startAngle, endAngle: startAngle + delta, clockwise: delta < 0, transform: transform)
    }

    public func addPath(_ path: CGPath, transform: CGAffineTransform = .identity) {
        for element in path.elements { append(element.type, element.points, transform) }
    }

    /// One cubic segment of the unit circle for a sweep of at most 90 degrees. The control distance
    /// k = 4/3 * tan(sweep / 4) makes the cubic match the arc at both ends and its midpoint.
    private func appendUnitArc(from start: Double, to end: Double, transform: CGAffineTransform) {
        let k = 4.0 / 3.0 * tan((end - start) / 4)
        let c1 = CGPoint(x: CGFloat(cos(start) - k * sin(start)), y: CGFloat(sin(start) + k * cos(start)))
        let c2 = CGPoint(x: CGFloat(cos(end) + k * sin(end)), y: CGFloat(sin(end) - k * cos(end)))
        addCurve(to: CGPoint(x: CGFloat(cos(end)), y: CGFloat(sin(end))), control1: c1, control2: c2, transform: transform)
    }
}

enum Bezier {
    static func quadExtrema(_ p0: CGPoint, _ p1: CGPoint, _ p2: CGPoint) -> [CGPoint] {
        func roots(_ a: Double, _ b: Double, _ c: Double) -> [Double] {
            let denominator = a - 2 * b + c
            return denominator == 0 ? [] : [(a - b) / denominator]
        }
        let ts = roots(Double(p0.x), Double(p1.x), Double(p2.x)) + roots(Double(p0.y), Double(p1.y), Double(p2.y))
        return ts.filter { $0 > 0 && $0 < 1 }.map { t in
            let u = 1 - t
            func axis(_ a: CGFloat, _ b: CGFloat, _ c: CGFloat) -> CGFloat {
                CGFloat(u * u * Double(a) + 2 * u * t * Double(b) + t * t * Double(c))
            }
            return CGPoint(x: axis(p0.x, p1.x, p2.x), y: axis(p0.y, p1.y, p2.y))
        }
    }

    static func cubicExtrema(_ p0: CGPoint, _ p1: CGPoint, _ p2: CGPoint, _ p3: CGPoint) -> [CGPoint] {
        func roots(_ a: Double, _ b: Double, _ c: Double, _ d: Double) -> [Double] {
            let qa = -a + 3 * b - 3 * c + d, qb = 2 * (a - 2 * b + c), qc = b - a
            if qa == 0 { return qb == 0 ? [] : [-qc / qb] }
            let discriminant = qb * qb - 4 * qa * qc
            if discriminant < 0 { return [] }
            let root = discriminant.squareRoot()
            return [(-qb + root) / (2 * qa), (-qb - root) / (2 * qa)]
        }
        let ts = roots(Double(p0.x), Double(p1.x), Double(p2.x), Double(p3.x))
            + roots(Double(p0.y), Double(p1.y), Double(p2.y), Double(p3.y))
        return ts.filter { $0 > 0 && $0 < 1 }.map { t in
            let u = 1 - t
            func axis(_ a: CGFloat, _ b: CGFloat, _ c: CGFloat, _ d: CGFloat) -> CGFloat {
                CGFloat(u * u * u * Double(a) + 3 * u * u * t * Double(b) + 3 * u * t * t * Double(c) + t * t * t * Double(d))
            }
            return CGPoint(x: axis(p0.x, p1.x, p2.x, p3.x), y: axis(p0.y, p1.y, p2.y, p3.y))
        }
    }
}
