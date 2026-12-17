import Foundation
import OpenPeachCommit
import XCTest
@testable import CoreGraphics
@testable import QuartzCore

// Thread-safe capture buffer for host `op_commit` and `op_clock_now` imports in tests.
private final class HostCommitCapture: @unchecked Sendable {
    static let shared = HostCommitCapture()
    var commits: [[UInt8]] = []
    var clockNow: Double = 0

    func reset(clock: Double = 0) {
        commits.removeAll()
        clockNow = clock
    }
}

private func testHostCommit(_ bytes: UnsafePointer<UInt8>?, _ length: UInt32) -> Int32 {
    if let bytes, length > 0 {
        HostCommitCapture.shared.commits.append(Array(UnsafeBufferPointer(start: bytes, count: Int(length))))
    } else {
        HostCommitCapture.shared.commits.append([])
    }
    return Int32(OP_STATUS_OK)
}

private func testHostClockNow() -> Double {
    HostCommitCapture.shared.clockNow
}

final class QuartzCoreTests: XCTestCase {
    private var hostTable = op_host_imports_t()

    override func setUp() {
        super.setUp()
        CATransaction._resetForTesting()
        HostCommitCapture.shared.reset(clock: 0)
        hostTable = op_host_imports_t()
        hostTable.commit = testHostCommit
        hostTable.clock_now = testHostClockNow
        withUnsafePointer(to: &hostTable) { op_host_set_imports($0) }
    }

    override func tearDown() {
        op_host_set_imports(nil)
        CATransaction._resetForTesting()
        super.tearDown()
    }

    // MARK: - Helpers for loading T0 golden fixtures

    private struct GoldenFixture: Decodable {
        let name: String
        let byteLength: Int
        let hex: [String]
    }

    private func loadGoldenFixtureBytes(_ filename: String) throws -> [UInt8] {
        // Resolve relative to this source file: .../swift/OpenPeachSDK/Tests/QuartzCoreTests/QuartzCoreTests.swift
        let testFileURL = URL(fileURLWithPath: #filePath)
        let repoRoot = testFileURL
            .deletingLastPathComponent() // QuartzCoreTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // OpenPeachSDK
            .deletingLastPathComponent() // swift
            .deletingLastPathComponent() // openpeach repo root
        let fixtureURL = repoRoot
            .appendingPathComponent("packages/core/test/fixtures/scene-commit")
            .appendingPathComponent(filename)
        let data = try Data(contentsOf: fixtureURL)
        let fixture = try JSONDecoder().decode(GoldenFixture.self, from: data)
        let combinedHex = fixture.hex.joined()
        let bytes = hexToBytes(combinedHex)
        XCTAssertEqual(bytes.count, fixture.byteLength, "fixture \(filename) byteLength mismatch")
        return bytes
    }

    private func hexToBytes(_ hex: String) -> [UInt8] {
        var result: [UInt8] = []
        result.reserveCapacity(hex.count / 2)
        var index = hex.startIndex
        while index < hex.endIndex {
            let next = hex.index(index, offsetBy: 2)
            if let byte = UInt8(hex[index..<next], radix: 16) {
                result.append(byte)
            }
            index = next
        }
        return result
    }

    private func bytesToHex(_ bytes: [UInt8]) -> String {
        bytes.map { String(format: "%02x", $0) }.joined()
    }

    // MARK: - Contract & CATransform3D

    func testCommitFormatVersion() {
        XCTAssertEqual(_OpenPeachQuartzCore.commitFormatVersion.0, 1)
        XCTAssertEqual(_OpenPeachQuartzCore.commitFormatVersion.1, 0)
    }

    func testCATransform3DOperations() {
        XCTAssertTrue(CATransform3DIsIdentity(.identity))
        XCTAssertTrue(CATransform3DIsAffine(.identity))

        let scale = CATransform3DMakeScale(0.5, 0.5, 1)
        let translateZ = CATransform3DMakeTranslation(0, 0, 10)
        let combined = CATransform3DConcat(scale, translateZ)
        XCTAssertEqual(combined.openPeachComponents, [
            0.5, 0, 0, 0,
            0, 0.5, 0, 0,
            0, 0, 1, 0,
            0, 0, 10, 1,
        ])
        XCTAssertFalse(CATransform3DIsAffine(combined))

        // Invert round-trip
        let inv = CATransform3DInvert(combined)
        let product = CATransform3DConcat(combined, inv)
        for (actual, expected) in zip(product.openPeachComponents, CATransform3DIdentity.openPeachComponents) {
            XCTAssertEqual(actual, expected, accuracy: 1e-9)
        }

        // Rotation around Z matches affine rotation
        let angle = CGFloat(Double.pi / 3)
        let rot3D = CATransform3DMakeRotation(angle, 0, 0, 1)
        let rotAffine = CATransform3DMakeAffineTransform(CGAffineTransform(rotationAngle: angle))
        for (a, b) in zip(rot3D.openPeachComponents, rotAffine.openPeachComponents) {
            XCTAssertEqual(a, b, accuracy: 1e-9)
        }
        XCTAssertTrue(CATransform3DIsAffine(rot3D))
        let backToAffine = CATransform3DGetAffineTransform(rot3D)
        XCTAssertEqual(Double(backToAffine.a), cos(Double(angle)), accuracy: 1e-9)
        XCTAssertEqual(Double(backToAffine.b), sin(Double(angle)), accuracy: 1e-9)
    }

    // MARK: - CALayer Geometry, Hierarchy & Animations

    func testCALayerFrameAndAnchorPoint() {
        let layer = CALayer()
        layer.frame = CGRect(x: 20, y: 30, width: 100, height: 60)
        XCTAssertEqual(layer.bounds, CGRect(x: 0, y: 0, width: 100, height: 60))
        XCTAssertEqual(layer.position, CGPoint(x: 70, y: 60))
        XCTAssertEqual(layer.frame, CGRect(x: 20, y: 30, width: 100, height: 60))

        layer.anchorPoint = CGPoint(x: 0, y: 0)
        XCTAssertEqual(layer.frame, CGRect(x: 70, y: 60, width: 100, height: 60))
        layer.frame = CGRect(x: 10, y: 15, width: 80, height: 40)
        XCTAssertEqual(layer.position, CGPoint(x: 10, y: 15))
        XCTAssertEqual(layer.bounds.size, CGSize(width: 80, height: 40))

        // Non-identity transform frame bounding box
        layer.anchorPoint = CGPoint(x: 0.5, y: 0.5)
        layer.bounds = CGRect(x: 0, y: 0, width: 40, height: 20)
        layer.position = CGPoint(x: 100, y: 100)
        layer.setAffineTransform(CGAffineTransform(scaleX: 2, y: 3))
        XCTAssertEqual(layer.frame, CGRect(x: 60, y: 70, width: 80, height: 60))
    }

    func testCALayerHierarchyAndCoordinateConversion() {
        let root = CALayer(openPeachKind: UInt32(OP_KIND_ROOT))
        root.frame = CGRect(x: 0, y: 0, width: 390, height: 844)

        let a = CALayer()
        a.frame = CGRect(x: 10, y: 20, width: 100, height: 100)
        let b = CALayer()
        b.frame = CGRect(x: 5, y: 15, width: 50, height: 50)
        let c = CALayer()

        root.addSublayer(a)
        a.addSublayer(b)
        root.insertSublayer(c, below: a)
        XCTAssertEqual(root.sublayers?.map(\.openPeachLayerId), [c.openPeachLayerId, a.openPeachLayerId])
        XCTAssertTrue(b.superlayer === a)

        let ptInRoot = b.convert(CGPoint(x: 3, y: 4), to: root)
        XCTAssertEqual(ptInRoot, CGPoint(x: 18, y: 39))
        let ptBack = root.convert(ptInRoot, to: b)
        XCTAssertEqual(ptBack, CGPoint(x: 3, y: 4))

        let d = CALayer()
        root.replaceSublayer(c, with: d)
        XCTAssertNil(c.superlayer)
        XCTAssertEqual(root.sublayers?.map(\.openPeachLayerId), [d.openPeachLayerId, a.openPeachLayerId])
    }

    func testCATransactionNestingAndCompletionBlock() {
        var order: [String] = []
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        CATransaction.setAnimationDuration(0.5)
        CATransaction.setCompletionBlock { order.append("outer") }

        XCTAssertTrue(CATransaction.disableActions())
        XCTAssertEqual(CATransaction.animationDuration(), 0.5)

        CATransaction.begin()
        XCTAssertTrue(CATransaction.disableActions())
        XCTAssertEqual(CATransaction.animationDuration(), 0.5)
        CATransaction.setAnimationDuration(1.25)
        CATransaction.setCompletionBlock { order.append("inner") }

        let layer = CALayer()
        layer.opacity = 0.5
        CATransaction.commit()
        // Inner commit should not flush yet while outer transaction is active.
        XCTAssertTrue(HostCommitCapture.shared.commits.isEmpty)
        XCTAssertEqual(CATransaction.animationDuration(), 0.5)

        CATransaction.commit()
        XCTAssertEqual(HostCommitCapture.shared.commits.count, 1)
        XCTAssertEqual(CATransaction.lastCommitSequence, 1)
        XCTAssertEqual(order, ["inner", "outer"])
    }

    // MARK: - Golden Fixture Byte-for-Byte Verification

    func testGolden01SingleLayerByteExact() throws {
        let expected = try loadGoldenFixtureBytes("01-single-layer.json")

        CATransaction.begin()
        let root = CALayer(openPeachKind: UInt32(OP_KIND_ROOT))
        let child = CALayer()

        root.bounds = CGRect(x: 0, y: 0, width: 390, height: 844)
        root.position = CGPoint(x: 195, y: 422)

        child.bounds = CGRect(x: 0, y: 0, width: 200, height: 100)
        child.position = CGPoint(x: 195, y: 150)
        child.backgroundColor = CGColor(srgbRed: 1, green: 0.5, blue: 0.25, alpha: 1)
        child.cornerRadius = 16
        child.cornerCurve = .continuous

        root.addSublayer(child)
        CATransaction.commit()

        XCTAssertEqual(HostCommitCapture.shared.commits.count, 1)
        let actual = HostCommitCapture.shared.commits[0]
        XCTAssertEqual(actual, expected, "01-single-layer hex mismatch:\nactual:   \(bytesToHex(actual))\nexpected: \(bytesToHex(expected))")
    }

    func testGolden02NestedTextImageByteExact() throws {
        let expected = try loadGoldenFixtureBytes("02-nested-text-image.json")

        CATransaction.begin()
        let root = CALayer(openPeachKind: UInt32(OP_KIND_ROOT))
        let card = CALayer(openPeachKind: UInt32(OP_KIND_LAYER))
        let textLayer = CALayer(openPeachKind: UInt32(OP_KIND_TEXT))
        let imageLayer = CALayer(openPeachKind: UInt32(OP_KIND_IMAGE))

        card.bounds = CGRect(x: 0, y: 0, width: 300, height: 120)
        card.position = CGPoint(x: 160, y: 200)
        card.masksToBounds = true
        card.borderWidth = 1
        card.borderColor = CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 0.25)
        card.shadowColor = CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 1)
        card.shadowOpacity = 0.5
        card.shadowRadius = 8
        card.shadowOffset = CGSize(width: 0, height: 4)

        textLayer.bounds = CGRect(x: 0, y: 0, width: 200, height: 44)
        textLayer.position = CGPoint(x: 116, y: 30)
        textLayer.openPeachContent = .text(OPCommitText(
            alignment: UInt32(OP_TEXT_ALIGN_NATURAL),
            lineBreakMode: UInt32(OP_LINE_BREAK_TRUNCATE_TAIL),
            numberOfLines: 2,
            runs: [
                OPCommitTextRun(text: "Hello ", fontFamily: "", fontSize: 17, fontWeight: 0, color: (0, 0, 0, 1)),
                OPCommitTextRun(text: "Peach", fontFamily: "", fontSize: 17, fontWeight: 0.3, color: (1, 0.5, 0.25, 1)),
            ]
        ))

        imageLayer.bounds = CGRect(x: 0, y: 0, width: 40, height: 40)
        imageLayer.position = CGPoint(x: 260, y: 60)
        imageLayer.contentsGravity = .resizeAspect
        imageLayer.contentsScale = 3
        imageLayer.openPeachContent = .image(
            imageId: 7,
            renderingMode: UInt32(OP_IMAGE_RENDERING_TEMPLATE),
            tint: (0, 0.5, 1, 1)
        )

        root.addSublayer(card)
        card.addSublayer(textLayer)
        card.addSublayer(imageLayer)
        CATransaction.commit()

        XCTAssertEqual(HostCommitCapture.shared.commits.count, 1)
        let actual = HostCommitCapture.shared.commits[0]
        XCTAssertEqual(actual, expected, "02-nested-text-image hex mismatch:\nactual:   \(bytesToHex(actual))\nexpected: \(bytesToHex(expected))")
    }

    func testGolden03ShapeAndAnimationsByteExact() throws {
        let expected = try loadGoldenFixtureBytes("03-shape-and-animations.json")
        HostCommitCapture.shared.clockNow = 10.0

        CATransaction.begin()
        let root = CALayer(openPeachKind: UInt32(OP_KIND_ROOT))
        let shape = CAShapeLayer()

        shape.bounds = CGRect(x: 0, y: 0, width: 100, height: 100)
        shape.position = CGPoint(x: 50, y: 50)
        shape.anchorPoint = CGPoint(x: 0.5, y: 0.5)

        let path = CGMutablePath()
        path.move(to: CGPoint(x: 0, y: 0))
        path.addLine(to: CGPoint(x: 100, y: 0))
        path.addQuadCurve(to: CGPoint(x: 50, y: 50), control: CGPoint(x: 100, y: 50))
        path.addCurve(to: CGPoint(x: 0, y: 100), control1: CGPoint(x: 25, y: 50), control2: CGPoint(x: 0, y: 75))
        path.closeSubpath()

        shape.path = path
        shape.fillColor = CGColor(srgbRed: 1, green: 0, blue: 0, alpha: 1)
        shape.strokeColor = CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 1)
        shape.lineWidth = 2
        shape.fillRule = .evenOdd
        shape.lineCap = .round
        shape.lineJoin = .round
        shape.miterLimit = 10
        shape.strokeStart = 0
        shape.strokeEnd = 1
        shape.lineDashPhase = 0
        shape.lineDashPattern = [4, 2]

        root.addSublayer(shape)

        let spring = CASpringAnimation(keyPath: "position")
        spring.mass = 1
        spring.stiffness = 100
        spring.damping = 10
        spring.initialVelocity = 0
        spring.duration = 1.5
        spring.fromValue = CGPoint(x: 50, y: 50)
        spring.toValue = CGPoint(x: 150, y: 50)
        shape.add(spring, forKey: "position")

        let fade = CABasicAnimation(keyPath: "opacity")
        fade.duration = 0.25
        fade.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        fade.fillMode = .forwards
        fade.isRemovedOnCompletion = false
        fade.fromValue = 1.0
        fade.toValue = 0.0
        shape.add(fade, forKey: "fade")

        let spin = CAKeyframeAnimation(keyPath: "transform.rotation.z")
        spin.duration = 2.0
        spin.autoreverses = true
        spin.repeatCount = 2
        spin.values = [0.0, 1.5, 3.0]
        spin.keyTimes = [0.0, 0.25, 1.0]
        spin.timingFunctions = [
            CAMediaTimingFunction(name: .linear),
            CAMediaTimingFunction(name: .linear),
        ]
        shape.add(spin, forKey: "spin")

        CATransaction.commit()

        XCTAssertEqual(HostCommitCapture.shared.commits.count, 1)
        let actual = HostCommitCapture.shared.commits[0]
        XCTAssertEqual(actual, expected, "03-shape-and-animations hex mismatch:\nactual:   \(bytesToHex(actual))\nexpected: \(bytesToHex(expected))")
    }

    func testGolden04UpdateCommitByteExact() throws {
        let expected = try loadGoldenFixtureBytes("04-update-commit.json")

        let transform = CATransform3DConcat(
            CATransform3DMakeScale(0.5, 0.5, 1),
            CATransform3DMakeTranslation(0, 0, 10)
        )
        let ops: [OPCommitOp] = [
            .setLayer(id: 2, fields: [
                OPCommitFieldValue(field: UInt16(OP_FIELD_TRANSFORM), value: .fromTransform3D(transform)),
                OPCommitFieldValue(field: UInt16(OP_FIELD_OPACITY), value: .f64(0.5)),
                OPCommitFieldValue(field: UInt16(OP_FIELD_MASK_LAYER), value: .u32(3)),
            ]),
            .setLayer(id: 3, fields: [
                OPCommitFieldValue(field: UInt16(OP_FIELD_HIDDEN), value: .u32(1)),
            ]),
            .removeAnimation(id: 2, key: "fade"),
            .removeAnimation(id: 1, key: ""),
            .setLayer(id: 2, fields: [
                OPCommitFieldValue(field: UInt16(OP_FIELD_MASK_LAYER), value: .u32(0)),
            ]),
            .remove(id: 3),
            .destroy(id: 3),
        ]

        let actual = OPCommitEncoder.encode(sequence: 2, ops: ops)
        XCTAssertEqual(actual, expected, "04-update-commit hex mismatch:\nactual:   \(bytesToHex(actual))\nexpected: \(bytesToHex(expected))")
    }

    func testDirtyOnlySecondCommitAndLayerDestruction() {
        CATransaction.begin()
        let root = CALayer(openPeachKind: UInt32(OP_KIND_ROOT))
        let child = CALayer()
        child.bounds = CGRect(x: 0, y: 0, width: 100, height: 100)
        child.opacity = 1
        root.addSublayer(child)
        CATransaction.commit()
        XCTAssertEqual(HostCommitCapture.shared.commits.count, 1)
        XCTAssertEqual(CATransaction.lastCommitSequence, 1)

        // Second commit with only opacity changed + removeAnimation + destroy
        CATransaction.begin()
        child.opacity = 0.25
        child.removeAnimation(forKey: "fade")
        root.removeAllAnimations()
        child.openPeachDestroy()
        CATransaction.commit()

        XCTAssertEqual(HostCommitCapture.shared.commits.count, 2)
        XCTAssertEqual(CATransaction.lastCommitSequence, 2)

        let expectedSecond = OPCommitEncoder.encode(sequence: 2, ops: [
            .setLayer(id: 2, fields: [
                OPCommitFieldValue(field: UInt16(OP_FIELD_OPACITY), value: .f64(0.25)),
            ]),
            .remove(id: 2),
            .removeAnimation(id: 2, key: "fade"),
            .removeAnimation(id: 1, key: ""),
            .destroy(id: 2),
        ])
        XCTAssertEqual(HostCommitCapture.shared.commits[1], expectedSecond)
    }

    func testDrawInContextEmitsVectorContentAndShadowPath() {
        final class DrawingLayer: CALayer {
            override func draw(in ctx: CGContext) {
                ctx.setFillColor(CGColor(srgbRed: 0, green: 1, blue: 0, alpha: 1))
                ctx.fill(CGRect(x: 0, y: 0, width: 20, height: 10))
            }
        }

        CATransaction.begin()
        let layer = DrawingLayer()
        layer.bounds = CGRect(x: 0, y: 0, width: 20, height: 10)
        layer.shadowPath = CGPath(rect: CGRect(x: 0, y: 0, width: 20, height: 10), transform: nil)
        layer.setNeedsDisplay()
        CATransaction.commit()

        XCTAssertEqual(HostCommitCapture.shared.commits.count, 1)
        let bytes = HostCommitCapture.shared.commits[0]
        // Header magic 'OPCM' and op_count == 3 (CREATE, SET_LAYER, SET_CONTENT)
        XCTAssertEqual(Array(bytes[0..<4]), [0x4F, 0x50, 0x43, 0x4D])
        XCTAssertEqual(bytes[16], 3)
    }
}
