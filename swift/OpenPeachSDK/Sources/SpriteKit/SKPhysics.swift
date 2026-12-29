import CoreGraphics
import Foundation

// MARK: - SKPhysicsBody

/// Clean-room 2D rigid-body physics representation attached to an `SKNode`.
@MainActor
open class SKPhysicsBody {
    internal enum Shape {
        case rectangle(size: CGSize, center: CGPoint)
        case circle(radius: CGFloat, center: CGPoint)
        case edge(p1: CGPoint, p2: CGPoint)
        case edgeLoop(rect: CGRect)
    }

    internal let shape: Shape

    open internal(set) weak var node: SKNode?

    open var isDynamic: Bool = true
    open var affectedByGravity: Bool = true
    open var allowsRotation: Bool = true
    open var usesPreciseCollisionDetection: Bool = false
    open var pinned: Bool = false
    open var isResting: Bool = false

    open var mass: CGFloat = 1.0
    open var density: CGFloat = 1.0
    open private(set) var area: CGFloat = 1.0
    open var friction: CGFloat = 0.2
    open var restitution: CGFloat = 0.2
    open var linearDamping: CGFloat = 0.1
    open var angularDamping: CGFloat = 0.1

    open var velocity: CGVector = .zero
    open var angularVelocity: CGFloat = 0

    open var categoryBitMask: UInt32 = 0xFFFF_FFFF
    open var collisionBitMask: UInt32 = 0xFFFF_FFFF
    open var contactTestBitMask: UInt32 = 0x0000_0000
    open var fieldBitMask: UInt32 = 0xFFFF_FFFF

    internal var accumulatedForce: CGVector = .zero
    internal var accumulatedTorque: CGFloat = 0

    // MARK: - Initializers

    public init(rectangleOf s: CGSize) {
        self.shape = .rectangle(size: s, center: .zero)
        self.area = max(1, s.width * s.height)
    }

    public init(rectangleOf s: CGSize, center: CGPoint) {
        self.shape = .rectangle(size: s, center: center)
        self.area = max(1, s.width * s.height)
    }

    public init(circleOfRadius r: CGFloat) {
        let radius = max(0, r)
        self.shape = .circle(radius: radius, center: .zero)
        self.area = max(1, CGFloat.pi * radius * radius)
    }

    public init(circleOfRadius r: CGFloat, center: CGPoint) {
        let radius = max(0, r)
        self.shape = .circle(radius: radius, center: center)
        self.area = max(1, CGFloat.pi * radius * radius)
    }

    public init(edgeFrom p1: CGPoint, to p2: CGPoint) {
        self.shape = .edge(p1: p1, p2: p2)
        self.isDynamic = false
        self.affectedByGravity = false
        self.area = 0
    }

    public init(edgeLoopFrom rect: CGRect) {
        self.shape = .edgeLoop(rect: rect.standardized)
        self.isDynamic = false
        self.affectedByGravity = false
        self.area = 0
    }

    public init(edgeLoopFrom path: CGPath) {
        let box = path.isEmpty ? .zero : path.boundingBoxOfPath
        self.shape = .edgeLoop(rect: box.standardized)
        self.isDynamic = false
        self.affectedByGravity = false
        self.area = 0
    }

    public init(polygonFrom path: CGPath) {
        let box = path.isEmpty ? .zero : path.boundingBoxOfPath
        let center = CGPoint(x: box.midX, y: box.midY)
        self.shape = .rectangle(size: box.size, center: center)
        self.area = max(1, box.width * box.height)
    }

    public init(texture: SKTexture, size: CGSize) {
        _ = texture
        self.shape = .rectangle(size: size, center: .zero)
        self.area = max(1, size.width * size.height)
    }

    // MARK: - Forces & Impulses

    open func applyForce(_ force: CGVector) {
        accumulatedForce.dx += force.dx
        accumulatedForce.dy += force.dy
        isResting = false
    }

    open func applyForce(_ force: CGVector, at point: CGPoint) {
        applyForce(force)
        if allowsRotation, let pos = node?.position {
            let rx = point.x - pos.x
            let ry = point.y - pos.y
            accumulatedTorque += rx * force.dy - ry * force.dx
        }
    }

    open func applyTorque(_ torque: CGFloat) {
        accumulatedTorque += torque
        isResting = false
    }

    open func applyImpulse(_ impulse: CGVector) {
        let invMass = mass > 0 ? (1.0 / mass) : 0
        velocity.dx += impulse.dx * invMass
        velocity.dy += impulse.dy * invMass
        isResting = false
    }

    open func applyImpulse(_ impulse: CGVector, at point: CGPoint) {
        applyImpulse(impulse)
        if allowsRotation, let pos = node?.position {
            let rx = point.x - pos.x
            let ry = point.y - pos.y
            let torqueImpulse = rx * impulse.dy - ry * impulse.dx
            applyAngularImpulse(torqueImpulse)
        }
    }

    open func applyAngularImpulse(_ impulse: CGFloat) {
        let inertia = max(1.0, mass * max(1.0, area * 0.01))
        angularVelocity += impulse / inertia
        isResting = false
    }
}

// MARK: - SKPhysicsContact & Delegate

@MainActor
open class SKPhysicsContact {
    public let bodyA: SKPhysicsBody
    public let bodyB: SKPhysicsBody
    public let contactPoint: CGPoint
    public let contactNormal: CGVector
    public let collisionImpulse: CGFloat

    public init(
        bodyA: SKPhysicsBody,
        bodyB: SKPhysicsBody,
        contactPoint: CGPoint,
        contactNormal: CGVector,
        collisionImpulse: CGFloat
    ) {
        self.bodyA = bodyA
        self.bodyB = bodyB
        self.contactPoint = contactPoint
        self.contactNormal = contactNormal
        self.collisionImpulse = collisionImpulse
    }
}

@MainActor
public protocol SKPhysicsContactDelegate: AnyObject {
    func didBegin(_ contact: SKPhysicsContact)
    func didEnd(_ contact: SKPhysicsContact)
}

public extension SKPhysicsContactDelegate {
    func didBegin(_ contact: SKPhysicsContact) {}
    func didEnd(_ contact: SKPhysicsContact) {}
}

// MARK: - SKPhysicsWorld

/// Clean-room 2D physics simulation world owned by `SKScene`.
@MainActor
open class SKPhysicsWorld {
    open var gravity: CGVector = CGVector(dx: 0, dy: -9.8)
    open var speed: CGFloat = 1.0
    open weak var contactDelegate: (any SKPhysicsContactDelegate)?

    private struct ContactPairKey: Hashable {
        let a: ObjectIdentifier
        let b: ObjectIdentifier

        init(_ bodyA: SKPhysicsBody, _ bodyB: SKPhysicsBody) {
            let idA = ObjectIdentifier(bodyA)
            let idB = ObjectIdentifier(bodyB)
            if idA < idB {
                self.a = idA
                self.b = idB
            } else {
                self.a = idB
                self.b = idA
            }
        }
    }

    private var activeContacts: [ContactPairKey: SKPhysicsContact] = [:]

    public init() {}

    /// Advances all physics bodies in `root` by `dt` seconds.
    internal func step(dt: TimeInterval, root: SKNode) {
        let scaledDt = CGFloat(dt) * speed
        guard scaledDt > 0 else { return }

        var bodies: [(SKNode, SKPhysicsBody)] = []
        collectBodies(from: root, into: &bodies)

        // 1. Integrate forces, gravity, damping, velocity, and position.
        for (node, body) in bodies {
            guard body.isDynamic, !body.pinned else {
                body.accumulatedForce = .zero
                body.accumulatedTorque = 0
                continue
            }

            let invMass = body.mass > 0 ? (1.0 / body.mass) : 0
            var ax = body.accumulatedForce.dx * invMass
            var ay = body.accumulatedForce.dy * invMass
            if body.affectedByGravity {
                ax += gravity.dx
                ay += gravity.dy
            }

            body.velocity.dx += ax * scaledDt
            body.velocity.dy += ay * scaledDt

            let linDamp = max(0, 1.0 - body.linearDamping * scaledDt)
            body.velocity.dx *= linDamp
            body.velocity.dy *= linDamp

            node.position = CGPoint(
                x: node.position.x + body.velocity.dx * scaledDt,
                y: node.position.y + body.velocity.dy * scaledDt
            )

            if body.allowsRotation {
                let inertia = max(1.0, body.mass * max(1.0, body.area * 0.01))
                body.angularVelocity += (body.accumulatedTorque / inertia) * scaledDt
                let angDamp = max(0, 1.0 - body.angularDamping * scaledDt)
                body.angularVelocity *= angDamp
                node.zRotation += body.angularVelocity * scaledDt
            }

            body.accumulatedForce = .zero
            body.accumulatedTorque = 0
        }

        // 2. Pairwise collision & contact detection.
        var currentContacts: [ContactPairKey: SKPhysicsContact] = [:]
        var newlyBegun: [SKPhysicsContact] = []

        if bodies.count >= 2 {
            for i in 0 ..< (bodies.count - 1) {
                let (nodeA, bodyA) = bodies[i]
                for j in (i + 1) ..< bodies.count {
                    let (nodeB, bodyB) = bodies[j]

                    let wantsContact =
                        (bodyA.categoryBitMask & bodyB.contactTestBitMask) != 0
                        || (bodyB.categoryBitMask & bodyA.contactTestBitMask) != 0
                    let wantsCollision =
                        (bodyA.categoryBitMask & bodyB.collisionBitMask) != 0
                        || (bodyB.categoryBitMask & bodyA.collisionBitMask) != 0

                    guard wantsContact || wantsCollision else { continue }
                    guard let manifold = detectCollision(nodeA: nodeA, bodyA: bodyA, nodeB: nodeB, bodyB: bodyB) else {
                        continue
                    }

                    var impulseMag: CGFloat = 0
                    if wantsCollision && (bodyA.isDynamic || bodyB.isDynamic) {
                        impulseMag = resolveCollision(
                            nodeA: nodeA,
                            bodyA: bodyA,
                            nodeB: nodeB,
                            bodyB: bodyB,
                            manifold: manifold
                        )
                    }

                    if wantsContact {
                        let key = ContactPairKey(bodyA, bodyB)
                        let contact = SKPhysicsContact(
                            bodyA: bodyA,
                            bodyB: bodyB,
                            contactPoint: manifold.point,
                            contactNormal: manifold.normal,
                            collisionImpulse: impulseMag
                        )
                        currentContacts[key] = contact
                        if activeContacts[key] == nil {
                            newlyBegun.append(contact)
                        }
                    }
                }
            }
        }

        // 3. Emit contact callbacks.
        var ended: [SKPhysicsContact] = []
        for (key, oldContact) in activeContacts where currentContacts[key] == nil {
            ended.append(oldContact)
        }
        activeContacts = currentContacts

        if let delegate = contactDelegate {
            for contact in newlyBegun {
                delegate.didBegin(contact)
            }
            for contact in ended {
                delegate.didEnd(contact)
            }
        }
    }

    private func collectBodies(from node: SKNode, into list: inout [(SKNode, SKPhysicsBody)]) {
        if let body = node.physicsBody {
            list.append((node, body))
        }
        for child in node.children {
            collectBodies(from: child, into: &list)
        }
    }

    // MARK: - Narrowphase Collision Detection

    private struct Manifold {
        var normal: CGVector // points from A to B
        var penetration: CGFloat
        var point: CGPoint
    }

    private func worldCenter(of node: SKNode, offset: CGPoint) -> CGPoint {
        let p = node.worldPositionInScene()
        return CGPoint(x: p.x + offset.x * node.xScale, y: p.y + offset.y * node.yScale)
    }

    private func detectCollision(
        nodeA: SKNode,
        bodyA: SKPhysicsBody,
        nodeB: SKNode,
        bodyB: SKPhysicsBody
    ) -> Manifold? {
        switch (bodyA.shape, bodyB.shape) {
        case let (.circle(rA, cA), .circle(rB, cB)):
            let posA = worldCenter(of: nodeA, offset: cA)
            let posB = worldCenter(of: nodeB, offset: cB)
            let effRA = rA * max(abs(nodeA.xScale), abs(nodeA.yScale))
            let effRB = rB * max(abs(nodeB.xScale), abs(nodeB.yScale))
            return circleVsCircle(posA: posA, rA: effRA, posB: posB, rB: effRB)

        case let (.rectangle(sA, cA), .rectangle(sB, cB)):
            let posA = worldCenter(of: nodeA, offset: cA)
            let posB = worldCenter(of: nodeB, offset: cB)
            let halfA = CGSize(width: abs(sA.width * nodeA.xScale) * 0.5, height: abs(sA.height * nodeA.yScale) * 0.5)
            let halfB = CGSize(width: abs(sB.width * nodeB.xScale) * 0.5, height: abs(sB.height * nodeB.yScale) * 0.5)
            return aabbVsAABB(posA: posA, halfA: halfA, posB: posB, halfB: halfB)

        case let (.circle(rA, cA), .rectangle(sB, cB)):
            let posA = worldCenter(of: nodeA, offset: cA)
            let posB = worldCenter(of: nodeB, offset: cB)
            let effRA = rA * max(abs(nodeA.xScale), abs(nodeA.yScale))
            let halfB = CGSize(width: abs(sB.width * nodeB.xScale) * 0.5, height: abs(sB.height * nodeB.yScale) * 0.5)
            return circleVsAABB(circlePos: posA, radius: effRA, boxPos: posB, halfBox: halfB)

        case let (.rectangle(sA, cA), .circle(rB, cB)):
            let posA = worldCenter(of: nodeA, offset: cA)
            let posB = worldCenter(of: nodeB, offset: cB)
            let halfA = CGSize(width: abs(sA.width * nodeA.xScale) * 0.5, height: abs(sA.height * nodeA.yScale) * 0.5)
            let effRB = rB * max(abs(nodeB.xScale), abs(nodeB.yScale))
            guard var m = circleVsAABB(circlePos: posB, radius: effRB, boxPos: posA, halfBox: halfA) else {
                return nil
            }
            m.normal = CGVector(dx: -m.normal.dx, dy: -m.normal.dy)
            return m

        case let (.edgeLoop(rect), _):
            return dynamicVsEdgeLoop(edgeNode: nodeA, rect: rect, otherNode: nodeB, otherBody: bodyB, flipNormal: false)

        case let (_, .edgeLoop(rect)):
            return dynamicVsEdgeLoop(edgeNode: nodeB, rect: rect, otherNode: nodeA, otherBody: bodyA, flipNormal: true)

        case let (.edge(p1, p2), _):
            return dynamicVsEdge(edgeNode: nodeA, p1: p1, p2: p2, otherNode: nodeB, otherBody: bodyB, flipNormal: false)

        case let (_, .edge(p1, p2)):
            return dynamicVsEdge(edgeNode: nodeB, p1: p1, p2: p2, otherNode: nodeA, otherBody: bodyA, flipNormal: true)
        }
    }

    private func circleVsCircle(posA: CGPoint, rA: CGFloat, posB: CGPoint, rB: CGFloat) -> Manifold? {
        let dx = posB.x - posA.x
        let dy = posB.y - posA.y
        let distSq = dx * dx + dy * dy
        let sumR = rA + rB
        guard distSq <= sumR * sumR else { return nil }
        let dist = distSq.squareRoot()
        let normal: CGVector
        if dist > 1e-6 {
            normal = CGVector(dx: dx / dist, dy: dy / dist)
        } else {
            normal = CGVector(dx: 0, dy: 1)
        }
        let penetration = sumR - dist
        let point = CGPoint(x: posA.x + normal.dx * rA, y: posA.y + normal.dy * rA)
        return Manifold(normal: normal, penetration: penetration, point: point)
    }

    private func aabbVsAABB(posA: CGPoint, halfA: CGSize, posB: CGPoint, halfB: CGSize) -> Manifold? {
        let dx = posB.x - posA.x
        let overlapX = (halfA.width + halfB.width) - abs(dx)
        guard overlapX > 0 else { return nil }

        let dy = posB.y - posA.y
        let overlapY = (halfA.height + halfB.height) - abs(dy)
        guard overlapY > 0 else { return nil }

        if overlapX < overlapY {
            let sign: CGFloat = dx >= 0 ? 1 : -1
            return Manifold(
                normal: CGVector(dx: sign, dy: 0),
                penetration: overlapX,
                point: CGPoint(x: posA.x + sign * halfA.width, y: (posA.y + posB.y) * 0.5)
            )
        } else {
            let sign: CGFloat = dy >= 0 ? 1 : -1
            return Manifold(
                normal: CGVector(dx: 0, dy: sign),
                penetration: overlapY,
                point: CGPoint(x: (posA.x + posB.x) * 0.5, y: posA.y + sign * halfA.height)
            )
        }
    }

    private func circleVsAABB(
        circlePos: CGPoint,
        radius: CGFloat,
        boxPos: CGPoint,
        halfBox: CGSize
    ) -> Manifold? {
        let dx = boxPos.x - circlePos.x
        let dy = boxPos.y - circlePos.y
        let closestX = max(boxPos.x - halfBox.width, min(circlePos.x, boxPos.x + halfBox.width))
        let closestY = max(boxPos.y - halfBox.height, min(circlePos.y, boxPos.y + halfBox.height))
        let diffX = closestX - circlePos.x
        let diffY = closestY - circlePos.y
        let distSq = diffX * diffX + diffY * diffY
        guard distSq <= radius * radius else { return nil }
        let dist = distSq.squareRoot()
        let normal: CGVector
        if dist > 1e-6 {
            normal = CGVector(dx: diffX / dist, dy: diffY / dist)
        } else {
            normal = abs(dx) > abs(dy)
                ? CGVector(dx: dx >= 0 ? 1 : -1, dy: 0)
                : CGVector(dx: 0, dy: dy >= 0 ? 1 : -1)
        }
        return Manifold(
            normal: normal,
            penetration: radius - dist,
            point: CGPoint(x: closestX, y: closestY)
        )
    }

    private func bodyExtents(node: SKNode, body: SKPhysicsBody) -> (center: CGPoint, halfW: CGFloat, halfH: CGFloat)? {
        switch body.shape {
        case let .circle(r, c):
            let effR = r * max(abs(node.xScale), abs(node.yScale))
            return (worldCenter(of: node, offset: c), effR, effR)
        case let .rectangle(s, c):
            return (
                worldCenter(of: node, offset: c),
                abs(s.width * node.xScale) * 0.5,
                abs(s.height * node.yScale) * 0.5
            )
        case .edge, .edgeLoop:
            return nil
        }
    }

    private func dynamicVsEdgeLoop(
        edgeNode: SKNode,
        rect: CGRect,
        otherNode: SKNode,
        otherBody: SKPhysicsBody,
        flipNormal: Bool
    ) -> Manifold? {
        guard let ext = bodyExtents(node: otherNode, body: otherBody) else { return nil }
        let origin = edgeNode.worldPositionInScene()
        let minX = origin.x + rect.minX
        let maxX = origin.x + rect.maxX
        let minY = origin.y + rect.minY
        let maxY = origin.y + rect.maxY

        var normal = CGVector.zero
        var pen: CGFloat = 0
        var pt = ext.center

        if ext.center.x - ext.halfW < minX {
            pen = minX - (ext.center.x - ext.halfW)
            normal = CGVector(dx: 1, dy: 0)
            pt = CGPoint(x: minX, y: ext.center.y)
        } else if ext.center.x + ext.halfW > maxX {
            pen = (ext.center.x + ext.halfW) - maxX
            normal = CGVector(dx: -1, dy: 0)
            pt = CGPoint(x: maxX, y: ext.center.y)
        } else if ext.center.y - ext.halfH < minY {
            pen = minY - (ext.center.y - ext.halfH)
            normal = CGVector(dx: 0, dy: 1)
            pt = CGPoint(x: ext.center.x, y: minY)
        } else if ext.center.y + ext.halfH > maxY {
            pen = (ext.center.y + ext.halfH) - maxY
            normal = CGVector(dx: 0, dy: -1)
            pt = CGPoint(x: ext.center.x, y: maxY)
        } else {
            return nil
        }

        if flipNormal {
            normal = CGVector(dx: -normal.dx, dy: -normal.dy)
        }
        return Manifold(normal: normal, penetration: pen, point: pt)
    }

    private func dynamicVsEdge(
        edgeNode: SKNode,
        p1: CGPoint,
        p2: CGPoint,
        otherNode: SKNode,
        otherBody: SKPhysicsBody,
        flipNormal: Bool
    ) -> Manifold? {
        guard let ext = bodyExtents(node: otherNode, body: otherBody) else { return nil }
        let origin = edgeNode.worldPositionInScene()
        let a = CGPoint(x: origin.x + p1.x, y: origin.y + p1.y)
        let b = CGPoint(x: origin.x + p2.x, y: origin.y + p2.y)
        let abx = b.x - a.x
        let aby = b.y - a.y
        let abLenSq = abx * abx + aby * aby
        let t: CGFloat
        if abLenSq > 1e-6 {
            t = max(0, min(1, ((ext.center.x - a.x) * abx + (ext.center.y - a.y) * aby) / abLenSq))
        } else {
            t = 0
        }
        let closest = CGPoint(x: a.x + abx * t, y: a.y + aby * t)
        let dx = ext.center.x - closest.x
        let dy = ext.center.y - closest.y
        let radius = max(ext.halfW, ext.halfH)
        let distSq = dx * dx + dy * dy
        guard distSq <= radius * radius else { return nil }
        let dist = distSq.squareRoot()
        var normal = dist > 1e-6 ? CGVector(dx: dx / dist, dy: dy / dist) : CGVector(dx: 0, dy: 1)
        if flipNormal {
            normal = CGVector(dx: -normal.dx, dy: -normal.dy)
        }
        return Manifold(normal: normal, penetration: radius - dist, point: closest)
    }

    // MARK: - Collision Impulse Resolution

    private func resolveCollision(
        nodeA: SKNode,
        bodyA: SKPhysicsBody,
        nodeB: SKNode,
        bodyB: SKPhysicsBody,
        manifold: Manifold
    ) -> CGFloat {
        let invMassA: CGFloat = (bodyA.isDynamic && !bodyA.pinned && bodyA.mass > 0) ? (1.0 / bodyA.mass) : 0
        let invMassB: CGFloat = (bodyB.isDynamic && !bodyB.pinned && bodyB.mass > 0) ? (1.0 / bodyB.mass) : 0
        let totalInvMass = invMassA + invMassB
        guard totalInvMass > 0 else { return 0 }

        // Positional separation
        if manifold.penetration > 0 {
            let corrX = manifold.normal.dx * manifold.penetration / totalInvMass
            let corrY = manifold.normal.dy * manifold.penetration / totalInvMass
            if invMassA > 0 {
                nodeA.position = CGPoint(
                    x: nodeA.position.x - corrX * invMassA,
                    y: nodeA.position.y - corrY * invMassA
                )
            }
            if invMassB > 0 {
                nodeB.position = CGPoint(
                    x: nodeB.position.x + corrX * invMassB,
                    y: nodeB.position.y + corrY * invMassB
                )
            }
        }

        // Relative velocity along normal (A -> B)
        let rvx = bodyB.velocity.dx - bodyA.velocity.dx
        let rvy = bodyB.velocity.dy - bodyA.velocity.dy
        let velAlongNormal = rvx * manifold.normal.dx + rvy * manifold.normal.dy
        guard velAlongNormal < 0 else { return 0 }

        let restitution = max(bodyA.restitution, bodyB.restitution)
        let j = -(1.0 + restitution) * velAlongNormal / totalInvMass
        let ix = j * manifold.normal.dx
        let iy = j * manifold.normal.dy

        if invMassA > 0 {
            bodyA.velocity.dx -= ix * invMassA
            bodyA.velocity.dy -= iy * invMassA
        }
        if invMassB > 0 {
            bodyB.velocity.dx += ix * invMassB
            bodyB.velocity.dy += iy * invMassB
        }
        return abs(j)
    }
}
