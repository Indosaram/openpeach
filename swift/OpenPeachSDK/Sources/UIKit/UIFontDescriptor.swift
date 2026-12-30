import CoreGraphics
import CoreText
import Foundation
internal import OpenPeachCommit

/// The parts of a font descriptor the engine's fonts can follow: family, size, weight, slant and
/// monospaced digits.
open class UIFontDescriptor: NSObject, @unchecked Sendable {
    public struct AttributeName: RawRepresentable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }
        // Raw values printed from Apple's UIKit.
        public static let family = AttributeName(rawValue: "NSFontFamilyAttribute")
        public static let name = AttributeName(rawValue: "NSFontNameAttribute")
        public static let size = AttributeName(rawValue: "NSFontSizeAttribute")
        public static let traits = AttributeName(rawValue: "NSCTFontTraitsAttribute")
        public static let featureSettings = AttributeName(rawValue: "NSCTFontFeatureSettingsAttribute")
    }

    public struct FeatureKey: RawRepresentable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }
        public static let type = FeatureKey(rawValue: "CTFeatureTypeIdentifier")
        public static let selector = FeatureKey(rawValue: "CTFeatureSelectorIdentifier")
    }

    public struct TraitKey: RawRepresentable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }
        public static let symbolic = TraitKey(rawValue: "NSCTFontSymbolicTrait")
        public static let weight = TraitKey(rawValue: "NSCTFontWeightTrait")
    }

    /// UIFontDescriptor.h
    public struct SymbolicTraits: OptionSet, Hashable, Sendable {
        public let rawValue: UInt32
        public init(rawValue: UInt32) { self.rawValue = rawValue }
        public static let traitItalic = SymbolicTraits(rawValue: 1 << 0)
        public static let traitBold = SymbolicTraits(rawValue: 1 << 1)
        public static let traitMonoSpace = SymbolicTraits(rawValue: 1 << 10)
    }

    public struct SystemDesign: RawRepresentable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }
        public static let `default` = SystemDesign(rawValue: "NSCTFontUIFontDesignDefault")
        public static let monospaced = SystemDesign(rawValue: "NSCTFontUIFontDesignMonospaced")
        public static let rounded = SystemDesign(rawValue: "NSCTFontUIFontDesignRounded")
        public static let serif = SystemDesign(rawValue: "NSCTFontUIFontDesignSerif")
    }

    let family: String
    let weight: UIFont.Weight
    let traits: UInt32
    public let pointSize: CGFloat

    init(family: String, weight: UIFont.Weight, traits: UInt32, size: CGFloat) {
        (self.family, self.weight, self.traits, pointSize) = (family, weight, traits, size)
        super.init()
    }

    public convenience init(name: String, size: CGFloat) { self.init(family: name, weight: .regular, traits: 0, size: size) }

    public convenience init(fontAttributes attributes: [AttributeName: Any] = [:]) {
        let base = UIFontDescriptor(family: "", weight: .regular, traits: 0, size: 0).addingAttributes(attributes)
        self.init(family: base.family, weight: base.weight, traits: base.traits, size: base.pointSize)
    }

    open var postscriptName: String { UIFont(descriptor: self, size: pointSize).fontName }

    open var symbolicTraits: SymbolicTraits {
        var all: SymbolicTraits = []
        if traits & UInt32(OP_FONT_TRAIT_ITALIC) != 0 { all.insert(.traitItalic) }
        if weight >= .semibold { all.insert(.traitBold) }
        if family == "SF Mono" { all.insert(.traitMonoSpace) }
        return all
    }

    open func withSize(_ newPointSize: CGFloat) -> UIFontDescriptor {
        UIFontDescriptor(family: family, weight: weight, traits: traits, size: newPointSize)
    }

    open func withFamily(_ newFamily: String) -> UIFontDescriptor {
        UIFontDescriptor(family: newFamily, weight: weight, traits: traits, size: pointSize)
    }

    /// Bold is semibold for the system font, as Apple's UIKit answers .SFUI-Semibold for it.
    open func withSymbolicTraits(_ symbolicTraits: SymbolicTraits) -> UIFontDescriptor? {
        let italic = UInt32(OP_FONT_TRAIT_ITALIC)
        let isBold = symbolicTraits.contains(.traitBold)
        return UIFontDescriptor(
            family: symbolicTraits.contains(.traitMonoSpace) && family.isEmpty ? "SF Mono" : family,
            weight: isBold ? (family.isEmpty ? .semibold : .bold) : .regular,
            traits: symbolicTraits.contains(.traitItalic) ? traits | italic : traits & ~italic, size: pointSize)
    }

    /// Designs without a font of their own in the engine answer nil, as UIKit does for a font that has none.
    open func withDesign(_ design: SystemDesign) -> UIFontDescriptor? {
        switch design {
        case .default: return self
        case .monospaced where family.isEmpty: return withFamily("SF Mono")
        case .rounded where family.isEmpty: return withFamily("SF Pro Rounded")
        // Nil means there is no such design: the engine has no New York.
        default: return nil
        }
    }

    open func addingAttributes(_ attributes: [AttributeName: Any] = [:]) -> UIFontDescriptor {
        var (family, weight, traits, size) = (family, weight, traits, pointSize)
        if let name = attributes[.family] as? String ?? attributes[.name] as? String { family = name }
        if let points = attributes[.size] as? CGFloat { size = points }
        if let all = attributes[.traits] as? [TraitKey: Any] {
            if let heavy = all[.weight] as? UIFont.Weight { weight = heavy }
            if let heavy = all[.weight] as? CGFloat { weight = UIFont.Weight(heavy) }
        }
        for feature in attributes[.featureSettings] as? [[FeatureKey: Int]] ?? [] where feature[.type] == kNumberSpacingType {
            let digits = UInt32(OP_FONT_TRAIT_MONOSPACED_DIGIT)
            traits = feature[.selector] == kMonospacedNumbersSelector ? traits | digits : traits & ~digits
        }
        return UIFontDescriptor(family: family, weight: weight, traits: traits, size: size)
    }
}

public extension UIFont {
    /// A size of 0 keeps the descriptor's.
    convenience init(descriptor: UIFontDescriptor, size pointSize: CGFloat) {
        self.init(
            _family: descriptor.family, size: pointSize > 0 ? pointSize : descriptor.pointSize, weight: descriptor.weight.rawValue,
            traits: descriptor.traits)
    }

    var fontDescriptor: UIFontDescriptor {
        UIFontDescriptor(family: _family, weight: Weight(_weight), traits: _traits, size: _size)
    }
}
