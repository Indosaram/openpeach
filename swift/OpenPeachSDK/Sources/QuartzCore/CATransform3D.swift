import CoreGraphics
import Foundation

/// 4x4 homogeneous transform matrix using Core Animation's row-vector convention:
/// `p' = [x y z 1] * M`, with translation in `(m41, m42, m43)`.
public struct CATransform3D: Equatable, Hashable, Sendable {
    public var m11: CGFloat
    public var m12: CGFloat
    public var m13: CGFloat
    public var m14: CGFloat
    public var m21: CGFloat
    public var m22: CGFloat
    public var m23: CGFloat
    public var m24: CGFloat
    public var m31: CGFloat
    public var m32: CGFloat
    public var m33: CGFloat
    public var m34: CGFloat
    public var m41: CGFloat
    public var m42: CGFloat
    public var m43: CGFloat
    public var m44: CGFloat

    public init(
        m11: CGFloat, m12: CGFloat, m13: CGFloat, m14: CGFloat,
        m21: CGFloat, m22: CGFloat, m23: CGFloat, m24: CGFloat,
        m31: CGFloat, m32: CGFloat, m33: CGFloat, m34: CGFloat,
        m41: CGFloat, m42: CGFloat, m43: CGFloat, m44: CGFloat
    ) {
        self.m11 = m11; self.m12 = m12; self.m13 = m13; self.m14 = m14
        self.m21 = m21; self.m22 = m22; self.m23 = m23; self.m24 = m24
        self.m31 = m31; self.m32 = m32; self.m33 = m33; self.m34 = m34
        self.m41 = m41; self.m42 = m42; self.m43 = m43; self.m44 = m44
    }

    public init() {
        self.init(
            m11: 1, m12: 0, m13: 0, m14: 0,
            m21: 0, m22: 1, m23: 0, m24: 0,
            m31: 0, m32: 0, m33: 1, m34: 0,
            m41: 0, m42: 0, m43: 0, m44: 1
        )
    }

    public static let identity = CATransform3D()

    /// The 16 matrix components in `OP_VT_TRANSFORM3D` wire order (`m11, m12, ..., m44`).
    public var openPeachComponents: [Double] {
        [
            Double(m11), Double(m12), Double(m13), Double(m14),
            Double(m21), Double(m22), Double(m23), Double(m24),
            Double(m31), Double(m32), Double(m33), Double(m34),
            Double(m41), Double(m42), Double(m43), Double(m44),
        ]
    }
}

public let CATransform3DIdentity = CATransform3D.identity

public func CATransform3DIsIdentity(_ t: CATransform3D) -> Bool {
    t == CATransform3DIdentity
}

public func CATransform3DEqualToTransform(_ a: CATransform3D, _ b: CATransform3D) -> Bool {
    a == b
}

public func CATransform3DMakeTranslation(_ tx: CGFloat, _ ty: CGFloat, _ tz: CGFloat) -> CATransform3D {
    CATransform3D(
        m11: 1, m12: 0, m13: 0, m14: 0,
        m21: 0, m22: 1, m23: 0, m24: 0,
        m31: 0, m32: 0, m33: 1, m34: 0,
        m41: tx, m42: ty, m43: tz, m44: 1
    )
}

public func CATransform3DMakeScale(_ sx: CGFloat, _ sy: CGFloat, _ sz: CGFloat) -> CATransform3D {
    CATransform3D(
        m11: sx, m12: 0, m13: 0, m14: 0,
        m21: 0, m22: sy, m23: 0, m24: 0,
        m31: 0, m32: 0, m33: sz, m34: 0,
        m41: 0, m42: 0, m43: 0, m44: 1
    )
}

public func CATransform3DMakeRotation(_ angle: CGFloat, _ x: CGFloat, _ y: CGFloat, _ z: CGFloat) -> CATransform3D {
    let dx = Double(x), dy = Double(y), dz = Double(z)
    let length = (dx * dx + dy * dy + dz * dz).squareRoot()
    if length == 0 { return CATransform3DIdentity }
    let ux = dx / length, uy = dy / length, uz = dz / length
    let c = cos(Double(angle))
    let s = sin(Double(angle))
    let t = 1.0 - c
    return CATransform3D(
        m11: CGFloat(t * ux * ux + c),      m12: CGFloat(t * ux * uy + s * uz), m13: CGFloat(t * ux * uz - s * uy), m14: 0,
        m21: CGFloat(t * ux * uy - s * uz), m22: CGFloat(t * uy * uy + c),      m23: CGFloat(t * uy * uz + s * ux), m24: 0,
        m31: CGFloat(t * ux * uz + s * uy), m32: CGFloat(t * uy * uz - s * ux), m33: CGFloat(t * uz * uz + c),      m34: 0,
        m41: 0,                             m42: 0,                             m43: 0,                             m44: 1
    )
}

/// Matrix product `a * b` (applies `a`, then `b`).
public func CATransform3DConcat(_ a: CATransform3D, _ b: CATransform3D) -> CATransform3D {
    CATransform3D(
        m11: a.m11 * b.m11 + a.m12 * b.m21 + a.m13 * b.m31 + a.m14 * b.m41,
        m12: a.m11 * b.m12 + a.m12 * b.m22 + a.m13 * b.m32 + a.m14 * b.m42,
        m13: a.m11 * b.m13 + a.m12 * b.m23 + a.m13 * b.m33 + a.m14 * b.m43,
        m14: a.m11 * b.m14 + a.m12 * b.m24 + a.m13 * b.m34 + a.m14 * b.m44,

        m21: a.m21 * b.m11 + a.m22 * b.m21 + a.m23 * b.m31 + a.m24 * b.m41,
        m22: a.m21 * b.m12 + a.m22 * b.m22 + a.m23 * b.m32 + a.m24 * b.m42,
        m23: a.m21 * b.m13 + a.m22 * b.m23 + a.m23 * b.m33 + a.m24 * b.m43,
        m24: a.m21 * b.m14 + a.m22 * b.m24 + a.m23 * b.m34 + a.m24 * b.m44,

        m31: a.m31 * b.m11 + a.m32 * b.m21 + a.m33 * b.m31 + a.m34 * b.m41,
        m32: a.m31 * b.m12 + a.m32 * b.m22 + a.m33 * b.m32 + a.m34 * b.m42,
        m33: a.m31 * b.m13 + a.m32 * b.m23 + a.m33 * b.m33 + a.m34 * b.m43,
        m34: a.m31 * b.m14 + a.m32 * b.m24 + a.m33 * b.m34 + a.m34 * b.m44,

        m41: a.m41 * b.m11 + a.m42 * b.m21 + a.m43 * b.m31 + a.m44 * b.m41,
        m42: a.m41 * b.m12 + a.m42 * b.m22 + a.m43 * b.m32 + a.m44 * b.m42,
        m43: a.m41 * b.m13 + a.m42 * b.m23 + a.m43 * b.m33 + a.m44 * b.m43,
        m44: a.m41 * b.m14 + a.m42 * b.m24 + a.m43 * b.m34 + a.m44 * b.m44
    )
}

public func CATransform3DTranslate(_ t: CATransform3D, _ tx: CGFloat, _ ty: CGFloat, _ tz: CGFloat) -> CATransform3D {
    CATransform3DConcat(CATransform3DMakeTranslation(tx, ty, tz), t)
}

public func CATransform3DScale(_ t: CATransform3D, _ sx: CGFloat, _ sy: CGFloat, _ sz: CGFloat) -> CATransform3D {
    CATransform3DConcat(CATransform3DMakeScale(sx, sy, sz), t)
}

public func CATransform3DRotate(_ t: CATransform3D, _ angle: CGFloat, _ x: CGFloat, _ y: CGFloat, _ z: CGFloat) -> CATransform3D {
    CATransform3DConcat(CATransform3DMakeRotation(angle, x, y, z), t)
}

public func CATransform3DInvert(_ t: CATransform3D) -> CATransform3D {
    let m = t.openPeachComponents
    let s0 = m[0] * m[5] - m[4] * m[1]
    let s1 = m[0] * m[6] - m[4] * m[2]
    let s2 = m[0] * m[7] - m[4] * m[3]
    let s3 = m[1] * m[6] - m[5] * m[2]
    let s4 = m[1] * m[7] - m[5] * m[3]
    let s5 = m[2] * m[7] - m[6] * m[3]

    let c5 = m[10] * m[15] - m[14] * m[11]
    let c4 = m[9] * m[15] - m[13] * m[11]
    let c3 = m[9] * m[14] - m[13] * m[10]
    let c2 = m[8] * m[15] - m[12] * m[11]
    let c1 = m[8] * m[14] - m[12] * m[10]
    let c0 = m[8] * m[13] - m[12] * m[9]

    let det = s0 * c5 - s1 * c4 + s2 * c3 + s3 * c2 - s4 * c1 + s5 * c0
    if det == 0 { return t }
    let inv = 1.0 / det

    return CATransform3D(
        m11: CGFloat((m[5] * c5 - m[6] * c4 + m[7] * c3) * inv),
        m12: CGFloat((-m[1] * c5 + m[2] * c4 - m[3] * c3) * inv),
        m13: CGFloat((m[13] * s5 - m[14] * s4 + m[15] * s3) * inv),
        m14: CGFloat((-m[9] * s5 + m[10] * s4 - m[11] * s3) * inv),

        m21: CGFloat((-m[4] * c5 + m[6] * c2 - m[7] * c1) * inv),
        m22: CGFloat((m[0] * c5 - m[2] * c2 + m[3] * c1) * inv),
        m23: CGFloat((-m[12] * s5 + m[14] * s2 - m[15] * s1) * inv),
        m24: CGFloat((m[8] * s5 - m[10] * s2 + m[11] * s1) * inv),

        m31: CGFloat((m[4] * c4 - m[5] * c2 + m[7] * c0) * inv),
        m32: CGFloat((-m[0] * c4 + m[1] * c2 - m[3] * c0) * inv),
        m33: CGFloat((m[12] * s4 - m[13] * s2 + m[15] * s0) * inv),
        m34: CGFloat((-m[8] * s4 + m[9] * s2 - m[11] * s0) * inv),

        m41: CGFloat((-m[4] * c3 + m[5] * c1 - m[6] * c0) * inv),
        m42: CGFloat((m[0] * c3 - m[1] * c1 + m[2] * c0) * inv),
        m43: CGFloat((-m[12] * s3 + m[13] * s1 - m[14] * s0) * inv),
        m44: CGFloat((m[8] * s3 - m[9] * s1 + m[10] * s0) * inv)
    )
}

public func CATransform3DMakeAffineTransform(_ m: CGAffineTransform) -> CATransform3D {
    CATransform3D(
        m11: m.a, m12: m.b, m13: 0, m14: 0,
        m21: m.c, m22: m.d, m23: 0, m24: 0,
        m31: 0,   m32: 0,   m33: 1, m34: 0,
        m41: m.tx, m42: m.ty, m43: 0, m44: 1
    )
}

public func CATransform3DIsAffine(_ t: CATransform3D) -> Bool {
    t.m13 == 0 && t.m14 == 0
        && t.m23 == 0 && t.m24 == 0
        && t.m31 == 0 && t.m32 == 0 && t.m33 == 1 && t.m34 == 0
        && t.m43 == 0 && t.m44 == 1
}

public func CATransform3DGetAffineTransform(_ t: CATransform3D) -> CGAffineTransform {
    CGAffineTransform(a: t.m11, b: t.m12, c: t.m21, d: t.m22, tx: t.m41, ty: t.m42)
}
