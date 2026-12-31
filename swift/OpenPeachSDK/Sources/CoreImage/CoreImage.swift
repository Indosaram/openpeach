import CoreGraphics
import Foundation
import OpenPeachFoundation

private let _openPeachMaxCIImageDimension = 8192

private func _safeBoundedInt(_ value: Double, min minVal: Int, max maxVal: Int, fallback: Int) -> Int {
    guard value.isFinite else { return fallback }
    let rounded = value.rounded()
    guard rounded.isFinite else { return fallback }
    if rounded <= Double(minVal) { return minVal }
    if rounded >= Double(maxVal) { return maxVal }
    return Int(rounded)
}

private func _safeBoundedInt(_ value: CGFloat, min minVal: Int, max maxVal: Int, fallback: Int) -> Int {
    _safeBoundedInt(Double(value), min: minVal, max: maxVal, fallback: fallback)
}

private func _clampByte(_ value: Double) -> UInt8 {
    UInt8(_safeBoundedInt(value, min: 0, max: 255, fallback: 0))
}

public struct CIColor: Equatable, Sendable {
    public let red: CGFloat
    public let green: CGFloat
    public let blue: CGFloat
    public let alpha: CGFloat

    public init(red: CGFloat, green: CGFloat, blue: CGFloat, alpha: CGFloat = 1.0) {
        self.red = red
        self.green = green
        self.blue = blue
        self.alpha = alpha
    }

    public static let black = CIColor(red: 0, green: 0, blue: 0, alpha: 1)
    public static let white = CIColor(red: 1, green: 1, blue: 1, alpha: 1)
    public static let clear = CIColor(red: 0, green: 0, blue: 0, alpha: 0)
    public static let red = CIColor(red: 1, green: 0, blue: 0, alpha: 1)
    public static let green = CIColor(red: 0, green: 1, blue: 0, alpha: 1)
    public static let blue = CIColor(red: 0, green: 0, blue: 1, alpha: 1)
}

public struct CIVector: Equatable, Sendable {
    public let values: [CGFloat]

    public init(values: [CGFloat]) {
        self.values = values
    }

    public init(x: CGFloat, y: CGFloat) {
        self.values = [x, y]
    }

    public init(x: CGFloat, y: CGFloat, z: CGFloat, w: CGFloat) {
        self.values = [x, y, z, w]
    }

    public init(cgRect rect: CGRect) {
        self.values = [rect.origin.x, rect.origin.y, rect.size.width, rect.size.height]
    }

    public var count: Int { values.count }
    public var x: CGFloat { values.count > 0 ? values[0] : 0 }
    public var y: CGFloat { values.count > 1 ? values[1] : 0 }
    public var z: CGFloat { values.count > 2 ? values[2] : 0 }
    public var w: CGFloat { values.count > 3 ? values[3] : 0 }
    public var cgRectValue: CGRect { CGRect(x: x, y: y, width: z, height: w) }
}

public final class CIImage: @unchecked Sendable {
    public let extent: CGRect
    public let pixelWidth: Int
    public let pixelHeight: Int
    /// Premultiplied RGBA8 pixels (4 bytes per pixel, row-major top-down).
    public let rgbaPixels: [UInt8]
    public let appliedFilters: [String]

    public init(
        extent: CGRect,
        pixelWidth: Int,
        pixelHeight: Int,
        rgbaPixels: [UInt8],
        appliedFilters: [String] = []
    ) {
        self.extent = extent
        self.pixelWidth = max(0, pixelWidth)
        self.pixelHeight = max(0, pixelHeight)
        self.rgbaPixels = rgbaPixels
        self.appliedFilters = appliedFilters
    }

    public convenience init(color: CIColor, extent: CGRect = CGRect(x: 0, y: 0, width: 1, height: 1)) {
        let isUnboundedOrInvalid =
            extent.isNull ||
            extent.isInfinite ||
            !extent.origin.x.isFinite ||
            !extent.origin.y.isFinite ||
            !extent.size.width.isFinite ||
            !extent.size.height.isFinite
        let w = isUnboundedOrInvalid
            ? 1
            : _safeBoundedInt(extent.size.width, min: 1, max: _openPeachMaxCIImageDimension, fallback: 1)
        let h = isUnboundedOrInvalid
            ? 1
            : _safeBoundedInt(extent.size.height, min: 1, max: _openPeachMaxCIImageDimension, fallback: 1)
        let ox: CGFloat = isUnboundedOrInvalid ? 0 : extent.origin.x
        let oy: CGFloat = isUnboundedOrInvalid ? 0 : extent.origin.y
        let r = _clampByte(Double(color.red) * 255.0)
        let g = _clampByte(Double(color.green) * 255.0)
        let b = _clampByte(Double(color.blue) * 255.0)
        let a = _clampByte(Double(color.alpha) * 255.0)
        var pixels = [UInt8](repeating: 0, count: w * h * 4)
        for i in stride(from: 0, to: pixels.count, by: 4) {
            pixels[i] = r
            pixels[i + 1] = g
            pixels[i + 2] = b
            pixels[i + 3] = a
        }
        self.init(extent: CGRect(x: ox, y: oy, width: CGFloat(w), height: CGFloat(h)), pixelWidth: w, pixelHeight: h, rgbaPixels: pixels)
    }

    public func cropped(to rect: CGRect) -> CIImage {
        if rect.isNull ||
            !rect.origin.x.isFinite ||
            !rect.origin.y.isFinite ||
            !rect.size.width.isFinite ||
            !rect.size.height.isFinite
        {
            return CIImage(
                extent: .zero,
                pixelWidth: 0,
                pixelHeight: 0,
                rgbaPixels: [],
                appliedFilters: appliedFilters + ["CICrop"]
            )
        }
        let minX: Int
        let minY: Int
        let maxX: Int
        let maxY: Int
        if rect.isInfinite {
            minX = 0
            minY = 0
            maxX = pixelWidth
            maxY = pixelHeight
        } else {
            let std = rect.standardized
            minX = _safeBoundedInt(std.origin.x, min: 0, max: pixelWidth, fallback: 0)
            minY = _safeBoundedInt(std.origin.y, min: 0, max: pixelHeight, fallback: 0)
            let rawMaxX = std.origin.x + std.size.width
            let rawMaxY = std.origin.y + std.size.height
            maxX = rawMaxX.isFinite
                ? _safeBoundedInt(rawMaxX, min: 0, max: pixelWidth, fallback: pixelWidth)
                : (rawMaxX > 0 ? pixelWidth : 0)
            maxY = rawMaxY.isFinite
                ? _safeBoundedInt(rawMaxY, min: 0, max: pixelHeight, fallback: pixelHeight)
                : (rawMaxY > 0 ? pixelHeight : 0)
        }
        let rw = max(0, maxX - minX)
        let rh = max(0, maxY - minY)
        var out = [UInt8](repeating: 0, count: rw * rh * 4)
        for y in 0..<rh {
            let srcRow = ((minY + y) * pixelWidth + minX) * 4
            let dstRow = (y * rw) * 4
            for x in 0..<(rw * 4) {
                if srcRow + x < rgbaPixels.count {
                    out[dstRow + x] = rgbaPixels[srcRow + x]
                }
            }
        }
        return CIImage(
            extent: CGRect(x: CGFloat(minX), y: CGFloat(minY), width: CGFloat(rw), height: CGFloat(rh)),
            pixelWidth: rw,
            pixelHeight: rh,
            rgbaPixels: out,
            appliedFilters: appliedFilters + ["CICrop"]
        )
    }

    public func transformed(by transform: CGAffineTransform) -> CIImage {
        guard pixelWidth > 0, pixelHeight > 0,
              transform.a.isFinite, transform.d.isFinite,
              transform.tx.isFinite, transform.ty.isFinite
        else {
            return self
        }
        let rawW = Double(pixelWidth) * abs(Double(transform.a))
        let rawH = Double(pixelHeight) * abs(Double(transform.d))
        let newW = _safeBoundedInt(rawW, min: 1, max: _openPeachMaxCIImageDimension, fallback: max(1, pixelWidth))
        let newH = _safeBoundedInt(rawH, min: 1, max: _openPeachMaxCIImageDimension, fallback: max(1, pixelHeight))
        var out = [UInt8](repeating: 0, count: newW * newH * 4)
        for y in 0..<newH {
            let sy = min(max(0, Int(CGFloat(y) * CGFloat(pixelHeight) / CGFloat(newH))), max(0, pixelHeight - 1))
            for x in 0..<newW {
                let sx = min(max(0, Int(CGFloat(x) * CGFloat(pixelWidth) / CGFloat(newW))), max(0, pixelWidth - 1))
                let sIdx = (sy * pixelWidth + sx) * 4
                let dIdx = (y * newW + x) * 4
                if sIdx + 3 < rgbaPixels.count {
                    out[dIdx] = rgbaPixels[sIdx]
                    out[dIdx + 1] = rgbaPixels[sIdx + 1]
                    out[dIdx + 2] = rgbaPixels[sIdx + 2]
                    out[dIdx + 3] = rgbaPixels[sIdx + 3]
                }
            }
        }
        let nextX = (extent.origin.x + transform.tx).isFinite ? (extent.origin.x + transform.tx) : 0
        let nextY = (extent.origin.y + transform.ty).isFinite ? (extent.origin.y + transform.ty) : 0
        return CIImage(
            extent: CGRect(x: nextX, y: nextY, width: CGFloat(newW), height: CGFloat(newH)),
            pixelWidth: newW,
            pixelHeight: newH,
            rgbaPixels: out,
            appliedFilters: appliedFilters + ["CIAffineTransform"]
        )
    }

    public func clampedToExtent() -> CIImage { self }

    public func composited(over dest: CIImage) -> CIImage {
        let filter = CIFilter(name: "CISourceOverCompositing")
        filter?.setValue(self, forKey: kCIInputImageKey)
        filter?.setValue(dest, forKey: kCIInputBackgroundImageKey)
        return filter?.outputImage ?? self
    }

    public func applyingFilter(_ filterName: String, parameters: [String: Any] = [:]) -> CIImage {
        guard let filter = CIFilter(name: filterName) else { return self }
        filter.setValue(self, forKey: kCIInputImageKey)
        for (k, v) in parameters {
            filter.setValue(v, forKey: k)
        }
        return filter.outputImage ?? self
    }
}

public let kCIInputImageKey = "inputImage"
public let kCIInputBackgroundImageKey = "inputBackgroundImage"
public let kCIInputRadiusKey = "inputRadius"
public let kCIInputIntensityKey = "inputIntensity"
public let kCIInputBrightnessKey = "inputBrightness"
public let kCIInputContrastKey = "inputContrast"
public let kCIInputSaturationKey = "inputSaturation"
public let kCIInputTransformKey = "inputTransform"
public let kCIInputMessageKey = "inputMessage"
public let kCIInputExtentKey = "inputExtent"
public let kCIInputCorrectionLevelKey = "inputCorrectionLevel"

public struct OpenPeachCIFilterDescriptor: Codable, Equatable, Sendable {
    public let name: String
    public let scalarParameters: [String: Double]
    public let stringParameters: [String: String]
}

// MARK: - ISO 18004 QR Code Matrix Generator (Versions 1–4, Byte Mode, Reed-Solomon ECC)

internal enum ISO18004QREncoder {
    enum ECLevel: String {
        case L, M, Q, H

        var formatBits: Int {
            switch self {
            case .L: return 0b01
            case .M: return 0b00
            case .Q: return 0b11
            case .H: return 0b10
            }
        }
    }

    private struct VersionSpec {
        let version: Int
        let dimension: Int
        let alignmentCenter: Int?
        let totalDataCodewords: Int
        let ecCodewordsPerBlock: Int
        let blockCount: Int
        var dataCodewordsPerBlock: Int { totalDataCodewords / blockCount }
        var maxByteCapacity: Int { totalDataCodewords - 2 } // 4-bit mode + 8-bit length + 4-bit terminator = 16 bits = 2 bytes
    }

    private static func spec(version: Int, level: ECLevel) -> VersionSpec {
        switch (version, level) {
        case (1, .L): return VersionSpec(version: 1, dimension: 21, alignmentCenter: nil, totalDataCodewords: 19, ecCodewordsPerBlock: 7, blockCount: 1)
        case (1, .M): return VersionSpec(version: 1, dimension: 21, alignmentCenter: nil, totalDataCodewords: 16, ecCodewordsPerBlock: 10, blockCount: 1)
        case (1, .Q): return VersionSpec(version: 1, dimension: 21, alignmentCenter: nil, totalDataCodewords: 13, ecCodewordsPerBlock: 13, blockCount: 1)
        case (1, .H): return VersionSpec(version: 1, dimension: 21, alignmentCenter: nil, totalDataCodewords: 9, ecCodewordsPerBlock: 17, blockCount: 1)

        case (2, .L): return VersionSpec(version: 2, dimension: 25, alignmentCenter: 18, totalDataCodewords: 34, ecCodewordsPerBlock: 10, blockCount: 1)
        case (2, .M): return VersionSpec(version: 2, dimension: 25, alignmentCenter: 18, totalDataCodewords: 28, ecCodewordsPerBlock: 16, blockCount: 1)
        case (2, .Q): return VersionSpec(version: 2, dimension: 25, alignmentCenter: 18, totalDataCodewords: 22, ecCodewordsPerBlock: 22, blockCount: 1)
        case (2, .H): return VersionSpec(version: 2, dimension: 25, alignmentCenter: 18, totalDataCodewords: 16, ecCodewordsPerBlock: 28, blockCount: 1)

        case (3, .L): return VersionSpec(version: 3, dimension: 29, alignmentCenter: 22, totalDataCodewords: 55, ecCodewordsPerBlock: 15, blockCount: 1)
        case (3, .M): return VersionSpec(version: 3, dimension: 29, alignmentCenter: 22, totalDataCodewords: 44, ecCodewordsPerBlock: 26, blockCount: 1)
        case (3, .Q): return VersionSpec(version: 3, dimension: 29, alignmentCenter: 22, totalDataCodewords: 34, ecCodewordsPerBlock: 18, blockCount: 2)
        case (3, .H): return VersionSpec(version: 3, dimension: 29, alignmentCenter: 22, totalDataCodewords: 26, ecCodewordsPerBlock: 22, blockCount: 2)

        case (4, .L): return VersionSpec(version: 4, dimension: 33, alignmentCenter: 26, totalDataCodewords: 80, ecCodewordsPerBlock: 20, blockCount: 1)
        case (4, .M): return VersionSpec(version: 4, dimension: 33, alignmentCenter: 26, totalDataCodewords: 64, ecCodewordsPerBlock: 18, blockCount: 2)
        case (4, .Q): return VersionSpec(version: 4, dimension: 33, alignmentCenter: 26, totalDataCodewords: 48, ecCodewordsPerBlock: 26, blockCount: 2)
        default:      return VersionSpec(version: 4, dimension: 33, alignmentCenter: 26, totalDataCodewords: 36, ecCodewordsPerBlock: 16, blockCount: 4)
        }
    }

    // GF(256) multiplication with primitive polynomial 0x11D
    private static func gfMul(_ x: UInt8, _ y: UInt8) -> UInt8 {
        var a = Int(x), b = Int(y), res = 0
        for _ in 0..<8 {
            if (b & 1) != 0 { res ^= a }
            let hi = (a & 0x80) != 0
            a = (a << 1) & 0xFF
            if hi { a ^= 0x1D }
            b >>= 1
        }
        return UInt8(res)
    }

    private static func rsGeneratorPolynomial(degree: Int) -> [UInt8] {
        var poly: [UInt8] = [1]
        var root: UInt8 = 1
        for _ in 0..<degree {
            var next = [UInt8](repeating: 0, count: poly.count + 1)
            for i in 0..<poly.count {
                next[i] ^= poly[i]
                next[i + 1] ^= gfMul(poly[i], root)
            }
            poly = next
            root = gfMul(root, 2)
        }
        return poly
    }

    private static func rsRemainder(data: [UInt8], ecCount: Int) -> [UInt8] {
        let gen = rsGeneratorPolynomial(degree: ecCount)
        var rem = [UInt8](repeating: 0, count: ecCount)
        for byte in data {
            let factor = byte ^ rem[0]
            for i in 0..<(ecCount - 1) {
                rem[i] = rem[i + 1] ^ gfMul(gen[i + 1], factor)
            }
            rem[ecCount - 1] = gfMul(gen[ecCount], factor)
        }
        return rem
    }

    private static func formatInfoBits(level: ECLevel, mask: Int) -> Int {
        let data = (level.formatBits << 3) | (mask & 0x7)
        var rem = data << 10
        for bit in stride(from: 14, through: 10, by: -1) {
            if ((rem >> bit) & 1) != 0 {
                rem ^= (0x537 << (bit - 10))
            }
        }
        return ((data << 10) | rem) ^ 0x5412
    }

    private static func maskCondition(_ mask: Int, row r: Int, col c: Int) -> Bool {
        switch mask {
        case 0: return (r + c) % 2 == 0
        case 1: return r % 2 == 0
        case 2: return c % 3 == 0
        case 3: return (r + c) % 3 == 0
        case 4: return ((r / 2) + (c / 3)) % 2 == 0
        case 5: return ((r * c) % 2) + ((r * c) % 3) == 0
        case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 == 0
        default: return (((r + c) % 2) + ((r * c) % 3)) % 2 == 0
        }
    }

    private static func penaltyScore(modules: [[Bool]]) -> Int {
        let n = modules.count
        var score = 0
        // N1: 5+ consecutive same-color modules in row/col
        for r in 0..<n {
            var runLen = 1
            for c in 1..<n {
                if modules[r][c] == modules[r][c - 1] {
                    runLen += 1
                    if runLen == 5 { score += 3 } else if runLen > 5 { score += 1 }
                } else {
                    runLen = 1
                }
            }
        }
        for c in 0..<n {
            var runLen = 1
            for r in 1..<n {
                if modules[r][c] == modules[r - 1][c] {
                    runLen += 1
                    if runLen == 5 { score += 3 } else if runLen > 5 { score += 1 }
                } else {
                    runLen = 1
                }
            }
        }
        // N2: 2x2 blocks of same color
        for r in 0..<(n - 1) {
            for c in 0..<(n - 1) {
                let v = modules[r][c]
                if modules[r][c + 1] == v && modules[r + 1][c] == v && modules[r + 1][c + 1] == v {
                    score += 3
                }
            }
        }
        // N3: finder-like patterns 10111010000 or 00001011101
        let patA = [true, false, true, true, true, false, true, false, false, false, false]
        let patB = [false, false, false, false, true, false, true, true, true, false, true]
        for r in 0..<n {
            for c in 0...(n - 11) {
                let slice = Array(modules[r][c..<(c + 11)])
                if slice == patA || slice == patB { score += 40 }
            }
        }
        for c in 0..<n {
            for r in 0...(n - 11) {
                var slice: [Bool] = []
                slice.reserveCapacity(11)
                for k in 0..<11 { slice.append(modules[r + k][c]) }
                if slice == patA || slice == patB { score += 40 }
            }
        }
        // N4: dark ratio deviation from 50%
        var dark = 0
        for r in 0..<n { for c in 0..<n { if modules[r][c] { dark += 1 } } }
        let total = n * n
        let pct = (dark * 100) / max(1, total)
        let k = abs(pct - 50) / 5
        score += k * 10
        return score
    }

    static func encode(bytes rawBytes: [UInt8], level: ECLevel = .M) -> (version: Int, dimension: Int, modules: [[Bool]]) {
        // Select smallest version 1..4 that fits byte-mode payload; clamp payload if > V4 capacity.
        var chosenSpec = spec(version: 4, level: level)
        for v in 1...4 {
            let candidate = spec(version: v, level: level)
            if rawBytes.count <= candidate.maxByteCapacity {
                chosenSpec = candidate
                break
            }
        }
        let payload = Array(rawBytes.prefix(chosenSpec.maxByteCapacity))

        // Build byte-mode data bitstream: [0100][8-bit len][payload bytes][terminator][pad bits][0xEC/0x11]
        var bits: [Bool] = []
        func appendBits(_ value: Int, count: Int) {
            for shift in stride(from: count - 1, through: 0, by: -1) {
                bits.append(((value >> shift) & 1) != 0)
            }
        }
        appendBits(0b0100, count: 4)
        appendBits(payload.count, count: 8)
        for b in payload { appendBits(Int(b), count: 8) }

        let totalDataBits = chosenSpec.totalDataCodewords * 8
        let termLen = min(4, max(0, totalDataBits - bits.count))
        appendBits(0, count: termLen)
        while bits.count % 8 != 0 { bits.append(false) }

        var dataCodewords: [UInt8] = []
        dataCodewords.reserveCapacity(chosenSpec.totalDataCodewords)
        for i in stride(from: 0, to: bits.count, by: 8) {
            var byte: UInt8 = 0
            for b in 0..<8 {
                byte = (byte << 1) | (bits[i + b] ? 1 : 0)
            }
            dataCodewords.append(byte)
        }
        let padBytes: [UInt8] = [0xEC, 0x11]
        var padIdx = 0
        while dataCodewords.count < chosenSpec.totalDataCodewords {
            dataCodewords.append(padBytes[padIdx % 2])
            padIdx += 1
        }

        // Split into blocks, compute Reed-Solomon EC codewords, and interleave
        let bCount = chosenSpec.blockCount
        let dPerBlock = chosenSpec.dataCodewordsPerBlock
        var dataBlocks: [[UInt8]] = []
        var ecBlocks: [[UInt8]] = []
        for b in 0..<bCount {
            let block = Array(dataCodewords[(b * dPerBlock)..<((b + 1) * dPerBlock)])
            dataBlocks.append(block)
            ecBlocks.append(rsRemainder(data: block, ecCount: chosenSpec.ecCodewordsPerBlock))
        }
        var finalCodewords: [UInt8] = []
        for i in 0..<dPerBlock {
            for b in 0..<bCount { finalCodewords.append(dataBlocks[b][i]) }
        }
        for i in 0..<chosenSpec.ecCodewordsPerBlock {
            for b in 0..<bCount { finalCodewords.append(ecBlocks[b][i]) }
        }

        // Construct base function-pattern matrix
        let dim = chosenSpec.dimension
        var baseModules = Array(repeating: Array(repeating: false, count: dim), count: dim)
        var isFunction = Array(repeating: Array(repeating: false, count: dim), count: dim)

        func setFunction(_ r: Int, _ c: Int, _ dark: Bool) {
            guard r >= 0, r < dim, c >= 0, c < dim else { return }
            baseModules[r][c] = dark
            isFunction[r][c] = true
        }

        // 3 Finder patterns + 1-module white separator
        func placeFinder(topRow: Int, leftCol: Int) {
            for dr in -1...7 {
                for dc in -1...7 {
                    let r = topRow + dr
                    let c = leftCol + dc
                    guard r >= 0, r < dim, c >= 0, c < dim else { continue }
                    let inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
                    let dark = inBox && (
                        dr == 0 || dr == 6 || dc == 0 || dc == 6 ||
                        (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
                    )
                    setFunction(r, c, dark)
                }
            }
        }
        placeFinder(topRow: 0, leftCol: 0)
        placeFinder(topRow: 0, leftCol: dim - 7)
        placeFinder(topRow: dim - 7, leftCol: 0)

        // Timing patterns (row 6, col 6)
        for i in 8..<(dim - 8) {
            setFunction(6, i, i % 2 == 0)
            setFunction(i, 6, i % 2 == 0)
        }

        // Alignment pattern (V2..V4)
        if let center = chosenSpec.alignmentCenter {
            for dr in -2...2 {
                for dc in -2...2 {
                    let dark = max(abs(dr), abs(dc)) != 1
                    setFunction(center + dr, center + dc, dark)
                }
            }
        }

        // Reserve format info strips + mandatory dark module at (dim - 8, 8)
        for i in 0...8 {
            if !isFunction[8][i] { setFunction(8, i, false) }
            if !isFunction[i][8] { setFunction(i, 8, false) }
        }
        for i in (dim - 8)..<dim {
            if !isFunction[8][i] { setFunction(8, i, false) }
            if !isFunction[i][8] { setFunction(i, 8, false) }
        }
        setFunction(dim - 8, 8, true)

        // Place data bits in ISO 18004 two-column zig-zag order
        var bitIndex = 0
        let totalBits = finalCodewords.count * 8
        var upward = true
        var col = dim - 1
        while col >= 1 {
            if col == 6 { col -= 1 } // skip vertical timing column
            for step in 0..<dim {
                let row = upward ? (dim - 1 - step) : step
                for dx in 0..<2 {
                    let c = col - dx
                    if !isFunction[row][c] {
                        let bit: Bool
                        if bitIndex < totalBits {
                            let byte = finalCodewords[bitIndex >> 3]
                            bit = ((byte >> (7 - (bitIndex & 7))) & 1) != 0
                        } else {
                            bit = false
                        }
                        baseModules[row][c] = bit
                        bitIndex += 1
                    }
                }
            }
            upward.toggle()
            col -= 2
        }

        func writeFormatInfo(_ fmt: Int, into mat: inout [[Bool]]) {
            // Bit 14 (MSB) to bit 0 (LSB)
            func bitAt(_ k: Int) -> Bool { ((fmt >> k) & 1) != 0 }
            // Top-left around finder: cols 0..5, 7, 8 on row 8; rows 7, 5..0 on col 8
            for i in 0...5 { mat[8][i] = bitAt(14 - i) }
            mat[8][7] = bitAt(8)
            mat[8][8] = bitAt(7)
            mat[7][8] = bitAt(6)
            for i in 0...5 { mat[5 - i][8] = bitAt(5 - i) }
            // Bottom-left col 8 (rows dim-1 down to dim-7 -> bits 14..8)
            for i in 0...6 { mat[dim - 1 - i][8] = bitAt(14 - i) }
            // Top-right row 8 (cols dim-8 to dim-1 -> bits 7..0)
            for i in 0...7 { mat[8][dim - 8 + i] = bitAt(7 - i) }
        }

        // Evaluate all 8 masks and choose lowest penalty score
        var bestMask = 0
        var bestScore = Int.max
        var bestMatrix = baseModules
        for mask in 0..<8 {
            var candidate = baseModules
            for r in 0..<dim {
                for c in 0..<dim where !isFunction[r][c] {
                    if maskCondition(mask, row: r, col: c) {
                        candidate[r][c].toggle()
                    }
                }
            }
            let fmt = formatInfoBits(level: level, mask: mask)
            writeFormatInfo(fmt, into: &candidate)
            let score = penaltyScore(modules: candidate)
            if score < bestScore {
                bestScore = score
                bestMask = mask
                bestMatrix = candidate
            }
        }
        _ = bestMask
        return (chosenSpec.version, dim, bestMatrix)
    }
}

public final class CIFilter: @unchecked Sendable {
    public let name: String
    private var parameters: [String: Any] = [:]

    public init?(name: String) {
        self.name = name
    }

    public func setValue(_ value: Any?, forKey key: String) {
        if let value { parameters[key] = value }
        else { parameters.removeValue(forKey: key) }
    }

    public func value(forKey key: String) -> Any? {
        parameters[key]
    }

    public func openpeachDescriptor() -> OpenPeachCIFilterDescriptor {
        var scalars: [String: Double] = [:]
        var strings: [String: String] = [:]
        for (k, v) in parameters {
            if let d = v as? Double { scalars[k] = d }
            else if let f = v as? Float { scalars[k] = Double(f) }
            else if let c = v as? CGFloat { scalars[k] = Double(c) }
            else if let i = v as? Int { scalars[k] = Double(i) }
            else if let s = v as? String { strings[k] = s }
            else if let data = v as? Data { strings[k] = data.base64EncodedString() }
        }
        return OpenPeachCIFilterDescriptor(
            name: name,
            scalarParameters: scalars,
            stringParameters: strings
        )
    }

    public var outputImage: CIImage? {
        switch name {
        case "CIQRCodeGenerator":
            return generateQRCode()
        case "CICrop":
            guard let img = parameters[kCIInputImageKey] as? CIImage else { return nil }
            let rect = (parameters["inputRectangle"] as? CIVector)?.cgRectValue ?? img.extent
            return img.cropped(to: rect)
        case "CIAffineTransform":
            guard let img = parameters[kCIInputImageKey] as? CIImage else { return nil }
            let tx = (parameters[kCIInputTransformKey] as? CGAffineTransform) ?? .identity
            return img.transformed(by: tx)
        case "CISourceOverCompositing":
            guard let src = parameters[kCIInputImageKey] as? CIImage,
                  let bg = parameters[kCIInputBackgroundImageKey] as? CIImage
            else { return parameters[kCIInputImageKey] as? CIImage }
            return compositeSourceOver(src: src, dst: bg)
        case "CIGaussianBlur":
            guard let img = parameters[kCIInputImageKey] as? CIImage else { return nil }
            let rawRadius = (parameters[kCIInputRadiusKey] as? Double) ?? 3.0
            let radius = _safeBoundedInt(rawRadius, min: 1, max: 12, fallback: 3)
            return applyBoxBlur(img, radius: radius)
        case "CIColorInvert":
            guard let img = parameters[kCIInputImageKey] as? CIImage else { return nil }
            return mapPixels(img, tag: name) { r, g, b, a in (255 - r, 255 - g, 255 - b, a) }
        case "CISepiaTone":
            guard let img = parameters[kCIInputImageKey] as? CIImage else { return nil }
            let rawIntensity = (parameters[kCIInputIntensityKey] as? Double) ?? 1.0
            let intensity = rawIntensity.isFinite ? max(0.0, min(1.0, rawIntensity)) : 1.0
            return mapPixels(img, tag: name) { r, g, b, a in
                let rf = Double(r), gf = Double(g), bf = Double(b)
                let sr = min(255.0, rf * 0.393 + gf * 0.769 + bf * 0.189)
                let sg = min(255.0, rf * 0.349 + gf * 0.686 + bf * 0.168)
                let sb = min(255.0, rf * 0.272 + gf * 0.534 + bf * 0.131)
                return (
                    _clampByte(rf * (1 - intensity) + sr * intensity),
                    _clampByte(gf * (1 - intensity) + sg * intensity),
                    _clampByte(bf * (1 - intensity) + sb * intensity),
                    a
                )
            }
        case "CIColorControls":
            guard let img = parameters[kCIInputImageKey] as? CIImage else { return nil }
            let rawBrightness = (parameters[kCIInputBrightnessKey] as? Double) ?? 0.0
            let rawContrast = (parameters[kCIInputContrastKey] as? Double) ?? 1.0
            let rawSaturation = (parameters[kCIInputSaturationKey] as? Double) ?? 1.0
            let brightness = rawBrightness.isFinite ? rawBrightness : 0.0
            let contrast = rawContrast.isFinite ? rawContrast : 1.0
            let saturation = rawSaturation.isFinite ? rawSaturation : 1.0
            return mapPixels(img, tag: name) { r, g, b, a in
                var rf = Double(r) / 255.0
                var gf = Double(g) / 255.0
                var bf = Double(b) / 255.0
                let luma = 0.2126 * rf + 0.7152 * gf + 0.0722 * bf
                rf = ((luma + (rf - luma) * saturation) - 0.5) * contrast + 0.5 + brightness
                gf = ((luma + (gf - luma) * saturation) - 0.5) * contrast + 0.5 + brightness
                bf = ((luma + (bf - luma) * saturation) - 0.5) * contrast + 0.5 + brightness
                return (
                    _clampByte(rf * 255.0),
                    _clampByte(gf * 255.0),
                    _clampByte(bf * 255.0),
                    a
                )
            }
        case "CIColorMatrix":
            guard let img = parameters[kCIInputImageKey] as? CIImage else { return nil }
            let rVec = (parameters["inputRVector"] as? CIVector) ?? CIVector(x: 1, y: 0, z: 0, w: 0)
            let gVec = (parameters["inputGVector"] as? CIVector) ?? CIVector(x: 0, y: 1, z: 0, w: 0)
            let bVec = (parameters["inputBVector"] as? CIVector) ?? CIVector(x: 0, y: 0, z: 1, w: 0)
            let aVec = (parameters["inputAVector"] as? CIVector) ?? CIVector(x: 0, y: 0, z: 0, w: 1)
            let bias = (parameters["inputBiasVector"] as? CIVector) ?? CIVector(x: 0, y: 0, z: 0, w: 0)
            return mapPixels(img, tag: name) { r, g, b, a in
                let rf = CGFloat(r) / 255.0, gf = CGFloat(g) / 255.0, bf = CGFloat(b) / 255.0, af = CGFloat(a) / 255.0
                let nr = rf * rVec.x + gf * rVec.y + bf * rVec.z + af * rVec.w + bias.x
                let ng = rf * gVec.x + gf * gVec.y + bf * gVec.z + af * gVec.w + bias.y
                let nb = rf * bVec.x + gf * bVec.y + bf * bVec.z + af * bVec.w + bias.z
                let na = rf * aVec.x + gf * aVec.y + bf * aVec.z + af * aVec.w + bias.w
                return (
                    _clampByte(Double(nr) * 255.0),
                    _clampByte(Double(ng) * 255.0),
                    _clampByte(Double(nb) * 255.0),
                    _clampByte(Double(na) * 255.0)
                )
            }
        default:
            return parameters[kCIInputImageKey] as? CIImage
        }
    }

    private func mapPixels(_ img: CIImage, tag: String, fn: (UInt8, UInt8, UInt8, UInt8) -> (UInt8, UInt8, UInt8, UInt8)) -> CIImage {
        var out = img.rgbaPixels
        for i in stride(from: 0, to: out.count, by: 4) where i + 3 < out.count {
            let (nr, ng, nb, na) = fn(out[i], out[i + 1], out[i + 2], out[i + 3])
            out[i] = nr; out[i + 1] = ng; out[i + 2] = nb; out[i + 3] = na
        }
        return CIImage(extent: img.extent, pixelWidth: img.pixelWidth, pixelHeight: img.pixelHeight, rgbaPixels: out, appliedFilters: img.appliedFilters + [tag])
    }

    private func applyBoxBlur(_ img: CIImage, radius: Int) -> CIImage {
        let w = img.pixelWidth
        let h = img.pixelHeight
        guard w > 0 && h > 0 && img.rgbaPixels.count >= w * h * 4 else { return img }
        var out = [UInt8](repeating: 0, count: w * h * 4)
        for y in 0..<h {
            for x in 0..<w {
                var sr = 0, sg = 0, sb = 0, sa = 0, count = 0
                for dy in -radius...radius {
                    let ny = max(0, min(h - 1, y + dy))
                    for dx in -radius...radius {
                        let nx = max(0, min(w - 1, x + dx))
                        let idx = (ny * w + nx) * 4
                        sr += Int(img.rgbaPixels[idx])
                        sg += Int(img.rgbaPixels[idx + 1])
                        sb += Int(img.rgbaPixels[idx + 2])
                        sa += Int(img.rgbaPixels[idx + 3])
                        count += 1
                    }
                }
                let dIdx = (y * w + x) * 4
                out[dIdx] = UInt8(sr / max(1, count))
                out[dIdx + 1] = UInt8(sg / max(1, count))
                out[dIdx + 2] = UInt8(sb / max(1, count))
                out[dIdx + 3] = UInt8(sa / max(1, count))
            }
        }
        return CIImage(extent: img.extent, pixelWidth: w, pixelHeight: h, rgbaPixels: out, appliedFilters: img.appliedFilters + ["CIGaussianBlur"])
    }

    private func compositeSourceOver(src: CIImage, dst: CIImage) -> CIImage {
        let w = max(src.pixelWidth, dst.pixelWidth)
        let h = max(src.pixelHeight, dst.pixelHeight)
        guard w > 0 && h > 0 else { return src }
        let srcValid = src.rgbaPixels.count >= src.pixelWidth * src.pixelHeight * 4
        let dstValid = dst.rgbaPixels.count >= dst.pixelWidth * dst.pixelHeight * 4
        var out = [UInt8](repeating: 0, count: w * h * 4)
        for y in 0..<h {
            for x in 0..<w {
                let dIdx = (y * w + x) * 4
                let inDst = dstValid && x < dst.pixelWidth && y < dst.pixelHeight
                let dr = inDst ? Double(dst.rgbaPixels[(y * dst.pixelWidth + x) * 4]) : 0
                let dg = inDst ? Double(dst.rgbaPixels[(y * dst.pixelWidth + x) * 4 + 1]) : 0
                let db = inDst ? Double(dst.rgbaPixels[(y * dst.pixelWidth + x) * 4 + 2]) : 0
                let da = inDst ? Double(dst.rgbaPixels[(y * dst.pixelWidth + x) * 4 + 3]) / 255.0 : 0
                if srcValid && x < src.pixelWidth && y < src.pixelHeight {
                    let sIdx = (y * src.pixelWidth + x) * 4
                    let sr = Double(src.rgbaPixels[sIdx])
                    let sg = Double(src.rgbaPixels[sIdx + 1])
                    let sb = Double(src.rgbaPixels[sIdx + 2])
                    let sa = Double(src.rgbaPixels[sIdx + 3]) / 255.0
                    let outA = sa + da * (1 - sa)
                    out[dIdx] = UInt8(min(255, (sr * sa + dr * da * (1 - sa)) / max(0.0001, outA)).rounded())
                    out[dIdx + 1] = UInt8(min(255, (sg * sa + dg * da * (1 - sa)) / max(0.0001, outA)).rounded())
                    out[dIdx + 2] = UInt8(min(255, (sb * sa + db * da * (1 - sa)) / max(0.0001, outA)).rounded())
                    out[dIdx + 3] = UInt8(min(255, (outA * 255.0).rounded()))
                } else {
                    out[dIdx] = UInt8(dr); out[dIdx + 1] = UInt8(dg); out[dIdx + 2] = UInt8(db); out[dIdx + 3] = UInt8((da * 255).rounded())
                }
            }
        }
        return CIImage(extent: CGRect(x: 0, y: 0, width: CGFloat(w), height: CGFloat(h)), pixelWidth: w, pixelHeight: h, rgbaPixels: out, appliedFilters: src.appliedFilters + ["CISourceOverCompositing"])
    }

    private func generateQRCode() -> CIImage {
        let messageBytes = Array((parameters[kCIInputMessageKey] as? Data) ?? Data("openpeach".utf8))
        let levelStr = (parameters[kCIInputCorrectionLevelKey] as? String)?.uppercased() ?? "M"
        let ecLevel = ISO18004QREncoder.ECLevel(rawValue: levelStr) ?? .M
        let encoded = ISO18004QREncoder.encode(bytes: messageBytes, level: ecLevel)
        let dim = encoded.dimension
        var pixels = [UInt8](repeating: 255, count: dim * dim * 4)
        for y in 0..<dim {
            for x in 0..<dim {
                if encoded.modules[y][x] {
                    let i = (y * dim + x) * 4
                    pixels[i] = 0
                    pixels[i + 1] = 0
                    pixels[i + 2] = 0
                    pixels[i + 3] = 255
                }
            }
        }
        return CIImage(
            extent: CGRect(x: 0, y: 0, width: CGFloat(dim), height: CGFloat(dim)),
            pixelWidth: dim,
            pixelHeight: dim,
            rgbaPixels: pixels,
            appliedFilters: ["CIQRCodeGenerator"]
        )
    }
}

private enum _OpenPeachPNGWriter {
    private static func crc32(_ bytes: [UInt8]) -> UInt32 {
        var crc: UInt32 = 0xFFFF_FFFF
        for b in bytes {
            crc ^= UInt32(b)
            for _ in 0..<8 {
                crc = (crc & 1) != 0 ? (0xEDB8_8320 ^ (crc >> 1)) : (crc >> 1)
            }
        }
        return crc ^ 0xFFFF_FFFF
    }

    private static func adler32(_ bytes: [UInt8]) -> UInt32 {
        var s1: UInt32 = 1
        var s2: UInt32 = 0
        for b in bytes {
            s1 = (s1 + UInt32(b)) % 65521
            s2 = (s2 + s1) % 65521
        }
        return (s2 << 16) | s1
    }

    private static func appendU32BE(_ v: UInt32, to out: inout [UInt8]) {
        out.append(UInt8((v >> 24) & 0xFF))
        out.append(UInt8((v >> 16) & 0xFF))
        out.append(UInt8((v >> 8) & 0xFF))
        out.append(UInt8(v & 0xFF))
    }

    private static func makeChunk(type: [UInt8], payload: [UInt8]) -> [UInt8] {
        var chunk: [UInt8] = []
        appendU32BE(UInt32(payload.count), to: &chunk)
        chunk.append(contentsOf: type)
        chunk.append(contentsOf: payload)
        var crcInput = type
        crcInput.append(contentsOf: payload)
        appendU32BE(crc32(crcInput), to: &chunk)
        return chunk
    }

    static func encodeRGBA(width: Int, height: Int, rgba: [UInt8]) -> [UInt8] {
        guard width > 0, height > 0, rgba.count >= width * height * 4 else { return [] }
        var raw = [UInt8]()
        raw.reserveCapacity(height * (1 + width * 4))
        for y in 0..<height {
            raw.append(0) // PNG filter type 0 (None)
            let start = y * width * 4
            raw.append(contentsOf: rgba[start..<(start + width * 4)])
        }

        // Uncompressed zlib stream (stored deflate blocks of <= 65535 bytes)
        var zlib: [UInt8] = [0x78, 0x01]
        var offset = 0
        while offset < raw.count {
            let chunkLen = min(65535, raw.count - offset)
            let isFinal: UInt8 = (offset + chunkLen >= raw.count) ? 1 : 0
            zlib.append(isFinal)
            let len = UInt16(chunkLen)
            let nlen = ~len
            zlib.append(UInt8(len & 0xFF))
            zlib.append(UInt8((len >> 8) & 0xFF))
            zlib.append(UInt8(nlen & 0xFF))
            zlib.append(UInt8((nlen >> 8) & 0xFF))
            zlib.append(contentsOf: raw[offset..<(offset + chunkLen)])
            offset += chunkLen
        }
        appendU32BE(adler32(raw), to: &zlib)

        var ihdr: [UInt8] = []
        appendU32BE(UInt32(width), to: &ihdr)
        appendU32BE(UInt32(height), to: &ihdr)
        ihdr.append(contentsOf: [8, 6, 0, 0, 0]) // 8-bit RGBA

        var png: [UInt8] = [137, 80, 78, 71, 13, 10, 26, 10]
        png.append(contentsOf: makeChunk(type: Array("IHDR".utf8), payload: ihdr))
        png.append(contentsOf: makeChunk(type: Array("IDAT".utf8), payload: zlib))
        png.append(contentsOf: makeChunk(type: Array("IEND".utf8), payload: []))
        return png
    }
}

public final class CIContext: @unchecked Sendable {
    private static let _idLock = NSLock()
    nonisolated(unsafe) private static var _nextImageId: UInt32 = 0x5100_0001

    public init(options: [String: Any]? = nil) {}

    public func createCGImage(_ image: CIImage, from fromRect: CGRect) -> CGImage? {
        let cropped = image.cropped(to: fromRect)
        guard cropped.pixelWidth > 0, cropped.pixelHeight > 0 else { return nil }
        let pngBytes = _OpenPeachPNGWriter.encodeRGBA(
            width: cropped.pixelWidth,
            height: cropped.pixelHeight,
            rgba: cropped.rgbaPixels
        )
        Self._idLock.lock()
        let imgId = Self._nextImageId
        Self._nextImageId &+= 1
        Self._idLock.unlock()
        return CGImage(
            openPeachImageId: imgId,
            width: cropped.pixelWidth,
            height: cropped.pixelHeight,
            _encoded: pngBytes.isEmpty ? nil : pngBytes
        )
    }

    public func render(
        _ image: CIImage,
        toBitmap data: UnsafeMutableRawPointer,
        rowBytes: Int,
        bounds: CGRect
    ) {
        guard rowBytes > 0 else { return }
        let cropped = image.cropped(to: bounds)
        guard cropped.pixelWidth > 0, cropped.pixelHeight > 0,
              cropped.rgbaPixels.count >= cropped.pixelWidth * cropped.pixelHeight * 4 else { return }
        let dst = data.assumingMemoryBound(to: UInt8.self)
        let bytesPerRow = min(rowBytes, cropped.pixelWidth * 4)
        for y in 0..<cropped.pixelHeight {
            let srcStart = y * cropped.pixelWidth * 4
            let dstStart = y * rowBytes
            for x in 0..<bytesPerRow {
                dst[dstStart + x] = cropped.rgbaPixels[srcStart + x]
            }
        }
    }

    public func renderRGBA(_ image: CIImage, from rect: CGRect? = nil) -> [UInt8] {
        let target = rect.map { image.cropped(to: $0) } ?? image
        return target.rgbaPixels
    }
}
