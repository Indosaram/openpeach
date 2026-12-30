import CoreGraphics
import Foundation
import OpenPeachFoundation

// MARK: - Elements

@MainActor
open class UIMenuElement: NSObject {
    public enum State: Int, Sendable { case off, on, mixed }
    public struct Attributes: OptionSet, Sendable {
        public let rawValue: UInt
        public init(rawValue: UInt) { self.rawValue = rawValue }
        public static let disabled = Attributes(rawValue: 1 << 0)
        public static let destructive = Attributes(rawValue: 1 << 1)
        public static let hidden = Attributes(rawValue: 1 << 2)
        public static let keepsMenuPresented = Attributes(rawValue: 1 << 3)
    }

    public fileprivate(set) var title: String
    public fileprivate(set) var image: UIImage?
    open var subtitle: String?

    fileprivate init(title: String, image: UIImage?) {
        (self.title, self.image) = (title, image)
        super.init()
    }
}

public typealias UIActionHandler = (UIAction) -> Void

@MainActor
open class UIAction: UIMenuElement {
    public struct Identifier: RawRepresentable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }
        public init(_ rawValue: String) { self.rawValue = rawValue }
    }

    public let identifier: Identifier
    open var discoverabilityTitle: String?
    open var attributes: Attributes
    open var state: State
    public internal(set) var sender: Any?
    let handler: UIActionHandler

    public init(
        title: String = "", subtitle: String? = nil, image: UIImage? = nil, identifier: Identifier? = nil,
        discoverabilityTitle: String? = nil, attributes: Attributes = [], state: State = .off,
        handler: @escaping UIActionHandler
    ) {
        self.identifier = identifier ?? Identifier("com.apple.action.dynamic." + UUID().uuidString)
        (self.discoverabilityTitle, self.attributes, self.state, self.handler) = (discoverabilityTitle, attributes, state, handler)
        super.init(title: title, image: image)
        self.subtitle = subtitle
    }

    open func performWithSender(_ sender: Any?, target: Any?) {
        self.sender = sender
        handler(self)
        self.sender = nil
    }
}

@MainActor
open class UICommand: UIMenuElement {
    public let action: OpenPeachSelector
    public let propertyList: Any?
    open var discoverabilityTitle: String?
    open var attributes: Attributes = []
    open var state: State = .off

    public init(title: String = "", image: UIImage? = nil, action: OpenPeachSelector, propertyList: Any? = nil) {
        (self.action, self.propertyList) = (action, propertyList)
        super.init(title: title, image: image)
    }
}

@MainActor
open class UIMenu: UIMenuElement {
    /// UIMenu.h; the names were printed from Apple's UIKit.
    public struct Identifier: RawRepresentable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }
        public init(_ rawValue: String) { self.rawValue = rawValue }
        public static let application = Identifier("com.apple.menu.application")
        public static let file = Identifier("com.apple.menu.file")
        public static let edit = Identifier("com.apple.menu.edit")
        public static let view = Identifier("com.apple.menu.view")
        public static let window = Identifier("com.apple.menu.window")
        public static let help = Identifier("com.apple.menu.help")
        public static let root = Identifier("com.apple.menu.root")
        public static let undoRedo = Identifier("com.apple.menu.undo-redo")
        public static let standardEdit = Identifier("com.apple.menu.standard-edit")
        public static let find = Identifier("com.apple.menu.find")
        public static let replace = Identifier("com.apple.menu.replace")
        public static let share = Identifier("com.apple.menu.share")
        public static let format = Identifier("com.apple.menu.format")
        public static let lookup = Identifier("com.apple.menu.lookup")
        public static let learn = Identifier("com.apple.menu.learn")
    }

    public struct Options: OptionSet, Sendable {
        public let rawValue: UInt
        public init(rawValue: UInt) { self.rawValue = rawValue }
        public static let displayInline = Options(rawValue: 1 << 0)
        public static let destructive = Options(rawValue: 1 << 1)
        public static let singleSelection = Options(rawValue: 1 << 5)
        public static let displayAsPalette = Options(rawValue: 1 << 7)
    }

    public let identifier: Identifier
    public let options: Options
    public let children: [UIMenuElement]

    public init(
        title: String = "", subtitle: String? = nil, image: UIImage? = nil, identifier: Identifier? = nil,
        options: Options = [], children: [UIMenuElement] = []
    ) {
        self.identifier = identifier ?? Identifier("com.apple.menu.dynamic." + UUID().uuidString)
        (self.options, self.children) = (options, children)
        super.init(title: title, image: image)
        self.subtitle = subtitle
    }

    open func replacingChildren(_ newChildren: [UIMenuElement]) -> UIMenu {
        UIMenu(title: title, subtitle: subtitle, image: image, identifier: identifier, options: options, children: newChildren)
    }
}

// MARK: - Building

/// Which menu is being built: the menu bar's or one that opens in place.
@MainActor
public final class UIMenuSystem: NSObject {
    public static let main = UIMenuSystem()
    public static let context = UIMenuSystem()
    /// Menus are built each time they open, so there is nothing to renew.
    public func setNeedsRebuild() {}
    public func setNeedsRevalidate() {}
}

@MainActor
public protocol UIMenuBuilder: AnyObject {
    var system: UIMenuSystem { get }
    func menu(for identifier: UIMenu.Identifier) -> UIMenu?
    func replace(menu replacedIdentifier: UIMenu.Identifier, with replacementMenu: UIMenu)
    func remove(menu removedIdentifier: UIMenu.Identifier)
    func replaceChildren(
        ofMenu parentIdentifier: UIMenu.Identifier, from childrenBlock: ([UIMenuElement]) -> [UIMenuElement])
    func insertSibling(_ siblingMenu: UIMenu, beforeMenu siblingIdentifier: UIMenu.Identifier)
    func insertSibling(_ siblingMenu: UIMenu, afterMenu siblingIdentifier: UIMenu.Identifier)
    func insertChild(_ childMenu: UIMenu, atStartOfMenu parentIdentifier: UIMenu.Identifier)
    func insertChild(_ childMenu: UIMenu, atEndOfMenu parentIdentifier: UIMenu.Identifier)
}

/// Edits a menu tree the way `buildMenu(with:)` asks for.
@MainActor
public final class _MenuBuilder: UIMenuBuilder {
    public private(set) var root: UIMenu
    public let system: UIMenuSystem

    public init(root: UIMenu, system: UIMenuSystem = .context) { (self.root, self.system) = (root, system) }

    /// The edit menu a text selection opens with, before responders change it.
    public static func editMenu(for responder: UIResponder) -> _MenuBuilder {
        func command(_ title: String, _ action: OpenPeachSelector) -> UICommand? {
            responder.target(forAction: action, withSender: nil) == nil ? nil : UICommand(title: title, action: action)
        }
        let standard = UIMenu(
            identifier: .standardEdit, options: .displayInline,
            children: [
                command("Cut", "cut:"), command("Copy", "copy:"), command("Paste", "paste:"), command("Select All", "selectAll:"),
            ].compactMap(\.self))
        let builder = _MenuBuilder(root: UIMenu(identifier: .root, children: [standard]))
        var next: UIResponder? = responder
        while let current = next {
            current.buildMenu(with: builder)
            next = current.next
        }
        return builder
    }

    public func menu(for identifier: UIMenu.Identifier) -> UIMenu? {
        func find(_ menu: UIMenu) -> UIMenu? {
            if menu.identifier == identifier { return menu }
            for case let child as UIMenu in menu.children { if let found = find(child) { return found } }
            return nil
        }
        return find(root)
    }

    /// Rebuilds the tree with every menu's children passed through `change`.
    private func rebuild(_ change: (UIMenu, [UIMenuElement]) -> [UIMenuElement]) {
        func visit(_ menu: UIMenu) -> UIMenu {
            menu.replacingChildren(change(menu, menu.children.map { ($0 as? UIMenu).map(visit) ?? $0 }))
        }
        root = visit(root)
    }

    private func around(_ identifier: UIMenu.Identifier, _ with: (UIMenuElement) -> [UIMenuElement]) {
        rebuild { _, children in children.flatMap { ($0 as? UIMenu)?.identifier == identifier ? with($0) : [$0] } }
    }

    public func replace(menu replacedIdentifier: UIMenu.Identifier, with replacementMenu: UIMenu) {
        around(replacedIdentifier) { _ in [replacementMenu] }
    }
    public func remove(menu removedIdentifier: UIMenu.Identifier) { around(removedIdentifier) { _ in [] } }
    public func replaceChildren(
        ofMenu parentIdentifier: UIMenu.Identifier, from childrenBlock: ([UIMenuElement]) -> [UIMenuElement]
    ) {
        rebuild { menu, children in menu.identifier == parentIdentifier ? childrenBlock(children) : children }
    }
    public func insertSibling(_ siblingMenu: UIMenu, beforeMenu siblingIdentifier: UIMenu.Identifier) {
        around(siblingIdentifier) { [siblingMenu, $0] }
    }
    public func insertSibling(_ siblingMenu: UIMenu, afterMenu siblingIdentifier: UIMenu.Identifier) {
        around(siblingIdentifier) { [$0, siblingMenu] }
    }
    public func insertChild(_ childMenu: UIMenu, atStartOfMenu parentIdentifier: UIMenu.Identifier) {
        replaceChildren(ofMenu: parentIdentifier) { [childMenu] + $0 }
    }
    public func insertChild(_ childMenu: UIMenu, atEndOfMenu parentIdentifier: UIMenu.Identifier) {
        replaceChildren(ofMenu: parentIdentifier) { $0 + [childMenu] }
    }
}

public typealias UIContextMenuContentPreviewProvider = () -> UIViewController?
public typealias UIContextMenuActionProvider = ([UIMenuElement]) -> UIMenu?

@MainActor
open class UIContextMenuConfiguration: NSObject {
    public let identifier: any NSCopying
    let previewProvider: UIContextMenuContentPreviewProvider?
    let actionProvider: UIContextMenuActionProvider?

    public init(
        identifier: (any NSCopying)? = nil, previewProvider: UIContextMenuContentPreviewProvider? = nil,
        actionProvider: UIContextMenuActionProvider? = nil
    ) {
        self.identifier = identifier ?? UUID().uuidString as NSString
        (self.previewProvider, self.actionProvider) = (previewProvider, actionProvider)
        super.init()
    }
}

// MARK: - Keys

/// UICommand.h
public struct UIKeyModifierFlags: OptionSet, Hashable, Sendable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let alphaShift = UIKeyModifierFlags(rawValue: 1 << 16)
    public static let shift = UIKeyModifierFlags(rawValue: 1 << 17)
    public static let control = UIKeyModifierFlags(rawValue: 1 << 18)
    public static let alternate = UIKeyModifierFlags(rawValue: 1 << 19)
    public static let command = UIKeyModifierFlags(rawValue: 1 << 20)
    public static let numericPad = UIKeyModifierFlags(rawValue: 1 << 21)
}

/// The input strings were printed from Apple's UIKit (Mac Catalyst, macOS 27).
@MainActor
open class UIKeyCommand: UICommand {
    public nonisolated static let inputUpArrow = "UIKeyInputUpArrow"
    public nonisolated static let inputDownArrow = "UIKeyInputDownArrow"
    public nonisolated static let inputLeftArrow = "UIKeyInputLeftArrow"
    public nonisolated static let inputRightArrow = "UIKeyInputRightArrow"
    public nonisolated static let inputEscape = "UIKeyInputEscape"
    public nonisolated static let inputPageUp = "UIKeyInputPageUp"
    public nonisolated static let inputPageDown = "UIKeyInputPageDown"
    public nonisolated static let inputHome = "UIKeyInputHome"
    public nonisolated static let inputEnd = "UIKeyInputEnd"
    public nonisolated static let inputDelete = "\u{08}"
    public nonisolated static let f1 = "UIKeyInputF1"
    public nonisolated static let f2 = "UIKeyInputF2"
    public nonisolated static let f3 = "UIKeyInputF3"
    public nonisolated static let f4 = "UIKeyInputF4"
    public nonisolated static let f5 = "UIKeyInputF5"
    public nonisolated static let f6 = "UIKeyInputF6"
    public nonisolated static let f7 = "UIKeyInputF7"
    public nonisolated static let f8 = "UIKeyInputF8"
    public nonisolated static let f9 = "UIKeyInputF9"
    public nonisolated static let f10 = "UIKeyInputF10"
    public nonisolated static let f11 = "UIKeyInputF11"
    public nonisolated static let f12 = "UIKeyInputF12"

    public let input: String?
    public let modifierFlags: UIKeyModifierFlags
    /// Without it, keys that move the cursor or edit go to the text input first.
    open var wantsPriorityOverSystemBehavior = false
    open var allowsAutomaticLocalization = true
    open var allowsAutomaticMirroring = true

    public init(
        title: String = "", image: UIImage? = nil, action: OpenPeachSelector, input: String,
        modifierFlags: UIKeyModifierFlags = [], propertyList: Any? = nil
    ) {
        (self.input, self.modifierFlags) = (input, modifierFlags)
        super.init(title: title, image: image, action: action, propertyList: propertyList)
    }

    public convenience init(input: String, modifierFlags: UIKeyModifierFlags, action: OpenPeachSelector) {
        self.init(action: action, input: input, modifierFlags: modifierFlags)
    }
}
