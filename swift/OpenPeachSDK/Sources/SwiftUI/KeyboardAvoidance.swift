import CoreGraphics
import UIKit

// MARK: - SwiftUI Safe Area & Keyboard Avoidance Modifier

/// Wraps a view with explicit `ignoresSafeArea(_:edges:)` semantics so views opting into
/// `.ignoresSafeArea(.keyboard)` reclaim the keyboard safe-area inset and remain full-bleed,
/// while standard views automatically shrink/shift above the active software keyboard frame.
public struct _IgnoresSafeAreaView<Content: View>: View {
    public let content: Content
    public let regions: SafeAreaRegions
    public let edges: Edge.Set

    public init(content: Content, regions: SafeAreaRegions, edges: Edge.Set) {
        self.content = content
        self.regions = regions
        self.edges = edges
    }

    public var body: Never { fatalError("_IgnoresSafeAreaView is a primitive view") }
}

extension _IgnoresSafeAreaView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let ignoresKeyboard = regions.contains(.keyboard) && edges.contains(.bottom)
        var childContext = context.child("IgnoresSafeArea")
        childContext.ignoresSafeArea = true
        if ignoresKeyboard && context.keyboardInsetBottom > 0 {
            // Only expand proposed height when this view is constrained by the keyboard-reduced
            // safe area (root or full-height container), preventing fixed-size nested subviews
            // from inflating by the full keyboard height.
            let isBoundedByKeyboardSafeArea =
                context.keyboardSafeAreaHeight <= 0
                || context.proposedSize.height >= context.keyboardSafeAreaHeight - 1.0
            if isBoundedByKeyboardSafeArea {
                childContext.proposedSize = CGSize(
                    width: context.proposedSize.width,
                    height: context.proposedSize.height + context.keyboardInsetBottom
                )
            }
            childContext.keyboardInsetBottom = 0
            childContext.ignoresKeyboardSafeArea = true
        }
        var rendered = _renderAnyView(content, context: childContext)
        if ignoresKeyboard {
            rendered.ignoresKeyboardSafeArea = true
        }
        return rendered
    }
}
