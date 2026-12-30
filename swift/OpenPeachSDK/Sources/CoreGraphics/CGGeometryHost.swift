// Swift API for the CGPoint/CGSize/CGRect C structs on a Darwin host (`swift test` only).
// This module shadows Apple's CoreGraphics overlay, so its extensions are missing there; on wasm
// swift-corelibs-foundation already declares all of this, which is why the file is host-only.
// Semantics follow Apple's CGGeometry documentation (CGRectStandardize, CGRectIntegral, ...).
#if canImport(Darwin)
import Foundation

extension CGPoint: @retroactive Equatable {
    public static var zero: CGPoint { CGPoint(x: 0, y: 0) }
    public init(x: Int, y: Int) { self.init(x: CGFloat(x), y: CGFloat(y)) }
    public init(x: Double, y: Double) { self.init(x: CGFloat(x), y: CGFloat(y)) }
    public static func == (lhs: CGPoint, rhs: CGPoint) -> Bool { lhs.x == rhs.x && lhs.y == rhs.y }
}

extension CGSize: @retroactive Equatable {
    public static var zero: CGSize { CGSize(width: 0, height: 0) }
    public init(width: Int, height: Int) { self.init(width: CGFloat(width), height: CGFloat(height)) }
    public init(width: Double, height: Double) { self.init(width: CGFloat(width), height: CGFloat(height)) }
    public static func == (lhs: CGSize, rhs: CGSize) -> Bool { lhs.width == rhs.width && lhs.height == rhs.height }
}

extension CGRect: @retroactive Equatable {
    public static var zero: CGRect { CGRect(origin: .zero, size: .zero) }
    /// CGRectNull: the rectangle with origin at infinity.
    public static var null: CGRect { CGRect(x: CGFloat.infinity, y: CGFloat.infinity, width: 0, height: 0) }
    public static var infinite: CGRect {
        let half = CGFloat.greatestFiniteMagnitude / 2
        return CGRect(x: -half, y: -half, width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
    }

    public init(x: CGFloat, y: CGFloat, width: CGFloat, height: CGFloat) {
        self.init(origin: CGPoint(x: x, y: y), size: CGSize(width: width, height: height))
    }
    public init(x: Double, y: Double, width: Double, height: Double) {
        self.init(x: CGFloat(x), y: CGFloat(y), width: CGFloat(width), height: CGFloat(height))
    }
    public init(x: Int, y: Int, width: Int, height: Int) {
        self.init(x: CGFloat(x), y: CGFloat(y), width: CGFloat(width), height: CGFloat(height))
    }

    public var isNull: Bool { origin.x.isInfinite || origin.y.isInfinite }
    public var isEmpty: Bool { isNull || size.width == 0 || size.height == 0 }
    public var isInfinite: Bool { self == .infinite }

    public var standardized: CGRect {
        if isNull { return .null }
        var rect = self
        if rect.size.width < 0 { rect.origin.x += rect.size.width; rect.size.width = -rect.size.width }
        if rect.size.height < 0 { rect.origin.y += rect.size.height; rect.size.height = -rect.size.height }
        return rect
    }

    public var width: CGFloat { abs(size.width) }
    public var height: CGFloat { abs(size.height) }
    public var minX: CGFloat { standardized.origin.x }
    public var minY: CGFloat { standardized.origin.y }
    public var maxX: CGFloat { minX + width }
    public var maxY: CGFloat { minY + height }
    public var midX: CGFloat { minX + width / 2 }
    public var midY: CGFloat { minY + height / 2 }

    public var integral: CGRect {
        if isNull { return self }
        let x = minX.rounded(.down), y = minY.rounded(.down)
        return CGRect(x: x, y: y, width: maxX.rounded(.up) - x, height: maxY.rounded(.up) - y)
    }

    public func insetBy(dx: CGFloat, dy: CGFloat) -> CGRect {
        if isNull { return self }
        let rect = CGRect(x: minX + dx, y: minY + dy, width: width - 2 * dx, height: height - 2 * dy)
        return rect.size.width < 0 || rect.size.height < 0 ? .null : rect
    }

    public func offsetBy(dx: CGFloat, dy: CGFloat) -> CGRect {
        if isNull { return self }
        var rect = standardized
        rect.origin.x += dx
        rect.origin.y += dy
        return rect
    }

    public func union(_ other: CGRect) -> CGRect {
        if isNull { return other }
        if other.isNull { return self }
        let x = min(minX, other.minX), y = min(minY, other.minY)
        return CGRect(x: x, y: y, width: max(maxX, other.maxX) - x, height: max(maxY, other.maxY) - y)
    }

    public func intersection(_ other: CGRect) -> CGRect {
        if isNull || other.isNull { return .null }
        let x = max(minX, other.minX), y = max(minY, other.minY)
        let right = min(maxX, other.maxX), bottom = min(maxY, other.maxY)
        if right < x || bottom < y { return .null }
        return CGRect(x: x, y: y, width: right - x, height: bottom - y)
    }

    public func intersects(_ other: CGRect) -> Bool { !intersection(other).isEmpty }

    public func contains(_ point: CGPoint) -> Bool {
        !isNull && point.x >= minX && point.x < maxX && point.y >= minY && point.y < maxY
    }

    public func contains(_ rect: CGRect) -> Bool { union(rect) == standardized }

    public static func == (lhs: CGRect, rhs: CGRect) -> Bool {
        if lhs.isNull || rhs.isNull { return lhs.isNull && rhs.isNull }
        let a = lhs.standardized, b = rhs.standardized
        return a.origin == b.origin && a.size == b.size
    }
}

#endif
