import CoreGraphics
import Foundation

// MARK: - UIGestureRecognizerDelegate

@MainActor
public protocol UIGestureRecognizerDelegate: AnyObject {
    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool
    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool
    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer, shouldRequireFailureOf otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool
    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool
}

@MainActor
public extension UIGestureRecognizerDelegate {
    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool { true }
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool { true }
    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool { false }
    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer, shouldRequireFailureOf otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool { false }
    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool { false }
}

// MARK: - UIGestureRecognizer

/// Clean-room `UIGestureRecognizer` state machine and target-action dispatcher.
@MainActor
open class UIGestureRecognizer: NSObject {
    public enum State: Int, Equatable, Hashable, Sendable {
        case possible = 0
        case began = 1
        case changed = 2
        case ended = 3
        case cancelled = 4
        case failed = 5

        public static var recognized: State { .ended }
    }

    private struct TargetAction {
        weak var target: AnyObject?
        let hasTarget: Bool
        var selector: OpenPeachSelector?
        let action: (UIGestureRecognizer) -> Void
    }

    /// The view this gesture recognizer is attached to.
    public internal(set) weak var view: UIView?

    /// Delegate for fine-grained touch filtering and begin gating.
    open weak var delegate: (any UIGestureRecognizerDelegate)?

    /// Optional debugging name.
    open var name: String?

    /// When `false`, the recognizer ignores incoming touches; disabling mid-gesture cancels it.
    open var isEnabled: Bool = true {
        didSet {
            if !isEnabled && (state == .began || state == .changed) {
                state = .cancelled
            }
        }
    }

    /// When `true` (default), recognizing a gesture cancels remaining touches delivered to the view.
    open var cancelsTouchesInView: Bool = true

    /// When `true`, suppresses initial touch delivery to the view while recognition is pending.
    open var delaysTouchesBegan: Bool = false

    /// When `true`, delays touch-ended delivery to the view until the recognizer fails.
    open var delaysTouchesEnded: Bool = true

    private var _targetActions: [TargetAction] = []
    private var _suppressActionNotification: Bool = false

    internal var _trackedTouches: [UITouch] = []
    internal var _lastCentroidInWindow: CGPoint = .zero
    internal var _lastTouchTimestamp: TimeInterval = 0

    /// Current state of the gesture recognizer. Setting `.began`, `.changed`, `.ended`, or
    /// `.cancelled` invokes registered action closures according to UIKit state-machine rules.
    open var state: State = .possible {
        didSet {
            guard !_suppressActionNotification else { return }
            switch state {
            case .began:
                if oldValue == .possible {
                    _invokeActions()
                }
            case .changed:
                if oldValue == .began || oldValue == .changed {
                    _invokeActions()
                }
            case .ended:
                if oldValue != .ended && oldValue != .cancelled && oldValue != .failed {
                    _invokeActions()
                }
            case .cancelled:
                if oldValue == .began || oldValue == .changed {
                    _invokeActions()
                }
            case .possible, .failed:
                break
            }
        }
    }

    /// Number of active touches currently tracked by this recognizer.
    open var numberOfTouches: Int {
        _trackedTouches.count
    }

    internal var _isTerminalState: Bool {
        state == .ended || state == .cancelled || state == .failed
    }

    internal var _hasActiveTouches: Bool {
        !_trackedTouches.isEmpty
    }

    // MARK: - Initialization

    public init(target: Any?, action: OpenPeachSelector?) {
        super.init()
        if let target, let action { addTarget(target, action: action) }
    }

    public override convenience init() { self.init(target: nil, action: nil) }

    public convenience init(action: @escaping (UIGestureRecognizer) -> Void) {
        self.init(target: nil, action: nil)
        addTarget(action)
    }

    // MARK: - Target-Action Registration

    open func addTarget(_ target: Any, action: OpenPeachSelector) {
        let target = target as AnyObject
        _targetActions.append(TargetAction(target: target, hasTarget: true, selector: action) { [weak target] recognizer in
            if let target { action.send(to: target, with: recognizer) }
        })
    }

    open func removeTarget(_ target: Any?, action: OpenPeachSelector?) {
        let target = target.map { $0 as AnyObject }
        _targetActions.removeAll { ($0.target === target || target == nil) && (action == nil || $0.selector == action) }
    }

    /// Registers a closure action to be invoked on gesture state transitions.
    open func addTarget(_ action: @escaping (UIGestureRecognizer) -> Void) {
        _targetActions.append(TargetAction(target: nil, hasTarget: false, action: action))
    }

    /// Registers a target-bound closure action (cleaned up automatically if `target` deallocates).
    open func addTarget(_ target: AnyObject, action: @escaping (UIGestureRecognizer) -> Void) {
        _targetActions.append(TargetAction(target: target, hasTarget: true, action: action))
    }

    /// Removes actions registered for `target`, or all actions if `target` is `nil`.
    open func removeTarget(_ target: AnyObject?) {
        guard let target else {
            _targetActions.removeAll()
            return
        }
        _targetActions.removeAll { $0.hasTarget && ($0.target == nil || $0.target === target) }
    }

    private func _invokeActions() {
        _targetActions.removeAll { $0.hasTarget && $0.target == nil }
        let snapshot = _targetActions
        for entry in snapshot {
            if entry.hasTarget && entry.target == nil { continue }
            entry.action(self)
        }
    }

    // MARK: - Arbitration

    private var _requiredToFail: [ObjectIdentifier: _Weak] = [:]
    private struct _Weak { weak var recognizer: UIGestureRecognizer? }

    /// The other recognizers that see the same touches, set while a touch is delivered.
    internal var _competitors: [UIGestureRecognizer] {
        get { _others.compactMap(\.recognizer) }
        set { _others = newValue.map(_Weak.init) }
    }
    private var _others: [_Weak] = []
    /// A recognizer of the same view that always runs along: a scroll view's pan and pinch.
    internal weak var _companion: UIGestureRecognizer?
    /// Recognized, but waiting for another recognizer to fail.
    private var _held: State?

    open func require(toFail otherGestureRecognizer: UIGestureRecognizer) {
        _requiredToFail[ObjectIdentifier(otherGestureRecognizer)] = _Weak(recognizer: otherGestureRecognizer)
    }

    open func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { true }
    open func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { true }
    open func shouldRequireFailure(of otherGestureRecognizer: UIGestureRecognizer) -> Bool { false }
    open func shouldBeRequiredToFail(by otherGestureRecognizer: UIGestureRecognizer) -> Bool { false }

    private func _mayRunWith(_ other: UIGestureRecognizer) -> Bool {
        _companion === other || other._companion === self
            || delegate?.gestureRecognizer(self, shouldRecognizeSimultaneouslyWith: other) ?? false
            || other.delegate?.gestureRecognizer(other, shouldRecognizeSimultaneouslyWith: self) ?? false
    }

    private func _mustWait(for other: UIGestureRecognizer) -> Bool {
        guard other.isEnabled, other.state == .possible || other._held != nil else { return false }
        return _requiredToFail[ObjectIdentifier(other)]?.recognizer === other
            || shouldRequireFailure(of: other) || other.shouldBeRequiredToFail(by: self)
            || delegate?.gestureRecognizer(self, shouldRequireFailureOf: other) ?? false
            || other.delegate?.gestureRecognizer(other, shouldBeRequiredToFailBy: self) ?? false
    }

    /// Subclasses recognize through this: it asks the view and the delegate, waits for recognizers
    /// that go first, and fails the ones that may not run at the same time.
    internal func _recognize(as next: State) {
        guard state == .possible else { return }
        for other in _competitors where other !== self {
            if other.state == .began || other.state == .changed || other._endedNow,
                other.canPrevent(self), canBePrevented(by: other), !_mayRunWith(other) {
                state = .failed
                return
            }
        }
        if _competitors.contains(where: { $0 !== self && _mustWait(for: $0) }) {
            // A discrete gesture is over by now; a continuous one tries again as the touch moves.
            if next == .ended { _held = next }
            return
        }
        _held = nil
        guard view?.gestureRecognizerShouldBegin(self) ?? true, delegate?.gestureRecognizerShouldBegin(self) ?? true else {
            state = .failed
            return
        }
        for other in _competitors where other !== self && other.state == .possible && other.isEnabled {
            if canPrevent(other), other.canBePrevented(by: self), !_mayRunWith(other) { other.state = .failed }
        }
        _endedNow = next == .ended
        state = next
    }

    /// Set until the touch sequence is over, so that a discrete gesture also keeps others from running.
    internal var _endedNow = false

    internal var _isHeld: Bool { _held != nil }

    /// Goes on with a held gesture once nothing it waits for is left.
    internal func _retryHeld() {
        if let held = _held { _recognize(as: held) }
    }

    // MARK: - Location Queries

    /// Returns the centroid of tracked touches in `view`'s coordinate space (or window space if `nil`).
    open func location(in view: UIView?) -> CGPoint {
        if !_trackedTouches.isEmpty {
            var sumX: CGFloat = 0
            var sumY: CGFloat = 0
            for touch in _trackedTouches {
                let pt = touch.location(in: view)
                sumX += pt.x
                sumY += pt.y
            }
            let count = CGFloat(_trackedTouches.count)
            return CGPoint(x: sumX / count, y: sumY / count)
        }
        guard let target = view else {
            return _lastCentroidInWindow
        }
        if let win = self.view?.window {
            return win.convert(_lastCentroidInWindow, to: target)
        }
        return target.convert(_lastCentroidInWindow, from: nil)
    }

    /// Returns the location of a specific tracked touch in `view`'s coordinate space.
    open func location(ofTouch touchIndex: Int, in view: UIView?) -> CGPoint {
        guard touchIndex >= 0 && touchIndex < _trackedTouches.count else {
            return .zero
        }
        return _trackedTouches[touchIndex].location(in: view)
    }

    // MARK: - Internal Touch Routing

    internal func _deliverTouchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard isEnabled, !_isTerminalState, !_isHeld else { return }
        let accepted = touches.filter { touch in
            delegate?.gestureRecognizer(self, shouldReceive: touch) ?? true
        }
        guard !accepted.isEmpty else { return }
        for touch in accepted where !_trackedTouches.contains(where: { $0 === touch }) {
            _trackedTouches.append(touch)
        }
        _updateLastCentroidAndTimestamp(from: accepted)
        touchesBegan(accepted, with: event)
    }

    internal func _deliverTouchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard isEnabled, !_isTerminalState else { return }
        let relevant = touches.filter { touch in
            _trackedTouches.contains(where: { $0 === touch })
        }
        guard !relevant.isEmpty else { return }
        _updateLastCentroidAndTimestamp(from: relevant)
        touchesMoved(relevant, with: event)
    }

    internal func _deliverTouchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        guard isEnabled, !_isTerminalState else { return }
        let relevant = touches.filter { touch in
            _trackedTouches.contains(where: { $0 === touch })
        }
        guard !relevant.isEmpty else { return }
        _updateLastCentroidAndTimestamp(from: relevant)
        touchesEnded(relevant, with: event)
        for touch in relevant {
            _trackedTouches.removeAll { $0 === touch }
        }
    }

    internal func _deliverTouchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        guard isEnabled, !_isTerminalState else { return }
        let relevant = touches.filter { touch in
            _trackedTouches.contains(where: { $0 === touch })
        }
        guard !relevant.isEmpty else { return }
        _updateLastCentroidAndTimestamp(from: relevant)
        touchesCancelled(relevant, with: event)
        for touch in relevant {
            _trackedTouches.removeAll { $0 === touch }
        }
    }

    private func _updateLastCentroidAndTimestamp(from touches: Set<UITouch>) {
        if !_trackedTouches.isEmpty {
            var sumX: CGFloat = 0
            var sumY: CGFloat = 0
            for touch in _trackedTouches {
                sumX += touch._locationInWindow.x
                sumY += touch._locationInWindow.y
            }
            let count = CGFloat(_trackedTouches.count)
            _lastCentroidInWindow = CGPoint(x: sumX / count, y: sumY / count)
        }
        for touch in touches {
            if touch.timestamp >= _lastTouchTimestamp {
                _lastTouchTimestamp = touch.timestamp
            }
        }
    }

    // MARK: - Subclass Hooks

    open func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {}
    open func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {}
    open func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {}
    open func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {}

    /// Resets internal recognition state back to `.possible` without firing actions.
    open func reset() {
        _held = nil
        _endedNow = false
        _competitors = []
        _trackedTouches.removeAll()
        _suppressActionNotification = true
        state = .possible
        _suppressActionNotification = false
    }
}

// MARK: - UIView Gesture Recognizer Side Table (without modifying UIView.swift)

@MainActor
private enum _UIViewGestureSideTable {
    private struct Entry {
        weak var view: UIView?
        var recognizers: [UIGestureRecognizer]
    }

    private static var table: [ObjectIdentifier: Entry] = [:]

    static func recognizers(for view: UIView) -> [UIGestureRecognizer]? {
        let key = ObjectIdentifier(view)
        guard let entry = table[key] else { return nil }
        if entry.view == nil {
            table.removeValue(forKey: key)
            return nil
        }
        return entry.recognizers.isEmpty ? nil : entry.recognizers
    }

    static func add(_ recognizer: UIGestureRecognizer, to view: UIView) {
        if let previous = recognizer.view, previous !== view {
            remove(recognizer, from: previous)
        }
        let key = ObjectIdentifier(view)
        var list = (table[key]?.view === view ? table[key]?.recognizers : nil) ?? []
        if !list.contains(where: { $0 === recognizer }) {
            list.append(recognizer)
        }
        table[key] = Entry(view: view, recognizers: list)
        recognizer.view = view
    }

    static func remove(_ recognizer: UIGestureRecognizer, from view: UIView) {
        let key = ObjectIdentifier(view)
        guard var entry = table[key], entry.view === view else { return }
        entry.recognizers.removeAll { $0 === recognizer }
        if entry.recognizers.isEmpty {
            table.removeValue(forKey: key)
        } else {
            table[key] = entry
        }
        if recognizer.view === view {
            recognizer.view = nil
        }
    }

    static func set(_ recognizers: [UIGestureRecognizer]?, for view: UIView) {
        let existing = Self.recognizers(for: view) ?? []
        for gr in existing {
            remove(gr, from: view)
        }
        if let recognizers {
            for gr in recognizers {
                add(gr, to: view)
            }
        }
    }
}

@MainActor
public extension UIView {
    /// Gesture recognizers currently attached to this view.
    var gestureRecognizers: [UIGestureRecognizer]? {
        get { _UIViewGestureSideTable.recognizers(for: self) }
        set { _UIViewGestureSideTable.set(newValue, for: self) }
    }

    /// Attaches `gestureRecognizer` to this view (detaching from any previous view).
    func addGestureRecognizer(_ gestureRecognizer: UIGestureRecognizer) {
        _UIViewGestureSideTable.add(gestureRecognizer, to: self)
    }

    /// Detaches `gestureRecognizer` from this view.
    func removeGestureRecognizer(_ gestureRecognizer: UIGestureRecognizer) {
        _UIViewGestureSideTable.remove(gestureRecognizer, from: self)
    }
}
