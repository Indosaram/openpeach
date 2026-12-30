package openpeach.androidhost;

import android.graphics.Bitmap;
import android.graphics.BlendMode;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Rect;
import android.graphics.RectF;
import java.nio.ByteBuffer;

/**
 * Draws round rectangles with the coverage a phone's GPU gives each pixel of their corners. Skia has formulas for them there
 * (Android 13's GrOvalOpFactory and FillRRectOp), while its CPU drawing moves edges to quarters of a pixel. Checked against
 * captures of a Galaxy Note20: every pixel of a corner is within 2 of 255.
 */
final class RoundCorners {
    /** How much of a pixel is covered whose centre is this far from the centre of its corner's circle. */
    private interface Coverage {
        double at(double across, double down);
    }

    private static final int CORNERS = 2;
    private static final float QUARTERS = 4;
    /** A path is drawn analytically with fewer points than half its size less this (ShouldUseAAA). */
    private static final int ANALYTIC = 10;

    private RoundCorners() {}

    /** Draws the line around a round rectangle, or returns false where a phone has no formula for it either. */
    static boolean stroke(Canvas canvas, RectF middle, float asked, Paint paint) {
        if (paint.getStyle() != Paint.Style.STROKE || !paint.isAntiAlias() || paint.getStrokeWidth() == 0 || !plain(paint)) return false;
        float half = paint.getStrokeWidth() / 2;
        float radius = Math.min(asked, Math.min(middle.width(), middle.height()) / 2);
        if (half > radius) return false;
        RectF box = new RectF(middle);
        box.inset(-half, -half);
        // CircularRRectOp's fragment shader.
        return draw(canvas, box, radius + half, 2 * half, paint, (across, down) -> {
            double far = Math.hypot(across, down);
            return share(radius + half + 0.5 - far) * share(far - (radius - half) + 0.5);
        });
    }

    /** Draws what a round rectangle leaves of a solid one that it clips, which is the round rectangle itself (attemptQuadOptimization). */
    static boolean fill(Canvas canvas, RectF box, float asked, Paint paint) {
        float radius = Math.min(asked, Math.min(box.width(), box.height()) / 2);
        boolean oval = 2 * radius == box.width() && 2 * radius == box.height();
        // An oval is not a "simple" round rectangle, so FillRRectOp draws it, by its implicit function.
        return draw(canvas, box, radius, 0, paint, (across, down) -> oval
            ? share(0.5 - (across * across + down * down - radius * radius) / (2 * (across + down)))
            : share(radius + 0.5 - Math.hypot(across, down)));
    }

    /**
     * A round rectangle for a clip. The CPU moves the ends of an edge to quarters of a row (SkAnalyticEdge's kDefaultAccuracy),
     * but not along with it, so every edge here ends at one, and is moved to cover as much as the arc beside it does. Paths with
     * many points for their size are sampled instead (ShouldUseAAA), so an empty contour far away makes this one large.
     */
    static Path clip(Rect box, float asked) {
        float radius = Math.min(asked, Math.min(box.width(), box.height()) / 2f);
        float[] across = ends(radius);
        int steps = across.length - 1;
        Path path = new Path();
        for (int corner = 0; corner < CORNERS * CORNERS; corner++) {
            boolean right = corner == 1 || corner == 2;
            boolean bottom = corner >= 2;
            // Clockwise from the lower end of the upper left corner.
            for (int step = 0; step <= steps; step++) {
                int down = corner % 2 == 0 ? steps - step : step;
                float x = right ? box.right - across[down] : box.left + across[down];
                float y = bottom ? box.bottom - down / QUARTERS : box.top + down / QUARTERS;
                if (path.isEmpty()) path.moveTo(x, y);
                else path.lineTo(x, y);
            }
        }
        path.close();
        float far = box.right + 2 * (CORNERS * CORNERS * (steps + 1) + 2 + ANALYTIC) + 1;
        path.moveTo(far, box.top);
        path.lineTo(far, box.top);
        return path;
    }

    /** How far from its side a corner begins at every quarter of a row, down from its top. */
    private static float[] ends(double radius) {
        int steps = (int) Math.ceil(radius * QUARTERS);
        double[] arc = new double[steps + 1];
        double[] lacks = new double[steps];
        for (int step = 0; step <= steps; step++) {
            double up = Math.max(0, radius - step / QUARTERS);
            arc[step] = radius - Math.sqrt(radius * radius - up * up);
            if (step > 0) lacks[step - 1] = radius - (segment(radius, up + 1 / QUARTERS) - segment(radius, up)) * QUARTERS - (arc[step - 1] + arc[step]) / 2;
        }
        // The last step may end past the arc, where there is nothing left to move.
        if (steps > 0) lacks[steps - 1] = 0;
        float[] ends = new float[steps + 1];
        for (int step = 0; step <= steps; step++) {
            ends[step] = (float) (arc[step] + (lacks[Math.max(0, step - 1)] + lacks[Math.min(steps - 1, step)]) / 2);
        }
        return ends;
    }

    /** The area of a circle's quarter up to a height: the integral of sqrt(radius^2 - height^2). */
    private static double segment(double radius, double height) {
        double part = Math.min(1, height / radius);
        return radius * radius / 2 * (part * Math.sqrt(1 - part * part) + Math.asin(part));
    }

    static boolean plain(Paint paint) {
        BlendMode blend = paint.getBlendMode();
        return (blend == null || blend == BlendMode.SRC_OVER) && paint.getPathEffect() == null
            && paint.getMaskFilter() == null && paint.getShadowLayerRadius() == 0;
    }

    /** How far a canvas has moved, or null when it is turned or scaled too. */
    static float[] moved(Canvas canvas) {
        float[] values = new float[9];
        Matrix now = new Matrix();
        canvas.getMatrix(now);
        now.getValues(values);
        float[] moved = {values[Matrix.MTRANS_X], values[Matrix.MTRANS_Y]};
        values[Matrix.MTRANS_X] = values[Matrix.MTRANS_Y] = 0;
        now.setValues(values);
        return now.isIdentity() ? moved : null;
    }

    private static double share(double value) {
        return Math.min(1, Math.max(0, value));
    }

    /**
     * Draws the corners from their coverage and the rest, up to whole pixels, as rectangles, whose edges the CPU covers exactly.
     * `inset` is how far the circles' centres are inside the box, and `thick` the width of a line around it, or 0 to fill it.
     */
    private static boolean draw(Canvas canvas, RectF box, float inset, float thick, Paint paint, Coverage coverage) {
        float[] moved = moved(canvas);
        if (moved == null) return false;
        RectF at = new RectF(box);
        at.offset(moved[0], moved[1]);
        // The columns and rows of the corners, whose pixels have their centres outside the circles' centres.
        int[] columns = {(int) Math.floor(at.left), (int) Math.ceil(at.left + inset - 0.5), (int) Math.floor(at.right - inset - 0.5) + 1, (int) Math.ceil(at.right)};
        int[] rows = {(int) Math.floor(at.top), (int) Math.ceil(at.top + inset - 0.5), (int) Math.floor(at.bottom - inset - 0.5) + 1, (int) Math.ceil(at.bottom)};
        Paint with = new Paint(paint);
        with.setStyle(Paint.Style.FILL);
        with.setAntiAlias(true);
        with.setFilterBitmap(false);
        with.setDither(false);
        canvas.save();
        canvas.translate(-moved[0], -moved[1]);
        for (int side = 0; side < CORNERS; side++) {
            for (int end = 0; end < CORNERS; end++) {
                int left = columns[2 * side];
                int top = rows[2 * end];
                float centerX = side == 0 ? at.left + inset : at.right - inset;
                float centerY = end == 0 ? at.top + inset : at.bottom - inset;
                Bitmap mask = mask(columns[2 * side + 1] - left, rows[2 * end + 1] - top,
                    (x, y) -> coverage.at(Math.abs(left + x + 0.5 - centerX), Math.abs(top + y + 0.5 - centerY)));
                if (mask != null) canvas.drawBitmap(mask, left, top, with);
            }
        }
        if (thick == 0) {
            canvas.drawRect(columns[1], at.top, columns[2], at.bottom, with);
            canvas.drawRect(at.left, rows[1], columns[1], rows[2], with);
            canvas.drawRect(columns[2], rows[1], at.right, rows[2], with);
        } else {
            canvas.drawRect(columns[1], at.top, columns[2], at.top + thick, with);
            canvas.drawRect(columns[1], at.bottom - thick, columns[2], at.bottom, with);
            canvas.drawRect(at.left, rows[1], at.left + thick, rows[2], with);
            canvas.drawRect(at.right - thick, rows[1], at.right, rows[2], with);
        }
        canvas.restore();
        return true;
    }

    private static Bitmap mask(int width, int height, Coverage coverage) {
        if (width <= 0 || height <= 0) return null;
        Bitmap mask = Bitmap.createBitmap(width, height, Bitmap.Config.ALPHA_8);
        mask.setDensity(Bitmap.DENSITY_NONE);
        ByteBuffer all = ByteBuffer.allocate(mask.getRowBytes() * height);
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) all.put(y * mask.getRowBytes() + x, (byte) Math.round(255 * coverage.at(x, y)));
        }
        mask.copyPixelsFromBuffer(all);
        return mask;
    }
}
