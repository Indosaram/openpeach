import CoreGraphics
import Foundation
import OpenPeachFoundation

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
        let w = max(1, Int(extent.size.width.rounded()))
        let h = max(1, Int(extent.size.height.rounded()))
        let r = UInt8(max(0, min(255, Int((color.red * 255).rounded()))))
        let g = UInt8(max(0, min(255, Int((color.green * 255).rounded()))))
        let b = UInt8(max(0, min(255, Int((color.blue * 255).rounded()))))
        let a = UInt8(max(0, min(255, Int((color.alpha * 255).rounded()))))
        var pixels = [UInt8](repeating: 0, count: w * h * 4)
        for i in stride(from: 0, to: pixels.count, by: 4) {
            pixels[i] = r
            pixels[i + 1] = g
            pixels[i + 2] = b
            pixels[i + 3] = a
        }
        self.init(extent: CGRect(x: extent.origin.x, y: extent.origin.y, width: CGFloat(w), height: CGFloat(h)), pixelWidth: w, pixelHeight: h, rgbaPixels: pixels)
    }

    public func cropped(to rect: CGRect) -> CIImage {
        let minX = max(0, Int(rect.origin.x.rounded()))
        let minY = max(0, Int(rect.origin.y.rounded()))
        let maxX = min(pixelWidth, Int((rect.origin.x + rect.size.width).rounded()))
        let maxY = min(pixelHeight, Int((rect.origin.y + rect.size.height).rounded()))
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
        let newW = max(1, Int((CGFloat(pixelWidth) * abs(transform.a)).rounded()))
        let newH = max(1, Int((CGFloat(pixelHeight) * abs(transform.d)).rounded()))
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
        return CIImage(
            extent: CGRect(x: extent.origin.x + transform.tx, y: extent.origin.y + transform.ty, width: CGFloat(newW), height: CGFloat(newH)),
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
            let radius = Int(max(1, min(12, ((parameters[kCIInputRadiusKey] as? Double) ?? 3.0).rounded())))
            return applyBoxBlur(img, radius: radius)
        case "CIColorInvert":
            guard let img = parameters[kCIInputImageKey] as? CIImage else { return nil }
            return mapPixels(img, tag: name) { r, g, b, a in (255 - r, 255 - g, 255 - b, a) }
        case "CISepiaTone":
            guard let img = parameters[kCIInputImageKey] as? CIImage else { return nil }
            let intensity = max(0.0, min(1.0, (parameters[kCIInputIntensityKey] as? Double) ?? 1.0))
            return mapPixels(img, tag: name) { r, g, b, a in
                let rf = Double(r), gf = Double(g), bf = Double(b)
                let sr = min(255.0, rf * 0.393 + gf * 0.769 + bf * 0.189)
                let sg = min(255.0, rf * 0.349 + gf * 0.686 + bf * 0.168)
                let sb = min(255.0, rf * 0.272 + gf * 0.534 + bf * 0.131)
                return (
                    UInt8((rf * (1 - intensity) + sr * intensity).rounded()),
                    UInt8((gf * (1 - intensity) + sg * intensity).rounded()),
                    UInt8((bf * (1 - intensity) + sb * intensity).rounded()),
                    a
                )
            }
        case "CIColorControls":
            guard let img = parameters[kCIInputImageKey] as? CIImage else { return nil }
            let brightness = (parameters[kCIInputBrightnessKey] as? Double) ?? 0.0
            let contrast = (parameters[kCIInputContrastKey] as? Double) ?? 1.0
            let saturation = (parameters[kCIInputSaturationKey] as? Double) ?? 1.0
            return mapPixels(img, tag: name) { r, g, b, a in
                var rf = Double(r) / 255.0
                var gf = Double(g) / 255.0
                var bf = Double(b) / 255.0
                let luma = 0.2126 * rf + 0.7152 * gf + 0.0722 * bf
                rf = ((luma + (rf - luma) * saturation) - 0.5) * contrast + 0.5 + brightness
                gf = ((luma + (gf - luma) * saturation) - 0.5) * contrast + 0.5 + brightness
                bf = ((luma + (bf - luma) * saturation) - 0.5) * contrast + 0.5 + brightness
                return (
                    UInt8(max(0, min(255, Int((rf * 255).rounded())))),
                    UInt8(max(0, min(255, Int((gf * 255).rounded())))),
                    UInt8(max(0, min(255, Int((bf * 255).rounded())))),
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
                    UInt8(max(0, min(255, Int((nr * 255).rounded())))),
                    UInt8(max(0, min(255, Int((ng * 255).rounded())))),
                    UInt8(max(0, min(255, Int((nb * 255).rounded())))),
                    UInt8(max(0, min(255, Int((na * 255).rounded()))))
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
        let dim = 21
        var pixels = [UInt8](repeating: 255, count: dim * dim * 4)
        func setBlack(_ x: Int, _ y: Int) {
            guard x >= 0, y >= 0, x < dim, y < dim else { return }
            let i = (y * dim + x) * 4
            pixels[i] = 0; pixels[i + 1] = 0; pixels[i + 2] = 0; pixels[i + 3] = 255
        }
        func drawFinder(_ ox: Int, _ oy: Int) {
            for y in 0..<7 {
                for x in 0..<7 {
                    let border = x == 0 || x == 6 || y == 0 || y == 6
                    let center = x >= 2 && x <= 4 && y >= 2 && y <= 4
                    if border || center { setBlack(ox + x, oy + y) }
                }
            }
        }
        drawFinder(0, 0); drawFinder(dim - 7, 0); drawFinder(0, dim - 7)
        var hash: UInt64 = 14695981039346656037
        for b in messageBytes { hash = (hash ^ UInt64(b)) &* 1099511628211 }
        for y in 0..<dim {
            for x in 0..<dim {
                let inFinder = (x < 8 && y < 8) || (x >= dim - 8 && y < 8) || (x < 8 && y >= dim - 8)
                if inFinder { continue }
                let payloadByte = messageBytes.isEmpty ? 0 : Int(messageBytes[(x + y) % messageBytes.count])
                let mix = hash ^ UInt64((y * 31 + x * 17) &+ payloadByte)
                if ((mix >> ((x + y) % 48)) & 1) == 1 { setBlack(x, y) }
            }
        }
        return CIImage(extent: CGRect(x: 0, y: 0, width: CGFloat(dim), height: CGFloat(dim)), pixelWidth: dim, pixelHeight: dim, rgbaPixels: pixels, appliedFilters: ["CIQRCodeGenerator"])
    }
}

public final class CIContext: @unchecked Sendable {
    public init(options: [String: Any]? = nil) {}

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
