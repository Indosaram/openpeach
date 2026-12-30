package openpeach.androidhost.webview;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.zip.DataFormatException;
import java.util.zip.Inflater;

/** Font files that Chromium on this computer draws as Chromium for Android does. */
public final class FontFile {
    private static final int OPEN_TYPE = 0x4F54544F;
    private static final int TRUE_TYPE = 0x00010000;
    private static final int APPLE_TRUE_TYPE = 0x74727565;
    private static final int WOFF = 0x774F4646;
    private static final int WOFF2 = 0x774F4632;
    /** The bytes before an OpenType file's table directory, and of each of its entries. */
    private static final int SFNT_HEADER = 12;
    private static final int SFNT_ENTRY = 16;
    private static final int WOFF_HEADER = 44;
    private static final int WOFF_ENTRY = 20;
    /** OpenType's F2DOT14, the fraction of an axis a region is told in. */
    static final int ONE = 1 << 14;
    /** The largest text, in CSS pixels, whose ascent is rounded as on Android. An axis has ONE steps up to it, so they are 0.012 pixels. */
    private static final int LARGEST = 200;

    /** The most glyphs a font is hinted with, some 1,400 bytes each. Alphabets have fewer, Korean and Chinese fonts tens of thousands. */
    private static final int MOST_GLYPHS = 4096;
    /** What a font has for its own hints and the outlines that hinted ones replace. */
    private static final String[] HINTS = {"CFF ", "VORG", "cvt ", "fpgm", "prep", "gasp", "hdmx", "LTSH", "VDMX", "DSIG"};
    /** Glyphs of colours or pictures, which stay as they are. */
    private static final String[] PICTURES = {"COLR", "SVG ", "CBDT", "sbix"};

    private FontFile() {}

    /**
     * The font with what makes Chromium draw and measure it as on Android: an empty table of colour glyphs, and Android's
     * rounding of the ascent, and the hinted letters of a font without axes. A file this can't read comes back as it is.
     */
    static byte[] asOnAndroid(byte[] font, float density) throws IOException {
        if (font.length < SFNT_HEADER) return font;
        ByteBuffer from = ByteBuffer.wrap(font);
        switch (from.getInt(0)) {
            case OPEN_TYPE: case TRUE_TYPE: case APPLE_TRUE_TYPE: return whole(from.getInt(0), tables(font), density);
            case WOFF: {
                TreeMap<String, ByteBuffer> tables = new TreeMap<>();
                for (int at = 0; at < from.getShort(12); at++) {
                    int entry = WOFF_HEADER + WOFF_ENTRY * at;
                    tables.put(tag(font, entry), inflated(font, from.getInt(entry + 4), from.getInt(entry + 8), from.getInt(entry + 12)));
                }
                return whole(from.getInt(4), tables, density);
            }
            case WOFF2: {
                int flavor = from.getInt(4);
                // A font collection has another directory, and a page can't name the fonts in it.
                if (flavor != OPEN_TYPE && flavor != TRUE_TYPE && flavor != APPLE_TRUE_TYPE) return font;
                return whole(flavor, Woff2.tables(font), density);
            }
            default: return font;
        }
    }

    private static byte[] whole(int flavor, TreeMap<String, ByteBuffer> tables, float density) throws IOException {
        hinted(flavor, tables, density);
        tables.putAll(added(tables, density));
        return openType(flavor, tables);
    }

    /** Puts hinted outlines in the place of the font's own, where it can. */
    private static void hinted(int flavor, TreeMap<String, ByteBuffer> tables, float density) throws IOException {
        if (tables.containsKey("fvar") || !tables.containsKey("glyf") && !tables.containsKey("CFF ")) return;
        for (String picture : PICTURES) if (tables.containsKey(picture)) return;
        ByteBuffer head = tables.get("head");
        ByteBuffer most = tables.get("maxp");
        if (head == null || most == null || (most.getShort(4) & 0xFFFF) > MOST_GLYPHS) return;
        if (!HintedOutlines.into(tables, openType(flavor, tables), LARGEST, density)) return;
        for (String own : HINTS) tables.remove(own);
    }

    private static ByteBuffer inflated(byte[] font, int at, int packed, int length) throws IOException {
        if (packed == length) return ByteBuffer.wrap(font, at, length).slice();
        Inflater inflater = new Inflater();
        try {
            inflater.setInput(font, at, packed);
            byte[] table = new byte[length];
            if (inflater.inflate(table) != length) throw new IOException("A table of a WOFF font is cut short");
            return ByteBuffer.wrap(table);
        } catch (DataFormatException broken) {
            throw new IOException(broken);
        } finally {
            inflater.end();
        }
    }

    private static Map<String, ByteBuffer> added(Map<String, ByteBuffer> tables, float density) {
        Map<String, ByteBuffer> added = new TreeMap<>();
        if (!tables.containsKey("COLR")) {
            // Chromium for Android draws every page font with Fontations. On macOS and Windows the system draws them, except
            // those with a table of colour glyphs (Blink's web_font_typeface_factory.cc, IsColrCpalColorFontV1). This one is
            // of version 1 without any glyph, with the palette of one colour it can't do without (OpenType's COLR and CPAL chapters).
            added.put("COLR", ByteBuffer.allocate(34).putShort(0, (short) 1));
            added.put("CPAL", ByteBuffer.allocate(18).putShort(2, (short) 1).putShort(4, (short) 1).putShort(6, (short) 1).putInt(8, 14));
        }
        // Another axis would have to be told to every table of a variable font, so those keep this computer's rounding.
        if (!tables.containsKey("fvar") && !tables.containsKey("MVAR")) {
            ascent(tables, density, added);
            // The axis for optical sizes, in CSS pixels from 0 on.
            if (added.containsKey("MVAR") || tables.containsKey("CFF2") || tables.containsKey("gvar")) added.put("fvar", ByteBuffer.allocate(36).putShort(0, (short) 1).putShort(4, (short) 16)
                .putShort(6, (short) 2).putShort(8, (short) 1).putShort(10, (short) 20).putShort(14, (short) 8)
                .putInt(16, 0x6F70737A /* opsz */).putInt(28, LARGEST << 16).putShort(34, (short) 1));
        }
        return added;
    }

    /**
     * Where Chromium rounds a font's descent down, on Android it then moves a pixel from the ascent to the descent (Blink's
     * FontMetrics::AscentDescentWithHacks). That depends on the size of the text, and a font learns the size from CSS through an axis
     * for optical sizes. So the font gets this axis, which changes nothing but the two measures.
     */
    private static void ascent(Map<String, ByteBuffer> tables, float density, Map<String, ByteBuffer> added) {
        ByteBuffer head = tables.get("head");
        ByteBuffer hhea = tables.get("hhea");
        ByteBuffer os2 = tables.get("OS/2");
        if (head == null || hhea == null) return;
        int em = head.getShort(18);
        // OS/2's USE_TYPO_METRICS.
        boolean typographic = os2 != null && (os2.getShort(62) & 1 << 7) != 0;
        int ascent = typographic ? os2.getShort(68) : hhea.getShort(4);
        int descent = -(typographic ? os2.getShort(70) : hhea.getShort(6));
        if (ascent <= 0 || descent <= 0) return;
        // The change at a step of the axis. Between two of them OpenType draws a straight line.
        List<int[]> changes = new ArrayList<>();
        double stepsPerPixel = ONE / (double) LARGEST / density;
        for (int whole = 0; ; whole++) {
            int from = (int) Math.floor((double) whole * em / descent * stepsPerPixel);
            int to = (int) Math.ceil((whole + 0.5) * em / descent * stepsPerPixel);
            if (to >= ONE) break;
            // Smaller text has no whole pixel of ascent to give.
            if (to - from < 4 || (from + 1) / stepsPerPixel * ascent < em) continue;
            changes.add(new int[] {from, 0});
            for (int step : new int[] {from + 1, to - 1}) changes.add(new int[] {step, (int) -Math.round(em * stepsPerPixel / step)});
            changes.add(new int[] {to, 0});
        }
        int regions = changes.size() / 2;
        if (regions == 0) return;

        int store = 12 + 2 * 8;
        int data = 12 + 4 + 6 * regions;
        ByteBuffer mvar = ByteBuffer.allocate(store + data + 6 + 4 * regions);
        mvar.putShort((short) 1).putShort((short) 0).putShort((short) 0).putShort((short) 8).putShort((short) 2).putShort((short) store);
        for (String measure : new String[] {"hasc", "hdsc"}) mvar.put(measure.getBytes(StandardCharsets.ISO_8859_1)).putInt(0);
        mvar.putShort((short) 1).putInt(12).putShort((short) 1).putInt(data);
        mvar.putShort((short) 1).putShort((short) regions);
        for (int at = 0; at < changes.size(); at++) {
            if (changes.get(at)[1] == 0) continue;
            for (int near = at - 1; near <= at + 1; near++) mvar.putShort((short) changes.get(near)[0]);
        }
        mvar.putShort((short) 1).putShort((short) regions).putShort((short) regions);
        for (int region = 0; region < regions; region++) mvar.putShort((short) region);
        for (int[] change : changes) if (change[1] != 0) mvar.putShort((short) change[1]);
        added.put("MVAR", mvar);
    }

    /** The tables of an OpenType file that isn't a collection. */
    public static TreeMap<String, ByteBuffer> tables(byte[] font) {
        ByteBuffer from = ByteBuffer.wrap(font);
        TreeMap<String, ByteBuffer> tables = new TreeMap<>();
        for (int at = 0; at < from.getShort(4); at++) {
            int entry = SFNT_HEADER + SFNT_ENTRY * at;
            tables.put(tag(font, entry), ByteBuffer.wrap(font, from.getInt(entry + 8), from.getInt(entry + 12)).slice());
        }
        return tables;
    }

    public static byte[] openType(int flavor, TreeMap<String, ByteBuffer> tables) {
        int size = SFNT_HEADER + SFNT_ENTRY * tables.size();
        for (ByteBuffer table : tables.values()) size += padded(table.capacity());
        ByteBuffer to = ByteBuffer.allocate(size);
        int most = Integer.highestOneBit(tables.size());
        to.putInt(flavor).putShort((short) tables.size()).putShort((short) (SFNT_ENTRY * most))
            .putShort((short) Integer.numberOfTrailingZeros(most)).putShort((short) (SFNT_ENTRY * (tables.size() - most)));
        int at = SFNT_HEADER + SFNT_ENTRY * tables.size();
        for (Map.Entry<String, ByteBuffer> each : tables.entrySet()) {
            byte[] table = bytes(each.getValue());
            // Chromium works out the checksum itself.
            to.put(each.getKey().getBytes(StandardCharsets.ISO_8859_1)).putInt(0).putInt(at).putInt(table.length);
            ((ByteBuffer) to.duplicate().position(at)).put(table);
            at += padded(table.length);
        }
        return to.array();
    }

    /** All of a table, wherever its buffer stands. */
    private static byte[] bytes(ByteBuffer table) {
        return Arrays.copyOfRange(table.array(), table.arrayOffset(), table.arrayOffset() + table.capacity());
    }

    private static String tag(byte[] font, int at) {
        return new String(font, at, 4, StandardCharsets.ISO_8859_1);
    }

    private static int padded(int length) {
        return (length + 3) & ~3;
    }
}
