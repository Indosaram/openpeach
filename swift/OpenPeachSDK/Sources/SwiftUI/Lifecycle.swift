import Foundation
import UIKit

// onAppear, onDisappear, onChange and task, driven by the reconciler: a modifier appears in the
// first pass that draws it, changes when a later pass sees another value, and disappears in the
// first pass that no longer draws it. Actions run after the pass, never while the tree is built.

@MainActor
internal final class _LifecycleRecord {
    var value: Any?
    var onDisappear: (() -> Void)?
    /// Runs after every layout while the modifier is drawn.
    var afterLayout: (() -> Void)?
    var task: Task<Void, Never>?

    func disappear() {
        task?.cancel()
        task = nil
        onDisappear?()
        onDisappear = nil
    }
}

nonisolated public struct _LifecycleModifierView<Content: View>: View {
    public typealias Body = Never
    internal let content: Content
    internal let update: @MainActor (_LifecycleRecord, _ isNew: Bool) -> (() -> Void)?

    internal init(
        content: Content,
        update: @escaping @MainActor (_LifecycleRecord, _ isNew: Bool) -> (() -> Void)?
    ) {
        self.content = content
        self.update = update
    }

    public var body: Never { fatalError("_LifecycleModifierView is a primitive view") }
}

@MainActor
extension _LifecycleModifierView: _ToolbarButtonExtractable where Content: _ToolbarButtonExtractable {
    var _toolbarTitle: String? { content._toolbarTitle }
    var _toolbarSystemImage: String? { content._toolbarSystemImage }
    var _toolbarAction: (() -> Void)? { content._toolbarAction }
}

public extension View {
    nonisolated func onAppear(perform action: (() -> Void)? = nil) -> _LifecycleModifierView<Self> {
        nonisolated(unsafe) let action = action
        return _LifecycleModifierView(content: self) { _, isNew in isNew ? action : nil }
    }

    nonisolated func onDisappear(perform action: (() -> Void)? = nil) -> _LifecycleModifierView<Self> {
        nonisolated(unsafe) let action = action
        return _LifecycleModifierView(content: self) { record, _ in
            record.onDisappear = action
            return nil
        }
    }

    nonisolated func task(
        name: String? = nil,
        priority: TaskPriority = .userInitiated,
        file: String = #fileID,
        line: Int = #line,
        @_inheritActorContext _ action: sending @escaping @isolated(any) () async -> Void
    ) -> _LifecycleModifierView<Self> {
        // One value for the whole lifetime: started on appearance, cancelled on disappearance.
        _task(id: true, name: name, priority: priority, action)
    }

    nonisolated func task<T: Equatable>(
        id value: T,
        name: String? = nil,
        priority: TaskPriority = .userInitiated,
        file: String = #fileID,
        line: Int = #line,
        @_inheritActorContext _ action: sending @escaping @isolated(any) () async -> Void
    ) -> _LifecycleModifierView<Self> {
        _task(id: value, name: name, priority: priority, action)
    }

    nonisolated private func _task<T: Equatable>(
        id value: T,
        name: String?,
        priority: TaskPriority,
        _ action: sending @escaping @isolated(any) () async -> Void
    ) -> _LifecycleModifierView<Self> {
        nonisolated(unsafe) let (value, action) = (value, action)
        return _LifecycleModifierView(content: self) { record, _ in
            if let running = record.value as? T, running == value { return nil }
            record.value = value
            return { [weak record] in
                guard let record else { return }
                record.task?.cancel()
                record.task = Task(name: name, priority: priority) { await action() }
            }
        }
    }

    nonisolated func onChange<V: Equatable>(of value: V, perform action: @escaping (V) -> Void) -> _LifecycleModifierView<Self> {
        _onChange(of: value, initial: false) { _, new in action(new) }
    }

    nonisolated func onChange<V: Equatable>(
        of value: V, initial: Bool = false, _ action: @escaping () -> Void
    ) -> _LifecycleModifierView<Self> {
        _onChange(of: value, initial: initial) { _, _ in action() }
    }

    nonisolated func onChange<V: Equatable>(
        of value: V, initial: Bool = false, _ action: @escaping (_ oldValue: V, _ newValue: V) -> Void
    ) -> _LifecycleModifierView<Self> {
        _onChange(of: value, initial: initial, action)
    }

    nonisolated private func _onChange<V: Equatable>(
        of value: V, initial: Bool, _ action: @escaping (V, V) -> Void
    ) -> _LifecycleModifierView<Self> {
        nonisolated(unsafe) let (value, action) = (value, action)
        return _LifecycleModifierView(content: self) { record, isNew in
            let previous = record.value as? V
            record.value = value
            guard !isNew, let previous else { return initial ? { action(value, value) } : nil }
            return previous == value ? nil : { action(previous, value) }
        }
    }
}

extension _LifecycleModifierView: _OpenPeachMultiChildRenderable, _OpenPeachPrimitiveRenderable {
    @MainActor func _renderChildren(context: _OpenPeachRenderContext) -> [_RenderedNode] {
        record(in: context)
        return _flattenNodes(content, context: context.child("lifecycle"))
    }

    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        record(in: context)
        return _renderAnyView(content, context: context.child("lifecycle"))
    }

    @MainActor internal func record(in context: _OpenPeachRenderContext) {
        guard context.reconciler != nil else { return }
        context.stateStore.recordLifecycle(forKey: context.structuralPath, update: update)
    }
}

// MARK: - Opened URLs

/// The `onOpenURL` actions of the views on the screen.
@MainActor
internal enum _OpenURLActions {
    private static var actions: [(record: ObjectIdentifier, action: (URL) -> Void)] = []

    static func set(_ action: ((URL) -> Void)?, for record: _LifecycleRecord) {
        let id = ObjectIdentifier(record)
        let index = actions.firstIndex { $0.record == id }
        switch (index, action) {
        case let (index?, action?): actions[index].action = action
        case let (index?, nil): actions.remove(at: index)
        case let (nil, action?): actions.append((id, action))
        case (nil, nil): break
        }
    }

    static func open(_ url: URL) -> Bool {
        let current = actions
        current.forEach { $0.action(url) }
        return !current.isEmpty
    }
}

/// Hands the app a URL from outside, as the system does. Returns whether a view took it.
@MainActor
@discardableResult
public func _openPeachOpenURL(_ url: URL) -> Bool { _OpenURLActions.open(url) }

public extension View {
    /// Called with each URL that opens the app, for as long as the view is on the screen.
    nonisolated func onOpenURL(perform action: @escaping (URL) -> Void) -> _LifecycleModifierView<Self> {
        nonisolated(unsafe) let action = action
        return _LifecycleModifierView(content: self) { record, _ in
            _OpenURLActions.set(action, for: record)
            record.onDisappear = { [unowned record] in _OpenURLActions.set(nil, for: record) }
            return nil
        }
    }
}
