import Foundation
import simd
import UIKit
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

public enum EAGLRenderingAPI: UInt, Sendable {
    case openGLES2 = 2
    case openGLES3 = 3
}

public final class EAGLContext: @unchecked Sendable {
    public let api: EAGLRenderingAPI
    private static let lock = NSLock()
    private nonisolated(unsafe) static var currentCtx: EAGLContext?

    public init?(api: EAGLRenderingAPI) { self.api = api }

    @discardableResult
    public static func setCurrent(_ context: EAGLContext?) -> Bool {
        lock.lock(); defer { lock.unlock() }
        currentCtx = context
        return true
    }

    public static func current() -> EAGLContext? {
        lock.lock(); defer { lock.unlock() }
        return currentCtx
    }
}

public typealias GLKVector3 = simd_float3
public typealias GLKVector4 = simd_float4
public typealias GLKMatrix4 = simd_float4x4

public func GLKMatrix4MakePerspective(_ fovyRadians: Float, _ aspect: Float, _ nearZ: Float, _ farZ: Float) -> GLKMatrix4 {
    let t = Float(tan(Double(fovyRadians) * 0.5))
    let depth = nearZ - farZ
    guard abs(t) > 1e-6, abs(depth) > 1e-6 else { return .identity }
    let ys = 1.0 / t
    let xs = ys / max(0.001, aspect)
    let zs = (farZ + nearZ) / depth
    let wz = (2.0 * farZ * nearZ) / depth
    return simd_float4x4(
        simd_float4(xs, 0, 0, 0),
        simd_float4(0, ys, 0, 0),
        simd_float4(0, 0, zs, -1),
        simd_float4(0, 0, wz, 0)
    )
}

public func GLKMatrix4MakeTranslation(_ tx: Float, _ ty: Float, _ tz: Float) -> GLKMatrix4 {
    simd_float4x4(
        simd_float4(1, 0, 0, 0),
        simd_float4(0, 1, 0, 0),
        simd_float4(0, 0, 1, 0),
        simd_float4(tx, ty, tz, 1)
    )
}

public final class GLKView: UIView {
    public var context: EAGLContext?
    public var drawableWidth: Int = 393
    public var drawableHeight: Int = 852
    public func display() {}
}
