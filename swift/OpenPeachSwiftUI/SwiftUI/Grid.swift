import Foundation

// MARK: - GridItem, LazyVGrid, LazyHGrid, Grid, GridRow

public struct GridItem: Sendable {
    public enum Size: Sendable {
        case fixed(CGFloat)
        case flexible(minimum: CGFloat = 10, maximum: CGFloat = .infinity)
        case adaptive(minimum: CGFloat, maximum: CGFloat = .infinity)
    }

    public var size: Size
    public var spacing: CGFloat?
    public var alignment: Alignment?

    public init(
        _ size: Size = .flexible(),
        spacing: CGFloat? = nil,
        alignment: Alignment? = nil
    ) {
        self.size = size
        self.spacing = spacing
        self.alignment = alignment
    }

    internal func toDictionary() -> [String: Any] {
        var dict: [String: Any] = [:]
        switch size {
        case .fixed(let v):
            dict["kind"] = "fixed"
            dict["size"] = max(0.0, Double(v))
        case .flexible(let minV, let maxV):
            dict["kind"] = "flexible"
            dict["minimum"] = max(0.0, Double(minV))
            if maxV.isFinite {
                dict["maximum"] = max(0.0, Double(maxV))
            }
        case .adaptive(let minV, let maxV):
            dict["kind"] = "adaptive"
            dict["minimum"] = max(0.0, Double(minV))
            if maxV.isFinite {
                dict["maximum"] = max(0.0, Double(maxV))
            }
        }
        if let spacing, spacing.isFinite {
            dict["spacing"] = max(0.0, Double(spacing))
        }
        if let alignment {
            dict["alignment"] = alignment.rawValue
        }
        return dict
    }
}

public struct LazyVGrid<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let columns: [GridItem]
    private let alignment: HorizontalAlignment
    private let spacing: CGFloat?
    private let content: Content

    public init(
        columns: [GridItem],
        alignment: HorizontalAlignment = .center,
        spacing: CGFloat? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.columns = columns
        self.alignment = alignment
        self.spacing = spacing
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let raw = evaluateOpenPeachView(content, context: context.withChildPath("LazyVGrid"))
        let children = flattenTupleChildren(raw)
        let rowSpacing = spacing.map { max(0.0, Double($0)) } ?? 8.0
        let colSpacing = columns.first?.spacing.map { max(0.0, Double($0)) } ?? 8.0
        return OpenPeachSceneNode(
            type: "LazyVGrid",
            children: children,
            meta: [
                "columns": columns.map { $0.toDictionary() },
                "spacing": rowSpacing,
                "columnSpacing": colSpacing,
                "alignment": alignment.rawValue
            ]
        )
    }
}

public struct LazyHGrid<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let rows: [GridItem]
    private let alignment: VerticalAlignment
    private let spacing: CGFloat?
    private let content: Content

    public init(
        rows: [GridItem],
        alignment: VerticalAlignment = .center,
        spacing: CGFloat? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.rows = rows
        self.alignment = alignment
        self.spacing = spacing
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let raw = evaluateOpenPeachView(content, context: context.withChildPath("LazyHGrid"))
        let children = flattenTupleChildren(raw)
        let colSpacing = spacing.map { max(0.0, Double($0)) } ?? 8.0
        let rowSpacing = rows.first?.spacing.map { max(0.0, Double($0)) } ?? 8.0
        return OpenPeachSceneNode(
            type: "LazyHGrid",
            children: children,
            meta: [
                "rows": rows.map { $0.toDictionary() },
                "spacing": colSpacing,
                "rowSpacing": rowSpacing,
                "alignment": alignment.rawValue
            ]
        )
    }
}

public struct GridRow<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let alignment: VerticalAlignment?
    private let content: Content

    public init(
        alignment: VerticalAlignment? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.alignment = alignment
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let raw = evaluateOpenPeachView(content, context: context.withChildPath("GridRow"))
        var meta: [String: Any] = [:]
        if let alignment {
            meta["alignment"] = alignment.rawValue
        }
        return OpenPeachSceneNode(
            type: "GridRow",
            children: flattenTupleChildren(raw),
            meta: meta
        )
    }
}

public struct Grid<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let alignment: Alignment
    private let horizontalSpacing: CGFloat?
    private let verticalSpacing: CGFloat?
    private let content: Content

    public init(
        alignment: Alignment = .center,
        horizontalSpacing: CGFloat? = nil,
        verticalSpacing: CGFloat? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.alignment = alignment
        self.horizontalSpacing = horizontalSpacing
        self.verticalSpacing = verticalSpacing
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let raw = evaluateOpenPeachView(content, context: context.withChildPath("Grid"))
        return OpenPeachSceneNode(
            type: "Grid",
            children: flattenTupleChildren(raw),
            meta: [
                "alignment": alignment.rawValue,
                "horizontalSpacing": horizontalSpacing.map { max(0.0, Double($0)) } ?? 8.0,
                "verticalSpacing": verticalSpacing.map { max(0.0, Double($0)) } ?? 8.0
            ]
        )
    }
}

extension View {
    public func gridCellColumns(_ count: Int) -> ModifiedView<Self> {
        ModifiedView(content: self) { node in
            node.meta["gridCellColumns"] = max(1, count)
        }
    }
}
