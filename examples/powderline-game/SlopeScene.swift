import CoreGraphics
import Foundation
import SwiftUI
#if os(WASI)
import WASILibc
#endif

/// Physics, procedural snow slope, particles, and renderer for Powderline.
public struct SnowParticle: Sendable {
    public var x: Double
    public var y: Double
    public var vx: Double
    public var vy: Double
    public var radius: Double
    public var life: Double
}

@MainActor
public final class PowderlineEngine {
    // Tunable gameplay constants (targeted by Quick Mods & AI chat edits)
    public static let gravity: Double = 920.0
    public static let baseSpeed: Double = 240.0
    public static let jumpVelocity: Double = -430.0
    public static let rampBoostVelocity: Double = -540.0
    public static let isNightMode: Bool = false

    public private(set) var distance: Double = 0
    public private(set) var speed: Double = PowderlineEngine.baseSpeed
    public private(set) var riderY: Double = 0
    public private(set) var riderVy: Double = 0
    public private(set) var isAirborne: Bool = false
    public private(set) var airTime: Double = 0
    public private(set) var riderRotation: Double = 0
    public private(set) var riderScaleX: Double = 1.0

    public private(set) var score: Int = 0
    public private(set) var bestScore: Int = 0
    public private(set) var combo: Int = 1
    public private(set) var pendingAirPoints: Int = 0
    public private(set) var tricksInAir: Int = 0
    public private(set) var activeTrick: ActiveTrick? = nil

    public private(set) var calloutText: String = "TAP JUMP ON RAMPS, THEN FLIP!"
    public private(set) var calloutTimer: Double = 2.8
    public private(set) var flashTimer: Double = 0
    public private(set) var frameCount: Int = 0

    public private(set) var sprayParticles: [SnowParticle] = []
    public private(set) var viewportHeight: Double = 620.0
    private var lastTickTime: Double? = nil

    public init() {
        riderY = terrainHeight(at: 0) * viewportHeight
    }

    public func reset() {
        if score > bestScore { bestScore = score }
        distance = 0
        speed = Self.baseSpeed
        riderY = terrainHeight(at: 0) * viewportHeight
        riderVy = 0
        isAirborne = false
        airTime = 0
        riderRotation = 0
        riderScaleX = 1.0
        score = 0
        combo = 1
        pendingAirPoints = 0
        tricksInAir = 0
        activeTrick = nil
        sprayParticles.removeAll()
        calloutText = "FRESH POWDER — GO!"
        calloutTimer = 1.8
        flashTimer = 0
        frameCount = 0
        lastTickTime = nil
    }

    /// Procedural mountain terrain with smooth rolling hills and launch kickers.
    public func terrainHeight(at worldX: Double) -> Double {
        let base: Double = 0.67
        let gentleWave = sin(worldX * 0.0055) * 0.075 + cos(worldX * 0.011) * 0.032
        // Periodic jump kickers every 460pt
        let cycle = worldX.truncatingRemainder(dividingBy: 460.0)
        let localX = cycle < 0 ? cycle + 460.0 : cycle
        var kicker: Double = 0
        if localX > 280.0 && localX < 380.0 {
            let t = (localX - 280.0) / 100.0
            kicker = -pow(t, 1.8) * 0.135
        } else if localX >= 380.0 && localX < 415.0 {
            let t = (localX - 380.0) / 35.0
            kicker = -(1.0 - t) * 0.135
        }
        return base + gentleWave + kicker
    }

    public func isOnKicker(at worldX: Double) -> Bool {
        let cycle = worldX.truncatingRemainder(dividingBy: 460.0)
        let localX = cycle < 0 ? cycle + 460.0 : cycle
        return localX > 315.0 && localX < 390.0
    }

    public func terrainSlopeAngle(at worldX: Double, canvasHeight: Double) -> Double {
        let dx: Double = 10.0
        let y1 = terrainHeight(at: worldX - dx) * canvasHeight
        let y2 = terrainHeight(at: worldX + dx) * canvasHeight
        return atan2(y2 - y1, dx * 2.0)
    }

    public func triggerJump() {
        if !isAirborne {
            let boosted = isOnKicker(at: distance)
            riderVy = boosted ? Self.rampBoostVelocity : Self.jumpVelocity
            isAirborne = true
            airTime = 0
            pendingAirPoints = 0
            tricksInAir = 0
            if boosted {
                calloutText = "BIG AIR!"
                calloutTimer = 1.2
                playSfx("boost", volume: 0.85, pitch: 1.15)
            } else {
                playSfx("jump", volume: 0.72, pitch: 1.0)
            }
            spawnSpray(count: 10, burst: true)
        } else if activeTrick == nil {
            // Midair second tap gives a small tweak / grab
            triggerTrick(.indieGrab)
        }
    }

    public func triggerTrick(_ kind: TrickKind) {
        if !isAirborne {
            // Auto-hop if tapped on ground (modest hop so JUMP stays the highest launch)
            riderVy = Self.jumpVelocity * 0.85
            isAirborne = true
            airTime = 0
            pendingAirPoints = 0
            tricksInAir = 0
            playSfx("jump", volume: 0.7, pitch: 1.04)
            spawnSpray(count: 8, burst: true)
        }
        guard activeTrick == nil else { return }
        let trick = ActiveTrick.make(kind)
        activeTrick = trick
        calloutText = "\(trick.label) +\(trick.points)"
        calloutTimer = 1.4
        playSfx("pop", volume: 0.55, pitch: 1.12)
    }

    public func step(at date: Date, canvasHeight: Double? = nil) {
        let now = date.timeIntervalSince1970
        let rawDt: Double
        if let last = lastTickTime {
            if abs(now - last) < 1e-6 { return }
            rawDt = now - last
        } else {
            rawDt = 1.0 / 60.0
        }
        lastTickTime = now
        let dt = min(0.05, max(1.0 / 240.0, rawDt))
        step(dt: dt, canvasHeight: canvasHeight)
    }

    public func step(dt: Double, canvasHeight: Double? = nil) {
        frameCount += 1
        let h = max(240.0, canvasHeight ?? viewportHeight)

        // Gradually accelerate as score increases
        let targetSpeed = Self.baseSpeed + min(140.0, Double(score) * 0.018)
        speed += (targetSpeed - speed) * min(1.0, dt * 2.5)
        let dx = speed * dt
        distance += dx

        // Distance points
        if frameCount % 6 == 0 {
            score += 2
            if score > bestScore { bestScore = score }
        }

        let groundY = terrainHeight(at: distance) * h
        let riderXNorm: Double = 0.27

        if !isAirborne {
            let prevGroundY = terrainHeight(at: distance - dx) * h
            let slopeDrop = groundY - prevGroundY
            let dropRate = slopeDrop / max(1e-4, dx)
            // Launch naturally off kicker lip using frame-rate-independent slope derivative
            if dropRate > 1.2 && isOnKicker(at: distance - 18.0) {
                isAirborne = true
                riderVy = Self.rampBoostVelocity * 0.85
                airTime = 0
                pendingAirPoints = 0
                tricksInAir = 0
                calloutText = "KICKER LAUNCH!"
                calloutTimer = 1.0
                playSfx("boost", volume: 0.8, pitch: 1.05)
                spawnSpray(count: 8, burst: true)
            } else {
                riderY = groundY
                riderVy = 0
                riderRotation = terrainSlopeAngle(at: distance, canvasHeight: h)
                riderScaleX = 1.0
                if frameCount % 3 == 0 {
                    spawnSpray(count: 1, burst: false)
                }
            }
        } else {
            airTime += dt
            riderVy += Self.gravity * dt
            riderY += riderVy * dt

            if var trick = activeTrick {
                trick.elapsed += dt
                riderRotation = trick.rotationRadians
                riderScaleX = trick.scaleX
                if trick.elapsed >= trick.duration && !trick.completed {
                    trick.completed = true
                    tricksInAir += 1
                    let earned = trick.points * combo
                    pendingAirPoints += earned
                    calloutText = "\(trick.label) +\(earned)"
                    calloutTimer = 1.6
                    flashTimer = 0.25
                    activeTrick = nil
                    riderRotation = 0
                    riderScaleX = 1.0
                    playSfx("trick", volume: 0.85, pitch: 1.0 + Double(combo) * 0.08)
                } else {
                    activeTrick = trick
                }
            } else {
                // Gentle nose pitch in air
                riderRotation = max(-0.45, min(0.45, riderVy * 0.0007))
                riderScaleX = 1.0
            }

            // Landing check: evaluate unfinished activeTrick FIRST so landing mid-trick
            // never permanently locks trick buttons or banks unlanded points.
            if riderY >= groundY {
                riderY = groundY
                riderVy = 0
                isAirborne = false
                if activeTrick != nil {
                    activeTrick = nil
                    pendingAirPoints = 0
                    tricksInAir = 0
                    combo = 1
                    calloutText = "SKETCHY LANDING"
                    calloutTimer = 1.1
                    playSfx("crash", volume: 0.7, pitch: 0.9)
                } else if tricksInAir > 0 {
                    let banked = pendingAirPoints
                    score += banked
                    if score > bestScore { bestScore = score }
                    pendingAirPoints = 0
                    tricksInAir = 0
                    combo = min(8, combo + 1)
                    calloutText = "CLEAN LANDING! +\(banked) (\(combo)x)"
                    calloutTimer = 1.5
                    flashTimer = 0.2
                    playSfx("land", volume: 0.8, pitch: 1.0 + Double(combo) * 0.06)
                }
                riderRotation = terrainSlopeAngle(at: distance, canvasHeight: h)
                riderScaleX = 1.0
                spawnSpray(count: 12, burst: true)
            }
        }

        // Update timers
        if calloutTimer > 0 { calloutTimer = max(0, calloutTimer - dt) }
        if flashTimer > 0 { flashTimer = max(0, flashTimer - dt) }

        // Update snow spray particles
        var nextParticles: [SnowParticle] = []
        nextParticles.reserveCapacity(sprayParticles.count)
        for var p in sprayParticles {
            p.x += p.vx * dt
            p.y += p.vy * dt
            p.vy += 320.0 * dt
            p.life -= dt
            if p.life > 0 {
                nextParticles.append(p)
            }
        }
        sprayParticles = nextParticles
        _ = riderXNorm
    }

    private func playSfx(_ name: String, volume: Double = 0.7, pitch: Double = 1.0) {
        #if os(WASI)
        let json = "{\"op\":\"sfx\",\"name\":\"\(name)\",\"volume\":\(volume),\"pitch\":\(pitch)}"
        let bytes = Array(json.utf8)
        let hostPath = "/.openpeach_host/audio_cmd"
        let fd = hostPath.withCString { cPath in
            WASILibc.open(cPath, WASILibc.O_RDWR)
        }
        guard fd >= 0 else { return }
        defer { _ = WASILibc.close(fd) }
        bytes.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return }
            var total = 0
            while total < bytes.count {
                let n = WASILibc.write(fd, base.advanced(by: total), bytes.count - total)
                if n <= 0 { break }
                total += n
            }
        }
        #else
        _ = (name, volume, pitch)
        #endif
    }

    private func spawnSpray(count: Int, burst: Bool) {
        if sprayParticles.count > 48 { return }
        for i in 0..<count {
            let angle = Double(i) * 1.1 + Double(frameCount) * 0.37
            let vx = -(80.0 + abs(sin(angle)) * (burst ? 160.0 : 70.0))
            let vy = -(40.0 + abs(cos(angle)) * (burst ? 180.0 : 65.0))
            sprayParticles.append(
                SnowParticle(
                    x: 0,
                    y: 0,
                    vx: vx,
                    vy: vy,
                    radius: burst ? 3.2 : 2.2,
                    life: burst ? 0.55 : 0.35
                )
            )
        }
    }

    public func render(into context: inout GraphicsContext, size: CGSize) {
        let w = Double(size.width)
        let h = Double(size.height)
        guard w > 10, h > 10 else { return }

        // Keep physics viewport height synchronized with actual Canvas size so rider rides ON the snow
        if abs(h - viewportHeight) > 0.5 {
            let oldH = max(240.0, viewportHeight)
            viewportHeight = h
            if isAirborne {
                riderY = riderY * (h / oldH)
            } else {
                riderY = terrainHeight(at: distance) * h
            }
        }

        // 1. Sky backdrop
        let skyRect = CGRect(x: 0, y: 0, width: w, height: h)
        if Self.isNightMode {
            context.fill(Path(skyRect), with: .color(Color(red: 0.05, green: 0.08, blue: 0.19)))
            // Aurora ribbon
            var aurora = Path()
            aurora.move(to: CGPoint(x: 0, y: h * 0.24))
            for step in 0...12 {
                let x = w * Double(step) / 12.0
                let y = h * 0.20 + sin(Double(step) * 0.7 + distance * 0.004) * 28.0
                aurora.addLine(to: CGPoint(x: x, y: y))
            }
            aurora.addLine(to: CGPoint(x: w, y: h * 0.38))
            aurora.addLine(to: CGPoint(x: 0, y: h * 0.38))
            aurora.closeSubpath()
            context.fill(aurora, with: .color(Color(red: 0.16, green: 0.85, blue: 0.68, opacity: 0.22)))
        } else {
            context.fill(Path(skyRect), with: .color(Color(red: 0.54, green: 0.78, blue: 0.96)))
            // Upper sky tint
            let upperRect = CGRect(x: 0, y: 0, width: w, height: h * 0.42)
            context.fill(Path(upperRect), with: .color(Color(red: 0.36, green: 0.65, blue: 0.93, opacity: 0.55)))
        }

        // Sun / Moon glow
        let orbCenter = CGPoint(x: w * 0.82, y: h * 0.16)
        let orbColor = Self.isNightMode
            ? Color(red: 0.90, green: 0.95, blue: 1.0)
            : Color(red: 1.0, green: 0.92, blue: 0.62)
        context.fill(
            Path(ellipseIn: CGRect(x: orbCenter.x - 34, y: orbCenter.y - 34, width: 68, height: 68)),
            with: .color(orbColor.opacity(0.24))
        )
        context.fill(
            Path(ellipseIn: CGRect(x: orbCenter.x - 20, y: orbCenter.y - 20, width: 40, height: 40)),
            with: .color(orbColor)
        )

        // 2. Distant mountain peaks (parallax 0.15x)
        var farPeaks = Path()
        farPeaks.move(to: CGPoint(x: 0, y: h))
        let farOffset = distance * 0.15
        for i in 0...14 {
            let x = w * Double(i) / 14.0
            let wx = farOffset + x
            let peakY = h * 0.44 - abs(sin(wx * 0.0042)) * h * 0.18 - cos(wx * 0.0021) * 18.0
            farPeaks.addLine(to: CGPoint(x: x, y: peakY))
        }
        farPeaks.addLine(to: CGPoint(x: w, y: h))
        farPeaks.closeSubpath()
        context.fill(
            farPeaks,
            with: .color(Self.isNightMode
                ? Color(red: 0.12, green: 0.18, blue: 0.34)
                : Color(red: 0.68, green: 0.81, blue: 0.94))
        )

        // 3. Mid-ground alpine ridge (parallax 0.35x)
        var midRidge = Path()
        midRidge.move(to: CGPoint(x: 0, y: h))
        let midOffset = distance * 0.35
        for i in 0...18 {
            let x = w * Double(i) / 18.0
            let wx = midOffset + x
            let ridgeY = h * 0.56 - abs(sin(wx * 0.0065 + 1.1)) * h * 0.11
            midRidge.addLine(to: CGPoint(x: x, y: ridgeY))
        }
        midRidge.addLine(to: CGPoint(x: w, y: h))
        midRidge.closeSubpath()
        context.fill(
            midRidge,
            with: .color(Self.isNightMode
                ? Color(red: 0.16, green: 0.25, blue: 0.44)
                : Color(red: 0.80, green: 0.89, blue: 0.98))
        )

        // 4. Foreground snow slope & kicker ramps
        let riderScreenX = w * 0.27
        let samples = 36
        var slopePath = Path()
        var crestPath = Path()
        for i in 0...samples {
            let sx = w * Double(i) / Double(samples)
            let worldX = distance + (sx - riderScreenX)
            let sy = terrainHeight(at: worldX) * h
            if i == 0 {
                slopePath.move(to: CGPoint(x: sx, y: sy))
                crestPath.move(to: CGPoint(x: sx, y: sy))
            } else {
                slopePath.addLine(to: CGPoint(x: sx, y: sy))
                crestPath.addLine(to: CGPoint(x: sx, y: sy))
            }
        }
        slopePath.addLine(to: CGPoint(x: w, y: h))
        slopePath.addLine(to: CGPoint(x: 0, y: h))
        slopePath.closeSubpath()

        context.fill(
            slopePath,
            with: .color(Self.isNightMode
                ? Color(red: 0.78, green: 0.86, blue: 0.95)
                : Color(red: 0.97, green: 0.99, blue: 1.0))
        )
        context.stroke(
            crestPath,
            with: .color(Self.isNightMode
                ? Color(red: 0.35, green: 0.85, blue: 0.95)
                : Color(red: 0.55, green: 0.77, blue: 0.95)),
            lineWidth: 3.5
        )

        // 5. Pine trees along the ridge
        let treeSpacing = 175.0
        let firstTree = floor((distance - riderScreenX) / treeSpacing) * treeSpacing
        for step in 0..<5 {
            let treeWorldX = firstTree + Double(step) * treeSpacing
            if isOnKicker(at: treeWorldX) { continue }
            let sx = riderScreenX + (treeWorldX - distance)
            guard sx > -30 && sx < w + 30 else { continue }
            let sy = terrainHeight(at: treeWorldX) * h
            var tree = Path()
            tree.move(to: CGPoint(x: sx, y: sy - 38))
            tree.addLine(to: CGPoint(x: sx - 13, y: sy - 4))
            tree.addLine(to: CGPoint(x: sx + 13, y: sy - 4))
            tree.closeSubpath()
            context.fill(
                tree,
                with: .color(Self.isNightMode
                    ? Color(red: 0.11, green: 0.28, blue: 0.34)
                    : Color(red: 0.14, green: 0.42, blue: 0.36))
            )
        }

        // 6. Snow spray particles
        let riderDrawY = min(h - 24, max(40, riderY))
        for p in sprayParticles {
            let px = riderScreenX + p.x
            let py = riderDrawY + p.y
            let r = p.radius
            context.fill(
                Path(ellipseIn: CGRect(x: px - r, y: py - r, width: r * 2, height: r * 2)),
                with: .color(Color.white.opacity(min(1.0, p.life * 2.0)))
            )
        }

        // 7. Snowboarder character with rotation & flip animation
        context.drawLayer { layerCtx in
            layerCtx.translateBy(x: riderScreenX, y: riderDrawY - 16)
            layerCtx.rotate(by: Angle(radians: riderRotation))
            layerCtx.scaleBy(x: riderScaleX, y: 1.0)

            // Snowboard
            let boardRect = CGRect(x: -22, y: 11, width: 44, height: 6)
            layerCtx.fill(
                Path(roundedRect: boardRect, cornerRadius: 3),
                with: .color(Color(red: 0.98, green: 0.38, blue: 0.24))
            )

            // Legs / snow pants
            let legsRect = CGRect(x: -7, y: 0, width: 14, height: 12)
            layerCtx.fill(
                Path(roundedRect: legsRect, cornerRadius: 3),
                with: .color(Color(red: 0.12, green: 0.16, blue: 0.26))
            )

            // Jacket
            let jacketRect = CGRect(x: -9, y: -15, width: 18, height: 17)
            layerCtx.fill(
                Path(roundedRect: jacketRect, cornerRadius: 5),
                with: .color(Color(red: 0.99, green: 0.56, blue: 0.18))
            )

            // Scarf trail
            var scarf = Path()
            scarf.move(to: CGPoint(x: -8, y: -11))
            scarf.addLine(to: CGPoint(x: -24, y: -14 + sin(distance * 0.08) * 3.0))
            scarf.addLine(to: CGPoint(x: -22, y: -8 + sin(distance * 0.08) * 3.0))
            scarf.addLine(to: CGPoint(x: -8, y: -6))
            scarf.closeSubpath()
            layerCtx.fill(scarf, with: .color(Color(red: 0.16, green: 0.78, blue: 0.92)))

            // Helmet + goggles
            layerCtx.fill(
                Path(ellipseIn: CGRect(x: -7, y: -27, width: 14, height: 14)),
                with: .color(Color.white)
            )
            layerCtx.fill(
                Path(roundedRect: CGRect(x: 1, y: -23, width: 7, height: 5), cornerRadius: 2),
                with: .color(Color(red: 0.14, green: 0.20, blue: 0.34))
            )
        }

        // 8. Trick completion celebratory flash
        if flashTimer > 0 {
            context.fill(
                Path(skyRect),
                with: .color(Color(red: 1.0, green: 0.95, blue: 0.65, opacity: flashTimer * 0.45))
            )
        }

        // 9. Ambient falling snowflakes
        for i in 0..<18 {
            let fx = (Double(i) * 53.0 - distance * 0.45).truncatingRemainder(dividingBy: w)
            let drawX = fx < 0 ? fx + w : fx
            let fy = (Double(i) * 71.0 + Double(frameCount) * 1.6).truncatingRemainder(dividingBy: h * 0.85)
            context.fill(
                Path(ellipseIn: CGRect(x: drawX, y: fy, width: 3.0, height: 3.0)),
                with: .color(Color.white.opacity(0.65))
            )
        }
    }
}
