import Foundation

/// What a hardware key does in a text field or view. Which keys do something, and what, was read from
/// UITextView and UITextField in the iOS 27.2 runtime (24B8117) with USB HID key events: Home and End move
/// the caret only with Command, Page Up and Page Down never do, and Command leaves Delete Forward without
/// effect.
enum _TextKey: Equatable {
    enum Unit { case character, word, line, paragraph, document }

    case move(Unit, forward: Bool, extending: Bool)
    /// To the line above or below, keeping the column.
    case moveLine(down: Bool, extending: Bool)
    case delete(Unit, forward: Bool)

    /// UIKit names no input for this key; its `UIKey.charactersIgnoringModifiers` is this.
    static let forwardDelete = "\u{7F}"

    @MainActor
    init?(_ input: String, _ modifiers: UIKeyModifierFlags) {
        let (word, line, extending) = (modifiers.contains(.alternate), modifiers.contains(.command), modifiers.contains(.shift))
        guard !modifiers.contains(.control), !(word && line) else { return nil }
        switch input {
        case UIKeyCommand.inputLeftArrow, UIKeyCommand.inputRightArrow:
            self = .move(line ? .line : word ? .word : .character, forward: input == UIKeyCommand.inputRightArrow, extending: extending)
        case UIKeyCommand.inputUpArrow, UIKeyCommand.inputDownArrow:
            let isDown = input == UIKeyCommand.inputDownArrow
            self = word || line
                ? .move(line ? .document : .paragraph, forward: isDown, extending: extending)
                : .moveLine(down: isDown, extending: extending)
        case UIKeyCommand.inputHome, UIKeyCommand.inputEnd:
            guard line else { return nil }
            self = .move(.line, forward: input == UIKeyCommand.inputEnd, extending: extending)
        case UIKeyCommand.inputDelete:
            self = .delete(line ? .line : word ? .word : .character, forward: false)
        case Self.forwardDelete:
            guard !line else { return nil }
            self = .delete(word ? .word : .character, forward: true)
        default: return nil
        }
    }
}

/// Where words and paragraphs end, in UTF-16 offsets. Words are as UIKit takes them for the Option key: an
/// apostrophe joins letters and a point or comma joins digits, while "a-b", "c_d" and "e.f" are two words each.
/// UIKit also finds words inside Chinese, Japanese and Thai text with a dictionary; here a run of it is one.
struct _TextStops {
    let string: NSString

    private func scalar(at index: Int) -> Unicode.Scalar? {
        guard (0..<string.length).contains(index) else { return nil }
        let unit = string.character(at: index)
        if UTF16.isTrailSurrogate(unit), index > 0, UTF16.isLeadSurrogate(string.character(at: index - 1)) {
            return scalar(at: index - 1)
        }
        if UTF16.isLeadSurrogate(unit), index + 1 < string.length {
            return String(utf16CodeUnits: [unit, string.character(at: index + 1)], count: 2).unicodeScalars.first
        }
        return Unicode.Scalar(unit)
    }

    private func isLetter(_ index: Int) -> Bool {
        guard let properties = scalar(at: index)?.properties else { return false }
        return properties.isAlphabetic || properties.generalCategory == .nonspacingMark
    }

    private func isDigit(_ index: Int) -> Bool { scalar(at: index)?.properties.generalCategory == .decimalNumber }

    private func isInWord(_ index: Int) -> Bool {
        if isLetter(index) || isDigit(index) { return true }
        switch scalar(at: index) {
        case "'", "\u{2019}": return isLetter(index - 1) && isLetter(index + 1)
        case ".", ",": return isDigit(index - 1) && isDigit(index + 1)
        default: return false
        }
    }

    func word(from start: Int, forward: Bool) -> Int {
        var at = start
        if forward {
            while at < string.length, !isInWord(at) { at += 1 }
            while at < string.length, isInWord(at) { at += 1 }
        } else {
            while at > 0, !isInWord(at - 1) { at -= 1 }
            while at > 0, isInWord(at - 1) { at -= 1 }
        }
        return at
    }

    func character(from start: Int, forward: Bool) -> Int {
        guard forward ? start < string.length : start > 0 else { return start }
        let range = string.rangeOfComposedCharacterSequence(at: forward ? start : start - 1)
        return forward ? range.upperBound : range.location
    }

    /// The edge of the paragraph, or from there that of the next one. Going on from an empty paragraph
    /// does nothing in UIKit.
    func paragraph(from start: Int, forward: Bool) -> Int {
        func edges(_ index: Int) -> (start: Int, end: Int, next: Int) {
            var (first, end, next) = (0, 0, 0)
            string.getParagraphStart(&first, end: &next, contentsEnd: &end, for: NSRange(location: index, length: 0))
            return (first, end, next)
        }
        let its = edges(start)
        if forward {
            guard start == its.end, its.start < its.end, its.next > its.end else { return its.end }
            return edges(its.next).end
        }
        return start > its.start || start == 0 ? its.start : edges(start - 1).start
    }
}
