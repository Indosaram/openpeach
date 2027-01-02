import Foundation
import Testing

import AudioToolbox
@testable import AudioUnit
@testable import CoreAudio
@testable import CoreAudioTypes
@testable import CoreLocationUI
@testable import IOSurface
@testable import JavaScriptCore
@testable import LinkPresentation
@testable import PencilKit
@testable import SwiftUICore
@testable import TipKit

@Suite("Interface and media framework wave", .serialized)
struct InterfaceAndMediaWaveTests {
    // MARK: - IOSurface

    @Test("IOSurface CPU byte buffer alloc/write/read round-trip")
    func ioSurfaceByteRoundTrip() throws {
        let surface = IOSurface(width: 4, height: 3, bytesPerElement: 4)
        #expect(surface.allocationSize == 4 * 3 * 4)
        try surface.withUnsafeMutableBytes { buf in
            let p = buf.baseAddress!.assumingMemoryBound(to: UInt8.self)
            for i in 0..<buf.count {
                p[i] = UInt8(i % 251)
            }
        }
        try surface.withUnsafeMutableBytes { buf in
            let p = buf.baseAddress!.assumingMemoryBound(to: UInt8.self)
            for i in 0..<buf.count {
                #expect(p[i] == UInt8(i % 251))
            }
        }
    }

    // MARK: - JavaScriptCore

    @Test("JSContext.evaluateScript throws noEngine instead of returning nil")
    func jsContextThrowsNoEngine() {
        let context = JSContext()
        #expect(throws: JSContextError.noEngine) {
            try context.evaluateScript("1 + 1")
        }
    }

    // MARK: - LinkPresentation

    @Test("LPLinkMetadata is a typed value and the provider throws honestly")
    func linkPresentationMetadata() async {
        let metadata = LPLinkMetadata()
        metadata.title = "OpenPeach"
        metadata.url = URL(string: "https://openpeach.example/post")
        metadata.originalURL = URL(string: "https://openpeach.example/post?utm=1")
        #expect(metadata.title == "OpenPeach")
        #expect(metadata.url?.absoluteString == "https://openpeach.example/post")
        #expect(metadata.originalURL?.absoluteString == "https://openpeach.example/post?utm=1")

        let provider = LPLinkMetadataProvider()
        await #expect(throws: LPError.metadataFetchFailed) {
            try await provider.startFetchingMetadata(for: URL(string: "https://openpeach.example")!)
        }
    }

    // MARK: - PencilKit

    @Test("PKDrawing stroke model append, query and bounds")
    func pencilKitStrokeModel() {
        let drawing = PKDrawing()
        #expect(drawing.strokes.isEmpty)
        #expect(drawing.bounds == .null)

        let stroke = PKStroke(points: [
            PKStrokePoint(location: CGPoint(x: 10, y: 20), timeOffset: 0, force: 0.5, azimuth: 1),
            PKStrokePoint(location: CGPoint(x: 30, y: 40), timeOffset: 0.016, force: 1, azimuth: 2),
        ])
        drawing.append(stroke)

        #expect(drawing.strokes.count == 1)
        #expect(drawing.strokes[0] == stroke)
        #expect(drawing.strokes[0].points[0].location == CGPoint(x: 10, y: 20))
        #expect(drawing.strokes[0].points[0].force == 0.5)
        #expect(drawing.strokes[0].points[1].azimuth == 2)
        #expect(drawing.bounds.contains(CGPoint(x: 20, y: 30)))
        #expect(!drawing.bounds.contains(CGPoint(x: 100, y: 100)))
    }

    // MARK: - SwiftUICore

    @Test("SwiftUICore re-export resolves the SwiftUI runtime")
    func swiftUICoreReExport() {
        let view = SwiftUICore.Text("hello")
        #expect(type(of: view) == SwiftUICore.Text.self)
    }

    // MARK: - TipKit

    @Test("TipStore shows a tip until invalidated, then persists the invalidation")
    func tipKitDisplayState() async {
        struct WelcomeTip: Tip {
            let title = "Welcome"
            let message: String? = nil
            let id = "tests.welcome.tip"
        }
        let tip = WelcomeTip()
        let store = TipStore.shared
        #expect(await store.shouldDisplay(tip))
        await store.invalidate(tip)
        #expect(await store.shouldDisplay(tip) == false)
        #expect(await store.shouldDisplay(tip) == false)
    }

    // MARK: - CoreLocationUI

    @Test("CoreLocationUI surface documents the one-shot location button contract")
    func coreLocationUISurface() {
        #expect(CoreLocationUISurface.summary == "CLLocationButton requests one-shot location")
    }

    // MARK: - AudioUnit

    @Test("AUAudioUnit carries its component description and empty bus arrays")
    func audioUnitComponentModel() throws {
        let description = AudioComponentDescription(
            componentType: 0x61756678, // 'aufx'
            componentSubType: 0x646C6179, // 'dlay'
            componentManufacturer: 0x6170706C, // 'appl'
            componentFlags: 0,
            componentFlagsMask: 0
        )
        let unit = try AUAudioUnit(componentDescription: description)
        #expect(unit.componentDescription == description)
        #expect(unit.inputBusses.count == 0)
        #expect(unit.outputBusses.count == 0)
    }

    @Test("AudioUnitRenderActionFlags keep Apple's bit positions")
    func audioUnitRenderFlags() {
        #expect(AudioUnitRenderActionFlags.preRender.rawValue == 1 << 1)
        #expect(AudioUnitRenderActionFlags.postRender.rawValue == 1 << 2)
    }

    // MARK: - CoreAudio

    @Test("AudioStreamBasicDescription value round-trip through the CoreAudio alias")
    func coreAudioASBD() {
        var asbd = CoreAudio.AudioStreamBasicDescription()
        asbd.sampleRate = 48000
        asbd.channelsPerFrame = 2
        asbd.bitsPerChannel = 24
        let copy = asbd
        #expect(copy == asbd)
        #expect(copy.sampleRate == 48000)
        #expect(copy.channelsPerFrame == 2)
        #expect(copy.bitsPerChannel == 24)
    }

    @Test("AudioTimeStamp stores sample and host time")
    func coreAudioTimeStamp() {
        let ts = AudioTimeStamp(sampleTime: 1024.5, hostTime: 42)
        #expect(ts.sampleTime == 1024.5)
        #expect(ts.hostTime == 42)
        #expect(ts == AudioTimeStamp(sampleTime: 1024.5, hostTime: 42))
    }

    // MARK: - CoreAudioTypes

    @Test("CoreAudioTypes audio value types and format FourCC values")
    func coreAudioTypesValues() {
        let range = AudioValueRange(minimum: 0.5, maximum: 2.0)
        #expect(range.minimum == 0.5)
        #expect(range.maximum == 2.0)

        let buffer = AudioBuffer(numberChannels: 2, dataByteSize: 4096)
        #expect(buffer.numberChannels == 2)
        #expect(buffer.dataByteSize == 4096)

        let layout = AudioChannelLayout(tag: 101, bitmap: 0x3, numberChannelDescriptions: 2)
        #expect(layout.tag == 101)
        #expect(layout.bitmap == 0x3)
        #expect(layout.numberChannelDescriptions == 2)

        // FourCC values as published in Apple's Core Audio headers.
        #expect(AudioFormatID.linearPCM.rawValue == 0x6C70636D) // 'lpcm'
        #expect(AudioFormatID.aac.rawValue == 0x61616320)       // 'aac '
        #expect(AudioFormatID.appleLossless.rawValue == 0x616C6163) // 'alac'
    }
}
