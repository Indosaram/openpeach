import CoreGraphics
import Foundation
import UIKit

/// Base class for all SpriteKit scene-graph nodes.
@MainActor
open class SKNode {
    // MARK: - Core Properties

    open var name: String?
    open var position: CGPoint = .zero
    open var zPosition: CGFloat = 0
    open var zRotation: CGFloat = 0
    open var xScale: CGFloat = 1.0
    open var yScale: CGFloat = 1.0
    open var alpha: CGFloat = 1.0
    open var isHidden: Bool = false
    open var isPaused: Bool = false
    open var speed: CGFloat = 1.0
    open var isUserInteractionEnabled: Bool = false

    open var userData: [AnyHashable: Any]?

    open var physicsBody: SKPhysicsBody? {
        didSet {
            if oldValue?.node === self {
                oldValue?.node = nil
            }
            physicsBody?.node = self
        }
    }

    // MARK: - Hierarchy

    open private(set) weak var parent: SKNode?
    open private(set) var children: [SKNode] = []

    open var scene: SKScene? {
        parent?.scene
    }

    // MARK: - Action Storage

    internal struct ActiveAction {
        var key: String?
        var runner: _SKActionRunner
        var completion: (@MainActor () -> Void)?
    }

    internal var activeActions: [ActiveAction] = []

    // MARK: - Initialization

    public init() {}

    // MARK: - Hierarchy Manipulation

    open func addChild(_ node: SKNode) {
        if node.parent != nil {
            node.removeFromParent()
        }
        children.append(node)
        node.parent = self
    }

    open func insertChild(_ node: SKNode, at index: Int) {
        if node.parent != nil {
            node.removeFromParent()
        }
        let clamped = max(0, min(index, children.count))
        children.insert(node, at: clamped)
        node.parent = self
    }

    open func removeFromParent() {
        guard let parent else { return }
        parent.children.removeAll { $0 === self }
        self.parent = nil
    }

    open func removeAllChildren() {
        let existing = children
        children.removeAll()
        for child in existing {
            child.parent = nil
        }
    }

    open func removeChildren(in nodes: [SKNode]) {
        for node in nodes where node.parent === self {
            node.removeFromParent()
        }
    }

    open func inParentHierarchy(_ parent: SKNode) -> Bool {
        var cursor = self.parent
        while let current = cursor {
            if current === parent { return true }
            cursor = current.parent
        }
        return false
    }

    // MARK: - Scaling

    open func setScale(_ scale: CGFloat) {
        xScale = scale
        yScale = scale
    }

    // MARK: - Name Search & Enumeration

    open func childNode(withName name: String) -> SKNode? {
        var found: SKNode?
        enumerateChildNodes(withName: name) { node, stop in
            found = node
            stop.pointee = ObjCBool(true)
        }
        return found
    }

    open func enumerateChildNodes(
        withName name: String,
        using block: (SKNode, UnsafeMutablePointer<ObjCBool>) -> Void
    ) {
        guard !name.isEmpty else { return }
        var stopFlag = ObjCBool(false)

        if name.hasPrefix("//") {
            let pattern = String(name.dropFirst(2))
            enumerateDescendants(matching: pattern, stop: &stopFlag, block: block)
            return
        }

        let components = name.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
        guard !components.isEmpty else { return }
        enumeratePath(components: components, index: 0, from: self, stop: &stopFlag, block: block)
    }

    private func enumerateDescendants(
        matching pattern: String,
        stop: inout ObjCBool,
        block: (SKNode, UnsafeMutablePointer<ObjCBool>) -> Void
    ) {
        for child in children {
            if stop.boolValue { return }
            if Self.nameMatches(child.name, pattern: pattern) {
                block(child, &stop)
                if stop.boolValue { return }
            }
            child.enumerateDescendants(matching: pattern, stop: &stop, block: block)
        }
    }

    private func enumeratePath(
        components: [String],
        index: Int,
        from current: SKNode,
        stop: inout ObjCBool,
        block: (SKNode, UnsafeMutablePointer<ObjCBool>) -> Void
    ) {
        guard index < components.count, !stop.boolValue else { return }
        let part = components[index]
        let isLast = index == components.count - 1

        if part == ".." {
            if let parent = current.parent {
                if isLast {
                    block(parent, &stop)
                } else {
                    enumeratePath(components: components, index: index + 1, from: parent, stop: &stop, block: block)
                }
            }
            return
        }

        for child in current.children {
            if stop.boolValue { return }
            if Self.nameMatches(child.name, pattern: part) {
                if isLast {
                    block(child, &stop)
                } else {
                    enumeratePath(components: components, index: index + 1, from: child, stop: &stop, block: block)
                }
            }
        }
    }

    private static func nameMatches(_ nodeName: String?, pattern: String) -> Bool {
        if pattern == "*" {
            return true
        }
        guard let nodeName else { return false }
        if !pattern.contains("*") {
            return nodeName == pattern
        }
        // Simple wildcard glob matching (`*` matches 0+ characters).
        let parts = pattern.split(separator: "*", omittingEmptySubsequences: false).map(String.init)
        var cursor = nodeName.startIndex
        for (idx, part) in parts.enumerated() {
            if part.isEmpty { continue }
            if idx == 0 && !pattern.hasPrefix("*") {
                guard nodeName.hasPrefix(part) else { return false }
                cursor = nodeName.index(nodeName.startIndex, offsetBy: part.count)
            } else if idx == parts.count - 1 && !pattern.hasSuffix("*") {
                guard nodeName[cursor...].hasSuffix(part) else { return false }
                cursor = nodeName.endIndex
            } else {
                guard let range = nodeName[cursor...].range(of: part) else { return false }
                cursor = range.upperBound
            }
        }
        return true
    }

    // MARK: - Actions

    open func run(_ action: SKAction) {
        activeActions.append(ActiveAction(key: nil, runner: _SKActionRunner(action: action), completion: nil))
    }

    open func run(_ action: SKAction, completion block: @escaping @MainActor () -> Void) {
        activeActions.append(ActiveAction(key: nil, runner: _SKActionRunner(action: action), completion: block))
    }

    open func run(_ action: SKAction, withKey key: String) {
        removeAction(forKey: key)
        activeActions.append(ActiveAction(key: key, runner: _SKActionRunner(action: action), completion: nil))
    }

    open func action(forKey key: String) -> SKAction? {
        activeActions.first(where: { $0.key == key })?.runner.action
    }

    open func removeAction(forKey key: String) {
        activeActions.removeAll { $0.key == key }
    }

    open func removeAllActions() {
        activeActions.removeAll()
    }

    open func hasActions() -> Bool {
        !activeActions.isEmpty
    }

    internal func _evaluateActions(dt: TimeInterval) {
        guard !isPaused else { return }
        let localDt = dt * Double(speed)

        if !activeActions.isEmpty {
            let snapshot = activeActions
            var remaining: [ActiveAction] = []
            var completions: [@MainActor () -> Void] = []

            // Track keys/indices safely even if an action mutates `activeActions`.
            activeActions.removeAll()
            for entry in snapshot {
                entry.runner.step(on: self, dt: localDt)
                if entry.runner.isFinished {
                    if let completion = entry.completion {
                        completions.append(completion)
                    }
                } else {
                    remaining.append(entry)
                }
            }
            // Preserve any new actions scheduled during `step` (e.g. inside `SKAction.run`).
            activeActions = remaining + activeActions
            for completion in completions {
                completion()
            }
        }

        // Snapshot children in case an action removes a child from parent.
        let childSnapshot = children
        for child in childSnapshot {
            child._evaluateActions(dt: localDt)
        }
    }

    // MARK: - Geometry, Frame & Hit Testing

    /// The node's own local bounding box (relative to `position` before parent offset, in parent units).
    internal func localContentFrameInParentSpace() -> CGRect {
        CGRect(origin: position, size: .zero)
    }

    open var frame: CGRect {
        localContentFrameInParentSpace()
    }

    open func calculateAccumulatedFrame() -> CGRect {
        var result = frame
        for child in children where !child.isHidden {
            let childFrame = child.calculateAccumulatedFrame()
            let transformed = CGRect(
                x: position.x + childFrame.origin.x * xScale,
                y: position.y + childFrame.origin.y * yScale,
                width: childFrame.size.width * abs(xScale),
                height: childFrame.size.height * abs(yScale)
            )
            if result.size == .zero && result.origin == position {
                result = transformed
            } else {
                result = result.union(transformed)
            }
        }
        return result
    }

    /// Returns whether `p` (in the node's parent coordinate space) lies inside this node's frame.
    open func contains(_ p: CGPoint) -> Bool {
        let rect = calculateAccumulatedFrame()
        return p.x >= rect.minX && p.x <= rect.maxX && p.y >= rect.minY && p.y <= rect.maxY
    }

    /// Returns all descendant nodes at `p` (in this node's coordinate space), ordered front-to-back.
    open func nodes(at p: CGPoint) -> [SKNode] {
        var hits: [(node: SKNode, worldZ: CGFloat, order: Int)] = []
        var order = 0
        collectNodes(at: p, parentWorldZ: 0, order: &order, into: &hits)
        hits.sort { lhs, rhs in
            if lhs.worldZ != rhs.worldZ {
                return lhs.worldZ > rhs.worldZ
            }
            return lhs.order > rhs.order
        }
        return hits.map(\.node)
    }

    open func atPoint(_ p: CGPoint) -> SKNode {
        nodes(at: p).first ?? self
    }

    private func collectNodes(
        at pointInSelf: CGPoint,
        parentWorldZ: CGFloat,
        order: inout Int,
        into hits: inout [(node: SKNode, worldZ: CGFloat, order: Int)]
    ) {
        for child in children where !child.isHidden {
            order += 1
            let childZ = parentWorldZ + child.zPosition
            let f = child.frame
            if f.width > 0 || f.height > 0 {
                if pointInSelf.x >= f.minX && pointInSelf.x <= f.maxX
                    && pointInSelf.y >= f.minY && pointInSelf.y <= f.maxY
                {
                    hits.append((child, childZ, order))
                }
            }
            // Convert point into child's local space to test grandchildren.
            let dx = pointInSelf.x - child.position.x
            let dy = pointInSelf.y - child.position.y
            let cosR = CGFloat(cos(Double(-child.zRotation)))
            let sinR = CGFloat(sin(Double(-child.zRotation)))
            let rx = dx * cosR - dy * sinR
            let ry = dx * sinR + dy * cosR
            let localX = child.xScale != 0 ? rx / child.xScale : rx
            let localY = child.yScale != 0 ? ry / child.yScale : ry
            child.collectNodes(at: CGPoint(x: localX, y: localY), parentWorldZ: childZ, order: &order, into: &hits)
        }
    }

    // MARK: - Coordinate Conversion

    internal func worldPositionInScene() -> CGPoint {
        var pt = CGPoint.zero
        var cursor: SKNode? = self
        while let current = cursor {
            if current is SKScene { break }
            if let p = current.parent {
                let cosR = CGFloat(cos(Double(p.zRotation)))
                let sinR = CGFloat(sin(Double(p.zRotation)))
                let sx = (pt.x + current.position.x) * p.xScale
                let sy = (pt.y + current.position.y) * p.yScale
                pt = CGPoint(x: sx * cosR - sy * sinR, y: sx * sinR + sy * cosR)
                cursor = p
            } else {
                pt = CGPoint(x: pt.x + current.position.x, y: pt.y + current.position.y)
                break
            }
        }
        return pt
    }

    internal func convertPointToScene(_ point: CGPoint) -> CGPoint {
        var pt = point
        var cursor: SKNode? = self
        while let current = cursor {
            if current is SKScene { break }
            let sx = pt.x * current.xScale
            let sy = pt.y * current.yScale
            let cosR = CGFloat(cos(Double(current.zRotation)))
            let sinR = CGFloat(sin(Double(current.zRotation)))
            pt = CGPoint(
                x: current.position.x + sx * cosR - sy * sinR,
                y: current.position.y + sx * sinR + sy * cosR
            )
            cursor = current.parent
        }
        return pt
    }

    internal func convertPointFromScene(_ point: CGPoint) -> CGPoint {
        var chain: [SKNode] = []
        var cursor: SKNode? = self
        while let current = cursor {
            if current is SKScene { break }
            chain.append(current)
            cursor = current.parent
        }
        var pt = point
        for node in chain.reversed() {
            let dx = pt.x - node.position.x
            let dy = pt.y - node.position.y
            let cosR = CGFloat(cos(Double(-node.zRotation)))
            let sinR = CGFloat(sin(Double(-node.zRotation)))
            let rx = dx * cosR - dy * sinR
            let ry = dx * sinR + dy * cosR
            pt = CGPoint(
                x: node.xScale != 0 ? rx / node.xScale : rx,
                y: node.yScale != 0 ? ry / node.yScale : ry
            )
        }
        return pt
    }

    open func convert(_ point: CGPoint, from node: SKNode) -> CGPoint {
        let inScene = node.convertPointToScene(point)
        return convertPointFromScene(inScene)
    }

    open func convert(_ point: CGPoint, to node: SKNode) -> CGPoint {
        let inScene = convertPointToScene(point)
        return node.convertPointFromScene(inScene)
    }

    // MARK: - Touch Handling (Overridable by SKNode / SKScene subclasses)

    open func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        _ = touches
        _ = event
    }

    open func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        _ = touches
        _ = event
    }

    open func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        _ = touches
        _ = event
    }

    open func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        _ = touches
        _ = event
    }
}
