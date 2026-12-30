import CoreGraphics
@_exported import CoreMedia
import OpenPeachFoundation

// No video decoder can be reached from here (the engine decodes still images only), so making a
// session answers what VideoToolbox answers when a device has none for the format. Values: VTErrors.h.

public let kVTParameterErr: OSStatus = -12902
public let kVTInvalidSessionErr: OSStatus = -12903
public let kVTPixelTransferNotSupportedErr: OSStatus = -12905
public let kVTCouldNotFindVideoDecoderErr: OSStatus = -12906

public struct VTDecodeFrameFlags: OptionSet, Sendable {
    public let rawValue: UInt32
    public init(rawValue: UInt32) { self.rawValue = rawValue }
    public static let _EnableAsynchronousDecompression = VTDecodeFrameFlags(rawValue: 1 << 0)
    public static let _DoNotOutputFrame = VTDecodeFrameFlags(rawValue: 1 << 1)
    public static let _1xRealTimePlayback = VTDecodeFrameFlags(rawValue: 1 << 2)
    public static let _EnableTemporalProcessing = VTDecodeFrameFlags(rawValue: 1 << 3)
}

public struct VTDecodeInfoFlags: OptionSet, Sendable {
    public let rawValue: UInt32
    public init(rawValue: UInt32) { self.rawValue = rawValue }
    public static let asynchronous = VTDecodeInfoFlags(rawValue: 1 << 0)
    public static let frameDropped = VTDecodeInfoFlags(rawValue: 1 << 1)
    public static let imageBufferModifiable = VTDecodeInfoFlags(rawValue: 1 << 2)
}

/// Never handed out; see the note at the top.
public final class VTDecompressionSession: @unchecked Sendable {
    private init() {}
}

public typealias VTDecompressionOutputCallback = @convention(c) (
    UnsafeMutableRawPointer?, UnsafeMutableRawPointer?, OSStatus, UInt32
) -> Void

public struct VTDecompressionOutputCallbackRecord {
    public var decompressionOutputCallback: VTDecompressionOutputCallback?
    public var decompressionOutputRefCon: UnsafeMutableRawPointer?
    public init(
        decompressionOutputCallback: VTDecompressionOutputCallback?, decompressionOutputRefCon: UnsafeMutableRawPointer?
    ) {
        self.decompressionOutputCallback = decompressionOutputCallback
        self.decompressionOutputRefCon = decompressionOutputRefCon
    }
}

public typealias VTDecompressionOutputHandler = @Sendable (
    OSStatus, VTDecodeInfoFlags, CVImageBuffer?, CMTime, CMTime
) -> Void

public func VTDecompressionSessionCreate(
    allocator: AnyObject?, formatDescription videoFormatDescription: CMVideoFormatDescription,
    decoderSpecification videoDecoderSpecification: CFDictionary?,
    imageBufferAttributes destinationImageBufferAttributes: CFDictionary?,
    outputCallback: UnsafePointer<VTDecompressionOutputCallbackRecord>?,
    decompressionSessionOut: UnsafeMutablePointer<VTDecompressionSession?>
) -> OSStatus {
    decompressionSessionOut.pointee = nil
    return kVTCouldNotFindVideoDecoderErr
}

@discardableResult
public func VTDecompressionSessionDecodeFrame(
    _ session: VTDecompressionSession, sampleBuffer: CMSampleBuffer, flags decodeFlags: VTDecodeFrameFlags,
    infoFlagsOut: UnsafeMutablePointer<VTDecodeInfoFlags>?, outputHandler: @escaping VTDecompressionOutputHandler
) -> OSStatus {
    kVTInvalidSessionErr
}

public func VTDecompressionSessionInvalidate(_ session: VTDecompressionSession) {}

/// Pixels made in the app cannot be handed to the engine, which only takes image files.
@discardableResult
public func VTCreateCGImageFromCVPixelBuffer(
    _ pixelBuffer: CVPixelBuffer, options: CFDictionary?, imageOut: UnsafeMutablePointer<CGImage?>
) -> OSStatus {
    imageOut.pointee = nil
    return kVTPixelTransferNotSupportedErr
}
