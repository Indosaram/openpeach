import Foundation
import CoreGraphics

// Text attribute types UIKit apps use with NSAttributedString. Raw values are the iOS SDK's
// (NSText.h / NSParagraphStyle.h / NSAttributedString.h); NSTextAlignment and NSLineBreakMode are
// also the OP_TEXT_ALIGN_* and OP_LINE_BREAK_* values of op_commit.h.

public enum NSTextAlignment: Int, Sendable {
    case left = 0
    case center = 1
    case right = 2
    case justified = 3
    case natural = 4
}

public enum NSLineBreakMode: Int, Sendable {
    case byWordWrapping = 0
    case byCharWrapping = 1
    case byClipping = 2
    case byTruncatingHead = 3
    case byTruncatingTail = 4
    case byTruncatingMiddle = 5
}

public struct NSUnderlineStyle: OptionSet, Sendable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let single = NSUnderlineStyle(rawValue: 0x01)
    public static let thick = NSUnderlineStyle(rawValue: 0x02)
    public static let double = NSUnderlineStyle(rawValue: 0x09)
    public static let patternDot = NSUnderlineStyle(rawValue: 0x0100)
    public static let patternDash = NSUnderlineStyle(rawValue: 0x0200)
    public static let patternDashDot = NSUnderlineStyle(rawValue: 0x0300)
    public static let patternDashDotDot = NSUnderlineStyle(rawValue: 0x0400)
    public static let byWord = NSUnderlineStyle(rawValue: 0x8000)
}

struct _ParagraphStyleStorage {
    var alignment: NSTextAlignment = .natural
    var lineBreakMode: NSLineBreakMode = .byWordWrapping
    var lineSpacing: CGFloat = 0
    var minimumLineHeight: CGFloat = 0
    var maximumLineHeight: CGFloat = 0
    var lineHeightMultiple: CGFloat = 0
}

open class NSParagraphStyle: @unchecked Sendable {
    var _storage = _ParagraphStyleStorage()

    public init() {}

    public static let `default` = NSParagraphStyle()

    open var alignment: NSTextAlignment { _storage.alignment }
    open var lineBreakMode: NSLineBreakMode { _storage.lineBreakMode }
    open var lineSpacing: CGFloat { _storage.lineSpacing }
    open var minimumLineHeight: CGFloat { _storage.minimumLineHeight }
    open var maximumLineHeight: CGFloat { _storage.maximumLineHeight }
    open var lineHeightMultiple: CGFloat { _storage.lineHeightMultiple }

    open func mutableCopy() -> NSMutableParagraphStyle {
        let copy = NSMutableParagraphStyle()
        copy._storage = _storage
        return copy
    }
}

open class NSMutableParagraphStyle: NSParagraphStyle, @unchecked Sendable {
    open override var alignment: NSTextAlignment {
        get { _storage.alignment }
        set { _storage.alignment = newValue }
    }
    open override var lineBreakMode: NSLineBreakMode {
        get { _storage.lineBreakMode }
        set { _storage.lineBreakMode = newValue }
    }
    open override var lineSpacing: CGFloat {
        get { _storage.lineSpacing }
        set { _storage.lineSpacing = newValue }
    }
    open override var minimumLineHeight: CGFloat {
        get { _storage.minimumLineHeight }
        set { _storage.minimumLineHeight = newValue }
    }
    open override var maximumLineHeight: CGFloat {
        get { _storage.maximumLineHeight }
        set { _storage.maximumLineHeight = newValue }
    }
    open override var lineHeightMultiple: CGFloat {
        get { _storage.lineHeightMultiple }
        set { _storage.lineHeightMultiple = newValue }
    }
}

extension NSAttributedString.Key {
    public static let font = NSAttributedString.Key("NSFont")
    public static let foregroundColor = NSAttributedString.Key("NSColor")
    public static let kern = NSAttributedString.Key("NSKern")
    public static let paragraphStyle = NSAttributedString.Key("NSParagraphStyle")
    public static let underlineStyle = NSAttributedString.Key("NSUnderline")
    public static let strikethroughStyle = NSAttributedString.Key("NSStrikethrough")
    public static let baselineOffset = NSAttributedString.Key("NSBaselineOffset")
}

/// A color value CoreText can read from `.foregroundColor`: extended sRGB components with any
/// dynamic color already resolved, as the commit's COLOR encoding carries them.
public protocol _CTTextColor {
    var _ctRGBA: (red: Double, green: Double, blue: Double, alpha: Double) { get }
}
