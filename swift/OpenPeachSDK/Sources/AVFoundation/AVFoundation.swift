@_exported import AVFAudio
@_exported import CoreMedia
@_exported import CoreVideo
import CoreGraphics
import QuartzCore
@_exported import OpenPeachFoundation
#if canImport(Dispatch)
import Dispatch
#endif

// MARK: - AVCaptureDevice Authorization & Discovery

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

public struct AVLayerVideoGravity: RawRepresentable, Equatable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let resize = AVLayerVideoGravity(rawValue: "AVLayerVideoGravityResize")
    public static let resizeAspect = AVLayerVideoGravity(rawValue: "AVLayerVideoGravityResizeAspect")
    public static let resizeAspectFill = AVLayerVideoGravity(rawValue: "AVLayerVideoGravityResizeAspectFill")
}

public final class AVCaptureDevice: NSObject, @unchecked Sendable {
    public enum Position: Int, Equatable, Sendable {
        case unspecified = 0
        case back = 1
        case front = 2
    }

    public struct DeviceType: RawRepresentable, Equatable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }
        public static let builtInWideAngleCamera = DeviceType(rawValue: "AVCaptureDeviceTypeBuiltInWideAngleCamera")
        public static let builtInUltraWideCamera = DeviceType(rawValue: "AVCaptureDeviceTypeBuiltInUltraWideCamera")
        public static let builtInTelephotoCamera = DeviceType(rawValue: "AVCaptureDeviceTypeBuiltInTelephotoCamera")
        public static let builtInMicrophone = DeviceType(rawValue: "AVCaptureDeviceTypeBuiltInMicrophone")
    }

    public final class DiscoverySession: @unchecked Sendable {
        public let devices: [AVCaptureDevice]
        public init(deviceTypes: [DeviceType], mediaType: AVMediaType?, position: Position) {
            var list: [AVCaptureDevice] = []
            if mediaType == nil || mediaType == .video {
                if position == .unspecified || position == .back {
                    list.append(AVCaptureDevice(uniqueID: "openpeach-cam-back", localizedName: "Back Wide Camera", position: .back, deviceType: .builtInWideAngleCamera))
                }
                if position == .unspecified || position == .front {
                    list.append(AVCaptureDevice(uniqueID: "openpeach-cam-front", localizedName: "Front TrueDepth Camera", position: .front, deviceType: .builtInWideAngleCamera))
                }
            }
            if mediaType == nil || mediaType == .audio {
                list.append(AVCaptureDevice(uniqueID: "openpeach-mic-0", localizedName: "Built-in Microphone", position: .unspecified, deviceType: .builtInMicrophone))
            }
            if !deviceTypes.isEmpty {
                list = list.filter { deviceTypes.contains($0.deviceType) }
            }
            self.devices = list
        }
    }

    public let uniqueID: String
    public let localizedName: String
    public let position: Position
    public let deviceType: DeviceType

    public init(
        uniqueID: String = "openpeach-cam-back",
        localizedName: String = "Back Wide Camera",
        position: Position = .back,
        deviceType: DeviceType = .builtInWideAngleCamera
    ) {
        self.uniqueID = uniqueID
        self.localizedName = localizedName
        self.position = position
        self.deviceType = deviceType
        super.init()
    }

    public static func `default`(for mediaType: AVMediaType) -> AVCaptureDevice? {
        if mediaType == .audio {
            return AVCaptureDevice(uniqueID: "openpeach-mic-0", localizedName: "Built-in Microphone", position: .unspecified, deviceType: .builtInMicrophone)
        }
        return AVCaptureDevice(uniqueID: "openpeach-cam-back", localizedName: "Back Wide Camera", position: .back, deviceType: .builtInWideAngleCamera)
    }

    public static func `default`(
        _ deviceType: DeviceType,
        for mediaType: AVMediaType?,
        position: Position
    ) -> AVCaptureDevice? {
        let resolvedPos: Position = position == .unspecified ? .back : position
        if mediaType == .audio || deviceType == .builtInMicrophone {
            return AVCaptureDevice(uniqueID: "openpeach-mic-0", localizedName: "Built-in Microphone", position: .unspecified, deviceType: .builtInMicrophone)
        }
        return AVCaptureDevice(
            uniqueID: resolvedPos == .front ? "openpeach-cam-front" : "openpeach-cam-back",
            localizedName: resolvedPos == .front ? "Front Camera" : "Back Camera",
            position: resolvedPos,
            deviceType: deviceType
        )
    }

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

// MARK: - Live Camera Feed Bus & AVCaptureSession

public struct OpenPeachCameraFrame: Equatable, Sendable {
    public let width: Int
    public let height: Int
    public let timestampSeconds: Double
    public let sourceLabel: String
    public let rgbaBytes: Data

    public init(
        width: Int,
        height: Int,
        timestampSeconds: Double,
        sourceLabel: String = "simulated-camera",
        rgbaBytes: Data
    ) {
        self.width = width
        self.height = height
        self.timestampSeconds = timestampSeconds
        self.sourceLabel = sourceLabel
        self.rgbaBytes = rgbaBytes
    }
}

public enum OpenPeachCameraFeedBus {
    private final class State: @unchecked Sendable {
        let lock = NSLock()
        var latestFrame: OpenPeachCameraFrame?
        var sessions: [ObjectIdentifier: () -> AVCaptureSession?] = [:]
    }

    private static let state = State()

    public static var latestFrame: OpenPeachCameraFrame? {
        state.lock.lock()
        defer { state.lock.unlock() }
        return state.latestFrame
    }

    public static func publishFrame(_ frame: OpenPeachCameraFrame) {
        state.lock.lock()
        state.latestFrame = frame
        let activeSessions = state.sessions.values.compactMap { $0() }
        state.lock.unlock()
        for session in activeSessions where session.isRunning {
            session.deliverFrame(frame)
        }
    }

    public static func reset() {
        state.lock.lock()
        state.latestFrame = nil
        state.sessions.removeAll()
        state.lock.unlock()
    }

    fileprivate static func register(_ session: AVCaptureSession) {
        let key = ObjectIdentifier(session)
        state.lock.lock()
        state.sessions[key] = { [weak session] in session }
        state.lock.unlock()
    }

    fileprivate static func unregister(_ session: AVCaptureSession) {
        let key = ObjectIdentifier(session)
        state.lock.lock()
        state.sessions.removeValue(forKey: key)
        state.lock.unlock()
    }
}

open class AVCaptureInput: NSObject, @unchecked Sendable {}

public final class AVCaptureDeviceInput: AVCaptureInput, @unchecked Sendable {
    public let device: AVCaptureDevice
    public init(device: AVCaptureDevice) throws {
        self.device = device
        super.init()
    }
}

open class AVCaptureOutput: NSObject, @unchecked Sendable {}

public final class AVCaptureConnection: NSObject, @unchecked Sendable {
    public var isEnabled: Bool = true
    public let mediaType: AVMediaType
    public init(mediaType: AVMediaType = .video) {
        self.mediaType = mediaType
        super.init()
    }
}

public protocol AVCaptureVideoDataOutputSampleBufferDelegate: AnyObject {
    func captureOutput(
        _ output: AVCaptureOutput,
        didOutput sampleBuffer: CMSampleBuffer,
        from connection: AVCaptureConnection
    )
}

public final class AVCaptureVideoDataOutput: AVCaptureOutput, @unchecked Sendable {
    private let lock = NSLock()
    public var alwaysDiscardsLateVideoFrames: Bool = true
    public var videoSettings: [String: Any] = [:]
    public weak var sampleBufferDelegate: (any AVCaptureVideoDataOutputSampleBufferDelegate)?
    public private(set) var sampleBufferCallbackQueue: DispatchQueue?
    public private(set) var deliveredFrameCount: Int = 0
    public private(set) var lastFrame: OpenPeachCameraFrame?

    public func setSampleBufferDelegate(
        _ sampleBufferDelegate: (any AVCaptureVideoDataOutputSampleBufferDelegate)?,
        queue sampleBufferCallbackQueue: DispatchQueue?
    ) {
        lock.lock()
        self.sampleBufferDelegate = sampleBufferDelegate
        self.sampleBufferCallbackQueue = sampleBufferCallbackQueue
        lock.unlock()
    }

    fileprivate func receiveFrame(_ frame: OpenPeachCameraFrame, connection: AVCaptureConnection) {
        lock.lock()
        self.lastFrame = frame
        self.deliveredFrameCount += 1
        let delegate = self.sampleBufferDelegate
        let queue = self.sampleBufferCallbackQueue
        lock.unlock()
        var blockBuffer: CMBlockBuffer?
        if !frame.rgbaBytes.isEmpty, let buf = try? CMBlockBuffer(length: frame.rgbaBytes.count) {
            _ = frame.rgbaBytes.withUnsafeBytes { raw in
                try? buf.replaceDataBytes(with: raw)
            }
            blockBuffer = buf
        }
        let timing = CMSampleTimingInfo(
            duration: CMTime(value: 1, timescale: 30),
            presentationTimeStamp: CMTime(seconds: frame.timestampSeconds, preferredTimescale: 600),
            decodeTimeStamp: .invalid
        )
        if let delegate,
           let sampleBuffer = try? CMSampleBuffer(
               dataBuffer: blockBuffer,
               formatDescription: nil,
               numSamples: 1,
               sampleTimings: [timing],
               sampleSizes: [frame.rgbaBytes.count]
           ) {
            if let queue {
                nonisolated(unsafe) let targetDelegate = delegate
                queue.async { [weak self] in
                    guard let self else { return }
                    targetDelegate.captureOutput(self, didOutput: sampleBuffer, from: connection)
                }
            } else {
                delegate.captureOutput(self, didOutput: sampleBuffer, from: connection)
            }
        }
    }
}

public final class AVCapturePhotoSettings: NSObject, @unchecked Sendable {
    public var format: [String: Any]?
    public override init() { super.init() }
    public init(format: [String: Any]?) {
        self.format = format
        super.init()
    }
}

public final class AVCapturePhoto: NSObject, @unchecked Sendable {
    public let frame: OpenPeachCameraFrame
    public init(frame: OpenPeachCameraFrame) {
        self.frame = frame
        super.init()
    }
    public func fileDataRepresentation() -> Data? {
        frame.rgbaBytes
    }
}

public protocol AVCapturePhotoCaptureDelegate: AnyObject {
    func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: Error?)
}

public final class AVCapturePhotoOutput: AVCaptureOutput, @unchecked Sendable {
    public func capturePhoto(
        with settings: AVCapturePhotoSettings,
        delegate: any AVCapturePhotoCaptureDelegate
    ) {
        _ = settings
        let frame = OpenPeachCameraFeedBus.latestFrame ?? OpenPeachCameraFrame(
            width: 4,
            height: 4,
            timestampSeconds: 0,
            sourceLabel: "synthetic-camera",
            rgbaBytes: Data(repeating: 255, count: 4 * 4 * 4)
        )
        delegate.photoOutput(self, didFinishProcessingPhoto: AVCapturePhoto(frame: frame), error: nil)
    }
}

public final class AVCaptureSession: NSObject, @unchecked Sendable {
    public struct Preset: RawRepresentable, Equatable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }
        public static let photo = Preset(rawValue: "AVCaptureSessionPresetPhoto")
        public static let high = Preset(rawValue: "AVCaptureSessionPresetHigh")
        public static let medium = Preset(rawValue: "AVCaptureSessionPresetMedium")
        public static let low = Preset(rawValue: "AVCaptureSessionPresetLow")
        public static let hd1280x720 = Preset(rawValue: "AVCaptureSessionPreset1280x720")
        public static let hd1920x1080 = Preset(rawValue: "AVCaptureSessionPreset1920x1080")
    }

    private let stateLock = NSLock()
    public var sessionPreset: Preset = .high
    public private(set) var inputs: [AVCaptureInput] = []
    public private(set) var outputs: [AVCaptureOutput] = []
    public private(set) var isRunning: Bool = false
    fileprivate var previewLayers: [(ObjectIdentifier, () -> AVCaptureVideoPreviewLayer?)] = []

    public override init() {
        super.init()
        OpenPeachCameraFeedBus.register(self)
    }

    deinit {
        OpenPeachCameraFeedBus.unregister(self)
    }

    public func beginConfiguration() {}
    public func commitConfiguration() {}

    public func canAddInput(_ input: AVCaptureInput) -> Bool {
        stateLock.lock(); defer { stateLock.unlock() }
        return !inputs.contains(where: { $0 === input })
    }

    public func addInput(_ input: AVCaptureInput) {
        stateLock.lock()
        if !inputs.contains(where: { $0 === input }) { inputs.append(input) }
        stateLock.unlock()
    }

    public func removeInput(_ input: AVCaptureInput) {
        stateLock.lock()
        inputs.removeAll { $0 === input }
        stateLock.unlock()
    }

    public func canAddOutput(_ output: AVCaptureOutput) -> Bool {
        stateLock.lock(); defer { stateLock.unlock() }
        return !outputs.contains(where: { $0 === output })
    }

    public func addOutput(_ output: AVCaptureOutput) {
        stateLock.lock()
        if !outputs.contains(where: { $0 === output }) { outputs.append(output) }
        stateLock.unlock()
    }

    public func removeOutput(_ output: AVCaptureOutput) {
        stateLock.lock()
        outputs.removeAll { $0 === output }
        stateLock.unlock()
    }

    public func startRunning() {
        stateLock.lock()
        isRunning = true
        stateLock.unlock()
        if let existing = OpenPeachCameraFeedBus.latestFrame {
            deliverFrame(existing)
        }
    }

    public func stopRunning() {
        stateLock.lock()
        isRunning = false
        stateLock.unlock()
    }

    fileprivate func attachPreviewLayer(_ layer: AVCaptureVideoPreviewLayer) {
        let key = ObjectIdentifier(layer)
        stateLock.lock()
        previewLayers.removeAll { $0.0 == key || $0.1() == nil }
        previewLayers.append((key, { [weak layer] in layer }))
        stateLock.unlock()
    }

    fileprivate func detachPreviewLayer(_ layer: AVCaptureVideoPreviewLayer) {
        let key = ObjectIdentifier(layer)
        stateLock.lock()
        previewLayers.removeAll { $0.0 == key || $0.1() == nil }
        stateLock.unlock()
    }

    fileprivate func deliverFrame(_ frame: OpenPeachCameraFrame) {
        stateLock.lock()
        let currentOutputs = outputs
        previewLayers.removeAll { $0.1() == nil }
        let currentPreviews = previewLayers.compactMap { $0.1() }
        stateLock.unlock()
        let connection = AVCaptureConnection(mediaType: .video)
        for output in currentOutputs {
            if let videoOut = output as? AVCaptureVideoDataOutput {
                videoOut.receiveFrame(frame, connection: connection)
            }
        }
        for preview in currentPreviews {
            preview.receivePreviewFrame(frame)
        }
    }
}

public final class AVCaptureVideoPreviewLayer: CALayer, @unchecked Sendable {
    public var session: AVCaptureSession? {
        didSet {
            if oldValue !== session {
                oldValue?.detachPreviewLayer(self)
                session?.attachPreviewLayer(self)
            }
        }
    }
    public var videoGravity: AVLayerVideoGravity = .resizeAspectFill
    public private(set) var latestFrame: OpenPeachCameraFrame?
    public var isPreviewing: Bool { session?.isRunning ?? false }

    public init(session: AVCaptureSession) {
        self.session = session
        super.init()
        session.attachPreviewLayer(self)
        if let existing = OpenPeachCameraFeedBus.latestFrame, session.isRunning {
            receivePreviewFrame(existing)
        }
    }

    public override init() {
        super.init()
    }

    fileprivate func receivePreviewFrame(_ frame: OpenPeachCameraFrame) {
        self.latestFrame = frame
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
