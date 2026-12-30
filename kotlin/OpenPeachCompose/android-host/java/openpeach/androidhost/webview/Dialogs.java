package openpeach.androidhost.webview;

import android.webkit.JsPromptResult;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import java.lang.reflect.Constructor;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Proxy;
import org.json.JSONObject;

/** alert, confirm, prompt and beforeunload: the app's WebChromeClient answers, or the framework's own dialog does. */
final class Dialogs {
    private Dialogs() {}

    /** android.webkit.JsDialogHelper's types. */
    private static int type(String name) {
        switch (name) {
            case "alert": return 1;
            case "confirm": return 2;
            case "prompt": return 3;
            default: return 4;
        }
    }

    static void show(Page page, WebChromeClient chrome, JSONObject asked) {
        try {
            Class<?> receiver = Class.forName("android.webkit.JsResult$ResultReceiver");
            InvocationHandler completes = (proxy, method, args) -> {
                boolean accepted = (Boolean) args[0].getClass().getMethod("getResult").invoke(args[0]);
                Object words = args[0].getClass().getMethod("getStringResult").invoke(args[0]);
                JSONObject answer = Page.json("accept", accepted);
                if (words != null) answer.put("promptText", words);
                page.send("Page.handleJavaScriptDialog", answer);
                return null;
            };
            Constructor<JsPromptResult> make = JsPromptResult.class.getConstructor(receiver);
            JsPromptResult result = make.newInstance(Proxy.newProxyInstance(receiver.getClassLoader(), new Class<?>[] {receiver}, completes));
            if (chrome == null) {
                result.cancel();
                return;
            }
            Class<?> helper = Class.forName("android.webkit.JsDialogHelper");
            Object dialog = helper.getConstructor(JsPromptResult.class, int.class, String.class, String.class, String.class)
                .newInstance(result, type(asked.optString("type")), asked.optString("defaultPrompt"), asked.optString("message"), Addresses.toAndroid(asked.optString("url")));
            boolean taken = (Boolean) helper.getMethod("invokeCallback", WebChromeClient.class, WebView.class).invoke(dialog, chrome, page.web);
            if (!taken) helper.getMethod("showDialog", android.content.Context.class).invoke(dialog, page.web.getContext());
        } catch (ReflectiveOperationException failed) {
            throw new IllegalStateException(failed);
        }
    }
}
