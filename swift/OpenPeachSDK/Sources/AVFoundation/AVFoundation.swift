@_exported import OpenPeachFoundation
#if os(WASI)
import WASILibc
#endif

// MARK: - OpenPeachAudioBridge

public enum OpenPeachAudioBridge {
    public static let hostChannelPath = "/.openpeach_host/audio_cmd"
    public nonisolated(unsafe) static var testHandler: (@Sendable (String) -> Void)? = nil

    public static func send(_ json: String) {
        if let handler = testHandler {
            handler(json)
            return
        }
        #if os(WASI)
        let bytes = Array(json.utf8)
        let fd = hostChannelPath.withCString { cPath in
            WASILibc.open(cPath, WASILibc.O_RDWR)
        }
        guard fd >= 0 else { return }
        defer { _ = WASILibc.close(fd) }
        bytes.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return }
            var total = 0
            while total < bytes.count {
                let n = WASILibc.write(fd, base.advanced(by: total), bytes.count - total)
                if n <= 0 { break }
                total += n
            }
        }
        #endif
    }

    internal static func escapeJSON(_ value: String) -> String {
        value
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
    }

    public static func playEffect(_ name: String, volume: Double = 0.75, pitch: Double = 1.0) {
        let escaped = escapeJSON(name)
        send("{\"op\":\"sfx\",\"name\":\"\(escaped)\",\"volume\":\(volume),\"pitch\":\(pitch)}")
    }

    public static func playTone(
        frequency: Double,
        duration: Double = 0.14,
        waveform: String = "triangle",
        volume: Double = 0.5
    ) {
        let escaped = escapeJSON(waveform)
        send("{\"op\":\"tone\",\"freq\":\(frequency),\"duration\":\(duration),\"wave\":\"\(escaped)\",\"volume\":\(volume)}")
    }
}

// MARK: - AVAudioSession Notifications & Keys

public let AVAudioSessionInterruptionTypeKey: String = "AVAudioSessionInterruptionTypeKey"
public let AVAudioSessionInterruptionOptionKey: String = "AVAudioSessionInterruptionOptionKey"

// MARK: - AVAudioSession

public final class AVAudioSession: @unchecked Sendable {
    public static let interruptionNotification = Notification.Name("AVAudioSessionInterruptionNotification")
    public static let routeChangeNotification = Notification.Name("AVAudioSessionRouteChangeNotification")

    public struct Category: RawRepresentable, Equatable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }

        public static let ambient = Category(rawValue: "AVAudioSessionCategoryAmbient")
        public static let soloAmbient = Category(rawValue: "AVAudioSessionCategorySoloAmbient")
        public static let playback = Category(rawValue: "AVAudioSessionCategoryPlayback")
        public static let record = Category(rawValue: "AVAudioSessionCategoryRecord")
        public static let playAndRecord = Category(rawValue: "AVAudioSessionCategoryPlayAndRecord")
        public static let multiRoute = Category(rawValue: "AVAudioSessionCategoryMultiRoute")
    }

    public struct Mode: RawRepresentable, Equatable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }

        public static let `default` = Mode(rawValue: "AVAudioSessionModeDefault")
        public static let voiceChat = Mode(rawValue: "AVAudioSessionModeVoiceChat")
        public static let spokenAudio = Mode(rawValue: "AVAudioSessionModeSpokenAudio")
        public static let moviePlayback = Mode(rawValue: "AVAudioSessionModeMoviePlayback")
        public static let measurement = Mode(rawValue: "AVAudioSessionModeMeasurement")
    }

    public struct CategoryOptions: OptionSet, Sendable {
        public let rawValue: UInt
        public init(rawValue: UInt) { self.rawValue = rawValue }

        public static let mixWithOthers = CategoryOptions(rawValue: 1 << 0)
        public static let duckOthers = CategoryOptions(rawValue: 1 << 1)
        public static let allowBluetooth = CategoryOptions(rawValue: 1 << 2)
        public static let defaultToSpeaker = CategoryOptions(rawValue: 1 << 3)
        public static let interruptSpokenAudioAndMixWithOthers = CategoryOptions(rawValue: 1 << 4)
        public static let allowBluetoothA2DP = CategoryOptions(rawValue: 1 << 5)
        public static let allowAirPlay = CategoryOptions(rawValue: 1 << 6)
    }

    public struct SetActiveOptions: OptionSet, Sendable {
        public let rawValue: UInt
        public init(rawValue: UInt) { self.rawValue = rawValue }

        public static let notifyOthersOnDeactivation = SetActiveOptions(rawValue: 1 << 0)
    }

    public enum InterruptionType: UInt, Equatable, Sendable {
        case ended = 0
        case began = 1
    }

    public struct InterruptionOptions: OptionSet, Sendable {
        public let rawValue: UInt
        public init(rawValue: UInt) { self.rawValue = rawValue }

        public static let shouldResume = InterruptionOptions(rawValue: 1 << 0)
    }

    private static let shared = AVAudioSession()

    public private(set) var category: Category = .soloAmbient
    public private(set) var mode: Mode = .default
    public private(set) var categoryOptions: CategoryOptions = []
    public private(set) var isActive: Bool = false

    private init() {}

    public static func sharedInstance() -> AVAudioSession {
        shared
    }

    public func setCategory(
        _ category: Category,
        mode: Mode = .default,
        options: CategoryOptions = []
    ) throws {
        self.category = category
        self.mode = mode
        self.categoryOptions = options
    }

    public func setCategory(_ category: Category, options: CategoryOptions) throws {
        self.category = category
        self.categoryOptions = options
    }

    public func setActive(_ active: Bool, options: SetActiveOptions = []) throws {
        self.isActive = active
        _ = options
    }
}

// MARK: - AVAudioPlayer

public protocol AVAudioPlayerDelegate: AnyObject {
    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool)
    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: (any Error)?)
}

public extension AVAudioPlayerDelegate {
    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {}
    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: (any Error)?) {}
}

public final class AVAudioPlayer: @unchecked Sendable {
    public let url: URL?
    public let data: Data?
    public weak var delegate: (any AVAudioPlayerDelegate)?
    public var numberOfLoops: Int = 0
    public var volume: Float = 1.0
    public var rate: Float = 1.0
    public var enableRate: Bool = false
    public var currentTime: TimeInterval = 0
    public private(set) var duration: TimeInterval = 1.0
    public private(set) var isPlaying: Bool = false

    public init(contentsOf url: URL) throws {
        self.url = url
        self.data = nil
    }

    public init(data: Data) throws {
        self.url = nil
        self.data = data
    }

    public init(data: Data, fileTypeHint utiString: String?) throws {
        self.url = nil
        self.data = data
        _ = utiString
    }

    @discardableResult
    public func prepareToPlay() -> Bool {
        true
    }

    @discardableResult
    public func play() -> Bool {
        isPlaying = true
        let name = OpenPeachAudioBridge.escapeJSON(url?.lastPathComponent ?? "buffer")
        OpenPeachAudioBridge.send("{\"op\":\"play\",\"name\":\"\(name)\",\"volume\":\(Double(volume))}")
        return true
    }

    public func pause() {
        isPlaying = false
        let name = OpenPeachAudioBridge.escapeJSON(url?.lastPathComponent ?? "buffer")
        OpenPeachAudioBridge.send("{\"op\":\"pause\",\"name\":\"\(name)\"}")
    }

    public func stop() {
        isPlaying = false
        currentTime = 0
        let name = OpenPeachAudioBridge.escapeJSON(url?.lastPathComponent ?? "buffer")
        OpenPeachAudioBridge.send("{\"op\":\"stop\",\"name\":\"\(name)\"}")
    }
}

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

// MARK: - AVAudioApplication & AVAudioEngine

public final class AVAudioApplication: @unchecked Sendable {
    public enum recordPermission: Int, Equatable, Hashable, Sendable {
        case undetermined = 0
        case denied = 1
        case granted = 2
    }

    public static let shared = AVAudioApplication()
    public var recordPermission: recordPermission = .granted

    public static func requestRecordPermission(completionHandler response: @escaping @Sendable (Bool) -> Void) {
        response(true)
    }

    public static func requestRecordPermission() async -> Bool {
        true
    }
}

public final class AVAudioFormat: @unchecked Sendable {
    public let sampleRate: Double
    public let channelCount: UInt32

    public init(sampleRate: Double = 44100, channelCount: UInt32 = 1) {
        self.sampleRate = sampleRate
        self.channelCount = channelCount
    }
}

public final class AVAudioPCMBuffer: @unchecked Sendable {
    public let format: AVAudioFormat
    public var frameLength: UInt32

    public init(pcmFormat format: AVAudioFormat = AVAudioFormat(), frameCapacity: UInt32 = 0) {
        self.format = format
        self.frameLength = frameCapacity
    }
}

public final class AVAudioTime: @unchecked Sendable {
    public init() {}
}

public typealias AVAudioNodeBus = Int
public typealias AVAudioFrameCount = UInt32
public typealias AVAudioNodeTapBlock = @Sendable (AVAudioPCMBuffer, AVAudioTime) -> Void

public final class AVAudioInputNode: @unchecked Sendable {
    public init() {}

    public func outputFormat(forBus bus: AVAudioNodeBus) -> AVAudioFormat {
        _ = bus
        return AVAudioFormat()
    }

    public func installTap(
        onBus bus: AVAudioNodeBus,
        bufferSize: AVAudioFrameCount,
        format: AVAudioFormat?,
        block tapBlock: @escaping AVAudioNodeTapBlock
    ) {
        _ = (bus, bufferSize, format, tapBlock)
    }

    public func removeTap(onBus bus: AVAudioNodeBus) {
        _ = bus
    }
}

public final class AVAudioEngine: @unchecked Sendable {
    public let inputNode = AVAudioInputNode()
    public private(set) var isRunning: Bool = false

    public init() {}

    public func prepare() {}

    public func start() throws {
        isRunning = true
    }

    public func stop() {
        isRunning = false
    }

    public func pause() {
        isRunning = false
    }

    public func reset() {
        isRunning = false
    }
}
