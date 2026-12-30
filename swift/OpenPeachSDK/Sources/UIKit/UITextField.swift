import CoreGraphics
import CoreText
import Foundation
import OpenPeachFoundation

@MainActor
public protocol UITextFieldDelegate: AnyObject {
    func textFieldShouldBeginEditing(_ textField: UITextField) -> Bool
    func textFieldDidBeginEditing(_ textField: UITextField)
    func textFieldShouldEndEditing(_ textField: UITextField) -> Bool
    func textFieldDidEndEditing(_ textField: UITextField)
    func textField(_ textField: UITextField, shouldChangeCharactersIn range: NSRange, replacementString string: String) -> Bool
    func textFieldDidChangeSelection(_ textField: UITextField)
    func textFieldShouldReturn(_ textField: UITextField) -> Bool
}

@MainActor
public extension UITextFieldDelegate {
    func textFieldShouldBeginEditing(_ textField: UITextField) -> Bool { true }
    func textFieldDidBeginEditing(_ textField: UITextField) {}
    func textFieldShouldEndEditing(_ textField: UITextField) -> Bool { true }
    func textFieldDidEndEditing(_ textField: UITextField) {}
    func textField(_ textField: UITextField, shouldChangeCharactersIn range: NSRange, replacementString string: String) -> Bool { true }
    func textFieldDidChangeSelection(_ textField: UITextField) {}
    func textFieldShouldReturn(_ textField: UITextField) -> Bool { true }
}

/// A borderless one-line field. Its text is laid out and edited by a text view inside it.
@MainActor
open class UITextField: UIControl, UITextInput, UITextViewDelegate {
    public nonisolated static let textDidChangeNotification = Notification.Name("UITextFieldTextDidChangeNotification")

    private let editor = UITextView(frame: .zero, textContainer: nil)
    private let prompt = UILabel()
    open weak var delegate: (any UITextFieldDelegate)?

    public override init(frame: CGRect = .zero) {
        super.init(frame: frame)
        editor.isUserInteractionEnabled = false
        editor.isScrollEnabled = false
        editor.textContainerInset = .zero
        editor.textContainer.lineFragmentPadding = 0
        editor.textContainer.maximumNumberOfLines = 1
        // UITextField.h: the default is nil, which means the 17 pt system font.
        editor.font = .systemFont(ofSize: 17)
        editor.delegate = self
        prompt.font = editor.font
        prompt.textColor = .placeholderText
        addSubview(prompt)
        addSubview(editor)
        addGestureRecognizer(UITapGestureRecognizer { [weak self] tap in
            guard let self, self.isFirstResponder || self.becomeFirstResponder() else { return }
            if let place = self.closestPosition(to: tap.location(in: self)) {
                self.selectedTextRange = self.textRange(from: place, to: place)
            }
        })
    }

    open var text: String? {
        get { editor.text }
        set {
            editor.text = newValue ?? ""
            prompt.isHidden = editor.hasText
        }
    }
    open var attributedText: NSAttributedString? {
        get { editor.attributedText }
        set {
            editor.attributedText = newValue
            prompt.isHidden = editor.hasText
        }
    }
    open var placeholder: String? {
        get { prompt.text }
        set { prompt.text = newValue }
    }
    open var attributedPlaceholder: NSAttributedString? {
        get { prompt.attributedText }
        set { prompt.attributedText = newValue }
    }
    open var font: UIFont? {
        get { editor.font }
        set {
            editor.font = newValue ?? .systemFont(ofSize: 17)
            prompt.font = editor.font
        }
    }
    open var textColor: UIColor? {
        get { editor.textColor }
        set { editor.textColor = newValue }
    }
    open var textAlignment: NSTextAlignment {
        get { editor.textAlignment }
        set { (editor.textAlignment, prompt.textAlignment) = (newValue, newValue) }
    }

    open override var intrinsicContentSize: CGSize {
        let (typed, asked) = (editor.sizeThatFits(.zero), prompt.intrinsicContentSize)
        return CGSize(width: max(typed.width, asked.width), height: max(typed.height, asked.height))
    }
    open override func sizeThatFits(_ size: CGSize) -> CGSize { intrinsicContentSize }

    open override func layoutSubviews() {
        super.layoutSubviews()
        let height = min(bounds.height, editor.sizeThatFits(.zero).height)
        let line = CGRect(x: 0, y: (bounds.height - height) / 2, width: bounds.width, height: height)
        (editor.frame, prompt.frame) = (line, line)
    }

    // MARK: - First responder

    open override var canBecomeFirstResponder: Bool { isEnabled }

    @discardableResult
    open override func becomeFirstResponder() -> Bool {
        if isFirstResponder { return true }
        guard delegate?.textFieldShouldBeginEditing(self) ?? true, super.becomeFirstResponder() else { return false }
        editor.isEditing = true
        delegate?.textFieldDidBeginEditing(self)
        sendActions(for: .editingDidBegin)
        return true
    }

    @discardableResult
    open override func resignFirstResponder() -> Bool {
        guard isFirstResponder else { return true }
        guard delegate?.textFieldShouldEndEditing(self) ?? true, super.resignFirstResponder() else { return false }
        editor.isEditing = false
        delegate?.textFieldDidEndEditing(self)
        sendActions(for: .editingDidEnd)
        return true
    }

    // MARK: - Editing

    public func textViewDidChange(_ textView: UITextView) {
        prompt.isHidden = editor.hasText
        sendActions(for: .editingChanged)
        NotificationCenter.default.post(name: Self.textDidChangeNotification, object: self)
    }
    public func textViewDidChangeSelection(_ textView: UITextView) { delegate?.textFieldDidChangeSelection(self) }
    public func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        delegate?.textField(self, shouldChangeCharactersIn: range, replacementString: text) ?? true
    }

    func type(_ string: String) {
        guard isEnabled else { return }
        if string == "\n" {
            if delegate?.textFieldShouldReturn(self) ?? true { sendActions(for: .editingDidEndOnExit) }
        } else {
            editor.type(string)
        }
    }
    func typeBackspace() { if isEnabled { editor.typeBackspace() } }
    func press(_ key: _TextKey) { if isEnabled { editor.press(key) } }

    open var hasText: Bool { editor.hasText }
    open func insertText(_ text: String) { editor.insertText(text) }
    open func deleteBackward() { editor.deleteBackward() }
    open func text(in range: UITextRange) -> String? { editor.text(in: range) }
    open func replace(_ range: UITextRange, withText text: String) { editor.replace(range, withText: text) }
    open var selectedTextRange: UITextRange? {
        get { editor.selectedTextRange }
        set { editor.selectedTextRange = newValue }
    }
    open var markedTextRange: UITextRange? { editor.markedTextRange }
    open var markedTextStyle: [NSAttributedString.Key: Any]? {
        get { editor.markedTextStyle }
        set { editor.markedTextStyle = newValue }
    }
    open func setMarkedText(_ markedText: String?, selectedRange: NSRange) {
        editor.setMarkedText(markedText, selectedRange: selectedRange)
    }
    open func unmarkText() { editor.unmarkText() }
    open var inputDelegate: (any UITextInputDelegate)? {
        get { editor.inputDelegate }
        set { editor.inputDelegate = newValue }
    }
    open var beginningOfDocument: UITextPosition { editor.beginningOfDocument }
    open var endOfDocument: UITextPosition { editor.endOfDocument }
    open func textRange(from fromPosition: UITextPosition, to toPosition: UITextPosition) -> UITextRange? {
        editor.textRange(from: fromPosition, to: toPosition)
    }
    open func position(from position: UITextPosition, offset: Int) -> UITextPosition? { editor.position(from: position, offset: offset) }
    open func position(from position: UITextPosition, in direction: UITextLayoutDirection, offset: Int) -> UITextPosition? {
        editor.position(from: position, in: direction, offset: offset)
    }
    open func compare(_ position: UITextPosition, to other: UITextPosition) -> ComparisonResult { editor.compare(position, to: other) }
    open func offset(from: UITextPosition, to toPosition: UITextPosition) -> Int { editor.offset(from: from, to: toPosition) }
    open func firstRect(for range: UITextRange) -> CGRect { editor.convert(editor.firstRect(for: range), to: self) }
    open func caretRect(for position: UITextPosition) -> CGRect { editor.convert(editor.caretRect(for: position), to: self) }
    open func selectionRects(for range: UITextRange) -> [UITextSelectionRect] {
        editor.selectionRects(for: range).map {
            _TextSelectionRect(editor.convert($0.rect, to: self), containsStart: $0.containsStart, containsEnd: $0.containsEnd)
        }
    }
    open func closestPosition(to point: CGPoint) -> UITextPosition? { editor.closestPosition(to: convert(point, to: editor)) }
    open func closestPosition(to point: CGPoint, within range: UITextRange) -> UITextPosition? {
        editor.closestPosition(to: convert(point, to: editor), within: range)
    }
    open func characterRange(at point: CGPoint) -> UITextRange? { editor.characterRange(at: convert(point, to: editor)) }

    open override func canPerformAction(_ action: OpenPeachSelector, withSender sender: Any?) -> Bool {
        editor.canPerformAction(action, withSender: sender) || super.canPerformAction(action, withSender: sender)
    }
    open override func copy(_ sender: Any?) { editor.copy(sender) }
    open override func cut(_ sender: Any?) { editor.cut(sender) }
    open override func paste(_ sender: Any?) { editor.paste(sender) }
    open override func select(_ sender: Any?) { editor.select(sender) }
    open override func selectAll(_ sender: Any?) { editor.selectAll(sender) }

    // MARK: - Traits

    open var autocapitalizationType = UITextAutocapitalizationType.sentences
    open var autocorrectionType = UITextAutocorrectionType.default
    open var spellCheckingType = UITextSpellCheckingType.default
    open var keyboardType = UIKeyboardType.default
    open var returnKeyType = UIReturnKeyType.default
    open var textContentType: UITextContentType!
    open var isSecureTextEntry: Bool {
        get { editor.isSecureTextEntry }
        set { editor.isSecureTextEntry = newValue }
    }
}
