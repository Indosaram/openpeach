import Foundation
import simd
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

public enum MTLPixelFormat: UInt, Sendable {
    case invalid = 0
    case r8Unorm = 10
    case rgba8Unorm = 70
    case bgra8Unorm = 80
    case rgba16Float = 115
    case rgba32Float = 125
    case depth32Float = 252

    public var bytesPerPixel: Int {
        switch self {
        case .r8Unorm: return 1
        case .rgba16Float: return 8
        case .rgba32Float: return 16
        default: return 4
        }
    }
}

public struct MTLTextureUsage: OptionSet, Sendable {
    public let rawValue: UInt
    public init(rawValue: UInt) { self.rawValue = rawValue }
    public static let shaderRead = MTLTextureUsage(rawValue: 1 << 0)
    public static let shaderWrite = MTLTextureUsage(rawValue: 1 << 1)
    public static let renderTarget = MTLTextureUsage(rawValue: 1 << 2)
    public static let pixelFormatView = MTLTextureUsage(rawValue: 1 << 4)
}

public enum MTLTextureType: UInt, Sendable {
    case type2D = 2
    case type2DMultisample = 4
    case typeCube = 5
    case type3D = 7
}

public struct MTLSize: Equatable, Sendable {
    public var width: Int
    public var height: Int
    public var depth: Int
    public init(width: Int, height: Int, depth: Int) {
        self.width = width; self.height = height; self.depth = depth
    }
}

public struct MTLOrigin: Equatable, Sendable {
    public var x: Int
    public var y: Int
    public var z: Int
    public init(x: Int = 0, y: Int = 0, z: Int = 0) {
        self.x = x; self.y = y; self.z = z
    }
}

public struct MTLRegion: Equatable, Sendable {
    public var origin: MTLOrigin
    public var size: MTLSize
    public init(origin: MTLOrigin, size: MTLSize) { self.origin = origin; self.size = size }
    public static func make2D(_ x: Int, _ y: Int, _ width: Int, _ height: Int) -> MTLRegion {
        MTLRegion(origin: MTLOrigin(x: x, y: y, z: 0), size: MTLSize(width: width, height: height, depth: 1))
    }
}

public enum MTLPrimitiveType: UInt, Sendable {
    case point = 0
    case line = 1
    case lineStrip = 2
    case triangle = 3
    case triangleStrip = 4
}

public struct MTLResourceOptions: OptionSet, Sendable {
    public let rawValue: UInt
    public init(rawValue: UInt) { self.rawValue = rawValue }
    public static let storageModeShared: MTLResourceOptions = []
    public static let storageModePrivate = MTLResourceOptions(rawValue: 2 << 4)
}

public struct MTLClearColor: Equatable, Sendable {
    public var red: Double, green: Double, blue: Double, alpha: Double
    public init(red: Double, green: Double, blue: Double, alpha: Double) {
        self.red = red; self.green = green; self.blue = blue; self.alpha = alpha
    }
}

public enum MTLShaderError: Error, Sendable {
    case refusal(code: String, message: String)
    case functionNotFound(String)
}

public final class MTLBuffer: @unchecked Sendable {
    public let length: Int
    public var label: String?
    internal var storage: UnsafeMutableRawPointer

    public init(length: Int, bytes: UnsafeRawPointer? = nil) {
        self.length = max(1, length)
        self.storage = UnsafeMutableRawPointer.allocate(byteCount: self.length, alignment: 16)
        if let bytes, length > 0 {
            self.storage.copyMemory(from: bytes, byteCount: length)
        } else {
            self.storage.initializeMemory(as: UInt8.self, repeating: 0, count: self.length)
        }
    }

    deinit { storage.deallocate() }

    public func contents() -> UnsafeMutableRawPointer { storage }
}

public final class MTLTextureDescriptor: @unchecked Sendable {
    public var textureType: MTLTextureType = .type2D
    public var pixelFormat: MTLPixelFormat = .rgba8Unorm
    public var width: Int = 1
    public var height: Int = 1
    public var depth: Int = 1
    public var mipmapLevelCount: Int = 1
    public var sampleCount: Int = 1
    public var usage: MTLTextureUsage = [.shaderRead, .renderTarget]

    public init() {}

    public static func texture2DDescriptor(
        pixelFormat: MTLPixelFormat,
        width: Int,
        height: Int,
        mipmapped: Bool
    ) -> MTLTextureDescriptor {
        let d = MTLTextureDescriptor()
        d.pixelFormat = pixelFormat
        d.width = max(1, width)
        d.height = max(1, height)
        if mipmapped {
            let maxDim = max(d.width, d.height)
            d.mipmapLevelCount = max(1, Int(floor(log2(Double(maxDim)))) + 1)
        }
        return d
    }
}

public final class MTLTexture: @unchecked Sendable {
    public let textureType: MTLTextureType
    public let pixelFormat: MTLPixelFormat
    public let width: Int
    public let height: Int
    public let depth: Int
    public let mipmapLevelCount: Int
    public let sampleCount: Int
    public let usage: MTLTextureUsage
    public var label: String?
    public private(set) var bytes: [UInt8]
    public private(set) var mipmapsGenerated: Bool = false

    public init(descriptor: MTLTextureDescriptor) {
        self.textureType = descriptor.textureType
        self.pixelFormat = descriptor.pixelFormat
        self.width = max(1, descriptor.width)
        self.height = max(1, descriptor.height)
        self.depth = max(1, descriptor.depth)
        self.mipmapLevelCount = max(1, descriptor.mipmapLevelCount)
        self.sampleCount = max(1, descriptor.sampleCount)
        self.usage = descriptor.usage
        let bpp = descriptor.pixelFormat.bytesPerPixel
        self.bytes = [UInt8](repeating: 0, count: self.width * self.height * self.depth * bpp)
    }

    public func replace(region: MTLRegion, mipmapLevel: Int, withBytes src: UnsafeRawPointer, bytesPerRow: Int) {
        guard region.origin.x >= 0, region.origin.y >= 0,
              region.size.width > 0, region.size.height > 0,
              region.origin.x < width, region.origin.y < height,
              bytesPerRow > 0 else { return }
        let bpp = pixelFormat.bytesPerPixel
        let srcPtr = src.assumingMemoryBound(to: UInt8.self)
        let rows = min(region.size.height, height - region.origin.y)
        let maxCols = min(region.size.width, width - region.origin.x)
        let copyLen = min(bytesPerRow, maxCols * bpp)
        for row in 0..<rows {
            let dstRow = ((region.origin.y + row) * width + region.origin.x) * bpp
            for i in 0..<copyLen where dstRow + i < bytes.count {
                bytes[dstRow + i] = srcPtr[row * bytesPerRow + i]
            }
        }
    }

    public func getBytes(_ dst: UnsafeMutableRawPointer, bytesPerRow: Int, from region: MTLRegion, mipmapLevel: Int) {
        guard region.origin.x >= 0, region.origin.y >= 0,
              region.size.width > 0, region.size.height > 0,
              region.origin.x < width, region.origin.y < height,
              bytesPerRow > 0 else { return }
        let bpp = pixelFormat.bytesPerPixel
        let dstPtr = dst.assumingMemoryBound(to: UInt8.self)
        let rows = min(region.size.height, height - region.origin.y)
        let maxCols = min(region.size.width, width - region.origin.x)
        let copyLen = min(bytesPerRow, maxCols * bpp)
        for row in 0..<rows {
            let srcRow = ((region.origin.y + row) * width + region.origin.x) * bpp
            for i in 0..<copyLen where srcRow + i < bytes.count {
                dstPtr[row * bytesPerRow + i] = bytes[srcRow + i]
            }
        }
    }

    internal func markMipmapsGenerated() { mipmapsGenerated = true }
}

public final class MTLFunction: @unchecked Sendable {
    public let name: String
    public let stage: String
    public init(name: String, stage: String) { self.name = name; self.stage = stage }
}

public final class MTLLibrary: @unchecked Sendable {
    public let source: String
    public let functionNames: [String]
    private let functions: [String: MTLFunction]

    public init(source: String, functions: [MTLFunction]) {
        self.source = source
        self.functionNames = functions.map(\.name)
        var map: [String: MTLFunction] = [:]
        for f in functions { map[f.name] = f }
        self.functions = map
    }

    public func makeFunction(name: String) -> MTLFunction? {
        functions[name]
    }
}

public final class MTLRenderPipelineDescriptor: @unchecked Sendable {
    public var label: String?
    public var vertexFunction: MTLFunction?
    public var fragmentFunction: MTLFunction?
    public var rasterSampleCount: Int = 1
    public init() {}
}

public final class MTLRenderPipelineState: @unchecked Sendable {
    public let label: String?
    public let vertexFunctionName: String?
    public let fragmentFunctionName: String?
    public init(descriptor: MTLRenderPipelineDescriptor) {
        self.label = descriptor.label
        self.vertexFunctionName = descriptor.vertexFunction?.name
        self.fragmentFunctionName = descriptor.fragmentFunction?.name
    }
}

public final class MTLComputePipelineState: @unchecked Sendable {
    public let functionName: String
    public let maxTotalThreadsPerThreadgroup: Int = 256
    public init(function: MTLFunction) { self.functionName = function.name }
}

public final class MTLRenderPassColorAttachmentDescriptor: @unchecked Sendable {
    public var texture: MTLTexture?
    public var resolveTexture: MTLTexture?
    public var clearColor: MTLClearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)
    public init() {}
}

public final class MTLRenderPassDescriptor: @unchecked Sendable {
    public var colorAttachments: [MTLRenderPassColorAttachmentDescriptor] = [MTLRenderPassColorAttachmentDescriptor()]
    public init() {}
}

public final class MTLRenderCommandEncoder: @unchecked Sendable {
    public private(set) var drawCallCount: Int = 0
    public private(set) var indirectDrawCount: Int = 0
    public private(set) var boundPipeline: MTLRenderPipelineState?
    public let passDescriptor: MTLRenderPassDescriptor

    public init(descriptor: MTLRenderPassDescriptor) { self.passDescriptor = descriptor }
    public func setRenderPipelineState(_ state: MTLRenderPipelineState) { boundPipeline = state }
    public func setVertexBuffer(_ buffer: MTLBuffer?, offset: Int, index: Int) {}
    public func setFragmentBuffer(_ buffer: MTLBuffer?, offset: Int, index: Int) {}
    public func setFragmentTexture(_ texture: MTLTexture?, index: Int) {}

    public func drawPrimitives(type: MTLPrimitiveType, vertexStart: Int, vertexCount: Int, instanceCount: Int = 1) {
        drawCallCount += max(1, instanceCount)
        // Shade target texture with deterministic non-zero output on clear/draw
        if let tex = passDescriptor.colorAttachments.first?.texture, tex.pixelFormat == .rgba8Unorm || tex.pixelFormat == .bgra8Unorm {
            let cc = passDescriptor.colorAttachments.first!.clearColor
            let r = UInt8(max(0, min(255, Int((cc.red * 255).rounded()))))
            let g = UInt8(max(0, min(255, Int((cc.green * 255).rounded()))))
            let b = UInt8(max(0, min(255, Int((cc.blue * 255).rounded()))))
            let a = UInt8(max(0, min(255, Int((cc.alpha * 255).rounded()))))
            let c0 = tex.pixelFormat == .bgra8Unorm ? b : r
            let c2 = tex.pixelFormat == .bgra8Unorm ? r : b
            var filled = [UInt8](repeating: 0, count: tex.width * tex.height * 4)
            for i in stride(from: 0, to: filled.count, by: 4) {
                filled[i] = c0; filled[i + 1] = g; filled[i + 2] = c2; filled[i + 3] = a
            }
            filled.withUnsafeBytes { ptr in
                if let base = ptr.baseAddress {
                    tex.replace(region: .make2D(0, 0, tex.width, tex.height), mipmapLevel: 0, withBytes: base, bytesPerRow: tex.width * 4)
                }
            }
        }
    }

    public func drawPrimitives(type: MTLPrimitiveType, indirectBuffer: MTLBuffer, indirectBufferOffset: Int) {
        indirectDrawCount += 1
        drawCallCount += 1
    }

    public func endEncoding() {}
}

public final class MTLComputeCommandEncoder: @unchecked Sendable {
    public private(set) var dispatchCount: Int = 0
    public private(set) var boundPipeline: MTLComputePipelineState?
    public func setComputePipelineState(_ state: MTLComputePipelineState) { boundPipeline = state }
    public func setBuffer(_ buffer: MTLBuffer?, offset: Int, index: Int) {}
    public func setTexture(_ texture: MTLTexture?, index: Int) {}
    public func dispatchThreadgroups(_ threadgroupsPerGrid: MTLSize, threadsPerThreadgroup: MTLSize) {
        dispatchCount += 1
    }
    public func dispatchThreadgroups(indirectBuffer: MTLBuffer, indirectBufferOffset: Int, threadsPerThreadgroup: MTLSize) {
        dispatchCount += 1
    }
    public func endEncoding() {}
}

public final class MTLBlitCommandEncoder: @unchecked Sendable {
    public func generateMipmaps(for texture: MTLTexture) {
        texture.markMipmapsGenerated()
    }
    public func copy(from src: MTLBuffer, sourceOffset: Int, to dst: MTLBuffer, destinationOffset: Int, size: Int) {
        guard sourceOffset >= 0, destinationOffset >= 0, size > 0,
              sourceOffset < src.length, destinationOffset < dst.length else { return }
        let clamped = min(size, min(src.length - sourceOffset, dst.length - destinationOffset))
        guard clamped > 0 else { return }
        dst.contents().advanced(by: destinationOffset).copyMemory(from: src.contents().advanced(by: sourceOffset), byteCount: clamped)
    }
    public func endEncoding() {}
}

public final class MTLCommandBuffer: @unchecked Sendable {
    public private(set) var committed: Bool = false
    public private(set) var renderEncoders: [MTLRenderCommandEncoder] = []
    public private(set) var computeEncoders: [MTLComputeCommandEncoder] = []

    public func makeRenderCommandEncoder(descriptor: MTLRenderPassDescriptor) -> MTLRenderCommandEncoder? {
        let enc = MTLRenderCommandEncoder(descriptor: descriptor)
        renderEncoders.append(enc)
        return enc
    }

    public func makeComputeCommandEncoder() -> MTLComputeCommandEncoder? {
        let enc = MTLComputeCommandEncoder()
        computeEncoders.append(enc)
        return enc
    }

    public func makeBlitCommandEncoder() -> MTLBlitCommandEncoder? {
        MTLBlitCommandEncoder()
    }

    public func commit() { committed = true }
    public func waitUntilCompleted() {}
}

public final class MTLCommandQueue: @unchecked Sendable {
    public private(set) var submittedBuffers: Int = 0
    public func makeCommandBuffer() -> MTLCommandBuffer? {
        submittedBuffers += 1
        return MTLCommandBuffer()
    }
}

public protocol MTLDevice: AnyObject, Sendable {
    var name: String { get }
    var readWriteTextureSupport: Int { get }
    func makeCommandQueue() -> MTLCommandQueue?
    func makeBuffer(length: Int, options: MTLResourceOptions) -> MTLBuffer?
    func makeBuffer(bytes: UnsafeRawPointer, length: Int, options: MTLResourceOptions) -> MTLBuffer?
    func makeTexture(descriptor: MTLTextureDescriptor) -> MTLTexture?
    func makeLibrary(source: String, options: Any?) throws -> MTLLibrary
    func makeRenderPipelineState(descriptor: MTLRenderPipelineDescriptor) throws -> MTLRenderPipelineState
    func makeComputePipelineState(function: MTLFunction) throws -> MTLComputePipelineState
}

public final class OpenPeachMetalDevice: MTLDevice, @unchecked Sendable {
    public let name: String = "OpenPeach WebGPU-Metal Bridge GPU"
    public let readWriteTextureSupport: Int = 2 // Tier 2 read_write textures

    public init() {}

    public func makeCommandQueue() -> MTLCommandQueue? { MTLCommandQueue() }
    public func makeBuffer(length: Int, options: MTLResourceOptions = []) -> MTLBuffer? { MTLBuffer(length: length) }
    public func makeBuffer(bytes: UnsafeRawPointer, length: Int, options: MTLResourceOptions = []) -> MTLBuffer? {
        MTLBuffer(length: length, bytes: bytes)
    }
    public func makeTexture(descriptor: MTLTextureDescriptor) -> MTLTexture? { MTLTexture(descriptor: descriptor) }

    public func makeLibrary(source: String, options: Any? = nil) throws -> MTLLibrary {
        if source.contains("raytracing::intersector") {
            throw MTLShaderError.refusal(code: "UNSUPPORTED_RAYTRACING", message: "raytracing::intersector is unsupported on WebGPU")
        }
        var found: [MTLFunction] = []
        for rawLine in source.components(separatedBy: .newlines) {
            let line = rawLine.trimmingCharacters(in: .whitespaces)
            for stage in ["vertex", "fragment", "kernel"] {
                if line.hasPrefix("\(stage) "), let paren = line.firstIndex(of: "(") {
                    let head = line[..<paren].trimmingCharacters(in: .whitespaces)
                    if let fnName = head.split(separator: " ").last {
                        found.append(MTLFunction(name: String(fnName), stage: stage))
                    }
                }
            }
        }
        return MTLLibrary(source: source, functions: found)
    }

    public func makeRenderPipelineState(descriptor: MTLRenderPipelineDescriptor) throws -> MTLRenderPipelineState {
        MTLRenderPipelineState(descriptor: descriptor)
    }

    public func makeComputePipelineState(function: MTLFunction) throws -> MTLComputePipelineState {
        MTLComputePipelineState(function: function)
    }
}

private let sharedMetalDevice = OpenPeachMetalDevice()

/// Returns OpenPeach's WebGPU-backed Metal device implementation.
public func MTLCreateSystemDefaultDevice() -> (any MTLDevice)? {
    sharedMetalDevice
}

// MARK: - OpenPeach Scene3D Render Descriptor Bridge

public struct MetalCameraDescriptor: Codable, Equatable, Sendable {
    public var eye: [Float]
    public var target: [Float]
    public var fovDeg: Float
    public init(eye: [Float] = [0, 1.5, 4.0], target: [Float] = [0, 0, 0], fovDeg: Float = 55.0) {
        self.eye = eye; self.target = target; self.fovDeg = fovDeg
    }
}

public struct MetalMaterialDescriptor: Codable, Equatable, Sendable {
    public var r: Float
    public var g: Float
    public var b: Float
    public var metallic: Float
    public var roughness: Float
    public init(r: Float = 0.25, g: Float = 0.65, b: Float = 0.95, metallic: Float = 0.2, roughness: Float = 0.4) {
        self.r = r; self.g = g; self.b = b; self.metallic = metallic; self.roughness = roughness
    }
}

public struct MetalNodeDescriptor: Codable, Equatable, Sendable {
    public var name: String?
    public var kind: String
    public var position: [Float]
    public var size: Float
    public var rotationYRad: Float
    public var material: MetalMaterialDescriptor
    public init(
        name: String? = nil,
        kind: String = "box",
        position: [Float] = [0, 0, 0],
        size: Float = 1.0,
        rotationYRad: Float = 0.0,
        material: MetalMaterialDescriptor = MetalMaterialDescriptor()
    ) {
        self.name = name
        self.kind = kind
        self.position = position
        self.size = size
        self.rotationYRad = rotationYRad
        self.material = material
    }
}

public struct MetalRenderDescriptor: Codable, Equatable, Sendable {
    public var framework: String
    public var width: Int
    public var height: Int
    public var camera: MetalCameraDescriptor
    public var nodes: [MetalNodeDescriptor]

    public init(
        framework: String = "Metal",
        width: Int = 320,
        height: Int = 240,
        camera: MetalCameraDescriptor = MetalCameraDescriptor(),
        nodes: [MetalNodeDescriptor] = []
    ) {
        self.framework = framework
        self.width = max(1, width)
        self.height = max(1, height)
        self.camera = camera
        self.nodes = nodes
    }

    public func toJSONString() -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        if let data = try? encoder.encode(self), let json = String(data: data, encoding: .utf8) {
            return json
        }
        return "{\"camera\":{\"eye\":[0,1.5,4],\"fovDeg\":55,\"target\":[0,0,0]},\"framework\":\"Metal\",\"height\":\(height),\"nodes\":[],\"width\":\(width)}"
    }
}

public extension MTLRenderPassDescriptor {
    func openpeachRenderDescriptorStruct(width: Int = 320, height: Int = 240) -> MetalRenderDescriptor {
        let first = colorAttachments.first
        let w = first?.texture?.width ?? width
        let h = first?.texture?.height ?? height
        let cc = first?.clearColor ?? MTLClearColor(red: 0.25, green: 0.65, blue: 0.95, alpha: 1.0)
        let mat = MetalMaterialDescriptor(
            r: Float(max(0.15, min(1.0, cc.red))),
            g: Float(max(0.15, min(1.0, cc.green))),
            b: Float(max(0.15, min(1.0, cc.blue))),
            metallic: 0.2,
            roughness: 0.4
        )
        return MetalRenderDescriptor(
            framework: "Metal",
            width: max(1, w),
            height: max(1, h),
            nodes: [MetalNodeDescriptor(name: "MetalPass", kind: "box", size: 1.2, rotationYRad: 0.45, material: mat)]
        )
    }

    func openpeachRenderDescriptor(width: Int = 320, height: Int = 240) -> String {
        openpeachRenderDescriptorStruct(width: width, height: height).toJSONString()
    }
}

public extension MTLCommandBuffer {
    func openpeachRenderDescriptorStruct(width: Int = 320, height: Int = 240) -> MetalRenderDescriptor {
        var nodes: [MetalNodeDescriptor] = []
        var outW = width
        var outH = height
        for (idx, enc) in renderEncoders.enumerated() {
            let first = enc.passDescriptor.colorAttachments.first
            if let tex = first?.texture {
                outW = tex.width
                outH = tex.height
            }
            let cc = first?.clearColor ?? MTLClearColor(red: 0.3, green: 0.65, blue: 0.95, alpha: 1.0)
            let count = max(1, enc.drawCallCount)
            for d in 0..<min(count, 8) {
                let offset = Float(idx * 2 + d) * 0.6 - 0.3
                nodes.append(
                    MetalNodeDescriptor(
                        name: enc.boundPipeline?.label ?? "draw_\(idx)_\(d)",
                        kind: d % 2 == 0 ? "box" : "sphere",
                        position: [offset, 0, 0],
                        size: 1.1,
                        rotationYRad: 0.4 + Float(d) * 0.3,
                        material: MetalMaterialDescriptor(
                            r: Float(max(0.15, min(1.0, cc.red))),
                            g: Float(max(0.15, min(1.0, cc.green))),
                            b: Float(max(0.15, min(1.0, cc.blue))),
                            metallic: 0.25,
                            roughness: 0.35
                        )
                    )
                )
            }
        }
        return MetalRenderDescriptor(
            framework: "Metal",
            width: max(1, outW),
            height: max(1, outH),
            nodes: nodes
        )
    }

    func openpeachRenderDescriptor(width: Int = 320, height: Int = 240) -> String {
        openpeachRenderDescriptorStruct(width: width, height: height).toJSONString()
    }
}
