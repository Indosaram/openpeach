import Foundation
import OpenPeachFoundation

// Plain loops for the vector, matrix and Fourier functions, in single and double precision (the names
// that end in D). A stride counts elements. They match Apple's results to rounding, without their speed.

public typealias vDSP_Length = UInt
public typealias vDSP_Stride = Int

// MARK: - Element by element

public func vDSP_vclr(_ c: UnsafeMutablePointer<Float>, _ ic: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { c[i * ic] = 0 }
}
public func vDSP_vclrD(_ c: UnsafeMutablePointer<Double>, _ ic: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { c[i * ic] = 0 }
}

public func vDSP_vfill(_ a: UnsafePointer<Float>, _ c: UnsafeMutablePointer<Float>, _ ic: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { c[i * ic] = a.pointee }
}
public func vDSP_vfillD(_ a: UnsafePointer<Double>, _ c: UnsafeMutablePointer<Double>, _ ic: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { c[i * ic] = a.pointee }
}

public func vDSP_vadd(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ b: UnsafePointer<Float>, _ ib: vDSP_Stride, _ c: UnsafeMutablePointer<Float>, _ ic: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { c[i * ic] = a[i * ia] + b[i * ib] }
}
public func vDSP_vaddD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ b: UnsafePointer<Double>, _ ib: vDSP_Stride, _ c: UnsafeMutablePointer<Double>, _ ic: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { c[i * ic] = a[i * ia] + b[i * ib] }
}

/// `a - b`: `b` comes first, as in Apple's.
public func vDSP_vsub(_ b: UnsafePointer<Float>, _ ib: vDSP_Stride, _ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Float>, _ ic: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { c[i * ic] = a[i * ia] - b[i * ib] }
}
public func vDSP_vsubD(_ b: UnsafePointer<Double>, _ ib: vDSP_Stride, _ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Double>, _ ic: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { c[i * ic] = a[i * ia] - b[i * ib] }
}

public func vDSP_vmul(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ b: UnsafePointer<Float>, _ ib: vDSP_Stride, _ c: UnsafeMutablePointer<Float>, _ ic: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { c[i * ic] = a[i * ia] * b[i * ib] }
}
public func vDSP_vmulD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ b: UnsafePointer<Double>, _ ib: vDSP_Stride, _ c: UnsafeMutablePointer<Double>, _ ic: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { c[i * ic] = a[i * ia] * b[i * ib] }
}

/// `a / b`: `b` comes first, as in Apple's.
public func vDSP_vdiv(_ b: UnsafePointer<Float>, _ ib: vDSP_Stride, _ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Float>, _ ic: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { c[i * ic] = a[i * ia] / b[i * ib] }
}
public func vDSP_vdivD(_ b: UnsafePointer<Double>, _ ib: vDSP_Stride, _ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Double>, _ ic: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { c[i * ic] = a[i * ia] / b[i * ib] }
}

public func vDSP_vsq(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Float>, _ ic: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { c[i * ic] = a[i * ia] * a[i * ia] }
}
public func vDSP_vsqD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Double>, _ ic: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { c[i * ic] = a[i * ia] * a[i * ia] }
}

public func vDSP_vsadd(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ b: UnsafePointer<Float>, _ c: UnsafeMutablePointer<Float>, _ ic: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { c[i * ic] = a[i * ia] + b.pointee }
}
public func vDSP_vsaddD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ b: UnsafePointer<Double>, _ c: UnsafeMutablePointer<Double>, _ ic: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { c[i * ic] = a[i * ia] + b.pointee }
}

public func vDSP_vsmul(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ b: UnsafePointer<Float>, _ c: UnsafeMutablePointer<Float>, _ ic: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { c[i * ic] = a[i * ia] * b.pointee }
}
public func vDSP_vsmulD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ b: UnsafePointer<Double>, _ c: UnsafeMutablePointer<Double>, _ ic: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { c[i * ic] = a[i * ia] * b.pointee }
}

/// `a * b + c` with one `b`.
public func vDSP_vsma(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ b: UnsafePointer<Float>, _ c: UnsafePointer<Float>, _ ic: vDSP_Stride, _ d: UnsafeMutablePointer<Float>, _ id: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { d[i * id] = a[i * ia] * b.pointee + c[i * ic] }
}
public func vDSP_vsmaD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ b: UnsafePointer<Double>, _ c: UnsafePointer<Double>, _ ic: vDSP_Stride, _ d: UnsafeMutablePointer<Double>, _ id: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { d[i * id] = a[i * ia] * b.pointee + c[i * ic] }
}

/// `a * b + c` with one `b` and one `c`.
public func vDSP_vsmsa(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ b: UnsafePointer<Float>, _ c: UnsafePointer<Float>, _ d: UnsafeMutablePointer<Float>, _ id: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { d[i * id] = a[i * ia] * b.pointee + c.pointee }
}
public func vDSP_vsmsaD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ b: UnsafePointer<Double>, _ c: UnsafePointer<Double>, _ d: UnsafeMutablePointer<Double>, _ id: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { d[i * id] = a[i * ia] * b.pointee + c.pointee }
}

/// `a * b + c * d`.
public func vDSP_vmma(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ b: UnsafePointer<Float>, _ ib: vDSP_Stride, _ c: UnsafePointer<Float>, _ ic: vDSP_Stride, _ d: UnsafePointer<Float>, _ id: vDSP_Stride, _ e: UnsafeMutablePointer<Float>, _ ie: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { e[i * ie] = a[i * ia] * b[i * ib] + c[i * ic] * d[i * id] }
}
public func vDSP_vmmaD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ b: UnsafePointer<Double>, _ ib: vDSP_Stride, _ c: UnsafePointer<Double>, _ ic: vDSP_Stride, _ d: UnsafePointer<Double>, _ id: vDSP_Stride, _ e: UnsafeMutablePointer<Double>, _ ie: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { e[i * ie] = a[i * ia] * b[i * ib] + c[i * ic] * d[i * id] }
}

/// Holds values between `low` and `high`.
public func vDSP_vclip(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ low: UnsafePointer<Float>, _ high: UnsafePointer<Float>, _ d: UnsafeMutablePointer<Float>, _ id: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { d[i * id] = min(max(a[i * ia], low.pointee), high.pointee) }
}
public func vDSP_vclipD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ low: UnsafePointer<Double>, _ high: UnsafePointer<Double>, _ d: UnsafeMutablePointer<Double>, _ id: vDSP_Stride, _ n: vDSP_Length) {
    for i in 0..<Int(n) { d[i * id] = min(max(a[i * ia], low.pointee), high.pointee) }
}

// MARK: - One result

public func vDSP_sve(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Float>, _ n: vDSP_Length) {
    c.pointee = (0..<Int(n)).reduce(0) { $0 + a[$1 * ia] }
}
public func vDSP_sveD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Double>, _ n: vDSP_Length) {
    c.pointee = (0..<Int(n)).reduce(0) { $0 + a[$1 * ia] }
}

public func vDSP_svesq(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Float>, _ n: vDSP_Length) {
    c.pointee = (0..<Int(n)).reduce(0) { $0 + a[$1 * ia] * a[$1 * ia] }
}
public func vDSP_svesqD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Double>, _ n: vDSP_Length) {
    c.pointee = (0..<Int(n)).reduce(0) { $0 + a[$1 * ia] * a[$1 * ia] }
}

public func vDSP_dotpr(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ b: UnsafePointer<Float>, _ ib: vDSP_Stride, _ c: UnsafeMutablePointer<Float>, _ n: vDSP_Length) {
    c.pointee = (0..<Int(n)).reduce(0) { $0 + a[$1 * ia] * b[$1 * ib] }
}
public func vDSP_dotprD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ b: UnsafePointer<Double>, _ ib: vDSP_Stride, _ c: UnsafeMutablePointer<Double>, _ n: vDSP_Length) {
    c.pointee = (0..<Int(n)).reduce(0) { $0 + a[$1 * ia] * b[$1 * ib] }
}

/// The mean; not a number for no elements.
public func vDSP_meanv(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Float>, _ n: vDSP_Length) {
    c.pointee = (0..<Int(n)).reduce(0) { $0 + a[$1 * ia] } / Float(n)
}
public func vDSP_meanvD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Double>, _ n: vDSP_Length) {
    c.pointee = (0..<Int(n)).reduce(0) { $0 + a[$1 * ia] } / Double(n)
}

/// The root of the mean of the squares.
public func vDSP_rmsqv(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Float>, _ n: vDSP_Length) {
    c.pointee = ((0..<Int(n)).reduce(0) { $0 + a[$1 * ia] * a[$1 * ia] } / Float(n)).squareRoot()
}
public func vDSP_rmsqvD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Double>, _ n: vDSP_Length) {
    c.pointee = ((0..<Int(n)).reduce(0) { $0 + a[$1 * ia] * a[$1 * ia] } / Double(n)).squareRoot()
}

/// The largest value; minus infinity for no elements.
public func vDSP_maxv(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Float>, _ n: vDSP_Length) {
    c.pointee = (0..<Int(n)).reduce(-Float.infinity) { max($0, a[$1 * ia]) }
}
public func vDSP_maxvD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Double>, _ n: vDSP_Length) {
    c.pointee = (0..<Int(n)).reduce(-Double.infinity) { max($0, a[$1 * ia]) }
}

public func vDSP_minv(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Float>, _ n: vDSP_Length) {
    c.pointee = (0..<Int(n)).reduce(Float.infinity) { min($0, a[$1 * ia]) }
}
public func vDSP_minvD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Double>, _ n: vDSP_Length) {
    c.pointee = (0..<Int(n)).reduce(Double.infinity) { min($0, a[$1 * ia]) }
}

/// The largest magnitude; 0 for no elements.
public func vDSP_maxmgv(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Float>, _ n: vDSP_Length) {
    c.pointee = (0..<Int(n)).reduce(0) { max($0, abs(a[$1 * ia])) }
}
public func vDSP_maxmgvD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Double>, _ n: vDSP_Length) {
    c.pointee = (0..<Int(n)).reduce(0) { max($0, abs(a[$1 * ia])) }
}

/// The largest value and where it first is, counted with the stride.
public func vDSP_maxvi(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Float>, _ place: UnsafeMutablePointer<vDSP_Length>, _ n: vDSP_Length) {
    var (best, at) = (-Float.infinity, 0)
    for i in 0..<Int(n) where a[i * ia] > best { (best, at) = (a[i * ia], i * ia) }
    c.pointee = best
    place.pointee = vDSP_Length(at)
}
public func vDSP_maxviD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Double>, _ place: UnsafeMutablePointer<vDSP_Length>, _ n: vDSP_Length) {
    var (best, at) = (-Double.infinity, 0)
    for i in 0..<Int(n) where a[i * ia] > best { (best, at) = (a[i * ia], i * ia) }
    c.pointee = best
    place.pointee = vDSP_Length(at)
}

// MARK: - Matrices, row by row

/// Copies `rows` rows of `columns` elements between matrices with these row lengths.
public func vDSP_mmov(_ a: UnsafePointer<Float>, _ c: UnsafeMutablePointer<Float>, _ columns: vDSP_Length, _ rows: vDSP_Length, _ ta: vDSP_Length, _ tc: vDSP_Length) {
    for row in 0..<Int(rows) {
        for column in 0..<Int(columns) { c[row * Int(tc) + column] = a[row * Int(ta) + column] }
    }
}
public func vDSP_mmovD(_ a: UnsafePointer<Double>, _ c: UnsafeMutablePointer<Double>, _ columns: vDSP_Length, _ rows: vDSP_Length, _ ta: vDSP_Length, _ tc: vDSP_Length) {
    for row in 0..<Int(rows) {
        for column in 0..<Int(columns) { c[row * Int(tc) + column] = a[row * Int(ta) + column] }
    }
}

/// `c` (m by n) is `a` (m by p) times `b` (p by n).
public func vDSP_mmul(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ b: UnsafePointer<Float>, _ ib: vDSP_Stride, _ c: UnsafeMutablePointer<Float>, _ ic: vDSP_Stride, _ m: vDSP_Length, _ n: vDSP_Length, _ p: vDSP_Length) {
    let (m, n, p) = (Int(m), Int(n), Int(p))
    for row in 0..<m {
        for column in 0..<n {
            var sum: Float = 0
            for k in 0..<p { sum += a[(row * p + k) * ia] * b[(k * n + column) * ib] }
            c[(row * n + column) * ic] = sum
        }
    }
}
public func vDSP_mmulD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ b: UnsafePointer<Double>, _ ib: vDSP_Stride, _ c: UnsafeMutablePointer<Double>, _ ic: vDSP_Stride, _ m: vDSP_Length, _ n: vDSP_Length, _ p: vDSP_Length) {
    let (m, n, p) = (Int(m), Int(n), Int(p))
    for row in 0..<m {
        for column in 0..<n {
            var sum: Double = 0
            for k in 0..<p { sum += a[(row * p + k) * ia] * b[(k * n + column) * ib] }
            c[(row * n + column) * ic] = sum
        }
    }
}

/// `c` (m by n) is `a` (n by m) with rows and columns swapped.
public func vDSP_mtrans(_ a: UnsafePointer<Float>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Float>, _ ic: vDSP_Stride, _ m: vDSP_Length, _ n: vDSP_Length) {
    for row in 0..<Int(m) {
        for column in 0..<Int(n) { c[(row * Int(n) + column) * ic] = a[(column * Int(m) + row) * ia] }
    }
}
public func vDSP_mtransD(_ a: UnsafePointer<Double>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Double>, _ ic: vDSP_Stride, _ m: vDSP_Length, _ n: vDSP_Length) {
    for row in 0..<Int(m) {
        for column in 0..<Int(n) { c[(row * Int(n) + column) * ic] = a[(column * Int(m) + row) * ia] }
    }
}

public struct CBLAS_ORDER: RawRepresentable, Equatable, Sendable {
    public var rawValue: UInt32
    public init(rawValue: UInt32) { self.rawValue = rawValue }
}
public struct CBLAS_TRANSPOSE: RawRepresentable, Equatable, Sendable {
    public var rawValue: UInt32
    public init(rawValue: UInt32) { self.rawValue = rawValue }
}
// cblas.h
public let CblasRowMajor = CBLAS_ORDER(rawValue: 101)
public let CblasColMajor = CBLAS_ORDER(rawValue: 102)
public let CblasNoTrans = CBLAS_TRANSPOSE(rawValue: 111)
public let CblasTrans = CBLAS_TRANSPOSE(rawValue: 112)
public let CblasConjTrans = CBLAS_TRANSPOSE(rawValue: 113)

public func cblas_scopy(_ n: Int32, _ x: UnsafePointer<Float>, _ ix: Int32, _ y: UnsafeMutablePointer<Float>, _ iy: Int32) {
    // A negative stride starts at the far end.
    let (n, ix, iy) = (Int(n), Int(ix), Int(iy))
    let (fromX, fromY) = (ix < 0 ? (1 - n) * ix : 0, iy < 0 ? (1 - n) * iy : 0)
    for i in 0..<max(0, n) { y[fromY + i * iy] = x[fromX + i * ix] }
}

/// `c = alpha * a * b + beta * c`, where `c` is m by n and k is the size `a` and `b` share.
public func cblas_sgemm(
    _ order: CBLAS_ORDER, _ transA: CBLAS_TRANSPOSE, _ transB: CBLAS_TRANSPOSE, _ m: Int32, _ n: Int32, _ k: Int32,
    _ alpha: Float, _ a: UnsafePointer<Float>, _ lda: Int32, _ b: UnsafePointer<Float>, _ ldb: Int32,
    _ beta: Float, _ c: UnsafeMutablePointer<Float>, _ ldc: Int32
) {
    let (lda, ldb, ldc) = (Int(lda), Int(ldb), Int(ldc))
    // Whether an element's row counts whole lines of the matrix.
    let isRowMajor = order == CblasRowMajor
    let (rowsOfA, rowsOfB) = (isRowMajor == (transA == CblasNoTrans), isRowMajor == (transB == CblasNoTrans))
    for row in 0..<Int(m) {
        for column in 0..<Int(n) {
            var sum: Float = 0
            for i in 0..<Int(k) {
                sum += a[rowsOfA ? row * lda + i : i * lda + row] * b[rowsOfB ? i * ldb + column : column * ldb + i]
            }
            let at = isRowMajor ? row * ldc + column : column * ldc + row
            // With beta 0 the old value is not read: it may be anything, even not a number.
            c[at] = alpha * sum + (beta == 0 ? 0 : beta * c[at])
        }
    }
}

/// `c = alpha * a * b + beta * c`, where `c` is m by n and k is the size `a` and `b` share.
public func cblas_dgemm(
    _ order: CBLAS_ORDER, _ transA: CBLAS_TRANSPOSE, _ transB: CBLAS_TRANSPOSE, _ m: Int32, _ n: Int32, _ k: Int32,
    _ alpha: Double, _ a: UnsafePointer<Double>, _ lda: Int32, _ b: UnsafePointer<Double>, _ ldb: Int32,
    _ beta: Double, _ c: UnsafeMutablePointer<Double>, _ ldc: Int32
) {
    let (lda, ldb, ldc) = (Int(lda), Int(ldb), Int(ldc))
    // Whether an element's row counts whole lines of the matrix.
    let isRowMajor = order == CblasRowMajor
    let (rowsOfA, rowsOfB) = (isRowMajor == (transA == CblasNoTrans), isRowMajor == (transB == CblasNoTrans))
    for row in 0..<Int(m) {
        for column in 0..<Int(n) {
            var sum: Double = 0
            for i in 0..<Int(k) {
                sum += a[rowsOfA ? row * lda + i : i * lda + row] * b[rowsOfB ? i * ldb + column : column * ldb + i]
            }
            let at = isRowMajor ? row * ldc + column : column * ldc + row
            // With beta 0 the old value is not read: it may be anything, even not a number.
            c[at] = alpha * sum + (beta == 0 ? 0 : beta * c[at])
        }
    }
}

// MARK: - Functions of whole arrays

public func vvexpf(_ y: UnsafeMutablePointer<Float>, _ x: UnsafePointer<Float>, _ n: UnsafePointer<Int32>) {
    for i in 0..<Int(n.pointee) { y[i] = exp(x[i]) }
}
public func vvexp(_ y: UnsafeMutablePointer<Double>, _ x: UnsafePointer<Double>, _ n: UnsafePointer<Int32>) {
    for i in 0..<Int(n.pointee) { y[i] = exp(x[i]) }
}
public func vvlogf(_ y: UnsafeMutablePointer<Float>, _ x: UnsafePointer<Float>, _ n: UnsafePointer<Int32>) {
    for i in 0..<Int(n.pointee) { y[i] = log(x[i]) }
}
public func vvlog(_ y: UnsafeMutablePointer<Double>, _ x: UnsafePointer<Double>, _ n: UnsafePointer<Int32>) {
    for i in 0..<Int(n.pointee) { y[i] = log(x[i]) }
}
public func vvlog10f(_ y: UnsafeMutablePointer<Float>, _ x: UnsafePointer<Float>, _ n: UnsafePointer<Int32>) {
    for i in 0..<Int(n.pointee) { y[i] = log10(x[i]) }
}
public func vvlog10(_ y: UnsafeMutablePointer<Double>, _ x: UnsafePointer<Double>, _ n: UnsafePointer<Int32>) {
    for i in 0..<Int(n.pointee) { y[i] = log10(x[i]) }
}
public func vvsqrtf(_ y: UnsafeMutablePointer<Float>, _ x: UnsafePointer<Float>, _ n: UnsafePointer<Int32>) {
    for i in 0..<Int(n.pointee) { y[i] = sqrt(x[i]) }
}
public func vvsqrt(_ y: UnsafeMutablePointer<Double>, _ x: UnsafePointer<Double>, _ n: UnsafePointer<Int32>) {
    for i in 0..<Int(n.pointee) { y[i] = sqrt(x[i]) }
}
public func vvsinf(_ y: UnsafeMutablePointer<Float>, _ x: UnsafePointer<Float>, _ n: UnsafePointer<Int32>) {
    for i in 0..<Int(n.pointee) { y[i] = sin(x[i]) }
}
public func vvsin(_ y: UnsafeMutablePointer<Double>, _ x: UnsafePointer<Double>, _ n: UnsafePointer<Int32>) {
    for i in 0..<Int(n.pointee) { y[i] = sin(x[i]) }
}
public func vvcosf(_ y: UnsafeMutablePointer<Float>, _ x: UnsafePointer<Float>, _ n: UnsafePointer<Int32>) {
    for i in 0..<Int(n.pointee) { y[i] = cos(x[i]) }
}
public func vvcos(_ y: UnsafeMutablePointer<Double>, _ x: UnsafePointer<Double>, _ n: UnsafePointer<Int32>) {
    for i in 0..<Int(n.pointee) { y[i] = cos(x[i]) }
}
public func vvtanhf(_ y: UnsafeMutablePointer<Float>, _ x: UnsafePointer<Float>, _ n: UnsafePointer<Int32>) {
    for i in 0..<Int(n.pointee) { y[i] = tanh(x[i]) }
}
public func vvtanh(_ y: UnsafeMutablePointer<Double>, _ x: UnsafePointer<Double>, _ n: UnsafePointer<Int32>) {
    for i in 0..<Int(n.pointee) { y[i] = tanh(x[i]) }
}
