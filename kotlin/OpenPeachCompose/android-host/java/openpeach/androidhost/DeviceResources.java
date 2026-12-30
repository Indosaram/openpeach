package openpeach.androidhost;

import android.content.res.Resources;
import java.util.HashMap;
import java.util.Map;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.annotation.RealObject;
import org.robolectric.shadow.api.Shadow;
import org.robolectric.shadows.ShadowResources;
import org.robolectric.util.ReflectionHelpers.ClassParameter;

/**
 * The framework resources a phone's vendor overlays: without them the framework is a generic device with three
 * navigation buttons, which draws a scrim under them and measures its bars by default heights.
 */
@Implements(Resources.class)
public class DeviceResources extends ShadowResources {
    private static final Map<Integer, Object> OVERLAY = new HashMap<>();
    private static boolean gestures;

    @RealObject private Resources real;

    /** @param navigation android.view.WindowManagerPolicyConstants.NAV_BAR_MODE_*: three buttons, two buttons or gestures */
    static void overlay(int statusBarPx, int navigationBarPx, int navigation) {
        // AOSP frameworks/base/packages/overlays/NavigationBarMode*Overlay/res/values/config.xml
        gestures = navigation == 2;
        put("config_navBarInteractionMode", "integer", navigation);
        put("config_navBarNeedsScrim", "bool", !gestures);
        put("config_navBarTapThrough", "bool", gestures);
        put("status_bar_height", "dimen", statusBarPx);
        put("navigation_bar_height", "dimen", navigationBarPx);
    }

    static boolean hasGestures() {
        return gestures;
    }

    private static void put(String name, String type, Object value) {
        int id = Resources.getSystem().getIdentifier(name, type, "android");
        // Older frameworks lack some of them.
        if (id != 0) OVERLAY.put(id, value);
    }

    @Implementation
    protected boolean getBoolean(int id) {
        return read(id, "getBoolean", Boolean.class);
    }

    @Implementation
    protected int getInteger(int id) {
        return read(id, "getInteger", Integer.class);
    }

    @Implementation
    protected int getDimensionPixelSize(int id) {
        return read(id, "getDimensionPixelSize", Integer.class);
    }

    private <T> T read(int id, String method, Class<T> type) {
        Object value = OVERLAY.get(id);
        if (value == null) value = Shadow.directlyOn(real, Resources.class, method, ClassParameter.from(int.class, id));
        return type.cast(value);
    }
}
