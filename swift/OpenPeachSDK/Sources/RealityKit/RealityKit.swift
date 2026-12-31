import Foundation
#if canImport(Darwin)
import Darwin
#elseif os(WASI)
import WASILibc
#elseif canImport(Glibc)
import Glibc
#elseif canImport(Musl)
import Musl
#elseif canImport(CRT)
import CRT
#endif
import simd
import SwiftUI

public struct MeshResource: Sendable {
    public let kind: String
    public let dimensions: simd_float3
    public static func generateBox(size: Float, cornerRadius: Float = 0) -> MeshResource {
        MeshResource(kind: "box", dimensions: simd_float3(size, size, size))
    }
    public static func generateSphere(radius: Float) -> MeshResource {
        MeshResource(kind: "sphere", dimensions: simd_float3(radius * 2, radius * 2, radius * 2))
    }
    public static func generatePlane(width: Float, depth: Float) -> MeshResource {
        MeshResource(kind: "plane", dimensions: simd_float3(width, 0, depth))
    }
}

public protocol Material: Sendable {}

public struct SimpleMaterial: Material, Sendable {
    public var color: [Float]
    public var roughness: Float
    public var isMetallic: Bool
    public init(roughness: Float = 0.4, isMetallic: Bool = false, color: [Float] = [0.25, 0.65, 0.95]) {
        self.roughness = roughness; self.isMetallic = isMetallic; self.color = color
    }
}

public struct PhysicallyBasedMaterial: Material, Sendable {
    public var baseColor: [Float] = [0.9, 0.35, 0.2]
    public var metallic: Float = 0.0
    public var roughness: Float = 0.5
    public var clearcoat: Float = 0.0
    public init() {}
}

public struct RealityKitCameraDescriptor: Codable, Equatable, Sendable {
    public var eye: [Float]
    public var target: [Float]
    public var fovDeg: Float
    public init(eye: [Float] = [0, 1.5, 4.0], target: [Float] = [0, 0, 0], fovDeg: Float = 55.0) {
        self.eye = eye; self.target = target; self.fovDeg = fovDeg
    }
}

public struct RealityKitMaterialDescriptor: Codable, Equatable, Sendable {
    public var r: Float
    public var g: Float
    public var b: Float
    public var metallic: Float
    public var roughness: Float
    public init(r: Float = 0.9, g: Float = 0.35, b: Float = 0.2, metallic: Float = 0.0, roughness: Float = 0.5) {
        self.r = r; self.g = g; self.b = b; self.metallic = metallic; self.roughness = roughness
    }
}

public struct RealityKitNodeDescriptor: Codable, Equatable, Sendable {
    public var name: String?
    public var kind: String
    public var position: [Float]
    public var size: Float
    public var rotationYRad: Float
    public var material: RealityKitMaterialDescriptor
    public init(
        name: String? = nil,
        kind: String = "box",
        position: [Float] = [0, 0, 0],
        size: Float = 1.0,
        rotationYRad: Float = 0.0,
        material: RealityKitMaterialDescriptor = RealityKitMaterialDescriptor()
    ) {
        self.name = name
        self.kind = kind
        self.position = position
        self.size = size
        self.rotationYRad = rotationYRad
        self.material = material
    }
}

public struct RealityKitRenderDescriptor: Codable, Equatable, Sendable {
    public var framework: String
    public var width: Int
    public var height: Int
    public var camera: RealityKitCameraDescriptor
    public var nodes: [RealityKitNodeDescriptor]
    public init(
        framework: String = "RealityKit",
        width: Int = 320,
        height: Int = 240,
        camera: RealityKitCameraDescriptor = RealityKitCameraDescriptor(),
        nodes: [RealityKitNodeDescriptor] = []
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
        return "{\"camera\":{\"eye\":[0,1.5,4],\"fovDeg\":55,\"target\":[0,0,0]},\"framework\":\"RealityKit\",\"height\":\(height),\"nodes\":[],\"width\":\(width)}"
    }
}

private func yawFromQuaternion(_ q: simd_quatf) -> Float {
    let v = q.normalized.vector
    let sinyCosp = 2.0 * (v.w * v.y + v.x * v.z)
    let cosyCosp = 1.0 - 2.0 * (v.x * v.x + v.y * v.y)
    return Float(atan2(Double(sinyCosp), Double(cosyCosp)))
}

private func extractRealityMaterial(_ materials: [any Material]) -> RealityKitMaterialDescriptor {
    guard let first = materials.first else {
        return RealityKitMaterialDescriptor()
    }
    if let pbr = first as? PhysicallyBasedMaterial {
        let r = pbr.baseColor.count > 0 ? pbr.baseColor[0] : 0.9
        let g = pbr.baseColor.count > 1 ? pbr.baseColor[1] : 0.35
        let b = pbr.baseColor.count > 2 ? pbr.baseColor[2] : 0.2
        return RealityKitMaterialDescriptor(r: r, g: g, b: b, metallic: pbr.metallic, roughness: pbr.roughness)
    }
    if let simple = first as? SimpleMaterial {
        let r = simple.color.count > 0 ? simple.color[0] : 0.25
        let g = simple.color.count > 1 ? simple.color[1] : 0.65
        let b = simple.color.count > 2 ? simple.color[2] : 0.95
        return RealityKitMaterialDescriptor(
            r: r,
            g: g,
            b: b,
            metallic: simple.isMetallic ? 1.0 : 0.0,
            roughness: simple.roughness
        )
    }
    return RealityKitMaterialDescriptor()
}

private func collectRealityNodes(
    from entity: Entity,
    parentPos: simd_float3,
    parentScale: simd_float3,
    parentRotY: Float,
    into out: inout [RealityKitNodeDescriptor]
) {
    let sx = entity.position.x * parentScale.x
    let sy = entity.position.y * parentScale.y
    let sz = entity.position.z * parentScale.z
    let c = Float(cos(Double(parentRotY)))
    let s = Float(sin(Double(parentRotY)))
    let worldPos = simd_float3(
        parentPos.x + (sx * c + sz * s),
        parentPos.y + sy,
        parentPos.z + (-sx * s + sz * c)
    )
    let worldScale = simd_float3(
        parentScale.x * entity.scale.x,
        parentScale.y * entity.scale.y,
        parentScale.z * entity.scale.z
    )
    let worldRotY = parentRotY + yawFromQuaternion(entity.orientation)

    if let model = entity as? ModelEntity {
        let dims = model.mesh.dimensions
        let baseSize = max(0.01, max(dims.x, max(dims.y, dims.z)))
        let avgScale = (abs(worldScale.x) + abs(worldScale.y) + abs(worldScale.z)) / 3.0
        out.append(
            RealityKitNodeDescriptor(
                name: entity.name.isEmpty ? nil : entity.name,
                kind: model.mesh.kind,
                position: [worldPos.x, worldPos.y, worldPos.z],
                size: max(0.01, baseSize * avgScale),
                rotationYRad: worldRotY,
                material: extractRealityMaterial(model.materials)
            )
        )
    }

    for child in entity.children {
        collectRealityNodes(
            from: child,
            parentPos: worldPos,
            parentScale: worldScale,
            parentRotY: worldRotY,
            into: &out
        )
    }
}

open class Entity: @unchecked Sendable {
    public var name: String = ""
    public var position: simd_float3 = .zero
    public var orientation: simd_quatf = simd_quatf(ix: 0, iy: 0, iz: 0, r: 1)
    public var scale: simd_float3 = simd_float3(1, 1, 1)
    public private(set) var children: [Entity] = []

    public init() {}
    public func addChild(_ child: Entity) { children.append(child) }

    public func openpeachRenderDescriptorStruct(width: Int = 320, height: Int = 240) -> RealityKitRenderDescriptor {
        var nodes: [RealityKitNodeDescriptor] = []
        collectRealityNodes(
            from: self,
            parentPos: .zero,
            parentScale: simd_float3(1, 1, 1),
            parentRotY: 0,
            into: &nodes
        )
        return RealityKitRenderDescriptor(
            framework: "RealityKit",
            width: max(1, width),
            height: max(1, height),
            camera: RealityKitCameraDescriptor(),
            nodes: nodes
        )
    }

    public func openpeachRenderDescriptor(width: Int = 320, height: Int = 240) -> String {
        openpeachRenderDescriptorStruct(width: width, height: height).toJSONString()
    }
}

public final class ModelEntity: Entity, @unchecked Sendable {
    public var mesh: MeshResource
    public var materials: [any Material]

    public init(mesh: MeshResource, materials: [any Material] = [SimpleMaterial()]) {
        self.mesh = mesh
        self.materials = materials
        super.init()
    }
}

public final class AnchorEntity: Entity, @unchecked Sendable {
    public let anchorTarget: String
    public init(world position: simd_float3 = .zero) {
        self.anchorTarget = "world"
        super.init()
        self.position = position
    }
}

public final class RealityViewContent: @unchecked Sendable {
    public private(set) var entities: [Entity] = []
    public init() {}
    public func add(_ entity: Entity) { entities.append(entity) }

    public func openpeachRenderDescriptorStruct(width: Int = 320, height: Int = 240) -> RealityKitRenderDescriptor {
        var nodes: [RealityKitNodeDescriptor] = []
        for entity in entities {
            collectRealityNodes(
                from: entity,
                parentPos: .zero,
                parentScale: simd_float3(1, 1, 1),
                parentRotY: 0,
                into: &nodes
            )
        }
        return RealityKitRenderDescriptor(
            framework: "RealityKit",
            width: max(1, width),
            height: max(1, height),
            camera: RealityKitCameraDescriptor(),
            nodes: nodes
        )
    }

    public func openpeachRenderDescriptor(width: Int = 320, height: Int = 240) -> String {
        openpeachRenderDescriptorStruct(width: width, height: height).toJSONString()
    }
}

public struct RealityView: View {
    public let content: RealityViewContent
    public init(_ make: (RealityViewContent) -> Void) {
        let c = RealityViewContent()
        make(c)
        self.content = c
    }
    public func openpeachRenderDescriptor(width: Int = 320, height: Int = 240) -> String {
        content.openpeachRenderDescriptor(width: width, height: height)
    }
    public var body: some View {
        ZStack {
            Color(red: 0.07, green: 0.08, blue: 0.11)
        }
        ._openpeachLayerSemantics(
            role: 0,
            textValue: openpeachRenderDescriptor(),
            title: "RealityKit (\(content.entities.count) entities)",
            actionTarget: "openpeach:scene3d"
        )
    }
}
