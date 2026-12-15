import Foundation

/// Geometry rectangle matching OpenPeach Core Scene IR `{ x, y, width, height }`.
public struct SceneRect: Codable, Equatable, Sendable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public static let zero = SceneRect(x: 0, y: 0, width: 0, height: 0)

    public init(x: Double = 0, y: Double = 0, width: Double = 0, height: Double = 0) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }
}

/// Presentation-layer transform matching OpenPeach Core Scene IR.
public struct SceneTransform: Codable, Equatable, Sendable {
    public var translateX: Double
    public var translateY: Double
    public var scale: Double
    public var opacity: Double

    public static let identity = SceneTransform(translateX: 0, translateY: 0, scale: 1, opacity: 1)

    public init(
        translateX: Double = 0,
        translateY: Double = 0,
        scale: Double = 1,
        opacity: Double = 1
    ) {
        self.translateX = translateX
        self.translateY = translateY
        self.scale = scale
        self.opacity = opacity
    }
}

/// Liquid Glass material descriptor emitted by `.glassEffect(material:blurRadius:)`.
public struct GlassEffect: Codable, Equatable, Sendable {
    public var material: String
    public var blurRadius: Double

    public init(material: String = "liquid", blurRadius: Double = 20) {
        self.material = material
        self.blurRadius = blurRadius
    }
}

/// Style dictionary compatible with `@openpeach/core` layout and compositor engines.
public struct SceneStyle: Codable, Equatable, Sendable {
    public var flexDirection: String?
    public var padding: Double?
    public var paddingHorizontal: Double?
    public var paddingVertical: Double?
    public var gap: Double?
    public var width: Double?
    public var height: Double?
    public var flex: Double?
    public var alignItems: String?
    public var justifyContent: String?
    public var fontSize: Double?
    public var fontWeight: String?
    public var backgroundColor: String?
    public var color: String?
    public var borderRadius: Double?
    public var borderColor: String?
    public var borderWidth: Double?
    public var overflow: String?
    public var position: String?
    public var zIndex: Int?
    public var translateX: Double?
    public var translateY: Double?
    public var scale: Double?
    public var opacity: Double?
    public var glassEffect: GlassEffect?

    public init(
        flexDirection: String? = nil,
        padding: Double? = nil,
        paddingHorizontal: Double? = nil,
        paddingVertical: Double? = nil,
        gap: Double? = nil,
        width: Double? = nil,
        height: Double? = nil,
        flex: Double? = nil,
        alignItems: String? = nil,
        justifyContent: String? = nil,
        fontSize: Double? = nil,
        fontWeight: String? = nil,
        backgroundColor: String? = nil,
        color: String? = nil,
        borderRadius: Double? = nil,
        borderColor: String? = nil,
        borderWidth: Double? = nil,
        overflow: String? = nil,
        position: String? = nil,
        zIndex: Int? = nil,
        translateX: Double? = nil,
        translateY: Double? = nil,
        scale: Double? = nil,
        opacity: Double? = nil,
        glassEffect: GlassEffect? = nil
    ) {
        self.flexDirection = flexDirection
        self.padding = padding
        self.paddingHorizontal = paddingHorizontal
        self.paddingVertical = paddingVertical
        self.gap = gap
        self.width = width
        self.height = height
        self.flex = flex
        self.alignItems = alignItems
        self.justifyContent = justifyContent
        self.fontSize = fontSize
        self.fontWeight = fontWeight
        self.backgroundColor = backgroundColor
        self.color = color
        self.borderRadius = borderRadius
        self.borderColor = borderColor
        self.borderWidth = borderWidth
        self.overflow = overflow
        self.position = position
        self.zIndex = zIndex
        self.translateX = translateX
        self.translateY = translateY
        self.scale = scale
        self.opacity = opacity
        self.glassEffect = glassEffect
    }
}

/// Clean-room OpenPeach Scene IR node shared across UIKit, SwiftUI, and CoreAnimation layers.
public struct SceneNode: Codable, Equatable, Sendable {
    public var type: String
    public var testID: String?
    public var text: String?
    public var placeholder: String?
    public var accessibilityRole: String?
    public var accessibilityLabel: String?
    public var scrollOffset: Double?
    public var style: SceneStyle
    public var modelRect: SceneRect?
    public var presentationRect: SceneRect?
    public var presentationTransform: SceneTransform?
    public var children: [SceneNode]

    public init(
        type: String,
        testID: String? = nil,
        text: String? = nil,
        placeholder: String? = nil,
        accessibilityRole: String? = nil,
        accessibilityLabel: String? = nil,
        scrollOffset: Double? = nil,
        style: SceneStyle = SceneStyle(),
        modelRect: SceneRect? = nil,
        presentationRect: SceneRect? = nil,
        presentationTransform: SceneTransform? = nil,
        children: [SceneNode] = []
    ) {
        self.type = type
        self.testID = testID
        self.text = text
        self.placeholder = placeholder
        self.accessibilityRole = accessibilityRole
        self.accessibilityLabel = accessibilityLabel
        self.scrollOffset = scrollOffset
        self.style = style
        self.modelRect = modelRect
        self.presentationRect = presentationRect
        self.presentationTransform = presentationTransform
        self.children = children
    }
}

/// Deterministic JSON serializer for OpenPeach Scene IR.
public enum SceneSerializer {
    public static func encodeJSON(_ node: SceneNode) throws -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(node)
        return String(decoding: data, as: UTF8.self)
    }

    public static func encodeJSON(_ view: any OpenPeachView) throws -> String {
        try encodeJSON(view.toSceneNode())
    }

    public static func encodeJSON(_ view: UIView) throws -> String {
        try encodeJSON(view.toSceneNode())
    }

    public static func encodeJSON(_ viewController: UIViewController) throws -> String {
        try encodeJSON(viewController.toSceneNode())
    }

    public static func encodeJSON(_ layer: CALayer) throws -> String {
        try encodeJSON(layer.toSceneNode())
    }

    public static func decodeJSON(_ json: String) throws -> SceneNode {
        let decoder = JSONDecoder()
        return try decoder.decode(SceneNode.self, from: Data(json.utf8))
    }
}
