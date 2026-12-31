import CoreGraphics
import Foundation
import QuartzCore
import UIKit

// MARK: - Text

public struct Text: View {
    public typealias Body = Never
    internal struct _Run {
        var content: String
        var fontOverride: Font?
        var foregroundColorOverride: UIColor?
        var weight: Font.Weight?
        var isItalic: Bool = false
        var isMonospacedDigit: Bool = false
        var tracking: CGFloat?
        var isUnderlined: Bool = false
        var isStruckThrough: Bool = false
    }
    public let content: String
    internal var fontOverride: Font?
    internal var foregroundColorOverride: UIColor?
    internal var weight: Font.Weight?
    internal var isItalic: Bool = false
    internal var isMonospacedDigit: Bool = false
    internal var trackingValue: CGFloat?
    internal var isUnderlined: Bool = false
    internal var isStruckThrough: Bool = false
    internal var runs: [_Run]?

    // A literal is a localized key, whose interpolation takes other texts with their styles.
    @_disfavoredOverload
    public init(_ content: String) {
        self.content = content
    }

    @_disfavoredOverload
    public init<S: StringProtocol>(_ content: S) {
        self.content = String(content)
    }

    public init(verbatim content: String) {
        self.content = content
    }

    public init(
        _ key: LocalizedStringKey,
        tableName: String? = nil,
        bundle: Bundle? = nil,
        comment: StaticString? = nil
    ) {
        _ = (tableName, bundle, comment)
        self.content = key.key
        if let pieces = key.pieces { runs = pieces.texts.flatMap { $0._resolvedRuns() } }
    }

    public init(_ attributedString: AttributedString) {
        self.content = String(attributedString.characters)
    }

    public init(
        timerInterval: ClosedRange<Date>,
        pauseTime: Date? = nil,
        countsDown: Bool = true,
        showsHours: Bool = true
    ) {
        _ = (pauseTime, countsDown, showsHours)
        let seconds = max(0, Int(timerInterval.upperBound.timeIntervalSince(timerInterval.lowerBound)))
        let mins = seconds / 60
        let secs = seconds % 60
        self.content = String(format: "%d:%02d", mins, secs)
    }

    public init(_ date: Date, style: Text.DateStyle) {
        _ = style
        self.content = "\(date)"
    }

    public init<F: FormatStyle>(_ input: F.FormatInput, format: F) where F.FormatOutput == String {
        var formatted = format.format(input)
        if String(describing: F.self).contains("Percent") && !formatted.hasSuffix("%") {
            formatted += "%"
        }
        self.content = formatted
    }

    public enum DateStyle: Equatable, Hashable, Sendable {
        case time
        case date
        case relative
        case offset
        case timer
    }

    public var body: Never { fatalError("Text is a primitive view") }

    public func font(_ font: Font?) -> Text {
        var copy = self
        copy.fontOverride = font
        return copy
    }

    public func foregroundColor(_ color: Color?) -> Text {
        var copy = self
        copy.foregroundColorOverride = color?.uiColor
        return copy
    }

    public func foregroundStyle<S: ShapeStyle>(_ style: S) -> Text {
        var copy = self
        copy.foregroundColorOverride = _resolveShapeStyleColor(style, fallback: .label)
        return copy
    }

    public func bold() -> Text {
        var copy = self
        copy.weight = .bold
        return copy
    }

    public func fontWeight(_ weight: Font.Weight?) -> Text {
        var copy = self
        copy.weight = weight
        return copy
    }

    public func italic() -> Text {
        var copy = self
        copy.isItalic = true
        return copy
    }

    public func monospacedDigit() -> Text {
        var copy = self
        copy.isMonospacedDigit = true
        return copy
    }

    public func kerning(_ kerning: CGFloat) -> Text {
        var copy = self
        copy.trackingValue = kerning
        return copy
    }

    public func tracking(_ tracking: CGFloat) -> Text {
        var copy = self
        copy.trackingValue = tracking
        return copy
    }

    /// The line has the text's color: the scene format carries no color of its own for it.
    public func underline(_ active: Bool = true, color: Color? = nil) -> Text {
        _ = color
        var copy = self
        copy.isUnderlined = active
        return copy
    }

    /// The line has the text's color, as in `underline`.
    public func strikethrough(_ active: Bool = true, color: Color? = nil) -> Text {
        _ = color
        var copy = self
        copy.isStruckThrough = active
        return copy
    }

    internal func _resolvedRuns() -> [_Run] {
        if let runs {
            return runs.map { run in
                var r = run
                if r.fontOverride == nil { r.fontOverride = fontOverride }
                if r.foregroundColorOverride == nil { r.foregroundColorOverride = foregroundColorOverride }
                if r.weight == nil { r.weight = weight }
                if isItalic { r.isItalic = true }
                if isMonospacedDigit { r.isMonospacedDigit = true }
                if r.tracking == nil { r.tracking = trackingValue }
                if isUnderlined { r.isUnderlined = true }
                if isStruckThrough { r.isStruckThrough = true }
                return r
            }
        }
        return [_Run(
            content: content,
            fontOverride: fontOverride,
            foregroundColorOverride: foregroundColorOverride,
            weight: weight,
            isItalic: isItalic,
            isMonospacedDigit: isMonospacedDigit,
            tracking: trackingValue,
            isUnderlined: isUnderlined,
            isStruckThrough: isStruckThrough
        )]
    }

    public static func + (lhs: Text, rhs: Text) -> Text {
        var combined = Text(lhs.content + rhs.content)
        combined.runs = lhs._resolvedRuns() + rhs._resolvedRuns()
        return combined
    }
}

// MARK: - Image

public struct Image: View {
    public typealias Body = Never

    public enum Source: Sendable {
        case named(String)
        case system(String)
        case uiImage(UIImage)
    }

    public enum Interpolation: Equatable, Hashable, Sendable {
        case none
        case low
        case medium
        case high
    }

    public enum ResizingMode: Equatable, Hashable, Sendable {
        case tile
        case stretch
    }

    public enum Scale: Equatable, Hashable, Sendable {
        case small
        case medium
        case large
    }

    public enum Orientation: UInt8, CaseIterable, Equatable, Hashable, Sendable {
        case up
        case upMirrored
        case down
        case downMirrored
        case left
        case leftMirrored
        case right
        case rightMirrored
    }

    public let source: Source
    internal var isResizable: Bool = false
    internal var renderingMode: UIImage.RenderingMode?
    internal var interpolationQuality: Interpolation = .low
    internal var isAntialiased: Bool = true
    internal var symbolRenderingModeOverride: SymbolRenderingMode? = nil

    public init(_ name: String) {
        self.source = .named(name)
    }

    public init(_ resource: ImageResource) {
        self.source = .named(resource.name)
    }

    public init(_ name: String, bundle: Bundle?) {
        _ = bundle
        self.source = .named(name)
    }

    public init(_ name: String, bundle: Bundle? = nil, label: Text) {
        _ = (bundle, label)
        self.source = .named(name)
    }

    public init(decorative name: String, bundle: Bundle? = nil) {
        _ = bundle
        self.source = .named(name)
    }

    public init(_ cgImage: CGImage, scale: CGFloat, orientation: Image.Orientation = .up, label: Text) {
        _ = (cgImage, scale, orientation, label)
        self.source = .named("")
    }

    public init(decorative cgImage: CGImage, scale: CGFloat, orientation: Image.Orientation = .up) {
        _ = (cgImage, scale, orientation)
        self.source = .named("")
    }

    public init(systemName: String) {
        self.source = .system(systemName)
    }

    public init(uiImage: UIImage) {
        self.source = .uiImage(uiImage)
    }

    public var body: Never { fatalError("Image is a primitive view") }

    public func resizable() -> Image {
        var copy = self
        copy.isResizable = true
        return copy
    }

    public func resizable(capInsets: EdgeInsets, resizingMode: ResizingMode = .stretch) -> Image {
        _ = (capInsets, resizingMode)
        var copy = self
        copy.isResizable = true
        return copy
    }

    public enum TemplateRenderingMode: Equatable, Hashable, Sendable {
        case template
        case original
    }

    public func renderingMode(_ mode: TemplateRenderingMode?) -> Image {
        var copy = self
        copy.renderingMode = mode.map { $0 == .template ? .alwaysTemplate : .alwaysOriginal }
        return copy
    }

    public func interpolation(_ interpolation: Interpolation) -> Image {
        var copy = self
        copy.interpolationQuality = interpolation
        return copy
    }

    public func antialiased(_ isAntialiased: Bool) -> Image {
        var copy = self
        copy.isAntialiased = isAntialiased
        return copy
    }

    public func symbolRenderingMode(_ mode: SymbolRenderingMode?) -> Image {
        var copy = self
        copy.symbolRenderingModeOverride = mode
        return copy
    }
}

// MARK: - Spacer & Divider

public struct Spacer: View {
    public typealias Body = Never
    public let minLength: CGFloat?

    public init() {
        self.minLength = nil
    }

    public init(minLength: CGFloat) {
        self.minLength = minLength
    }

    public var body: Never { fatalError("Spacer is a primitive view") }
}

public struct Divider: View {
    public typealias Body = Never
    public init(_op: _OpenPeachInitTag = .init()) { _ = _op }
    public var body: Never { fatalError("Divider is a primitive view") }
}

// MARK: - Stacks

public struct VStack<Content: View>: View {
    public typealias Body = Never
    public let alignment: HorizontalAlignment
    public let spacing: CGFloat?
    public let content: Content

    public init(
        alignment: HorizontalAlignment = .center,
        spacing: CGFloat? = nil,
        _op: _OpenPeachInitTag = .init(),
        @ViewBuilder content: () -> Content
    ) {
        _ = _op
        self.alignment = alignment
        self.spacing = spacing
        self.content = content()
    }

    public var body: Never { fatalError("VStack is a primitive view") }
}

public struct HStack<Content: View>: View {
    public typealias Body = Never
    public let alignment: VerticalAlignment
    public let spacing: CGFloat?
    public let content: Content

    public init(
        alignment: VerticalAlignment = .center,
        spacing: CGFloat? = nil,
        _op: _OpenPeachInitTag = .init(),
        @ViewBuilder content: () -> Content
    ) {
        _ = _op
        self.alignment = alignment
        self.spacing = spacing
        self.content = content()
    }

    public var body: Never { fatalError("HStack is a primitive view") }
}

public struct ZStack<Content: View>: View {
    public typealias Body = Never
    public let alignment: Alignment
    public let content: Content

    public init(
        alignment: Alignment = .center,
        _op: _OpenPeachInitTag = .init(),
        @ViewBuilder content: () -> Content
    ) {
        _ = _op
        self.alignment = alignment
        self.content = content()
    }

    public var body: Never { fatalError("ZStack is a primitive view") }
}

public struct LazyVStack<Content: View>: View {
    public typealias Body = Never
    public let alignment: HorizontalAlignment
    public let spacing: CGFloat?
    public let content: Content

    public init(
        alignment: HorizontalAlignment = .center,
        spacing: CGFloat? = nil,
        _op: _OpenPeachInitTag = .init(),
        @ViewBuilder content: () -> Content
    ) {
        _ = _op
        self.alignment = alignment
        self.spacing = spacing
        self.content = content()
    }

    public var body: Never { fatalError("LazyVStack is a primitive view") }
}

public struct LazyHStack<Content: View>: View {
    public typealias Body = Never
    public let alignment: VerticalAlignment
    public let spacing: CGFloat?
    public let content: Content

    public init(
        alignment: VerticalAlignment = .center,
        spacing: CGFloat? = nil,
        _op: _OpenPeachInitTag = .init(),
        @ViewBuilder content: () -> Content
    ) {
        _ = _op
        self.alignment = alignment
        self.spacing = spacing
        self.content = content()
    }

    public var body: Never { fatalError("LazyHStack is a primitive view") }
}

// MARK: - ScrollView, List & Section

public struct ScrollView<Content: View>: View {
    public typealias Body = Never
    public let axes: Axis.Set
    public let showsIndicators: Bool
    public let content: Content

    public init(
        _ axes: Axis.Set = .vertical,
        showsIndicators: Bool = true,
        _op: _OpenPeachInitTag = .init(),
        @ViewBuilder content: () -> Content
    ) {
        _ = _op
        self.axes = axes
        self.showsIndicators = showsIndicators
        self.content = content()
    }

    public var body: Never { fatalError("ScrollView is a primitive view") }
}

public struct Section<Parent, Content, Footer> {
    public let header: Parent
    public let content: Content
    public let footer: Footer

    public init(
        @ViewBuilder content: () -> Content,
        @ViewBuilder header: () -> Parent,
        @ViewBuilder footer: () -> Footer
    ) where Parent: View, Content: View, Footer: View {
        self.header = header()
        self.content = content()
        self.footer = footer()
    }

    public init(
        header: Parent,
        footer: Footer,
        @ViewBuilder content: () -> Content
    ) where Parent: View, Content: View, Footer: View {
        self.header = header
        self.content = content()
        self.footer = footer
    }

    internal init(_header: Parent, _content: Content, _footer: Footer) {
        self.header = _header
        self.content = _content
        self.footer = _footer
    }
}

extension Section: View where Parent: View, Content: View, Footer: View {
    public typealias Body = Never
    public var body: Never { fatalError("Section is a primitive view") }
}

@MainActor
extension Section where Parent == EmptyView, Content: View, Footer == EmptyView {
    public init(_op: _OpenPeachInitTag = .init(), @ViewBuilder content: () -> Content) {
        _ = _op
        self.header = EmptyView()
        self.content = content()
        self.footer = EmptyView()
    }
}

@MainActor
extension Section where Parent == Text, Content: View, Footer == EmptyView {
    public init(_ header: String, _op: _OpenPeachInitTag = .init(), @ViewBuilder content: () -> Content) {
        _ = _op
        self.header = Text(header)
        self.content = content()
        self.footer = EmptyView()
    }

    @_disfavoredOverload
    public init(_ titleKey: LocalizedStringKey, _op: _OpenPeachInitTag = .init(), @ViewBuilder content: () -> Content) {
        _ = _op
        self.header = Text(titleKey)
        self.content = content()
        self.footer = EmptyView()
    }
}

@MainActor
extension Section where Parent: View, Content: View, Footer == EmptyView {
    public init(_op: _OpenPeachInitTag = .init(), @ViewBuilder content: () -> Content, @ViewBuilder header: () -> Parent) {
        _ = _op
        self.header = header()
        self.content = content()
        self.footer = EmptyView()
    }

    public init(header: Parent, @ViewBuilder content: () -> Content) {
        self.header = header
        self.content = content()
        self.footer = EmptyView()
    }
}

@MainActor
extension Section where Parent == EmptyView, Content: View, Footer: View {
    public init(footer: Footer, @ViewBuilder content: () -> Content) {
        self.header = EmptyView()
        self.content = content()
        self.footer = footer
    }

    public init(_op: _OpenPeachInitTag = .init(), @ViewBuilder content: () -> Content, @ViewBuilder footer: () -> Footer) {
        _ = _op
        self.header = EmptyView()
        self.content = content()
        self.footer = footer()
    }
}

public protocol ListStyle {}
public struct DefaultListStyle: ListStyle { public init() {} }
public struct AutomaticListStyle: ListStyle { public init() {} }
public struct PlainListStyle: ListStyle { public init() {} }
public struct GroupedListStyle: ListStyle { public init() {} }
public struct InsetListStyle: ListStyle { public init() {} }
public struct InsetGroupedListStyle: ListStyle { public init() {} }
public struct SidebarListStyle: ListStyle { public init() {} }

extension ListStyle where Self == AutomaticListStyle {
    public static var automatic: AutomaticListStyle { AutomaticListStyle() }
}
extension ListStyle where Self == PlainListStyle {
    public static var plain: PlainListStyle { PlainListStyle() }
}
extension ListStyle where Self == GroupedListStyle {
    public static var grouped: GroupedListStyle { GroupedListStyle() }
}
extension ListStyle where Self == InsetListStyle {
    public static var inset: InsetListStyle { InsetListStyle() }
}
extension ListStyle where Self == InsetGroupedListStyle {
    public static var insetGrouped: InsetGroupedListStyle { InsetGroupedListStyle() }
}
extension ListStyle where Self == SidebarListStyle {
    public static var sidebar: SidebarListStyle { SidebarListStyle() }
}

internal enum _ListStyleKind: Equatable, Sendable {
    case automatic
    case plain
    case grouped
    case inset
    case insetGrouped
    case sidebar
}

extension View {
    public func listStyle<S: ListStyle>(_ style: S) -> _ContextModifierView<Self> {
        let kind: _ListStyleKind
        if style is PlainListStyle {
            kind = .plain
        } else if style is GroupedListStyle {
            kind = .grouped
        } else if style is InsetListStyle {
            kind = .inset
        } else if style is InsetGroupedListStyle {
            kind = .insetGrouped
        } else if style is SidebarListStyle {
            kind = .sidebar
        } else {
            kind = .automatic
        }
        return _ContextModifierView(content: self) { ctx in
            ctx.listStyleKind = kind
        }
    }
}

internal struct _ListSelectionAdapter {
    let hasActiveSelection: () -> Bool
    let currentSelection: () -> AnyHashable?
    let setSelection: (AnyHashable?) -> Void
}

public struct List<Content: View>: View {
    public typealias Body = Never
    public let content: Content
    internal let _selectionAdapter: _ListSelectionAdapter?

    public init(_op: _OpenPeachInitTag = .init(), @ViewBuilder content: () -> Content) {
        _ = _op
        self.content = content()
        self._selectionAdapter = nil
    }

    internal init(content: Content, selectionAdapter: _ListSelectionAdapter?) {
        self.content = content
        self._selectionAdapter = selectionAdapter
    }

    public var body: Never { fatalError("List is a primitive view") }
}

extension List {
    public init<SelectionValue: Hashable>(
        selection: Binding<SelectionValue?>?,
        @ViewBuilder content: () -> Content
    ) {
        let adapter: _ListSelectionAdapter? = selection.map { binding in
            _ListSelectionAdapter(
                hasActiveSelection: { binding.wrappedValue != nil },
                currentSelection: { binding.wrappedValue.map { AnyHashable($0) } },
                setSelection: { newVal in
                    if let newVal, let typed = newVal.base as? SelectionValue {
                        binding.wrappedValue = typed
                    } else if newVal == nil {
                        binding.wrappedValue = nil
                    }
                }
            )
        }
        self.init(content: content(), selectionAdapter: adapter)
    }

    public init<RowContent: View>(
        _ data: Range<Int>,
        @ViewBuilder rowContent: @escaping (Int) -> RowContent
    ) where Content == ForEach<Range<Int>, Int, RowContent> {
        self.init(content: ForEach(data, id: \.self, content: rowContent), selectionAdapter: nil)
    }

    public init<SelectionValue: Hashable>(
        selection: Binding<Set<SelectionValue>>?,
        @ViewBuilder content: () -> Content
    ) {
        let adapter: _ListSelectionAdapter? = selection.map { binding in
            _ListSelectionAdapter(
                hasActiveSelection: { !binding.wrappedValue.isEmpty },
                currentSelection: { binding.wrappedValue.first.map { AnyHashable($0) } },
                setSelection: { newVal in
                    if let newVal, let typed = newVal.base as? SelectionValue {
                        binding.wrappedValue = [typed]
                    } else if newVal == nil {
                        binding.wrappedValue = []
                    }
                }
            )
        }
        self.init(content: content(), selectionAdapter: adapter)
    }

    public init<Data: RandomAccessCollection, ID: Hashable, RowContent: View>(
        _ data: Data,
        id: KeyPath<Data.Element, ID>,
        @ViewBuilder rowContent: @escaping (Data.Element) -> RowContent
    ) where Content == ForEach<Data, ID, RowContent> {
        self.init(content: ForEach(data, id: id, content: rowContent), selectionAdapter: nil)
    }

    public init<Data: RandomAccessCollection, ID: Hashable, SelectionValue: Hashable, RowContent: View>(
        _ data: Data,
        id: KeyPath<Data.Element, ID>,
        selection: Binding<SelectionValue?>?,
        @ViewBuilder rowContent: @escaping (Data.Element) -> RowContent
    ) where Content == ForEach<Data, ID, RowContent> {
        let adapter: _ListSelectionAdapter? = selection.map { binding in
            _ListSelectionAdapter(
                hasActiveSelection: { binding.wrappedValue != nil },
                currentSelection: { binding.wrappedValue.map { AnyHashable($0) } },
                setSelection: { newVal in
                    if let newVal, let typed = newVal.base as? SelectionValue {
                        binding.wrappedValue = typed
                    } else if newVal == nil {
                        binding.wrappedValue = nil
                    }
                }
            )
        }
        self.init(content: ForEach(data, id: id, content: rowContent), selectionAdapter: adapter)
    }

    public init<Data: RandomAccessCollection, RowContent: View>(
        _ data: Data,
        @ViewBuilder rowContent: @escaping (Data.Element) -> RowContent
    ) where Data.Element: Identifiable, Content == ForEach<Data, Data.Element.ID, RowContent> {
        self.init(content: ForEach(data, content: rowContent), selectionAdapter: nil)
    }

    public init<Data: RandomAccessCollection, SelectionValue: Hashable, RowContent: View>(
        _ data: Data,
        selection: Binding<SelectionValue?>?,
        @ViewBuilder rowContent: @escaping (Data.Element) -> RowContent
    ) where Data.Element: Identifiable, Content == ForEach<Data, Data.Element.ID, RowContent> {
        let adapter: _ListSelectionAdapter? = selection.map { binding in
            _ListSelectionAdapter(
                hasActiveSelection: { binding.wrappedValue != nil },
                currentSelection: { binding.wrappedValue.map { AnyHashable($0) } },
                setSelection: { newVal in
                    if let newVal, let typed = newVal.base as? SelectionValue {
                        binding.wrappedValue = typed
                    } else if newVal == nil {
                        binding.wrappedValue = nil
                    }
                }
            )
        }
        self.init(content: ForEach(data, content: rowContent), selectionAdapter: adapter)
    }
}

// MARK: - Navigation & Toolbar

public struct NavigationPath: Equatable {
    internal var _elements: [AnyHashable] = []

    public init() {}

    public init<S: Sequence>(_ elements: S) where S.Element: Hashable {
        _elements = elements.map { AnyHashable($0) }
    }

    public var count: Int { _elements.count }
    public var isEmpty: Bool { _elements.isEmpty }

    public mutating func append<V: Hashable>(_ value: V) {
        _elements.append(AnyHashable(value))
    }

    internal mutating func _appendAnyHashable(_ value: AnyHashable) {
        _elements.append(value)
    }

    public mutating func removeLast(_ k: Int = 1) {
        let countToRemove = min(max(0, k), _elements.count)
        _elements.removeLast(countToRemove)
    }
}

internal struct _NavigationPathAdapter {
    let getElements: () -> [AnyHashable]
    let append: (AnyHashable) -> Void
    let removeLast: (Int) -> Void
}

public struct NavigationStack<Content: View>: View {
    public typealias Body = Never
    public let root: Content
    internal let _pathAdapter: _NavigationPathAdapter?

    public init(@ViewBuilder root: () -> Content) {
        self.root = root()
        self._pathAdapter = nil
    }

    public init(path: Binding<NavigationPath>, @ViewBuilder root: () -> Content) {
        self.root = root()
        self._pathAdapter = _NavigationPathAdapter(
            getElements: { path.wrappedValue._elements },
            append: { element in
                var updated = path.wrappedValue
                updated._appendAnyHashable(element)
                path.wrappedValue = updated
            },
            removeLast: { count in
                var updated = path.wrappedValue
                updated.removeLast(count)
                path.wrappedValue = updated
            }
        )
    }

    public init<Data: MutableCollection & RandomAccessCollection & RangeReplaceableCollection>(
        path: Binding<Data>,
        @ViewBuilder root: () -> Content
    ) where Data.Element: Hashable {
        self.root = root()
        self._pathAdapter = _NavigationPathAdapter(
            getElements: { path.wrappedValue.map { AnyHashable($0) } },
            append: { element in
                guard let typed = element.base as? Data.Element else { return }
                var updated = path.wrappedValue
                updated.append(typed)
                path.wrappedValue = updated
            },
            removeLast: { count in
                var updated = path.wrappedValue
                let toRemove = min(max(0, count), updated.count)
                if toRemove > 0 {
                    updated.removeLast(toRemove)
                    path.wrappedValue = updated
                }
            }
        )
    }

    public var body: Never { fatalError("NavigationStack is a primitive view") }
}

public struct NavigationView<Content: View>: View {
    public typealias Body = Never
    public let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var body: Never { fatalError("NavigationView is a primitive view") }
}

public struct NavigationLink<Label: View, Destination: View>: View {
    public typealias Body = Never
    public let destination: () -> Destination
    public let label: Label
    internal let _value: AnyHashable?

    public init(
        @ViewBuilder destination: @escaping () -> Destination,
        @ViewBuilder label: () -> Label
    ) {
        self.destination = destination
        self.label = label()
        self._value = nil
    }

    public init(
        destination: Destination,
        @ViewBuilder label: () -> Label
    ) {
        self.destination = { destination }
        self.label = label()
        self._value = nil
    }

    internal init(
        _value: AnyHashable?,
        destination: @escaping () -> Destination,
        label: Label
    ) {
        self._value = _value
        self.destination = destination
        self.label = label
    }

    public var body: Never { fatalError("NavigationLink is a primitive view") }
}

extension NavigationLink where Label == Text {
    public init(_ title: String, @ViewBuilder destination: @escaping () -> Destination) {
        self.destination = destination
        self.label = Text(title)
        self._value = nil
    }

    public init(_ title: String, destination: Destination) {
        self.destination = { destination }
        self.label = Text(title)
        self._value = nil
    }
}

extension NavigationLink where Destination == Never {
    public init<P: Hashable>(value: P?, @ViewBuilder label: () -> Label) {
        self.init(
            _value: value.map { AnyHashable($0) },
            destination: { fatalError("Value-based NavigationLink has no inline destination") },
            label: label()
        )
    }
}

extension NavigationLink where Label == Text, Destination == Never {
    public init<P: Hashable>(_ title: String, value: P?) {
        self.init(
            _value: value.map { AnyHashable($0) },
            destination: { fatalError("Value-based NavigationLink has no inline destination") },
            label: Text(title)
        )
    }

    public init<P: Hashable>(_ titleKey: LocalizedStringKey, value: P?) {
        self.init(
            _value: value.map { AnyHashable($0) },
            destination: { fatalError("Value-based NavigationLink has no inline destination") },
            label: Text(titleKey)
        )
    }
}

public enum ToolbarItemPlacement: Equatable, Hashable, Sendable {
    case automatic
    case navigationBarLeading
    case navigationBarTrailing
    case topBarLeading
    case topBarTrailing
    case bottomBar
    case status
    case primaryAction
    case secondaryAction
    case cancellationAction
    case confirmationAction
    case destructiveAction
    case principal
    case navigation
    case keyboard
}

@MainActor @preconcurrency
public protocol ToolbarContent {
    associatedtype Body: ToolbarContent
    var body: Body { get }
    var _toolbarItems: [ToolbarItem] { get }
}

@MainActor
public extension ToolbarContent {
    var _toolbarItems: [ToolbarItem] {
        body._toolbarItems
    }
}

extension Never: ToolbarContent {
    public var _toolbarItems: [ToolbarItem] { [] }
}

extension Array: ToolbarContent where Element == ToolbarItem {
    public typealias Body = Never
    public var body: Never { fatalError("Array<ToolbarItem> is a primitive ToolbarContent") }
    public var _toolbarItems: [ToolbarItem] { self }
}

public struct ToolbarItem: ToolbarContent {
    public typealias Body = Never
    public var body: Never { fatalError("ToolbarItem is a primitive ToolbarContent") }
    public let placement: ToolbarItemPlacement
    internal let titleText: String?
    internal let systemImage: String?
    internal let action: (() -> Void)?
    internal let contentView: AnyView

    public var _toolbarItems: [ToolbarItem] { [self] }

    public init<Content: View>(
        placement: ToolbarItemPlacement = .automatic,
        @ViewBuilder content: () -> Content
    ) {
        self.placement = placement
        let built = content()
        self.contentView = AnyView(built)
        if let btn = built as? _ToolbarButtonExtractable {
            self.titleText = btn._toolbarTitle
            self.systemImage = btn._toolbarSystemImage
            self.action = btn._toolbarAction
        } else if let lbl = built as? _LabelExtractable {
            self.titleText = lbl._labelTitle
            self.systemImage = lbl._labelSystemImage
            self.action = nil
        } else if let img = built as? Image, case .system(let sysName) = img.source {
            self.titleText = nil
            self.systemImage = sysName
            self.action = nil
        } else if let txt = built as? Text {
            self.titleText = txt.content
            self.systemImage = nil
            self.action = nil
        } else {
            self.titleText = nil
            self.systemImage = nil
            self.action = nil
        }
    }
}

public struct ToolbarItemGroup<Content: View>: ToolbarContent {
    public typealias Body = Never
    public var body: Never { fatalError("ToolbarItemGroup is a primitive ToolbarContent") }
    public let placement: ToolbarItemPlacement
    public let content: Content

    public init(placement: ToolbarItemPlacement = .automatic, @ViewBuilder content: () -> Content) {
        self.placement = placement
        self.content = content()
    }

    public var _toolbarItems: [ToolbarItem] {
        [ToolbarItem(placement: placement) { content }]
    }
}

public struct ToolbarTitleMenu<Content: View>: ToolbarContent {
    public typealias Body = Never
    public var body: Never { fatalError("ToolbarTitleMenu is a primitive ToolbarContent") }
    public let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var _toolbarItems: [ToolbarItem] {
        [ToolbarItem(placement: .principal) { content }]
    }
}

@MainActor
internal protocol _ToolbarButtonExtractable {
    var _toolbarTitle: String? { get }
    var _toolbarSystemImage: String? { get }
    var _toolbarAction: (() -> Void)? { get }
}

extension _ToolbarButtonExtractable {
    internal var _toolbarSystemImage: String? { nil }
}

@MainActor
internal protocol _LabelExtractable {
    var _labelTitle: String? { get }
    var _labelSystemImage: String? { get }
}

@MainActor @preconcurrency
@resultBuilder
public struct ToolbarContentBuilder {
    public static func buildBlock() -> [ToolbarItem] { [] }
    public static func buildBlock(_ items: (any ToolbarContent)...) -> [ToolbarItem] {
        items.flatMap { $0._toolbarItems }
    }
    public static func buildBlock(_ items: ToolbarItem...) -> [ToolbarItem] {
        items
    }
    public static func buildOptional(_ items: [ToolbarItem]?) -> [ToolbarItem] {
        items ?? []
    }
    public static func buildEither(first items: [ToolbarItem]) -> [ToolbarItem] { items }
    public static func buildEither(second items: [ToolbarItem]) -> [ToolbarItem] { items }
    public static func buildExpression(_ item: ToolbarItem) -> [ToolbarItem] { [item] }
    public static func buildExpression<C: ToolbarContent>(_ item: C) -> [ToolbarItem] { item._toolbarItems }
    public static func buildExpression<V: View>(_ view: V) -> [ToolbarItem] {
        [ToolbarItem(placement: .automatic) { view }]
    }
    public static func buildBlock(_ items: [ToolbarItem]...) -> [ToolbarItem] {
        items.flatMap { $0 }
    }
}

// MARK: - Controls: Button, Toggle, TextField, Label, ProgressView, Slider

public struct ButtonRole: Equatable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let destructive = ButtonRole(rawValue: "destructive")
    public static let cancel = ButtonRole(rawValue: "cancel")
}

@MainActor
public protocol DynamicProperty {
    mutating func update()
}

@MainActor
public extension DynamicProperty {
    mutating func update() {}
}

public struct Button<Label: View>: View, _ToolbarButtonExtractable {
    public typealias Body = Never
    public let role: ButtonRole?
    public let action: @MainActor () -> Void
    public let label: Label

    public init(action: @escaping @MainActor () -> Void, @ViewBuilder label: () -> Label) {
        self.role = nil
        self.action = action
        self.label = label()
    }

    public init(role: ButtonRole?, action: @escaping @MainActor () -> Void, @ViewBuilder label: () -> Label) {
        self.role = role
        self.action = action
        self.label = label()
    }

    public var body: Never { fatalError("Button is a primitive view") }

    internal var _toolbarTitle: String? {
        if let t = label as? Text { return t.content }
        if let l = label as? _LabelExtractable { return l._labelTitle }
        return nil
    }

    internal var _toolbarSystemImage: String? {
        if let l = label as? _LabelExtractable { return l._labelSystemImage }
        if let img = label as? Image, case .system(let name) = img.source { return name }
        return nil
    }

    internal var _toolbarAction: (() -> Void)? {
        action
    }
}

extension Button: _AlertButtonExtractable {
    internal var _alertButtonSpec: _AlertButtonSpec {
        _AlertButtonSpec(
            title: _toolbarTitle ?? "OK",
            role: role,
            action: action
        )
    }
}

extension Button where Label == Text {
    public init(_ title: String, action: @escaping @MainActor () -> Void) {
        self.role = nil
        self.action = action
        self.label = Text(title)
    }

    public init(_ title: String, role: ButtonRole?, action: @escaping @MainActor () -> Void) {
        self.role = role
        self.action = action
        self.label = Text(title)
    }

    @_disfavoredOverload
    public init(_ titleKey: LocalizedStringKey, action: @escaping @MainActor () -> Void) {
        self.role = nil
        self.action = action
        self.label = Text(titleKey.key)
    }

    @_disfavoredOverload
    public init(_ titleKey: LocalizedStringKey, role: ButtonRole?, action: @escaping @MainActor () -> Void) {
        self.role = role
        self.action = action
        self.label = Text(titleKey.key)
    }
}

extension Button where Label == SwiftUI.Label<Text, Image> {
    public init(_ title: String, systemImage: String, action: @escaping @MainActor () -> Void) {
        self.role = nil
        self.action = action
        self.label = SwiftUI.Label(title, systemImage: systemImage)
    }

    public init(_ title: String, systemImage: String, role: ButtonRole?, action: @escaping @MainActor () -> Void) {
        self.role = role
        self.action = action
        self.label = SwiftUI.Label(title, systemImage: systemImage)
    }

    @_disfavoredOverload
    public init(_ titleKey: LocalizedStringKey, systemImage: String, action: @escaping @MainActor () -> Void) {
        self.role = nil
        self.action = action
        self.label = SwiftUI.Label(titleKey, systemImage: systemImage)
    }

    @_disfavoredOverload
    public init(_ titleKey: LocalizedStringKey, systemImage: String, role: ButtonRole?, action: @escaping @MainActor () -> Void) {
        self.role = role
        self.action = action
        self.label = SwiftUI.Label(titleKey, systemImage: systemImage)
    }

    public init(_ title: String, image: String, action: @escaping @MainActor () -> Void) {
        self.role = nil
        self.action = action
        self.label = SwiftUI.Label(title, image: image)
    }

    public init(_ title: String, image: String, role: ButtonRole?, action: @escaping @MainActor () -> Void) {
        self.role = role
        self.action = action
        self.label = SwiftUI.Label(title, image: image)
    }

    @_disfavoredOverload
    public init(_ titleKey: LocalizedStringKey, image: String, action: @escaping @MainActor () -> Void) {
        self.role = nil
        self.action = action
        self.label = SwiftUI.Label(titleKey, image: image)
    }

    @_disfavoredOverload
    public init(_ titleKey: LocalizedStringKey, image: String, role: ButtonRole?, action: @escaping @MainActor () -> Void) {
        self.role = role
        self.action = action
        self.label = SwiftUI.Label(titleKey, image: image)
    }
}

public struct Toggle<Label: View>: View {
    public typealias Body = Never
    public let isOn: Binding<Bool>
    public let label: Label

    public init(isOn: Binding<Bool>, @ViewBuilder label: () -> Label) {
        self.isOn = isOn
        self.label = label()
    }

    public var body: Never { fatalError("Toggle is a primitive view") }
}

extension Toggle where Label == Text {
    public init(_ title: String, isOn: Binding<Bool>) {
        self.isOn = isOn
        self.label = Text(title)
    }
}

public struct TextField: View {
    public typealias Body = Never
    public let placeholder: String
    public let text: Binding<String>
    /// The prompt, with the color and font that the app gave it.
    internal var prompt: Text?
    /// Whether the field grows downward with its text instead of scrolling sideways.
    internal var axis: Axis = .horizontal

    public init(_ title: String, text: Binding<String>, prompt: Text? = nil) {
        self.placeholder = prompt?.content ?? title
        self.prompt = prompt
        self.text = text
    }

    public init<S: StringProtocol>(_ title: S, text: Binding<String>, prompt: Text? = nil, axis: Axis) {
        self.init(String(title), text: text, prompt: prompt)
        self.axis = axis
    }

    public init(_ titleKey: LocalizedStringKey, text: Binding<String>, prompt: Text? = nil, axis: Axis) {
        self.init(titleKey, text: text, prompt: prompt)
        self.axis = axis
    }

    public init(
        _ title: String,
        text: Binding<String>,
        onEditingChanged: @escaping (Bool) -> Void,
        onCommit: @escaping () -> Void = {}
    ) {
        _ = (onEditingChanged, onCommit)
        self.placeholder = title
        self.text = text
    }

    public init(_ titleKey: LocalizedStringKey, text: Binding<String>, prompt: Text? = nil) {
        self.placeholder = prompt?.content ?? titleKey.key
        self.prompt = prompt
        self.text = text
    }

    public init(text: Binding<String>, prompt: Text? = nil, @ViewBuilder label: () -> some View) {
        _ = label()
        self.placeholder = prompt?.content ?? ""
        self.prompt = prompt
        self.text = text
    }

    public init<F: ParseableFormatStyle>(
        _ title: String,
        value: Binding<F.FormatInput>,
        format: F,
        prompt: Text? = nil
    ) where F.FormatOutput == String {
        self.placeholder = prompt?.content ?? title
        self.prompt = prompt
        self.text = Binding<String>(
            get: { format.format(value.wrappedValue) },
            set: { newValue in
                if let parsed = try? format.parseStrategy.parse(newValue) {
                    value.wrappedValue = parsed
                }
            }
        )
    }

    public init<F: ParseableFormatStyle>(
        _ titleKey: LocalizedStringKey,
        value: Binding<F.FormatInput>,
        format: F,
        prompt: Text? = nil
    ) where F.FormatOutput == String {
        self.placeholder = prompt?.content ?? titleKey.key
        self.prompt = prompt
        self.text = Binding<String>(
            get: { format.format(value.wrappedValue) },
            set: { newValue in
                if let parsed = try? format.parseStrategy.parse(newValue) {
                    value.wrappedValue = parsed
                }
            }
        )
    }

    public init<F: FormatStyle>(
        _ title: String,
        value: Binding<F.FormatInput>,
        format: F,
        prompt: Text? = nil
    ) where F.FormatOutput == String {
        self.placeholder = prompt?.content ?? title
        self.prompt = prompt
        self.text = Binding<String>(
            get: { format.format(value.wrappedValue) },
            set: { _ in }
        )
    }

    public init<F: FormatStyle>(
        _ titleKey: LocalizedStringKey,
        value: Binding<F.FormatInput>,
        format: F,
        prompt: Text? = nil
    ) where F.FormatOutput == String {
        self.placeholder = prompt?.content ?? titleKey.key
        self.prompt = prompt
        self.text = Binding<String>(
            get: { format.format(value.wrappedValue) },
            set: { _ in }
        )
    }

    public var body: Never { fatalError("TextField is a primitive view") }
}

public struct TextEditor: View {
    public let text: Binding<String>

    public init(text: Binding<String>) {
        self.text = text
    }

    public var body: some View {
        TextField("", text: text)
    }
}

public struct SecureField: View {
    public typealias Body = Never
    public let placeholder: String
    public let text: Binding<String>

    public init(_ title: String, text: Binding<String>, prompt: Text? = nil) {
        self.placeholder = prompt?.content ?? title
        self.text = text
    }

    public init(_ title: String, text: Binding<String>, onCommit: @escaping () -> Void) {
        _ = onCommit
        self.placeholder = title
        self.text = text
    }

    public init(_ titleKey: LocalizedStringKey, text: Binding<String>, prompt: Text? = nil) {
        self.placeholder = prompt?.content ?? titleKey.key
        self.text = text
    }

    public var body: Never { fatalError("SecureField is a primitive view") }
}

public struct Label<Title: View, Icon: View>: View, _LabelExtractable {
    public let title: Title
    public let icon: Icon

    public init(@ViewBuilder title: () -> Title, @ViewBuilder icon: () -> Icon) {
        self.title = title()
        self.icon = icon()
    }

    internal var _labelTitle: String? {
        (title as? Text)?.content
    }

    internal var _labelSystemImage: String? {
        if let img = icon as? Image, case .system(let name) = img.source {
            return name
        }
        return nil
    }

    public var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            icon
            title
        }
    }
}

extension Label where Title == Text, Icon == Image {
    public init(_ title: String, systemImage: String) {
        self.title = Text(title)
        self.icon = Image(systemName: systemImage)
    }

    public init(_ titleKey: LocalizedStringKey, systemImage: String) {
        self.title = Text(titleKey)
        self.icon = Image(systemName: systemImage)
    }

    public init(_ title: String, image: String) {
        self.title = Text(title)
        self.icon = Image(image)
    }

    public init(_ titleKey: LocalizedStringKey, image: String) {
        self.title = Text(titleKey)
        self.icon = Image(image)
    }
}

public struct ProgressView: View {
    public typealias Body = Never
    public let value: Double?
    public let total: Double
    internal let labelView: AnyView?

    public init() {
        self.value = nil
        self.total = 1.0
        self.labelView = nil
    }

    public init(_ title: String) {
        self.value = nil
        self.total = 1.0
        self.labelView = AnyView(Text(title))
    }

    public init(_ title: String, value: Double?, total: Double = 1.0) {
        self.value = value
        self.total = total
        self.labelView = AnyView(Text(title))
    }

    public init(value: Double, total: Double = 1.0) {
        self.value = value
        self.total = total
        self.labelView = nil
    }

    public init<Label: View>(value: Double?, total: Double = 1.0, @ViewBuilder label: () -> Label) {
        self.value = value
        self.total = total
        self.labelView = AnyView(label())
    }

    public init(_ configuration: ProgressViewStyleConfiguration) {
        self.value = configuration.fractionCompleted
        self.total = 1.0
        self.labelView = nil
    }

    public var body: Never { fatalError("ProgressView is a primitive view") }
}

public struct ProgressViewStyleConfiguration {
    public struct Label: View {
        public typealias Body = Never
        public var body: Never { fatalError("ProgressViewStyleConfiguration.Label is a primitive view") }
    }
    public struct CurrentValueLabel: View {
        public typealias Body = Never
        public var body: Never { fatalError("ProgressViewStyleConfiguration.CurrentValueLabel is a primitive view") }
    }
    public let fractionCompleted: Double?
    public let label: Label?
    public let currentValueLabel: CurrentValueLabel?

    public init(fractionCompleted: Double? = nil) {
        self.fractionCompleted = fractionCompleted
        self.label = nil
        self.currentValueLabel = nil
    }
}

@MainActor @preconcurrency
public protocol ProgressViewStyle {
    associatedtype Body: View
    typealias Configuration = ProgressViewStyleConfiguration
    @ViewBuilder func makeBody(configuration: Self.Configuration) -> Self.Body
}

public struct DefaultProgressViewStyle: ProgressViewStyle, Sendable {
    public init() {}
    public func makeBody(configuration: Configuration) -> some View {
        ProgressView(configuration)
    }
}

public struct LinearProgressViewStyle: ProgressViewStyle, Sendable {
    public init() {}
    public func makeBody(configuration: Configuration) -> some View {
        ProgressView(configuration)
    }
}

public struct CircularProgressViewStyle: ProgressViewStyle, Sendable {
    public init() {}
    public func makeBody(configuration: Configuration) -> some View {
        ProgressView(configuration)
    }
}

public extension ProgressViewStyle where Self == DefaultProgressViewStyle {
    static var automatic: DefaultProgressViewStyle { DefaultProgressViewStyle() }
}

public extension ProgressViewStyle where Self == LinearProgressViewStyle {
    static var linear: LinearProgressViewStyle { LinearProgressViewStyle() }
}

public extension ProgressViewStyle where Self == CircularProgressViewStyle {
    static var circular: CircularProgressViewStyle { CircularProgressViewStyle() }
}

internal enum _ProgressViewStyleKind: Equatable, Sendable {
    case automatic
    case linear
    case circular
}

public extension View {
    func progressViewStyle<S: ProgressViewStyle>(_ style: S) -> _ContextModifierView<Self> {
        let kind: _ProgressViewStyleKind
        if style is CircularProgressViewStyle {
            kind = .circular
        } else if style is LinearProgressViewStyle {
            kind = .linear
        } else {
            kind = .automatic
        }
        return _ContextModifierView(content: self) { ctx in
            ctx.progressViewStyleKind = kind
        }
    }
}

// MARK: - GeometryReader

public struct GeometryProxy: Sendable {
    public let size: CGSize
    public let safeAreaInsets: EdgeInsets
    internal let _source: _GeometrySource

    public init(size: CGSize, safeAreaInsets: EdgeInsets = EdgeInsets()) {
        self.init(size: size, safeAreaInsets: safeAreaInsets, view: nil)
    }

    internal init(size: CGSize, safeAreaInsets: EdgeInsets, view: UIView?) {
        self.size = size
        self.safeAreaInsets = safeAreaInsets
        self._source = _GeometrySource(view)
    }

    public func frame(in coordinateSpace: CoordinateSpace) -> CGRect {
        guard coordinateSpace != .local, _source.view != nil else { return CGRect(origin: .zero, size: size) }
        let (source, size) = (_source, size)
        return MainActor.assumeIsolated { source.frame(in: coordinateSpace, size: size) }
    }

    /// The bounds of a named coordinate space in this view's coordinates.
    public func bounds(of coordinateSpace: CoordinateSpace) -> CGRect? {
        guard coordinateSpace != .local, _source.view != nil else { return CGRect(origin: .zero, size: size) }
        let source = _source
        return MainActor.assumeIsolated { source.view.flatMap { coordinateSpace._bounds(from: $0) } }
    }
}

/// A part of the screen that content should keep clear of, such as the crease of a folding phone.
public struct ReservedRegion: Equatable, Hashable, Identifiable, Sendable {
    public struct ID: Hashable, Sendable {
        fileprivate let kind: Kind
        fileprivate let index: Int
    }

    public struct Kind: Hashable, Sendable {
        private enum Value { case occlusion, division }
        private let value: Value
        /// Something covers this part of the screen.
        public static let occlusion = Kind(value: .occlusion)
        /// This part of the screen divides the rest in two.
        public static let division = Kind(value: .division)
    }

    public struct QueryOptions: OptionSet, Sendable {
        public let rawValue: Int
        public init(rawValue: Int) { self.rawValue = rawValue }
    }

    public let id: ID
    public let kind: Kind
    public let frame: CGRect
    public let margins: EdgeInsets
    public let isActive: Bool

    public static func == (a: ReservedRegion, b: ReservedRegion) -> Bool {
        a.id == b.id && a.frame == b.frame && a.margins == b.margins && a.isActive == b.isActive
    }

    public func hash(into hasher: inout Hasher) { hasher.combine(id) }
}

public extension GeometryProxy {
    /// The simulated screens have no crease and no cutout that a safe area does not already cover.
    func reservedRegions(kind: ReservedRegion.Kind, options: ReservedRegion.QueryOptions = []) -> [ReservedRegion] { [] }
}

/// The view behind a geometry proxy, with the frames that were read from it.
internal final class _GeometrySource: @unchecked Sendable {
    private(set) weak var view: UIView?
    @MainActor private var readFrames: [CoordinateSpace: CGRect] = [:]

    init(_ view: UIView?) { self.view = view }

    @MainActor
    func frame(in space: CoordinateSpace, size: CGSize) -> CGRect {
        guard let view else { return CGRect(origin: .zero, size: size) }
        let frame = space._convert(CGRect(origin: view.bounds.origin, size: size), from: view)
        readFrames[space] = frame
        return frame
    }

    /// Whether layout moved the view since its frames were read.
    @MainActor
    func hasMoved() -> Bool {
        guard let view else { return false }
        return readFrames.contains { space, frame in
            let now = space._convert(view.bounds, from: view)
            // Half a device pixel: smaller differences are rounding.
            return abs(now.minX - frame.minX) > 0.5 / UIScreen.main.scale
                || abs(now.minY - frame.minY) > 0.5 / UIScreen.main.scale
        }
    }
}

public struct GeometryReader<Content: View>: View {
    public typealias Body = Never
    public let content: (GeometryProxy) -> Content

    public init(_op: _OpenPeachInitTag = .init(), @ViewBuilder content: @escaping (GeometryProxy) -> Content) {
        _ = _op
        self.content = content
    }

    public var body: Never { fatalError("GeometryReader is a primitive view") }
}
