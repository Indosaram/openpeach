import Foundation
import OpenPeachFoundation

public struct DSPComplex: Sendable {
    public var real: Float
    public var imag: Float
    public init(real: Float = 0, imag: Float = 0) { (self.real, self.imag) = (real, imag) }
}

public struct DSPSplitComplex {
    public var realp: UnsafeMutablePointer<Float>
    public var imagp: UnsafeMutablePointer<Float>
    public init(realp: UnsafeMutablePointer<Float>, imagp: UnsafeMutablePointer<Float>) { (self.realp, self.imagp) = (realp, imagp) }
}

/// Pairs into two arrays. The stride of the pairs counts numbers, so 2 is one pair after another.
public func vDSP_ctoz(
    _ c: UnsafePointer<DSPComplex>, _ ic: vDSP_Stride, _ z: UnsafePointer<DSPSplitComplex>, _ iz: vDSP_Stride, _ n: vDSP_Length
) {
    for i in 0..<Int(n) { (z.pointee.realp[i * iz], z.pointee.imagp[i * iz]) = (c[i * ic / 2].real, c[i * ic / 2].imag) }
}

public func vDSP_ztoc(
    _ z: UnsafePointer<DSPSplitComplex>, _ iz: vDSP_Stride, _ c: UnsafeMutablePointer<DSPComplex>, _ ic: vDSP_Stride, _ n: vDSP_Length
) {
    for i in 0..<Int(n) { c[i * ic / 2] = DSPComplex(real: z.pointee.realp[i * iz], imag: z.pointee.imagp[i * iz]) }
}

/// The squared magnitude of each number.
public func vDSP_zvmags(
    _ a: UnsafePointer<DSPSplitComplex>, _ ia: vDSP_Stride, _ c: UnsafeMutablePointer<Float>, _ ic: vDSP_Stride, _ n: vDSP_Length
) {
    for i in 0..<Int(n) {
        let (x, y) = (a.pointee.realp[i * ia], a.pointee.imagp[i * ia])
        c[i * ic] = x * x + y * y
    }
}

/// The discrete Fourier transform of a length, not scaled. Computed in double precision.
struct Transform: Sendable {
    let count: Int
    let isPowerOfTwo: Bool
    private let sign: Double
    private let turns: [(Double, Double)]
    private let bitRev: [Int]
    private let twiddleRe: [Double]
    private let twiddleIm: [Double]

    init(count: Int, isForward: Bool) {
        self.count = count
        let sign: Double = isForward ? -1 : 1
        self.sign = sign
        if count > 0 && count.nonzeroBitCount == 1 {
            isPowerOfTwo = true
            turns = []
            let bits = count.trailingZeroBitCount
            var rev = [Int](repeating: 0, count: count)
            if bits > 0 {
                let shift = bits - 1
                for i in 1..<count {
                    rev[i] = (rev[i >> 1] >> 1) | ((i & 1) << shift)
                }
            }
            bitRev = rev

            let half = count >> 1
            var twRe = [Double](repeating: 0, count: half)
            var twIm = [Double](repeating: 0, count: half)
            let scale = sign * 2.0 * Double.pi / Double(count)
            for k in 0..<half {
                let angle = scale * Double(k)
                twRe[k] = cos(angle)
                twIm[k] = sin(angle)
            }
            twiddleRe = twRe
            twiddleIm = twIm
        } else {
            isPowerOfTwo = false
            bitRev = []
            twiddleRe = []
            twiddleIm = []
            turns = (0..<count).map { i in
                let angle = sign * 2 * Double.pi * Double(i) / Double(count)
                return (cos(angle), sin(angle))
            }
        }
    }

    func callAsFunction(_ input: [(Double, Double)]) -> [(Double, Double)] {
        if isPowerOfTwo {
            var re = [Double](repeating: 0, count: count)
            var im = [Double](repeating: 0, count: count)
            for i in 0..<count {
                (re[i], im[i]) = input[i]
            }
            executeInPlace(&re, &im)
            return (0..<count).map { (re[$0], im[$0]) }
        }
        return run(input, 0, 1, count)
    }

    /// In-place iterative bit-reversal radix-2 Cooley-Tukey butterfly pass.
    func executeInPlace(_ re: inout [Double], _ im: inout [Double]) {
        let n = count
        guard n > 1 else { return }
        re.withUnsafeMutableBufferPointer { reBuf in
            im.withUnsafeMutableBufferPointer { imBuf in
                bitRev.withUnsafeBufferPointer { revBuf in
                    twiddleRe.withUnsafeBufferPointer { twReBuf in
                        twiddleIm.withUnsafeBufferPointer { twImBuf in
                            let rePtr = reBuf.baseAddress!
                            let imPtr = imBuf.baseAddress!
                            let revPtr = revBuf.baseAddress!
                            for i in 0..<n {
                                let j = revPtr[i]
                                if i < j {
                                    let tr = rePtr[i]
                                    rePtr[i] = rePtr[j]
                                    rePtr[j] = tr
                                    let ti = imPtr[i]
                                    imPtr[i] = imPtr[j]
                                    imPtr[j] = ti
                                }
                            }

                            let twRe = twReBuf.baseAddress!
                            let twIm = twImBuf.baseAddress!
                            var halfLen = 1
                            var step = n >> 1
                            while halfLen < n {
                                let len = halfLen << 1
                                var start = 0
                                while start < n {
                                    var twIdx = 0
                                    var idx0 = start
                                    var idx1 = start + halfLen
                                    let end0 = idx1
                                    while idx0 < end0 {
                                        let wRe = twRe[twIdx]
                                        let wIm = twIm[twIdx]
                                        let r1 = rePtr[idx1]
                                        let i1 = imPtr[idx1]
                                        let tRe = r1 * wRe - i1 * wIm
                                        let tIm = r1 * wIm + i1 * wRe
                                        let r0 = rePtr[idx0]
                                        let i0 = imPtr[idx0]
                                        rePtr[idx0] = r0 + tRe
                                        imPtr[idx0] = i0 + tIm
                                        rePtr[idx1] = r0 - tRe
                                        imPtr[idx1] = i0 - tIm
                                        idx0 &+= 1
                                        idx1 &+= 1
                                        twIdx &+= step
                                    }
                                    start &+= len
                                }
                                halfLen = len
                                step >>= 1
                            }
                        }
                    }
                }
            }
        }
    }

    /// Splits by the smallest factor (Cooley and Tukey), down to primes.
    private func run(_ x: [(Double, Double)], _ start: Int, _ step: Int, _ n: Int) -> [(Double, Double)] {
        guard n > 1 else { return [x[start]] }
        var factor = 2
        while n % factor != 0 { factor = factor * factor > n ? n : factor + 1 }
        let size = n / factor
        let parts = (0..<factor).map { run(x, start + $0 * step, step * factor, size) }
        return (0..<n).map { k in
            var sum = (0.0, 0.0)
            for (at, part) in parts.enumerated() {
                let (c, s) = turns[at * k % n * step]
                let (re, im) = part[k % size]
                sum = (sum.0 + re * c - im * s, sum.1 + re * s + im * c)
            }
            return sum
        }
    }
}

// MARK: - DFT

public struct vDSP_DFT_Direction: RawRepresentable, Equatable, Sendable {
    public var rawValue: Int32
    public init(rawValue: Int32) { self.rawValue = rawValue }
    // vDSP.h
    public static let FORWARD = vDSP_DFT_Direction(rawValue: 1)
    public static let INVERSE = vDSP_DFT_Direction(rawValue: -1)
}

public typealias vDSP_DFT_Setup = OpaquePointer

private final class SetupBox {
    let transform: Transform
    init(_ transform: Transform) { self.transform = transform }
}

/// Like Apple's, takes lengths that are 1, 3, 5 or 15 times a power of two of at least 8.
public func vDSP_DFT_zop_CreateSetup(
    _ previous: vDSP_DFT_Setup?, _ length: vDSP_Length, _ direction: vDSP_DFT_Direction
) -> vDSP_DFT_Setup? {
    let twos = length & (~length + 1)
    guard length > 0, twos >= 8, [1, 3, 5, 15].contains(length / twos) else { return nil }
    let box = SetupBox(Transform(count: Int(length), isForward: direction == .FORWARD))
    return OpaquePointer(Unmanaged.passRetained(box).toOpaque())
}

public func vDSP_DFT_Execute(
    _ setup: vDSP_DFT_Setup, _ inputRe: UnsafePointer<Float>, _ inputIm: UnsafePointer<Float>,
    _ outputRe: UnsafeMutablePointer<Float>, _ outputIm: UnsafeMutablePointer<Float>
) {
    let transform = Unmanaged<SetupBox>.fromOpaque(UnsafeRawPointer(setup)).takeUnretainedValue().transform
    let n = transform.count
    if transform.isPowerOfTwo {
        var re = [Double](repeating: 0, count: n)
        var im = [Double](repeating: 0, count: n)
        re.withUnsafeMutableBufferPointer { reBuf in
            im.withUnsafeMutableBufferPointer { imBuf in
                let rePtr = reBuf.baseAddress!
                let imPtr = imBuf.baseAddress!
                for i in 0..<n {
                    rePtr[i] = Double(inputRe[i])
                    imPtr[i] = Double(inputIm[i])
                }
            }
        }
        transform.executeInPlace(&re, &im)
        re.withUnsafeBufferPointer { reBuf in
            im.withUnsafeBufferPointer { imBuf in
                let rePtr = reBuf.baseAddress!
                let imPtr = imBuf.baseAddress!
                for i in 0..<n {
                    outputRe[i] = Float(rePtr[i])
                    outputIm[i] = Float(imPtr[i])
                }
            }
        }
    } else {
        let result = transform((0..<n).map { (Double(inputRe[$0]), Double(inputIm[$0])) })
        for (i, value) in result.enumerated() { (outputRe[i], outputIm[i]) = (Float(value.0), Float(value.1)) }
    }
}

public func vDSP_DFT_DestroySetup(_ setup: vDSP_DFT_Setup?) {
    if let setup { Unmanaged<SetupBox>.fromOpaque(UnsafeRawPointer(setup)).release() }
}

// MARK: - FFT

public protocol vDSP_FourierTransformable {}
extension DSPSplitComplex: vDSP_FourierTransformable {}

public enum vDSP {
    public enum Radix: Sendable { case radix2, radix3, radix5 }

    /// Transforms 2 to the `log2n` real numbers, given as split pairs, to half as many complex ones.
    ///
    /// The packing and scale are those of vDSP's real transforms: values are twice the mathematical
    /// ones, and the last one, which is real, stands in the imaginary part of the first.
    public final class FFT<T: vDSP_FourierTransformable>: Sendable {
        private let ahead: Transform
        private let back: Transform

        public init?(log2n: vDSP_Length, radix: Radix, ofType: T.Type) {
            guard log2n > 0, log2n < 32, radix == .radix2 else { return nil }
            ahead = Transform(count: 1 << Int(log2n), isForward: true)
            back = Transform(count: 1 << Int(log2n), isForward: false)
        }
    }
}

public extension vDSP.FFT where T == DSPSplitComplex {
    func forward(input: DSPSplitComplex, output: inout DSPSplitComplex) {
        let n = ahead.count
        let half = n >> 1
        var re = [Double](repeating: 0, count: n)
        var im = [Double](repeating: 0, count: n)
        let inRe = input.realp
        let inIm = input.imagp
        re.withUnsafeMutableBufferPointer { reBuf in
            let rePtr = reBuf.baseAddress!
            for i in 0..<half {
                rePtr[i << 1] = Double(inRe[i])
                rePtr[(i << 1) | 1] = Double(inIm[i])
            }
        }
        ahead.executeInPlace(&re, &im)
        let outRe = output.realp
        let outIm = output.imagp
        re.withUnsafeBufferPointer { reBuf in
            im.withUnsafeBufferPointer { imBuf in
                let rePtr = reBuf.baseAddress!
                let imPtr = imBuf.baseAddress!
                for i in 0..<half {
                    outRe[i] = Float(2.0 * rePtr[i])
                    outIm[i] = Float(2.0 * imPtr[i])
                }
                outIm[0] = Float(2.0 * rePtr[half])
            }
        }
    }

    func inverse(input: DSPSplitComplex, output: inout DSPSplitComplex) {
        let n = back.count
        let half = n >> 1
        var re = [Double](repeating: 0, count: n)
        var im = [Double](repeating: 0, count: n)
        let inRe = input.realp
        let inIm = input.imagp
        re.withUnsafeMutableBufferPointer { reBuf in
            im.withUnsafeMutableBufferPointer { imBuf in
                let rePtr = reBuf.baseAddress!
                let imPtr = imBuf.baseAddress!
                rePtr[0] = Double(inRe[0])
                rePtr[half] = Double(inIm[0])
                for i in 1..<half {
                    let r = Double(inRe[i])
                    let v = Double(inIm[i])
                    rePtr[i] = r
                    imPtr[i] = v
                    rePtr[n - i] = r
                    imPtr[n - i] = -v
                }
            }
        }
        back.executeInPlace(&re, &im)
        let outRe = output.realp
        let outIm = output.imagp
        re.withUnsafeBufferPointer { reBuf in
            let rePtr = reBuf.baseAddress!
            for i in 0..<half {
                outRe[i] = Float(rePtr[i << 1])
                outIm[i] = Float(rePtr[(i << 1) | 1])
            }
        }
    }
}
