package org.chromium.support_lib_glue;

import java.lang.reflect.InvocationHandler;
import openpeach.androidhost.webview.Support;

/** The class and method androidx.webkit looks for in the installed WebView. */
public final class SupportLibReflectionUtil {
    private SupportLibReflectionUtil() {}

    public static InvocationHandler createWebViewProviderFactory() {
        return Support.factory();
    }
}
