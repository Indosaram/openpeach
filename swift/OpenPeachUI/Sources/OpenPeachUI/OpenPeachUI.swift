import Foundation

/// Clean-room Scene IR node shared with the OpenPeach JS/Canvas/Wasm compositor.
public struct SceneNode: Codable, Equatable, Sendable {
    public let type: String
    public let testID: String?
    public let text: String?
    public let style: SceneStyle
    public let children: [SceneNode]

    public init(
        type: String,
        testID: String? = nil,
        text: String? = nil,
        style: SceneStyle = SceneStyle(),
        children: [SceneNode] = []
    ) {
        self.type = type
        self.testID = testID
        self.text = text
        self.style = style
        self.children = children
    }
}

public struct SceneStyle: Codable, Equatable, Sendable {
    public var flexDirection: String?
    public var padding: Double?
    public var gap: Double?
    public var fontSize: Double?
    public var backgroundColor: String?
    public var color: String?
    public var borderRadius: Double?

    public init(
        flexDirection: String? = nil,
        padding: Double? = nil,
        gap: Double? = nil,
        fontSize: Double? = nil,
        backgroundColor: String? = nil,
        color: String? = nil,
        borderRadius: Double? = nil
    ) {
        self.flexDirection = flexDirection
        self.padding = padding
        self.gap = gap
        self.fontSize = fontSize
        self.backgroundColor = backgroundColor
        self.color = color
        self.borderRadius = borderRadius
    }
}

/// Protocol for clean-room SwiftUI-style views that commit directly to OpenPeach Scene IR.
public protocol OpenPeachView {
    func toSceneNode() -> SceneNode
}

public struct Text: OpenPeachView {
    public let content: String
    public let testID: String?
    public let fontSize: Double

    public init(_ content: String, testID: String? = nil, fontSize: Double = 16) {
        self.content = content
        self.testID = testID
        self.fontSize = fontSize
    }

    public func toSceneNode() -> SceneNode {
        SceneNode(
            type: "Text",
            testID: testID,
            text: content,
            style: SceneStyle(fontSize: fontSize, color: "#1C1C1E")
        )
    }
}

public struct Button: OpenPeachView {
    public let title: String
    public let testID: String?

    public init(_ title: String, testID: String? = nil) {
        self.title = title
        self.testID = testID
    }

    public func toSceneNode() -> SceneNode {
        SceneNode(
            type: "Button",
            testID: testID,
            style: SceneStyle(padding: 12, backgroundColor: "#007AFF", borderRadius: 12),
            children: [
                SceneNode(
                    type: "Text",
                    text: title,
                    style: SceneStyle(fontSize: 16, color: "#FFFFFF")
                )
            ]
        )
    }
}

public struct VStack: OpenPeachView {
    public let spacing: Double
    public let testID: String?
    public let items: [any OpenPeachView]

    public init(spacing: Double = 8, testID: String? = nil, _ items: [any OpenPeachView]) {
        self.spacing = spacing
        self.testID = testID
        self.items = items
    }

    public func toSceneNode() -> SceneNode {
        SceneNode(
            type: "View",
            testID: testID,
            style: SceneStyle(flexDirection: "column", padding: 16, gap: spacing),
            children: items.map { $0.toSceneNode() }
        )
    }
}

public struct HStack: OpenPeachView {
    public let spacing: Double
    public let testID: String?
    public let items: [any OpenPeachView]

    public init(spacing: Double = 8, testID: String? = nil, _ items: [any OpenPeachView]) {
        self.spacing = spacing
        self.testID = testID
        self.items = items
    }

    public func toSceneNode() -> SceneNode {
        SceneNode(
            type: "View",
            testID: testID,
            style: SceneStyle(flexDirection: "row", gap: spacing),
            children: items.map { $0.toSceneNode() }
        )
    }
}

public enum SceneSerializer {
    public static func encodeJSON(_ view: any OpenPeachView) throws -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(view.toSceneNode())
        return String(decoding: data, as: UTF8.self)
    }
}
