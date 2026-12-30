// UITraitCollection subset for Phase 1: appearance, idiom, level, scale and size classes.
// Raw values are UIKit's (UIInterface.h, UIDevice.h, UITraitCollection.h).

import CoreGraphics

public enum UIUserInterfaceStyle: Int, Sendable {
    case unspecified = 0
    case light = 1
    case dark = 2
}

public enum UIUserInterfaceIdiom: Int, Sendable {
    case unspecified = -1
    case phone = 0
    case pad = 1
    case tv = 2
    case carPlay = 3
    case mac = 5
    case vision = 6
}

public struct UIMutableTraits: Sendable {
    public init() {}
}

public enum UIUserInterfaceLevel: Int, Sendable {
    case unspecified = -1
    case base = 0
    case elevated = 1
}

public enum UIAccessibilityContrast: Int, Sendable {
    case unspecified = -1
    case normal = 0
    case high = 1
}

public enum UIUserInterfaceSizeClass: Int, Sendable {
    case unspecified = 0
    case compact = 1
    case regular = 2
}

public final class UITraitCollection: Equatable, Hashable, @unchecked Sendable {
    public let userInterfaceStyle: UIUserInterfaceStyle
    public let userInterfaceIdiom: UIUserInterfaceIdiom
    public let userInterfaceLevel: UIUserInterfaceLevel
    public let displayScale: CGFloat
    public let horizontalSizeClass: UIUserInterfaceSizeClass
    public let verticalSizeClass: UIUserInterfaceSizeClass
    public let accessibilityContrast: UIAccessibilityContrast

    public convenience init() {
        self.init(
            style: .unspecified, idiom: .unspecified, level: .unspecified, scale: 0,
            horizontal: .unspecified, vertical: .unspecified
        )
    }

    public convenience init(userInterfaceStyle: UIUserInterfaceStyle) {
        self.init(
            style: userInterfaceStyle, idiom: .unspecified, level: .unspecified, scale: 0,
            horizontal: .unspecified, vertical: .unspecified
        )
    }

    public convenience init(userInterfaceIdiom: UIUserInterfaceIdiom) {
        self.init(
            style: .unspecified, idiom: userInterfaceIdiom, level: .unspecified, scale: 0,
            horizontal: .unspecified, vertical: .unspecified
        )
    }

    public convenience init(userInterfaceLevel: UIUserInterfaceLevel) {
        self.init(
            style: .unspecified, idiom: .unspecified, level: userInterfaceLevel, scale: 0,
            horizontal: .unspecified, vertical: .unspecified
        )
    }

    public convenience init(displayScale: CGFloat) {
        self.init(
            style: .unspecified, idiom: .unspecified, level: .unspecified, scale: displayScale,
            horizontal: .unspecified, vertical: .unspecified
        )
    }

    public convenience init(horizontalSizeClass: UIUserInterfaceSizeClass) {
        self.init(
            style: .unspecified, idiom: .unspecified, level: .unspecified, scale: 0,
            horizontal: horizontalSizeClass, vertical: .unspecified
        )
    }

    public convenience init(verticalSizeClass: UIUserInterfaceSizeClass) {
        self.init(
            style: .unspecified, idiom: .unspecified, level: .unspecified, scale: 0,
            horizontal: .unspecified, vertical: verticalSizeClass
        )
    }

    public convenience init(accessibilityContrast: UIAccessibilityContrast) {
        self.init(
            style: .unspecified, idiom: .unspecified, level: .unspecified, scale: 0,
            horizontal: .unspecified, vertical: .unspecified, contrast: accessibilityContrast
        )
    }

    /// Later collections override the specified traits of earlier ones, as in UIKit.
    public convenience init(traitsFrom collections: [UITraitCollection]) {
        var style = UIUserInterfaceStyle.unspecified
        var idiom = UIUserInterfaceIdiom.unspecified
        var level = UIUserInterfaceLevel.unspecified
        var scale: CGFloat = 0
        var horizontal = UIUserInterfaceSizeClass.unspecified
        var vertical = UIUserInterfaceSizeClass.unspecified
        var contrast = UIAccessibilityContrast.unspecified
        for collection in collections {
            if collection.userInterfaceStyle != .unspecified { style = collection.userInterfaceStyle }
            if collection.userInterfaceIdiom != .unspecified { idiom = collection.userInterfaceIdiom }
            if collection.userInterfaceLevel != .unspecified { level = collection.userInterfaceLevel }
            if collection.displayScale != 0 { scale = collection.displayScale }
            if collection.horizontalSizeClass != .unspecified { horizontal = collection.horizontalSizeClass }
            if collection.verticalSizeClass != .unspecified { vertical = collection.verticalSizeClass }
            if collection.accessibilityContrast != .unspecified { contrast = collection.accessibilityContrast }
        }
        self.init(
            style: style, idiom: idiom, level: level, scale: scale, horizontal: horizontal, vertical: vertical, contrast: contrast)
    }

    init(
        style: UIUserInterfaceStyle, idiom: UIUserInterfaceIdiom, level: UIUserInterfaceLevel, scale: CGFloat,
        horizontal: UIUserInterfaceSizeClass, vertical: UIUserInterfaceSizeClass,
        contrast: UIAccessibilityContrast = .unspecified
    ) {
        userInterfaceStyle = style
        userInterfaceIdiom = idiom
        userInterfaceLevel = level
        displayScale = scale
        horizontalSizeClass = horizontal
        verticalSizeClass = vertical
        accessibilityContrast = contrast
    }

    public func containsTraits(in collection: UITraitCollection?) -> Bool {
        guard let collection else { return true }
        return (collection.userInterfaceStyle == .unspecified || collection.userInterfaceStyle == userInterfaceStyle)
            && (collection.userInterfaceIdiom == .unspecified || collection.userInterfaceIdiom == userInterfaceIdiom)
            && (collection.userInterfaceLevel == .unspecified || collection.userInterfaceLevel == userInterfaceLevel)
            && (collection.displayScale == 0 || collection.displayScale == displayScale)
            && (collection.horizontalSizeClass == .unspecified || collection.horizontalSizeClass == horizontalSizeClass)
            && (collection.verticalSizeClass == .unspecified || collection.verticalSizeClass == verticalSizeClass)
            && (collection.accessibilityContrast == .unspecified || collection.accessibilityContrast == accessibilityContrast)
    }

    /// Dynamic colors resolve from style, level and contrast only.
    public func hasDifferentColorAppearance(comparedTo other: UITraitCollection?) -> Bool {
        guard let other else { return true }
        return userInterfaceStyle != other.userInterfaceStyle || userInterfaceLevel != other.userInterfaceLevel
            || accessibilityContrast != other.accessibilityContrast
    }

    nonisolated(unsafe) private static var currentStack: [UITraitCollection] = []
    nonisolated(unsafe) private static var fallback = UITraitCollection()

    /// The collection dynamic colors resolve against outside an explicit resolve; UIKit sets it
    /// around layout, drawing and trait-change callbacks.
    public static var current: UITraitCollection {
        get { currentStack.last ?? fallback }
        set {
            if currentStack.isEmpty { fallback = newValue } else { currentStack[currentStack.count - 1] = newValue }
        }
    }

    public func performAsCurrent(_ actions: () throws -> Void) rethrows {
        UITraitCollection.currentStack.append(self)
        defer { UITraitCollection.currentStack.removeLast() }
        try actions()
    }

    public static func == (lhs: UITraitCollection, rhs: UITraitCollection) -> Bool {
        lhs.userInterfaceStyle == rhs.userInterfaceStyle && lhs.userInterfaceIdiom == rhs.userInterfaceIdiom
            && lhs.userInterfaceLevel == rhs.userInterfaceLevel && lhs.displayScale == rhs.displayScale
            && lhs.horizontalSizeClass == rhs.horizontalSizeClass && lhs.verticalSizeClass == rhs.verticalSizeClass
            && lhs.accessibilityContrast == rhs.accessibilityContrast
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(userInterfaceStyle)
        hasher.combine(userInterfaceIdiom)
        hasher.combine(userInterfaceLevel)
        hasher.combine(displayScale)
        hasher.combine(horizontalSizeClass)
        hasher.combine(verticalSizeClass)
        hasher.combine(accessibilityContrast)
    }
}

@MainActor
public protocol UITraitEnvironment: AnyObject {
    var traitCollection: UITraitCollection { get }
    func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?)
}
