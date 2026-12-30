import CoreGraphics
import CoreText
import Foundation

/// Clean-room UIColor supporting fixed sRGB/Display P3 colors and dynamic `UITraitCollection` colors.
open class UIColor: Equatable, Hashable, @unchecked Sendable, _CTTextColor {
    private enum Storage: Sendable {
        case fixed(CGColor)
        case dynamic(@Sendable (UITraitCollection) -> UIColor)
    }

    private let storage: Storage

    public init(red: CGFloat, green: CGFloat, blue: CGFloat, alpha: CGFloat) {
        self.storage = .fixed(CGColor(srgbRed: red, green: green, blue: blue, alpha: alpha))
    }

    public init(white: CGFloat, alpha: CGFloat) {
        self.storage = .fixed(CGColor(srgbRed: white, green: white, blue: white, alpha: alpha))
    }

    public init(hue: CGFloat, saturation: CGFloat, brightness: CGFloat, alpha: CGFloat) {
        let h = ((hue.truncatingRemainder(dividingBy: 1)) + 1).truncatingRemainder(dividingBy: 1) * 6
        let s = max(0, min(1, saturation))
        let v = max(0, min(1, brightness))
        let c = v * s
        let x = c * (1 - abs(h.truncatingRemainder(dividingBy: 2) - 1))
        let m = v - c
        let (r1, g1, b1): (CGFloat, CGFloat, CGFloat)
        switch h {
        case 0..<1: (r1, g1, b1) = (c, x, 0)
        case 1..<2: (r1, g1, b1) = (x, c, 0)
        case 2..<3: (r1, g1, b1) = (0, c, x)
        case 3..<4: (r1, g1, b1) = (0, x, c)
        case 4..<5: (r1, g1, b1) = (x, 0, c)
        default: (r1, g1, b1) = (c, 0, x)
        }
        self.storage = .fixed(CGColor(srgbRed: r1 + m, green: g1 + m, blue: b1 + m, alpha: alpha))
    }

    public init(displayP3Red: CGFloat, green: CGFloat, blue: CGFloat, alpha: CGFloat) {
        self.storage = .fixed(CGColor(displayP3Red: displayP3Red, green: green, blue: blue, alpha: alpha))
    }

    public init(cgColor: CGColor) {
        self.storage = .fixed(cgColor)
    }

    public init(dynamicProvider: @escaping @Sendable (UITraitCollection) -> UIColor) {
        self.storage = .dynamic(dynamicProvider)
    }

    // MARK: - Asset Catalog Named Colors

    private nonisolated(unsafe) static var _openPeachNamedColors: [String: UIColor] = [:]
    /// Colors registered since the last lookup. Asset catalogs register before `main`, when the runtime may not
    /// have its hash seed yet, so a name put into a dictionary then would not be found later.
    private nonisolated(unsafe) static var _openPeachNewNamedColors: [(name: String, color: UIColor)] = []

    public static func _openPeachRegisterNamedColor(_ name: String, color: UIColor) {
        _openPeachNewNamedColors.append((name, color))
    }

    public static func _openPeachResolveNamedColor(_ name: String) -> UIColor? {
        for new in _openPeachNewNamedColors { _openPeachNamedColors[new.name] = new.color }
        _openPeachNewNamedColors.removeAll()
        return _openPeachNamedColors[name]
    }

    public convenience init?(named name: String) {
        self.init(named: name, in: nil, compatibleWith: nil)
    }

    public convenience init?(
        named name: String,
        in bundle: Bundle?,
        compatibleWith traitCollection: UITraitCollection?
    ) {
        _ = bundle
        guard let registered = Self._openPeachResolveNamedColor(name) else { return nil }
        if let traitCollection {
            self.init(cgColor: registered.resolvedColor(with: traitCollection).cgColor)
        } else {
            self.init(dynamicProvider: { traits in
                registered.resolvedColor(with: traits)
            })
        }
    }

    /// `raised` is for the elevated level, that of sheets, where only dark backgrounds differ.
    private static func dynamic(
        light: UIColor, dark: UIColor, highLight: UIColor? = nil, highDark: UIColor? = nil, raised: UIColor? = nil,
        highRaised: UIColor? = nil
    ) -> UIColor {
        UIColor { traits in
            let isHigh = traits.accessibilityContrast == .high
            guard traits.userInterfaceStyle == .dark else { return isHigh ? highLight ?? light : light }
            if traits.userInterfaceLevel == .elevated, let raised { return isHigh ? highRaised ?? raised : raised }
            return isHigh ? highDark ?? dark : dark
        }
    }

    private static func rgba(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1) -> UIColor {
        UIColor(red: r / 255, green: g / 255, blue: b / 255, alpha: a)
    }

    // MARK: - Resolution & Components

    open func resolvedColor(with traitCollection: UITraitCollection) -> UIColor {
        switch storage {
        case .fixed:
            return self
        case .dynamic(let provider):
            return provider(traitCollection).resolvedColor(with: traitCollection)
        }
    }

    open var cgColor: CGColor {
        switch storage {
        case .fixed(let color):
            return color
        case .dynamic(let provider):
            return provider(UITraitCollection.current).resolvedColor(with: UITraitCollection.current).cgColor
        }
    }

    open func withAlphaComponent(_ alpha: CGFloat) -> UIColor {
        switch storage {
        case .fixed(let color):
            return UIColor(cgColor: color.copy(alpha: alpha) ?? color)
        case .dynamic(let provider):
            return UIColor { traits in
                provider(traits).withAlphaComponent(alpha)
            }
        }
    }

    @discardableResult
    open func getRed(
        _ red: UnsafeMutablePointer<CGFloat>?,
        green: UnsafeMutablePointer<CGFloat>?,
        blue: UnsafeMutablePointer<CGFloat>?,
        alpha: UnsafeMutablePointer<CGFloat>?
    ) -> Bool {
        let comps = cgColor.extendedSRGBComponents
        guard comps.count == 4 else { return false }
        red?.pointee = CGFloat(comps[0])
        green?.pointee = CGFloat(comps[1])
        blue?.pointee = CGFloat(comps[2])
        alpha?.pointee = CGFloat(comps[3])
        return true
    }

    @discardableResult
    open func getWhite(_ white: UnsafeMutablePointer<CGFloat>?, alpha: UnsafeMutablePointer<CGFloat>?) -> Bool {
        let comps = cgColor.extendedSRGBComponents
        guard comps.count == 4 else { return false }
        white?.pointee = CGFloat((comps[0] + comps[1] + comps[2]) / 3)
        alpha?.pointee = CGFloat(comps[3])
        return true
    }

    public var _ctRGBA: (red: Double, green: Double, blue: Double, alpha: Double) {
        let comps = cgColor.extendedSRGBComponents
        return (comps[0], comps[1], comps[2], comps[3])
    }

    // MARK: - Equatable & Hashable

    /// Every appearance a system color has a value for.
    private static let appearances = [UIUserInterfaceStyle.light, .dark].flatMap { style in
        [UIAccessibilityContrast.normal, .high].flatMap { contrast in
            [UIUserInterfaceLevel.base, .elevated].map { level in
                UITraitCollection(
                    style: style, idiom: .phone, level: level, scale: 0, horizontal: .unspecified, vertical: .unspecified,
                    contrast: contrast)
            }
        }
    }

    /// As with Apple's, `label` is never `black`, whatever the current appearance is: whoever compares before
    /// setting a color would otherwise keep one that does not follow the style.
    public static func == (lhs: UIColor, rhs: UIColor) -> Bool {
        if lhs === rhs { return true }
        if case .fixed(let one) = lhs.storage, case .fixed(let other) = rhs.storage { return one == other }
        return appearances.allSatisfy { lhs.resolvedColor(with: $0).cgColor == rhs.resolvedColor(with: $0).cgColor }
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(resolvedColor(with: Self.appearances[0]).cgColor)
    }

    // MARK: - Fixed Standard Colors

    public static let black = UIColor(white: 0, alpha: 1)
    public static let darkGray = UIColor(white: 1.0 / 3.0, alpha: 1)
    public static let lightGray = UIColor(white: 2.0 / 3.0, alpha: 1)
    public static let white = UIColor(white: 1, alpha: 1)
    public static let gray = UIColor(white: 0.5, alpha: 1)
    public static let red = UIColor(red: 1, green: 0, blue: 0, alpha: 1)
    public static let green = UIColor(red: 0, green: 1, blue: 0, alpha: 1)
    public static let blue = UIColor(red: 0, green: 0, blue: 1, alpha: 1)
    public static let cyan = UIColor(red: 0, green: 1, blue: 1, alpha: 1)
    public static let yellow = UIColor(red: 1, green: 1, blue: 0, alpha: 1)
    public static let magenta = UIColor(red: 1, green: 0, blue: 1, alpha: 1)
    public static let orange = UIColor(red: 1, green: 0.5, blue: 0, alpha: 1)
    public static let purple = UIColor(red: 0.5, green: 0, blue: 0.5, alpha: 1)
    public static let brown = UIColor(red: 0.6, green: 0.4, blue: 0.2, alpha: 1)
    public static let clear = UIColor(white: 0, alpha: 0)

    // MARK: - Dynamic iOS System Colors

    // Read from Apple's UIKit in the iOS 27.2 runtime (24B8117) for each style, contrast and level; P3 and sRGB
    // screens get the same ones. The 72 published for systemRed ... systemGray6 agree with it (Human Interface
    // Guidelines, Color: https://developer.apple.com/design/human-interface-guidelines/color).

    public static let systemRed = dynamic(
        light: rgba(255, 56, 60), dark: rgba(255, 66, 69),
        highLight: rgba(233, 21, 45), highDark: rgba(255, 97, 101))
    public static let systemGreen = dynamic(
        light: rgba(52, 199, 89), dark: rgba(48, 209, 88),
        highLight: rgba(0, 137, 50), highDark: rgba(74, 217, 104))
    public static let systemBlue = dynamic(
        light: rgba(0, 136, 255), dark: rgba(0, 145, 255),
        highLight: rgba(30, 110, 244), highDark: rgba(92, 184, 255))
    public static let systemOrange = dynamic(
        light: rgba(255, 141, 40), dark: rgba(255, 146, 48),
        highLight: rgba(197, 83, 0), highDark: rgba(255, 160, 86))
    public static let systemYellow = dynamic(
        light: rgba(255, 204, 0), dark: rgba(255, 214, 0),
        highLight: rgba(161, 106, 0), highDark: rgba(254, 223, 67))
    public static let systemPink = dynamic(
        light: rgba(255, 45, 85), dark: rgba(255, 55, 95),
        highLight: rgba(231, 18, 77), highDark: rgba(255, 138, 196))
    public static let systemPurple = dynamic(
        light: rgba(203, 48, 224), dark: rgba(219, 52, 242),
        highLight: rgba(176, 47, 194), highDark: rgba(234, 141, 255))
    public static let systemTeal = dynamic(
        light: rgba(0, 195, 208), dark: rgba(0, 210, 224),
        highLight: rgba(0, 129, 152), highDark: rgba(59, 221, 236))
    public static let systemIndigo = dynamic(
        light: rgba(97, 85, 245), dark: rgba(109, 124, 255),
        highLight: rgba(86, 74, 222), highDark: rgba(167, 170, 255))
    public static let systemMint = dynamic(
        light: rgba(0, 200, 179), dark: rgba(0, 218, 195),
        highLight: rgba(0, 133, 117), highDark: rgba(84, 223, 203))
    public static let systemCyan = dynamic(
        light: rgba(0, 192, 232), dark: rgba(60, 211, 254),
        highLight: rgba(0, 126, 174), highDark: rgba(109, 217, 255))
    public static let systemBrown = dynamic(
        light: rgba(172, 127, 94), dark: rgba(183, 138, 102),
        highLight: rgba(149, 109, 81), highDark: rgba(219, 166, 121))

    public static let systemGray = dynamic(
        light: rgba(142, 142, 147), dark: rgba(142, 142, 147),
        highLight: rgba(108, 108, 112), highDark: rgba(174, 174, 178))
    public static let systemGray2 = dynamic(
        light: rgba(174, 174, 178), dark: rgba(99, 99, 102),
        highLight: rgba(142, 142, 147), highDark: rgba(124, 124, 128))
    public static let systemGray3 = dynamic(
        light: rgba(199, 199, 204), dark: rgba(72, 72, 74),
        highLight: rgba(174, 174, 178), highDark: rgba(84, 84, 86))
    public static let systemGray4 = dynamic(
        light: rgba(209, 209, 214), dark: rgba(58, 58, 60),
        highLight: rgba(188, 188, 192), highDark: rgba(68, 68, 70))
    public static let systemGray5 = dynamic(
        light: rgba(229, 229, 234), dark: rgba(44, 44, 46),
        highLight: rgba(216, 216, 220), highDark: rgba(54, 54, 56))
    public static let systemGray6 = dynamic(
        light: rgba(242, 242, 247), dark: rgba(28, 28, 30),
        highLight: rgba(235, 235, 240), highDark: rgba(36, 36, 38))

    // MARK: - Semantic UI Colors

    public static let label = dynamic(light: rgba(0, 0, 0), dark: rgba(255, 255, 255))
    public static let secondaryLabel = dynamic(
        light: rgba(60, 60, 67, 0.6), dark: rgba(235, 235, 245, 0.6),
        highLight: rgba(60, 60, 67, 0.8), highDark: rgba(235, 235, 245, 178 / 255))
    public static let tertiaryLabel = dynamic(
        light: rgba(60, 60, 67, 76 / 255), dark: rgba(235, 235, 245, 76 / 255),
        highLight: rgba(60, 60, 67, 178 / 255), highDark: rgba(235, 235, 245, 140 / 255))
    public static let quaternaryLabel = dynamic(
        light: rgba(60, 60, 67, 45 / 255), dark: rgba(235, 235, 245, 40 / 255),
        highLight: rgba(60, 60, 67, 140 / 255), highDark: rgba(235, 235, 245, 0.4))
    public static let placeholderText = dynamic(
        light: rgba(60, 60, 67, 76 / 255), dark: rgba(235, 235, 245, 76 / 255),
        highLight: rgba(60, 60, 67, 178 / 255), highDark: rgba(235, 235, 245, 140 / 255))
    public static let link = dynamic(light: rgba(0, 122, 255), dark: rgba(9, 132, 255))
    public static let separator = dynamic(light: rgba(60, 60, 67, 0.12), dark: rgba(84, 84, 88, 0.5))
    public static let opaqueSeparator = dynamic(light: rgba(231, 231, 232), dark: rgba(42, 42, 44))
    public static let lightText = rgba(255, 255, 255, 0.6)
    public static let darkText = rgba(0, 0, 0)

    public static let systemBackground = dynamic(
        light: rgba(255, 255, 255), dark: rgba(0, 0, 0),
        raised: rgba(28, 28, 30), highRaised: rgba(36, 36, 38))
    public static let secondarySystemBackground = dynamic(
        light: rgba(242, 242, 247), dark: rgba(28, 28, 30),
        highLight: rgba(235, 235, 240), highDark: rgba(36, 36, 38), raised: rgba(44, 44, 46), highRaised: rgba(54, 54, 56))
    public static let tertiarySystemBackground = dynamic(
        light: rgba(255, 255, 255), dark: rgba(44, 44, 46),
        highLight: rgba(255, 255, 255), highDark: rgba(54, 54, 56), raised: rgba(58, 58, 60), highRaised: rgba(68, 68, 70))

    public static let systemGroupedBackground = dynamic(
        light: rgba(242, 242, 247), dark: rgba(0, 0, 0),
        highLight: rgba(235, 235, 240), highDark: rgba(0, 0, 0), raised: rgba(28, 28, 30), highRaised: rgba(36, 36, 38))
    public static let secondarySystemGroupedBackground = dynamic(
        light: rgba(255, 255, 255), dark: rgba(28, 28, 30),
        highLight: rgba(255, 255, 255), highDark: rgba(36, 36, 38), raised: rgba(44, 44, 46), highRaised: rgba(54, 54, 56))
    public static let tertiarySystemGroupedBackground = dynamic(
        light: rgba(242, 242, 247), dark: rgba(44, 44, 46),
        highLight: rgba(235, 235, 240), highDark: rgba(54, 54, 56), raised: rgba(58, 58, 60), highRaised: rgba(68, 68, 70))

    public static let systemFill = dynamic(
        light: rgba(120, 120, 128, 0.2), dark: rgba(120, 120, 128, 0.36),
        highLight: rgba(120, 120, 128, 0.28), highDark: rgba(120, 120, 128, 0.44))
    public static let secondarySystemFill = dynamic(
        light: rgba(120, 120, 128, 0.16), dark: rgba(120, 120, 128, 0.32),
        highLight: rgba(120, 120, 128, 0.24), highDark: rgba(120, 120, 128, 0.4))
    public static let tertiarySystemFill = dynamic(
        light: rgba(118, 118, 128, 0.12), dark: rgba(118, 118, 128, 0.24),
        highLight: rgba(118, 118, 128, 0.2), highDark: rgba(118, 118, 128, 0.32))
    public static let quaternarySystemFill = dynamic(
        light: rgba(116, 116, 128, 0.08), dark: rgba(118, 118, 128, 0.18),
        highLight: rgba(116, 116, 128, 0.16), highDark: rgba(118, 118, 128, 0.26))

    public static let tintColor = systemBlue
}
