import CoreGraphics
import Foundation
import OpenPeachFoundation

/// Clean-room UIControl: tracks a touch and sends actions to targets and handlers.
@MainActor
open class UIControl: UIView {
    public struct State: OptionSet, Hashable, Sendable {
        public let rawValue: UInt
        public init(rawValue: UInt) { self.rawValue = rawValue }

        public static let normal = State([])
        public static let highlighted = State(rawValue: 1 << 0)
        public static let disabled = State(rawValue: 1 << 1)
        public static let selected = State(rawValue: 1 << 2)
        public static let focused = State(rawValue: 1 << 3)
    }

    /// UIControl.h
    public struct Event: OptionSet, Hashable, Sendable {
        public let rawValue: UInt
        public init(rawValue: UInt) { self.rawValue = rawValue }

        public static let touchDown = Event(rawValue: 1 << 0)
        public static let touchDownRepeat = Event(rawValue: 1 << 1)
        public static let touchDragInside = Event(rawValue: 1 << 2)
        public static let touchDragOutside = Event(rawValue: 1 << 3)
        public static let touchDragEnter = Event(rawValue: 1 << 4)
        public static let touchDragExit = Event(rawValue: 1 << 5)
        public static let touchUpInside = Event(rawValue: 1 << 6)
        public static let touchUpOutside = Event(rawValue: 1 << 7)
        public static let touchCancel = Event(rawValue: 1 << 8)
        public static let valueChanged = Event(rawValue: 1 << 12)
        public static let primaryActionTriggered = Event(rawValue: 1 << 13)
        public static let menuActionTriggered = Event(rawValue: 1 << 14)
        public static let editingDidBegin = Event(rawValue: 1 << 16)
        public static let editingChanged = Event(rawValue: 1 << 17)
        public static let editingDidEnd = Event(rawValue: 1 << 18)
        public static let editingDidEndOnExit = Event(rawValue: 1 << 19)
        public static let allTouchEvents = Event(rawValue: 0x0000_0FFF)
        public static let allEditingEvents = Event(rawValue: 0x000F_0000)
        public static let allEvents = Event(rawValue: 0xFFFF_FFFF)
    }

    private struct Entry {
        weak var target: AnyObject?
        /// Without a target the action goes up the responder chain.
        let hasTarget: Bool
        let selector: OpenPeachSelector?
        let action: UIAction?
        var events: Event
    }

    private var entries: [Entry] = []

    open var isEnabled: Bool = true
    open var isSelected: Bool = false
    open var isHighlighted: Bool = false
    public internal(set) var isTracking = false
    public internal(set) var isTouchInside = false

    open var state: State {
        var state: State = []
        if isHighlighted { state.insert(.highlighted) }
        if !isEnabled { state.insert(.disabled) }
        if isSelected { state.insert(.selected) }
        return state
    }

    open func addTarget(_ target: Any?, action: OpenPeachSelector, for controlEvents: UIControl.Event) {
        entries.append(Entry(
            target: target.map { $0 as AnyObject }, hasTarget: target != nil, selector: action, action: nil, events: controlEvents))
    }

    open func removeTarget(_ target: Any?, action: OpenPeachSelector?, for controlEvents: UIControl.Event) {
        let target = target.map { $0 as AnyObject }
        remove(controlEvents) { entry in
            entry.selector != nil && (target == nil || entry.target === target) && (action == nil || entry.selector == action)
        }
    }

    /// Adding an action whose identifier is known replaces it.
    open func addAction(_ action: UIAction, for controlEvents: UIControl.Event) {
        removeAction(identifiedBy: action.identifier, for: controlEvents)
        entries.append(Entry(target: nil, hasTarget: false, selector: nil, action: action, events: controlEvents))
    }

    open func removeAction(_ action: UIAction, for controlEvents: UIControl.Event) {
        removeAction(identifiedBy: action.identifier, for: controlEvents)
    }

    open func removeAction(identifiedBy actionIdentifier: UIAction.Identifier, for controlEvents: UIControl.Event) {
        remove(controlEvents) { $0.action?.identifier == actionIdentifier }
    }

    private func remove(_ events: Event, where matches: (Entry) -> Bool) {
        for index in entries.indices where matches(entries[index]) { entries[index].events.subtract(events) }
        entries.removeAll { $0.events.isEmpty || ($0.hasTarget && $0.target == nil) }
    }

    open func sendAction(_ action: OpenPeachSelector, to target: Any?, for event: UIEvent?) {
        UIApplication.shared.sendAction(action, to: target, from: self, for: event)
    }

    open func sendAction(_ action: UIAction) { action.performWithSender(self, target: nil) }

    open func sendActions(for controlEvents: UIControl.Event) { send(controlEvents, nil) }

    private func send(_ events: Event, _ event: UIEvent?) {
        for entry in entries where !entry.events.isDisjoint(with: events) {
            if let action = entry.action {
                sendAction(action)
            } else if let selector = entry.selector, !entry.hasTarget || entry.target != nil {
                sendAction(selector, to: entry.target, for: event)
            }
        }
    }

    // MARK: - Tracking

    /// How far outside its bounds a touch still counts as inside.
    private static let slop: CGFloat = 70

    open override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard isEnabled else { return }
        (isTracking, isTouchInside, isHighlighted) = (true, true, true)
        send(.touchDown, event)
        super.touchesBegan(touches, with: event)
    }

    open override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        if isTracking, let touch = touches.first {
            let inside = bounds.insetBy(dx: -Self.slop, dy: -Self.slop).contains(touch.location(in: self))
            if inside != isTouchInside { send(inside ? .touchDragEnter : .touchDragExit, event) }
            (isTouchInside, isHighlighted) = (inside, inside)
            send(inside ? .touchDragInside : .touchDragOutside, event)
        }
        super.touchesMoved(touches, with: event)
    }

    open override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        if isTracking {
            let inside = isTouchInside
            (isTracking, isTouchInside, isHighlighted) = (false, false, false)
            send(inside ? .touchUpInside : .touchUpOutside, event)
        }
        super.touchesEnded(touches, with: event)
    }

    open override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        if isTracking {
            (isTracking, isTouchInside, isHighlighted) = (false, false, false)
            send(.touchCancel, event)
        }
        super.touchesCancelled(touches, with: event)
    }

    open override var accessibilityTraits: UIAccessibilityTraits {
        get {
            var traits = super.accessibilityTraits
            if !isEnabled { traits.insert(.notEnabled) }
            if isSelected { traits.insert(.selected) }
            return traits
        }
        set { super.accessibilityTraits = newValue }
    }
}
