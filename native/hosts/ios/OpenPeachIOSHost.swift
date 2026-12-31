#if canImport(UIKit) && canImport(MetalKit)
import UIKit
import MetalKit
import QuartzCore

/// C ABI bridge declarations matching `native/compositor/op_frame_loop.h`
@_silgen_name("op_frame_loop_create")
private func op_frame_loop_create(_ compositor: UnsafeMutableRawPointer?, _ w: Float, _ h: Float) -> UnsafeMutableRawPointer?

@_silgen_name("op_frame_loop_destroy")
private func op_frame_loop_destroy(_ handle: UnsafeMutableRawPointer?)

@_silgen_name("op_frame_loop_push_touch")
private func op_frame_loop_push_touch(_ handle: UnsafeMutableRawPointer?, _ phase: UInt32, _ x: Float, _ y: Float, _ tsMs: Double) -> Int32

@_silgen_name("op_frame_loop_step")
private func op_frame_loop_step(_ handle: UnsafeMutableRawPointer?, _ frame: UInt64, _ tsMs: Double, _ outTelemetry: UnsafeMutableRawPointer?) -> Int32

private final class WeakDisplayLinkProxy: NSObject {
    weak var owner: OpenPeachIOSHostViewController?
    init(owner: OpenPeachIOSHostViewController) { self.owner = owner }
    @objc func tick(_ link: CADisplayLink) {
        owner?.handleDisplayLink(link)
    }
}

@main
final class OpenPeachIOSAppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        let win = UIWindow(frame: UIScreen.main.bounds)
        win.rootViewController = OpenPeachIOSHostViewController()
        win.makeKeyAndVisible()
        self.window = win
        return true
    }
}

final class OpenPeachIOSHostViewController: UIViewController {
    private var metalView: MTKView!
    private var displayLink: CADisplayLink?
    private var frameLoop: UnsafeMutableRawPointer?
    private var frameCounter: UInt64 = 0

    override func viewDidLoad() {
        super.viewDidLoad()
        metalView = MTKView(frame: view.bounds, device: MTLCreateSystemDefaultDevice())
        metalView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        metalView.isPaused = true
        metalView.enableSetNeedsDisplay = false
        view.addSubview(metalView)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        if frameLoop == nil, view.bounds.width > 0, view.bounds.height > 0 {
            frameLoop = op_frame_loop_create(nil, Float(view.bounds.width), Float(view.bounds.height))
        }
        if displayLink == nil, frameLoop != nil {
            let proxy = WeakDisplayLinkProxy(owner: self)
            let link = CADisplayLink(target: proxy, selector: #selector(WeakDisplayLinkProxy.tick(_:)))
            if #available(iOS 15.0, *) {
                link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
            }
            link.add(to: .main, forMode: .common)
            displayLink = link
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        displayLink?.invalidate()
        displayLink = nil
    }

    fileprivate func handleDisplayLink(_ link: CADisplayLink) {
        guard let loop = frameLoop else { return }
        frameCounter += 1
        _ = op_frame_loop_step(loop, frameCounter, link.targetTimestamp * 1000.0, nil)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        forwardTouches(touches, phase: 0)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        forwardTouches(touches, phase: 1)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        forwardTouches(touches, phase: 2)
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        forwardTouches(touches, phase: 3)
    }

    private func forwardTouches(_ touches: Set<UITouch>, phase: UInt32) {
        guard let loop = frameLoop, let t = touches.first else { return }
        let pt = t.location(in: view)
        _ = op_frame_loop_push_touch(loop, phase, Float(pt.x), Float(pt.y), t.timestamp * 1000.0)
    }

    deinit {
        displayLink?.invalidate()
        op_frame_loop_destroy(frameLoop)
    }
}
#endif
