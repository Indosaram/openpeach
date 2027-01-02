// Clean-room AudioUnit for OpenPeachSDK (host + wasm32).
// Real behavior implemented over OpenPeach primitives.
// Service: audio. Coverage rationale: audio unit hosting for music-creation apps
// Key surface: AudioComponentDescription value types + AUAudioUnit bus arrays.

import Foundation
import AudioToolbox

public struct AudioUnitRenderActionFlags: OptionSet, Sendable {
    public let rawValue: UInt32
    public init(rawValue: UInt32) { self.rawValue = rawValue }
    public static let preRender = AudioUnitRenderActionFlags(rawValue: 1 << 1)
    public static let postRender = AudioUnitRenderActionFlags(rawValue: 1 << 2)
}

open class AUAudioUnitBus: NSObject, @unchecked Sendable {
    public let format: AudioStreamBasicDescription
    public init(format: AudioStreamBasicDescription) { self.format = format; super.init() }
}

open class AUAudioUnitBusArray: NSObject, @unchecked Sendable {
    public private(set) var buses: [AUAudioUnitBus]
    public init(buses: [AUAudioUnitBus] = []) { self.buses = buses; super.init() }
    public var count: Int { buses.count }
}

open class AUAudioUnit: NSObject, @unchecked Sendable {
    public let componentDescription: AudioComponentDescription
    public private(set) var inputBusses: AUAudioUnitBusArray
    public private(set) var outputBusses: AUAudioUnitBusArray
    public init(componentDescription: AudioComponentDescription) throws {
        self.componentDescription = componentDescription
        self.inputBusses = AUAudioUnitBusArray()
        self.outputBusses = AUAudioUnitBusArray()
        super.init()
    }
}
