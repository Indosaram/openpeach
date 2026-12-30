package openpeach.androidhost.webview;

import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.reflect.Array;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import openpeach.androidhost.DeviceClock;
import org.robolectric.fakes.RoboWebMessagePort;

/** Everything a page and its app say to each other: JavaScript interfaces, web messages, ports and start scripts. */
final class Bridge {
    /** The JavaScript world only OpenPeach's own scripts run in. */
    static final String WORLD = "openpeach";
    private static final String CALL = "__openpeachCall";

    /** Interface methods run one at a time on a thread of their own, as WebView's JavaBridge thread does. */
    private static final ExecutorService JAVA_BRIDGE = Executors.newSingleThreadExecutor(task -> {
        Thread thread = new Thread(task, "JavaBridge");
        thread.setDaemon(true);
        return thread;
    });

    private static final class Listener {
        String[] origins;
        InvocationHandler heard;
    }

    private static final class Script {
        String source;
        String[] origins;
    }

    /** The last call of a document. Chromium can end a pause by itself, so a page asks until it has its answer. */
    private static final class Answer {
        final int call;
        final String words;

        Answer(int call, String words) {
            this.call = call;
            this.words = words;
        }
    }

    private final Page page;
    private final Map<String, Answer> answers = new ConcurrentHashMap<>();
    private final List<Runnable> later = new ArrayList<>();
    /** Those the page waits for, and all there ever were. */
    private int waiting;
    private int calls;
    private CompletableFuture<Void> told = CompletableFuture.completedFuture(null);
    private final String secret = "openpeach-" + UUID.randomUUID();
    private final Map<Integer, Object> objects = new ConcurrentHashMap<>();
    private final Map<Integer, Port> ports = new ConcurrentHashMap<>();
    private final Map<String, JSONObject> interfaces = new LinkedHashMap<>();
    private final Map<String, Listener> listeners = new LinkedHashMap<>();
    private final List<Script> scripts = new ArrayList<>();
    private final List<CompletableFuture<JSONObject>> installed = new ArrayList<>();
    private String installedSource = "";
    private boolean debugs;
    private int last;

    Bridge(Page page) {
        this.page = page;
    }

    static String script(String name) {
        try (InputStream in = Bridge.class.getClassLoader().getResourceAsStream(name)) {
            ByteArrayOutputStream words = new ByteArrayOutputStream();
            byte[] chunk = new byte[1 << 14];
            for (int count; (count = in.read(chunk)) >= 0; ) words.write(chunk, 0, count);
            return new String(words.toByteArray(), StandardCharsets.UTF_8);
        } catch (IOException missing) {
            throw new IllegalStateException(missing);
        }
    }

    // Changes reach a page with its next load, which is also what WebView promises.

    void add(Object object, String name) {
        interfaces.put(name, described(object, Page.json("name", name)));
    }

    void remove(String name) {
        interfaces.remove(name);
    }

    void listen(String name, String[] origins, InvocationHandler heard) {
        if (listeners.containsKey(name)) throw new IllegalArgumentException("jsObjectName " + name + " is already in use");
        Listener listener = new Listener();
        listener.origins = patterns(origins);
        listener.heard = heard;
        listeners.put(name, listener);
        changed();
    }

    void unlisten(String name) {
        listeners.remove(name);
        changed();
    }

    Runnable addStartScript(String source, String[] origins) {
        Script script = new Script();
        script.source = source;
        script.origins = patterns(origins);
        scripts.add(script);
        changed();
        return () -> {
            scripts.remove(script);
            changed();
        };
    }

    /** Several changes in a row become one. A load that comes first installs them itself. */
    private void changed() {
        page.post(this::install);
    }

    private static String[] patterns(String[] rules) {
        String[] patterns = new String[rules.length];
        for (int at = 0; at < rules.length; at++) patterns[at] = Addresses.originPattern(rules[at]);
        return patterns;
    }

    /** Puts the app's objects and scripts in front of every new document, in that order. */
    void install() {
        JSONArray added = new JSONArray();
        for (JSONObject each : interfaces.values()) added.put(each);
        JSONArray heard = new JSONArray();
        for (Map.Entry<String, Listener> each : listeners.entrySet()) heard.put(Page.json("name", each.getKey(), "origins", array(each.getValue().origins)));
        List<String> sources = new ArrayList<>();
        if (DeviceClock.ahead() != 0) sources.add(script("webview-clock.js").trim() + "(" + DeviceClock.ahead() + ");");
        sources.add(script("webview-page.js").trim() + "(" + Page.json("interfaces", added, "listeners", heard, "storage", page.settings.getDomStorageEnabled(),
            "textZoom", page.settings.getTextZoom(), "secret", secret) + ");");
        for (Script script : scripts) {
            boolean everywhere = array(script.origins).toString().contains("\".*\"");
            sources.add(everywhere ? script.source : "if (" + array(script.origins) + ".some((origin) => new RegExp(origin).test(self.origin))) {\n" + script.source + "\n}");
        }
        String source = sources.toString();
        if (source.equals(installedSource)) return;
        installedSource = source;
        for (CompletableFuture<JSONObject> before : installed) {
            before.thenAccept(made -> page.send("Page.removeScriptToEvaluateOnNewDocument", "identifier", made.optString("identifier")));
        }
        installed.clear();
        if (!interfaces.isEmpty() && !debugs) {
            debugs = true;
            page.send("Debugger.enable");
        }
        for (String each : sources) installed.add(page.send("Page.addScriptToEvaluateOnNewDocument", "source", each));
    }

    private static JSONArray array(Object[] all) {
        JSONArray listed = new JSONArray();
        for (Object each : all) listed.put(each);
        return listed;
    }

    private JSONObject described(Object object, JSONObject about) {
        JSONArray methods = new JSONArray();
        for (Method method : object.getClass().getMethods()) {
            if (method.isAnnotationPresent(JavascriptInterface.class) && !methods.toString().contains("\"" + method.getName() + "\"")) methods.put(method.getName());
        }
        int id;
        synchronized (objects) {
            id = ++last;
        }
        objects.put(id, object);
        try {
            return about.put("object", id).put("methods", methods);
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    // JavaScript interfaces.

    /** The page stands still at a call until this has written the answer into it. A page's own debugger statement just goes on. */
    void call(String session, JSONObject paused) {
        JSONObject frame = paused.optJSONArray("callFrames").optJSONObject(0);
        if (frame == null || !frame.optString("functionName").equals(CALL)) {
            page.sendTo(session, "Debugger.resume");
            return;
        }
        String at = frame.optString("callFrameId");
        synchronized (later) {
            waiting++;
            calls++;
        }
        page.sendTo(session, "Debugger.evaluateOnCallFrame", "callFrameId", at, "expression", "call", "returnByValue", true)
            .whenCompleteAsync((asked, failed) -> {
                // Without it the pause has already ended, and the page pauses again for its answer.
                if (failed == null) {
                    JSONObject call = asked.optJSONObject("result").optJSONObject("value");
                    // A frame's number starts with its document's.
                    Answer answer = answers.compute(session + at.substring(0, at.lastIndexOf('.')), (document, before) ->
                        before != null && before.call == call.optInt("id") ? before : new Answer(call.optInt("id"), answered(call.optString("request"))));
                    page.sendTo(session, "Debugger.evaluateOnCallFrame", "callFrameId", at,
                        "expression", "if (call.id === " + answer.call + ") call.answer = " + JSONObject.quote(answer.words));
                }
                page.sendTo(session, "Debugger.resume");
                synchronized (later) {
                    if (--waiting > 0) return;
                    for (Runnable script : later) script.run();
                    later.clear();
                }
            }, JAVA_BRIDGE);
    }

    /** Scripts wait while the page stands still in a call: run in the middle of it, they couldn't call the app themselves. */
    void whenFree(Runnable script) {
        synchronized (later) {
            if (waiting == 0) script.run();
            else later.add(script);
        }
    }

    /** Whether a page has anything of the app's to call. */
    boolean isCalled() {
        return debugs;
    }

    private int calls() {
        synchronized (later) {
            return calls;
        }
    }

    private String answered(String request) {
        try {
            return answered(new JSONObject(request));
        } catch (Exception wrong) {
            Log.e(StandIn.LOG, "A page's call to the app failed: " + request, wrong);
            return Page.json("error", "Java exception was raised during method invocation").toString();
        }
    }

    private String answered(JSONObject asked) throws Exception {
        Object object = objects.get(asked.getInt("object"));
        JSONArray given = asked.getJSONArray("args");
        for (Method method : object.getClass().getMethods()) {
            if (!method.isAnnotationPresent(JavascriptInterface.class) || !method.getName().equals(asked.getString("name"))
                || method.getParameterCount() != given.length()) continue;
            Object[] args = new Object[given.length()];
            for (int at = 0; at < args.length; at++) args[at] = toJava(given.opt(at), method.getParameterTypes()[at]);
            method.setAccessible(true);
            Object said;
            try {
                said = method.invoke(object, args);
            } catch (InvocationTargetException failed) {
                Log.w("System.err", failed.getCause());
                return Page.json("error", "Java exception was raised during method invocation").toString();
            }
            if (method.getReturnType() == void.class) return "{}";
            if (said == null || said instanceof String || said instanceof Number || said instanceof Boolean) return "{\"value\":" + toJson(said) + "}";
            if (said instanceof Character) return "{\"value\":" + (int) (Character) said + "}";
            return described(said, Page.json()).toString();
        }
        return Page.json("error", "Method not found").toString();
    }

    /** The conversions of Chromium's gin_java_script_to_java_types_coercion.cc that a JSON value can reach. */
    private static Object toJava(Object given, Class<?> type) {
        boolean none = given == null || given == JSONObject.NULL;
        double number = given instanceof Number ? ((Number) given).doubleValue() : 0;
        if (type == boolean.class) return given instanceof Boolean && (Boolean) given;
        if (type == int.class) return (int) number;
        if (type == long.class) return (long) number;
        if (type == double.class) return number;
        if (type == float.class) return (float) number;
        if (type == short.class) return (short) number;
        if (type == byte.class) return (byte) number;
        if (type == char.class) return (char) number;
        if (type == String.class) return none ? null : given instanceof JSONArray || given instanceof JSONObject ? "undefined" : plain(given);
        if (type.isArray() && given instanceof JSONArray) {
            JSONArray items = (JSONArray) given;
            Object made = Array.newInstance(type.getComponentType(), items.length());
            for (int at = 0; at < items.length(); at++) Array.set(made, at, toJava(items.opt(at), type.getComponentType()));
            return made;
        }
        return null;
    }

    private static String plain(Object value) {
        return value instanceof Number ? toJson(value) : value.toString();
    }

    /** A value as evaluateJavascript hands it over: JSON the way Chromium's base::JSONWriter writes it. */
    static String toJson(Object value) {
        if (value == null || value == JSONObject.NULL) return "null";
        if (value instanceof JSONArray) {
            List<String> items = new ArrayList<>();
            for (int at = 0; at < ((JSONArray) value).length(); at++) items.add(toJson(((JSONArray) value).opt(at)));
            return "[" + String.join(",", items) + "]";
        }
        if (value instanceof JSONObject) {
            List<String> items = new ArrayList<>();
            for (Iterator<String> names = ((JSONObject) value).keys(); names.hasNext(); ) {
                String name = names.next();
                items.add(toJson(name) + ":" + toJson(((JSONObject) value).opt(name)));
            }
            return "{" + String.join(",", items) + "}";
        }
        if (value instanceof Double && (Double) value == Math.rint((Double) value) && Math.abs((Double) value) < 1L << 53) return String.valueOf(((Double) value).longValue());
        if (!(value instanceof String)) return value.toString();
        StringBuilder words = new StringBuilder("\"");
        for (char letter : ((String) value).toCharArray()) {
            switch (letter) {
                case '"': words.append("\\\""); break;
                case '\\': words.append("\\\\"); break;
                case '\n': words.append("\\n"); break;
                case '\r': words.append("\\r"); break;
                case '\t': words.append("\\t"); break;
                case '\b': words.append("\\b"); break;
                case '\f': words.append("\\f"); break;
                default:
                    if (letter < ' ' || letter == '<' || letter == '\u2028' || letter == '\u2029') words.append(String.format("\\u%04X", (int) letter));
                    else words.append(letter);
            }
        }
        return words.append('"').toString();
    }

    // Web messages.

    /** What a page posted to a listener or through a port, with the frame it runs in as Chromium names it. */
    void heard(JSONObject said, String frame, boolean isMain) {
        String data = said.optString("text");
        if (said.has("port")) {
            Port port = ports.get(said.optInt("port"));
            if (port != null) port.receive(data);
            return;
        }
        Listener listener = listeners.get(said.optString("listener"));
        if (listener == null) return;
        String name = said.optString("listener");
        Support.heard(listener.heard, page.web, data, Uri.parse(Addresses.toAndroid(said.optString("origin")).replaceFirst("(://[^/]*)/$", "$1")), isMain,
            answer -> deliver(frame, Page.json("text", answer, "listener", name)));
    }

    private void deliver(String frame, JSONObject message) {
        tell(frame, ".*", message);
    }

    /** One message after the other, each once the page has the one before. */
    private synchronized void tell(String frame, String origins, JSONObject message) {
        String script = "new RegExp(" + JSONObject.quote(origins) + ").test(origin) && dispatchEvent(new CustomEvent(" + JSONObject.quote(secret)
            + ", { cancelable: true, detail: " + JSONObject.quote(message.toString()) + " }))";
        told = told.thenCompose(before -> told(frame, script));
    }

    private CompletableFuture<Void> told(String frame, String script) {
        CompletableFuture<Void> done = new CompletableFuture<>();
        whenFree(() -> {
            int before = calls();
            page.inOwnWorld(frame, script).whenComplete((said, failed) -> {
                JSONObject result = said == null ? null : said.optJSONObject("result");
                // The page didn't take it. Chromium runs none of its listeners when a call has begun since.
                if (result != null && result.optBoolean("value") && calls() != before) told(frame, script).thenAccept(done::complete);
                else done.complete(null);
            });
        });
        return done;
    }

    WebMessagePort[] channel() {
        Port[] both = {new Port(), new Port()};
        both[0].other = both[1];
        both[1].other = both[0];
        return both;
    }

    void post(WebMessage message, Uri target) {
        String wanted = target == null || target.toString().isEmpty() || target.toString().equals("*") ? ".*" : Addresses.originPattern(target.toString());
        JSONArray given = new JSONArray();
        if (message.getPorts() != null) {
            for (WebMessagePort port : message.getPorts()) {
                // The page gets this one, and the one the app kept speaks for it.
                Port kept = ((Port) port).other;
                kept.id = ++last;
                ports.put(kept.id, kept);
                given.put(kept.id);
            }
        }
        JSONObject sent = Page.json("text", message.getData() == null ? "" : message.getData(), "ports", given);
        tell(page.mainFrame(), wanted, sent);
    }

    private final class Port extends RoboWebMessagePort {
        private Port other;
        private int id;
        private WebMessageCallback callback;
        private Handler on = new Handler(Looper.getMainLooper());

        @Override
        public void postMessage(WebMessage message) {
            deliver(page.mainFrame(), Page.json("text", String.valueOf(message.getData()), "port", id));
        }

        @Override
        public void setWebMessageCallback(WebMessageCallback wanted) {
            callback = wanted;
        }

        @Override
        public void setWebMessageCallback(WebMessageCallback wanted, Handler handler) {
            callback = wanted;
            if (handler != null) on = handler;
        }

        @Override
        public void close() {
            deliver(page.mainFrame(), Page.json("closed", true, "port", id));
            ports.remove(id);
        }

        private void receive(String data) {
            if (callback != null) on.post(() -> callback.onMessage(this, new WebMessage(data)));
        }
    }
}
