import Combine
import CoreGraphics
import Foundation
@_exported import OpenPeachObservation
import QuartzCore
import UIKit

// MARK: - ObservableObject & @Published (re-exported from Combine)

public typealias ObjectWillChangePublisher = Combine.ObservableObjectPublisher
public typealias ObservableObjectPublisher = Combine.ObservableObjectPublisher
public typealias ObservableObject = Combine.ObservableObject
public typealias Published = Combine.Published

// MARK: - Dynamic Property Binding Hook

internal protocol _OpenPeachDynamicProperty {
    @MainActor
    func _bind(
        store: _OpenPeachStateStore,
        key: String,
        environment: EnvironmentValues,
        onInvalidate: @escaping @MainActor () -> Void
    )
}

@MainActor
internal struct _LayerAnimSnapshot {
    var opacity: Float
    var transform: CATransform3D
    var cornerRadius: CGFloat
    var borderWidth: CGFloat
    var zPosition: CGFloat
    var position: CGPoint
    var bounds: CGRect
    weak var lastLayer: CALayer?
    var activeKeys: Set<String> = []
}

@MainActor
internal final class _MountedTransitionRecord {
    let path: String
    var transition: AnyTransition
    var view: UIView
    var size: CGSize
    var containerSize: CGSize
    var activeKeys: [String] = []

    init(path: String, transition: AnyTransition, view: UIView, size: CGSize, containerSize: CGSize) {
        self.path = path
        self.transition = transition
        self.view = view
        self.size = size
        self.containerSize = containerSize
    }
}

@MainActor
internal final class _ExitingTransitionRecord {
    let path: String
    let view: UIView
    let endTime: CFTimeInterval
    let activeKeys: [String]

    init(path: String, view: UIView, endTime: CFTimeInterval, activeKeys: [String]) {
        self.path = path
        self.view = view
        self.endTime = endTime
        self.activeKeys = activeKeys
    }
}

// MARK: - Structural Identity

/// Canonical structural + explicit view identity used by `_UIHostingView` reconciliation,
/// `_OpenPeachStateStore` keying, and downstream Layout/Observation subsystems.
public struct StructuralID: Hashable, Sendable, CustomStringConvertible {
    public enum Segment: Hashable, Sendable, CustomStringConvertible {
        case root
        case type(String)
        case index(Int)
        case branch(Bool)
        case tag(String)
        case explicitID(String)

        public var description: String {
            switch self {
            case .root: return "root"
            case .type(let s): return s
            case .index(let i): return "t\(i)"
            case .branch(let b): return b ? "true" : "false"
            case .tag(let s): return s
            case .explicitID(let id): return "#\(id)"
            }
        }
    }

    public let segments: [Segment]
    public let pathKey: String

    public static let root = StructuralID(segments: [.root])

    public init(segments: [Segment]) {
        self.segments = segments
        var result = ""
        for (i, seg) in segments.enumerated() {
            if i == 0 {
                result = seg.description
            } else if case .explicitID = seg {
                result += seg.description
            } else {
                result += "/\(seg.description)"
            }
        }
        self.pathKey = result
    }

    public func appending(_ segment: Segment) -> StructuralID {
        var next = segments
        next.append(segment)
        return StructuralID(segments: next)
    }

    public func child(_ name: String) -> StructuralID {
        appending(.tag(name))
    }

    public func explicit(_ id: String) -> StructuralID {
        appending(.explicitID(id))
    }

    /// Returns `true` when `self` is an ancestor of (or identical to) `other` in structural path space.
    public func isPrefix(of other: StructuralID) -> Bool {
        guard segments.count <= other.segments.count else { return false }
        for idx in 0..<segments.count {
            if segments[idx] != other.segments[idx] { return false }
        }
        return true
    }

    public var description: String { pathKey }
}

internal struct _SubtreeFootprint {
    var boxKeys: Set<String> = []
    var subscriptionKeys: Set<String> = []
    var layerSnapshotKeys: Set<String> = []
    var animationValueKeys: Set<String> = []
    var timelineDriverKeys: Set<String> = []
    var preferenceLastValueKeys: Set<String> = []
    var matchedGeometryKeys: Set<_MatchedGeometryKey> = []
    var phaseDriverKeys: Set<String> = []
    var keyframeDriverKeys: Set<String> = []
    var lifecycleKeys: Set<String> = []
    var observationIDs: Set<StructuralID> = []
    var cachedSubtreeIDs: Set<StructuralID> = []
    var mountedNodeIDs: Set<StructuralID> = []
    var mountedRepresentableIDs: Set<StructuralID> = []

    mutating func merge(_ other: _SubtreeFootprint) {
        boxKeys.formUnion(other.boxKeys)
        subscriptionKeys.formUnion(other.subscriptionKeys)
        layerSnapshotKeys.formUnion(other.layerSnapshotKeys)
        animationValueKeys.formUnion(other.animationValueKeys)
        timelineDriverKeys.formUnion(other.timelineDriverKeys)
        preferenceLastValueKeys.formUnion(other.preferenceLastValueKeys)
        matchedGeometryKeys.formUnion(other.matchedGeometryKeys)
        phaseDriverKeys.formUnion(other.phaseDriverKeys)
        keyframeDriverKeys.formUnion(other.keyframeDriverKeys)
        lifecycleKeys.formUnion(other.lifecycleKeys)
        observationIDs.formUnion(other.observationIDs)
        cachedSubtreeIDs.formUnion(other.cachedSubtreeIDs)
        mountedNodeIDs.formUnion(other.mountedNodeIDs)
        mountedRepresentableIDs.formUnion(other.mountedRepresentableIDs)
    }
}

@MainActor
internal struct _CachedSubtreeEntry {
    let viewType: ObjectIdentifier
    let proposedSize: CGSize
    let isFlattened: Bool
    let node: _RenderedNode
    let footprint: _SubtreeFootprint
}

@MainActor
internal final class _OpenPeachStateStore {
    private var boxes: [String: AnyObject] = [:]
    private var subscriptions: [String: AnyCancellable] = [:]
    private var observedObjectIds: [String: ObjectIdentifier] = [:]
    private var observationTokens: [StructuralID: OpenPeachObservationToken] = [:]
    private var cachedSubtrees: [StructuralID: _CachedSubtreeEntry] = [:]
    internal var layerSnapshots: [String: _LayerAnimSnapshot] = [:]
    internal var animationValues: [String: Any] = [:]
    /// By how much each view last grew beyond the safe area, to start from.
    internal var safeAreaRoom: [String: EdgeInsets] = [:]
    /// How high the page of each navigation stack was last.
    internal var pageHeights: [String: CGFloat] = [:]
    internal var mountedTransitions: [String: _MountedTransitionRecord] = [:]
    internal var exitingTransitions: [String: _ExitingTransitionRecord] = [:]
    internal var timelineDrivers: [String: _TimelineViewDriver] = [:]
    internal var preferenceLastValues: [String: Any] = [:]
    internal var matchedGeometryFrames: [_MatchedGeometryKey: CGRect] = [:]
    internal var phaseAnimatorDrivers: [String: _PhaseAnimatorDriver] = [:]
    internal var keyframeAnimatorDrivers: [String: _KeyframeAnimatorDriver] = [:]
    internal var openPickerMenuKeys: Set<String> = []
    private var lifecycles: [String: _LifecycleRecord] = [:]
    private var activeLifecycleKeys: Set<String> = []
    private var pendingLifecycleActions: [() -> Void] = []

    private var isTrackingRenderPass: Bool = false
    internal private(set) var isMeasuring = false
    private var activeBoxKeys: Set<String> = []
    private var activeSubscriptionKeys: Set<String> = []
    private var activeLayerSnapshotKeys: Set<String> = []
    private var activeAnimationValueKeys: Set<String> = []
    private var activeTimelineDriverKeys: Set<String> = []
    private var activePreferenceLastValueKeys: Set<String> = []
    private var activeMatchedGeometryKeys: Set<_MatchedGeometryKey> = []
    private var activePhaseDriverKeys: Set<String> = []
    private var activeKeyframeDriverKeys: Set<String> = []
    private var activeObservationIDs: Set<StructuralID> = []
    private var activeCachedSubtreeIDs: Set<StructuralID> = []
    private var footprintStack: [_SubtreeFootprint] = []

    internal var stateBoxCount: Int { boxes.count }
    internal var activeSubscriptionCount: Int { subscriptions.count }
    internal var activeObservationCount: Int { observationTokens.count }
    internal var cachedSubtreeCount: Int { cachedSubtrees.count }
    internal var stateBoxKeys: Set<String> { Set(boxes.keys) }
    internal var subscriptionKeys: Set<String> { Set(subscriptions.keys) }

    internal func hasStateBox(forKey key: String) -> Bool {
        boxes[key] != nil
    }

    internal func hasSubscription(forKey key: String) -> Bool {
        subscriptions[key] != nil
    }

    internal func hasObservationToken(for id: StructuralID) -> Bool {
        observationTokens[id] != nil
    }

    func beginSubtreeScope() {
        footprintStack.append(_SubtreeFootprint())
    }

    func endSubtreeScope() -> _SubtreeFootprint {
        guard let finished = footprintStack.popLast() else {
            return _SubtreeFootprint()
        }
        if !footprintStack.isEmpty {
            footprintStack[footprintStack.count - 1].merge(finished)
        }
        return finished
    }

    func recordMountedNode(_ id: StructuralID) {
        if !footprintStack.isEmpty {
            footprintStack[footprintStack.count - 1].mountedNodeIDs.insert(id)
        }
    }

    func recordMountedRepresentable(_ id: StructuralID) {
        if !footprintStack.isEmpty {
            footprintStack[footprintStack.count - 1].mountedNodeIDs.insert(id)
            footprintStack[footprintStack.count - 1].mountedRepresentableIDs.insert(id)
        }
    }

    func markSubtreeActive(footprint: _SubtreeFootprint, rootID: StructuralID) {
        if isTrackingRenderPass {
            activeBoxKeys.formUnion(footprint.boxKeys)
            activeSubscriptionKeys.formUnion(footprint.subscriptionKeys)
            activeLayerSnapshotKeys.formUnion(footprint.layerSnapshotKeys)
            activeAnimationValueKeys.formUnion(footprint.animationValueKeys)
            activeTimelineDriverKeys.formUnion(footprint.timelineDriverKeys)
            activePreferenceLastValueKeys.formUnion(footprint.preferenceLastValueKeys)
            activeMatchedGeometryKeys.formUnion(footprint.matchedGeometryKeys)
            activePhaseDriverKeys.formUnion(footprint.phaseDriverKeys)
            activeKeyframeDriverKeys.formUnion(footprint.keyframeDriverKeys)
            activeLifecycleKeys.formUnion(footprint.lifecycleKeys)
            activeObservationIDs.formUnion(footprint.observationIDs)
            activeObservationIDs.insert(rootID)
            activeCachedSubtreeIDs.formUnion(footprint.cachedSubtreeIDs)
            activeCachedSubtreeIDs.insert(rootID)
        }
        if !footprintStack.isEmpty {
            footprintStack[footprintStack.count - 1].merge(footprint)
            footprintStack[footprintStack.count - 1].observationIDs.insert(rootID)
            footprintStack[footprintStack.count - 1].cachedSubtreeIDs.insert(rootID)
        }
    }

    func replaceObservationToken(
        for id: StructuralID,
        onTrigger: @escaping @Sendable () -> Void
    ) -> OpenPeachObservationToken {
        observationTokens[id]?.cancel()
        let token = OpenPeachObservationToken(onTrigger: onTrigger)
        observationTokens[id] = token
        if isTrackingRenderPass {
            activeObservationIDs.insert(id)
        }
        if !footprintStack.isEmpty {
            footprintStack[footprintStack.count - 1].observationIDs.insert(id)
        }
        return token
    }

    /// Renders views only to learn their size: none of them appears by it, and no later render reuses the result.
    func measuring<Result>(_ render: () -> Result) -> Result {
        let wasMeasuring = isMeasuring
        isMeasuring = true
        defer { isMeasuring = wasMeasuring }
        return render()
    }

    func cacheSubtree(_ entry: _CachedSubtreeEntry?, for id: StructuralID) {
        guard !isMeasuring else { return }
        cachedSubtrees[id] = entry
        if isTrackingRenderPass {
            activeCachedSubtreeIDs.insert(id)
        }
        if !footprintStack.isEmpty {
            footprintStack[footprintStack.count - 1].cachedSubtreeIDs.insert(id)
        }
    }

    func cachedSubtree(for id: StructuralID) -> _CachedSubtreeEntry? {
        isMeasuring ? nil : cachedSubtrees[id]
    }

    func beginRenderPass() {
        isTrackingRenderPass = true
        activeBoxKeys.removeAll(keepingCapacity: true)
        activeSubscriptionKeys.removeAll(keepingCapacity: true)
        activeLayerSnapshotKeys.removeAll(keepingCapacity: true)
        activeAnimationValueKeys.removeAll(keepingCapacity: true)
        activeTimelineDriverKeys.removeAll(keepingCapacity: true)
        activePreferenceLastValueKeys.removeAll(keepingCapacity: true)
        activeMatchedGeometryKeys.removeAll(keepingCapacity: true)
        activePhaseDriverKeys.removeAll(keepingCapacity: true)
        activeKeyframeDriverKeys.removeAll(keepingCapacity: true)
        activeLifecycleKeys.removeAll(keepingCapacity: true)
        activeObservationIDs.removeAll(keepingCapacity: true)
        activeCachedSubtreeIDs.removeAll(keepingCapacity: true)
        footprintStack.removeAll(keepingCapacity: true)
    }

    @discardableResult
    func endRenderPass() -> (evictedBoxes: Int, cancelledSubscriptions: Int, cancelledObservations: Int) {
        guard isTrackingRenderPass else { return (0, 0, 0) }
        isTrackingRenderPass = false

        var evictedBoxes = 0
        for key in Array(boxes.keys) where !activeBoxKeys.contains(key) {
            boxes.removeValue(forKey: key)
            evictedBoxes += 1
        }

        var cancelledSubscriptions = 0
        for key in Array(subscriptions.keys) where !activeSubscriptionKeys.contains(key) {
            subscriptions.removeValue(forKey: key)?.cancel()
            observedObjectIds.removeValue(forKey: key)
            cancelledSubscriptions += 1
        }

        var cancelledObservations = 0
        for id in Array(observationTokens.keys) where !activeObservationIDs.contains(id) {
            observationTokens.removeValue(forKey: id)?.cancel()
            cancelledObservations += 1
        }

        for id in Array(cachedSubtrees.keys) where !activeCachedSubtreeIDs.contains(id) {
            cachedSubtrees.removeValue(forKey: id)
        }

        for key in Array(layerSnapshots.keys) where !activeLayerSnapshotKeys.contains(key) {
            layerSnapshots.removeValue(forKey: key)
        }

        for key in Array(animationValues.keys) where !activeAnimationValueKeys.contains(key) {
            animationValues.removeValue(forKey: key)
        }

        for key in Array(timelineDrivers.keys) where !activeTimelineDriverKeys.contains(key) {
            timelineDrivers.removeValue(forKey: key)?.invalidate()
        }

        for key in Array(preferenceLastValues.keys) where !activePreferenceLastValueKeys.contains(key) {
            preferenceLastValues.removeValue(forKey: key)
        }

        for key in Array(matchedGeometryFrames.keys) where !activeMatchedGeometryKeys.contains(key) {
            matchedGeometryFrames.removeValue(forKey: key)
        }

        for key in Array(phaseAnimatorDrivers.keys) where !activePhaseDriverKeys.contains(key) {
            phaseAnimatorDrivers.removeValue(forKey: key)?.invalidate()
        }

        for key in Array(keyframeAnimatorDrivers.keys) where !activeKeyframeDriverKeys.contains(key) {
            keyframeAnimatorDrivers.removeValue(forKey: key)?.invalidate()
        }

        for key in Array(lifecycles.keys) where !activeLifecycleKeys.contains(key) {
            guard let record = lifecycles.removeValue(forKey: key) else { continue }
            pendingLifecycleActions.append { record.disappear() }
        }

        footprintStack.removeAll(keepingCapacity: true)
        return (evictedBoxes, cancelledSubscriptions, cancelledObservations)
    }

    /// Updates the lifecycle record of a modifier drawn in this pass. `update` returns the action to
    /// run once the pass is complete. Measuring passes do not reach the screen and record nothing.
    func recordLifecycle(forKey key: String, update: (_LifecycleRecord, _ isNew: Bool) -> (() -> Void)?) {
        guard isTrackingRenderPass, !isMeasuring else { return }
        activeLifecycleKeys.insert(key)
        if !footprintStack.isEmpty {
            footprintStack[footprintStack.count - 1].lifecycleKeys.insert(key)
        }
        let existing = lifecycles[key]
        let record = existing ?? _LifecycleRecord()
        lifecycles[key] = record
        if let action = update(record, existing == nil) {
            pendingLifecycleActions.append(action)
        }
    }

    /// Runs the actions collected during the last pass. State they change schedules another pass.
    func runLifecycleActions() {
        let actions = pendingLifecycleActions
        pendingLifecycleActions.removeAll()
        for action in actions { action() }
        runLayoutChecks()
    }

    /// Runs the checks that depend on where views ended up, in a stable order.
    func runLayoutChecks() {
        for key in lifecycles.filter({ $0.value.afterLayout != nil }).keys.sorted() {
            lifecycles[key]?.afterLayout?()
        }
    }

    /// Ends every lifecycle because the hosting view left its window.
    func endAllLifecycles() {
        let ending = lifecycles.values
        lifecycles.removeAll()
        for record in ending { record.disappear() }
    }

    func recordLayerSnapshot(_ snapshot: _LayerAnimSnapshot, forKey key: String) {
        if isTrackingRenderPass {
            activeLayerSnapshotKeys.insert(key)
        }
        if !footprintStack.isEmpty {
            footprintStack[footprintStack.count - 1].layerSnapshotKeys.insert(key)
        }
        layerSnapshots[key] = snapshot
    }

    func recordAnimationValue(_ value: Any, forKey key: String) {
        if isTrackingRenderPass {
            activeAnimationValueKeys.insert(key)
        }
        if !footprintStack.isEmpty {
            footprintStack[footprintStack.count - 1].animationValueKeys.insert(key)
        }
        animationValues[key] = value
    }

    func timelineDriver(forKey key: String, initialDate: Date) -> _TimelineViewDriver {
        if isTrackingRenderPass {
            activeTimelineDriverKeys.insert(key)
        }
        if !footprintStack.isEmpty {
            footprintStack[footprintStack.count - 1].timelineDriverKeys.insert(key)
        }
        if let existing = timelineDrivers[key] {
            return existing
        }
        let created = _TimelineViewDriver(initialDate: initialDate)
        timelineDrivers[key] = created
        return created
    }

    func recordPreferenceLastValue(_ value: Any, forKey key: String) {
        if isTrackingRenderPass {
            activePreferenceLastValueKeys.insert(key)
        }
        if !footprintStack.isEmpty {
            footprintStack[footprintStack.count - 1].preferenceLastValueKeys.insert(key)
        }
        preferenceLastValues[key] = value
    }

    func recordMatchedGeometryFrame(_ frame: CGRect, forKey key: _MatchedGeometryKey) {
        if isTrackingRenderPass {
            activeMatchedGeometryKeys.insert(key)
        }
        if !footprintStack.isEmpty {
            footprintStack[footprintStack.count - 1].matchedGeometryKeys.insert(key)
        }
        matchedGeometryFrames[key] = frame
    }

    func phaseAnimatorDriver(forKey key: String) -> _PhaseAnimatorDriver {
        if isTrackingRenderPass {
            activePhaseDriverKeys.insert(key)
        }
        if !footprintStack.isEmpty {
            footprintStack[footprintStack.count - 1].phaseDriverKeys.insert(key)
        }
        if let existing = phaseAnimatorDrivers[key] {
            return existing
        }
        let created = _PhaseAnimatorDriver()
        phaseAnimatorDrivers[key] = created
        return created
    }

    func keyframeAnimatorDriver(forKey key: String) -> _KeyframeAnimatorDriver {
        if isTrackingRenderPass {
            activeKeyframeDriverKeys.insert(key)
        }
        if !footprintStack.isEmpty {
            footprintStack[footprintStack.count - 1].keyframeDriverKeys.insert(key)
        }
        if let existing = keyframeAnimatorDrivers[key] {
            return existing
        }
        let created = _KeyframeAnimatorDriver()
        keyframeAnimatorDrivers[key] = created
        return created
    }

    func stateBox<Value>(
        forKey key: String,
        initialValue: @autoclosure () -> Value,
        onInvalidate: @escaping @MainActor () -> Void
    ) -> _StateBox<Value> {
        if isTrackingRenderPass {
            activeBoxKeys.insert(key)
        }
        if !footprintStack.isEmpty {
            footprintStack[footprintStack.count - 1].boxKeys.insert(key)
        }
        if let existing = boxes[key] as? _StateBox<Value> {
            existing.onInvalidate = onInvalidate
            return existing
        }
        let created = _StateBox(value: initialValue(), onInvalidate: onInvalidate)
        boxes[key] = created
        return created
    }

    func stateObject<ObjectType: ObservableObject>(
        forKey key: String,
        factory: () -> ObjectType,
        onInvalidate: @escaping @MainActor () -> Void
    ) -> ObjectType {
        if isTrackingRenderPass {
            activeBoxKeys.insert(key)
        }
        if !footprintStack.isEmpty {
            footprintStack[footprintStack.count - 1].boxKeys.insert(key)
        }
        let obj: ObjectType
        if let existing = boxes[key] as? ObjectType {
            obj = existing
        } else {
            obj = factory()
            boxes[key] = obj
        }
        observe(object: obj, key: key, onInvalidate: onInvalidate)
        return obj
    }

    func observe<ObjectType: ObservableObject>(
        object: ObjectType,
        key: String,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        if isTrackingRenderPass {
            activeSubscriptionKeys.insert(key)
        }
        if !footprintStack.isEmpty {
            footprintStack[footprintStack.count - 1].subscriptionKeys.insert(key)
        }
        let oid = ObjectIdentifier(object)
        if observedObjectIds[key] == oid, subscriptions[key] != nil {
            return
        }
        subscriptions[key]?.cancel()
        let cancellable = object.objectWillChange.sink { _ in
            MainActor.assumeIsolated {
                onInvalidate()
            }
        }
        subscriptions[key] = cancellable
        observedObjectIds[key] = oid
    }

    func clear() {
        for (_, sub) in subscriptions {
            sub.cancel()
        }
        subscriptions.removeAll()
        observedObjectIds.removeAll()
        for (_, token) in observationTokens {
            token.cancel()
        }
        observationTokens.removeAll()
        cachedSubtrees.removeAll()
        boxes.removeAll()
        layerSnapshots.removeAll()
        animationValues.removeAll()
        mountedTransitions.removeAll()
        for (_, exiting) in exitingTransitions {
            exiting.view.layer.removeAllAnimations()
            exiting.view.removeFromSuperview()
        }
        exitingTransitions.removeAll()
        for (_, driver) in timelineDrivers {
            driver.invalidate()
        }
        timelineDrivers.removeAll()
        preferenceLastValues.removeAll()
        matchedGeometryFrames.removeAll()
        for (_, driver) in phaseAnimatorDrivers {
            driver.invalidate()
        }
        phaseAnimatorDrivers.removeAll()
        for (_, driver) in keyframeAnimatorDrivers {
            driver.invalidate()
        }
        keyframeAnimatorDrivers.removeAll()
        activeBoxKeys.removeAll()
        activeSubscriptionKeys.removeAll()
        activeLayerSnapshotKeys.removeAll()
        activeAnimationValueKeys.removeAll()
        activeTimelineDriverKeys.removeAll()
        activePreferenceLastValueKeys.removeAll()
        activeMatchedGeometryKeys.removeAll()
        activePhaseDriverKeys.removeAll()
        activeKeyframeDriverKeys.removeAll()
        activeObservationIDs.removeAll()
        activeCachedSubtreeIDs.removeAll()
        footprintStack.removeAll()
        isTrackingRenderPass = false
    }
}

// MARK: - @State

internal final class _StateBox<Value>: @unchecked Sendable {
    var value: Value
    var onInvalidate: (@MainActor () -> Void)?

    init(value: Value, onInvalidate: (@MainActor () -> Void)? = nil) {
        self.value = value
        self.onInvalidate = onInvalidate
    }
}

internal final class _StateStorageRef<Value>: @unchecked Sendable {
    var box: _StateBox<Value>
    init(initialValue: Value) {
        self.box = _StateBox(value: initialValue)
    }
}

@propertyWrapper
public struct _OpenPeachState<Value>: _OpenPeachDynamicProperty {
    private let _ref: _StateStorageRef<Value>

    public init(wrappedValue value: Value) {
        self._ref = _StateStorageRef(initialValue: value)
    }

    public init(initialValue value: Value) {
        self._ref = _StateStorageRef(initialValue: value)
    }

    public var wrappedValue: Value {
        get { _ref.box.value }
        nonmutating set {
            _ref.box.value = newValue
            if let invalidate = _ref.box.onInvalidate {
                MainActor.assumeIsolated {
                    invalidate()
                }
            }
        }
    }

    public var projectedValue: Binding<Value> {
        let ref = _ref
        return Binding(
            get: { ref.box.value },
            set: { newValue in
                ref.box.value = newValue
                if let invalidate = ref.box.onInvalidate {
                    MainActor.assumeIsolated {
                        invalidate()
                    }
                }
            }
        )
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

public typealias State<Value> = _OpenPeachState<Value>

// MARK: - @Binding

@dynamicMemberLookup
@propertyWrapper
public struct _OpenPeachBinding<Value> {
    private let getter: () -> Value
    private let setter: (Value) -> Void

    public init(get: @escaping () -> Value, set: @escaping (Value) -> Void, _op: _OpenPeachInitTag = .init()) {
        _ = _op
        self.getter = get
        self.setter = set
    }

    public static func constant(_ value: Value) -> _OpenPeachBinding<Value> {
        _OpenPeachBinding(get: { value }, set: { _ in })
    }

    public var wrappedValue: Value {
        get { getter() }
        nonmutating set { setter(newValue) }
    }

    public var projectedValue: _OpenPeachBinding<Value> { self }

    public subscript<Subject>(
        dynamicMember keyPath: WritableKeyPath<Value, Subject>
    ) -> _OpenPeachBinding<Subject> {
        _OpenPeachBinding<Subject>(
            get: { self.wrappedValue[keyPath: keyPath] },
            set: { self.wrappedValue[keyPath: keyPath] = $0 }
        )
    }
}

public typealias Binding<Value> = _OpenPeachBinding<Value>

// MARK: - @ObservedObject

@propertyWrapper
public struct _OpenPeachObservedObject<ObjectType: ObservableObject>: _OpenPeachDynamicProperty {
    @dynamicMemberLookup
    public struct Wrapper {
        private let object: ObjectType
        init(_ object: ObjectType) { self.object = object }

        public subscript<Subject>(
            dynamicMember keyPath: ReferenceWritableKeyPath<ObjectType, Subject>
        ) -> Binding<Subject> {
            Binding(
                get: { object[keyPath: keyPath] },
                set: { object[keyPath: keyPath] = $0 }
            )
        }
    }

    public var wrappedValue: ObjectType

    public init(wrappedValue: ObjectType, _op: _OpenPeachInitTag = .init()) {
        _ = _op
        self.wrappedValue = wrappedValue
    }

    public var projectedValue: Wrapper { Wrapper(wrappedValue) }

    @MainActor
    internal func _bind(
        store: _OpenPeachStateStore,
        key: String,
        environment: EnvironmentValues,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        _ = environment
        store.observe(object: wrappedValue, key: key, onInvalidate: onInvalidate)
    }
}

public typealias ObservedObject<ObjectType: ObservableObject> = _OpenPeachObservedObject<ObjectType>

// MARK: - @StateObject

internal final class _StateObjectStorageRef<ObjectType: ObservableObject>: @unchecked Sendable {
    var instance: ObjectType?
    let factory: () -> ObjectType

    init(factory: @escaping () -> ObjectType) {
        self.factory = factory
    }

    func getOrCreate() -> ObjectType {
        if let instance { return instance }
        let created = factory()
        self.instance = created
        return created
    }
}

@MainActor @preconcurrency
@propertyWrapper
public struct _OpenPeachStateObject<ObjectType: ObservableObject>: _OpenPeachDynamicProperty {
    private let _ref: _StateObjectStorageRef<ObjectType>

    @MainActor @preconcurrency
    public init(wrappedValue thunk: @autoclosure @escaping () -> ObjectType, _op: _OpenPeachInitTag = .init()) {
        _ = _op
        self._ref = _StateObjectStorageRef(factory: thunk)
    }

    public var wrappedValue: ObjectType {
        _ref.getOrCreate()
    }

    public var projectedValue: ObservedObject<ObjectType>.Wrapper {
        ObservedObject.Wrapper(wrappedValue)
    }

    @MainActor
    internal func _bind(
        store: _OpenPeachStateStore,
        key: String,
        environment: EnvironmentValues,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        _ = environment
        _ref.instance = store.stateObject(
            forKey: key,
            factory: _ref.factory,
            onInvalidate: onInvalidate
        )
    }
}

public typealias StateObject<ObjectType: ObservableObject> = _OpenPeachStateObject<ObjectType>

// MARK: - Environment

public protocol EnvironmentKey {
    associatedtype Value
    static var defaultValue: Self.Value { get }
}

public enum ColorScheme: String, Equatable, Hashable, Sendable {
    case light
    case dark
}

public struct DismissAction: @unchecked Sendable {
    private let action: () -> Void

    public init(_ action: @escaping () -> Void = {}) {
        self.action = action
    }

    public func callAsFunction() {
        action()
    }
}

private struct ColorSchemeKey: EnvironmentKey {
    static let defaultValue: ColorScheme = .light
}

public enum EditMode: Equatable, Hashable, Sendable {
    case inactive
    case transient
    case active

    public var isEditing: Bool {
        self != .inactive
    }
}

private struct EditModeKey: EnvironmentKey {
    static var defaultValue: Binding<EditMode>? { nil }
}

private struct DismissKey: EnvironmentKey {
    static let defaultValue: DismissAction = DismissAction()
}

private struct IsEnabledKey: EnvironmentKey {
    static let defaultValue: Bool = true
}

private struct DisplayScaleKey: EnvironmentKey {
    static let defaultValue: CGFloat = 2.0
}

private struct LocaleKey: EnvironmentKey {
    static let defaultValue: Locale = .current
}

private struct CalendarKey: EnvironmentKey {
    static let defaultValue: Calendar = .current
}

private struct TimeZoneKey: EnvironmentKey {
    static let defaultValue: TimeZone = .current
}

public enum UserInterfaceSizeClass: Equatable, Hashable, Sendable {
    case compact
    case regular
}

private struct HorizontalSizeClassKey: EnvironmentKey {
    static let defaultValue: UserInterfaceSizeClass? = .compact
}

private struct VerticalSizeClassKey: EnvironmentKey {
    static let defaultValue: UserInterfaceSizeClass? = .regular
}

public enum ScenePhase: Int, Comparable, Equatable, Hashable, Sendable {
    case background = 0
    case inactive = 1
    case active = 2

    public static func < (lhs: ScenePhase, rhs: ScenePhase) -> Bool {
        lhs.rawValue < rhs.rawValue
    }
}

private struct ScenePhaseKey: EnvironmentKey {
    static let defaultValue: ScenePhase = .active
}

private struct AccessibilityDifferentiateWithoutColorKey: EnvironmentKey {
    static let defaultValue: Bool = false
}

private struct AccessibilityVoiceOverEnabledKey: EnvironmentKey {
    static let defaultValue: Bool = false
}

private struct AccessibilityReduceMotionKey: EnvironmentKey {
    static let defaultValue: Bool = false
}

private struct AccessibilityReduceTransparencyKey: EnvironmentKey {
    static let defaultValue: Bool = false
}

private struct AccessibilityEnabledKey: EnvironmentKey {
    static let defaultValue: Bool = false
}

private func _readBridgedEnvironmentKey<K: UITraitBridgedEnvironmentKey>(
    _ key: K.Type,
    from traitCollection: UITraitCollection
) -> Any {
    K.read(from: traitCollection)
}

public typealias EnvironmentValues = _OpenPeachEnvironmentValues

public struct _OpenPeachEnvironmentValues {
    private var storage: [ObjectIdentifier: Any] = [:]
    private var objects: [ObjectIdentifier: AnyObject] = [:]
    internal var _traitCollection: UITraitCollection = UITraitCollection(traitsFrom: [
        UITraitCollection(userInterfaceIdiom: .phone),
        UITraitCollection(horizontalSizeClass: .compact),
        UITraitCollection(verticalSizeClass: .regular),
    ])

    public init() {}

    public subscript<K: EnvironmentKey>(key: K.Type) -> K.Value {
        get {
            if let stored = storage[ObjectIdentifier(key)] as? K.Value {
                return stored
            }
            if let bridgedType = K.self as? any UITraitBridgedEnvironmentKey.Type,
               let bridgedValue = _readBridgedEnvironmentKey(bridgedType, from: _traitCollection) as? K.Value {
                return bridgedValue
            }
            return K.defaultValue
        }
        set { storage[ObjectIdentifier(key)] = newValue }
    }

    internal mutating func setEnvironmentObject<T: ObservableObject>(_ object: T) {
        objects[ObjectIdentifier(T.self)] = object
    }

    internal func environmentObject<T: ObservableObject>(ofType type: T.Type = T.self) -> T? {
        objects[ObjectIdentifier(type)] as? T
    }

    internal mutating func setObservableObject<T: AnyObject & Observable>(_ object: T?) {
        if let object {
            objects[ObjectIdentifier(T.self)] = object
        } else {
            objects.removeValue(forKey: ObjectIdentifier(T.self))
        }
    }

    internal func observableObject<T: AnyObject & Observable>(ofType type: T.Type = T.self) -> T? {
        objects[ObjectIdentifier(type)] as? T
    }

    public var colorScheme: ColorScheme {
        get { self[ColorSchemeKey.self] }
        set { self[ColorSchemeKey.self] = newValue }
    }

    public var dismiss: DismissAction {
        get { self[DismissKey.self] }
        set { self[DismissKey.self] = newValue }
    }

    public var editMode: Binding<EditMode>? {
        get { self[EditModeKey.self] }
        set { self[EditModeKey.self] = newValue }
    }

    public var isEnabled: Bool {
        get { self[IsEnabledKey.self] }
        set { self[IsEnabledKey.self] = newValue }
    }

    public var displayScale: CGFloat {
        get { self[DisplayScaleKey.self] }
        set { self[DisplayScaleKey.self] = newValue }
    }

    public var locale: Locale {
        get { self[LocaleKey.self] }
        set { self[LocaleKey.self] = newValue }
    }

    public var calendar: Calendar {
        get { self[CalendarKey.self] }
        set { self[CalendarKey.self] = newValue }
    }

    public var timeZone: TimeZone {
        get { self[TimeZoneKey.self] }
        set { self[TimeZoneKey.self] = newValue }
    }

    public var horizontalSizeClass: UserInterfaceSizeClass? {
        get { self[HorizontalSizeClassKey.self] }
        set { self[HorizontalSizeClassKey.self] = newValue }
    }

    public var verticalSizeClass: UserInterfaceSizeClass? {
        get { self[VerticalSizeClassKey.self] }
        set { self[VerticalSizeClassKey.self] = newValue }
    }

    public var isLuminanceReduced: Bool {
        get { self[IsLuminanceReducedKey.self] }
        set { self[IsLuminanceReducedKey.self] = newValue }
    }

    public var dynamicTypeSize: DynamicTypeSize {
        get { self[DynamicTypeSizeKey.self] }
        set { self[DynamicTypeSizeKey.self] = newValue }
    }

    public var layoutDirection: LayoutDirection {
        get { self[LayoutDirectionKey.self] }
        set { self[LayoutDirectionKey.self] = newValue }
    }

    public var openURL: OpenURLAction {
        get { self[OpenURLKey.self] }
        set { self[OpenURLKey.self] = newValue }
    }

    public var requestReview: RequestReviewAction {
        get { self[RequestReviewKey.self] }
        set { self[RequestReviewKey.self] = newValue }
    }

    public var scenePhase: ScenePhase {
        get { self[ScenePhaseKey.self] }
        set { self[ScenePhaseKey.self] = newValue }
    }

    public var accessibilityDifferentiateWithoutColor: Bool {
        get { self[AccessibilityDifferentiateWithoutColorKey.self] }
        set { self[AccessibilityDifferentiateWithoutColorKey.self] = newValue }
    }

    public var accessibilityVoiceOverEnabled: Bool {
        get { self[AccessibilityVoiceOverEnabledKey.self] }
        set { self[AccessibilityVoiceOverEnabledKey.self] = newValue }
    }

    public var accessibilityReduceMotion: Bool {
        get { self[AccessibilityReduceMotionKey.self] }
        set { self[AccessibilityReduceMotionKey.self] = newValue }
    }

    public var accessibilityReduceTransparency: Bool {
        get { self[AccessibilityReduceTransparencyKey.self] }
        set { self[AccessibilityReduceTransparencyKey.self] = newValue }
    }

    public var accessibilityEnabled: Bool {
        get { self[AccessibilityEnabledKey.self] }
        set { self[AccessibilityEnabledKey.self] = newValue }
    }
}

public enum DynamicTypeSize: Int, CaseIterable, Comparable, Equatable, Hashable, Sendable {
    case xSmall = 0
    case small = 1
    case medium = 2
    case large = 3
    case xLarge = 4
    case xxLarge = 5
    case xxxLarge = 6
    case accessibility1 = 7
    case accessibility2 = 8
    case accessibility3 = 9
    case accessibility4 = 10
    case accessibility5 = 11

    public var isAccessibilitySize: Bool {
        rawValue >= DynamicTypeSize.accessibility1.rawValue
    }

    public static func < (lhs: DynamicTypeSize, rhs: DynamicTypeSize) -> Bool {
        lhs.rawValue < rhs.rawValue
    }
}

public enum LayoutDirection: Equatable, Hashable, CaseIterable, Sendable {
    case leftToRight
    case rightToLeft
}

public struct OpenURLAction: @unchecked Sendable {
    private let handler: (URL) -> Void

    public init(handler: @escaping (URL) -> Void = { _ in }) {
        self.handler = handler
    }

    public func callAsFunction(_ url: URL) {
        handler(url)
    }

    public func callAsFunction(_ url: URL, completion: @escaping (_ accepted: Bool) -> Void) {
        handler(url)
        completion(true)
    }
}

public struct RequestReviewAction: @unchecked Sendable {
    private let handler: () -> Void

    public init(handler: @escaping () -> Void = {}) {
        self.handler = handler
    }

    public func callAsFunction() {
        handler()
    }
}

private struct IsLuminanceReducedKey: EnvironmentKey {
    static let defaultValue: Bool = false
}

private struct DynamicTypeSizeKey: EnvironmentKey {
    static let defaultValue: DynamicTypeSize = .large
}

private struct LayoutDirectionKey: EnvironmentKey {
    static let defaultValue: LayoutDirection = .leftToRight
}

private struct OpenURLKey: EnvironmentKey {
    static let defaultValue: OpenURLAction = OpenURLAction()
}

private struct RequestReviewKey: EnvironmentKey {
    static let defaultValue: RequestReviewAction = RequestReviewAction()
}

// MARK: - @AppStorage, @SceneStorage, @EnvironmentObject, @FocusState, @ScaledMetric

@propertyWrapper
public struct AppStorage<Value>: _OpenPeachDynamicProperty {
    private let key: String
    private let store: UserDefaults?
    private let _ref: _StateStorageRef<Value>
    private let _persist: (Value) -> Void

    private init(key: String, defaultValue: Value, store: UserDefaults?, read: () -> Value?, write: @escaping (Value) -> Void) {
        self.key = key
        self.store = store
        self._ref = _StateStorageRef(initialValue: read() ?? defaultValue)
        self._persist = write
    }

    public var wrappedValue: Value {
        get { _ref.box.value }
        nonmutating set {
            _ref.box.value = newValue
            _persist(newValue)
            if let invalidate = _ref.box.onInvalidate {
                MainActor.assumeIsolated { invalidate() }
            }
        }
    }

    public var projectedValue: Binding<Value> {
        let ref = _ref
        let persist = _persist
        return Binding(
            get: { ref.box.value },
            set: { newValue in
                ref.box.value = newValue
                persist(newValue)
                if let invalidate = ref.box.onInvalidate {
                    MainActor.assumeIsolated { invalidate() }
                }
            }
        )
    }

    @MainActor
    internal func _bind(
        store: _OpenPeachStateStore,
        key: String,
        environment: EnvironmentValues,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        _ = environment
        _ref.box = store.stateBox(forKey: "AppStorage:\(self.key):\(key)", initialValue: _ref.box.value, onInvalidate: onInvalidate)
    }
}

public extension AppStorage where Value == Bool {
    init(wrappedValue: Bool, _ key: String, store: UserDefaults? = nil) {
        let ud = store ?? .standard
        self.init(
            key: key,
            defaultValue: wrappedValue,
            store: store,
            read: { ud.object(forKey: key) as? Bool },
            write: { ud.set($0, forKey: key) }
        )
    }
}

public extension AppStorage where Value == Int {
    init(wrappedValue: Int, _ key: String, store: UserDefaults? = nil) {
        let ud = store ?? .standard
        self.init(
            key: key,
            defaultValue: wrappedValue,
            store: store,
            read: { ud.object(forKey: key) as? Int },
            write: { ud.set($0, forKey: key) }
        )
    }
}

public extension AppStorage where Value == Double {
    init(wrappedValue: Double, _ key: String, store: UserDefaults? = nil) {
        let ud = store ?? .standard
        self.init(
            key: key,
            defaultValue: wrappedValue,
            store: store,
            read: { ud.object(forKey: key) as? Double },
            write: { ud.set($0, forKey: key) }
        )
    }
}

public extension AppStorage where Value == String {
    init(wrappedValue: String, _ key: String, store: UserDefaults? = nil) {
        let ud = store ?? .standard
        self.init(
            key: key,
            defaultValue: wrappedValue,
            store: store,
            read: { ud.string(forKey: key) },
            write: { ud.set($0, forKey: key) }
        )
    }
}

public extension AppStorage where Value == Data {
    init(wrappedValue: Data, _ key: String, store: UserDefaults? = nil) {
        let ud = store ?? .standard
        self.init(
            key: key,
            defaultValue: wrappedValue,
            store: store,
            read: { ud.data(forKey: key) },
            write: { ud.set($0, forKey: key) }
        )
    }
}

public extension AppStorage where Value == URL {
    init(wrappedValue: URL, _ key: String, store: UserDefaults? = nil) {
        let ud = store ?? .standard
        self.init(
            key: key,
            defaultValue: wrappedValue,
            store: store,
            read: { ud.string(forKey: key).flatMap(URL.init(string:)) },
            write: { ud.set($0.absoluteString, forKey: key) }
        )
    }
}

public extension AppStorage where Value: RawRepresentable, Value.RawValue == String {
    init(wrappedValue: Value, _ key: String, store: UserDefaults? = nil) {
        let ud = store ?? .standard
        self.init(
            key: key,
            defaultValue: wrappedValue,
            store: store,
            read: { ud.string(forKey: key).flatMap(Value.init(rawValue:)) },
            write: { ud.set($0.rawValue, forKey: key) }
        )
    }
}

public extension AppStorage where Value: RawRepresentable, Value.RawValue == Int {
    init(wrappedValue: Value, _ key: String, store: UserDefaults? = nil) {
        let ud = store ?? .standard
        self.init(
            key: key,
            defaultValue: wrappedValue,
            store: store,
            read: { (ud.object(forKey: key) as? Int).flatMap(Value.init(rawValue:)) },
            write: { ud.set($0.rawValue, forKey: key) }
        )
    }
}

public extension AppStorage where Value == Bool? {
    init(_ key: String, store: UserDefaults? = nil) {
        let ud = store ?? .standard
        self.init(
            key: key,
            defaultValue: nil,
            store: store,
            read: { ud.object(forKey: key) as? Bool },
            write: { if let v = $0 { ud.set(v, forKey: key) } else { ud.removeObject(forKey: key) } }
        )
    }
}

public extension AppStorage where Value == Int? {
    init(_ key: String, store: UserDefaults? = nil) {
        let ud = store ?? .standard
        self.init(
            key: key,
            defaultValue: nil,
            store: store,
            read: { ud.object(forKey: key) as? Int },
            write: { if let v = $0 { ud.set(v, forKey: key) } else { ud.removeObject(forKey: key) } }
        )
    }
}

public extension AppStorage where Value == Double? {
    init(_ key: String, store: UserDefaults? = nil) {
        let ud = store ?? .standard
        self.init(
            key: key,
            defaultValue: nil,
            store: store,
            read: { ud.object(forKey: key) as? Double },
            write: { if let v = $0 { ud.set(v, forKey: key) } else { ud.removeObject(forKey: key) } }
        )
    }
}

public extension AppStorage where Value == String? {
    init(_ key: String, store: UserDefaults? = nil) {
        let ud = store ?? .standard
        self.init(
            key: key,
            defaultValue: nil,
            store: store,
            read: { ud.string(forKey: key) },
            write: { if let v = $0 { ud.set(v, forKey: key) } else { ud.removeObject(forKey: key) } }
        )
    }
}

public extension AppStorage where Value == Data? {
    init(_ key: String, store: UserDefaults? = nil) {
        let ud = store ?? .standard
        self.init(
            key: key,
            defaultValue: nil,
            store: store,
            read: { ud.data(forKey: key) },
            write: { if let v = $0 { ud.set(v, forKey: key) } else { ud.removeObject(forKey: key) } }
        )
    }
}

public extension AppStorage where Value == URL? {
    init(_ key: String, store: UserDefaults? = nil) {
        let ud = store ?? .standard
        self.init(
            key: key,
            defaultValue: nil,
            store: store,
            read: { ud.string(forKey: key).flatMap(URL.init(string:)) },
            write: { if let v = $0 { ud.set(v.absoluteString, forKey: key) } else { ud.removeObject(forKey: key) } }
        )
    }
}

@propertyWrapper
public struct SceneStorage<Value>: _OpenPeachDynamicProperty {
    private let key: String
    private let _ref: _StateStorageRef<Value>

    public init(wrappedValue: Value, _ key: String) {
        self.key = key
        self._ref = _StateStorageRef(initialValue: wrappedValue)
    }

    public var wrappedValue: Value {
        get { _ref.box.value }
        nonmutating set {
            _ref.box.value = newValue
            if let invalidate = _ref.box.onInvalidate {
                MainActor.assumeIsolated { invalidate() }
            }
        }
    }

    public var projectedValue: Binding<Value> {
        let ref = _ref
        return Binding(
            get: { ref.box.value },
            set: { newValue in
                ref.box.value = newValue
                if let invalidate = ref.box.onInvalidate {
                    MainActor.assumeIsolated { invalidate() }
                }
            }
        )
    }

    @MainActor
    internal func _bind(
        store: _OpenPeachStateStore,
        key: String,
        environment: EnvironmentValues,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        _ = environment
        _ref.box = store.stateBox(forKey: "SceneStorage:\(self.key):\(key)", initialValue: _ref.box.value, onInvalidate: onInvalidate)
    }
}

public struct _EnvironmentObjectMissingError: Error, LocalizedError, Equatable, Sendable {
    public let typeName: String
    public let propertyKey: String?
    public let message: String

    public var errorDescription: String? { message }
}

/// Diagnostic sink for missing `@EnvironmentObject` bindings so tests and runtime diagnostics
/// can observe structured errors without silent null corruption.
public final class _EnvironmentObjectDiagnostics: @unchecked Sendable {
    private let lock = NSLock()
    private var _records: [_EnvironmentObjectMissingError] = []

    public static let shared = _EnvironmentObjectDiagnostics()

    public var records: [_EnvironmentObjectMissingError] {
        lock.lock()
        defer { lock.unlock() }
        return _records
    }

    public var lastError: _EnvironmentObjectMissingError? {
        lock.lock()
        defer { lock.unlock() }
        return _records.last
    }

    public func reset() {
        lock.lock()
        _records.removeAll()
        lock.unlock()
    }

    @discardableResult
    internal func recordMissing(typeName: String, propertyKey: String?, message: String) -> _EnvironmentObjectMissingError {
        let err = _EnvironmentObjectMissingError(typeName: typeName, propertyKey: propertyKey, message: message)
        lock.lock()
        _records.append(err)
        lock.unlock()
        return err
    }
}

internal final class _EnvironmentObjectBox<ObjectType: ObservableObject>: @unchecked Sendable {
    var object: ObjectType?
    var propertyKey: String?
    var missingDiagnostic: String?

    init(_ object: ObjectType? = nil) {
        self.object = object
    }
}

@propertyWrapper
public struct _OpenPeachEnvironmentObject<ObjectType: ObservableObject>: _OpenPeachDynamicProperty {
    @dynamicMemberLookup
    public struct Wrapper {
        private let object: ObjectType
        init(_ object: ObjectType) { self.object = object }

        public subscript<Subject>(
            dynamicMember keyPath: ReferenceWritableKeyPath<ObjectType, Subject>
        ) -> Binding<Subject> {
            Binding(
                get: { object[keyPath: keyPath] },
                set: { object[keyPath: keyPath] = $0 }
            )
        }
    }

    internal let _storage: _EnvironmentObjectBox<ObjectType>

    public init() {
        self._storage = _EnvironmentObjectBox(nil)
    }

    public init(wrappedValue: ObjectType) {
        self._storage = _EnvironmentObjectBox(wrappedValue)
    }

    /// Resolves the bound environment object or throws a structured diagnostic error when missing.
    public func _resolveOrThrow() throws -> ObjectType {
        if let obj = _storage.object {
            return obj
        }
        let message = _storage.missingDiagnostic
            ?? "No ObservableObject of type \(ObjectType.self) found in EnvironmentValues. A View.environmentObject(_:) for \(ObjectType.self) may be missing as an ancestor of this view."
        let err = _EnvironmentObjectDiagnostics.shared.recordMissing(
            typeName: String(describing: ObjectType.self),
            propertyKey: _storage.propertyKey,
            message: message
        )
        throw err
    }

    public var wrappedValue: ObjectType {
        guard let obj = _storage.object else {
            let message = _storage.missingDiagnostic
                ?? "No ObservableObject of type \(ObjectType.self) found in EnvironmentValues. A View.environmentObject(_:) for \(ObjectType.self) may be missing as an ancestor of this view."
            _EnvironmentObjectDiagnostics.shared.recordMissing(
                typeName: String(describing: ObjectType.self),
                propertyKey: _storage.propertyKey,
                message: message
            )
            fatalError(message)
        }
        return obj
    }

    public var projectedValue: Wrapper {
        Wrapper(wrappedValue)
    }

    @MainActor
    internal func _bind(
        store: _OpenPeachStateStore,
        key: String,
        environment: EnvironmentValues,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        _storage.propertyKey = key
        if let resolved: ObjectType = environment.environmentObject(ofType: ObjectType.self) {
            _storage.object = resolved
            _storage.missingDiagnostic = nil
            store.observe(object: resolved, key: "EnvironmentObject:\(key)", onInvalidate: onInvalidate)
        } else if let existing = _storage.object {
            _storage.missingDiagnostic = nil
            store.observe(object: existing, key: "EnvironmentObject:\(key)", onInvalidate: onInvalidate)
        } else {
            let message = "No ObservableObject of type \(ObjectType.self) found in EnvironmentValues for '\(key)'. A View.environmentObject(_:) for \(ObjectType.self) may be missing as an ancestor of this view."
            _storage.missingDiagnostic = message
            _EnvironmentObjectDiagnostics.shared.recordMissing(
                typeName: String(describing: ObjectType.self),
                propertyKey: key,
                message: message
            )
        }
    }
}

public typealias EnvironmentObject<ObjectType: ObservableObject> = _OpenPeachEnvironmentObject<ObjectType>

@propertyWrapper
public struct FocusState<Value: Hashable>: _OpenPeachDynamicProperty {
    @propertyWrapper
    public struct Binding {
        fileprivate let state: FocusState<Value>
        public var wrappedValue: Value {
            get { state.wrappedValue }
            nonmutating set { state.wrappedValue = newValue }
        }
        public var projectedValue: FocusState<Value>.Binding { self }

        /// Says that nothing is focused.
        internal func reset() { state.wrappedValue = state.unfocused }
    }

    private let _ref: _StateStorageRef<Value>
    private let unfocused: Value

    public init() where Value == Bool {
        self._ref = _StateStorageRef(initialValue: false)
        self.unfocused = false
    }

    public init<T: Hashable>() where Value == T? {
        self._ref = _StateStorageRef(initialValue: nil)
        self.unfocused = nil
    }

    public var wrappedValue: Value {
        get { _ref.box.value }
        nonmutating set {
            guard _ref.box.value != newValue else { return }
            _ref.box.value = newValue
            if let invalidate = _ref.box.onInvalidate {
                MainActor.assumeIsolated { invalidate() }
            }
        }
    }

    public var projectedValue: Binding {
        Binding(state: self)
    }

    @MainActor
    internal func _bind(
        store: _OpenPeachStateStore,
        key: String,
        environment: EnvironmentValues,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        _ = environment
        _ref.box = store.stateBox(forKey: "FocusState:\(key)", initialValue: _ref.box.value, onInvalidate: onInvalidate)
    }
}

public extension View {
    func environmentObject<T: ObservableObject>(_ object: T) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            ctx.environment.setEnvironmentObject(object)
        }
    }
}

internal final class _EnvironmentBox<Value>: @unchecked Sendable {
    var value: Value?
    init(_ value: Value?) { self.value = value }
}

@propertyWrapper
@dynamicMemberLookup
public struct Bindable<Value: AnyObject & Observable> {
    public var wrappedValue: Value

    public init(wrappedValue: Value) {
        self.wrappedValue = wrappedValue
    }

    public init(_ wrappedValue: Value) {
        self.wrappedValue = wrappedValue
    }

    public var projectedValue: Bindable<Value> { self }

    public subscript<Subject>(dynamicMember keyPath: ReferenceWritableKeyPath<Value, Subject>) -> Binding<Subject> {
        nonisolated(unsafe) let object = self.wrappedValue
        nonisolated(unsafe) let kp = keyPath
        return Binding<Subject>(
            get: { object[keyPath: kp] },
            set: { object[keyPath: kp] = $0 }
        )
    }
}

@propertyWrapper
public struct _OpenPeachEnvironment<Value>: _OpenPeachDynamicProperty {
    private let _resolver: @Sendable (EnvironmentValues) -> Value?
    private let _box: _EnvironmentBox<Value>

    public init(_ keyPath: KeyPath<EnvironmentValues, Value>) {
        nonisolated(unsafe) let kp = keyPath
        self._resolver = { env in env[keyPath: kp] }
        self._box = _EnvironmentBox(EnvironmentValues()[keyPath: keyPath])
    }

    public init(_ objectType: Value.Type) where Value: AnyObject & Observable {
        self._resolver = { env in env.observableObject(ofType: Value.self) }
        self._box = _EnvironmentBox(nil)
    }

    public init<T: AnyObject & Observable>(_ objectType: T.Type) where Value == T? {
        self._resolver = { env in env.observableObject(ofType: T.self) }
        self._box = _EnvironmentBox(nil as T?)
    }

    public var wrappedValue: Value {
        if let v = _box.value {
            return v
        }
        fatalError("No Observable object of type \(Value.self) found in EnvironmentValues. A View.environment(_:) for \(Value.self) may be missing as an ancestor of this view.")
    }

    @MainActor
    internal func _bind(
        store: _OpenPeachStateStore,
        key: String,
        environment: EnvironmentValues,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        _ = store
        _ = key
        _ = onInvalidate
        if let resolved = _resolver(environment) {
            _box.value = resolved
        }
    }
}

public typealias Environment<Value> = _OpenPeachEnvironment<Value>

// MARK: - Combine onReceive & Timer.publish

public extension View {
    func onReceive<P: Combine.Publisher>(
        _ publisher: P,
        perform action: @escaping (P.Output) -> Void
    ) -> Self where P.Failure == Never {
        _ = (publisher, action)
        return self
    }
}

#if !os(macOS)
public struct OpenPeachTimerRunLoopMode: Sendable {
    public static let common = OpenPeachTimerRunLoopMode()
    public static let `default` = OpenPeachTimerRunLoopMode()
    public init() {}
}

public struct OpenPeachTimerPublisher: Combine.ConnectablePublisher, Sendable {
    public typealias Output = Date
    public typealias Failure = Never

    public let interval: TimeInterval
    public let tolerance: TimeInterval?

    public init(interval: TimeInterval, tolerance: TimeInterval? = nil) {
        self.interval = interval
        self.tolerance = tolerance
    }

    public func receive<S: Combine.Subscriber>(subscriber: S) where S.Input == Date, S.Failure == Never {
        let sub = _EmptyTimerSubscription()
        subscriber.receive(subscription: sub)
    }

    public func connect() -> Combine.Cancellable {
        Combine.AnyCancellable {}
    }

    private final class _EmptyTimerSubscription: Combine.Subscription {
        func request(_ demand: Combine.Subscribers.Demand) { _ = demand }
        func cancel() {}
    }
}

public extension Foundation.Timer {
    static func publish(
        every interval: TimeInterval,
        tolerance: TimeInterval? = nil,
        on runLoop: OpenPeachRunLoop,
        in mode: OpenPeachTimerRunLoopMode
    ) -> OpenPeachTimerPublisher {
        _ = (runLoop, mode)
        return OpenPeachTimerPublisher(interval: interval, tolerance: tolerance)
    }
}
#endif

public protocol UITraitBridgedEnvironmentKey: EnvironmentKey {
    static func read(from traitCollection: UITraitCollection) -> Value
    static func write(to mutableTraits: inout UIMutableTraits, value: Value)
}

public enum ScrollIndicatorVisibility: Equatable, Hashable, Sendable {
    case automatic
    case visible
    case hidden
    case never
}

