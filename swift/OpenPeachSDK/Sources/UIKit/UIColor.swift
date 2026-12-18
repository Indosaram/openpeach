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

    public static func _openPeachRegisterNamedColor(_ name: String, color: UIColor) {
        _openPeachNamedColors[name] = color
    }

    public static func _openPeachResolveNamedColor(_ name: String) -> UIColor? {
        _openPeachNamedColors[name]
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
        guard let registered = Self._openPeachNamedColors[name] else { return nil }
        if let traitCollection {
            self.init(cgColor: registered.resolvedColor(with: traitCollection).cgColor)
        } else {
            self.init(dynamicProvider: { traits in
                registered.resolvedColor(with: traits)
            })
        }
    }

    private static func dynamic(light: UIColor, dark: UIColor) -> UIColor {
        UIColor { traits in
            traits.userInterfaceStyle == .dark ? dark : light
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

    public static func == (lhs: UIColor, rhs: UIColor) -> Bool {
        lhs.cgColor == rhs.cgColor
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(cgColor)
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

    public static let systemRed = dynamic(light: rgba(255, 56, 60), dark: rgba(255, 66, 69))
    public static let systemGreen = dynamic(light: rgba(52, 199, 89), dark: rgba(48, 209, 88))
    public static let systemBlue = dynamic(light: rgba(0, 136, 255), dark: rgba(0, 145, 255))
    public static let systemOrange = dynamic(light: rgba(255, 141, 40), dark: rgba(255, 146, 48))
    public static let systemYellow = dynamic(light: rgba(255, 204, 0), dark: rgba(255, 214, 10))
    public static let systemPink = dynamic(light: rgba(255, 45, 85), dark: rgba(255, 55, 95))
    public static let systemPurple = dynamic(light: rgba(203, 48, 224), dark: rgba(219, 52, 242))
    public static let systemTeal = dynamic(light: rgba(48, 176, 199), dark: rgba(64, 200, 224))
    public static let systemIndigo = dynamic(light: rgba(97, 85, 245), dark: rgba(109, 124, 255))
    public static let systemMint = dynamic(light: rgba(0, 199, 190), dark: rgba(99, 230, 226))
    public static let systemCyan = dynamic(light: rgba(50, 173, 230), dark: rgba(100, 210, 255))
    public static let systemBrown = dynamic(light: rgba(162, 132, 94), dark: rgba(172, 142, 104))

    public static let systemGray = dynamic(light: rgba(142, 142, 147), dark: rgba(142, 142, 147))
    public static let systemGray2 = dynamic(light: rgba(174, 174, 178), dark: rgba(99, 99, 102))
    public static let systemGray3 = dynamic(light: rgba(199, 199, 204), dark: rgba(72, 72, 74))
    public static let systemGray4 = dynamic(light: rgba(209, 209, 214), dark: rgba(58, 58, 60))
    public static let systemGray5 = dynamic(light: rgba(229, 229, 234), dark: rgba(44, 44, 46))
    public static let systemGray6 = dynamic(light: rgba(242, 242, 247), dark: rgba(28, 28, 30))

    // MARK: - Semantic UI Colors

    public static let label = dynamic(light: rgba(0, 0, 0, 1), dark: rgba(255, 255, 255, 1))
    public static let secondaryLabel = dynamic(light: rgba(60, 60, 67, 0.6), dark: rgba(235, 235, 245, 0.6))
    public static let tertiaryLabel = dynamic(light: rgba(60, 60, 67, 0.3), dark: rgba(235, 235, 245, 0.3))
    public static let quaternaryLabel = dynamic(light: rgba(60, 60, 67, 0.18), dark: rgba(235, 235, 245, 0.18))
    public static let placeholderText = dynamic(light: rgba(60, 60, 67, 0.3), dark: rgba(235, 235, 245, 0.3))
    public static let link = dynamic(light: rgba(0, 122, 255, 1), dark: rgba(9, 132, 255, 1))
    public static let separator = dynamic(light: rgba(60, 60, 67, 0.29), dark: rgba(84, 84, 88, 0.6))
    public static let opaqueSeparator = dynamic(light: rgba(198, 198, 200, 1), dark: rgba(56, 56, 58, 1))

    public static let systemBackground = dynamic(light: rgba(255, 255, 255, 1), dark: rgba(0, 0, 0, 1))
    public static let secondarySystemBackground = dynamic(light: rgba(242, 242, 247, 1), dark: rgba(28, 28, 30, 1))
    public static let tertiarySystemBackground = dynamic(light: rgba(255, 255, 255, 1), dark: rgba(44, 44, 46, 1))

    public static let systemGroupedBackground = dynamic(light: rgba(242, 242, 247, 1), dark: rgba(0, 0, 0, 1))
    public static let secondarySystemGroupedBackground = dynamic(light: rgba(255, 255, 255, 1), dark: rgba(28, 28, 30, 1))
    public static let tertiarySystemGroupedBackground = dynamic(light: rgba(242, 242, 247, 1), dark: rgba(44, 44, 46, 1))

    public static let systemFill = dynamic(light: rgba(120, 120, 128, 0.2), dark: rgba(120, 120, 128, 0.36))
    public static let secondarySystemFill = dynamic(light: rgba(120, 120, 128, 0.16), dark: rgba(120, 120, 128, 0.32))
    public static let tertiarySystemFill = dynamic(light: rgba(118, 118, 128, 0.12), dark: rgba(118, 118, 128, 0.24))
    public static let quaternarySystemFill = dynamic(light: rgba(116, 116, 128, 0.08), dark: rgba(118, 118, 128, 0.18))

    public static let tintColor = systemBlue
}
