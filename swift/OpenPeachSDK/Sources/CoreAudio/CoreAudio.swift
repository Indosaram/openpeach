// Clean-room CoreAudio for OpenPeachSDK (host + wasm32).
// Real behavior implemented over OpenPeach primitives.
// Service: audio. Coverage rationale: low-level audio used by DAWs and voice apps
// Key surface: AudioStreamBasicDescription value types.

import Foundation
import AudioToolbox

// AudioStreamBasicDescription is defined in AudioToolbox (its Apple framework home) and
// re-exported here so CoreAudio consumers see it without importing AudioToolbox directly.
public typealias AudioStreamBasicDescription = AudioToolbox.AudioStreamBasicDescription

public struct AudioTimeStamp: Sendable, Equatable {
    public var sampleTime: Double
    public var hostTime: UInt64
    public init(sampleTime: Double = 0, hostTime: UInt64 = 0) { (self.sampleTime, self.hostTime) = (sampleTime, hostTime) }
}
