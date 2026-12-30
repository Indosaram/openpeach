import Foundation
import CoreGraphics

/// Vertical metrics of the iOS system font in font units. Ascender and descender are the `hhea`
/// values of the iOS 27.2 simulator runtime's `System/Library/Fonts/Core/SFUI.ttf` (the same
/// source as `IOS_SYSTEM_FONT_VERTICAL_METRICS` in packages/core/src/ios-system-font.ts). Cap and x
/// height are `UIFont.systemFont(ofSize: 17).capHeight/xHeight` read on that runtime (24B8117):
/// 11.97802734375 and 8.9482421875 pt, i.e. 1443 and 1078 units at 2048 per em. Leading read 0.
public enum _CTSystemFontMetrics {
    public static let unitsPerEm: UInt32 = 2048
    public static let ascender: CGFloat = 1950
    public static let descender: CGFloat = 494
    public static let capHeight: CGFloat = 1443
    public static let xHeight: CGFloat = 1078
}

/// A font as the engine's paragraph resolves it: a family (empty = the system font), a size, a
/// `UIFont.Weight` raw value and `OP_FONT_TRAIT_*` bits. UIFont is a subclass, as UIFont and
/// CTFont are toll-free bridged on iOS.
open class CTFont: @unchecked Sendable {
    public let _family: String
    public let _size: CGFloat
    public let _weight: CGFloat
    public let _traits: UInt32

    public init(_family family: String, size: CGFloat, weight: CGFloat, traits: UInt32) {
        _family = family
        _size = size
        _weight = weight
        _traits = traits
    }

    public var _isSystemFont: Bool { _family.isEmpty }

    private var _systemUnitScale: CGFloat { _size / CGFloat(_CTSystemFontMetrics.unitsPerEm) }

    private struct _MetricsCacheKey: Hashable {
        let family: String
        let sizeBits: UInt64
        let weightBits: UInt64
        let traits: UInt32
    }

    private nonisolated(unsafe) static var _customVerticalMetricsCache: [_MetricsCacheKey: (ascent: CGFloat, descent: CGFloat)] = [:]

    private var _customVerticalMetrics: (ascent: CGFloat, descent: CGFloat)? {
        guard !_isSystemFont, _size > 0 else { return nil }
        let key = _MetricsCacheKey(
            family: _family,
            sizeBits: Double(_size).bitPattern,
            weightBits: Double(_weight).bitPattern,
            traits: _traits
        )
        if let cached = Self._customVerticalMetricsCache[key] {
            return cached
        }
        let paragraph = _CTParagraph(
            alignment: .natural,
            lineBreakMode: .byWordWrapping,
            numberOfLines: 1,
            lineSpacing: 0,
            minimumLineHeight: 0,
            maximumLineHeight: 0,
            lineHeightMultiple: 0,
            runs: [
                _CTTextRun(
                    text: "Hg",
                    fontFamily: _family,
                    fontSize: Double(_size),
                    fontWeight: Double(_weight),
                    fontTraits: _traits,
                    color: _CTParagraph.defaultColor,
                    kern: 0,
                    underlineStyle: 0,
                    strikethroughStyle: 0,
                    baselineOffset: 0
                )
            ]
        )
        guard let measured = paragraph.measure(maxWidth: 0), measured.height > 0, measured.firstBaseline > 0 else {
            return nil
        }
        let result = (ascent: CGFloat(measured.firstBaseline), descent: CGFloat(max(0, measured.height - measured.firstBaseline)))
        Self._customVerticalMetricsCache[key] = result
        return result
    }

    public var _ascent: CGFloat {
        _customVerticalMetrics?.ascent ?? (_CTSystemFontMetrics.ascender * _systemUnitScale)
    }

    public var _descent: CGFloat {
        _customVerticalMetrics?.descent ?? (_CTSystemFontMetrics.descender * _systemUnitScale)
    }

    public var _capHeight: CGFloat { _CTSystemFontMetrics.capHeight * _systemUnitScale }
    public var _xHeight: CGFloat { _CTSystemFontMetrics.xHeight * _systemUnitScale }
}

public func CTFontCreateWithName(_ name: String, _ size: CGFloat, _ matrix: UnsafeRawPointer?) -> CTFont {
    CTFont(_family: name, size: size, weight: 0, traits: 0)
}

public func CTFontCreateCopyWithAttributes(
    _ font: CTFont, _ size: CGFloat, _ matrix: UnsafeRawPointer?, _ attributes: AnyObject?
) -> CTFont {
    CTFont(_family: font._family, size: size > 0 ? size : font._size, weight: font._weight, traits: font._traits)
}

public func CTFontGetSize(_ font: CTFont) -> CGFloat { font._size }
public func CTFontCopyFamilyName(_ font: CTFont) -> String { font._family }
public func CTFontGetUnitsPerEm(_ font: CTFont) -> UInt32 { _CTSystemFontMetrics.unitsPerEm }

// Font-unit metrics are known for the system font only: registered fonts report no metrics
// through op_font_register (op_commit.h), so these describe the system face at the font's size.
public func CTFontGetAscent(_ font: CTFont) -> CGFloat { font._ascent }
public func CTFontGetDescent(_ font: CTFont) -> CGFloat { font._descent }
public func CTFontGetLeading(_ font: CTFont) -> CGFloat { 0 }
public func CTFontGetCapHeight(_ font: CTFont) -> CGFloat { font._capHeight }
public func CTFontGetXHeight(_ font: CTFont) -> CGFloat { font._xHeight }
