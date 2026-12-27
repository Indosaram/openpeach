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
        let ignoresContainer = regions.contains(.container)
        let ignoresKeyboard = regions.contains(.keyboard) && edges.contains(.bottom)
        var childContext = context.child("IgnoresSafeArea")
        childContext.ignoresSafeArea = true

        if ignoresContainer {
            var remainingSafe = context.safeAreaInsets
            if edges.contains(.top) { remainingSafe.top = 0 }
            if edges.contains(.bottom) { remainingSafe.bottom = 0 }
            if edges.contains(.leading) { remainingSafe.leading = 0 }
            if edges.contains(.trailing) { remainingSafe.trailing = 0 }
            childContext.safeAreaInsets = remainingSafe
            childContext.ignoredSafeAreaEdges.formUnion(edges)

            // Reclaim any root bounds height/width if currently constrained below rootBoundsSize,
            // without ever exceeding root bounds (no clipping).
            if context.rootBoundsSize.width > 0 && context.rootBoundsSize.height > 0 {
                let maxW = context.rootBoundsSize.width
                let maxH = ignoresKeyboard
                    ? context.rootBoundsSize.height
                    : max(0, context.rootBoundsSize.height - context.keyboardInsetBottom)
                var proposed = childContext.proposedSize
                if proposed.width > maxW { proposed.width = maxW }
                if proposed.height > maxH { proposed.height = maxH }
                childContext.proposedSize = proposed
            }
        }

        if ignoresKeyboard && context.keyboardInsetBottom > 0 {
            // Only expand proposed height when this view is constrained by the keyboard-reduced
            // safe area (root or full-height container), preventing fixed-size nested subviews
            // from inflating by the full keyboard height.
            let isBoundedByKeyboardSafeArea =
                context.keyboardSafeAreaHeight <= 0
                || context.proposedSize.height >= context.keyboardSafeAreaHeight - 1.0
            if isBoundedByKeyboardSafeArea {
                let expandedH = context.proposedSize.height + context.keyboardInsetBottom
                let clampedH = context.rootBoundsSize.height > 0
                    ? min(expandedH, context.rootBoundsSize.height)
                    : expandedH
                childContext.proposedSize = CGSize(
                    width: context.proposedSize.width,
                    height: clampedH
                )
            }
            childContext.keyboardInsetBottom = 0
            childContext.ignoresKeyboardSafeArea = true
        }

        var rendered = _renderAnyView(content, context: childContext)
        if ignoresContainer {
            rendered.ignoredSafeAreaEdges.formUnion(edges)
        }
        if ignoresKeyboard {
            rendered.ignoresKeyboardSafeArea = true
        }
        return rendered
    }
}
