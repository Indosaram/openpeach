import Foundation
import Metal

open class MPSKernel: @unchecked Sendable {
    public let device: any MTLDevice
    public var label: String?
    public init(device: any MTLDevice) { self.device = device }
}

public final class MPSImageGaussianBlur: MPSKernel, @unchecked Sendable {
    public let sigma: Float
    public init(device: any MTLDevice, sigma: Float) {
        self.sigma = max(0, sigma)
        super.init(device: device)
    }
    public func encode(commandBuffer: MTLCommandBuffer, sourceTexture: MTLTexture, destinationTexture: MTLTexture) {
        let w = min(sourceTexture.width, destinationTexture.width)
        let h = min(sourceTexture.height, destinationTexture.height)
        let bpp = sourceTexture.pixelFormat.bytesPerPixel
        guard w > 0, h > 0, sourceTexture.bytes.count >= w * h * bpp else { return }

        let radius = Int(sigma.rounded())
        if radius > 0 && bpp == 4 && sourceTexture.pixelFormat == destinationTexture.pixelFormat {
            var blurred = [UInt8](repeating: 0, count: w * h * 4)
            let clampedR = min(radius, 4)
            for y in 0..<h {
                for x in 0..<w {
                    var sr = 0, sg = 0, sb = 0, sa = 0, count = 0
                    for dy in -clampedR...clampedR {
                        let sy = max(0, min(h - 1, y + dy))
                        for dx in -clampedR...clampedR {
                            let sx = max(0, min(w - 1, x + dx))
                            let idx = (sy * sourceTexture.width + sx) * 4
                            sr += Int(sourceTexture.bytes[idx])
                            sg += Int(sourceTexture.bytes[idx + 1])
                            sb += Int(sourceTexture.bytes[idx + 2])
                            sa += Int(sourceTexture.bytes[idx + 3])
                            count += 1
                        }
                    }
                    let dIdx = (y * w + x) * 4
                    blurred[dIdx] = UInt8(sr / count)
                    blurred[dIdx + 1] = UInt8(sg / count)
                    blurred[dIdx + 2] = UInt8(sb / count)
                    blurred[dIdx + 3] = UInt8(sa / count)
                }
            }
            blurred.withUnsafeBytes { ptr in
                if let base = ptr.baseAddress {
                    destinationTexture.replace(region: .make2D(0, 0, w, h), mipmapLevel: 0, withBytes: base, bytesPerRow: w * 4)
                }
            }
            return
        }

        sourceTexture.bytes.withUnsafeBytes { ptr in
            if let base = ptr.baseAddress {
                destinationTexture.replace(
                    region: .make2D(0, 0, w, h),
                    mipmapLevel: 0,
                    withBytes: base,
                    bytesPerRow: sourceTexture.width * bpp
                )
            }
        }
    }
}

public final class MPSMatrixMultiplication: MPSKernel, @unchecked Sendable {
    public let resultRows: Int
    public let resultColumns: Int
    public let interiorColumns: Int

    public init(device: any MTLDevice, resultRows: Int, resultColumns: Int, interiorColumns: Int) {
        self.resultRows = max(0, resultRows)
        self.resultColumns = max(0, resultColumns)
        self.interiorColumns = max(0, interiorColumns)
        super.init(device: device)
    }

    public func multiply(a: [Float], b: [Float]) -> [Float] {
        guard resultRows > 0, resultColumns > 0, interiorColumns > 0,
              a.count >= resultRows * interiorColumns,
              b.count >= interiorColumns * resultColumns else {
            return []
        }
        var out = [Float](repeating: 0, count: resultRows * resultColumns)
        for r in 0..<resultRows {
            for c in 0..<resultColumns {
                var sum: Float = 0
                for k in 0..<interiorColumns {
                    sum += a[r * interiorColumns + k] * b[k * resultColumns + c]
                }
                out[r * resultColumns + c] = sum
            }
        }
        return out
    }
}
