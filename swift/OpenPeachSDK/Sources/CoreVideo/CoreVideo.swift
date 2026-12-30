import CoreGraphics
import OpenPeachFoundation

// Pixel buffers in plain memory. Constants are those of CoreVideo's headers. There is no IOSurface
// (memory shared with a GPU process) behind one, which CoreVideo reports as a nil surface.

public typealias CVReturn = Int32
public typealias CVOptionFlags = UInt64

public let kCVReturnSuccess: CVReturn = 0
public let kCVReturnInvalidArgument: CVReturn = -6661
public let kCVReturnInvalidPixelFormat: CVReturn = -6680
public let kCVReturnInvalidSize: CVReturn = -6681

public let kCVPixelFormatType_32BGRA: OSType = 0x4247_5241  // 'BGRA'
public let kCVPixelFormatType_32ARGB: OSType = 0x0000_0020
public let kCVPixelFormatType_32RGBA: OSType = 0x5247_4241  // 'RGBA'
public let kCVPixelFormatType_OneComponent8: OSType = 0x4C30_3038  // 'L008'
public let kCVPixelFormatType_OneComponent16Half: OSType = 0x4C30_3068  // 'L00h'
public let kCVPixelFormatType_OneComponent32Float: OSType = 0x4C30_3066  // 'L00f'

public var kCVPixelBufferPixelFormatTypeKey: CFString { "PixelFormatType" as CFString }
public var kCVPixelBufferIOSurfacePropertiesKey: CFString { "IOSurfaceProperties" as CFString }
public var kCVPixelBufferWidthKey: CFString { "Width" as CFString }
public var kCVPixelBufferHeightKey: CFString { "Height" as CFString }
public var kCVPixelBufferBytesPerRowAlignmentKey: CFString { "BytesPerRowAlignment" as CFString }
public var kCVPixelBufferCGImageCompatibilityKey: CFString { "CGImageCompatibility" as CFString }
public var kCVPixelBufferCGBitmapContextCompatibilityKey: CFString { "CGBitmapContextCompatibility" as CFString }
public var kCVPixelBufferMetalCompatibilityKey: CFString { "MetalCompatibility" as CFString }

public struct CVPixelBufferLockFlags: OptionSet, Sendable {
    public let rawValue: CVOptionFlags
    public init(rawValue: CVOptionFlags) { self.rawValue = rawValue }
    public static let readOnly = CVPixelBufferLockFlags(rawValue: 1)
}

public final class CVBuffer: @unchecked Sendable {
    fileprivate let width: Int
    fileprivate let height: Int
    fileprivate let format: OSType
    fileprivate let bytesPerRow: Int
    fileprivate let bytes: UnsafeMutableRawPointer

    fileprivate init(width: Int, height: Int, format: OSType, bytesPerPixel: Int) {
        (self.width, self.height, self.format) = (width, height, format)
        bytesPerRow = width * bytesPerPixel
        bytes = .allocate(byteCount: bytesPerRow * height, alignment: 64)
        bytes.initializeMemory(as: UInt8.self, repeating: 0, count: bytesPerRow * height)
    }

    deinit { bytes.deallocate() }
}

public typealias CVImageBuffer = CVBuffer
public typealias CVPixelBuffer = CVImageBuffer

/// Never made here; see the note at the top.
public final class IOSurfaceRef: @unchecked Sendable {
    private init() {}
}

@discardableResult
public func CVPixelBufferCreate(
    _ allocator: AnyObject?, _ width: Int, _ height: Int, _ pixelFormatType: OSType,
    _ pixelBufferAttributes: CFDictionary?, _ pixelBufferOut: UnsafeMutablePointer<CVPixelBuffer?>
) -> CVReturn {
    let bytesPerPixel: Int
    switch pixelFormatType {
    case kCVPixelFormatType_32BGRA, kCVPixelFormatType_32ARGB, kCVPixelFormatType_32RGBA,
        kCVPixelFormatType_OneComponent32Float:
        bytesPerPixel = 4
    case kCVPixelFormatType_OneComponent16Half: bytesPerPixel = 2
    case kCVPixelFormatType_OneComponent8: bytesPerPixel = 1
    default: return kCVReturnInvalidPixelFormat
    }
    guard width > 0, height > 0 else { return kCVReturnInvalidSize }
    pixelBufferOut.pointee = CVBuffer(width: width, height: height, format: pixelFormatType, bytesPerPixel: bytesPerPixel)
    return kCVReturnSuccess
}

/// With one thread nothing else can write the buffer, so locking always succeeds.
@discardableResult
public func CVPixelBufferLockBaseAddress(_ pixelBuffer: CVPixelBuffer, _ lockFlags: CVPixelBufferLockFlags) -> CVReturn {
    kCVReturnSuccess
}

@discardableResult
public func CVPixelBufferUnlockBaseAddress(_ pixelBuffer: CVPixelBuffer, _ unlockFlags: CVPixelBufferLockFlags) -> CVReturn {
    kCVReturnSuccess
}

public func CVPixelBufferGetWidth(_ pixelBuffer: CVPixelBuffer) -> Int { pixelBuffer.width }
public func CVPixelBufferGetHeight(_ pixelBuffer: CVPixelBuffer) -> Int { pixelBuffer.height }
public func CVPixelBufferGetBytesPerRow(_ pixelBuffer: CVPixelBuffer) -> Int { pixelBuffer.bytesPerRow }
public func CVPixelBufferGetPixelFormatType(_ pixelBuffer: CVPixelBuffer) -> OSType { pixelBuffer.format }
public func CVPixelBufferGetDataSize(_ pixelBuffer: CVPixelBuffer) -> Int { pixelBuffer.bytesPerRow * pixelBuffer.height }
public func CVPixelBufferGetBaseAddress(_ pixelBuffer: CVPixelBuffer) -> UnsafeMutableRawPointer? { pixelBuffer.bytes }
public func CVPixelBufferGetIOSurface(_ pixelBuffer: CVPixelBuffer?) -> Unmanaged<IOSurfaceRef>? { nil }
