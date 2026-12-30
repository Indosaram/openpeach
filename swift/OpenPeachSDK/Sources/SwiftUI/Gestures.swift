import CoreGraphics
import Foundation
import QuartzCore
import UIKit

// MARK: - GestureState

/// State that a gesture updates while it runs and that returns to its initial value when it ends.
@propertyWrapper
public struct GestureState<Value>: _OpenPeachDynamicProperty {
    private var state: State<Value>
    private let initialValue: Value
    private let resetTransaction: (Value) -> Transaction

    public init(wrappedValue: Value) {
        self.init(wrappedValue: wrappedValue, resetTransaction: Transaction())
    }

    public init(initialValue: Value) {
        self.init(wrappedValue: initialValue)
    }

    public init(wrappedValue: Value, resetTransaction: Transaction) {
        self.init(wrappedValue: wrappedValue) { _, transaction in transaction = resetTransaction }
    }

    public init(wrappedValue: Value, reset: @escaping (Value, inout Transaction) -> Void) {
        self.state = State(wrappedValue: wrappedValue)
        self.initialValue = wrappedValue
        self.resetTransaction = { value in
            var transaction = Transaction()
            reset(value, &transaction)
            return transaction
        }
    }

    public var wrappedValue: Value { state.wrappedValue }
    public var projectedValue: GestureState<Value> { self }

    internal func update(_ body: (inout Value, inout Transaction) -> Void) {
        var value = state.wrappedValue
        var transaction = Transaction()
        body(&value, &transaction)
        withTransaction(transaction) { state.wrappedValue = value }
    }

    internal func reset() {
        withTransaction(resetTransaction(state.wrappedValue)) { state.wrappedValue = initialValue }
    }

    @MainActor
    internal func _bind(
        store: _OpenPeachStateStore, key: String, environment: EnvironmentValues,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        state._bind(store: store, key: key, environment: environment, onInvalidate: onInvalidate)
    }
}

public extension GestureState where Value: ExpressibleByNilLiteral {
    init(resetTransaction: Transaction = Transaction()) {
        self.init(wrappedValue: nil, resetTransaction: resetTransaction)
    }
}

public struct GestureStateGesture<Base: Gesture, State>: Gesture {
    public typealias Value = Base.Value
    public var base: Base
    public var state: GestureState<State>
    public var body: (Base.Value, inout State, inout Transaction) -> Void

    public init(
        base: Base, state: GestureState<State>, body: @escaping (Base.Value, inout State, inout Transaction) -> Void
    ) {
        self.base = base
        self.state = state
        self.body = body
    }
}

public extension Gesture {
    func updating<State>(
        _ state: GestureState<State>, body: @escaping (Value, inout State, inout Transaction) -> Void
    ) -> GestureStateGesture<Self, State> {
        GestureStateGesture(base: self, state: state, body: body)
    }
}

extension GestureStateGesture: _DragGestureResolvable
where Base: _DragGestureResolvable, Base.Value == DragGesture.Value {
    var _resolvedDrag: _ResolvedDragGesture {
        var resolved = base._resolvedDrag
        let (state, body) = (state, body)
        resolved.onChanged.append { value in
            state.update { current, transaction in body(value, &current, &transaction) }
        }
        resolved.onReset.append { state.reset() }
        return resolved
    }
}

// MARK: - Recognizers

/// Tells an interactive view when a finger is down on it. It never recognizes a gesture itself.
@MainActor
internal final class _OpenPeachPressRecognizer: UIGestureRecognizer {
    /// Another recognizer that takes the touch fails this one, which also ends the press.
    override var state: State {
        didSet {
            if state == .failed { (view as? _OpenPeachInteractiveView)?.setPressed(false) }
        }
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        (view as? _OpenPeachInteractiveView)?.setPressed(true)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { state = .failed }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { state = .failed }
}

// MARK: - UIGestureRecognizerRepresentable

@MainActor
@preconcurrency
public protocol UIGestureRecognizerRepresentable {
    associatedtype UIGestureRecognizerType: UIGestureRecognizer
    associatedtype Coordinator = Void
    typealias Context = UIGestureRecognizerRepresentableContext<Self>
    typealias CoordinateSpaceConverter = UIGestureRecognizerRepresentableCoordinateSpaceConverter

    @MainActor @preconcurrency func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator
    @MainActor @preconcurrency func makeUIGestureRecognizer(context: Context) -> UIGestureRecognizerType
    @MainActor @preconcurrency func updateUIGestureRecognizer(_ recognizer: UIGestureRecognizerType, context: Context)
    @MainActor @preconcurrency func handleUIGestureRecognizerAction(
        _ recognizer: UIGestureRecognizerType, context: Context
    )
}

public extension UIGestureRecognizerRepresentable {
    func updateUIGestureRecognizer(_ recognizer: UIGestureRecognizerType, context: Context) {}
    func handleUIGestureRecognizerAction(_ recognizer: UIGestureRecognizerType, context: Context) {}
}

public extension UIGestureRecognizerRepresentable where Coordinator == Void {
    func makeCoordinator(converter: CoordinateSpaceConverter) {}
}

public struct UIGestureRecognizerRepresentableContext<Representable: UIGestureRecognizerRepresentable> {
    public let coordinator: Representable.Coordinator
    public let converter: UIGestureRecognizerRepresentableCoordinateSpaceConverter
}

/// Converts a recognizer's locations into the coordinate spaces of SwiftUI views.
@MainActor
public struct UIGestureRecognizerRepresentableCoordinateSpaceConverter {
    private final class Source { weak var recognizer: UIGestureRecognizer? }
    private let source = Source()

    internal init() {}

    internal func attach(_ recognizer: UIGestureRecognizer) { source.recognizer = recognizer }

    public var localLocation: CGPoint { location(in: .local) }
    public var localTranslation: CGPoint? { translation(in: .local) }
    public var localVelocity: CGPoint? { velocity(in: .local) }

    public func location(in space: CoordinateSpace) -> CGPoint {
        guard let recognizer = source.recognizer, let view = recognizer.view else { return .zero }
        return space._convert(recognizer.location(in: view), from: view)
    }

    public func translation(in space: CoordinateSpace) -> CGPoint? {
        (source.recognizer as? UIPanGestureRecognizer).flatMap { vector($0.translation(in: $0.view), in: space) }
    }

    public func velocity(in space: CoordinateSpace) -> CGPoint? {
        (source.recognizer as? UIPanGestureRecognizer).flatMap { vector($0.velocity(in: $0.view), in: space) }
    }

    private func vector(_ vector: CGPoint, in space: CoordinateSpace) -> CGPoint? {
        guard let view = source.recognizer?.view else { return nil }
        let (start, end) = (space._convert(CGPoint.zero, from: view), space._convert(vector, from: view))
        return CGPoint(x: end.x - start.x, y: end.y - start.y)
    }

    public func convert(globalPoint: CGPoint, to space: CoordinateSpace = .local) -> CGPoint {
        guard let view = source.recognizer?.view else { return globalPoint }
        return space._convert(view.convert(globalPoint, from: view.window), from: view)
    }
}

nonisolated public struct _RecognizerModifierView<Content: View, Representable: UIGestureRecognizerRepresentable>: View {
    public typealias Body = Never
    internal let content: Content
    internal let representable: Representable
    public var body: Never { fatalError("_RecognizerModifierView is a primitive view") }
}

@MainActor
private final class _RecognizerHostView<Representable: UIGestureRecognizerRepresentable>: UIView {
    private var recognizer: Representable.UIGestureRecognizerType?
    private var context: Representable.Context?
    private var representable: Representable?

    /// A gesture modifier takes only touches that reach its content, not empty space left when that content is offset.
    override var _takesTouchesItself: Bool { false }

    override func point(inside point: CGPoint, with event: Any? = nil) -> Bool {
        super.point(inside: point, with: event) || _overflowContains(point)
    }

    func show(_ next: Representable) {
        representable = next
        if let recognizer, let context {
            next.updateUIGestureRecognizer(recognizer, context: context)
            return
        }
        let converter = Representable.CoordinateSpaceConverter()
        let context = Representable.Context(
            coordinator: next.makeCoordinator(converter: converter), converter: converter
        )
        let recognizer = next.makeUIGestureRecognizer(context: context)
        converter.attach(recognizer)
        recognizer.addTarget { [weak self, weak recognizer] _ in
            guard let self, let recognizer, let context = self.context else { return }
            self.representable?.handleUIGestureRecognizerAction(recognizer, context: context)
        }
        self.context = context
        self.recognizer = recognizer
        addGestureRecognizer(recognizer)
        next.updateUIGestureRecognizer(recognizer, context: context)
    }
}

extension _RecognizerModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let child = _renderAnyView(content, context: context.child("recognizer"))
        let (host, _) = context.reuseOrCreateView(as: _RecognizerHostView<Representable>.self) {
            _RecognizerHostView<Representable>()
        }
        _bindDynamicProperties(of: representable, context: context)
        let node = child._wrapped(in: host)
        host.show(representable)
        return node
    }
}

public extension View {
    nonisolated func gesture<Representable: UIGestureRecognizerRepresentable>(
        _ representable: Representable
    ) -> _RecognizerModifierView<Self, Representable> {
        nonisolated(unsafe) let representable = representable
        return _RecognizerModifierView(content: self, representable: representable)
    }
}
