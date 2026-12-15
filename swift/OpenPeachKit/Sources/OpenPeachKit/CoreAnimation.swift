import Foundation

/// State of a damped harmonic oscillator used by `CASpringAnimation`.
public struct SpringState: Equatable, Sendable {
    public var value: Double
    public var velocity: Double
    public var settled: Bool

    public init(value: Double, velocity: Double = 0, settled: Bool = false) {
        self.value = value
        self.velocity = velocity
        self.settled = settled
    }
}

/// Clean-room CoreAnimation spring physics descriptor matching OpenPeach Core's spring solver.
public struct CASpringAnimation: Equatable, Sendable {
    public var keyPath: String
    public var fromValue: Double
    public var toValue: Double
    public var mass: Double
    public var stiffness: Double
    public var damping: Double
    public var initialVelocity: Double
    public var precision: Double

    public init(
        keyPath: String,
        fromValue: Double = 0,
        toValue: Double = 1,
        mass: Double = 1.0,
        stiffness: Double = 260.0,
        damping: Double = 26.0,
        initialVelocity: Double = 0.0,
        precision: Double = 0.01
    ) {
        self.keyPath = keyPath
        self.fromValue = fromValue
        self.toValue = toValue
        self.mass = max(0.001, mass)
        self.stiffness = stiffness
        self.damping = damping
        self.initialVelocity = initialVelocity
        self.precision = precision
    }

    /// Advances the spring by `dt` seconds (clamped to [0.001, 0.05] for stability).
    public func step(state: SpringState, dt: Double) -> SpringState {
        let clampedDt = min(max(dt, 0.001), 0.05)
        let displacement = state.value - toValue
        let springForce = -stiffness * displacement
        let dampingForce = -damping * state.velocity
        let acceleration = (springForce + dampingForce) / mass

        let nextVelocity = state.velocity + acceleration * clampedDt
        let nextValue = state.value + nextVelocity * clampedDt

        let settled =
            abs(nextValue - toValue) <= precision &&
            abs(nextVelocity) <= precision

        return SpringState(
            value: settled ? toValue : nextValue,
            velocity: settled ? 0 : nextVelocity,
            settled: settled
        )
    }

    /// Simulates the spring over `duration` seconds at `fps` frames per second.
    public func simulate(duration: Double, fps: Double = 60.0) -> SpringState {
        let dt = 1.0 / max(1.0, fps)
        let steps = max(1, Int((duration * fps).rounded()))
        var state = SpringState(value: fromValue, velocity: initialVelocity, settled: false)
        for _ in 0..<steps {
            state = step(state: state, dt: dt)
            if state.settled { break }
        }
        return state
    }
}

/// Active spring animation bound to a `CALayer`.
private struct ActiveSpringAnimation {
    let animation: CASpringAnimation
    var state: SpringState
}

/// Clean-room CoreAnimation layer separating Model Layer (`modelRect`)
/// from Presentation Layer (`presentationRect` & `presentationTransform`).
open class CALayer {
    public var name: String?
    public var modelRect: SceneRect
    public var presentationRect: SceneRect
    public var presentationTransform: SceneTransform
    public var backgroundColor: String?
    public var cornerRadius: Double
    public var borderColor: String?
    public var borderWidth: Double
    public private(set) var sublayers: [CALayer] = []
    public private(set) weak var superlayer: CALayer?

    private var activeAnimations: [String: ActiveSpringAnimation] = [:]

    public var opacity: Double {
        get { presentationTransform.opacity }
        set { presentationTransform.opacity = newValue }
    }

    public init(
        name: String? = nil,
        modelRect: SceneRect = .zero,
        presentationTransform: SceneTransform = .identity,
        backgroundColor: String? = nil,
        cornerRadius: Double = 0
    ) {
        self.name = name
        self.modelRect = modelRect
        self.presentationRect = modelRect
        self.presentationTransform = presentationTransform
        self.backgroundColor = backgroundColor
        self.cornerRadius = cornerRadius
        self.borderColor = nil
        self.borderWidth = 0
    }

    public func addSublayer(_ layer: CALayer) {
        layer.removeFromSuperlayer()
        layer.superlayer = self
        sublayers.append(layer)
    }

    public func removeFromSuperlayer() {
        guard let parent = superlayer else { return }
        parent.sublayers.removeAll { $0 === self }
        superlayer = nil
    }

    /// Attaches a spring animation to this layer for a supported keyPath
    /// (`transform.translation.x`, `transform.translation.y`, `transform.scale`, `opacity`, `position.x`, `position.y`).
    public func add(_ animation: CASpringAnimation, forKey key: String) {
        let initial = SpringState(
            value: animation.fromValue,
            velocity: animation.initialVelocity,
            settled: false
        )
        activeAnimations[key] = ActiveSpringAnimation(animation: animation, state: initial)
        applyAnimatedValue(animation.fromValue, forKeyPath: animation.keyPath)
    }

    public func animationKeys() -> [String] {
        Array(activeAnimations.keys).sorted()
    }

    public func removeAnimation(forKey key: String) {
        activeAnimations.removeValue(forKey: key)
    }

    public func removeAllAnimations() {
        activeAnimations.removeAll()
    }

    /// Steps all active spring animations on this layer (and recursively on sublayers) by `dt` seconds.
    @discardableResult
    public func stepAnimations(dt: Double) -> Bool {
        var anyActive = false
        var finishedKeys: [String] = []

        for (key, active) in activeAnimations {
            let next = active.animation.step(state: active.state, dt: dt)
            applyAnimatedValue(next.value, forKeyPath: active.animation.keyPath)
            if next.settled {
                finishedKeys.append(key)
            } else {
                activeAnimations[key] = ActiveSpringAnimation(animation: active.animation, state: next)
                anyActive = true
            }
        }

        for key in finishedKeys {
            activeAnimations.removeValue(forKey: key)
        }

        for sublayer in sublayers {
            if sublayer.stepAnimations(dt: dt) {
                anyActive = true
            }
        }
        return anyActive
    }

    private func applyAnimatedValue(_ value: Double, forKeyPath keyPath: String) {
        switch keyPath {
        case "transform.translation.x", "translateX":
            presentationTransform.translateX = value
        case "transform.translation.y", "translateY":
            presentationTransform.translateY = value
        case "transform.scale", "scale":
            presentationTransform.scale = value
        case "opacity":
            presentationTransform.opacity = value
        case "position.x":
            presentationRect.x = value
        case "position.y":
            presentationRect.y = value
        default:
            break
        }
    }

    public func toSceneNode() -> SceneNode {
        SceneNode(
            type: "View",
            testID: name,
            style: SceneStyle(
                width: modelRect.width > 0 ? modelRect.width : nil,
                height: modelRect.height > 0 ? modelRect.height : nil,
                backgroundColor: backgroundColor,
                borderRadius: cornerRadius > 0 ? cornerRadius : nil,
                borderColor: borderColor,
                borderWidth: borderWidth > 0 ? borderWidth : nil,
                translateX: presentationTransform.translateX != 0 ? presentationTransform.translateX : nil,
                translateY: presentationTransform.translateY != 0 ? presentationTransform.translateY : nil,
                scale: presentationTransform.scale != 1 ? presentationTransform.scale : nil,
                opacity: presentationTransform.opacity != 1 ? presentationTransform.opacity : nil
            ),
            modelRect: modelRect,
            presentationRect: presentationRect,
            presentationTransform: presentationTransform,
            children: sublayers.map { $0.toSceneNode() }
        )
    }
}
