package openpeach.androidhost.webview;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Android's WebView opens any scheme an app answers for in shouldInterceptRequest, such as app://page/. Desktop
 * Chromium hands a scheme it doesn't know to the system, so those pages live at a reversible http address under
 * .localhost, which browsers never resolve and treat as secure. The app only ever sees its own address.
 */
final class Addresses {
    /** The schemes Chromium loads itself. */
    private static final Set<String> KNOWN = new HashSet<>(Arrays.asList(
        "http", "https", "ws", "wss", "file", "data", "blob", "about", "javascript", "filesystem", "mediastream", "chrome-error"));
    private static final String TOP = ".scheme.localhost";
    private static final String OPAQUE = "-opaque";
    private static final Pattern ANY = Pattern.compile("^([a-zA-Z][a-zA-Z0-9+.-]*):(?://([^/?#]*))?(.*)$", Pattern.DOTALL);
    private static final Pattern OURS =
        Pattern.compile("^http://(?:([a-z0-9.-]*)\\.)?([a-z0-9-]+)\\.scheme\\.localhost(:\\d+)?(.*)$", Pattern.DOTALL);

    private Addresses() {}

    static boolean isApps(String url) {
        Matcher parts = ANY.matcher(url);
        return parts.matches() && !KNOWN.contains(parts.group(1).toLowerCase());
    }

    static String toChromium(String url) {
        Matcher parts = ANY.matcher(url);
        if (!parts.matches() || KNOWN.contains(parts.group(1).toLowerCase())) return url;
        String host = parts.group(2);
        String rest = parts.group(3);
        if (host == null) return "http://" + OPAQUE + "." + escape(parts.group(1)) + TOP + "/" + rest;
        String port = "";
        Matcher numbered = Pattern.compile("^(.*)(:\\d+)$").matcher(host);
        if (numbered.matches()) {
            host = numbered.group(1);
            port = numbered.group(2);
        }
        if (rest.isEmpty() || rest.charAt(0) != '/') rest = "/" + rest;
        return "http://" + (host.isEmpty() ? "" : escape(host).replace("-2e", ".") + ".") + escape(parts.group(1)) + TOP + port + rest;
    }

    static String toAndroid(String url) {
        Matcher parts = OURS.matcher(url);
        if (!parts.matches()) return url;
        String scheme = unescape(parts.group(2));
        String host = parts.group(1) == null ? "" : parts.group(1);
        String rest = parts.group(4);
        if (host.equals(OPAQUE)) return scheme + ":" + (rest.isEmpty() ? "" : rest.substring(1));
        return scheme + "://" + unescape(host) + (parts.group(3) == null ? "" : parts.group(3)) + rest;
    }

    /** A regular expression, in JavaScript's words, for the origins one of WebViewCompat's allowed origin rules names. */
    static String originPattern(String rule) {
        if (rule.equals("*")) return ".*";
        Matcher parts = ANY.matcher(rule);
        if (!parts.matches() || parts.group(2) == null) throw new IllegalArgumentException("allowedOriginRules has no origin in " + rule);
        String host = parts.group(2);
        if (host.isEmpty()) return "^http://(?:[^/]+\\.)?" + plain(escape(parts.group(1)) + TOP) + "(?::\\d+)?$";
        boolean below = host.startsWith("*.");
        Matcher origin = ANY.matcher(toChromium(parts.group(1) + "://" + (below ? host.substring(2) : host)));
        if (!origin.matches()) throw new IllegalArgumentException(rule);
        String port = parts.group(1).equals("https") ? ":443$" : ":80$";
        return "^" + origin.group(1) + "://" + (below ? "[^/]+\\." : "") + plain(origin.group(2).replaceFirst(port, "")) + "$";
    }

    private static String plain(String words) {
        return words.replaceAll("[^a-zA-Z0-9]", "\\\\$0");
    }

    /** Lets a page's content security policy name the app's schemes: Chromium checks where such a frame really lives. */
    static String policy(String policy, String pageUrl) {
        StringBuilder widened = new StringBuilder();
        for (String word : policy.split("(?<=[\\s;,])|(?=[\\s;,])")) {
            widened.append(word);
            if (word.equals("'self'") && isApps(pageUrl)) {
                widened.append(' ').append(pageUrl.replaceFirst("^([^:]+://[^/?#]*).*$", "$1"));
            } else if (word.endsWith(":") && isApps(word)) {
                String scheme = escape(word.substring(0, word.length() - 1)) + TOP;
                widened.append(" http://").append(scheme).append(" http://*.").append(scheme);
            } else if (word.contains("://") && isApps(word) && !word.contains("*")) {
                widened.append(' ').append(toChromium(word));
            }
        }
        return widened.toString();
    }

    private static final Pattern META = Pattern.compile("<meta\\b[^>]*>", Pattern.CASE_INSENSITIVE);
    private static final Pattern POLICY =
        Pattern.compile("http-equiv\\s*=\\s*[\"']?content-security-policy", Pattern.CASE_INSENSITIVE);
    private static final Pattern CONTENT = Pattern.compile("(content\\s*=\\s*)(\"[^\"]*\"|'[^']*')", Pattern.CASE_INSENSITIVE);

    /** The same for a policy written in the page itself. */
    static String policyInPage(String html, String pageUrl) {
        Matcher tags = META.matcher(html);
        StringBuffer changed = new StringBuffer();
        while (tags.find()) {
            String tag = tags.group();
            Matcher content = CONTENT.matcher(tag);
            if (POLICY.matcher(tag).find() && content.find()) {
                String quoted = content.group(2);
                String policy = policy(quoted.substring(1, quoted.length() - 1), pageUrl);
                tag = tag.substring(0, content.start(2)) + quoted.charAt(0) + policy + quoted.charAt(0) + tag.substring(content.end(2));
            }
            tags.appendReplacement(changed, Matcher.quoteReplacement(tag));
        }
        return tags.appendTail(changed).toString();
    }

    /** Anything but a-z and 0-9 becomes -hex, which survives a host name's lower-casing. */
    private static String escape(String words) {
        StringBuilder escaped = new StringBuilder();
        for (byte letter : words.getBytes(StandardCharsets.UTF_8)) {
            boolean plain = letter >= 'a' && letter <= 'z' || letter >= '0' && letter <= '9';
            if (plain) escaped.append((char) letter);
            else escaped.append(String.format("-%02x", letter));
        }
        return escaped.toString();
    }

    private static String unescape(String host) {
        byte[] letters = new byte[host.length()];
        int count = 0;
        for (int at = 0; at < host.length(); at++) {
            if (host.charAt(at) == '-') {
                letters[count++] = (byte) Integer.parseInt(host.substring(at + 1, at + 3), 16);
                at += 2;
            } else {
                letters[count++] = (byte) host.charAt(at);
            }
        }
        return new String(letters, 0, count, StandardCharsets.UTF_8);
    }
}
