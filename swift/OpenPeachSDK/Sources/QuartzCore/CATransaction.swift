import CoreGraphics
import Foundation
internal import OpenPeachCommit

// MARK: - CATransaction

public enum CATransaction {
    public static func begin() {
        OPTransactionCoordinator.shared.begin()
    }

    public static func commit() {
        OPTransactionCoordinator.shared.commit()
    }

    public static func flush() {
        OPTransactionCoordinator.shared.flush()
    }

    public static func disableActions() -> Bool {
        OPTransactionCoordinator.shared.disableActions()
    }

    public static func setDisableActions(_ flag: Bool) {
        OPTransactionCoordinator.shared.setDisableActions(flag)
    }

    public static func animationDuration() -> CFTimeInterval {
        OPTransactionCoordinator.shared.animationDuration()
    }

    public static func setAnimationDuration(_ dur: CFTimeInterval) {
        OPTransactionCoordinator.shared.setAnimationDuration(dur)
    }

    public static func animationTimingFunction() -> CAMediaTimingFunction? {
        OPTransactionCoordinator.shared.animationTimingFunction()
    }

    public static func setAnimationTimingFunction(_ function: CAMediaTimingFunction?) {
        OPTransactionCoordinator.shared.setAnimationTimingFunction(function)
    }

    public static func completionBlock() -> (() -> Void)? {
        OPTransactionCoordinator.shared.completionBlock()
    }

    public static func setCompletionBlock(_ block: (() -> Void)?) {
        OPTransactionCoordinator.shared.setCompletionBlock(block)
    }

    /// Resets layer id counter, commit sequence, and pending state for deterministic unit tests.
    public static func _resetForTesting() {
        OPTransactionCoordinator.shared.resetForTesting()
    }

    /// Returns whether there are uncommitted layer, tree, or animation mutations pending a flush.
    public static var hasPendingCommit: Bool {
        OPTransactionCoordinator.shared.hasPendingCommit
    }

    /// The sequence number of the most recently flushed commit (0 before any flush).
    public static var lastCommitSequence: UInt32 {
        OPTransactionCoordinator.shared.lastCommitSequence
    }
}

// MARK: - Internal Transaction & Commit Coordinator

final class OPTransactionCoordinator: @unchecked Sendable {
    static let shared = OPTransactionCoordinator()

    private struct TransactionFrame {
        var disableActions: Bool
        var animationDuration: CFTimeInterval
        var animationTimingFunction: CAMediaTimingFunction?
        var completionBlock: (() -> Void)?
    }

    private enum PendingTreeOp {
        case insert(parentId: UInt32, layerId: UInt32, index: UInt32)
        case remove(layerId: UInt32)
    }

    private enum PendingAnimOp {
        case add(layer: CALayer, layerId: UInt32, key: String, animation: CAAnimation, defaultDuration: CFTimeInterval, defaultTimingFunction: CAMediaTimingFunction?)
        case remove(layerId: UInt32, key: String)
    }

    #if !os(WASI)
    private let lock = NSRecursiveLock()
    #endif

    private var generation: UInt64 = 1
    private var nextLayerId: UInt32 = 1
    private var sequence: UInt32 = 0

    private var stack: [TransactionFrame] = []
    private var pendingCompletions: [() -> Void] = []

    private var createdLayers: [(id: UInt32, kind: UInt32)] = []
    private var pendingInitialLayers: [CALayer] = []
    private var dirtyLayers: [CALayer] = []
    private var dirtyLayerIds: Set<UInt32> = []
    private var treeOps: [PendingTreeOp] = []
    private var animOps: [PendingAnimOp] = []
    private var destroyedLayerIds: [UInt32] = []

    private init() {}

    @inline(__always)
    private func withLock<T>(_ body: () -> T) -> T {
        #if !os(WASI)
        lock.lock()
        defer { lock.unlock() }
        #endif
        return body()
    }

    private var currentFrame: TransactionFrame {
        stack.last ?? TransactionFrame(
            disableActions: false,
            animationDuration: 0.25,
            animationTimingFunction: nil,
            completionBlock: nil
        )
    }

    func begin() {
        withLock {
            let inherited = currentFrame
            stack.append(TransactionFrame(
                disableActions: inherited.disableActions,
                animationDuration: inherited.animationDuration,
                animationTimingFunction: inherited.animationTimingFunction,
                completionBlock: nil
            ))
        }
    }

    func commit() {
        let shouldFlush: Bool = withLock {
            guard let top = stack.popLast() else { return true }
            if let block = top.completionBlock {
                pendingCompletions.append(block)
            }
            return stack.isEmpty
        }
        if shouldFlush {
            flush()
        }
    }

    func disableActions() -> Bool {
        withLock { currentFrame.disableActions }
    }

    func setDisableActions(_ flag: Bool) {
        withLock {
            if stack.isEmpty {
                stack.append(TransactionFrame(disableActions: flag, animationDuration: 0.25, animationTimingFunction: nil, completionBlock: nil))
            } else {
                stack[stack.count - 1].disableActions = flag
            }
        }
    }

    func animationDuration() -> CFTimeInterval {
        withLock { currentFrame.animationDuration }
    }

    func setAnimationDuration(_ duration: CFTimeInterval) {
        withLock {
            if stack.isEmpty {
                stack.append(TransactionFrame(disableActions: false, animationDuration: duration, animationTimingFunction: nil, completionBlock: nil))
            } else {
                stack[stack.count - 1].animationDuration = duration
            }
        }
    }

    func animationTimingFunction() -> CAMediaTimingFunction? {
        withLock { currentFrame.animationTimingFunction }
    }

    func setAnimationTimingFunction(_ function: CAMediaTimingFunction?) {
        withLock {
            if stack.isEmpty {
                stack.append(TransactionFrame(disableActions: false, animationDuration: 0.25, animationTimingFunction: function, completionBlock: nil))
            } else {
                stack[stack.count - 1].animationTimingFunction = function
            }
        }
    }

    func completionBlock() -> (() -> Void)? {
        withLock { stack.last?.completionBlock }
    }

    func setCompletionBlock(_ block: (() -> Void)?) {
        withLock {
            if stack.isEmpty {
                stack.append(TransactionFrame(disableActions: false, animationDuration: 0.25, animationTimingFunction: nil, completionBlock: block))
            } else {
                stack[stack.count - 1].completionBlock = block
            }
        }
    }

    var hasActiveTransaction: Bool {
        withLock { !stack.isEmpty }
    }

    var hasPendingCommit: Bool {
        withLock {
            !createdLayers.isEmpty
                || !dirtyLayers.isEmpty
                || !treeOps.isEmpty
                || !animOps.isEmpty
                || !destroyedLayerIds.isEmpty
        }
    }

    var lastCommitSequence: UInt32 {
        withLock { sequence }
    }

    func registerNewLayer(kind: UInt32) -> (id: UInt32, generation: UInt64, inActiveTransaction: Bool) {
        withLock {
            let id = nextLayerId
            nextLayerId &+= 1
            createdLayers.append((id: id, kind: kind))
            return (id, generation, !stack.isEmpty)
        }
    }

    func registerInitialTransactionLayer(_ layer: CALayer) {
        withLock {
            pendingInitialLayers.append(layer)
        }
    }

    func markLayerDirty(_ layer: CALayer) {
        withLock {
            guard layer.openPeachGeneration == generation else { return }
            if dirtyLayerIds.insert(layer.openPeachLayerId).inserted {
                dirtyLayers.append(layer)
            }
        }
    }

    func recordInsert(parentId: UInt32, layerId: UInt32, index: UInt32) {
        withLock {
            treeOps.append(.insert(parentId: parentId, layerId: layerId, index: index))
        }
    }

    func recordRemove(layerId: UInt32) {
        withLock {
            treeOps.append(.remove(layerId: layerId))
        }
    }

    func recordAddAnimation(layer: CALayer, key: String, animation: CAAnimation) {
        withLock {
            let frame = currentFrame
            animOps.append(.add(
                layer: layer,
                layerId: layer.openPeachLayerId,
                key: key,
                animation: animation,
                defaultDuration: frame.animationDuration,
                defaultTimingFunction: frame.animationTimingFunction
            ))
        }
    }

    func recordRemoveAnimation(layerId: UInt32, key: String) {
        withLock {
            animOps.append(.remove(layerId: layerId, key: key))
        }
    }

    func recordDestroy(layerId: UInt32, generation layerGen: UInt64) {
        withLock {
            guard layerGen == generation else { return }
            destroyedLayerIds.append(layerId)
        }
    }

    func flush() {
        let snapshot: (
            created: [(id: UInt32, kind: UInt32)],
            initialLayers: [CALayer],
            dirty: [CALayer],
            tree: [PendingTreeOp],
            anims: [PendingAnimOp],
            destroyed: [UInt32],
            completions: [() -> Void]
        ) = withLock {
            let result = (
                created: createdLayers,
                initialLayers: pendingInitialLayers,
                dirty: dirtyLayers,
                tree: treeOps,
                anims: animOps,
                destroyed: destroyedLayerIds,
                completions: pendingCompletions
            )
            createdLayers.removeAll(keepingCapacity: true)
            pendingInitialLayers.removeAll(keepingCapacity: true)
            dirtyLayers.removeAll(keepingCapacity: true)
            dirtyLayerIds.removeAll(keepingCapacity: true)
            treeOps.removeAll(keepingCapacity: true)
            animOps.removeAll(keepingCapacity: true)
            destroyedLayerIds.removeAll(keepingCapacity: true)
            pendingCompletions.removeAll(keepingCapacity: true)
            return result
        }

        for layer in snapshot.initialLayers {
            layer.markInitialTransactionFlushed()
        }

        // Run displayIfNeeded() on dirty layers before encoding fields/contents.
        for layer in snapshot.dirty {
            layer.displayIfNeeded()
        }

        var ops: [OPCommitOp] = []
        ops.reserveCapacity(snapshot.created.count + snapshot.dirty.count + snapshot.tree.count + snapshot.anims.count + snapshot.destroyed.count)

        for entry in snapshot.created {
            ops.append(.create(id: entry.id, kind: entry.kind))
        }

        for layer in snapshot.dirty {
            let fields = layer.takeDirtyFieldValues()
            if !fields.isEmpty {
                ops.append(.setLayer(id: layer.openPeachLayerId, fields: fields))
            }
            if let content = layer.takeDirtyContent() {
                ops.append(.setContent(id: layer.openPeachLayerId, content: content))
            }
        }

        for op in snapshot.tree {
            switch op {
            case let .insert(parentId, layerId, index):
                ops.append(.insert(parent: parentId, id: layerId, index: index))
            case let .remove(layerId):
                ops.append(.remove(id: layerId))
            }
        }

        let destroyedSet = Set(snapshot.destroyed)
        let commitTime = op_clock_now()
        for op in snapshot.anims {
            switch op {
            case let .add(layer, layerId, key, animation, defaultDuration, defaultTimingFunction):
                if destroyedSet.contains(layerId) {
                    continue
                }
                layer.markAnimationCommitted(key: key, commitTime: commitTime)
                if let commitAnim = OPAnimationEncoder.makeCommitAnimation(
                    layerId: layerId,
                    key: key,
                    animation: animation,
                    commitTime: commitTime,
                    defaultDuration: defaultDuration,
                    defaultTimingFunction: defaultTimingFunction
                ) {
                    ops.append(.addAnimation(commitAnim))
                }
            case let .remove(layerId, key):
                ops.append(.removeAnimation(id: layerId, key: key))
            }
        }

        for id in snapshot.destroyed {
            ops.append(.destroy(id: id))
        }

        if !ops.isEmpty {
            let commitSeq: UInt32 = withLock {
                sequence &+= 1
                return sequence
            }
            let bytes = OPCommitEncoder.encode(sequence: commitSeq, ops: ops)
            bytes.withUnsafeBufferPointer { buffer in
                _ = op_commit(buffer.baseAddress, UInt32(buffer.count))
            }
        }

        for completion in snapshot.completions {
            completion()
        }
    }

    func resetForTesting() {
        let released: ([CALayer], [CALayer]) = withLock {
            generation &+= 1
            nextLayerId = 1
            sequence = 0
            stack.removeAll()
            pendingCompletions.removeAll()
            createdLayers.removeAll()
            let oldInitial = pendingInitialLayers
            pendingInitialLayers.removeAll()
            let old = dirtyLayers
            dirtyLayers.removeAll()
            dirtyLayerIds.removeAll()
            treeOps.removeAll()
            animOps.removeAll()
            destroyedLayerIds.removeAll()
            return (old, oldInitial)
        }
        _ = released
    }
}
