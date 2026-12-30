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

/// One drawn piece of a path as a Bezier curve of degree 1, 2 or 3, given by its control points.
private struct PathSegment {
    /// Chords used to approximate a curve's length: below 0.1% error for a quarter circle.
    private static let chordCount = 32

    let controls: [CGPoint]
    let startsSubpath: Bool

    /// De Casteljau subdivision: the control points of the parts before and after `t`.
    private static func split(_ controls: [CGPoint], at t: CGFloat) -> (head: [CGPoint], tail: [CGPoint]) {
        var level = controls
        var head = [level[0]], tail = [level[level.count - 1]]
        while level.count > 1 {
            level = zip(level, level.dropFirst()).map { a, b in
                CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
            }
            head.append(level[0])
            tail.insert(level[level.count - 1], at: 0)
        }
        return (head, tail)
    }

    /// Cumulative length at each of the evenly spaced parameters.
    func lengths() -> [CGFloat] {
        let steps = controls.count == 2 ? 1 : Self.chordCount
        var total: CGFloat = 0
        var previous = controls[0]
        var result: [CGFloat] = [0]
        for step in 1...steps {
            let point = Self.split(controls, at: CGFloat(step) / CGFloat(steps)).tail[0]
            total += hypot(point.x - previous.x, point.y - previous.y)
            previous = point
            result.append(total)
        }
        return result
    }

    static func parameter(at length: CGFloat, in lengths: [CGFloat]) -> CGFloat {
        guard length > 0 else { return 0 }
        guard let upper = lengths.firstIndex(where: { $0 >= length }) else { return 1 }
        let span = lengths[upper] - lengths[upper - 1]
        return (CGFloat(upper - 1) + (length - lengths[upper - 1]) / span) / CGFloat(lengths.count - 1)
    }

    func part(from start: CGFloat, to end: CGFloat) -> [CGPoint] {
        var piece = controls
        if end < 1 { piece = Self.split(piece, at: end).head }
        if start > 0 { piece = Self.split(piece, at: start / end).tail }
        return piece
    }
}

public extension Path {
    /// A copy of the path that keeps only the outline between two fractions of its length.
    func trimmedPath(from: CGFloat, to: CGFloat) -> Path {
        let (from, to) = (min(max(from, 0), 1), min(max(to, 0), 1))
        if from <= 0, to >= 1 { return self }
        guard from < to else { return Path() }

        var segments: [PathSegment] = []
        var start = CGPoint.zero, current = CGPoint.zero
        var opensSubpath = true
        func add(_ points: [CGPoint]) {
            segments.append(PathSegment(controls: [current] + points, startsSubpath: opensSubpath))
            opensSubpath = false
            current = points[points.count - 1]
        }
        for element in cgPath.elements {
            switch element.type {
            case .moveToPoint:
                start = element.points[0]
                current = start
                opensSubpath = true
            case .addLineToPoint, .addQuadCurveToPoint, .addCurveToPoint:
                add(element.points)
            case .closeSubpath:
                if current != start { add([start]) }
                opensSubpath = true
            }
        }

        let lengths = segments.map { $0.lengths() }
        let total = lengths.reduce(0) { $0 + $1[$1.count - 1] }
        let (lower, upper) = (total * from, total * to)
        var trimmed = Path()
        var travelled: CGFloat = 0
        var isDrawing = false
        for (segment, own) in zip(segments, lengths) {
            let length = own[own.count - 1]
            defer { travelled += length }
            guard length > 0, travelled + length > lower, travelled < upper else { continue }
            let points = segment.part(
                from: PathSegment.parameter(at: lower - travelled, in: own),
                to: PathSegment.parameter(at: upper - travelled, in: own)
            )
            if !isDrawing || segment.startsSubpath { trimmed.move(to: points[0]) }
            isDrawing = true
            switch points.count {
            case 2: trimmed.addLine(to: points[1])
            case 3: trimmed.addQuadCurve(to: points[2], control: points[1])
            default: trimmed.addCurve(to: points[3], control1: points[1], control2: points[2])
            }
        }
        return trimmed
    }

    mutating func addLines(_ lines: [CGPoint]) {
        guard let first = lines.first else { return }
        move(to: first)
        for point in lines.dropFirst() { addLine(to: point) }
    }
}
