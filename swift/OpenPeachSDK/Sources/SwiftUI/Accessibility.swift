import Foundation
import UIKit

// MARK: - Actions

public struct AccessibilityActionKind: Equatable, Sendable {
    internal let name: String
    public static let `default` = AccessibilityActionKind(name: "default")
    public static let escape = AccessibilityActionKind(name: "escape")
    public static let magicTap = AccessibilityActionKind(name: "magicTap")
    public static let delete = AccessibilityActionKind(name: "delete")
    public static let showMenu = AccessibilityActionKind(name: "showMenu")

    internal init(name: String) { self.name = name }

    public init(named name: Text) { self.init(name: name.content) }
}

public enum AccessibilityAdjustmentDirection: Equatable, Hashable, Sendable {
    case increment
    case decrement
}

/// The actions an assistive technology can run on a view.
@MainActor
internal final class _AccessibilityActions {
    private struct Entry {
        weak var view: UIView?
        let actions: _AccessibilityActions
    }
    private static var entries: [ObjectIdentifier: Entry] = [:]

    var handlers: [String: () -> Void] = [:]
    var adjust: ((AccessibilityAdjustmentDirection) -> Void)?
    var opensMenu = false
    /// What a control is, for a view whose subviews do not tell.
    var describe: (@MainActor (_AccessibilityNode) -> _AccessibilityNode)?

    static func of(_ view: UIView) -> _AccessibilityActions? {
        entries[ObjectIdentifier(view)].flatMap { $0.view === view ? $0.actions : nil }
    }

    static func makeIfNeeded(for view: UIView) -> _AccessibilityActions {
        if let existing = of(view) { return existing }
        entries = entries.filter { $0.value.view != nil }
        let actions = _AccessibilityActions()
        entries[ObjectIdentifier(view)] = Entry(view: view, actions: actions)
        return actions
    }

    /// Runs the action on the view or the nearest view around it that has one.
    static func perform(_ kind: AccessibilityActionKind, from view: UIView) -> Bool {
        var current: UIView? = view
        while let candidate = current {
            if let handler = of(candidate)?.handlers[kind.name] {
                handler()
                return true
            }
            current = candidate.superview
        }
        return false
    }
}

public extension View {
    nonisolated func accessibilityAction(
        _ actionKind: AccessibilityActionKind = .default, _ handler: @escaping () -> Void
    ) -> _ViewEffectModifierView<Self> {
        nonisolated(unsafe) let handler = handler
        return _ViewEffectModifierView(content: self) { view in
            _AccessibilityActions.makeIfNeeded(for: view).handlers[actionKind.name] = handler
        }
    }

    nonisolated func accessibilityAction(named name: Text, _ handler: @escaping () -> Void) -> _ViewEffectModifierView<Self> {
        accessibilityAction(AccessibilityActionKind(named: name), handler)
    }

    nonisolated func accessibilityAction(named nameKey: LocalizedStringKey, _ handler: @escaping () -> Void) -> _ViewEffectModifierView<Self> {
        accessibilityAction(named: Text(nameKey), handler)
    }

    @_disfavoredOverload
    nonisolated func accessibilityAction<S: StringProtocol>(named name: S, _ handler: @escaping () -> Void) -> _ViewEffectModifierView<Self> {
        accessibilityAction(AccessibilityActionKind(name: String(name)), handler)
    }

    nonisolated func accessibilityAdjustableAction(
        _ handler: @escaping (AccessibilityAdjustmentDirection) -> Void
    ) -> _ViewEffectModifierView<Self> {
        nonisolated(unsafe) let handler = handler
        return _ViewEffectModifierView(content: self) { view in
            _AccessibilityActions.makeIfNeeded(for: view).adjust = handler
            view.accessibilityTraits.formUnion(.adjustable)
        }
    }
}

/// Changes something on the view its content drew that neither layout nor drawing depends on.
nonisolated public struct _ViewEffectModifierView<Content: View>: View {
    public typealias Body = Never
    internal let content: Content
    internal let effect: @MainActor (UIView) -> Void
    public var body: Never { fatalError("_ViewEffectModifierView is a primitive view") }
}

extension _ViewEffectModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let node = _renderAnyView(content, context: context.child("viewEffect"))
        effect(node.view)
        return node
    }
}

// MARK: - Accessibility focus

/// Where an assistive technology's focus is. The browser has none, so it is wherever the app put it.
@propertyWrapper
public struct AccessibilityFocusState<Value: Hashable>: _OpenPeachDynamicProperty {
    @propertyWrapper
    public struct Binding {
        fileprivate let state: FocusState<Value>.Binding
        public var wrappedValue: Value {
            get { state.wrappedValue }
            nonmutating set { state.wrappedValue = newValue }
        }
        public var projectedValue: AccessibilityFocusState<Value>.Binding { self }
    }

    private let state: FocusState<Value>

    public init() where Value == Bool { state = FocusState() }

    public init<T: Hashable>() where Value == T? { state = FocusState() }

    public var wrappedValue: Value {
        get { state.wrappedValue }
        nonmutating set { state.wrappedValue = newValue }
    }

    public var projectedValue: Binding { Binding(state: state.projectedValue) }

    @MainActor
    internal func _bind(
        store: _OpenPeachStateStore, key: String, environment: EnvironmentValues,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        state._bind(store: store, key: key, environment: environment, onInvalidate: onInvalidate)
    }
}

public extension View {
    nonisolated func accessibilityFocused(_ condition: AccessibilityFocusState<Bool>.Binding) -> Self { self }

    nonisolated func accessibilityFocused<Value: Hashable>(
        _ binding: AccessibilityFocusState<Value>.Binding, equals value: Value
    ) -> Self { self }

    nonisolated func accessibilityFocused<Value: Hashable>(
        _ binding: AccessibilityFocusState<Value?>.Binding, equals value: Value
    ) -> Self { self }
}

// MARK: - Announcements

/// Messages to assistive technologies. None can listen from here, so posting one ends with it.
public enum AccessibilityNotification {
    public struct Announcement: Sendable {
        public let message: AttributedString

        public init(_ message: String) { self.message = AttributedString(message) }
        public init(_ message: AttributedString) { self.message = message }

        public func post() {}
    }
}

public extension AttributeScopes {
    struct AccessibilitySpeechAttributes: AttributeScope {
        public let accessibilitySpeechAnnouncementPriority: AnnouncementPriorityAttribute

        public enum AnnouncementPriorityAttribute: AttributedStringKey {
            public enum Value: Hashable, Sendable { case low, `default`, high }
            public static let name = "accessibilitySpeechAnnouncementPriority"
        }
    }
}

public extension AttributeDynamicLookup {
    subscript<T: AttributedStringKey>(
        dynamicMember keyPath: KeyPath<AttributeScopes.AccessibilitySpeechAttributes, T>
    ) -> T { self[T.self] }
}

// MARK: - Elements

public struct _AccessibilityElementModifierView<Content: View>: View {
    public typealias Body = Never
    internal let content: Content
    internal let children: AccessibilityChildBehavior
    public var body: Never { fatalError("_AccessibilityElementModifierView is a primitive view") }
}

extension _AccessibilityElementModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let child = _renderAnyView(content, context: context.child("accessibilityElement"))
        let (group, _) = context.reuseOrCreateView(as: _AccessibilityGroupView.self) { _AccessibilityGroupView() }
        group.children = children
        var node = child._wrapped(in: group)
        node.accessibilityTraits = []
        return node
    }
}

public extension View {
    func accessibilityElement(children: AccessibilityChildBehavior = .ignore) -> _AccessibilityElementModifierView<Self> {
        _AccessibilityElementModifierView<Self>(content: self, children: children)
    }
}

// MARK: - Traits

public struct _AccessibilityTraitsModifierView<Content: View>: View {
    public typealias Body = Never
    internal let content: Content
    internal let added: AccessibilityTraits
    internal let removed: AccessibilityTraits
    public var body: Never { fatalError("_AccessibilityTraitsModifierView is a primitive view") }
}

extension _AccessibilityTraitsModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var node = _renderAnyView(content, context: context.child("accessibilityTraits"))
        if removed != [] {
            // The view may have a trait of its own, as a button does, so the removal is kept beside it.
            let (group, _) = context.reuseOrCreateView(as: _AccessibilityGroupView.self) { _AccessibilityGroupView() }
            group.removedTraits = removed._uiTraits
            node = node._wrapped(in: group)
        }
        node.accessibilityTraits = node.accessibilityTraits.union(added).subtracting(removed)
        node.view.accessibilityTraits = node.accessibilityTraits._uiTraits
        node.view.accessibilityViewIsModal = node.accessibilityTraits.contains(.isModal)
        return node
    }
}

public extension View {
    func accessibilityAddTraits(_ traits: AccessibilityTraits) -> _AccessibilityTraitsModifierView<Self> {
        _AccessibilityTraitsModifierView<Self>(content: self, added: traits, removed: [])
    }

    func accessibilityRemoveTraits(_ traits: AccessibilityTraits) -> _AccessibilityTraitsModifierView<Self> {
        _AccessibilityTraitsModifierView<Self>(content: self, added: [], removed: traits)
    }
}

extension AccessibilityTraits {
    /// UIKit has a property of its own for `isModal`.
    internal var _uiTraits: UIAccessibilityTraits {
        let pairs: [(AccessibilityTraits, UIAccessibilityTraits)] = [
            (.isButton, .button), (.isHeader, .header), (.isSelected, .selected), (.isLink, .link),
            (.isSearchField, .searchField), (.isImage, .image), (.playsSound, .playsSound),
            (.isKeyboardKey, .keyboardKey), (.isStaticText, .staticText), (.isSummaryElement, .summaryElement),
            (.updatesFrequently, .updatesFrequently), (.startsMediaSession, .startsMediaSession),
            (.allowsDirectInteraction, .allowsDirectInteraction), (.causesPageTurn, .causesPageTurn), (.isToggle, ._toggle),
        ]
        return pairs.reduce(into: UIAccessibilityTraits.none) { if contains($1.0) { $0.formUnion($1.1) } }
    }
}
