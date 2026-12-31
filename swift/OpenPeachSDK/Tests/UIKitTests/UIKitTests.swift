import Foundation
import OpenPeachCommit
import XCTest
@testable import CoreGraphics
@testable import OpenPeachFoundation
@testable import QuartzCore
@testable import UIKit

// MARK: - Host Import Mock Harness

private final class UIKitTestHostState: @unchecked Sendable {
    static let shared = UIKitTestHostState()

    var hostTable = op_host_imports_t()
    var commits: [[UInt8]] = []
    var clockNow: Double = 0
    var useCustomScreenMetrics: Bool = false
    var screenMetrics = op_screen_metrics_t()
    var images: [String: (id: Int32, width: Double, height: Double, scale: Double)] = [:]

    func reset() {
        commits.removeAll()
        clockNow = 0
        useCustomScreenMetrics = false
        screenMetrics = op_screen_metrics_t()
        images.removeAll()
    }
}

private func hostCommit(_ bytes: UnsafePointer<UInt8>?, _ length: UInt32) -> Int32 {
    if let bytes, length > 0 {
        UIKitTestHostState.shared.commits.append(Array(UnsafeBufferPointer(start: bytes, count: Int(length))))
    } else {
        UIKitTestHostState.shared.commits.append([])
    }
    return Int32(OP_STATUS_OK)
}

private func hostClockNow() -> Double {
    UIKitTestHostState.shared.clockNow
}

private func hostScreenMetrics(_ out: UnsafeMutablePointer<op_screen_metrics_t>?) -> Int32 {
    guard UIKitTestHostState.shared.useCustomScreenMetrics, let out else {
        return Int32(OP_STATUS_UNAVAILABLE)
    }
    out.pointee = UIKitTestHostState.shared.screenMetrics
    return Int32(OP_STATUS_OK)
}

private func hostImageInfo(
    _ name: UnsafePointer<UInt8>?,
    _ nameLength: UInt32,
    _ out: UnsafeMutablePointer<op_image_info_t>?
) -> Int32 {
    guard let name, nameLength > 0, let out else { return Int32(OP_STATUS_INVALID) }
    let bytes = UnsafeBufferPointer(start: name, count: Int(nameLength))
    guard let key = String(bytes: bytes, encoding: .utf8),
          let entry = UIKitTestHostState.shared.images[key]
    else {
        return Int32(OP_STATUS_NOT_FOUND)
    }
    out.pointee = op_image_info_t(width: entry.width, height: entry.height, scale: entry.scale)
    return entry.id
}

// MARK: - Minimal Binary Commit Decoder for Verification

private struct DecodedCommit {
    var sequence: UInt32
    var opCount: UInt32
    var created: [(id: UInt32, kind: UInt32)] = []
    var inserts: [(parent: UInt32, child: UInt32, index: UInt32)] = []
    var removes: [UInt32] = []
    var setLayerFields: [UInt32: [UInt16: [UInt8]]] = [:]
    var imageContents: [UInt32: (imageId: UInt32, renderingMode: UInt32, tint: (Double, Double, Double, Double))] = [:]
}

private func decodeCommit(_ bytes: [UInt8]) -> DecodedCommit {
    func readU16(_ off: Int) -> UInt16 {
        UInt16(bytes[off]) | (UInt16(bytes[off + 1]) << 8)
    }
    func readU32(_ off: Int) -> UInt32 {
        UInt32(bytes[off])
            | (UInt32(bytes[off + 1]) << 8)
            | (UInt32(bytes[off + 2]) << 16)
            | (UInt32(bytes[off + 3]) << 24)
    }
    func readF64(_ off: Int) -> Double {
        let lo = UInt64(readU32(off))
        let hi = UInt64(readU32(off + 4))
        return Double(bitPattern: lo | (hi << 32))
    }

    let headerSize = Int(readU32(Int(OP_COMMIT_HEADER_OFFSET_HEADER_SIZE)))
    let opCount = readU32(Int(OP_COMMIT_HEADER_OFFSET_OP_COUNT))
    let sequence = readU32(Int(OP_COMMIT_HEADER_OFFSET_SEQUENCE))
    var result = DecodedCommit(sequence: sequence, opCount: opCount)

    var cursor = headerSize
    for _ in 0..<opCount {
        let opcode = Int32(readU16(cursor + Int(OP_COMMIT_RECORD_OFFSET_OPCODE)))
        let recLen = Int(readU32(cursor + Int(OP_COMMIT_RECORD_OFFSET_LENGTH)))
        let payload = cursor + Int(OP_COMMIT_RECORD_HEADER_SIZE)

        switch opcode {
        case OP_CODE_CREATE:
            let id = readU32(payload)
            let kind = readU32(payload + 4)
            result.created.append((id: id, kind: kind))
        case OP_CODE_INSERT:
            let parent = readU32(payload)
            let child = readU32(payload + 4)
            let index = readU32(payload + 8)
            result.inserts.append((parent: parent, child: child, index: index))
        case OP_CODE_REMOVE:
            result.removes.append(readU32(payload))
        case OP_CODE_SET_LAYER:
            let layerId = readU32(payload)
            let fieldCount = readU32(payload + 4)
            var p = payload + 8
            var fields = result.setLayerFields[layerId] ?? [:]
            for _ in 0..<fieldCount {
                let fieldId = readU16(p)
                let vt = Int32(bytes[p + 2])
                p += 4
                let size: Int
                switch vt {
                case OP_VT_U32: size = Int(OP_VT_U32_SIZE)
                case OP_VT_F64: size = Int(OP_VT_F64_SIZE)
                case OP_VT_VEC2: size = Int(OP_VT_VEC2_SIZE)
                case OP_VT_RECT: size = Int(OP_VT_RECT_SIZE)
                case OP_VT_COLOR: size = Int(OP_VT_COLOR_SIZE)
                case OP_VT_TRANSFORM3D: size = Int(OP_VT_TRANSFORM3D_SIZE)
                case OP_VT_BYTES:
                    let len = Int(readU32(p))
                    size = 4 + ((len + 3) & ~3)
                default:
                    size = 0
                }
                fields[fieldId] = Array(bytes[p..<(p + size)])
                p += size
            }
            result.setLayerFields[layerId] = fields
        case OP_CODE_SET_CONTENT:
            let layerId = readU32(payload)
            let contentKind = Int32(readU32(payload + 4))
            if contentKind == OP_CONTENT_IMAGE {
                let imageId = readU32(payload + 8)
                let mode = readU32(payload + 12)
                let r = readF64(payload + 16)
                let g = readF64(payload + 24)
                let b = readF64(payload + 32)
                let a = readF64(payload + 40)
                result.imageContents[layerId] = (imageId, mode, (r, g, b, a))
            }
        default:
            break
        }
        cursor += recLen
    }

    return result
}

private func unpackU32(_ bytes: [UInt8]) -> UInt32 {
    UInt32(bytes[0]) | (UInt32(bytes[1]) << 8) | (UInt32(bytes[2]) << 16) | (UInt32(bytes[3]) << 24)
}

private func unpackF64(_ bytes: [UInt8], offset: Int = 0) -> Double {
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

// MARK: - Test Subclasses

@MainActor
private final class RecordingView: UIView {
    var layoutCount = 0
    var onLayout: (() -> Void)?
    var traitChangeCount = 0
    var safeAreaChangeCount = 0

    override func layoutSubviews() {
        super.layoutSubviews()
        layoutCount += 1
        onLayout?()
    }

    override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        traitChangeCount += 1
    }

    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        safeAreaChangeCount += 1
    }
}

@MainActor
private final class LifecycleViewController: UIViewController {
    var events: [String] = []
    let tagName: String

    init(tagName: String = "vc") {
        self.tagName = tagName
        super.init()
    }

    required init() {
        self.tagName = "vc"
        super.init()
    }

    override func loadView() {
        events.append("\(tagName):loadView")
        view = RecordingView(frame: UIScreen.main.bounds)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        events.append("\(tagName):viewDidLoad")
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        events.append("\(tagName):viewWillAppear")
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        events.append("\(tagName):viewDidAppear")
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        events.append("\(tagName):viewWillDisappear")
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        events.append("\(tagName):viewDidDisappear")
    }

    override func viewWillLayoutSubviews() {
        super.viewWillLayoutSubviews()
        events.append("\(tagName):viewWillLayoutSubviews")
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        events.append("\(tagName):viewDidLayoutSubviews")
    }
}

@MainActor
private final class FixtureAppDelegate: UIApplicationDelegate {
    var window: UIWindow?
    var didFinishLaunchingCalled = false
    var rootVC: UIViewController?
    var cardView: UIView?
    var iconView: UIImageView?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        didFinishLaunchingCalled = true
        let win = UIWindow(frame: UIScreen.main.bounds)
        let vc = UIViewController()
        vc.view.backgroundColor = .systemBackground

        let card = UIView(frame: CGRect(x: 16, y: 80, width: 370, height: 120))
        card.backgroundColor = .secondarySystemBackground
        card.clipsToBounds = true
        card.layer.cornerRadius = 16

        let icon = UIImageView(image: UIImage(systemName: "star.fill"))
        icon.frame = CGRect(x: 12, y: 12, width: 24, height: 24)
        icon.contentMode = .scaleAspectFit
        icon.tintColor = .systemBlue

        card.addSubview(icon)
        vc.view.addSubview(card)

        win.rootViewController = vc
        win.makeKeyAndVisible()

        self.window = win
        self.rootVC = vc
        self.cardView = card
        self.iconView = icon
        return true
    }
}

// MARK: - UIKitTests

@MainActor
final class UIKitTests: XCTestCase {
    override func setUp() {
        super.setUp()
        MainActor.assumeIsolated {
            let state = UIKitTestHostState.shared
            state.reset()
            state.hostTable = op_host_imports_t()
            state.hostTable.commit = hostCommit
            state.hostTable.clock_now = hostClockNow
            state.hostTable.screen_metrics = hostScreenMetrics
            state.hostTable.image_info = hostImageInfo
            withUnsafePointer(to: &state.hostTable) { op_host_set_imports($0) }
            CATransaction._resetForTesting()
            UIScreen.main._resetForTesting()
            UIApplication.shared._resetForTesting()
        }
    }

    override func tearDown() {
        MainActor.assumeIsolated {
            UIApplication.shared._resetForTesting()
            CATransaction._resetForTesting()
            op_host_set_imports(nil)
        }
        super.tearDown()
    }

    // MARK: - 1. UIScreen & Safe Area

    func testScreenFallbackMatchesIPhone17Pro() {
        let screen = UIScreen.main
        XCTAssertEqual(screen.bounds, CGRect(x: 0, y: 0, width: 402, height: 874))
        XCTAssertEqual(screen.scale, 3)
        XCTAssertEqual(screen.nativeScale, 3)
        XCTAssertEqual(screen.nativeBounds, CGRect(x: 0, y: 0, width: 1206, height: 2622))
        XCTAssertEqual(screen.safeAreaInsets, UIEdgeInsets(top: 62, left: 0, bottom: 34, right: 0))
        XCTAssertEqual(screen.statusBarHeight, 54)
        XCTAssertEqual(screen.displayCornerRadius, 62)
        XCTAssertEqual(screen.traitCollection.userInterfaceStyle, .light)
        XCTAssertEqual(screen.traitCollection.userInterfaceIdiom, .phone)
        XCTAssertEqual(screen.traitCollection.horizontalSizeClass, .compact)
        XCTAssertEqual(screen.traitCollection.verticalSizeClass, .regular)
    }

    func testScreenMetricsFromHostImportAndSafeAreaPropagation() {
        UIKitTestHostState.shared.useCustomScreenMetrics = true
        UIKitTestHostState.shared.screenMetrics = op_screen_metrics_t(
            width: 834,
            height: 1194,
            scale: 2,
            native_scale: 2,
            display_corner_radius: 18,
            safe_area_top: 24,
            safe_area_left: 0,
            safe_area_bottom: 20,
            safe_area_right: 0,
            status_bar_height: 24,
            maximum_frames_per_second: 120,
            idiom: UInt32(OP_IDIOM_PAD),
            user_interface_style: UInt32(OP_STYLE_DARK),
            orientation: UInt32(OP_ORIENTATION_PORTRAIT)
        )

        let window = UIWindow()
        let fullChild = RecordingView(frame: window.bounds)
        fullChild.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        window.addSubview(fullChild)

        op_screen_did_change()

        XCTAssertEqual(UIScreen.main.bounds, CGRect(x: 0, y: 0, width: 834, height: 1194))
        XCTAssertEqual(UIScreen.main.scale, 2)
        XCTAssertEqual(UIScreen.main.maximumFramesPerSecond, 120)
        XCTAssertEqual(UIScreen.main.traitCollection.userInterfaceIdiom, .pad)
        XCTAssertEqual(UIScreen.main.traitCollection.userInterfaceStyle, .dark)
        XCTAssertEqual(UIScreen.main.traitCollection.horizontalSizeClass, .regular)
        XCTAssertEqual(window.safeAreaInsets, UIEdgeInsets(top: 24, left: 0, bottom: 20, right: 0))
        XCTAssertEqual(fullChild.frame, CGRect(x: 0, y: 0, width: 834, height: 1194))
        XCTAssertEqual(fullChild.safeAreaInsets, UIEdgeInsets(top: 24, left: 0, bottom: 20, right: 0))

        // Partial overlap children
        let header = UIView(frame: CGRect(x: 0, y: 10, width: 834, height: 60))
        window.addSubview(header)
        XCTAssertEqual(header.safeAreaInsets, UIEdgeInsets(top: 14, left: 0, bottom: 0, right: 0))

        let middle = UIView(frame: CGRect(x: 0, y: 100, width: 834, height: 200))
        window.addSubview(middle)
        XCTAssertEqual(middle.safeAreaInsets, .zero)

        let footer = UIView(frame: CGRect(x: 0, y: 1144, width: 834, height: 50))
        window.addSubview(footer)
        XCTAssertEqual(footer.safeAreaInsets, UIEdgeInsets(top: 0, left: 0, bottom: 20, right: 0))
    }

    // MARK: - 2. Dynamic Light/Dark UIColor

    func testDynamicColorLightAndDarkResolution() {
        let light = UITraitCollection(userInterfaceStyle: .light)
        let dark = UITraitCollection(userInterfaceStyle: .dark)

        let bgLight = UIColor.systemBackground.resolvedColor(with: light).cgColor.extendedSRGBComponents
        let bgDark = UIColor.systemBackground.resolvedColor(with: dark).cgColor.extendedSRGBComponents
        XCTAssertEqual(bgLight, [1, 1, 1, 1])
        XCTAssertEqual(bgDark, [0, 0, 0, 1])

        let labelLight = UIColor.label.resolvedColor(with: light).cgColor.extendedSRGBComponents
        let labelDark = UIColor.label.resolvedColor(with: dark).cgColor.extendedSRGBComponents
        XCTAssertEqual(labelLight, [0, 0, 0, 1])
        XCTAssertEqual(labelDark, [1, 1, 1, 1])

        let blueLight = UIColor.systemBlue.resolvedColor(with: light).cgColor.extendedSRGBComponents
        let blueDark = UIColor.systemBlue.resolvedColor(with: dark).cgColor.extendedSRGBComponents
        XCTAssertNotEqual(blueLight, blueDark)

        // withAlphaComponent preserves dynamic resolution
        let translucent = UIColor.systemBackground.withAlphaComponent(0.5)
        XCTAssertEqual(translucent.resolvedColor(with: light).cgColor.extendedSRGBComponents[3], 0.5, accuracy: 1e-6)
        XCTAssertEqual(translucent.resolvedColor(with: dark).cgColor.extendedSRGBComponents[0], 0, accuracy: 1e-6)
        XCTAssertEqual(translucent.resolvedColor(with: dark).cgColor.extendedSRGBComponents[3], 0.5, accuracy: 1e-6)

        // Override userInterfaceStyle on a view re-resolves layer.backgroundColor
        let view = RecordingView(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
        view.backgroundColor = .systemBackground
        XCTAssertEqual(view.layer.backgroundColor?.extendedSRGBComponents, [1, 1, 1, 1])

        view.overrideUserInterfaceStyle = .dark
        XCTAssertEqual(view.traitChangeCount, 1)
        XCTAssertEqual(view.layer.backgroundColor?.extendedSRGBComponents, [0, 0, 0, 1])
    }

    // MARK: - 3. Nested View Hierarchy, Autoresizing & Layout Pass

    func testNestedViewHierarchyAndOrdering() {
        let root = UIView(frame: CGRect(x: 0, y: 0, width: 200, height: 200))
        let a = UIView(frame: CGRect(x: 0, y: 0, width: 50, height: 50))
        a.tag = 1
        let b = UIView(frame: CGRect(x: 10, y: 10, width: 50, height: 50))
        b.tag = 2
        let c = UIView(frame: CGRect(x: 20, y: 20, width: 50, height: 50))
        c.tag = 3

        root.addSubview(a)
        root.addSubview(b)
        root.insertSubview(c, belowSubview: b)
        XCTAssertEqual(root.subviews.map(\.tag), [1, 3, 2])
        XCTAssertEqual(root.layer.sublayers?.map(\.openPeachLayerId), [a.layer.openPeachLayerId, c.layer.openPeachLayerId, b.layer.openPeachLayerId])

        root.bringSubviewToFront(a)
        XCTAssertEqual(root.subviews.map(\.tag), [3, 2, 1])
        root.sendSubviewToBack(a)
        XCTAssertEqual(root.subviews.map(\.tag), [1, 3, 2])

        XCTAssertTrue(c.isDescendant(of: root))
        XCTAssertTrue(root.viewWithTag(3) === c)

        c.removeFromSuperview()
        XCTAssertNil(c.superview)
        XCTAssertFalse(c.isDescendant(of: root))
        XCTAssertEqual(root.subviews.map(\.tag), [1, 2])
    }

    func testAutoresizingMaskResizing() {
        let container = UIView(frame: CGRect(x: 0, y: 0, width: 200, height: 100))

        let fillChild = UIView(frame: CGRect(x: 10, y: 10, width: 180, height: 80))
        fillChild.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        container.addSubview(fillChild)

        let pinnedRightChild = UIView(frame: CGRect(x: 150, y: 20, width: 40, height: 30))
        pinnedRightChild.autoresizingMask = [.flexibleLeftMargin]
        container.addSubview(pinnedRightChild)

        let centeredChild = UIView(frame: CGRect(x: 75, y: 25, width: 50, height: 50))
        centeredChild.autoresizingMask = [.flexibleLeftMargin, .flexibleRightMargin]
        container.addSubview(centeredChild)

        container.frame = CGRect(x: 0, y: 0, width: 300, height: 160)

        XCTAssertEqual(fillChild.frame, CGRect(x: 10, y: 10, width: 280, height: 140))
        XCTAssertEqual(pinnedRightChild.frame, CGRect(x: 250, y: 20, width: 40, height: 30))
        XCTAssertEqual(centeredChild.frame, CGRect(x: 125, y: 25, width: 50, height: 50))
    }

    func testLayoutPassTopDownAndControllerHooks() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 300, height: 400))
        let vc = LifecycleViewController(tagName: "main")
        let child = RecordingView(frame: CGRect(x: 0, y: 0, width: 50, height: 50))

        window.rootViewController = vc
        vc.view.addSubview(child)
        window.makeKeyAndVisible()

        guard let recordingRoot = vc.view as? RecordingView else {
            return XCTFail("Expected RecordingView")
        }
        recordingRoot.onLayout = {
            child.frame = CGRect(x: 16, y: 16, width: 268, height: 100)
        }

        recordingRoot.setNeedsLayout()
        XCTAssertEqual(recordingRoot.layoutCount, 0)

        UIApplication.shared._runLoopTick(now: 1.0)

        XCTAssertEqual(recordingRoot.layoutCount, 1)
        XCTAssertEqual(child.layoutCount, 1)
        XCTAssertEqual(child.frame, CGRect(x: 16, y: 16, width: 268, height: 100))

        let layoutEvents = vc.events.filter { $0.contains("LayoutSubviews") }
        XCTAssertEqual(layoutEvents, ["main:viewWillLayoutSubviews", "main:viewDidLayoutSubviews"])
    }

    // MARK: - 4. UIViewController Lifecycle & Containment

    func testViewControllerLifecycleAndChildContainment() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let first = LifecycleViewController(tagName: "first")
        let child = LifecycleViewController(tagName: "child")
        let second = LifecycleViewController(tagName: "second")

        XCTAssertFalse(first.isViewLoaded)
        first.addChild(child)
        XCTAssertTrue(child.parent === first)
        XCTAssertEqual(first.children.count, 1)

        window.rootViewController = first
        XCTAssertTrue(first.isViewLoaded)
        XCTAssertEqual(first.events, ["first:loadView", "first:viewDidLoad"])

        window.makeKeyAndVisible()
        XCTAssertEqual(first.events, [
            "first:loadView",
            "first:viewDidLoad",
            "first:viewWillAppear",
            "first:viewDidAppear",
        ])
        XCTAssertEqual(child.events, ["child:viewWillAppear", "child:viewDidAppear"])

        window.rootViewController = second
        XCTAssertEqual(first.events.suffix(2), ["first:viewWillDisappear", "first:viewDidDisappear"])
        XCTAssertEqual(child.events.suffix(2), ["child:viewWillDisappear", "child:viewDidDisappear"])
        XCTAssertEqual(second.events, [
            "second:loadView",
            "second:viewDidLoad",
            "second:viewWillAppear",
            "second:viewDidAppear",
        ])

        child.removeFromParent()
        XCTAssertNil(child.parent)
        XCTAssertTrue(first.children.isEmpty)
    }

    // MARK: - 5. UIImage & UIImageView

    func testImageAndImageViewContentAndSizing() {
        UIKitTestHostState.shared.images["hero"] = (id: 7, width: 120, height: 80, scale: 3)
        UIKitTestHostState.shared.images["sf:heart.fill"] = (id: 9, width: 20, height: 18, scale: 3)

        XCTAssertNil(UIImage(named: "missing"))

        let hero = UIImage(named: "hero")
        XCTAssertNotNil(hero)
        XCTAssertEqual(hero?.size, CGSize(width: 120, height: 80))
        XCTAssertEqual(hero?.scale, 3)
        XCTAssertEqual(hero?.openPeachImageId, 7)

        let imageView = UIImageView(image: hero)
        XCTAssertEqual(imageView.intrinsicContentSize, CGSize(width: 120, height: 80))
        XCTAssertEqual(imageView.sizeThatFits(CGSize(width: 500, height: 500)), CGSize(width: 120, height: 80))
        imageView.contentMode = .scaleAspectFit
        XCTAssertEqual(imageView.layer.contentsGravity, .resizeAspect)
        imageView.contentMode = .scaleAspectFill
        XCTAssertEqual(imageView.layer.contentsGravity, .resizeAspectFill)

        // System symbol image defaults to template rendering with resolved tintColor
        let symbol = UIImage(systemName: "heart.fill")
        XCTAssertEqual(symbol?.renderingMode, .alwaysTemplate)
        imageView.tintColor = .red
        imageView.image = symbol

        CATransaction.flush()
        guard let commitBytes = UIKitTestHostState.shared.commits.last else {
            return XCTFail("Expected commit")
        }
        let decoded = decodeCommit(commitBytes)
        let content = decoded.imageContents[imageView.layer.openPeachLayerId]
        XCTAssertEqual(content?.imageId, 9)
        XCTAssertEqual(content?.renderingMode, UInt32(OP_IMAGE_RENDERING_TEMPLATE))
        XCTAssertEqual(content?.tint.0 ?? -1, 1, accuracy: 1e-6)
        XCTAssertEqual(content?.tint.1 ?? -1, 0, accuracy: 1e-6)
        XCTAssertEqual(content?.tint.2 ?? -1, 0, accuracy: 1e-6)
        XCTAssertEqual(content?.tint.3 ?? -1, 1, accuracy: 1e-6)
    }

    // MARK: - 6. RunLoop Observer Phases & Timers

    func testRunLoopObserverPhasesOrderAndTimers() {
        let loop = OpenPeachRunLoop()
        var trace: [String] = []

        let obsLate = OpenPeachRunLoop.Observer(activities: .allActivities, repeats: true, order: 20) { _, act in
            trace.append("late:\(act.rawValue)")
        }
        let obsEarly = OpenPeachRunLoop.Observer(activities: .allActivities, repeats: true, order: 10) { _, act in
            trace.append("early:\(act.rawValue)")
        }
        loop.add(obsLate)
        loop.add(obsEarly)

        var timerFires = 0
        let timer = OpenPeachRunLoop.Timer(fireTime: 1.0, interval: 0.5) { _ in
            timerFires += 1
            trace.append("timer:\(timerFires)")
        }
        loop.add(timer)

        loop.perform { trace.append("block") }

        // Turn 1: entry -> timer -> block -> beforeTimers -> beforeSources -> beforeWaiting
        _ = loop.runTurn(now: 1.0)
        XCTAssertEqual(trace, [
            "early:\(OpenPeachRunLoop.Activity.entry.rawValue)",
            "late:\(OpenPeachRunLoop.Activity.entry.rawValue)",
            "timer:1",
            "block",
            "early:\(OpenPeachRunLoop.Activity.beforeTimers.rawValue)",
            "late:\(OpenPeachRunLoop.Activity.beforeTimers.rawValue)",
            "early:\(OpenPeachRunLoop.Activity.beforeSources.rawValue)",
            "late:\(OpenPeachRunLoop.Activity.beforeSources.rawValue)",
            "early:\(OpenPeachRunLoop.Activity.beforeWaiting.rawValue)",
            "late:\(OpenPeachRunLoop.Activity.beforeWaiting.rawValue)",
        ])

        // Turn 2 (late by 2 intervals): afterWaiting -> timer fires once & skips missed -> ...
        trace.removeAll()
        _ = loop.runTurn(now: 2.6)
        XCTAssertEqual(timerFires, 2)
        XCTAssertEqual(trace.first, "early:\(OpenPeachRunLoop.Activity.afterWaiting.rawValue)")
        XCTAssertEqual(timer.fireTime, 3.0, accuracy: 1e-9)

        // Exit phase
        trace.removeAll()
        loop.stop()
        XCTAssertEqual(trace, [
            "early:\(OpenPeachRunLoop.Activity.exit.rawValue)",
            "late:\(OpenPeachRunLoop.Activity.exit.rawValue)",
        ])
    }

    func testCatalogImageFollowsTheTraits() {
        var images = UIKitTestHostState.shared.images
        images["logo"] = (id: 11, width: 24, height: 24, scale: 3)
        images["logo\u{1f}dark"] = (id: 12, width: 24, height: 24, scale: 3)
        images["photo"] = (id: 21, width: 24, height: 24, scale: 3)
        images["photo\u{1f}dark\u{1f}pad"] = (id: 22, width: 24, height: 24, scale: 2)
        UIKitTestHostState.shared.images = images
        let dark = UITraitCollection(userInterfaceStyle: .dark)
        let pad = UITraitCollection(userInterfaceIdiom: .pad)

        XCTAssertEqual(UIImage(named: "logo", in: nil, compatibleWith: nil)?.openPeachImageId, 11)
        XCTAssertEqual(UIImage(named: "logo", in: nil, compatibleWith: dark)?.openPeachImageId, 12)
        XCTAssertEqual(UIImage(named: "photo", in: nil, compatibleWith: dark)?.openPeachImageId, 21)
        XCTAssertEqual(
            UIImage(named: "photo", in: nil, compatibleWith: UITraitCollection(traitsFrom: [dark, pad]))?.openPeachImageId, 22)

        // An image view shows the variant for its own appearance, also after that changes.
        let view = UIImageView(image: UIImage(named: "logo")?.withRenderingMode(.alwaysTemplate))
        func shownImage() -> UInt32? {
            guard case .image(let id, _, _) = view.layer.openPeachContent else { return nil }
            return id
        }
        XCTAssertEqual(shownImage(), 11)
        view.overrideUserInterfaceStyle = .dark
        XCTAssertEqual(shownImage(), 12)
        view.overrideUserInterfaceStyle = .light
        XCTAssertEqual(shownImage(), 11)
    }

    // MARK: - 7. Fixture App End-to-End Commit Tree

    func testFixtureAppCommitsExpectedLayerTree() {
        UIKitTestHostState.shared.images["sf:star.fill"] = (id: 42, width: 24, height: 24, scale: 3)

        let delegate = FixtureAppDelegate()
        let exitCode = UIApplicationMain(delegate)
        XCTAssertEqual(exitCode, 0)
        XCTAssertTrue(delegate.didFinishLaunchingCalled)
        XCTAssertTrue(UIApplication.shared.keyWindow === delegate.window)
        XCTAssertEqual(UIKitTestHostState.shared.commits.count, 1)

        guard let commitBytes = UIKitTestHostState.shared.commits.first,
              let window = delegate.window,
              let rootVC = delegate.rootVC,
              let card = delegate.cardView,
              let icon = delegate.iconView
        else {
            return XCTFail("Missing fixture hierarchy or commit")
        }

        let decoded = decodeCommit(commitBytes)
        XCTAssertEqual(decoded.sequence, 1)

        let createdKinds = Dictionary(uniqueKeysWithValues: decoded.created.map { ($0.id, $0.kind) })
        XCTAssertEqual(createdKinds[window.layer.openPeachLayerId], UInt32(OP_KIND_ROOT))
        XCTAssertEqual(createdKinds[rootVC.view.layer.openPeachLayerId], UInt32(OP_KIND_LAYER))
        XCTAssertEqual(createdKinds[card.layer.openPeachLayerId], UInt32(OP_KIND_LAYER))
        XCTAssertEqual(createdKinds[icon.layer.openPeachLayerId], UInt32(OP_KIND_IMAGE))

        // Verify hierarchy inserts: window -> vc.view -> card -> icon
        XCTAssertTrue(decoded.inserts.contains {
            $0.parent == window.layer.openPeachLayerId && $0.child == rootVC.view.layer.openPeachLayerId
        })
        XCTAssertTrue(decoded.inserts.contains {
            $0.parent == rootVC.view.layer.openPeachLayerId && $0.child == card.layer.openPeachLayerId
        })
        XCTAssertTrue(decoded.inserts.contains {
            $0.parent == card.layer.openPeachLayerId && $0.child == icon.layer.openPeachLayerId
        })

        // Verify card layer fields
        let cardFields = decoded.setLayerFields[card.layer.openPeachLayerId]
        XCTAssertNotNil(cardFields?[UInt16(OP_FIELD_BOUNDS)])
        if let cornerBytes = cardFields?[UInt16(OP_FIELD_CORNER_RADIUS)] {
            XCTAssertEqual(unpackF64(cornerBytes), 16, accuracy: 1e-6)
        } else {
            XCTFail("Expected cornerRadius field")
        }
        if let maskBytes = cardFields?[UInt16(OP_FIELD_MASKS_TO_BOUNDS)] {
            XCTAssertEqual(unpackU32(maskBytes), 1)
        } else {
            XCTFail("Expected masksToBounds field")
        }

        // Verify icon image content & gravity
        let iconFields = decoded.setLayerFields[icon.layer.openPeachLayerId]
        if let gravityBytes = iconFields?[UInt16(OP_FIELD_CONTENTS_GRAVITY)] {
            XCTAssertEqual(unpackU32(gravityBytes), UInt32(OP_GRAVITY_RESIZE_ASPECT))
        } else {
            XCTFail("Expected contentsGravity field")
        }
        let iconContent = decoded.imageContents[icon.layer.openPeachLayerId]
        XCTAssertEqual(iconContent?.imageId, 42)
        XCTAssertEqual(iconContent?.renderingMode, UInt32(OP_IMAGE_RENDERING_TEMPLATE))
    }

    // MARK: - 8. Hit Testing Hooks (for T5)

    func testHitTestRespectsOrderVisibilityAndInteraction() {
        let root = UIView(frame: CGRect(x: 0, y: 0, width: 200, height: 200))
        let back = UIView(frame: CGRect(x: 20, y: 20, width: 100, height: 100))
        let front = UIView(frame: CGRect(x: 40, y: 40, width: 100, height: 100))
        root.addSubview(back)
        root.addSubview(front)

        XCTAssertTrue(root.hitTest(CGPoint(x: 50, y: 50)) === front)
        XCTAssertTrue(root.hitTest(CGPoint(x: 25, y: 25)) === back)
        XCTAssertTrue(root.hitTest(CGPoint(x: 5, y: 5)) === root)
        XCTAssertNil(root.hitTest(CGPoint(x: 250, y: 50)))

        front.isUserInteractionEnabled = false
        XCTAssertTrue(root.hitTest(CGPoint(x: 50, y: 50)) === back)

        back.isHidden = true
        XCTAssertTrue(root.hitTest(CGPoint(x: 50, y: 50)) === root)
    }

    // MARK: - 9. iOS 27.2 UINavigationBar Metrics & Safe-Area Non-Double-Counting (GAP-6 / Task 17)

    func testIOS27NavigationBarMetricsAndSafeAreaNonDoubleCounting() {
        // Default UIScreen.main is iPhone 17 Pro (402x874 @3x, safeArea.top = 62)
        XCTAssertEqual(UINavigationBar.standardHeight, 54)
        XCTAssertEqual(UINavigationBar.classicCompactHeight, 44)
        XCTAssertEqual(UINavigationBar.padStandardHeight, 50)
        XCTAssertEqual(UINavigationBar.landscapeCompactHeight, 32)
        XCTAssertEqual(UINavigationBar.modalSheetHeight, 56)
        XCTAssertEqual(UINavigationBar.largeTitleTotalHeight, 96)

        // Portrait compact on iPhone 17 Pro window: 62pt safeArea.top + 54pt bar = 116pt
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let rootVC = UIViewController()
        rootVC.title = "Otel"
        let nav = UINavigationController(rootViewController: rootVC)
        window.rootViewController = nav
        window.makeKeyAndVisible()
        nav.view.layoutIfNeeded()

        XCTAssertEqual(nav.navigationBar.frame.origin.y, 62)
        XCTAssertEqual(nav.navigationBar.frame.height, 54)
        XCTAssertEqual(nav.navigationBar.frame.maxY, 116)
        // Content starts at y = 116 and does NOT double-count top safe area
        XCTAssertEqual(rootVC.view.superview?.frame.origin.y, 116)
        XCTAssertEqual(rootVC.view.safeAreaInsets.top, 0)

        // Large title: 62pt safeArea.top + 96pt bar = 158pt
        nav.navigationBar.prefersLargeTitles = true
        nav.view.setNeedsLayout()
        nav.view.layoutIfNeeded()
        XCTAssertEqual(nav.navigationBar.frame.height, 96)
        XCTAssertEqual(nav.navigationBar.frame.maxY, 158)
        XCTAssertEqual(rootVC.view.superview?.frame.origin.y, 158)
        XCTAssertEqual(rootVC.view.safeAreaInsets.top, 0)

        // Hidden nav bar: content starts at y = 0 and receives safeArea.top (62pt) once
        nav.navigationBar.prefersLargeTitles = false
        nav.isNavigationBarHidden = true
        nav.view.layoutIfNeeded()
        XCTAssertEqual(nav.navigationBar.frame.height, 0)
        XCTAssertEqual(rootVC.view.superview?.frame.origin.y, 0)
        XCTAssertEqual(rootVC.view.safeAreaInsets.top, 62)

        // Transparent nav bar: bar overlays y = 62..116, content starts at y = 0 with safeArea.top = 62 once
        nav.isNavigationBarHidden = false
        nav.isNavigationBarTransparent = true
        nav.view.layoutIfNeeded()
        XCTAssertEqual(nav.navigationBar.frame.height, 54)
        XCTAssertEqual(rootVC.view.superview?.frame.origin.y, 0)
        XCTAssertEqual(rootVC.view.safeAreaInsets.top, 62)

        // Modal formSheet / pageSheet: bar sits at y = 0 with height = 56pt, no status bar double-counting
        nav.isNavigationBarTransparent = false
        nav.modalPresentationStyle = .pageSheet
        nav.view.setNeedsLayout()
        nav.view.layoutIfNeeded()
        XCTAssertEqual(nav.navigationBar.frame.origin.y, 0)
        XCTAssertEqual(nav.navigationBar.frame.height, 56)
        XCTAssertEqual(rootVC.view.superview?.frame.origin.y, 56)
        XCTAssertEqual(rootVC.view.safeAreaInsets.top, 6) // 62 - 56 inside same window, or 0 in sheet window

        // Standalone formSheet container (zero parent safeArea.top, like real iOS sheet presentation)
        let sheetNav = UINavigationController(rootViewController: UIViewController())
        sheetNav.modalPresentationStyle = .formSheet
        sheetNav.view.frame = CGRect(x: 0, y: 0, width: 402, height: 760)
        sheetNav.view.layoutIfNeeded()
        XCTAssertEqual(sheetNav.navigationBar.frame.origin.y, 0)
        XCTAssertEqual(sheetNav.navigationBar.frame.height, 56)
        XCTAssertEqual(sheetNav.topViewController?.view.safeAreaInsets.top, 0)
    }
}
