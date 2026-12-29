import CoreGraphics
import Foundation
import SwiftUI

public struct ScenePalette: Sendable {
    let sky: [Gradient.Stop]
    let glow: Color
    let haze: Color
    let snowTop: Color
    let snowBottom: Color
    let snowShadow: Color
    let shadow: Color
    let crest: Color
    let courseLine: Color
    let banner: Color
    let scarf: Color
    let scarfShade: Color
    let coin: Color
    /// Suffix of the pre-lit sprites in Assets.xcassets.
    let light: String

    private static func rgb(_ hex: Int, _ opacity: Double = 1) -> Color {
        Color(
            red: Double((hex >> 16) & 0xFF) / 255.0,
            green: Double((hex >> 8) & 0xFF) / 255.0,
            blue: Double(hex & 0xFF) / 255.0,
            opacity: opacity
        )
    }

    /// Alpine blue.
    static let day = ScenePalette(
        sky: [
            Gradient.Stop(color: rgb(0x2F74C4), location: 0.0),
            Gradient.Stop(color: rgb(0x5FA3E3), location: 0.30),
            Gradient.Stop(color: rgb(0xB9DBF6), location: 0.56),
            Gradient.Stop(color: rgb(0xDCEBF8), location: 1.0),
        ],
        glow: rgb(0xFFF3D2),
        haze: rgb(0xB4D3EF),
        snowTop: rgb(0xFBF8F6),
        snowBottom: rgb(0xCBD7EA),
        snowShadow: rgb(0x8FB0DC, 0.20),
        shadow: rgb(0x4C78BC, 0.42),
        crest: rgb(0xFFFFFF),
        courseLine: rgb(0x2F6FDB),
        banner: rgb(0x1D3FD0),
        scarf: rgb(0xE23B2E),
        scarfShade: rgb(0xA82222),
        coin: rgb(0xFFD23F),
        light: "day"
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
        glow: rgb(0xBFD9FF),
        haze: rgb(0x1C5470),
        snowTop: rgb(0xB4D0EC),
        snowBottom: rgb(0x223F6E),
        snowShadow: rgb(0x0F2348, 0.30),
        shadow: rgb(0x071433, 0.55),
        crest: rgb(0xE6F6FF),
        courseLine: rgb(0x46E0C0),
        banner: rgb(0x22C7A4),
        scarf: rgb(0xFF5A4A),
        scarfShade: rgb(0xB92F35),
        coin: rgb(0xFFDB6B),
        light: "night"
    )
}

/// Draws one frame of the mountain. All world-space geometry goes through `point(_:_:)`.
@MainActor
struct SlopeRenderer {
    static let palette: ScenePalette = PowderlineEngine.isNightMode ? .night : .day

    let engine: PowderlineEngine
    let size: CGSize
    private let peaks = Image("peaks-" + palette.light)
    private let clouds = Image("clouds")
    private let pines = [Image("pine-a-" + palette.light), Image("pine-b-" + palette.light)]
    private let boulder = Image("rock-" + palette.light)
    private let riding = Image("rider-ride-" + palette.light)
    private let flying = Image("rider-air-" + palette.light)
    private let w: Double
    private let h: Double
    private let scale: Double
    private let anchorX: Double
    private let anchorY: Double
    private var palette: ScenePalette { Self.palette }

    init(engine: PowderlineEngine, size: CGSize) {
        self.engine = engine
        self.size = size
        self.w = Double(size.width)
        self.h = Double(size.height)
        // 720 world points tall at rest, so iPhone and iPad frame the same slice of mountain.
        self.scale = Double(size.height) / 720.0 * engine.zoom
        // The rider pulls ahead of the camera when accelerating and drops back when braking.
        self.anchorX = w * (0.29 + 0.10 * max(-0.6, min(0.8, engine.rush)))
        self.anchorY = h * 0.60 + sin(engine.time * 62) * 9 * engine.jolt * scale
    }

    private func point(_ x: Double, _ y: Double) -> CGPoint {
        CGPoint(x: (x - engine.riderX) * scale + anchorX, y: (y - engine.cameraY) * scale + anchorY)
    }

    private func worldX(_ screenX: Double) -> Double {
        (screenX - anchorX) / scale + engine.riderX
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
        drawStrip(context, clouds, top: 0.0, height: 0.42, aspect: 3.2, parallax: 0.012, drift: 3,
                  opacity: PowderlineEngine.isNightMode ? 0.10 : 0.92)
        drawStrip(context, peaks, top: 0.30, height: 0.27, aspect: 5.52, parallax: 0.05, shift: 0.62)
        drawHaze(context, from: 0.32, to: 0.62, strength: 0.72)
        drawStrip(context, peaks, top: 0.33, height: 0.38, aspect: 5.52, parallax: 0.13)
        drawHaze(context, from: 0.50, to: 0.76, strength: 0.62)
        drawSnowfall(context, count: 26, radius: 1.1, speed: 26, drift: 0.25, opacity: 0.55)
        drawTreeLine(context)
        drawPines(context)
        drawSlope(context)
        drawPineShadows(context)
        drawCourse(context)
        drawWind(context)
        drawTrail(context)
        drawKickersAndRocks(context)
        drawPickups(context)
        drawScarf(context)
        drawRider(context)
        drawParticles(context)
        drawSnowfall(context, count: 24, radius: 1.2, speed: 64, drift: 1.4, opacity: 0.55)
        drawSnowfall(context, count: 8, radius: 1.9, speed: 120, drift: 3.4, opacity: 0.26)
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
        let center = CGPoint(x: w * 0.72, y: h * (night ? 0.19 : 0.06))
        let reach = min(w, h) * (night ? 0.42 : 0.9)
        context.fill(
            Path(ellipseIn: circle(center, reach)),
            with: .radialGradient(
                Gradient(colors: [
                    palette.glow.opacity(night ? 0.42 : 0.55),
                    palette.glow.opacity(night ? 0.12 : 0.18),
                    palette.glow.opacity(0),
                ]),
                center: center,
                startRadius: 0,
                endRadius: reach
            )
        )
        guard night else { return }
        let radius = min(w, h) * 0.05
        context.fill(Path(ellipseIn: circle(center, radius)), with: .color(palette.crest))
        var craters = Path()
        craters.addEllipse(in: circle(CGPoint(x: center.x - radius * 0.3, y: center.y - radius * 0.2), radius * 0.22))
        craters.addEllipse(in: circle(CGPoint(x: center.x + radius * 0.32, y: center.y + radius * 0.3), radius * 0.16))
        craters.addEllipse(in: circle(CGPoint(x: center.x + radius * 0.1, y: center.y - radius * 0.5), radius * 0.11))
        context.fill(craters, with: .color(palette.glow.opacity(0.55)))
    }

    // MARK: - Mountains

    /// Repeats a wide image across the screen; every other tile is mirrored so the seams meet.
    private func drawStrip(
        _ context: GraphicsContext, _ image: Image, top: Double, height: Double, aspect: Double,
        parallax: Double, shift: Double = 0, drift: Double = 0, opacity: Double = 1
    ) {
        let unit = h / 870.0
        let tile = height * h * aspect
        let offset = (engine.riderX * parallax + engine.time * drift) * unit + shift * tile
        for i in Int((offset / tile).rounded(.down))...Int(((offset + w) / tile).rounded(.down)) {
            var layer = context
            layer.opacity = opacity
            layer.translateBy(x: (Double(i) + 0.5) * tile - offset, y: top * h)
            if i % 2 != 0 { layer.scaleBy(x: -1, y: 1) }
            layer.draw(image, in: CGRect(x: -tile / 2 - 0.5, y: 0, width: tile + 1, height: height * h))
        }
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

    private func drawPine(_ context: GraphicsContext, seed: Int, foot: CGPoint, height: Double) {
        let width = height * 0.56
        context.draw(
            pines[seed & 1],
            in: CGRect(x: Double(foot.x) - width / 2, y: Double(foot.y) - height, width: width, height: height)
        )
    }

    /// Small trees on a far shoulder, half sunk in haze.
    private func drawTreeLine(_ context: GraphicsContext) {
        let unit = h / 870.0
        let offset = engine.riderX * 0.42 * unit
        func ridge(_ x: Double) -> Double {
            (0.69 + sin(x / unit * 0.006) * 0.022 + sin(x / unit * 0.013 + 2) * 0.012) * h
        }
        var hills = Path()
        hills.move(to: CGPoint(x: 0, y: h))
        for x in stride(from: 0.0, through: w + 14, by: 14) {
            hills.addLine(to: CGPoint(x: x, y: ridge(x + offset)))
        }
        hills.addLine(to: CGPoint(x: w + 14, y: h))
        hills.closeSubpath()
        context.fill(hills, with: .color(palette.snowBottom))
        let step = 26 * unit
        for i in Int((offset / step).rounded(.down)) - 1...Int(((offset + w) / step).rounded(.up)) + 1 {
            guard Mountain.hash(i + 5000) > 0.34 else { continue }
            let x = (Double(i) + Mountain.hash(i + 5100) * 0.6) * step
            drawPine(context, seed: i, foot: CGPoint(x: x - offset, y: ridge(x) + 4), height: (44 + 44 * Mountain.hash(i + 5200)) * unit)
        }
        drawHaze(context, from: 0.52, to: 0.86, strength: 0.60)
    }

    // MARK: - Slope

    private func surface(offset: Double = 0) -> [CGPoint] {
        stride(from: -8.0, through: w + 14, by: 7).map { sx in
            let x = worldX(sx)
            return point(x, Mountain.snow(x) + offset)
        }
    }

    private func drawPines(_ context: GraphicsContext) {
        let step = 150.0
        let first = Int((worldX(-120) / step).rounded(.down))
        let last = Int((worldX(w + 120) / step).rounded(.up))
        for i in first...last {
            guard Mountain.hash(i + 9000) > 0.36 else { continue }
            let x = (Double(i) + Mountain.hash(i + 9100) * 0.7) * step
            let height = (130 + 130 * Mountain.hash(i + 9200)) * scale
            drawPine(context, seed: i, foot: point(x, Mountain.snow(x) + 8), height: height)
        }
    }

    /// Long shadows the trees throw down the piste, away from the sun.
    private func drawPineShadows(_ context: GraphicsContext) {
        let step = 150.0
        var shadows = Path()
        for i in Int((worldX(-160) / step).rounded(.down))...Int((worldX(w + 160) / step).rounded(.up)) {
            guard Mountain.hash(i + 9000) > 0.36 else { continue }
            let x = (Double(i) + Mountain.hash(i + 9100) * 0.7) * step
            let length = (130 + 130 * Mountain.hash(i + 9200)) * 0.62
            func ground(_ dx: Double, _ depth: Double) -> CGPoint { point(x + dx, Mountain.snow(x + dx) + depth) }
            shadows.move(to: ground(-6, 3))
            shadows.addQuadCurve(to: ground(length * 1.15, length * 0.62), control: ground(length * 0.06, length * 0.44))
            shadows.addQuadCurve(to: ground(8, 3), control: ground(length * 0.52, length * 0.08))
            shadows.closeSubpath()
        }
        context.fill(shadows, with: .color(palette.shadow.opacity(0.30)))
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

    /// Painted course markings, like a slopestyle run.
    private func drawCourse(_ context: GraphicsContext) {
        var dashes = Path()
        let gap = 130.0
        for i in Int((worldX(-60) / gap).rounded(.down))...Int((worldX(w + 60) / gap).rounded(.up)) {
            let x = Double(i) * gap
            dashes.move(to: point(x, Mountain.snow(x) + 58))
            for k in 1...4 {
                let dx = x + Double(k) * 13
                dashes.addLine(to: point(dx, Mountain.snow(dx) + 58))
            }
        }
        context.stroke(dashes, with: .color(palette.courseLine.opacity(0.75)), style: StrokeStyle(lineWidth: 4 * scale, lineCap: .round, lineJoin: .round))
    }

    /// Loose snow blown along the surface; the streaks grow with speed.
    private func drawWind(_ context: GraphicsContext) {
        let gap = 74.0
        let blown = engine.time * 90
        let reach = 0.16 * engine.speed
        var streaks = Path()
        for i in Int(((worldX(-reach * scale) + blown) / gap).rounded(.down)) - 1...Int(((worldX(w) + blown) / gap).rounded(.up)) {
            let start = (Double(i) + Mountain.hash(i + 7000)) * gap - blown
            let depth = 8 + 190 * Mountain.hash(i + 7100)
            let length = reach * (0.5 + 0.9 * Mountain.hash(i + 7200))
            for k in 0...4 {
                let x = start + length * Double(k) / 4
                let p = point(x, Mountain.snow(x) + depth)
                if k == 0 { streaks.move(to: p) } else { streaks.addLine(to: p) }
            }
        }
        context.stroke(streaks, with: .color(palette.crest.opacity(0.42)), style: StrokeStyle(lineWidth: 1.7 * scale, lineCap: .round, lineJoin: .round))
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
            // Shaded under the lip, then back to the slope's own color so the foot has no seam.
            context.fill(ramp, with: .color(palette.snowTop))
            context.fill(
                ramp,
                with: .linearGradient(
                    Gradient(colors: [palette.shadow.opacity(0), palette.shadow.opacity(0.45), palette.shadow.opacity(0)]),
                    startPoint: point(lip, Mountain.height(lip)),
                    endPoint: point(lip, Mountain.snow(lip) + 3)
                )
            )
            context.stroke(deck, with: .color(palette.courseLine), style: StrokeStyle(lineWidth: 4.2 * scale, lineCap: .round, lineJoin: .round))

            // A feather banner marks the lip from a distance.
            let mast = point(lip - 6, Mountain.height(lip - 6))
            func banner(_ dx: Double, _ dy: Double) -> CGPoint {
                let sway = sin(engine.time * 5 + Double(index) + dy * 0.03) * 2.6 * (dx / 26)
                return CGPoint(x: Double(mast.x) - (dx + sway) * scale, y: Double(mast.y) - dy * scale)
            }
            var pole = Path()
            pole.move(to: mast)
            pole.addLine(to: banner(0, 128))
            context.stroke(pole, with: .color(Color(red: 0.08, green: 0.10, blue: 0.16)), lineWidth: 2.6 * scale)
            var sleeve = Path()
            sleeve.move(to: mast)
            sleeve.addLine(to: banner(0, 16))
            context.stroke(sleeve, with: .color(palette.coin), lineWidth: 4.4 * scale)
            var cloth = Path()
            cloth.move(to: banner(0, 128))
            cloth.addQuadCurve(to: banner(28, 104), control: banner(24, 126))
            cloth.addLine(to: banner(27, 44))
            cloth.addQuadCurve(to: banner(0, 34), control: banner(18, 30))
            cloth.closeSubpath()
            context.fill(cloth, with: .color(palette.banner))
            var mark = Path()
            for left in [22.0, 13.0] {
                mark.move(to: banner(left, 80))
                mark.addLine(to: banner(left - 3, 92))
                mark.addLine(to: banner(left - 9, 80))
                mark.closeSubpath()
            }
            context.fill(mark, with: .color(Color.white.opacity(0.95)))

            if let rockX = Mountain.rockX(index) {
                var stone = context
                let base = point(rockX, Mountain.snow(rockX) + 8)
                stone.translateBy(x: base.x, y: base.y)
                stone.rotate(by: Angle(radians: Mountain.slopeAngle(rockX)))
                stone.draw(boulder, in: CGRect(x: -34 * scale, y: -32 * scale, width: 68 * scale, height: 34 * scale))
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
        let foot = point(engine.riderX, engine.riderY)
        // The shadow stays on the snow and spreads as the rider climbs.
        let far = min(1, engine.altitude / 220)
        let ground = point(engine.riderX + 10 + 40 * far, Mountain.height(engine.riderX + 10 + 40 * far) + 7)
        var shade = context
        shade.translateBy(x: ground.x, y: ground.y)
        shade.rotate(by: Angle(radians: Mountain.slopeAngle(engine.riderX)))
        let reach = (44 + 16 * far) * scale
        shade.fill(
            Path(ellipseIn: CGRect(x: -reach, y: -reach * 0.13, width: reach * 2, height: reach * 0.26)),
            with: .color(palette.shadow.opacity(1 - 0.6 * far))
        )

        var rider = context
        rider.translateBy(x: foot.x, y: foot.y)
        rider.scaleBy(x: scale, y: scale)
        // Rotate around the hips in the air and around the board on snow.
        let pivot = engine.isAirborne ? -24.0 : 0.0
        rider.translateBy(x: 0, y: pivot)
        // Tucking tips the rider into the slope, braking sits back on the tail.
        rider.rotate(by: Angle(radians: engine.rotation + (engine.isAirborne ? 0 : engine.lean * 0.17)))
        if let spin = engine.spinProgress {
            let turn = cos(spin * 2 * .pi)
            rider.scaleBy(x: abs(turn) < 0.2 ? (turn < 0 ? -0.2 : 0.2) : turn, y: 1)
        }
        let tucked = engine.isAirborne || engine.crouch > 0.7 || engine.lean > 0.5
        let width = 98.0
        let height = width * (tucked ? 424.0 : 462.0) / 640.0
        rider.draw(tucked ? flying : riding, in: CGRect(x: -width / 2, y: 2 - height - pivot, width: width, height: height))
    }

    // MARK: - Snow

    private func drawParticles(_ context: GraphicsContext) {
        for p in engine.particles where p.isPuff {
            let t = max(0, min(1, p.life / p.maxLife))
            let center = point(p.x, p.y)
            let radius = p.radius * (2.1 - 1.3 * t) * scale
            context.fill(
                Path(ellipseIn: circle(center, radius)),
                with: .radialGradient(
                    Gradient(colors: [palette.crest.opacity(0.62 * t), palette.crest.opacity(0)]),
                    center: center, startRadius: 0, endRadius: radius
                )
            )
        }
        var buckets = [Path(), Path(), Path()]
        for p in engine.particles where !p.isPuff {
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
        // Each flake is drawn as the streak it leaves during one 1/40 s exposure.
        let exposure = 1.0 / 40.0
        let streakX = (engine.speed * drift + speed * 0.5) * exposure * unit
        var flakes = Path()
        for i in 0..<count {
            let rate = 0.7 + 0.6 * Mountain.hash(seed + i)
            let sway = sin(engine.time * 1.3 + Double(i)) * 9
            let rawX = Mountain.hash(seed + i + 300) * spanX - (engine.riderX * drift + engine.time * speed * 0.5) * unit + sway
            let rawY = Mountain.hash(seed + i + 600) * spanY + engine.time * speed * rate * unit
            let x = rawX - (rawX / spanX).rounded(.down) * spanX - 20
            let y = rawY - (rawY / spanY).rounded(.down) * spanY - 20
            flakes.move(to: CGPoint(x: x, y: y))
            flakes.addLine(to: CGPoint(x: x + streakX, y: y - speed * rate * exposure * unit))
        }
        context.stroke(
            flakes, with: .color(Color.white.opacity(opacity)),
            style: StrokeStyle(lineWidth: radius * 1.8 * unit, lineCap: .round)
        )
    }
}
