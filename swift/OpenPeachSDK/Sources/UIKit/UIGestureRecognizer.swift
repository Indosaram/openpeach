import CoreGraphics
import Foundation

// MARK: - UIGestureRecognizerDelegate

@MainActor
public protocol UIGestureRecognizerDelegate: AnyObject {
    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool
}

@MainActor
public extension UIGestureRecognizerDelegate {
    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool { true }
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool { true }
}

// MARK: - UIGestureRecognizer

/// Clean-room `UIGestureRecognizer` state machine and target-action dispatcher.
@MainActor
open class UIGestureRecognizer {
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

    public init(action: ((UIGestureRecognizer) -> Void)? = nil) {
        if let action {
            _targetActions.append(TargetAction(target: nil, hasTarget: false, action: action))
        }
    }

    // MARK: - Target-Action Registration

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
        guard isEnabled, !_isTerminalState else { return }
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
