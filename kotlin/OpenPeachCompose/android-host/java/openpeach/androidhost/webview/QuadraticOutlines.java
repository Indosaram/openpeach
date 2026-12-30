package openpeach.androidhost.webview;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * The tables of a TrueType font whose letters HintedOutlines moved: every glyph as a simple one, and its variations. Skia
 * splits quadratic and cubic curves differently, so TrueType's stay quadratic (OpenType's glyf, loca and gvar chapters).
 */
final class QuadraticOutlines {
    private static final int ON_CURVE = 1, SHORT_X = 2, SHORT_Y = 4, SAME_OR_POSITIVE_X = 16, SAME_OR_POSITIVE_Y = 32;
    private static final int INTERMEDIATE_REGION = 0x4000, ALL_POINTS_SHARED = 0x8000;
    private static final int ZEROS = 0x80, WORDS = 0x40, LONGEST_RUN = 64;
    /** A glyph's origin, its advance and their vertical pair, which follow its points in the variations and stay in place. */
    private static final int PHANTOMS = 4;

    private final int[] steps;
    private final int[] parts;
    private final ByteArrayOutputStream glyphs = new ByteArrayOutputStream();
    private final ByteArrayOutputStream variations = new ByteArrayOutputStream();
    private final List<Integer> glyphsAt = new ArrayList<>();
    private final List<Integer> variationsAt = new ArrayList<>();
    private int mostPoints;
    private int mostContours;

    /** @param steps each size's place on the axis, in F2DOT14
     *  @param parts what the moves at each size count in: that part of a font unit, a power of two */
    QuadraticOutlines(int[] steps, int[] parts) {
        this.steps = steps;
        this.parts = parts;
        glyphsAt.add(0);
        variationsAt.add(0);
    }

    /** @param moves for each size, how far each point goes up */
    void add(int[] across, int[] up, byte[] tags, int[] ends, int[][] moves) {
        if (ends.length > 0) {
            write(across, up, tags, ends);
            vary(moves);
        }
        glyphsAt.add(glyphs.size());
        variationsAt.add(variations.size());
        mostPoints = Math.max(mostPoints, across.length);
        mostContours = Math.max(mostContours, ends.length);
    }

    private void write(int[] across, int[] up, byte[] tags, int[] ends) {
        word(glyphs, ends.length);
        word(glyphs, least(across));
        word(glyphs, least(up));
        word(glyphs, most(across));
        word(glyphs, most(up));
        for (int end : ends) word(glyphs, end);
        // No instructions.
        word(glyphs, 0);
        for (int at = 0; at < across.length; at++) {
            glyphs.write(tags[at] & ON_CURVE | way(across, at, SHORT_X, SAME_OR_POSITIVE_X) | way(up, at, SHORT_Y, SAME_OR_POSITIVE_Y));
        }
        ways(across);
        ways(up);
        while (glyphs.size() % 4 != 0) glyphs.write(0);
    }

    private static int from(int[] places, int at) {
        return places[at] - (at == 0 ? 0 : places[at - 1]);
    }

    private static int way(int[] places, int at, int small, int sameOrPositive) {
        int way = from(places, at);
        if (way == 0) return sameOrPositive;
        return Math.abs(way) > 0xFF ? 0 : way > 0 ? small | sameOrPositive : small;
    }

    private void ways(int[] places) {
        for (int at = 0; at < places.length; at++) {
            int way = from(places, at);
            if (Math.abs(way) > 0xFF) word(glyphs, way);
            else if (way != 0) glyphs.write(Math.abs(way));
        }
    }

    /** A region of the axis for each size. It is told a part of the way up to its peak, so moves can be parts of a font unit. */
    private void vary(int[][] moves) {
        List<byte[]> told = new ArrayList<>();
        for (int[] each : moves) told.add(packed(each));
        word(variations, ALL_POINTS_SHARED | moves.length);
        word(variations, 4 + 8 * moves.length);
        for (int size = 0; size < moves.length; size++) {
            word(variations, told.get(size).length);
            word(variations, INTERMEDIATE_REGION | size);
            word(variations, steps[size] - 1);
            word(variations, peak(size));
        }
        // The points these are of: all.
        variations.write(0);
        for (byte[] each : told) variations.write(each, 0, each.length);
        while (variations.size() % 4 != 0) variations.write(0);
    }

    private int peak(int size) {
        return steps[size] - 1 + parts[size];
    }

    /** The moves across, none, and then those upwards, in runs of zeros, bytes and words. */
    private static byte[] packed(int[] moves) {
        ByteArrayOutputStream to = new ByteArrayOutputStream();
        int[] all = new int[2 * (moves.length + PHANTOMS)];
        System.arraycopy(moves, 0, all, moves.length + PHANTOMS, moves.length);
        for (int at = 0; at < all.length; ) {
            int kind = kind(all[at]);
            int end = at + 1;
            // No run goes on from one direction into the other.
            int last = at < all.length / 2 ? all.length / 2 : all.length;
            while (end < last && end - at < LONGEST_RUN && kind(all[end]) == kind) end++;
            to.write(kind | end - at - 1);
            for (; at < end; at++) {
                if (kind == WORDS) word(to, all[at]);
                else if (kind == 0) to.write(all[at]);
            }
        }
        return to.toByteArray();
    }

    private static int kind(int move) {
        return move == 0 ? ZEROS : move == (byte) move ? 0 : WORDS;
    }

    /** Puts these glyphs into a font's tables. */
    void into(Map<String, ByteBuffer> tables) {
        tables.put("glyf", ByteBuffer.wrap(glyphs.toByteArray()));
        ByteBuffer loca = ByteBuffer.allocate(4 * glyphsAt.size());
        for (int at : glyphsAt) loca.putInt(at);
        tables.put("loca", loca);
        ByteBuffer gvar = ByteBuffer.allocate(20 + 4 * variationsAt.size() + 2 * steps.length + variations.size());
        int peaks = 20 + 4 * variationsAt.size();
        // One axis, and long offsets.
        gvar.putInt(0x10000).putShort((short) 1).putShort((short) steps.length).putInt(peaks)
            .putShort((short) (variationsAt.size() - 1)).putShort((short) 1).putInt(peaks + 2 * steps.length);
        for (int at : variationsAt) gvar.putInt(at);
        for (int size = 0; size < steps.length; size++) gvar.putShort((short) peak(size));
        gvar.put(variations.toByteArray());
        tables.put("gvar", gvar);
        // Offsets of glyphs are long too.
        tables.put("head", copy(tables.get("head")).putShort(50, (short) 1));
        tables.put("maxp", copy(tables.get("maxp")).putShort(6, (short) mostPoints).putShort(8, (short) mostContours));
    }

    private static ByteBuffer copy(ByteBuffer table) {
        ByteBuffer own = ByteBuffer.allocate(table.capacity());
        own.duplicate().put(table.duplicate());
        return own;
    }

    private static int least(int[] of) {
        int least = of[0];
        for (int each : of) least = Math.min(least, each);
        return least;
    }

    private static int most(int[] of) {
        int most = of[0];
        for (int each : of) most = Math.max(most, each);
        return most;
    }

    private static void word(ByteArrayOutputStream to, int value) {
        to.write(value >> 8);
        to.write(value);
    }
}
