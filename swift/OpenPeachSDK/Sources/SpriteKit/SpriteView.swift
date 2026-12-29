import CoreGraphics
import Foundation
import SwiftUI
import UIKit

/// Clean-room SwiftUI `SpriteView` wrapping `SKView` via `UIViewRepresentable`.
public struct SpriteView: UIViewRepresentable {
    public struct DebugOptions: OptionSet, Equatable, Hashable, Sendable {
        public let rawValue: UInt

        public init(rawValue: UInt) {
            self.rawValue = rawValue
        }

        public static let showsFPS = DebugOptions(rawValue: 1 << 0)
        public static let showsDrawCount = DebugOptions(rawValue: 1 << 1)
        public static let showsNodeCount = DebugOptions(rawValue: 1 << 2)
        public static let showsQuadCount = DebugOptions(rawValue: 1 << 3)
        public static let showsPhysics = DebugOptions(rawValue: 1 << 4)
        public static let showsFields = DebugOptions(rawValue: 1 << 5)
    }

    public struct Options: OptionSet, Equatable, Hashable, Sendable {
        public let rawValue: UInt

        public init(rawValue: UInt) {
            self.rawValue = rawValue
        }

        public static let allowsTransparency = Options(rawValue: 1 << 0)
        public static let ignoresSiblingOrder = Options(rawValue: 1 << 1)
        public static let shouldCullNonVisibleNodes = Options(rawValue: 1 << 2)
    }

    public let scene: SKScene
    public let transition: SKTransition?
    public let isPaused: Bool
    public let preferredFramesPerSecond: Int
    public let options: Options
    public let debugOptions: DebugOptions
    public let shouldRender: (TimeInterval) -> Bool

    public init(
        scene: SKScene,
        transition: SKTransition? = nil,
        isPaused: Bool = false,
        preferredFramesPerSecond: Int = 60,
        options: SpriteView.Options = [.shouldCullNonVisibleNodes],
        debugOptions: SpriteView.DebugOptions = [],
        shouldRender: @escaping (TimeInterval) -> Bool = { _ in true }
    ) {
        self.scene = scene
        self.transition = transition
        self.isPaused = isPaused
        self.preferredFramesPerSecond = preferredFramesPerSecond
        self.options = options
        self.debugOptions = debugOptions
        self.shouldRender = shouldRender
    }

    @MainActor
    public func makeUIView(context: Context) -> SKView {
        _ = context
        let skView = SKView(frame: .zero)
        applyConfiguration(to: skView)
        if let transition {
            skView.presentScene(scene, transition: transition)
        } else {
            skView.presentScene(scene)
        }
        return skView
    }

    @MainActor
    public func updateUIView(_ uiView: SKView, context: Context) {
        _ = context
        applyConfiguration(to: uiView)
        if uiView.scene !== scene {
            if let transition {
                uiView.presentScene(scene, transition: transition)
            } else {
                uiView.presentScene(scene)
            }
        } else {
            uiView.syncSceneLayers()
        }
    }

    @MainActor
    private func applyConfiguration(to skView: SKView) {
        skView.isPaused = isPaused
        skView.preferredFramesPerSecond = preferredFramesPerSecond
        skView.allowsTransparency = options.contains(.allowsTransparency)
        skView.ignoresSiblingOrder = options.contains(.ignoresSiblingOrder)
        skView.shouldCullNonVisibleNodes = options.contains(.shouldCullNonVisibleNodes)
        skView.showsFPS = debugOptions.contains(.showsFPS)
        skView.showsDrawCount = debugOptions.contains(.showsDrawCount)
        skView.showsNodeCount = debugOptions.contains(.showsNodeCount)
        skView.showsQuadCount = debugOptions.contains(.showsQuadCount)
        skView.showsPhysics = debugOptions.contains(.showsPhysics)
        skView.showsFields = debugOptions.contains(.showsFields)
        skView.shouldRenderCallback = shouldRender
    }
}
