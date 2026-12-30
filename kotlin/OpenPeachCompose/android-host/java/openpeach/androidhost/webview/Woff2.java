package openpeach.androidhost.webview;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.TreeMap;
import org.brotli.dec.BrotliInputStream;

/** Reads a WOFF2 font into plain OpenType tables (W3C's WOFF File Format 2.0, whose sections are named below). */
final class Woff2 {
    private static final int HEADER = 48;
    /** The tags a directory gives by number (4.1). 63 says that the tag itself follows. */
    private static final String KNOWN = "cmapheadhheahmtxmaxpnameOS/2postcvt fpgmglyflocaprepCFF VORGEBDTEBLCgasphdmxkernLTSHPCLTVDMXvheavmtxBASEGDEFGPOSGSUBEBSCJSTF"
        + "MATHCBDTCBLCCOLRCPALSVG sbixacntavarbdatblocbslncvarfdscfeatfmtxfvargvarhstyjustlcarmortmorxopbdproptrakZapfSilfGlatGlocFeatSill";
    private static final int TAG_FOLLOWS = 63;
    /** Flags of glyf's points and components (OpenType's glyf chapter). */
    private static final int ON_CURVE = 1, ARGUMENTS_ARE_WORDS = 1, HAS_SCALE = 8, MORE_COMPONENTS = 32, HAS_TWO_SCALES = 64, HAS_MATRIX = 128, HAS_INSTRUCTIONS = 256;

    private Woff2() {}

    static TreeMap<String, ByteBuffer> tables(byte[] font) throws IOException {
        ByteBuffer from = ByteBuffer.wrap(font);
        int count = from.getShort(12);
        List<String> tags = new ArrayList<>();
        List<String> packed = new ArrayList<>();
        int[] lengths = new int[count];
        from.position(HEADER);
        for (int at = 0; at < count; at++) {
            int flags = from.get() & 0xFF;
            String tag;
            if ((flags & TAG_FOLLOWS) == TAG_FOLLOWS) {
                tag = new String(font, from.position(), 4, StandardCharsets.ISO_8859_1);
                from.position(from.position() + 4);
            } else {
                tag = KNOWN.substring((flags & TAG_FOLLOWS) * 4, (flags & TAG_FOLLOWS) * 4 + 4);
            }
            tags.add(tag);
            lengths[at] = length(from);
            // Glyphs are packed as version 0 and plain as 3. Every other table is plain as 0.
            if (tag.equals("glyf") || tag.equals("loca") ? flags >> 6 == 0 : flags >> 6 != 0) {
                packed.add(tag);
                lengths[at] = length(from);
            }
        }
        int directory = from.position();
        ByteArrayOutputStream stream = new ByteArrayOutputStream();
        try (BrotliInputStream in = new BrotliInputStream(new ByteArrayInputStream(font, directory, from.getInt(20)))) {
            byte[] chunk = new byte[1 << 16];
            for (int read; (read = in.read(chunk)) >= 0; ) stream.write(chunk, 0, read);
        }
        byte[] unpacked = stream.toByteArray();
        TreeMap<String, ByteBuffer> tables = new TreeMap<>();
        for (int at = 0, start = 0; at < count; start += lengths[at++]) tables.put(tags.get(at), ByteBuffer.wrap(unpacked, start, lengths[at]).slice());
        if (packed.contains("glyf")) new Glyphs(tables.get("glyf")).put(tables, packed.contains("hmtx"));
        else if (packed.contains("hmtx")) throw new IOException("The font packs its measures without its glyphs");
        return tables;
    }

    /** UIntBase128 (4.1). */
    private static int length(ByteBuffer from) {
        int length = 0;
        for (int next = 0x80; (next & 0x80) != 0; ) {
            next = from.get();
            length = length << 7 | next & 0x7F;
        }
        return length;
    }

    /** The glyf table, whose parts stand in streams of their own (5.1). */
    private static final class Glyphs {
        private final int count;
        private final ByteBuffer contours, points, flags, places, parts, boxes, instructions;
        private final int boxed;
        private final ByteArrayOutputStream glyphs = new ByteArrayOutputStream();
        private final ByteBuffer starts;
        /** The left edge of each glyph, which packed measures leave out. */
        private final short[] lefts;

        Glyphs(ByteBuffer table) {
            count = table.getShort(4) & 0xFFFF;
            ByteBuffer[] streams = new ByteBuffer[7];
            for (int at = 0, start = 36; at < streams.length; at++) {
                int length = table.getInt(8 + 4 * at);
                streams[at] = ((ByteBuffer) table.duplicate().position(start).limit(start + length)).slice();
                start += length;
            }
            contours = streams[0];
            points = streams[1];
            flags = streams[2];
            places = streams[3];
            parts = streams[4];
            boxes = streams[5];
            instructions = streams[6];
            // First a bit for each glyph that brings its box.
            boxed = boxes.position();
            boxes.position(count + 31 >> 5 << 2);
            starts = ByteBuffer.allocate(4 * (count + 1));
            lefts = new short[count];
        }

        void put(TreeMap<String, ByteBuffer> tables, boolean measures) {
            for (int glyph = 0; glyph < count; glyph++) {
                starts.putInt(glyphs.size());
                int outlines = contours.getShort();
                if (outlines == 0) continue;
                boolean box = (boxes.get(boxed + (glyph >> 3)) & 0x80 >> (glyph & 7)) != 0;
                word(outlines);
                if (outlines < 0) composite(glyph);
                else simple(glyph, outlines, box);
                // The next one starts on four bytes, as fonts have them.
                while (glyphs.size() % 4 != 0) glyphs.write(0);
            }
            starts.putInt(glyphs.size());
            tables.put("glyf", ByteBuffer.wrap(glyphs.toByteArray()));
            tables.put("loca", starts);
            ByteBuffer head = tables.get("head");
            byte[] own = new byte[head.capacity()];
            ((ByteBuffer) head.duplicate().clear()).get(own);
            // Its starts are of 32 bits here.
            tables.put("head", ByteBuffer.wrap(own).putShort(50, (short) 1));
            if (measures) tables.put("hmtx", measures(tables.get("hmtx"), tables.get("hhea").getShort(34) & 0xFFFF));
        }

        private void word(int value) {
            glyphs.write(value >> 8);
            glyphs.write(value);
        }

        private void box(int glyph) {
            lefts[glyph] = boxes.getShort(boxes.position());
            for (int at = 0; at < 8; at++) glyphs.write(boxes.get());
        }

        private void instructions(int length) {
            word(length);
            for (int at = 0; at < length; at++) glyphs.write(instructions.get());
        }

        private void composite(int glyph) {
            box(glyph);
            boolean instructed = false;
            for (int flags = MORE_COMPONENTS; (flags & MORE_COMPONENTS) != 0; ) {
                flags = parts.getShort();
                instructed |= (flags & HAS_INSTRUCTIONS) != 0;
                word(flags);
                int more = 2 + ((flags & ARGUMENTS_ARE_WORDS) != 0 ? 4 : 2)
                    + ((flags & HAS_SCALE) != 0 ? 2 : (flags & HAS_TWO_SCALES) != 0 ? 4 : (flags & HAS_MATRIX) != 0 ? 8 : 0);
                for (int at = 0; at < more; at++) glyphs.write(parts.get());
            }
            if (instructed) instructions(small(places));
        }

        private void simple(int glyph, int outlines, boolean box) {
            int[] ends = new int[outlines];
            int total = 0;
            for (int at = 0; at < outlines; at++) ends[at] = (total += small(points)) - 1;
            int[] across = new int[total];
            int[] up = new int[total];
            boolean[] on = new boolean[total];
            for (int at = 0, x = 0, y = 0; at < total; at++) {
                int flag = flags.get() & 0xFF;
                on[at] = flag < 128;
                flag &= 127;
                // How the two ways are packed (5.2).
                if (flag < 10) {
                    y += signed(flag, ((flag & 14) << 7) + next());
                } else if (flag < 20) {
                    x += signed(flag, ((flag - 10 & 14) << 7) + next());
                } else if (flag < 84) {
                    int both = next();
                    x += signed(flag, 1 + (flag - 20 & 0x30) + (both >> 4));
                    y += signed(flag >> 1, 1 + ((flag - 20 & 0x0C) << 2) + (both & 0x0F));
                } else if (flag < 120) {
                    x += signed(flag, 1 + ((flag - 84) / 12 << 8) + next());
                    y += signed(flag >> 1, 1 + ((flag - 84) % 12 >> 2 << 8) + next());
                } else if (flag < 124) {
                    int high = next();
                    int both = next();
                    x += signed(flag, (high << 4) + (both >> 4));
                    y += signed(flag >> 1, ((both & 0x0F) << 8) + next());
                } else {
                    x += signed(flag, (next() << 8) + next());
                    y += signed(flag >> 1, (next() << 8) + next());
                }
                across[at] = x;
                up[at] = y;
            }
            int instructed = small(places);
            if (box) {
                box(glyph);
            } else {
                int[] edges = {Integer.MAX_VALUE, Integer.MAX_VALUE, Integer.MIN_VALUE, Integer.MIN_VALUE};
                for (int at = 0; at < total; at++) {
                    edges[0] = Math.min(edges[0], across[at]);
                    edges[1] = Math.min(edges[1], up[at]);
                    edges[2] = Math.max(edges[2], across[at]);
                    edges[3] = Math.max(edges[3], up[at]);
                }
                lefts[glyph] = (short) edges[0];
                for (int edge : edges) word(edge);
            }
            for (int end : ends) word(end);
            instructions(instructed);
            for (boolean each : on) glyphs.write(each ? ON_CURVE : 0);
            for (int at = 0; at < total; at++) word(across[at] - (at == 0 ? 0 : across[at - 1]));
            for (int at = 0; at < total; at++) word(up[at] - (at == 0 ? 0 : up[at - 1]));
        }

        private int next() {
            return places.get() & 0xFF;
        }

        private static int signed(int flag, int value) {
            return (flag & 1) != 0 ? value : -value;
        }

        /** 255UInt16 (4.1). */
        private static int small(ByteBuffer from) {
            int code = from.get() & 0xFF;
            if (code == 253) return from.getShort() & 0xFFFF;
            if (code >= 254) return (from.get() & 0xFF) + (code == 255 ? 253 : 506);
            return code;
        }

        /** The hmtx table without the left edges that the glyphs have already (5.4). */
        private ByteBuffer measures(ByteBuffer packed, int whole) {
            packed = packed.duplicate();
            int flags = packed.get();
            short[] widths = new short[whole];
            for (int at = 0; at < whole; at++) widths[at] = packed.getShort();
            ByteBuffer table = ByteBuffer.allocate(4 * whole + 2 * (count - whole));
            for (int glyph = 0; glyph < count; glyph++) {
                if (glyph < whole) table.putShort(widths[glyph]);
                table.putShort((flags & (glyph < whole ? 1 : 2)) != 0 ? lefts[glyph] : packed.getShort());
            }
            return table;
        }
    }
}
