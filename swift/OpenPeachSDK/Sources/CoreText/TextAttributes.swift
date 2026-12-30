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

public final class NSTextTab: NSObject, @unchecked Sendable {
    public let alignment: NSTextAlignment
    public let location: CGFloat

    public init(textAlignment alignment: NSTextAlignment, location: CGFloat) {
        (self.alignment, self.location) = (alignment, location)
        super.init()
    }

    public override func isEqual(_ object: Any?) -> Bool {
        guard let other = object as? NSTextTab else { return false }
        return alignment == other.alignment && location == other.location
    }
    public override var hash: Int { location.hashValue }
}

/// Twelve left tabs 28 pt apart (NSParagraphStyle.h, `tabStops`).
private let _defaultTabStops = (1...12).map { NSTextTab(textAlignment: .left, location: CGFloat($0) * 28) }

struct _ParagraphStyleStorage: Equatable {
    var alignment: NSTextAlignment = .natural
    var lineBreakMode: NSLineBreakMode = .byWordWrapping
    var lineSpacing: CGFloat = 0
    var minimumLineHeight: CGFloat = 0
    var maximumLineHeight: CGFloat = 0
    var lineHeightMultiple: CGFloat = 0
    var firstLineHeadIndent: CGFloat = 0
    var headIndent: CGFloat = 0
    var tailIndent: CGFloat = 0
    var paragraphSpacing: CGFloat = 0
    var paragraphSpacingBefore: CGFloat = 0
    var tabStops: [NSTextTab] = _defaultTabStops
    var defaultTabInterval: CGFloat = 0
    var hyphenationFactor: Float = 0
}

open class NSParagraphStyle: NSObject, NSCopying, NSMutableCopying, @unchecked Sendable {
    var _storage = _ParagraphStyleStorage()

    public override init() { super.init() }

    public static let `default` = NSParagraphStyle()

    open var alignment: NSTextAlignment { _storage.alignment }
    open var lineBreakMode: NSLineBreakMode { _storage.lineBreakMode }
    open var lineSpacing: CGFloat { _storage.lineSpacing }
    open var minimumLineHeight: CGFloat { _storage.minimumLineHeight }
    open var maximumLineHeight: CGFloat { _storage.maximumLineHeight }
    open var lineHeightMultiple: CGFloat { _storage.lineHeightMultiple }
    open var firstLineHeadIndent: CGFloat { _storage.firstLineHeadIndent }
    open var headIndent: CGFloat { _storage.headIndent }
    open var tailIndent: CGFloat { _storage.tailIndent }
    open var paragraphSpacing: CGFloat { _storage.paragraphSpacing }
    open var paragraphSpacingBefore: CGFloat { _storage.paragraphSpacingBefore }
    open var tabStops: [NSTextTab] { _storage.tabStops }
    open var defaultTabInterval: CGFloat { _storage.defaultTabInterval }
    open var hyphenationFactor: Float { _storage.hyphenationFactor }

    open func copy(with zone: NSZone? = nil) -> Any {
        let copy = NSParagraphStyle()
        copy._storage = _storage
        return copy
    }

    open func mutableCopy(with zone: NSZone? = nil) -> Any {
        let copy = NSMutableParagraphStyle()
        copy._storage = _storage
        return copy
    }

    open override func isEqual(_ object: Any?) -> Bool { (object as? NSParagraphStyle)?._storage == _storage }
    open override var hash: Int {
        var hasher = Hasher()
        hasher.combine(_storage.firstLineHeadIndent)
        hasher.combine(_storage.headIndent)
        hasher.combine(_storage.lineSpacing)
        return hasher.finalize()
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
    open override var firstLineHeadIndent: CGFloat {
        get { _storage.firstLineHeadIndent }
        set { _storage.firstLineHeadIndent = newValue }
    }
    open override var headIndent: CGFloat {
        get { _storage.headIndent }
        set { _storage.headIndent = newValue }
    }
    open override var tailIndent: CGFloat {
        get { _storage.tailIndent }
        set { _storage.tailIndent = newValue }
    }
    open override var paragraphSpacing: CGFloat {
        get { _storage.paragraphSpacing }
        set { _storage.paragraphSpacing = newValue }
    }
    open override var paragraphSpacingBefore: CGFloat {
        get { _storage.paragraphSpacingBefore }
        set { _storage.paragraphSpacingBefore = newValue }
    }
    open override var tabStops: [NSTextTab] {
        get { _storage.tabStops }
        set { _storage.tabStops = newValue }
    }
    open override var defaultTabInterval: CGFloat {
        get { _storage.defaultTabInterval }
        set { _storage.defaultTabInterval = newValue }
    }
    open override var hyphenationFactor: Float {
        get { _storage.hyphenationFactor }
        set { _storage.hyphenationFactor = newValue }
    }

    open func setParagraphStyle(_ obj: NSParagraphStyle) { _storage = obj._storage }
}

extension NSAttributedString.Key {
    public static let font = NSAttributedString.Key("NSFont")
    public static let foregroundColor = NSAttributedString.Key("NSColor")
    public static let kern = NSAttributedString.Key("NSKern")
    public static let paragraphStyle = NSAttributedString.Key("NSParagraphStyle")
    public static let underlineStyle = NSAttributedString.Key("NSUnderline")
    public static let strikethroughStyle = NSAttributedString.Key("NSStrikethrough")
    public static let baselineOffset = NSAttributedString.Key("NSBaselineOffset")
    public static let backgroundColor = NSAttributedString.Key("NSBackgroundColor")
}

/// A color value CoreText can read from `.foregroundColor`: extended sRGB components with any
/// dynamic color already resolved, as the commit's COLOR encoding carries them.
public protocol _CTTextColor {
    var _ctRGBA: (red: Double, green: Double, blue: Double, alpha: Double) { get }
}
