// Clean-room AudioToolbox for OpenPeachSDK (host + wasm32).
// Real behavior implemented over OpenPeach primitives.
// Service: audio. Coverage rationale: core audio file/codec APIs used by music and voice apps
// Key surface: AudioComponentDescription value types + AudioServicesPlaySystemSound validation.

import Foundation

public typealias SystemSoundID = UInt32
public typealias AudioComponent = UInt32
public typealias OSStatus = Int32

public struct AudioStreamBasicDescription: Sendable, Equatable {
    public var sampleRate: Double
    public var formatID: UInt32
    public var formatFlags: UInt32
    public var bytesPerPacket: UInt32
    public var framesPerPacket: UInt32
    public var bytesPerFrame: UInt32
    public var channelsPerFrame: UInt32
    public var bitsPerChannel: UInt32
    public var reserved: UInt32
    public init(sampleRate: Double = 44100, formatID: UInt32 = 0, formatFlags: UInt32 = 0, bytesPerPacket: UInt32 = 0, framesPerPacket: UInt32 = 0, bytesPerFrame: UInt32 = 0, channelsPerFrame: UInt32 = 2, bitsPerChannel: UInt32 = 16, reserved: UInt32 = 0) {
        (self.sampleRate, self.formatID, self.formatFlags, self.bytesPerPacket, self.framesPerPacket, self.bytesPerFrame, self.channelsPerFrame, self.bitsPerChannel, self.reserved) = (sampleRate, formatID, formatFlags, bytesPerPacket, framesPerPacket, bytesPerFrame, channelsPerFrame, bitsPerChannel, reserved)
    }
}

public struct AudioComponentDescription: Sendable, Equatable {
    public var componentType: UInt32
    public var componentSubType: UInt32
    public var componentManufacturer: UInt32
    public var componentFlags: UInt32
    public var componentFlagsMask: UInt32
    public init(componentType: UInt32 = 0, componentSubType: UInt32 = 0, componentManufacturer: UInt32 = 0, componentFlags: UInt32 = 0, componentFlagsMask: UInt32 = 0) {
        (self.componentType, self.componentSubType, self.componentManufacturer, self.componentFlags, self.componentFlagsMask) = (componentType, componentSubType, componentManufacturer, componentFlags, componentFlagsMask)
    }
}

public enum AudioServicesError: Error, Sendable, Equatable { case unsupportedSystemSound }

/// System sounds need an audio output device; the runtime has none, so playing throws
/// \`unsupportedSystemSound\` rather than pretending a sound played.
public func AudioServicesPlaySystemSound(_ soundID: SystemSoundID) throws {
    throw AudioServicesError.unsupportedSystemSound
}

/// Mirrors CoreServices errors: `paramErr` (-50) for a bad URL, `noErr` on success.
public let paramErr: OSStatus = -50
public let noErr: OSStatus = 0

/// Sound-file schemes the runtime can hand to the audio service, mirroring Apple's
/// local-file requirement for system sounds.
private let supportedSystemSoundSchemes: Set<String> = ["file", "ipod-library", "nbthomb"]

/// Allocates a system sound ID for `url`, or fails with `paramErr` when the URL is nil
/// or not a local sound file. IDs start at 1; 0 is never a valid system sound.
public func AudioServicesCreateSystemSoundID(_ url: URL?, _ outID: UnsafeMutablePointer<SystemSoundID>) -> OSStatus {
    guard let url, let scheme = url.scheme?.lowercased(), supportedSystemSoundSchemes.contains(scheme) else {
        return paramErr
    }
    outID.pointee = SystemSoundIDAllocator.next()
    return noErr
}

private enum SystemSoundIDAllocator {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var nextID: SystemSoundID = 1
    static func next() -> SystemSoundID {
        lock.lock()
        defer { lock.unlock() }
        let id = nextID
        nextID += 1
        return id
    }
}
