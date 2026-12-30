import CoreGraphics
import Foundation
import UIKit

// MARK: - Focus

/// Connects a text field to the focus state that watches it.
@MainActor
internal struct _FocusLink {
    let isFocused: () -> Bool
    let setFocused: (Bool) -> Void
}

public extension View {
    nonisolated func focused(_ condition: FocusState<Bool>.Binding) -> _ContextModifierView<Self> {
        nonisolated(unsafe) let condition = condition
        return _ContextModifierView(content: self) { context in
            context.focusLink = _FocusLink(
                isFocused: { condition.wrappedValue }, setFocused: { condition.wrappedValue = $0 }
            )
        }
    }

    nonisolated func focused<Value: Hashable>(
        _ binding: FocusState<Value?>.Binding, equals value: Value
    ) -> _ContextModifierView<Self> {
        focused(binding, equals: Optional(value))
    }

    nonisolated func focused<Value: Hashable>(_ binding: FocusState<Value>.Binding, equals value: Value) -> _ContextModifierView<Self> {
        nonisolated(unsafe) let (binding, value) = (binding, value)
        return _ContextModifierView(content: self) { context in
            context.focusLink = _FocusLink(
                isFocused: { binding.wrappedValue == value },
                setFocused: { focused in
                    if focused {
                        binding.wrappedValue = value
                    } else if binding.wrappedValue == value {
                        binding.reset()
                    }
                }
            )
        }
    }
}

// MARK: - Submitting

public struct SubmitLabel: Sendable {
    internal let returnKeyType: UIReturnKeyType
    public static let done = SubmitLabel(returnKeyType: .done)
    public static let go = SubmitLabel(returnKeyType: .go)
    public static let send = SubmitLabel(returnKeyType: .send)
    public static let join = SubmitLabel(returnKeyType: .join)
    public static let route = SubmitLabel(returnKeyType: .route)
    public static let search = SubmitLabel(returnKeyType: .search)
    public static let `return` = SubmitLabel(returnKeyType: .default)
    public static let next = SubmitLabel(returnKeyType: .next)
    public static let `continue` = SubmitLabel(returnKeyType: .continue)
}

public extension View {
    /// Names the keyboard's return key.
    nonisolated func submitLabel(_ submitLabel: SubmitLabel) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { $0.submitLabel = submitLabel }
    }

    nonisolated func onSubmit(of triggers: SubmitTriggers = .text, _ action: @escaping () -> Void) -> _ContextModifierView<Self> {
        nonisolated(unsafe) let action = action
        return _ContextModifierView(content: self) { $0.submitActions.append((triggers, action)) }
    }

    nonisolated func autocorrectionDisabled(_ disable: Bool = true) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { $0.environment.autocorrectionDisabled = disable }
    }

    @available(*, deprecated, renamed: "autocorrectionDisabled(_:)")
    nonisolated func disableAutocorrection(_ disable: Bool?) -> _ContextModifierView<Self> {
        autocorrectionDisabled(disable ?? false)
    }
}

private struct _AutocorrectionDisabledKey: EnvironmentKey {
    static let defaultValue = false
}

public extension EnvironmentValues {
    var autocorrectionDisabled: Bool {
        get { self[_AutocorrectionDisabledKey.self] }
        set { self[_AutocorrectionDisabledKey.self] = newValue }
    }
}

/// The view behind SwiftUI's text fields. A label shows the text until the field has the focus; then a UIKit
/// text view in the same place shows and edits it, with a caret, a selection and every key.
@MainActor
internal final class _TextEntryView: UIView, UITextViewDelegate {
    var text: Binding<String>?
    var focusLink: _FocusLink?
    var submitActions: [(triggers: SubmitTriggers, action: () -> Void)] = []
    var isEnabled = true
    /// Whether the return key starts a new line instead of submitting.
    var isMultiline = false

    /// The typed text, or the prompt while there is none.
    private(set) var label = UILabel()
    /// Only in the view tree while the field has the focus.
    let editor = UITextView(frame: .zero, textContainer: nil)

    /// How far a single line may run past the field's end before its text ends. The text layer takes no infinite width.
    private static let longestLine: CGFloat = 100_000

    override init(frame: CGRect = .zero) {
        super.init(frame: frame)
        editor.textContainer.lineFragmentPadding = 0
        editor.backgroundColor = .clear
        editor.delegate = self
        addGestureRecognizer(UITapGestureRecognizer { [weak self] tap in
            guard let self, !self.isFirstResponder, self.becomeFirstResponder(),
                  let place = self.editor.closestPosition(to: tap.location(in: self.editor)) else { return }
            self.editor.selectedTextRange = self.editor.textRange(from: place, to: place)
        })
    }

    // MARK: Focus

    override var canBecomeFirstResponder: Bool { isEnabled }
    override var isFirstResponder: Bool { editor.isFirstResponder }

    @discardableResult
    override func becomeFirstResponder() -> Bool {
        guard isEnabled else { return false }
        if isFirstResponder { return true }
        addSubview(editor)
        updateEditor()
        guard editor.becomeFirstResponder() else {
            editor.removeFromSuperview()
            return false
        }
        return true
    }

    @discardableResult
    override func resignFirstResponder() -> Bool { editor.resignFirstResponder() }

    func textViewDidBeginEditing(_ textView: UITextView) {
        updateEditor()
        if focusLink?.isFocused() == false { focusLink?.setFocused(true) }
    }

    func textViewDidEndEditing(_ textView: UITextView) {
        editor.removeFromSuperview()
        editor.text = ""
        label.isHidden = false
        if focusLink?.isFocused() == true { focusLink?.setFocused(false) }
    }

    /// Follows a focus state that the program changed.
    func syncFocus() {
        guard let wanted = focusLink?.isFocused(), wanted != isFirstResponder else { return }
        if wanted {
            // A field that cannot take the focus does not keep the state set.
            if !becomeFirstResponder() { focusLink?.setFocused(false) }
        } else {
            resignFirstResponder()
        }
    }

    // MARK: Text

    func show(_ label: UILabel) {
        self.label = label
        updateEditor()
        _reconcileSubviews(of: self, desired: editor.superview === self ? [label, editor] : [label])
    }

    /// Puts the text view where the label draws, with what the binding holds.
    private func updateEditor() {
        guard editor.superview === self else { return }
        let current = text?.wrappedValue ?? ""
        editor.isEditable = isEnabled
        editor.isScrollEnabled = isMultiline
        editor.textContainer.maximumNumberOfLines = isMultiline ? 0 : 1
        if editor.font != label.font { editor.font = label.font }
        if !current.isEmpty, editor.textColor != label.textColor { editor.textColor = label.textColor }
        if editor.text != current { editor.text = current }
        label.isHidden = !current.isEmpty
        // A label centers its text in its height.
        let above = max(0, (label.bounds.height - label.sizeThatFits(CGSize(width: label.bounds.width, height: 0)).height) / 2)
        editor.textContainerInset = UIEdgeInsets(top: above, left: 0, bottom: 0, right: isMultiline ? 0 : -Self.longestLine)
        let place = CGRect(x: label.frame.minX, y: 0, width: label.frame.width, height: bounds.height)
        if editor.frame != place { editor.frame = place }
        keepCaretInSight()
    }

    /// A single line moves sideways under the caret; the text view itself scrolls lines.
    private func keepCaretInSight() {
        guard !isMultiline, let caret = editor.selectedTextRange.map({ editor.caretRect(for: $0.end) }) else { return }
        let furthest = max(0, editor.caretRect(for: editor.endOfDocument).maxX - editor.bounds.width)
        let start = min(max(editor.contentOffset.x, caret.maxX - editor.bounds.width), caret.minX, furthest)
        editor.contentOffset = CGPoint(x: max(0, start), y: 0)
    }

    func textViewDidChange(_ textView: UITextView) {
        text?.wrappedValue = editor.text
        // The binding may refuse or change what was typed.
        updateEditor()
    }

    func textViewDidChangeSelection(_ textView: UITextView) { keepCaretInSight() }

    /// The return key gives up the focus and runs the submit actions, innermost first.
    func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        guard text == "\n", !isMultiline else { return true }
        resignFirstResponder()
        for submit in submitActions.reversed() where submit.triggers.contains(.text) { submit.action() }
        return false
    }
}

extension _OpenPeachRenderContext {
    @MainActor
    internal func configure(
        _ entry: _TextEntryView, showing label: UILabel, text: Binding<String>, isSecure: Bool = false, isMultiline: Bool = false
    ) {
        entry.text = text
        entry.focusLink = focusLink
        entry.submitActions = submitActions
        entry.isEnabled = environment.isEnabled
        entry.isMultiline = isMultiline
        let editor = entry.editor
        editor.isSecureTextEntry = isSecure
        editor.autocorrectionType = environment.autocorrectionDisabled ? .no : .default
        editor.returnKeyType = submitLabel?.returnKeyType ?? .default
        editor.keyboardType = keyboardType
        editor.autocapitalizationType = autocapitalizationType
        if editor.tintColor != tintColor { editor.tintColor = tintColor }
        entry.show(label)
        afterEachLayout(of: entry) { _, view in (view as? _TextEntryView)?.syncFocus() }
    }
}

// MARK: - Keyboard shortcuts

public struct KeyEquivalent: Equatable, Hashable, Sendable, ExpressibleByExtendedGraphemeClusterLiteral {
    public var character: Character

    public init(_ character: Character) { self.character = character }
    public init(extendedGraphemeClusterLiteral character: Character) { self.character = character }

    // The function-key characters are AppKit's and UIKit's private-use code points (NSEvent.h).
    public static let upArrow = KeyEquivalent("\u{F700}")
    public static let downArrow = KeyEquivalent("\u{F701}")
    public static let leftArrow = KeyEquivalent("\u{F702}")
    public static let rightArrow = KeyEquivalent("\u{F703}")
    public static let deleteForward = KeyEquivalent("\u{F728}")
    public static let home = KeyEquivalent("\u{F729}")
    public static let end = KeyEquivalent("\u{F72B}")
    public static let pageUp = KeyEquivalent("\u{F72C}")
    public static let pageDown = KeyEquivalent("\u{F72D}")
    public static let escape = KeyEquivalent("\u{1B}")
    public static let delete = KeyEquivalent("\u{08}")
    public static let tab = KeyEquivalent("\t")
    public static let space = KeyEquivalent(" ")
    public static let `return` = KeyEquivalent("\r")
    public static let clear = KeyEquivalent("\u{F739}")
}

public struct EventModifiers: OptionSet, Hashable, Sendable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let capsLock = EventModifiers(rawValue: 1 << 0)
    public static let shift = EventModifiers(rawValue: 1 << 1)
    public static let control = EventModifiers(rawValue: 1 << 2)
    public static let option = EventModifiers(rawValue: 1 << 3)
    public static let command = EventModifiers(rawValue: 1 << 4)
    public static let numericPad = EventModifiers(rawValue: 1 << 5)
    public static let all: EventModifiers = [.capsLock, .shift, .control, .option, .command, .numericPad]
}

public struct KeyboardShortcut: Hashable, Sendable {
    public var key: KeyEquivalent
    public var modifiers: EventModifiers
    public static let defaultAction = KeyboardShortcut(.return, modifiers: [])
    public static let cancelAction = KeyboardShortcut(.escape, modifiers: [])

    public init(_ key: KeyEquivalent, modifiers: EventModifiers = .command) {
        self.key = key
        self.modifiers = modifiers
    }
}

public extension View {
    nonisolated func keyboardShortcut(_ key: KeyEquivalent, modifiers: EventModifiers = .command) -> _ContextModifierView<Self> {
        keyboardShortcut(KeyboardShortcut(key, modifiers: modifiers))
    }

    nonisolated func keyboardShortcut(_ shortcut: KeyboardShortcut) -> _ContextModifierView<Self> {
        keyboardShortcut(Optional(shortcut))
    }

    nonisolated func keyboardShortcut(_ shortcut: KeyboardShortcut?) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { $0.keyboardShortcut = shortcut }
    }
}

extension KeyboardShortcut {
    /// The shortcut for a key that UIKit names, such as "UIKeyInputEscape", or types.
    internal init?(input: String, modifiers flags: UIKeyModifierFlags) {
        let named: [String: KeyEquivalent] = [
            UIKeyCommand.inputEscape: .escape, UIKeyCommand.inputUpArrow: .upArrow,
            UIKeyCommand.inputDownArrow: .downArrow, UIKeyCommand.inputLeftArrow: .leftArrow,
            UIKeyCommand.inputRightArrow: .rightArrow, UIKeyCommand.inputDelete: .delete,
            "\n": .return,
        ]
        guard let key = named[input] ?? (input.count == 1 ? input.first.map { KeyEquivalent($0) } : nil) else { return nil }
        var modifiers: EventModifiers = []
        for (flag, modifier) in [(UIKeyModifierFlags.alphaShift, EventModifiers.capsLock), (.shift, .shift),
                                 (.control, .control), (.alternate, .option), (.command, .command),
                                 (.numericPad, .numericPad)] where flags.contains(flag) {
            modifiers.insert(modifier)
        }
        self.init(key, modifiers: modifiers)
    }
}

/// Triggers the first enabled button below `root` that has the shortcut.
@MainActor
internal func _performKeyboardShortcut(_ shortcut: KeyboardShortcut, in root: UIView) -> Bool {
    if let button = root as? _OpenPeachInteractiveView, button.keyboardShortcut == shortcut,
       button.isUserInteractionEnabled, let action = button.onTapAction {
        action()
        return true
    }
    return root.subviews.contains { _performKeyboardShortcut(shortcut, in: $0) }
}
