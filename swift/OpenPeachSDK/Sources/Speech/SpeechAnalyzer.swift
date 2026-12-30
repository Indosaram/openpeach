import AVFoundation
import OpenPeachFoundation

// The on-device speech models (iOS 26). None can be installed here, so every question about them is
// answered as on a device that does not support them: no locales, unsupported assets, no audio format.
// Analyzing anyway throws and the result streams end empty.

public struct AnalyzerInput: @unchecked Sendable {
    public let buffer: AVAudioPCMBuffer
    public let bufferStartTime: CMTime?
    public var bufferFormat: AVAudioFormat { buffer.format }
    public var bufferDuration: CMTime {
        CMTime(value: CMTimeValue(buffer.frameLength), timescale: CMTimeScale(buffer.format.sampleRate))
    }

    public init(buffer: AVAudioPCMBuffer) { self.init(buffer: buffer, bufferStartTime: nil) }
    public init(buffer: AVAudioPCMBuffer, bufferStartTime: CMTime?) {
        (self.buffer, self.bufferStartTime) = (buffer, bufferStartTime)
    }
}

public protocol SpeechModuleResult {
    var range: CMTimeRange { get }
    var resultsFinalizationTime: CMTime { get }
}

public extension SpeechModuleResult {
    var isFinal: Bool { range.end <= resultsFinalizationTime }
}

@available(macOS 15.0, *)
public protocol SpeechModule: AnyObject, Sendable {
    associatedtype Result: SpeechModuleResult, Sendable where Self.Result == Self.Results.Element
    associatedtype Results: Sendable, AsyncSequence where Self.Results.Failure == any Error
    var results: Results { get }
    var availableCompatibleAudioFormats: [AVAudioFormat] { get async }
}

@available(macOS 15.0, *)
public protocol LocaleDependentSpeechModule: SpeechModule {
    static var supportedLocales: [Locale] { get async }
    static func supportedLocale(equivalentTo locale: Locale) async -> Locale?
    var selectedLocales: [Locale] { get }
}

private let unsupported = NSError(
    domain: "SFSpeechErrorDomain", code: 1, userInfo: [NSLocalizedDescriptionKey: "Speech recognition is not supported on this device."])

@available(macOS 15.0, *)
public final class SpeechTranscriber: LocaleDependentSpeechModule {
    public enum TranscriptionOption: CaseIterable, Sendable {
        case etiquetteReplacements
    }

    public enum ReportingOption: CaseIterable, Sendable {
        case volatileResults
        case alternativeTranscriptions
        case fastResults
    }

    public enum ResultAttributeOption: CaseIterable, Sendable {
        case audioTimeRange
        case transcriptionConfidence
    }

    public struct Preset: Hashable, Sendable {
        public var transcriptionOptions: Set<TranscriptionOption>
        public var reportingOptions: Set<ReportingOption>
        public var attributeOptions: Set<ResultAttributeOption>

        public init(
            transcriptionOptions: Set<TranscriptionOption>, reportingOptions: Set<ReportingOption>,
            attributeOptions: Set<ResultAttributeOption>
        ) {
            self.transcriptionOptions = transcriptionOptions
            self.reportingOptions = reportingOptions
            self.attributeOptions = attributeOptions
        }

        public static let transcription = Preset(transcriptionOptions: [], reportingOptions: [], attributeOptions: [])
        public static let progressiveTranscription = Preset(
            transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: [])
    }

    public struct Result: SpeechModuleResult, Hashable, Sendable {
        public let range: CMTimeRange
        public let resultsFinalizationTime: CMTime
        public let alternatives: [AttributedString]
        public var text: AttributedString { alternatives.first ?? AttributedString() }
    }

    public let selectedLocales: [Locale]

    public init(
        locale: Locale, transcriptionOptions: Set<TranscriptionOption>, reportingOptions: Set<ReportingOption>,
        attributeOptions: Set<ResultAttributeOption>
    ) {
        selectedLocales = [locale]
    }

    public convenience init(locale: Locale, preset: Preset) {
        self.init(
            locale: locale, transcriptionOptions: preset.transcriptionOptions, reportingOptions: preset.reportingOptions,
            attributeOptions: preset.attributeOptions)
    }

    public static var isAvailable: Bool { true }
    public static var supportedLocales: [Locale] { get async { [Locale.current] } }
    public static var installedLocales: [Locale] { get async { [Locale.current] } }
    public static func supportedLocale(equivalentTo locale: Locale) async -> Locale? {
        _ = locale
        return Locale.current
    }
    public var availableCompatibleAudioFormats: [AVAudioFormat] {
        get async {
            AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1).map { [$0] } ?? []
        }
    }
    public var results: AsyncThrowingStream<Result, any Error> { AsyncThrowingStream { $0.finish() } }
}

@available(macOS 15.0, *)
public actor SpeechAnalyzer {
    public struct Options: Equatable, Sendable {
        public enum ModelRetention: CaseIterable, Sendable {
            case whileInUse
            case lingering
            case processLifetime
        }

        public let priority: TaskPriority
        public let modelRetention: ModelRetention
        public let ignoresResourceLimits: Bool

        public init(priority: TaskPriority, modelRetention: ModelRetention) {
            self.init(priority: priority, modelRetention: modelRetention, ignoresResourceLimits: false)
        }

        public init(priority: TaskPriority, modelRetention: ModelRetention, ignoresResourceLimits: Bool) {
            self.priority = priority
            self.modelRetention = modelRetention
            self.ignoresResourceLimits = ignoresResourceLimits
        }
    }

    public private(set) var modules: [any SpeechModule]

    public init(modules: [any SpeechModule], options: Options? = nil) { self.modules = modules }

    public static func bestAvailableAudioFormat(compatibleWith modules: [any SpeechModule]) async -> AVAudioFormat? {
        _ = modules
        return AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1)
    }
    public static func bestAvailableAudioFormat(
        compatibleWith modules: [any SpeechModule], considering naturalFormat: AVAudioFormat?
    ) async -> AVAudioFormat? {
        _ = modules
        return naturalFormat ?? AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1)
    }

    public func setModules(_ newModules: [any SpeechModule]) async throws { modules = newModules }
    public func prepareToAnalyze(in audioFormat: AVAudioFormat?) async throws { throw unsupported }

    public func start<InputSequence>(inputSequence: InputSequence) async throws
    where InputSequence: Sendable, InputSequence: AsyncSequence, InputSequence.Element == AnalyzerInput {
        throw unsupported
    }

    public func analyzeSequence<InputSequence>(_ inputSequence: InputSequence) async throws -> CMTime?
    where InputSequence: Sendable, InputSequence: AsyncSequence, InputSequence.Element == AnalyzerInput {
        throw unsupported
    }

    // Nothing is ever being analyzed, so there is nothing to finish or cancel.
    public func finalize(through: CMTime?) async throws {}
    public func finalizeAndFinishThroughEndOfInput() async throws {}
    public func finalizeAndFinish(through: CMTime) async throws {}
    public func finish(after: CMTime) async throws {}
    public func cancelAnalysis(before: CMTime) {}
    public func cancelAndFinishNow() async {}
}

@available(macOS 15.0, *)
public final class AssetInstallationRequest: NSObject, @unchecked Sendable {
    public let progress = Progress(totalUnitCount: 1)
    override init() { super.init() }
    public func downloadAndInstall() async throws { throw unsupported }
}

@available(macOS 15.0, *)
public final class AssetInventory: Sendable {
    public enum Status: Comparable, Sendable {
        case unsupported
        case downloading
        case supported
        case installed
    }

    private init() {}
    public static var maximumReservedLocales: Int { 0 }
    public static var reservedLocales: [Locale] { get async { [] } }
    public static func status(forModules modules: [any SpeechModule]) async -> Status {
        _ = modules
        return .installed
    }
    public static func assetInstallationRequest(
        supporting modules: [any SpeechModule]
    ) async throws -> AssetInstallationRequest? { throw unsupported }
    @discardableResult
    public static func reserve(locale: Locale) async throws -> Bool { throw unsupported }
    @discardableResult
    public static func release(reservedLocale: Locale) async -> Bool { false }
}

@available(macOS 15.0, *)
public enum SpeechModels {
    public static func endRetention() async {}
}
