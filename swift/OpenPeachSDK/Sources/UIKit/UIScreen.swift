import CoreGraphics
import Foundation
internal import OpenPeachCommit

/// Physical and logical display metrics sourced from the host `op_screen_metrics` import,
/// falling back to the iPhone 17 Pro (402x874 @3x) device preset when no host import table is installed.
@MainActor
public final class UIScreen: UITraitEnvironment {
    public static let main = UIScreen()

    public private(set) var bounds: CGRect = CGRect(x: 0, y: 0, width: 402, height: 874)
    public private(set) var scale: CGFloat = 3
    public private(set) var nativeScale: CGFloat = 3
    public private(set) var displayCornerRadius: CGFloat = 62
    public private(set) var safeAreaInsets: UIEdgeInsets = UIEdgeInsets(top: 62, left: 0, bottom: 34, right: 0)
    public private(set) var statusBarHeight: CGFloat = 54
    public private(set) var maximumFramesPerSecond: Int = 60
    public private(set) var orientation: UIInterfaceOrientation = .portrait
    public private(set) var traitCollection: UITraitCollection = UITraitCollection(
        style: .light,
        idiom: .phone,
        level: .base,
        scale: 3,
        horizontal: .compact,
        vertical: .regular
    )

    public var nativeBounds: CGRect {
        CGRect(x: 0, y: 0, width: bounds.width * nativeScale, height: bounds.height * nativeScale)
    }

    private init() {
        reloadMetrics(notifyApplication: false)
    }

    /// Re-reads screen metrics from `op_screen_metrics`, falling back to iPhone 17 Pro defaults
    /// if the host import is unavailable.
    public func reloadMetrics(notifyApplication: Bool = true) {
        let previousTraits = traitCollection

        var raw = op_screen_metrics_t()
        let status = op_screen_metrics(&raw)
        if status == Int32(OP_STATUS_OK), raw.width > 0, raw.height > 0 {
            bounds = CGRect(x: 0, y: 0, width: CGFloat(raw.width), height: CGFloat(raw.height))
            scale = raw.scale > 0 ? CGFloat(raw.scale) : 1
            nativeScale = raw.native_scale > 0 ? CGFloat(raw.native_scale) : scale
            displayCornerRadius = CGFloat(raw.display_corner_radius)
            safeAreaInsets = UIEdgeInsets(
                top: CGFloat(raw.safe_area_top),
                left: CGFloat(raw.safe_area_left),
                bottom: CGFloat(raw.safe_area_bottom),
                right: CGFloat(raw.safe_area_right)
            )
            statusBarHeight = CGFloat(raw.status_bar_height)
            maximumFramesPerSecond = raw.maximum_frames_per_second > 0 ? Int(raw.maximum_frames_per_second) : 60

            let style: UIUserInterfaceStyle
            switch Int32(raw.user_interface_style) {
            case OP_STYLE_DARK: style = .dark
            case OP_STYLE_LIGHT: style = .light
            default: style = .light
            }

            let idiom: UIUserInterfaceIdiom = Int32(raw.idiom) == OP_IDIOM_PAD ? .pad : .phone

            let resolvedOrientation: UIInterfaceOrientation
            switch Int32(raw.orientation) {
            case OP_ORIENTATION_PORTRAIT_UPSIDE_DOWN: resolvedOrientation = .portraitUpsideDown
            case OP_ORIENTATION_LANDSCAPE_RIGHT: resolvedOrientation = .landscapeRight
            case OP_ORIENTATION_LANDSCAPE_LEFT: resolvedOrientation = .landscapeLeft
            default: resolvedOrientation = .portrait
            }
            orientation = resolvedOrientation

            let (horizontal, vertical) = Self.sizeClasses(for: idiom, orientation: resolvedOrientation)
            traitCollection = UITraitCollection(
                style: style,
                idiom: idiom,
                level: .base,
                scale: scale,
                horizontal: horizontal,
                vertical: vertical,
                // The host has no setting for it.
                contrast: .normal
            )
        } else {
            // Host-test fallback matching iPhone 17 Pro (402x874 @3x).
            bounds = CGRect(x: 0, y: 0, width: 402, height: 874)
            scale = 3
            nativeScale = 3
            displayCornerRadius = 62
            safeAreaInsets = UIEdgeInsets(top: 62, left: 0, bottom: 34, right: 0)
            statusBarHeight = 54
            maximumFramesPerSecond = 60
            orientation = .portrait
            traitCollection = UITraitCollection(
                style: .light,
                idiom: .phone,
                level: .base,
                scale: 3,
                horizontal: .compact,
                vertical: .regular,
                contrast: .normal
            )
        }

        UITraitCollection.current = traitCollection

        if traitCollection != previousTraits {
            traitCollectionDidChange(previousTraits)
        }
        if notifyApplication {
            UIApplication.shared._screenMetricsDidChange()
        }
    }

    public func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {}

    public func _resetForTesting() {
        reloadMetrics(notifyApplication: false)
    }

    private static func sizeClasses(
        for idiom: UIUserInterfaceIdiom,
        orientation: UIInterfaceOrientation
    ) -> (UIUserInterfaceSizeClass, UIUserInterfaceSizeClass) {
        if idiom == .pad {
            return (.regular, .regular)
        }
        if orientation.isLandscape {
            return (.compact, .compact)
        }
        return (.compact, .regular)
    }
}
