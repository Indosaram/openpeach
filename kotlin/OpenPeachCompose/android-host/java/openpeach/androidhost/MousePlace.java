package openpeach.androidhost;

import android.view.InputDevice;
import android.view.MotionEvent;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.annotation.RealObject;
import org.robolectric.shadows.ShadowMotionEvent;

/**
 * Android hands a mouse event to the view under the cursor. Robolectric keeps no cursor and always answers the top left
 * corner. The place is the one MotionEvent.updateCursorPosition works out: the middle of the pointers.
 */
@Implements(MotionEvent.class)
public class MousePlace extends ShadowMotionEvent {
    @RealObject
    private MotionEvent event;

    @Implementation(minSdk = 29)
    protected float getXCursorPosition() {
        return middle(true);
    }

    @Implementation(minSdk = 29)
    protected float getYCursorPosition() {
        return middle(false);
    }

    private float middle(boolean across) {
        if (event.getSource() != InputDevice.SOURCE_MOUSE) return Float.NaN;
        float sum = 0;
        for (int at = 0; at < event.getPointerCount(); at++) sum += across ? event.getX(at) : event.getY(at);
        return sum / event.getPointerCount();
    }
}
