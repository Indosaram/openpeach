import CoreGraphics
import UIKit

internal struct _AlignmentGuides: Equatable, Sendable {
    var horizontal: [HorizontalAlignment: CGFloat] = [:]
    var vertical: [VerticalAlignment: CGFloat] = [:]
}

extension ViewDimensions {
    @MainActor
    internal init(_ node: _RenderedNode) {
        self.init(width: node.size.width, height: node.size.height)
        guides = node.alignmentGuides
    }
}

extension _RenderedNode {
    /// Where the guide lies from the top of the view: set by the view, found in its text, or at its edge.
    @MainActor
    internal func guide(_ alignment: VerticalAlignment) -> CGFloat {
        if let explicit = alignmentGuides.vertical[alignment] { return explicit }
        switch alignment {
        case .firstTextBaseline, .lastTextBaseline:
            let isFirst = alignment == .firstTextBaseline
            if let baseline = _textBaseline(in: view, first: isFirst) { return baseline }
            return size.height
        case .top, .center, .bottom:
            return ViewDimensions(self)[alignment]
        }
    }
}

/// The baseline of the first or last text drawn in `view`, measured from the view's top.
@MainActor
private func _textBaseline(in view: UIView, first: Bool) -> CGFloat? {
    if let label = view as? UILabel, label.text?.isEmpty == false || label.attributedText != nil {
        let font = label.font ?? .systemFont(ofSize: UIFont.systemFontSize)
        return first ? font.ascender : label.bounds.height + font.descender
    }
    for child in first ? view.subviews : view.subviews.reversed() where !child.isHidden {
        if let baseline = _textBaseline(in: child, first: first) { return child.frame.minY + baseline }
    }
    return nil
}

nonisolated public struct _AlignmentGuideModifierView<Content: View>: View {
    public typealias Body = Never
    internal let content: Content
    internal let set: @MainActor (ViewDimensions, inout _AlignmentGuides) -> Void
    public var body: Never { fatalError("_AlignmentGuideModifierView is a primitive view") }
}

extension _AlignmentGuideModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var node = _renderAnyView(content, context: context.child("alignmentGuide"))
        var dimensions = ViewDimensions(node)
        // The closure can ask for the baselines that the content has by default.
        for baseline in [VerticalAlignment.firstTextBaseline, .lastTextBaseline] {
            dimensions.guides.vertical[baseline] = node.guide(baseline)
        }
        set(dimensions, &node.alignmentGuides)
        return node
    }
}

public extension View {
    nonisolated func alignmentGuide(
        _ g: HorizontalAlignment, computeValue: @escaping (ViewDimensions) -> CGFloat
    ) -> _AlignmentGuideModifierView<Self> {
        nonisolated(unsafe) let computeValue = computeValue
        return _AlignmentGuideModifierView(content: self) { $1.horizontal[g] = computeValue($0) }
    }

    nonisolated func alignmentGuide(
        _ g: VerticalAlignment, computeValue: @escaping (ViewDimensions) -> CGFloat
    ) -> _AlignmentGuideModifierView<Self> {
        nonisolated(unsafe) let computeValue = computeValue
        return _AlignmentGuideModifierView(content: self) { $1.vertical[g] = computeValue($0) }
    }
}
