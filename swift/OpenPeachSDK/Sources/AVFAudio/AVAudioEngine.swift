import OpenPeachFoundation

// A browser page has no audio input the app may tap, so the engine behaves as on a device without
// one: the input node reports 0 Hz and no channels, and starting to listen fails.

public typealias AVAudioNodeBus = Int
public typealias AVAudioNodeTapBlock = @Sendable (AVAudioPCMBuffer, AVAudioTime) -> Void

public extension Notification.Name {
    static let AVAudioEngineConfigurationChange = Notification.Name("AVAudioEngineConfigurationChangeNotification")
}

open class AVAudioNode: NSObject, @unchecked Sendable {
    override init() { super.init() }

    public func inputFormat(forBus bus: AVAudioNodeBus) -> AVAudioFormat { AVAudioFormat() }
    public func outputFormat(forBus bus: AVAudioNodeBus) -> AVAudioFormat { AVAudioFormat() }

    fileprivate var taps: Set<AVAudioNodeBus> = []

    public func installTap(
        onBus bus: AVAudioNodeBus, bufferSize: AVAudioFrameCount, format: AVAudioFormat?,
        block tapBlock: @escaping AVAudioNodeTapBlock
    ) {
        // Without hardware no buffer ever arrives; the tap only makes the engine need the input.
        taps.insert(bus)
    }

    public func removeTap(onBus bus: AVAudioNodeBus) { taps.remove(bus) }
}

public final class AVAudioInputNode: AVAudioNode, @unchecked Sendable {}
public final class AVAudioOutputNode: AVAudioNode, @unchecked Sendable {}

public final class AVAudioEngine: NSObject, @unchecked Sendable {
    public let inputNode = AVAudioInputNode()
    public let outputNode = AVAudioOutputNode()
    public private(set) var isRunning = false

    public override init() { super.init() }

    public func prepare() {}

    public func start() throws {
        // kAudioUnitErr_FailedInitialization (AUComponent.h), what the engine throws without an input.
        guard inputNode.taps.isEmpty else { throw NSError(domain: "com.apple.coreaudio.avfaudio", code: -10875) }
        isRunning = true
    }

    public func pause() { isRunning = false }
    public func stop() { isRunning = false }
    public func reset() {}
}
