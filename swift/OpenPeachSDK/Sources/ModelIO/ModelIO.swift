import Foundation
import simd

public struct MDLMesh: Sendable {
    public let name: String
    public let vertices: [simd_float3]
    public let indices: [UInt32]

    public init(name: String, vertices: [simd_float3], indices: [UInt32]) {
        self.name = name; self.vertices = vertices; self.indices = indices
    }

    public static func newBox(withDimensions dim: simd_float3) -> MDLMesh {
        let hx = dim.x * 0.5, hy = dim.y * 0.5, hz = dim.z * 0.5
        let verts: [simd_float3] = [
            simd_float3(-hx, -hy, hz), simd_float3(hx, -hy, hz), simd_float3(hx, hy, hz), simd_float3(-hx, hy, hz),
            simd_float3(-hx, -hy, -hz), simd_float3(hx, -hy, -hz), simd_float3(hx, hy, -hz), simd_float3(-hx, hy, -hz),
        ]
        let idx: [UInt32] = [0,1,2, 0,2,3, 1,5,6, 1,6,2, 5,4,7, 5,7,6, 4,0,3, 4,3,7, 3,2,6, 3,6,7, 4,5,1, 4,1,0]
        return MDLMesh(name: "Box", vertices: verts, indices: idx)
    }

    public static func parseOBJ(_ objText: String, name: String = "OBJMesh") -> MDLMesh {
        var verts: [simd_float3] = []
        var indices: [UInt32] = []
        for raw in objText.components(separatedBy: .newlines) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("v ") {
                let parts = line.split(separator: " ").dropFirst().compactMap { Float($0) }
                if parts.count >= 3 { verts.append(simd_float3(parts[0], parts[1], parts[2])) }
            } else if line.hasPrefix("f ") {
                let faceIdx = line.split(separator: " ").dropFirst().compactMap { tok -> UInt32? in
                    guard let first = tok.split(separator: "/").first, let n = Int(first), n != 0 else { return nil }
                    let resolved = n > 0 ? (n - 1) : (verts.count + n)
                    guard resolved >= 0, resolved < verts.count else { return nil }
                    return UInt32(resolved)
                }
                if faceIdx.count >= 3 {
                    for i in 1..<(faceIdx.count - 1) {
                        indices.append(contentsOf: [faceIdx[0], faceIdx[i], faceIdx[i + 1]])
                    }
                }
            }
        }
        return MDLMesh(name: name, vertices: verts, indices: indices)
    }
}

public final class MDLAsset: @unchecked Sendable {
    public let url: URL?
    public private(set) var meshes: [MDLMesh] = []

    public init(url: URL) {
        self.url = url
        if let text = try? String(contentsOf: url, encoding: .utf8), url.pathExtension.lowercased() == "obj" {
            self.meshes = [MDLMesh.parseOBJ(text, name: url.deletingPathExtension().lastPathComponent)]
        }
    }

    public init(meshes: [MDLMesh]) {
        self.url = nil
        self.meshes = meshes
    }

    public var count: Int { meshes.count }
}
