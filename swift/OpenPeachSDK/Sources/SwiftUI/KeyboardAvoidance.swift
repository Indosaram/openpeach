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
        // Inside a scroll view, say, no edge of the safe area is within reach. The content keeps its identity when
        // that changes, as when a page is drawn before it is in a window.
        guard let region = context.safeRegion else {
            return _renderAnyView(content, context: context.child("content"))
        }
        let (content, regions, edges) = (content, regions, edges)
        return context.renderGrowing(regions, edges, in: region, name: "IgnoresSafeArea") { grown, _ in
            var inner = grown.child("content")
            inner.safeRegion = region.ignoring(regions, edges)
            return _renderAnyView(content, context: inner)
        }
    }
}
