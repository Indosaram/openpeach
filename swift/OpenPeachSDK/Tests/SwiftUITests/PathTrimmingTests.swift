import XCTest
@testable import CoreGraphics
@testable import SwiftUI

final class PathTrimmingTests: XCTestCase {
    // Reference de Casteljau implementation mirroring the original algorithm for exact parity testing.
    private static func referenceTrimmedPath(_ path: Path, from rawFrom: CGFloat, to rawTo: CGFloat) -> Path {
        let (from, to) = (min(max(rawFrom, 0), 1), min(max(rawTo, 0), 1))
        if from <= 0, to >= 1 { return path }
        guard from < to else { return Path() }

        func split(_ controls: [CGPoint], at t: CGFloat) -> (head: [CGPoint], tail: [CGPoint]) {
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

        func lengths(_ controls: [CGPoint]) -> [CGFloat] {
            let steps = controls.count == 2 ? 1 : 32
            var total: CGFloat = 0
            var previous = controls[0]
            var result: [CGFloat] = [0]
            for step in 1...steps {
                let point = split(controls, at: CGFloat(step) / CGFloat(steps)).tail[0]
                total += hypot(point.x - previous.x, point.y - previous.y)
                previous = point
                result.append(total)
            }
            return result
        }

        func parameter(at length: CGFloat, in own: [CGFloat]) -> CGFloat {
            guard length > 0 else { return 0 }
            guard let upper = own.firstIndex(where: { $0 >= length }) else { return 1 }
            let span = own[upper] - own[upper - 1]
            return (CGFloat(upper - 1) + (length - own[upper - 1]) / span) / CGFloat(own.count - 1)
        }

        func part(_ controls: [CGPoint], from start: CGFloat, to end: CGFloat) -> [CGPoint] {
            var piece = controls
            if end < 1 { piece = split(piece, at: end).head }
            if start > 0 { piece = split(piece, at: start / end).tail }
            return piece
        }

        var segments: [(controls: [CGPoint], startsSubpath: Bool)] = []
        var start = CGPoint.zero, current = CGPoint.zero
        var opensSubpath = true
        func add(_ points: [CGPoint]) {
            segments.append(([current] + points, opensSubpath))
            opensSubpath = false
            current = points[points.count - 1]
        }
        for element in path.cgPath.elements {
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

        let allLengths = segments.map { lengths($0.controls) }
        let total = allLengths.reduce(0) { $0 + $1[$1.count - 1] }
        let (lower, upper) = (total * from, total * to)
        var trimmed = Path()
        var travelled: CGFloat = 0
        var isDrawing = false
        for (segment, own) in zip(segments, allLengths) {
            let length = own[own.count - 1]
            defer { travelled += length }
            guard length > 0, travelled + length > lower, travelled < upper else { continue }
            let points = part(
                segment.controls,
                from: parameter(at: lower - travelled, in: own),
                to: parameter(at: upper - travelled, in: own)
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

    private func assertPathsMatch(
        _ actual: Path,
        _ expected: Path,
        tolerance: CGFloat = 1e-9,
        file: StaticString = #filePath,
        line: UInt = #line
    ) {
        let actualElements = actual.cgPath.elements
        let expectedElements = expected.cgPath.elements
        XCTAssertEqual(actualElements.count, expectedElements.count, "Element count mismatch", file: file, line: line)
        for (idx, (a, e)) in zip(actualElements, expectedElements).enumerated() {
            XCTAssertEqual(a.type, e.type, "Element type mismatch at index \(idx)", file: file, line: line)
            XCTAssertEqual(a.points.count, e.points.count, "Point count mismatch at index \(idx)", file: file, line: line)
            for (ptIdx, (ap, ep)) in zip(a.points, e.points).enumerated() {
                XCTAssertEqual(ap.x, ep.x, accuracy: tolerance, "x mismatch at element \(idx) point \(ptIdx)", file: file, line: line)
                XCTAssertEqual(ap.y, ep.y, accuracy: tolerance, "y mismatch at element \(idx) point \(ptIdx)", file: file, line: line)
            }
        }
    }

    func testExactParityAcrossLinesQuadsCubicsAndMultiSubpathClosedPaths() {
        var path = Path()
        // Subpath 1: closed polygon with line, quad, cubic, and implicit closeSubpath edge
        path.move(to: CGPoint(x: 10, y: 15))
        path.addLine(to: CGPoint(x: 120, y: 25))
        path.addQuadCurve(to: CGPoint(x: 180, y: 140), control: CGPoint(x: 210, y: 50))
        path.addCurve(
            to: CGPoint(x: 40, y: 190),
            control1: CGPoint(x: 160, y: 220),
            control2: CGPoint(x: 80, y: 130)
        )
        path.closeSubpath()

        // Subpath 2: already closed (current == start before closeSubpath)
        path.move(to: CGPoint(x: 300, y: 0))
        path.addLine(to: CGPoint(x: 360, y: 0))
        path.addLine(to: CGPoint(x: 300, y: 0))
        path.closeSubpath()

        // Subpath 3: open curves
        path.move(to: CGPoint(x: 400, y: 20))
        path.addCurve(
            to: CGPoint(x: 520, y: 80),
            control1: CGPoint(x: 430, y: -40),
            control2: CGPoint(x: 490, y: 160)
        )
        path.addQuadCurve(to: CGPoint(x: 600, y: 10), control: CGPoint(x: 560, y: 120))

        let ranges: [(CGFloat, CGFloat)] = [
            (0.0, 1.0),
            (-0.25, 1.25),
            (0.5, 0.5),
            (0.8, 0.2),
            (0.0, 0.12),
            (0.0, 0.37),
            (0.63, 1.0),
            (0.15, 0.85),
            (0.42, 0.48),
            (0.95, 1.0),
        ]
        for (from, to) in ranges {
            let actual = path.trimmedPath(from: from, to: to)
            let expected = Self.referenceTrimmedPath(path, from: from, to: to)
            assertPathsMatch(actual, expected)
        }
    }

    func testSingleSegmentClipWhereBothLowerAndUpperFallInsideOneSegment() {
        // Single cubic segment
        var cubicPath = Path()
        cubicPath.move(to: CGPoint(x: 0, y: 0))
        cubicPath.addCurve(
            to: CGPoint(x: 200, y: 100),
            control1: CGPoint(x: 50, y: 180),
            control2: CGPoint(x: 150, y: -80)
        )
        for (from, to) in [(CGFloat(0.2), CGFloat(0.7)), (0.05, 0.95), (0.4, 0.45)] {
            assertPathsMatch(
                cubicPath.trimmedPath(from: from, to: to),
                Self.referenceTrimmedPath(cubicPath, from: from, to: to)
            )
        }

        // Single quad segment
        var quadPath = Path()
        quadPath.move(to: CGPoint(x: 10, y: 20))
        quadPath.addQuadCurve(to: CGPoint(x: 190, y: 40), control: CGPoint(x: 90, y: 220))
        assertPathsMatch(
            quadPath.trimmedPath(from: 0.25, to: 0.65),
            Self.referenceTrimmedPath(quadPath, from: 0.25, to: 0.65)
        )

        // Single line segment
        var linePath = Path()
        linePath.move(to: CGPoint(x: 10, y: 20))
        linePath.addLine(to: CGPoint(x: 110, y: 120))
        assertPathsMatch(
            linePath.trimmedPath(from: 0.3, to: 0.8),
            Self.referenceTrimmedPath(linePath, from: 0.3, to: 0.8)
        )
    }

    func testZeroLengthDegenerateSegments() {
        // Path consisting solely of zero-length segments
        var allZero = Path()
        allZero.move(to: CGPoint(x: 5, y: 5))
        allZero.addLine(to: CGPoint(x: 5, y: 5))
        allZero.addQuadCurve(to: CGPoint(x: 5, y: 5), control: CGPoint(x: 5, y: 5))
        allZero.addCurve(to: CGPoint(x: 5, y: 5), control1: CGPoint(x: 5, y: 5), control2: CGPoint(x: 5, y: 5))
        XCTAssertTrue(allZero.trimmedPath(from: 0.1, to: 0.9).isEmpty)

        // Path with zero-length segments interspersed with non-zero segments
        var mixed = Path()
        mixed.move(to: .zero)
        mixed.addLine(to: .zero)
        mixed.addCurve(
            to: CGPoint(x: 100, y: 0),
            control1: CGPoint(x: 30, y: 60),
            control2: CGPoint(x: 70, y: -60)
        )
        mixed.addCurve(
            to: CGPoint(x: 100, y: 0),
            control1: CGPoint(x: 100, y: 0),
            control2: CGPoint(x: 100, y: 0)
        )
        mixed.addQuadCurve(to: CGPoint(x: 200, y: 50), control: CGPoint(x: 150, y: 100))
        assertPathsMatch(
            mixed.trimmedPath(from: 0.15, to: 0.85),
            Self.referenceTrimmedPath(mixed, from: 0.15, to: 0.85)
        )
    }

    func testLargeCubicPathsTrimCorrectly() {
        func makeCubicWavePath(count: Int) -> Path {
            var path = Path()
            path.move(to: .zero)
            for i in 0..<count {
                let x0 = CGFloat(i) * 10
                path.addCurve(
                    to: CGPoint(x: x0 + 10, y: 0),
                    control1: CGPoint(x: x0 + 3, y: i.isMultiple(of: 2) ? 12 : -12),
                    control2: CGPoint(x: x0 + 7, y: i.isMultiple(of: 2) ? -12 : 12)
                )
            }
            return path
        }

        for count in [2_000, 5_000] {
            let path = makeCubicWavePath(count: count)
            let trimmed = path.trimmedPath(from: 0.15, to: 0.85)
            let elements = trimmed.cgPath.elements
            // Expect 1 moveToPoint + ~70% of `count` curves (since all segments have identical length).
            let expectedCurves = Int(round(Double(count) * 0.70))
            XCTAssertEqual(elements.first?.type, .moveToPoint)
            XCTAssertEqual(elements.count - 1, expectedCurves, accuracy: 2)
            let bounds = trimmed.boundingRect
            XCTAssertEqual(bounds.minX, CGFloat(count) * 10 * 0.15, accuracy: 5)
            XCTAssertEqual(bounds.maxX, CGFloat(count) * 10 * 0.85, accuracy: 5)
        }
    }
}
