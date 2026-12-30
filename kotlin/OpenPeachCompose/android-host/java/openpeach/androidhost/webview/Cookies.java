package openpeach.androidhost.webview;

import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.webkit.RoboCookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import java.text.ParseException;
import java.text.SimpleDateFormat;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.ExecutionException;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import openpeach.androidhost.DeviceClock;

/** The app's cookies, which live in Chromium and are the ones its pages send. */
final class Cookies extends RoboCookieManager {
    private static Cookies only;

    private volatile boolean accepts = true;

    static synchronized Cookies get() {
        if (only == null) only = new Cookies();
        return only;
    }

    private static JSONObject call(String method, JSONObject params) {
        try {
            return Chromium.get().send(null, method, params).get();
        } catch (ExecutionException failed) {
            throw new IllegalStateException(failed.getCause());
        } catch (InterruptedException stopped) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(stopped);
        }
    }

    private static <T> void answer(ValueCallback<T> callback, T value) {
        if (callback != null) new Handler(Looper.myLooper() == null ? Looper.getMainLooper() : Looper.myLooper()).post(() -> callback.onReceiveValue(value));
    }

    @Override
    public void setCookie(String url, String value) {
        setCookie(url, value, null);
    }

    @Override
    public void setCookie(String url, String value, ValueCallback<Boolean> callback) {
        try {
            String[] parts = value.split(";");
            int equals = parts[0].indexOf('=');
            JSONObject cookie = new JSONObject().put("url", Addresses.toChromium(url))
                .put("name", equals < 0 ? "" : parts[0].substring(0, equals).trim()).put("value", parts[0].substring(equals + 1).trim());
            for (int at = 1; at < parts.length; at++) {
                String[] pair = parts[at].trim().split("=", 2);
                String said = pair.length > 1 ? pair[1].trim() : "";
                switch (pair[0].toLowerCase(Locale.ROOT)) {
                    case "path": cookie.put("path", said); break;
                    case "domain": cookie.put("domain", said); break;
                    case "secure": cookie.put("secure", true); break;
                    case "httponly": cookie.put("httpOnly", true); break;
                    case "samesite": cookie.put("sameSite", said.substring(0, 1).toUpperCase(Locale.ROOT) + said.substring(1).toLowerCase(Locale.ROOT)); break;
                    // Chromium counts by this computer's clock, whatever the device's says.
                    case "max-age": cookie.put("expires", (System.currentTimeMillis() - DeviceClock.ahead()) / 1000 + Long.parseLong(said)); break;
                    case "expires": if (!cookie.has("expires")) cookie.put("expires", date(said) - DeviceClock.ahead() / 1000); break;
                    default:
                }
            }
            JSONObject all = new JSONObject().put("cookies", new JSONArray().put(cookie));
            boolean done;
            try {
                call("Storage.setCookies", all);
                done = true;
            } catch (IllegalStateException refused) {
                done = false;
            }
            answer(callback, done);
        } catch (JSONException | ParseException | NumberFormatException malformed) {
            answer(callback, false);
        }
    }

    private static long date(String words) throws ParseException {
        SimpleDateFormat format = new SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss zzz", Locale.US);
        format.setTimeZone(TimeZone.getTimeZone("GMT"));
        return format.parse(words.replace('-', ' ')).getTime() / 1000;
    }

    private static JSONArray all() {
        return call("Storage.getCookies", new JSONObject()).optJSONArray("cookies");
    }

    @Override
    public String getCookie(String url) {
        Uri at = Uri.parse(Addresses.toChromium(url));
        String host = at.getHost() == null ? "" : at.getHost();
        String path = at.getPath() == null || at.getPath().isEmpty() ? "/" : at.getPath();
        StringBuilder words = new StringBuilder();
        JSONArray cookies = all();
        for (int index = 0; index < cookies.length(); index++) {
            JSONObject cookie = cookies.optJSONObject(index);
            String domain = cookie.optString("domain");
            boolean sameHost = domain.startsWith(".") ? ("." + host).endsWith(domain) : host.equals(domain);
            String below = cookie.optString("path");
            boolean samePath = path.equals(below) || path.startsWith(below.endsWith("/") ? below : below + "/");
            if (!sameHost || !samePath || cookie.optBoolean("secure") && !"https".equals(at.getScheme())) continue;
            if (words.length() > 0) words.append("; ");
            words.append(cookie.optString("name")).append('=').append(cookie.optString("value"));
        }
        return words.length() == 0 ? null : words.toString();
    }

    @Override
    public boolean hasCookies() {
        return all().length() > 0;
    }

    @Override
    public void removeAllCookies(ValueCallback<Boolean> callback) {
        boolean any = hasCookies();
        call("Storage.clearCookies", new JSONObject());
        answer(callback, any);
    }

    @Override
    public void removeSessionCookies(ValueCallback<Boolean> callback) {
        JSONArray kept = new JSONArray();
        JSONArray cookies = all();
        for (int index = 0; index < cookies.length(); index++) {
            if (!cookies.optJSONObject(index).optBoolean("session")) kept.put(cookies.optJSONObject(index));
        }
        call("Storage.clearCookies", new JSONObject());
        try {
            if (kept.length() > 0) call("Storage.setCookies", new JSONObject().put("cookies", kept));
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
        answer(callback, kept.length() < cookies.length());
    }

    @Override
    public void setAcceptCookie(boolean accept) {
        accepts = accept;
        Page.acceptCookies(accept);
    }

    @Override
    public boolean acceptCookie() {
        return accepts;
    }

    /** Chromium writes cookies to its profile by itself. */
    @Override
    public void flush() {}

    @Override
    public void setAcceptThirdPartyCookies(WebView view, boolean accept) {
        Page.of(view).settings.setAcceptThirdPartyCookies(accept);
    }

    @Override
    public boolean acceptThirdPartyCookies(WebView view) {
        return Page.of(view).settings.getAcceptThirdPartyCookies();
    }
}
