import CoreGraphics
import CoreText
import Foundation
import OpenPeachFoundation
import QuartzCore

@MainActor
public protocol UITextViewDelegate: UIScrollViewDelegate {
    func textViewShouldBeginEditing(_ textView: UITextView) -> Bool
    func textViewShouldEndEditing(_ textView: UITextView) -> Bool
    func textViewDidBeginEditing(_ textView: UITextView)
    func textViewDidEndEditing(_ textView: UITextView)
    func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool
    func textViewDidChange(_ textView: UITextView)
    func textViewDidChangeSelection(_ textView: UITextView)
}

@MainActor
public extension UITextViewDelegate {
    func textViewShouldBeginEditing(_ textView: UITextView) -> Bool { true }
    func textViewShouldEndEditing(_ textView: UITextView) -> Bool { true }
    func textViewDidBeginEditing(_ textView: UITextView) {}
    func textViewDidEndEditing(_ textView: UITextView) {}
    func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool { true }
    func textViewDidChange(_ textView: UITextView) {}
    func textViewDidChangeSelection(_ textView: UITextView) {}
}

/// Clean-room UITextView over `_TextLayout`. Insets, line places, caret rectangles and the order
/// of delegate calls were measured on UIKit in the iOS 27.2 simulator runtime (24B8117); the tests
/// carry the numbers. The caret is drawn without blinking.
@MainActor
open class UITextView: UIScrollView, UITextInput {
    public nonisolated static let textDidChangeNotification = Notification.Name("UITextViewTextDidChangeNotification")
    public nonisolated static let textDidBeginEditingNotification = Notification.Name("UITextViewTextDidBeginEditingNotification")
    public nonisolated static let textDidEndEditingNotification = Notification.Name("UITextViewTextDidEndEditingNotification")

    /// Taken off a line's top and added around its height, which is a whole number of pixels.
    private enum Caret {
        static let width: CGFloat = 2
        static let above: CGFloat = 1
        static let extraHeight: CGFloat = 5.0 / 3
    }

    public let textStorage = NSTextStorage()
    public let textContainer: NSTextContainer
    open var textContainerInset = UIEdgeInsets(top: 8, left: 0, bottom: 8, right: 0) {
        didSet { if textContainerInset != oldValue { textChanged() } }
    }

    private let lines = _TextLinesView(frame: .zero)
    private let highlight = CAShapeLayer()
    private let caret = CALayer()
    private var laidOut: _TextLayout?
    private var selection = NSRange(location: 0, length: 0)
    private var marked: NSRange?
    private var trail = Trail()

    /// What the keys that move the caret remember of the way it came, until something else moves it.
    private struct Trail {
        /// The end of the selection that stays.
        var anchor: Int?
        /// Where lines are entered from above and below.
        var column: CGFloat?
        /// -1 or 1 after going up from the first line or down from the last, which the way back undoes.
        var beyond = 0
        /// Whether the caret shows behind a wrapped line, not before the next one: both are one offset.
        var isAtLineEnd = false
    }
    private var ownFont: UIFont?
    private var ownColor: UIColor?
    /// Set by a text field, which is the first responder in this view's place.
    var isEditing = false { didSet { placeCaret() } }

    // MARK: - Making

    public init(frame: CGRect, textContainer: NSTextContainer?) {
        self.textContainer = textContainer ?? NSTextContainer()
        super.init(frame: frame)
        lines.isUserInteractionEnabled = false
        lines.isOpaque = false
        super.addSubview(lines)
        lines.layer.addSublayer(highlight)
        lines.layer.addSublayer(caret)
        highlight.zPosition = -1
        caret.zPosition = 1
        caret.cornerRadius = Caret.width / 2
        caret.isHidden = true
        textStorage.edited = { [weak self] _ in MainActor.assumeIsolated { self?.textChanged() } }
        self.textContainer.changed = { [weak self] in self?.textChanged() }
        addGestureRecognizer(UITapGestureRecognizer { [weak self] tap in self?.tapped(at: tap.location(in: self)) })
    }

    public override convenience init(frame: CGRect) { self.init(frame: frame, textContainer: nil) }

    // MARK: - Text

    private var typingFont: UIFont { typingAttributes[.font] as? UIFont ?? ownFont ?? Self.defaultFont }
    /// What text without a font is set in (NSAttributedString.Key.font).
    private static let defaultFont = UIFont(name: "Helvetica", size: 12) ?? .systemFont(ofSize: 12)

    private var plainAttributes: [NSAttributedString.Key: Any] {
        let style = NSMutableParagraphStyle()
        style.alignment = textAlignment
        return [.font: ownFont ?? Self.defaultFont, .foregroundColor: ownColor ?? .label, .paragraphStyle: style]
    }

    open var text: String! {
        get { textStorage.string }
        set {
            let attributes = plainAttributes
            typingAttributes = attributes
            marked = nil
            textStorage.setAttributedString(NSAttributedString(string: newValue ?? "", attributes: attributes))
            select(NSRange(location: textStorage.length, length: 0))
        }
    }

    open var attributedText: NSAttributedString! {
        get { textStorage.attributedSubstring(from: NSRange(location: 0, length: textStorage.length)) }
        set {
            let next = newValue ?? NSAttributedString(string: "")
            marked = nil
            textStorage.setAttributedString(next)
            if next.length > 0 {
                typingAttributes = next.attributes(at: next.length - 1, effectiveRange: nil)
                ownFont = typingAttributes[.font] as? UIFont ?? ownFont
                ownColor = typingAttributes[.foregroundColor] as? UIColor ?? ownColor
            }
            select(NSRange(location: next.length, length: 0))
        }
    }

    open var font: UIFont? {
        get { ownFont }
        set {
            ownFont = newValue
            setAttribute(.font, newValue ?? Self.defaultFont)
        }
    }

    open var textColor: UIColor? {
        get { ownColor ?? .label }
        set {
            ownColor = newValue
            setAttribute(.foregroundColor, newValue ?? .label)
        }
    }

    open var textAlignment: NSTextAlignment = .natural {
        didSet { if textAlignment != oldValue { setAttribute(.paragraphStyle, plainAttributes[.paragraphStyle] as Any) } }
    }

    private func setAttribute(_ name: NSAttributedString.Key, _ value: Any) {
        typingAttributes[name] = value
        textStorage.addAttribute(name, value: value, range: NSRange(location: 0, length: textStorage.length))
        if textStorage.length == 0 { textChanged() }
    }

    open var typingAttributes: [NSAttributedString.Key: Any] = [:]
    open var isEditable = true
    open var isSelectable = true
    open var clearsOnInsertion = false

    // MARK: - Layout

    /// Everything that depends on the text or its place is worked out again on the next layout pass.
    private func textChanged() {
        laidOut = nil
        invalidateIntrinsicContentSize()
        setNeedsLayout()
    }

    private var padding: CGFloat { textContainer.lineFragmentPadding }
    private var textOrigin: CGPoint { CGPoint(x: textContainerInset.left + padding, y: textContainerInset.top) }

    private func layout(in width: CGFloat) -> _TextLayout {
        let around = textContainerInset.left + textContainerInset.right + 2 * padding
        return _TextLayout(
            isSecureTextEntry ? bullets : textStorage, width: width > 0 ? max(1, width - around) : 0, emptyFont: typingFont,
            emptyStyle: typingAttributes[.paragraphStyle] as? NSParagraphStyle, maximumLines: textContainer.maximumNumberOfLines)
    }

    /// One bullet per UTF-16 unit, so that places in the text stay the same.
    private var bullets: NSAttributedString {
        let hidden = NSMutableAttributedString(attributedString: textStorage)
        for index in 0..<hidden.length { hidden.replaceCharacters(in: NSRange(location: index, length: 1), with: "\u{2022}") }
        return hidden
    }

    private var layoutNow: _TextLayout {
        if let laidOut { return laidOut }
        let made = layout(in: bounds.width)
        laidOut = made
        return made
    }

    private func pixels(_ value: CGFloat, _ rule: FloatingPointRoundingRule = .toNearestOrAwayFromZero) -> CGFloat {
        let scale = max(1, UIScreen.main.scale)
        // Sums of line heights carry noise that must not add a pixel.
        return ((value * scale * 1024).rounded() / 1024).rounded(rule) / scale
    }

    private func needed(_ layout: _TextLayout) -> CGSize {
        CGSize(
            width: pixels(layout.size.width + textContainerInset.left + textContainerInset.right + 2 * padding, .up),
            height: pixels(layout.size.height + textContainerInset.top + textContainerInset.bottom, .up))
    }

    open override func sizeThatFits(_ size: CGSize) -> CGSize { needed(layout(in: size.width)) }

    open override var intrinsicContentSize: CGSize {
        isScrollEnabled ? super.intrinsicContentSize : needed(layoutNow)
    }

    open override var isScrollEnabled: Bool { didSet { if isScrollEnabled != oldValue { textChanged() } } }

    open override var frame: CGRect { didSet { if frame.width != oldValue.width { textChanged() } } }
    open override var bounds: CGRect { didSet { if bounds.width != oldValue.width { textChanged() } } }

    open override func layoutSubviews() {
        super.layoutSubviews()
        let layout = layoutNow
        let size = isScrollEnabled ? CGSize(width: bounds.width, height: needed(layout).height.rounded(.up)) : bounds.size
        if contentSize != size { contentSize = size }
        lines.frame = CGRect(origin: textOrigin, size: layout.size)
        lines.show(layout)
        placeCaret()
    }

    open override func tintColorDidChange() {
        super.tintColorDidChange()
        placeCaret()
    }

    open override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        setNeedsLayout()
    }

    private func placeCaret() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let tint = (tintColor ?? .systemBlue).resolvedColor(with: traitCollection)
        let shows = isFirstResponder || isEditing
        caret.isHidden = !(shows && isEditable && selection.length == 0)
        if !caret.isHidden {
            caret.backgroundColor = tint.cgColor
            caret.frame = caretRect(at: selection.location, isAtLineEnd: trail.isAtLineEnd).offsetBy(dx: -textOrigin.x, dy: -textOrigin.y)
        }
        highlight.isHidden = !(shows && selection.length > 0)
        if !highlight.isHidden {
            let path = CGMutablePath()
            path.addRects(layoutNow.rects(for: selection))
            highlight.path = path
            // The share of the tint UIKit's selection shows.
            highlight.fillColor = tint.withAlphaComponent(0.2).cgColor
        }
        CATransaction.commit()
    }

    open func scrollRangeToVisible(_ range: NSRange) {
        guard isScrollEnabled, bounds.height > 0 else { return }
        layoutIfNeeded()
        let layout = layoutNow
        let (first, last) = (layout.line(at: range.location), layout.line(at: range.upperBound))
        let around = adjustedContentInset
        let (top, bottom) = (first.origin.y + textOrigin.y, last.origin.y + last.height + textOrigin.y)
        var y = contentOffset.y
        if bottom + textContainerInset.bottom > y + bounds.height - around.bottom {
            y = bottom + textContainerInset.bottom - bounds.height + around.bottom
        }
        if top - textContainerInset.top < y + around.top { y = top - textContainerInset.top - around.top }
        y = min(max(y, minimumContentOffset.y), maximumContentOffset.y)
        if y != contentOffset.y { setContentOffset(CGPoint(x: contentOffset.x, y: y), animated: false) }
    }

    // MARK: - Selection

    private var editor: (any UITextViewDelegate)? { delegate as? any UITextViewDelegate }

    private func clamped(_ range: NSRange) -> NSRange {
        let start = min(max(0, range.location), textStorage.length)
        return NSRange(location: start, length: min(max(0, range.length), textStorage.length - start))
    }

    private func select(_ range: NSRange, _ trail: Trail = Trail()) {
        let next = clamped(range)
        self.trail = trail
        guard next != selection else { return }
        inputDelegate?.selectionWillChange(self)
        selection = next
        placeCaret()
        inputDelegate?.selectionDidChange(self)
        editor?.textViewDidChangeSelection(self)
    }

    open var selectedRange: NSRange {
        get { selection }
        set { select(newValue) }
    }

    open var selectedTextRange: UITextRange? {
        get { _TextOffsets(selection) }
        set { if let range = newValue as? _TextOffsets { select(range.range) } }
    }

    private func tapped(at point: CGPoint) {
        guard isSelectable || isEditable else { return }
        if !isFirstResponder, !becomeFirstResponder() { return }
        if let place = closestPosition(to: point) as? _TextOffset { select(NSRange(location: place.offset, length: 0)) }
    }

    // MARK: - First responder

    open override var canBecomeFirstResponder: Bool { isEditable || isSelectable }
    override var showsKeyboard: Bool { isEditable }

    @discardableResult
    open override func becomeFirstResponder() -> Bool {
        if isFirstResponder { return true }
        guard canBecomeFirstResponder, !isEditable || editor?.textViewShouldBeginEditing(self) ?? true,
            super.becomeFirstResponder()
        else { return false }
        placeCaret()
        if isEditable {
            editor?.textViewDidBeginEditing(self)
            NotificationCenter.default.post(name: Self.textDidBeginEditingNotification, object: self)
        }
        return true
    }

    @discardableResult
    open override func resignFirstResponder() -> Bool {
        guard isFirstResponder else { return true }
        guard !isEditable || editor?.textViewShouldEndEditing(self) ?? true, super.resignFirstResponder() else { return false }
        placeCaret()
        if isEditable {
            editor?.textViewDidEndEditing(self)
            NotificationCenter.default.post(name: Self.textDidEndEditingNotification, object: self)
        }
        return true
    }

    // MARK: - Editing

    /// Puts `string` in place of `range` and the cursor behind it.
    private func put(_ string: String, in range: NSRange) {
        let range = clamped(range)
        inputDelegate?.textWillChange(self)
        let attributes = typingAttributes.isEmpty ? plainAttributes : typingAttributes
        textStorage.replaceCharacters(in: range, with: NSAttributedString(string: string, attributes: attributes))
        select(NSRange(location: range.location + (string as NSString).length, length: 0))
        inputDelegate?.textDidChange(self)
        editor?.textViewDidChange(self)
        NotificationCenter.default.post(name: Self.textDidChangeNotification, object: self)
        if isFirstResponder { scrollRangeToVisible(selection) }
    }

    /// The delegate is asked about what a person types or pastes, not about calls from the program.
    func type(_ string: String) {
        let range = marked ?? selection
        guard isEditable, editor?.textView(self, shouldChangeTextIn: range, replacementText: string) ?? true else { return }
        insertText(string)
    }

    func typeBackspace() {
        guard isEditable else { return }
        let range = backspaceRange
        if let range, !(editor?.textView(self, shouldChangeTextIn: range, replacementText: "") ?? true) { return }
        deleteBackward()
    }

    private var backspaceRange: NSRange? {
        if let marked { return marked }
        if selection.length > 0 { return selection }
        guard selection.location > 0 else { return nil }
        return (textStorage.string as NSString).rangeOfComposedCharacterSequence(at: selection.location - 1)
    }

    func press(_ key: _TextKey) {
        guard isEditable else { return }
        if key == .delete(.character, forward: false) { return typeBackspace() }
        unmarkText()
        switch key {
        case .move(let unit, let forward, let extending):
            let (anchor, start) = ends(forward: forward, extending: extending)
            if unit == .character, !extending, selection.length > 0 { return move(to: start, Trail()) }
            var next = Trail(anchor: extending ? anchor : nil)
            let place = stop(unit, from: start, forward: forward)
            next.isAtLineEnd = unit == .line && forward && layoutNow.wraps(at: place)
            move(to: place, next)
        case .moveLine(let down, let extending): moveLine(down: down, extending: extending)
        case .delete(let unit, let forward):
            var range = selection
            if range.length == 0 {
                let place = stop(unit, from: range.location, forward: forward)
                range = NSRange(location: min(place, range.location), length: abs(place - range.location))
                // As measured, a line does not start with the space that stood behind what was deleted.
                let string = textStorage.string as NSString
                if unit == .line, range.length > 0, range.upperBound < string.length, string.character(at: range.upperBound) == 0x20 {
                    range.length += 1
                }
            }
            guard range.length > 0, editor?.textView(self, shouldChangeTextIn: range, replacementText: "") ?? true else { return }
            put("", in: range)
        }
    }

    /// The end of the selection that stays and the one that moves.
    private func ends(forward: Bool, extending: Bool) -> (anchor: Int, start: Int) {
        if extending, let anchor = trail.anchor {
            return (anchor, anchor == selection.location ? selection.upperBound : selection.location)
        }
        return forward ? (selection.location, selection.upperBound) : (selection.upperBound, selection.location)
    }

    private func stop(_ unit: _TextKey.Unit, from start: Int, forward: Bool) -> Int {
        let stops = _TextStops(string: textStorage.string as NSString)
        switch unit {
        case .character: return stops.character(from: start, forward: forward)
        case .word: return stops.word(from: start, forward: forward)
        case .line:
            let layout = layoutNow
            let line = layout.lines[layout.index(at: start, isAtLineEnd: trail.isAtLineEnd)].range
            return forward ? line.upperBound : line.location
        case .paragraph: return stops.paragraph(from: start, forward: forward)
        case .document: return forward ? textStorage.length : 0
        }
    }

    private func moveLine(down: Bool, extending: Bool) {
        let layout = layoutNow
        let (anchor, start) = ends(forward: down, extending: extending)
        let line = layout.index(at: start, isAtLineEnd: trail.isAtLineEnd)
        let column = trail.column ?? layout.x(of: start, isAtLineEnd: trail.isAtLineEnd)
        let direction = down ? 1 : -1
        // Back from beyond the first or last line is that line itself.
        let target = trail.beyond == -direction ? line : line + direction
        var next = Trail(anchor: extending ? anchor : nil, column: column)
        if layout.lines.indices.contains(target) {
            let its = layout.lines[target]
            move(to: layout.offset(at: CGPoint(x: column, y: its.origin.y + its.height / 2)), next)
        } else {
            let place = down ? textStorage.length : 0
            next.beyond = place == start ? trail.beyond : direction
            move(to: place, next)
        }
    }

    private func move(to place: Int, _ next: Trail) {
        let anchor = next.anchor ?? place
        select(NSRange(location: min(anchor, place), length: abs(place - anchor)), next)
        // The same selection may show at the other end of a line break.
        placeCaret()
        if isFirstResponder { scrollRectToVisible(caretRect(at: place, isAtLineEnd: next.isAtLineEnd), animated: false) }
    }

    open var hasText: Bool { textStorage.length > 0 }

    open func insertText(_ text: String) {
        let range = marked ?? selection
        marked = nil
        put(text, in: range)
    }

    open func deleteBackward() {
        guard let range = backspaceRange else { return }
        marked = nil
        put("", in: range)
    }

    open func text(in range: UITextRange) -> String? {
        (range as? _TextOffsets).map { (textStorage.string as NSString).substring(with: clamped($0.range)) }
    }

    open func replace(_ range: UITextRange, withText text: String) {
        guard let range = range as? _TextOffsets else { return }
        marked = nil
        put(text, in: range.range)
    }

    open var markedTextStyle: [NSAttributedString.Key: Any]?
    open var markedTextRange: UITextRange? { marked.map(_TextOffsets.init) }

    open func setMarkedText(_ markedText: String?, selectedRange: NSRange) {
        let string = markedText ?? ""
        let range = marked ?? selection
        let length = (string as NSString).length
        marked = length > 0 ? NSRange(location: range.location, length: length) : nil
        put(string, in: range)
        select(NSRange(location: range.location + min(selectedRange.location, length), length: selectedRange.length))
        if let marked, let markedTextStyle { textStorage.addAttributes(markedTextStyle, range: marked) }
    }

    open func unmarkText() {
        guard let range = marked else { return }
        marked = nil
        textStorage.addAttributes(typingAttributes.isEmpty ? plainAttributes : typingAttributes, range: range)
        editor?.textViewDidChange(self)
    }

    // MARK: - Positions

    open weak var inputDelegate: (any UITextInputDelegate)?
    open var beginningOfDocument: UITextPosition { _TextOffset(0) }
    open var endOfDocument: UITextPosition { _TextOffset(textStorage.length) }

    open func textRange(from fromPosition: UITextPosition, to toPosition: UITextPosition) -> UITextRange? {
        guard let from = (fromPosition as? _TextOffset)?.offset, let to = (toPosition as? _TextOffset)?.offset else { return nil }
        return _TextOffsets(NSRange(location: min(from, to), length: abs(to - from)))
    }

    open func position(from position: UITextPosition, offset: Int) -> UITextPosition? {
        guard let from = (position as? _TextOffset)?.offset, (0...textStorage.length).contains(from + offset) else { return nil }
        return _TextOffset(from + offset)
    }

    open func position(from position: UITextPosition, in direction: UITextLayoutDirection, offset: Int) -> UITextPosition? {
        guard let from = position as? _TextOffset else { return nil }
        switch direction {
        case .right: return self.position(from: position, offset: offset)
        case .left: return self.position(from: position, offset: -offset)
        case .up, .down:
            let layout = layoutNow
            let line = layout.line(at: from.offset)
            guard let index = layout.lines.firstIndex(where: { $0.range == line.range }) else { return nil }
            let target = index + (direction == .down ? offset : -offset)
            guard layout.lines.indices.contains(target) else { return direction == .down ? endOfDocument : beginningOfDocument }
            return _TextOffset(layout.offset(at: CGPoint(
                x: layout.x(of: from.offset), y: layout.lines[target].origin.y + layout.lines[target].height / 2)))
        }
    }

    open func compare(_ position: UITextPosition, to other: UITextPosition) -> ComparisonResult {
        let distance = offset(from: position, to: other)
        return distance == 0 ? .orderedSame : distance > 0 ? .orderedAscending : .orderedDescending
    }

    open func offset(from: UITextPosition, to toPosition: UITextPosition) -> Int {
        ((toPosition as? _TextOffset)?.offset ?? 0) - ((from as? _TextOffset)?.offset ?? 0)
    }

    open func caretRect(for position: UITextPosition) -> CGRect {
        (position as? _TextOffset).map { caretRect(at: $0.offset, isAtLineEnd: false) } ?? .null
    }

    private func caretRect(at offset: Int, isAtLineEnd: Bool) -> CGRect {
        let layout = layoutNow
        let line = layout.lines[layout.index(at: offset, isAtLineEnd: isAtLineEnd)]
        let x = layout.x(of: offset, isAtLineEnd: isAtLineEnd) + textOrigin.x
        return CGRect(
            x: max(0, pixels(x) - Caret.width / 2), y: pixels(line.origin.y + textOrigin.y - Caret.above),
            width: Caret.width, height: pixels(line.height, .up) + Caret.extraHeight)
    }

    private func rects(for range: UITextRange) -> [CGRect] {
        guard let range = range as? _TextOffsets else { return [] }
        return layoutNow.rects(for: clamped(range.range)).map { $0.offsetBy(dx: textOrigin.x, dy: textOrigin.y) }
    }

    open func firstRect(for range: UITextRange) -> CGRect { rects(for: range).first ?? .null }

    open func selectionRects(for range: UITextRange) -> [UITextSelectionRect] {
        let all = rects(for: range)
        return all.indices.map {
            _TextSelectionRect(all[$0], containsStart: $0 == 0, containsEnd: $0 == all.count - 1)
        }
    }

    open func closestPosition(to point: CGPoint) -> UITextPosition? {
        _TextOffset(layoutNow.offset(at: CGPoint(x: point.x - textOrigin.x, y: point.y - textOrigin.y)))
    }

    open func closestPosition(to point: CGPoint, within range: UITextRange) -> UITextPosition? {
        guard let range = (range as? _TextOffsets)?.range, let place = closestPosition(to: point) as? _TextOffset else { return nil }
        return _TextOffset(min(max(place.offset, range.location), range.upperBound))
    }

    open func characterRange(at point: CGPoint) -> UITextRange? {
        guard let place = closestPosition(to: point) as? _TextOffset, place.offset < textStorage.length else { return nil }
        return _TextOffsets((textStorage.string as NSString).rangeOfComposedCharacterSequence(at: place.offset))
    }

    // MARK: - Edit menu

    open override func canPerformAction(_ action: OpenPeachSelector, withSender sender: Any?) -> Bool {
        let isActive = isFirstResponder || isEditing
        switch action {
        case "copy:": return isActive && selection.length > 0 && !isSecureTextEntry
        case "cut:": return isActive && isEditable && selection.length > 0 && !isSecureTextEntry
        case "paste:": return isActive && isEditable && UIPasteboard.general.hasStrings
        case "select:": return isActive && isSelectable && hasText && selection.length == 0
        case "selectAll:": return isActive && isSelectable && hasText && selection.length < textStorage.length
        default: return super.canPerformAction(action, withSender: sender)
        }
    }

    open override func copy(_ sender: Any?) {
        guard selection.length > 0 else { return }
        UIPasteboard.general.string = (textStorage.string as NSString).substring(with: selection)
    }

    open override func cut(_ sender: Any?) {
        copy(sender)
        type("")
    }

    open override func paste(_ sender: Any?) {
        if let string = UIPasteboard.general.string { type(string) }
    }

    /// The word at the cursor.
    open override func select(_ sender: Any?) {
        let string = textStorage.string as NSString
        func isWord(_ index: Int) -> Bool {
            UnicodeScalar(string.character(at: index)).map { !CharacterSet.whitespacesAndNewlines.contains($0) } ?? true
        }
        var (start, end) = (selection.location, selection.location)
        while start > 0, isWord(start - 1) { start -= 1 }
        while end < string.length, isWord(end) { end += 1 }
        select(NSRange(location: start, length: end - start))
    }

    open override func selectAll(_ sender: Any?) { select(NSRange(location: 0, length: textStorage.length)) }

    // MARK: - Traits

    open var autocapitalizationType = UITextAutocapitalizationType.sentences
    open var autocorrectionType = UITextAutocorrectionType.default
    open var spellCheckingType = UITextSpellCheckingType.default
    open var smartQuotesType = UITextSmartQuotesType.default
    open var smartDashesType = UITextSmartDashesType.default
    open var smartInsertDeleteType = UITextSmartInsertDeleteType.default
    open var inlinePredictionType = UITextInlinePredictionType.default
    open var keyboardType = UIKeyboardType.default
    open var keyboardAppearance = UIKeyboardAppearance.default
    open var returnKeyType = UIReturnKeyType.default
    open var enablesReturnKeyAutomatically = false
    open var isSecureTextEntry = false { didSet { if isSecureTextEntry != oldValue { textChanged() } } }
    open var textContentType: UITextContentType!

    open override var accessibilityValue: String? {
        get { super.accessibilityValue ?? textStorage.string }
        set { super.accessibilityValue = newValue }
    }
}
