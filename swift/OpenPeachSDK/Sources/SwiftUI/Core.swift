@_exported import CoreGraphics
@_exported import OpenPeachFoundation
@_exported import OpenPeachObservation
@_exported import QuartzCore
@_exported import UIKit

public struct _OpenPeachInitTag: Sendable {
    public init() {}
}

// MARK: - View Protocol

@MainActor @preconcurrency
public protocol View {
    associatedtype Body: View
    @MainActor @preconcurrency @ViewBuilder var body: Self.Body { get }
}

extension Never: View {
    public typealias Body = Never
    public var body: Never { fatalError("Never has no body") }
}

// MARK: - EmptyView

public typealias EmptyView = _OpenPeachEmptyView

public struct _OpenPeachEmptyView: View {
    public typealias Body = Never
    nonisolated public init() {}
    public var body: Never { fatalError("EmptyView is a primitive view") }
}

// MARK: - TupleView

public struct TupleView<T>: View {
    public typealias Body = Never
    public let value: T
    public init(_ value: T) { self.value = value }
    public var body: Never { fatalError("TupleView is a primitive view") }
}

// MARK: - _ConditionalContent

public struct _ConditionalContent<TrueContent: View, FalseContent: View>: View {
    public typealias Body = Never

    public enum Storage {
        case trueContent(TrueContent)
        case falseContent(FalseContent)
    }

    public let storage: Storage

    public init(storage: Storage) {
        self.storage = storage
    }

    public var body: Never { fatalError("_ConditionalContent is a primitive view") }
}

// MARK: - AnyView

public struct AnyView: View {
    public typealias Body = Never
    internal let _render: @MainActor (_OpenPeachRenderContext) -> _RenderedNode

    public init<V: View>(_ view: V) {
        nonisolated(unsafe) let captured = view
        self._render = { ctx in
            _renderAnyView(captured, context: ctx)
        }
    }

    public init<V: View>(erasing view: V) {
        self.init(view)
    }

    public var body: Never { fatalError("AnyView is a primitive view") }
}

// MARK: - ViewBuilder

@MainActor @preconcurrency
@resultBuilder
public struct ViewBuilder {
    public static func buildBlock() -> EmptyView { EmptyView() }

    public static func buildBlock<Content: View>(_ content: Content) -> Content { content }

    public static func buildBlock<C0: View, C1: View>(_ c0: C0, _ c1: C1) -> TupleView<(C0, C1)> {
        TupleView((c0, c1))
    }

    public static func buildBlock<C0: View, C1: View, C2: View>(
        _ c0: C0, _ c1: C1, _ c2: C2
    ) -> TupleView<(C0, C1, C2)> {
        TupleView((c0, c1, c2))
    }

    public static func buildBlock<C0: View, C1: View, C2: View, C3: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3
    ) -> TupleView<(C0, C1, C2, C3)> {
        TupleView((c0, c1, c2, c3))
    }

    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4
    ) -> TupleView<(C0, C1, C2, C3, C4)> {
        TupleView((c0, c1, c2, c3, c4))
    }

    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5
    ) -> TupleView<(C0, C1, C2, C3, C4, C5)> {
        TupleView((c0, c1, c2, c3, c4, c5))
    }

    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View, C6: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5, _ c6: C6
    ) -> TupleView<(C0, C1, C2, C3, C4, C5, C6)> {
        TupleView((c0, c1, c2, c3, c4, c5, c6))
    }

    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View, C6: View, C7: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5, _ c6: C6, _ c7: C7
    ) -> TupleView<(C0, C1, C2, C3, C4, C5, C6, C7)> {
        TupleView((c0, c1, c2, c3, c4, c5, c6, c7))
    }

    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View, C6: View, C7: View, C8: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5, _ c6: C6, _ c7: C7, _ c8: C8
    ) -> TupleView<(C0, C1, C2, C3, C4, C5, C6, C7, C8)> {
        TupleView((c0, c1, c2, c3, c4, c5, c6, c7, c8))
    }

    public static func buildBlock<C0: View, C1: View, C2: View, C3: View, C4: View, C5: View, C6: View, C7: View, C8: View, C9: View>(
        _ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5, _ c6: C6, _ c7: C7, _ c8: C8, _ c9: C9
    ) -> TupleView<(C0, C1, C2, C3, C4, C5, C6, C7, C8, C9)> {
        TupleView((c0, c1, c2, c3, c4, c5, c6, c7, c8, c9))
    }

    /// Any longer list of views.
    public static func buildBlock<each Content: View>(
        _ content: repeat each Content, _op: _OpenPeachInitTag = .init()
    ) -> TupleView<(repeat each Content)> {
        TupleView((repeat each content))
    }

    public static func buildOptional<Content: View>(_ content: Content?) -> _ConditionalContent<Content, EmptyView> {
        if let content {
            return _ConditionalContent(storage: .trueContent(content))
        }
        return _ConditionalContent(storage: .falseContent(EmptyView()))
    }

    public static func buildEither<TrueContent: View, FalseContent: View>(
        first: TrueContent
    ) -> _ConditionalContent<TrueContent, FalseContent> {
        _ConditionalContent(storage: .trueContent(first))
    }

    public static func buildEither<TrueContent: View, FalseContent: View>(
        second: FalseContent
    ) -> _ConditionalContent<TrueContent, FalseContent> {
        _ConditionalContent(storage: .falseContent(second))
    }

    public static func buildLimitedAvailability<Content: View>(_ content: Content) -> Content {
        content
    }

    public static func buildArray<Content: View>(_ components: [Content]) -> _ViewArray<Content> {
        _ViewArray(components)
    }
}

public struct _ViewArray<Content: View>: View {
    public typealias Body = Never
    public let views: [Content]
    public init(_ views: [Content]) { self.views = views }
    public var body: Never { fatalError("_ViewArray is a primitive view") }
}

// MARK: - Group

public struct Group<Content: View>: View {
    public typealias Body = Never
    public let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var body: Never { fatalError("Group is a primitive view") }
}

// MARK: - ForEach

public struct ForEach<Data: RandomAccessCollection, ID: Hashable, Content> {
    public let data: Data
    public let idKeyPath: KeyPath<Data.Element, ID>
    public let content: (Data.Element) -> Content

    public init(
        _ data: Data,
        id: KeyPath<Data.Element, ID>,
        @ViewBuilder content: @escaping (Data.Element) -> Content
    ) where Content: View {
        self.data = data
        self.idKeyPath = id
        self.content = content
    }

    public init(
        _ data: Data,
        id: KeyPath<Data.Element, ID>,
        _content: @escaping (Data.Element) -> Content
    ) {
        self.data = data
        self.idKeyPath = id
        self.content = _content
    }
}

extension ForEach: View where Content: View {
    public typealias Body = Never
    public var body: Never { fatalError("ForEach is a primitive view") }
}

extension ForEach where Data.Element: Identifiable, ID == Data.Element.ID, Content: View {
    public init(
        _ data: Data,
        _op: _OpenPeachInitTag = .init(),
        @ViewBuilder content: @escaping (Data.Element) -> Content
    ) {
        _ = _op
        self.init(data, id: \.id, content: content)
    }
}

extension ForEach where Data == Range<Int>, ID == Int, Content: View {
    public init(
        _ data: Range<Int>,
        @ViewBuilder content: @escaping (Int) -> Content
    ) {
        self.init(data, id: \.self, content: content)
    }
}

// MARK: - App & Scene

@MainActor @preconcurrency
public protocol Scene {
    associatedtype Body: Scene
    @MainActor @preconcurrency @SceneBuilder var body: Self.Body { get }
}

extension Never: Scene {}

@MainActor @preconcurrency
@resultBuilder
public struct SceneBuilder {
    public static func buildBlock<Content: Scene>(_ content: Content) -> Content {
        content
    }
}

public struct WindowGroup<Content: View>: Scene {
    public typealias Body = Never
    public let content: () -> Content

    public init(@ViewBuilder content: @escaping () -> Content) {
        self.content = content
    }

    public init(_ title: String, @ViewBuilder content: @escaping () -> Content) {
        _ = title
        self.content = content
    }

    public var body: Never { fatalError("WindowGroup is a primitive scene") }
}

@MainActor @preconcurrency
public protocol App {
    associatedtype Body: Scene
    @MainActor @preconcurrency init()
    @MainActor @preconcurrency @SceneBuilder var body: Self.Body { get }
}

extension App {
    @MainActor
    public static func main() {
        let app = Self()
        let application = UIApplication.shared
        _ = application.delegate?.application(application, didFinishLaunchingWithOptions: nil)
        _mountSwiftUIApp(app)
    }
}
