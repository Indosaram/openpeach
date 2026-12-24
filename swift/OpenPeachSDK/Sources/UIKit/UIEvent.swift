import CoreGraphics
import Foundation
internal import OpenPeachCommit
import QuartzCore

/// Clean-room `UIEvent` carrying touch event metadata and the `op_dispatch_touch` C-ABI entry point.
@MainActor
open class UIEvent {
    public enum EventType: Int, Equatable, Hashable, Sendable {
        case touches = 0
        case motion = 1
        case remoteControl = 2
        case presses = 3
        case scroll = 10
        case hover = 11
        case transform = 14
    }

    public let type: EventType
    public let timestamp: TimeInterval
    public let allTouches: Set<UITouch>?

    public init(
        type: EventType = .touches,
        timestamp: TimeInterval = 0,
        allTouches: Set<UITouch>? = nil
    ) {
        self.type = type
        self.timestamp = timestamp
        self.allTouches = allTouches
    }

    /// Returns the subset of touches in this event belonging to `window`.
    open func touches(for window: UIWindow) -> Set<UITouch>? {
        guard let allTouches else { return nil }
        let matching = allTouches.filter { $0.window === window }
        return matching.isEmpty ? nil : matching
    }

    /// Returns the subset of touches in this event whose hit-tested `view` is `view`.
    open func touches(for view: UIView) -> Set<UITouch>? {
        guard let allTouches else { return nil }
        let matching = allTouches.filter { $0.view === view }
        return matching.isEmpty ? nil : matching
    }

    /// Returns the subset of touches in this event delivered to `gesture`.
    open func touches(for gesture: UIGestureRecognizer) -> Set<UITouch>? {
        guard let allTouches else { return nil }
        let matching = allTouches.filter { touch in
            touch.gestureRecognizers?.contains(where: { $0 === gesture }) == true
        }
        return matching.isEmpty ? nil : matching
    }

    // MARK: - Input Dispatch State

    private struct LastTapRecord {
        var location: CGPoint
        var timestamp: TimeInterval
        var count: Int
    }

    private static var _activeTouches: [UInt32: UITouch] = [:]
    private static var _lastTap: LastTapRecord?

    /// Resets active touch tracking and tap history for deterministic unit tests.
    public static func _resetInputStateForTesting() {
        _activeTouches.removeAll()
        _lastTap = nil
        _UIViewTouchSideTable.reset()
    }

    /// Routes a host touch event (in window points) through presentation-frame hit-testing,
    /// gesture recognizers, and the responder chain. Returns `true` when a view handled it.
    @discardableResult
    public static func _dispatchTouch(
        phaseRawValue: UInt32,
        x: Double,
        y: Double,
        timestamp: Double,
        touchId: UInt32
    ) -> Bool {
        guard let phase = UITouch.Phase(openPeachRawValue: phaseRawValue) else {
            return false
        }
        let point = CGPoint(x: CGFloat(x), y: CGFloat(y))

        switch phase {
        case .began:
            guard let window = _targetWindow() else {
                return false
            }
            let tapCount = _nextTapCount(at: point, timestamp: timestamp)
            let probeEvent = UIEvent(type: .touches, timestamp: timestamp, allTouches: nil)
            let hitView = window.hitTest(point, with: probeEvent)

            let arrestedScrollViews = hitView.map { _arrestDeceleratingScrollViews(from: $0) } ?? []
            let didArrestScroll = !arrestedScrollViews.isEmpty

            var recognizers = hitView.map { _collectGestureRecognizers(from: $0) } ?? []
            if didArrestScroll {
                recognizers = recognizers.filter { gr in
                    // Keep the arrested scroll view's own pan recognizer so a catch-and-drag
                    // continues smoothly, while suppressing tap/control recognizers inside
                    // the arrested scroll view so the arresting touch never activates a row.
                    if arrestedScrollViews.contains(where: { $0.panGestureRecognizer === gr }) {
                        return true
                    }
                    guard let grView = gr.view else { return false }
                    return !arrestedScrollViews.contains(where: { _isDescendant(grView, of: $0) })
                }
            }
            for gr in recognizers {
                if gr._isTerminalState && !gr._hasActiveTouches {
                    gr.reset()
                }
            }

            let touch = UITouch(
                touchId: touchId,
                phase: .began,
                locationInWindow: point,
                previousLocationInWindow: point,
                timestamp: timestamp,
                tapCount: tapCount,
                view: hitView,
                window: window
            )
            touch.gestureRecognizers = recognizers
            _activeTouches[touchId] = touch

            let event = UIEvent(
                type: .touches,
                timestamp: timestamp,
                allTouches: Set(_activeTouches.values)
            )
            let touchSet: Set<UITouch> = [touch]

            var cancelledViewTouches = didArrestScroll
            for gr in recognizers where gr.isEnabled {
                gr._deliverTouchesBegan(touchSet, with: event)
                if gr.cancelsTouchesInView && (gr.state == .began || gr.state == .ended) {
                    cancelledViewTouches = true
                }
            }

            if cancelledViewTouches {
                touch._cancelledInView = true
            } else if let hitView {
                hitView.touchesBegan(touchSet, with: event)
            }

            return hitView != nil

        case .moved, .stationary:
            guard let touch = _activeTouches[touchId] else {
                return false
            }
            touch._previousLocationInWindow = touch._locationInWindow
            touch._locationInWindow = point
            touch.phase = phase
            touch.timestamp = timestamp

            let event = UIEvent(
                type: .touches,
                timestamp: timestamp,
                allTouches: Set(_activeTouches.values)
            )
            let touchSet: Set<UITouch> = [touch]

            var shouldCancelInView = false
            if phase == .moved, let recognizers = touch.gestureRecognizers {
                for gr in recognizers where gr.isEnabled && !gr._isTerminalState {
                    gr._deliverTouchesMoved(touchSet, with: event)
                    if gr.cancelsTouchesInView && (gr.state == .began || gr.state == .changed || gr.state == .ended) {
                        shouldCancelInView = true
                    }
                }
            }

            if shouldCancelInView && !touch._cancelledInView {
                touch._cancelledInView = true
                touch.view?.touchesCancelled(touchSet, with: event)
            } else if !touch._cancelledInView && phase == .moved {
                touch.view?.touchesMoved(touchSet, with: event)
            }

            return touch.view != nil

        case .ended, .cancelled:
            guard let touch = _activeTouches[touchId] else {
                return false
            }
            touch._previousLocationInWindow = touch._locationInWindow
            touch._locationInWindow = point
            touch.phase = phase
            touch.timestamp = timestamp

            let event = UIEvent(
                type: .touches,
                timestamp: timestamp,
                allTouches: Set(_activeTouches.values)
            )
            let touchSet: Set<UITouch> = [touch]

            var shouldCancelInView = false
            if let recognizers = touch.gestureRecognizers {
                for gr in recognizers where gr.isEnabled && !gr._isTerminalState {
                    if phase == .ended {
                        gr._deliverTouchesEnded(touchSet, with: event)
                    } else {
                        gr._deliverTouchesCancelled(touchSet, with: event)
                    }
                    if gr.cancelsTouchesInView && (gr.state == .ended || gr.state == .began || gr.state == .changed) {
                        shouldCancelInView = true
                    }
                }
            }

            if shouldCancelInView && !touch._cancelledInView {
                touch._cancelledInView = true
                touch.view?.touchesCancelled(touchSet, with: event)
            } else if !touch._cancelledInView {
                if phase == .ended {
                    touch.view?.touchesEnded(touchSet, with: event)
                } else {
                    touch.view?.touchesCancelled(touchSet, with: event)
                }
            }

            _activeTouches.removeValue(forKey: touchId)
            return touch.view != nil
        }
    }

    private static func _targetWindow() -> UIWindow? {
        let app = UIApplication.shared
        if let key = app.keyWindow, !key.isHidden {
            return key
        }
        let visible = app.windows.filter { !$0.isHidden }
        if visible.isEmpty {
            return app.keyWindow
        }
        // Highest windowLevel wins; ties break toward most recently registered window.
        var best = visible[0]
        for candidate in visible.dropFirst() {
            if candidate.windowLevel >= best.windowLevel {
                best = candidate
            }
        }
        return best
    }

    private static func _arrestDeceleratingScrollViews(from view: UIView) -> [UIScrollView] {
        var arrested: [UIScrollView] = []
        var cursor: UIView? = view
        while let current = cursor {
            if let scrollView = current as? UIScrollView, scrollView._arrestDecelerationForTouch() {
                arrested.append(scrollView)
            }
            cursor = current.superview
        }
        return arrested
    }

    private static func _isDescendant(_ view: UIView, of ancestor: UIView) -> Bool {
        var cursor: UIView? = view
        while let current = cursor {
            if current === ancestor {
                return true
            }
            cursor = current.superview
        }
        return false
    }

    private static func _collectGestureRecognizers(from view: UIView) -> [UIGestureRecognizer] {
        var result: [UIGestureRecognizer] = []
        var cursor: UIView? = view
        while let current = cursor {
            if let recognizers = current.gestureRecognizers {
                for gr in recognizers where gr.isEnabled {
                    result.append(gr)
                }
            }
            cursor = current.superview
        }
        return result
    }

    private static func _nextTapCount(at point: CGPoint, timestamp: TimeInterval) -> Int {
        let maxInterval: TimeInterval = 0.35
        let maxDistance: CGFloat = 22
        if let last = _lastTap {
            let dt = timestamp - last.timestamp
            let dist = hypot(point.x - last.location.x, point.y - last.location.y)
            if dt >= 0 && dt <= maxInterval && dist <= maxDistance {
                let next = last.count + 1
                _lastTap = LastTapRecord(location: point, timestamp: timestamp, count: next)
                return next
            }
        }
        _lastTap = LastTapRecord(location: point, timestamp: timestamp, count: 1)
        return 1
    }
}

// MARK: - Wasm C-ABI Export (op_commit.h)

@_cdecl("op_dispatch_touch")
public func op_dispatch_touch(
    _ phase: UInt32,
    _ x: Double,
    _ y: Double,
    _ timestamp: Double,
    _ touchId: UInt32
) -> UInt32 {
    MainActor.assumeIsolated {
        UIEvent._dispatchTouch(
            phaseRawValue: phase,
            x: x,
            y: y,
            timestamp: timestamp,
            touchId: touchId
        ) ? 1 : 0
    }
}

// MARK: - Presentation-Frame Hit Testing via op_presentation_value

private struct PresentationGeometry {
    let bounds: CGRect
    let position: CGPoint
    let anchorPoint: CGPoint
    let opacity: Double
    let isHidden: Bool
    let transform: CATransform3D
    let usedHostPresentation: Bool
}

@MainActor
private enum PresentationReader {
    static func readGeometry(for layer: CALayer) -> PresentationGeometry {
        let layerId = layer.openPeachLayerId
        var usedHost = false

        let bounds: CGRect
        if let rect = readRect(layerId: layerId, fieldId: UInt32(OP_FIELD_BOUNDS)) {
            bounds = rect
            usedHost = true
        } else {
            bounds = layer.bounds
        }

        let position: CGPoint
        if let vec = readVec2(layerId: layerId, fieldId: UInt32(OP_FIELD_POSITION)) {
            position = vec
            usedHost = true
        } else {
            position = layer.position
        }

        let anchorPoint: CGPoint
        if let vec = readVec2(layerId: layerId, fieldId: UInt32(OP_FIELD_ANCHOR_POINT)) {
            anchorPoint = vec
            usedHost = true
        } else {
            anchorPoint = layer.anchorPoint
        }

        let opacity: Double
        if let value = readF64(layerId: layerId, fieldId: UInt32(OP_FIELD_OPACITY)) {
            opacity = value
            usedHost = true
        } else {
            opacity = Double(layer.opacity)
        }

        let isHidden: Bool
        if let value = readU32(layerId: layerId, fieldId: UInt32(OP_FIELD_HIDDEN)) {
            isHidden = value != 0
            usedHost = true
        } else {
            isHidden = layer.isHidden
        }

        let transform: CATransform3D
        if let value = readTransform3D(layerId: layerId, fieldId: UInt32(OP_FIELD_TRANSFORM)) {
            transform = value
            usedHost = true
        } else {
            transform = layer.transform
        }

        return PresentationGeometry(
            bounds: bounds,
            position: position,
            anchorPoint: anchorPoint,
            opacity: opacity,
            isHidden: isHidden,
            transform: transform,
            usedHostPresentation: usedHost
        )
    }

    private static func readU32(layerId: UInt32, fieldId: UInt32) -> UInt32? {
        var buffer = [UInt8](repeating: 0, count: Int(OP_VT_U32_SIZE))
        let written = buffer.withUnsafeMutableBufferPointer { ptr -> Int32 in
            op_presentation_value(layerId, fieldId, ptr.baseAddress, UInt32(ptr.count))
        }
        guard written == Int32(OP_VT_U32_SIZE) else { return nil }
        return UInt32(buffer[0])
            | (UInt32(buffer[1]) << 8)
            | (UInt32(buffer[2]) << 16)
            | (UInt32(buffer[3]) << 24)
    }

    private static func readF64(layerId: UInt32, fieldId: UInt32) -> Double? {
        var buffer = [UInt8](repeating: 0, count: Int(OP_VT_F64_SIZE))
        let written = buffer.withUnsafeMutableBufferPointer { ptr -> Int32 in
            op_presentation_value(layerId, fieldId, ptr.baseAddress, UInt32(ptr.count))
        }
        guard written == Int32(OP_VT_F64_SIZE) else { return nil }
        return decodeF64(buffer, offset: 0)
    }

    private static func readVec2(layerId: UInt32, fieldId: UInt32) -> CGPoint? {
        var buffer = [UInt8](repeating: 0, count: Int(OP_VT_VEC2_SIZE))
        let written = buffer.withUnsafeMutableBufferPointer { ptr -> Int32 in
            op_presentation_value(layerId, fieldId, ptr.baseAddress, UInt32(ptr.count))
        }
        guard written == Int32(OP_VT_VEC2_SIZE) else { return nil }
        return CGPoint(
            x: CGFloat(decodeF64(buffer, offset: 0)),
            y: CGFloat(decodeF64(buffer, offset: 8))
        )
    }

    private static func readRect(layerId: UInt32, fieldId: UInt32) -> CGRect? {
        var buffer = [UInt8](repeating: 0, count: Int(OP_VT_RECT_SIZE))
        let written = buffer.withUnsafeMutableBufferPointer { ptr -> Int32 in
            op_presentation_value(layerId, fieldId, ptr.baseAddress, UInt32(ptr.count))
        }
        guard written == Int32(OP_VT_RECT_SIZE) else { return nil }
        return CGRect(
            x: CGFloat(decodeF64(buffer, offset: 0)),
            y: CGFloat(decodeF64(buffer, offset: 8)),
            width: CGFloat(decodeF64(buffer, offset: 16)),
            height: CGFloat(decodeF64(buffer, offset: 24))
        )
    }

    private static func readTransform3D(layerId: UInt32, fieldId: UInt32) -> CATransform3D? {
        var buffer = [UInt8](repeating: 0, count: Int(OP_VT_TRANSFORM3D_SIZE))
        let written = buffer.withUnsafeMutableBufferPointer { ptr -> Int32 in
            op_presentation_value(layerId, fieldId, ptr.baseAddress, UInt32(ptr.count))
        }
        guard written == Int32(OP_VT_TRANSFORM3D_SIZE) else { return nil }
        return CATransform3D(
            m11: CGFloat(decodeF64(buffer, offset: 0)),
            m12: CGFloat(decodeF64(buffer, offset: 8)),
            m13: CGFloat(decodeF64(buffer, offset: 16)),
            m14: CGFloat(decodeF64(buffer, offset: 24)),
            m21: CGFloat(decodeF64(buffer, offset: 32)),
            m22: CGFloat(decodeF64(buffer, offset: 40)),
            m23: CGFloat(decodeF64(buffer, offset: 48)),
            m24: CGFloat(decodeF64(buffer, offset: 56)),
            m31: CGFloat(decodeF64(buffer, offset: 64)),
            m32: CGFloat(decodeF64(buffer, offset: 72)),
            m33: CGFloat(decodeF64(buffer, offset: 80)),
            m34: CGFloat(decodeF64(buffer, offset: 88)),
            m41: CGFloat(decodeF64(buffer, offset: 96)),
            m42: CGFloat(decodeF64(buffer, offset: 104)),
            m43: CGFloat(decodeF64(buffer, offset: 112)),
            m44: CGFloat(decodeF64(buffer, offset: 120))
        )
    }

    private static func decodeF64(_ bytes: [UInt8], offset: Int) -> Double {
        let lo = UInt64(bytes[offset])
            | (UInt64(bytes[offset + 1]) << 8)
            | (UInt64(bytes[offset + 2]) << 16)
            | (UInt64(bytes[offset + 3]) << 24)
        let hi = UInt64(bytes[offset + 4])
            | (UInt64(bytes[offset + 5]) << 8)
            | (UInt64(bytes[offset + 6]) << 16)
            | (UInt64(bytes[offset + 7]) << 24)
        return Double(bitPattern: lo | (hi << 32))
    }

    /// Converts a point in the parent layer's bounds coordinates into `child`'s local bounds
    /// coordinates using `child`'s presentation geometry (position, anchorPoint, bounds, transform).
    static func convertParentPoint(_ point: CGPoint, into childGeom: PresentationGeometry) -> CGPoint? {
        let dx = point.x - childGeom.position.x - childGeom.transform.m41
        let dy = point.y - childGeom.position.y - childGeom.transform.m42

        let a = childGeom.transform.m11
        let b = childGeom.transform.m12
        let c = childGeom.transform.m21
        let d = childGeom.transform.m22
        let det = a * d - b * c
        guard abs(det) > 1e-9 else { return nil }

        let invX = (d * dx - c * dy) / det
        let invY = (-b * dx + a * dy) / det

        return CGPoint(
            x: invX + childGeom.bounds.origin.x + childGeom.anchorPoint.x * childGeom.bounds.size.width,
            y: invY + childGeom.bounds.origin.y + childGeom.anchorPoint.y * childGeom.bounds.size.height
        )
    }
}

// MARK: - UIView Presentation Hit-Testing Extension

@MainActor
public extension UIView {
    /// Hit-tests `point` (in `self`'s bounds coordinate space) using presentation frames queried
    /// from the engine via `op_presentation_value` when available, falling back to model geometry.
    func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let geom = PresentationReader.readGeometry(for: layer)
        guard isUserInteractionEnabled, !geom.isHidden, geom.opacity > 0.01 else {
            return nil
        }

        let inside: Bool
        if geom.usedHostPresentation {
            inside = geom.bounds.contains(point)
        } else {
            inside = self.point(inside: point, with: event as Any?)
        }
        guard inside else { return nil }

        for child in subviews.reversed() {
            let childGeom = PresentationReader.readGeometry(for: child.layer)
            guard let childPoint = PresentationReader.convertParentPoint(point, into: childGeom) else {
                continue
            }
            if let hit = child.hitTest(childPoint, with: event) {
                return hit
            }
        }
        return self
    }
}

// MARK: - UIResponder Touch Forwarding & Per-View Side Table

@MainActor
internal enum _UIViewTouchSideTable {
    struct Handlers {
        var onBegan: ((Set<UITouch>, UIEvent?) -> Void)?
        var onMoved: ((Set<UITouch>, UIEvent?) -> Void)?
        var onEnded: ((Set<UITouch>, UIEvent?) -> Void)?
        var onCancelled: ((Set<UITouch>, UIEvent?) -> Void)?
    }

    private struct Entry {
        weak var responder: UIResponder?
        var handlers: Handlers
    }

    private static var entries: [ObjectIdentifier: Entry] = [:]

    static func handlers(for responder: UIResponder) -> Handlers? {
        let key = ObjectIdentifier(responder)
        guard let entry = entries[key] else { return nil }
        if entry.responder == nil {
            entries.removeValue(forKey: key)
            return nil
        }
        return entry.handlers
    }

    static func setHandlers(_ handlers: Handlers, for responder: UIResponder) {
        entries[ObjectIdentifier(responder)] = Entry(responder: responder, handlers: handlers)
    }

    static func reset() {
        entries.removeAll()
    }
}

@MainActor
public extension UIResponder {
    func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        if let handler = _UIViewTouchSideTable.handlers(for: self)?.onBegan {
            handler(touches, event)
        } else {
            next?.touchesBegan(touches, with: event)
        }
    }

    func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        if let handler = _UIViewTouchSideTable.handlers(for: self)?.onMoved {
            handler(touches, event)
        } else {
            next?.touchesMoved(touches, with: event)
        }
    }

    func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        if let handler = _UIViewTouchSideTable.handlers(for: self)?.onEnded {
            handler(touches, event)
        } else {
            next?.touchesEnded(touches, with: event)
        }
    }

    func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        if let handler = _UIViewTouchSideTable.handlers(for: self)?.onCancelled {
            handler(touches, event)
        } else {
            next?.touchesCancelled(touches, with: event)
        }
    }

    /// Registers closure-based touch callbacks on a responder without requiring subclass overrides
    /// on `UIResponder` (which lives in `UIKit.swift`).
    func setTouchHandlers(
        began: ((Set<UITouch>, UIEvent?) -> Void)? = nil,
        moved: ((Set<UITouch>, UIEvent?) -> Void)? = nil,
        ended: ((Set<UITouch>, UIEvent?) -> Void)? = nil,
        cancelled: ((Set<UITouch>, UIEvent?) -> Void)? = nil
    ) {
        _UIViewTouchSideTable.setHandlers(
            _UIViewTouchSideTable.Handlers(
                onBegan: began,
                onMoved: moved,
                onEnded: ended,
                onCancelled: cancelled
            ),
            for: self
        )
    }
}
