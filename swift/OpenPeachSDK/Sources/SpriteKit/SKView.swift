import CoreGraphics
import Foundation
internal import OpenPeachCommit
import QuartzCore
import UIKit

/// Clean-room `SKView` hosting an `SKScene`, driving frame ticks via `CADisplayLink`,
/// and syncing the SpriteKit node tree into `CALayer` sublayers for OpenPeach `OPCM` rendering.
@MainActor
open class SKView: UIView {
    open private(set) var scene: SKScene?

    open var isPaused: Bool = false {
        didSet {
            displayLink?.isPaused = isPaused
        }
    }

    open var preferredFramesPerSecond: Int = 60 {
        didSet {
            displayLink?.preferredFramesPerSecond = preferredFramesPerSecond
        }
    }

    open var ignoresSiblingOrder: Bool = false
    open var showsFPS: Bool = false
    open var showsNodeCount: Bool = false
    open var showsPhysics: Bool = false
    open var showsDrawCount: Bool = false
    open var showsQuadCount: Bool = false
    open var showsFields: Bool = false
    open var allowsTransparency: Bool = false
    open var shouldCullNonVisibleNodes: Bool = true

    internal var shouldRenderCallback: ((TimeInterval) -> Bool)?

    private var displayLink: CADisplayLink?
    private var lastFrameTimestamp: TimeInterval?
    private var nodeLayers: [ObjectIdentifier: CALayer] = [:]

    // MARK: - Initialization

    public override init(frame: CGRect) {
        super.init(frame: frame)
        self.layer.masksToBounds = true
        self.isUserInteractionEnabled = true
        installTouchForwarding()
    }

    public convenience init() {
        self.init(frame: .zero)
    }

    deinit {
        displayLink?.invalidate()
    }

    private func installTouchForwarding() {
        self.setTouchHandlers(
            began: { [weak self] touches, event in
                self?.scene?.touchesBegan(touches, with: event)
            },
            moved: { [weak self] touches, event in
                self?.scene?.touchesMoved(touches, with: event)
            },
            ended: { [weak self] touches, event in
                self?.scene?.touchesEnded(touches, with: event)
            },
            cancelled: { [weak self] touches, event in
                self?.scene?.touchesCancelled(touches, with: event)
            }
        )
    }

    // MARK: - Scene Presentation

    open func presentScene(_ scene: SKScene?) {
        if let previous = self.scene {
            previous.willMove(from: self)
            previous.view = nil
        }

        clearNodeLayers()
        self.scene = scene
        self.lastFrameTimestamp = nil

        guard let scene else {
            stopDisplayLink()
            return
        }

        scene.view = self
        if scene.scaleMode == .resizeFill, bounds.width > 0, bounds.height > 0 {
            scene.size = bounds.size
        }
        scene.didMove(to: self)
        syncSceneLayers()
        startDisplayLinkIfNeeded()
    }

    open func presentScene(_ scene: SKScene, transition: SKTransition) {
        _ = transition
        presentScene(scene)
    }

    // MARK: - Layout

    open override func layoutSubviews() {
        super.layoutSubviews()
        if let scene, scene.scaleMode == .resizeFill, bounds.width > 0, bounds.height > 0, scene.size != bounds.size {
            scene.size = bounds.size
        }
        syncSceneLayers()
    }

    // MARK: - Coordinate Conversion

    open func convert(_ point: CGPoint, to scene: SKScene) -> CGPoint {
        scene.convertPoint(fromView: point)
    }

    open func convert(_ point: CGPoint, from scene: SKScene) -> CGPoint {
        scene.convertPoint(toView: point)
    }

    // MARK: - Frame Loop (CADisplayLink)

    private func startDisplayLinkIfNeeded() {
        guard displayLink == nil else {
            displayLink?.isPaused = isPaused
            displayLink?.preferredFramesPerSecond = preferredFramesPerSecond
            return
        }
        let link = CADisplayLink { [weak self] dl in
            MainActor.assumeIsolated {
                self?.handleDisplayLinkTick(dl)
            }
        }
        link.preferredFramesPerSecond = preferredFramesPerSecond
        link.isPaused = isPaused
        link.add(to: OpenPeachRunLoop.main, forMode: .common)
        self.displayLink = link
    }

    private func stopDisplayLink() {
        displayLink?.invalidate()
        displayLink = nil
    }

    private func handleDisplayLinkTick(_ link: CADisplayLink) {
        let now = link.timestamp > 0 ? link.timestamp : CACurrentMediaTime()
        let fallbackDt = link.duration > 0 ? link.duration : (1.0 / Double(max(1, preferredFramesPerSecond)))
        _stepFrame(currentTime: now, fallbackDelta: fallbackDt)
    }

    /// Deterministic frame step used by `CADisplayLink` ticks and unit tests.
    public func _stepFrame(currentTime: TimeInterval, fallbackDelta: TimeInterval = 1.0 / 60.0) {
        guard !isPaused, let scene else { return }
        if let shouldRender = shouldRenderCallback, !shouldRender(currentTime) {
            return
        }

        let dt: TimeInterval
        if let last = lastFrameTimestamp {
            let raw = currentTime - last
            dt = raw > 0 ? min(raw, 1.0 / 15.0) : 0
        } else {
            dt = max(0, fallbackDelta)
        }
        lastFrameTimestamp = currentTime

        if !scene.isPaused {
            // 1. User update
            scene.update(currentTime)
            scene.delegate?.update(currentTime, for: scene)

            // 2. Actions
            scene._evaluateActions(dt: dt)
            scene.didEvaluateActions()
            scene.delegate?.didEvaluateActions(for: scene)

            // 3. Physics
            scene.physicsWorld.step(dt: dt, root: scene)
            scene.didSimulatePhysics()
            scene.delegate?.didSimulatePhysics(for: scene)

            // 4. Constraints & finish
            scene.didApplyConstraints()
            scene.delegate?.didApplyConstraints(for: scene)
            scene.didFinishUpdate()
            scene.delegate?.didFinishUpdate(for: scene)
        }

        syncSceneLayers()
    }

    // MARK: - Scene -> CALayer Sync

    private struct FlattenedVisual {
        let node: SKNode
        let worldPos: CGPoint
        let worldRotation: CGFloat
        let worldScaleX: CGFloat
        let worldScaleY: CGFloat
        let worldAlpha: CGFloat
        let worldZ: CGFloat
        let order: Int
    }

    /// Synchronizes the active `SKScene` hierarchy into `CALayer` sublayers for OpenPeach rendering.
    public func syncSceneLayers() {
        guard let scene else {
            clearNodeLayers()
            return
        }

        if allowsTransparency && scene.backgroundColor == .clear {
            self.layer.backgroundColor = nil
        } else {
            self.layer.backgroundColor = scene.backgroundColor.cgColor
        }

        let viewSize = bounds.size.width > 0 && bounds.size.height > 0 ? bounds.size : scene.size
        let mapping = scene.computeViewportMapping(viewSize: viewSize)

        var visuals: [FlattenedVisual] = []
        var order = 0
        collectVisuals(
            node: scene,
            parentPos: .zero,
            parentRotation: 0,
            parentScaleX: 1,
            parentScaleY: 1,
            parentAlpha: 1,
            parentZ: 0,
            isRootScene: true,
            order: &order,
            into: &visuals
        )

        visuals.sort { lhs, rhs in
            if lhs.worldZ != rhs.worldZ {
                return lhs.worldZ < rhs.worldZ
            }
            return lhs.order < rhs.order
        }

        var activeIds = Set<ObjectIdentifier>()
        var desiredSublayers: [CALayer] = []
        desiredSublayers.reserveCapacity(visuals.count)

        let camScaleX = scene.camera?.xScale ?? 1
        let camScaleY = scene.camera?.yScale ?? 1
        let camRotation = scene.camera?.zRotation ?? 0
        let effSceneScaleX = mapping.scaleX / (camScaleX != 0 ? camScaleX : 1)
        let effSceneScaleY = mapping.scaleY / (camScaleY != 0 ? camScaleY : 1)

        for item in visuals {
            let id = ObjectIdentifier(item.node)
            activeIds.insert(id)
            let viewPos = scene.convertPoint(toView: item.worldPos)
            let layer = syncLayer(
                for: item.node,
                id: id,
                viewPosition: viewPos,
                worldRotation: item.worldRotation - camRotation,
                scaleX: item.worldScaleX * effSceneScaleX,
                scaleY: item.worldScaleY * effSceneScaleY,
                alpha: item.worldAlpha,
                zPosition: item.worldZ
            )
            desiredSublayers.append(layer)
        }

        // Remove stale layers for nodes removed from the scene tree.
        for (id, oldLayer) in nodeLayers where !activeIds.contains(id) {
            oldLayer.removeFromSuperlayer()
            nodeLayers.removeValue(forKey: id)
        }

        // Ensure sublayer ordering matches sorted zPosition/tree order.
        let current = self.layer.sublayers ?? []
        let orderMatches = current.count == desiredSublayers.count
            && zip(current, desiredSublayers).allSatisfy { $0 === $1 }
        if !orderMatches {
            self.layer.sublayers = desiredSublayers
        }
    }

    private func collectVisuals(
        node: SKNode,
        parentPos: CGPoint,
        parentRotation: CGFloat,
        parentScaleX: CGFloat,
        parentScaleY: CGFloat,
        parentAlpha: CGFloat,
        parentZ: CGFloat,
        isRootScene: Bool,
        order: inout Int,
        into out: inout [FlattenedVisual]
    ) {
        if node.isHidden { return }

        let worldPos: CGPoint
        let worldRotation: CGFloat
        let worldScaleX: CGFloat
        let worldScaleY: CGFloat
        let worldAlpha: CGFloat
        let worldZ: CGFloat

        if isRootScene {
            worldPos = .zero
            worldRotation = 0
            worldScaleX = 1
            worldScaleY = 1
            worldAlpha = node.alpha
            worldZ = node.zPosition
        } else {
            let cosR = CGFloat(cos(Double(parentRotation)))
            let sinR = CGFloat(sin(Double(parentRotation)))
            let scaledX = node.position.x * parentScaleX
            let scaledY = node.position.y * parentScaleY
            worldPos = CGPoint(
                x: parentPos.x + scaledX * cosR - scaledY * sinR,
                y: parentPos.y + scaledX * sinR + scaledY * cosR
            )
            worldRotation = parentRotation + node.zRotation
            worldScaleX = parentScaleX * node.xScale
            worldScaleY = parentScaleY * node.yScale
            worldAlpha = parentAlpha * node.alpha
            worldZ = parentZ + node.zPosition

            if node is SKSpriteNode || node is SKShapeNode || node is SKLabelNode {
                order += 1
                out.append(FlattenedVisual(
                    node: node,
                    worldPos: worldPos,
                    worldRotation: worldRotation,
                    worldScaleX: worldScaleX,
                    worldScaleY: worldScaleY,
                    worldAlpha: worldAlpha,
                    worldZ: worldZ,
                    order: order
                ))
            }
        }

        for child in node.children {
            collectVisuals(
                node: child,
                parentPos: worldPos,
                parentRotation: worldRotation,
                parentScaleX: worldScaleX,
                parentScaleY: worldScaleY,
                parentAlpha: worldAlpha,
                parentZ: worldZ,
                isRootScene: false,
                order: &order,
                into: &out
            )
        }
    }

    private func syncLayer(
        for node: SKNode,
        id: ObjectIdentifier,
        viewPosition: CGPoint,
        worldRotation: CGFloat,
        scaleX: CGFloat,
        scaleY: CGFloat,
        alpha: CGFloat,
        zPosition: CGFloat
    ) -> CALayer {
        // SpriteKit rotates CCW in Y-up, which corresponds to -angle in CALayer's Y-down space.
        let transform = CATransform3DConcat(
            CATransform3DMakeScale(scaleX, scaleY, 1),
            CATransform3DMakeRotation(-worldRotation, 0, 0, 1)
        )

        if let sprite = node as? SKSpriteNode {
            let hasImage = (sprite.texture?.uiImage?.openPeachImageId ?? 0) != 0
            let desiredKind = hasImage ? UInt32(OP_KIND_IMAGE) : UInt32(OP_KIND_LAYER)
            let layer: CALayer
            if let existing = nodeLayers[id], existing.openPeachLayerKind == desiredKind {
                layer = existing
            } else {
                nodeLayers[id]?.removeFromSuperlayer()
                layer = CALayer(openPeachKind: desiredKind)
                nodeLayers[id] = layer
            }

            layer.bounds = CGRect(x: 0, y: 0, width: max(0, sprite.size.width), height: max(0, sprite.size.height))
            // Flip anchorPoint.y from SpriteKit bottom-left (0=bottom, 1=top) to CALayer top-left (0=top, 1=bottom).
            layer.anchorPoint = CGPoint(x: sprite.anchorPoint.x, y: 1.0 - sprite.anchorPoint.y)
            layer.position = viewPosition
            layer.zPosition = zPosition
            layer.transform = transform
            layer.opacity = Float(max(0, min(1, alpha)))
            layer.isHidden = false

            if hasImage, let img = sprite.texture?.uiImage {
                layer.backgroundColor = nil
                let isTinted = sprite.colorBlendFactor > 0.01
                let mode = isTinted ? UInt32(OP_IMAGE_RENDERING_TEMPLATE) : UInt32(OP_IMAGE_RENDERING_ORIGINAL)
                let comps = sprite.color.cgColor.extendedSRGBComponents
                let tint = isTinted ? (comps[0], comps[1], comps[2], comps[3]) : (0.0, 0.0, 0.0, 0.0)
                layer.openPeachContent = .image(imageId: img.openPeachImageId, renderingMode: mode, tint: tint)
            } else {
                layer.openPeachContent = .none
                layer.backgroundColor = sprite.color.cgColor
            }
            return layer
        }

        if let shape = node as? SKShapeNode {
            let shapeLayer: CAShapeLayer
            if let existing = nodeLayers[id] as? CAShapeLayer {
                shapeLayer = existing
            } else {
                nodeLayers[id]?.removeFromSuperlayer()
                shapeLayer = CAShapeLayer()
                nodeLayers[id] = shapeLayer
            }

            // Flip CGPath vertically from SpriteKit Y-up into CALayer Y-down.
            if let rawPath = shape.path {
                var flipY = CGAffineTransform(scaleX: 1, y: -1)
                shapeLayer.path = rawPath.copy(using: &flipY) ?? rawPath
            } else {
                shapeLayer.path = nil
            }
            shapeLayer.fillColor = shape.fillColor == .clear ? nil : shape.fillColor.cgColor
            shapeLayer.strokeColor = (shape.strokeColor == .clear || shape.lineWidth <= 0) ? nil : shape.strokeColor.cgColor
            shapeLayer.lineWidth = shape.lineWidth
            shapeLayer.miterLimit = shape.miterLimit
            switch shape.lineCap {
            case .butt: shapeLayer.lineCap = .butt
            case .round: shapeLayer.lineCap = .round
            case .square: shapeLayer.lineCap = .square
            }
            switch shape.lineJoin {
            case .miter: shapeLayer.lineJoin = .miter
            case .round: shapeLayer.lineJoin = .round
            case .bevel: shapeLayer.lineJoin = .bevel
            }

            shapeLayer.bounds = .zero
            shapeLayer.anchorPoint = .zero
            shapeLayer.position = viewPosition
            shapeLayer.zPosition = zPosition
            shapeLayer.transform = transform
            shapeLayer.opacity = Float(max(0, min(1, alpha)))
            shapeLayer.isHidden = false
            return shapeLayer
        }

        if let label = node as? SKLabelNode {
            let layer: CALayer
            if let existing = nodeLayers[id], existing.openPeachLayerKind == UInt32(OP_KIND_TEXT) {
                layer = existing
            } else {
                nodeLayers[id]?.removeFromSuperlayer()
                layer = CALayer(openPeachKind: UInt32(OP_KIND_TEXT))
                nodeLayers[id] = layer
            }

            let textSize = label.estimatedTextSize()
            layer.bounds = CGRect(x: 0, y: 0, width: textSize.width, height: textSize.height)

            let anchorX: CGFloat
            let alignmentRaw: UInt32
            switch label.horizontalAlignmentMode {
            case .left:
                anchorX = 0.0
                alignmentRaw = UInt32(NSTextAlignment.left.rawValue)
            case .center:
                anchorX = 0.5
                alignmentRaw = UInt32(NSTextAlignment.center.rawValue)
            case .right:
                anchorX = 1.0
                alignmentRaw = UInt32(NSTextAlignment.right.rawValue)
            }

            let anchorY: CGFloat
            switch label.verticalAlignmentMode {
            case .top: anchorY = 0.0
            case .center: anchorY = 0.5
            case .bottom, .baseline: anchorY = 1.0
            }

            layer.anchorPoint = CGPoint(x: anchorX, y: anchorY)
            layer.position = viewPosition
            layer.zPosition = zPosition
            layer.transform = transform
            layer.opacity = Float(max(0, min(1, alpha)))
            layer.isHidden = false
            layer.backgroundColor = nil

            if let text = label.text, !text.isEmpty {
                let colorComps = (label.fontColor ?? .white).cgColor.extendedSRGBComponents
                let fontName = label.fontName ?? ""
                let isBold = fontName.lowercased().contains("bold")
                let run = OPCommitTextRun(
                    text: text,
                    fontFamily: fontName,
                    fontSize: Double(max(1, label.fontSize)),
                    fontWeight: isBold ? Double(UIFont.Weight.bold.rawValue) : Double(UIFont.Weight.regular.rawValue),
                    fontTraits: 0,
                    color: (
                        colorComps.count > 0 ? colorComps[0] : 1,
                        colorComps.count > 1 ? colorComps[1] : 1,
                        colorComps.count > 2 ? colorComps[2] : 1,
                        colorComps.count > 3 ? colorComps[3] : 1
                    )
                )
                layer.openPeachContent = .text(OPCommitText(
                    alignment: alignmentRaw,
                    lineBreakMode: UInt32(label.lineBreakMode.rawValue),
                    numberOfLines: UInt32(max(0, label.numberOfLines)),
                    runs: [run]
                ))
            } else {
                layer.openPeachContent = .none
            }
            return layer
        }

        let fallback = nodeLayers[id] ?? CALayer()
        nodeLayers[id] = fallback
        fallback.position = viewPosition
        fallback.zPosition = zPosition
        fallback.transform = transform
        fallback.opacity = Float(max(0, min(1, alpha)))
        return fallback
    }

    private func clearNodeLayers() {
        for (_, layer) in nodeLayers {
            layer.removeFromSuperlayer()
        }
        nodeLayers.removeAll()
    }
}
