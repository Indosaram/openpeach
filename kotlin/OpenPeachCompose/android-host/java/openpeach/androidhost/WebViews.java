package openpeach.androidhost;

import android.content.pm.PackageInfo;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import openpeach.androidhost.webview.Provider;
import org.robolectric.annotation.ClassName;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowViewGroup;

/**
 * Gives android.webkit back to the framework. Robolectric replaces these classes with fakes that show nothing; without
 * them the framework's own code runs and asks its provider, which here is a real Chromium.
 */
final class WebViews {
    private WebViews() {}

    @Implements(WebView.class)
    public static class View extends ShadowViewGroup {}

    @Implements(CookieManager.class)
    public static class Cookies {}

    @Implements(WebSettings.class)
    public static class Settings {}

    @Implements(className = "android.webkit.WebViewFactory", isInAndroidSdk = false)
    public static class Factory {
        @Implementation
        protected static @ClassName("android.webkit.WebViewFactoryProvider") Object getProvider() {
            return Provider.get();
        }

        @Implementation
        protected static PackageInfo getLoadedPackageInfo() {
            return Provider.installed();
        }
    }
}
