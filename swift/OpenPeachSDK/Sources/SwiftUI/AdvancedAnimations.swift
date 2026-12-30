import CoreGraphics
import Foundation
import OpenPeachFoundation
import QuartzCore
import UIKit

// MARK: - @Namespace & matchedGeometryEffect

@propertyWrapper
public struct _OpenPeachNamespace: _OpenPeachDynamicProperty {
    public struct ID: Hashable, Sendable {
        internal let rawID: UUID

        internal init(rawID: UUID = UUID()) {
            self.rawID = rawID
        }
    }

    private let _ref: _StateStorageRef<ID>

    public init() {
        self._ref = _StateStorageRef(initialValue: ID())
    }

    public var wrappedValue: ID {
        _ref.box.value
    }

    @MainActor
    internal func _bind(
        store: _OpenPeachStateStore,
        key: String,
        environment: EnvironmentValues,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        _ = environment
        _ref.box = store.stateBox(forKey: key, initialValue: _ref.box.value, onInvalidate: onInvalidate)
    }
}

public typealias Namespace = _OpenPeachNamespace

public struct _OpenPeachMatchedGeometryProperties: OptionSet, Hashable, Sendable {
    public let rawValue: UInt32

    public init(rawValue: UInt32) {
        self.rawValue = rawValue
    }

    public static let position = MatchedGeometryProperties(rawValue: 1 << 0)
    public static let size = MatchedGeometryProperties(rawValue: 1 << 1)
    public static let frame: MatchedGeometryProperties = [.position, .size]
}

internal struct _MatchedGeometryKey: Hashable, @unchecked Sendable {
    let namespace: Namespace.ID
    let id: AnyHashable
}

@MainActor
internal struct _MatchedGeometryEntry {
    let key: _MatchedGeometryKey
    let view: UIView
    let properties: MatchedGeometryProperties
    let anchor: UnitPoint
    let isSource: Bool
    let animation: Animation?
}

@MainActor
internal final class _MatchedGeometryRenderSink {
    internal var entries: [_MatchedGeometryEntry] = []

    internal init() {}

    internal func record(_ entry: _MatchedGeometryEntry) {
        entries.append(entry)
    }
}

public struct _MatchedGeometryEffectView<Content: View, ID: Hashable>: View {
    public typealias Body = Never
    public let content: Content
    public let id: ID
    public let namespace: Namespace.ID
    public let properties: MatchedGeometryProperties
    public let anchor: UnitPoint
    public let isSource: Bool

    public var body: Never { fatalError("_MatchedGeometryEffectView is a primitive view") }
}

public extension View {
    func matchedGeometryEffect<ID: Hashable>(
        id: ID,
        in namespace: Namespace.ID,
        properties: MatchedGeometryProperties = .frame,
        anchor: UnitPoint = .center,
        isSource: Bool = true
    ) -> _MatchedGeometryEffectView<Self, ID> {
        _MatchedGeometryEffectView(
            content: self,
            id: id,
            namespace: namespace,
            properties: properties,
            anchor: anchor,
            isSource: isSource
        )
    }
}

extension _MatchedGeometryEffectView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let child = _renderAnyView(content, context: context.child("mge"))
        let key = _MatchedGeometryKey(namespace: namespace, id: AnyHashable(id))
        context.matchedGeometrySink?.record(
            _MatchedGeometryEntry(
                key: key,
                view: child.view,
                properties: properties,
                anchor: anchor,
                isSource: isSource,
                animation: context.activeAnimation
            )
        )
        return child
    }
}

@MainActor
internal func _reconcileMatchedGeometry(
    sink: _MatchedGeometryRenderSink,
    store: _OpenPeachStateStore,
    rootView: UIView,
    renderAnimation: Animation?
) {
    guard !sink.entries.isEmpty else { return }

    // Group entries by (namespace, id) preserving tree order
    var orderedKeys: [_MatchedGeometryKey] = []
    var groups: [_MatchedGeometryKey: [_MatchedGeometryEntry]] = [:]
    for entry in sink.entries {
        if groups[entry.key] == nil {
            orderedKeys.append(entry.key)
            groups[entry.key] = []
        }
        groups[entry.key]?.append(entry)
    }

    for key in orderedKeys {
        guard let entries = groups[key], !entries.isEmpty else { continue }
        let sourceEntry = entries.first(where: { $0.isSource }) ?? entries[0]
        let sourceRootFrame = _frameOfView(sourceEntry.view, in: rootView)
        let previousFrame = store.matchedGeometryFrames[key]

        // Apply geometry matching to non-source entries before animating
        for entry in entries where !entry.isSource {
            let currentRootFrame = _frameOfView(entry.view, in: rootView)
            let newSize: CGSize = entry.properties.contains(.size) ? sourceRootFrame.size : currentRootFrame.size
            let newOrigin: CGPoint
            if entry.properties.contains(.position) {
                let anchorX = sourceRootFrame.origin.x + sourceRootFrame.size.width * entry.anchor.x
                let anchorY = sourceRootFrame.origin.y + sourceRootFrame.size.height * entry.anchor.y
                newOrigin = CGPoint(
                    x: anchorX - newSize.width * entry.anchor.x,
                    y: anchorY - newSize.height * entry.anchor.y
                )
            } else {
                newOrigin = currentRootFrame.origin
            }
            let superOriginInRoot = entry.view.superview.map { _frameOfView($0, in: rootView).origin } ?? .zero
            let localFrame = CGRect(
                x: newOrigin.x - superOriginInRoot.x,
                y: newOrigin.y - superOriginInRoot.y,
                width: newSize.width,
                height: newSize.height
            )
            _setFrameIfChanged(entry.view, to: localFrame)
        }

        // Emit real CoreAnimation position & bounds interpolation from previous source frame
        if let prevFrame = previousFrame {
            for entry in entries {
                guard let anim = entry.animation ?? renderAnimation else { continue }
                let targetRootFrame = _frameOfView(entry.view, in: rootView)
                let layer = entry.view.layer

                if entry.properties.contains(.position) {
                    let prevAnchorPt = CGPoint(
                        x: prevFrame.origin.x + prevFrame.size.width * entry.anchor.x,
                        y: prevFrame.origin.y + prevFrame.size.height * entry.anchor.y
                    )
                    let targetAnchorPt = CGPoint(
                        x: targetRootFrame.origin.x + targetRootFrame.size.width * entry.anchor.x,
                        y: targetRootFrame.origin.y + targetRootFrame.size.height * entry.anchor.y
                    )
                    let dx = prevAnchorPt.x - targetAnchorPt.x
                    let dy = prevAnchorPt.y - targetAnchorPt.y
                    if abs(dx) > 1e-4 || abs(dy) > 1e-4 {
                        let toPos = layer.position
                        let fromPos = CGPoint(x: toPos.x + dx, y: toPos.y + dy)
                        let posAnim = anim.makeCAAnimation(
                            keyPath: "position",
                            from: fromPos,
                            to: toPos
                        )
                        layer.add(posAnim, forKey: "swiftui.matchedGeometry.position")
                    }
                }

                if entry.properties.contains(.size) {
                    let dw = abs(prevFrame.size.width - targetRootFrame.size.width)
                    let dh = abs(prevFrame.size.height - targetRootFrame.size.height)
                    if dw > 1e-4 || dh > 1e-4 {
                        let fromBounds = CGRect(origin: .zero, size: prevFrame.size)
                        let toBounds = CGRect(origin: .zero, size: targetRootFrame.size)
                        let boundsAnim = anim.makeCAAnimation(
                            keyPath: "bounds",
                            from: fromBounds,
                            to: toBounds
                        )
                        layer.add(boundsAnim, forKey: "swiftui.matchedGeometry.bounds")
                    }
                }
            }
        }

        store.recordMatchedGeometryFrame(sourceRootFrame, forKey: key)
    }
}

// MARK: - VectorArithmetic & Animatable

public protocol _OpenPeachVectorArithmetic: AdditiveArithmetic {
    mutating func scale(by rhs: Double)
    var magnitudeSquared: Double { get }
}

public extension VectorArithmetic {
    func scaled(by rhs: Double) -> Self {
        var copy = self
        copy.scale(by: rhs)
        return copy
    }

    mutating func interpolate(towards other: Self, amount: Double) {
        self = self.interpolated(towards: other, amount: amount)
    }

    func interpolated(towards other: Self, amount: Double) -> Self {
        let delta = other - self
        return self + delta.scaled(by: amount)
    }
}

extension Double: VectorArithmetic {
    public mutating func scale(by rhs: Double) {
        self *= rhs
    }

    public var magnitudeSquared: Double {
        self * self
    }
}

extension Float: VectorArithmetic {
    public mutating func scale(by rhs: Double) {
        self = Float(Double(self) * rhs)
    }

    public var magnitudeSquared: Double {
        Double(self) * Double(self)
    }
}

extension CGFloat: VectorArithmetic {
    public mutating func scale(by rhs: Double) {
        self = CGFloat(Double(self) * rhs)
    }

    public var magnitudeSquared: Double {
        Double(self) * Double(self)
    }
}

public struct _OpenPeachEmptyAnimatableData: VectorArithmetic, Equatable, Hashable, Sendable {
    public init() {}

    public static var zero: EmptyAnimatableData { EmptyAnimatableData() }

    public static func + (lhs: EmptyAnimatableData, rhs: EmptyAnimatableData) -> EmptyAnimatableData {
        _ = (lhs, rhs)
        return EmptyAnimatableData()
    }

    public static func - (lhs: EmptyAnimatableData, rhs: EmptyAnimatableData) -> EmptyAnimatableData {
        _ = (lhs, rhs)
        return EmptyAnimatableData()
    }

    public mutating func scale(by rhs: Double) {
        _ = rhs
    }

    public var magnitudeSquared: Double { 0 }
}

public struct _OpenPeachAnimatablePair<First: VectorArithmetic, Second: VectorArithmetic>: VectorArithmetic {
    public var first: First
    public var second: Second

    public init(_ first: First, _ second: Second) {
        self.first = first
        self.second = second
    }

    public static var zero: AnimatablePair<First, Second> {
        AnimatablePair(First.zero, Second.zero)
    }

    public static func + (
        lhs: AnimatablePair<First, Second>,
        rhs: AnimatablePair<First, Second>
    ) -> AnimatablePair<First, Second> {
        AnimatablePair(lhs.first + rhs.first, lhs.second + rhs.second)
    }

    public static func - (
        lhs: AnimatablePair<First, Second>,
        rhs: AnimatablePair<First, Second>
    ) -> AnimatablePair<First, Second> {
        AnimatablePair(lhs.first - rhs.first, lhs.second - rhs.second)
    }

    public mutating func scale(by rhs: Double) {
        first.scale(by: rhs)
        second.scale(by: rhs)
    }

    public var magnitudeSquared: Double {
        first.magnitudeSquared + second.magnitudeSquared
    }
}

extension _OpenPeachAnimatablePair: Sendable where First: Sendable, Second: Sendable {}

public protocol _OpenPeachAnimatable {
    associatedtype AnimatableData: VectorArithmetic = EmptyAnimatableData
    var animatableData: Self.AnimatableData { get set }
}

public extension Animatable where AnimatableData == EmptyAnimatableData {
    var animatableData: EmptyAnimatableData {
        get { .zero }
        set {}
    }
}

public protocol _OpenPeachAnimatableModifier: Animatable, ViewModifier {}

extension Double: Animatable {
    public var animatableData: Double {
        get { self }
        set { self = newValue }
    }
}

extension Float: Animatable {
    public var animatableData: Float {
        get { self }
        set { self = newValue }
    }
}

extension CGFloat: Animatable {
    public var animatableData: CGFloat {
        get { self }
        set { self = newValue }
    }
}

extension CGPoint: Animatable {
    public var animatableData: AnimatablePair<CGFloat, CGFloat> {
        get { AnimatablePair(x, y) }
        set {
            x = newValue.first
            y = newValue.second
        }
    }
}

extension CGSize: Animatable {
    public var animatableData: AnimatablePair<CGFloat, CGFloat> {
        get { AnimatablePair(width, height) }
        set {
            width = newValue.first
            height = newValue.second
        }
    }
}

extension CGRect: Animatable {
    public var animatableData: AnimatablePair<CGPoint.AnimatableData, CGSize.AnimatableData> {
        get { AnimatablePair(origin.animatableData, size.animatableData) }
        set {
            origin.animatableData = newValue.first
            size.animatableData = newValue.second
        }
    }
}

extension UnitPoint: Animatable {
    public var animatableData: AnimatablePair<CGFloat, CGFloat> {
        get { AnimatablePair(x, y) }
        set {
            x = newValue.first
            y = newValue.second
        }
    }
}

extension _OpenPeachAngle: Animatable {
    public var animatableData: Double {
        get { radians }
        set { radians = newValue }
    }
}

internal func _makeEdgeInsets(top: CGFloat, leading: CGFloat, bottom: CGFloat, trailing: CGFloat) -> EdgeInsets {
    EdgeInsets(top: top, leading: leading, bottom: bottom, trailing: trailing)
}

extension EdgeInsets: Animatable {
    public var animatableData: AnimatablePair<CGFloat, AnimatablePair<CGFloat, AnimatablePair<CGFloat, CGFloat>>> {
        get {
            AnimatablePair(top, AnimatablePair(leading, AnimatablePair(bottom, trailing)))
        }
        set {
            top = newValue.first
            leading = newValue.second.first
            bottom = newValue.second.second.first
            trailing = newValue.second.second.second
        }
    }
}

// MARK: - PlaceholderContentView

public struct _OpenPeachPlaceholderContentView<Value: View>: View {
    public typealias Body = Never
    internal let _content: Value

    internal init(_ content: Value) {
        self._content = content
    }

    public var body: Never { fatalError("PlaceholderContentView is a primitive view") }
}

extension _OpenPeachPlaceholderContentView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        _renderAnyView(_content, context: context.child("placeholder"))
    }
}

// MARK: - PhaseAnimator

@MainActor
internal final class _PhaseAnimatorDriver {
    private var displayLink: CADisplayLink?
    internal var phaseIndex: Int = 0
    internal var isRunning: Bool = false
    internal var phaseJustChanged: Bool = false
    private var phaseCount: Int = 0
    private var isContinuous: Bool = true
    private var phaseStartTime: CFTimeInterval = 0
    private var currentPhaseDuration: Double = 0.35
    private var durationForIndex: ((Int) -> Double)?
    private var lastTriggerHash: AnyHashable?
    private var hasTriggerBaseline: Bool = false
    private var onInvalidate: (@MainActor () -> Void)?

    init() {}

    deinit {
        displayLink?.invalidate()
    }

    func invalidate() {
        displayLink?.invalidate()
        displayLink = nil
        onInvalidate = nil
        isRunning = false
    }

    func configure(
        phaseCount: Int,
        isContinuous: Bool,
        trigger: AnyHashable?,
        durationForIndex: @escaping (Int) -> Double,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        self.phaseCount = max(1, phaseCount)
        self.isContinuous = isContinuous
        self.durationForIndex = durationForIndex
        self.onInvalidate = onInvalidate

        if phaseIndex >= self.phaseCount {
            phaseIndex = 0
        }

        if isContinuous {
            if !isRunning && self.phaseCount > 1 {
                isRunning = true
                phaseStartTime = CACurrentMediaTime()
                currentPhaseDuration = max(1e-4, durationForIndex(phaseIndex))
                ensureDisplayLink()
            }
        } else {
            if !hasTriggerBaseline {
                hasTriggerBaseline = true
                lastTriggerHash = trigger
            } else if trigger != lastTriggerHash {
                lastTriggerHash = trigger
                if self.phaseCount > 1 {
                    // Advance immediately to phase 1 on trigger change and cycle back to 0
                    phaseIndex = 1 % self.phaseCount
                    phaseJustChanged = true
                    isRunning = true
                    phaseStartTime = CACurrentMediaTime()
                    currentPhaseDuration = max(1e-4, durationForIndex(phaseIndex))
                    ensureDisplayLink()
                }
            }
        }
    }

    func consumePhaseChangeFlag() -> Bool {
        let flag = phaseJustChanged
        phaseJustChanged = false
        return flag
    }

    private func ensureDisplayLink() {
        if displayLink == nil || displayLink?.isInvalidated == true {
            let link = CADisplayLink { [weak self] link in
                MainActor.assumeIsolated {
                    self?.handleTick(link)
                }
            }
            link.add(to: OpenPeachRunLoop.main, forMode: .common)
            displayLink = link
        } else {
            displayLink?.isPaused = false
        }
    }

    private func handleTick(_ link: CADisplayLink) {
        guard isRunning, phaseCount > 1 else {
            displayLink?.isPaused = true
            return
        }
        let now = link.timestamp
        let elapsed = now - phaseStartTime
        guard elapsed + 1e-6 >= currentPhaseDuration else { return }

        let nextIndex = (phaseIndex + 1) % phaseCount
        phaseIndex = nextIndex
        phaseJustChanged = true
        phaseStartTime = now
        currentPhaseDuration = max(1e-4, durationForIndex?(nextIndex) ?? 0.35)

        if !isContinuous && nextIndex == 0 {
            isRunning = false
            displayLink?.isPaused = true
        }
        onInvalidate?()
    }
}

public struct _OpenPeachPhaseAnimator<Phase: Equatable, Content: View>: View {
    public typealias Body = Never
    public let phases: [Phase]
    public let content: (Phase) -> Content
    public let animation: (Phase) -> Animation?
    internal let triggerValue: AnyHashable?
    internal let isContinuous: Bool

    public init<S: Sequence>(
        _ phases: S,
        @ViewBuilder content: @escaping (Phase) -> Content,
        animation: @escaping (Phase) -> Animation? = { _ in .default }
    ) where S.Element == Phase {
        self.phases = Array(phases)
        self.content = content
        self.animation = animation
        self.triggerValue = nil
        self.isContinuous = true
    }

    public init<S: Sequence, Trigger: Equatable>(
        _ phases: S,
        trigger: Trigger,
        @ViewBuilder content: @escaping (Phase) -> Content,
        animation: @escaping (Phase) -> Animation? = { _ in .default }
    ) where S.Element == Phase {
        self.phases = Array(phases)
        self.content = content
        self.animation = animation
        self.triggerValue = _AnyEquatableBox(trigger)
        self.isContinuous = false
    }

    public var body: Never { fatalError("PhaseAnimator is a primitive view") }
}

internal struct _AnyEquatableBox: Hashable, @unchecked Sendable {
    private let _value: Any
    private let _equals: (Any) -> Bool

    init<T: Equatable>(_ value: T) {
        self._value = value
        self._equals = { other in
            guard let typed = other as? T else { return false }
            return value == typed
        }
    }

    static func == (lhs: _AnyEquatableBox, rhs: _AnyEquatableBox) -> Bool {
        lhs._equals(rhs._value)
    }

    func hash(into hasher: inout Hasher) {
        hasher.combine(ObjectIdentifier(type(of: _value)))
    }
}

extension _OpenPeachPhaseAnimator: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        guard !phases.isEmpty else {
            let (empty, _) = context.reuseOrCreateView(as: _LayoutView.self) { _LayoutView(frame: .zero) }
            return _RenderedNode(view: empty, size: .zero)
        }
        let path = context.structuralID.pathKey
        let driver = context.stateStore.phaseAnimatorDriver(forKey: path)
        let localPhases = phases
        let localAnimation = animation
        driver.configure(
            phaseCount: localPhases.count,
            isContinuous: isContinuous,
            trigger: triggerValue,
            durationForIndex: { idx in
                let anim = localAnimation(localPhases[idx])
                return (anim?.duration ?? 0.35) + (anim?.delay ?? 0.0)
            },
            onInvalidate: context.onInvalidate
        )
        let activePhase = localPhases[driver.phaseIndex]
        var nextCtx = context.child("phase")
        if driver.consumePhaseChangeFlag() {
            nextCtx.activeAnimation = localAnimation(activePhase)
        }
        return _renderAnyView(content(activePhase), context: nextCtx)
    }
}

public extension View {
    func phaseAnimator<Phase: Equatable, Modified: View>(
        _ phases: some Sequence<Phase>,
        @ViewBuilder content: @escaping (PlaceholderContentView<Self>, Phase) -> Modified,
        animation: @escaping (Phase) -> Animation? = { _ in .default }
    ) -> PhaseAnimator<Phase, Modified> {
        let placeholder = PlaceholderContentView(self)
        return PhaseAnimator(phases, content: { phase in
            content(placeholder, phase)
        }, animation: animation)
    }

    func phaseAnimator<Phase: Equatable, Trigger: Equatable, Modified: View>(
        _ phases: some Sequence<Phase>,
        trigger: Trigger,
        @ViewBuilder content: @escaping (PlaceholderContentView<Self>, Phase) -> Modified,
        animation: @escaping (Phase) -> Animation? = { _ in .default }
    ) -> PhaseAnimator<Phase, Modified> {
        let placeholder = PlaceholderContentView(self)
        return PhaseAnimator(phases, trigger: trigger, content: { phase in
            content(placeholder, phase)
        }, animation: animation)
    }
}

// MARK: - Spring Descriptor (for SpringKeyframe)

public struct _OpenPeachSpring: Equatable, Hashable, Sendable {
    public let mass: Double
    public let stiffness: Double
    public let damping: Double
    public let response: Double
    public let dampingRatio: Double

    public static let smooth = Spring(duration: 0.5, bounce: 0.0)
    public static let snappy = Spring(duration: 0.5, bounce: 0.15)
    public static let bouncy = Spring(duration: 0.5, bounce: 0.3)

    public init(duration: TimeInterval = 0.5, bounce: Double = 0.0) {
        let safeDuration = max(0.01, duration.isFinite ? duration : 0.5)
        let clampedBounce = min(max(bounce.isFinite ? bounce : 0.0, -0.99), 0.99)
        let ratio = max(0.01, 1.0 - clampedBounce)
        self.init(response: safeDuration, dampingRatio: ratio)
    }

    public init(response: Double, dampingRatio: Double) {
        let safeResponse = max(0.01, response.isFinite ? response : 0.5)
        let safeRatio = max(0.01, dampingRatio.isFinite ? dampingRatio : 0.825)
        let omega = (2.0 * Double.pi) / safeResponse
        self.mass = 1.0
        self.stiffness = omega * omega
        self.damping = 2.0 * safeRatio * omega
        self.response = safeResponse
        self.dampingRatio = safeRatio
    }

    public init(mass: Double = 1.0, stiffness: Double, damping: Double) {
        let safeMass = max(1e-4, mass.isFinite ? mass : 1.0)
        let safeStiff = max(1e-3, stiffness.isFinite ? stiffness : 100.0)
        let safeDamp = max(1e-3, damping.isFinite ? damping : 10.0)
        let omega = sqrt(safeStiff / safeMass)
        self.mass = safeMass
        self.stiffness = safeStiff
        self.damping = safeDamp
        self.response = (2.0 * Double.pi) / omega
        self.dampingRatio = safeDamp / (2.0 * sqrt(safeStiff * safeMass))
    }

    public var settlingDuration: TimeInterval {
        let probe = CASpringAnimation()
        probe.mass = CGFloat(mass)
        probe.stiffness = CGFloat(stiffness)
        probe.damping = CGFloat(damping)
        return max(0.05, probe.settlingDuration)
    }

    /// Evaluates analytical damped harmonic oscillator for any `VectorArithmetic`.
    internal func evaluate<V: VectorArithmetic>(
        from start: V,
        to target: V,
        initialVelocity: V = .zero,
        time t: TimeInterval
    ) -> V {
        guard t > 0 else { return start }
        let y0 = start - target
        let omega0 = sqrt(stiffness / mass)
        let zeta = damping / (2.0 * sqrt(stiffness * mass))

        let yAtT: V
        if abs(zeta - 1.0) < 1e-4 {
            // Critically damped
            let decay = exp(-omega0 * t)
            let c1 = y0
            let c2 = initialVelocity + y0.scaled(by: omega0)
            yAtT = (c1 + c2.scaled(by: t)).scaled(by: decay)
        } else if zeta < 1.0 {
            // Underdamped
            let omegaD = omega0 * sqrt(1.0 - zeta * zeta)
            let decay = exp(-zeta * omega0 * t)
            let cosTerm = y0.scaled(by: cos(omegaD * t))
            let sinCoeff = (initialVelocity + y0.scaled(by: zeta * omega0)).scaled(by: sin(omegaD * t) / omegaD)
            yAtT = (cosTerm + sinCoeff).scaled(by: decay)
        } else {
            // Overdamped
            let root = sqrt(zeta * zeta - 1.0)
            let r1 = -omega0 * (zeta - root)
            let r2 = -omega0 * (zeta + root)
            let denom = r1 - r2
            let c1 = (initialVelocity - y0.scaled(by: r2)).scaled(by: 1.0 / denom)
            let c2 = y0 - c1
            yAtT = c1.scaled(by: exp(r1 * t)) + c2.scaled(by: exp(r2 * t))
        }
        return target + yAtT
    }
}

// MARK: - Keyframe Types & Builders

public enum _KeyframeSegmentKind<Value: Animatable> {
    case linear(to: Value, duration: TimeInterval, timingCurve: UnitCurve?)
    case cubic(to: Value, duration: TimeInterval, startVelocity: Value?, endVelocity: Value?)
    case spring(to: Value, duration: TimeInterval, spring: Spring, startVelocity: Value?)
    case move(to: Value)

    internal var duration: TimeInterval {
        switch self {
        case .linear(_, let d, _), .cubic(_, let d, _, _), .spring(_, let d, _, _):
            return max(0, d.isFinite ? d : 0)
        case .move:
            return 0
        }
    }

    internal var targetValue: Value {
        switch self {
        case .linear(let v, _, _), .cubic(let v, _, _, _), .spring(let v, _, _, _), .move(let v):
            return v
        }
    }
}

public protocol _OpenPeachKeyframeTrackContent<Value> {
    associatedtype Value: Animatable
    var _segments: [_KeyframeSegmentKind<Value>] { get }
}

public struct _OpenPeachLinearKeyframe<Value: Animatable>: KeyframeTrackContent {
    public let to: Value
    public let duration: TimeInterval
    public let timingCurve: UnitCurve?

    public init(_ to: Value, duration: TimeInterval, timingCurve: UnitCurve? = nil) {
        self.to = to
        self.duration = max(0, duration.isFinite ? duration : 0)
        self.timingCurve = timingCurve
    }

    public var _segments: [_KeyframeSegmentKind<Value>] {
        [.linear(to: to, duration: duration, timingCurve: timingCurve)]
    }
}

public struct _OpenPeachUnitCurve: Equatable, Hashable, Sendable {
    public let c1x: Double
    public let c1y: Double
    public let c2x: Double
    public let c2y: Double

    public static let linear = UnitCurve(c1x: 0, c1y: 0, c2x: 1, c2y: 1)
    public static let easeIn = UnitCurve(c1x: 0.42, c1y: 0, c2x: 1, c2y: 1)
    public static let easeOut = UnitCurve(c1x: 0, c1y: 0, c2x: 0.58, c2y: 1)
    public static let easeInOut = UnitCurve(c1x: 0.42, c1y: 0, c2x: 0.58, c2y: 1)

    public init(c1x: Double, c1y: Double, c2x: Double, c2y: Double) {
        self.c1x = c1x
        self.c1y = c1y
        self.c2x = c2x
        self.c2y = c2y
    }

    /// Evaluates the cubic Bézier timing curve at normalized progress `x` in `[0, 1]`.
    public func value(at progress: Double) -> Double {
        let x = min(max(progress.isFinite ? progress : 0, 0), 1)
        if x <= 0 { return 0 }
        if x >= 1 { return 1 }
        if c1x == c1y && c2x == c2y { return x }

        let ax = 3.0 * c1x - 3.0 * c2x + 1.0
        let bx = 3.0 * c2x - 6.0 * c1x
        let cx = 3.0 * c1x

        let ay = 3.0 * c1y - 3.0 * c2y + 1.0
        let by = 3.0 * c2y - 6.0 * c1y
        let cy = 3.0 * c1y

        func sampleX(_ t: Double) -> Double { ((ax * t + bx) * t + cx) * t }
        func sampleDX(_ t: Double) -> Double { (3.0 * ax * t + 2.0 * bx) * t + cx }
        func sampleY(_ t: Double) -> Double { ((ay * t + by) * t + cy) * t }

        var t = x
        for _ in 0..<6 {
            let err = sampleX(t) - x
            if abs(err) < 1e-6 { return sampleY(t) }
            let dx = sampleDX(t)
            if abs(dx) < 1e-6 { break }
            t -= err / dx
            t = min(max(t, 0), 1)
        }
        var lo = 0.0
        var hi = 1.0
        t = x
        for _ in 0..<12 {
            let cur = sampleX(t)
            if abs(cur - x) < 1e-6 { break }
            if cur < x { lo = t } else { hi = t }
            t = 0.5 * (lo + hi)
        }
        return sampleY(t)
    }
}

public struct _OpenPeachCubicKeyframe<Value: Animatable>: KeyframeTrackContent {
    public let to: Value
    public let duration: TimeInterval
    public let startVelocity: Value?
    public let endVelocity: Value?

    public init(
        _ to: Value,
        duration: TimeInterval,
        startVelocity: Value? = nil,
        endVelocity: Value? = nil
    ) {
        self.to = to
        self.duration = max(0, duration.isFinite ? duration : 0)
        self.startVelocity = startVelocity
        self.endVelocity = endVelocity
    }

    public var _segments: [_KeyframeSegmentKind<Value>] {
        [.cubic(to: to, duration: duration, startVelocity: startVelocity, endVelocity: endVelocity)]
    }
}

public struct _OpenPeachSpringKeyframe<Value: Animatable>: KeyframeTrackContent {
    public let to: Value
    public let duration: TimeInterval
    public let spring: Spring
    public let startVelocity: Value?

    public init(
        _ to: Value,
        duration: TimeInterval? = nil,
        spring: Spring = .smooth,
        startVelocity: Value? = nil
    ) {
        self.to = to
        self.spring = spring
        self.duration = max(0, (duration ?? spring.settlingDuration))
        self.startVelocity = startVelocity
    }

    public var _segments: [_KeyframeSegmentKind<Value>] {
        [.spring(to: to, duration: duration, spring: spring, startVelocity: startVelocity)]
    }
}

public struct _OpenPeachMoveKeyframe<Value: Animatable>: KeyframeTrackContent {
    public let to: Value

    public init(_ to: Value) {
        self.to = to
    }

    public var _segments: [_KeyframeSegmentKind<Value>] {
        [.move(to: to)]
    }
}

public struct _KeyframeSegmentList<Value: Animatable>: KeyframeTrackContent {
    public let _segments: [_KeyframeSegmentKind<Value>]
}

@resultBuilder
public struct _OpenPeachKeyframeTrackContentBuilder<Value: Animatable> {
    public static func buildBlock() -> _KeyframeSegmentList<Value> {
        _KeyframeSegmentList(_segments: [])
    }

    public static func buildExpression<K: KeyframeTrackContent>(_ expression: K) -> _KeyframeSegmentList<Value> where K.Value == Value {
        _KeyframeSegmentList(_segments: expression._segments)
    }

    public static func buildBlock(_ components: _KeyframeSegmentList<Value>...) -> _KeyframeSegmentList<Value> {
        _KeyframeSegmentList(_segments: components.flatMap(\._segments))
    }

    public static func buildOptional(_ component: _KeyframeSegmentList<Value>?) -> _KeyframeSegmentList<Value> {
        component ?? _KeyframeSegmentList(_segments: [])
    }

    public static func buildEither(first component: _KeyframeSegmentList<Value>) -> _KeyframeSegmentList<Value> {
        component
    }

    public static func buildEither(second component: _KeyframeSegmentList<Value>) -> _KeyframeSegmentList<Value> {
        component
    }

    public static func buildArray(_ components: [_KeyframeSegmentList<Value>]) -> _KeyframeSegmentList<Value> {
        _KeyframeSegmentList(_segments: components.flatMap(\._segments))
    }
}

// MARK: - Track Evaluator

private func _evaluateTrackSegments<Value: Animatable>(
    initialValue: Value,
    segments: [_KeyframeSegmentKind<Value>],
    at time: TimeInterval
) -> Value {
    guard !segments.isEmpty else { return initialValue }
    let t = max(0, time.isFinite ? time : 0)

    var currentStart: Value = initialValue
    var elapsed: TimeInterval = 0

    for (idx, seg) in segments.enumerated() {
        let segDuration = seg.duration

        if case let .move(to) = seg {
            if t >= elapsed {
                currentStart = to
                continue
            } else {
                return currentStart
            }
        }

        let segEnd = elapsed + segDuration
        if t < segEnd || idx == segments.count - 1 {
            let localT = min(max(0, t - elapsed), segDuration)
            if segDuration <= 1e-9 {
                return seg.targetValue
            }
            let u = localT / segDuration

            switch seg {
            case let .linear(to, _, timingCurve):
                let curvedU = timingCurve?.value(at: u) ?? u
                var out = currentStart
                out.animatableData = currentStart.animatableData.interpolated(towards: to.animatableData, amount: curvedU)
                return out

            case let .cubic(to, duration, explicitStartVel, explicitEndVel):
                let p0 = currentStart.animatableData
                let p1 = to.animatableData

                // Compute Catmull-Rom-style tangent slopes when neighbors exist, or 0 at endpoints
                let m0: Value.AnimatableData
                if let explicitStartVel {
                    m0 = explicitStartVel.animatableData
                } else {
                    m0 = .zero
                }

                let m1: Value.AnimatableData
                if let explicitEndVel {
                    m1 = explicitEndVel.animatableData
                } else if idx + 1 < segments.count {
                    let nextSeg = segments[idx + 1]
                    if nextSeg.duration > 1e-9 {
                        let p2 = nextSeg.targetValue.animatableData
                        let totalDt = duration + nextSeg.duration
                        m1 = (p2 - p0).scaled(by: 1.0 / totalDt)
                    } else {
                        m1 = .zero
                    }
                } else {
                    m1 = .zero
                }

                let u2 = u * u
                let u3 = u2 * u
                let h00 = 2.0 * u3 - 3.0 * u2 + 1.0
                let h10 = u3 - 2.0 * u2 + u
                let h01 = -2.0 * u3 + 3.0 * u2
                let h11 = u3 - u2

                let interpolated =
                    p0.scaled(by: h00)
                    + m0.scaled(by: h10 * duration)
                    + p1.scaled(by: h01)
                    + m1.scaled(by: h11 * duration)

                var out = currentStart
                out.animatableData = interpolated
                return out

            case let .spring(to, _, spring, startVel):
                let v0 = startVel?.animatableData ?? .zero
                let evaluated = spring.evaluate(
                    from: currentStart.animatableData,
                    to: to.animatableData,
                    initialVelocity: v0,
                    time: localT
                )
                var out = currentStart
                out.animatableData = evaluated
                return out

            case let .move(to):
                return to
            }
        }

        currentStart = seg.targetValue
        elapsed = segEnd
    }

    return currentStart
}

// MARK: - KeyframeTrack & KeyframesBuilder

public struct _OpenPeachAnyKeyframeTrack<Root> {
    public let duration: TimeInterval
    private let _apply: (inout Root, TimeInterval) -> Void

    internal init(duration: TimeInterval, apply: @escaping (inout Root, TimeInterval) -> Void) {
        self.duration = max(0, duration.isFinite ? duration : 0)
        self._apply = apply
    }

    internal func apply(to root: inout Root, at time: TimeInterval) {
        _apply(&root, time)
    }
}

public struct _OpenPeachKeyframeTrack<Root, Value: Animatable> {
    public let keyPath: WritableKeyPath<Root, Value>
    internal let segments: [_KeyframeSegmentKind<Value>]

    public init(
        _ keyPath: WritableKeyPath<Root, Value>,
        @KeyframeTrackContentBuilder<Value> content: () -> _KeyframeSegmentList<Value>
    ) {
        self.keyPath = keyPath
        self.segments = content()._segments
    }

    public var duration: TimeInterval {
        segments.reduce(0) { $0 + $1.duration }
    }

    internal func eraseToAnyTrack() -> AnyKeyframeTrack<Root> {
        let kp = keyPath
        let segs = segments
        return AnyKeyframeTrack(duration: duration) { root, time in
            let startVal = root[keyPath: kp]
            root[keyPath: kp] = _evaluateTrackSegments(initialValue: startVal, segments: segs, at: time)
        }
    }
}

public extension _OpenPeachKeyframeTrack where Root == Value {
    init(@KeyframeTrackContentBuilder<Root> content: () -> _KeyframeSegmentList<Root>) {
        self.init(\.self, content: content)
    }
}

@resultBuilder
public struct _OpenPeachKeyframesBuilder<Value> {
    public static func buildBlock() -> [AnyKeyframeTrack<Value>] {
        []
    }

    public static func buildExpression<T: Animatable>(_ track: KeyframeTrack<Value, T>) -> [AnyKeyframeTrack<Value>] {
        [track.eraseToAnyTrack()]
    }

    public static func buildExpression(_ track: AnyKeyframeTrack<Value>) -> [AnyKeyframeTrack<Value>] {
        [track]
    }

    public static func buildBlock(_ components: [AnyKeyframeTrack<Value>]...) -> [AnyKeyframeTrack<Value>] {
        components.flatMap { $0 }
    }

    public static func buildOptional(_ component: [AnyKeyframeTrack<Value>]?) -> [AnyKeyframeTrack<Value>] {
        component ?? []
    }

    public static func buildEither(first component: [AnyKeyframeTrack<Value>]) -> [AnyKeyframeTrack<Value>] {
        component
    }

    public static func buildEither(second component: [AnyKeyframeTrack<Value>]) -> [AnyKeyframeTrack<Value>] {
        component
    }
}

// MARK: - KeyframeTimeline

public struct _OpenPeachKeyframeTimeline<Value> {
    public let initialValue: Value
    internal let tracks: [AnyKeyframeTrack<Value>]
    public let duration: TimeInterval

    public init(
        initialValue: Value,
        @KeyframesBuilder<Value> content: () -> [AnyKeyframeTrack<Value>]
    ) {
        self.initialValue = initialValue
        let built = content()
        self.tracks = built
        self.duration = built.map(\.duration).max() ?? 0
    }

    internal init(initialValue: Value, tracks: [AnyKeyframeTrack<Value>]) {
        self.initialValue = initialValue
        self.tracks = tracks
        self.duration = tracks.map(\.duration).max() ?? 0
    }

    public func value(time: TimeInterval) -> Value {
        var result = initialValue
        let clamped = max(0, time.isFinite ? time : 0)
        for track in tracks {
            track.apply(to: &result, at: clamped)
        }
        return result
    }

    public func value(progress: Double) -> Value {
        let clampedProgress = min(max(progress.isFinite ? progress : 0, 0), 1)
        return value(time: clampedProgress * duration)
    }
}

// MARK: - KeyframeAnimator

@MainActor
internal final class _KeyframeAnimatorDriver {
    private var displayLink: CADisplayLink?
    internal private(set) var currentTime: TimeInterval = 0
    internal private(set) var isRunning: Bool = false
    private var startMediaTime: CFTimeInterval = 0
    private var duration: TimeInterval = 0
    private var repeating: Bool = true
    private var isTriggerMode: Bool = false
    private var lastTriggerHash: AnyHashable?
    private var hasTriggerBaseline: Bool = false
    private var onInvalidate: (@MainActor () -> Void)?

    init() {}

    deinit {
        displayLink?.invalidate()
    }

    func invalidate() {
        displayLink?.invalidate()
        displayLink = nil
        onInvalidate = nil
        isRunning = false
    }

    func configure(
        duration: TimeInterval,
        repeating: Bool,
        isTriggerMode: Bool,
        trigger: AnyHashable?,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        self.duration = max(0, duration)
        self.repeating = repeating
        self.isTriggerMode = isTriggerMode
        self.onInvalidate = onInvalidate

        if isTriggerMode {
            if !hasTriggerBaseline {
                hasTriggerBaseline = true
                lastTriggerHash = trigger
                currentTime = 0
            } else if trigger != lastTriggerHash {
                lastTriggerHash = trigger
                currentTime = 0
                if self.duration > 0 {
                    isRunning = true
                    startMediaTime = CACurrentMediaTime()
                    ensureDisplayLink()
                }
            }
        } else {
            if !isRunning && self.duration > 0 && (repeating || currentTime < self.duration) {
                isRunning = true
                startMediaTime = CACurrentMediaTime() - currentTime
                ensureDisplayLink()
            }
        }
    }

    private func ensureDisplayLink() {
        if displayLink == nil || displayLink?.isInvalidated == true {
            let link = CADisplayLink { [weak self] link in
                MainActor.assumeIsolated {
                    self?.handleTick(link)
                }
            }
            link.add(to: OpenPeachRunLoop.main, forMode: .common)
            displayLink = link
        } else {
            displayLink?.isPaused = false
        }
    }

    private func handleTick(_ link: CADisplayLink) {
        guard isRunning, duration > 0 else {
            displayLink?.isPaused = true
            return
        }
        let elapsed = max(0, link.timestamp - startMediaTime)
        if repeating && !isTriggerMode {
            currentTime = elapsed.truncatingRemainder(dividingBy: duration)
        } else {
            if elapsed >= duration {
                currentTime = duration
                isRunning = false
                displayLink?.isPaused = true
            } else {
                currentTime = elapsed
            }
        }
        onInvalidate?()
    }
}

public struct _OpenPeachKeyframeAnimator<Value, Content: View>: View {
    public typealias Body = Never
    public let initialValue: Value
    public let repeating: Bool
    public let content: (Value) -> Content
    public let keyframes: (Value) -> [AnyKeyframeTrack<Value>]
    internal let isTriggerMode: Bool
    internal let triggerValue: AnyHashable?

    public init(
        initialValue: Value,
        repeating: Bool = true,
        @ViewBuilder content: @escaping (Value) -> Content,
        @KeyframesBuilder<Value> keyframes: @escaping (Value) -> [AnyKeyframeTrack<Value>]
    ) {
        self.initialValue = initialValue
        self.repeating = repeating
        self.content = content
        self.keyframes = keyframes
        self.isTriggerMode = false
        self.triggerValue = nil
    }

    public init<Trigger: Equatable>(
        initialValue: Value,
        trigger: Trigger,
        @ViewBuilder content: @escaping (Value) -> Content,
        @KeyframesBuilder<Value> keyframes: @escaping (Value) -> [AnyKeyframeTrack<Value>]
    ) {
        self.initialValue = initialValue
        self.repeating = false
        self.content = content
        self.keyframes = keyframes
        self.isTriggerMode = true
        self.triggerValue = _AnyEquatableBox(trigger)
    }

    public var body: Never { fatalError("KeyframeAnimator is a primitive view") }
}

extension _OpenPeachKeyframeAnimator: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let tracks = keyframes(initialValue)
        let timeline = KeyframeTimeline(initialValue: initialValue, tracks: tracks)
        let path = context.structuralID.pathKey
        let driver = context.stateStore.keyframeAnimatorDriver(forKey: path)
        driver.configure(
            duration: timeline.duration,
            repeating: repeating,
            isTriggerMode: isTriggerMode,
            trigger: triggerValue,
            onInvalidate: context.onInvalidate
        )
        let sampledValue = timeline.value(time: driver.currentTime)
        return _renderAnyView(content(sampledValue), context: context.child("keyframe"))
    }
}

public extension View {
    func keyframeAnimator<Value, Modified: View>(
        initialValue: Value,
        repeating: Bool = true,
        @ViewBuilder content: @escaping (PlaceholderContentView<Self>, Value) -> Modified,
        @KeyframesBuilder<Value> keyframes: @escaping (Value) -> [AnyKeyframeTrack<Value>]
    ) -> KeyframeAnimator<Value, Modified> {
        let placeholder = PlaceholderContentView(self)
        return KeyframeAnimator(
            initialValue: initialValue,
            repeating: repeating,
            content: { value in content(placeholder, value) },
            keyframes: keyframes
        )
    }

    func keyframeAnimator<Value, Trigger: Equatable, Modified: View>(
        initialValue: Value,
        trigger: Trigger,
        @ViewBuilder content: @escaping (PlaceholderContentView<Self>, Value) -> Modified,
        @KeyframesBuilder<Value> keyframes: @escaping (Value) -> [AnyKeyframeTrack<Value>]
    ) -> KeyframeAnimator<Value, Modified> {
        let placeholder = PlaceholderContentView(self)
        return KeyframeAnimator(
            initialValue: initialValue,
            trigger: trigger,
            content: { value in content(placeholder, value) },
            keyframes: keyframes
        )
    }
}


// MARK: - Public Typealiases (avoid macOS SwiftUICore SIL symbol collisions)

public typealias MatchedGeometryProperties = _OpenPeachMatchedGeometryProperties
public typealias VectorArithmetic = _OpenPeachVectorArithmetic
public typealias EmptyAnimatableData = _OpenPeachEmptyAnimatableData
public typealias AnimatablePair<First: VectorArithmetic, Second: VectorArithmetic> = _OpenPeachAnimatablePair<First, Second>
public typealias Animatable = _OpenPeachAnimatable
public typealias AnimatableModifier = _OpenPeachAnimatableModifier
public typealias PlaceholderContentView<Value: View> = _OpenPeachPlaceholderContentView<Value>
public typealias PhaseAnimator<Phase: Equatable, Content: View> = _OpenPeachPhaseAnimator<Phase, Content>
public typealias Spring = _OpenPeachSpring
public typealias KeyframeTrackContent = _OpenPeachKeyframeTrackContent
public typealias LinearKeyframe<Value: Animatable> = _OpenPeachLinearKeyframe<Value>
public typealias UnitCurve = _OpenPeachUnitCurve
public typealias CubicKeyframe<Value: Animatable> = _OpenPeachCubicKeyframe<Value>
public typealias SpringKeyframe<Value: Animatable> = _OpenPeachSpringKeyframe<Value>
public typealias MoveKeyframe<Value: Animatable> = _OpenPeachMoveKeyframe<Value>
public typealias KeyframeTrackContentBuilder<Value: Animatable> = _OpenPeachKeyframeTrackContentBuilder<Value>
public typealias AnyKeyframeTrack<Root> = _OpenPeachAnyKeyframeTrack<Root>
public typealias KeyframeTrack<Root, Value: Animatable> = _OpenPeachKeyframeTrack<Root, Value>
public typealias KeyframesBuilder<Value> = _OpenPeachKeyframesBuilder<Value>
public typealias KeyframeTimeline<Value> = _OpenPeachKeyframeTimeline<Value>
public typealias KeyframeAnimator<Value, Content: View> = _OpenPeachKeyframeAnimator<Value, Content>
