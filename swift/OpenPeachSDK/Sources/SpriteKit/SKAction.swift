import CoreGraphics
import Foundation
import UIKit
#if os(WASI)
import WASILibc
#endif

// MARK: - SKActionTimingMode

public enum SKActionTimingMode: Int, Equatable, Hashable, Sendable {
    case linear = 0
    case easeIn = 1
    case easeOut = 2
    case easeInEaseOut = 3

    internal func apply(_ t: Double) -> Double {
        let clamped = max(0.0, min(1.0, t))
        switch self {
        case .linear:
            return clamped
        case .easeIn:
            return clamped * clamped
        case .easeOut:
            let inv = 1.0 - clamped
            return 1.0 - inv * inv
        case .easeInEaseOut:
            if clamped < 0.5 {
                return 2.0 * clamped * clamped
            } else {
                let inv = -2.0 * clamped + 2.0
                return 1.0 - (inv * inv) * 0.5
            }
        }
    }
}

public typealias SKActionTimingFunction = @Sendable (Float) -> Float

// MARK: - SKAction

/// Clean-room SpriteKit action evaluated per-frame on `SKNode` instances.
open class SKAction: @unchecked Sendable {
    internal enum Kind {
        case moveBy(dx: CGFloat, dy: CGFloat)
        case moveTo(CGPoint)
        case moveToX(CGFloat)
        case moveToY(CGFloat)
        case rotateBy(CGFloat)
        case rotateTo(angle: CGFloat, shortestUnitArc: Bool)
        case scaleTo(x: CGFloat, y: CGFloat)
        case scaleBy(x: CGFloat, y: CGFloat)
        case scaleXTo(CGFloat)
        case scaleYTo(CGFloat)
        case fadeAlphaTo(CGFloat)
        case fadeAlphaBy(CGFloat)
        case colorize(color: UIColor?, colorBlendFactor: CGFloat)
        case wait(range: TimeInterval)
        case runBlock(@MainActor () -> Void)
        case runOnChild(name: String, action: SKAction)
        case removeFromParent
        case playSoundFile(name: String, wait: Bool)
        case customAction(@MainActor (SKNode, CGFloat) -> Void)
        case sequence([SKAction])
        case group([SKAction])
        case repeatCount(SKAction, Int)
        case repeatForever(SKAction)
    }

    public nonisolated(unsafe) static var audioCommandHandler: (@Sendable (String) -> Void)? = nil

    internal static func _emitAudioCommand(_ json: String) {
        if let handler = audioCommandHandler {
            handler(json)
            return
        }
        #if os(WASI)
        let hostPath = "/.openpeach_host/audio_cmd"
        let bytes = Array(json.utf8)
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
        #endif
    }

    internal let kind: Kind
    open var duration: TimeInterval
    open var timingMode: SKActionTimingMode = .linear
    open var timingFunction: SKActionTimingFunction?
    open var speed: CGFloat = 1.0

    internal init(kind: Kind, duration: TimeInterval) {
        self.kind = kind
        self.duration = max(0, duration)
    }

    // MARK: - Movement

    public class func moveBy(x deltaX: CGFloat, y deltaY: CGFloat, duration: TimeInterval) -> SKAction {
        SKAction(kind: .moveBy(dx: deltaX, dy: deltaY), duration: duration)
    }

    public class func move(by delta: CGVector, duration: TimeInterval) -> SKAction {
        SKAction(kind: .moveBy(dx: delta.dx, dy: delta.dy), duration: duration)
    }

    public class func move(to location: CGPoint, duration: TimeInterval) -> SKAction {
        SKAction(kind: .moveTo(location), duration: duration)
    }

    public class func moveTo(x: CGFloat, duration: TimeInterval) -> SKAction {
        SKAction(kind: .moveToX(x), duration: duration)
    }

    public class func moveTo(y: CGFloat, duration: TimeInterval) -> SKAction {
        SKAction(kind: .moveToY(y), duration: duration)
    }

    // MARK: - Rotation

    public class func rotate(byAngle radians: CGFloat, duration: TimeInterval) -> SKAction {
        SKAction(kind: .rotateBy(radians), duration: duration)
    }

    public class func rotate(toAngle radians: CGFloat, duration: TimeInterval) -> SKAction {
        SKAction(kind: .rotateTo(angle: radians, shortestUnitArc: false), duration: duration)
    }

    public class func rotate(toAngle radians: CGFloat, duration: TimeInterval, shortestUnitArc: Bool) -> SKAction {
        SKAction(kind: .rotateTo(angle: radians, shortestUnitArc: shortestUnitArc), duration: duration)
    }

    // MARK: - Scaling

    public class func scale(to scale: CGFloat, duration: TimeInterval) -> SKAction {
        SKAction(kind: .scaleTo(x: scale, y: scale), duration: duration)
    }

    public class func scale(by scale: CGFloat, duration: TimeInterval) -> SKAction {
        SKAction(kind: .scaleBy(x: scale, y: scale), duration: duration)
    }

    public class func scaleX(to scale: CGFloat, duration: TimeInterval) -> SKAction {
        SKAction(kind: .scaleXTo(scale), duration: duration)
    }

    public class func scaleY(to scale: CGFloat, duration: TimeInterval) -> SKAction {
        SKAction(kind: .scaleYTo(scale), duration: duration)
    }

    public class func scaleX(to xScale: CGFloat, y yScale: CGFloat, duration: TimeInterval) -> SKAction {
        SKAction(kind: .scaleTo(x: xScale, y: yScale), duration: duration)
    }

    // MARK: - Opacity & Color

    public class func fadeIn(withDuration duration: TimeInterval) -> SKAction {
        SKAction(kind: .fadeAlphaTo(1.0), duration: duration)
    }

    public class func fadeOut(withDuration duration: TimeInterval) -> SKAction {
        SKAction(kind: .fadeAlphaTo(0.0), duration: duration)
    }

    public class func fadeAlpha(to factor: CGFloat, duration: TimeInterval) -> SKAction {
        SKAction(kind: .fadeAlphaTo(factor), duration: duration)
    }

    public class func fadeAlpha(by factor: CGFloat, duration: TimeInterval) -> SKAction {
        SKAction(kind: .fadeAlphaBy(factor), duration: duration)
    }

    public class func colorize(
        with color: UIColor,
        colorBlendFactor: CGFloat,
        duration: TimeInterval
    ) -> SKAction {
        SKAction(kind: .colorize(color: color, colorBlendFactor: colorBlendFactor), duration: duration)
    }

    public class func colorize(withColorBlendFactor colorBlendFactor: CGFloat, duration: TimeInterval) -> SKAction {
        SKAction(kind: .colorize(color: nil, colorBlendFactor: colorBlendFactor), duration: duration)
    }

    // MARK: - Timing, Blocks & Node Lifecycle

    public class func wait(forDuration duration: TimeInterval) -> SKAction {
        SKAction(kind: .wait(range: 0), duration: duration)
    }

    public class func wait(forDuration duration: TimeInterval, withRange durationRange: TimeInterval) -> SKAction {
        SKAction(kind: .wait(range: max(0, durationRange)), duration: duration)
    }

    public class func run(_ block: @escaping @MainActor () -> Void) -> SKAction {
        SKAction(kind: .runBlock(block), duration: 0)
    }

    public class func run(_ action: SKAction, onChildWithName name: String) -> SKAction {
        SKAction(kind: .runOnChild(name: name, action: action), duration: 0)
    }

    public class func removeFromParent() -> SKAction {
        SKAction(kind: .removeFromParent, duration: 0)
    }

    public static func playSoundFileNamed(_ soundFile: String, waitForCompletion wait: Bool) -> SKAction {
        SKAction(kind: .playSoundFile(name: soundFile, wait: wait), duration: 0)
    }

    public class func customAction(
        withDuration duration: TimeInterval,
        actionBlock block: @escaping @MainActor (SKNode, CGFloat) -> Void
    ) -> SKAction {
        SKAction(kind: .customAction(block), duration: duration)
    }

    // MARK: - Composition

    public class func sequence(_ actions: [SKAction]) -> SKAction {
        let total = actions.reduce(0.0) { $0 + $1.duration }
        return SKAction(kind: .sequence(actions), duration: total)
    }

    public class func group(_ actions: [SKAction]) -> SKAction {
        let maxDuration = actions.map(\.duration).max() ?? 0.0
        return SKAction(kind: .group(actions), duration: maxDuration)
    }

    public class func `repeat`(_ action: SKAction, count: Int) -> SKAction {
        let clamped = max(0, count)
        return SKAction(kind: .repeatCount(action, clamped), duration: action.duration * Double(clamped))
    }

    public class func repeatForever(_ action: SKAction) -> SKAction {
        SKAction(kind: .repeatForever(action), duration: .infinity)
    }

    // MARK: - Reversal

    open func reversed() -> SKAction {
        let result: SKAction
        switch kind {
        case let .moveBy(dx, dy):
            result = SKAction(kind: .moveBy(dx: -dx, dy: -dy), duration: duration)
        case let .rotateBy(angle):
            result = SKAction(kind: .rotateBy(-angle), duration: duration)
        case let .scaleBy(sx, sy):
            result = SKAction(kind: .scaleBy(x: sx != 0 ? 1 / sx : 1, y: sy != 0 ? 1 / sy : 1), duration: duration)
        case let .fadeAlphaBy(delta):
            result = SKAction(kind: .fadeAlphaBy(-delta), duration: duration)
        case let .sequence(actions):
            result = SKAction.sequence(actions.reversed().map { $0.reversed() })
        case let .group(actions):
            result = SKAction.group(actions.map { $0.reversed() })
        case let .repeatCount(action, count):
            result = SKAction.repeat(action.reversed(), count: count)
        case let .repeatForever(action):
            result = SKAction.repeatForever(action.reversed())
        default:
            result = SKAction(kind: kind, duration: duration)
        }
        result.timingMode = timingMode
        result.timingFunction = timingFunction
        result.speed = speed
        return result
    }

    // MARK: - Internal Timing Helper

    internal func easedProgress(_ linearT: Double) -> Double {
        let clamped = max(0.0, min(1.0, linearT))
        if let custom = timingFunction {
            return Double(custom(Float(clamped)))
        }
        return timingMode.apply(clamped)
    }
}

// MARK: - Internal Action Runner

/// Per-execution stateful runner so an `SKAction` template can be reused across nodes and repeats.
@MainActor
internal final class _SKActionRunner {
    let action: SKAction
    var elapsed: TimeInterval = 0
    var started: Bool = false
    var isFinished: Bool = false

    // Captured start state for relative and absolute interpolations
    private var startPosition: CGPoint = .zero
    private var startRotation: CGFloat = 0
    private var startScaleX: CGFloat = 1
    private var startScaleY: CGFloat = 1
    private var startAlpha: CGFloat = 1
    private var startColorBlendFactor: CGFloat = 0
    private var lastAppliedFraction: Double = 0
    private var effectiveWaitDuration: TimeInterval = 0

    // Composite state
    private var sequenceIndex: Int = 0
    private var activeChildRunner: _SKActionRunner?
    private var groupRunners: [_SKActionRunner] = []
    private var completedRepeats: Int = 0

    init(action: SKAction) {
        self.action = action
    }

    /// Advances this runner by `dt` seconds and returns any unconsumed leftover time after completion.
    @discardableResult
    func step(on node: SKNode, dt: TimeInterval) -> TimeInterval {
        if isFinished { return dt }
        let scaledDt = dt * Double(action.speed)
        if scaledDt < 0 { return 0 }

        switch action.kind {
        case .sequence(let actions):
            return stepSequence(actions: actions, on: node, dt: scaledDt)
        case .group(let actions):
            return stepGroup(actions: actions, on: node, dt: scaledDt)
        case .repeatCount(let inner, let count):
            return stepRepeatCount(inner: inner, count: count, on: node, dt: scaledDt)
        case .repeatForever(let inner):
            return stepRepeatForever(inner: inner, on: node, dt: scaledDt)
        case .runBlock(let block):
            isFinished = true
            block()
            return scaledDt
        case .runOnChild(let name, let childAction):
            isFinished = true
            if let child = node.childNode(withName: name) {
                child.run(childAction)
            }
            return scaledDt
        case .removeFromParent:
            isFinished = true
            node.removeFromParent()
            return scaledDt
        case .playSoundFile(let soundFile, _):
            isFinished = true
            let escaped = soundFile
                .replacingOccurrences(of: "\\", with: "\\\\")
                .replacingOccurrences(of: "\"", with: "\\\"")
            SKAction._emitAudioCommand("{\"op\":\"play\",\"name\":\"\(escaped)\",\"volume\":0.8}")
            return scaledDt
        default:
            return stepLeaf(on: node, dt: scaledDt)
        }
    }

    private func stepLeaf(on node: SKNode, dt: TimeInterval) -> TimeInterval {
        if !started {
            started = true
            startPosition = node.position
            startRotation = node.zRotation
            startScaleX = node.xScale
            startScaleY = node.yScale
            startAlpha = node.alpha
            if let sprite = node as? SKSpriteNode {
                startColorBlendFactor = sprite.colorBlendFactor
            }
            lastAppliedFraction = 0
            if case let .wait(range) = action.kind {
                if range > 0 {
                    let offset = Double.random(in: -range * 0.5 ... range * 0.5)
                    effectiveWaitDuration = max(0, action.duration + offset)
                } else {
                    effectiveWaitDuration = action.duration
                }
            }
        }

        let targetDuration: TimeInterval
        if case .wait = action.kind {
            targetDuration = effectiveWaitDuration
        } else {
            targetDuration = action.duration
        }

        if targetDuration <= 0 {
            apply(fraction: 1.0, elapsed: 0, on: node)
            isFinished = true
            return dt
        }

        elapsed += dt
        let leftover = max(0, elapsed - targetDuration)
        let clampedElapsed = min(elapsed, targetDuration)
        let linearT = clampedElapsed / targetDuration
        let eased = action.easedProgress(linearT)
        apply(fraction: eased, elapsed: clampedElapsed, on: node)

        if elapsed >= targetDuration {
            isFinished = true
        }
        return leftover
    }

    private func apply(fraction: Double, elapsed: TimeInterval, on node: SKNode) {
        let deltaFraction = fraction - lastAppliedFraction
        lastAppliedFraction = fraction
        let f = CGFloat(fraction)
        let df = CGFloat(deltaFraction)

        switch action.kind {
        case let .moveBy(dx, dy):
            node.position = CGPoint(
                x: node.position.x + dx * df,
                y: node.position.y + dy * df
            )
        case let .moveTo(target):
            node.position = CGPoint(
                x: startPosition.x + (target.x - startPosition.x) * f,
                y: startPosition.y + (target.y - startPosition.y) * f
            )
        case let .moveToX(targetX):
            node.position = CGPoint(
                x: startPosition.x + (targetX - startPosition.x) * f,
                y: node.position.y
            )
        case let .moveToY(targetY):
            node.position = CGPoint(
                x: node.position.x,
                y: startPosition.y + (targetY - startPosition.y) * f
            )
        case let .rotateBy(radians):
            node.zRotation += radians * df
        case let .rotateTo(angle, shortestUnitArc):
            var delta = angle - startRotation
            if shortestUnitArc {
                let twoPi = CGFloat.pi * 2
                delta = delta.truncatingRemainder(dividingBy: twoPi)
                if delta > CGFloat.pi { delta -= twoPi }
                if delta < -CGFloat.pi { delta += twoPi }
            }
            node.zRotation = startRotation + delta * f
        case let .scaleTo(tx, ty):
            node.xScale = startScaleX + (tx - startScaleX) * f
            node.yScale = startScaleY + (ty - startScaleY) * f
        case let .scaleBy(sx, sy):
            let targetX = startScaleX * sx
            let targetY = startScaleY * sy
            node.xScale = startScaleX + (targetX - startScaleX) * f
            node.yScale = startScaleY + (targetY - startScaleY) * f
        case let .scaleXTo(tx):
            node.xScale = startScaleX + (tx - startScaleX) * f
        case let .scaleYTo(ty):
            node.yScale = startScaleY + (ty - startScaleY) * f
        case let .fadeAlphaTo(targetAlpha):
            node.alpha = startAlpha + (targetAlpha - startAlpha) * f
        case let .fadeAlphaBy(deltaAlpha):
            node.alpha += deltaAlpha * df
        case let .colorize(color, targetBlend):
            if let sprite = node as? SKSpriteNode {
                if let color {
                    sprite.color = color
                }
                sprite.colorBlendFactor = startColorBlendFactor + (targetBlend - startColorBlendFactor) * f
            }
        case .wait:
            break
        case let .customAction(block):
            block(node, CGFloat(elapsed))
        case .runBlock, .runOnChild, .removeFromParent, .playSoundFile, .sequence, .group, .repeatCount, .repeatForever:
            break
        }
    }

    private func stepSequence(actions: [SKAction], on node: SKNode, dt: TimeInterval) -> TimeInterval {
        if actions.isEmpty {
            isFinished = true
            return dt
        }
        var remaining = dt
        while sequenceIndex < actions.count {
            if activeChildRunner == nil {
                activeChildRunner = _SKActionRunner(action: actions[sequenceIndex])
            }
            guard let runner = activeChildRunner else { break }
            let leftover = runner.step(on: node, dt: remaining)
            if runner.isFinished {
                activeChildRunner = nil
                sequenceIndex += 1
                remaining = leftover
                if sequenceIndex >= actions.count {
                    isFinished = true
                    return remaining
                }
                // Continue into next action in the sequence if it's instant or time remains.
                if remaining <= 0 && actions[sequenceIndex].duration > 0 {
                    return 0
                }
            } else {
                return 0
            }
        }
        isFinished = true
        return remaining
    }

    private func stepGroup(actions: [SKAction], on node: SKNode, dt: TimeInterval) -> TimeInterval {
        if actions.isEmpty {
            isFinished = true
            return dt
        }
        if !started {
            started = true
            groupRunners = actions.map { _SKActionRunner(action: $0) }
        }
        var minLeftover = dt
        var allDone = true
        for runner in groupRunners {
            if !runner.isFinished {
                let leftover = runner.step(on: node, dt: dt)
                if runner.isFinished {
                    minLeftover = min(minLeftover, leftover)
                } else {
                    allDone = false
                }
            }
        }
        if allDone {
            isFinished = true
            return minLeftover
        }
        return 0
    }

    private func stepRepeatCount(inner: SKAction, count: Int, on node: SKNode, dt: TimeInterval) -> TimeInterval {
        if count <= 0 {
            isFinished = true
            return dt
        }
        var remaining = dt
        var guardIterations = 0
        while completedRepeats < count && guardIterations < 1000 {
            guardIterations += 1
            if activeChildRunner == nil {
                activeChildRunner = _SKActionRunner(action: inner)
            }
            guard let runner = activeChildRunner else { break }
            let leftover = runner.step(on: node, dt: remaining)
            if runner.isFinished {
                activeChildRunner = nil
                completedRepeats += 1
                remaining = leftover
                if completedRepeats >= count {
                    isFinished = true
                    return remaining
                }
                if remaining <= 0 && inner.duration > 0 {
                    return 0
                }
            } else {
                return 0
            }
        }
        if completedRepeats >= count {
            isFinished = true
        }
        return remaining
    }

    private func stepRepeatForever(inner: SKAction, on node: SKNode, dt: TimeInterval) -> TimeInterval {
        var remaining = dt
        var guardIterations = 0
        while guardIterations < 64 {
            guardIterations += 1
            if activeChildRunner == nil {
                activeChildRunner = _SKActionRunner(action: inner)
            }
            guard let runner = activeChildRunner else { break }
            let leftover = runner.step(on: node, dt: remaining)
            if runner.isFinished {
                activeChildRunner = nil
                remaining = leftover
                // Prevent infinite loop for zero-duration forever actions in a single frame.
                if remaining <= 0 || inner.duration <= 0 {
                    return 0
                }
            } else {
                return 0
            }
        }
        return 0
    }
}
