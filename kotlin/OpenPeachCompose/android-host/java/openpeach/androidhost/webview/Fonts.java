package openpeach.androidhost.webview;

import android.util.Base64;
import android.util.Log;
import android.util.Xml;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParser;
import org.xmlpull.v1.XmlPullParserException;

/** The device's system fonts for its pages: the same fonts.xml and files the framework draws its text with. */
final class Fonts {
    private static final String MARK = "Android ";

    /** What Chromium for Android calls these by default: components/embedder_support/android WebSettings and Blink's font_cache_android.cc. */
    private static final String[][] GENERIC = {
        {"sans-serif", "sans-serif"}, {"system-ui", "sans-serif"}, {"serif", "serif"}, {"monospace", "monospace"},
        {"cursive", "cursive"}, {"fantasy", "fantasy"},
    };

    private static final class Face {
        String file;
        String style;
        String stretch = "100%";
        int lightest;
        int boldest;

        Face(String file, String style, int weight) {
            this.file = file;
            this.style = style;
            lightest = boldest = weight;
        }

        JSONObject described() {
            String weight = lightest == boldest ? String.valueOf(lightest) : lightest + " " + boldest;
            return Page.json("file", file, "style", style, "weight", weight, "stretch", stretch);
        }
    }

    private static String scriptFor;
    private static String script;

    private Fonts() {}

    private static File directory() {
        // Robolectric names it once its native runtime runs, which any window needs.
        String named = System.getProperty("robolectric.nativeruntime.fontdir");
        return named == null ? null : new File(named);
    }

    /** The call of webview-fonts.js for this device, or null without its fonts. */
    static synchronized String script(Locale locale, float density) {
        String wanted = locale.toLanguageTag() + " " + density;
        if (wanted.equals(scriptFor)) return script;
        File fonts = directory();
        if (fonts == null) return null;
        try (InputStream in = new FileInputStream(new File(fonts, "fonts.xml"))) {
            XmlPullParser xml = Xml.newPullParser();
            xml.setInput(in, null);
            JSONObject read = read(xml, locale);
            File least = null;
            for (File each : fonts.listFiles((dir, name) -> name.endsWith(".ttf"))) if (least == null || each.length() < least.length()) least = each;
            if (least == null) return null;
            JSONObject files = new JSONObject().put(least.getName(), bytes(least.getName(), density));
            JSONArray faces = read.getJSONObject("families").optJSONArray("sans-serif");
            for (int at = 0; faces != null && at < faces.length(); at++) {
                String file = faces.getJSONObject(at).getString("file");
                if (!files.has(file)) files.put(file, bytes(file, density));
            }
            read.put("blank", least.getName()).put("mark", MARK).put("files", files);
            script = "(" + Bridge.script("webview-fonts.js").trim() + ")(" + read + ");";
            scriptFor = wanted;
            return script;
        } catch (IOException | XmlPullParserException | JSONException unread) {
            Log.w(StandIn.LOG, "Pages get this computer's fonts, because the device's can't be read", unread);
            return null;
        }
    }

    private static JSONObject read(XmlPullParser xml, Locale locale) throws IOException, XmlPullParserException, JSONException {
        Map<String, List<Face>> named = new LinkedHashMap<>();
        Map<String, String[]> aliases = new LinkedHashMap<>();
        JSONArray fallback = new JSONArray();
        List<Face> family = null;
        Face face = null;
        for (int event = xml.next(); event != XmlPullParser.END_DOCUMENT; event = xml.next()) {
            if (event != XmlPullParser.START_TAG) continue;
            String tag = xml.getName();
            if (tag.equals("family")) {
                String name = xml.getAttributeValue(null, "name");
                String language = xml.getAttributeValue(null, "lang");
                face = null;
                boolean emoji = "und-Zsye".equals(language) && !"true".equals(xml.getAttributeValue(null, "ignore"));
                String called = name != null ? name : emoji ? "emoji" : language != null && speaks(language, locale) ? language : null;
                // fonts.xml is in order of preference, and one family for each purpose is all a page can name.
                family = called == null || named.containsKey(called) ? null : new ArrayList<>();
                if (family == null) continue;
                named.put(called, family);
                if (name == null) {
                    // Android prefers the emoji font for what Unicode shows as a picture, and the languages' fonts for other scripts.
                    fallback.put(Page.json("name", MARK + called, "letters", emoji ? "\\p{Emoji_Presentation}|\\u{fe0f}" : "[\\p{L}--\\p{Script=Latin}]"));
                }
            } else if (tag.equals("alias")) {
                aliases.put(xml.getAttributeValue(null, "name"), new String[] {xml.getAttributeValue(null, "to"), xml.getAttributeValue(null, "weight")});
            } else if (tag.equals("font") && family != null) {
                String weight = xml.getAttributeValue(null, "weight");
                String style = xml.getAttributeValue(null, "style");
                boolean other = xml.getAttributeValue(null, "fallbackFor") != null;
                String file = text(xml);
                face = new Face(file, style == null ? "normal" : style, weight == null ? 400 : Integer.parseInt(weight));
                // A font collection has several fonts in one file, which a page can't ask for.
                if (!other && !file.endsWith(".ttc")) family.add(face);
                // The parser may already stand on the font's first axis.
                if (xml.getEventType() == XmlPullParser.START_TAG) stretch(xml, face);
            } else if (tag.equals("axis") && face != null) {
                stretch(xml, face);
            }
        }
        JSONObject families = new JSONObject();
        for (Map.Entry<String, List<Face>> each : named.entrySet()) put(families, each.getKey(), each.getValue(), null);
        for (Map.Entry<String, String[]> alias : aliases.entrySet()) {
            List<Face> its = named.get(alias.getValue()[0]);
            if (its != null) put(families, alias.getKey(), its, alias.getValue()[1]);
        }
        JSONObject generic = new JSONObject();
        for (String[] pair : GENERIC) if (families.has(pair[1])) generic.put(pair[0], MARK + pair[1]);
        return Page.json("families", families, "generic", generic, "fallback", fallback);
    }

    private static void stretch(XmlPullParser xml, Face face) {
        if ("wdth".equals(xml.getAttributeValue(null, "tag"))) face.stretch = xml.getAttributeValue(null, "stylevalue") + "%";
    }

    /** CSS compares names of families without their case. A variable font is one face with all its weights. */
    private static void put(JSONObject families, String name, List<Face> its, String weight) throws JSONException {
        Map<String, Face> faces = new LinkedHashMap<>();
        for (Face each : its) {
            if (weight != null && each.lightest != Integer.parseInt(weight)) continue;
            // Chromium can't set a web font's italic axis, but it slants the upright face itself.
            if (each.style.equals("italic") && faces.containsKey(each.file + " normal " + each.stretch)) continue;
            Face whole = faces.computeIfAbsent(each.file + " " + each.style + " " + each.stretch, key -> {
                Face made = new Face(each.file, each.style, each.lightest);
                made.stretch = each.stretch;
                return made;
            });
            whole.lightest = Math.min(whole.lightest, each.lightest);
            whole.boldest = Math.max(whole.boldest, each.boldest);
        }
        JSONArray listed = new JSONArray();
        for (Face each : faces.values()) listed.put(each.described());
        if (listed.length() > 0) families.put(name.toLowerCase(Locale.ROOT), listed);
    }

    private static boolean speaks(String languages, Locale locale) {
        for (String tag : languages.split("[,\\s]+")) {
            if (Locale.forLanguageTag(tag).getLanguage().equals(locale.getLanguage())) return true;
        }
        return false;
    }

    /** A font's file name stands between its attributes and its axes. */
    private static String text(XmlPullParser xml) throws IOException, XmlPullParserException {
        StringBuilder words = new StringBuilder();
        while (xml.next() == XmlPullParser.TEXT) words.append(xml.getText());
        return words.toString().trim();
    }

    /** A font file of the device in base64, for the script that asked for it by the name it was given. */
    static String bytes(String name, float density) throws IOException {
        return Base64.encodeToString(FontFile.asOnAndroid(Files.readAllBytes(new File(directory(), new File(name).getName()).toPath()), density), Base64.NO_WRAP);
    }

    /** A font that a page brings in its own style sheet, both in base64. */
    static String ofPage(String words, float density) throws IOException {
        return Base64.encodeToString(FontFile.asOnAndroid(Base64.decode(words, Base64.DEFAULT), density), Base64.NO_WRAP);
    }
}
