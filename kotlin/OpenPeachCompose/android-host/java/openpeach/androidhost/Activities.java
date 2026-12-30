package openpeach.androidhost;

import android.app.Activity;
import android.app.Application;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.ResolveInfo;
import android.content.res.Configuration;
import android.content.res.TypedArray;
import android.os.Bundle;
import android.os.Looper;
import android.util.Log;
import android.view.View;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.Iterator;
import org.robolectric.Robolectric;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.Shadows;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.shadows.ShadowActivity;
import org.robolectric.shadows.ShadowChoreographer;

/** The app's task: opens the activities it starts and closes the ones it finishes, as Android's activity manager does. */
final class Activities {
    private static final class Open {
        final ActivityController<? extends Activity> controller;
        final int requestCode;
        boolean paused;
        boolean stopped;
        Configuration seen = now();

        Open(ActivityController<? extends Activity> controller, int requestCode) {
            this.controller = controller;
            this.requestCode = requestCode;
        }
    }

    /** The one in front is first. */
    private final Deque<Open> opened = new ArrayDeque<>();

    ActivityController<? extends Activity> front() {
        return opened.isEmpty() ? null : opened.peek().controller;
    }

    void open(Intent intent, int requestCode) throws ClassNotFoundException {
        Application app = RuntimeEnvironment.getApplication();
        ComponentName named = intent.getComponent();
        Class<? extends Activity> type = Class.forName(named.getClassName(), true, app.getClassLoader()).asSubclass(Activity.class);
        Open below = opened.peek();
        if (below != null) pause(below);
        ActivityController<? extends Activity> controller = Robolectric.buildActivity(type, intent);
        opened.push(new Open(controller, requestCode));
        show(controller.create((Bundle) null).start().postCreate(null).resume());
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_CLEAR_TASK) != 0) {
            for (Open each : opened) if (each.controller != controller) each.controller.get().finish();
        }
        if (below != null && !showsWhatIsBelow(controller.get())) stop(below);
    }

    /** The device looks different: the activity in front takes that on now, one behind it when it shows again. */
    void configurationChanged() {
        if (!opened.isEmpty()) takeOn(opened.peek());
    }

    private static Configuration now() {
        return new Configuration(RuntimeEnvironment.getApplication().getResources().getConfiguration());
    }

    private static void takeOn(Open one) {
        one.seen = now();
        Activity before = one.controller.get();
        View decor = before.getWindow().getDecorView();
        one.controller.configurationChange();
        if (one.controller.get() == before) return;
        // It was made anew. Robolectric leaves the old window up and doesn't show the new one.
        if (decor.isAttachedToWindow()) before.getWindowManager().removeViewImmediate(decor);
        show(one.controller);
    }

    /** A window belongs to the screen from its first frame on, which comes a frame's time later. */
    private static void show(ActivityController<? extends Activity> controller) {
        controller.visible();
        // The looper counts whole milliseconds.
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(ShadowChoreographer.getFrameDelay().plusMillis(1));
        controller.topActivityResumed(true).windowFocusChanged(true);
    }

    /** Catches up with what the app asked for since the last time. */
    void settle() throws ClassNotFoundException {
        for (ShadowActivity.IntentForResult next; !opened.isEmpty() && (next = Shadows.shadowOf(front().get()).getNextStartedActivityForResult()) != null; ) {
            Intent own = resolved(next.intent);
            if (own != null) open(own, next.requestCode);
            else Log.i("ActivityTaskManager", "No other app runs here to open " + next.intent);
        }
        boolean uncovered = false;
        for (Iterator<Open> all = opened.iterator(); all.hasNext(); ) {
            Open each = all.next();
            Activity activity = each.controller.get();
            if (!activity.isFinishing()) {
                if (uncovered) front(each);
                break;
            }
            uncovered = true;
            ShadowActivity ended = Shadows.shadowOf(activity);
            all.remove();
            close(each);
            Open below = opened.peek();
            if (below != null && each.requestCode >= 0) {
                Shadows.shadowOf(below.controller.get()).internalCallDispatchActivityResult(null, each.requestCode, ended.getResultCode(), ended.getResultIntent());
            }
        }
        // Those behind the front one close without anyone seeing it.
        for (Iterator<Open> all = opened.iterator(); all.hasNext(); ) {
            Open each = all.next();
            if (!each.controller.get().isFinishing()) continue;
            all.remove();
            close(each);
        }
    }

    /** The app's own activity for an intent, by name or by the manifest's filters, or null when another app would answer. */
    private static Intent resolved(Intent intent) {
        Application app = RuntimeEnvironment.getApplication();
        ResolveInfo found = app.getPackageManager().resolveActivity(intent, 0);
        ActivityInfo activity = found == null ? null : found.activityInfo;
        if (activity == null || !activity.packageName.equals(app.getPackageName())) return null;
        return new Intent(intent).setComponent(new ComponentName(app, activity.targetActivity == null ? activity.name : activity.targetActivity));
    }

    private static boolean showsWhatIsBelow(Activity activity) {
        TypedArray style = activity.getTheme().obtainStyledAttributes(new int[] {android.R.attr.windowIsTranslucent, android.R.attr.windowIsFloating});
        boolean shows = style.getBoolean(0, false) || style.getBoolean(1, false);
        style.recycle();
        return shows;
    }

    private static void pause(Open one) {
        if (!one.paused) one.controller.topActivityResumed(false).pause();
        one.paused = true;
    }

    private static void stop(Open one) {
        one.controller.stop();
        one.stopped = true;
        one.controller.get().getWindow().getDecorView().setVisibility(View.INVISIBLE);
    }

    private static void front(Open one) {
        if (one.stopped) one.controller.restart();
        one.stopped = false;
        one.controller.get().getWindow().getDecorView().setVisibility(View.VISIBLE);
        one.paused = false;
        one.controller.resume().topActivityResumed(true).windowFocusChanged(true);
        if (!now().equals(one.seen)) takeOn(one);
    }

    private static void close(Open one) {
        Activity activity = one.controller.get();
        View decor = activity.getWindow().getDecorView();
        pause(one);
        if (!one.stopped) one.controller.stop();
        one.controller.destroy();
        if (decor.isAttachedToWindow()) activity.getWindowManager().removeViewImmediate(decor);
    }
}
