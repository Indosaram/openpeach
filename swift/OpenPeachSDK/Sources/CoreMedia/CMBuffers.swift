@_exported import CoreVideo
import OpenPeachFoundation

// Data containers around encoded media. They only describe and carry bytes; no codec is involved.

public typealias CMItemCount = Int
public typealias CMMediaType = OSType

public let kCMMediaType_Video: CMMediaType = 0x7669_6465  // 'vide'
public let kCMMediaType_Audio: CMMediaType = 0x736F_756E  // 'soun'
public let kCMVideoCodecType_H264: OSType = 0x6176_6331  // 'avc1'

/// CMFormatDescription.h, CMBlockBuffer.h, CMSampleBuffer.h
public let kCMSampleBufferError_ArrayTooSmall: OSStatus = -12737
public let kCMSampleBufferError_RequiredParameterMissing: OSStatus = -12731
public let kCMSampleBufferError_SampleIndexOutOfRange: OSStatus = -12734
public let kCMSampleBufferError_InvalidMediaFormat: OSStatus = -12743
public let kCMFormatDescriptionError_InvalidParameter: OSStatus = -12710
public let kCMBlockBufferBadLengthParameterErr: OSStatus = -12704
public let kCMBlockBufferBadOffsetParameterErr: OSStatus = -12703

private func failure(_ status: OSStatus) -> NSError { NSError(domain: "NSOSStatusErrorDomain", code: Int(status)) }

public struct CMVideoDimensions: Hashable, Sendable {
    public var width: Int32
    public var height: Int32
    public init(width: Int32, height: Int32) { (self.width, self.height) = (width, height) }
}

public final class CMFormatDescription: @unchecked Sendable {
    public let mediaType: CMMediaType
    public let mediaSubType: OSType
    public let dimensions: CMVideoDimensions
    /// The H.264 sequence and picture parameter sets, without start codes.
    public let parameterSets: [Data]
    public let nalUnitHeaderLength: Int
    /// How the samples of an audio description are laid out.
    let audio: UnsafeMutablePointer<AudioStreamBasicDescription>?

    public init(audioStreamBasicDescription: AudioStreamBasicDescription) throws {
        mediaType = kCMMediaType_Audio
        mediaSubType = audioStreamBasicDescription.mFormatID
        dimensions = CMVideoDimensions(width: 0, height: 0)
        (parameterSets, nalUnitHeaderLength) = ([], 0)
        audio = .allocate(capacity: 1)
        audio!.initialize(to: audioStreamBasicDescription)
    }

    deinit { audio?.deallocate() }

    public init(h264ParameterSets parameterSets: [Data], nalUnitHeaderLength: Int = 4) throws {
        guard [1, 2, 4].contains(nalUnitHeaderLength),
            parameterSets.contains(where: { $0.first.map { $0 & 0x1F } == 8 }),
            let sequence = parameterSets.first(where: { $0.first.map { $0 & 0x1F } == 7 }),
            let dimensions = H264Sequence.dimensions(of: [UInt8](sequence))
        else { throw failure(kCMFormatDescriptionError_InvalidParameter) }
        mediaType = kCMMediaType_Video
        mediaSubType = kCMVideoCodecType_H264
        self.dimensions = dimensions
        self.parameterSets = parameterSets
        self.nalUnitHeaderLength = nalUnitHeaderLength
        audio = nil
    }
}

public typealias CMVideoFormatDescription = CMFormatDescription

public func CMVideoFormatDescriptionGetDimensions(_ videoDesc: CMVideoFormatDescription) -> CMVideoDimensions {
    videoDesc.dimensions
}

/// Reads the picture size out of a sequence parameter set (ITU-T H.264, 7.3.2.1.1 and 7.4.2.1.1).
private struct H264Sequence {
    private var bytes: [UInt8]
    private var bit = 0

    static func dimensions(of unit: [UInt8]) -> CMVideoDimensions? {
        var payload: [UInt8] = []
        // 7.3.1: 00 00 03 is 00 00 with an emulation prevention byte.
        for byte in unit.dropFirst() {
            if byte == 3, payload.suffix(2) == [0, 0] { continue }
            payload.append(byte)
        }
        var reader = H264Sequence(bytes: payload)
        return reader.read()
    }

    private mutating func flag() -> Int? {
        guard bit < bytes.count * 8 else { return nil }
        defer { bit += 1 }
        return Int(bytes[bit / 8] >> UInt8(7 - bit % 8) & 1)
    }

    private mutating func bits(_ count: Int) -> Int? {
        var value = 0
        for _ in 0..<count {
            guard let next = flag() else { return nil }
            value = value << 1 | next
        }
        return value
    }

    /// ue(v), 9.1
    private mutating func golomb() -> Int? {
        var zeros = 0
        while true {
            guard let next = flag(), zeros < 32 else { return nil }
            if next == 1 { break }
            zeros += 1
        }
        return bits(zeros).map { (1 << zeros) - 1 + $0 }
    }

    private mutating func signed() -> Int? { golomb().map { $0 % 2 == 0 ? -($0 / 2) : ($0 + 1) / 2 } }

    private mutating func read() -> CMVideoDimensions? {
        guard let profile = bits(8), bits(16) != nil, golomb() != nil else { return nil }
        var chroma = 1
        var isSeparate = 0
        if [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].contains(profile) {
            guard let format = golomb() else { return nil }
            chroma = format
            if format == 3 { isSeparate = flag() ?? 0 }
            guard golomb() != nil, golomb() != nil, flag() != nil, let hasLists = flag() else { return nil }
            if hasLists == 1 {
                for list in 0..<(format == 3 ? 12 : 8) where flag() == 1 {
                    var (last, next) = (8, 8)
                    for _ in 0..<(list < 6 ? 16 : 64) {
                        if next != 0 {
                            guard let delta = signed() else { return nil }
                            next = (last + delta + 256) % 256
                        }
                        last = next == 0 ? last : next
                    }
                }
            }
        }
        guard golomb() != nil, let order = golomb() else { return nil }
        if order == 0 {
            guard golomb() != nil else { return nil }
        } else if order == 1 {
            guard flag() != nil, signed() != nil, signed() != nil, let count = golomb(), count < 256 else { return nil }
            for _ in 0..<count where signed() == nil { return nil }
        }
        guard golomb() != nil, flag() != nil, let wide = golomb(), let high = golomb(), let framesOnly = flag(),
            wide < 1 << 16, high < 1 << 16
        else { return nil }
        if framesOnly == 0 { _ = flag() }
        guard flag() != nil, let isCropped = flag() else { return nil }
        var (width, height) = ((wide + 1) * 16, (high + 1) * 16 * (2 - framesOnly))
        if isCropped == 1 {
            guard let left = golomb(), let right = golomb(), let top = golomb(), let bottom = golomb() else { return nil }
            let kind = isSeparate == 1 ? 0 : chroma
            let (unitX, unitY) = (kind == 1 || kind == 2 ? 2 : 1, (kind == 1 ? 2 : 1) * (2 - framesOnly))
            width -= (left + right) * unitX
            height -= (top + bottom) * unitY
        }
        guard width > 0, height > 0 else { return nil }
        return CMVideoDimensions(width: Int32(width), height: Int32(height))
    }
}

public final class CMBlockBuffer: @unchecked Sendable {
    public struct Flags: OptionSet, Sendable {
        public let rawValue: UInt32
        public init(rawValue: UInt32) { self.rawValue = rawValue }
        public static let assureMemoryNow = Flags(rawValue: 1 << 0)
        public static let alwaysCopyData = Flags(rawValue: 1 << 1)
        public static let dontOptimizeDepth = Flags(rawValue: 1 << 2)
        public static let permitEmptyReference = Flags(rawValue: 1 << 3)
    }

    private var bytes: [UInt8]

    public init(length: Int, flags: Flags = []) throws {
        guard length > 0 else { throw failure(kCMBlockBufferBadLengthParameterErr) }
        bytes = Array(repeating: 0, count: length)
    }

    public var dataLength: Int { bytes.count }

    public func replaceDataBytes(with sourceBytes: UnsafeRawBufferPointer) throws {
        guard sourceBytes.count <= bytes.count else { throw failure(kCMBlockBufferBadLengthParameterErr) }
        bytes.replaceSubrange(0..<sourceBytes.count, with: sourceBytes)
    }

    public func dataBytes() throws -> Data { Data(bytes) }
}

public struct CMSampleTimingInfo: Hashable, Sendable {
    public var duration: CMTime
    public var presentationTimeStamp: CMTime
    public var decodeTimeStamp: CMTime

    public init(duration: CMTime = .invalid, presentationTimeStamp: CMTime = .invalid, decodeTimeStamp: CMTime = .invalid) {
        self.duration = duration
        self.presentationTimeStamp = presentationTimeStamp
        self.decodeTimeStamp = decodeTimeStamp
    }
}

public final class CMSampleBuffer: @unchecked Sendable {
    public let dataBuffer: CMBlockBuffer?
    public let formatDescription: CMFormatDescription?
    public let numSamples: CMItemCount
    private let timings: [CMSampleTimingInfo]
    private let sizes: [Int]

    public init(
        dataBuffer: CMBlockBuffer?, formatDescription: CMFormatDescription?, numSamples: CMItemCount,
        sampleTimings: [CMSampleTimingInfo], sampleSizes: [Int]
    ) throws {
        // One entry stands for every sample; otherwise there is one entry per sample.
        guard numSamples >= 0, [0, 1, numSamples].contains(sampleTimings.count),
            [0, 1, numSamples].contains(sampleSizes.count)
        else { throw failure(kCMSampleBufferError_ArrayTooSmall) }
        self.dataBuffer = dataBuffer
        self.formatDescription = formatDescription
        self.numSamples = numSamples
        timings = sampleTimings
        sizes = sampleSizes
    }

    public var presentationTimeStamp: CMTime { timings.first?.presentationTimeStamp ?? .invalid }
    public var totalSampleSize: Int { sizes.count == 1 ? sizes[0] * numSamples : sizes.reduce(0, +) }
}
