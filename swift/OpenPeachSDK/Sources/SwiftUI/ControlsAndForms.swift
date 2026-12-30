import CoreGraphics
import Foundation
import UIKit

// MARK: - LocalizedStringKey

/// The type has a name of its own because Apple's SwiftUICore has `SwiftUI.LocalizedStringKey` too: with the same
/// symbol names, the host compiler takes that module's inlinable bodies for these and aborts (Swift 6.4.4 of Xcode).
public typealias LocalizedStringKey = _LocalizedStringKey

public struct _LocalizedStringKey: ExpressibleByStringLiteral, ExpressibleByStringInterpolation, Equatable, Hashable, Sendable {
    public let key: String
    /// The parts of an interpolation that has styled texts in it.
    internal var pieces: Pieces?

    internal struct Pieces: Hashable, @unchecked Sendable {
        let texts: [Text]

        static func == (lhs: Pieces, rhs: Pieces) -> Bool { lhs.texts.map(\.content) == rhs.texts.map(\.content) }
        func hash(into hasher: inout Hasher) { hasher.combine(texts.map(\.content)) }
    }

    public init(_ value: String) {
        self.key = value
    }

    public init(stringLiteral value: String) {
        self.key = value
    }

    public struct StringInterpolation: StringInterpolationProtocol {
        public var output: String = ""
        internal var texts: [Text] = []
        /// How much of the output is in `texts`.
        internal var textLength = 0

        internal mutating func closeText() {
            if output.count > textLength { texts.append(Text(verbatim: String(output.dropFirst(textLength)))) }
            textLength = output.count
        }

        public init(literalCapacity: Int, interpolationCount: Int) {
            output.reserveCapacity(literalCapacity + interpolationCount * 8)
        }

        public mutating func appendLiteral(_ literal: String) {
            output.append(literal)
        }

        public mutating func appendInterpolation<T>(_ value: T) {
            output.append(String(describing: value))
        }

        public mutating func appendInterpolation(_ value: Text) {
            closeText()
            output.append(value.content)
            textLength = output.count
            texts.append(value)
        }

        public mutating func appendInterpolation(_ value: Image) {
            _ = value
        }

        public mutating func appendInterpolation<F: FormatStyle>(_ input: F.FormatInput, format: F) where F.FormatOutput == String {
            output.append(format.format(input))
        }

        public mutating func appendInterpolation<T>(_ value: T, specifier: String) {
            _ = specifier
            output.append(String(describing: value))
        }
    }

    public init(stringInterpolation: StringInterpolation) {
        self.key = stringInterpolation.output
        guard !stringInterpolation.texts.isEmpty else { return }
        var interpolation = stringInterpolation
        interpolation.closeText()
        pieces = Pieces(texts: interpolation.texts)
    }
}

// MARK: - Form, Picker, Menu, Link, AsyncImage, ViewThatFits

public struct Form<Content: View>: View {
    public let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var body: some View {
        List { content }
    }
}

public struct Picker<Label: View, SelectionValue: Hashable, Content: View>: View {
    public let selection: Binding<SelectionValue>
    public let label: Label
    public let content: Content

    public init(
        selection: Binding<SelectionValue>,
        @ViewBuilder content: () -> Content,
        @ViewBuilder label: () -> Label
    ) {
        self.selection = selection
        self.content = content()
        self.label = label()
    }

    public init(
        selection: Binding<SelectionValue>,
        label: Label,
        @ViewBuilder content: () -> Content
    ) {
        self.selection = selection
        self.label = label
        self.content = content()
    }

    public var body: some View {
        HStack {
            label
            content
        }
    }
}

public extension Picker where Label == Text {
    init(
        _ title: String,
        selection: Binding<SelectionValue>,
        @ViewBuilder content: () -> Content
    ) {
        self.selection = selection
        self.label = Text(title)
        self.content = content()
    }

    init(
        _ titleKey: LocalizedStringKey,
        selection: Binding<SelectionValue>,
        @ViewBuilder content: () -> Content
    ) {
        self.selection = selection
        self.label = Text(titleKey)
        self.content = content()
    }
}

public protocol PickerStyle {}
public struct DefaultPickerStyle: PickerStyle, Sendable { public init() {} }
public struct SegmentedPickerStyle: PickerStyle, Sendable { public init() {} }
public struct MenuPickerStyle: PickerStyle, Sendable { public init() {} }
public struct InlinePickerStyle: PickerStyle, Sendable { public init() {} }
public struct WheelPickerStyle: PickerStyle, Sendable { public init() {} }
public struct NavigationLinkPickerStyle: PickerStyle, Sendable { public init() {} }
public struct PalettePickerStyle: PickerStyle, Sendable { public init() {} }

public extension PickerStyle where Self == DefaultPickerStyle { static var automatic: DefaultPickerStyle { .init() } }
public extension PickerStyle where Self == SegmentedPickerStyle { static var segmented: SegmentedPickerStyle { .init() } }
public extension PickerStyle where Self == MenuPickerStyle { static var menu: MenuPickerStyle { .init() } }
public extension PickerStyle where Self == InlinePickerStyle { static var inline: InlinePickerStyle { .init() } }
public extension PickerStyle where Self == WheelPickerStyle { static var wheel: WheelPickerStyle { .init() } }
public extension PickerStyle where Self == NavigationLinkPickerStyle { static var navigationLink: NavigationLinkPickerStyle { .init() } }
public extension PickerStyle where Self == PalettePickerStyle { static var palette: PalettePickerStyle { .init() } }

internal enum _PickerStyleKind: Equatable, Sendable {
    case automatic
    case segmented
    case menu
    case inline
    case wheel
    case navigationLink
    case palette
}

public extension View {
    func pickerStyle<S: PickerStyle>(_ style: S) -> _ContextModifierView<Self> {
        let kind: _PickerStyleKind
        if style is SegmentedPickerStyle {
            kind = .segmented
        } else if style is MenuPickerStyle {
            kind = .menu
        } else if style is InlinePickerStyle {
            kind = .inline
        } else if style is WheelPickerStyle {
            kind = .wheel
        } else if style is NavigationLinkPickerStyle {
            kind = .navigationLink
        } else if style is PalettePickerStyle {
            kind = .palette
        } else {
            kind = .automatic
        }
        return _ContextModifierView(content: self) { ctx in
            ctx.pickerStyleKind = kind
        }
    }
}

public struct Menu<Label: View, Content: View>: View {
    public typealias Body = Never
    public let label: Label
    public let content: Content
    /// Runs on a tap instead of opening the menu.
    internal var primaryAction: (() -> Void)?

    public init(@ViewBuilder content: () -> Content, @ViewBuilder label: () -> Label) {
        self.content = content()
        self.label = label()
    }

    public init(
        @ViewBuilder content: () -> Content,
        @ViewBuilder label: () -> Label,
        primaryAction: @escaping () -> Void
    ) {
        self.primaryAction = primaryAction
        self.content = content()
        self.label = label()
    }

    public var body: Never { fatalError("Menu is a primitive view") }
}

public extension Menu where Label == Text {
    init(_ title: String, @ViewBuilder content: () -> Content) {
        self.label = Text(title)
        self.content = content()
    }

    init(_ titleKey: LocalizedStringKey, @ViewBuilder content: () -> Content) {
        self.label = Text(titleKey)
        self.content = content()
    }

    init(_ title: String, @ViewBuilder content: () -> Content, primaryAction: @escaping () -> Void) {
        self.primaryAction = primaryAction
        self.label = Text(title)
        self.content = content()
    }
}

public extension Menu where Label == SwiftUI.Label<Text, Image> {
    init(_ title: String, systemImage: String, @ViewBuilder content: () -> Content) {
        self.label = SwiftUI.Label(title, systemImage: systemImage)
        self.content = content()
    }

    init(_ titleKey: LocalizedStringKey, systemImage: String, @ViewBuilder content: () -> Content) {
        self.label = SwiftUI.Label(titleKey, systemImage: systemImage)
        self.content = content()
    }
}

public struct Link<Label: View>: View {
    public let destination: URL
    public let label: Label

    public init(destination: URL, @ViewBuilder label: () -> Label) {
        self.destination = destination
        self.label = label()
    }

    public var body: some View {
        Button(action: {}) {
            label
        }
    }
}

public extension Link where Label == Text {
    init(_ title: String, destination: URL) {
        self.destination = destination
        self.label = Text(title)
    }

    init(_ titleKey: LocalizedStringKey, destination: URL) {
        self.destination = destination
        self.label = Text(titleKey)
    }
}

public enum AsyncImagePhase {
    case empty
    case success(Image)
    case failure(Error)

    public var image: Image? {
        if case .success(let img) = self { return img }
        return nil
    }

    public var error: Error? {
        if case .failure(let err) = self { return err }
        return nil
    }
}

public struct AsyncImage<Content: View>: View {
    private let rendered: Content

    public init(url: URL?, scale: CGFloat = 1) where Content == Image {
        self.rendered = Image(url?.absoluteString ?? "")
        _ = scale
    }

    public init<I: View, P: View>(
        url: URL?,
        scale: CGFloat = 1,
        @ViewBuilder content: @escaping (Image) -> I,
        @ViewBuilder placeholder: @escaping () -> P
    ) where Content == _ConditionalContent<I, P> {
        _ = scale
        if let url {
            self.rendered = _ConditionalContent(storage: .trueContent(content(Image(url.absoluteString))))
        } else {
            self.rendered = _ConditionalContent(storage: .falseContent(placeholder()))
        }
    }

    public init(
        url: URL?,
        scale: CGFloat = 1,
        @ViewBuilder content: @escaping (AsyncImagePhase) -> Content
    ) {
        _ = scale
        if let url {
            self.rendered = content(.success(Image(url.absoluteString)))
        } else {
            self.rendered = content(.empty)
        }
    }

    public var body: some View {
        rendered
    }
}

public struct ViewThatFits<Content: View>: View {
    public let axes: Axis.Set
    public let content: Content

    public init(in axes: Axis.Set = [.horizontal, .vertical], @ViewBuilder content: () -> Content) {
        self.axes = axes
        self.content = content()
    }

    public typealias Body = Never
    public var body: Never { fatalError("ViewThatFits is a primitive view") }
}

extension ViewThatFits: _OpenPeachPrimitiveRenderable {
    /// Draws the first child whose ideal length on `axes` is within the offered one, and the last child if none is.
    /// It draws nothing of its own, so the chosen child also decides the size.
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let offered = context.proposedSize
        let choice = context.stateStore.measuring { () -> (child: _LayoutSubviewProxy, isOnly: Bool)? in
            var children: [_LayoutSubviewProxy] = []
            _collectLayoutChildrenOf(content, context: context.child("fits"), into: &children)
            let ideal = ProposedViewSize(
                width: axes.contains(.horizontal) || !_isSpecified(offered.width) ? nil : offered.width,
                height: axes.contains(.vertical) || !_isSpecified(offered.height) ? nil : offered.height)
            let fitting = children.dropLast().first { child in
                let size = child.renderNode(ideal).size
                return (!axes.contains(.horizontal) || !_isSpecified(offered.width) || size.width <= offered.width)
                    && (!axes.contains(.vertical) || !_isSpecified(offered.height) || size.height <= offered.height)
            }
            return (fitting ?? children.last).map { ($0, children.count == 1) }
        }
        guard let choice else {
            let (empty, _) = context.reuseOrCreateView(as: _LayoutView.self) { _LayoutView(frame: .zero) }
            return _RenderedNode(view: empty, size: .zero)
        }
        // The length without a limit stays one: a stack uses it to find out what a child would take.
        var node = choice.child.renderNode(ProposedViewSize(
            width: offered.width == 0 ? nil : offered.width, height: offered.height == 0 ? nil : offered.height))
        if !choice.isOnly {
            // Another length may choose another child, so a stack has to ask again with the one it settles on.
            if axes.contains(.horizontal) { (node.hasRigidWidth, node.yieldsWidth, node.reRenderWithProposedWidth) = (false, true, nil) }
            if axes.contains(.vertical) { (node.yieldsHeight, node.reRenderWithProposedHeight) = (true, nil) }
        }
        return node
    }
}

// MARK: - LazyVGrid, LazyHGrid, GridItem

public struct GridItem: Equatable, Hashable, Sendable {
    public enum Size: Equatable, Hashable, Sendable {
        case fixed(CGFloat)
        case flexible(minimum: CGFloat = 10, maximum: CGFloat = .infinity)
        case adaptive(minimum: CGFloat, maximum: CGFloat = .infinity)
    }

    public var size: Size
    public var spacing: CGFloat?
    public var alignment: Alignment?

    public init(
        _ size: Size = .flexible(),
        spacing: CGFloat? = nil,
        alignment: Alignment? = nil
    ) {
        self.size = size
        self.spacing = spacing
        self.alignment = alignment
    }
}

public struct LazyVGrid<Content: View>: View {
    public let columns: [GridItem]
    public let alignment: HorizontalAlignment
    public let spacing: CGFloat?
    public let content: Content

    public init(
        columns: [GridItem],
        alignment: HorizontalAlignment = .center,
        spacing: CGFloat? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.columns = columns
        self.alignment = alignment
        self.spacing = spacing
        self.content = content()
    }

    public var body: some View {
        VStack(alignment: alignment, spacing: spacing) {
            content
        }
    }
}

public struct LazyHGrid<Content: View>: View {
    public let rows: [GridItem]
    public let alignment: VerticalAlignment
    public let spacing: CGFloat?
    public let content: Content

    public init(
        rows: [GridItem],
        alignment: VerticalAlignment = .center,
        spacing: CGFloat? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.rows = rows
        self.alignment = alignment
        self.spacing = spacing
        self.content = content()
    }

    public var body: some View {
        HStack(alignment: alignment, spacing: spacing) {
            content
        }
    }
}

// MARK: - Table, TableColumn, TableRow, TableStyle

public protocol TableColumnContent {
    associatedtype TableRowValue: Identifiable
}

public struct TableColumn<RowValue: Identifiable, Sort, Content: View, Label: View>: TableColumnContent {
    public typealias TableRowValue = RowValue
    public let title: String

    @MainActor @preconcurrency
    public init(_ title: String, @ViewBuilder content: @escaping @MainActor (RowValue) -> Content) where Sort == Never, Label == Text {
        self.title = title
        _ = content
    }

    @_disfavoredOverload
    @MainActor @preconcurrency
    public init(_ titleKey: LocalizedStringKey, @ViewBuilder content: @escaping @MainActor (RowValue) -> Content) where Sort == Never, Label == Text {
        self.title = titleKey.key
        _ = content
    }

    @_disfavoredOverload
    @MainActor @preconcurrency
    public init<S: StringProtocol>(_ title: S, @ViewBuilder content: @escaping @MainActor (RowValue) -> Content) where Sort == Never, Label == Text {
        self.title = String(title)
        _ = content
    }

    @MainActor @preconcurrency
    public init(
        _ title: String,
        value keyPath: KeyPath<RowValue, String>
    ) where Sort == KeyPathComparator<RowValue>, Content == Text, Label == Text {
        self.title = title
        _ = keyPath
    }

    @_disfavoredOverload
    @MainActor @preconcurrency
    public init(
        _ titleKey: LocalizedStringKey,
        value keyPath: KeyPath<RowValue, String>
    ) where Sort == KeyPathComparator<RowValue>, Content == Text, Label == Text {
        self.title = titleKey.key
        _ = keyPath
    }

    @MainActor @preconcurrency
    public init<V: Comparable>(
        _ title: String,
        value keyPath: KeyPath<RowValue, V>,
        @ViewBuilder content: @escaping @MainActor (RowValue) -> Content
    ) where Sort == KeyPathComparator<RowValue>, Label == Text {
        self.title = title
        _ = (keyPath, content)
    }

    @_disfavoredOverload
    @MainActor @preconcurrency
    public init<V: Comparable>(
        _ titleKey: LocalizedStringKey,
        value keyPath: KeyPath<RowValue, V>,
        @ViewBuilder content: @escaping @MainActor (RowValue) -> Content
    ) where Sort == KeyPathComparator<RowValue>, Label == Text {
        self.title = titleKey.key
        _ = (keyPath, content)
    }

    @MainActor @preconcurrency
    public init<V: Comparable>(
        _ title: String,
        value keyPath: KeyPath<RowValue, V?>,
        @ViewBuilder content: @escaping @MainActor (RowValue) -> Content
    ) where Sort == KeyPathComparator<RowValue>, Label == Text {
        self.title = title
        _ = (keyPath, content)
    }

    @MainActor @preconcurrency
    public init(
        _ title: String,
        sortUsing comparator: Sort,
        @ViewBuilder content: @escaping @MainActor (RowValue) -> Content
    ) where Label == Text {
        self.title = title
        _ = (comparator, content)
    }

    public func width(_ width: CGFloat? = nil) -> Self {
        _ = width
        return self
    }

    public func width(min: CGFloat? = nil, ideal: CGFloat? = nil, max: CGFloat? = nil) -> Self {
        _ = (min, ideal, max)
        return self
    }
}

public struct _TableColumnsBuilderResult<RowValue: Identifiable>: TableColumnContent {
    public typealias TableRowValue = RowValue
    public init() {}
}

@MainActor @preconcurrency
@resultBuilder
public struct TableColumnBuilder<RowValue: Identifiable> {
    public static func buildExpression<Sort, Content: View, Label: View>(
        _ column: TableColumn<RowValue, Sort, Content, Label>
    ) -> TableColumn<RowValue, Sort, Content, Label> { column }
    public static func buildBlock() -> _TableColumnsBuilderResult<RowValue> { .init() }
    public static func buildBlock<Sort, Content: View, Label: View>(
        _ c: TableColumn<RowValue, Sort, Content, Label>
    ) -> TableColumn<RowValue, Sort, Content, Label> { c }
    @_disfavoredOverload
    public static func buildBlock<C: TableColumnContent>(_ c: C) -> C where C.TableRowValue == RowValue { c }
    public static func buildBlock<C0: TableColumnContent, C1: TableColumnContent>(_ c0: C0, _ c1: C1) -> _TableColumnsBuilderResult<RowValue> where C0.TableRowValue == RowValue, C1.TableRowValue == RowValue { .init() }
    public static func buildBlock<C0: TableColumnContent, C1: TableColumnContent, C2: TableColumnContent>(_ c0: C0, _ c1: C1, _ c2: C2) -> _TableColumnsBuilderResult<RowValue> where C0.TableRowValue == RowValue, C1.TableRowValue == RowValue, C2.TableRowValue == RowValue { .init() }
    public static func buildBlock<C0: TableColumnContent, C1: TableColumnContent, C2: TableColumnContent, C3: TableColumnContent>(_ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3) -> _TableColumnsBuilderResult<RowValue> where C0.TableRowValue == RowValue, C1.TableRowValue == RowValue, C2.TableRowValue == RowValue, C3.TableRowValue == RowValue { .init() }
    public static func buildBlock<C0: TableColumnContent, C1: TableColumnContent, C2: TableColumnContent, C3: TableColumnContent, C4: TableColumnContent>(_ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4) -> _TableColumnsBuilderResult<RowValue> where C0.TableRowValue == RowValue, C1.TableRowValue == RowValue, C2.TableRowValue == RowValue, C3.TableRowValue == RowValue, C4.TableRowValue == RowValue { .init() }
    public static func buildBlock<C0: TableColumnContent, C1: TableColumnContent, C2: TableColumnContent, C3: TableColumnContent, C4: TableColumnContent, C5: TableColumnContent>(_ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5) -> _TableColumnsBuilderResult<RowValue> where C0.TableRowValue == RowValue, C1.TableRowValue == RowValue, C2.TableRowValue == RowValue, C3.TableRowValue == RowValue, C4.TableRowValue == RowValue, C5.TableRowValue == RowValue { .init() }
    public static func buildBlock<C0: TableColumnContent, C1: TableColumnContent, C2: TableColumnContent, C3: TableColumnContent, C4: TableColumnContent, C5: TableColumnContent, C6: TableColumnContent>(_ c0: C0, _ c1: C1, _ c2: C2, _ c3: C3, _ c4: C4, _ c5: C5, _ c6: C6) -> _TableColumnsBuilderResult<RowValue> where C0.TableRowValue == RowValue, C1.TableRowValue == RowValue, C2.TableRowValue == RowValue, C3.TableRowValue == RowValue, C4.TableRowValue == RowValue, C5.TableRowValue == RowValue, C6.TableRowValue == RowValue { .init() }
    public static func buildOptional<C: TableColumnContent>(_ c: C?) -> _TableColumnsBuilderResult<RowValue> where C.TableRowValue == RowValue { .init() }
    public static func buildEither<C: TableColumnContent>(first: C) -> _TableColumnsBuilderResult<RowValue> where C.TableRowValue == RowValue { .init() }
    public static func buildEither<C: TableColumnContent>(second: C) -> _TableColumnsBuilderResult<RowValue> where C.TableRowValue == RowValue { .init() }
}

public protocol TableRowContent {
    associatedtype TableRowValue: Identifiable
}

public struct TableRow<Value: Identifiable>: TableRowContent {
    public typealias TableRowValue = Value
    public let value: Value
    public init(_ value: Value) { self.value = value }
}

public struct _TableRowsBuilderResult<Value: Identifiable>: TableRowContent {
    public typealias TableRowValue = Value
    public init() {}
}

extension ForEach: TableRowContent where Content: TableRowContent {
    public typealias TableRowValue = Content.TableRowValue
}

public extension ForEach where Data.Element: Identifiable, ID == Data.Element.ID, Content: TableRowContent, Content.TableRowValue == Data.Element {
    init(
        _ data: Data,
        @TableRowBuilder<Data.Element> content: @escaping (Data.Element) -> Content
    ) {
        self.init(data, id: \.id, _content: content)
    }
}

public extension ForEach where Content: TableRowContent {
    init(
        _ data: Data,
        id: KeyPath<Data.Element, ID>,
        @TableRowBuilder<Content.TableRowValue> content: @escaping (Data.Element) -> Content
    ) {
        self.init(data, id: id, _content: content)
    }
}

extension Section: TableRowContent where Parent == EmptyView, Footer == EmptyView, Content: TableRowContent {
    public typealias TableRowValue = Content.TableRowValue
}

public extension Section where Parent == EmptyView, Footer == EmptyView, Content: TableRowContent {
    @MainActor
    init<Value: Identifiable>(@TableRowBuilder<Value> content: () -> Content) where Content.TableRowValue == Value {
        self.init(_header: EmptyView(), _content: content(), _footer: EmptyView())
    }
}

@MainActor @preconcurrency
@resultBuilder
public struct TableRowBuilder<Value: Identifiable> {
    public static func buildBlock() -> _TableRowsBuilderResult<Value> { .init() }
    public static func buildBlock<R: TableRowContent>(_ r: R) -> R where R.TableRowValue == Value { r }
    public static func buildBlock<R0: TableRowContent, R1: TableRowContent>(_ r0: R0, _ r1: R1) -> _TableRowsBuilderResult<Value> where R0.TableRowValue == Value, R1.TableRowValue == Value { .init() }
    public static func buildExpression<R: TableRowContent>(_ r: R) -> R where R.TableRowValue == Value { r }
    public static func buildOptional<R: TableRowContent>(_ r: R?) -> _TableRowsBuilderResult<Value> where R.TableRowValue == Value { .init() }
    public static func buildEither<R: TableRowContent>(first: R) -> _TableRowsBuilderResult<Value> where R.TableRowValue == Value { .init() }
    public static func buildEither<R: TableRowContent>(second: R) -> _TableRowsBuilderResult<Value> where R.TableRowValue == Value { .init() }
}

public struct TableForEachContent<Data: RandomAccessCollection>: TableRowContent where Data.Element: Identifiable {
    public typealias TableRowValue = Data.Element
    public init() {}
}

public struct Table<Value: Identifiable, Rows: TableRowContent, Columns: TableColumnContent>: View where Value == Rows.TableRowValue, Rows.TableRowValue == Columns.TableRowValue {
    public init<Data: RandomAccessCollection>(
        _ data: Data,
        @TableColumnBuilder<Value> columns: () -> Columns
    ) where Rows == TableForEachContent<Data>, Columns.TableRowValue == Data.Element {
        _ = (data, columns())
    }

    public init<Data: RandomAccessCollection>(
        _ data: Data,
        selection: Binding<Value.ID?>,
        @TableColumnBuilder<Value> columns: () -> Columns
    ) where Rows == TableForEachContent<Data>, Columns.TableRowValue == Data.Element {
        _ = (data, selection, columns())
    }

    public init<Data: RandomAccessCollection>(
        _ data: Data,
        selection: Binding<Set<Value.ID>>,
        @TableColumnBuilder<Value> columns: () -> Columns
    ) where Rows == TableForEachContent<Data>, Columns.TableRowValue == Data.Element {
        _ = (data, selection, columns())
    }

    public init<Data: RandomAccessCollection, Sort>(
        _ data: Data,
        sortOrder: Binding<[Sort]>,
        @TableColumnBuilder<Value> columns: () -> Columns
    ) where Rows == TableForEachContent<Data>, Columns.TableRowValue == Data.Element {
        _ = (data, sortOrder, columns())
    }

    public init<Data: RandomAccessCollection, Sort>(
        _ data: Data,
        selection: Binding<Value.ID?>,
        sortOrder: Binding<[Sort]>,
        @TableColumnBuilder<Value> columns: () -> Columns
    ) where Rows == TableForEachContent<Data>, Columns.TableRowValue == Data.Element {
        _ = (data, selection, sortOrder, columns())
    }

    public init<Data: RandomAccessCollection, Sort>(
        _ data: Data,
        selection: Binding<Set<Value.ID>>,
        sortOrder: Binding<[Sort]>,
        @TableColumnBuilder<Value> columns: () -> Columns
    ) where Rows == TableForEachContent<Data>, Columns.TableRowValue == Data.Element {
        _ = (data, selection, sortOrder, columns())
    }

    public init(
        of valueType: Value.Type,
        @TableColumnBuilder<Value> columns: () -> Columns,
        @TableRowBuilder<Value> rows: () -> Rows
    ) {
        _ = (valueType, columns(), rows())
    }

    public init(
        of valueType: Value.Type,
        selection: Binding<Value.ID?>,
        @TableColumnBuilder<Value> columns: () -> Columns,
        @TableRowBuilder<Value> rows: () -> Rows
    ) {
        _ = (valueType, selection, columns(), rows())
    }

    public init<Sort>(
        of valueType: Value.Type,
        selection: Binding<Value.ID?>,
        sortOrder: Binding<[Sort]>,
        @TableColumnBuilder<Value> columns: () -> Columns,
        @TableRowBuilder<Value> rows: () -> Rows
    ) {
        _ = (valueType, selection, sortOrder, columns(), rows())
    }

    public init(
        @TableColumnBuilder<Value> columns: () -> Columns,
        @TableRowBuilder<Value> rows: () -> Rows
    ) {
        _ = (columns(), rows())
    }

    public init(
        selection: Binding<Value.ID?>,
        @TableColumnBuilder<Value> columns: () -> Columns,
        @TableRowBuilder<Value> rows: () -> Rows
    ) {
        _ = (selection, columns(), rows())
    }

    public init(
        selection: Binding<Set<Value.ID>>,
        @TableColumnBuilder<Value> columns: () -> Columns,
        @TableRowBuilder<Value> rows: () -> Rows
    ) {
        _ = (selection, columns(), rows())
    }

    public init<Sort: SortComparator>(
        selection: Binding<Value.ID?>,
        sortOrder: Binding<[Sort]>,
        @TableColumnBuilder<Value> columns: () -> Columns,
        @TableRowBuilder<Value> rows: () -> Rows
    ) where Sort.Compared == Value {
        _ = (selection, sortOrder, columns(), rows())
    }

    public init<Sort: SortComparator>(
        selection: Binding<Set<Value.ID>>,
        sortOrder: Binding<[Sort]>,
        @TableColumnBuilder<Value> columns: () -> Columns,
        @TableRowBuilder<Value> rows: () -> Rows
    ) where Sort.Compared == Value {
        _ = (selection, sortOrder, columns(), rows())
    }

    public var body: some View {
        EmptyView()
    }
}

public protocol FormStyle {}
public struct AutomaticFormStyle: FormStyle, Sendable { public init() {} }
public struct GroupedFormStyle: FormStyle, Sendable { public init() {} }
public struct ColumnsFormStyle: FormStyle, Sendable { public init() {} }

public extension FormStyle where Self == AutomaticFormStyle { static var automatic: AutomaticFormStyle { .init() } }
public extension FormStyle where Self == GroupedFormStyle { static var grouped: GroupedFormStyle { .init() } }
public extension FormStyle where Self == ColumnsFormStyle { static var columns: ColumnsFormStyle { .init() } }

public protocol MenuStyle {}
public struct AutomaticMenuStyle: MenuStyle, Sendable { public init() {} }
public struct BorderlessButtonMenuStyle: MenuStyle, Sendable { public init() {} }
public struct ButtonMenuStyle: MenuStyle, Sendable { public init() {} }

public extension MenuStyle where Self == AutomaticMenuStyle { static var automatic: AutomaticMenuStyle { .init() } }
public extension MenuStyle where Self == BorderlessButtonMenuStyle { static var borderlessButton: BorderlessButtonMenuStyle { .init() } }
public extension MenuStyle where Self == ButtonMenuStyle { static var button: ButtonMenuStyle { .init() } }

public extension View {
    func formStyle<S: FormStyle>(_ style: S) -> Self {
        _ = style
        return self
    }

    func menuStyle<S: MenuStyle>(_ style: S) -> Self {
        _ = style
        return self
    }

    func menuIndicator(_ visibility: Visibility) -> Self {
        _ = visibility
        return self
    }
}

public protocol TableStyle {}
public struct AutomaticTableStyle: TableStyle, Sendable { public init() {} }
public struct InsetTableStyle: TableStyle, Sendable { public init() {} }

public extension TableStyle where Self == AutomaticTableStyle { static var automatic: AutomaticTableStyle { .init() } }
public extension TableStyle where Self == InsetTableStyle { static var inset: InsetTableStyle { .init() } }

public extension View {
    func tableStyle<S: TableStyle>(_ style: S) -> Self {
        _ = style
        return self
    }
}

// MARK: - LabelStyle & ButtonStyle

public struct LabelStyleConfiguration {
    public struct Title: View {
        private let content: AnyView
        public var body: AnyView { content }
        public init<V: View>(_ view: V) { self.content = AnyView(view) }
    }

    public struct Icon: View {
        private let content: AnyView
        public var body: AnyView { content }
        public init<V: View>(_ view: V) { self.content = AnyView(view) }
    }

    public let title: Title
    public let icon: Icon

    public init(title: Title, icon: Icon) {
        self.title = title
        self.icon = icon
    }
}

public protocol LabelStyle {
    associatedtype Body: View
    typealias Configuration = LabelStyleConfiguration
    @MainActor @ViewBuilder func makeBody(configuration: Self.Configuration) -> Self.Body
}

public struct DefaultLabelStyle: LabelStyle {
    public init() {}
    public func makeBody(configuration: Configuration) -> some View {
        HStack { configuration.icon; configuration.title }
    }
}

public struct TitleOnlyLabelStyle: LabelStyle {
    public init() {}
    public func makeBody(configuration: Configuration) -> some View {
        configuration.title
    }
}

public struct IconOnlyLabelStyle: LabelStyle {
    public init() {}
    public func makeBody(configuration: Configuration) -> some View {
        configuration.icon
    }
}

public struct TitleAndIconLabelStyle: LabelStyle {
    public init() {}
    public func makeBody(configuration: Configuration) -> some View {
        HStack { configuration.icon; configuration.title }
    }
}

public extension LabelStyle where Self == DefaultLabelStyle { static var automatic: DefaultLabelStyle { .init() } }
public extension LabelStyle where Self == TitleOnlyLabelStyle { static var titleOnly: TitleOnlyLabelStyle { .init() } }
public extension LabelStyle where Self == IconOnlyLabelStyle { static var iconOnly: IconOnlyLabelStyle { .init() } }
public extension LabelStyle where Self == TitleAndIconLabelStyle { static var titleAndIcon: TitleAndIconLabelStyle { .init() } }

public struct ButtonStyleConfiguration {
    public struct Label: View {
        private let content: AnyView
        public var body: AnyView { content }
        public init<V: View>(_ view: V) { self.content = AnyView(view) }
    }

    public let role: ButtonRole?
    public let label: Label
    public let isPressed: Bool
    /// The tint set on the button, for the styles that the framework itself draws with it.
    internal var tint: Color?

    public init(label: Label, isPressed: Bool = false) {
        self.init(role: nil, label: label, isPressed: isPressed)
    }

    internal init(role: ButtonRole?, label: Label, isPressed: Bool) {
        self.role = role
        self.label = label
        self.isPressed = isPressed
    }
}

@MainActor
@preconcurrency
public protocol ButtonStyle {
    associatedtype Body: View
    typealias Configuration = ButtonStyleConfiguration
    @MainActor @ViewBuilder func makeBody(configuration: Self.Configuration) -> Self.Body
}

public struct DefaultButtonStyle: ButtonStyle {
    public init() {}
    public func makeBody(configuration: Configuration) -> some View { configuration.label }
}

public struct PlainButtonStyle: ButtonStyle {
    public init() {}
    public func makeBody(configuration: Configuration) -> some View { configuration.label }
}

public struct BorderedButtonStyle: ButtonStyle {
    public init() {}
    public func makeBody(configuration: Configuration) -> some View { configuration.label }
}

public struct BorderedProminentButtonStyle: ButtonStyle {
    public init() {}
    public func makeBody(configuration: Configuration) -> some View { configuration.label }
}

public struct BorderlessButtonStyle: ButtonStyle {
    public init() {}
    public func makeBody(configuration: Configuration) -> some View { configuration.label }
}

public extension ButtonStyle where Self == DefaultButtonStyle { static var automatic: DefaultButtonStyle { .init() } }
public extension ButtonStyle where Self == PlainButtonStyle { static var plain: PlainButtonStyle { .init() } }
public extension ButtonStyle where Self == BorderedButtonStyle { static var bordered: BorderedButtonStyle { .init() } }
public extension ButtonStyle where Self == BorderedProminentButtonStyle { static var borderedProminent: BorderedProminentButtonStyle { .init() } }
public extension ButtonStyle where Self == BorderlessButtonStyle { static var borderless: BorderlessButtonStyle { .init() } }

/// Draws a custom style's body as a view of its own, so the style's `@Environment` values are bound.
private struct _StyledButtonBody<Style: ButtonStyle>: View, _OpenPeachBodyHost {
    let style: Style
    let configuration: ButtonStyleConfiguration
    var _dynamicPropertyOwner: Any { style }
    var body: some View { style.makeBody(configuration: configuration) }
}

internal enum _ButtonStyleKind: Equatable, Sendable {
    case automatic
    case plain
    case bordered
    case borderedProminent
    case borderless
    case glass
    case glassProminent
}

public extension View {
    func labelStyle<S: LabelStyle>(_ style: S) -> Self {
        _ = style
        return self
    }

    func buttonStyle<S: ButtonStyle>(_ style: S) -> _ContextModifierView<Self> {
        let kind: _ButtonStyleKind
        if style is PlainButtonStyle {
            kind = .plain
        } else if style is BorderedButtonStyle {
            kind = .bordered
        } else if style is BorderedProminentButtonStyle {
            kind = .borderedProminent
        } else if style is BorderlessButtonStyle {
            kind = .borderless
        } else if style is GlassProminentButtonStyle {
            kind = .glassProminent
        } else if style is GlassButtonStyle {
            kind = .glass
        } else if style is DefaultButtonStyle {
            kind = .automatic
        } else {
            nonisolated(unsafe) let style = style
            return _ContextModifierView(content: self) { ctx in
                ctx.buttonStyleKind = .plain
                ctx.customButtonStyle = { AnyView(_StyledButtonBody(style: style, configuration: $0)) }
            }
        }
        return _ContextModifierView(content: self) { ctx in
            ctx.buttonStyleKind = kind
            ctx.customButtonStyle = nil
        }
    }
}

// MARK: - Alert & ConfirmationDialog

internal struct _AlertButtonSpec {
    let title: String
    let role: ButtonRole?
    let action: (@MainActor () -> Void)?
}

@MainActor
internal protocol _AlertButtonExtractable {
    var _alertButtonSpec: _AlertButtonSpec { get }
}

@MainActor
internal func _extractAlertButtons(from value: Any) -> [_AlertButtonSpec] {
    if value is EmptyView {
        return []
    }
    if let extractable = value as? _AlertButtonExtractable {
        return [extractable._alertButtonSpec]
    }
    let typeName = String(describing: type(of: value))
    if typeName.hasPrefix("Optional<") {
        let mirror = Mirror(reflecting: value)
        if let child = mirror.children.first {
            return _extractAlertButtons(from: child.value)
        }
        return []
    }
    if typeName.hasPrefix("TupleView<") {
        let mirror = Mirror(reflecting: value)
        if let tupleVal = mirror.children.first?.value {
            var result: [_AlertButtonSpec] = []
            for item in Mirror(reflecting: tupleVal).children {
                result.append(contentsOf: _extractAlertButtons(from: item.value))
            }
            return result
        }
        return []
    }
    if typeName.hasPrefix("_ConditionalContent<") {
        let mirror = Mirror(reflecting: value)
        if let storage = mirror.children.first?.value {
            if let branch = Mirror(reflecting: storage).children.first?.value {
                return _extractAlertButtons(from: branch)
            }
        }
        return []
    }
    if typeName.hasPrefix("Group<") {
        let mirror = Mirror(reflecting: value)
        if let content = mirror.children.first(where: { $0.label == "content" })?.value {
            return _extractAlertButtons(from: content)
        }
        return []
    }
    return []
}

@MainActor
internal func _extractAlertMessage(from value: Any) -> String? {
    if value is EmptyView {
        return nil
    }
    if let text = value as? Text {
        return text.content.isEmpty ? nil : text.content
    }
    let typeName = String(describing: type(of: value))
    if typeName.hasPrefix("Optional<") {
        let mirror = Mirror(reflecting: value)
        if let child = mirror.children.first {
            return _extractAlertMessage(from: child.value)
        }
        return nil
    }
    if typeName.hasPrefix("TupleView<") {
        let mirror = Mirror(reflecting: value)
        if let tupleVal = mirror.children.first?.value {
            let parts = Mirror(reflecting: tupleVal).children.compactMap { _extractAlertMessage(from: $0.value) }
            return parts.isEmpty ? nil : parts.joined(separator: "\n")
        }
        return nil
    }
    if typeName.hasPrefix("_ConditionalContent<") {
        let mirror = Mirror(reflecting: value)
        if let storage = mirror.children.first?.value,
           let branch = Mirror(reflecting: storage).children.first?.value {
            return _extractAlertMessage(from: branch)
        }
        return nil
    }
    return nil
}

public struct _AlertModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    internal let isPresented: @MainActor () -> Bool
    internal let dismiss: @MainActor () -> Void
    internal let title: String
    internal let message: String?
    internal let buttons: [_AlertButtonSpec]

    public var body: Never { fatalError("_AlertModifierView is a primitive view") }
}

public struct _ConfirmationDialogModifierView<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    internal let isPresented: @MainActor () -> Bool
    internal let dismiss: @MainActor () -> Void
    internal let title: String
    internal let titleVisibility: Visibility
    internal let message: String?
    internal let buttons: [_AlertButtonSpec]

    public var body: Never { fatalError("_ConfirmationDialogModifierView is a primitive view") }
}

public struct Alert {
    @MainActor
    public struct Button {
        public let label: Text
        public let role: ButtonRole?
        public let action: (@MainActor () -> Void)?

        public init(label: Text, role: ButtonRole? = nil, action: (@MainActor () -> Void)? = nil) {
            self.label = label
            self.role = role
            self.action = action
        }

        public static func `default`(_ label: Text, action: (@MainActor () -> Void)? = nil) -> Button {
            Button(label: label, role: nil, action: action)
        }

        public static func cancel(_ label: Text, action: (@MainActor () -> Void)? = nil) -> Button {
            Button(label: label, role: .cancel, action: action)
        }

        public static func cancel(_ action: (@MainActor () -> Void)? = nil) -> Button {
            Button(label: Text("Cancel"), role: .cancel, action: action)
        }

        public static func destructive(_ label: Text, action: (@MainActor () -> Void)? = nil) -> Button {
            Button(label: label, role: .destructive, action: action)
        }

        internal var _spec: _AlertButtonSpec {
            _AlertButtonSpec(title: label.content, role: role, action: action)
        }
    }

    public let title: Text
    public let message: Text?
    public let primaryButton: Button?
    public let secondaryButton: Button?

    public init(title: Text, message: Text? = nil, dismissButton: Button? = nil) {
        self.title = title
        self.message = message
        self.primaryButton = dismissButton
        self.secondaryButton = nil
    }

    public init(title: Text, message: Text? = nil, primaryButton: Button, secondaryButton: Button) {
        self.title = title
        self.message = message
        self.primaryButton = primaryButton
        self.secondaryButton = secondaryButton
    }

    @MainActor
    internal var _buttonSpecs: [_AlertButtonSpec] {
        var specs: [_AlertButtonSpec] = []
        if let primary = primaryButton { specs.append(primary._spec) }
        if let secondary = secondaryButton { specs.append(secondary._spec) }
        return specs
    }
}

public extension View {
    @MainActor
    func alert(isPresented: Binding<Bool>, content: () -> Alert) -> _AlertModifierView<Self> {
        let presented = isPresented.wrappedValue
        let alertValue = presented ? content() : nil
        return _AlertModifierView(
            content: self,
            isPresented: { isPresented.wrappedValue },
            dismiss: { isPresented.wrappedValue = false },
            title: alertValue?.title.content ?? "",
            message: alertValue?.message?.content,
            buttons: alertValue?._buttonSpecs ?? []
        )
    }

    @MainActor
    func alert<Item: Identifiable>(item: Binding<Item?>, content: (Item) -> Alert) -> _AlertModifierView<Self> {
        let current = item.wrappedValue
        let alertValue = current.map(content)
        return _AlertModifierView(
            content: self,
            isPresented: { item.wrappedValue != nil },
            dismiss: { item.wrappedValue = nil },
            title: alertValue?.title.content ?? "",
            message: alertValue?.message?.content,
            buttons: alertValue?._buttonSpecs ?? []
        )
    }

    func alert<A: View>(
        _ title: String,
        isPresented: Binding<Bool>,
        @ViewBuilder actions: () -> A
    ) -> _AlertModifierView<Self> {
        let buttons = isPresented.wrappedValue ? _extractAlertButtons(from: actions()) : []
        return _AlertModifierView(
            content: self,
            isPresented: { isPresented.wrappedValue },
            dismiss: { isPresented.wrappedValue = false },
            title: title,
            message: nil,
            buttons: buttons
        )
    }

    func alert<A: View, M: View>(
        _ title: String,
        isPresented: Binding<Bool>,
        @ViewBuilder actions: () -> A,
        @ViewBuilder message: () -> M
    ) -> _AlertModifierView<Self> {
        let presented = isPresented.wrappedValue
        let buttons = presented ? _extractAlertButtons(from: actions()) : []
        let msg = presented ? _extractAlertMessage(from: message()) : nil
        return _AlertModifierView(
            content: self,
            isPresented: { isPresented.wrappedValue },
            dismiss: { isPresented.wrappedValue = false },
            title: title,
            message: msg,
            buttons: buttons
        )
    }

    func alert<A: View, M: View, T>(
        _ title: String,
        isPresented: Binding<Bool>,
        presenting data: T?,
        @ViewBuilder actions: (T) -> A,
        @ViewBuilder message: (T) -> M
    ) -> _AlertModifierView<Self> {
        let presented = isPresented.wrappedValue && data != nil
        let buttons: [_AlertButtonSpec] = (presented && data != nil) ? _extractAlertButtons(from: actions(data!)) : []
        let msg: String? = (presented && data != nil) ? _extractAlertMessage(from: message(data!)) : nil
        return _AlertModifierView(
            content: self,
            isPresented: { isPresented.wrappedValue && data != nil },
            dismiss: { isPresented.wrappedValue = false },
            title: title,
            message: msg,
            buttons: buttons
        )
    }

    func alert<A: View>(
        _ titleKey: LocalizedStringKey,
        isPresented: Binding<Bool>,
        @ViewBuilder actions: () -> A
    ) -> _AlertModifierView<Self> {
        alert(titleKey.key, isPresented: isPresented, actions: actions)
    }

    func alert<A: View, M: View>(
        _ titleKey: LocalizedStringKey,
        isPresented: Binding<Bool>,
        @ViewBuilder actions: () -> A,
        @ViewBuilder message: () -> M
    ) -> _AlertModifierView<Self> {
        alert(titleKey.key, isPresented: isPresented, actions: actions, message: message)
    }

    func confirmationDialog<A: View>(
        _ title: String,
        isPresented: Binding<Bool>,
        titleVisibility: Visibility = .automatic,
        @ViewBuilder actions: () -> A
    ) -> _ConfirmationDialogModifierView<Self> {
        let buttons = isPresented.wrappedValue ? _extractAlertButtons(from: actions()) : []
        return _ConfirmationDialogModifierView(
            content: self,
            isPresented: { isPresented.wrappedValue },
            dismiss: { isPresented.wrappedValue = false },
            title: title,
            titleVisibility: titleVisibility,
            message: nil,
            buttons: buttons
        )
    }

    func confirmationDialog<A: View, M: View>(
        _ title: String,
        isPresented: Binding<Bool>,
        titleVisibility: Visibility = .automatic,
        @ViewBuilder actions: () -> A,
        @ViewBuilder message: () -> M
    ) -> _ConfirmationDialogModifierView<Self> {
        let presented = isPresented.wrappedValue
        let buttons = presented ? _extractAlertButtons(from: actions()) : []
        let msg = presented ? _extractAlertMessage(from: message()) : nil
        return _ConfirmationDialogModifierView(
            content: self,
            isPresented: { isPresented.wrappedValue },
            dismiss: { isPresented.wrappedValue = false },
            title: title,
            titleVisibility: titleVisibility,
            message: msg,
            buttons: buttons
        )
    }

    func confirmationDialog<A: View>(
        _ titleKey: LocalizedStringKey,
        isPresented: Binding<Bool>,
        titleVisibility: Visibility = .automatic,
        @ViewBuilder actions: () -> A
    ) -> _ConfirmationDialogModifierView<Self> {
        confirmationDialog(titleKey.key, isPresented: isPresented, titleVisibility: titleVisibility, actions: actions)
    }

    func confirmationDialog<A: View, M: View>(
        _ titleKey: LocalizedStringKey,
        isPresented: Binding<Bool>,
        titleVisibility: Visibility = .automatic,
        @ViewBuilder actions: () -> A,
        @ViewBuilder message: () -> M
    ) -> _ConfirmationDialogModifierView<Self> {
        confirmationDialog(titleKey.key, isPresented: isPresented, titleVisibility: titleVisibility, actions: actions, message: message)
    }

    func confirmationDialog<A: View, M: View, T>(
        _ title: String,
        isPresented: Binding<Bool>,
        titleVisibility: Visibility = .automatic,
        presenting data: T?,
        @ViewBuilder actions: (T) -> A,
        @ViewBuilder message: (T) -> M
    ) -> _ConfirmationDialogModifierView<Self> {
        let presented = isPresented.wrappedValue && data != nil
        let buttons: [_AlertButtonSpec] = (presented && data != nil) ? _extractAlertButtons(from: actions(data!)) : []
        let msg: String? = (presented && data != nil) ? _extractAlertMessage(from: message(data!)) : nil
        return _ConfirmationDialogModifierView(
            content: self,
            isPresented: { isPresented.wrappedValue && data != nil },
            dismiss: { isPresented.wrappedValue = false },
            title: title,
            titleVisibility: titleVisibility,
            message: msg,
            buttons: buttons
        )
    }

    func alert<A: View, T>(
        _ title: String,
        isPresented: Binding<Bool>,
        presenting data: T?,
        @ViewBuilder actions: (T) -> A
    ) -> _AlertModifierView<Self> {
        alert(title, isPresented: isPresented, presenting: data, actions: actions) { _ in EmptyView() }
    }

    func confirmationDialog<A: View, T>(
        _ title: String,
        isPresented: Binding<Bool>,
        titleVisibility: Visibility = .automatic,
        presenting data: T?,
        @ViewBuilder actions: (T) -> A
    ) -> _ConfirmationDialogModifierView<Self> {
        confirmationDialog(title, isPresented: isPresented, titleVisibility: titleVisibility, presenting: data, actions: actions) { _ in EmptyView() }
    }
}

public struct EditButton: View, _ToolbarButtonExtractable {
    public init() {}

    internal var _toolbarTitle: String? { "Edit" }
    internal var _toolbarAction: (() -> Void)? { nil }

    public var body: some View {
        Button("Edit") {}
    }
}

public struct Stepper<Label: View>: View {
    public let label: Label
    internal let onIncrement: (() -> Void)?
    internal let onDecrement: (() -> Void)?
    internal let canIncrement: () -> Bool
    internal let canDecrement: () -> Bool

    public init(
        onIncrement: (() -> Void)?,
        onDecrement: (() -> Void)?,
        onEditingChanged: @escaping (Bool) -> Void = { _ in },
        @ViewBuilder label: () -> Label
    ) {
        _ = onEditingChanged
        self.label = label()
        self.onIncrement = onIncrement
        self.onDecrement = onDecrement
        self.canIncrement = { onIncrement != nil }
        self.canDecrement = { onDecrement != nil }
    }

    public init<V: Strideable>(
        value: Binding<V>,
        step: V.Stride = 1,
        onEditingChanged: @escaping (Bool) -> Void = { _ in },
        @ViewBuilder label: () -> Label
    ) {
        _ = onEditingChanged
        self.label = label()
        self.onIncrement = { value.wrappedValue = value.wrappedValue.advanced(by: step) }
        self.onDecrement = { value.wrappedValue = value.wrappedValue.advanced(by: -step) }
        self.canIncrement = { true }
        self.canDecrement = { true }
    }

    public init<V: Strideable>(
        value: Binding<V>,
        in bounds: ClosedRange<V>,
        step: V.Stride = 1,
        onEditingChanged: @escaping (Bool) -> Void = { _ in },
        @ViewBuilder label: () -> Label
    ) {
        _ = onEditingChanged
        self.label = label()
        self.onIncrement = {
            let next = value.wrappedValue.advanced(by: step)
            if next <= bounds.upperBound { value.wrappedValue = next }
        }
        self.onDecrement = {
            let prev = value.wrappedValue.advanced(by: -step)
            if prev >= bounds.lowerBound { value.wrappedValue = prev }
        }
        self.canIncrement = {
            value.wrappedValue.advanced(by: step) <= bounds.upperBound
        }
        self.canDecrement = {
            value.wrappedValue.advanced(by: -step) >= bounds.lowerBound
        }
    }

    public var body: some View {
        HStack {
            label
            Spacer()
            HStack(spacing: 1) {
                Button("-") { onDecrement?() }
                Button("+") { onIncrement?() }
            }
        }
    }
}

public extension Stepper where Label == Text {
    init(
        _ title: String,
        onIncrement: (() -> Void)?,
        onDecrement: (() -> Void)?,
        onEditingChanged: @escaping (Bool) -> Void = { _ in }
    ) {
        self.init(onIncrement: onIncrement, onDecrement: onDecrement, onEditingChanged: onEditingChanged) {
            Text(title)
        }
    }

    init(
        _ titleKey: LocalizedStringKey,
        onIncrement: (() -> Void)?,
        onDecrement: (() -> Void)?,
        onEditingChanged: @escaping (Bool) -> Void = { _ in }
    ) {
        self.init(onIncrement: onIncrement, onDecrement: onDecrement, onEditingChanged: onEditingChanged) {
            Text(titleKey)
        }
    }

    init<V: Strideable>(
        _ title: String,
        value: Binding<V>,
        step: V.Stride = 1,
        onEditingChanged: @escaping (Bool) -> Void = { _ in }
    ) {
        self.init(value: value, step: step, onEditingChanged: onEditingChanged) {
            Text(title)
        }
    }

    init<V: Strideable>(
        _ titleKey: LocalizedStringKey,
        value: Binding<V>,
        step: V.Stride = 1,
        onEditingChanged: @escaping (Bool) -> Void = { _ in }
    ) {
        self.init(value: value, step: step, onEditingChanged: onEditingChanged) {
            Text(titleKey)
        }
    }

    init<V: Strideable>(
        _ title: String,
        value: Binding<V>,
        in bounds: ClosedRange<V>,
        step: V.Stride = 1,
        onEditingChanged: @escaping (Bool) -> Void = { _ in }
    ) {
        self.init(value: value, in: bounds, step: step, onEditingChanged: onEditingChanged) {
            Text(title)
        }
    }

    init<V: Strideable>(
        _ titleKey: LocalizedStringKey,
        value: Binding<V>,
        in bounds: ClosedRange<V>,
        step: V.Stride = 1,
        onEditingChanged: @escaping (Bool) -> Void = { _ in }
    ) {
        self.init(value: value, in: bounds, step: step, onEditingChanged: onEditingChanged) {
            Text(titleKey)
        }
    }
}

public struct DatePickerComponents: OptionSet, Sendable {
    public let rawValue: UInt
    public init(rawValue: UInt) { self.rawValue = rawValue }
    public static let hourAndMinute = DatePickerComponents(rawValue: 1 << 0)
    public static let date = DatePickerComponents(rawValue: 1 << 1)
}

public struct DatePicker<Label: View>: View {
    public let selection: Binding<Date>
    public let displayedComponents: DatePickerComponents
    public let label: Label

    public init(
        selection: Binding<Date>,
        displayedComponents: DatePickerComponents = [.hourAndMinute, .date],
        @ViewBuilder label: () -> Label
    ) {
        self.selection = selection
        self.displayedComponents = displayedComponents
        self.label = label()
    }

    public init(
        selection: Binding<Date>,
        in range: ClosedRange<Date>,
        displayedComponents: DatePickerComponents = [.hourAndMinute, .date],
        @ViewBuilder label: () -> Label
    ) {
        _ = range
        self.selection = selection
        self.displayedComponents = displayedComponents
        self.label = label()
    }

    public init(
        selection: Binding<Date>,
        in range: PartialRangeFrom<Date>,
        displayedComponents: DatePickerComponents = [.hourAndMinute, .date],
        @ViewBuilder label: () -> Label
    ) {
        _ = range
        self.selection = selection
        self.displayedComponents = displayedComponents
        self.label = label()
    }

    public init(
        selection: Binding<Date>,
        in range: PartialRangeThrough<Date>,
        displayedComponents: DatePickerComponents = [.hourAndMinute, .date],
        @ViewBuilder label: () -> Label
    ) {
        _ = range
        self.selection = selection
        self.displayedComponents = displayedComponents
        self.label = label()
    }

    public var body: some View {
        HStack {
            label
            Spacer()
            Text(selection.wrappedValue.description)
                .foregroundColor(.secondary)
        }
    }
}

public extension DatePicker where Label == Text {
    init(
        _ title: String,
        selection: Binding<Date>,
        displayedComponents: DatePickerComponents = [.hourAndMinute, .date]
    ) {
        self.init(selection: selection, displayedComponents: displayedComponents) {
            Text(title)
        }
    }

    init(
        _ title: String,
        selection: Binding<Date>,
        in range: ClosedRange<Date>,
        displayedComponents: DatePickerComponents = [.hourAndMinute, .date]
    ) {
        self.init(selection: selection, in: range, displayedComponents: displayedComponents) {
            Text(title)
        }
    }
}

public struct Slider<Label: View, ValueLabel: View>: View {
    public let value: Binding<Double>
    public let bounds: ClosedRange<Double>
    public let label: Label
    public let minimumValueLabel: ValueLabel
    public let maximumValueLabel: ValueLabel
    internal let step: Double?
    internal let onEditingChanged: (Bool) -> Void

    internal init(
        rawValue: Binding<Double>,
        bounds: ClosedRange<Double>,
        step: Double?,
        onEditingChanged: @escaping (Bool) -> Void,
        label: Label,
        minimumValueLabel: ValueLabel,
        maximumValueLabel: ValueLabel
    ) {
        self.value = rawValue
        self.bounds = bounds
        self.step = step
        self.onEditingChanged = onEditingChanged
        self.label = label
        self.minimumValueLabel = minimumValueLabel
        self.maximumValueLabel = maximumValueLabel
    }

    public init<V: BinaryFloatingPoint>(
        value: Binding<V>,
        in bounds: ClosedRange<V> = 0...1,
        onEditingChanged: @escaping (Bool) -> Void = { _ in },
        @ViewBuilder label: () -> Label,
        @ViewBuilder minimumValueLabel: () -> ValueLabel,
        @ViewBuilder maximumValueLabel: () -> ValueLabel
    ) {
        self.value = Binding<Double>(
            get: { Double(value.wrappedValue) },
            set: { value.wrappedValue = V($0) }
        )
        self.bounds = Double(bounds.lowerBound)...Double(bounds.upperBound)
        self.step = nil
        self.onEditingChanged = onEditingChanged
        self.label = label()
        self.minimumValueLabel = minimumValueLabel()
        self.maximumValueLabel = maximumValueLabel()
    }

    public var body: some View {
        HStack {
            minimumValueLabel
            Capsule()
                .fill(Color.secondary.opacity(0.3))
                .frame(height: 4)
            maximumValueLabel
        }
    }
}

public extension Slider where ValueLabel == EmptyView {
    init<V: BinaryFloatingPoint>(
        value: Binding<V>,
        in bounds: ClosedRange<V> = 0...1,
        step: V.Stride = 1,
        @ViewBuilder label: () -> Label,
        onEditingChanged: @escaping (Bool) -> Void = { _ in }
    ) where V.Stride: BinaryFloatingPoint {
        self.init(
            rawValue: Binding<Double>(
                get: { Double(value.wrappedValue) },
                set: { value.wrappedValue = V($0) }
            ),
            bounds: Double(bounds.lowerBound)...Double(bounds.upperBound),
            step: Double(step),
            onEditingChanged: onEditingChanged,
            label: label(),
            minimumValueLabel: EmptyView(),
            maximumValueLabel: EmptyView()
        )
    }

    init<V: BinaryFloatingPoint>(
        value: Binding<V>,
        in bounds: ClosedRange<V> = 0...1,
        @ViewBuilder label: () -> Label,
        onEditingChanged: @escaping (Bool) -> Void = { _ in }
    ) {
        self.init(
            value: value,
            in: bounds,
            onEditingChanged: onEditingChanged,
            label: label,
            minimumValueLabel: { EmptyView() },
            maximumValueLabel: { EmptyView() }
        )
    }
}

public extension Slider where Label == EmptyView, ValueLabel == EmptyView {
    init<V: BinaryFloatingPoint>(
        value: Binding<V>,
        in bounds: ClosedRange<V> = 0...1,
        step: V.Stride = 1,
        onEditingChanged: @escaping (Bool) -> Void = { _ in }
    ) where V.Stride: BinaryFloatingPoint {
        self.init(
            rawValue: Binding<Double>(
                get: { Double(value.wrappedValue) },
                set: { value.wrappedValue = V($0) }
            ),
            bounds: Double(bounds.lowerBound)...Double(bounds.upperBound),
            step: Double(step),
            onEditingChanged: onEditingChanged,
            label: EmptyView(),
            minimumValueLabel: EmptyView(),
            maximumValueLabel: EmptyView()
        )
    }

    init<V: BinaryFloatingPoint>(
        value: Binding<V>,
        in bounds: ClosedRange<V> = 0...1,
        onEditingChanged: @escaping (Bool) -> Void = { _ in }
    ) {
        self.init(
            value: value,
            in: bounds,
            onEditingChanged: onEditingChanged,
            label: { EmptyView() },
            minimumValueLabel: { EmptyView() },
            maximumValueLabel: { EmptyView() }
        )
    }
}

