import CoreGraphics
import Foundation
internal import OpenPeachCommit

// MARK: - Commit Wire Model (mirrors op_commit.h)

public enum OPCommitValue: Equatable, Sendable {
    case u32(UInt32)
    case f64(Double)
    case vec2(Double, Double)
    case rect(Double, Double, Double, Double)
    case color(Double, Double, Double, Double)
    case transform3D([Double])
    case bytes([UInt8])

    public var valueType: UInt8 {
        switch self {
        case .u32: return UInt8(OP_VT_U32)
        case .f64: return UInt8(OP_VT_F64)
        case .vec2: return UInt8(OP_VT_VEC2)
        case .rect: return UInt8(OP_VT_RECT)
        case .color: return UInt8(OP_VT_COLOR)
        case .transform3D: return UInt8(OP_VT_TRANSFORM3D)
        case .bytes: return UInt8(OP_VT_BYTES)
        }
    }

    public static func fromColor(_ color: CGColor?) -> OPCommitValue {
        guard let color else { return .color(0, 0, 0, 0) }
        let rgba = color.extendedSRGBComponents
        return .color(rgba[0], rgba[1], rgba[2], rgba[3])
    }

    public static func fromPoint(_ point: CGPoint) -> OPCommitValue {
        .vec2(Double(point.x), Double(point.y))
    }

    public static func fromSize(_ size: CGSize) -> OPCommitValue {
        .vec2(Double(size.width), Double(size.height))
    }

    public static func fromRect(_ rect: CGRect) -> OPCommitValue {
        .rect(Double(rect.origin.x), Double(rect.origin.y), Double(rect.size.width), Double(rect.size.height))
    }

    public static func fromTransform3D(_ transform: CATransform3D) -> OPCommitValue {
        .transform3D(transform.openPeachComponents)
    }
}

public struct OPCommitFieldValue: Equatable, Sendable {
    public var field: UInt16
    public var value: OPCommitValue

    public init(field: UInt16, value: OPCommitValue) {
        self.field = field
        self.value = value
    }
}

public struct OPCommitTextRun: Equatable, Sendable {
    public var text: String
    public var fontFamily: String
    public var fontSize: Double
    public var fontWeight: Double
    public var fontTraits: UInt32
    public var color: (Double, Double, Double, Double)
    public var kern: Double
    public var underlineStyle: UInt32
    public var strikethroughStyle: UInt32
    public var baselineOffset: Double

    public init(
        text: String,
        fontFamily: String = "",
        fontSize: Double = 17,
        fontWeight: Double = 0,
        fontTraits: UInt32 = 0,
        color: (Double, Double, Double, Double) = (0, 0, 0, 1),
        kern: Double = 0,
        underlineStyle: UInt32 = 0,
        strikethroughStyle: UInt32 = 0,
        baselineOffset: Double = 0
    ) {
        self.text = text
        self.fontFamily = fontFamily
        self.fontSize = fontSize
        self.fontWeight = fontWeight
        self.fontTraits = fontTraits
        self.color = color
        self.kern = kern
        self.underlineStyle = underlineStyle
        self.strikethroughStyle = strikethroughStyle
        self.baselineOffset = baselineOffset
    }

    public static func == (lhs: OPCommitTextRun, rhs: OPCommitTextRun) -> Bool {
        lhs.text == rhs.text
            && lhs.fontFamily == rhs.fontFamily
            && lhs.fontSize == rhs.fontSize
            && lhs.fontWeight == rhs.fontWeight
            && lhs.fontTraits == rhs.fontTraits
            && lhs.color.0 == rhs.color.0 && lhs.color.1 == rhs.color.1
            && lhs.color.2 == rhs.color.2 && lhs.color.3 == rhs.color.3
            && lhs.kern == rhs.kern
            && lhs.underlineStyle == rhs.underlineStyle
            && lhs.strikethroughStyle == rhs.strikethroughStyle
            && lhs.baselineOffset == rhs.baselineOffset
    }
}

public struct OPCommitText: Equatable, Sendable {
    public var alignment: UInt32
    public var lineBreakMode: UInt32
    public var numberOfLines: UInt32
    public var lineSpacing: Double
    public var minimumLineHeight: Double
    public var maximumLineHeight: Double
    public var lineHeightMultiple: Double
    public var runs: [OPCommitTextRun]

    public init(
        alignment: UInt32 = 4, // OP_TEXT_ALIGN_NATURAL
        lineBreakMode: UInt32 = 4, // OP_LINE_BREAK_TRUNCATE_TAIL
        numberOfLines: UInt32 = 1,
        lineSpacing: Double = 0,
        minimumLineHeight: Double = 0,
        maximumLineHeight: Double = 0,
        lineHeightMultiple: Double = 0,
        runs: [OPCommitTextRun] = []
    ) {
        self.alignment = alignment
        self.lineBreakMode = lineBreakMode
        self.numberOfLines = numberOfLines
        self.lineSpacing = lineSpacing
        self.minimumLineHeight = minimumLineHeight
        self.maximumLineHeight = maximumLineHeight
        self.lineHeightMultiple = lineHeightMultiple
        self.runs = runs
    }
}

public struct OPCommitGradient: Equatable, Sendable {
    public enum Geometry: Equatable, Sendable {
        case linear(start: CGPoint, end: CGPoint)
        case radial(center: CGPoint, startRadius: Double, endRadius: Double)
    }

    public struct Stop: Equatable, Sendable {
        public var location: Double
        public var color: (Double, Double, Double, Double)

        public init(location: Double, color: (Double, Double, Double, Double)) {
            self.location = location
            self.color = color
        }

        public static func == (lhs: Stop, rhs: Stop) -> Bool {
            lhs.location == rhs.location && lhs.color == rhs.color
        }
    }

    public var geometry: Geometry
    /// Ascending by location.
    public var stops: [Stop]

    public init(geometry: Geometry, stops: [Stop]) {
        self.geometry = geometry
        self.stops = stops
    }
}

public enum OPCommitVectorCommand: Equatable {
    case save
    case restore
    case transform(a: Double, b: Double, c: Double, d: Double, tx: Double, ty: Double)
    case clipPath(path: CGPath, fillRule: CGPathFillRule, inverse: Bool)
    case setOpacity(Double)
    case setBlendMode(UInt32)
    case fillPath(path: CGPath, color: (Double, Double, Double, Double), fillRule: CGPathFillRule)
    case strokePath(
        path: CGPath,
        color: (Double, Double, Double, Double),
        lineWidth: Double,
        lineCap: CGLineCap,
        lineJoin: CGLineJoin,
        miterLimit: Double,
        dashPhase: Double,
        dashes: [Double]
    )
    case drawText(rect: CGRect, text: OPCommitText)
    case drawImage(imageId: UInt32, renderingMode: UInt32, tint: (Double, Double, Double, Double), rect: CGRect)
    case saveLayer(opacity: Double, blendMode: UInt32)
    case fillGradient(path: CGPath, gradient: OPCommitGradient, fillRule: CGPathFillRule)

    public static func == (lhs: OPCommitVectorCommand, rhs: OPCommitVectorCommand) -> Bool {
        switch (lhs, rhs) {
        case (.save, .save), (.restore, .restore):
            return true
        case let (.transform(a1, b1, c1, d1, tx1, ty1), .transform(a2, b2, c2, d2, tx2, ty2)):
            return a1 == a2 && b1 == b2 && c1 == c2 && d1 == d2 && tx1 == tx2 && ty1 == ty2
        case let (.clipPath(p1, r1, i1), .clipPath(p2, r2, i2)):
            return p1 == p2 && r1 == r2 && i1 == i2
        case let (.setOpacity(a), .setOpacity(b)):
            return a == b
        case let (.setBlendMode(a), .setBlendMode(b)):
            return a == b
        case let (.fillPath(p1, c1, r1), .fillPath(p2, c2, r2)):
            return p1 == p2 && r1 == r2 && c1.0 == c2.0 && c1.1 == c2.1 && c1.2 == c2.2 && c1.3 == c2.3
        case let (.strokePath(p1, c1, lw1, lc1, lj1, ml1, dp1, ds1), .strokePath(p2, c2, lw2, lc2, lj2, ml2, dp2, ds2)):
            return p1 == p2 && lw1 == lw2 && lc1 == lc2 && lj1 == lj2 && ml1 == ml2 && dp1 == dp2 && ds1 == ds2
                && c1.0 == c2.0 && c1.1 == c2.1 && c1.2 == c2.2 && c1.3 == c2.3
        case let (.drawText(r1, t1), .drawText(r2, t2)):
            return r1 == r2 && t1 == t2
        case let (.drawImage(id1, m1, t1, r1), .drawImage(id2, m2, t2, r2)):
            return id1 == id2 && m1 == m2 && r1 == r2 && t1.0 == t2.0 && t1.1 == t2.1 && t1.2 == t2.2 && t1.3 == t2.3
        case let (.saveLayer(o1, b1), .saveLayer(o2, b2)):
            return o1 == o2 && b1 == b2
        case let (.fillGradient(p1, g1, r1), .fillGradient(p2, g2, r2)):
            return p1 == p2 && g1 == g2 && r1 == r2
        default:
            return false
        }
    }
}

public enum OPCommitContent: Equatable {
    case none
    case text(OPCommitText)
    case image(imageId: UInt32, renderingMode: UInt32, tint: (Double, Double, Double, Double))
    case path(OPShape)
    case vector([OPShape])
    case canvas([OPCommitVectorCommand])

    public static func == (lhs: OPCommitContent, rhs: OPCommitContent) -> Bool {
        switch (lhs, rhs) {
        case (.none, .none):
            return true
        case let (.text(a), .text(b)):
            return a == b
        case let (.image(id1, m1, t1), .image(id2, m2, t2)):
            return id1 == id2 && m1 == m2 && t1.0 == t2.0 && t1.1 == t2.1 && t1.2 == t2.2 && t1.3 == t2.3
        case let (.path(a), .path(b)):
            return a == b
        case let (.vector(a), .vector(b)):
            return a == b
        case let (.canvas(a), .canvas(b)):
            return a == b
        default:
            return false
        }
    }
}

public struct OPCommitKeyframes: Equatable, Sendable {
    public var values: [OPCommitValue]
    public var keyTimes: [Double]?
    public var timings: [(Double, Double, Double, Double)]

    public init(
        values: [OPCommitValue],
        keyTimes: [Double]? = nil,
        timings: [(Double, Double, Double, Double)] = []
    ) {
        self.values = values
        self.keyTimes = keyTimes
        self.timings = timings
    }

    public static func == (lhs: OPCommitKeyframes, rhs: OPCommitKeyframes) -> Bool {
        guard lhs.values == rhs.values, lhs.keyTimes == rhs.keyTimes, lhs.timings.count == rhs.timings.count else {
            return false
        }
        for (a, b) in zip(lhs.timings, rhs.timings) {
            if a.0 != b.0 || a.1 != b.1 || a.2 != b.2 || a.3 != b.3 { return false }
        }
        return true
    }
}

public struct OPCommitAnimation: Equatable, Sendable {
    public var layerId: UInt32
    public var key: String
    public var field: UInt16
    public var component: UInt8
    public var kind: UInt8
    /// Behaviour bits only (AUTOREVERSES, ADDITIVE, CUMULATIVE, REMOVED_ON_COMPLETION).
    /// `HAS_*` bits are derived from the present `from`/`to`/`by`/`keyTimes` fields during encoding.
    public var flags: UInt32
    public var fillMode: UInt32
    public var calculationMode: UInt32
    public var beginTime: Double
    public var duration: Double
    public var speed: Double
    public var timeOffset: Double
    public var repeatCount: Double
    public var repeatDuration: Double
    public var timing: (Double, Double, Double, Double)
    public var spring: (Double, Double, Double, Double)
    public var from: OPCommitValue?
    public var to: OPCommitValue?
    public var by: OPCommitValue?
    public var keyframes: OPCommitKeyframes?

    public init(
        layerId: UInt32,
        key: String,
        field: UInt16,
        component: UInt8,
        kind: UInt8,
        flags: UInt32,
        fillMode: UInt32,
        calculationMode: UInt32,
        beginTime: Double,
        duration: Double,
        speed: Double,
        timeOffset: Double,
        repeatCount: Double,
        repeatDuration: Double,
        timing: (Double, Double, Double, Double),
        spring: (Double, Double, Double, Double),
        from: OPCommitValue? = nil,
        to: OPCommitValue? = nil,
        by: OPCommitValue? = nil,
        keyframes: OPCommitKeyframes? = nil
    ) {
        self.layerId = layerId
        self.key = key
        self.field = field
        self.component = component
        self.kind = kind
        self.flags = flags
        self.fillMode = fillMode
        self.calculationMode = calculationMode
        self.beginTime = beginTime
        self.duration = duration
        self.speed = speed
        self.timeOffset = timeOffset
        self.repeatCount = repeatCount
        self.repeatDuration = repeatDuration
        self.timing = timing
        self.spring = spring
        self.from = from
        self.to = to
        self.by = by
        self.keyframes = keyframes
    }

    public static func == (lhs: OPCommitAnimation, rhs: OPCommitAnimation) -> Bool {
        lhs.layerId == rhs.layerId
            && lhs.key == rhs.key
            && lhs.field == rhs.field
            && lhs.component == rhs.component
            && lhs.kind == rhs.kind
            && lhs.flags == rhs.flags
            && lhs.fillMode == rhs.fillMode
            && lhs.calculationMode == rhs.calculationMode
            && lhs.beginTime == rhs.beginTime
            && lhs.duration == rhs.duration
            && lhs.speed == rhs.speed
            && lhs.timeOffset == rhs.timeOffset
            && lhs.repeatCount == rhs.repeatCount
            && lhs.repeatDuration == rhs.repeatDuration
            && lhs.timing.0 == rhs.timing.0 && lhs.timing.1 == rhs.timing.1
            && lhs.timing.2 == rhs.timing.2 && lhs.timing.3 == rhs.timing.3
            && lhs.spring.0 == rhs.spring.0 && lhs.spring.1 == rhs.spring.1
            && lhs.spring.2 == rhs.spring.2 && lhs.spring.3 == rhs.spring.3
            && lhs.from == rhs.from
            && lhs.to == rhs.to
            && lhs.by == rhs.by
            && lhs.keyframes == rhs.keyframes
    }
}

public enum OPCommitOp: Equatable {
    case create(id: UInt32, kind: UInt32)
    case destroy(id: UInt32)
    case insert(parent: UInt32, id: UInt32, index: UInt32)
    case remove(id: UInt32)
    case setLayer(id: UInt32, fields: [OPCommitFieldValue])
    case setContent(id: UInt32, content: OPCommitContent)
    case addAnimation(OPCommitAnimation)
    case removeAnimation(id: UInt32, key: String)
}

// MARK: - Little-Endian Binary Writer (op_commit.h v1.0)

public enum OPCommitEncoder {
    private struct ByteWriter {
        var bytes: [UInt8] = []

        init(capacity: Int = 256) {
            bytes.reserveCapacity(capacity)
        }

        mutating func u8(_ value: UInt8) {
            bytes.append(value)
        }

        mutating func u16(_ value: UInt16) {
            let le = value.littleEndian
            bytes.append(UInt8(truncatingIfNeeded: le))
            bytes.append(UInt8(truncatingIfNeeded: le >> 8))
        }

        mutating func u32(_ value: UInt32) {
            let le = value.littleEndian
            bytes.append(UInt8(truncatingIfNeeded: le))
            bytes.append(UInt8(truncatingIfNeeded: le >> 8))
            bytes.append(UInt8(truncatingIfNeeded: le >> 16))
            bytes.append(UInt8(truncatingIfNeeded: le >> 24))
        }

        mutating func f64(_ value: Double) {
            let bits = value.bitPattern.littleEndian
            bytes.append(UInt8(truncatingIfNeeded: bits))
            bytes.append(UInt8(truncatingIfNeeded: bits >> 8))
            bytes.append(UInt8(truncatingIfNeeded: bits >> 16))
            bytes.append(UInt8(truncatingIfNeeded: bits >> 24))
            bytes.append(UInt8(truncatingIfNeeded: bits >> 32))
            bytes.append(UInt8(truncatingIfNeeded: bits >> 40))
            bytes.append(UInt8(truncatingIfNeeded: bits >> 48))
            bytes.append(UInt8(truncatingIfNeeded: bits >> 56))
        }

        mutating func raw(_ data: [UInt8]) {
            bytes.append(contentsOf: data)
        }

        mutating func pad() {
            let rem = bytes.count & 3
            if rem != 0 {
                for _ in 0..<(4 - rem) {
                    bytes.append(0)
                }
            }
        }

        mutating func patchU16(at offset: Int, _ value: UInt16) {
            let le = value.littleEndian
            bytes[offset] = UInt8(truncatingIfNeeded: le)
            bytes[offset + 1] = UInt8(truncatingIfNeeded: le >> 8)
        }

        mutating func patchU32(at offset: Int, _ value: UInt32) {
            let le = value.littleEndian
            bytes[offset] = UInt8(truncatingIfNeeded: le)
            bytes[offset + 1] = UInt8(truncatingIfNeeded: le >> 8)
            bytes[offset + 2] = UInt8(truncatingIfNeeded: le >> 16)
            bytes[offset + 3] = UInt8(truncatingIfNeeded: le >> 24)
        }

        mutating func string(_ value: String) {
            let utf8 = Array(value.utf8)
            u32(UInt32(utf8.count))
            raw(utf8)
            pad()
        }

        mutating func quad(_ q: (Double, Double, Double, Double)) {
            f64(q.0)
            f64(q.1)
            f64(q.2)
            f64(q.3)
        }

        mutating func value(_ value: OPCommitValue) {
            switch value {
            case let .u32(v):
                u32(v)
            case let .f64(v):
                f64(v)
            case let .vec2(x, y):
                f64(x)
                f64(y)
            case let .rect(x, y, w, h):
                f64(x)
                f64(y)
                f64(w)
                f64(h)
            case let .color(r, g, b, a):
                f64(r)
                f64(g)
                f64(b)
                f64(a)
            case let .transform3D(components):
                precondition(components.count == 16, "OP_VT_TRANSFORM3D requires 16 components")
                for c in components { f64(c) }
            case let .bytes(data):
                u32(UInt32(data.count))
                raw(data)
                pad()
            }
        }

        mutating func typedValue(_ value: OPCommitValue) {
            u32(UInt32(value.valueType))
            self.value(value)
        }

        mutating func path(_ path: CGPath) {
            u32(UInt32(path.elements.count))
            for element in path.elements {
                u32(UInt32(element.type.rawValue))
                for point in element.points {
                    f64(Double(point.x))
                    f64(Double(point.y))
                }
            }
        }

        mutating func shape(_ shape: OPShape) {
            path(shape.path)
            let fill = shape.fillColor?.extendedSRGBComponents ?? [0, 0, 0, 0]
            quad((fill[0], fill[1], fill[2], fill[3]))
            let stroke = shape.strokeColor?.extendedSRGBComponents ?? [0, 0, 0, 0]
            quad((stroke[0], stroke[1], stroke[2], stroke[3]))
            f64(Double(shape.lineWidth))
            u32(UInt32(shape.fillRule.rawValue))
            u32(UInt32(shape.lineCap.rawValue))
            u32(UInt32(shape.lineJoin.rawValue))
            f64(Double(shape.miterLimit))
            f64(Double(shape.strokeStart))
            f64(Double(shape.strokeEnd))
            f64(Double(shape.lineDashPhase))
            u32(UInt32(shape.lineDashPattern.count))
            for dash in shape.lineDashPattern {
                f64(Double(dash))
            }
        }

        mutating func text(_ text: OPCommitText) {
            u32(text.alignment)
            u32(text.lineBreakMode)
            u32(text.numberOfLines)
            u32(UInt32(text.runs.count))
            f64(text.lineSpacing)
            f64(text.minimumLineHeight)
            f64(text.maximumLineHeight)
            f64(text.lineHeightMultiple)
            for run in text.runs {
                string(run.text)
                string(run.fontFamily)
                f64(run.fontSize)
                f64(run.fontWeight)
                u32(run.fontTraits)
                quad(run.color)
                f64(run.kern)
                u32(run.underlineStyle)
                u32(run.strikethroughStyle)
                f64(run.baselineOffset)
            }
        }

        mutating func vectorCommand(_ cmd: OPCommitVectorCommand) {
            switch cmd {
            case .save:
                u32(UInt32(OP_VCMD_SAVE))
            case .restore:
                u32(UInt32(OP_VCMD_RESTORE))
            case let .transform(a, b, c, d, tx, ty):
                u32(UInt32(OP_VCMD_TRANSFORM))
                f64(a); f64(b); f64(c); f64(d); f64(tx); f64(ty)
            case let .clipPath(clipPath, fillRule, inverse):
                u32(UInt32(OP_VCMD_CLIP_PATH))
                u32(UInt32(fillRule.rawValue))
                u32(inverse ? UInt32(OP_CLIP_FLAG_INVERSE) : 0)
                path(clipPath)
            case let .setOpacity(opacity):
                u32(UInt32(OP_VCMD_SET_OPACITY))
                f64(opacity)
            case let .setBlendMode(blendMode):
                u32(UInt32(OP_VCMD_SET_BLEND_MODE))
                u32(blendMode)
            case let .fillPath(fillPath, color, fillRule):
                u32(UInt32(OP_VCMD_FILL_PATH))
                quad(color)
                u32(UInt32(fillRule.rawValue))
                path(fillPath)
            case let .strokePath(strokePath, color, lineWidth, lineCap, lineJoin, miterLimit, dashPhase, dashes):
                u32(UInt32(OP_VCMD_STROKE_PATH))
                quad(color)
                f64(lineWidth)
                u32(UInt32(lineCap.rawValue))
                u32(UInt32(lineJoin.rawValue))
                f64(miterLimit)
                f64(dashPhase)
                u32(UInt32(dashes.count))
                for d in dashes {
                    f64(d)
                }
                path(strokePath)
            case let .drawText(rect, commitText):
                u32(UInt32(OP_VCMD_DRAW_TEXT))
                quad((Double(rect.origin.x), Double(rect.origin.y), Double(rect.size.width), Double(rect.size.height)))
                text(commitText)
            case let .drawImage(imageId, renderingMode, tint, rect):
                u32(UInt32(OP_VCMD_DRAW_IMAGE))
                u32(imageId)
                u32(renderingMode)
                quad(tint)
                quad((Double(rect.origin.x), Double(rect.origin.y), Double(rect.size.width), Double(rect.size.height)))
            case let .saveLayer(opacity, blendMode):
                u32(UInt32(OP_VCMD_SAVE_LAYER))
                f64(opacity)
                u32(blendMode)
            case let .fillGradient(fillPath, gradient, fillRule):
                u32(UInt32(OP_VCMD_FILL_GRADIENT))
                switch gradient.geometry {
                case let .linear(start, end):
                    u32(UInt32(OP_GRADIENT_LINEAR))
                    quad((Double(start.x), Double(start.y), Double(end.x), Double(end.y)))
                case let .radial(center, startRadius, endRadius):
                    u32(UInt32(OP_GRADIENT_RADIAL))
                    quad((Double(center.x), Double(center.y), startRadius, endRadius))
                }
                u32(UInt32(fillRule.rawValue))
                u32(UInt32(gradient.stops.count))
                for stop in gradient.stops {
                    f64(stop.location)
                    quad(stop.color)
                }
                path(fillPath)
            }
        }

        mutating func opPayload(_ op: OPCommitOp) -> UInt16 {
            switch op {
            case let .create(id, kind):
                u32(id)
                u32(kind)
                return UInt16(OP_CODE_CREATE)

            case let .destroy(id):
                u32(id)
                return UInt16(OP_CODE_DESTROY)

            case let .insert(parent, id, index):
                u32(parent)
                u32(id)
                u32(index)
                return UInt16(OP_CODE_INSERT)

            case let .remove(id):
                u32(id)
                return UInt16(OP_CODE_REMOVE)

            case let .setLayer(id, fields):
                u32(id)
                u32(UInt32(fields.count))
                for entry in fields {
                    u16(entry.field)
                    u8(entry.value.valueType)
                    u8(0)
                    value(entry.value)
                }
                return UInt16(OP_CODE_SET_LAYER)

            case let .setContent(id, content):
                u32(id)
                switch content {
                case .none:
                    u32(UInt32(OP_CONTENT_NONE))
                case let .text(commitText):
                    u32(UInt32(OP_CONTENT_TEXT))
                    text(commitText)
                case let .image(imageId, renderingMode, tint):
                    u32(UInt32(OP_CONTENT_IMAGE))
                    u32(imageId)
                    u32(renderingMode)
                    quad(tint)
                case let .path(commitShape):
                    u32(UInt32(OP_CONTENT_PATH))
                    shape(commitShape)
                case let .vector(shapes):
                    u32(UInt32(OP_CONTENT_VECTOR))
                    u32(UInt32(shapes.count))
                    for item in shapes {
                        shape(item)
                    }
                case let .canvas(commands):
                    u32(UInt32(OP_CONTENT_CANVAS))
                    u32(UInt32(commands.count))
                    for cmd in commands {
                        vectorCommand(cmd)
                    }
                }
                return UInt16(OP_CODE_SET_CONTENT)

            case let .addAnimation(anim):
                var flags = anim.flags
                if anim.from != nil { flags |= UInt32(OP_ANIM_FLAG_HAS_FROM) }
                if anim.to != nil { flags |= UInt32(OP_ANIM_FLAG_HAS_TO) }
                if anim.by != nil { flags |= UInt32(OP_ANIM_FLAG_HAS_BY) }
                if anim.keyframes?.keyTimes != nil { flags |= UInt32(OP_ANIM_FLAG_HAS_KEY_TIMES) }

                u32(anim.layerId)
                string(anim.key)
                u16(anim.field)
                u8(anim.component)
                u8(anim.kind)
                u32(flags)
                u32(anim.fillMode)
                u32(anim.calculationMode)
                f64(anim.beginTime)
                f64(anim.duration)
                f64(anim.speed)
                f64(anim.timeOffset)
                f64(anim.repeatCount)
                f64(anim.repeatDuration)
                quad(anim.timing)
                quad(anim.spring)

                if let keyframes = anim.keyframes {
                    u32(UInt32(keyframes.values.count))
                    for v in keyframes.values { typedValue(v) }
                    if let keyTimes = keyframes.keyTimes {
                        for t in keyTimes { f64(t) }
                    }
                    u32(UInt32(keyframes.timings.count))
                    for t in keyframes.timings { quad(t) }
                } else {
                    if let from = anim.from { typedValue(from) }
                    if let to = anim.to { typedValue(to) }
                    if let by = anim.by { typedValue(by) }
                }
                return UInt16(OP_CODE_ADD_ANIMATION)

            case let .removeAnimation(id, key):
                u32(id)
                string(key)
                return UInt16(OP_CODE_REMOVE_ANIMATION)
            }
        }
    }

    public static func encode(sequence: UInt32, ops: [OPCommitOp]) -> [UInt8] {
        var writer = ByteWriter(capacity: Int(OP_COMMIT_HEADER_SIZE) + ops.count * 32)
        writer.u32(UInt32(OP_COMMIT_MAGIC))
        writer.u16(UInt16(OP_COMMIT_VERSION_MAJOR))
        writer.u16(UInt16(OP_COMMIT_VERSION_MINOR))
        writer.u32(UInt32(OP_COMMIT_HEADER_SIZE))
        writer.u32(0) // byte_length placeholder
        writer.u32(UInt32(ops.count))
        writer.u32(sequence)

        for op in ops {
            let recordStart = writer.bytes.count
            writer.u16(0) // opcode placeholder
            writer.u16(0) // flags = 0
            writer.u32(0) // record_length placeholder
            let opcode = writer.opPayload(op)
            writer.pad()
            let recordLength = UInt32(writer.bytes.count - recordStart)
            writer.patchU16(at: recordStart + Int(OP_COMMIT_RECORD_OFFSET_OPCODE), opcode)
            writer.patchU32(at: recordStart + Int(OP_COMMIT_RECORD_OFFSET_LENGTH), recordLength)
        }

        writer.patchU32(at: Int(OP_COMMIT_HEADER_OFFSET_BYTE_LENGTH), UInt32(writer.bytes.count))
        return writer.bytes
    }

    public static func encodePath(_ path: CGPath) -> [UInt8] {
        var writer = ByteWriter(capacity: 4 + path.elements.count * 24)
        writer.path(path)
        return writer.bytes
    }

    public static func encodeText(_ text: OPCommitText) -> [UInt8] {
        var writer = ByteWriter(capacity: 64 + text.runs.count * 96)
        writer.text(text)
        return writer.bytes
    }
}
