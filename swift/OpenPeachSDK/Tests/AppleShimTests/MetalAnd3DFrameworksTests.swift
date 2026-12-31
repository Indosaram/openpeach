import XCTest
import Metal
import SceneKit
import RealityKit
import GLKit
import ModelIO
import USDKit
import MetalPerformanceShaders
import simd

final class MetalAnd3DFrameworksTests: XCTestCase {
    func testMetalDeviceCommandQueueRenderComputeBlitAndHDRTexture() throws {
        guard let device = MTLCreateSystemDefaultDevice() else {
            XCTFail("MTLCreateSystemDefaultDevice returned nil")
            return
        }
        XCTAssertEqual(device.readWriteTextureSupport, 2)

        let msl = """
        vertex float4 vs_main(uint vid [[vertex_id]]) { return float4(0.0, 0.0, 0.0, 1.0); }
        fragment float4 fs_main() { return float4(1.0, 0.4, 0.2, 1.0); }
        kernel void cs_main(device float* out [[buffer(0)]]) {}
        """
        let lib = try device.makeLibrary(source: msl, options: nil)
        let vs = try XCTUnwrap(lib.makeFunction(name: "vs_main"))
        let fs = try XCTUnwrap(lib.makeFunction(name: "fs_main"))
        let cs = try XCTUnwrap(lib.makeFunction(name: "cs_main"))

        let rpd = MTLRenderPipelineDescriptor()
        rpd.vertexFunction = vs
        rpd.fragmentFunction = fs
        let rps = try device.makeRenderPipelineState(descriptor: rpd)
        let cps = try device.makeComputePipelineState(function: cs)

        let texDesc = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: 16, height: 16, mipmapped: true)
        let tex = try XCTUnwrap(device.makeTexture(descriptor: texDesc))
        let hdrDesc = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba32Float, width: 4, height: 4, mipmapped: false)
        let hdrTex = try XCTUnwrap(device.makeTexture(descriptor: hdrDesc))
        XCTAssertEqual(hdrTex.bytes.count, 4 * 4 * 16)

        let queue = try XCTUnwrap(device.makeCommandQueue())
        let cmdBuf = try XCTUnwrap(queue.makeCommandBuffer())

        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = tex
        pass.colorAttachments[0].clearColor = MTLClearColor(red: 1.0, green: 0.5, blue: 0.0, alpha: 1.0)
        let rEnc = try XCTUnwrap(cmdBuf.makeRenderCommandEncoder(descriptor: pass))
        rEnc.setRenderPipelineState(rps)
        rEnc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        rEnc.endEncoding()
        XCTAssertEqual(rEnc.drawCallCount, 1)
        XCTAssertEqual(tex.bytes[0], 255)

        let cEnc = try XCTUnwrap(cmdBuf.makeComputeCommandEncoder())
        cEnc.setComputePipelineState(cps)
        cEnc.dispatchThreadgroups(MTLSize(width: 4, height: 1, depth: 1), threadsPerThreadgroup: MTLSize(width: 64, height: 1, depth: 1))
        cEnc.endEncoding()
        XCTAssertEqual(cEnc.dispatchCount, 1)

        let bEnc = try XCTUnwrap(cmdBuf.makeBlitCommandEncoder())
        bEnc.generateMipmaps(for: tex)
        bEnc.endEncoding()
        XCTAssertTrue(tex.mipmapsGenerated)

        cmdBuf.commit()
        XCTAssertTrue(cmdBuf.committed)

        // Unsupported raytracing refusal
        XCTAssertThrowsError(try device.makeLibrary(source: "kernel void rt() { raytracing::intersector i; }", options: nil))

        // MPS Matrix Multiplication
        let mps = MPSMatrixMultiplication(device: device, resultRows: 2, resultColumns: 2, interiorColumns: 2)
        let prod = mps.multiply(a: [1, 2, 3, 4], b: [5, 6, 7, 8])
        XCTAssertEqual(prod, [19, 22, 43, 50])
    }

    func testSceneKitRealityKitGLKitModelIOAndUSDKit() {
        let scene = SCNScene()
        let box = SCNBox(width: 1, height: 1, length: 1, chamferRadius: 0.1)
        let node = SCNNode(geometry: box)
        node.name = "HeroCube"
        scene.rootNode.addChildNode(node)
        XCTAssertEqual(scene.rootNode.childNode(withName: "HeroCube")?.name, "HeroCube")

        let anchor = AnchorEntity(world: simd_float3(0, 0, -2))
        let model = ModelEntity(mesh: .generateBox(size: 0.5), materials: [PhysicallyBasedMaterial()])
        anchor.addChild(model)
        XCTAssertEqual(anchor.children.count, 1)

        let ctx = EAGLContext(api: .openGLES3)
        XCTAssertNotNil(ctx)
        XCTAssertTrue(EAGLContext.setCurrent(ctx))
        XCTAssertNotNil(EAGLContext.current())

        let objMesh = MDLMesh.parseOBJ("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n")
        XCTAssertEqual(objMesh.vertices.count, 3)
        XCTAssertEqual(objMesh.indices, [0, 1, 2])

        let stage = USDStage.parseUSDA("#usda 1.0\ndef Xform \"World\" {\n  def Mesh \"Cube\" {}\n}\n")
        XCTAssertEqual(stage.prims.map(\.name), ["World", "Cube"])
    }
}
