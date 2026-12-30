package openpeach.androidhost;

import android.app.Application;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Insets;
import android.graphics.Rect;
import android.os.Build;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.DisplayCutout;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.ViewTreeObserver;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityNodeProvider;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import java.util.Set;
import java.util.WeakHashMap;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import openpeach.androidhost.webview.Words;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowBuild;
import org.robolectric.shadows.ShadowChoreographer;
import org.robolectric.shadows.ShadowDisplay;
import org.robolectric.shadows.ShadowLog;
import org.robolectric.shadows.ShadowPausedLooper;

/**
 * Runs an app's own, unmodified classes on the real Android framework inside a JVM and streams its windows
 * to OpenPeach. Requests and events are one JSON object per line on stdin and stdout.
 *
 * This is entered as a Robolectric test because that is Robolectric's public way to get an Android sandbox;
 * the "test" is the app's main loop and lasts until OpenPeach says shutdown.
 */
@RunWith(HostRunner.class)
@Config(shadows = {
    DeviceResources.class, GestureBarSource.class,
    WebViews.View.class, WebViews.Cookies.class, WebViews.Settings.class, WebViews.Factory.class,
    Film.Texture.class, Film.Drawn.class, Film.Projector.class, NoCodecs.class,
    MousePlace.class, TouchDistances.class, EdgeStretch.class, GpuDraws.class, GpuDraws.Asked.class,
    RoundClips.class, RoundClips.Nodes.class, Kerning.Files.class,
})
public class OpenPeachAndroidHost {
    /** 60 Hz, the frame period of the Choreographer's default display mode. */
    private static final long FRAME_NANOS = TimeUnit.SECONDS.toNanos(1) / 60;

    /** Safety-net capture interval while idle so SurfaceView/TextureView updates are never missed. */
    private static final long IDLE_HEARTBEAT_NANOS = TimeUnit.MILLISECONDS.toNanos(500);

    /** How long Android lets an app's main thread be busy before it says the app isn't responding (ActivityTaskManager's KEY_DISPATCHING_TIMEOUT). */
    private static final long HANG_MILLIS = 5_000;

    /** Cached reflective handles for Android hidden APIs, resolved once inside the Robolectric sandbox. */
    private static final class HiddenApi {
        static final Method WINDOW_MANAGER_GET_INSTANCE;
        static final Method WINDOW_MANAGER_GET_WINDOW_VIEWS;
        static final Method NODE_GET_CHILD_NODE_IDS;
        static final Method CHILD_IDS_SIZE;
        static final Method CHILD_IDS_GET;
        static final Method NODE_GET_VIRTUAL_DESCENDANT_ID;
        static final Method NODE_GET_ACCESSIBILITY_VIEW_ID;
        static final Method NODE_ID_MANAGER_GET_INSTANCE;
        static final Method NODE_ID_MANAGER_FIND_VIEW;

        static {
            try {
                Class<?> wmGlobal = Class.forName("android.view.WindowManagerGlobal");
                WINDOW_MANAGER_GET_INSTANCE = wmGlobal.getMethod("getInstance");
                WINDOW_MANAGER_GET_WINDOW_VIEWS = wmGlobal.getMethod("getWindowViews");

                NODE_GET_CHILD_NODE_IDS = AccessibilityNodeInfo.class.getMethod("getChildNodeIds");
                Class<?> childIdsType = NODE_GET_CHILD_NODE_IDS.getReturnType();
                CHILD_IDS_SIZE = childIdsType.getMethod("size");
                CHILD_IDS_GET = childIdsType.getMethod("get", int.class);
                NODE_GET_VIRTUAL_DESCENDANT_ID = AccessibilityNodeInfo.class.getMethod("getVirtualDescendantId", long.class);
                NODE_GET_ACCESSIBILITY_VIEW_ID = AccessibilityNodeInfo.class.getMethod("getAccessibilityViewId", long.class);

                Class<?> nodeIdManager = Class.forName("android.view.accessibility.AccessibilityNodeIdManager");
                NODE_ID_MANAGER_GET_INSTANCE = nodeIdManager.getMethod("getInstance");
                NODE_ID_MANAGER_FIND_VIEW = nodeIdManager.getMethod("findView", int.class);
            } catch (ReflectiveOperationException failed) {
                throw new ExceptionInInitializerError(failed);
            }
        }
    }

    private final PrintStream out = HostMain.protocol();
    private final LinkedBlockingQueue<String> requests = new LinkedBlockingQueue<>();
    private final Activities activities = new Activities();
    private boolean started;
    private boolean crashed;
    /** The keyboard of a word that is still being put together, as in Korean. */
    private InputConnection composing;
    private View composingIn;
    private int[] pixelBuf = new int[0];
    private int lastHash;
    private boolean painted;
    private boolean frameDirty = true;
    private int lastWordsRevision = -1;
    private long lastCaptureNanos;
    private List<View> lastRoots = Collections.emptyList();
    private final Set<View> observedRoots = Collections.newSetFromMap(new WeakHashMap<>());
    private final ViewTreeObserver.OnDrawListener drawListener = () -> frameDirty = true;
    private long touchedAt;

    @Test
    public void run() throws Exception {
        Thread reader = new Thread(() -> {
            try (BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
                for (String line; (line = in.readLine()) != null; ) requests.add(line);
            } catch (Exception failed) {
                failed.printStackTrace();
            }
            requests.add("{\"cmd\":\"shutdown\"}");
            // Whoever started this process is gone or stops it. An app whose main thread hangs would never read that.
            try {
                Thread.sleep(HANG_MILLIS);
            } catch (InterruptedException impossible) {
                throw new IllegalStateException(impossible);
            }
            Runtime.getRuntime().halt(1);
        }, "openpeach-requests");
        reader.setDaemon(true);
        reader.start();

        // logcat, for whoever reads this process's stderr.
        ShadowLog.stream = System.err;
        Thread.setDefaultUncaughtExceptionHandler((thread, failed) -> {
            crash(failed, null);
            // Android ends an app at an exception nobody caught, whichever thread it is on.
            Runtime.getRuntime().halt(1);
        });
        Thread.UncaughtExceptionHandler own = Thread.getDefaultUncaughtExceptionHandler();
        say(new JSONObject().put("event", "ready"));
        // Robolectric draws the next frame at once, so an animation without an end would never let go of this thread.
        ShadowChoreographer.setPaused(true);
        ShadowChoreographer.setFrameDelay(Duration.ofNanos(FRAME_NANOS));
        long clock = System.nanoTime();
        while (true) {
            String line = requests.poll(FRAME_NANOS, TimeUnit.NANOSECONDS);
            JSONObject request = line == null ? null : new JSONObject(line);
            if (request != null && request.getString("cmd").equals("shutdown")) {
                say(reply(request).put("ok", true));
                return;
            }
            try {
                boolean handled = request != null && handle(request);
                // The looper counts whole milliseconds, so the rest is for the next time.
                long passed = (System.nanoTime() - clock) / 1_000_000;
                looper().idleFor(Duration.ofMillis(passed));
                // The frame that time brought.
                looper().idle();
                clock += passed * 1_000_000;
                activities.settle();
                boolean open = activities.front() != null;
                if (request != null) {
                    JSONObject answer = reply(request).put("ok", true).put("handled", handled);
                    if (open) {
                        List<View> currentRoots = roots();
                        observeRoots(currentRoots);
                        answer.put("frame", frame(true, currentRoots));
                    }
                    say(answer);
                }
                if (started && !open) {
                    say(new JSONObject().put("event", "closed"));
                    return;
                }
                if (request == null && open) {
                    List<View> currentRoots = roots();
                    observeRoots(currentRoots);
                    long now = System.nanoTime();
                    if (!painted || frameDirty || Words.revision() != lastWordsRevision
                            || (now - lastCaptureNanos) >= IDLE_HEARTBEAT_NANOS) {
                        JSONObject frame = frame(false, currentRoots);
                        if (frame != null) say(new JSONObject().put("event", "frame").put("frame", frame));
                    }
                }
            } catch (Throwable failed) {
                crash(failed, request);
                // Crash reporters put their own handler in front, which has its turn as on a phone.
                Thread.UncaughtExceptionHandler reporter = Thread.getDefaultUncaughtExceptionHandler();
                if (reporter != own) reporter.uncaughtException(Thread.currentThread(), failed);
                return;
            }
        }
    }

    private synchronized void crash(Throwable failed, JSONObject request) {
        if (crashed) return;
        crashed = true;
        failed.printStackTrace();
        try {
            JSONObject answer = request == null ? new JSONObject().put("event", "error") : reply(request);
            say(answer.put("ok", false).put("phase", painted ? "render" : "evaluate").put("error", describe(failed)));
        } catch (Exception impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static JSONObject reply(JSONObject request) throws Exception {
        return new JSONObject().put("id", request.opt("id"));
    }

    private static String describe(Throwable failed) {
        StringBuilder words = new StringBuilder(failed.toString());
        for (Throwable cause = failed.getCause(); cause != null; cause = cause.getCause()) words.append(" <- ").append(cause);
        for (StackTraceElement at : failed.getStackTrace()) {
            words.append(" at ").append(at);
            break;
        }
        return words.toString();
    }

    private void say(JSONObject message) {
        synchronized (out) {
            out.println(message);
            out.flush();
        }
    }

    private static ShadowPausedLooper looper() {
        return (ShadowPausedLooper) Shadows.shadowOf(Looper.getMainLooper());
    }

    private boolean handle(JSONObject request) throws Exception {
        switch (request.getString("cmd")) {
            case "start": return start(request);
            case "render": return true;
            // Like Android's "input tap". A finger that stays down while a frame is drawn may be a long press to a page.
            case "tap": return touch("down", px(request, "x"), px(request, "y")) & touch("up", px(request, "x"), px(request, "y"));
            case "touch": return touch(request.getString("action"), px(request, "x"), px(request, "y"));
            case "scroll": return scroll(px(request, "x"), px(request, "y"), px(request, "deltaY"));
            case "text": return text(request.getString("text"), true);
            case "type": return text(request.getString("text"), false);
            case "compose": return compose(request.getString("text"));
            case "key": return key(request.getString("key"));
            case "device":
                device(request.getJSONObject("device"));
                activities.configurationChanged();
                return true;
            default: throw new IllegalArgumentException("unknown command " + request.getString("cmd"));
        }
    }

    private static float px(JSONObject request, String name) throws Exception {
        return (float) request.getDouble(name)
            * RuntimeEnvironment.getApplication().getResources().getDisplayMetrics().density;
    }

    /** Takes on a device's screen: its configuration, its exact pixels and the room its system bars keep. */
    private static void device(JSONObject device) throws Exception {
        about(device.optJSONObject("build"));
        RuntimeEnvironment.setFontScale((float) device.optDouble("fontScale", 1));
        RuntimeEnvironment.setQualifiers(device.getString("qualifiers"));
        // Qualifiers only hold whole dp, which loses the last pixels of most screens.
        ShadowDisplay display = Shadows.shadowOf(ShadowDisplay.getDefaultDisplay());
        int width = device.getInt("widthPx");
        int height = device.getInt("heightPx");
        display.setWidth(width);
        display.setHeight(height);
        display.setRealWidth(width);
        display.setRealHeight(height);
        int cutout = device.optInt("cutoutTopPx");
        if (cutout > 0 && Build.VERSION.SDK_INT >= 29) {
            display.setDisplayCutout(new DisplayCutout(Insets.of(0, cutout, 0, 0), null, new Rect(0, 0, width, cutout), null, null));
        }
        DeviceResources.overlay(device.getInt("topInsetPx"), device.getInt("bottomInsetPx"), device.getInt("navigation"));
        bar("StatusBar", "TOP", device.getInt("topInsetPx"));
        bar("NavigationBar", "BOTTOM", device.getInt("bottomInsetPx"));
        if (device.has("hour24")) {
            Settings.System.putString(RuntimeEnvironment.getApplication().getContentResolver(), Settings.System.TIME_12_24, device.getBoolean("hour24") ? "24" : "12");
        }
    }

    private static void about(JSONObject build) {
        if (build == null) return;
        if (build.has("model")) ShadowBuild.setModel(build.optString("model"));
        if (build.has("id")) ShadowBuild.setId(build.optString("id"));
        // android.os.Build.deriveFingerprint: brand/product/device:release/id/incremental:type/tags
        String[] parts = build.optString("fingerprint").split("[/:]");
        if (parts.length != 8) return;
        ShadowBuild.setFingerprint(build.optString("fingerprint"));
        ShadowBuild.setBrand(parts[0]);
        ShadowBuild.setProduct(parts[1]);
        ShadowBuild.setDevice(parts[2]);
        ShadowBuild.setVersionIncremental(parts[5]);
        ShadowBuild.setType(parts[6]);
        ShadowBuild.setTags(parts[7]);
    }

    /** Robolectric's SystemUi has the hooks for a bar's size but isn't public yet (4.16.1). */
    private static void bar(String name, String side, int size) throws Exception {
        Class<?> ui = Class.forName("org.robolectric.shadows.SystemUi");
        Class<?> behavior = Class.forName("org.robolectric.shadows.SystemUi$" + name + "Behavior");
        Object at = Class.forName("org.robolectric.shadows.SystemUi$SystemBar$Side").getField(side).get(null);
        Object sized = Proxy.newProxyInstance(behavior.getClassLoader(), new Class<?>[] {behavior},
            (proxy, method, args) -> method.getName().equals("calculateSize") ? (Object) size : at);
        Method current = ui.getMethod("systemUiForDefaultDisplay");
        current.setAccessible(true);
        Method set = ui.getMethod("set" + name + "Behavior", behavior);
        set.setAccessible(true);
        set.invoke(current.invoke(null), sized);
    }

    /** Starts the launcher activity the way a launcher or "am start" does, with the extras it was given. */
    private boolean start(JSONObject request) throws Exception {
        device(request.getJSONObject("device"));
        Application app = RuntimeEnvironment.getApplication();
        Hardware.declare(app);
        PackageManager packages = app.getPackageManager();
        Intent intent = packages.getLaunchIntentForPackage(app.getPackageName());
        if (request.has("activity")) {
            String name = request.getString("activity");
            intent = new Intent(Intent.ACTION_MAIN)
                .setComponent(new ComponentName(app, name.startsWith(".") ? request.getString("namespace") + name : name));
        }
        if (intent == null) throw new IllegalStateException("the manifest has no launcher activity");
        JSONObject extras = request.optJSONObject("extras");
        if (extras != null) {
            for (Iterator<String> names = extras.keys(); names.hasNext(); ) {
                String name = names.next();
                JSONObject extra = extras.getJSONObject(name);
                switch (extra.getString("type")) {
                    case "boolean": intent.putExtra(name, extra.getBoolean("value")); break;
                    case "int": intent.putExtra(name, extra.getInt("value")); break;
                    case "long": intent.putExtra(name, Long.parseLong(extra.getString("value"))); break;
                    case "float": intent.putExtra(name, (float) extra.getDouble("value")); break;
                    default: intent.putExtra(name, extra.getString("value"));
                }
            }
        }
        if (request.has("clock")) DeviceClock.set(request.getLong("clock"));
        started = true;
        activities.open(intent, -1);
        return true;
    }

    private static UiAutomation automation() {
        Instrumentation instrumentation = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation();
        return instrumentation.getUiAutomation();
    }

    private void observeRoots(List<View> currentRoots) {
        boolean changed = currentRoots.size() != lastRoots.size();
        if (!changed) {
            for (int i = 0; i < currentRoots.size(); i++) {
                if (currentRoots.get(i) != lastRoots.get(i)) {
                    changed = true;
                    break;
                }
            }
        }
        if (changed) {
            lastRoots = currentRoots;
            frameDirty = true;
        }
        for (View root : currentRoots) {
            if (!observedRoots.contains(root)) {
                ViewTreeObserver observer = root.getViewTreeObserver();
                if (observer.isAlive()) {
                    observer.addOnDrawListener(drawListener);
                    observedRoots.add(root);
                }
                frameDirty = true;
            }
        }
    }

    /** The windows as Android draws them, or null when they look the same as the last ones sent. */
    private JSONObject frame(boolean always, List<View> currentRoots) throws Exception {
        Bitmap picture = automation().takeScreenshot();
        if (picture == null) throw new IllegalStateException("the app has no window to draw");
        int width = picture.getWidth();
        int height = picture.getHeight();
        int pixelCount = width * height;
        if (pixelBuf.length != pixelCount) pixelBuf = new int[pixelCount];
        picture.getPixels(pixelBuf, 0, width, 0, 0, width, height);
        // A page in a WebView can read differently while it looks the same.
        int wordsRevision = Words.revision();
        int hash = 31 * Arrays.hashCode(pixelBuf) + wordsRevision;
        lastWordsRevision = wordsRevision;
        lastCaptureNanos = System.nanoTime();
        frameDirty = false;
        if (!always && painted && hash == lastHash) return null;
        lastHash = hash;
        painted = true;
        ByteArrayOutputStream png = new ByteArrayOutputStream();
        picture.compress(Bitmap.CompressFormat.PNG, 100, png);
        JSONArray nodes = new JSONArray();
        float density = RuntimeEnvironment.getApplication().getResources().getDisplayMetrics().density;
        for (View root : reachable(currentRoots)) describe(root, density, nodes);
        return new JSONObject().put("png", Base64.getEncoder().encodeToString(png.toByteArray()))
            .put("width", width / density).put("height", height / density).put("nodes", nodes);
    }

    /** Every window's root view, bottom to top. WindowManagerGlobal is hidden from the SDK an app compiles against. */
    @SuppressWarnings("unchecked")
    private static List<View> roots() throws Exception {
        Object windows = HiddenApi.WINDOW_MANAGER_GET_INSTANCE.invoke(null);
        return new ArrayList<>((List<View>) HiddenApi.WINDOW_MANAGER_GET_WINDOW_VIEWS.invoke(windows));
    }

    /**
     * The windows from the topmost one that takes every touch, such as a dialog's, up. Android tells services of none below
     * it (AccessibilityWindowsPopulator, WindowState.isTouchModal).
     */
    private static List<View> reachable(List<View> roots) {
        int open = WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
        for (int at = roots.size() - 1; at >= 0; at--) {
            View root = roots.get(at);
            if (root.isShown() && (((WindowManager.LayoutParams) root.getLayoutParams()).flags & open) == 0) return roots.subList(at, roots.size());
        }
        return roots;
    }

    /**
     * What an accessibility service would read: views, and virtual nodes such as Compose's, each under the node that names
     * it as a child. A view that no node names, such as one Compose has something else on top of, isn't there to a service.
     */
    private static void describe(View view, float density, JSONArray nodes) throws Exception {
        if (!view.isShown()) return;
        AccessibilityNodeProvider provider = view.getAccessibilityNodeProvider();
        describe(view, provider, provider == null ? view.createAccessibilityNodeInfo() : provider.createAccessibilityNodeInfo(View.NO_ID),
            density, nodes);
    }

    private static void describe(View view, AccessibilityNodeProvider provider, AccessibilityNodeInfo node, float density, JSONArray nodes)
        throws Exception {
        if (node == null) return;
        add(node, density, nodes);
        // All hidden from the SDK too: a node's public children go through a service this process doesn't have.
        Object children = HiddenApi.NODE_GET_CHILD_NODE_IDS.invoke(node);
        if (children == null) return;
        int count = (int) HiddenApi.CHILD_IDS_SIZE.invoke(children);
        Object nodeIdManager = null;
        for (int at = 0; at < count; at++) {
            Object child = HiddenApi.CHILD_IDS_GET.invoke(children, at);
            int virtual = (int) HiddenApi.NODE_GET_VIRTUAL_DESCENDANT_ID.invoke(null, child);
            if (virtual != View.NO_ID) {
                describe(view, provider, provider.createAccessibilityNodeInfo(virtual), density, nodes);
                continue;
            }
            if (nodeIdManager == null) nodeIdManager = HiddenApi.NODE_ID_MANAGER_GET_INSTANCE.invoke(null);
            View below = (View) HiddenApi.NODE_ID_MANAGER_FIND_VIEW.invoke(nodeIdManager, HiddenApi.NODE_GET_ACCESSIBILITY_VIEW_ID.invoke(null, child));
            if (below != null) describe(below, density, nodes);
        }
    }

    private static void add(AccessibilityNodeInfo node, float density, JSONArray nodes) throws Exception {
        CharSequence words = node.getText();
        CharSequence label = node.getContentDescription();
        if (words == null && label == null && !node.isClickable() && !node.isScrollable() && !node.isEditable()) return;
        Rect at = new Rect();
        node.getBoundsInScreen(at);
        if (!node.isVisibleToUser()) return;
        JSONObject described = new JSONObject()
            .put("x", at.left / density).put("y", at.top / density)
            .put("width", at.width() / density).put("height", at.height() / density);
        if (words != null) described.put("text", words.toString());
        if (label != null) described.put("label", label.toString());
        if (node.getViewIdResourceName() != null) described.put("id", node.getViewIdResourceName());
        String role = node.isEditable() ? "textbox" : node.isCheckable() ? "switch" : node.isClickable() ? "button"
            : node.isScrollable() ? "list" : "text";
        nodes.put(described.put("role", role));
    }

    private boolean touch(String name, float x, float y) {
        int action;
        switch (name) {
            case "down": action = MotionEvent.ACTION_DOWN; touchedAt = SystemClock.uptimeMillis(); break;
            case "move": action = MotionEvent.ACTION_MOVE; break;
            case "up": action = MotionEvent.ACTION_UP; break;
            default: action = MotionEvent.ACTION_CANCEL;
        }
        MotionEvent event = MotionEvent.obtain(touchedAt, SystemClock.uptimeMillis(), action, x, y, 0);
        event.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        return automation().injectInputEvent(event, true);
    }

    private static boolean scroll(float x, float y, float deltaY) {
        MotionEvent.PointerProperties pointer = new MotionEvent.PointerProperties();
        pointer.id = 0;
        pointer.toolType = MotionEvent.TOOL_TYPE_MOUSE;
        MotionEvent.PointerCoords at = new MotionEvent.PointerCoords();
        at.x = x;
        at.y = y;
        at.setAxisValue(MotionEvent.AXIS_VSCROLL,
            -deltaY / ViewConfiguration.get(RuntimeEnvironment.getApplication()).getScaledVerticalScrollFactor());
        long now = SystemClock.uptimeMillis();
        MotionEvent wheel = MotionEvent.obtain(now, now, MotionEvent.ACTION_SCROLL, 1,
            new MotionEvent.PointerProperties[] {pointer}, new MotionEvent.PointerCoords[] {at}, 0, 0, 1, 1, 0, 0,
            InputDevice.SOURCE_MOUSE, 0);
        return automation().injectInputEvent(wheel, true);
    }

    /** The input connection a keyboard would use for the focused field. A word being put together keeps its own. */
    private InputConnection keyboard() throws Exception {
        for (View root : roots()) {
            View focused = root.findFocus();
            if (focused == null || !focused.onCheckIsTextEditor()) continue;
            if (focused == composingIn) return composing;
            InputConnection keyboard = focused.onCreateInputConnection(new EditorInfo());
            if (keyboard == null) continue;
            composing = keyboard;
            composingIn = focused;
            return keyboard;
        }
        return null;
    }

    private boolean text(String words, boolean replaces) throws Exception {
        InputConnection keyboard = keyboard();
        composingIn = null;
        if (keyboard == null) return false;
        keyboard.beginBatchEdit();
        if (replaces) keyboard.performContextMenuAction(android.R.id.selectAll);
        // Takes the place of the word being put together.
        keyboard.commitText(words, 1);
        keyboard.endBatchEdit();
        return true;
    }

    private boolean compose(String words) throws Exception {
        InputConnection keyboard = keyboard();
        return keyboard != null && keyboard.setComposingText(words, 1);
    }

    private static boolean key(String name) {
        int code;
        switch (name) {
            case "Escape": code = KeyEvent.KEYCODE_BACK; break;
            case "Enter": code = KeyEvent.KEYCODE_ENTER; break;
            case "Backspace": code = KeyEvent.KEYCODE_DEL; break;
            case "Delete": code = KeyEvent.KEYCODE_FORWARD_DEL; break;
            case "Home": code = KeyEvent.KEYCODE_MOVE_HOME; break;
            case "End": code = KeyEvent.KEYCODE_MOVE_END; break;
            case "PageUp": code = KeyEvent.KEYCODE_PAGE_UP; break;
            case "PageDown": code = KeyEvent.KEYCODE_PAGE_DOWN; break;
            case "Tab": code = KeyEvent.KEYCODE_TAB; break;
            case "ArrowUp": code = KeyEvent.KEYCODE_DPAD_UP; break;
            case "ArrowDown": code = KeyEvent.KEYCODE_DPAD_DOWN; break;
            case "ArrowLeft": code = KeyEvent.KEYCODE_DPAD_LEFT; break;
            case "ArrowRight": code = KeyEvent.KEYCODE_DPAD_RIGHT; break;
            default: return false;
        }
        long now = SystemClock.uptimeMillis();
        boolean taken = automation().injectInputEvent(new KeyEvent(now, now, KeyEvent.ACTION_DOWN, code, 0), true);
        return automation().injectInputEvent(new KeyEvent(now, now, KeyEvent.ACTION_UP, code, 0), true) && taken;
    }
}
