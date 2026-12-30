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
    private let sign: Double
    private let turns: [(Double, Double)]

    init(count: Int, isForward: Bool) {
        self.count = count
        sign = isForward ? -1 : 1
        let sign = sign
        turns = (0..<count).map { i in
            let angle = sign * 2 * Double.pi * Double(i) / Double(count)
            return (cos(angle), sin(angle))
        }
    }

    func callAsFunction(_ input: [(Double, Double)]) -> [(Double, Double)] { run(input, 0, 1, count) }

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
    let result = transform((0..<transform.count).map { (Double(inputRe[$0]), Double(inputIm[$0])) })
    for (i, value) in result.enumerated() { (outputRe[i], outputIm[i]) = (Float(value.0), Float(value.1)) }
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
        let half = ahead.count / 2
        let all = ahead((0..<ahead.count).map { (Double($0 % 2 == 0 ? input.realp[$0 / 2] : input.imagp[$0 / 2]), 0) })
        for i in 0..<half { (output.realp[i], output.imagp[i]) = (Float(2 * all[i].0), Float(2 * all[i].1)) }
        output.imagp[0] = Float(2 * all[half].0)
    }

    func inverse(input: DSPSplitComplex, output: inout DSPSplitComplex) {
        let half = back.count / 2
        let all = back((0..<back.count).map { i in
            switch i {
            case 0: (Double(input.realp[0]), 0)
            case half: (Double(input.imagp[0]), 0)
            case ..<half: (Double(input.realp[i]), Double(input.imagp[i]))
            default: (Double(input.realp[back.count - i]), -Double(input.imagp[back.count - i]))
            }
        })
        for i in 0..<half { (output.realp[i], output.imagp[i]) = (Float(all[2 * i].0), Float(all[2 * i + 1].0)) }
    }
}
