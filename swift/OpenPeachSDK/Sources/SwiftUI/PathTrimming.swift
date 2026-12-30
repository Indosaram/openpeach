import CoreGraphics

/// The part of a shape's outline between two fractions of its length.
public struct _TrimmedShape<Content: Shape>: Shape, Animatable {
    public typealias Body = Never
    public var shape: Content
    public var startFraction: CGFloat
    public var endFraction: CGFloat

    nonisolated public init(shape: Content, startFraction: CGFloat = 0, endFraction: CGFloat = 1) {
        self.shape = shape
        self.startFraction = startFraction
        self.endFraction = endFraction
    }

    public func path(in rect: CGRect) -> Path {
        shape.path(in: rect).trimmedPath(from: startFraction, to: endFraction)
    }

    nonisolated public var animatableData: AnimatablePair<CGFloat, CGFloat> {
        get { AnimatablePair(startFraction, endFraction) }
        set { (startFraction, endFraction) = (newValue.first, newValue.second) }
    }
}

public extension Shape {
    nonisolated func trim(from startFraction: CGFloat = 0, to endFraction: CGFloat = 1) -> _TrimmedShape<Self> {
        _TrimmedShape(shape: self, startFraction: startFraction, endFraction: endFraction)
    }
}

/// One drawn piece of a path as a Bezier curve of degree 1, 2 or 3, stored inline without heap allocations.
private struct PathSegment {
    /// Chords used to approximate a curve's length: below 0.1% error for a quarter circle.
    private static let chordCount = 32

    enum Curve {
        case line(CGPoint, CGPoint)
        case quad(CGPoint, CGPoint, CGPoint)
        case cubic(CGPoint, CGPoint, CGPoint, CGPoint)

        @inline(__always)
        private static func lerp(_ a: CGPoint, _ b: CGPoint, _ t: CGFloat) -> CGPoint {
            CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
        }

        @inline(__always)
        var startPoint: CGPoint {
            switch self {
            case .line(let p0, _), .quad(let p0, _, _), .cubic(let p0, _, _, _):
                return p0
            }
        }

        /// Closed-form Bernstein evaluation at parameter `t` with zero heap allocations.
        @inline(__always)
        func point(at t: CGFloat) -> CGPoint {
            switch self {
            case .line(let p0, let p1):
                return CGPoint(x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t)
            case .quad(let p0, let p1, let p2):
                let u = 1 - t
                let uu = u * u
                let twoUT = 2 * u * t
                let tt = t * t
                return CGPoint(
                    x: uu * p0.x + twoUT * p1.x + tt * p2.x,
                    y: uu * p0.y + twoUT * p1.y + tt * p2.y
                )
            case .cubic(let p0, let p1, let p2, let p3):
                let u = 1 - t
                let uu = u * u
                let tt = t * t
                let w0 = uu * u
                let w1 = 3 * uu * t
                let w2 = 3 * u * tt
                let w3 = tt * t
                return CGPoint(
                    x: w0 * p0.x + w1 * p1.x + w2 * p2.x + w3 * p3.x,
                    y: w0 * p0.y + w1 * p1.y + w2 * p2.y + w3 * p3.y
                )
            }
        }

        /// Inline de Casteljau subdivision: the control points of the parts before and after `t`.
        @inline(__always)
        func split(at t: CGFloat) -> (head: Curve, tail: Curve) {
            switch self {
            case .line(let p0, let p1):
                let m = Self.lerp(p0, p1, t)
                return (.line(p0, m), .line(m, p1))
            case .quad(let p0, let p1, let p2):
                let q0 = Self.lerp(p0, p1, t)
                let q1 = Self.lerp(p1, p2, t)
                let r0 = Self.lerp(q0, q1, t)
                return (.quad(p0, q0, r0), .quad(r0, q1, p2))
            case .cubic(let p0, let p1, let p2, let p3):
                let q0 = Self.lerp(p0, p1, t)
                let q1 = Self.lerp(p1, p2, t)
                let q2 = Self.lerp(p2, p3, t)
                let r0 = Self.lerp(q0, q1, t)
                let r1 = Self.lerp(q1, q2, t)
                let s0 = Self.lerp(r0, r1, t)
                return (.cubic(p0, q0, r0, s0), .cubic(s0, r1, q2, p3))
            }
        }

        @inline(__always)
        func append(to path: inout Path, needsMove: Bool) {
            switch self {
            case .line(let p0, let p1):
                if needsMove { path.move(to: p0) }
                path.addLine(to: p1)
            case .quad(let p0, let p1, let p2):
                if needsMove { path.move(to: p0) }
                path.addQuadCurve(to: p2, control: p1)
            case .cubic(let p0, let p1, let p2, let p3):
                if needsMove { path.move(to: p0) }
                path.addCurve(to: p3, control1: p1, control2: p2)
            }
        }
    }

    let curve: Curve
    let startsSubpath: Bool

    /// Scalar arc length approximation with zero heap allocations.
    @inline(__always)
    func totalLength() -> CGFloat {
        switch curve {
        case .line(let p0, let p1):
            return hypot(p1.x - p0.x, p1.y - p0.y)
        case .quad, .cubic:
            let invSteps = 1.0 / CGFloat(Self.chordCount)
            var total: CGFloat = 0
            var previous = curve.startPoint
            for step in 1...Self.chordCount {
                let point = curve.point(at: CGFloat(step) * invSteps)
                total += hypot(point.x - previous.x, point.y - previous.y)
                previous = point
            }
            return total
        }
    }

    /// Cumulative length at each of the evenly spaced parameters (only materialized for boundary segments).
    func lengths() -> [CGFloat] {
        switch curve {
        case .line(let p0, let p1):
            return [0, hypot(p1.x - p0.x, p1.y - p0.y)]
        case .quad, .cubic:
            let steps = Self.chordCount
            let invSteps = 1.0 / CGFloat(steps)
            var total: CGFloat = 0
            var previous = curve.startPoint
            var result: [CGFloat] = []
            result.reserveCapacity(steps + 1)
            result.append(0)
            for step in 1...steps {
                let point = curve.point(at: CGFloat(step) * invSteps)
                total += hypot(point.x - previous.x, point.y - previous.y)
                previous = point
                result.append(total)
            }
            return result
        }
    }

    static func parameter(at length: CGFloat, in lengths: [CGFloat]) -> CGFloat {
        guard length > 0 else { return 0 }
        guard let upper = lengths.firstIndex(where: { $0 >= length }) else { return 1 }
        let span = lengths[upper] - lengths[upper - 1]
        return (CGFloat(upper - 1) + (length - lengths[upper - 1]) / span) / CGFloat(lengths.count - 1)
    }

    func part(from start: CGFloat, to end: CGFloat) -> Curve {
        var piece = curve
        if end < 1 { piece = piece.split(at: end).head }
        if start > 0 { piece = piece.split(at: start / end).tail }
        return piece
    }
}

public extension Path {
    /// A copy of the path that keeps only the outline between two fractions of its length.
    func trimmedPath(from: CGFloat, to: CGFloat) -> Path {
        let (from, to) = (min(max(from, 0), 1), min(max(to, 0), 1))
        if from <= 0, to >= 1 { return self }
        guard from < to else { return Path() }

        let elements = cgPath.elements
        var segments: [PathSegment] = []
        segments.reserveCapacity(elements.count)
        var start = CGPoint.zero, current = CGPoint.zero
        var opensSubpath = true
        for element in elements {
            switch element.type {
            case .moveToPoint:
                start = element.points[0]
                current = start
                opensSubpath = true
            case .addLineToPoint:
                let end = element.points[0]
                segments.append(PathSegment(curve: .line(current, end), startsSubpath: opensSubpath))
                opensSubpath = false
                current = end
            case .addQuadCurveToPoint:
                let control = element.points[0]
                let end = element.points[1]
                segments.append(PathSegment(curve: .quad(current, control, end), startsSubpath: opensSubpath))
                opensSubpath = false
                current = end
            case .addCurveToPoint:
                let control1 = element.points[0]
                let control2 = element.points[1]
                let end = element.points[2]
                segments.append(PathSegment(curve: .cubic(current, control1, control2, end), startsSubpath: opensSubpath))
                opensSubpath = false
                current = end
            case .closeSubpath:
                if current != start {
                    segments.append(PathSegment(curve: .line(current, start), startsSubpath: opensSubpath))
                    current = start
                }
                opensSubpath = true
            }
        }

        // Pass 1: compute scalar total length per segment with zero per-segment heap allocations.
        var segmentLengths: [CGFloat] = []
        segmentLengths.reserveCapacity(segments.count)
        var total: CGFloat = 0
        for segment in segments {
            let length = segment.totalLength()
            segmentLengths.append(length)
            total += length
        }
        guard total > 0 else { return Path() }

        // Pass 2: append full interior segments directly; only materialize chord tables for <=2 boundary segments.
        let (lower, upper) = (total * from, total * to)
        var trimmed = Path()
        var travelled: CGFloat = 0
        var isDrawing = false
        for index in segments.indices {
            let length = segmentLengths[index]
            let segmentStart = travelled
            let segmentEnd = travelled + length
            travelled = segmentEnd
            guard length > 0, segmentEnd > lower, segmentStart < upper else { continue }

            let segment = segments[index]
            let piece: PathSegment.Curve
            if segmentStart >= lower && segmentEnd <= upper {
                piece = segment.curve
            } else {
                let startT: CGFloat
                let endT: CGFloat
                switch segment.curve {
                case .line:
                    startT = lower > segmentStart ? (lower - segmentStart) / length : 0
                    endT = upper < segmentEnd ? (upper - segmentStart) / length : 1
                case .quad, .cubic:
                    let own = segment.lengths()
                    startT = lower > segmentStart ? PathSegment.parameter(at: lower - segmentStart, in: own) : 0
                    endT = upper < segmentEnd ? PathSegment.parameter(at: upper - segmentStart, in: own) : 1
                }
                piece = segment.part(from: startT, to: endT)
            }
            piece.append(to: &trimmed, needsMove: !isDrawing || segment.startsSubpath)
            isDrawing = true
        }
        return trimmed
    }

    mutating func addLines(_ lines: [CGPoint]) {
        guard let first = lines.first else { return }
        move(to: first)
        for point in lines.dropFirst() { addLine(to: point) }
    }
}
