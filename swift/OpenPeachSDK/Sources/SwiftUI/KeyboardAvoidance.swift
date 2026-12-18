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
        if ignoresKeyboard && context.keyboardInsetBottom > 0 {
            childContext.proposedSize = CGSize(
                width: context.proposedSize.width,
                height: context.proposedSize.height + context.keyboardInsetBottom
            )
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
