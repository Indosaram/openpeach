package openpeach.androidhost.webview;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebStorage;
import android.webkit.WebView;
import java.util.List;

/** android.webkit.WebViewFactoryProvider, the object Android loads out of the installed WebView package. */
public final class Provider {
    private static Object only;

    public static synchronized Object get() {
        if (only == null) only = StandIn.as("android.webkit.WebViewFactoryProvider", new Provider());
        return only;
    }

    /** The WebView package an app sees: Chrome's own version, with the version code Chromium's build gives an APK of it. */
    public static PackageInfo installed() {
        if (!Chromium.isInstalled()) return null;
        PackageInfo info = new PackageInfo();
        info.packageName = "com.google.android.webview";
        info.versionName = Chromium.get().version();
        String[] parts = info.versionName.split("\\.");
        // chromium/src build/util/android_chrome_version.py: BUILD and PATCH, then two digits for the package variant.
        info.setLongVersionCode((Integer.parseInt(parts[2]) * 1000L + Integer.parseInt(parts[3])) * 100);
        info.applicationInfo = new ApplicationInfo();
        info.applicationInfo.packageName = info.packageName;
        info.applicationInfo.enabled = true;
        return info;
    }

    private final Object statics = StandIn.as("android.webkit.WebViewFactoryProvider$Statics", new Statics());

    public Object getStatics() { return statics; }
    public CookieManager getCookieManager() { return Cookies.get(); }
    public WebStorage getWebStorage() { return WebStorage.getInstance(); }
    public ClassLoader getWebViewClassLoader() { return Provider.class.getClassLoader(); }

    /** The second one is a WebView.PrivateAccess, which the SDK hides. */
    public Object createWebView(WebView web, Object access) {
        return StandIn.as("android.webkit.WebViewProvider", new Page(web, access));
    }

    private static final class Statics {
        public String getDefaultUserAgent(Context context) { return Page.userAgent(context, Chromium.get().version()); }
        public String findAddress(String words) { return null; }
        public void setWebContentsDebuggingEnabled(boolean on) {}
        public void freeMemoryForTests() {}
        public void enableSlowWholeDocumentDraw() {}
        public Uri getSafeBrowsingPrivacyPolicyUrl() { return Uri.parse("https://policies.google.com/privacy"); }
        public void initSafeBrowsing(Context context, ValueCallback<Boolean> done) { if (done != null) done.onReceiveValue(false); }
        public void setSafeBrowsingWhitelist(List<String> hosts, ValueCallback<Boolean> done) { if (done != null) done.onReceiveValue(false); }
        public void clearClientCertPreferences(Runnable done) { if (done != null) done.run(); }
    }
}
