import CoreGraphics
import UIKit

/// A badge shows in list rows and on tab bar items, as on iOS. Elsewhere the view looks as it does without.
public struct _BadgeModifierView<Content: View>: View {
    public typealias Body = Never
    internal let content: Content
    internal let badge: Text?
    /// Set for a badge that counts something.
    internal var count: Int?
    public var body: Never { fatalError("_BadgeModifierView is a primitive view") }
}

extension _BadgeModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        guard context.inListOrForm, let badge else { return _renderAnyView(content, context: context.child("badge")) }
        let row = HStack {
            content
            Spacer()
            badge.foregroundColor(.secondary).lineLimit(1).accessibilityHidden(true)
        }
        let node = _renderAnyView(row, context: context.child("badge"))
        node.view.accessibilityValue = badge.content
        return node
    }
}

extension _BadgeModifierView: _OpenPeachTabMetadataUnwrappable {
    @MainActor func _extractTabEntry() -> _OpenPeachTabEntry {
        var entry = _extractTabEntries(from: content).first
            ?? _OpenPeachTabEntry(content: AnyView(content), title: nil, systemImage: nil, tag: nil, role: nil)
        entry.badge = badge?.content
        entry.badgeCount = count
        return entry
    }
}

public extension View {
    /// Zero shows no badge.
    func badge(_ count: Int) -> _BadgeModifierView<Self> {
        _BadgeModifierView<Self>(content: self, badge: count == 0 ? nil : Text(String(count)), count: count)
    }

    func badge(_ label: Text?) -> _BadgeModifierView<Self> {
        _BadgeModifierView<Self>(content: self, badge: label)
    }

    func badge(_ key: LocalizedStringKey?) -> _BadgeModifierView<Self> {
        _BadgeModifierView<Self>(content: self, badge: key.map { Text($0) })
    }

    @_disfavoredOverload
    func badge<S: StringProtocol>(_ label: S?) -> _BadgeModifierView<Self> {
        _BadgeModifierView<Self>(content: self, badge: label.map { Text(String($0)) })
    }
}

/// The red capsule on a tab bar item. Measured on UIKit's own (Mac Catalyst 27, compact width): 12 pt
/// medium text, 4 pt beside and 2 pt above and below it, at least as wide as high, 14 pt right of the
/// item's middle and 2 pt below its top.
@MainActor
internal final class _TabBadgeView: UIView {
    private let label = UILabel()
    private static let padding = CGSize(width: 4, height: 2)
    private static let origin = CGPoint(x: 14, y: 2)

    override init(frame: CGRect = .zero) {
        super.init(frame: frame)
        backgroundColor = .systemRed
        label.font = .systemFont(ofSize: 12, weight: .medium)
        label.textColor = .white
        label.textAlignment = .center
        addSubview(label)
    }

    func show(_ text: String, in item: CGSize) {
        label.text = text
        let fitted = label.sizeThatFits(CGSize(width: item.width, height: item.height))
        let height = fitted.height.rounded(.up) + 2 * Self.padding.height
        let size = CGSize(width: max(height, fitted.width.rounded(.up) + 2 * Self.padding.width), height: height)
        _setFrameIfChanged(self, to: CGRect(origin: CGPoint(x: item.width / 2 + Self.origin.x, y: Self.origin.y), size: size))
        _setFrameIfChanged(label, to: CGRect(origin: .zero, size: size).insetBy(dx: Self.padding.width, dy: Self.padding.height))
        layer.cornerRadius = height / 2
    }
}
