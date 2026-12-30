import CoreMedia
@_exported import struct CoreMedia.AudioBuffer
@_exported import struct CoreMedia.AudioBufferList
@_exported import struct CoreMedia.AudioStreamBasicDescription
@_exported import struct CoreMedia.UnsafeMutableAudioBufferListPointer
import OpenPeachFoundation

// PCM formats, buffers, files and conversion. All of this is plain arithmetic, so it works the same
// with or without audio hardware. Enum raw values are those of AVFAudio's headers.

public typealias AVAudioFrameCount = UInt32
public typealias AVAudioFramePosition = Int64
public typealias AVAudioChannelCount = UInt32
public typealias AVAudioPacketCount = UInt32

public enum AVAudioCommonFormat: UInt, Sendable {
    case otherFormat = 0
    case pcmFormatFloat32 = 1
    case pcmFormatFloat64 = 2
    case pcmFormatInt16 = 3
    case pcmFormatInt32 = 4

    var bytesPerSample: Int {
        switch self {
        case .otherFormat: 0
        case .pcmFormatInt16: 2
        case .pcmFormatFloat32, .pcmFormatInt32: 4
        case .pcmFormatFloat64: 8
        }
    }
}

public final class AVAudioFormat: NSObject, @unchecked Sendable {
    public let commonFormat: AVAudioCommonFormat
    public let sampleRate: Double
    public let channelCount: AVAudioChannelCount
    public let isInterleaved: Bool
    private let layout: UnsafeMutablePointer<AudioStreamBasicDescription>

    public init?(
        commonFormat format: AVAudioCommonFormat, sampleRate: Double, channels: AVAudioChannelCount, interleaved: Bool
    ) {
        guard format != .otherFormat, channels > 0 else { return nil }
        self.commonFormat = format
        self.sampleRate = sampleRate
        self.channelCount = channels
        self.isInterleaved = interleaved
        layout = Self.describe(format, sampleRate, channels, interleaved)
        super.init()
    }

    deinit { layout.deallocate() }

    /// Packed linear PCM in the byte order of the machine, in one of the common formats; nil for anything else.
    public convenience init?(streamDescription asbd: UnsafePointer<AudioStreamBasicDescription>) {
        let format = asbd.pointee
        let isFloat = format.mFormatFlags & kAudioFormatFlagIsFloat != 0
        let isPlain = format.mFormatID == kAudioFormatLinearPCM && format.mFormatFlags & kAudioFormatFlagIsBigEndian == 0
            && format.mFormatFlags & kAudioFormatFlagIsPacked != 0
        let common: AVAudioCommonFormat
        switch (isPlain, isFloat, format.mFormatFlags & kAudioFormatFlagIsSignedInteger != 0, format.mBitsPerChannel) {
        case (true, true, _, 32): common = .pcmFormatFloat32
        case (true, true, _, 64): common = .pcmFormatFloat64
        case (true, false, true, 16): common = .pcmFormatInt16
        case (true, false, true, 32): common = .pcmFormatInt32
        default: return nil
        }
        self.init(
            commonFormat: common, sampleRate: format.mSampleRate, channels: format.mChannelsPerFrame,
            interleaved: format.mFormatFlags & kAudioFormatFlagIsNonInterleaved == 0)
    }

    /// Valid as long as the format is.
    public var streamDescription: UnsafePointer<AudioStreamBasicDescription> { UnsafePointer(layout) }

    private static func describe(
        _ format: AVAudioCommonFormat, _ rate: Double, _ channels: AVAudioChannelCount, _ interleaved: Bool
    ) -> UnsafeMutablePointer<AudioStreamBasicDescription> {
        let size = UInt32(format.bytesPerSample)
        let isFloat = format == .pcmFormatFloat32 || format == .pcmFormatFloat64
        let frame = interleaved ? size * channels : size
        let pointer = UnsafeMutablePointer<AudioStreamBasicDescription>.allocate(capacity: 1)
        pointer.initialize(
            to: AudioStreamBasicDescription(
                mSampleRate: rate, mFormatID: kAudioFormatLinearPCM,
                mFormatFlags: (isFloat ? kAudioFormatFlagIsFloat : kAudioFormatFlagIsSignedInteger) | kAudioFormatFlagIsPacked
                    | (interleaved ? 0 : kAudioFormatFlagIsNonInterleaved),
                mBytesPerPacket: frame, mFramesPerPacket: 1, mBytesPerFrame: frame, mChannelsPerFrame: channels,
                mBitsPerChannel: size * 8))
        return pointer
    }

    /// The deinterleaved Float32 format AVFAudio calls standard.
    public convenience init?(standardFormatWithSampleRate sampleRate: Double, channels: AVAudioChannelCount) {
        self.init(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: channels, interleaved: false)
    }

    /// What a node reports when there is no hardware behind it: 0 Hz and no channels.
    override init() {
        commonFormat = .pcmFormatFloat32
        sampleRate = 0
        channelCount = 0
        isInterleaved = false
        layout = Self.describe(.pcmFormatFloat32, 0, 0, false)
        super.init()
    }

    public var isStandard: Bool { commonFormat == .pcmFormatFloat32 && !isInterleaved }

    public override func isEqual(_ object: Any?) -> Bool {
        guard let other = object as? AVAudioFormat else { return false }
        return commonFormat == other.commonFormat && sampleRate == other.sampleRate
            && channelCount == other.channelCount && (isInterleaved == other.isInterleaved || channelCount == 1)
    }

    public override var hash: Int {
        var hasher = Hasher()
        hasher.combine(commonFormat)
        hasher.combine(sampleRate)
        hasher.combine(channelCount)
        return hasher.finalize()
    }
}

open class AVAudioBuffer: NSObject, @unchecked Sendable {
    public let format: AVAudioFormat

    init(format: AVAudioFormat) {
        self.format = format
        super.init()
    }
}

public final class AVAudioPCMBuffer: AVAudioBuffer, @unchecked Sendable {
    public let frameCapacity: AVAudioFrameCount
    /// Distance between two samples of one channel.
    public let stride: Int
    private let storage: UnsafeMutableRawPointer
    private let channels: UnsafeMutablePointer<UnsafeMutableRawPointer>
    private let list: UnsafeMutableAudioBufferListPointer

    public var frameLength: AVAudioFrameCount = 0 {
        didSet {
            precondition(frameLength <= frameCapacity, "frameLength exceeds frameCapacity")
            for index in list.indices { list[index].mDataByteSize = frameLength * format.streamDescription.pointee.mBytesPerFrame }
        }
    }

    public var mutableAudioBufferList: UnsafeMutablePointer<AudioBufferList> { list.unsafeMutablePointer }
    public var audioBufferList: UnsafePointer<AudioBufferList> { list.unsafePointer }

    public init?(pcmFormat format: AVAudioFormat, frameCapacity: AVAudioFrameCount) {
        let width = format.commonFormat.bytesPerSample
        let count = Int(format.channelCount)
        guard width > 0, count > 0 else { return nil }
        self.frameCapacity = frameCapacity
        stride = format.isInterleaved ? count : 1
        let bytes = max(1, Int(frameCapacity) * count * width)
        storage = .allocate(byteCount: bytes, alignment: 16)
        storage.initializeMemory(as: UInt8.self, repeating: 0, count: bytes)
        channels = .allocate(capacity: count)
        for channel in 0..<count {
            let offset = format.isInterleaved ? channel * width : channel * Int(frameCapacity) * width
            (channels + channel).initialize(to: storage + offset)
        }
        list = AudioBufferList.allocate(maximumBuffers: format.isInterleaved ? 1 : count)
        for index in list.indices {
            list[index] = AudioBuffer(mNumberChannels: format.isInterleaved ? format.channelCount : 1, mData: channels[index])
        }
        super.init(format: format)
    }

    deinit {
        storage.deallocate()
        channels.deallocate()
        free(list.unsafeMutablePointer)
    }

    public var floatChannelData: UnsafePointer<UnsafeMutablePointer<Float>>? { data(.pcmFormatFloat32) }
    public var int16ChannelData: UnsafePointer<UnsafeMutablePointer<Int16>>? { data(.pcmFormatInt16) }
    public var int32ChannelData: UnsafePointer<UnsafeMutablePointer<Int32>>? { data(.pcmFormatInt32) }

    private func data<Sample>(_ wanted: AVAudioCommonFormat) -> UnsafePointer<UnsafeMutablePointer<Sample>>? {
        guard format.commonFormat == wanted else { return nil }
        return UnsafeRawPointer(channels).assumingMemoryBound(to: UnsafeMutablePointer<Sample>.self)
    }

    /// One sample as a value in -1...1.
    func sample(_ channel: Int, _ frame: Int) -> Double {
        let at = channels[channel]
        switch format.commonFormat {
        case .pcmFormatFloat32: return Double(at.load(fromByteOffset: frame * stride * 4, as: Float.self))
        case .pcmFormatFloat64: return at.load(fromByteOffset: frame * stride * 8, as: Double.self)
        case .pcmFormatInt16: return Double(at.load(fromByteOffset: frame * stride * 2, as: Int16.self)) / 32768
        case .pcmFormatInt32: return Double(at.load(fromByteOffset: frame * stride * 4, as: Int32.self)) / 2_147_483_648
        case .otherFormat: return 0
        }
    }

    func setSample(_ value: Double, _ channel: Int, _ frame: Int) {
        let at = channels[channel]
        func scaled(_ full: Double) -> Double { min(max((value * full).rounded(), -full), full - 1) }
        switch format.commonFormat {
        case .pcmFormatFloat32: at.storeBytes(of: Float(value), toByteOffset: frame * stride * 4, as: Float.self)
        case .pcmFormatFloat64: at.storeBytes(of: value, toByteOffset: frame * stride * 8, as: Double.self)
        case .pcmFormatInt16: at.storeBytes(of: Int16(scaled(32768)), toByteOffset: frame * stride * 2, as: Int16.self)
        case .pcmFormatInt32:
            at.storeBytes(of: Int32(scaled(2_147_483_648)), toByteOffset: frame * stride * 4, as: Int32.self)
        case .otherFormat: break
        }
    }
}

public final class AVAudioTime: NSObject, @unchecked Sendable {
    public let hostTime: UInt64
    public let sampleTime: AVAudioFramePosition
    public let sampleRate: Double

    public init(sampleTime: AVAudioFramePosition, atRate sampleRate: Double) {
        self.hostTime = 0
        self.sampleTime = sampleTime
        self.sampleRate = sampleRate
        super.init()
    }
}

// MARK: - AVAudioConverter

public enum AVAudioQuality: Int, Sendable {
    case min = 0
    case low = 32
    case medium = 64
    case high = 96
    case max = 127
}

public let AVSampleRateConverterAlgorithm_Normal = "AVSampleRateConverterAlgorithm_Normal"
public let AVSampleRateConverterAlgorithm_Mastering = "AVSampleRateConverterAlgorithm_Mastering"
public let AVSampleRateConverterAlgorithm_MinimumPhase = "AVSampleRateConverterAlgorithm_MinimumPhase"

public enum AVAudioConverterPrimeMethod: Int, Sendable {
    case pre = 0
    case normal = 1
    case none = 2
}

public enum AVAudioConverterInputStatus: Int, Sendable {
    case haveData = 0
    case noDataNow = 1
    case endOfStream = 2
}

public enum AVAudioConverterOutputStatus: Int, Sendable {
    case haveData = 0
    case inputRanDry = 1
    case endOfStream = 2
    case error = 3
}

#if canImport(Darwin)
public typealias _AVErrorPointer = NSErrorPointer
#else
public typealias _AVErrorPointer = UnsafeMutablePointer<NSError?>?
#endif

public typealias AVAudioConverterInputBlock = (
    AVAudioPacketCount, UnsafeMutablePointer<AVAudioConverterInputStatus>
) -> AVAudioBuffer?

/// Converts between PCM formats, channel counts and sample rates. Rates are converted by linear
/// interpolation (Apple's converter filters as well), with the position kept across calls so that
/// a stream converted in pieces equals the stream converted at once.
public final class AVAudioConverter: NSObject, @unchecked Sendable {
    public let inputFormat: AVAudioFormat
    public let outputFormat: AVAudioFormat
    public var primeMethod: AVAudioConverterPrimeMethod = .normal
    /// Kept, but there is one way of converting here, whatever these say.
    public var sampleRateConverterAlgorithm: String? = AVSampleRateConverterAlgorithm_Normal
    public var sampleRateConverterQuality: Int = AVAudioQuality.medium.rawValue

    /// Input not used up yet, per output channel, and the read position in it.
    private var pending: [[Double]]
    private var position = 0.0

    public init?(from fromFormat: AVAudioFormat, to toFormat: AVAudioFormat) {
        guard fromFormat.sampleRate > 0, toFormat.sampleRate > 0, fromFormat.channelCount > 0 else { return nil }
        inputFormat = fromFormat
        outputFormat = toFormat
        pending = Array(repeating: [], count: Int(toFormat.channelCount))
        super.init()
    }

    public func reset() {
        pending = pending.map { _ in [] }
        position = 0
    }

    public func convert(to outputBuffer: AVAudioPCMBuffer, from inputBuffer: AVAudioPCMBuffer) throws {
        reset()
        take(inputBuffer)
        fill(outputBuffer, isLast: true)
    }

    @discardableResult
    public func convert(
        to outputBuffer: AVAudioBuffer, error outError: _AVErrorPointer,
        withInputFrom inputBlock: AVAudioConverterInputBlock
    ) -> AVAudioConverterOutputStatus {
        guard let output = outputBuffer as? AVAudioPCMBuffer else { return .error }
        output.frameLength = 0
        while true {
            fill(output, isLast: false)
            if output.frameLength == output.frameCapacity { return .haveData }
            var status = AVAudioConverterInputStatus.haveData
            let input = inputBlock(output.frameCapacity - output.frameLength, &status)
            switch status {
            case .haveData:
                guard let input = input as? AVAudioPCMBuffer, input.frameLength > 0 else { return .inputRanDry }
                take(input)
            case .noDataNow:
                return .inputRanDry
            case .endOfStream:
                fill(output, isLast: true)
                return output.frameLength > 0 ? .haveData : .endOfStream
            }
        }
    }

    private func take(_ input: AVAudioPCMBuffer) {
        let from = Int(input.format.channelCount)
        for channel in pending.indices {
            pending[channel].reserveCapacity(pending[channel].count + Int(input.frameLength))
            for frame in 0..<Int(input.frameLength) {
                if pending.count == 1, from > 1 {
                    // Mixing down to mono averages the channels.
                    pending[0].append((0..<from).reduce(0) { $0 + input.sample($1, frame) } / Double(from))
                } else {
                    pending[channel].append(input.sample(min(channel, from - 1), frame))
                }
            }
        }
    }

    private func fill(_ output: AVAudioPCMBuffer, isLast: Bool) {
        let step = inputFormat.sampleRate / outputFormat.sampleRate
        let available = pending.first?.count ?? 0
        var frame = Int(output.frameLength)
        while frame < Int(output.frameCapacity) {
            let index = Int(position)
            let part = position - Double(index)
            // Between two samples the next one is needed too, unless none will come.
            guard index < available, part == 0 || index + 1 < available || isLast else { break }
            for channel in pending.indices {
                let here = pending[channel][index]
                let next = index + 1 < available ? pending[channel][index + 1] : here
                output.setSample(here + (next - here) * part, channel, frame)
            }
            frame += 1
            position += step
        }
        output.frameLength = AVAudioFrameCount(frame)
        let used = min(Int(position), available)
        for channel in pending.indices { pending[channel].removeFirst(used) }
        position -= Double(used)
    }
}

// MARK: - AVAudioFile

/// Reads linear PCM in a RIFF/WAVE file. Compressed files need a codec, which is not here; opening
/// one throws like AVFAudio does for a type it cannot read.
public final class AVAudioFile: NSObject, @unchecked Sendable {
    public let url: URL
    public let fileFormat: AVAudioFormat
    public let processingFormat: AVAudioFormat
    public let length: AVAudioFramePosition
    public var framePosition: AVAudioFramePosition = 0
    private let samples: [Float]

    public convenience init(forReading fileURL: URL) throws {
        try self.init(forReading: fileURL, commonFormat: .pcmFormatFloat32, interleaved: false)
    }

    public init(forReading fileURL: URL, commonFormat format: AVAudioCommonFormat, interleaved: Bool) throws {
        let wave = try Self.wave([UInt8](Data(contentsOf: fileURL)))
        guard
            let file = AVAudioFormat(
                commonFormat: wave.format, sampleRate: wave.rate, channels: wave.channels, interleaved: true),
            let processing = AVAudioFormat(
                commonFormat: format, sampleRate: wave.rate, channels: wave.channels, interleaved: interleaved)
        else { throw Self.unsupported }
        url = fileURL
        fileFormat = file
        processingFormat = processing
        samples = wave.samples
        length = AVAudioFramePosition(wave.samples.count / Int(wave.channels))
        super.init()
    }

    public func read(into buffer: AVAudioPCMBuffer) throws {
        try read(into: buffer, frameCount: buffer.frameCapacity)
    }

    public func read(into buffer: AVAudioPCMBuffer, frameCount frames: AVAudioFrameCount) throws {
        let channels = Int(fileFormat.channelCount)
        let count = min(Int(min(frames, buffer.frameCapacity)), Int(length - framePosition))
        for frame in 0..<max(0, count) {
            for channel in 0..<channels {
                buffer.setSample(Double(samples[(Int(framePosition) + frame) * channels + channel]), channel, frame)
            }
        }
        buffer.frameLength = AVAudioFrameCount(max(0, count))
        framePosition += AVAudioFramePosition(max(0, count))
    }

    /// kAudioFileUnsupportedFileTypeError, 'typ?' (AudioFile.h).
    private static let unsupported = NSError(domain: "com.apple.coreaudio.avfaudio", code: 0x7479_703F)

    private static func wave(
        _ bytes: [UInt8]
    ) throws -> (format: AVAudioCommonFormat, rate: Double, channels: UInt32, samples: [Float]) {
        func number(_ at: Int, _ size: Int) -> UInt32 { (0..<size).reduce(0) { $0 | UInt32(bytes[at + $1]) << (8 * $1) } }
        func tag(_ at: Int) -> String { String(decoding: bytes[at..<at + 4], as: UTF8.self) }
        guard bytes.count >= 12, tag(0) == "RIFF", tag(8) == "WAVE" else { throw unsupported }
        var at = 12
        var kind: UInt32 = 0, channels: UInt32 = 0, rate: UInt32 = 0, bits: UInt32 = 0
        while at + 8 <= bytes.count {
            let (name, size, body) = (tag(at), Int(number(at + 4, 4)), at + 8)
            if name == "fmt ", body + 16 <= bytes.count {
                (kind, channels) = (number(body, 2), number(body + 2, 2))
                (rate, bits) = (number(body + 4, 4), number(body + 14, 2))
                // WAVE_FORMAT_EXTENSIBLE carries the real kind first in its sub-format GUID.
                if kind == 0xFFFE, body + 26 <= bytes.count { kind = number(body + 24, 2) }
            } else if name == "data" {
                let format: AVAudioCommonFormat
                switch (kind, bits) {
                case (1, 16): format = .pcmFormatInt16
                case (1, 32): format = .pcmFormatInt32
                case (3, 32): format = .pcmFormatFloat32
                default: throw unsupported
                }
                guard channels > 0, rate > 0 else { throw unsupported }
                let width = Int(bits / 8)
                let count = min(size, bytes.count - body) / width
                let samples = (0..<count).map { index -> Float in
                    let raw = number(body + index * width, width)
                    switch format {
                    case .pcmFormatInt16: return Float(Int16(truncatingIfNeeded: raw)) / 32768
                    case .pcmFormatInt32: return Float(Double(Int32(bitPattern: raw)) / 2_147_483_648)
                    default: return Float(bitPattern: raw)
                    }
                }
                return (format, Double(rate), channels, samples)
            }
            at = body + size + size % 2
        }
        throw unsupported
    }
}
