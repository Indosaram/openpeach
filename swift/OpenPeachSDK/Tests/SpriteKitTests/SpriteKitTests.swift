import CoreGraphics
import Foundation
import QuartzCore
import SpriteKit
import SwiftUI
import Testing
import UIKit

@MainActor
private final class LifecycleTestScene: SKScene {
    var didMoveCount = 0
    var willMoveCount = 0
    var events: [String] = []
    var lastTouchPoint: CGPoint?

    override func didMove(to view: SKView) {
        didMoveCount += 1
    }

    override func willMove(from view: SKView) {
        willMoveCount += 1
    }

    override func update(_ currentTime: TimeInterval) {
        events.append("update")
    }

    override func didEvaluateActions() {
        events.append("didEvaluateActions")
    }

    override func didSimulatePhysics() {
        events.append("didSimulatePhysics")
    }

    override func didFinishUpdate() {
        events.append("didFinishUpdate")
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        if let first = touches.first {
            lastTouchPoint = first.location(in: self)
        }
    }
}

@MainActor
private final class RecordingContactDelegate: SKPhysicsContactDelegate {
    var beganContacts: [SKPhysicsContact] = []
    var endedContacts: [SKPhysicsContact] = []

    func didBegin(_ contact: SKPhysicsContact) {
        beganContacts.append(contact)
    }

    func didEnd(_ contact: SKPhysicsContact) {
        endedContacts.append(contact)
    }
}

@Suite("SpriteKit", .serialized)
struct SpriteKitTests {
    // MARK: - Node Hierarchy & Search

    @Test("SKNode hierarchy, name queries, enumeration, userData, and hit testing")
    @MainActor
    func nodeHierarchyAndHitTesting() {
        let root = SKScene(size: CGSize(width: 400, height: 600))
        let group = SKNode()
        group.name = "world"
        group.position = CGPoint(x: 100, y: 100)
        root.addChild(group)

        let back = SKSpriteNode(color: SKColor.blue, size: CGSize(width: 80, height: 80))
        back.name = "enemy_1"
        back.position = CGPoint(x: 0, y: 0)
        back.zPosition = 1
        back.userData = ["hp": 100]
        group.addChild(back)

        let front = SKSpriteNode(color: SKColor.red, size: CGSize(width: 60, height: 60))
        front.name = "enemy_2"
        front.position = CGPoint(x: 10, y: 10)
        front.zPosition = 5
        front.setScale(2.0)
        group.addChild(front)

        #expect(back.parent === group)
        #expect(back.scene === root)
        #expect(group.children.count == 2)
        #expect(back.userData?["hp"] as? Int == 100)
        #expect(front.xScale == 2.0)
        #expect(front.yScale == 2.0)

        // Exact, path, recursive, and wildcard lookups
        #expect(root.childNode(withName: "world") === group)
        #expect(root.childNode(withName: "world/enemy_1") === back)
        #expect(root.childNode(withName: "//enemy_2") === front)

        var matchedNames: [String] = []
        root.enumerateChildNodes(withName: "//enemy_*") { node, _ in
            if let name = node.name { matchedNames.append(name) }
        }
        #expect(matchedNames == ["enemy_1", "enemy_2"])

        // Stop flag halts enumeration
        var stoppedCount = 0
        root.enumerateChildNodes(withName: "//enemy_*") { _, stop in
            stoppedCount += 1
            stop.pointee = ObjCBool(true)
        }
        #expect(stoppedCount == 1)

        // Frame & contains
        #expect(back.frame == CGRect(x: -40, y: -40, width: 80, height: 80))
        #expect(back.contains(CGPoint(x: 0, y: 0)))
        #expect(!back.contains(CGPoint(x: 100, y: 100)))

        // nodes(at:) returns hits sorted front-to-back by zPosition
        let hits = root.nodes(at: CGPoint(x: 105, y: 105))
        #expect(hits.count == 2)
        #expect(hits.first === front)
        #expect(hits.last === back)

        // Removal
        back.removeFromParent()
        #expect(back.parent == nil)
        #expect(group.children.count == 1)
        group.removeAllChildren()
        #expect(group.children.isEmpty)
    }

    // MARK: - Visual Node Types

    @Test("SKSpriteNode, SKShapeNode, and SKLabelNode initializers and properties")
    @MainActor
    func visualNodeInitializers() {
        let tex = SKTexture(imageNamed: "player_ship")
        #expect(tex.size().width > 0)
        #expect(tex.size().height > 0)

        let spriteFromName = SKSpriteNode(imageNamed: "player_ship")
        #expect(spriteFromName.texture?.imageName == "player_ship")
        #expect(spriteFromName.size == tex.size())

        let spriteFromColor = SKSpriteNode(color: .green, size: CGSize(width: 40, height: 20))
        #expect(spriteFromColor.size == CGSize(width: 40, height: 20))
        #expect(spriteFromColor.anchorPoint == CGPoint(x: 0.5, y: 0.5))

        let rectShape = SKShapeNode(rectOf: CGSize(width: 50, height: 30), cornerRadius: 6)
        rectShape.fillColor = .yellow
        rectShape.strokeColor = .black
        rectShape.lineWidth = 2
        rectShape.glowWidth = 1
        #expect(rectShape.path != nil)
        #expect(abs(rectShape.frame.width - 50) < 0.01)
        #expect(abs(rectShape.frame.height - 30) < 0.01)

        let circleShape = SKShapeNode(circleOfRadius: 25)
        #expect(abs(circleShape.frame.width - 50) < 0.01)
        #expect(abs(circleShape.frame.height - 50) < 0.01)

        let label = SKLabelNode(text: "SCORE: 42")
        label.fontName = "AvenirNext-Bold"
        label.fontSize = 24
        label.fontColor = .white
        label.horizontalAlignmentMode = .left
        label.verticalAlignmentMode = .top
        #expect(label.text == "SCORE: 42")
        #expect(label.frame.width > 0)
        #expect(label.frame.height > 0)
    }

    // MARK: - Coordinate Conversion & CALayer Sync

    @Test("SKScene coordinate conversion and Y-up to Y-down CALayer sync")
    @MainActor
    func coordinateConversionAndLayerSync() {
        let view = SKView(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        let scene = SKScene(size: CGSize(width: 400, height: 800))
        scene.scaleMode = .fill
        scene.anchorPoint = .zero
        scene.backgroundColor = .black

        // Bottom-left in SpriteKit (0, 0) maps to bottom-left in UIKit (0, 800)
        let sprite = SKSpriteNode(color: .red, size: CGSize(width: 50, height: 40))
        sprite.position = CGPoint(x: 100, y: 200)
        sprite.anchorPoint = CGPoint(x: 0.5, y: 0.25)
        sprite.zPosition = 2
        scene.addChild(sprite)

        let shape = SKShapeNode(circleOfRadius: 20)
        shape.position = CGPoint(x: 300, y: 600)
        shape.fillColor = .cyan
        shape.zPosition = 1
        scene.addChild(shape)

        let label = SKLabelNode(text: "HUD")
        label.position = CGPoint(x: 200, y: 750)
        label.zPosition = 3
        scene.addChild(label)

        view.presentScene(scene)

        // View <-> Scene conversions
        let viewBottomLeft = scene.convertPoint(toView: CGPoint(x: 0, y: 0))
        #expect(abs(viewBottomLeft.x - 0) < 0.01)
        #expect(abs(viewBottomLeft.y - 800) < 0.01)

        let viewTopLeft = scene.convertPoint(toView: CGPoint(x: 0, y: 800))
        #expect(abs(viewTopLeft.x - 0) < 0.01)
        #expect(abs(viewTopLeft.y - 0) < 0.01)

        let roundTrip = scene.convertPoint(fromView: CGPoint(x: 100, y: 600))
        #expect(abs(roundTrip.x - 100) < 0.01)
        #expect(abs(roundTrip.y - 200) < 0.01)

        // Sublayers sorted by zPosition: shape (1), sprite (2), label (3)
        let sublayers = view.layer.sublayers ?? []
        #expect(sublayers.count == 3)
        #expect(sublayers[0] is CAShapeLayer)
        #expect(abs(sublayers[0].position.x - 300) < 0.01)
        #expect(abs(sublayers[0].position.y - 200) < 0.01) // 800 - 600 = 200

        // Sprite layer: Y-up (100, 200) -> Y-down (100, 600), anchorPoint.y flipped (0.25 -> 0.75)
        #expect(abs(sublayers[1].position.x - 100) < 0.01)
        #expect(abs(sublayers[1].position.y - 600) < 0.01)
        #expect(abs(sublayers[1].anchorPoint.y - 0.75) < 0.01)
        #expect(sublayers[1].bounds.size == CGSize(width: 50, height: 40))

        // Label layer: Y-up (200, 750) -> Y-down (200, 50) with text content
        #expect(abs(sublayers[2].position.x - 200) < 0.01)
        #expect(abs(sublayers[2].position.y - 50) < 0.01)
        if case .text(let commitText) = sublayers[2].openPeachContent {
            #expect(commitText.runs.first?.text == "HUD")
        } else {
            Issue.record("Expected SKLabelNode layer to produce OPCommitContent.text")
        }

        // Centered anchorPoint (0.5, 0.5)
        scene.anchorPoint = CGPoint(x: 0.5, y: 0.5)
        let centerInView = scene.convertPoint(toView: .zero)
        #expect(abs(centerInView.x - 200) < 0.01)
        #expect(abs(centerInView.y - 400) < 0.01)
    }

    // MARK: - SKAction Execution

    @Test("SKAction movement, rotation, scale, fade, sequence, group, repeat, and keys")
    @MainActor
    func actionExecution() {
        let view = SKView(frame: CGRect(x: 0, y: 0, width: 300, height: 300))
        let scene = SKScene(size: CGSize(width: 300, height: 300))
        let node = SKSpriteNode(color: .orange, size: CGSize(width: 20, height: 20))
        node.position = CGPoint(x: 10, y: 20)
        scene.addChild(node)
        view.presentScene(scene)

        var callbackFired = false
        let moveAction = SKAction.moveBy(x: 100, y: 50, duration: 0.1)
        moveAction.timingMode = .linear
        let scaleAction = SKAction.scale(to: 2.0, duration: 0.1)
        let rotateAction = SKAction.rotate(byAngle: .pi / 2, duration: 0.1)
        let fadeAction = SKAction.fadeAlpha(to: 0.5, duration: 0.1)

        let seq = SKAction.sequence([
            SKAction.group([moveAction, scaleAction, rotateAction, fadeAction]),
            SKAction.wait(forDuration: 0.05),
            SKAction.run { callbackFired = true },
        ])
        node.run(seq, withKey: "combo")
        #expect(node.hasActions())
        #expect(node.action(forKey: "combo") != nil)

        // Step 5 frames at 0.05s each = 0.25s total
        for i in 1...5 {
            view._stepFrame(currentTime: Double(i) * 0.05, fallbackDelta: 0.05)
        }

        #expect(abs(node.position.x - 110) < 0.01)
        #expect(abs(node.position.y - 70) < 0.01)
        #expect(abs(node.xScale - 2.0) < 0.01)
        #expect(abs(node.yScale - 2.0) < 0.01)
        #expect(abs(node.zRotation - (.pi / 2)) < 0.01)
        #expect(abs(node.alpha - 0.5) < 0.01)
        #expect(callbackFired)
        #expect(!node.hasActions())

        // Repeat count & removeFromParent
        let repeatMove = SKAction.repeat(SKAction.moveBy(x: 10, y: 0, duration: 0.05), count: 3)
        node.run(SKAction.sequence([repeatMove, SKAction.removeFromParent()]))
        for i in 6...12 {
            view._stepFrame(currentTime: Double(i) * 0.05, fallbackDelta: 0.05)
        }
        #expect(abs(node.position.x - 140) < 0.01)
        #expect(node.parent == nil)
    }

    // MARK: - SKPhysicsWorld Simulation

    @Test("SKPhysicsWorld gravity, impulse, collision bounce, and contact delegate")
    @MainActor
    func physicsGravityImpulseAndContacts() {
        let view = SKView(frame: CGRect(x: 0, y: 0, width: 400, height: 400))
        let scene = SKScene(size: CGSize(width: 400, height: 400))
        scene.physicsWorld.gravity = CGVector(dx: 0, dy: -100)

        let contactDelegate = RecordingContactDelegate()
        scene.physicsWorld.contactDelegate = contactDelegate

        let ballCat: UInt32 = 1 << 0
        let floorCat: UInt32 = 1 << 1

        let ball = SKShapeNode(circleOfRadius: 10)
        ball.position = CGPoint(x: 200, y: 60)
        let ballBody = SKPhysicsBody(circleOfRadius: 10)
        ballBody.mass = 1.0
        ballBody.linearDamping = 0.0
        ballBody.restitution = 0.8
        ballBody.categoryBitMask = ballCat
        ballBody.collisionBitMask = floorCat
        ballBody.contactTestBitMask = floorCat
        ball.physicsBody = ballBody
        scene.addChild(ball)

        let floor = SKSpriteNode(color: .gray, size: CGSize(width: 400, height: 20))
        floor.position = CGPoint(x: 200, y: 10)
        let floorBody = SKPhysicsBody(rectangleOf: CGSize(width: 400, height: 20))
        floorBody.isDynamic = false
        floorBody.affectedByGravity = false
        floorBody.categoryBitMask = floorCat
        floorBody.collisionBitMask = ballCat
        floorBody.contactTestBitMask = ballCat
        floor.physicsBody = floorBody
        scene.addChild(floor)

        view.presentScene(scene)

        // Apply upward impulse, verify velocity changes immediately
        ballBody.applyImpulse(CGVector(dx: 0, dy: 20))
        #expect(abs(ballBody.velocity.dy - 20) < 0.01)

        // Step physics until ball falls under gravity and contacts the floor
        for i in 1...80 {
            view._stepFrame(currentTime: Double(i) * (1.0 / 60.0), fallbackDelta: 1.0 / 60.0)
        }

        #expect(!contactDelegate.beganContacts.isEmpty)
        // Floor top is at y=20, ball radius=10 => ball should not sink far below y=30
        #expect(ball.position.y >= 28.0)
        // Static floor never moved
        #expect(floor.position == CGPoint(x: 200, y: 10))
    }

    // MARK: - SKScene Lifecycle, CADisplayLink & Touches

    @Test("SKScene lifecycle order, CADisplayLink tick, and touch forwarding")
    @MainActor
    func sceneLifecycleDisplayLinkAndTouches() {
        CADisplayLink._resetForTesting()
        defer { CADisplayLink._resetForTesting() }

        let view = SKView(frame: CGRect(x: 0, y: 0, width: 320, height: 480))
        let scene = LifecycleTestScene(size: CGSize(width: 320, height: 480))
        view.presentScene(scene)

        #expect(scene.didMoveCount == 1)
        #expect(scene.view === view)
        #expect(CADisplayLink._hasActiveLinks)

        CADisplayLink._tick(timestamp: 1.0, duration: 1.0 / 60.0)
        #expect(scene.events == [
            "update",
            "didEvaluateActions",
            "didSimulatePhysics",
            "didFinishUpdate",
        ])

        // Touch forwarding from SKView -> SKScene
        let touch = UITouch(
            touchId: 1,
            phase: .began,
            locationInWindow: CGPoint(x: 160, y: 120),
            view: view
        )
        let event = UIEvent(type: .touches, timestamp: 1.0, allTouches: [touch])
        view.touchesBegan([touch], with: event)
        #expect(scene.lastTouchPoint != nil)
        #expect(abs((scene.lastTouchPoint?.x ?? 0) - 160) < 0.01)
        #expect(abs((scene.lastTouchPoint?.y ?? 0) - 360) < 0.01) // 480 - 120 = 360

        // Presenting nil triggers willMove(from:)
        view.presentScene(nil)
        #expect(scene.willMoveCount == 1)
        #expect(scene.view == nil)
    }

    // MARK: - SwiftUI SpriteView Hosting

    @Test("SpriteView hosts SKView and presents SKScene inside UIHostingController")
    @MainActor
    func spriteViewSwiftUIHosting() {
        CADisplayLink._resetForTesting()
        defer { CADisplayLink._resetForTesting() }

        let scene = LifecycleTestScene(size: CGSize(width: 300, height: 500))
        let player = SKSpriteNode(color: .systemBlue, size: CGSize(width: 40, height: 40))
        player.position = CGPoint(x: 150, y: 250)
        scene.addChild(player)

        let rootView = SpriteView(
            scene: scene,
            isPaused: false,
            preferredFramesPerSecond: 60,
            options: [.allowsTransparency],
            debugOptions: [.showsFPS, .showsNodeCount]
        )

        let host = UIHostingController(rootView: rootView)
        host.view.frame = CGRect(x: 0, y: 0, width: 300, height: 500)
        host.view.layoutIfNeeded()

        #expect(scene.didMoveCount == 1)
        #expect(scene.view != nil)
        #expect(scene.view?.allowsTransparency == true)
        #expect(scene.view?.showsFPS == true)
        #expect(scene.view?.showsNodeCount == true)
        #expect((scene.view?.layer.sublayers?.count ?? 0) == 1)
    }

    @Test("SKAction.playSoundFileNamed emits audio command to host hook")
    @MainActor
    func playSoundFileNamedEmitsAudioCommand() {
        final class CaptureBox: @unchecked Sendable {
            var payloads: [String] = []
        }
        let box = CaptureBox()
        SKAction.audioCommandHandler = { json in
            box.payloads.append(json)
        }
        defer { SKAction.audioCommandHandler = nil }

        let view = SKView(frame: CGRect(x: 0, y: 0, width: 200, height: 200))
        let scene = SKScene(size: CGSize(width: 200, height: 200))
        let node = SKNode()
        scene.addChild(node)
        view.presentScene(scene)

        node.run(SKAction.playSoundFileNamed("jump.wav", waitForCompletion: false))
        view._stepFrame(currentTime: 0.016, fallbackDelta: 0.016)

        #expect(box.payloads.count == 1)
        #expect(box.payloads[0].contains("\"op\":\"play\""))
        #expect(box.payloads[0].contains("\"name\":\"jump.wav\""))
    }
}
