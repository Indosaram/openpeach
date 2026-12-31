import CoreGraphics
import Foundation
import simd
import SwiftUI
import UIKit

public struct SCNVector3: Equatable, Sendable {
    public var x: Float, y: Float, z: Float
    public init(_ x: Float = 0, _ y: Float = 0, _ z: Float = 0) { self.x = x; self.y = y; self.z = z }
    public init(x: Float, y: Float, z: Float) { self.x = x; self.y = y; self.z = z }
}

public final class SCNMaterialProperty: @unchecked Sendable {
    public var contents: Any?
    public init(contents: Any? = nil) { self.contents = contents }
}

public final class SCNMaterial: @unchecked Sendable {
    public var name: String?
    public var diffuse = SCNMaterialProperty()
    public var metalness = SCNMaterialProperty(contents: Float(0.0))
    public var roughness = SCNMaterialProperty(contents: Float(0.5))
    public var lightingModel: String = "physicallyBased"
    public init() {}
}

open class SCNGeometry: @unchecked Sendable {
    public var materials: [SCNMaterial] = [SCNMaterial()]
    public var firstMaterial: SCNMaterial? { materials.first }
    public init() {}
}

public final class SCNBox: SCNGeometry, @unchecked Sendable {
    public var width: CGFloat, height: CGFloat, length: CGFloat, chamferRadius: CGFloat
    public init(width: CGFloat, height: CGFloat, length: CGFloat, chamferRadius: CGFloat = 0) {
        self.width = width; self.height = height; self.length = length; self.chamferRadius = chamferRadius
        super.init()
    }
}

public final class SCNSphere: SCNGeometry, @unchecked Sendable {
    public var radius: CGFloat
    public init(radius: CGFloat) { self.radius = radius; super.init() }
}

public final class SCNPlane: SCNGeometry, @unchecked Sendable {
    public var width: CGFloat, height: CGFloat
    public init(width: CGFloat, height: CGFloat) { self.width = width; self.height = height; super.init() }
}

public final class SCNCamera: @unchecked Sendable {
    public var fieldOfView: CGFloat = 60
    public var zNear: Double = 0.1
    public var zFar: Double = 1000
    public init() {}
}

public final class SCNLight: @unchecked Sendable {
    public var type: String = "omni"
    public var intensity: CGFloat = 1000
    public init() {}
}

open class SCNNode: @unchecked Sendable {
    public var name: String?
    public var geometry: SCNGeometry?
    public var camera: SCNCamera?
    public var light: SCNLight?
    public var position: SCNVector3 = SCNVector3()
    public var eulerAngles: SCNVector3 = SCNVector3()
    public var scale: SCNVector3 = SCNVector3(1, 1, 1)
    public private(set) var childNodes: [SCNNode] = []

    public init(geometry: SCNGeometry? = nil) { self.geometry = geometry }

    public func addChildNode(_ child: SCNNode) { childNodes.append(child) }
    public func childNode(withName name: String, recursively: Bool = true) -> SCNNode? {
        for c in childNodes {
            if c.name == name { return c }
            if recursively, let hit = c.childNode(withName: name, recursively: true) { return hit }
        }
        return nil
    }
}

public struct OpenPeachScene3DCameraDescriptor: Codable, Equatable, Sendable {
    public var eye: [Float]
    public var target: [Float]
    public var fovDeg: Float
    public init(eye: [Float] = [0, 1.5, 4.0], target: [Float] = [0, 0, 0], fovDeg: Float = 60.0) {
        self.eye = eye; self.target = target; self.fovDeg = fovDeg
    }
}

public struct OpenPeachScene3DMaterialDescriptor: Codable, Equatable, Sendable {
    public var r: Float
    public var g: Float
    public var b: Float
    public var metallic: Float
    public var roughness: Float
    public init(r: Float = 0.85, g: Float = 0.45, b: Float = 0.25, metallic: Float = 0.0, roughness: Float = 0.5) {
        self.r = r; self.g = g; self.b = b; self.metallic = metallic; self.roughness = roughness
    }
}

public struct OpenPeachScene3DNodeDescriptor: Codable, Equatable, Sendable {
    public var name: String?
    public var kind: String
    public var position: [Float]
    public var size: Float
    public var rotationYRad: Float
    public var material: OpenPeachScene3DMaterialDescriptor
    public init(
        name: String? = nil,
        kind: String = "box",
        position: [Float] = [0, 0, 0],
        size: Float = 1.0,
        rotationYRad: Float = 0.0,
        material: OpenPeachScene3DMaterialDescriptor = OpenPeachScene3DMaterialDescriptor()
    ) {
        self.name = name
        self.kind = kind
        self.position = position
        self.size = size
        self.rotationYRad = rotationYRad
        self.material = material
    }
}

public struct OpenPeachScene3DRenderDescriptor: Codable, Equatable, Sendable {
    public var framework: String
    public var width: Int
    public var height: Int
    public var camera: OpenPeachScene3DCameraDescriptor
    public var nodes: [OpenPeachScene3DNodeDescriptor]
    public init(
        framework: String = "SceneKit",
        width: Int = 320,
        height: Int = 240,
        camera: OpenPeachScene3DCameraDescriptor = OpenPeachScene3DCameraDescriptor(),
        nodes: [OpenPeachScene3DNodeDescriptor] = []
    ) {
        self.framework = framework
        self.width = width
        self.height = height
        self.camera = camera
        self.nodes = nodes
    }

    public func toJSONString() -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        if let data = try? encoder.encode(self), let json = String(data: data, encoding: .utf8) {
            return json
        }
        return "{\"camera\":{\"eye\":[0,1.5,4],\"fovDeg\":55,\"target\":[0,0,0]},\"framework\":\"SceneKit\",\"height\":\(height),\"nodes\":[],\"width\":\(width)}"
    }
}

private func extractScalar(_ value: Any?, default defaultValue: Float) -> Float {
    if let f = value as? Float { return f }
    if let d = value as? Double { return Float(d) }
    if let c = value as? CGFloat { return Float(c) }
    if let i = value as? Int { return Float(i) }
    return defaultValue
}

private func extractColorRGB(_ value: Any?) -> (Float, Float, Float) {
    if let color = value as? UIColor {
        var r: CGFloat = 0.85, g: CGFloat = 0.45, b: CGFloat = 0.25, a: CGFloat = 1.0
        if color.getRed(&r, green: &g, blue: &b, alpha: &a) {
            return (Float(r), Float(g), Float(b))
        }
    }
    if let arr = value as? [Float], arr.count >= 3 {
        return (arr[0], arr[1], arr[2])
    }
    if let arr = value as? [Double], arr.count >= 3 {
        return (Float(arr[0]), Float(arr[1]), Float(arr[2]))
    }
    return (0.85, 0.45, 0.25)
}

public final class SCNScene: @unchecked Sendable {
    public let rootNode = SCNNode()
    public init() {}

    public func openpeachRenderDescriptorStruct(width: Int = 320, height: Int = 240) -> OpenPeachScene3DRenderDescriptor {
        var camera = OpenPeachScene3DCameraDescriptor(eye: [0, 1.5, 4.0], target: [0, 0, 0], fovDeg: 60.0)
        var foundCamera = false
        var nodes: [OpenPeachScene3DNodeDescriptor] = []

        func walk(
            _ node: SCNNode,
            parentPos: SCNVector3,
            parentScale: SCNVector3,
            parentRotY: Float
        ) {
            let worldPos = SCNVector3(
                parentPos.x + node.position.x * parentScale.x,
                parentPos.y + node.position.y * parentScale.y,
                parentPos.z + node.position.z * parentScale.z
            )
            let worldScale = SCNVector3(
                parentScale.x * node.scale.x,
                parentScale.y * node.scale.y,
                parentScale.z * node.scale.z
            )
            let worldRotY = parentRotY + node.eulerAngles.y

            if let cam = node.camera, !foundCamera {
                camera = OpenPeachScene3DCameraDescriptor(
                    eye: [worldPos.x, worldPos.y, worldPos.z],
                    target: [0, 0, 0],
                    fovDeg: Float(cam.fieldOfView)
                )
                foundCamera = true
            }

            if let geom = node.geometry {
                let kind: String
                let baseSize: Float
                if let box = geom as? SCNBox {
                    kind = "box"
                    baseSize = Float((box.width + box.height + box.length) / 3.0)
                } else if let sphere = geom as? SCNSphere {
                    kind = "sphere"
                    baseSize = Float(sphere.radius * 2.0)
                } else if let plane = geom as? SCNPlane {
                    kind = "plane"
                    baseSize = Float(max(plane.width, plane.height))
                } else {
                    kind = "mesh"
                    baseSize = 1.0
                }
                let avgScale = (abs(worldScale.x) + abs(worldScale.y) + abs(worldScale.z)) / 3.0
                let mat = geom.firstMaterial
                let (r, g, b) = extractColorRGB(mat?.diffuse.contents)
                let metallic = extractScalar(mat?.metalness.contents, default: 0.0)
                let roughness = extractScalar(mat?.roughness.contents, default: 0.5)
                nodes.append(
                    OpenPeachScene3DNodeDescriptor(
                        name: node.name,
                        kind: kind,
                        position: [worldPos.x, worldPos.y, worldPos.z],
                        size: max(0.01, baseSize * avgScale),
                        rotationYRad: worldRotY,
                        material: OpenPeachScene3DMaterialDescriptor(
                            r: r, g: g, b: b, metallic: metallic, roughness: roughness
                        )
                    )
                )
            }

            for child in node.childNodes {
                walk(child, parentPos: worldPos, parentScale: worldScale, parentRotY: worldRotY)
            }
        }

        walk(rootNode, parentPos: SCNVector3(), parentScale: SCNVector3(1, 1, 1), parentRotY: 0)
        return OpenPeachScene3DRenderDescriptor(
            framework: "SceneKit",
            width: max(1, width),
            height: max(1, height),
            camera: camera,
            nodes: nodes
        )
    }

    public func openpeachRenderDescriptor(width: Int = 320, height: Int = 240) -> String {
        openpeachRenderDescriptorStruct(width: width, height: height).toJSONString()
    }
}

public final class SCNView: UIView {
    public var scene: SCNScene? {
        didSet { _syncScene3DSemantics() }
    }
    public var allowsCameraControl: Bool = false
    public var autoenablesDefaultLighting: Bool = true

    public override init(frame: CGRect) {
        super.init(frame: frame)
        _syncScene3DSemantics()
    }

    public override func layoutSubviews() {
        super.layoutSubviews()
        _syncScene3DSemantics()
    }

    public func openpeachRenderDescriptor() -> String? {
        guard let scene else { return nil }
        let w = bounds.width > 1 ? Int(bounds.width.rounded()) : 320
        let h = bounds.height > 1 ? Int(bounds.height.rounded()) : 240
        return scene.openpeachRenderDescriptor(width: w, height: h)
    }

    private func _syncScene3DSemantics() {
        guard let desc = openpeachRenderDescriptor() else { return }
        _openpeachSetLayerSemantics(
            role: 0,
            textValue: desc,
            title: "SceneKit",
            actionTarget: "openpeach:scene3d"
        )
    }
}

public struct SceneView: View {
    public let scene: SCNScene?
    public init(scene: SCNScene?) { self.scene = scene }
    public var body: some View {
        let count = scene?.rootNode.childNodes.count ?? 0
        ZStack {
            Color(red: 0.08, green: 0.09, blue: 0.12)
        }
        ._openpeachLayerSemantics(
            role: 0,
            textValue: scene?.openpeachRenderDescriptor(),
            title: "SceneKit (\(count) nodes)",
            actionTarget: "openpeach:scene3d"
        )
    }
}
