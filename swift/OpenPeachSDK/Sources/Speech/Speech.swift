// Clean-room Speech framework shim for OpenPeachSDK (host + wasm32).

import AVFoundation
import Foundation

public enum SFSpeechRecognizerAuthorizationStatus: Int, Equatable, Hashable, Sendable {
    case notDetermined = 0
    case denied = 1
    case restricted = 2
    case authorized = 3
}

public enum SFSpeechRecognitionTaskHint: Int, Equatable, Hashable, Sendable {
    case unspecified = 0
    case dictation = 1
    case search = 2
    case confirmation = 3
}

public final class SFTranscription: @unchecked Sendable {
    public let formattedString: String

    public init(formattedString: String = "") {
        self.formattedString = formattedString
    }
}

public final class SFSpeechRecognitionResult: @unchecked Sendable {
    public let bestTranscription: SFTranscription
    public let transcriptions: [SFTranscription]
    public let isFinal: Bool

    public init(bestTranscription: SFTranscription = SFTranscription(), isFinal: Bool = true) {
        self.bestTranscription = bestTranscription
        self.transcriptions = [bestTranscription]
        self.isFinal = isFinal
    }
}

open class SFSpeechRecognitionRequest: @unchecked Sendable {
    public var shouldReportPartialResults: Bool = true
    public var taskHint: SFSpeechRecognitionTaskHint = .unspecified
    public var addsPunctuation: Bool = false
    public var requiresOnDeviceRecognition: Bool = false

    public init() {}
}

public final class SFSpeechAudioBufferRecognitionRequest: SFSpeechRecognitionRequest, @unchecked Sendable {
    public override init() {
        super.init()
    }

    public func append(_ audioPCMBuffer: AVAudioPCMBuffer) {
        _ = audioPCMBuffer
    }

    public func endAudio() {}
}

public final class SFSpeechRecognitionTask: @unchecked Sendable {
    public private(set) var isCancelled: Bool = false
    public private(set) var isFinishing: Bool = false

    public init() {}

    public func cancel() {
        isCancelled = true
    }

    public func finish() {
        isFinishing = true
    }
}

public final class SFSpeechRecognizer: @unchecked Sendable {
    public let locale: Locale
    public var isAvailable: Bool = true

    public init?(locale: Locale = .current) {
        self.locale = locale
    }

    public static func authorizationStatus() -> SFSpeechRecognizerAuthorizationStatus {
        .authorized
    }

    public static func requestAuthorization(_ handler: @escaping @Sendable (SFSpeechRecognizerAuthorizationStatus) -> Void) {
        handler(.authorized)
    }

    @discardableResult
    public func recognitionTask(
        with request: SFSpeechRecognitionRequest,
        resultHandler: @escaping @Sendable (SFSpeechRecognitionResult?, (any Error)?) -> Void
    ) -> SFSpeechRecognitionTask {
        _ = (request, resultHandler)
        return SFSpeechRecognitionTask()
    }
}
