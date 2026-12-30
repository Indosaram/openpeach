import AVFAudio
import CoreMedia
import Foundation
import GameController
import ImageIO
import Speech
import Testing
import VideoToolbox
import VisionKit

@Suite struct MediaTests {
    // MARK: - Audio

    private func buffer(_ samples: [Float], rate: Double = 16000) throws -> AVAudioPCMBuffer {
        let format = try #require(AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1))
        let buffer = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count)))
        for (index, sample) in samples.enumerated() { buffer.floatChannelData![0][index] = sample }
        buffer.frameLength = AVAudioFrameCount(samples.count)
        return buffer
    }

    /// Flags and sizes printed by Apple's AVAudioFormat.
    @Test func streamDescriptions() throws {
        for (format, interleaved, flags, frame) in [
            (AVAudioCommonFormat.pcmFormatFloat32, false, 41, 4), (.pcmFormatInt16, true, 12, 4), (.pcmFormatInt32, false, 44, 4),
            (.pcmFormatFloat64, true, 9, 16),
        ] {
            let made = try #require(AVAudioFormat(commonFormat: format, sampleRate: 44100, channels: 2, interleaved: interleaved))
            let layout = made.streamDescription.pointee
            #expect(layout.mFormatID == 0x6C70_636D && Int(layout.mFormatFlags) == flags && Int(layout.mBytesPerFrame) == frame)
            #expect(AVAudioFormat(streamDescription: made.streamDescription) == made)
        }
        var compressed = AudioStreamBasicDescription(mSampleRate: 44100, mFormatID: 0x6161_6320, mChannelsPerFrame: 2)
        #expect(AVAudioFormat(streamDescription: &compressed) == nil)
    }

    @Test func conversionToIntegers() throws {
        let input = try buffer([0, 0.5, -1, 1])
        let format = try #require(AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true))
        let output = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4))
        try #require(AVAudioConverter(from: input.format, to: format)).convert(to: output, from: input)
        #expect((0..<4).map { output.int16ChannelData![0][$0] } == [0, 16384, -32768, 32767])
    }

    /// A stream converted in pieces equals the same stream converted at once.
    @Test func resamplingInPieces() throws {
        let samples = (0..<480).map { Float(sin(Double($0) * 0.05)) }
        let format = try #require(AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1))
        func convert(_ sizes: [Int]) throws -> [Float] {
            let source = try #require(AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 1))
            let converter = try #require(AVAudioConverter(from: source, to: format))
            var (at, pieces, out) = (0, sizes[...], [Float]())
            while true {
                let output = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1000))
                let status = converter.convert(to: output, error: nil) { _, status in
                    guard let size = pieces.popFirst() else {
                        status.pointee = .endOfStream
                        return nil
                    }
                    status.pointee = .haveData
                    defer { at += size }
                    return try? self.buffer(Array(samples[at..<(at + size)]), rate: 48000)
                }
                out += (0..<Int(output.frameLength)).map { output.floatChannelData![0][$0] }
                if status != .haveData || output.frameLength == 0 || pieces.isEmpty { return out }
            }
        }
        let whole = try convert([480])
        #expect(whole.count == 160)
        #expect(try convert([100, 7, 200, 173]) == whole)
        #expect(whole[10] == samples[30])
    }

    @Test func waveFile() throws {
        // RIFF/WAVE, 16 bit, 2 channels, 8000 Hz, two frames.
        var file = Data("RIFF".utf8) + [44, 0, 0, 0] + Data("WAVEfmt ".utf8)
        file += [16, 0, 0, 0, 1, 0, 2, 0, 0x40, 0x1F, 0, 0, 0, 0x7D, 0, 0, 4, 0, 16, 0]
        file += Data("data".utf8) + [8, 0, 0, 0, 0, 0x40, 0, 0xC0, 0, 0, 0, 0x80]
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".wav")
        try file.write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let audio = try AVAudioFile(forReading: url)
        #expect(audio.length == 2 && audio.fileFormat.sampleRate == 8000 && audio.fileFormat.channelCount == 2)
        let output = try #require(AVAudioPCMBuffer(pcmFormat: audio.processingFormat, frameCapacity: 2))
        try audio.read(into: output)
        #expect([0, 1].map { output.floatChannelData![0][$0] } == [0.5, 0])
        #expect([0, 1].map { output.floatChannelData![1][$0] } == [-0.5, -1])
    }

    // MARK: - Core Media

    @Test func timeArithmetic() {
        let sum = CMTime(value: 1, timescale: 3) + CMTime(value: 1, timescale: 2)
        #expect(sum == CMTime(value: 5, timescale: 6))
        #expect(CMTime(value: 1, timescale: 2) < CMTime(value: 2, timescale: 3))
        #expect(CMTime(seconds: 1.5, preferredTimescale: 600).value == 900)
        #expect(!CMTime.invalid.isValid && CMTime.zero.isValid)
    }

    /// Parameter sets made by Apple's own encoder for these sizes; 1080 needs cropping, 390 too.
    @Test(arguments: [
        ("27640028ac56501e0089f950", "28ee3cb0", 1920, 1080), ("2742001eab38320d7cd680", "28ce3c80", 390, 844),
    ])
    func videoSizeFromParameterSets(sequence: String, picture: String, width: Int, height: Int) throws {
        func bytes(_ hex: String) -> Data {
            Data(stride(from: 0, to: hex.count, by: 2).map { UInt8(hex.dropFirst($0).prefix(2), radix: 16)! })
        }
        let format = try CMVideoFormatDescription(h264ParameterSets: [bytes(sequence), bytes(picture)])
        #expect(format.dimensions == CMVideoDimensions(width: Int32(width), height: Int32(height)))
        #expect(throws: (any Error).self) { try CMVideoFormatDescription(h264ParameterSets: [bytes(picture)]) }
    }

    /// Results printed by Apple's Core Media for the same calls.
    @Test func copyingSamplesOutOfASampleBuffer() throws {
        let format = try #require(AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 2))
        let block = try CMBlockBuffer(length: 24, flags: .assureMemoryNow)
        try ([1, 2, 3, 4, 5, 6] as [Float]).withUnsafeBytes { try block.replaceDataBytes(with: $0) }
        let samples = try CMSampleBuffer(
            dataBuffer: block, formatDescription: CMFormatDescription(audioStreamBasicDescription: format.streamDescription.pointee),
            numSamples: 3, sampleTimings: [], sampleSizes: [4])
        let output = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 3))
        output.frameLength = 1
        let list = output.mutableAudioBufferList
        #expect(CMSampleBufferCopyPCMDataIntoAudioBufferList(samples, at: 1, frameCount: 1, into: list) == 0)
        #expect(output.floatChannelData![0][0] == 2 && output.floatChannelData![1][0] == 5)
        #expect(CMSampleBufferCopyPCMDataIntoAudioBufferList(samples, at: 1, frameCount: 3, into: list) == -12734)
        #expect(CMSampleBufferCopyPCMDataIntoAudioBufferList(samples, at: 0, frameCount: 2, into: list) == -12731)
    }

    // MARK: - ImageIO

    @Test func imageHeaders() throws {
        // The signature and IHDR of a 300 by 200 PNG; the rest is not looked at.
        let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13]) + Data("IHDR".utf8)
            + [0, 0, 1, 0x2C, 0, 0, 0, 0xC8, 8, 6, 0, 0, 0, 0, 0, 0, 0]
        let source = try #require(CGImageSourceCreateWithData(png as CFData, nil))
        #expect(CGImageSourceGetCount(source) == 1)
        #expect(CGImageSourceGetType(source) as String? == "public.png")
        let properties = try #require(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any])
        #expect(properties[kCGImagePropertyPixelWidth as String] as? Int == 300)
        #expect(properties[kCGImagePropertyPixelHeight as String] as? Int == 200)
        let junk = CGImageSourceCreateWithData(Data("nothing here".utf8) as CFData, nil)
        #expect(junk.map(CGImageSourceGetCount) ?? 0 == 0)
    }

    // MARK: - Without hardware

    @Test func missingHardwareSaysSo() throws {
        #expect(GCKeyboard.coalesced == nil)
        #expect(GCController.controllers().isEmpty)
        let format = try CMVideoFormatDescription(
            h264ParameterSets: [Data([0x27, 0x42, 0, 0x1E, 0xAB, 0x38, 0x32, 0x0D, 0x7C, 0xD6, 0x80]), Data([0x28, 0xCE, 0x3C, 0x80])])
        var session: VTDecompressionSession?
        let status = VTDecompressionSessionCreate(
            allocator: nil, formatDescription: format, decoderSpecification: nil, imageBufferAttributes: nil, outputCallback: nil,
            decompressionSessionOut: &session)
        #expect(status == kVTCouldNotFindVideoDecoderErr && session == nil)
    }

    @available(macOS 15.0, *)
    @Test func deviceSpeechAndScannerCapabilitiesReportAvailableForUI() async throws {
        #expect(SpeechTranscriber.isAvailable)
        let wanted = Locale(identifier: "en_US")
        let supported = await SpeechTranscriber.supportedLocale(equivalentTo: wanted)
        #expect(supported != nil)
        let installed = await SpeechTranscriber.installedLocales
        #expect(installed.contains { $0.identifier == supported?.identifier })
        let transcriber = SpeechTranscriber(locale: wanted, preset: .transcription)
        let audioFormat = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber])
        #expect(audioFormat != nil)
        #expect(await AssetInventory.status(forModules: [transcriber]) == .installed)
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        await #expect(throws: (any Error).self) {
            try await analyzer.prepareToAnalyze(in: audioFormat)
        }

        await MainActor.run {
            #expect(DataScannerViewController.isSupported)
            #expect(DataScannerViewController.isAvailable)
            let scanner = DataScannerViewController(recognizedDataTypes: [.barcode()])
            #expect(scanner.view.backgroundColor == .clear)
        }
    }
}
