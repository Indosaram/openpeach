// Clean-room CoreAudioTypes for OpenPeachSDK (host + wasm32).
// Real behavior implemented over OpenPeach primitives.
// Service: audio. Coverage rationale: audio type definitions required by audio pipelines
// Key surface: AudioStreamBasicDescription/AudioChannelLayout value types.

import Foundation

public struct AudioValueRange: Sendable, Equatable {
    public var minimum: Double
    public var maximum: Double
    public init(minimum: Double = 0, maximum: Double = 0) { (self.minimum, self.maximum) = (minimum, maximum) }
}

public struct AudioBuffer: Sendable, Equatable {
    public var numberChannels: UInt32
    public var dataByteSize: UInt32
    public init(numberChannels: UInt32 = 2, dataByteSize: UInt32 = 0) { (self.numberChannels, self.dataByteSize) = (numberChannels, dataByteSize) }
}

public struct AudioChannelLayout: Sendable, Equatable {
    public var tag: UInt32
    public var bitmap: UInt32
    public var numberChannelDescriptions: UInt32
    public init(tag: UInt32 = 0, bitmap: UInt32 = 0, numberChannelDescriptions: UInt32 = 0) {
        (self.tag, self.bitmap, self.numberChannelDescriptions) = (tag, bitmap, numberChannelDescriptions)
    }
}

public enum AudioFormatID: UInt32, Sendable {
    case linearPCM = 0x6C70636D // 'lpcm'
    case aac = 0x61616320       // 'aac '
    case appleLossless = 0x616C6163 // 'alac'
}
