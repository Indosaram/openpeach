import Foundation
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
    public var roughness: Float
    public var isMetallic: Bool
    public init(roughness: Float = 0.4, isMetallic: Bool = false) {
        self.roughness = roughness; self.isMetallic = isMetallic
    }
}

public struct PhysicallyBasedMaterial: Material, Sendable {
    public var metallic: Float = 0.0
    public var roughness: Float = 0.5
    public var clearcoat: Float = 0.0
    public init() {}
}

open class Entity: @unchecked Sendable {
    public var name: String = ""
    public var position: simd_float3 = .zero
    public var orientation: simd_quatf = simd_quatf(ix: 0, iy: 0, iz: 0, r: 1)
    public var scale: simd_float3 = simd_float3(1, 1, 1)
    public private(set) var children: [Entity] = []

    public init() {}
    public func addChild(_ child: Entity) { children.append(child) }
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
}

public struct RealityView: View {
    public let content: RealityViewContent
    public init(_ make: (RealityViewContent) -> Void) {
        let c = RealityViewContent()
        make(c)
        self.content = c
    }
    public var body: some View {
        ZStack {
            Color(red: 0.07, green: 0.08, blue: 0.11)
            Text("RealityKit (\(content.entities.count) entities)").font(.caption).foregroundColor(.secondary)
        }
    }
}
