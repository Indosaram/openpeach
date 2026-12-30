@testable import Accelerate
import CoreML
import CoreVideo
import Foundation
import Testing

/// Expected numbers come from Apple's Accelerate, run on the same input.
@Suite struct AccelerateTests {
    private let a: [Float] = [1, -7, 3, 4.5, 5, 6, 7, 2]
    private let b: [Float] = [2, 3, 5, 7, 11, 13, 17, 19]

    @Test func operandOrder() {
        var out = [Float](repeating: 0, count: 8)
        vDSP_vsub(a, 1, b, 1, &out, 1, 8)
        #expect(out == [1, 10, 2, 2.5, 6, 7, 10, 17])
        vDSP_vdiv([2, 4], 1, [1, 2], 1, &out, 1, 2)
        #expect(out[..<2] == [0.5, 0.5])
        var (two, three): (Float, Float) = (2, 3)
        vDSP_vsma(a, 1, &two, b, 1, &out, 1, 8)
        #expect(out == [4, -11, 11, 16, 21, 25, 31, 23])
        vDSP_vclip(a, 1, &two, &three, &out, 1, 8)
        #expect(out == [2, 2, 3, 3, 3, 3, 3, 2])
    }

    @Test func reductions() {
        var (value, place): (Float, vDSP_Length) = (0, 0)
        // The place counts the stride, as Apple's does.
        vDSP_maxvi(a, 2, &value, &place, 4)
        #expect(value == 7 && place == 6)
        vDSP_maxmgv(a, 1, &value, 8)
        #expect(value == 7)
        vDSP_maxv(a, 1, &value, 0)
        #expect(value == -.infinity)
        vDSP_svesq(a, 1, &value, 8)
        #expect(value == 193.25)
        vDSP_rmsqv([3, 4], 1, &value, 2)
        #expect(abs(value - 12.5.squareRoot().float) < 1e-6)
    }

    @Test func matrices() {
        var out = [Float](repeating: 0, count: 9)
        // 3 by 3 is 3 by 2 times 2 by 3 when the sizes are given as rows, columns, shared.
        vDSP_mmul([1, 2, 3, 4, 5, 6], 1, [1, 2, 3, 4, 5, 6], 1, &out, 1, 3, 3, 2)
        #expect(out == [9, 12, 15, 19, 26, 33, 29, 40, 51])
        vDSP_mtrans([1, 2, 3, 4, 5, 6], 1, &out, 1, 3, 2)
        #expect(out[..<6] == [1, 4, 2, 5, 3, 6])
        var c = [Float](repeating: .nan, count: 4)
        cblas_sgemm(CblasRowMajor, CblasTrans, CblasNoTrans, 2, 2, 2, 1, [1, 2, 3, 4], 2, [5, 6, 7, 8], 2, 0, &c, 2)
        #expect(c == [26, 30, 38, 44])
    }

    @Test func discreteTransform() throws {
        let count = 24
        let input = (0..<count).map { Float(($0 * 37) % 11) - 5 }
        let zero = [Float](repeating: 0, count: count)
        var (re, im) = (zero, zero)
        let setup = try #require(vDSP_DFT_zop_CreateSetup(nil, vDSP_Length(count), .FORWARD))
        defer { vDSP_DFT_DestroySetup(setup) }
        vDSP_DFT_Execute(setup, input, zero, &re, &im)
        for k in 0..<count {
            var sum = (0.0, 0.0)
            for (i, x) in input.enumerated() {
                let angle = -2 * Double.pi * Double(i * k) / Double(count)
                sum = (sum.0 + Double(x) * cos(angle), sum.1 + Double(x) * sin(angle))
            }
            #expect(abs(Double(re[k]) - sum.0) < 1e-4 && abs(Double(im[k]) - sum.1) < 1e-4)
        }
        #expect(vDSP_DFT_zop_CreateSetup(nil, 28, .FORWARD) == nil)
    }

    /// The real transform doubles values and hides the last one in the first imaginary part.
    @Test func realTransformPacking() throws {
        let fft = try #require(vDSP.FFT(log2n: 3, radix: .radix2, ofType: DSPSplitComplex.self))
        // 1, 0, 0, ...: every frequency is 1.
        var (re, im): ([Float], [Float]) = ([1, 0, 0, 0], [0, 0, 0, 0])
        re.withUnsafeMutableBufferPointer { re in
            im.withUnsafeMutableBufferPointer { im in
                var split = DSPSplitComplex(realp: re.baseAddress!, imagp: im.baseAddress!)
                fft.forward(input: split, output: &split)
                #expect(Array(re) == [2, 2, 2, 2])
                #expect(im[0] == 2)
                fft.inverse(input: split, output: &split)
                // Forward and back scale by twice the length.
                #expect(abs(re[0] - 16) < 1e-4 && abs(im[2]) < 1e-4)
            }
        }
    }

    @Test func halfPrecision() {
        var source: [Float] = [1, 0.1, 65519, 65520, 1e-7, -3.3, 2049, 2051]
        var bits = [UInt16](repeating: 0, count: 8)
        source.withUnsafeMutableBytes { from in
            bits.withUnsafeMutableBytes { to in
                var input = vImage_Buffer(data: from.baseAddress!, height: 1, width: 8, rowBytes: 32)
                var output = vImage_Buffer(data: to.baseAddress!, height: 1, width: 8, rowBytes: 16)
                #expect(vImageConvert_PlanarFtoPlanar16F(&input, &output, 0) == kvImageNoError)
            }
        }
        // IEEE 754: 65520 is the first value that rounds to infinity; ties go to the even fraction.
        #expect(bits == [0x3C00, 0x2E66, 0x7BFF, 0x7C00, 0x0002, 0xC29A, 0x6800, 0x6802])
    }

    private func directDFTBin(_ input: [(Double, Double)], k: Int, sign: Double) -> (Double, Double) {
        let n = input.count
        var sumRe = 0.0
        var sumIm = 0.0
        let base = sign * 2.0 * Double.pi * Double(k) / Double(n)
        for i in 0..<n {
            let angle = base * Double(i)
            let c = cos(angle)
            let s = sin(angle)
            let (xRe, xIm) = input[i]
            sumRe += xRe * c - xIm * s
            sumIm += xRe * s + xIm * c
        }
        return (sumRe, sumIm)
    }

    @Test func iterativeRadix2DoublePrecisionParity() {
        let sizes = [1, 2, 4, 8, 256, 1024, 4096, 16384]
        for n in sizes {
            let scale = 1.0 / Double(n)
            let input: [(Double, Double)] = (0..<n).map { i in
                let re = sin(Double(i) * 0.37 + 0.1) * scale
                let im = cos(Double(i) * 0.73 - 0.2) * scale
                return (re, im)
            }

            let forward = Transform(count: n, isForward: true)
            let inverse = Transform(count: n, isForward: false)
            let fwdOut = forward(input)
            let invOut = inverse(input)

            // Verify selected bins (all bins for small N, 8 representative bins for large N) against direct DFT.
            let sampleBins: [Int] = n <= 64
                ? Array(0..<n)
                : [0, 1, 2, 7, n / 4, n / 2, (3 * n) / 4, n - 1]
            var maxFwdErr = 0.0
            var maxInvErr = 0.0
            for k in sampleBins {
                let refFwd = directDFTBin(input, k: k, sign: -1.0)
                maxFwdErr = max(maxFwdErr, abs(fwdOut[k].0 - refFwd.0), abs(fwdOut[k].1 - refFwd.1))
                let refInv = directDFTBin(input, k: k, sign: 1.0)
                maxInvErr = max(maxInvErr, abs(invOut[k].0 - refInv.0), abs(invOut[k].1 - refInv.1))
            }
            #expect(maxFwdErr < 1e-10, "Forward Double error too high for N=\(n): \(maxFwdErr)")
            #expect(maxInvErr < 1e-10, "Inverse Double error too high for N=\(n): \(maxInvErr)")

            // Verify full round-trip: inverse(forward(x)) == N * x.
            let roundTrip = inverse(fwdOut)
            var maxRtErr = 0.0
            for i in 0..<n {
                maxRtErr = max(
                    maxRtErr,
                    abs(roundTrip[i].0 / Double(n) - input[i].0),
                    abs(roundTrip[i].1 / Double(n) - input[i].1)
                )
            }
            #expect(maxRtErr < 1e-10, "Round-trip Double error too high for N=\(n): \(maxRtErr)")
        }
    }

    @Test func dftPowerOfTwoAndAliasing() throws {
        let sizes = [8, 256, 1024, 4096, 16384]
        for n in sizes {
            let scale = 1.0 / Float(n)
            let inRe = (0..<n).map { Float(sin(Double($0) * 0.29 + 0.3)) * scale }
            let inIm = (0..<n).map { Float(cos(Double($0) * 0.53 - 0.1)) * scale }
            let inputDouble = (0..<n).map { (Double(inRe[$0]), Double(inIm[$0])) }

            let fwdSetup = try #require(vDSP_DFT_zop_CreateSetup(nil, vDSP_Length(n), .FORWARD))
            let invSetup = try #require(vDSP_DFT_zop_CreateSetup(nil, vDSP_Length(n), .INVERSE))
            defer {
                vDSP_DFT_DestroySetup(fwdSetup)
                vDSP_DFT_DestroySetup(invSetup)
            }

            var outRe = [Float](repeating: 0, count: n)
            var outIm = [Float](repeating: 0, count: n)
            vDSP_DFT_Execute(fwdSetup, inRe, inIm, &outRe, &outIm)

            let sampleBins = n <= 64 ? Array(0..<n) : [0, 1, 3, n / 4, n / 2, n - 1]
            for k in sampleBins {
                let ref = directDFTBin(inputDouble, k: k, sign: -1.0)
                #expect(abs(Double(outRe[k]) - ref.0) < 1e-4)
                #expect(abs(Double(outIm[k]) - ref.1) < 1e-4)
            }

            // In-place aliased input == output must match out-of-place bit-for-bit.
            var aliasRe = inRe
            var aliasIm = inIm
            aliasRe.withUnsafeMutableBufferPointer { reBuf in
                aliasIm.withUnsafeMutableBufferPointer { imBuf in
                    vDSP_DFT_Execute(fwdSetup, reBuf.baseAddress!, imBuf.baseAddress!, reBuf.baseAddress!, imBuf.baseAddress!)
                }
            }
            #expect(aliasRe == outRe && aliasIm == outIm)

            // Round-trip: inverse(forward(x)) == N * x.
            var rtRe = [Float](repeating: 0, count: n)
            var rtIm = [Float](repeating: 0, count: n)
            vDSP_DFT_Execute(invSetup, outRe, outIm, &rtRe, &rtIm)
            var maxRtErr: Float = 0
            for i in 0..<n {
                maxRtErr = max(maxRtErr, abs(rtRe[i] / Float(n) - inRe[i]), abs(rtIm[i] / Float(n) - inIm[i]))
            }
            #expect(maxRtErr < 1e-4, "vDSP_DFT round-trip error too high for N=\(n): \(maxRtErr)")
        }
    }

    @Test func vDSPFFTRoundTripAndAliasing() throws {
        let log2Sizes: [vDSP_Length] = [1, 2, 3, 8, 10, 12, 14]
        for log2n in log2Sizes {
            let n = 1 << Int(log2n)
            let half = n / 2
            let scale = 1.0 / Float(n)
            let fft = try #require(vDSP.FFT(log2n: log2n, radix: .radix2, ofType: DSPSplitComplex.self))

            let srcRe = (0..<half).map { Float(sin(Double($0) * 0.41 + 0.2)) * scale }
            let srcIm = (0..<half).map { Float(cos(Double($0) * 0.67 - 0.5)) * scale }
            let realSignal = (0..<n).map { i -> (Double, Double) in
                (Double(i % 2 == 0 ? srcRe[i / 2] : srcIm[i / 2]), 0.0)
            }

            // Out-of-place forward.
            var inRe = srcRe
            var inIm = srcIm
            var outRe = [Float](repeating: 0, count: half)
            var outIm = [Float](repeating: 0, count: half)
            inRe.withUnsafeMutableBufferPointer { ir in
                inIm.withUnsafeMutableBufferPointer { ii in
                    outRe.withUnsafeMutableBufferPointer { orp in
                        outIm.withUnsafeMutableBufferPointer { oip in
                            let inp = DSPSplitComplex(realp: ir.baseAddress!, imagp: ii.baseAddress!)
                            var out = DSPSplitComplex(realp: orp.baseAddress!, imagp: oip.baseAddress!)
                            fft.forward(input: inp, output: &out)
                        }
                    }
                }
            }

            // Check DC, Nyquist (packed in outIm[0]), and sample bins against direct real DFT (2x scale).
            let dcRef = directDFTBin(realSignal, k: 0, sign: -1.0)
            let nyqRef = directDFTBin(realSignal, k: half, sign: -1.0)
            #expect(abs(Double(outRe[0]) - 2.0 * dcRef.0) < 1e-4)
            #expect(abs(Double(outIm[0]) - 2.0 * nyqRef.0) < 1e-4)
            let sampleBins = half <= 16 ? Array(1..<half) : [1, 2, half / 4, half / 2, half - 1]
            for k in sampleBins {
                let ref = directDFTBin(realSignal, k: k, sign: -1.0)
                #expect(abs(Double(outRe[k]) - 2.0 * ref.0) < 1e-4)
                #expect(abs(Double(outIm[k]) - 2.0 * ref.1) < 1e-4)
            }

            // In-place aliased forward & inverse must match out-of-place and round-trip to 2*N*x.
            var aliasRe = srcRe
            var aliasIm = srcIm
            aliasRe.withUnsafeMutableBufferPointer { ar in
                aliasIm.withUnsafeMutableBufferPointer { ai in
                    var split = DSPSplitComplex(realp: ar.baseAddress!, imagp: ai.baseAddress!)
                    fft.forward(input: split, output: &split)
                }
            }
            #expect(aliasRe == outRe && aliasIm == outIm)

            aliasRe.withUnsafeMutableBufferPointer { ar in
                aliasIm.withUnsafeMutableBufferPointer { ai in
                    var split = DSPSplitComplex(realp: ar.baseAddress!, imagp: ai.baseAddress!)
                    fft.inverse(input: split, output: &split)
                }
            }
            let rtScale = Float(2 * n)
            var maxRtErr: Float = 0
            for i in 0..<half {
                maxRtErr = max(maxRtErr, abs(aliasRe[i] / rtScale - srcRe[i]), abs(aliasIm[i] / rtScale - srcIm[i]))
            }
            #expect(maxRtErr < 1e-4, "vDSP.FFT round-trip error too high for N=\(n): \(maxRtErr)")
        }
    }

    @Test func mixedRadixPreservation() throws {
        // Internal Transform mixed-radix fallback for N = 12, 20, 30.
        for n in [12, 20, 30] {
            let input: [(Double, Double)] = (0..<n).map { i in
                (sin(Double(i) * 0.5 + 0.1), cos(Double(i) * 0.3 - 0.2))
            }
            let fwd = Transform(count: n, isForward: true)
            let inv = Transform(count: n, isForward: false)
            #expect(!fwd.isPowerOfTwo)
            let fwdOut = fwd(input)
            let invOut = inv(input)
            for k in 0..<n {
                let refFwd = directDFTBin(input, k: k, sign: -1.0)
                let refInv = directDFTBin(input, k: k, sign: 1.0)
                #expect(abs(fwdOut[k].0 - refFwd.0) < 1e-10 && abs(fwdOut[k].1 - refFwd.1) < 1e-10)
                #expect(abs(invOut[k].0 - refInv.0) < 1e-10 && abs(invOut[k].1 - refInv.1) < 1e-10)
            }
            let rt = inv(fwdOut)
            for i in 0..<n {
                #expect(abs(rt[i].0 / Double(n) - input[i].0) < 1e-10)
                #expect(abs(rt[i].1 / Double(n) - input[i].1) < 1e-10)
            }
        }

        // Public vDSP_DFT_Execute mixed-radix lengths (3*8=24, 5*8=40, 15*8=120).
        for n in [24, 40, 120] {
            let inRe = (0..<n).map { Float(sin(Double($0) * 0.31)) / Float(n) }
            let inIm = (0..<n).map { Float(cos(Double($0) * 0.47)) / Float(n) }
            let inputDouble = (0..<n).map { (Double(inRe[$0]), Double(inIm[$0])) }
            let fwdSetup = try #require(vDSP_DFT_zop_CreateSetup(nil, vDSP_Length(n), .FORWARD))
            let invSetup = try #require(vDSP_DFT_zop_CreateSetup(nil, vDSP_Length(n), .INVERSE))
            defer {
                vDSP_DFT_DestroySetup(fwdSetup)
                vDSP_DFT_DestroySetup(invSetup)
            }
            var outRe = [Float](repeating: 0, count: n)
            var outIm = [Float](repeating: 0, count: n)
            vDSP_DFT_Execute(fwdSetup, inRe, inIm, &outRe, &outIm)
            for k in 0..<n {
                let ref = directDFTBin(inputDouble, k: k, sign: -1.0)
                #expect(abs(Double(outRe[k]) - ref.0) < 1e-4 && abs(Double(outIm[k]) - ref.1) < 1e-4)
            }
            var rtRe = [Float](repeating: 0, count: n)
            var rtIm = [Float](repeating: 0, count: n)
            vDSP_DFT_Execute(invSetup, outRe, outIm, &rtRe, &rtIm)
            for i in 0..<n {
                #expect(abs(rtRe[i] / Float(n) - inRe[i]) < 1e-4 && abs(rtIm[i] / Float(n) - inIm[i]) < 1e-4)
            }
        }
    }
}

private extension Double { var float: Float { Float(self) } }

@Suite struct CoreMLTests {
    @Test func arrayLayout() throws {
        let array = try MLMultiArray(shape: [2, 3], dataType: .float32)
        #expect(array.strides == [3, 1] && array.count == 6)
        array[[1, 2]] = 7
        #expect(array[5] == 7)
        let raw = array.dataPointer.assumingMemoryBound(to: Float.self)
        #expect(raw[5] == 7)
        #expect(throws: (any Error).self) { try MLMultiArray(shape: [], dataType: .float32) }
    }

    @Test func halfPrecisionElements() throws {
        let array = try MLMultiArray(shape: [2], dataType: .float16)
        array[0] = 0.5
        array[1] = 70000
        #expect(array[0] == 0.5 && array[1].floatValue == .infinity)
    }

    @Test func joining() throws {
        let one = try MLMultiArray(shape: [2, 1], dataType: .int32)
        let two = try MLMultiArray(shape: [2, 2], dataType: .float32)
        for i in 0..<2 { one[i] = NSNumber(value: i + 1) }
        for i in 0..<4 { two[i] = NSNumber(value: 10 * (i + 1)) }
        let all = MLMultiArray(concatenating: [one, two], axis: 1, dataType: .double)
        #expect(all.shape == [2, 3])
        #expect((0..<6).map { all[$0].intValue } == [1, 10, 20, 2, 30, 40])
    }

    @Test func pixelBufferIsShared() throws {
        var made: CVPixelBuffer?
        #expect(CVPixelBufferCreate(nil, 4, 2, kCVPixelFormatType_OneComponent16Half, nil, &made) == kCVReturnSuccess)
        let buffer = try #require(made)
        let array = MLMultiArray(pixelBuffer: buffer, shape: [2, 4])
        array[[1, 0]] = 1
        let row = CVPixelBufferGetBaseAddress(buffer)! + CVPixelBufferGetBytesPerRow(buffer)
        #expect(row.load(as: UInt16.self) == 0x3C00)
    }

    /// There is nothing to run a model with, and that must show as an error.
    @Test func modelsDoNotLoad() async {
        #expect(throws: (any Error).self) { try MLModel(contentsOf: URL(fileURLWithPath: "/a.mlmodelc")) }
        await #expect(throws: (any Error).self) { try await MLModel.load(contentsOf: URL(fileURLWithPath: "/a.mlmodelc")) }
    }
}
