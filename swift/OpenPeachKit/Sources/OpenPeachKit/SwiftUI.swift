import Foundation

/// Protocol for clean-room SwiftUI-style views that emit OpenPeach Scene IR.
public protocol OpenPeachView {
    func toSceneNode() -> SceneNode
}

/// Liquid Glass material presets for `.glassEffect(material:blurRadius:)`.
public enum GlassMaterial: String, Codable, Equatable, Sendable {
    case ultraThin
    case thin
    case regular
    case thick
    case liquid
}

/// Wrapper view produced by applying declarative modifiers to any `OpenPeachView`.
public struct ModifiedOpenPeachView: OpenPeachView {
    private let base: any OpenPeachView
    private let transform: (SceneNode) -> SceneNode

    public init(base: any OpenPeachView, transform: @escaping (SceneNode) -> SceneNode) {
        self.base = base
        self.transform = transform
    }

    public func toSceneNode() -> SceneNode {
        transform(base.toSceneNode())
    }
}

public extension OpenPeachView {
    /// Applies a clean-room Liquid Glass surface modifier to the emitted Scene IR node.
    func glassEffect(material: GlassMaterial = .liquid, blurRadius: Double = 20) -> ModifiedOpenPeachView {
        ModifiedOpenPeachView(base: self) { node in
            var copy = node
            copy.style.glassEffect = GlassEffect(material: material.rawValue, blurRadius: blurRadius)
            return copy
        }
    }

    func glassEffect(material: String, blurRadius: Double = 20) -> ModifiedOpenPeachView {
        ModifiedOpenPeachView(base: self) { node in
            var copy = node
            copy.style.glassEffect = GlassEffect(material: material, blurRadius: blurRadius)
            return copy
        }
    }

    func padding(_ value: Double = 16) -> ModifiedOpenPeachView {
        ModifiedOpenPeachView(base: self) { node in
            var copy = node
            copy.style.padding = value
            return copy
        }
    }

    func background(_ color: String) -> ModifiedOpenPeachView {
        ModifiedOpenPeachView(base: self) { node in
            var copy = node
            copy.style.backgroundColor = color
            return copy
        }
    }

    func cornerRadius(_ radius: Double) -> ModifiedOpenPeachView {
        ModifiedOpenPeachView(base: self) { node in
            var copy = node
            copy.style.borderRadius = radius
            return copy
        }
    }

    func testID(_ id: String) -> ModifiedOpenPeachView {
        ModifiedOpenPeachView(base: self) { node in
            var copy = node
            copy.testID = id
            return copy
        }
    }
}

/// Result builder enabling declarative SwiftUI-style trailing closures.
@resultBuilder
public enum OpenPeachViewBuilder {
    public static func buildBlock(_ components: (any OpenPeachView)...) -> [any OpenPeachView] {
        components
    }

    public static func buildArray(_ components: [[any OpenPeachView]]) -> [any OpenPeachView] {
        components.flatMap { $0 }
    }

    public static func buildOptional(_ component: [any OpenPeachView]?) -> [any OpenPeachView] {
        component ?? []
    }

    public static func buildEither(first component: [any OpenPeachView]) -> [any OpenPeachView] {
        component
    }

    public static func buildEither(second component: [any OpenPeachView]) -> [any OpenPeachView] {
        component
    }
}

public struct Text: OpenPeachView {
    public let content: String
    public let testID: String?
    public let fontSize: Double
    public let color: String
    public let fontWeight: String?

    public init(
        _ content: String,
        testID: String? = nil,
        fontSize: Double = 16,
        color: String = "#1C1C1E",
        fontWeight: String? = nil
    ) {
        self.content = content
        self.testID = testID
        self.fontSize = fontSize
        self.color = color
        self.fontWeight = fontWeight
    }

    public func toSceneNode() -> SceneNode {
        SceneNode(
            type: "Text",
            testID: testID,
            text: content,
            accessibilityRole: "text",
            accessibilityLabel: content,
            style: SceneStyle(fontSize: fontSize, fontWeight: fontWeight, color: color)
        )
    }
}

public struct Button: OpenPeachView {
    public let title: String
    public let testID: String?
    public let backgroundColor: String
    public let titleColor: String
    public let action: (() -> Void)?

    public init(
        _ title: String,
        testID: String? = nil,
        backgroundColor: String = "#007AFF",
        titleColor: String = "#FFFFFF",
        action: (() -> Void)? = nil
    ) {
        self.title = title
        self.testID = testID
        self.backgroundColor = backgroundColor
        self.titleColor = titleColor
        self.action = action
    }

    public func tap() {
        action?()
    }

    public func toSceneNode() -> SceneNode {
        SceneNode(
            type: "Button",
            testID: testID,
            accessibilityRole: "button",
            accessibilityLabel: title,
            style: SceneStyle(
                padding: 12,
                alignItems: "center",
                backgroundColor: backgroundColor,
                borderRadius: 12
            ),
            children: [
                SceneNode(
                    type: "Text",
                    text: title,
                    style: SceneStyle(fontSize: 16, fontWeight: "600", color: titleColor)
                )
            ]
        )
    }
}

public struct VStack: OpenPeachView {
    public let spacing: Double
    public let alignment: String?
    public let testID: String?
    public let items: [any OpenPeachView]

    public init(
        spacing: Double = 8,
        alignment: String? = nil,
        testID: String? = nil,
        _ items: [any OpenPeachView]
    ) {
        self.spacing = spacing
        self.alignment = alignment
        self.testID = testID
        self.items = items
    }

    public init(
        spacing: Double = 8,
        alignment: String? = nil,
        testID: String? = nil,
        @OpenPeachViewBuilder content: () -> [any OpenPeachView]
    ) {
        self.spacing = spacing
        self.alignment = alignment
        self.testID = testID
        self.items = content()
    }

    public func toSceneNode() -> SceneNode {
        SceneNode(
            type: "View",
            testID: testID,
            style: SceneStyle(
                flexDirection: "column",
                gap: spacing,
                alignItems: alignment
            ),
            children: items.map { $0.toSceneNode() }
        )
    }
}

public struct HStack: OpenPeachView {
    public let spacing: Double
    public let alignment: String?
    public let testID: String?
    public let items: [any OpenPeachView]

    public init(
        spacing: Double = 8,
        alignment: String? = nil,
        testID: String? = nil,
        _ items: [any OpenPeachView]
    ) {
        self.spacing = spacing
        self.alignment = alignment
        self.testID = testID
        self.items = items
    }

    public init(
        spacing: Double = 8,
        alignment: String? = nil,
        testID: String? = nil,
        @OpenPeachViewBuilder content: () -> [any OpenPeachView]
    ) {
        self.spacing = spacing
        self.alignment = alignment
        self.testID = testID
        self.items = content()
    }

    public func toSceneNode() -> SceneNode {
        SceneNode(
            type: "View",
            testID: testID,
            style: SceneStyle(
                flexDirection: "row",
                gap: spacing,
                alignItems: alignment
            ),
            children: items.map { $0.toSceneNode() }
        )
    }
}

public struct ZStack: OpenPeachView {
    public let testID: String?
    public let items: [any OpenPeachView]

    public init(testID: String? = nil, _ items: [any OpenPeachView]) {
        self.testID = testID
        self.items = items
    }

    public init(
        testID: String? = nil,
        @OpenPeachViewBuilder content: () -> [any OpenPeachView]
    ) {
        self.testID = testID
        self.items = content()
    }

    public func toSceneNode() -> SceneNode {
        let layeredChildren = items.enumerated().map { idx, view -> SceneNode in
            var node = view.toSceneNode()
            node.style.zIndex = idx
            return node
        }
        return SceneNode(
            type: "View",
            testID: testID,
            style: SceneStyle(position: "relative"),
            children: layeredChildren
        )
    }
}

public struct ScrollView: OpenPeachView {
    public let scrollOffset: Double
    public let spacing: Double
    public let testID: String?
    public let items: [any OpenPeachView]

    public init(
        scrollOffset: Double = 0,
        spacing: Double = 8,
        testID: String? = nil,
        _ items: [any OpenPeachView]
    ) {
        self.scrollOffset = scrollOffset
        self.spacing = spacing
        self.testID = testID
        self.items = items
    }

    public init(
        scrollOffset: Double = 0,
        spacing: Double = 8,
        testID: String? = nil,
        @OpenPeachViewBuilder content: () -> [any OpenPeachView]
    ) {
        self.scrollOffset = scrollOffset
        self.spacing = spacing
        self.testID = testID
        self.items = content()
    }

    public func toSceneNode() -> SceneNode {
        SceneNode(
            type: "ScrollView",
            testID: testID,
            accessibilityRole: "scrollview",
            scrollOffset: scrollOffset,
            style: SceneStyle(
                flexDirection: "column",
                gap: spacing,
                overflow: "hidden"
            ),
            children: items.map { $0.toSceneNode() }
        )
    }
}

public struct List: OpenPeachView {
    public let testID: String?
    public let spacing: Double
    public let items: [any OpenPeachView]

    public init(
        spacing: Double = 4,
        testID: String? = nil,
        _ items: [any OpenPeachView]
    ) {
        self.spacing = spacing
        self.testID = testID
        self.items = items
    }

    public init<Element>(
        _ data: [Element],
        spacing: Double = 4,
        testID: String? = nil,
        rowContent: (Element) -> any OpenPeachView
    ) {
        self.spacing = spacing
        self.testID = testID
        self.items = data.map(rowContent)
    }

    public init(
        spacing: Double = 4,
        testID: String? = nil,
        @OpenPeachViewBuilder content: () -> [any OpenPeachView]
    ) {
        self.spacing = spacing
        self.testID = testID
        self.items = content()
    }

    public func toSceneNode() -> SceneNode {
        SceneNode(
            type: "ScrollView",
            testID: testID,
            accessibilityRole: "list",
            scrollOffset: 0,
            style: SceneStyle(
                flexDirection: "column",
                gap: spacing,
                overflow: "hidden"
            ),
            children: items.map { $0.toSceneNode() }
        )
    }
}

public struct NavigationStack: OpenPeachView {
    public let title: String?
    public let path: [String]
    public let testID: String?
    public let items: [any OpenPeachView]

    public init(
        title: String? = nil,
        path: [String] = [],
        testID: String? = "navigation-stack",
        _ items: [any OpenPeachView]
    ) {
        self.title = title
        self.path = path
        self.testID = testID
        self.items = items
    }

    public init(
        title: String? = nil,
        path: [String] = [],
        testID: String? = "navigation-stack",
        @OpenPeachViewBuilder content: () -> [any OpenPeachView]
    ) {
        self.title = title
        self.path = path
        self.testID = testID
        self.items = content()
    }

    public func toSceneNode() -> SceneNode {
        var children: [SceneNode] = []
        if let title {
            var headerChildren: [SceneNode] = []
            if !path.isEmpty {
                headerChildren.append(
                    SceneNode(
                        type: "Button",
                        testID: "nav-stack-back",
                        accessibilityRole: "button",
                        accessibilityLabel: "Back",
                        children: [
                            SceneNode(type: "Text", text: "Back", style: SceneStyle(fontSize: 16, color: "#007AFF"))
                        ]
                    )
                )
            }
            headerChildren.append(
                SceneNode(
                    type: "Text",
                    testID: "nav-stack-title",
                    text: title,
                    accessibilityRole: "header",
                    accessibilityLabel: title,
                    style: SceneStyle(fontSize: 20, fontWeight: "700", color: "#1C1C1E")
                )
            )
            children.append(
                SceneNode(
                    type: "View",
                    testID: "nav-stack-header",
                    style: SceneStyle(flexDirection: "row", padding: 12, gap: 12, alignItems: "center"),
                    children: headerChildren
                )
            )
        }
        children.append(contentsOf: items.map { $0.toSceneNode() })

        return SceneNode(
            type: "View",
            testID: testID,
            accessibilityRole: "navigation",
            style: SceneStyle(flexDirection: "column", flex: 1),
            children: children
        )
    }
}
