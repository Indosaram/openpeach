package openpeach.androidhost;

import android.view.ViewConfiguration;
import org.robolectric.annotation.Implements;

/**
 * Leaves ViewConfiguration to Android, which reads it from its own resources. Robolectric's answers are those of Android 2,
 * where a finger had to move twice as far before anything scrolled.
 */
@Implements(ViewConfiguration.class)
public class TouchDistances {}
