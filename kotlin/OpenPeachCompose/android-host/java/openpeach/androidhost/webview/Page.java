package openpeach.androidhost.webview;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.util.Base64;
import android.util.Log;
import android.util.TypedValue;
import android.view.ViewGroup;
import android.view.inputmethod.InputMethodManager;
import android.webkit.ConsoleMessage;
import android.webkit.DownloadListener;
import android.webkit.MimeTypeMap;
import android.webkit.OpenPeachResourceError;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebBackForwardList;
import android.webkit.WebChromeClient;
import android.webkit.WebHistoryItem;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;
import java.util.WeakHashMap;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** What stands behind one android.webkit.WebView: the framework's own WebViewProvider role, played by a Chromium page. */
final class Page implements Chromium.Events {
    /** ViewConfiguration.SEND_RECURRING_ACCESSIBILITY_EVENTS_INTERVAL_MILLIS, which the SDK hides. */
    private static final long WORDS_EVERY_MILLIS = 100;
    /** How long Chromium on Android waits for a mobile page's answer to a touch (components/input/passthrough_touch_event_queue.h). */
    private static final long TOUCH_ACK_MILLIS = 1000;
    private static final CompletableFuture<JSONObject> NOTHING = CompletableFuture.completedFuture(null);
    private static final Map<WebView, WeakReference<Page>> PAGES = Collections.synchronizedMap(new WeakHashMap<>());
    /** Where shouldInterceptRequest runs: many requests wait for the app at once, as on a phone. */
    private static final ExecutorService REQUESTS = Executors.newCachedThreadPool(task -> {
        Thread thread = new Thread(task, "WebViewRequest");
        thread.setDaemon(true);
        return thread;
    });
    private static volatile boolean cookies = true;

    /** One of the app's own loads, which skips shouldOverrideUrlLoading. */
    private static final class Load {
        final String url;
        Map<String, String> headers = Collections.emptyMap();
        byte[] body;
        WebResourceResponse data;
        String shownAs;

        Load(String url) {
            this.url = url;
        }
    }

    private static final class Entry {
        int id;
        String url;
        String original;
        String title;
    }

    final WebView web;
    final Object access;
    final Settings settings;
    final Bridge bridge = new Bridge(this);
    private final Object viewSide = StandIn.as("android.webkit.WebViewProvider$ViewDelegate", new PageView(this));
    private final Object scrollSide = StandIn.as("android.webkit.WebViewProvider$ScrollDelegate", new PageView(this));
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Chromium chromium = Chromium.get();
    private final List<Runnable> queued = new ArrayList<>();
    private final Map<String, Request> requests = new ConcurrentHashMap<>();
    private final Map<String, String> refusals = new ConcurrentHashMap<>();
    private final Map<Integer, String> frames = new ConcurrentHashMap<>();
    private final Map<String, Integer> ownWorlds = new ConcurrentHashMap<>();
    private CompletableFuture<JSONObject> input = CompletableFuture.completedFuture(null);
    /** Whether the last input was a finger's move. */
    private volatile boolean moved;
    private volatile String session;
    private volatile String mainFrame;
    private volatile Load expected;

    // Everything below belongs to the main thread.
    private WebViewClient client;
    private WebChromeClient chrome;
    private DownloadListener downloads;
    private String url;
    private String shownAs;
    private String title = "";
    private int progress = 100;
    private boolean started;
    private boolean committed;
    private List<Entry> history = new ArrayList<>();
    private int historyAt = -1;
    private JSONObject observed = new JSONObject();
    private Pull pull;
    private int background = Color.WHITE;
    private Bitmap picture;
    private String lastCast = "";
    private boolean casting;
    private boolean paused;
    private boolean capturing;
    private int captures;
    private boolean reading;
    private boolean readAgain;
    private boolean again;
    private boolean destroyed;
    private final List<Runnable> whenDrawn = new ArrayList<>();
    /** Those the capture under way will answer. */
    private final List<Runnable> whenCaptured = new ArrayList<>();
    private String metrics = "";
    private String fontScript = "";
    private Words words = new Words(this, Collections.emptyList(), null, null);

    static Page of(WebView view) {
        WeakReference<Page> page = PAGES.get(view);
        Page found = page == null ? null : page.get();
        if (found == null) throw new IllegalStateException("the WebView has no page");
        return found;
    }

    static void acceptCookies(boolean accept) {
        cookies = accept;
        for (WeakReference<Page> each : new ArrayList<>(PAGES.values())) {
            Page page = each.get();
            if (page != null) page.send("Emulation.setDocumentCookieDisabled", json("disabled", !accept));
        }
    }

    Page(WebView web, Object access) {
        this.web = web;
        this.access = access;
        settings = new Settings(web.getContext(), userAgent(web.getContext(), chromium.version()));
        PAGES.put(web, new WeakReference<>(this));
    }

    /** https://developer.chrome.com/docs/multidevice/user-agent#webview_user_agent */
    static String userAgent(Context context, String version) {
        boolean phone = context.getResources().getConfiguration().smallestScreenWidthDp < 600;
        return "Mozilla/5.0 (Linux; Android " + Build.VERSION.RELEASE + "; " + Build.MODEL + " Build/" + Build.ID + "; wv) AppleWebKit/537.36 "
            + "(KHTML, like Gecko) Version/4.0 Chrome/" + version + (phone ? " Mobile" : "") + " Safari/537.36";
    }

    static JSONObject json(Object... pairs) {
        try {
            JSONObject made = new JSONObject();
            for (int at = 0; at < pairs.length; at += 2) made.put((String) pairs[at], pairs[at + 1]);
            return made;
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    float density() {
        return chromium.density();
    }

    // Commands wait until the page exists, in order.

    CompletableFuture<JSONObject> send(String method, Object... pairs) {
        return send(method, json(pairs));
    }

    CompletableFuture<JSONObject> send(String method, JSONObject params) {
        synchronized (queued) {
            if (session != null) return chromium.send(session, method, params);
            CompletableFuture<JSONObject> later = new CompletableFuture<>();
            queued.add(() -> chromium.send(session, method, params).whenComplete((result, failed) -> {
                if (failed == null) later.complete(result);
                else later.completeExceptionally(failed);
            }));
            return later;
        }
    }

    private void attach(String attached) {
        chromium.send(attached, "Page.enable", json());
        chromium.send(attached, "Page.getFrameTree", json()).thenAccept(tree -> {
            mainFrame = tree.optJSONObject("frameTree").optJSONObject("frame").optString("id");
            synchronized (queued) {
                session = attached;
                watch(attached);
                chromium.send(attached, "Emulation.setTouchEmulationEnabled", json("enabled", true, "maxTouchPoints", 5));
                chromium.send(attached, "Emulation.setScrollbarsHidden", json("hidden", true));
                chromium.send(attached, "Emulation.setDocumentCookieDisabled", json("disabled", !cookies));
                chromium.send(attached, "Runtime.addBinding", json("name", "__openpeachObserved", "executionContextName", Bridge.WORLD));
                chromium.send(attached, "Runtime.addBinding", json("name", "__openpeachPost"));
                chromium.send(attached, "Page.addScriptToEvaluateOnNewDocument", json("source", Bridge.script("webview-observer.js"), "worldName", Bridge.WORLD));
                for (Runnable command : queued) command.run();
                queued.clear();
            }
        });
    }

    /** Sees every request of a page or worker before Chromium makes it. */
    private void watch(String of) {
        chromium.send(of, "Runtime.enable", json());
        chromium.send(of, "Network.enable", json());
        chromium.send(of, "Fetch.enable", json("patterns", new JSONArray().put(json("urlPattern", "*"))));
        try {
            chromium.send(of, "Target.setAutoAttach", Chromium.autoAttach());
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
        chromium.send(of, "Runtime.runIfWaitingForDebugger", json());
    }

    <T> T onUi(Callable<T> asks) throws Exception {
        CompletableFuture<T> said = new CompletableFuture<>();
        ui.post(() -> {
            try {
                said.complete(asks.call());
            } catch (Throwable failed) {
                said.completeExceptionally(failed);
                throw new IllegalStateException(failed);
            }
        });
        return said.get();
    }

    void post(Runnable task) {
        ui.post(() -> {
            if (!destroyed) task.run();
        });
    }

    // What Chromium says.

    @Override
    public void on(String from, String method, JSONObject params) throws Exception {
        switch (method) {
            case "Fetch.requestPaused": REQUESTS.execute(() -> answer(from, params)); break;
            case "Target.attachedToTarget":
                chromium.listen(params.getString("sessionId"), this);
                watch(params.getString("sessionId"));
                break;
            case "openpeach.opened":
                // Page.windowOpen has the address; the app decides which view shows it.
                chromium.send(null, "Target.closeTarget", json("targetId", params.getJSONObject("targetInfo").getString("targetId")));
                break;
            case "Page.windowOpen": post(() -> opens(params.optString("url"), params.optBoolean("userGesture"))); break;
            case "Page.frameRequestedNavigation": REQUESTS.execute(() -> requested(params)); break;
            case "Page.frameNavigated": navigated(params.getJSONObject("frame")); break;
            case "Page.navigatedWithinDocument":
                if (params.getString("frameId").equals(mainFrame)) {
                    String moved = Addresses.toAndroid(params.getString("url"));
                    post(() -> {
                        url = moved;
                        shownAs = null;
                        remember(() -> client().doUpdateVisitedHistory(web, moved, false));
                    });
                }
                break;
            case "Page.frameStartedLoading": if (params.getString("frameId").equals(mainFrame)) post(() -> progresses(10)); break;
            // Half way is Chromium's own value for a parsed document whose pictures still load.
            case "Page.domContentEventFired": post(() -> progresses(Math.max(progress, 50))); break;
            case "Page.frameStoppedLoading": if (params.getString("frameId").equals(mainFrame)) post(this::finished); break;
            case "Page.screencastFrame":
                chromium.send(from, "Page.screencastFrameAck", json("sessionId", params.getInt("sessionId")));
                String look = params.getString("data");
                post(() -> {
                    if (look.equals(lastCast)) return;
                    lastCast = look;
                    capture();
                });
                break;
            case "Page.javascriptDialogOpening": post(() -> Dialogs.show(this, chrome, params)); break;
            case "Runtime.executionContextCreated": {
                JSONObject context = params.getJSONObject("context");
                JSONObject about = context.optJSONObject("auxData");
                if (about == null) break;
                int id = context.getInt("id");
                frames.put(id, about.optString("frameId"));
                if (context.optString("name").equals(Bridge.WORLD)) ownWorlds.put(about.optString("frameId"), id);
                break;
            }
            case "Runtime.executionContextDestroyed": frames.remove(params.getInt("executionContextId")); break;
            case "Runtime.bindingCalled": {
                int context = params.getInt("executionContextId");
                String frame = frames.get(context);
                JSONObject said = new JSONObject(params.getString("payload"));
                if (said.has("font")) REQUESTS.execute(() -> sendFont(from, context, said.optString("font"), said.optString("words")));
                else if (said.has("pull")) post(() -> pull().moved(said.optJSONObject("pull")));
                else if (params.getString("name").equals("__openpeachObserved")) post(() -> observes(said));
                else post(() -> bridge.heard(said, frame, mainFrame != null && mainFrame.equals(frame)));
                break;
            }
            case "Debugger.paused": bridge.call(from, params); break;
            case "Runtime.consoleAPICalled": post(() -> consoleSaid(params)); break;
            case "Runtime.exceptionThrown": {
                JSONObject details = params.getJSONObject("exceptionDetails");
                JSONObject thrown = details.optJSONObject("exception");
                String words = thrown == null ? details.optString("text") : details.optString("text") + " " + thrown.optString("description").split("\n")[0];
                post(() -> logs(words, details.optString("url"), details.optInt("lineNumber") + 1, ConsoleMessage.MessageLevel.ERROR));
                break;
            }
            case "Network.responseReceived": REQUESTS.execute(() -> responded(params)); break;
            case "Network.loadingFailed": failed(params); break;
            case "Network.loadingFinished": requests.remove(params.getString("requestId")); break;
            case "Browser.downloadWillBegin":
                if (frames.containsValue(params.optString("frameId"))) {
                    post(() -> {
                        if (downloads != null) downloads.onDownloadStart(params.optString("url"), settings.getUserAgentString(), "", MimeTypeMap.getSingleton()
                            .getMimeTypeFromExtension(MimeTypeMap.getFileExtensionFromUrl(params.optString("suggestedFilename"))), -1);
                    });
                }
                break;
            case "Inspector.targetCrashed": post(this::crashed); break;
            default:
        }
    }

    private WebViewClient client() {
        return client == null ? NoClient.ONLY : client;
    }

    /** "If a WebViewClient is not provided, by default WebView will ask Activity Manager to choose the proper handler." */
    private static final class NoClient extends WebViewClient {
        static final NoClient ONLY = new NoClient();

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            try {
                view.getContext().startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()).addCategory(Intent.CATEGORY_BROWSABLE)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                return true;
            } catch (ActivityNotFoundException nobody) {
                return false;
            }
        }
    }

    private void navigated(JSONObject frame) {
        if (frame.has("parentId")) return;
        String at = frame.optString("unreachableUrl");
        String now = Addresses.toAndroid((at.isEmpty() ? frame.optString("url") : at) + frame.optString("urlFragment"));
        post(() -> {
            // A page the app gave as data keeps its base address for the client and shows the history address.
            boolean reloads = now.equals(url);
            url = now;
            title = "";
            started = true;
            committed = true;
            client().onPageStarted(web, now, null);
            remember(() -> client().doUpdateVisitedHistory(web, now, reloads));
            whenDrawn.add(() -> client().onPageCommitVisible(web, now));
            // Chromium never answers for a page that a new one replaced meanwhile.
            capturing = false;
            resize();
            capture();
        });
    }

    private void remember(Runnable then) {
        send("Page.getNavigationHistory").whenComplete((all, failed) -> post(() -> {
            if (all != null) {
                List<Entry> entries = new ArrayList<>();
                JSONArray listed = all.optJSONArray("entries");
                int at = all.optInt("currentIndex");
                for (int index = 0; index < listed.length(); index++) {
                    JSONObject each = listed.optJSONObject(index);
                    // The blank page every window begins with isn't one the app opened.
                    if (index == 0 && listed.length() > 1 && each.optString("url").equals("about:blank")) {
                        at--;
                        continue;
                    }
                    Entry entry = new Entry();
                    entry.id = each.optInt("id");
                    entry.url = Addresses.toAndroid(each.optString("url"));
                    entry.original = Addresses.toAndroid(each.optString("userTypedURL"));
                    entry.title = each.optString("title");
                    entries.add(entry);
                }
                history = entries;
                historyAt = at;
            }
            then.run();
        }));
    }

    private void progresses(int now) {
        progress = now;
        if (chrome != null) chrome.onProgressChanged(web, now);
    }

    private void finished() {
        if (!started) return;
        progresses(100);
        started = false;
        client().onPageFinished(web, url);
    }

    private void observes(JSONObject now) {
        JSONObject before = observed;
        observed = now;
        String named = now.optString("title");
        if (!named.equals(title)) {
            title = named;
            if (chrome != null) chrome.onReceivedTitle(web, named);
        }
        int x = Math.round((float) now.optDouble("x") * density());
        int y = Math.round((float) now.optDouble("y") * density());
        if (web.getScrollX() != x || web.getScrollY() != y) access("super_scrollTo", new Class<?>[] {int.class, int.class}, x, y);
        if (before.optInt("natural") != now.optInt("natural") && wraps()) web.requestLayout();
        if (now.optBoolean("editable") && !before.optBoolean("editable") && web.hasFocus()) {
            InputMethodManager keyboard = web.getContext().getSystemService(InputMethodManager.class);
            keyboard.restartInput(web);
            keyboard.showSoftInput(web, 0);
        }
    }

    private boolean wraps() {
        ViewGroup.LayoutParams wanted = web.getLayoutParams();
        return wanted != null && (wanted.height == ViewGroup.LayoutParams.WRAP_CONTENT || web.getHeight() == 0);
    }

    Object access(String name, Class<?>[] types, Object... args) {
        try {
            return access.getClass().getMethod(name, types).invoke(access, args);
        } catch (ReflectiveOperationException failed) {
            throw new IllegalStateException(failed);
        }
    }

    private void crashed() {
        boolean handled = Build.VERSION.SDK_INT >= 26 && client().onRenderProcessGone(web, new RenderProcessGoneDetail() {
            @Override
            public boolean didCrash() {
                return true;
            }

            @Override
            public int rendererPriorityAtExit() {
                return WebView.RENDERER_PRIORITY_IMPORTANT;
            }
        });
        // "The default behavior is to crash the application."
        if (!handled) throw new IllegalStateException("A WebView's Chromium process ended and the app's WebViewClient didn't handle it");
    }

    private void consoleSaid(JSONObject said) {
        StringBuilder words = new StringBuilder();
        JSONArray args = said.optJSONArray("args");
        for (int at = 0; at < args.length(); at++) {
            JSONObject arg = args.optJSONObject(at);
            words.append(at == 0 ? "" : " ").append(arg.has("value") ? arg.opt("value") : arg.optString("description", arg.optString("type")));
        }
        JSONObject trace = said.optJSONObject("stackTrace");
        JSONObject top = trace == null || trace.optJSONArray("callFrames").length() == 0 ? json() : trace.optJSONArray("callFrames").optJSONObject(0);
        ConsoleMessage.MessageLevel level;
        switch (said.optString("type")) {
            case "error": case "assert": level = ConsoleMessage.MessageLevel.ERROR; break;
            case "warning": level = ConsoleMessage.MessageLevel.WARNING; break;
            case "debug": level = ConsoleMessage.MessageLevel.TIP; break;
            default: level = ConsoleMessage.MessageLevel.LOG;
        }
        logs(words.toString(), top.optString("url"), top.optInt("lineNumber") + 1, level);
    }

    private void logs(String words, String source, int line, ConsoleMessage.MessageLevel level) {
        String from = Addresses.toAndroid(source);
        if (chrome != null && chrome.onConsoleMessage(new ConsoleMessage(words, from, line, level))) return;
        Log.println(level == ConsoleMessage.MessageLevel.ERROR ? Log.ERROR : Log.INFO, "chromium", "[" + level + ":CONSOLE(" + line + ")] \"" + words + "\", source: " + from);
    }

    // Requests: the app answers first, then the parts of Android a page may read, then the network.

    private static final class Request implements WebResourceRequest {
        final Uri url;
        final boolean main;
        final boolean redirect;
        final boolean gesture;
        final String method;
        final Map<String, String> headers = new HashMap<>();

        Request(String url, boolean main, boolean redirect, boolean gesture, String method, JSONObject headers) {
            this.url = Uri.parse(url);
            this.main = main;
            this.redirect = redirect;
            this.gesture = gesture;
            this.method = method;
            if (headers == null) return;
            for (Iterator<String> names = headers.keys(); names.hasNext(); ) {
                String name = names.next();
                this.headers.put(name, Addresses.toAndroid(headers.optString(name)));
            }
        }

        @Override public Uri getUrl() { return url; }
        @Override public boolean isForMainFrame() { return main; }
        @Override public boolean isRedirect() { return redirect; }
        @Override public boolean hasGesture() { return gesture; }
        @Override public String getMethod() { return method; }
        @Override public Map<String, String> getRequestHeaders() { return headers; }
    }

    private boolean overrides(Request request) throws Exception {
        return onUi(() -> !destroyed && client().shouldOverrideUrlLoading(web, request));
    }

    private void answer(String from, JSONObject paused) {
        String id = paused.optString("requestId");
        try {
            JSONObject asked = paused.getJSONObject("request");
            String type = paused.optString("resourceType");
            boolean main = type.equals("Document") && paused.optString("frameId").equals(mainFrame);
            boolean redirect = paused.has("redirectedRequestId");
            String at = Addresses.toAndroid(asked.getString("url")) + asked.optString("urlFragment").replaceFirst("^(?!$|#)", "#");
            Request request = new Request(at.replaceFirst("#.*$", ""), main, redirect, false, asked.getString("method"), asked.optJSONObject("headers"));
            String network = paused.optString("networkId", id);
            requests.put(network, request);

            Load load = null;
            if (main && !redirect) {
                load = expected;
                expected = null;
            }
            if (main && load == null && request.method.equals("GET") && overrides(request)) {
                chromium.send(from, "Fetch.failRequest", json("requestId", id, "errorReason", "Aborted"));
                return;
            }
            post(() -> client().onLoadResource(web, at));
            WebResourceResponse found = load != null && load.data != null ? load.data : client().shouldInterceptRequest(web, request);
            if (found == null) found = builtIn(request);
            if (found != null) {
                fulfill(from, id, request, found);
                return;
            }
            String scheme = request.url.getScheme();
            if (!"http".equals(scheme) && !"https".equals(scheme)) {
                refusals.put(network, "net::ERR_UNKNOWN_URL_SCHEME");
                chromium.send(from, "Fetch.failRequest", json("requestId", id, "errorReason", "Failed"));
                return;
            }
            boolean picture = type.equals("Image");
            if (settings.getBlockNetworkLoads() || picture && (settings.getBlockNetworkImage() || !settings.getLoadsImagesAutomatically())) {
                chromium.send(from, "Fetch.failRequest", json("requestId", id, "errorReason", "BlockedByClient"));
                return;
            }
            JSONObject go = json("requestId", id);
            Map<String, String> headers = new HashMap<>();
            JSONObject given = asked.getJSONObject("headers");
            for (Iterator<String> names = given.keys(); names.hasNext(); ) {
                String name = names.next();
                if (cookies || !name.equalsIgnoreCase("cookie")) headers.put(name, given.getString(name));
            }
            if (load != null) headers.putAll(load.headers);
            if (load != null && load.body != null) {
                headers.put("Content-Type", "application/x-www-form-urlencoded");
                go.put("method", "POST").put("postData", Base64.encodeToString(load.body, Base64.NO_WRAP));
            }
            go.put("headers", list(headers));
            chromium.send(from, "Fetch.continueRequest", go);
        } catch (Throwable failed) {
            Log.e(StandIn.LOG, "A page's request failed", failed);
            chromium.send(from, "Fetch.failRequest", json("requestId", id, "errorReason", "Failed"));
        }
    }

    private static JSONArray list(Map<String, String> headers) {
        JSONArray listed = new JSONArray();
        for (Map.Entry<String, String> header : headers.entrySet()) listed.put(json("name", header.getKey(), "value", header.getValue()));
        return listed;
    }

    private static final String ASSETS = "/android_asset/";
    private static final String RESOURCES = "/android_res/";

    /** The files and content a page may read: the app's assets and resources, and what its settings allow beyond them. */
    private WebResourceResponse builtIn(Request request) {
        Context context = web.getContext();
        String scheme = request.url.getScheme();
        String path = request.url.getPath() == null ? "" : request.url.getPath();
        try {
            if ("content".equals(scheme) && settings.getAllowContentAccess()) {
                String type = context.getContentResolver().getType(request.url);
                return new WebResourceResponse(type, null, context.getContentResolver().openInputStream(request.url));
            }
            if (!"file".equals(scheme)) return null;
            InputStream found;
            if (path.startsWith(ASSETS)) {
                found = context.getAssets().open(path.substring(ASSETS.length()));
            } else if (path.startsWith(RESOURCES)) {
                String[] parts = path.substring(RESOURCES.length()).split("[/.]");
                int id = context.getResources().getIdentifier(parts[1], parts[0].replaceFirst("-.*$", ""), context.getPackageName());
                if (id == 0) throw new FileNotFoundException(path);
                found = context.getResources().openRawResource(id);
            } else {
                File file = new File(path).getCanonicalFile();
                if (!settings.getAllowFileAccess() || !isApps(context, file)) throw new SecurityException(path);
                found = new FileInputStream(file);
            }
            return new WebResourceResponse(MimeTypeMap.getSingleton().getMimeTypeFromExtension(MimeTypeMap.getFileExtensionFromUrl(path)), null, found);
        } catch (IOException | SecurityException refused) {
            Log.w("chromium", "A page can't read " + request.url + ": " + refused);
            return new WebResourceResponse(null, null, null);
        }
    }

    /** On a phone an app reaches its own storage and the shared one; here only the first exists. */
    private static boolean isApps(Context context, File file) throws IOException {
        List<File> own = new ArrayList<>();
        own.add(new File(context.getApplicationInfo().dataDir));
        own.add(context.getCacheDir());
        own.add(context.getFilesDir());
        Collections.addAll(own, context.getExternalFilesDirs(null));
        Collections.addAll(own, context.getExternalCacheDirs());
        for (File folder : own) {
            if (folder != null && file.toPath().startsWith(folder.getCanonicalFile().toPath())) return true;
        }
        return false;
    }

    private void fulfill(String from, String id, Request request, WebResourceResponse found) throws IOException {
        InputStream data = found.getData();
        String scheme = request.url.getScheme();
        if (data == null && found.getStatusCode() == 0) {
            if ("file".equals(scheme)) {
                chromium.send(from, "Fetch.failRequest", json("requestId", id, "errorReason", "AccessDenied"));
                return;
            }
            // android_webview's AwWebResourceInterceptResponse answers a missing stream with 404.
            found.setStatusCodeAndReasonPhrase(404, "Not Found");
        }
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        if (data != null) {
            try (InputStream in = data) {
                byte[] chunk = new byte[1 << 16];
                for (int count; (count = in.read(chunk)) >= 0; ) body.write(chunk, 0, count);
            }
        }
        byte[] bytes = body.toByteArray();
        String at = request.url.toString();
        Map<String, String> headers = new HashMap<>();
        if (found.getResponseHeaders() != null) {
            for (Map.Entry<String, String> header : found.getResponseHeaders().entrySet()) {
                boolean policy = header.getKey().equalsIgnoreCase("content-security-policy");
                headers.put(header.getKey(), policy ? Addresses.policy(header.getValue(), at) : header.getValue());
            }
        }
        String type = found.getMimeType();
        if (type != null && !type.isEmpty()) headers.put("Content-Type", type + (found.getEncoding() == null ? "" : "; charset=" + found.getEncoding()));
        if ("text/html".equals(type)) {
            String charset = found.getEncoding() == null || !Charset.isSupported(found.getEncoding()) ? "ISO-8859-1" : found.getEncoding();
            bytes = Addresses.policyInPage(new String(bytes, charset), at).getBytes(charset);
        }
        JSONObject answer = json("requestId", id, "responseCode", found.getStatusCode() == 0 ? 200 : found.getStatusCode(), "responseHeaders", list(headers),
            "body", Base64.encodeToString(bytes, Base64.NO_WRAP));
        if (found.getReasonPhrase() != null && !found.getReasonPhrase().isEmpty()) {
            try {
                answer.put("responsePhrase", found.getReasonPhrase());
            } catch (JSONException impossible) {
                throw new IllegalStateException(impossible);
            }
        }
        chromium.send(from, "Fetch.fulfillRequest", answer);
    }

    private void responded(JSONObject params) {
        Request request = requests.get(params.optString("requestId"));
        JSONObject response = params.optJSONObject("response");
        int status = response == null ? 0 : response.optInt("status");
        if (request == null || status < 400) return;
        Request heard = new Request("", false, false, false, "", response.optJSONObject("headers"));
        String reason = response.optString("statusText");
        WebResourceResponse said = new WebResourceResponse(response.optString("mimeType"), response.optString("charset"), status,
            reason.isEmpty() ? "Error" : reason, heard.headers, new ByteArrayInputStream(new byte[0]));
        post(() -> client().onReceivedHttpError(web, request, said));
    }

    private void failed(JSONObject params) {
        String id = params.optString("requestId");
        Request request = requests.remove(id);
        String refused = refusals.remove(id);
        if (request == null || params.optBoolean("canceled") && refused == null) return;
        String why = refused == null ? params.optString("errorText") : refused;
        post(() -> client().onReceivedError(web, request, new OpenPeachResourceError(errorCode(why), why)));
    }

    /** android_webview's ErrorCodeConversionHelper, for the errors a gate and a parser can give. */
    private static int errorCode(String why) {
        switch (why.replaceFirst("^net::ERR_", "")) {
            case "NAME_NOT_RESOLVED": case "NAME_RESOLUTION_FAILED": case "ADDRESS_UNREACHABLE": return WebViewClient.ERROR_HOST_LOOKUP;
            case "UNKNOWN_URL_SCHEME": case "DISALLOWED_URL_SCHEME": return WebViewClient.ERROR_UNSUPPORTED_SCHEME;
            case "TUNNEL_CONNECTION_FAILED": case "PROXY_CONNECTION_FAILED": case "CONNECTION_REFUSED": case "CONNECTION_FAILED":
            case "CONNECTION_RESET": case "CONNECTION_CLOSED": case "INTERNET_DISCONNECTED": return WebViewClient.ERROR_CONNECT;
            case "CONNECTION_TIMED_OUT": case "TIMED_OUT": return WebViewClient.ERROR_TIMEOUT;
            case "TOO_MANY_REDIRECTS": return WebViewClient.ERROR_REDIRECT_LOOP;
            case "INVALID_URL": return WebViewClient.ERROR_BAD_URL;
            case "FILE_NOT_FOUND": return WebViewClient.ERROR_FILE_NOT_FOUND;
            case "SSL_PROTOCOL_ERROR": return WebViewClient.ERROR_FAILED_SSL_HANDSHAKE;
            default: return WebViewClient.ERROR_UNKNOWN;
        }
    }

    /** Chromium gives up on schemes it doesn't know before any request, so their pages are opened at their own address here. */
    private void requested(JSONObject params) {
        String asked = params.optString("url");
        String frame = params.optString("frameId");
        if (!Addresses.isApps(asked)) return;
        try {
            Request request = new Request(asked, frame.equals(mainFrame), false, false, "GET", null);
            if (overrides(request)) return;
            if (request.main) expected = new Load(asked);
            chromium.send(session, "Page.navigate", json("url", Addresses.toChromium(asked), "frameId", frame));
        } catch (Exception failed) {
            Log.e(StandIn.LOG, "A page's navigation failed", failed);
        }
    }

    private void opens(String asked, boolean gesture) {
        String at = Addresses.toAndroid(asked);
        if (settings.supportMultipleWindows()) {
            if (chrome == null) return;
            WebView.WebViewTransport transport = web.new WebViewTransport();
            Handler sent = new Handler(Looper.getMainLooper(), message -> {
                WebView shown = ((WebView.WebViewTransport) message.obj).getWebView();
                if (shown != null && !at.isEmpty()) shown.loadUrl(at);
                return true;
            });
            Message result = sent.obtainMessage(0, transport);
            chrome.onCreateWindow(web, false, gesture, result);
        } else if (!client().shouldOverrideUrlLoading(web, new Request(at, true, false, gesture, "GET", null))) {
            loadUrl(at);
        }
    }

    // Pixels.

    /** Asks for the page as it is now. A change during a capture starts another one, so the last look always arrives. */
    void capture() {
        if (capturing) {
            again = true;
            return;
        }
        capturing = true;
        again = false;
        int number = ++captures;
        whenCaptured.addAll(whenDrawn);
        whenDrawn.clear();
        send("Page.captureScreenshot", "format", "png", "optimizeForSpeed", true).whenCompleteAsync((shot, failed) -> {
            byte[] png = shot == null ? null : Base64.decode(shot.optString("data"), Base64.DEFAULT);
            Bitmap drawn = png == null ? null : BitmapFactory.decodeByteArray(png, 0, png.length);
            post(() -> {
                if (number != captures) return;
                capturing = false;
                resize();
                if (drawn == null) {
                    Log.w(StandIn.LOG, "A page gave no picture", failed);
                } else {
                    picture = drawn;
                    web.invalidate();
                }
                List<Runnable> waiting = new ArrayList<>(whenCaptured);
                whenCaptured.clear();
                for (Runnable each : waiting) each.run();
                if (again || !whenDrawn.isEmpty()) capture();
                read();
            });
        }, REQUESTS);
    }

    /** Reads the page's words after a picture, one reading at a time and no more often than Android tells services of changes. */
    private void read() {
        readAgain = reading;
        if (reading) return;
        reading = true;
        Integer world = mainFrame == null ? null : ownWorlds.get(mainFrame);
        CompletableFuture<JSONArray> scrolled = world == null ? CompletableFuture.completedFuture(new JSONArray())
            : send("Runtime.evaluate", "contextId", world, "expression", "self.__openpeachScrolled?.() ?? []", "returnByValue", true)
                .handle((said, gone) -> said == null || said.optJSONObject("result").optJSONArray("value") == null ? new JSONArray() : said.optJSONObject("result").optJSONArray("value"));
        CompletableFuture<JSONObject> places = send("DOMSnapshot.captureSnapshot", "computedStyles", new JSONArray());
        send("Page.getFrameTree").thenCompose(all -> {
            List<CompletableFuture<JSONObject>> asked = new ArrayList<>();
            ask(all.optJSONObject("frameTree"), asked);
            return CompletableFuture.allOf(asked.toArray(new CompletableFuture<?>[0])).thenApply(done -> {
                List<JSONObject> trees = new ArrayList<>();
                for (CompletableFuture<JSONObject> each : asked) trees.add(each.join());
                return trees;
            });
        }).thenCombine(places, (trees, placed) -> new Words(this, trees, placed, scrolled.join())).whenComplete((read, failed) -> post(() -> {
            ui.postDelayed(() -> {
                reading = false;
                if (readAgain) read();
            }, WORDS_EVERY_MILLIS);
            // A page that moved on meanwhile is read again after its next picture.
            if (read == null || read.says(words)) return;
            words = read;
            Words.changed();
        }));
    }

    private void ask(JSONObject tree, List<CompletableFuture<JSONObject>> asked) {
        asked.add(send("Accessibility.getFullAXTree", "frameId", tree.optJSONObject("frame").optString("id")));
        JSONArray below = tree.optJSONArray("childFrames");
        for (int at = 0; below != null && at < below.length(); at++) ask(below.optJSONObject(at), asked);
    }

    Words words() {
        return words;
    }

    Pull pull() {
        if (pull == null) pull = new Pull(this);
        return pull;
    }

    Bitmap picture() {
        return picture;
    }

    int background() {
        return background;
    }

    /** Chromium reports each new look while the view is on screen. */
    void shows(boolean on) {
        boolean wanted = on && !paused && !destroyed;
        if (wanted == casting) return;
        casting = wanted;
        lastCast = "";
        if (wanted) watch();
        else send("Page.stopScreencast");
    }

    /** Between two documents a page has no active frame for a moment, and Chromium refuses to report its looks (PageHandler::AssureTopLevelActiveFrame). */
    private void watch() {
        send("Page.startScreencast", "format", "png", "everyNthFrame", 1).whenComplete((done, failed) -> {
            if (failed == null) return;
            if (!String.valueOf(failed.getMessage()).contains("Not attached to an active page")) Log.w(StandIn.LOG, "A page's changes can't be seen", failed);
            else web.postOnAnimation(() -> {
                if (casting) watch();
            });
        });
    }

    /** The page's window in the view's own pixels. */
    void resize() {
        // At a picture's end Chromium gives the window back the size it had at its beginning (PageHandler::ScreenshotCaptured),
        // so a new size waits for that.
        if (capturing) return;
        JSONObject wanted = json("width", Math.max(1, web.getWidth()), "height", Math.max(1, web.getHeight()), "deviceScaleFactor", 1, "mobile", false,
            // Without a wide viewport a WebView lays pages out at its own width, whatever their viewport tag says.
            "viewportMeta", settings.getUseWideViewPort() ? "enable" : "default", "scrollbarType", "overlay",
            "screenWidth", Math.round(web.getResources().getDisplayMetrics().widthPixels / density()),
            "screenHeight", Math.round(web.getResources().getDisplayMetrics().heightPixels / density()),
            "screenOrientation", json("type", web.getResources().getConfiguration().orientation == 2 ? "landscapePrimary" : "portraitPrimary", "angle", 0));
        if (wanted.toString().equals(metrics)) return;
        metrics = wanted.toString();
        send("Emulation.setDeviceMetricsOverride", wanted);
        capture();
    }

    JSONObject observed() {
        return observed;
    }

    // android.webkit.WebViewProvider, by name.

    public void init(Map<String, Object> interfaces, boolean isPrivate) {
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);
        web.setClickable(true);
        web.setWillNotDraw(false);
        if (interfaces != null) {
            for (Map.Entry<String, Object> each : interfaces.entrySet()) addJavascriptInterface(each.getValue(), each.getKey());
        }
        chromium.open(this).whenComplete((made, failed) -> {
            if (failed == null) attach(made);
            else Log.e(StandIn.LOG, "A WebView got no page", failed);
        });
    }

    public Object getViewDelegate() {
        return viewSide;
    }

    public Object getScrollDelegate() {
        return scrollSide;
    }

    public WebSettings getSettings() {
        return settings;
    }

    private void navigate(Load load) {
        applySettings();
        resize();
        shownAs = load.shownAs;
        expected = load;
        progresses(Math.min(progress, 10));
        send("Page.navigate", "url", Addresses.toChromium(load.url)).whenComplete((done, failed) -> {
            String why = failed != null ? failed.getMessage() : done.optString("errorText");
            if (failed != null) Log.w(StandIn.LOG, load.url + " can't be opened: " + why);
        });
    }

    private void applySettings() {
        send("Emulation.setScriptExecutionDisabled", "value", !settings.getJavaScriptEnabled());
        String version = chromium.version();
        String major = version.split("\\.")[0];
        boolean phone = web.getResources().getConfiguration().smallestScreenWidthDp < 600;
        JSONArray brands = new JSONArray().put(json("brand", "Android WebView", "version", major)).put(json("brand", "Chromium", "version", major));
        JSONArray full = new JSONArray().put(json("brand", "Android WebView", "version", version)).put(json("brand", "Chromium", "version", version));
        send("Emulation.setUserAgentOverride", "userAgent", settings.getUserAgentString(), "platform", "Linux " + System.getProperty("os.arch"),
            "acceptLanguage", web.getResources().getConfiguration().getLocales().toLanguageTags(),
            "userAgentMetadata", json("brands", brands, "fullVersionList", full, "platform", "Android", "platformVersion", Build.VERSION.RELEASE,
                "architecture", "", "model", Build.MODEL, "mobile", phone));
        send("Emulation.setLocaleOverride", "locale", web.getResources().getConfiguration().getLocales().get(0).toLanguageTag());
        send("Emulation.setTimezoneOverride", "timezoneId", TimeZone.getDefault().getID());
        send("Emulation.setEmulatedMedia", "features", new JSONArray().put(json("name", "prefers-color-scheme", "value", isDark() ? "dark" : "light")));
        send("Page.setFontSizes", "fontSizes", json("standard", settings.getDefaultFontSize(), "fixed", settings.getDefaultFixedFontSize()));
        send("Network.setCookieControls", "enableThirdPartyCookieRestriction", !settings.getAcceptThirdPartyCookies());
        String fonts = Fonts.script(web.getResources().getConfiguration().getLocales().get(0), density());
        if (fonts != null && !fonts.equals(fontScript)) {
            fontScript = fonts;
            send("Page.addScriptToEvaluateOnNewDocument", "source", fonts, "worldName", Bridge.WORLD);
        }
        bridge.install();
    }

    /** Answers webview-fonts.js: with a font of the device, or with the page's own font it sent the words of. */
    private void sendFont(String to, int context, String file, String words) {
        try {
            chromium.send(to, "Runtime.evaluate", json("contextId", context, "expression",
                "__openpeachFont(" + JSONObject.quote(file) + ", '" + (words.isEmpty() ? Fonts.bytes(file, density()) : Fonts.ofPage(words, density())) + "')"));
        } catch (IOException unread) {
            Log.w(StandIn.LOG, words.isEmpty() ? "fonts.xml names a font the device's fonts don't have: " + unread.getMessage()
                : "A page's own font can't be read, so its text is drawn as on this computer: " + unread.getMessage());
        }
    }

    /** "If the app's theme is dark, WebView's prefers-color-scheme is dark", for apps that target Android 13 and above. */
    private boolean isDark() {
        if (web.getContext().getApplicationInfo().targetSdkVersion < 33) return false;
        TypedValue light = new TypedValue();
        return web.getContext().getTheme().resolveAttribute(android.R.attr.isLightTheme, light, true) && light.data == 0;
    }

    public void loadUrl(String wanted) {
        loadUrl(wanted, Collections.emptyMap());
    }

    public void loadUrl(String wanted, Map<String, String> headers) {
        if (wanted == null) return;
        if (wanted.startsWith("javascript:")) {
            evaluateJavaScript(Uri.decode(wanted.substring("javascript:".length())), null);
            return;
        }
        Load load = new Load(wanted);
        load.headers = headers == null ? Collections.emptyMap() : headers;
        navigate(load);
    }

    public void postUrl(String wanted, byte[] body) {
        Load load = new Load(wanted);
        load.body = body;
        navigate(load);
    }

    public void loadData(String data, String mime, String encoding) {
        boolean base64 = "base64".equals(encoding);
        navigate(new Load("data:" + (mime == null ? "text/html" : mime) + (base64 ? ";base64" : "") + "," + data));
    }

    public void loadDataWithBaseURL(String base, String data, String mime, String encoding, String historyUrl) {
        String charset = encoding == null || encoding.equals("base64") ? "utf-8" : encoding;
        String type = mime == null ? "text/html" : mime;
        byte[] bytes = data == null ? new byte[0] : data.getBytes(StandardCharsets.UTF_8);
        if (base == null || base.isEmpty() || base.startsWith("about:") || base.startsWith("data:")) {
            Load load = new Load("data:" + type + ";charset=utf-8;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP));
            load.shownAs = historyUrl == null ? "about:blank" : historyUrl;
            navigate(load);
            return;
        }
        Load load = new Load(base);
        load.shownAs = historyUrl == null ? "about:blank" : historyUrl;
        load.data = new WebResourceResponse(type, "utf-8", new ByteArrayInputStream(bytes));
        navigate(load);
    }

    public void evaluateJavaScript(String script, ValueCallback<String> callback) {
        bridge.whenFree(() -> send("Runtime.evaluate", "expression", script, "returnByValue", true).whenComplete((said, failed) -> {
            if (callback == null) return;
            JSONObject result = said == null || said.has("exceptionDetails") ? null : said.optJSONObject("result");
            String words = result == null || !result.has("value") ? "null" : Bridge.toJson(result.opt("value"));
            post(() -> callback.onReceiveValue(words));
        }));
    }

    public void insertVisualStateCallback(long id, WebView.VisualStateCallback callback) {
        afterNextPicture(() -> callback.onComplete(id));
    }

    void afterNextPicture(Runnable then) {
        whenDrawn.add(then);
        capture();
    }

    public void stopLoading() {
        send("Page.stopLoading");
    }

    public void reload() {
        applySettings();
        expected = new Load(url == null ? "about:blank" : url);
        send("Page.reload");
    }

    public boolean canGoBack() { return canGoBackOrForward(-1); }
    public boolean canGoForward() { return canGoBackOrForward(1); }
    public void goBack() { goBackOrForward(-1); }
    public void goForward() { goBackOrForward(1); }

    public boolean canGoBackOrForward(int steps) {
        return historyAt + steps >= 0 && historyAt + steps < history.size();
    }

    public void goBackOrForward(int steps) {
        if (!canGoBackOrForward(steps)) return;
        Entry there = history.get(historyAt + steps);
        expected = new Load(there.url);
        send("Page.navigateToHistoryEntry", "entryId", there.id);
    }

    public void clearHistory() {
        send("Page.resetNavigationHistory");
        remember(() -> {});
    }

    public WebBackForwardList copyBackForwardList() {
        return new Trail(new ArrayList<>(history), historyAt);
    }

    private static final class Trail extends WebBackForwardList {
        private final List<Entry> entries;
        private final int at;

        Trail(List<Entry> entries, int at) {
            this.entries = entries;
            this.at = at;
        }

        @Override public WebHistoryItem getCurrentItem() { return getItemAtIndex(at); }
        @Override public int getCurrentIndex() { return at; }
        @Override public int getSize() { return entries.size(); }
        @Override protected WebBackForwardList clone() { return new Trail(entries, at); }

        @Override
        public WebHistoryItem getItemAtIndex(int index) {
            return index < 0 || index >= entries.size() ? null : new Visited(entries.get(index));
        }
    }

    private static final class Visited extends WebHistoryItem {
        private final Entry entry;

        Visited(Entry entry) {
            this.entry = entry;
        }

        @Override public String getUrl() { return entry.url; }
        @Override public String getOriginalUrl() { return entry.original; }
        @Override public String getTitle() { return entry.title; }
        @Override public Bitmap getFavicon() { return null; }
        @Override protected WebHistoryItem clone() { return new Visited(entry); }
    }

    public String getUrl() { return shownAs != null && committed ? shownAs : url; }
    public String getOriginalUrl() { return historyAt >= 0 && historyAt < history.size() ? history.get(historyAt).original : url; }
    public String getTitle() { return title.isEmpty() ? getUrl() : title; }
    public int getProgress() { return progress; }
    public int getContentHeight() { return observed.optInt("height"); }
    public int getContentWidth() { return observed.optInt("width"); }
    public float getScale() { return density(); }
    public boolean isPaused() { return paused; }
    public boolean isPrivateBrowsingEnabled() { return false; }

    public void onPause() {
        paused = true;
        shows(false);
    }

    public void onResume() {
        paused = false;
        shows(web.isShown());
        capture();
    }

    public void destroy() {
        if (destroyed) return;
        shows(false);
        destroyed = true;
        PAGES.remove(web);
        send("Page.stopLoading").whenComplete((done, failed) -> chromium.close(session));
    }

    public void clearCache(boolean files) { send("Network.clearBrowserCache"); }
    public void clearView() { loadUrl("about:blank"); }
    public void freeMemory() {}
    public void pauseTimers() {}
    public void resumeTimers() {}
    public void clearFormData() {}
    public void clearSslPreferences() {}
    public void setNetworkAvailable(boolean on) {
        send("Network.emulateNetworkConditions", "offline", !on, "latency", 0, "downloadThroughput", -1, "uploadThroughput", -1);
    }
    public void setWebViewClient(WebViewClient wanted) { client = wanted; }
    public WebViewClient getWebViewClient() { return client == null ? new WebViewClient() : client; }
    public void setWebChromeClient(WebChromeClient wanted) { chrome = wanted; }
    public WebChromeClient getWebChromeClient() { return chrome; }
    public void setDownloadListener(DownloadListener wanted) { downloads = wanted; }
    public void addJavascriptInterface(Object object, String name) { bridge.add(object, name); }
    public void removeJavascriptInterface(String name) { bridge.remove(name); }
    public WebMessagePort[] createWebMessageChannel() { return bridge.channel(); }
    public void postMessageToMainFrame(WebMessage message, Uri target) { bridge.post(message, target); }
    public void setRendererPriorityPolicy(int priority, boolean waived) {}
    public int getRendererRequestedPriority() { return WebView.RENDERER_PRIORITY_IMPORTANT; }

    public boolean pageUp(boolean top) { return scrollBy(top ? -getContentHeight() : -Math.round(web.getHeight() / density() / 2)); }
    public boolean pageDown(boolean bottom) { return scrollBy(bottom ? getContentHeight() : Math.round(web.getHeight() / density() / 2)); }

    private boolean scrollBy(int dp) {
        send("Runtime.evaluate", "expression", "scrollBy(0, " + dp + ")");
        return true;
    }

    void setBackground(int color) {
        background = color;
        send("Emulation.setDefaultBackgroundColorOverride", "color", json("r", Color.red(color), "g", Color.green(color), "b", Color.blue(color),
            "a", Color.alpha(color) / 255.0));
        capture();
    }

    /** Runs a script in OpenPeach's own world of a frame. */
    CompletableFuture<JSONObject> inOwnWorld(String frame, String script) {
        Integer world = ownWorlds.get(frame);
        if (world != null) return send("Runtime.evaluate", "contextId", world, "expression", script);
        Log.w(StandIn.LOG, "The frame a message was for is gone");
        return CompletableFuture.completedFuture(null);
    }

    /**
     * Fingers, the wheel and keys, one after the other: Chromium drops them while a page stands still in a call to the app
     * (WebFrameWidgetImpl::ShouldIgnoreInputEvents), and the page may well make one when it hears of the one before.
     */
    void input(String method, Object... pairs) {
        input(method, json(pairs));
    }

    synchronized void input(String method, JSONObject params) {
        String type = params.optString("type");
        input = input.handle((said, failed) -> type.equals("touchMove")).thenCompose(goesOn -> goesOn ? NOTHING : heard()).handle((said, failed) -> null).thenCompose(before -> {
            moved = type.equals("touchMove");
            CompletableFuture<JSONObject> done = new CompletableFuture<>();
            bridge.whenFree(() -> send(method, params).whenComplete((said, failed) -> done.complete(said)));
            return done.orTimeout(TOUCH_ACK_MILLIS, TimeUnit.MILLISECONDS);
        });
    }

    /**
     * Comes once the page's listeners are done with the last input. Chromium answers before those run that can't refuse it,
     * and they hear of a move with the next frame.
     */
    private CompletableFuture<JSONObject> heard() {
        Integer world = ownWorlds.get(mainFrame);
        if (world == null || !bridge.isCalled()) return NOTHING;
        String script = moved ? "new Promise((done) => requestAnimationFrame(() => setTimeout(done)))" : "new Promise((done) => setTimeout(done))";
        return send("Runtime.evaluate", "contextId", world, "expression", script, "awaitPromise", true).orTimeout(TOUCH_ACK_MILLIS, TimeUnit.MILLISECONDS);
    }

    String mainFrame() {
        return mainFrame;
    }

    CompletableFuture<JSONObject> sendTo(String to, String method, Object... pairs) {
        return chromium.send(to, method, json(pairs));
    }
}
