import CoreGraphics
import Foundation
#if os(WASI)
import WASILibc
#endif

public struct SnowParticle: Sendable {
    public var x: Double
    public var y: Double
    public var vx: Double
    public var vy: Double
    public var radius: Double
    public var life: Double
    public var maxLife: Double
    /// Soft powder cloud that hangs in the air, instead of a falling clump.
    public var isPuff = false
}

public struct Pickup: Sendable {
    public let id: Int
    public let x: Double
    public let y: Double
    public let isStar: Bool
}

public struct ScarfNode: Sendable {
    public var x: Double
    public var y: Double
    public var px: Double
    public var py: Double
}

public struct TrickPopup: Sendable {
    public var title: String
    public var detail: String
    public var age: Double = 0
    public static let duration: Double = 1.5
}

/// The mountain: a pure function of world x (points, y down), so physics and renderer always agree.
public enum Mountain {
    /// One feature group (kicker, coin arc, sometimes a rock) repeats every `segment` points.
    public static let segment: Double = 1950
    public static let kickerOffset: Double = 1165
    public static let kickerLength: Double = 210
    public static let kickerHeight: Double = 60
    public static let kickerDrop: Double = 36
    public static let rockOffset: Double = 420
    /// The first rocks appear only after the player has had time to learn the controls.
    public static let firstRockSegment: Int = 4

    public static func snow(_ x: Double) -> Double {
        x * 0.28 + sin(x * 0.0026) * 66.0 + sin(x * 0.0059 + 1.3) * 22.0
    }

    public static func height(_ x: Double) -> Double {
        let local = x - (x / segment).rounded(.down) * segment - kickerOffset
        if local > 0 && local <= kickerLength {
            return snow(x) - kickerHeight * pow(local / kickerLength, 1.9)
        }
        if local > kickerLength && local < kickerLength + kickerDrop {
            return snow(x) - kickerHeight * (1.0 - (local - kickerLength) / kickerDrop)
        }
        return snow(x)
    }

    public static func slopeAngle(_ x: Double) -> Double {
        atan2(height(x + 9) - height(x - 9), 18)
    }

    public static func segmentIndex(_ x: Double) -> Int { Int((x / segment).rounded(.down)) }

    public static func kickerLip(_ index: Int) -> Double {
        Double(index) * segment + kickerOffset + kickerLength
    }

    public static func rockX(_ index: Int) -> Double? {
        guard index >= firstRockSegment && index % 2 == 0 else { return nil }
        return Double(index) * segment + rockOffset
    }

    public static func pickups(_ index: Int) -> [Pickup] {
        guard index >= 0 else { return [] }
        let lip = kickerLip(index)
        let lipY = snow(lip) - kickerHeight
        var items: [Pickup] = []
        for i in 0..<4 {
            let x = Double(index) * segment + 690 + Double(i) * 76
            items.append(Pickup(id: index * 16 + i, x: x, y: snow(x) - 26, isStar: false))
        }
        for i in 0..<5 {
            let t = Double(i) / 4.0
            let arc = sin((0.18 + t * 0.64) * .pi)
            items.append(Pickup(id: index * 16 + 4 + i, x: lip + 80 + t * 440, y: lipY + t * 100 - arc * 112, isStar: false))
        }
        items.append(Pickup(id: index * 16 + 9, x: lip + 300, y: lipY - 150, isStar: true))
        return items
    }

    public static func hash(_ n: Int) -> Double {
        let v = sin(Double(n) * 127.1 + 311.7) * 43758.5453
        return v - v.rounded(.down)
    }
}

/// Powderline physics: one-touch snowboarding.
/// Tap anywhere to jump, hold in the air to backflip, tap again in the air for a 360.
@MainActor
public final class PowderlineEngine {
    // Tunable gameplay constants (targeted by Quick Mods and good first edits for a coding agent)
    public static let gravity: Double = 920.0
    public static let baseSpeed: Double = 420.0
    public static let jumpVelocity: Double = -430.0
    public static let rampBoostVelocity: Double = -560.0
    public static let isNightMode: Bool = false

    public static let hintDuration: Double = 2.0
    public static let hintFade: Double = 0.6

    // Rider
    public private(set) var riderX: Double = 0
    public private(set) var riderY: Double = Mountain.height(0)
    public private(set) var speed: Double = PowderlineEngine.baseSpeed
    public private(set) var verticalVelocity: Double = 0
    public private(set) var isAirborne: Bool = false
    public private(set) var rotation: Double = Mountain.slopeAngle(0)
    public private(set) var crouch: Double = 0.35
    public private(set) var spinProgress: Double? = nil
    public private(set) var scarf: [ScarfNode] = []

    // Scoring
    public private(set) var score: Int = 0
    public private(set) var bestScore: Int = 0
    public private(set) var coins: Int = 0
    public private(set) var combo: Int = 1
    public private(set) var popup: TrickPopup? = nil

    // World effects
    public private(set) var particles: [SnowParticle] = []
    public private(set) var trail: [(start: Double, end: Double)] = [(0, 0)]
    public private(set) var collected: Set<Int> = []
    public private(set) var time: Double = 0

    // Camera
    public private(set) var cameraY: Double = Mountain.height(0)
    public private(set) var zoom: Double = 1
    /// Smoothed speed relative to cruising: above 0 the camera falls behind and opens up.
    public private(set) var rush: Double = 0
    /// Landing impact still ringing through the camera, 0...1.
    public private(set) var jolt: Double = 0

    /// Steering dial, -1 (brake) ... 1 (tuck).
    public private(set) var lean: Double = 0
    public private(set) var isPaused = false

    /// The FLIP button finishes the turn on its own: flips owed in this jump.
    private var flipTarget = 0
    private var isPressed = false
    private var pressAge: Double = 0
    private var pressStartedInAir = false
    private var angularVelocity: Double = 0
    private var flips: Int = 0
    private var pendingPoints: Int = 0
    private var tumble: Double = 0
    private var invulnerable: Double = 0
    private var hasPlayed = false
    private var scoredDistance: Double = 0
    private var noise: Int = 0
    private var lastTick: Double? = nil

    public init() {
        let neck = neckPosition
        scarf = (0..<11).map { i in
            let x = neck.x - Double(i) * 5.0
            return ScarfNode(x: x, y: neck.y, px: x, py: neck.y)
        }
    }

    public var isTumbling: Bool { tumble > 0 }
    public var altitude: Double { max(0, Mountain.height(riderX) - riderY) }

    public var hintOpacity: Double {
        max(0, min(1, (Self.hintDuration + Self.hintFade - time) / Self.hintFade))
    }

    // MARK: - One-touch input

    /// Any control ends the self-playing preview.
    private func beginPlaying() {
        guard !hasPlayed else { return }
        hasPlayed = true
        isPressed = false
        score = 0
        coins = 0
        combo = 1
    }

    public func pressBegan() {
        beginPlaying()
        guard !isPressed else { return }
        isPressed = true
        pressAge = 0
        pressStartedInAir = isAirborne
        if !isAirborne && !isTumbling { jump() }
    }

    public func flip() {
        guard !isPaused, !isTumbling else { return }
        beginPlaying()
        if !isAirborne {
            pressBegan()
            pressEnded()
        }
        flipTarget = flips + 1
    }

    public func steer(_ value: Double) {
        beginPlaying()
        lean = max(-1, min(1, value))
    }

    public func togglePause() {
        isPaused.toggle()
    }

    public func pressEnded() {
        guard isPressed else { return }
        isPressed = false
        if pressStartedInAir && isAirborne && pressAge < TrickConfig.holdDelay && spinProgress == nil {
            spinProgress = 0
            playSfx("pop", volume: 0.5, pitch: 1.12)
        }
    }

    private func jump() {
        let local = riderX - Double(Mountain.segmentIndex(riderX)) * Mountain.segment - Mountain.kickerOffset
        let onKicker = local > Mountain.kickerLength * 0.3 && local <= Mountain.kickerLength
        launch(velocity: onKicker ? Self.rampBoostVelocity : Self.jumpVelocity)
        playSfx(onKicker ? "boost" : "jump", volume: 0.75, pitch: onKicker ? 1.12 : 1.0)
    }

    private func launch(velocity: Double) {
        // Carry the downhill motion into the air so a jump feels the same on any pitch.
        let snowAngle = atan2(Mountain.snow(riderX + 9) - Mountain.snow(riderX - 9), 18)
        verticalVelocity = velocity + tan(snowAngle) * speed
        isAirborne = true
        angularVelocity = 0
        flips = 0
        flipTarget = 0
        pendingPoints = 0
        spinProgress = nil
        spray(count: 12, power: 1.0)
    }

    // MARK: - Simulation

    public func step(at date: Date) {
        let now = date.timeIntervalSince1970
        let elapsed = now - (lastTick ?? now - 1.0 / 60.0)
        guard elapsed > 1e-6 else { return }
        lastTick = now
        step(dt: min(0.05, elapsed))
    }

    public func step(dt: Double) {
        guard !isPaused else { return }
        time += dt
        if isPressed { pressAge += dt }
        invulnerable = max(0, invulnerable - dt)
        if !hasPlayed { autopilot() }

        let pitch = sin(Mountain.slopeAngle(riderX))
        let cruise = Self.baseSpeed * (1.0 + (isAirborne ? 0.12 : pitch * 0.55)) * (1.0 + lean * 0.45) + min(90.0, riderX * 0.004)
        speed += ((isTumbling ? cruise * 0.35 : cruise) - speed) * min(1, dt * 2.2)

        let previousX = riderX
        riderX += speed * dt
        if isAirborne { fly(dt: dt) } else { ride(from: previousX, dt: dt) }

        collectPickups()
        hitRocks()
        scoreDistance()
        updateCamera(dt: dt)
        updateScarf(dt: dt)
        updateParticles(dt: dt)
        if var current = popup {
            current.age += dt
            popup = current.age < TrickPopup.duration ? current : nil
        }
    }

    /// Until the first touch the rider plays itself, so the preview is alive while you edit.
    private func autopilot() {
        let index = Mountain.segmentIndex(riderX)
        let toLip = Mountain.kickerLip(index) - riderX
        if !isAirborne && toLip > 0 && toLip < speed * 0.05 { jump() }
        if !isAirborne, let rock = Mountain.rockX(index), rock > riderX, rock - riderX < speed * 0.36 { jump() }
        isPressed = isAirborne && pendingAutoFlip
        pressAge = isPressed ? 1 : 0
    }

    private var pendingAutoFlip: Bool {
        // Only off a kicker: a hop over a rock is too short for a whole turn.
        riderX > Mountain.kickerLip(Mountain.segmentIndex(riderX))
            && Mountain.segmentIndex(riderX) % 2 == 0 && flips == 0 && altitude > 24 && rotation > -.pi * 1.7
    }

    private func ride(from previousX: Double, dt: Double) {
        let lip = Mountain.kickerLip(Mountain.segmentIndex(previousX))
        if previousX <= lip && riderX > lip && !isTumbling {
            riderX = lip
            riderY = Mountain.height(lip)
            launch(velocity: Self.rampBoostVelocity * 0.72)
            playSfx("boost", volume: 0.7, pitch: 1.0)
            return
        }
        riderY = Mountain.height(riderX)
        trail[trail.count - 1].end = riderX
        let snowAngle = Mountain.slopeAngle(riderX)
        if isTumbling {
            tumble = max(0, tumble - dt)
            rotation += dt * 9.0 * (0.3 + tumble)
            if tumble == 0 {
                rotation = snowAngle
                invulnerable = 1.2
            }
            spray(count: 2, power: 0.7)
        } else {
            rotation += (snowAngle - rotation) * min(1, dt * 14)
            crouch += (0.35 + 0.12 * sin(time * 2.1) - crouch) * min(1, dt * 7)
            // Carving either way throws more snow than running flat.
            spray(count: 2, power: 0.45 + abs(sin(time * 1.7)) * 0.2 + abs(lean) * 0.45)
        }
    }

    private func fly(dt: Double) {
        verticalVelocity += Self.gravity * dt
        riderY += verticalVelocity * dt

        let turn = 2.0 * Double.pi
        let isFlipping = (flips < flipTarget || (isPressed && pressAge >= TrickConfig.holdDelay)) && spinProgress == nil
        if isFlipping {
            angularVelocity += (-turn / TrickConfig.backflipDuration - angularVelocity) * min(1, dt * 14)
        } else {
            // Released: finish the turn if it is mostly done, otherwise level the board out.
            let level = -turn * (-rotation / turn + 0.6).rounded(.down) + 0.12
            angularVelocity += ((level - rotation) * 7.0 - angularVelocity) * min(1, dt * 12)
        }
        rotation += angularVelocity * dt
        crouch += ((isFlipping ? 0.95 : 0.12) - crouch) * min(1, dt * 10)

        if Int(-rotation / turn + 0.12) > flips {
            flips += 1
            award(TrickConfig.backflipTitle(count: flips), points: TrickConfig.backflipPoints * flips)
        }
        if let progress = spinProgress {
            let next = progress + dt / TrickConfig.spin360Duration
            spinProgress = next < 1 ? next : nil
            if next >= 1 { award(TrickConfig.spin360Label, points: TrickConfig.spin360Points) }
        }
        if riderY >= Mountain.height(riderX) { land() }
    }

    private func award(_ title: String, points: Int) {
        pendingPoints += points
        popup = TrickPopup(title: title, detail: "+\(points * combo)")
        playSfx("trick", volume: 0.8, pitch: 1.0 + Double(combo) * 0.06)
    }

    private func land() {
        let turn = 2.0 * Double.pi
        let snowAngle = Mountain.slopeAngle(riderX)
        riderY = Mountain.height(riderX)
        isAirborne = false
        trail.append((riderX, riderX))
        let offset = rotation - snowAngle
        let error = abs(offset - (offset / turn).rounded() * turn)
        rotation = rotation - (rotation / turn).rounded() * turn
        let impact = min(1.0, max(0, verticalVelocity) / 700)
        verticalVelocity = 0
        // Holding through the landing never carries a flip into the next jump.
        isPressed = false
        if error > TrickConfig.landingTolerance || spinProgress.map({ $0 < 0.75 }) == true {
            wipeOut()
            return
        }
        crouch = 1
        jolt = max(jolt, impact)
        spray(count: 22 + Int(impact * 30), power: 0.8 + impact * 0.9)
        playSfx("land", volume: 0.5 + impact * 0.3, pitch: 1.0)
        if pendingPoints > 0 {
            if hasPlayed {
                addScore(pendingPoints * combo)
                combo = min(9, combo + 1)
            }
            pendingPoints = 0
        }
        spinProgress = nil
    }

    private func wipeOut() {
        tumble = 0.9
        combo = 1
        pendingPoints = 0
        spinProgress = nil
        popup = TrickPopup(title: "WIPEOUT", detail: "Combo lost")
        spray(count: 40, power: 1.5)
        playSfx("crash", volume: 0.7, pitch: 0.9)
    }

    private func hitRocks() {
        guard !isTumbling && invulnerable == 0,
              let rock = Mountain.rockX(Mountain.segmentIndex(riderX)),
              abs(rock - riderX) < 17, riderY > Mountain.snow(rock) - 22 else { return }
        isAirborne = false
        riderY = Mountain.height(riderX)
        trail.append((riderX, riderX))
        wipeOut()
    }

    private func collectPickups() {
        let index = Mountain.segmentIndex(riderX)
        for item in Mountain.pickups(index - 1) + Mountain.pickups(index) where !collected.contains(item.id) {
            let reach: Double = item.isStar ? 40 : 32
            guard abs(item.x - riderX) < reach && abs(item.y - (riderY - 22)) < reach + 6 else { continue }
            collected.insert(item.id)
            if item.isStar {
                addScore(250)
                popup = TrickPopup(title: "STAR", detail: "+250")
                playSfx("chime", volume: 0.8, pitch: 1.2)
            } else {
                coins += 1
                addScore(10)
                playSfx("coin", volume: 0.45, pitch: 1.0 + Double(item.id % 16) * 0.03)
            }
            for i in 0..<6 {
                let a = Double(i) / 6.0 * 2.0 * .pi
                particles.append(SnowParticle(
                    x: item.x, y: item.y, vx: speed * 0.6 + cos(a) * 70, vy: sin(a) * 70 - 30,
                    radius: 1.8, life: 0.4, maxLife: 0.4
                ))
            }
        }
        collected = collected.filter { $0 / 16 >= index - 2 }
    }

    private func scoreDistance() {
        guard riderX - scoredDistance >= 60 else { return }
        scoredDistance = riderX
        addScore(1)
    }

    private func addScore(_ points: Int) {
        guard hasPlayed else { return }
        score += points
        bestScore = max(bestScore, score)
    }

    // MARK: - Camera, scarf, snow

    private func updateCamera(dt: Double) {
        let ground = Mountain.snow(riderX + speed * 0.2)
        cameraY += (ground * 0.42 + riderY * 0.58 - cameraY) * min(1, dt * 7)
        let lift = min(1, altitude / 260)
        let target = 1.0 - 0.34 * lift * lift * (3 - 2 * lift)
        rush += (speed / Self.baseSpeed - 1 - rush) * min(1, dt * 4)
        zoom += (target * (1 - 0.16 * max(0, min(1, rush))) - zoom) * min(1, dt * 3.2)
        jolt *= exp(-dt * 7)
    }

    /// Where the scarf is tied, in world space, following the rider's rotation.
    private var neckPosition: (x: Double, y: Double) {
        let localX = 4.0
        let localY = -50.0
        return (
            riderX + localX * cos(rotation) - localY * sin(rotation),
            riderY + localX * sin(rotation) + localY * cos(rotation)
        )
    }

    private func updateScarf(dt: Double) {
        let neck = neckPosition
        let segment = 5.0
        for i in 1..<scarf.count {
            let vx = (scarf[i].x - scarf[i].px) * 0.90
            let vy = (scarf[i].y - scarf[i].py) * 0.90
            let flutter = sin(time * 15.0 - Double(i) * 0.95) * 900.0 * Double(i) / 10.0
            scarf[i].px = scarf[i].x
            scarf[i].py = scarf[i].y
            scarf[i].x += vx - 620.0 * dt * dt
            scarf[i].y += vy + (130.0 + flutter) * dt * dt
        }
        scarf[0] = ScarfNode(x: neck.x, y: neck.y, px: neck.x, py: neck.y)
        for _ in 0..<6 {
            for i in 1..<scarf.count {
                let dx = scarf[i].x - scarf[i - 1].x
                let dy = scarf[i].y - scarf[i - 1].y
                let correction = (segment - max(1e-4, (dx * dx + dy * dy).squareRoot())) / max(1e-4, (dx * dx + dy * dy).squareRoot())
                let share = i == 1 ? 1.0 : 0.5
                scarf[i].x += dx * correction * share
                scarf[i].y += dy * correction * share
                if i > 1 {
                    scarf[i - 1].x -= dx * correction * 0.5
                    scarf[i - 1].y -= dy * correction * 0.5
                }
            }
        }
    }

    private func random() -> Double {
        noise += 1
        return Mountain.hash(noise)
    }

    private func spray(count: Int, power: Double) {
        for _ in 0..<count where particles.count < 170 {
            let isPuff = random() > 0.55
            let life = (isPuff ? 0.45 : 0.3) + random() * 0.45 * power
            // Powder is thrown up off the tail and left behind, so it streams back as a plume.
            particles.append(SnowParticle(
                x: riderX - 30 + random() * 16 - random() * 46 * max(0, power - 0.9),
                y: riderY - (isPuff ? 5 : 1),
                vx: speed * (0.25 + random() * 0.35 * (1 + power)),
                vy: -(isPuff ? 30 + random() * 70 : 40 + random() * 170) * power,
                radius: isPuff ? 9 + random() * 11 * min(1.6, 0.6 + power) : 0.9 + random() * 1.9,
                life: life,
                maxLife: life,
                isPuff: isPuff
            ))
        }
    }

    private func updateParticles(dt: Double) {
        for i in particles.indices {
            particles[i].x += particles[i].vx * dt
            particles[i].y += particles[i].vy * dt
            particles[i].vx *= 1 - min(1, dt * (particles[i].isPuff ? 4.5 : 1.6))
            particles[i].vy += (particles[i].isPuff ? 90 : 420) * dt
            particles[i].life -= dt
        }
        particles.removeAll { $0.life <= 0 || $0.y > Mountain.height($0.x) + ($0.isPuff ? 40 : 6) }
        let horizon = riderX - 1100
        let currentRun = trail[trail.count - 1].start
        trail.removeAll { $0.end < horizon && $0.end < currentRun }
    }

    private func playSfx(_ name: String, volume: Double, pitch: Double) {
        #if os(WASI)
        let json = "{\"op\":\"sfx\",\"name\":\"\(name)\",\"volume\":\(volume),\"pitch\":\(pitch)}"
        let bytes = Array(json.utf8)
        let fd = "/.openpeach_host/audio_cmd".withCString { WASILibc.open($0, WASILibc.O_RDWR) }
        guard fd >= 0 else { return }
        defer { _ = WASILibc.close(fd) }
        bytes.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return }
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
}
