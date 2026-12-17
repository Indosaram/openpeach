import XCTest
@testable import CoreGraphics

final class CoreGraphicsTests: XCTestCase {
    // MARK: - CGGeometry

    func testCGRectGeometryOperations() {
        let neg = CGRect(x: 100, y: 80, width: -40, height: -20)
        XCTAssertEqual(neg.standardized, CGRect(x: 60, y: 60, width: 40, height: 20))
        XCTAssertEqual(neg.minX, 60)
        XCTAssertEqual(neg.maxX, 100)
        XCTAssertEqual(neg.midX, 80)
        XCTAssertEqual(neg.minY, 60)
        XCTAssertEqual(neg.maxY, 80)
        XCTAssertEqual(neg.midY, 70)

        let fractional = CGRect(x: 1.2, y: 2.8, width: 10.1, height: 5.5)
        XCTAssertEqual(fractional.integral, CGRect(x: 1, y: 2, width: 11, height: 7))

        let base = CGRect(x: 10, y: 20, width: 100, height: 50)
        XCTAssertEqual(base.insetBy(dx: 5, dy: 10), CGRect(x: 15, y: 30, width: 90, height: 30))
        XCTAssertTrue(base.insetBy(dx: 60, dy: 0).isNull)
        XCTAssertEqual(base.offsetBy(dx: -5, dy: 15), CGRect(x: 5, y: 35, width: 100, height: 50))

        let other = CGRect(x: 50, y: 40, width: 100, height: 60)
        XCTAssertEqual(base.union(other), CGRect(x: 10, y: 20, width: 140, height: 80))
        XCTAssertEqual(base.intersection(other), CGRect(x: 50, y: 40, width: 60, height: 30))
        XCTAssertTrue(base.intersects(other))
        XCTAssertTrue(base.contains(CGPoint(x: 10, y: 20)))
        XCTAssertFalse(base.contains(CGPoint(x: 110, y: 20)))
        XCTAssertTrue(base.contains(CGRect(x: 20, y: 30, width: 50, height: 20)))
    }

    // MARK: - CGAffineTransform & CGVector

    func testAffineTransformOperations() {
        XCTAssertTrue(CGAffineTransform.identity.isIdentity)
        XCTAssertEqual(CGVector.zero, CGVector(dx: 0, dy: 0))

        let translate = CGAffineTransform(translationX: 10, y: 20)
        let scale = CGAffineTransform(scaleX: 2, y: 3)
        let combined = scale.concatenating(translate)
        let pt = CGPoint(x: 5, y: 4).applying(combined)
        XCTAssertEqual(Double(pt.x), 20.0, accuracy: 1e-9)
        XCTAssertEqual(Double(pt.y), 32.0, accuracy: 1e-9)

        let inv = combined.inverted()
        let roundTrip = pt.applying(inv)
        XCTAssertEqual(Double(roundTrip.x), 5.0, accuracy: 1e-9)
        XCTAssertEqual(Double(roundTrip.y), 4.0, accuracy: 1e-9)

        // Singular matrix returns self
        let singular = CGAffineTransform(a: 0, b: 0, c: 0, d: 0, tx: 5, ty: 6)
        XCTAssertEqual(singular.inverted(), singular)

        // 90-degree rotation
        let rot = CGAffineTransform(rotationAngle: CGFloat(Double.pi / 2))
        let rotatedPt = CGPoint(x: 10, y: 0).applying(rot)
        XCTAssertEqual(Double(rotatedPt.x), 0.0, accuracy: 1e-9)
        XCTAssertEqual(Double(rotatedPt.y), 10.0, accuracy: 1e-9)

        let rect = CGRect(x: 0, y: 0, width: 10, height: 20).applying(scale)
        XCTAssertEqual(rect, CGRect(x: 0, y: 0, width: 20, height: 60))
    }

    // MARK: - CGColor & CGColorSpace

    func testCGColorSpacesAndConversion() {
        XCTAssertEqual(CGColor.black.extendedSRGBComponents, [0, 0, 0, 1])
        XCTAssertEqual(CGColor.white.extendedSRGBComponents, [1, 1, 1, 1])
        XCTAssertEqual(CGColor.clear.extendedSRGBComponents, [0, 0, 0, 0])

        let orange = CGColor(srgbRed: 1, green: 0.5, blue: 0.25, alpha: 1)
        XCTAssertEqual(orange.extendedSRGBComponents, [1, 0.5, 0.25, 1])
        XCTAssertEqual(orange.alpha, 1)

        let halfOrange = orange.copy(alpha: 0.5)
        XCTAssertEqual(halfOrange?.extendedSRGBComponents, [1, 0.5, 0.25, 0.5])

        // Display P3 pure red maps outside sRGB gamut (r > 1, g < 0)
        let p3Red = CGColor(displayP3Red: 1, green: 0, blue: 0, alpha: 1)
        let srgb = p3Red.extendedSRGBComponents
        XCTAssertGreaterThan(srgb[0], 1.05)
        XCTAssertLessThan(srgb[1], 0.0)
        XCTAssertEqual(srgb[3], 1.0, accuracy: 1e-9)

        // Unknown color space returns nil
        XCTAssertNil(CGColorSpace(name: "kCGColorSpaceUnknown"))
        XCTAssertEqual(CGColorSpace(name: CGColorSpace.sRGB)?.numberOfComponents, 3)
        XCTAssertEqual(CGColorSpace(name: CGColorSpace.extendedGray)?.numberOfComponents, 1)
    }

    // MARK: - CGPath

    func testCGPathConstructionAndBounds() {
        let path = CGMutablePath()
        XCTAssertTrue(path.isEmpty)

        path.move(to: CGPoint(x: 0, y: 0))
        path.addLine(to: CGPoint(x: 100, y: 0))
        path.addQuadCurve(to: CGPoint(x: 50, y: 50), control: CGPoint(x: 100, y: 50))
        path.addCurve(to: CGPoint(x: 0, y: 100), control1: CGPoint(x: 25, y: 50), control2: CGPoint(x: 0, y: 75))
        path.closeSubpath()

        XCTAssertEqual(path.elements.count, 5)
        XCTAssertEqual(path.elements[0].type, .moveToPoint)
        XCTAssertEqual(path.elements[1].type, .addLineToPoint)
        XCTAssertEqual(path.elements[2].type, .addQuadCurveToPoint)
        XCTAssertEqual(path.elements[3].type, .addCurveToPoint)
        XCTAssertEqual(path.elements[4].type, .closeSubpath)
        XCTAssertEqual(path.currentPoint, CGPoint(x: 0, y: 0))
        XCTAssertEqual(path.boundingBox, CGRect(x: 0, y: 0, width: 100, height: 100))

        // applyWithBlock visits every element
        var visitedTypes: [CGPathElementType] = []
        path.applyWithBlock { ptr in
            visitedTypes.append(ptr.pointee.type)
        }
        XCTAssertEqual(visitedTypes, [.moveToPoint, .addLineToPoint, .addQuadCurveToPoint, .addCurveToPoint, .closeSubpath])

        // Rounded rect & ellipse
        let rounded = CGPath(roundedRect: CGRect(x: 10, y: 20, width: 80, height: 40), cornerWidth: 8, cornerHeight: 8, transform: nil)
        XCTAssertFalse(rounded.isEmpty)
        XCTAssertEqual(Double(rounded.boundingBoxOfPath.minX), 10.0, accuracy: 1e-6)
        XCTAssertEqual(Double(rounded.boundingBoxOfPath.maxX), 90.0, accuracy: 1e-6)

        let ellipse = CGPath(ellipseIn: CGRect(x: 0, y: 0, width: 60, height: 40), transform: nil)
        XCTAssertEqual(Double(ellipse.boundingBoxOfPath.width), 60.0, accuracy: 1e-5)
        XCTAssertEqual(Double(ellipse.boundingBoxOfPath.height), 40.0, accuracy: 1e-5)

        // Transform copy
        var tx = CGAffineTransform(translationX: 5, y: 10)
        let shifted = CGPath(rect: CGRect(x: 0, y: 0, width: 10, height: 20), transform: &tx)
        XCTAssertEqual(shifted.boundingBox, CGRect(x: 5, y: 10, width: 10, height: 20))
    }

    // MARK: - CGContext

    func testCGContextRecordingAndGStateStack() {
        let ctx = CGContext(openPeachRecordingWithBounds: CGRect(x: 0, y: 0, width: 200, height: 200))
        ctx.saveGState()
        ctx.translateBy(x: 10, y: 20)
        ctx.scaleBy(x: 2, y: 2)
        ctx.setFillColor(CGColor(srgbRed: 1, green: 0, blue: 0, alpha: 1))
        ctx.setAlpha(0.5)
        ctx.fill(CGRect(x: 0, y: 0, width: 25, height: 15))
        ctx.restoreGState()

        XCTAssertEqual(ctx.ctm, .identity)
        XCTAssertEqual(ctx.recordedShapes.count, 1)
        let first = ctx.recordedShapes[0]
        XCTAssertEqual(first.path.boundingBox, CGRect(x: 10, y: 20, width: 50, height: 30))
        XCTAssertEqual(first.fillColor?.extendedSRGBComponents, [1, 0, 0, 0.5])
        XCTAssertNil(first.strokeColor)

        ctx.setStrokeColor(.black)
        ctx.setLineWidth(3)
        ctx.setLineCap(.round)
        ctx.setLineJoin(.bevel)
        ctx.setLineDash(phase: 1, lengths: [4, 2])
        ctx.strokeLineSegments(between: [CGPoint(x: 0, y: 0), CGPoint(x: 10, y: 10)])
        XCTAssertEqual(ctx.recordedShapes.count, 2)
        let second = ctx.recordedShapes[1]
        XCTAssertNil(second.fillColor)
        XCTAssertEqual(second.strokeColor, .black)
        XCTAssertEqual(second.lineWidth, 3)
        XCTAssertEqual(second.lineCap, .round)
        XCTAssertEqual(second.lineJoin, .bevel)
        XCTAssertEqual(second.lineDashPhase, 1)
        XCTAssertEqual(second.lineDashPattern, [4, 2])
    }
}
