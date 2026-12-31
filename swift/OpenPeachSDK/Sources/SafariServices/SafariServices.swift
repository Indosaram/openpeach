import Foundation
import UIKit
import WebKit

@MainActor
public protocol SFSafariViewControllerDelegate: AnyObject {
    func safariViewController(_ controller: SFSafariViewController, didCompleteInitialLoad didLoadSuccessfully: Bool)
    func safariViewControllerDidFinish(_ controller: SFSafariViewController)
    func safariViewController(_ controller: SFSafariViewController, initialLoadDidRedirectTo URL: URL)
    func safariViewControllerWillOpenInBrowser(_ controller: SFSafariViewController)
}

public extension SFSafariViewControllerDelegate {
    func safariViewController(_ controller: SFSafariViewController, didCompleteInitialLoad didLoadSuccessfully: Bool) {}
    func safariViewControllerDidFinish(_ controller: SFSafariViewController) {}
    func safariViewController(_ controller: SFSafariViewController, initialLoadDidRedirectTo URL: URL) {}
    func safariViewControllerWillOpenInBrowser(_ controller: SFSafariViewController) {}
}

/// A page with a Done button over it, not Safari's own bars. A site that forbids being framed
/// does not load.
@MainActor
open class SFSafariViewController: UIViewController, WKNavigationDelegate {
    public enum DismissButtonStyle: Int, Sendable { case done = 0, close, cancel }

    @MainActor
    public final class Configuration: NSObject {
        public var entersReaderIfAvailable = false
        public var barCollapsingEnabled = true
    }

    open weak var delegate: (any SFSafariViewControllerDelegate)?
    public let configuration: Configuration
    open var preferredBarTintColor: UIColor? { didSet { style() } }
    open var preferredControlTintColor: UIColor? { didSet { style() } }
    open var dismissButtonStyle: DismissButtonStyle = .done { didSet { style() } }

    private let address: URL
    private let page = WKWebView()
    private let bar = UIView()
    private let done = UIButton(type: .system)
    private var isFirstLoad = true

    public init(url URL: URL, configuration: Configuration = Configuration()) {
        precondition(["http", "https"].contains(URL.scheme?.lowercased()), "The specified URL has an unsupported scheme. Only HTTP and HTTPS URLs are supported.")
        (address, self.configuration) = (URL, configuration)
        super.init()
        modalPresentationStyle = .pageSheet
    }

    public required init() {
        self.address = URL(string: "https://example.com")!
        self.configuration = Configuration()
        super.init()
        modalPresentationStyle = .pageSheet
    }

    open override func viewDidLoad() {
        super.viewDidLoad()
        page.navigationDelegate = self
        done.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            self.dismiss(animated: true)
            self.delegate?.safariViewControllerDidFinish(self)
        }, for: .touchUpInside)
        view.addSubview(page)
        view.addSubview(bar)
        bar.addSubview(done)
        style()
        page.load(URLRequest(url: address))
    }

    private func style() {
        view.backgroundColor = .systemBackground
        bar.backgroundColor = preferredBarTintColor ?? .systemBackground
        done.setTitle(["Done", "Close", "Cancel"][dismissButtonStyle.rawValue], for: .normal)
        done.setTitleColor(preferredControlTintColor ?? .systemBlue, for: .normal)
    }

    open override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let top = view.safeAreaInsets.top
        let button = done.sizeThatFits(view.bounds.size)
        bar.frame = CGRect(x: 0, y: 0, width: view.bounds.width, height: top + 44)
        done.frame = CGRect(x: 16, y: top, width: button.width, height: 44)
        page.frame = CGRect(x: 0, y: bar.frame.maxY, width: view.bounds.width, height: view.bounds.height - bar.frame.maxY)
    }

    public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loaded(true) }
    public func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        loaded(false)
    }
    private func loaded(_ succeeded: Bool) {
        guard isFirstLoad else { return }
        isFirstLoad = false
        delegate?.safariViewController(self, didCompleteInitialLoad: succeeded)
    }
}
