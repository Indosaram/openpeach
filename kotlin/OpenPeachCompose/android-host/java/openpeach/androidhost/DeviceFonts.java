package openpeach.androidhost;

import java.io.File;
import javax.annotation.Priority;
import org.robolectric.nativeruntime.DefaultNativeRuntimeLoader;
import org.robolectric.util.TempDirectory;

/** Reads a chosen phone's system fonts instead of the few Robolectric brings. */
@Priority(1)
public final class DeviceFonts extends DefaultNativeRuntimeLoader {
    /** Runs after Robolectric named its own directory and before the framework reads fonts.xml in it. */
    @Override
    protected void maybeCopyExtraResources(TempDirectory extracted) {
        String fonts = System.getProperty("openpeach.fonts");
        if (fonts != null) System.setProperty("robolectric.nativeruntime.fontdir", fonts + File.separator);
    }
}
