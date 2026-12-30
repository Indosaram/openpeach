package openpeach.androidhost.webview;

import android.net.Uri;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.lang.reflect.InvocationHandler;
import java.util.concurrent.Callable;
import java.util.concurrent.Executor;
import java.util.function.Consumer;

/**
 * The WebView side of androidx.webkit. The library finds it by name, talks through interfaces it brings itself and
 * believes the list of features below, so only what works here is on it.
 */
public final class Support {
    /** org.chromium.support_lib_boundary.util.Features in androidx.webkit 1.14.0. */
    private static final String[] FEATURES = {
        "WEB_MESSAGE_LISTENER", "DOCUMENT_START_SCRIPT:1", "PROXY_OVERRIDE:3", "PROXY_OVERRIDE_REVERSE_BYPASS", "VISUAL_STATE_CALLBACK",
        "GET_WEB_VIEW_CLIENT", "GET_WEB_CHROME_CLIENT", "MULTI_PROCESS_QUERY",
    };

    /** WebViewProviderFactoryBoundaryInterface. */
    public static InvocationHandler factory() {
        return new StandIn(new Support());
    }

    private final InvocationHandler proxies = new StandIn(new Proxies());

    public String[] getSupportedFeatures() { return FEATURES.clone(); }
    public InvocationHandler createWebView(WebView web) { return new StandIn(new View(Page.of(web))); }
    public InvocationHandler getProxyController() { return proxies; }
    public InvocationHandler getStatics() { return new StandIn(new Statics()); }

    private static final class Statics {
        public boolean isMultiProcessEnabled() { return true; }
    }

    /** WebViewProviderBoundaryInterface. */
    private static final class View {
        private final Page page;

        View(Page page) {
            this.page = page;
        }

        public void insertVisualStateCallback(long id, InvocationHandler callback) {
            page.afterNextPicture(() -> StandIn.ask(callback, "VisualStateCallbackBoundaryInterface", "onComplete", id));
        }

        public void addWebMessageListener(String name, String[] origins, InvocationHandler listener) { page.bridge.listen(name, origins, listener); }
        public void removeWebMessageListener(String name) { page.bridge.unlisten(name); }

        public InvocationHandler addDocumentStartJavaScript(String script, String[] origins) {
            Runnable removes = page.bridge.addStartScript(script, origins);
            return new StandIn(new Object() {
                public void remove() { removes.run(); }
            });
        }

        public WebViewClient getWebViewClient() { return page.getWebViewClient(); }
        public WebChromeClient getWebChromeClient() { return page.getWebChromeClient(); }
    }

    /** ProxyControllerBoundaryInterface. */
    private static final class Proxies {
        public void setProxyOverride(String[][] rules, String[] bypass, Runnable then, Executor on) { setProxyOverride(rules, bypass, then, on, false); }

        public void setProxyOverride(String[][] rules, String[] bypass, Runnable then, Executor on, boolean reversed) {
            NetworkGate.get().use(new NetworkGate.Rules(rules, bypass, reversed));
            on.execute(then);
        }

        public void clearProxyOverride(Runnable then, Executor on) {
            NetworkGate.get().use(null);
            on.execute(then);
        }
    }

    /** WebMessageBoundaryInterface, for text. */
    private static final class Message {
        private final String data;

        Message(String data) {
            this.data = data;
        }

        public String getData() { return data; }
        public InvocationHandler[] getPorts() { return new InvocationHandler[0]; }
        public String[] getSupportedFeatures() { return new String[0]; }
    }

    /** JsReplyProxyBoundaryInterface. */
    private static final class Reply {
        private final Consumer<String> answer;
        private Object peer;

        Reply(Consumer<String> answer) {
            this.answer = answer;
        }

        public void postMessage(String message) { answer.accept(message); }

        public synchronized Object getOrCreatePeer(Callable<Object> creates) throws Exception {
            if (peer == null) peer = creates.call();
            return peer;
        }
    }

    static void heard(InvocationHandler listener, WebView web, String data, Uri origin, boolean isMain, Consumer<String> answer) {
        StandIn.ask(listener, "WebMessageListenerBoundaryInterface", "onPostMessage", web, new StandIn(new Message(data)), origin, isMain, new StandIn(new Reply(answer)));
    }
}
