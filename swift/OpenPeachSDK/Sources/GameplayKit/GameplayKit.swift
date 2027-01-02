// Clean-room GameplayKit for OpenPeachSDK (host + wasm32).
// Real behavior implemented over OpenPeach primitives.
// Service: game. Coverage rationale: game AI/entity-component systems
// Key surface: GKEntity/GKComponent ECS + GKStateMachine (real logic).

import Foundation

/// Real entity-component system and state machine, independent of any renderer.
open class GKComponent: NSObject, @unchecked Sendable {
    public weak var entity: GKEntity?
    public override init() { super.init() }
    open func update(deltaTime seconds: TimeInterval) {}
}

open class GKEntity: NSObject, @unchecked Sendable {
    public private(set) var components: [GKComponent] = []
    public override init() { super.init() }

    public func addComponent(_ component: GKComponent) {
        component.entity?.removeComponent(ofType: type(of: component))
        if let existing = components.firstIndex(where: { type(of: $0) == type(of: component) }) {
            components[existing].entity = nil
            components.remove(at: existing)
        }
        components.append(component)
        component.entity = self
    }

    public func component<T: GKComponent>(ofType type: T.Type) -> T? {
        components.first { $0 is T } as? T
    }

    public func removeComponent<T: GKComponent>(ofType type: T.Type) {
        components.removeAll { c in
            if c is T { c.entity = nil; return true }
            return false
        }
    }

    public func update(deltaTime seconds: TimeInterval) {
        for c in components { c.update(deltaTime: seconds) }
    }
}

open class GKState: NSObject, @unchecked Sendable {
    public weak var stateMachine: GKStateMachine?
    public override init() { super.init() }
    open func isValidNextState(_ stateClass: AnyClass) -> Bool { true }
    open func didEnter(from previousState: GKState?) {}
    open func willExit(to nextState: GKState) {}
}

public final class GKStateMachine: NSObject, @unchecked Sendable {
    public private(set) var currentState: GKState?
    private var states: [GKState] = []

    public init(states: [GKState]) {
        super.init()
        for s in states { register(s) }
    }

    public func register(_ state: GKState) {
        states.append(state)
        state.stateMachine = self
    }

    public func state(forClass stateClass: AnyClass) -> GKState? {
        states.first { type(of: $0) == stateClass }
    }

    @discardableResult
    public func enter(_ stateClass: GKState.Type) -> Bool {
        guard let target = state(forClass: stateClass) else { return false }
        if let cur = currentState, !cur.isValidNextState(stateClass) { return false }
        let prev = currentState
        prev?.willExit(to: target)
        currentState = target
        target.didEnter(from: prev)
        return true
    }
}
