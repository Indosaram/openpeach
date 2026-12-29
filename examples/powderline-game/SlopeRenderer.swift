import CoreGraphics
import Foundation
import SwiftUI

public struct ScenePalette: Sendable {
    let sky: [Gradient.Stop]
    let orb: Color
    let glow: Color
    let haze: Color
    /// Lit and shaded faces of the three mountain ranges, far to near.
    let ranges: [(lit: Color, shade: Color)]
    let forest: Color
    let pine: Color
    let pineSnow: Color
    let snowTop: Color
    let snowBottom: Color
    let snowShadow: Color
    let crest: Color
    let rock: Color
    let rider: Color
    let riderRim: Color
    let scarf: Color
    let scarfShade: Color
    let board: Color
    let coin: Color

    private static func rgb(_ hex: Int, _ opacity: Double = 1) -> Color {
        Color(
            red: Double((hex >> 16) & 0xFF) / 255.0,
            green: Double((hex >> 8) & 0xFF) / 255.0,
            blue: Double(hex & 0xFF) / 255.0,
            opacity: opacity
        )
    }

    /// Alpine golden hour.
    static let day = ScenePalette(
        sky: [
            Gradient.Stop(color: rgb(0x2F6DB5), location: 0.0),
            Gradient.Stop(color: rgb(0x6FA9DC), location: 0.26),
            Gradient.Stop(color: rgb(0xF4CFB0), location: 0.50),
            Gradient.Stop(color: rgb(0xFFB887), location: 0.64),
            Gradient.Stop(color: rgb(0xFFD9B8), location: 1.0),
        ],
        orb: rgb(0xFFF6DC),
        glow: rgb(0xFFE3AE),
        haze: rgb(0xFFCDA6),
        ranges: [
            (rgb(0xE9C3B4), rgb(0xB79DB4)),
            (rgb(0xC99CA0), rgb(0x8F7FA3)),
            (rgb(0x8F86AC), rgb(0x6A6C98)),
        ],
        forest: rgb(0x4D5C86),
        pine: rgb(0x24405C),
        pineSnow: rgb(0xF5E9E4),
        snowTop: rgb(0xFFF7EE),
        snowBottom: rgb(0x9DBCE4),
        snowShadow: rgb(0x7FA3D6, 0.26),
        crest: rgb(0xFFFFFF),
        rock: rgb(0x3E4560),
        rider: rgb(0x1C2540),
        riderRim: rgb(0xFFD3A4),
        scarf: rgb(0xE23B2E),
        scarfShade: rgb(0xA82222),
        board: rgb(0xF07A3C),
        coin: rgb(0xFFCF4A)
    )

    /// Aurora Night.
    static let night = ScenePalette(
        sky: [
            Gradient.Stop(color: rgb(0x040818), location: 0.0),
            Gradient.Stop(color: rgb(0x0A1838), location: 0.30),
            Gradient.Stop(color: rgb(0x113456), location: 0.52),
            Gradient.Stop(color: rgb(0x1C5870), location: 0.68),
            Gradient.Stop(color: rgb(0x16405A), location: 1.0),
        ],
        orb: rgb(0xF2F7FF),
        glow: rgb(0xBFD9FF),
        haze: rgb(0x1F5F78),
        ranges: [
            (rgb(0x2C5474), rgb(0x1B3A5A)),
            (rgb(0x1F3F60), rgb(0x132B48)),
            (rgb(0x152D4A), rgb(0x0D1E37)),
        ],
        forest: rgb(0x0B1B31),
        pine: rgb(0x071426),
        pineSnow: rgb(0x7FA6CC),
        snowTop: rgb(0xB4D0EC),
        snowBottom: rgb(0x1B3560),
        snowShadow: rgb(0x0F2348, 0.34),
        crest: rgb(0xE6F6FF),
        rock: rgb(0x0E1A30),
        rider: rgb(0x060C1C),
        riderRim: rgb(0x9FE8E0),
        scarf: rgb(0xFF5A4A),
        scarfShade: rgb(0xB92F35),
        board: rgb(0xFFA05C),
        coin: rgb(0xFFDB6B)
    )
}

/// Draws one frame of the mountain. All world-space geometry goes through `point(_:_:)`.
@MainActor
struct SlopeRenderer {
    static let palette: ScenePalette = PowderlineEngine.isNightMode ? .night : .day

    let engine: PowderlineEngine
    let size: CGSize
    private let w: Double
    private let h: Double
    private let scale: Double
    private var palette: ScenePalette { Self.palette }

    init(engine: PowderlineEngine, size: CGSize) {
        self.engine = engine
        self.size = size
        self.w = Double(size.width)
        self.h = Double(size.height)
        // 870 world points tall at rest, so iPhone and iPad frame the same slice of mountain.
        self.scale = Double(size.height) / 870.0 * engine.zoom
    }

    private func point(_ x: Double, _ y: Double) -> CGPoint {
        CGPoint(x: (x - engine.riderX) * scale + w * 0.30, y: (y - engine.cameraY) * scale + h * 0.60)
    }

    private func worldX(_ screenX: Double) -> Double {
        (screenX - w * 0.30) / scale + engine.riderX
    }

    private func circle(_ center: CGPoint, _ radius: Double) -> CGRect {
        CGRect(x: Double(center.x) - radius, y: Double(center.y) - radius, width: radius * 2, height: radius * 2)
    }

    func draw(in context: inout GraphicsContext) {
        guard w > 10 && h > 10 else { return }
        if PowderlineEngine.isNightMode {
            drawStars(context)
            drawAurora(context)
        }
        drawOrb(context)
        drawRange(context, index: 0, spacing: 250, peak: 0.30, base: 0.62, parallax: 0.03)
        drawHaze(context, from: 0.40, to: 0.66, strength: 0.62)
        drawRange(context, index: 1, spacing: 190, peak: 0.20, base: 0.66, parallax: 0.08)
        drawHaze(context, from: 0.50, to: 0.72, strength: 0.55)
        drawRange(context, index: 2, spacing: 150, peak: 0.12, base: 0.70, parallax: 0.17)
        drawForest(context)
        drawHaze(context, from: 0.58, to: 0.84, strength: 0.50)
        drawSnowfall(context, count: 26, radius: 1.1, speed: 26, drift: 0.25, opacity: 0.55)
        drawPines(context)
        drawSlope(context)
        drawTrail(context)
        drawKickersAndRocks(context)
        drawPickups(context)
        drawScarf(context)
        drawRider(context)
        drawParticles(context)
        drawSnowfall(context, count: 16, radius: 2.0, speed: 64, drift: 0.8, opacity: 0.7)
        drawSnowfall(context, count: 7, radius: 3.6, speed: 120, drift: 1.5, opacity: 0.32)
    }

    // MARK: - Sky

    private func drawStars(_ context: GraphicsContext) {
        for group in 0..<3 {
            var stars = Path()
            for i in 0..<30 {
                let n = group * 100 + i
                let center = CGPoint(x: Mountain.hash(n) * w, y: Mountain.hash(n + 700) * h * 0.52)
                stars.addEllipse(in: circle(center, 0.6 + Mountain.hash(n + 1400) * 1.0))
            }
            let twinkle = 0.62 + 0.30 * sin(engine.time * 1.6 + Double(group) * 2.1)
            context.fill(stars, with: .color(Color.white.opacity(twinkle)))
        }
    }

    /// Three curtains; each stacks thin ribbons that follow the same wave and fade upward.
    private func drawAurora(_ context: GraphicsContext) {
        let curtains: [(y: Double, height: Double, phase: Double, color: Color, strength: Double)] = [
            (0.27, 0.20, 0.0, Color(red: 0.45, green: 0.35, blue: 0.95), 0.12),
            (0.33, 0.19, 1.9, Color(red: 0.12, green: 0.80, blue: 0.86), 0.15),
            (0.40, 0.22, 4.1, Color(red: 0.25, green: 1.00, blue: 0.62), 0.21),
        ]
        var glow = context
        glow.blendMode = .screen
        let samples = 26
        let bands = 11
        for curtain in curtains {
            let wave = (0...samples).map { i -> Double in
                let u = Double(i) / Double(samples) * 6.0
                let slow = sin(u * 0.9 + curtain.phase + engine.time * 0.34) * 0.045
                let fast = sin(u * 2.3 - curtain.phase + engine.time * 0.58) * 0.018
                return (curtain.y + slow + fast) * h
            }
            let lift = (0...samples).map { i -> Double in
                let u = Double(i) / Double(samples) * 9.0
                return curtain.height * h * (0.72 + 0.28 * sin(u + curtain.phase * 2 - engine.time * 0.8))
            }
            for band in 0..<bands {
                let t0 = Double(band) / Double(bands)
                let t1 = Double(band + 1) / Double(bands)
                var ribbon = Path()
                for i in 0...samples {
                    let p = CGPoint(x: w * Double(i) / Double(samples), y: wave[i] - lift[i] * t0)
                    if i == 0 { ribbon.move(to: p) } else { ribbon.addLine(to: p) }
                }
                for i in stride(from: samples, through: 0, by: -1) {
                    ribbon.addLine(to: CGPoint(x: w * Double(i) / Double(samples), y: wave[i] - lift[i] * t1))
                }
                ribbon.closeSubpath()
                let edge = band == 0 ? 0.55 : 1.0
                let fade = pow(1 - t0, 1.7) * edge
                glow.fill(ribbon, with: .color(curtain.color.opacity(curtain.strength * 2.4 * fade)))
            }
        }
    }

    private func drawOrb(_ context: GraphicsContext) {
        let night = PowderlineEngine.isNightMode
        let center = CGPoint(x: w * 0.72, y: h * (night ? 0.17 : 0.36))
        let reach = min(w, h) * (night ? 0.42 : 0.72)
        context.fill(
            Path(ellipseIn: circle(center, reach)),
            with: .radialGradient(
                Gradient(colors: [
                    palette.glow.opacity(night ? 0.42 : 0.80),
                    palette.glow.opacity(night ? 0.12 : 0.26),
                    palette.glow.opacity(0),
                ]),
                center: center,
                startRadius: 0,
                endRadius: reach
            )
        )
        let radius = min(w, h) * (night ? 0.058 : 0.075)
        context.fill(Path(ellipseIn: circle(center, radius)), with: .color(palette.orb))
        if night {
            var craters = Path()
            craters.addEllipse(in: circle(CGPoint(x: center.x - radius * 0.3, y: center.y - radius * 0.2), radius * 0.22))
            craters.addEllipse(in: circle(CGPoint(x: center.x + radius * 0.32, y: center.y + radius * 0.3), radius * 0.16))
            craters.addEllipse(in: circle(CGPoint(x: center.x + radius * 0.1, y: center.y - radius * 0.5), radius * 0.11))
            context.fill(craters, with: .color(palette.glow.opacity(0.55)))
        }
    }

    // MARK: - Mountains

    private func drawRange(
        _ context: GraphicsContext, index: Int, spacing: Double, peak: Double, base: Double, parallax: Double
    ) {
        let unit = h / 870.0
        let step = spacing * unit
        let offset = engine.riderX * parallax * unit
        let baseY = base * h
        let colors = palette.ranges[index]
        let first = Int((offset / step).rounded(.down)) - 1
        let last = Int(((offset + w) / step).rounded(.up)) + 1
        for i in first...last {
            let seed = i * 7 + index * 1000
            let height = peak * h * (0.55 + 0.45 * Mountain.hash(seed))
            let x = (Double(i) + 0.35 * (Mountain.hash(seed + 1) - 0.5)) * step - offset
            let half = step * (0.95 + 0.35 * Mountain.hash(seed + 2))
            let top = baseY - height
            let leftNotch = CGPoint(x: x - half * 0.42, y: top + height * (0.44 + 0.12 * Mountain.hash(seed + 3)))
            let rightNotch = CGPoint(x: x + half * 0.38, y: top + height * (0.36 + 0.14 * Mountain.hash(seed + 4)))

            var body = Path()
            body.move(to: CGPoint(x: x - half, y: baseY))
            body.addLine(to: leftNotch)
            body.addLine(to: CGPoint(x: x - half * 0.30, y: top + height * 0.36))
            body.addLine(to: CGPoint(x: x, y: top))
            body.addLine(to: rightNotch)
            body.addLine(to: CGPoint(x: x + half * 0.52, y: top + height * 0.46))
            body.addLine(to: CGPoint(x: x + half, y: baseY))
            body.closeSubpath()
            // The light comes from the sun side (right), so the left faces fall into shade.
            context.fill(body, with: .color(colors.lit))

            var shade = Path()
            shade.move(to: CGPoint(x: x, y: top))
            shade.addLine(to: CGPoint(x: x + half * 0.08, y: top + height * 0.24))
            shade.addLine(to: CGPoint(x: x - half * 0.06, y: top + height * 0.42))
            shade.addLine(to: CGPoint(x: x + half * 0.14, y: top + height * 0.70))
            shade.addLine(to: CGPoint(x: x + half * 0.02, y: baseY))
            shade.addLine(to: CGPoint(x: x - half, y: baseY))
            shade.addLine(to: leftNotch)
            shade.addLine(to: CGPoint(x: x - half * 0.30, y: top + height * 0.36))
            shade.closeSubpath()
            context.fill(shade, with: .color(colors.shade))
        }
        let floor = CGRect(x: 0, y: baseY - 0.5, width: w, height: h - baseY + 0.5)
        context.fill(Path(floor), with: .color(colors.shade))
    }

    private func drawHaze(_ context: GraphicsContext, from: Double, to: Double, strength: Double) {
        let top = (from * h).rounded()
        let bottom = (to * h).rounded()
        context.fill(
            Path(CGRect(x: 0, y: top, width: w, height: h - top)),
            with: .linearGradient(
                Gradient(colors: [palette.haze.opacity(0), palette.haze.opacity(strength)]),
                startPoint: CGPoint(x: 0, y: top),
                endPoint: CGPoint(x: 0, y: bottom)
            )
        )
    }

    private func addPine(to path: inout Path, x: Double, y: Double, height: Double) {
        let half = height * 0.24
        let tiers: [(bottom: Double, top: Double, width: Double)] = [
            (0.10, 0.52, 1.0), (0.34, 0.76, 0.76), (0.58, 1.0, 0.52),
        ]
        for tier in tiers {
            path.move(to: CGPoint(x: x, y: y - height * tier.top))
            path.addLine(to: CGPoint(x: x + half * tier.width, y: y - height * tier.bottom))
            path.addLine(to: CGPoint(x: x - half * tier.width, y: y - height * tier.bottom))
            path.closeSubpath()
        }
        path.addRect(CGRect(x: x - height * 0.025, y: y - height * 0.12, width: height * 0.05, height: height * 0.18))
    }

    private func drawForest(_ context: GraphicsContext) {
        let unit = h / 870.0
        let offset = engine.riderX * 0.32 * unit
        func ridge(_ x: Double) -> Double {
            (0.70 + sin(x / unit * 0.006) * 0.022 + sin(x / unit * 0.013 + 2) * 0.012) * h
        }
        var hills = Path()
        hills.move(to: CGPoint(x: 0, y: h))
        for x in stride(from: 0.0, through: w + 14, by: 14) {
            hills.addLine(to: CGPoint(x: x, y: ridge(x + offset)))
        }
        hills.addLine(to: CGPoint(x: w + 14, y: h))
        hills.closeSubpath()
        let step = 17 * unit
        for i in Int((offset / step).rounded(.down)) - 1...Int(((offset + w) / step).rounded(.up)) + 1 {
            guard Mountain.hash(i + 5000) > 0.28 else { continue }
            let x = (Double(i) + Mountain.hash(i + 5100) * 0.6) * step
            addPine(to: &hills, x: x - offset, y: ridge(x) + 4, height: (22 + 24 * Mountain.hash(i + 5200)) * unit)
        }
        context.fill(hills, with: .color(palette.forest))
    }

    // MARK: - Slope

    private func surface(offset: Double = 0) -> [CGPoint] {
        stride(from: -8.0, through: w + 14, by: 7).map { sx in
            let x = worldX(sx)
            return point(x, Mountain.snow(x) + offset)
        }
    }

    private func drawPines(_ context: GraphicsContext) {
        var pines = Path()
        var caps = Path()
        let step = 118.0
        let first = Int((worldX(-60) / step).rounded(.down))
        let last = Int((worldX(w + 60) / step).rounded(.up))
        for i in first...last {
            guard Mountain.hash(i + 9000) > 0.36 else { continue }
            let x = (Double(i) + Mountain.hash(i + 9100) * 0.7) * step
            let height = (58 + 62 * Mountain.hash(i + 9200)) * scale
            let foot = point(x, Mountain.snow(x) + 5)
            let fx = Double(foot.x), fy = Double(foot.y)
            addPine(to: &pines, x: fx, y: fy, height: height)
            for (top, bottom, width) in [(0.52, 0.31, 0.12), (0.76, 0.56, 0.10), (1.0, 0.80, 0.11)] {
                caps.move(to: CGPoint(x: fx, y: fy - height * top))
                caps.addLine(to: CGPoint(x: fx + height * width, y: fy - height * bottom))
                caps.addLine(to: CGPoint(x: fx + height * width * 0.25, y: fy - height * (bottom + 0.035)))
                caps.closeSubpath()
            }
        }
        context.fill(pines, with: .color(palette.pine))
        context.fill(caps, with: .color(palette.pineSnow.opacity(0.75)))
    }

    private func drawSlope(_ context: GraphicsContext) {
        let crest = surface()
        func ground(_ line: [CGPoint]) -> Path {
            var path = Path()
            path.move(to: CGPoint(x: line[0].x, y: h + 2))
            for p in line { path.addLine(to: p) }
            path.addLine(to: CGPoint(x: line[line.count - 1].x, y: h + 2))
            path.closeSubpath()
            return path
        }
        let top = Double(crest.map(\.y).min() ?? 0)
        context.fill(
            ground(crest),
            with: .linearGradient(
                Gradient(colors: [palette.snowTop, palette.snowBottom]),
                startPoint: CGPoint(x: 0, y: top),
                endPoint: CGPoint(x: 0, y: h)
            )
        )
        // Wind-shaped drifts under the surface give the snow volume.
        for (depth, amplitude, frequency) in [(34.0, 13.0, 0.010), (92.0, 22.0, 0.0065), (170.0, 30.0, 0.0048)] {
            let drift = stride(from: -8.0, through: w + 14, by: 11).map { sx -> CGPoint in
                let x = worldX(sx)
                return point(x, Mountain.snow(x) + depth + sin(x * frequency + depth) * amplitude)
            }
            context.fill(ground(drift), with: .color(palette.snowShadow))
        }
        var line = Path()
        line.move(to: crest[0])
        for p in crest.dropFirst() { line.addLine(to: p) }
        context.stroke(line, with: .color(palette.crest), style: StrokeStyle(lineWidth: 2.6 * scale, lineJoin: .round))
    }

    private func drawTrail(_ context: GraphicsContext) {
        let left = worldX(-10)
        var path = Path()
        for run in engine.trail where run.end > left && run.end - run.start > 2 {
            let start = max(left, run.start)
            var x = start
            path.move(to: point(x, Mountain.height(x) + 3))
            while x < run.end {
                x = min(run.end, x + 9)
                path.addLine(to: point(x, Mountain.height(x) + 3))
            }
        }
        context.stroke(
            path, with: .color(palette.snowBottom.opacity(0.75)),
            style: StrokeStyle(lineWidth: 2.6 * scale, lineCap: .round, lineJoin: .round)
        )
    }

    private func drawKickersAndRocks(_ context: GraphicsContext) {
        for index in Mountain.segmentIndex(worldX(-40))...Mountain.segmentIndex(worldX(w + 40)) {
            let lip = Mountain.kickerLip(index)
            let start = lip - Mountain.kickerLength
            var deck = Path()
            var ramp = Path()
            ramp.move(to: point(start, Mountain.snow(start) + 2))
            deck.move(to: point(start, Mountain.snow(start)))
            for i in 1...12 {
                let x = start + Mountain.kickerLength * Double(i) / 12
                ramp.addLine(to: point(x, Mountain.height(x)))
                deck.addLine(to: point(x, Mountain.height(x)))
            }
            let foot = lip + Mountain.kickerDrop
            ramp.addLine(to: point(foot, Mountain.snow(foot) + 3))
            for i in stride(from: 11, through: 1, by: -1) {
                let x = start + (Mountain.kickerLength + Mountain.kickerDrop) * Double(i) / 12
                ramp.addLine(to: point(x, Mountain.snow(x) + 3))
            }
            ramp.closeSubpath()
            context.fill(
                ramp,
                with: .linearGradient(
                    Gradient(colors: [palette.snowTop, palette.snowBottom]),
                    startPoint: point(lip, Mountain.height(lip)),
                    endPoint: point(lip, Mountain.snow(lip) + 26)
                )
            )
            context.stroke(deck, with: .color(palette.crest), style: StrokeStyle(lineWidth: 3.4 * scale, lineCap: .round, lineJoin: .round))

            // A small pennant marks the lip from a distance.
            let mast = point(lip - 6, Mountain.height(lip - 6))
            let tip = CGPoint(x: mast.x, y: mast.y - 34 * scale)
            var pole = Path()
            pole.move(to: mast)
            pole.addLine(to: tip)
            context.stroke(pole, with: .color(palette.rider), lineWidth: 1.8 * scale)
            let wave = sin(engine.time * 9 + Double(index)) * 2.4 * scale
            var flag = Path()
            flag.move(to: tip)
            flag.addLine(to: CGPoint(x: tip.x - 17 * scale, y: tip.y + 5 * scale + wave))
            flag.addLine(to: CGPoint(x: tip.x, y: tip.y + 11 * scale))
            flag.closeSubpath()
            context.fill(flag, with: .color(palette.board))

            if let rockX = Mountain.rockX(index) {
                let base = Mountain.snow(rockX)
                let tilt = tan(Mountain.slopeAngle(rockX))
                func rock(_ dx: Double, _ dy: Double) -> CGPoint { point(rockX + dx, base + dx * tilt + dy) }
                var stone = Path()
                stone.move(to: rock(-25, 6))
                for (dx, dy) in [(-19.0, -13.0), (-7.0, -25.0), (6.0, -21.0), (17.0, -12.0), (25.0, 6.0)] {
                    stone.addLine(to: rock(dx, dy))
                }
                stone.closeSubpath()
                context.fill(stone, with: .color(palette.rock))
                var cap = Path()
                cap.move(to: rock(-19, -13))
                for (dx, dy) in [(-7.0, -26.0), (6.0, -22.0), (17.0, -12.0), (8.0, -14.0), (0.0, -17.0), (-9.0, -13.0)] {
                    cap.addLine(to: rock(dx, dy))
                }
                cap.closeSubpath()
                context.fill(cap, with: .color(palette.crest))
            }
        }
    }

    private func drawPickups(_ context: GraphicsContext) {
        var rims = Path()
        var faces = Path()
        for index in Mountain.segmentIndex(worldX(-40)) - 1...Mountain.segmentIndex(worldX(w + 40)) {
            for item in Mountain.pickups(index) where !engine.collected.contains(item.id) {
                let bob = sin(engine.time * 3 + Double(item.id)) * 2.5
                let center = point(item.x, item.y + bob)
                guard center.x > -40 && center.x < w + 40 else { continue }
                if item.isStar {
                    let reach = 34 * scale
                    context.fill(
                        Path(ellipseIn: circle(center, reach)),
                        with: .radialGradient(
                            Gradient(colors: [palette.coin.opacity(0.55), palette.coin.opacity(0)]),
                            center: center, startRadius: 0, endRadius: reach
                        )
                    )
                    var star = Path()
                    for k in 0..<10 {
                        let radius = (k % 2 == 0 ? 14.0 : 6.2) * scale
                        let angle = Double(k) / 10 * 2 * .pi - .pi / 2 + sin(engine.time * 1.4) * 0.22
                        let p = CGPoint(x: center.x + cos(angle) * radius, y: center.y + sin(angle) * radius)
                        if k == 0 { star.move(to: p) } else { star.addLine(to: p) }
                    }
                    star.closeSubpath()
                    context.fill(star, with: .color(palette.coin))
                    context.stroke(star, with: .color(Color.white.opacity(0.9)), style: StrokeStyle(lineWidth: 1.4 * scale, lineJoin: .round))
                } else {
                    let turn = max(0.22, abs(cos(engine.time * 3.2 + Double(item.id) * 0.5)))
                    func oval(_ radius: Double) -> CGRect {
                        CGRect(x: center.x - radius * turn, y: center.y - radius, width: radius * 2 * turn, height: radius * 2)
                    }
                    rims.addEllipse(in: oval(8.5 * scale))
                    faces.addEllipse(in: oval(5.6 * scale))
                }
            }
        }
        context.fill(rims, with: .color(palette.coin))
        context.fill(faces, with: .color(Color.white.opacity(0.5)))
    }

    // MARK: - Rider

    private func drawScarf(_ context: GraphicsContext) {
        let nodes = engine.scarf.map { point($0.x, $0.y) }
        let count = nodes.count
        var upper: [CGPoint] = []
        var lower: [CGPoint] = []
        for i in 0..<count {
            let a = nodes[max(0, i - 1)], b = nodes[min(count - 1, i + 1)]
            let dx = Double(b.x - a.x), dy = Double(b.y - a.y)
            let length = max(1e-4, (dx * dx + dy * dy).squareRoot())
            let t = Double(i) / Double(count - 1)
            let half = (2.6 + 1.5 * t) * scale
            upper.append(CGPoint(x: nodes[i].x - dy / length * half, y: nodes[i].y + dx / length * half))
            lower.append(CGPoint(x: nodes[i].x + dy / length * half, y: nodes[i].y - dx / length * half))
        }
        func ribbon(_ first: [CGPoint], _ second: [CGPoint]) -> Path {
            var path = Path()
            path.move(to: first[0])
            for i in 1..<count {
                let mid = CGPoint(x: (first[i - 1].x + first[i].x) / 2, y: (first[i - 1].y + first[i].y) / 2)
                path.addQuadCurve(to: mid, control: first[i - 1])
            }
            path.addLine(to: first[count - 1])
            path.addLine(to: second[count - 1])
            for i in stride(from: count - 1, through: 1, by: -1) {
                let mid = CGPoint(x: (second[i].x + second[i - 1].x) / 2, y: (second[i].y + second[i - 1].y) / 2)
                path.addQuadCurve(to: mid, control: second[i])
            }
            path.addLine(to: second[0])
            path.closeSubpath()
            return path
        }
        context.fill(ribbon(upper, lower), with: .color(palette.scarf))
        context.fill(ribbon(upper, nodes), with: .color(palette.scarfShade))
    }

    private func drawRider(_ context: GraphicsContext) {
        var rider = context
        let foot = point(engine.riderX, engine.riderY)
        rider.translateBy(x: foot.x, y: foot.y)
        rider.scaleBy(x: scale, y: scale)
        rider.rotate(by: Angle(radians: engine.rotation))
        if let spin = engine.spinProgress {
            let turn = cos(spin * 2 * .pi)
            rider.scaleBy(x: abs(turn) < 0.2 ? (turn < 0 ? -0.2 : 0.2) : turn, y: 1)
        }

        let c = engine.crouch
        let hip = CGPoint(x: -4 - c * 4, y: -21 + c * 8)
        let shoulder = CGPoint(x: 2 + c * 5, y: -37 + c * 12)
        let head = CGPoint(x: shoulder.x + 3.5, y: shoulder.y - 9)
        let sway = engine.isAirborne ? sin(engine.time * 7) * 2 : sin(engine.time * 2.1) * 1.5

        var legs = Path()
        legs.move(to: hip)
        legs.addLine(to: CGPoint(x: -11, y: -11 + c * 2))
        legs.addLine(to: CGPoint(x: -10, y: -4))
        legs.move(to: hip)
        legs.addLine(to: CGPoint(x: 9 + c * 2, y: -13 + c * 3))
        legs.addLine(to: CGPoint(x: 10, y: -4))
        var torso = Path()
        torso.move(to: hip)
        torso.addLine(to: shoulder)
        var arms = Path()
        arms.move(to: shoulder)
        arms.addLine(to: CGPoint(x: shoulder.x + 9, y: shoulder.y + 7))
        // Mid-flip the front hand grabs the board; otherwise both arms balance.
        arms.addLine(to: c > 0.8 && engine.isAirborne
            ? CGPoint(x: 13, y: -5)
            : CGPoint(x: shoulder.x + 17, y: shoulder.y + 3 + sway))
        arms.move(to: shoulder)
        arms.addLine(to: CGPoint(x: shoulder.x - 9, y: shoulder.y + 5))
        arms.addLine(to: CGPoint(x: shoulder.x - 18, y: shoulder.y - 1 - sway))
        let skull = Path(ellipseIn: circle(head, 5.6))

        func round(_ width: Double) -> StrokeStyle {
            StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round)
        }
        // A thin rim of sky light separates the silhouette from the forest behind it.
        let rim = GraphicsContext.Shading.color(palette.riderRim.opacity(0.8))
        rider.stroke(legs, with: rim, style: round(7.6))
        rider.stroke(torso, with: rim, style: round(12.6))
        rider.stroke(arms, with: rim, style: round(5.8))
        rider.stroke(skull, with: rim, style: round(1.8))

        let ink = GraphicsContext.Shading.color(palette.rider)
        rider.stroke(legs, with: ink, style: round(6))
        rider.stroke(torso, with: ink, style: round(11))
        rider.stroke(arms, with: ink, style: round(4.2))
        rider.fill(skull, with: ink)

        var beanie = Path()
        beanie.move(to: CGPoint(x: head.x - 6, y: head.y - 0.5))
        beanie.addQuadCurve(to: CGPoint(x: head.x + 6, y: head.y - 2), control: CGPoint(x: head.x - 1.5, y: head.y - 13))
        beanie.closeSubpath()
        beanie.addEllipse(in: circle(CGPoint(x: head.x - 1.5, y: head.y - 8), 2))
        rider.fill(beanie, with: .color(palette.scarf))
        var knot = Path()
        knot.move(to: CGPoint(x: shoulder.x - 3, y: shoulder.y - 2.5))
        knot.addLine(to: CGPoint(x: shoulder.x + 4.5, y: shoulder.y - 2))
        rider.stroke(knot, with: .color(palette.scarf), style: round(4.6))

        var board = Path()
        board.move(to: CGPoint(x: -28, y: -6))
        board.addQuadCurve(to: CGPoint(x: -18, y: -1), control: CGPoint(x: -24, y: -1))
        board.addLine(to: CGPoint(x: 18, y: -1))
        board.addQuadCurve(to: CGPoint(x: 28, y: -6), control: CGPoint(x: 24, y: -1))
        rider.stroke(board, with: ink, style: round(5))
        rider.stroke(board, with: .color(palette.board), style: round(3))
    }

    // MARK: - Snow

    private func drawParticles(_ context: GraphicsContext) {
        var buckets = [Path(), Path(), Path()]
        for p in engine.particles {
            let t = max(0, min(1, p.life / p.maxLife))
            let bucket = min(2, Int(t * 3))
            buckets[bucket].addEllipse(in: circle(point(p.x, p.y), p.radius * (1.5 - 0.5 * t) * scale))
        }
        for (path, opacity) in zip(buckets, [0.30, 0.62, 0.95]) {
            context.fill(path, with: .color(palette.crest.opacity(opacity)))
        }
    }

    private func drawSnowfall(
        _ context: GraphicsContext, count: Int, radius: Double, speed: Double, drift: Double, opacity: Double
    ) {
        let unit = h / 870.0
        let seed = Int(speed) * 31
        let spanX = w + 40, spanY = h + 40
        var flakes = Path()
        for i in 0..<count {
            let rate = 0.7 + 0.6 * Mountain.hash(seed + i)
            let sway = sin(engine.time * 1.3 + Double(i)) * 9
            let rawX = Mountain.hash(seed + i + 300) * spanX - (engine.riderX * drift + engine.time * speed * 0.5) * unit + sway
            let rawY = Mountain.hash(seed + i + 600) * spanY + engine.time * speed * rate * unit
            let x = rawX - (rawX / spanX).rounded(.down) * spanX - 20
            let y = rawY - (rawY / spanY).rounded(.down) * spanY - 20
            flakes.addEllipse(in: circle(CGPoint(x: x, y: y), radius * rate * unit))
        }
        context.fill(flakes, with: .color(Color.white.opacity(opacity)))
    }
}
