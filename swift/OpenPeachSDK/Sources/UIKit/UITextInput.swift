import CoreGraphics
import CoreText
import Foundation
import OpenPeachFoundation

// MARK: - Traits (UITextInputTraits.h)

public enum UITextAutocapitalizationType: Int, Sendable {
    case none = 0
    case words
    case sentences
    case allCharacters
}

public enum UITextAutocorrectionType: Int, Sendable {
    case `default` = 0
    case no
    case yes
}

public enum UITextSpellCheckingType: Int, Sendable {
    case `default` = 0
    case no
    case yes
}

public enum UITextSmartQuotesType: Int, Sendable {
    case `default` = 0
    case no
    case yes
}

public enum UITextSmartDashesType: Int, Sendable {
    case `default` = 0
    case no
    case yes
}

public enum UITextSmartInsertDeleteType: Int, Sendable {
    case `default` = 0
    case no
    case yes
}

public enum UITextInlinePredictionType: Int, Sendable {
    case `default` = 0
    case no
    case yes
}

public enum UITextMathExpressionCompletionType: Int, Sendable {
    case `default` = 0
    case no
    case yes
}

public enum UITextGrammarCheckingType: Int, Sendable {
    case `default` = 0
    case no
    case yes
}

public enum UIKeyboardType: Int, Sendable {
    case `default` = 0
    case asciiCapable
    case numbersAndPunctuation
    case URL
    case numberPad
    case phonePad
    case namePhonePad
    case emailAddress
    case decimalPad
    case twitter
    case webSearch
    case asciiCapableNumberPad
}

public enum UIKeyboardAppearance: Int, Sendable {
    case `default` = 0
    case dark
    case light
}

public enum UIReturnKeyType: Int, Sendable {
    case `default` = 0
    case go
    case google
    case join
    case next
    case route
    case search
    case send
    case yahoo
    case done
    case emergencyCall
    case `continue`
}

public struct UITextContentType: RawRepresentable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let username = UITextContentType(rawValue: "username")
    public static let password = UITextContentType(rawValue: "password")
    public static let newPassword = UITextContentType(rawValue: "new-password")
    public static let oneTimeCode = UITextContentType(rawValue: "one-time-code")
    public static let emailAddress = UITextContentType(rawValue: "email")
    public static let URL = UITextContentType(rawValue: "url")
    public static let name = UITextContentType(rawValue: "name")
    public static let telephoneNumber = UITextContentType(rawValue: "tel")
}

@MainActor
public protocol UITextInputTraits: AnyObject {
    var autocapitalizationType: UITextAutocapitalizationType { get set }
    var autocorrectionType: UITextAutocorrectionType { get set }
    var spellCheckingType: UITextSpellCheckingType { get set }
    var keyboardType: UIKeyboardType { get set }
    var returnKeyType: UIReturnKeyType { get set }
    var isSecureTextEntry: Bool { get set }
}

/// UIKit's requirements are optional, with these defaults.
@MainActor
public extension UITextInputTraits {
    var autocapitalizationType: UITextAutocapitalizationType { get { .sentences } set {} }
    var autocorrectionType: UITextAutocorrectionType { get { .default } set {} }
    var spellCheckingType: UITextSpellCheckingType { get { .default } set {} }
    var keyboardType: UIKeyboardType { get { .default } set {} }
    var returnKeyType: UIReturnKeyType { get { .default } set {} }
    var isSecureTextEntry: Bool { get { false } set {} }
}

// MARK: - Input

@MainActor
public protocol UIKeyInput: UITextInputTraits {
    var hasText: Bool { get }
    func insertText(_ text: String)
    func deleteBackward()
}

@MainActor
open class UITextPosition: NSObject {}

@MainActor
open class UITextRange: NSObject {
    open var isEmpty: Bool { true }
    open var start: UITextPosition { UITextPosition() }
    open var end: UITextPosition { UITextPosition() }
}

/// A UTF-16 offset, as UITextView's own positions are.
@MainActor
final class _TextOffset: UITextPosition {
    let offset: Int
    init(_ offset: Int) { self.offset = offset }
    nonisolated override func isEqual(_ object: Any?) -> Bool { (object as? _TextOffset)?.offset == offset }
    nonisolated override var hash: Int { offset }
}

@MainActor
final class _TextOffsets: UITextRange {
    let range: NSRange
    init(_ range: NSRange) { self.range = range }
    override var isEmpty: Bool { range.length == 0 }
    override var start: UITextPosition { _TextOffset(range.location) }
    override var end: UITextPosition { _TextOffset(range.upperBound) }
    nonisolated override func isEqual(_ object: Any?) -> Bool { (object as? _TextOffsets)?.range == range }
    nonisolated override var hash: Int { range.location }
}

@MainActor
open class UITextSelectionRect: NSObject {
    open var rect: CGRect { .zero }
    open var writingDirection: NSWritingDirection { .natural }
    open var containsStart: Bool { false }
    open var containsEnd: Bool { false }
    open var isVertical: Bool { false }
}

final class _TextSelectionRect: UITextSelectionRect {
    private let (its, first, last): (CGRect, Bool, Bool)
    init(_ rect: CGRect, containsStart: Bool, containsEnd: Bool) { (its, first, last) = (rect, containsStart, containsEnd) }
    override var rect: CGRect { its }
    override var containsStart: Bool { first }
    override var containsEnd: Bool { last }
}

public enum NSWritingDirection: Int, Sendable {
    case natural = -1
    case leftToRight = 0
    case rightToLeft = 1
}

public enum UITextStorageDirection: Int, Sendable { case forward = 0, backward }
public enum UITextLayoutDirection: Int, Sendable { case right = 2, left, up, down }

@MainActor
public protocol UITextInputDelegate: AnyObject {
    func selectionWillChange(_ textInput: (any UITextInput)?)
    func selectionDidChange(_ textInput: (any UITextInput)?)
    func textWillChange(_ textInput: (any UITextInput)?)
    func textDidChange(_ textInput: (any UITextInput)?)
}

@MainActor
public protocol UITextInput: UIKeyInput {
    func text(in range: UITextRange) -> String?
    func replace(_ range: UITextRange, withText text: String)
    var selectedTextRange: UITextRange? { get set }
    var markedTextRange: UITextRange? { get }
    var markedTextStyle: [NSAttributedString.Key: Any]? { get set }
    func setMarkedText(_ markedText: String?, selectedRange: NSRange)
    func unmarkText()
    var beginningOfDocument: UITextPosition { get }
    var endOfDocument: UITextPosition { get }
    func textRange(from fromPosition: UITextPosition, to toPosition: UITextPosition) -> UITextRange?
    func position(from position: UITextPosition, offset: Int) -> UITextPosition?
    func position(from position: UITextPosition, in direction: UITextLayoutDirection, offset: Int) -> UITextPosition?
    func compare(_ position: UITextPosition, to other: UITextPosition) -> ComparisonResult
    func offset(from: UITextPosition, to toPosition: UITextPosition) -> Int
    var inputDelegate: (any UITextInputDelegate)? { get set }
    func firstRect(for range: UITextRange) -> CGRect
    func caretRect(for position: UITextPosition) -> CGRect
    func selectionRects(for range: UITextRange) -> [UITextSelectionRect]
    func closestPosition(to point: CGPoint) -> UITextPosition?
    func closestPosition(to point: CGPoint, within range: UITextRange) -> UITextPosition?
    func characterRange(at point: CGPoint) -> UITextRange?
}

// MARK: - Storage

/// Text that tells whoever shows it about each edit.
open class NSTextStorage: NSMutableAttributedString, @unchecked Sendable {
    public struct EditActions: OptionSet, Sendable {
        public let rawValue: UInt
        public init(rawValue: UInt) { self.rawValue = rawValue }
        public static let editedAttributes = EditActions(rawValue: 1 << 0)
        public static let editedCharacters = EditActions(rawValue: 1 << 1)
    }

    private var depth = 0
    private var pending: EditActions = []
    var edited: ((EditActions) -> Void)?

    public required init?(coder: NSCoder) { nil }

    open override func beginEditing() { depth += 1 }
    open override func endEditing() {
        depth -= 1
        guard depth == 0, !pending.isEmpty else { return }
        let done = pending
        pending = []
        edited?(done)
    }

    private func edit(_ actions: EditActions, _ change: () -> Void) {
        beginEditing()
        change()
        pending.formUnion(actions)
        endEditing()
    }

    #if canImport(ObjectiveC)
    // The Mac's class is abstract: a subclass keeps the text and gives these primitives, which the rest calls.
    private let backing = NSMutableAttributedString(string: "")

    public override init() { super.init() }
    public override convenience init(string: String) {
        self.init()
        backing.setAttributedString(NSAttributedString(string: string))
    }
    public override convenience init(string: String, attributes: [NSAttributedString.Key: Any]? = nil) {
        self.init()
        backing.setAttributedString(NSAttributedString(string: string, attributes: attributes))
    }
    public override convenience init(attributedString: NSAttributedString) {
        self.init()
        backing.setAttributedString(attributedString)
    }

    open override var string: String { backing.string }
    open override func attributes(at location: Int, effectiveRange range: NSRangePointer?) -> [NSAttributedString.Key: Any] {
        backing.attributes(at: location, effectiveRange: range)
    }
    open override func replaceCharacters(in range: NSRange, with str: String) {
        edit([.editedCharacters, .editedAttributes]) { backing.replaceCharacters(in: range, with: str) }
    }
    open override func setAttributes(_ attrs: [NSAttributedString.Key: Any]?, range: NSRange) {
        edit(.editedAttributes) { backing.setAttributes(attrs, range: range) }
    }
    #else
    // Elsewhere the superclass keeps the text, and its functions read that storage directly, also when
    // they are given another object. A subclass with a text of its own traps in them.
    public init() { super.init(string: "") }
    public override init(string: String) { super.init(string: string) }
    public override init(string: String, attributes: [NSAttributedString.Key: Any]? = nil) {
        super.init(string: string, attributes: attributes)
    }
    public override init(attributedString: NSAttributedString) { super.init(attributedString: attributedString) }

    open override func replaceCharacters(in range: NSRange, with str: String) {
        edit([.editedCharacters, .editedAttributes]) { super.replaceCharacters(in: range, with: str) }
    }
    open override func replaceCharacters(in range: NSRange, with attrString: NSAttributedString) {
        edit([.editedCharacters, .editedAttributes]) { super.replaceCharacters(in: range, with: attrString) }
    }
    open override func setAttributedString(_ attrString: NSAttributedString) {
        edit([.editedCharacters, .editedAttributes]) { super.setAttributedString(attrString) }
    }
    open override func append(_ attrString: NSAttributedString) {
        edit([.editedCharacters, .editedAttributes]) { super.append(attrString) }
    }
    open override func insert(_ attrString: NSAttributedString, at loc: Int) {
        edit([.editedCharacters, .editedAttributes]) { super.insert(attrString, at: loc) }
    }
    open override func deleteCharacters(in range: NSRange) {
        edit([.editedCharacters, .editedAttributes]) { super.deleteCharacters(in: range) }
    }
    open override func setAttributes(_ attrs: [NSAttributedString.Key: Any]?, range: NSRange) {
        edit(.editedAttributes) { super.setAttributes(attrs, range: range) }
    }
    open override func addAttribute(_ name: NSAttributedString.Key, value: Any, range: NSRange) {
        edit(.editedAttributes) { super.addAttribute(name, value: value, range: range) }
    }
    open override func addAttributes(_ attrs: [NSAttributedString.Key: Any] = [:], range: NSRange) {
        edit(.editedAttributes) { super.addAttributes(attrs, range: range) }
    }
    open override func removeAttribute(_ name: NSAttributedString.Key, range: NSRange) {
        edit(.editedAttributes) { super.removeAttribute(name, range: range) }
    }
    #endif
}

@MainActor
open class NSTextContainer: NSObject {
    public nonisolated static let defaultLineFragmentPadding: CGFloat = 5
    open var size: CGSize { didSet { if size != oldValue { changed?() } } }
    /// Printed from Apple's UIKit: 5.
    open var lineFragmentPadding = NSTextContainer.defaultLineFragmentPadding { didSet { if lineFragmentPadding != oldValue { changed?() } } }
    open var maximumNumberOfLines = 0 { didSet { if maximumNumberOfLines != oldValue { changed?() } } }
    open var lineBreakMode = NSLineBreakMode.byWordWrapping { didSet { if lineBreakMode != oldValue { changed?() } } }
    open var widthTracksTextView = true
    open var heightTracksTextView = false
    var changed: (() -> Void)?

    public init(size: CGSize = .zero) {
        self.size = size
        super.init()
    }
}
