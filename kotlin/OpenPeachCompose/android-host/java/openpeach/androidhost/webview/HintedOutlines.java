package openpeach.androidhost.webview;

import static org.lwjgl.util.freetype.FreeType.*;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.lwjgl.PointerBuffer;
import org.lwjgl.system.MemoryStack;
import org.lwjgl.system.MemoryUtil;
import org.lwjgl.util.freetype.FT_Face;
import org.lwjgl.util.freetype.FT_Outline;
import org.lwjgl.util.freetype.FT_Vector;

/**
 * A font's letters as Chromium for Android draws them: with FreeType's automatic hinter in its light mode (gfx's
 * font_render_params_skia.cc), which moves their level parts to whole rows of pixels. Chromium for macOS can't hint, so
 * the letters of each size of text become a variation of the font along its axis for optical sizes.
 */
final class HintedOutlines {
    /** Twice the sizes of text in CSS pixels that are hinted: every half from 10 to 20, and whole ones to 32. Others stay as they are. */
    private static final int[] HALVES = sizes();
    /** Type 2 charstring and CFF2 dictionary operators (Adobe Technical Note 5177, and OpenType's CFF2 chapter). */
    private static final int LINE = 5, CURVE = 8, BLEND = 16, MOVE = 21;
    private static final int CHAR_STRINGS = 17, PRIVATE = 18, VARIATIONS = 24, ESCAPE = 12, FONT_MATRIX = 7, FONT_DICTS = 36;
    private static final int LONG = 29, REAL = 30;
    private static final int HEADER = 5;
    /** The table's own units to the em: more than the 64ths of a pixel that FreeType places points in, up to an em of 156 pixels, so none is lost to rounding. */
    private static final int UNITS = 10_000;

    private final FT_Face face;
    private final int em;
    /** UNITS, or as many as leave the longest way in the font within a charstring's numbers. */
    private int units = UNITS;
    /** The glyph at hand, its points in font units. */
    private int[] across;
    private int[] own;
    /** For cubic curves in the table's units, as across then is: how high points are in the font's own outline and then at each size. */
    private int[][] up;
    private byte[] tags;
    private int[] ends;

    private HintedOutlines(FT_Face face, int em) {
        this.face = face;
        this.em = em;
    }

    private static int[] sizes() {
        List<Integer> halves = new ArrayList<>();
        for (int half = 20; half <= 64; half += half < 40 ? 1 : 2) halves.add(half);
        return halves.stream().mapToInt(half -> half).toArray();
    }

    /**
     * Puts hinted outlines into a font's tables, in the kind of curves it has, and says whether FreeType could read it.
     * @param largest the end of the font's axis, in CSS pixels
     */
    static synchronized boolean into(Map<String, ByteBuffer> tables, byte[] font, int largest, float density) throws IOException {
        ByteBuffer file = MemoryUtil.memAlloc(font.length);
        file.put(font).flip();
        long library = 0;
        try (MemoryStack stack = MemoryStack.stackPush()) {
            PointerBuffer made = stack.mallocPointer(1);
            if (FT_Init_FreeType(made) != 0) throw new IOException("FreeType didn't start");
            library = made.get(0);
            if (FT_New_Memory_Face(library, file, 0, made) != 0) return false;
            HintedOutlines letters = new HintedOutlines(FT_Face.create(made.get(0)), tables.get("head").getShort(18) & 0xFFFF);
            int[][][] hinted = letters.hinted(density);
            if (hinted == null) return false;
            if (tables.containsKey("glyf")) letters.quadratic(hinted, largest, density).into(tables);
            else tables.put("CFF2", letters.cubic(hinted, largest, density));
            return true;
        } finally {
            if (library != 0) FT_Done_FreeType(library);
            MemoryUtil.memFree(file);
        }
    }

    /** For each size, how high each glyph's points are, in 64ths of a pixel. */
    private int[][][] hinted(float density) {
        int glyphs = (int) face.num_glyphs();
        int[][][] hinted = new int[HALVES.length][glyphs][];
        for (int size = 0; size < HALVES.length; size++) {
            float wanted = pixels(size, density);
            // Fontations drops what is less than a 64th (skrifa's Scale::new), and gets a hair less than the whole: letters of 15 at a
            // density of 2.8125 are 22 rows high on a Galaxy Note20 (WebView 159), as they are for 2699 of them, and 23 for 2700.
            if (FT_Set_Char_Size(face, 0, (int) Math.nextDown(wanted), 72, 72) != 0) return null;
            for (int glyph = 0; glyph < glyphs; glyph++) {
                if (FT_Load_Glyph(face, glyph, FT_LOAD_NO_BITMAP | FT_FT_LOAD_TARGET_LIGHT | FT_LOAD_FORCE_AUTOHINT) != 0) return null;
                FT_Outline outline = face.glyph().outline();
                int[] rows = new int[outline.n_points()];
                for (int at = 0; at < rows.length; at++) rows[at] = (int) outline.points().get(at).y();
                hinted[size][glyph] = rows;
            }
        }
        return hinted;
    }

    /** A size of text in 64ths of a pixel to the em. */
    private static float pixels(int size, float density) {
        return HALVES[size] / 2f * density * 64;
    }

    /** A size's place on the axis, which is rounded to 16 bits of fraction, and those to 14. */
    private static int step(int size, int largest) {
        return (Math.round(HALVES[size] / 2f / largest * (1 << 16)) + 2) >> 2;
    }

    private FT_Outline own(int glyph) throws IOException {
        if (FT_Load_Glyph(face, glyph, FT_LOAD_NO_BITMAP | FT_LOAD_NO_SCALE) != 0) throw new IOException("Glyph " + glyph + " can't be read without its hints");
        return face.glyph().outline();
    }

    private QuadraticOutlines quadratic(int[][][] hinted, int largest, float density) throws IOException {
        int[] steps = new int[HALVES.length];
        int[] parts = new int[HALVES.length];
        for (int size = 0; size < HALVES.length; size++) {
            steps[size] = step(size, largest);
            // Fine enough for every 64th of a pixel, which points are rounded to again.
            parts[size] = 1;
            while (parts[size] * em <= pixels(size, density)) parts[size] *= 2;
        }
        QuadraticOutlines letters = new QuadraticOutlines(steps, parts);
        for (int glyph = 0; glyph < face.num_glyphs(); glyph++) {
            read(own(glyph));
            int[][] moves = new int[HALVES.length][across.length];
            for (int size = 0; size < HALVES.length; size++) {
                for (int at = 0; at < across.length; at++) moves[size][at] = Math.round((hinted[size][glyph][at] * em / pixels(size, density) - own[at]) * parts[size]);
            }
            letters.add(across, own, tags, ends, moves);
        }
        return letters;
    }

    private ByteBuffer cubic(int[][][] hinted, int largest, float density) throws IOException {
        int longest = 0;
        for (int glyph = 0; glyph < face.num_glyphs(); glyph++) longest = Math.max(longest, longest(own(glyph)));
        if (longest > 0) units = Math.min(UNITS, (int) ((long) Short.MAX_VALUE * em / longest) - 1);
        List<byte[]> letters = new ArrayList<>();
        for (int glyph = 0; glyph < face.num_glyphs(); glyph++) {
            read(own(glyph));
            up = new int[own.length][HALVES.length + 1];
            for (int at = 0; at < own.length; at++) {
                across[at] = Math.round((float) across[at] * units / em);
                up[at][0] = Math.round((float) own[at] * units / em);
                for (int size = 0; size < HALVES.length; size++) up[at][size + 1] = Math.round(hinted[size][glyph][at] * (units / pixels(size, density)));
            }
            letters.add(letter());
        }

        byte[] charStrings = index(letters);
        byte[] variations = variations(largest);
        // Offsets are written at their full length, so the first dictionary's is known before them.
        int top = dictionary(0, 0, 0).length;
        int variationsAt = HEADER + top + 4;
        int charStringsAt = variationsAt + variations.length;
        int dictsAt = charStringsAt + charStrings.length;
        List<byte[]> dicts = new ArrayList<>();
        ByteArrayOutputStream dict = new ByteArrayOutputStream();
        // No hints of its own: a private dictionary of no bytes.
        offset(dict, 0);
        offset(dict, dictsAt);
        dict.write(PRIVATE);
        dicts.add(dict.toByteArray());
        byte[] fontDicts = index(dicts);
        ByteBuffer table = ByteBuffer.allocate(dictsAt + fontDicts.length);
        table.put((byte) 2).put((byte) 0).put((byte) HEADER).putShort((short) top).put(dictionary(charStringsAt, variationsAt, dictsAt));
        // No global subroutines.
        table.putInt(0);
        return table.put(variations).put(charStrings).put(fontDicts);
    }

    /** The longest way between two points of a glyph, or from its origin, in font units. */
    private static int longest(FT_Outline outline) {
        int left = 0, right = 0, bottom = 0, top = 0;
        for (int at = 0; at < outline.n_points(); at++) {
            FT_Vector point = outline.points().get(at);
            left = Math.min(left, (int) point.x());
            right = Math.max(right, (int) point.x());
            bottom = Math.min(bottom, (int) point.y());
            top = Math.max(top, (int) point.y());
        }
        return Math.max(right - left, top - bottom);
    }

    private void read(FT_Outline outline) {
        int count = outline.n_points();
        across = new int[count];
        own = new int[count];
        tags = new byte[count];
        ends = new int[outline.n_contours()];
        for (int at = 0; at < count; at++) {
            across[at] = (int) outline.points().get(at).x();
            own[at] = (int) outline.points().get(at).y();
            tags[at] = outline.tags().get(at);
        }
        for (int at = 0; at < ends.length; at++) ends[at] = outline.contours().get(at);
    }

    /** A place in the outline: across, and upwards at every size. */
    private static final class Place {
        final float across;
        final float[] up;

        Place(float across, float[] up) {
            this.across = across;
            this.up = up;
        }

        /** The place that far on the way to another. */
        Place towards(Place other, float part) {
            float[] between = new float[up.length];
            for (int at = 0; at < between.length; at++) between[at] = up[at] + (other.up[at] - up[at]) * part;
            return new Place(across + (other.across - across) * part, between);
        }
    }

    private Place place(int point) {
        float[] rows = new float[HALVES.length + 1];
        for (int at = 0; at < rows.length; at++) rows[at] = up[point][at];
        return new Place(across[point], rows);
    }

    private byte[] letter() {
        ByteArrayOutputStream to = new ByteArrayOutputStream();
        Place pen = new Place(0, new float[HALVES.length + 1]);
        for (int contour = 0, first = 0; contour < ends.length; first = ends[contour++] + 1) {
            int count = ends[contour] + 1 - first;
            if (count < 2) continue;
            int on = 0;
            while (on < count && (tags[first + on] & 1) == 0) on++;
            // A TrueType contour of curves alone starts halfway between two of its points.
            Place start = on < count ? place(first + on) : place(first).towards(place(first + count - 1), 0.5f);
            if (on == count) on = -1;
            move(to, pen, start);
            to.write(MOVE);
            pen = start;
            for (int step = 1; step <= count; step++) {
                int point = first + Math.floorMod(on + step, count);
                boolean last = step == count;
                if (last && on >= 0) break;
                Place next = place(point);
                if ((tags[point] & 1) != 0) {
                    move(to, pen, next);
                    to.write(LINE);
                    pen = next;
                } else if ((tags[point] & 2) != 0) {
                    Place second = place(first + Math.floorMod(on + step + 1, count));
                    Place end = step + 2 >= count ? start : place(first + Math.floorMod(on + step + 2, count));
                    curve(to, pen, next, second, end);
                    pen = end;
                    step += 2;
                } else {
                    int after = first + Math.floorMod(on + step + 1, count);
                    boolean closes = step + 1 >= count;
                    boolean stands = !closes && (tags[after] & 1) != 0;
                    Place end = closes ? start : stands ? place(after) : next.towards(place(after), 0.5f);
                    curve(to, pen, pen.towards(next, 2 / 3f), end.towards(next, 2 / 3f), end);
                    pen = end;
                    if (stands) step++;
                }
            }
        }
        return to.toByteArray();
    }

    private void curve(ByteArrayOutputStream to, Place from, Place first, Place second, Place end) {
        move(to, from, first);
        move(to, first, second);
        move(to, second, end);
        to.write(CURVE);
    }

    /** Writes the way between two places, whose rounding never adds up because it is that of the places. */
    private void move(ByteArrayOutputStream to, Place from, Place next) {
        number(to, Math.round(next.across) - Math.round(from.across));
        int own = Math.round(next.up[0]) - Math.round(from.up[0]);
        number(to, own);
        int[] changes = new int[HALVES.length];
        boolean changed = false;
        for (int size = 0; size < changes.length; size++) {
            changes[size] = Math.round(next.up[size + 1]) - Math.round(from.up[size + 1]) - own;
            changed |= changes[size] != 0;
        }
        if (!changed) return;
        for (int change : changes) number(to, change);
        number(to, 1);
        to.write(BLEND);
    }

    /** A region of the axis for each size, a single step wide. */
    private static byte[] variations(int largest) {
        int regions = HALVES.length;
        int list = 4 + 6 * regions;
        ByteBuffer store = ByteBuffer.allocate(2 + 12 + list + 6 + 2 * regions);
        store.putShort((short) (store.capacity() - 2)).putShort((short) 1).putInt(12).putShort((short) 1).putInt(12 + list);
        store.putShort((short) 1).putShort((short) regions);
        for (int size = 0; size < regions; size++) {
            int step = step(size, largest);
            for (int near = step - 1; near <= step + 1; near++) store.putShort((short) near);
        }
        store.putShort((short) 0).putShort((short) 0).putShort((short) regions);
        for (int region = 0; region < regions; region++) store.putShort((short) region);
        return store.array();
    }

    private byte[] dictionary(int charStrings, int variations, int dicts) {
        ByteArrayOutputStream to = new ByteArrayOutputStream();
        for (int at = 0; at < 6; at++) real(to, at == 0 || at == 3 ? 1.0 / units : 0);
        to.write(ESCAPE);
        to.write(FONT_MATRIX);
        offset(to, charStrings);
        to.write(CHAR_STRINGS);
        offset(to, variations);
        to.write(VARIATIONS);
        offset(to, dicts);
        to.write(ESCAPE);
        to.write(FONT_DICTS);
        return to.toByteArray();
    }

    private static byte[] index(List<byte[]> items) {
        int size = 0;
        for (byte[] item : items) size += item.length;
        ByteBuffer to = ByteBuffer.allocate(4 + 1 + 4 * (items.size() + 1) + size).putInt(items.size()).put((byte) 4);
        int at = 1;
        to.putInt(at);
        for (byte[] item : items) to.putInt(at += item.length);
        for (byte[] item : items) to.put(item);
        return to.array();
    }

    private static void offset(ByteArrayOutputStream to, int value) {
        to.write(LONG);
        for (int shift = 24; shift >= 0; shift -= 8) to.write(value >> shift);
    }

    /** A decimal in half bytes, with its exponent: "." is 10, "E-" is 12 and the end 15. */
    private static void real(ByteArrayOutputStream to, double value) {
        StringBuilder halves = new StringBuilder();
        for (char each : (value == 0 ? "0" : String.format(java.util.Locale.ROOT, "%.9e", value).replace("e-", "c")).toCharArray()) halves.append(each == '.' ? 'a' : each);
        halves.append(halves.length() % 2 == 0 ? "ff" : "f");
        to.write(REAL);
        for (int at = 0; at < halves.length(); at += 2) to.write(Integer.parseInt(halves.substring(at, at + 2), 16));
    }

    private static void number(ByteArrayOutputStream to, int value) {
        if (value >= -107 && value <= 107) {
            to.write(value + 139);
        } else if (value >= 108 && value <= 1131) {
            to.write(247 + (value - 108 >> 8));
            to.write(value - 108);
        } else if (value <= -108 && value >= -1131) {
            to.write(251 + (-value - 108 >> 8));
            to.write(-value - 108);
        } else {
            to.write(28);
            to.write(value >> 8);
            to.write(value);
        }
    }
}
