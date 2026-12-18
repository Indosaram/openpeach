// OpenPeach Phase B Embedded UIKit
// Lightweight value-type UIKit subset (UIColor, UIFont, UIEdgeInsets, UIScreen)
// with zero Objective-C runtime, zero UIViewController, and direct SwiftUI.Color interop.

import OpenPeachCommit
import SwiftUI

public typealias CGFloat = SwiftUI.CGFloat
public typealias CGPoint = SwiftUI.CGPoint
public typealias CGSize = SwiftUI.CGSize
public typealias CGRect = SwiftUI.CGRect

// MARK: - UIColor

public struct UIColor: Sendable, Equatable {
    public let light: _RGBA
    public let dark: _RGBA

    public init(red: CGFloat, green: CGFloat, blue: CGFloat, alpha: CGFloat = 1.0) {
        let c = _RGBA(red, green, blue, alpha)
        self.light = c
        self.dark = c
    }

    public init(white: CGFloat, alpha: CGFloat = 1.0) {
        let c = _RGBA(white, white, white, alpha)
        self.light = c
        self.dark = c
    }

    internal init(light: _RGBA, dark: _RGBA) {
        self.light = light
        self.dark = dark
    }

    public func withAlphaComponent(_ alpha: CGFloat) -> UIColor {
        UIColor(
            light: _RGBA(light.r, light.g, light.b, alpha),
            dark: _RGBA(dark.r, dark.g, dark.b, alpha)
        )
    }

    public static func == (lhs: UIColor, rhs: UIColor) -> Bool {
        lhs.light.r == rhs.light.r &&
        lhs.light.g == rhs.light.g &&
        lhs.light.b == rhs.light.b &&
        lhs.light.a == rhs.light.a &&
        lhs.dark.r == rhs.dark.r &&
        lhs.dark.g == rhs.dark.g &&
        lhs.dark.b == rhs.dark.b &&
        lhs.dark.a == rhs.dark.a
    }

    private static func rgba(_ r: Double, _ g: Double, _ b: Double, _ a: Double = 1.0) -> _RGBA {
        _RGBA(r / 255.0, g / 255.0, b / 255.0, a)
    }

    public static let red = UIColor(red: 1, green: 0, blue: 0, alpha: 1)
    public static let green = UIColor(red: 0, green: 1, blue: 0, alpha: 1)
    public static let blue = UIColor(red: 0, green: 0, blue: 1, alpha: 1)
    public static let orange = UIColor(red: 1, green: 0.5, blue: 0, alpha: 1)
    public static let yellow = UIColor(red: 1, green: 1, blue: 0, alpha: 1)
    public static let purple = UIColor(red: 0.5, green: 0, blue: 0.5, alpha: 1)
    public static let brown = UIColor(red: 0.6, green: 0.4, blue: 0.2, alpha: 1)
    public static let cyan = UIColor(red: 0, green: 1, blue: 1, alpha: 1)
    public static let gray = UIColor(white: 0.5, alpha: 1)
    public static let lightGray = UIColor(white: 0.667, alpha: 1)
    public static let darkGray = UIColor(white: 0.333, alpha: 1)
    public static let white = UIColor(white: 1, alpha: 1)
    public static let black = UIColor(white: 0, alpha: 1)
    public static let clear = UIColor(white: 0, alpha: 0)

    public static let systemRed = UIColor(light: rgba(255, 59, 48), dark: rgba(255, 69, 58))
    public static let systemOrange = UIColor(light: rgba(255, 149, 0), dark: rgba(255, 159, 10))
    public static let systemYellow = UIColor(light: rgba(255, 204, 0), dark: rgba(255, 214, 10))
    public static let systemGreen = UIColor(light: rgba(52, 199, 89), dark: rgba(48, 209, 88))
    public static let systemMint = UIColor(light: rgba(0, 199, 190), dark: rgba(99, 230, 226))
    public static let systemTeal = UIColor(light: rgba(48, 176, 199), dark: rgba(64, 200, 224))
    public static let systemCyan = UIColor(light: rgba(50, 173, 230), dark: rgba(100, 210, 255))
    public static let systemBlue = UIColor(light: rgba(0, 122, 255), dark: rgba(10, 132, 255))
    public static let systemIndigo = UIColor(light: rgba(88, 86, 214), dark: rgba(94, 92, 230))
    public static let systemPurple = UIColor(light: rgba(175, 82, 222), dark: rgba(191, 90, 242))
    public static let systemPink = UIColor(light: rgba(255, 45, 85), dark: rgba(255, 55, 95))
    public static let systemBrown = UIColor(light: rgba(162, 132, 94), dark: rgba(172, 142, 104))
    public static let systemGray = UIColor(light: rgba(142, 142, 147), dark: rgba(142, 142, 147))
    public static let systemGray2 = UIColor(light: rgba(174, 174, 178), dark: rgba(99, 99, 102))
    public static let systemGray3 = UIColor(light: rgba(199, 199, 204), dark: rgba(72, 72, 74))
    public static let systemGray4 = UIColor(light: rgba(209, 209, 214), dark: rgba(58, 58, 60))
    public static let systemGray5 = UIColor(light: rgba(229, 229, 234), dark: rgba(44, 44, 46))
    public static let systemGray6 = UIColor(light: rgba(242, 242, 247), dark: rgba(28, 28, 30))

    public static let label = UIColor(light: rgba(0, 0, 0), dark: rgba(255, 255, 255))
    public static let secondaryLabel = UIColor(light: rgba(60, 60, 67, 0.6), dark: rgba(235, 235, 245, 0.6))
    public static let tertiaryLabel = UIColor(light: rgba(60, 60, 67, 0.3), dark: rgba(235, 235, 245, 0.3))
    public static let systemBackground = UIColor(light: rgba(255, 255, 255), dark: rgba(0, 0, 0))
    public static let secondarySystemBackground = UIColor(light: rgba(242, 242, 247), dark: rgba(28, 28, 30))
    public static let tertiarySystemBackground = UIColor(light: rgba(255, 255, 255), dark: rgba(44, 44, 46))
    public static let separator = UIColor(light: rgba(60, 60, 67, 0.29), dark: rgba(84, 84, 88, 0.6))
}

// MARK: - SwiftUI.Color(uiColor:) Interop

extension Color {
    public init(uiColor: UIColor) {
        self.init(light: uiColor.light, dark: uiColor.dark)
    }
}

// MARK: - UIFont

public struct UIFont: Sendable, Equatable {
    public struct Weight: Sendable, Equatable {
        public let rawValue: CGFloat
        public init(_ rawValue: CGFloat) { self.rawValue = rawValue }

        public static let ultraLight = Weight(-0.8)
        public static let thin = Weight(-0.6)
        public static let light = Weight(-0.4)
        public static let regular = Weight(0.0)
        public static let medium = Weight(0.23)
        public static let semibold = Weight(0.3)
        public static let bold = Weight(0.4)
        public static let heavy = Weight(0.56)
        public static let black = Weight(0.62)
    }

    public let pointSize: CGFloat
    public let weight: Weight
    public let familyName: String

    public init(pointSize: CGFloat, weight: Weight = .regular, familyName: String = "") {
        self.pointSize = pointSize
        self.weight = weight
        self.familyName = familyName
    }

    public static func systemFont(ofSize fontSize: CGFloat, weight: Weight = .regular) -> UIFont {
        UIFont(pointSize: fontSize, weight: weight, familyName: "")
    }

    public static func boldSystemFont(ofSize fontSize: CGFloat) -> UIFont {
        UIFont(pointSize: fontSize, weight: .bold, familyName: "")
    }

    public static func monospacedSystemFont(ofSize fontSize: CGFloat, weight: Weight) -> UIFont {
        UIFont(pointSize: fontSize, weight: weight, familyName: "SF Mono")
    }
}

// MARK: - UIEdgeInsets

public struct UIEdgeInsets: Sendable, Equatable {
    public var top: CGFloat
    public var left: CGFloat
    public var bottom: CGFloat
    public var right: CGFloat

    public static let zero = UIEdgeInsets(top: 0, left: 0, bottom: 0, right: 0)

    public init(top: CGFloat = 0, left: CGFloat = 0, bottom: CGFloat = 0, right: CGFloat = 0) {
        self.top = top
        self.left = left
        self.bottom = bottom
        self.right = right
    }
}

// MARK: - UIScreen

public struct UIScreen: Sendable {
    public static let main = UIScreen()

    public init() {}

    public var bounds: CGRect {
        var metrics = op_screen_metrics_t()
        let status = op_screen_metrics(&metrics)
        let w = (status == OP_STATUS_OK && metrics.width > 0) ? metrics.width : 393.0
        let h = (status == OP_STATUS_OK && metrics.height > 0) ? metrics.height : 852.0
        return CGRect(x: 0, y: 0, width: w, height: h)
    }

    public var scale: CGFloat {
        var metrics = op_screen_metrics_t()
        let status = op_screen_metrics(&metrics)
        return (status == OP_STATUS_OK && metrics.scale > 0) ? metrics.scale : 3.0
    }
}
