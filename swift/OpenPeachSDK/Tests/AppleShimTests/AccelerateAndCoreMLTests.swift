import Accelerate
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
