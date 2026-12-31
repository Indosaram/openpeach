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

public typealias simd_float2 = SIMD2<Float>
public typealias simd_float3 = SIMD3<Float>
public typealias simd_float4 = SIMD4<Float>
public typealias simd_double2 = SIMD2<Double>
public typealias simd_double3 = SIMD3<Double>
public typealias simd_double4 = SIMD4<Double>
public typealias simd_int2 = SIMD2<Int32>
public typealias simd_int3 = SIMD3<Int32>
public typealias simd_int4 = SIMD4<Int32>
public typealias simd_uint2 = SIMD2<UInt32>
public typealias simd_uint3 = SIMD3<UInt32>
public typealias simd_uint4 = SIMD4<UInt32>

@inlinable public func simd_dot(_ a: simd_float2, _ b: simd_float2) -> Float { a.x * b.x + a.y * b.y }
@inlinable public func simd_dot(_ a: simd_float3, _ b: simd_float3) -> Float { a.x * b.x + a.y * b.y + a.z * b.z }
@inlinable public func simd_dot(_ a: simd_float4, _ b: simd_float4) -> Float { a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w }
@inlinable public func simd_dot(_ a: simd_double3, _ b: simd_double3) -> Double { a.x * b.x + a.y * b.y + a.z * b.z }

@inlinable public func simd_cross(_ a: simd_float3, _ b: simd_float3) -> simd_float3 {
    simd_float3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x)
}

@inlinable public func simd_length(_ v: simd_float2) -> Float { simd_dot(v, v).squareRoot() }
@inlinable public func simd_length(_ v: simd_float3) -> Float { simd_dot(v, v).squareRoot() }
@inlinable public func simd_length(_ v: simd_float4) -> Float { simd_dot(v, v).squareRoot() }
@inlinable public func simd_distance(_ a: simd_float3, _ b: simd_float3) -> Float { simd_length(a - b) }

@inlinable public func simd_normalize(_ v: simd_float2) -> simd_float2 {
    let len = simd_length(v); return len > 0 ? v / len : .zero
}
@inlinable public func simd_normalize(_ v: simd_float3) -> simd_float3 {
    let len = simd_length(v); return len > 0 ? v / len : .zero
}
@inlinable public func simd_normalize(_ v: simd_float4) -> simd_float4 {
    let len = simd_length(v); return len > 0 ? v / len : .zero
}

@inlinable public func simd_mix(_ a: simd_float3, _ b: simd_float3, _ t: Float) -> simd_float3 {
    a + (b - a) * t
}

@inlinable public func simd_reflect(_ i: simd_float3, _ n: simd_float3) -> simd_float3 {
    i - 2 * simd_dot(n, i) * n
}

public struct simd_float3x3: Equatable, Sendable {
    public var columns: (simd_float3, simd_float3, simd_float3)

    public init(_ c0: simd_float3, _ c1: simd_float3, _ c2: simd_float3) {
        self.columns = (c0, c1, c2)
    }

    public init(diagonal d: simd_float3) {
        self.columns = (simd_float3(d.x, 0, 0), simd_float3(0, d.y, 0), simd_float3(0, 0, d.z))
    }

    public static let identity = simd_float3x3(diagonal: simd_float3(1, 1, 1))

    public subscript(col: Int) -> simd_float3 {
        get { col == 0 ? columns.0 : col == 1 ? columns.1 : columns.2 }
        set {
            if col == 0 { columns.0 = newValue }
            else if col == 1 { columns.1 = newValue }
            else { columns.2 = newValue }
        }
    }

    public var transpose: simd_float3x3 {
        simd_float3x3(
            simd_float3(columns.0.x, columns.1.x, columns.2.x),
            simd_float3(columns.0.y, columns.1.y, columns.2.y),
            simd_float3(columns.0.z, columns.1.z, columns.2.z)
        )
    }

    public var determinant: Float {
        simd_dot(columns.0, simd_cross(columns.1, columns.2))
    }

    public static func == (lhs: simd_float3x3, rhs: simd_float3x3) -> Bool {
        lhs.columns.0 == rhs.columns.0 && lhs.columns.1 == rhs.columns.1 && lhs.columns.2 == rhs.columns.2
    }

    public static func * (m: simd_float3x3, v: simd_float3) -> simd_float3 {
        m.columns.0 * v.x + m.columns.1 * v.y + m.columns.2 * v.z
    }

    public static func * (a: simd_float3x3, b: simd_float3x3) -> simd_float3x3 {
        simd_float3x3(a * b.columns.0, a * b.columns.1, a * b.columns.2)
    }
}

public struct simd_float4x4: Equatable, Sendable {
    public var columns: (simd_float4, simd_float4, simd_float4, simd_float4)

    public init(_ c0: simd_float4, _ c1: simd_float4, _ c2: simd_float4, _ c3: simd_float4) {
        self.columns = (c0, c1, c2, c3)
    }

    public init(diagonal d: simd_float4) {
        self.columns = (
            simd_float4(d.x, 0, 0, 0),
            simd_float4(0, d.y, 0, 0),
            simd_float4(0, 0, d.z, 0),
            simd_float4(0, 0, 0, d.w)
        )
    }

    public init(_ scalar: Float) {
        self.init(diagonal: simd_float4(repeating: scalar))
    }

    public static let identity = simd_float4x4(1)

    public subscript(col: Int) -> simd_float4 {
        get {
            switch col {
            case 0: return columns.0
            case 1: return columns.1
            case 2: return columns.2
            default: return columns.3
            }
        }
        set {
            switch col {
            case 0: columns.0 = newValue
            case 1: columns.1 = newValue
            case 2: columns.2 = newValue
            default: columns.3 = newValue
            }
        }
    }

    public var transpose: simd_float4x4 {
        simd_float4x4(
            simd_float4(columns.0.x, columns.1.x, columns.2.x, columns.3.x),
            simd_float4(columns.0.y, columns.1.y, columns.2.y, columns.3.y),
            simd_float4(columns.0.z, columns.1.z, columns.2.z, columns.3.z),
            simd_float4(columns.0.w, columns.1.w, columns.2.w, columns.3.w)
        )
    }

    public var inverse: simd_float4x4 {
        // Gauss-Jordan 4x4 inversion
        var a = [[Float]](repeating: [Float](repeating: 0, count: 8), count: 4)
        for c in 0..<4 {
            let col = self[c]
            a[0][c] = col.x; a[1][c] = col.y; a[2][c] = col.z; a[3][c] = col.w
            a[c][c + 4] = 1
        }
        for i in 0..<4 {
            var pivot = i
            for r in (i + 1)..<4 where abs(a[r][i]) > abs(a[pivot][i]) { pivot = r }
            if pivot != i { a.swapAt(i, pivot) }
            let diag = a[i][i]
            guard abs(diag) > 1e-8 else { return .identity }
            for k in 0..<8 { a[i][k] /= diag }
            for r in 0..<4 where r != i {
                let f = a[r][i]
                for k in 0..<8 { a[r][k] -= f * a[i][k] }
            }
        }
        return simd_float4x4(
            simd_float4(a[0][4], a[1][4], a[2][4], a[3][4]),
            simd_float4(a[0][5], a[1][5], a[2][5], a[3][5]),
            simd_float4(a[0][6], a[1][6], a[2][6], a[3][6]),
            simd_float4(a[0][7], a[1][7], a[2][7], a[3][7])
        )
    }

    public static func == (lhs: simd_float4x4, rhs: simd_float4x4) -> Bool {
        lhs.columns.0 == rhs.columns.0 && lhs.columns.1 == rhs.columns.1
            && lhs.columns.2 == rhs.columns.2 && lhs.columns.3 == rhs.columns.3
    }

    public static func * (m: simd_float4x4, v: simd_float4) -> simd_float4 {
        m.columns.0 * v.x + m.columns.1 * v.y + m.columns.2 * v.z + m.columns.3 * v.w
    }

    public static func * (a: simd_float4x4, b: simd_float4x4) -> simd_float4x4 {
        simd_float4x4(a * b.columns.0, a * b.columns.1, a * b.columns.2, a * b.columns.3)
    }
}

public let matrix_identity_float4x4 = simd_float4x4.identity

public struct simd_quatf: Equatable, Sendable {
    public var vector: simd_float4

    public init(vector: simd_float4) {
        self.vector = vector
    }

    public init(ix: Float, iy: Float, iz: Float, r: Float) {
        self.vector = simd_float4(ix, iy, iz, r)
    }

    public init(angle: Float, axis: simd_float3) {
        let n = simd_normalize(axis)
        let half = Double(angle) * 0.5
        let s = Float(sin(half))
        self.vector = simd_float4(n.x * s, n.y * s, n.z * s, Float(cos(half)))
    }

    public var normalized: simd_quatf { simd_quatf(vector: simd_normalize(vector)) }
    public var conjugate: simd_quatf { simd_quatf(ix: -vector.x, iy: -vector.y, iz: -vector.z, r: vector.w) }

    public func act(_ v: simd_float3) -> simd_float3 {
        let qv = simd_float3(vector.x, vector.y, vector.z)
        let t = 2.0 * simd_cross(qv, v)
        return v + vector.w * t + simd_cross(qv, t)
    }

    public var rotationMatrix4x4: simd_float4x4 {
        let q = normalized.vector
        let x = q.x, y = q.y, z = q.z, w = q.w
        return simd_float4x4(
            simd_float4(1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0),
            simd_float4(2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0),
            simd_float4(2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0),
            simd_float4(0, 0, 0, 1)
        )
    }
}

public func simd_slerp(_ q0: simd_quatf, _ q1: simd_quatf, _ t: Float) -> simd_quatf {
    var dot = simd_dot(q0.vector, q1.vector)
    var end = q1.vector
    if dot < 0 { dot = -dot; end = -end }
    if dot > 0.9995 {
        return simd_quatf(vector: simd_normalize(q0.vector + (end - q0.vector) * t))
    }
    let theta0 = acos(Double(max(-1, min(1, dot))))
    let theta = theta0 * Double(t)
    let sin0 = sin(theta0)
    guard abs(sin0) > 1e-6 else {
        return simd_quatf(vector: simd_normalize(q0.vector + (end - q0.vector) * t))
    }
    let s0 = Float(cos(theta) - Double(dot) * sin(theta) / sin0)
    let s1 = Float(sin(theta) / sin0)
    return simd_quatf(vector: q0.vector * s0 + end * s1)
}
