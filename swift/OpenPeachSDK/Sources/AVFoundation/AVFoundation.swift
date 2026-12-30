@_exported import AVFAudio
@_exported import CoreMedia
@_exported import CoreVideo
import CoreGraphics
@_exported import OpenPeachFoundation

// MARK: - AVCaptureDevice Authorization

public struct AVMediaType: RawRepresentable, Equatable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }

    public static let video = AVMediaType(rawValue: "vide")
    public static let audio = AVMediaType(rawValue: "soun")
}

public enum AVAuthorizationStatus: Int, Equatable, Sendable {
    case notDetermined = 0
    case restricted = 1
    case denied = 2
    case authorized = 3
}

public final class AVCaptureDevice: @unchecked Sendable {
    public static func authorizationStatus(for mediaType: AVMediaType) -> AVAuthorizationStatus {
        _ = mediaType
        return .authorized
    }

    public static func requestAccess(for mediaType: AVMediaType, completionHandler handler: @escaping @Sendable (Bool) -> Void) {
        _ = mediaType
        handler(true)
    }

    public static func requestAccess(for mediaType: AVMediaType) async -> Bool {
        _ = mediaType
        return true
    }
}

// MARK: - Assets

// Movies need a decoder, which cannot be reached from here: making the objects works, and reading or
// exporting fails with the error AVFoundation gives for media it cannot decode.

/// AVError.h
public struct AVError: Error, Equatable, Sendable {
    public enum Code: Int, Sendable {
        case unknown = -11800
        case decoderNotFound = -11833
        case operationNotSupportedForAsset = -11838
    }
    public static let errorDomain = "AVFoundationErrorDomain"
    public let code: Code
    public init(_ code: Code) { self.code = code }
}

public struct AVFileType: RawRepresentable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let mp4 = AVFileType(rawValue: "public.mpeg-4")
    public static let mov = AVFileType(rawValue: "com.apple.quicktime-movie")
    public static let m4v = AVFileType(rawValue: "com.apple.m4v-video")
    public static let m4a = AVFileType(rawValue: "com.apple.m4a-audio")
}

open class AVAsset: NSObject, @unchecked Sendable {}

public final class AVURLAsset: AVAsset, @unchecked Sendable {
    public let url: URL
    public init(url: URL, options: [String: Any]? = nil) {
        self.url = url
        super.init()
    }
}

/// AVAssetExportSession.h
public let AVAssetExportPresetLowQuality = "AVAssetExportPresetLowQuality"
public let AVAssetExportPresetMediumQuality = "AVAssetExportPresetMediumQuality"
public let AVAssetExportPresetHighestQuality = "AVAssetExportPresetHighestQuality"
public let AVAssetExportPresetPassthrough = "AVAssetExportPresetPassthrough"

public final class AVAssetExportSession: NSObject, @unchecked Sendable {
    public let asset: AVAsset
    public let presetName: String
    public var shouldOptimizeForNetworkUse = false

    public init?(asset: AVAsset, presetName: String) {
        self.asset = asset
        self.presetName = presetName
        super.init()
    }

    public func export(to url: URL, as fileType: AVFileType) async throws { throw AVError(.decoderNotFound) }
}

public final class AVAssetImageGenerator: NSObject, @unchecked Sendable {
    public let asset: AVAsset
    public var appliesPreferredTrackTransform = false
    public var maximumSize = CGSize.zero

    public init(asset: AVAsset) {
        self.asset = asset
        super.init()
    }

    public func image(at time: CMTime) async throws -> (image: CGImage, actualTime: CMTime) {
        throw AVError(.decoderNotFound)
    }
}
