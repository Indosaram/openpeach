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

public final class SCNScene: @unchecked Sendable {
    public let rootNode = SCNNode()
    public init() {}
}

public final class SCNView: UIView {
    public var scene: SCNScene?
    public var allowsCameraControl: Bool = false
    public var autoenablesDefaultLighting: Bool = true
}

public struct SceneView: View {
    public let scene: SCNScene?
    public init(scene: SCNScene?) { self.scene = scene }
    public var body: some View {
        let count = scene?.rootNode.childNodes.count ?? 0
        ZStack {
            Color(red: 0.08, green: 0.09, blue: 0.12)
            Text("SceneKit (\(count) nodes)").font(.caption).foregroundColor(.secondary)
        }
    }
}
