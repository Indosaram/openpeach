import CoreGraphics
import Foundation
import UIKit

public typealias UIPasteboard = UIKit.UIPasteboard

// MARK: - Font.TextStyle & System Font Overload

public extension Font {
    static func system(
        _ style: TextStyle,
        design: Design? = nil,
        weight: Weight? = nil
    ) -> Font {
        let size: CGFloat
        switch style {
        case .largeTitle: size = 34
        case .title: size = 28
        case .title2: size = 22
        case .title3: size = 20
        case .headline: size = 17
        case .subheadline: size = 15
        case .body: size = 17
        case .callout: size = 16
        case .footnote: size = 13
        case .caption: size = 12
        case .caption2: size = 11
        }
        return Font(
            size: size,
            weight: weight ?? (style == .headline ? .semibold : .regular),
            design: design ?? .default
        )
    }
}

// MARK: - SymbolEffectTransition & ContentTransition.symbolEffect

public struct SymbolEffectTransition: Equatable, Sendable {
    public let name: String
    private init(_ name: String) { self.name = name }
    public static let replace = SymbolEffectTransition("replace")
    public static let automatic = SymbolEffectTransition("automatic")
    public var upUp: SymbolEffectTransition { self }
    public var downUp: SymbolEffectTransition { self }
    public var offUp: SymbolEffectTransition { self }
    public var byLayer: SymbolEffectTransition { self }
    public var wholeSymbol: SymbolEffectTransition { self }
}

public extension ContentTransition {
    static func symbolEffect(_ effect: SymbolEffectTransition) -> ContentTransition {
        _ = effect
        return .opacity
    }
}

// MARK: - SensoryFeedback

public struct SensoryFeedback: Equatable, Sendable {
    public enum Weight: Equatable, Sendable {
        case light
        case medium
        case heavy
    }

    public enum Flexibility: Equatable, Sendable {
        case rigid
        case solid
        case soft
    }

    public let kind: String
    private init(_ kind: String) { self.kind = kind }

    public static let success = SensoryFeedback("success")
    public static let warning = SensoryFeedback("warning")
    public static let error = SensoryFeedback("error")
    public static let selection = SensoryFeedback("selection")
    public static let increase = SensoryFeedback("increase")
    public static let decrease = SensoryFeedback("decrease")
    public static let start = SensoryFeedback("start")
    public static let stop = SensoryFeedback("stop")
    public static let alignment = SensoryFeedback("alignment")
    public static let levelChange = SensoryFeedback("levelChange")
    public static let impact = SensoryFeedback("impact")

    public static func impact(weight: Weight = .medium, intensity: Double = 1.0) -> SensoryFeedback {
        _ = (weight, intensity)
        return SensoryFeedback("impact")
    }

    public static func impact(flexibility: Flexibility, intensity: Double = 1.0) -> SensoryFeedback {
        _ = (flexibility, intensity)
        return SensoryFeedback("impact")
    }
}

// MARK: - TextSelectability

public protocol TextSelectability: Sendable {}

public struct EnabledTextSelectability: TextSelectability {
    public init() {}
}

public struct DisabledTextSelectability: TextSelectability {
    public init() {}
}

public extension TextSelectability where Self == EnabledTextSelectability {
    static var enabled: EnabledTextSelectability { EnabledTextSelectability() }
}

public extension TextSelectability where Self == DisabledTextSelectability {
    static var disabled: DisabledTextSelectability { DisabledTextSelectability() }
}

// MARK: - TabView, Tab & TabViewStyle

public struct TabRole: Equatable, Hashable, Sendable {
    public let rawValue: String
    private init(_ rawValue: String) { self.rawValue = rawValue }
    public static let search = TabRole("search")
}

public protocol TabViewStyle: Sendable {}

public struct DefaultTabViewStyle: TabViewStyle {
    public init() {}
}

public struct PageTabViewStyle: TabViewStyle {
    public struct IndexDisplayMode: Equatable, Sendable {
        public let rawValue: String
        private init(_ rawValue: String) { self.rawValue = rawValue }
        public static let automatic = IndexDisplayMode("automatic")
        public static let always = IndexDisplayMode("always")
        public static let never = IndexDisplayMode("never")
    }

    public let indexDisplayMode: IndexDisplayMode
    public init(indexDisplayMode: IndexDisplayMode = .automatic) {
        self.indexDisplayMode = indexDisplayMode
    }
}

public extension TabViewStyle where Self == DefaultTabViewStyle {
    static var automatic: DefaultTabViewStyle { DefaultTabViewStyle() }
}

public extension TabViewStyle where Self == PageTabViewStyle {
    static var page: PageTabViewStyle { PageTabViewStyle() }
    static func page(indexDisplayMode: PageTabViewStyle.IndexDisplayMode) -> PageTabViewStyle {
        PageTabViewStyle(indexDisplayMode: indexDisplayMode)
    }
}

public struct Tab<Value: Hashable, Content: View, Label: View>: View {
    public typealias Body = Never
    public let value: Value?
    public let role: TabRole?
    public let content: Content
    public let label: Label

    public init(
        value: Value,
        role: TabRole? = nil,
        @ViewBuilder content: () -> Content,
        @ViewBuilder label: () -> Label
    ) {
        self.value = value
        self.role = role
        self.content = content()
        self.label = label()
    }

    public var body: Never { fatalError("Tab is a primitive view") }
}

public extension Tab where Label == SwiftUI.Label<Text, Image> {
    init(
        _ title: String,
        systemImage: String,
        value: Value,
        role: TabRole? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.value = value
        self.role = role
        self.content = content()
        self.label = SwiftUI.Label(title, systemImage: systemImage)
    }

    init(
        _ titleKey: LocalizedStringKey,
        systemImage: String,
        value: Value,
        role: TabRole? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.value = value
        self.role = role
        self.content = content()
        self.label = SwiftUI.Label(titleKey, systemImage: systemImage)
    }

    init(
        _ title: String,
        image: String,
        value: Value,
        role: TabRole? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.value = value
        self.role = role
        self.content = content()
        self.label = SwiftUI.Label(title, image: image)
    }
}

public extension Tab where Value == Never {
    init(
        role: TabRole? = nil,
        @ViewBuilder content: () -> Content,
        @ViewBuilder label: () -> Label
    ) {
        self.value = nil
        self.role = role
        self.content = content()
        self.label = label()
    }
}

public extension Tab where Value == Never, Label == SwiftUI.Label<Text, Image> {
    init(
        _ title: String,
        systemImage: String,
        role: TabRole? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.value = nil
        self.role = role
        self.content = content()
        self.label = SwiftUI.Label(title, systemImage: systemImage)
    }

    init(
        _ titleKey: LocalizedStringKey,
        systemImage: String,
        role: TabRole? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.value = nil
        self.role = role
        self.content = content()
        self.label = SwiftUI.Label(titleKey, systemImage: systemImage)
    }
}

public struct _TabItemModifierView<Content: View, Label: View>: View {
    public typealias Body = Never
    public let content: Content
    public let label: Label
    public var body: Never { fatalError("_TabItemModifierView is a primitive view") }
}

public struct _TabViewStyleModifierView<Content: View, Style: TabViewStyle>: View {
    public typealias Body = Never
    public let content: Content
    public let style: Style
    public var body: Never { fatalError("_TabViewStyleModifierView is a primitive view") }
}

public struct TabView<SelectionValue: Hashable, Content: View>: View {
    public typealias Body = Never
    public let selection: Binding<SelectionValue>?
    public let content: Content

    public init(
        selection: Binding<SelectionValue>?,
        @ViewBuilder content: () -> Content
    ) {
        self.selection = selection
        self.content = content()
    }

    public var body: Never { fatalError("TabView is a primitive view") }
}

public extension TabView where SelectionValue == Int {
    init(@ViewBuilder content: () -> Content) {
        self.selection = nil
        self.content = content()
    }
}

// MARK: - Additional View Modifiers

public extension View {
    func tabItem<V: View>(@ViewBuilder _ label: () -> V) -> _TabItemModifierView<Self, V> {
        _TabItemModifierView(content: self, label: label())
    }

    func onOpenURL(perform action: @escaping (URL) -> Void) -> Self {
        _ = action
        return self
    }

    func sensoryFeedback<T: Equatable>(
        _ feedback: SensoryFeedback,
        trigger: T
    ) -> Self {
        _ = (feedback, trigger)
        return self
    }

    func sensoryFeedback<T: Equatable>(
        _ feedback: SensoryFeedback,
        trigger: T,
        condition: @escaping (_ oldValue: T, _ newValue: T) -> Bool
    ) -> Self {
        _ = (feedback, trigger, condition)
        return self
    }

    func minimumScaleFactor(_ factor: CGFloat) -> Self {
        _ = factor
        return self
    }

    func contentShape<S: Shape>(_ shape: S, eoFill: Bool = false) -> Self {
        _ = (shape, eoFill)
        return self
    }

    func monospacedDigit() -> Self {
        self
    }

    func textSelection<S: TextSelectability>(_ selectability: S) -> Self {
        _ = selectability
        return self
    }

    func tabViewStyle<S: TabViewStyle>(_ style: S) -> _TabViewStyleModifierView<Self, S> {
        _TabViewStyleModifierView(content: self, style: style)
    }

    func fullScreenCover<Content: View>(
        isPresented: Binding<Bool>,
        onDismiss: (() -> Void)? = nil,
        @ViewBuilder content: @escaping () -> Content
    ) -> _FullScreenCoverModifierView<Self, Content> {
        _FullScreenCoverModifierView(
            content: self,
            isPresented: isPresented,
            onDismiss: onDismiss,
            coverContent: content
        )
    }

    func fullScreenCover<Item: Identifiable, Content: View>(
        item: Binding<Item?>,
        onDismiss: (() -> Void)? = nil,
        @ViewBuilder content: @escaping (Item) -> Content
    ) -> _ItemFullScreenCoverModifierView<Self, Item, Content> {
        _ItemFullScreenCoverModifierView(
            content: self,
            item: item,
            onDismiss: onDismiss,
            coverContent: content
        )
    }

    func buttonBorderShape(_ shape: ButtonBorderShape) -> _ContextModifierView<Self> {
        _ContextModifierView(content: self) { ctx in
            ctx.buttonBorderShape = shape
        }
    }

    func onSubmit(of triggers: SubmitTriggers = .text, _ action: @escaping () -> Void) -> Self {
        _ = (triggers, action)
        return self
    }
}

public struct ButtonBorderShape: Equatable, Sendable {
    public let rawValue: String
    public let cornerRadius: CGFloat?
    private init(_ rawValue: String, cornerRadius: CGFloat? = nil) {
        self.rawValue = rawValue
        self.cornerRadius = cornerRadius
    }
    public static let automatic = ButtonBorderShape("automatic")
    public static let capsule = ButtonBorderShape("capsule")
    public static let roundedRectangle = ButtonBorderShape("roundedRectangle")
    public static let circle = ButtonBorderShape("circle")
    public static func roundedRectangle(radius: CGFloat) -> ButtonBorderShape {
        ButtonBorderShape("roundedRectangle", cornerRadius: radius)
    }
}

public struct SubmitTriggers: OptionSet, Sendable {
    public let rawValue: UInt
    public init(rawValue: UInt) { self.rawValue = rawValue }
    public static let text = SubmitTriggers(rawValue: 1 << 0)
    public static let search = SubmitTriggers(rawValue: 1 << 1)
}
