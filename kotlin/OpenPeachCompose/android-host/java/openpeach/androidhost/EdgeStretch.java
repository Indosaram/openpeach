package openpeach.androidhost;

import android.widget.EdgeEffect;
import org.robolectric.annotation.Implements;

/**
 * Leaves EdgeEffect to Android, which stretches what is pulled past its end. Robolectric turns that off, because in a test no
 * clock runs that would let it go again, but the host's does.
 */
@Implements(EdgeEffect.class)
public class EdgeStretch {}
