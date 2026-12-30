import OpenPeachFoundation

/// The channel between web views and the page's host, which owns the browser frame that shows them.
///
/// Both ways carry UTF-8 JSON arrays of objects. The host calls these exports; it needs no import, so
/// an app that uses WebKit still starts in a host that does not know them (its web views then stay
/// empty and their loads never end).
///
/// - `op_web_view_poll() -> UInt32`: call after each turn. Returns the byte count of the next batch,
///   0 for none. `op_web_view_batch() -> pointer` is where it is, valid until the next poll.
/// - `op_web_view_deliver(pointer, count)`: hands over a batch of events.
///
/// Every message has `view`, the web view's number. App to host, by `op`:
/// - `create`: scripts [{source, atEnd, mainOnly}], handlers [name], schemes [name], rules [json text],
///   userAgent, persistent, proxied (true: only the schemes may be loaded; a browser cannot follow a proxy)
/// - `configure`: the same keys, whenever they change
/// - `place`: x, y, width, height in window points, clip {x, y, width, height}, alpha, hidden, radius, opaque,
///   layer (the web view's id in the commits: the host takes its place, turn and clips from there once it is
///   drawn, and layers drawn after it belong above the page)
/// - `load`: navigation, url, method, headers, body (base64)
/// - `html`: navigation, html, url. `data`: navigation, data (base64), mime, url
/// - `reload` / `back` / `forward`: navigation. `stop`, `destroy`
/// - `evaluate`: call, source, and for a function body arguments {name: value}
/// - `schemeResponse`: task, status, mime, headers. `schemeData`: task, data (base64). `schemeEnd`: task, and for a failure
///   error, domain, code
/// - `answer`: request, value: true/false; a prompt's text or null; "default" for the browser's own way
///
/// Host to app, by `event`:
/// - `state`: any of url, title, loading, progress, canGoBack, canGoForward
/// - `start`, `commit`, `finish`: navigation. `fail`: navigation, provisional, domain, code, message
/// - `message`: name, body, frame. `evaluated`: call, value or error
/// - `schemeStart`: task, url, method, headers, body (base64). `schemeStop`: task
/// - `crashed`, `closed` (the page called window.close())
/// - with `request`, to be answered: `action` (url, method, headers, type, frame, target?, download),
///   `response` (url, status, mime, headers, main, canShow), `window` (as action), `alert` / `confirm` /
///   `prompt` (message, text, frame), `files` (multiple, frame), `capture` (type, frame),
///   `motion` (frame), `menu` (link). A browser frame cannot wait for `confirm` and `prompt` nor have a camera,
///   so OpenPeach's own host never sends those two and `capture`; the page is refused and the console says why
/// A frame is {main, url, scheme, host, port}. Touches over a web view go to `op_dispatch_touch` as well,
/// for the gesture recognizers the app put on it.
@MainActor
public final class _WebViewHost {
    static let shared = _WebViewHost()

    private struct Entry { weak var view: WKWebView? }
    private var views: [Int: Entry] = [:]
    private var last = 0
    private var outbox: [[String: Any]] = []
    fileprivate var batch: UnsafeMutableBufferPointer<UInt8>?

    func add(_ view: WKWebView) -> Int {
        last += 1
        views[last] = Entry(view: view)
        return last
    }

    func remove(_ number: Int) {
        views[number] = nil
        send("destroy", number)
    }

    func send(_ op: String, _ view: Int, _ values: [String: Any] = [:]) {
        outbox.append(values.merging(["op": op, "view": view]) { $1 })
    }

    /// What the app has to say, with where the web views are now.
    public func _poll() -> [[String: Any]] {
        for number in views.keys.sorted() {
            guard let view = views[number]?.view else { continue }
            if let place = view._movedPlace() { send("place", number, place) }
        }
        defer { outbox = [] }
        return outbox
    }

    public func _deliver(_ events: [[String: Any]]) {
        for event in events {
            guard let number = event["view"] as? Int, let view = views[number]?.view else { continue }
            view._receive(event)
        }
    }
}

@_cdecl("op_web_view_poll")
public func op_web_view_poll() -> UInt32 {
    MainActor.assumeIsolated {
        let host = _WebViewHost.shared
        host.batch?.deallocate()
        host.batch = nil
        let messages = host._poll()
        guard !messages.isEmpty else { return 0 }
        do {
            let data = try JSONSerialization.data(withJSONObject: messages)
            let batch = UnsafeMutableBufferPointer<UInt8>.allocate(capacity: data.count)
            _ = batch.initialize(from: data)
            host.batch = batch
            return UInt32(data.count)
        } catch {
            preconditionFailure("web view message: \(error)")
        }
    }
}

@_cdecl("op_web_view_batch")
public func op_web_view_batch() -> UnsafePointer<UInt8>? {
    MainActor.assumeIsolated { UncheckedPointer(_WebViewHost.shared.batch?.baseAddress) }.pointer
}

private struct UncheckedPointer: @unchecked Sendable {
    let pointer: UnsafePointer<UInt8>?
    init(_ pointer: UnsafeMutablePointer<UInt8>?) { self.pointer = pointer.map { UnsafePointer($0) } }
}

/// Returns 0, or 1 for a batch that is not an array of objects.
@_cdecl("op_web_view_deliver")
public func op_web_view_deliver(_ bytes: UnsafePointer<UInt8>?, _ count: UInt32) -> UInt32 {
    let data = Data(UnsafeBufferPointer(start: bytes, count: Int(count)))
    return MainActor.assumeIsolated {
        guard let events = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return 1 }
        _WebViewHost.shared._deliver(events)
        return 0
    }
}
