import CoreGraphics
import CoreText
import Foundation
internal import OpenPeachCommit

/// Clean-room UIFont subclassing `CoreText.CTFont` (toll-free bridged on iOS).
open class UIFont: CTFont, Equatable, Hashable, @unchecked Sendable {
    // MARK: - Weight

    /// `UIFont.Weight` raw values matching the iOS runtime and `packages/core/src/swift-host-text.ts`.
    public struct Weight: RawRepresentable, Equatable, Hashable, Comparable, Sendable {
        public let rawValue: CGFloat

        public init(rawValue: CGFloat) {
            self.rawValue = rawValue
        }

        public init(_ rawValue: CGFloat) {
            self.rawValue = rawValue
        }

        public static let ultraLight = Weight(rawValue: -0.800000011920929)
        public static let thin = Weight(rawValue: -0.6000000238418579)
        public static let light = Weight(rawValue: -0.4000000059604645)
        public static let regular = Weight(rawValue: 0.0)
        public static let medium = Weight(rawValue: 0.23000000417232513)
        public static let semibold = Weight(rawValue: 0.30000001192092896)
        public static let bold = Weight(rawValue: 0.4000000059604645)
        public static let heavy = Weight(rawValue: 0.5600000023841858)
        public static let black = Weight(rawValue: 0.6200000047683716)

        public static func < (lhs: Weight, rhs: Weight) -> Bool {
            lhs.rawValue < rhs.rawValue
        }
    }

    // MARK: - TextStyle

    public struct TextStyle: RawRepresentable, Equatable, Hashable, Sendable {
        public let rawValue: String

        public init(rawValue: String) {
            self.rawValue = rawValue
        }

        public static let largeTitle = TextStyle(rawValue: "UICTFontTextStyleTitle0")
        public static let title1 = TextStyle(rawValue: "UICTFontTextStyleTitle1")
        public static let title2 = TextStyle(rawValue: "UICTFontTextStyleTitle2")
        public static let title3 = TextStyle(rawValue: "UICTFontTextStyleTitle3")
        public static let headline = TextStyle(rawValue: "UICTFontTextStyleHeadline")
        public static let subheadline = TextStyle(rawValue: "UICTFontTextStyleSubhead")
        public static let body = TextStyle(rawValue: "UICTFontTextStyleBody")
        public static let callout = TextStyle(rawValue: "UICTFontTextStyleCallout")
        public static let footnote = TextStyle(rawValue: "UICTFontTextStyleFootnote")
        public static let caption1 = TextStyle(rawValue: "UICTFontTextStyleCaption1")
        public static let caption2 = TextStyle(rawValue: "UICTFontTextStyleCaption2")
        public static let extraLargeTitle = TextStyle(rawValue: "UICTFontTextStyleExtraLargeTitle")
        public static let extraLargeTitle2 = TextStyle(rawValue: "UICTFontTextStyleExtraLargeTitle2")
    }

    // MARK: - Standard System Font Sizes

    public class var labelFontSize: CGFloat { 17 }
    public class var buttonFontSize: CGFloat { 18 }
    public class var smallSystemFontSize: CGFloat { 12 }
    public class var systemFontSize: CGFloat { 14 }

    // MARK: - Initialization & Factory Methods

    public convenience init?(name fontName: String, size fontSize: CGFloat) {
        guard !fontName.isEmpty, fontSize > 0 else { return nil }
        self.init(_family: fontName, size: fontSize, weight: Weight.regular.rawValue, traits: 0)
    }

    /// `Font.custom(_:size:)` with the weight and traits SwiftUI's font modifiers add to it.
    public class func _openPeachCustomFont(
        name: String, size: CGFloat, weight: Weight, isItalic: Bool, isMonospacedDigit: Bool
    ) -> UIFont {
        UIFont(
            _family: name, size: size, weight: weight.rawValue,
            traits: (isItalic ? UInt32(OP_FONT_TRAIT_ITALIC) : 0)
                | (isMonospacedDigit ? UInt32(OP_FONT_TRAIT_MONOSPACED_DIGIT) : 0)
        )
    }

    public class func systemFont(ofSize fontSize: CGFloat) -> UIFont {
        UIFont(_family: "", size: fontSize, weight: Weight.regular.rawValue, traits: 0)
    }

    public class func systemFont(ofSize fontSize: CGFloat, weight: Weight) -> UIFont {
        UIFont(_family: "", size: fontSize, weight: weight.rawValue, traits: 0)
    }

    public class func boldSystemFont(ofSize fontSize: CGFloat) -> UIFont {
        UIFont(_family: "", size: fontSize, weight: Weight.bold.rawValue, traits: 0)
    }

    public class func italicSystemFont(ofSize fontSize: CGFloat) -> UIFont {
        UIFont(_family: "", size: fontSize, weight: Weight.regular.rawValue, traits: UInt32(OP_FONT_TRAIT_ITALIC))
    }

    public class func monospacedSystemFont(ofSize fontSize: CGFloat, weight: Weight) -> UIFont {
        UIFont(_family: "SF Mono", size: fontSize, weight: weight.rawValue, traits: 0)
    }

    public class func monospacedDigitSystemFont(ofSize fontSize: CGFloat, weight: Weight) -> UIFont {
        UIFont(
            _family: "",
            size: fontSize,
            weight: weight.rawValue,
            traits: UInt32(OP_FONT_TRAIT_MONOSPACED_DIGIT)
        )
    }

    /// Returns the Dynamic Type font for the requested iOS `TextStyle` (default Large category sizes).
    public class func preferredFont(
        forTextStyle style: TextStyle,
        compatibleWith traitCollection: UITraitCollection? = nil
    ) -> UIFont {
        let _ = traitCollection
        let (size, weight): (CGFloat, Weight) = switch style {
        case .extraLargeTitle: (36, .bold)
        case .extraLargeTitle2: (28, .bold)
        case .largeTitle: (34, .regular)
        case .title1: (28, .regular)
        case .title2: (22, .regular)
        case .title3: (20, .regular)
        case .headline: (17, .semibold)
        case .body: (17, .regular)
        case .callout: (16, .regular)
        case .subheadline: (15, .regular)
        case .footnote: (13, .regular)
        case .caption1: (12, .regular)
        case .caption2: (11, .regular)
        default: (17, .regular)
        }
        return systemFont(ofSize: size, weight: weight)
    }

    open func withSize(_ fontSize: CGFloat) -> UIFont {
        UIFont(_family: _family, size: fontSize, weight: _weight, traits: _traits)
    }

    // MARK: - Metrics & Properties

    open var familyName: String {
        _family.isEmpty ? ".AppleSystemUIFont" : _family
    }

    open var fontName: String {
        let design: String
        switch _family {
        case "": design = ".SFUI"
        // Printed by iOS 27.2 for the regular weight.
        case "SF Mono": design = ".AppleSystemUIFontMonospaced"
        case "SF Pro Rounded": design = ".AppleSystemUIFontRounded"
        default: return _family
        }
        if (_traits & UInt32(OP_FONT_TRAIT_ITALIC)) != 0 {
            return "\(design)-RegularItalic"
        }
        if _weight >= Weight.bold.rawValue {
            return "\(design)-Bold"
        }
        if _weight >= Weight.semibold.rawValue {
            return "\(design)-Semibold"
        }
        if _weight >= Weight.medium.rawValue {
            return "\(design)-Medium"
        }
        return "\(design)-Regular"
    }

    open var pointSize: CGFloat { _size }

    /// Positive distance above the baseline.
    open var ascender: CGFloat { _ascent }

    /// Negative distance below the baseline (UIKit convention).
    open var descender: CGFloat { -_descent }

    open var capHeight: CGFloat { _capHeight }
    open var xHeight: CGFloat { _xHeight }
    open var leading: CGFloat { 0 }

    /// Total line box height (`ascender - descender + leading`), matching `swift-host-text.ts`.
    open var lineHeight: CGFloat { _ascent + _descent }

    /// Direct bridge to `CoreText.CTFont` (toll-free since `UIFont` inherits from `CTFont`).
    public var ctFont: CTFont { self }

    // MARK: - Equatable & Hashable

    public static func == (lhs: UIFont, rhs: UIFont) -> Bool {
        lhs._family == rhs._family
            && lhs._size == rhs._size
            && lhs._weight == rhs._weight
            && lhs._traits == rhs._traits
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(_family)
        hasher.combine(_size)
        hasher.combine(_weight)
        hasher.combine(_traits)
    }
}
