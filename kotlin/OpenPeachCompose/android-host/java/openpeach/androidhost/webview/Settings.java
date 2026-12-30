package openpeach.androidhost.webview;

import android.content.Context;
import android.provider.Settings.System;
import org.robolectric.fakes.RoboWebSettings;

/** What the app set on a WebView. Robolectric's class keeps the values; these are Android's own starting ones. */
final class Settings extends RoboWebSettings {
    private final String defaultAgent;
    private String agent;

    Settings(Context context, String defaultAgent) {
        this.defaultAgent = defaultAgent;
        // WebSettings: "The default value is true for apps targeting Build.VERSION_CODES.Q and below, and false" above.
        setAllowFileAccess(context.getApplicationInfo().targetSdkVersion <= android.os.Build.VERSION_CODES.Q);
        setAllowContentAccess(true);
        setLoadsImagesAutomatically(true);
        // Chromium's AwSettings multiplies the text zoom by the system's font scale.
        setTextZoom(Math.round(100 * System.getFloat(context.getContentResolver(), System.FONT_SCALE, 1f)));
    }

    @Override
    public synchronized void setUserAgentString(String wanted) {
        agent = wanted;
    }

    @Override
    public synchronized String getUserAgentString() {
        return agent == null || agent.isEmpty() ? defaultAgent : agent;
    }
}
