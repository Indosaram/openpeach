import CoreGraphics
import UIKit

/// The columns or rows that a list of grid items makes in a given length.
internal struct _GridTracks {
    internal struct Track {
        var start: CGFloat
        var length: CGFloat
        var alignment: Alignment
    }

    private(set) var tracks: [Track] = []
    private(set) var length: CGFloat = 0

    /// SwiftUI's default distance between tracks and between lines.
    static let defaultSpacing: CGFloat = 8

    /// Fixed items take their length first. Each other item then gets an equal share of what the ones
    /// before it left, within its own limits, and an adaptive one splits its share into as many tracks as fit.
    init(_ items: [GridItem], in room: CGFloat, alignment: Alignment) {
        var rest = room - items.dropLast().reduce(0) { $0 + ($1.spacing ?? Self.defaultSpacing) }
        var sharing = 0
        for item in items {
            if case let .fixed(length) = item.size { rest -= length } else { sharing += 1 }
        }
        for (index, item) in items.enumerated() {
            let spacing = item.spacing ?? Self.defaultSpacing
            let share = max(0, rest) / CGFloat(max(1, sharing))
            let count: Int
            let each: CGFloat
            switch item.size {
            case let .fixed(length):
                (count, each) = (1, length)
            case let .flexible(minimum, maximum):
                (count, each) = (1, min(max(share, minimum), maximum))
            case let .adaptive(minimum, maximum):
                count = max(1, Int(((share + spacing) / max(1, minimum + spacing)).rounded(.down)))
                each = min(max((share - spacing * CGFloat(count - 1)) / CGFloat(count), minimum), maximum)
            }
            if case .fixed = item.size {} else {
                rest -= each * CGFloat(count) + spacing * CGFloat(count - 1)
                sharing -= 1
            }
            for part in 0..<count {
                tracks.append(Track(start: length, length: each, alignment: item.alignment ?? alignment))
                length += each
                if index < items.count - 1 || part < count - 1 { length += spacing }
            }
        }
    }
}

extension _OpenPeachRenderContext {
    /// Lays cells out in lines across the tracks of `items`. In a vertical grid the lines follow each other downwards.
    @MainActor
    fileprivate func renderGrid<Content: View>(
        _ content: Content, items: [GridItem], spacing: CGFloat?, alignment: Alignment, isVertical: Bool
    ) -> _RenderedNode {
        func size(across: CGFloat, along: CGFloat) -> CGSize {
            isVertical ? CGSize(width: across, height: along) : CGSize(width: along, height: across)
        }
        let offered = isVertical ? proposedSize.width : proposedSize.height
        // Without a proposal the flexible tracks are as small as they may be.
        let room = _isSpecified(offered) ? offered : 0
        let grid = _GridTracks(items, in: room, alignment: alignment)
        let total = max(room, grid.length)
        let lead = _alignedOrigin(childSize: size(across: grid.length, along: 0), containerSize: size(across: total, along: 0), alignment: alignment)
        let gap = spacing ?? _GridTracks.defaultSpacing

        var cells: [_LayoutSubviewProxy] = []
        _collectLayoutChildrenOf(content, context: child("grid"), into: &cells)
        var views: [UIView] = []
        var cursor: CGFloat = 0
        for line in stride(from: 0, to: grid.tracks.isEmpty ? 0 : cells.count, by: max(1, grid.tracks.count)) {
            var nodes = zip(cells[line...], grid.tracks).map { cell, track in
                (track, cell.renderNode(
                    isVertical ? ProposedViewSize(width: track.length, height: nil) : ProposedViewSize(width: nil, height: track.length)))
            }
            let depth = nodes.map { isVertical ? $1.size.height : $1.size.width }.max() ?? 0
            // What stretches is as long as the line it is in.
            for (offset, (track, node)) in nodes.enumerated() {
                let stretches = isVertical
                    ? (node.expandsHeight || node.yieldsHeight) && node.size.height < depth
                    : (node.expandsWidth || node.yieldsWidth) && node.size.width < depth
                guard stretches else { continue }
                let room = size(across: track.length, along: depth)
                nodes[offset].1 = cells[line + offset].renderNode(ProposedViewSize(width: room.width, height: room.height))
            }
            for (track, node) in nodes {
                let inner = _alignedOrigin(
                    childSize: node.size, containerSize: size(across: track.length, along: depth), alignment: track.alignment)
                let corner = isVertical
                    ? CGPoint(x: lead.x + track.start, y: cursor) : CGPoint(x: cursor, y: lead.y + track.start)
                _setFrameIfChanged(node.view, to: CGRect(origin: CGPoint(x: corner.x + inner.x, y: corner.y + inner.y), size: node.size))
                views.append(node.view)
            }
            cursor += depth + gap
        }
        let gridSize = size(across: total, along: max(0, cursor - gap))
        let (container, _) = reuseOrCreateView(as: _LayoutView.self) { _LayoutView() }
        _setFrameIfChanged(container, to: CGRect(origin: container.frame.origin, size: gridSize))
        _reconcileSubviews(of: container, desired: views)
        return _RenderedNode(view: container, size: gridSize, expandsWidth: isVertical, expandsHeight: !isVertical)
    }
}

extension LazyVGrid: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        context.renderGrid(
            content, items: columns, spacing: spacing, alignment: Alignment(horizontal: alignment, vertical: .center), isVertical: true)
    }
}

extension LazyHGrid: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        context.renderGrid(
            content, items: rows, spacing: spacing, alignment: Alignment(horizontal: .center, vertical: alignment), isVertical: false)
    }
}
