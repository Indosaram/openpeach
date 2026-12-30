import CoreGraphics
import Foundation
import UIKit

// The elements an assistive technology, or a test, finds in a SwiftUI view. The rules follow what
// Apple's SwiftUI reports for the same views (Mac Catalyst 27, UIKit's accessibility properties of the
// hosting view, read with automation switched on).

/// How a view stands in for the views inside it.
@MainActor
internal final class _AccessibilityGroupView: UIView {
    var children: AccessibilityChildBehavior?
    var removedTraits: UIAccessibilityTraits = .none

    override var _takesTouchesItself: Bool { _isTouchable }
}

/// Draws its first subview behind the others, so the elements are listed from the last one back.
internal final class _LayeredView: _LayoutView {}

@MainActor
internal struct _AccessibilityNode {
    var label: String?
    var value: String?
    var hint: String?
    var identifier: String?
    var traits: UIAccessibilityTraits = .none
    /// In window coordinates.
    var frame: CGRect
    var isModal = false
    /// Set for a container, which is no element itself.
    var children: [_AccessibilityNode]?
}

extension UIAccessibilityTraits {
    /// The bits Apple's UIKit reports. It names no constants for them.
    internal static let _toggle = UIAccessibilityTraits(rawValue: 1 << 53)
    internal static let _textField = UIAccessibilityTraits(rawValue: 1 << 18)
    internal static let _secureField = UIAccessibilityTraits(rawValue: 1 << 24)
    internal static let _popUp = UIAccessibilityTraits(rawValue: 1 << 40)
    internal static let _tabItem = UIAccessibilityTraits(rawValue: 1 << 28)
}

@MainActor
internal enum _AccessibilityTree {
    static func nodes(in view: UIView) -> [_AccessibilityNode] {
        guard !view.isHidden, view.alpha > 0.01, !view.accessibilityElementsHidden else { return [] }
        var nodes = ownNodes(of: view)
        let label = view.accessibilityLabel, value = view.accessibilityValue, hint = view.accessibilityHint
        let traits = view.accessibilityTraits
        if nodes.isEmpty, label != nil || value != nil || traits != .none {
            nodes = [_AccessibilityNode(frame: frame(of: view))]
        }
        for index in nodes.indices {
            if let label { nodes[index].label = label }
            if let value { nodes[index].value = value }
            if let hint { nodes[index].hint = hint }
            if let identifier = view.accessibilityIdentifier { nodes[index].identifier = identifier }
            if view.accessibilityViewIsModal { nodes[index].isModal = true }
            nodes[index].traits.formUnion(traits)
            if let group = view as? _AccessibilityGroupView { nodes[index].traits.subtract(group.removedTraits) }
            // A toggle says that it is on with its value, not with the selected trait.
            if nodes[index].traits.contains(._toggle), nodes[index].value == nil {
                nodes[index].value = nodes[index].traits.contains(.selected) ? "1" : "0"
                nodes[index].traits.remove(.selected)
            }
        }
        return nodes
    }

    private static func frame(of view: UIView) -> CGRect { view.convert(view.bounds, to: view.window) }

    private static func ownNodes(of view: UIView) -> [_AccessibilityNode] {
        if let describe = _AccessibilityActions.of(view)?.describe {
            var node = describe(_AccessibilityNode(frame: frame(of: view)))
            if node.frame.isEmpty { node.frame = frame(of: view) }
            return [node]
        }
        var node = _AccessibilityNode(frame: frame(of: view))
        if let group = view as? _AccessibilityGroupView, let behavior = group.children {
            switch behavior {
            case .ignore: return [node]
            case .combine: return [combined(inside(view), into: node)]
            case .contain:
                node.children = inside(view)
                return [node]
            }
        }
        switch view {
        case let text as UILabel:
            guard let string = text.attributedText?.string ?? text.text, !string.isEmpty else { return [] }
            node.label = string
            node.traits = .staticText
            return [node]
        case let field as _TextEntryView:
            let text = field.text?.wrappedValue ?? ""
            node.value = field.editor.isSecureTextEntry ? String(repeating: "\u{2022}", count: text.count) : text
            node.traits = field.editor.isSecureTextEntry ? [._textField, ._secureField] : ._textField
            return [node]
        case let slider as _OpenPeachSliderView:
            node.value = percent(slider.fraction)
            node.traits = .adjustable
            return [node]
        case let image as UIImageView where image.layer.semantics?.role == OPCommitRole.image:
            node.label = image.layer.semantics?.systemImage.map(symbolLabel) ?? image.layer.semantics?.imageName
            node.traits = .image
            return [node]
        case is UIButton:
            node = combined(inside(view), into: node)
            node.traits = view.isUserInteractionEnabled ? .button : [.button, .notEnabled]
            return [node]
        case is UINavigationBar:
            return inside(view).map { child in
                var child = child
                if child.traits == .staticText { child.traits.formUnion(.header) }
                return child
            }
        case let table as UITableView:
            let titles = (0..<table.numberOfSections).compactMap { table.dataSource?.tableView(table, titleForHeaderInSection: $0) }
            return inside(view).map { child in
                var child = child
                if child.traits == .staticText, titles.contains(where: { $0.caseInsensitiveCompare(child.label ?? "") == .orderedSame }) {
                    child.traits.formUnion(.header)
                }
                return child
            }
        case is UITableViewCell:
            var nodes = inside(view)
            // A row with one thing in it is that thing, at the row's size.
            if nodes.count == 1, nodes[0].children == nil { nodes[0].frame = node.frame }
            return nodes
        default: break
        }
        switch view.layer.semantics?.role {
        case OPCommitRole.button?, OPCommitRole.navigationLink?:
            node = combined(inside(view), into: node)
            node.traits.remove(.staticText)
            node.traits.formUnion(.button)
            if _AccessibilityActions.of(view)?.opensMenu == true { node.traits.formUnion(._popUp) }
            if view.layer.semantics?.disabled == true { node.traits.formUnion(.notEnabled) }
            return [node]
        case OPCommitRole.toggle?:
            node = combined(inside(view), into: node)
            node.traits = [.button, ._toggle]
            node.value = view.layer.semantics?.boolValue == true ? "1" : "0"
            if view.layer.semantics?.disabled == true { node.traits.formUnion(.notEnabled) }
            return [node]
        default: return inside(view)
        }
    }

    private static func inside(_ view: UIView) -> [_AccessibilityNode] {
        let isLayered = view is _LayeredView || view.layer.semantics?.role == OPCommitRole.zStack
        let nodes = (isLayered ? view.subviews.reversed() : view.subviews).flatMap(nodes(in:))
        // Nothing beside a modal view can be reached.
        return nodes.contains(where: \.isModal) ? nodes.filter(\.isModal) : nodes
    }

    /// One element that says what all of them say. Images count only where there is no text.
    static func combined(_ nodes: [_AccessibilityNode], into element: _AccessibilityNode) -> _AccessibilityNode {
        var element = element
        let single = nodes.filter { $0.children == nil }
        let spoken = single.filter { !$0.traits.contains(.image) }
        func joined(_ parts: [String?]) -> String? {
            let parts = parts.compactMap { $0 }.filter { !$0.isEmpty }
            return parts.isEmpty ? nil : parts.joined(separator: ", ")
        }
        element.label = joined((spoken.isEmpty ? single : spoken).map(\.label))
        element.value = joined(spoken.map(\.value))
        element.traits = spoken.reduce(UIAccessibilityTraits.none) { $0.union($1.traits) }
        let isAllText = single.count == nodes.count && spoken.allSatisfy { $0.traits.contains(.staticText) }
        if !isAllText { element.traits.remove(.staticText) }
        return element
    }

    static func percent(_ fraction: Double) -> String { "\(Int((fraction * 100).rounded()))%" }

    static func symbolLabel(_ name: String) -> String { symbolLabels[name] ?? name }

    /// `UIImage(systemName:)?.accessibilityLabel` of Apple's UIKit in English, for the symbols
    /// UIKit draws here, with the capital that SwiftUI gives the first letter.
    private static let symbolLabels: [String: String] = [
        "magnifyingglass": "Search",
        "mic.fill": "Microphone",
        "xmark": "Close",
        "xmark.circle.fill": "Close",
        "chevron.left": "Back",
        "chevron.right": "Forward",
        "chevron.up": "Go up",
        "chevron.down": "Go down",
        "chevron.up.chevron.down": "Up and down Chevrons",
        "chevron.right.circle.fill": "Go right",
        "line.3.horizontal": "Drag",
        "ellipsis": "More",
        "ellipsis.circle": "More",
        "plus": "Add",
        "minus": "Remove",
        "checkmark": "Selected",
        "checkmark.circle.fill": "Selected",
        "safari.fill": "Safari",
        "square.grid.2x2.fill": "Grid 2x2",
        "bell.fill": "Notifications",
        "gearshape.fill": "Gear shape, filled",
        "sparkles": "Sparkle",
        "map.fill": "Show map",
        "cloud.sun.fill": "Partly cloudy",
        "bookmark.fill": "Bookmark",
        "rectangle.topthird.inset.filled": "Rectangle with a filled top-third inset",
        "slider.horizontal.3": "Edit",
        "number.circle.fill": "Number sign in a filled circle",
        "wifi": "Wi-Fi",
        "personalhotspot": "Personal hotspot",
        "dot.radiowaves.left.and.right": "Radio",
        "flame.fill": "Flame",
        "star.fill": "Favorite",
        "star": "Favorite",
        "heart.fill": "Love",
        "heart": "Love",
        "house.fill": "Home",
        "person.fill": "Person silhouette, filled",
        "person.circle.fill": "Contact Photo",
        "gear": "Settings",
        "trash": "Trash",
        "square.and.arrow.up": "Share",
        "folder.fill": "Move",
        "doc.text.fill": "Plain text document",
        "paperplane.fill": "Send",
        "envelope.fill": "Get mail",
        "phone.fill": "Call",
        "camera.fill": "Camera",
        "photo": "Photo",
        "lock.fill": "Lock",
        "info.circle": "Info",
        "exclamationmark.triangle.fill": "Warning",
        "bell": "Notifications",
        "bookmark": "Bookmark",
        "calendar": "Calendar",
        "clock": "Clock",
        "location.fill": "Location services",
        "globe": "Globe",
        "bolt.fill": "Flash",
        "sun.max.fill": "Brightness higher",
        "moon.fill": "Do not disturb",
        "speaker.wave.2.fill": "Volume high",
        "play.fill": "Play",
        "pause.fill": "Pause",
    ]
}

extension _OpenPeachRenderContext {
    /// Makes the view one element, whatever is inside it.
    @MainActor
    internal func describe(_ view: UIView, as describe: @escaping @MainActor (_AccessibilityNode) -> _AccessibilityNode) {
        _AccessibilityActions.makeIfNeeded(for: view).describe = describe
    }
}

extension _AccessibilityNode {
    internal func element(in container: UIView) -> UIAccessibilityElement {
        let element = UIAccessibilityElement(accessibilityContainer: container)
        element.accessibilityLabel = label
        element.accessibilityValue = value
        element.accessibilityHint = hint
        element.accessibilityIdentifier = identifier
        element.accessibilityTraits = traits
        element.accessibilityViewIsModal = isModal
        element.accessibilityFrame = container.window.map { UIAccessibility.convertToScreenCoordinates(frame, in: $0) } ?? frame
        if let children {
            element.isAccessibilityElement = false
            element.accessibilityElements = children.map { $0.element(in: container) }
        }
        return element
    }
}
