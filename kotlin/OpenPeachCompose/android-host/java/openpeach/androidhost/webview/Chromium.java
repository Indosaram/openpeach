package openpeach.androidhost.webview;

import android.content.res.Resources;
import android.util.Log;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The Chromium behind every WebView of the app: one headless process of this app's own, driven over a private pipe
 * (no DevTools port is opened) with all of its traffic going through {@link NetworkGate}.
 */
final class Chromium {
    interface Events {
        /** Runs on the thread that reads Chromium's messages, so it must not wait for an answer. */
        void on(String session, String method, JSONObject params) throws Exception;
    }

    private static Chromium running;

    private final OutputStream to;
    private final Map<Integer, CompletableFuture<JSONObject>> waiting = new ConcurrentHashMap<>();
    private final Map<String, Events> sessions = new ConcurrentHashMap<>();
    private final Map<String, CompletableFuture<String>> sessionOfTarget = new ConcurrentHashMap<>();
    private final Map<String, Events> pages = new ConcurrentHashMap<>();
    /** How Skia weighs the edges of letters on Android (SK_GAMMA_EXPONENT and SK_GAMMA_CONTRAST in skia/BUILD.gn). */
    private static final String[] TEXT = {"--text-gamma=1.4", "--text-contrast=0"};

    /** The device's, which every page is zoomed to. */
    private final float density = Resources.getSystem().getDisplayMetrics().density;
    private final String version;
    private int last;

    static boolean isInstalled() {
        return System.getProperty("openpeach.chromium") != null;
    }

    static synchronized Chromium get() {
        if (running == null) {
            if (!isInstalled()) {
                throw new IllegalStateException("A WebView needs Chrome or Chromium on this computer. Install it, or set OPENPEACH_CHROME to its program");
            }
            running = new Chromium(System.getProperty("openpeach.chromium"), new File(System.getProperty("openpeach.chromiumProfile")));
        }
        return running;
    }

    float density() {
        return density;
    }

    /** Chromium's own version, such as 159.0.8154.113. */
    String version() {
        return version;
    }

    private Chromium(String program, File profile) {
        List<String> command = new ArrayList<>();
        // The pipe is file descriptors 3 and 4, which only a shell can hand over from here.
        Collections.addAll(command, "sh", "-c", "exec \"$0\" \"$@\" 3<&0 4>&1 </dev/null >/dev/null 2>/dev/null", program,
            "--headless=new", "--remote-debugging-pipe", "--user-data-dir=" + profile,
            "--no-first-run", "--no-default-browser-check", "--password-store=basic", "--use-mock-keychain",
            "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-extensions",
            // Nothing leaves around the gate: not loopback, QUIC, WebRTC's UDP or the resolver.
            "--proxy-server=http://127.0.0.1:" + NetworkGate.get().port(), "--proxy-bypass-list=<-loopback>", "--disable-quic",
            "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
            // Android's WebView keeps all frames of a page in one process, and has no prompt for local addresses.
            "--disable-site-isolation-trials",
            "--disable-features=IsolateSandboxedIframes,IsolateOrigins,LocalNetworkAccessChecks,Translate,MediaRouter",
            // Every WebView is on screen as far as Chromium knows; Android decides what shows.
            "--disable-renderer-backgrounding", "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows",
            "--disable-lcd-text", TEXT[0], TEXT[1],
            // Chromium hands those two to the processes that draw text on Windows only. It splits this at spaces, whatever the quotes.
            "--renderer-cmd-prefix=/bin/sh -c exec${IFS}\"$0\"${IFS}\"$@\"${IFS}" + String.join("${IFS}", TEXT),
            // Android's WebView leaves the edges of a page's layers hard (OutputSurfaceProviderWebView's allow_antialiasing).
            "--disable-composited-antialiasing",
            // Chromium's windows are whole units, so a unit has to be a pixel: a view is rarely a whole number of dp.
            "--force-device-scale-factor=1",
            // On macOS pages bounce at their ends unless this preference says no, which every word but yes does. The word is the first page as well.
            "-NSScrollViewRubberbanding", "about:blank");
        try {
            // The density is every page's zoom, which lays pages out in pixels as Android's WebView does. Zoom levels are powers
            // of 1.2 (blink::ZoomLevelToZoomFactor), and "x" is the profile itself (PrefService's partition.default_zoom_level).
            JSONObject zoom = new JSONObject().put("x", Math.log(density) / Math.log(1.2));
            Path preferences = new File(profile, "Default/Preferences").toPath();
            Files.createDirectories(preferences.getParent());
            Files.write(preferences, new JSONObject().put("partition", new JSONObject().put("default_zoom_level", zoom)).toString().getBytes(StandardCharsets.UTF_8));
            ProcessBuilder builder = new ProcessBuilder(command);
            // The device's clock is the app's. Pages get theirs from a script, as Chromium lets no library in.
            builder.environment().remove("DYLD_INSERT_LIBRARIES");
            Process process = builder.start();
            to = process.getOutputStream();
            Thread reader = new Thread(() -> read(process.getInputStream()), "openpeach-chromium");
            reader.setDaemon(true);
            reader.start();
            version = send(null, "Browser.getVersion", new JSONObject()).get().getString("product").replaceFirst("^[^/]*/", "");
            // New windows and workers wait until their requests are watched too.
            send(null, "Target.setAutoAttach", autoAttach());
            send(null, "Browser.setDownloadBehavior", new JSONObject().put("behavior", "deny").put("eventsEnabled", true));
        } catch (Exception failed) {
            throw new IllegalStateException("Chromium didn't start: " + program, failed);
        }
    }

    static JSONObject autoAttach() throws JSONException {
        return new JSONObject().put("autoAttach", true).put("waitForDebuggerOnStart", true).put("flatten", true);
    }

    CompletableFuture<JSONObject> send(String session, String method, JSONObject params) {
        CompletableFuture<JSONObject> answer = new CompletableFuture<>();
        try {
            JSONObject message = new JSONObject().put("method", method).put("params", params);
            if (session != null) message.put("sessionId", session);
            synchronized (to) {
                int id = ++last;
                waiting.put(id, answer);
                to.write(message.put("id", id).toString().getBytes(StandardCharsets.UTF_8));
                to.write(0);
                to.flush();
            }
        } catch (Exception failed) {
            answer.completeExceptionally(failed);
        }
        return answer;
    }

    /** Opens a page of its own window, so no page is ever a background tab, and names its session once attached. */
    CompletableFuture<String> open(Events events) {
        try {
            JSONObject blank = new JSONObject().put("url", "about:blank").put("newWindow", true);
            return send(null, "Target.createTarget", blank).thenCompose(made -> {
                String target = made.optString("targetId");
                pages.put(target, events);
                return sessionOf(target).thenApply(session -> {
                    sessions.put(session, events);
                    return session;
                });
            });
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    void listen(String session, Events events) {
        sessions.put(session, events);
    }

    void close(String session) {
        sessions.remove(session);
        for (Map.Entry<String, CompletableFuture<String>> target : sessionOfTarget.entrySet()) {
            if (!session.equals(target.getValue().getNow(null))) continue;
            pages.remove(target.getKey());
            sessionOfTarget.remove(target.getKey());
            try {
                send(null, "Target.closeTarget", new JSONObject().put("targetId", target.getKey()));
            } catch (JSONException impossible) {
                throw new IllegalStateException(impossible);
            }
        }
    }

    private CompletableFuture<String> sessionOf(String target) {
        return sessionOfTarget.computeIfAbsent(target, name -> new CompletableFuture<>());
    }

    private void read(InputStream from) {
        ByteArrayOutputStream message = new ByteArrayOutputStream();
        byte[] chunk = new byte[1 << 16];
        try {
            for (int count; (count = from.read(chunk)) >= 0; ) {
                int start = 0;
                for (int at = 0; at < count; at++) {
                    if (chunk[at] != 0) continue;
                    message.write(chunk, start, at - start);
                    start = at + 1;
                    hear(new JSONObject(new String(message.toByteArray(), StandardCharsets.UTF_8)));
                    message.reset();
                }
                message.write(chunk, start, count - start);
            }
        } catch (IOException | JSONException failed) {
            Log.e(StandIn.LOG, "Chromium can't be heard", failed);
        }
        IOException gone = new IOException("Chromium ended");
        for (CompletableFuture<JSONObject> answer : waiting.values()) answer.completeExceptionally(gone);
        JSONObject crashed = new JSONObject();
        for (Map.Entry<String, Events> session : sessions.entrySet()) tell(session.getValue(), session.getKey(), "Inspector.targetCrashed", crashed);
    }

    private void hear(JSONObject message) throws JSONException {
        if (message.has("id")) {
            CompletableFuture<JSONObject> answer = waiting.remove(message.getInt("id"));
            JSONObject error = message.optJSONObject("error");
            if (error != null) answer.completeExceptionally(new IOException(error.optString("message")));
            else answer.complete(message.getJSONObject("result"));
            return;
        }
        JSONObject params = message.getJSONObject("params");
        String method = message.getString("method");
        String session = message.optString("sessionId", null);
        if (session != null) {
            Events events = sessions.get(session);
            if (events != null) tell(events, session, method, params);
        } else if (method.equals("Target.attachedToTarget")) {
            JSONObject target = params.getJSONObject("targetInfo");
            Events opener = pages.get(target.optString("openerId"));
            if (opener != null) tell(opener, null, "openpeach.opened", params);
            sessionOf(target.getString("targetId")).complete(params.getString("sessionId"));
        } else if (method.equals("Browser.downloadWillBegin")) {
            for (Events page : pages.values()) tell(page, null, method, params);
        }
    }

    private static void tell(Events events, String session, String method, JSONObject params) {
        try {
            events.on(session, method, params);
        } catch (Exception failed) {
            Log.e(StandIn.LOG, method + " went wrong", failed);
        }
    }
}
