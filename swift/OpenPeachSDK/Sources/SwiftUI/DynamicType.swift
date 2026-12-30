import CoreGraphics
import Foundation
import UIKit

extension Font.TextStyle {
    /// Size and leading in points from xSmall to accessibility5: the iOS tables under "Dynamic Type sizes"
    /// and "Larger accessibility type sizes" of Apple's Human Interface Guidelines,
    /// https://developer.apple.com/design/human-interface-guidelines/typography (read 2026-12-30).
    private var published: [(size: CGFloat, leading: CGFloat)] {
        switch self {
        case .largeTitle:
            return [(31, 38), (32, 39), (33, 40), (34, 41), (36, 43), (38, 46), (40, 48), (44, 52), (48, 57), (52, 61), (56, 66), (60, 70)]
        case .title:
            return [(25, 31), (26, 32), (27, 33), (28, 34), (30, 37), (32, 39), (34, 41), (38, 46), (43, 51), (48, 57), (53, 62), (58, 68)]
        case .title2:
            return [(19, 24), (20, 25), (21, 26), (22, 28), (24, 30), (26, 32), (28, 34), (34, 41), (39, 47), (44, 52), (50, 59), (56, 66)]
        case .title3:
            return [(17, 22), (18, 23), (19, 24), (20, 25), (22, 28), (24, 30), (26, 32), (31, 38), (37, 44), (43, 51), (49, 58), (55, 65)]
        case .headline, .body:
            return [(14, 19), (15, 20), (16, 21), (17, 22), (19, 24), (21, 26), (23, 29), (28, 34), (33, 40), (40, 48), (47, 56), (53, 62)]
        case .callout:
            return [(13, 18), (14, 19), (15, 20), (16, 21), (18, 23), (20, 25), (22, 28), (26, 32), (32, 39), (38, 46), (44, 52), (51, 60)]
        case .subheadline:
            return [(12, 16), (13, 18), (14, 19), (15, 20), (17, 22), (19, 24), (21, 28), (25, 31), (30, 37), (36, 43), (42, 50), (49, 58)]
        case .footnote:
            return [(12, 16), (12, 16), (12, 16), (13, 18), (15, 20), (17, 22), (19, 24), (23, 29), (27, 33), (33, 40), (38, 46), (44, 52)]
        case .caption:
            return [(11, 13), (11, 13), (11, 13), (12, 16), (14, 19), (16, 21), (18, 23), (22, 28), (26, 32), (32, 39), (37, 44), (43, 51)]
        case .caption2:
            return [(11, 13), (11, 13), (11, 13), (11, 13), (13, 18), (15, 20), (17, 22), (20, 25), (24, 30), (29, 35), (34, 41), (40, 48)]
        }
    }

    internal func size(at category: DynamicTypeSize) -> CGFloat { published[category.rawValue].size }
    internal func leading(at category: DynamicTypeSize) -> CGFloat { published[category.rawValue].leading }

    /// A length made for the default size, grown as this style's text grows.
    internal func scaled(_ value: CGFloat, at category: DynamicTypeSize) -> CGFloat {
        value * size(at: category) / size(at: .large)
    }
}

extension Font {
    /// The font at a Dynamic Type size. The font itself describes the default size, `large`.
    internal func _scaled(for category: DynamicTypeSize) -> Font {
        guard let style = scalesWith, category != .large else { return self }
        var font = self
        font.size = style.scaled(size, at: category)
        font.scalesWith = nil
        if customName == nil {
            // The spacings of the default sizes are the same difference: 1.71 for body is 22 less 20.29.
            font.defaultLineSpacing = max(0, style.leading(at: category) - font.uiFont.lineHeight)
        }
        return font
    }
}

extension _OpenPeachRenderContext {
    /// The font that text without one of its own is drawn with.
    internal var uiFont: UIFont { font._scaled(for: environment.dynamicTypeSize).uiFont }
}

/// A number that grows with the text size.
@propertyWrapper
public struct ScaledMetric<Value: BinaryFloatingPoint>: _OpenPeachDynamicProperty, @unchecked Sendable {
    private final class Category { var size = DynamicTypeSize.large }

    private let base: Value
    private let style: Font.TextStyle
    private let category = Category()

    public init(wrappedValue: Value, relativeTo textStyle: Font.TextStyle = .body) {
        (base, style) = (wrappedValue, textStyle)
    }

    public var wrappedValue: Value { Value(style.scaled(CGFloat(base), at: category.size)) }

    @MainActor
    internal func _bind(
        store: _OpenPeachStateStore, key: String, environment: EnvironmentValues,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        category.size = environment.dynamicTypeSize
    }
}

public extension View {
    func dynamicTypeSize(_ size: DynamicTypeSize) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { $0.environment.dynamicTypeSize = size }
    }

    /// Keeps the size within the range.
    func dynamicTypeSize<T: RangeExpression>(_ range: T) -> _ContextModifierView<Self> where T.Bound == DynamicTypeSize {
        let allowed = DynamicTypeSize.allCases.filter { range.contains($0) }
        return _ContextModifierView(content: self) { context in
            guard let first = allowed.first, let last = allowed.last else { return }
            context.environment.dynamicTypeSize = min(max(context.environment.dynamicTypeSize, first), last)
        }
    }
}
