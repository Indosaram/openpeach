package openpeach.androidhost;

import android.view.WindowInsets;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.annotation.RealObject;
import org.robolectric.shadow.api.Shadow;
import org.robolectric.shadows.ShadowInsetsSource;
import org.robolectric.util.ReflectionHelpers;

/** Tells windows, as the system does with gesture navigation, not to draw a scrim behind the navigation bar. */
@Implements(className = "android.view.InsetsSource", minSdk = 29, isInAndroidSdk = false)
public class GestureBarSource extends ShadowInsetsSource {
    @RealObject private Object real;

    /** Android 14 is the first to let a bar say this. Before, the resource config_navBarNeedsScrim alone decides. */
    @Implementation(minSdk = 34)
    protected int getFlags() {
        int flags = Shadow.directlyOn(real, "android.view.InsetsSource", "getFlags");
        int type = ReflectionHelpers.callInstanceMethod(real, "getType");
        if (type != WindowInsets.Type.navigationBars() || !DeviceResources.hasGestures()) return flags;
        return flags | ReflectionHelpers.<Integer>getStaticField(real.getClass(), "FLAG_SUPPRESS_SCRIM");
    }
}
