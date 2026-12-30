import CoreGraphics
import Foundation
import OpenPeachFoundation

/// Clean-room UIResponder: the responder chain, touches, standard edit actions and accessibility.
@MainActor
open class UIResponder: NSObject {
    /// Made when something is first set, because most views set none of it.
    var _accessibility: _AccessibilityStore?

    public override init() { super.init() }

    open var next: UIResponder? { nil }
    open var canBecomeFirstResponder: Bool { false }
    open var canResignFirstResponder: Bool { true }

    /// The base class keeps the first responder itself; text inputs also bring up the keyboard.
    open var isFirstResponder: Bool { UIKeyboardState.shared.firstResponder === self }

    @discardableResult
    open func becomeFirstResponder() -> Bool {
        guard canBecomeFirstResponder else { return false }
        guard !isFirstResponder else { return true }
        return UIKeyboardState.shared.makeFirst(self)
    }

    @discardableResult
    open func resignFirstResponder() -> Bool {
        if isFirstResponder {
            guard canResignFirstResponder else { return false }
            UIKeyboardState.shared.clearFirst(self)
        }
        return true
    }

    /// Whether the keyboard comes up while this is the first responder.
    var showsKeyboard: Bool { self is any UIKeyInput }

    /// The view that takes the keyboard's place; `nil` shows the system keyboard.
    open var inputView: UIView? { nil }
    open var inputAccessoryView: UIView? { nil }
    open func reloadInputViews() {}

    // MARK: - Touches

    open func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        if let handler = _UIViewTouchSideTable.handlers(for: self)?.onBegan {
            handler(touches, event)
        } else {
            next?.touchesBegan(touches, with: event)
        }
    }

    open func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        if let handler = _UIViewTouchSideTable.handlers(for: self)?.onMoved {
            handler(touches, event)
        } else {
            next?.touchesMoved(touches, with: event)
        }
    }

    open func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        if let handler = _UIViewTouchSideTable.handlers(for: self)?.onEnded {
            handler(touches, event)
        } else {
            next?.touchesEnded(touches, with: event)
        }
    }

    open func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        if let handler = _UIViewTouchSideTable.handlers(for: self)?.onCancelled {
            handler(touches, event)
        } else {
            next?.touchesCancelled(touches, with: event)
        }
    }

    /// Registers closure-based touch callbacks on a responder without a subclass.
    public func setTouchHandlers(
        began: ((Set<UITouch>, UIEvent?) -> Void)? = nil,
        moved: ((Set<UITouch>, UIEvent?) -> Void)? = nil,
        ended: ((Set<UITouch>, UIEvent?) -> Void)? = nil,
        cancelled: ((Set<UITouch>, UIEvent?) -> Void)? = nil
    ) {
        _UIViewTouchSideTable.setHandlers(
            _UIViewTouchSideTable.Handlers(onBegan: began, onMoved: moved, onEnded: ended, onCancelled: cancelled),
            for: self
        )
    }

    // MARK: - Actions

    open var keyCommands: [UIKeyCommand]? { nil }

    /// The standard edit actions below do nothing here, so only a class that handles them says yes.
    open func canPerformAction(_ action: OpenPeachSelector, withSender sender: Any?) -> Bool {
        !Self.standardEditActions.contains(action) && action.isImplemented(by: self)
    }

    open func target(forAction action: OpenPeachSelector, withSender sender: Any?) -> Any? {
        var responder: UIResponder? = self
        while let current = responder {
            if current.canPerformAction(action, withSender: sender) { return current }
            responder = current.next
        }
        return nil
    }

    open func buildMenu(with builder: any UIMenuBuilder) {}
    open func validate(_ command: UICommand) {}

    /// UIResponderStandardEditActions in UIResponder.h
    private static let standardEditActions: Set<OpenPeachSelector> = [
        "copy:", "cut:", "paste:", "pasteAndMatchStyle:", "select:", "selectAll:", "delete:",
    ]
    open func copy(_ sender: Any?) {}
    open func cut(_ sender: Any?) {}
    open func paste(_ sender: Any?) {}
    open func pasteAndMatchStyle(_ sender: Any?) {}
    open func select(_ sender: Any?) {}
    open func selectAll(_ sender: Any?) {}
    open func delete(_ sender: Any?) {}

    // MARK: - Accessibility

    open var isAccessibilityElement: Bool {
        get { _accessibility?.isElement ?? false }
        set { store.isElement = newValue }
    }
    open var accessibilityLabel: String? {
        get { _accessibility?.label }
        set { store.label = newValue }
    }
    open var accessibilityHint: String? {
        get { _accessibility?.hint }
        set { store.hint = newValue }
    }
    open var accessibilityValue: String? {
        get { _accessibility?.value }
        set { store.value = newValue }
    }
    open var accessibilityIdentifier: String? {
        get { _accessibility?.identifier }
        set { store.identifier = newValue }
    }
    open var accessibilityTraits: UIAccessibilityTraits {
        get { _accessibility?.traits ?? .none }
        set { store.traits = newValue }
    }
    /// In screen coordinates.
    open var accessibilityFrame: CGRect {
        get { _accessibility?.frame ?? .zero }
        set { store.frame = newValue }
    }
    open var accessibilityElements: [Any]? {
        get { _accessibility?.elements }
        set { store.elements = newValue }
    }
    open var accessibilityElementsHidden: Bool {
        get { _accessibility?.elementsHidden ?? false }
        set { store.elementsHidden = newValue }
    }
    open var accessibilityViewIsModal: Bool {
        get { _accessibility?.isModal ?? false }
        set { store.isModal = newValue }
    }
    open var accessibilityCustomActions: [UIAccessibilityCustomAction]? {
        get { _accessibility?.actions }
        set { store.actions = newValue }
    }
    /// What VoiceOver's double tap does. False: a tap at the element's middle is sent instead.
    open func accessibilityActivate() -> Bool { false }
    open func accessibilityElementCount() -> Int { accessibilityElements?.count ?? 0 }
    open func accessibilityElement(at index: Int) -> Any? {
        guard let all = accessibilityElements, all.indices.contains(index) else { return nil }
        return all[index]
    }

    private var store: _AccessibilityStore {
        if let _accessibility { return _accessibility }
        let made = _AccessibilityStore()
        _accessibility = made
        return made
    }
}
