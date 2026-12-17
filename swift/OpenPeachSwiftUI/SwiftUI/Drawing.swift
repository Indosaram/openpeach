import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
#endif

// MARK: - Geometry & Drawing Primitives

public struct Angle: Equatable, Hashable, Comparable, Sendable {
    public var radians: Double

    public var degrees: Double {
        get { radians * 180.0 / Double.pi }
        set { radians = newValue * Double.pi / 180.0 }
    }

    public init() {
        self.radians = 0
    }

    public init(radians: Double) {
        self.radians = radians
    }

    public init(degrees: Double) {
        self.radians = degrees * Double.pi / 180.0
    }

    public static let zero = Angle(radians: 0)

    public static func degrees(_ degrees: Double) -> Angle {
        Angle(degrees: degrees)
    }

    public static func radians(_ radians: Double) -> Angle {
        Angle(radians: radians)
    }

    public static func < (lhs: Angle, rhs: Angle) -> Bool {
        lhs.radians < rhs.radians
    }

    public static func + (lhs: Angle, rhs: Angle) -> Angle {
        Angle(radians: lhs.radians + rhs.radians)
    }

    public static func - (lhs: Angle, rhs: Angle) -> Angle {
        Angle(radians: lhs.radians - rhs.radians)
    }
}

public struct UnitPoint: Equatable, Hashable, Sendable {
    public var x: CGFloat
    public var y: CGFloat

    public init(x: CGFloat = 0, y: CGFloat = 0) {
        self.x = x
        self.y = y
    }

    public static let zero = UnitPoint(x: 0, y: 0)
    public static let center = UnitPoint(x: 0.5, y: 0.5)
    public static let leading = UnitPoint(x: 0, y: 0.5)
    public static let trailing = UnitPoint(x: 1, y: 0.5)
    public static let top = UnitPoint(x: 0.5, y: 0)
    public static let bottom = UnitPoint(x: 0.5, y: 1)
    public static let topLeading = UnitPoint(x: 0, y: 0)
    public static let topTrailing = UnitPoint(x: 1, y: 0)
    public static let bottomLeading = UnitPoint(x: 0, y: 1)
    public static let bottomTrailing = UnitPoint(x: 1, y: 1)
}

#if os(WASI)
public enum CGLineCap: String, Equatable, Sendable {
    case butt
    case round
    case square
}

public enum CGLineJoin: String, Equatable, Sendable {
    case miter
    case round
    case bevel
}
#endif

private func openPeachLineCapString(_ cap: CGLineCap) -> String {
    switch cap {
    case .butt: return "butt"
    case .round: return "round"
    case .square: return "square"
    @unknown default: return "butt"
    }
}

private func openPeachLineJoinString(_ join: CGLineJoin) -> String {
    switch join {
    case .miter: return "miter"
    case .round: return "round"
    case .bevel: return "bevel"
    @unknown default: return "miter"
    }
}

public struct StrokeStyle: Equatable, Sendable {
    public var lineWidth: CGFloat
    public var lineCap: CGLineCap
    public var lineJoin: CGLineJoin
    public var miterLimit: CGFloat
    public var dash: [CGFloat]
    public var dashPhase: CGFloat

    public init(
        lineWidth: CGFloat = 1,
        lineCap: CGLineCap = .butt,
        lineJoin: CGLineJoin = .miter,
        miterLimit: CGFloat = 10,
        dash: [CGFloat] = [],
        dashPhase: CGFloat = 0
    ) {
        self.lineWidth = lineWidth
        self.lineCap = lineCap
        self.lineJoin = lineJoin
        self.miterLimit = miterLimit
        self.dash = dash
        self.dashPhase = dashPhase
    }

    internal func applyToPaint(_ paint: inout [String: Any]) {
        let lw = Double(lineWidth)
        paint["strokeWidth"] = lw.isFinite && lw >= 0 ? lw : 0
        paint["strokeLineCap"] = openPeachLineCapString(lineCap)
        paint["strokeLineJoin"] = openPeachLineJoinString(lineJoin)
        let ml = Double(miterLimit)
        if ml.isFinite && ml > 0 {
            paint["strokeMiterLimit"] = ml
        }
        if !dash.isEmpty {
            paint["strokeDashArray"] = dash.map { max(0.0, Double($0)) }
            let dp = Double(dashPhase)
            if dp.isFinite {
                paint["strokeDashOffset"] = dp
            }
        }
    }
}

public struct FillStyle: Equatable, Sendable {
    public var isEOFilled: Bool
    public var isAntialiased: Bool

    public init(eoFill: Bool = false, antialiased: Bool = true) {
        self.isEOFilled = eoFill
        self.isAntialiased = antialiased
    }
}

public struct Gradient: Equatable, Sendable {
    public struct Stop: Equatable, Sendable {
        public var color: Color
        public var location: CGFloat

        public init(color: Color, location: CGFloat) {
            self.color = color
            self.location = location
        }
    }

    public var stops: [Stop]

    public init(stops: [Stop]) {
        self.stops = stops
    }

    public init(colors: [Color]) {
        if colors.isEmpty {
            self.stops = []
        } else if colors.count == 1 {
            self.stops = [Stop(color: colors[0], location: 0)]
        } else {
            let denom = Double(colors.count - 1)
            self.stops = colors.enumerated().map { idx, c in
                Stop(color: c, location: CGFloat(Double(idx) / denom))
            }
        }
    }
}

public struct LinearGradient: ShapeStyle, View, Equatable, Sendable, OpenPeachSceneEmit {
    public typealias Body = Never
    public let gradient: Gradient
    public let startPoint: UnitPoint
    public let endPoint: UnitPoint

    public init(gradient: Gradient, startPoint: UnitPoint, endPoint: UnitPoint) {
        self.gradient = gradient
        self.startPoint = startPoint
        self.endPoint = endPoint
    }

    public init(colors: [Color], startPoint: UnitPoint, endPoint: UnitPoint) {
        self.gradient = Gradient(colors: colors)
        self.startPoint = startPoint
        self.endPoint = endPoint
    }

    public var body: Never { fatalError() }

    internal func toVectorPaintDictionary() -> [String: Any] {
        [
            "kind": "linearGradient",
            "x1": Double(startPoint.x),
            "y1": Double(startPoint.y),
            "x2": Double(endPoint.x),
            "y2": Double(endPoint.y),
            "units": "objectBoundingBox",
            "stops": gradient.stops.map { stop -> [String: Any] in
                ["offset": Double(stop.location), "color": stop.color.hex]
            }
        ]
    }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let size = context.proposedSize
        let w = max(0.0, Double(size.width))
        let h = max(0.0, Double(size.height))
        var ops: [[String: Any]] = []
        if w > 0 && h > 0 && !gradient.stops.isEmpty {
            ops.append([
                "type": "rect",
                "x": 0.0,
                "y": 0.0,
                "width": w,
                "height": h,
                "paint": ["fill": toVectorPaintDictionary()]
            ])
        }
        return OpenPeachSceneNode(
            type: "Canvas",
            style: OpenPeachStyle(width: w > 0 ? w : nil, height: h > 0 ? h : nil),
            meta: [
                "vectorDrawList": [
                    "viewBox": ["x": 0.0, "y": 0.0, "width": w, "height": h],
                    "ops": ops
                ]
            ]
        )
    }
}

public struct RadialGradient: ShapeStyle, View, Equatable, Sendable, OpenPeachSceneEmit {
    public typealias Body = Never
    public let gradient: Gradient
    public let center: UnitPoint
    public let startRadius: CGFloat
    public let endRadius: CGFloat

    public init(gradient: Gradient, center: UnitPoint, startRadius: CGFloat, endRadius: CGFloat) {
        self.gradient = gradient
        self.center = center
        self.startRadius = startRadius
        self.endRadius = endRadius
    }

    public var body: Never { fatalError() }

    internal func toVectorPaintDictionary() -> [String: Any] {
        [
            "kind": "radialGradient",
            "cx": Double(center.x),
            "cy": Double(center.y),
            "r": 0.5,
            "units": "objectBoundingBox",
            "stops": gradient.stops.map { stop -> [String: Any] in
                ["offset": Double(stop.location), "color": stop.color.hex]
            }
        ]
    }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let size = context.proposedSize
        let w = max(0.0, Double(size.width))
        let h = max(0.0, Double(size.height))
        var ops: [[String: Any]] = []
        if w > 0 && h > 0 && !gradient.stops.isEmpty {
            ops.append([
                "type": "rect",
                "x": 0.0,
                "y": 0.0,
                "width": w,
                "height": h,
                "paint": ["fill": toVectorPaintDictionary()]
            ])
        }
        return OpenPeachSceneNode(
            type: "Canvas",
            style: OpenPeachStyle(width: w > 0 ? w : nil, height: h > 0 ? h : nil),
            meta: [
                "vectorDrawList": [
                    "viewBox": ["x": 0.0, "y": 0.0, "width": w, "height": h],
                    "ops": ops
                ]
            ]
        )
    }
}

internal func openPeachShapeStyleToVectorPaint(_ style: Any) -> Any {
    if let color = style as? Color {
        return color.hex
    }
    if let lin = style as? LinearGradient {
        return lin.toVectorPaintDictionary()
    }
    if let rad = style as? RadialGradient {
        return rad.toVectorPaintDictionary()
    }
    return "#007AFF"
}

private func fmtNum(_ v: Double) -> String {
    if !v.isFinite { return "0" }
    let rounded = (v * 1000.0).rounded() / 1000.0
    if rounded == 0 { return "0" }
    if rounded.truncatingRemainder(dividingBy: 1.0) == 0 {
        return String(Int(rounded))
    }
    return String(rounded)
}

private func fmtNum(_ v: CGFloat) -> String {
    fmtNum(Double(v))
}

// MARK: - Path

public struct Path: Equatable, Sendable {
    private var commands: [String] = []
    private var minX: Double = .infinity
    private var minY: Double = .infinity
    private var maxX: Double = -.infinity
    private var maxY: Double = -.infinity
    private var currentPoint: CGPoint? = nil
    internal var trimStart: Double? = nil
    internal var trimEnd: Double? = nil

    public init() {}

    public init(_ callback: (inout Path) -> Void) {
        var p = Path()
        callback(&p)
        self = p
    }

    public init(_ rect: CGRect) {
        self.init()
        addRect(rect)
    }

    public init(roundedRect rect: CGRect, cornerSize: CGSize, style: RoundedCornerStyle = .continuous) {
        self.init()
        addRoundedRect(in: rect, cornerSize: cornerSize, style: style)
    }

    public init(roundedRect rect: CGRect, cornerRadius: CGFloat, style: RoundedCornerStyle = .continuous) {
        self.init()
        addRoundedRect(in: rect, cornerSize: CGSize(width: cornerRadius, height: cornerRadius), style: style)
    }

    public init(ellipseIn rect: CGRect) {
        self.init()
        addEllipse(in: rect)
    }

    public var isEmpty: Bool {
        commands.isEmpty
    }

    public var boundingRect: CGRect {
        guard !commands.isEmpty, minX.isFinite, minY.isFinite, maxX.isFinite, maxY.isFinite else {
            return .zero
        }
        return CGRect(
            x: minX,
            y: minY,
            width: max(0.0, maxX - minX),
            height: max(0.0, maxY - minY)
        )
    }

    public var svgPathString: String {
        commands.joined(separator: " ")
    }

    private mutating func recordPoint(_ x: Double, _ y: Double) {
        guard x.isFinite && y.isFinite else { return }
        if x < minX { minX = x }
        if y < minY { minY = y }
        if x > maxX { maxX = x }
        if y > maxY { maxY = y }
        currentPoint = CGPoint(x: x, y: y)
    }

    public mutating func move(to p: CGPoint) {
        let x = Double(p.x)
        let y = Double(p.y)
        guard x.isFinite && y.isFinite else { return }
        commands.append("M \(fmtNum(x)) \(fmtNum(y))")
        recordPoint(x, y)
    }

    public mutating func addLine(to p: CGPoint) {
        let x = Double(p.x)
        let y = Double(p.y)
        guard x.isFinite && y.isFinite else { return }
        if currentPoint == nil {
            move(to: p)
            return
        }
        commands.append("L \(fmtNum(x)) \(fmtNum(y))")
        recordPoint(x, y)
    }

    public mutating func addQuadCurve(to p: CGPoint, control cp: CGPoint) {
        let x = Double(p.x)
        let y = Double(p.y)
        let cx = Double(cp.x)
        let cy = Double(cp.y)
        guard x.isFinite && y.isFinite && cx.isFinite && cy.isFinite else { return }
        if currentPoint == nil {
            move(to: .zero)
        }
        commands.append("Q \(fmtNum(cx)) \(fmtNum(cy)) \(fmtNum(x)) \(fmtNum(y))")
        recordPoint(cx, cy)
        recordPoint(x, y)
    }

    public mutating func addCurve(to p: CGPoint, control1 cp1: CGPoint, control2 cp2: CGPoint) {
        let x = Double(p.x)
        let y = Double(p.y)
        let c1x = Double(cp1.x)
        let c1y = Double(cp1.y)
        let c2x = Double(cp2.x)
        let c2y = Double(cp2.y)
        guard x.isFinite && y.isFinite && c1x.isFinite && c1y.isFinite && c2x.isFinite && c2y.isFinite else { return }
        if currentPoint == nil {
            move(to: .zero)
        }
        commands.append(
            "C \(fmtNum(c1x)) \(fmtNum(c1y)) \(fmtNum(c2x)) \(fmtNum(c2y)) \(fmtNum(x)) \(fmtNum(y))"
        )
        recordPoint(c1x, c1y)
        recordPoint(c2x, c2y)
        recordPoint(x, y)
    }

    public mutating func addArc(
        center: CGPoint,
        radius: CGFloat,
        startAngle: Angle,
        endAngle: Angle,
        clockwise: Bool
    ) {
        let r = Double(radius)
        let cx = Double(center.x)
        let cy = Double(center.y)
        guard r.isFinite && r > 0 && cx.isFinite && cy.isFinite else { return }

        let startRad = startAngle.radians
        let endRad = endAngle.radians
        guard startRad.isFinite && endRad.isFinite else { return }

        let sx = cx + r * cos(startRad)
        let sy = cy + r * sin(startRad)
        if currentPoint == nil {
            move(to: CGPoint(x: sx, y: sy))
        } else {
            addLine(to: CGPoint(x: sx, y: sy))
        }

        // SwiftUI's addArc `clockwise: true` in flipped (y-down) coordinates means
        // visually counter-clockwise on screen (decreasing angle), while `clockwise: false`
        // sweeps in increasing angle (visually clockwise on screen).
        let sweepFlag = clockwise ? 0 : 1
        var delta = endRad - startRad
        if !clockwise {
            if delta < 0 { delta += 2.0 * Double.pi }
        } else {
            if delta > 0 { delta -= 2.0 * Double.pi }
        }
        let absDelta = abs(delta)

        if absDelta >= 2.0 * Double.pi - 1e-6 {
            let midRad = startRad + (clockwise ? -Double.pi : Double.pi)
            let mx = cx + r * cos(midRad)
            let my = cy + r * sin(midRad)
            commands.append("A \(fmtNum(r)) \(fmtNum(r)) 0 1 \(sweepFlag) \(fmtNum(mx)) \(fmtNum(my))")
            commands.append("A \(fmtNum(r)) \(fmtNum(r)) 0 1 \(sweepFlag) \(fmtNum(sx)) \(fmtNum(sy))")
            recordPoint(cx - r, cy - r)
            recordPoint(cx + r, cy + r)
            currentPoint = CGPoint(x: sx, y: sy)
            return
        }

        let ex = cx + r * cos(endRad)
        let ey = cy + r * sin(endRad)
        let largeArc = absDelta > Double.pi ? 1 : 0
        commands.append("A \(fmtNum(r)) \(fmtNum(r)) 0 \(largeArc) \(sweepFlag) \(fmtNum(ex)) \(fmtNum(ey))")
        recordPoint(sx, sy)
        recordPoint(ex, ey)
    }

    public mutating func addRect(_ rect: CGRect) {
        let w = Double(rect.width)
        let h = Double(rect.height)
        guard w.isFinite && h.isFinite && w > 0 && h > 0 else { return }
        let x = Double(rect.origin.x)
        let y = Double(rect.origin.y)
        guard x.isFinite && y.isFinite else { return }
        commands.append("M \(fmtNum(x)) \(fmtNum(y))")
        commands.append("L \(fmtNum(x + w)) \(fmtNum(y))")
        commands.append("L \(fmtNum(x + w)) \(fmtNum(y + h))")
        commands.append("L \(fmtNum(x)) \(fmtNum(y + h))")
        commands.append("Z")
        recordPoint(x, y)
        recordPoint(x + w, y + h)
    }

    public mutating func addEllipse(in rect: CGRect) {
        let w = Double(rect.width)
        let h = Double(rect.height)
        guard w.isFinite && h.isFinite && w > 0 && h > 0 else { return }
        let x = Double(rect.origin.x)
        let y = Double(rect.origin.y)
        guard x.isFinite && y.isFinite else { return }
        let rx = w / 2.0
        let ry = h / 2.0
        let cx = x + rx
        let cy = y + ry
        // Starts at 3 o'clock (cx + rx, cy) and sweeps clockwise in screen coordinates
        // so trim(from: 0, to: 0.75) covers BR, BL, TL quadrants and leaves TR empty.
        commands.append("M \(fmtNum(cx + rx)) \(fmtNum(cy))")
        commands.append("A \(fmtNum(rx)) \(fmtNum(ry)) 0 1 1 \(fmtNum(cx - rx)) \(fmtNum(cy))")
        commands.append("A \(fmtNum(rx)) \(fmtNum(ry)) 0 1 1 \(fmtNum(cx + rx)) \(fmtNum(cy))")
        commands.append("Z")
        recordPoint(x, y)
        recordPoint(x + w, y + h)
    }

    public mutating func addRoundedRect(in rect: CGRect, cornerSize: CGSize, style: RoundedCornerStyle = .continuous) {
        let w = Double(rect.width)
        let h = Double(rect.height)
        guard w.isFinite && h.isFinite && w > 0 && h > 0 else { return }
        let x = Double(rect.origin.x)
        let y = Double(rect.origin.y)
        guard x.isFinite && y.isFinite else { return }
        let rx = min(max(0.0, Double(cornerSize.width)), w / 2.0)
        let ry = min(max(0.0, Double(cornerSize.height)), h / 2.0)
        if rx <= 0 || ry <= 0 {
            addRect(rect)
            return
        }
        if style == .continuous && rx == ry {
            addSwiftUIContinuousRoundedRect(x: x, y: y, w: w, h: h, r: rx)
            return
        }
        commands.append("M \(fmtNum(x + rx)) \(fmtNum(y))")
        commands.append("L \(fmtNum(x + w - rx)) \(fmtNum(y))")
        commands.append("A \(fmtNum(rx)) \(fmtNum(ry)) 0 0 1 \(fmtNum(x + w)) \(fmtNum(y + ry))")
        commands.append("L \(fmtNum(x + w)) \(fmtNum(y + h - ry))")
        commands.append("A \(fmtNum(rx)) \(fmtNum(ry)) 0 0 1 \(fmtNum(x + w - rx)) \(fmtNum(y + h))")
        commands.append("L \(fmtNum(x + rx)) \(fmtNum(y + h))")
        commands.append("A \(fmtNum(rx)) \(fmtNum(ry)) 0 0 1 \(fmtNum(x)) \(fmtNum(y + h - ry))")
        commands.append("L \(fmtNum(x)) \(fmtNum(y + ry))")
        commands.append("A \(fmtNum(rx)) \(fmtNum(ry)) 0 0 1 \(fmtNum(x + rx)) \(fmtNum(y))")
        commands.append("Z")
        recordPoint(x, y)
        recordPoint(x + w, y + h)
    }

    public mutating func closeSubpath() {
        guard !commands.isEmpty else { return }
        commands.append("Z")
    }

    /// SwiftUI's `RoundedCornerStyle.continuous` outline, mirrored from
    /// packages/core/src/skia-renderer.ts `swiftUIContinuousRoundedRectCommands` (measured from
    /// iOS 27.2 `RoundedRectangle(style: .continuous).path(in:)` dumps; see the source there).
    private mutating func addSwiftUIContinuousRoundedRect(x: Double, y: Double, w: Double, h: Double, r: Double) {
        let edge = Double(Float(1.528665))
        let fullLead = (Double(Float(1.08849)), Double(Float(0.868407)))
        let shortLead = (Double(Float(0.96)), Double(Float(0.82)))
        let ax = Double(Float(0.631494)), ay = Double(Float(0.0749114))
        let bx = Double(Float(0.372824)), by = Double(Float(0.16906))
        func lead(_ side: Double) -> (Double, Double, Double) {
            let e = min(edge * r, side / 2.0) / r
            let t = (e - 1.0) / (edge - 1.0)
            return (e, shortLead.0 + t * (fullLead.0 - shortLead.0), shortLead.1 + t * (fullLead.1 - shortLead.1))
        }
        let corners: [(Double, Double, Double, Double, Double, Double, Double, Double)] = [
            (x + w, y + h, 0, 1, -1, 0, h, w),
            (x, y + h, -1, 0, 0, -1, w, h),
            (x, y, 0, -1, 1, 0, h, w),
            (x + w, y, 1, 0, 0, 1, w, h),
        ]
        commands.append("M \(fmtNum(x + w)) \(fmtNum(y + h / 2.0))")
        for c in corners {
            func at(_ a: Double, _ b: Double) -> String {
                "\(fmtNum(c.0 - a * r * c.2 + b * r * c.4)) \(fmtNum(c.1 - a * r * c.3 + b * r * c.5))"
            }
            let (ei, c1i, c2i) = lead(c.6)
            let (eo, c1o, c2o) = lead(c.7)
            commands.append("L \(at(ei, 0))")
            commands.append("C \(at(c1i, 0)) \(at(c2i, 0)) \(at(ax, ay))")
            commands.append("C \(at(bx, by)) \(at(by, bx)) \(at(ay, ax))")
            commands.append("C \(at(0, c2o)) \(at(0, c1o)) \(at(0, eo))")
        }
        commands.append("Z")
        recordPoint(x, y)
        recordPoint(x + w, y + h)
    }

    public mutating func addPath(_ other: Path) {
        guard !other.commands.isEmpty else { return }
        commands.append(contentsOf: other.commands)
        if other.minX < minX { minX = other.minX }
        if other.minY < minY { minY = other.minY }
        if other.maxX > maxX { maxX = other.maxX }
        if other.maxY > maxY { maxY = other.maxY }
        currentPoint = other.currentPoint
    }

    public func trimmedPath(from: CGFloat, to: CGFloat) -> Path {
        var copy = self
        let startVal = max(0.0, min(1.0, Double(from)))
        let endVal = max(0.0, min(1.0, Double(to)))
        copy.trimStart = startVal
        copy.trimEnd = endVal
        return copy
    }
}

extension Path: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public var body: Never { fatalError() }

    public func fill<S: ShapeStyle>(_ content: S, style: FillStyle = FillStyle()) -> FilledPath {
        FilledPath(path: self, paint: openPeachShapeStyleToVectorPaint(content), fillStyle: style)
    }

    public func fill(_ color: Color, style: FillStyle = FillStyle()) -> FilledPath {
        FilledPath(path: self, paint: color.hex, fillStyle: style)
    }

    public func stroke<S: ShapeStyle>(_ content: S, lineWidth: CGFloat = 1) -> StrokedPath {
        StrokedPath(path: self, paint: openPeachShapeStyleToVectorPaint(content), strokeStyle: StrokeStyle(lineWidth: lineWidth))
    }

    public func stroke(_ color: Color, lineWidth: CGFloat = 1) -> StrokedPath {
        StrokedPath(path: self, paint: color.hex, strokeStyle: StrokeStyle(lineWidth: lineWidth))
    }

    public func stroke<S: ShapeStyle>(_ content: S, style: StrokeStyle) -> StrokedPath {
        StrokedPath(path: self, paint: openPeachShapeStyleToVectorPaint(content), strokeStyle: style)
    }

    public func stroke(_ color: Color, style: StrokeStyle) -> StrokedPath {
        StrokedPath(path: self, paint: color.hex, strokeStyle: style)
    }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        FilledPath(path: self, paint: "#000000", fillStyle: FillStyle()).emitOpenPeachNode(context: context)
    }
}

public struct FilledPath: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public let path: Path
    public let paint: Any
    public let fillStyle: FillStyle

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let size = openPeachResolveDrawingSize(context: context, fallback: path.boundingRect.size)
        let ops = openPeachBuildPathOps(
            path: path,
            paint: ["fill": paint],
            fillRule: fillStyle.isEOFilled ? "evenodd" : "nonzero",
            trimStart: path.trimStart,
            trimEnd: path.trimEnd
        )
        return openPeachVectorNode(type: "Path", size: size, ops: ops)
    }
}

public struct StrokedPath: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public let path: Path
    public let paint: Any
    public let strokeStyle: StrokeStyle

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let size = openPeachResolveDrawingSize(context: context, fallback: path.boundingRect.size)
        var paintDict: [String: Any] = ["stroke": paint]
        strokeStyle.applyToPaint(&paintDict)
        let ops = openPeachBuildPathOps(
            path: path,
            paint: paintDict,
            fillRule: nil,
            trimStart: path.trimStart,
            trimEnd: path.trimEnd
        )
        return openPeachVectorNode(type: "Path", size: size, ops: ops)
    }
}

// MARK: - Shape Protocol & Built-in Shapes

public protocol Shape: View {
    func path(in rect: CGRect) -> Path
    var shapeName: String { get }
}

extension Shape {
    public var shapeName: String {
        String(describing: Self.self)
    }

    public func trim(from startFraction: CGFloat = 0, to endFraction: CGFloat = 1) -> TrimmedShape<Self> {
        TrimmedShape(shape: self, startFraction: startFraction, endFraction: endFraction)
    }

    public func fill<S: ShapeStyle>(_ content: S, style: FillStyle = FillStyle()) -> FilledShape<Self> {
        FilledShape(shape: self, paint: openPeachShapeStyleToVectorPaint(content), fillStyle: style)
    }

    public func fill(_ color: Color, style: FillStyle = FillStyle()) -> FilledShape<Self> {
        FilledShape(shape: self, paint: color.hex, fillStyle: style)
    }

    public func stroke<S: ShapeStyle>(_ content: S, lineWidth: CGFloat = 1) -> StrokedShape<Self> {
        let hex = (content as? Color)?.hex ?? "#FFFFFF"
        return StrokedShape(
            shape: self,
            paint: openPeachShapeStyleToVectorPaint(content),
            color: hex,
            strokeStyle: StrokeStyle(lineWidth: lineWidth)
        )
    }

    public func stroke(_ color: Color, lineWidth: CGFloat = 1) -> StrokedShape<Self> {
        StrokedShape(
            shape: self,
            paint: color.hex,
            color: color.hex,
            strokeStyle: StrokeStyle(lineWidth: lineWidth)
        )
    }

    public func stroke<S: ShapeStyle>(_ content: S, style: StrokeStyle) -> StrokedShape<Self> {
        let hex = (content as? Color)?.hex ?? "#FFFFFF"
        return StrokedShape(
            shape: self,
            paint: openPeachShapeStyleToVectorPaint(content),
            color: hex,
            strokeStyle: style
        )
    }

    public func stroke(_ color: Color, style: StrokeStyle) -> StrokedShape<Self> {
        StrokedShape(
            shape: self,
            paint: color.hex,
            color: color.hex,
            strokeStyle: style
        )
    }
}

public struct TrimmedShape<S: Shape>: Shape, OpenPeachSceneEmit {
    public typealias Body = Never
    public let shape: S
    public let startFraction: CGFloat
    public let endFraction: CGFloat

    public init(shape: S, startFraction: CGFloat, endFraction: CGFloat) {
        self.shape = shape
        self.startFraction = startFraction
        self.endFraction = endFraction
    }

    public var shapeName: String { shape.shapeName }
    public var body: Never { fatalError() }

    public func path(in rect: CGRect) -> Path {
        shape.path(in: rect).trimmedPath(from: startFraction, to: endFraction)
    }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        FilledShape(shape: self, paint: "#000000", fillStyle: FillStyle()).emitOpenPeachNode(context: context)
    }
}

public struct FilledShape<S: Shape>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public let shape: S
    public let paint: Any
    public let fillStyle: FillStyle

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let size = openPeachResolveDrawingSize(context: context, fallback: CGSize(width: 100, height: 100))
        let rect = CGRect(origin: .zero, size: size)
        let builtPath = shape.path(in: rect)
        let ops = openPeachBuildPathOps(
            path: builtPath,
            paint: ["fill": paint],
            fillRule: fillStyle.isEOFilled ? "evenodd" : "nonzero",
            trimStart: builtPath.trimStart,
            trimEnd: builtPath.trimEnd
        )
        return openPeachVectorNode(type: "Shape", size: size, ops: ops, extraMeta: ["shape": shape.shapeName])
    }
}

public struct StrokedShape<S: Shape>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public let shape: S
    public let paint: Any
    public let color: String
    public let strokeStyle: StrokeStyle

    public var lineWidth: Double { Double(strokeStyle.lineWidth) }

    public init(shape: S, paint: Any, color: String, strokeStyle: StrokeStyle) {
        self.shape = shape
        self.paint = paint
        self.color = color
        self.strokeStyle = strokeStyle
    }

    public init(shape: S, color: String, lineWidth: Double) {
        self.shape = shape
        self.paint = color
        self.color = color
        self.strokeStyle = StrokeStyle(lineWidth: CGFloat(lineWidth))
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let size = openPeachResolveDrawingSize(context: context, fallback: CGSize(width: 100, height: 100))
        let lw = max(0.0, Double(strokeStyle.lineWidth))
        // Inset stroke rect by half lineWidth when area allows so stroke fits cleanly inside viewBox
        let inset = min(lw / 2.0, min(Double(size.width), Double(size.height)) / 2.0)
        let rect: CGRect
        if size.width > 0 && size.height > 0 {
            rect = CGRect(
                x: inset,
                y: inset,
                width: max(0.0, Double(size.width) - inset * 2.0),
                height: max(0.0, Double(size.height) - inset * 2.0)
            )
        } else {
            rect = .zero
        }
        let builtPath = shape.path(in: rect)
        var paintDict: [String: Any] = ["stroke": paint]
        strokeStyle.applyToPaint(&paintDict)
        let ops = openPeachBuildPathOps(
            path: builtPath,
            paint: paintDict,
            fillRule: nil,
            trimStart: builtPath.trimStart,
            trimEnd: builtPath.trimEnd
        )
        return OpenPeachSceneNode(
            type: "Stroke",
            style: OpenPeachStyle(
                width: Double(size.width) > 0 ? Double(size.width) : nil,
                height: Double(size.height) > 0 ? Double(size.height) : nil,
                borderColor: color,
                borderWidth: lw
            ),
            meta: [
                "shape": shape.shapeName,
                "vectorDrawList": [
                    "viewBox": [
                        "x": 0.0,
                        "y": 0.0,
                        "width": max(0.0, Double(size.width)),
                        "height": max(0.0, Double(size.height))
                    ],
                    "ops": ops
                ]
            ]
        )
    }
}

public struct Circle: Shape, OpenPeachSceneEmit {
    public typealias Body = Never
    public init() {}
    public var shapeName: String { "Circle" }
    public var body: Never { fatalError() }

    public func path(in rect: CGRect) -> Path {
        let w = Double(rect.width)
        let h = Double(rect.height)
        guard w > 0 && h > 0 else { return Path() }
        let d = min(w, h)
        let cx = Double(rect.origin.x) + w / 2.0
        let cy = Double(rect.origin.y) + h / 2.0
        return Path(ellipseIn: CGRect(x: cx - d / 2.0, y: cy - d / 2.0, width: d, height: d))
    }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let size = openPeachResolveDrawingSize(context: context, fallback: CGSize(width: 100, height: 100))
        let ops = openPeachBuildPathOps(
            path: path(in: CGRect(origin: .zero, size: size)),
            paint: ["fill": "#000000"],
            fillRule: "nonzero",
            trimStart: nil,
            trimEnd: nil
        )
        return openPeachVectorNode(type: "Circle", size: size, ops: ops, extraMeta: ["shape": "Circle"])
    }
}

public struct Ellipse: Shape, OpenPeachSceneEmit {
    public typealias Body = Never
    public init() {}
    public var shapeName: String { "Ellipse" }
    public var body: Never { fatalError() }

    public func path(in rect: CGRect) -> Path {
        Path(ellipseIn: rect)
    }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        FilledShape(shape: self, paint: "#000000", fillStyle: FillStyle()).emitOpenPeachNode(context: context)
    }
}

public struct Rectangle: Shape, OpenPeachSceneEmit {
    public typealias Body = Never
    public init() {}
    public var shapeName: String { "Rectangle" }
    public var body: Never { fatalError() }

    public func path(in rect: CGRect) -> Path {
        Path(rect)
    }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        FilledShape(shape: self, paint: "#000000", fillStyle: FillStyle()).emitOpenPeachNode(context: context)
    }
}

public enum RoundedCornerStyle: Sendable, Equatable {
    case circular
    case continuous
}

public struct RoundedRectangle: Shape, OpenPeachSceneEmit {
    public typealias Body = Never
    public let cornerSize: CGSize
    public let style: RoundedCornerStyle

    public init(cornerRadius: CGFloat, style: RoundedCornerStyle = .continuous) {
        self.cornerSize = CGSize(width: cornerRadius, height: cornerRadius)
        self.style = style
    }

    public init(cornerSize: CGSize, style: RoundedCornerStyle = .continuous) {
        self.cornerSize = cornerSize
        self.style = style
    }

    public var shapeName: String { "RoundedRectangle" }
    public var body: Never { fatalError() }

    public func path(in rect: CGRect) -> Path {
        Path(roundedRect: rect, cornerSize: cornerSize, style: style)
    }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        FilledShape(shape: self, paint: "#000000", fillStyle: FillStyle()).emitOpenPeachNode(context: context)
    }
}

public struct Capsule: Shape, OpenPeachSceneEmit {
    public typealias Body = Never
    public let style: RoundedCornerStyle
    public init(style: RoundedCornerStyle = .continuous) { self.style = style }
    public var shapeName: String { "Capsule" }
    public var body: Never { fatalError() }

    public func path(in rect: CGRect) -> Path {
        let r = min(rect.width, rect.height) / 2.0
        return Path(roundedRect: rect, cornerRadius: r, style: style)
    }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        FilledShape(shape: self, paint: "#000000", fillStyle: FillStyle()).emitOpenPeachNode(context: context)
    }
}

// MARK: - GraphicsContext & Canvas

public enum ColorRenderingMode: Sendable {
    case nonLinear
    case linear
    case extendedLinear
}

public struct GraphicsContext {
    public struct Shading {
        internal let vectorPaint: Any

        public static func color(_ color: Color) -> Shading {
            Shading(vectorPaint: color.hex)
        }

        public static func style<S: ShapeStyle>(_ style: S) -> Shading {
            Shading(vectorPaint: openPeachShapeStyleToVectorPaint(style))
        }

        public static func linearGradient(
            _ gradient: Gradient,
            startPoint: CGPoint,
            endPoint: CGPoint
        ) -> Shading {
            Shading(vectorPaint: [
                "kind": "linearGradient",
                "x1": Double(startPoint.x),
                "y1": Double(startPoint.y),
                "x2": Double(endPoint.x),
                "y2": Double(endPoint.y),
                "units": "userSpaceOnUse",
                "stops": gradient.stops.map { ["offset": Double($0.location), "color": $0.color.hex] }
            ])
        }

        public static func radialGradient(
            _ gradient: Gradient,
            center: CGPoint,
            startRadius: CGFloat,
            endRadius: CGFloat
        ) -> Shading {
            Shading(vectorPaint: [
                "kind": "radialGradient",
                "cx": Double(center.x),
                "cy": Double(center.y),
                "r": max(0.0, Double(endRadius)),
                "units": "userSpaceOnUse",
                "stops": gradient.stops.map { ["offset": Double($0.location), "color": $0.color.hex] }
            ])
        }
    }

    public var opacity: Double = 1.0
    private var translateX: Double = 0
    private var translateY: Double = 0
    private var scaleX: Double = 1
    private var scaleY: Double = 1
    private var rotateRad: Double = 0
    private var activeClipPath: Path? = nil
    private var activeClipRule: String = "nonzero"
    internal var ops: [[String: Any]] = []

    internal init() {}

    public mutating func translateBy(x: CGFloat, y: CGFloat) {
        let dx = Double(x)
        let dy = Double(y)
        if dx.isFinite { translateX += dx }
        if dy.isFinite { translateY += dy }
    }

    public mutating func scaleBy(x: CGFloat, y: CGFloat) {
        let sx = Double(x)
        let sy = Double(y)
        if sx.isFinite { scaleX *= sx }
        if sy.isFinite { scaleY *= sy }
    }

    public mutating func rotate(by angle: Angle) {
        if angle.radians.isFinite {
            rotateRad += angle.radians
        }
    }

    public mutating func clip(to path: Path, style: FillStyle = FillStyle()) {
        activeClipPath = path
        activeClipRule = style.isEOFilled ? "evenodd" : "nonzero"
    }

    private func currentTransformDict() -> [String: Any]? {
        if translateX == 0 && translateY == 0 && scaleX == 1 && scaleY == 1 && rotateRad == 0 {
            return nil
        }
        var t: [String: Any] = [:]
        if translateX != 0 { t["translateX"] = translateX }
        if translateY != 0 { t["translateY"] = translateY }
        if scaleX != 1 { t["scaleX"] = scaleX }
        if scaleY != 1 { t["scaleY"] = scaleY }
        if rotateRad != 0 { t["rotate"] = rotateRad }
        return t
    }

    private mutating func appendOp(_ op: [String: Any]) {
        var finalOp = op
        if let tr = currentTransformDict() {
            finalOp["transform"] = tr
        }
        if opacity < 1.0 {
            finalOp["opacity"] = max(0.0, min(1.0, opacity))
        }
        if let clipPath = activeClipPath, !clipPath.isEmpty {
            let clipOp: [String: Any] = [
                "type": "path",
                "d": clipPath.svgPathString,
                "fillRule": activeClipRule
            ]
            ops.append([
                "type": "clipPath",
                "clipOps": [clipOp],
                "clipRule": activeClipRule,
                "children": [finalOp]
            ])
        } else {
            ops.append(finalOp)
        }
    }

    public mutating func fill(_ path: Path, with shading: Shading, style: FillStyle = FillStyle()) {
        guard !path.isEmpty else { return }
        var op: [String: Any] = [
            "type": "path",
            "d": path.svgPathString,
            "fillRule": style.isEOFilled ? "evenodd" : "nonzero",
            "paint": ["fill": shading.vectorPaint]
        ]
        if let ts = path.trimStart { op["trimStart"] = ts }
        if let te = path.trimEnd { op["trimEnd"] = te }
        appendOp(op)
    }

    public mutating func stroke(_ path: Path, with shading: Shading, lineWidth: CGFloat = 1) {
        stroke(path, with: shading, style: StrokeStyle(lineWidth: lineWidth))
    }

    public mutating func stroke(_ path: Path, with shading: Shading, style: StrokeStyle) {
        guard !path.isEmpty else { return }
        var paintDict: [String: Any] = ["stroke": shading.vectorPaint]
        style.applyToPaint(&paintDict)
        var op: [String: Any] = [
            "type": "path",
            "d": path.svgPathString,
            "paint": paintDict
        ]
        if let ts = path.trimStart { op["trimStart"] = ts }
        if let te = path.trimEnd { op["trimEnd"] = te }
        appendOp(op)
    }

    public mutating func draw(_ text: Text, at point: CGPoint, anchor: UnitPoint = .center) {
        let x = Double(point.x)
        let y = Double(point.y)
        guard x.isFinite && y.isFinite else { return }
        let textAnchor: String
        if anchor.x <= 0.25 {
            textAnchor = "start"
        } else if anchor.x >= 0.75 {
            textAnchor = "end"
        } else {
            textAnchor = "middle"
        }
        appendOp([
            "type": "text",
            "x": x,
            "y": y,
            "text": text.content,
            "fontSize": 14.0,
            "textAnchor": textAnchor,
            "paint": ["fill": "#000000"]
        ])
    }

    public mutating func draw(_ image: Image, in rect: CGRect) {
        guard rect.width > 0 && rect.height > 0 else { return }
        appendOp([
            "type": "rect",
            "x": Double(rect.origin.x),
            "y": Double(rect.origin.y),
            "width": Double(rect.width),
            "height": Double(rect.height),
            "paint": ["fill": "#E5E5EA"]
        ])
    }

    public mutating func drawLayer(content: (inout GraphicsContext) throws -> Void) rethrows {
        var child = GraphicsContext()
        child.opacity = opacity
        try content(&child)
        if !child.ops.isEmpty {
            var groupOp: [String: Any] = [
                "type": "group",
                "children": child.ops
            ]
            if let tr = currentTransformDict() {
                groupOp["transform"] = tr
            }
            if opacity < 1.0 {
                groupOp["opacity"] = max(0.0, min(1.0, opacity))
            }
            ops.append(groupOp)
        }
    }
}

public struct Canvas: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let renderer: (inout GraphicsContext, CGSize) -> Void

    public init(
        opaque: Bool = false,
        colorMode: ColorRenderingMode = .nonLinear,
        rendersAsynchronously: Bool = false,
        renderer: @escaping (inout GraphicsContext, CGSize) -> Void
    ) {
        self.renderer = renderer
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let size = openPeachResolveDrawingSize(context: context, fallback: CGSize(width: 200, height: 200))
        var gc = GraphicsContext()
        if size.width > 0 && size.height > 0 {
            renderer(&gc, size)
        }
        return openPeachVectorNode(type: "Canvas", size: size, ops: gc.ops)
    }
}

// MARK: - Internal VectorDrawList Helpers

internal func openPeachResolveDrawingSize(context: OpenPeachEvalContext, fallback: CGSize) -> CGSize {
    if let explicit = context.explicitFrameSize {
        return CGSize(
            width: max(0, explicit.width),
            height: max(0, explicit.height)
        )
    }
    if context.proposedSize.width > 0 && context.proposedSize.height > 0 {
        return CGSize(
            width: min(context.proposedSize.width, fallback.width > 0 ? fallback.width : context.proposedSize.width),
            height: min(context.proposedSize.height, fallback.height > 0 ? fallback.height : context.proposedSize.height)
        )
    }
    return CGSize(width: max(0, fallback.width), height: max(0, fallback.height))
}

internal func openPeachBuildPathOps(
    path: Path,
    paint: [String: Any],
    fillRule: String?,
    trimStart: Double?,
    trimEnd: Double?
) -> [[String: Any]] {
    guard !path.isEmpty else { return [] }
    if let ts = trimStart, let te = trimEnd, te <= ts {
        return []
    }
    var op: [String: Any] = [
        "type": "path",
        "d": path.svgPathString,
        "paint": paint
    ]
    if let fillRule {
        op["fillRule"] = fillRule
    }
    if let trimStart {
        op["trimStart"] = trimStart
    }
    if let trimEnd {
        op["trimEnd"] = trimEnd
    }
    return [op]
}

internal func openPeachVectorNode(
    type: String,
    size: CGSize,
    ops: [[String: Any]],
    extraMeta: [String: Any] = [:]
) -> OpenPeachSceneNode {
    let w = max(0.0, Double(size.width))
    let h = max(0.0, Double(size.height))
    var meta = extraMeta
    meta["vectorDrawList"] = [
        "viewBox": [
            "x": 0.0,
            "y": 0.0,
            "width": w,
            "height": h
        ],
        "ops": ops
    ]
    return OpenPeachSceneNode(
        type: type,
        style: OpenPeachStyle(
            width: w > 0 ? w : nil,
            height: h > 0 ? h : nil
        ),
        meta: meta
    )
}
