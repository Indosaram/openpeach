import Foundation

/// A color space identified by its Core Graphics name (`kCGColorSpace*`). Every color is resolved to
/// extended sRGB for the commit (op_commit.h, OP_VT_COLOR); see `CGColor.extendedSRGBComponents`.
public final class CGColorSpace: Equatable, Hashable, Sendable {
    public static let sRGB = "kCGColorSpaceSRGB"
    public static let extendedSRGB = "kCGColorSpaceExtendedSRGB"
    public static let linearSRGB = "kCGColorSpaceLinearSRGB"
    public static let extendedLinearSRGB = "kCGColorSpaceExtendedLinearSRGB"
    public static let displayP3 = "kCGColorSpaceDisplayP3"
    public static let extendedDisplayP3 = "kCGColorSpaceExtendedDisplayP3"
    public static let genericGrayGamma2_2 = "kCGColorSpaceGenericGrayGamma2_2"
    public static let extendedGray = "kCGColorSpaceExtendedGray"
    public static let linearGray = "kCGColorSpaceLinearGray"

    enum Model: Sendable {
        case rgb(primaries: Primaries, linear: Bool)
        case gray(transfer: GrayTransfer)
    }

    enum Primaries: Sendable { case sRGB, displayP3 }
    enum GrayTransfer: Sendable { case sRGB, gamma2_2, linear }

    public let name: String?
    let model: Model

    public init?(name: String) {
        switch name {
        case CGColorSpace.sRGB, CGColorSpace.extendedSRGB: model = .rgb(primaries: .sRGB, linear: false)
        case CGColorSpace.linearSRGB, CGColorSpace.extendedLinearSRGB: model = .rgb(primaries: .sRGB, linear: true)
        case CGColorSpace.displayP3, CGColorSpace.extendedDisplayP3: model = .rgb(primaries: .displayP3, linear: false)
        case CGColorSpace.genericGrayGamma2_2: model = .gray(transfer: .gamma2_2)
        case CGColorSpace.extendedGray: model = .gray(transfer: .sRGB)
        case CGColorSpace.linearGray: model = .gray(transfer: .linear)
        default: return nil
        }
        self.name = name
    }

    public var numberOfComponents: Int {
        switch model {
        case .rgb: return 3
        case .gray: return 1
        }
    }

    public static func == (lhs: CGColorSpace, rhs: CGColorSpace) -> Bool { lhs.name == rhs.name }
    public func hash(into hasher: inout Hasher) { hasher.combine(name) }

    static func named(_ name: String) -> CGColorSpace {
        guard let space = CGColorSpace(name: name) else { preconditionFailure("unknown color space \(name)") }
        return space
    }
}

public final class CGColor: Equatable, Hashable, Sendable {
    public let colorSpace: CGColorSpace?
    /// Color components followed by alpha, as given (CGColorGetComponents).
    public let components: [CGFloat]?

    public init?(colorSpace space: CGColorSpace, components: UnsafePointer<CGFloat>) {
        colorSpace = space
        self.components = Array(UnsafeBufferPointer(start: components, count: space.numberOfComponents + 1))
    }

    init(space: String, components: [CGFloat]) {
        colorSpace = CGColorSpace.named(space)
        self.components = components
    }

    /// Generic RGB in Apple's API. OpenPeach treats it as sRGB, the space UIKit colors use on iOS.
    public convenience init(red: CGFloat, green: CGFloat, blue: CGFloat, alpha: CGFloat) {
        self.init(space: CGColorSpace.sRGB, components: [red, green, blue, alpha])
    }
    public convenience init(srgbRed red: CGFloat, green: CGFloat, blue: CGFloat, alpha: CGFloat) {
        self.init(space: CGColorSpace.sRGB, components: [red, green, blue, alpha])
    }
    public convenience init(extendedSRGBRed red: CGFloat, green: CGFloat, blue: CGFloat, alpha: CGFloat) {
        self.init(space: CGColorSpace.extendedSRGB, components: [red, green, blue, alpha])
    }
    public convenience init(displayP3Red red: CGFloat, green: CGFloat, blue: CGFloat, alpha: CGFloat) {
        self.init(space: CGColorSpace.displayP3, components: [red, green, blue, alpha])
    }
    /// Generic Gray Gamma 2.2, as CGColorCreateGenericGray.
    public convenience init(gray: CGFloat, alpha: CGFloat) {
        self.init(space: CGColorSpace.genericGrayGamma2_2, components: [gray, alpha])
    }
    public convenience init(genericGrayGamma2_2Gray gray: CGFloat, alpha: CGFloat) {
        self.init(gray: gray, alpha: alpha)
    }
    public convenience init(extendedGray gray: CGFloat, alpha: CGFloat) {
        self.init(space: CGColorSpace.extendedGray, components: [gray, alpha])
    }

    public static let black = CGColor(gray: 0, alpha: 1)
    public static let white = CGColor(gray: 1, alpha: 1)
    public static let clear = CGColor(gray: 0, alpha: 0)

    public var numberOfComponents: Int { components?.count ?? 0 }
    public var alpha: CGFloat { components?.last ?? 0 }

    public func copy(alpha: CGFloat) -> CGColor? {
        guard let space = colorSpace?.name, var values = components, !values.isEmpty else { return nil }
        values[values.count - 1] = alpha
        return CGColor(space: space, components: values)
    }

    /// The color in extended sRGB as (r, g, b, a): the OP_VT_COLOR commit encoding.
    public var extendedSRGBComponents: [Double] {
        guard let space = colorSpace, let values = components?.map({ Double($0) }), values.count == space.numberOfComponents + 1 else {
            return [0, 0, 0, 0]
        }
        let alpha = values[values.count - 1]
        switch space.model {
        case .gray(let transfer):
            let gray: Double
            switch transfer {
            case .sRGB: gray = values[0]
            case .gamma2_2: gray = ColorMath.srgbEncode(ColorMath.signedPower(values[0], 2.2))
            case .linear: gray = ColorMath.srgbEncode(values[0])
            }
            return [gray, gray, gray, alpha]
        case .rgb(.sRGB, let linear):
            let rgb = Array(values[0..<3])
            return (linear ? rgb.map(ColorMath.srgbEncode) : rgb) + [alpha]
        case .rgb(.displayP3, let linear):
            let decoded = linear ? Array(values[0..<3]) : values[0..<3].map(ColorMath.srgbDecode)
            return ColorMath.multiply(ColorMath.displayP3ToSRGB, decoded).map(ColorMath.srgbEncode) + [alpha]
        }
    }

    public static func == (lhs: CGColor, rhs: CGColor) -> Bool {
        lhs.colorSpace == rhs.colorSpace && lhs.components == rhs.components
    }
    public func hash(into hasher: inout Hasher) {
        hasher.combine(colorSpace)
        hasher.combine(components)
    }
}

/// Colorimetry from the published standards, computed rather than tabulated:
/// - sRGB transfer function and primaries: IEC 61966-2-1:1999.
/// - Display P3: DCI-P3 primaries (SMPTE EG 432-1) with the D65 white point and the sRGB transfer
///   function, as Apple defines kCGColorSpaceDisplayP3.
/// - D65 white chromaticity (0.3127, 0.3290): CIE 15 / ITU-R BT.709.
/// Gray Gamma 2.2 is a pure power curve with exponent 2.2 (kCGColorSpaceGenericGrayGamma2_2).
enum ColorMath {
    typealias Matrix = [[Double]]

    static func signedPower(_ value: Double, _ exponent: Double) -> Double {
        value < 0 ? -pow(-value, exponent) : pow(value, exponent)
    }

    static func srgbDecode(_ value: Double) -> Double {
        let magnitude = abs(value)
        let linear = magnitude <= 0.04045 ? magnitude / 12.92 : pow((magnitude + 0.055) / 1.055, 2.4)
        return value < 0 ? -linear : linear
    }

    static func srgbEncode(_ value: Double) -> Double {
        if value == 0 || value == 1 || value == -1 { return value }
        let magnitude = abs(value)
        let encoded = magnitude <= 0.0031308 ? magnitude * 12.92 : 1.055 * pow(magnitude, 1 / 2.4) - 0.055
        return value < 0 ? -encoded : encoded
    }

    static let whiteD65 = (x: 0.3127, y: 0.3290)
    static let srgbPrimaries = [(x: 0.64, y: 0.33), (x: 0.30, y: 0.60), (x: 0.15, y: 0.06)]
    static let displayP3Primaries = [(x: 0.680, y: 0.320), (x: 0.265, y: 0.690), (x: 0.150, y: 0.060)]

    static let displayP3ToSRGB: Matrix = multiply(invert(rgbToXYZ(srgbPrimaries)), rgbToXYZ(displayP3Primaries))

    /// RGB -> XYZ for the given primaries and the D65 white (SMPTE RP 177 derivation).
    static func rgbToXYZ(_ primaries: [(x: Double, y: Double)]) -> Matrix {
        let columns = primaries.map { [$0.x / $0.y, 1, (1 - $0.x - $0.y) / $0.y] }
        let p: Matrix = (0..<3).map { row in columns.map { $0[row] } }
        let white = [whiteD65.x / whiteD65.y, 1, (1 - whiteD65.x - whiteD65.y) / whiteD65.y]
        let scale = multiply(invert(p), white)
        return p.map { row in (0..<3).map { row[$0] * scale[$0] } }
    }

    static func multiply(_ a: Matrix, _ b: Matrix) -> Matrix {
        (0..<3).map { i in (0..<3).map { j in (0..<3).reduce(0) { $0 + a[i][$1] * b[$1][j] } } }
    }

    static func multiply(_ a: Matrix, _ v: [Double]) -> [Double] {
        (0..<3).map { i in (0..<3).reduce(0) { $0 + a[i][$1] * v[$1] } }
    }

    static func invert(_ m: Matrix) -> Matrix {
        let det = m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
            - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
            + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
        let cofactor: Matrix = [
            [m[1][1] * m[2][2] - m[1][2] * m[2][1], m[0][2] * m[2][1] - m[0][1] * m[2][2], m[0][1] * m[1][2] - m[0][2] * m[1][1]],
            [m[1][2] * m[2][0] - m[1][0] * m[2][2], m[0][0] * m[2][2] - m[0][2] * m[2][0], m[0][2] * m[1][0] - m[0][0] * m[1][2]],
            [m[1][0] * m[2][1] - m[1][1] * m[2][0], m[0][1] * m[2][0] - m[0][0] * m[2][1], m[0][0] * m[1][1] - m[0][1] * m[1][0]],
        ]
        return cofactor.map { $0.map { $0 / det } }
    }
}
