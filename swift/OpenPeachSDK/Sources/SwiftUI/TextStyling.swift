import CoreGraphics
import CoreText
import Foundation
import UIKit

// Text attributes that views inherit through the environment. `Text` resolves them when it renders,
// so the order in which they are applied around `font(_:)` does not matter.

private struct LineSpacingKey: EnvironmentKey { static let defaultValue: CGFloat = 0 }
private struct KerningKey: EnvironmentKey { static let defaultValue: CGFloat = 0 }
private struct TruncationModeKey: EnvironmentKey { static let defaultValue: Text.TruncationMode = .tail }
private struct LineHeightKey: EnvironmentKey { static let defaultValue: AttributedString.LineHeight? = nil }
private struct MinimumScaleFactorKey: EnvironmentKey { static let defaultValue: CGFloat = 1 }
private struct MonospacedDigitKey: EnvironmentKey { static let defaultValue = false }

public extension EnvironmentValues {
    /// The distance in points between the bottom of one line fragment and the top of the next.
    var lineSpacing: CGFloat {
        get { self[LineSpacingKey.self] }
        set { self[LineSpacingKey.self] = newValue }
    }

    var truncationMode: Text.TruncationMode {
        get { self[TruncationModeKey.self] }
        set { self[TruncationModeKey.self] = newValue }
    }

    var minimumScaleFactor: CGFloat {
        get { self[MinimumScaleFactorKey.self] }
        set { self[MinimumScaleFactorKey.self] = newValue }
    }

    var lineHeight: AttributedString.LineHeight? {
        get { self[LineHeightKey.self] }
        set { self[LineHeightKey.self] = newValue }
    }
}

internal extension EnvironmentValues {
    var _kerning: CGFloat {
        get { self[KerningKey.self] }
        set { self[KerningKey.self] = newValue }
    }

    var _usesMonospacedDigits: Bool {
        get { self[MonospacedDigitKey.self] }
        set { self[MonospacedDigitKey.self] = newValue }
    }
}

public extension Text {
    enum TruncationMode: Sendable {
        case head
        case tail
        case middle

        internal var _lineBreakMode: NSLineBreakMode {
            switch self {
            case .head: return .byTruncatingHead
            case .tail: return .byTruncatingTail
            case .middle: return .byTruncatingMiddle
            }
        }
    }
}

extension AttributedString {
    /// The height of a line of text, from one baseline to the next.
    public struct LineHeight: Hashable, Sendable {
        internal enum Kind: Hashable, Sendable {
            case exact(CGFloat)
            case multiple(CGFloat)
            case leading(CGFloat)
            case variable
        }

        internal let kind: Kind

        public static func exact(points: CGFloat) -> LineHeight { LineHeight(kind: .exact(points)) }
        public static func multiple(factor: CGFloat) -> LineHeight { LineHeight(kind: .multiple(factor)) }
        public static func leading(increase: CGFloat) -> LineHeight { LineHeight(kind: .leading(increase)) }
        /// The font's own ascent, descent and leading.
        public static var variable: LineHeight { LineHeight(kind: .variable) }

        internal func apply(to paragraph: NSMutableParagraphStyle, pointSize: CGFloat) {
            switch kind {
            case .exact(let points):
                paragraph.minimumLineHeight = points
                paragraph.maximumLineHeight = points
                paragraph.lineSpacing = 0
            case .multiple(let factor):
                paragraph.minimumLineHeight = pointSize * factor
                paragraph.maximumLineHeight = pointSize * factor
                paragraph.lineSpacing = 0
            case .leading(let increase):
                paragraph.minimumLineHeight = pointSize + increase
                paragraph.maximumLineHeight = pointSize + increase
                paragraph.lineSpacing = 0
            case .variable:
                break
            }
        }
    }
}

public extension View {
    nonisolated func lineSpacing(_ lineSpacing: CGFloat) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { $0.environment.lineSpacing = max(0, lineSpacing) }
    }

    nonisolated func lineHeight(_ lineHeight: AttributedString.LineHeight?) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { $0.environment.lineHeight = lineHeight }
    }

    nonisolated func kerning(_ kerning: CGFloat) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { $0.environment._kerning = kerning }
    }

    nonisolated func tracking(_ tracking: CGFloat) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { $0.environment._kerning = tracking }
    }

    nonisolated func truncationMode(_ mode: Text.TruncationMode) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { $0.environment.truncationMode = mode }
    }

    nonisolated func minimumScaleFactor(_ factor: CGFloat) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { $0.environment.minimumScaleFactor = factor }
    }

    nonisolated func monospacedDigit() -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { $0.environment._usesMonospacedDigits = true }
    }
}
