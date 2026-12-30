package openpeach.androidhost;

import android.os.Build;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import openpeach.androidhost.webview.FontFile;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowNativeFont.ShadowNativeFontBuilder;

/**
 * Kerning rounded as Android 13 and 14 do. For those versions Robolectric brings a library whose HarfBuzz is older than theirs: its
 * em_mult rounds a kerned advance down to a 256th of a pixel, while HarfBuzz has taken the nearest since 3.1.1 (bbaccf23), so a
 * line comes out narrower by up to a 256th for every pair. The older one rounds to the nearest only what a font varies (em_scalef).
 * So fonts come to it with the advances of their pairs as variations of 0, in a region that always counts whole
 * (VarRegionAxis::evaluate gives 1 for a peak of 0).
 */
final class Kerning {
    private static final int EXTENSION = 9;
    private static final int PAIRS = 2;
    private static final int USES_MARK_SETS = 0x10;
    /** The parts of an OpenType ValueRecord, which come in this order. */
    private static final int PLACEMENT = 0x3;
    private static final int ADVANCE = 0x4;
    private static final int ADVANCE_DEVICE = 0x40;
    /** DeltaFormat of a VariationIndex table, and its size. */
    private static final int VARIATION = 0x8000;
    private static final int DEVICE = 6;
    private static final int FAR = 0xFFFF;
    private static final int GDEF_HEADER = 20;

    private final ByteBuffer from;
    /** The advances, by their number in the variation store. */
    private final Map<Integer, Integer> advances = new LinkedHashMap<>();

    @Implements(className = "android.graphics.fonts.Font$Builder", minSdk = Build.VERSION_CODES.Q, isInAndroidSdk = false, callNativeMethodsByDefault = true)
    public static class Files extends ShadowNativeFontBuilder {
        @Implementation(minSdk = Build.VERSION_CODES.TIRAMISU, maxSdk = Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
        protected static long nBuild(long builder, ByteBuffer font, String path, String locales, int weight, boolean italic, int index) {
            return ShadowNativeFontBuilder.nBuild(builder, nearest(font), path, locales, weight, italic, index);
        }
    }

    private Kerning(ByteBuffer positions) {
        from = positions;
    }

    /** The font with its pairs' advances rounded to the nearest, or as it is when it has none or this can't say them so. */
    private static ByteBuffer nearest(ByteBuffer font) {
        // A collection's fonts share their tables.
        if (font.limit() < 4 || font.getInt(0) == 0x74746366) return font;
        byte[] all = new byte[font.limit()];
        ((ByteBuffer) font.duplicate().position(0)).get(all);
        TreeMap<String, ByteBuffer> tables = FontFile.tables(all);
        ByteBuffer positions = tables.get("GPOS");
        if (positions == null) return font;
        Kerning kerning = new Kerning(positions);
        ByteBuffer moved = kerning.positions();
        ByteBuffer varied = moved == null ? null : kerning.definitions(tables.get("GDEF"));
        if (varied == null) return font;
        tables.put("GPOS", moved);
        tables.put("GDEF", varied);
        byte[] made = FontFile.openType(font.getInt(0), tables);
        // The library reads it where it is.
        ByteBuffer direct = ByteBuffer.allocateDirect(made.length);
        direct.put(made).flip();
        return direct;
    }

    private int at(int place) {
        return from.getShort(place) & FAR;
    }

    /**
     * The GPOS table behind a new list of lookups, all of them extensions, whose offsets reach everywhere: to the old subtables
     * and to the new ones of pairs after them.
     */
    private ByteBuffer positions() {
        int list = at(8);
        int lookups = at(list);
        boolean varies = at(2) >= 1;
        int head = varies ? 14 : 10;
        int size = head + 2 + 2 * lookups;
        int subtables = 0;
        for (int each = 0; each < lookups; each++) {
            int lookup = list + at(list + 2 + 2 * each);
            subtables += at(lookup + 4);
            size += 6 + 2 * at(lookup + 4) + ((at(lookup + 2) & USES_MARK_SETS) != 0 ? 2 : 0);
        }
        int records = size;
        int front = (records + 8 * subtables + 3) & ~3;
        if (front + Math.max(at(4), at(6)) > FAR) return null;
        List<byte[]> pairs = new ArrayList<>();
        int end = front + from.capacity();
        ByteBuffer to = ByteBuffer.allocate(front);
        to.putInt(from.getInt(0)).putShort((short) (front + at(4))).putShort((short) (front + at(6))).putShort((short) head);
        if (varies) to.putInt(from.getInt(10) == 0 ? 0 : front + from.getInt(10));
        to.putShort((short) lookups);
        int next = head + 2 + 2 * lookups;
        int record = records;
        for (int each = 0; each < lookups; each++) {
            int lookup = list + at(list + 2 + 2 * each);
            int count = at(lookup + 4);
            to.putShort(head + 2 + 2 * each, (short) (next - head));
            to.position(next);
            to.putShort((short) EXTENSION).putShort((short) at(lookup + 2)).putShort((short) count);
            for (int sub = 0; sub < count; sub++) {
                int old = lookup + at(lookup + 6 + 2 * sub);
                int type = at(lookup);
                if (type == EXTENSION) {
                    type = at(old + 2);
                    old += from.getInt(old + 4);
                }
                byte[] made = type == PAIRS ? pairs(old) : null;
                int target = made == null ? front + old : end;
                if (made != null) {
                    pairs.add(made);
                    end += made.length;
                }
                if (record - next > FAR) return null;
                to.putShort((short) (record - next));
                ((ByteBuffer) to.duplicate().position(record)).putShort((short) 1).putShort((short) type).putInt(target - record);
                record += 8;
            }
            if ((at(lookup + 2) & USES_MARK_SETS) != 0) to.putShort((short) at(lookup + 6 + 2 * count));
            next = to.position();
        }
        if (pairs.isEmpty()) return null;
        ByteBuffer all = ByteBuffer.allocate(end);
        all.put(to.array()).put(from.duplicate());
        for (byte[] made : pairs) all.put(made);
        return all;
    }

    /** A subtable of pairs whose first or second advance is a variation, or null when it has other parts or no room for that. */
    private byte[] pairs(int old) {
        int first = at(old + 4);
        int second = at(old + 6);
        if (((first | second) & ~(PLACEMENT | ADVANCE)) != 0 || ((first | second) & ADVANCE) == 0) return null;
        int values = Integer.bitCount(first) + Integer.bitCount(second);
        int[] slots = {(first & ADVANCE) == 0 ? -1 : Integer.bitCount(first & PLACEMENT),
            (second & ADVANCE) == 0 ? -1 : Integer.bitCount(first) + Integer.bitCount(second & PLACEMENT)};
        return at(old) == 1 ? glyphs(old, values, slots) : at(old) == 2 ? classes(old, values, slots) : null;
    }

    private static int varied(int format) {
        return (format & ADVANCE) == 0 ? format : format & ~ADVANCE | ADVANCE_DEVICE;
    }

    /** PairPosFormat2: a value for every two classes of glyphs. */
    private byte[] classes(int old, int values, int[] slots) {
        int records = at(old + 12) * at(old + 14);
        int end = 16 + 2 * values * records;
        Devices devices = new Devices(end);
        ByteBuffer to = copy(old, end);
        for (int at = 0; at < records; at++) {
            for (int slot : slots) if (slot >= 0 && !devices.place(to, 16 + 2 * (values * at + slot), 0)) return null;
        }
        return whole(old, to, devices, new int[] {2, 8, 10}, new int[] {coverage(old + at(old + 2)), classes(old + at(old + 8)), classes(old + at(old + 10))});
    }

    /** PairPosFormat1: a set of second glyphs for every first one. */
    private byte[] glyphs(int old, int values, int[] slots) {
        int sets = at(old + 8);
        int end = 10 + 2 * sets;
        Map<Integer, Integer> placed = new LinkedHashMap<>();
        for (int set = 0; set < sets; set++) {
            int its = at(old + 10 + 2 * set);
            if (placed.containsKey(its)) continue;
            placed.put(its, end);
            end += 2 + 2 * (1 + values) * at(old + its);
        }
        if (end > FAR) return null;
        Devices devices = new Devices(end);
        ByteBuffer to = ByteBuffer.allocate(end);
        to.put(copy(old, 10).array());
        for (int set = 0; set < sets; set++) to.putShort((short) (int) placed.get(at(old + 10 + 2 * set)));
        for (Map.Entry<Integer, Integer> each : placed.entrySet()) {
            int its = each.getValue();
            int count = at(old + each.getKey());
            to.position(its);
            to.put(copy(old + each.getKey(), 2 + 2 * (1 + values) * count).array());
            for (int at = 0; at < count; at++) {
                // A set's own offsets begin at it.
                for (int slot : slots) if (slot >= 0 && !devices.place(to, its + 2 + 2 * ((1 + values) * at + 1 + slot), its)) return null;
            }
        }
        return whole(old, to, devices, new int[] {2}, new int[] {coverage(old + at(old + 2))});
    }

    /** The subtable, its device tables, and the tables that offsets in its head point to. */
    private byte[] whole(int old, ByteBuffer head, Devices devices, int[] offsets, int[] sizes) {
        int size = head.capacity() + DEVICE * devices.places.size();
        for (int each : sizes) size += each;
        ByteBuffer to = ByteBuffer.allocate((size + 3) & ~3);
        to.put(head.array());
        for (int advance : devices.places.keySet()) {
            Integer number = advances.get(advance);
            if (number == null) advances.put(advance, number = advances.size());
            to.putShort((short) 0).putShort((short) (int) number).putShort((short) VARIATION);
        }
        to.putShort(4, (short) varied(at(old + 4))).putShort(6, (short) varied(at(old + 6)));
        for (int each = 0; each < offsets.length; each++) {
            if (to.position() > FAR) return null;
            to.putShort(offsets[each], (short) to.position());
            to.put(copy(old + at(old + offsets[each]), sizes[each]).array());
        }
        return to.array();
    }

    private static final class Devices {
        private final int start;
        private final Map<Integer, Integer> places = new LinkedHashMap<>();

        Devices(int start) {
            this.start = start;
        }

        /** Puts the offset of an advance's device table where the advance is, or returns false when it is too far for one. */
        boolean place(ByteBuffer to, int slot, int base) {
            int advance = to.getShort(slot);
            if (advance == 0) return true;
            Integer place = places.get(advance);
            if (place == null) places.put(advance, place = start + DEVICE * places.size());
            to.putShort(slot, (short) (place - base));
            return place - base <= FAR;
        }
    }

    private ByteBuffer copy(int start, int size) {
        byte[] part = new byte[size];
        ((ByteBuffer) from.duplicate().position(start)).get(part);
        return ByteBuffer.wrap(part);
    }

    private int coverage(int table) {
        return 4 + (at(table) == 1 ? 2 : 6) * at(table + 2);
    }

    private int classes(int table) {
        return at(table) == 1 ? 6 + 2 * at(table + 4) : 4 + 6 * at(table + 2);
    }

    /** The GDEF table with the advances as its variations, or null when it has some already. */
    private ByteBuffer definitions(ByteBuffer old) {
        int minor = old == null ? 0 : old.getShort(2);
        if (minor >= 3 && old.getInt(14) != 0) return null;
        int size = old == null ? 0 : old.capacity();
        int store = (GDEF_HEADER + size + 3) & ~3;
        ByteBuffer to = ByteBuffer.allocate(store + 12 + 10 + 8 + 2 * advances.size());
        to.putShort((short) 1).putShort((short) 3);
        for (int each = 0; each < 5; each++) {
            int offset = old == null || each == 4 && minor < 2 ? 0 : old.getShort(4 + 2 * each) & FAR;
            if (offset + GDEF_HEADER > FAR) return null;
            to.putShort((short) (offset == 0 ? 0 : offset + GDEF_HEADER));
        }
        to.putInt(store);
        to.position(GDEF_HEADER);
        if (old != null) to.put(old.duplicate());
        to.position(store);
        // ItemVariationStore: one region of one axis that starts, peaks and ends at 0, and one row of 16 bits for each advance.
        to.putShort((short) 1).putInt(12).putShort((short) 1).putInt(22);
        to.putShort((short) 1).putShort((short) 1).putShort((short) 0).putShort((short) 0).putShort((short) 0);
        to.putShort((short) advances.size()).putShort((short) 1).putShort((short) 1).putShort((short) 0);
        for (int advance : advances.keySet()) to.putShort((short) advance);
        return to;
    }
}
