package openpeach.androidhost;

import android.graphics.BlendMode;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorMatrix;
import android.graphics.ColorMatrixColorFilter;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.os.Build;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.annotation.RealObject;
import org.robolectric.shadow.api.Shadow;
import org.robolectric.shadows.ShadowNativeBaseRecordingCanvas;
import org.robolectric.shadows.ShadowNativePaint;
import org.robolectric.util.ReflectionHelpers;
import org.robolectric.util.ReflectionHelpers.ClassParameter;

/**
 * Draws a window's bitmaps and paths as a phone's GPU does, where Skia's drawing by the CPU, which windows have here, differs.
 *
 * Bitmaps are textures there: blended with a precision of a 255th or better, and never dithered (SkPaintPriv::ShouldDither wants
 * a shader). The CPU blends in sixteenths, up to 9 of 255 off, unless the paint needs its precise pipeline. Dithering does, which
 * BitmapDrawable and Compose ask for, but adds a pattern of 1 of 255. A colour matrix does too, and one that changes nothing
 * leaves the picture alone.
 *
 * Paths that no shader describes are multisampled there, so the edges of a stroke or a shape with a dent have the coverage of
 * four samples: measured on a Galaxy Note20 (Adreno 650, Android 13), and what Skia's AtlasPathRenderer does.
 *
 * The line around a round rectangle is a shape with formulas there (RoundCorners), as is a solid rectangle in a round clip (RoundClips).
 *
 * A line without round ends is a rectangle there (Device::drawPoints and SurfaceDrawContext::drawStrokedLine of Android 13's
 * Skia), whose edges cover exactly what they cover. The CPU makes a path of it, with edges on quarters of a pixel.
 */
@Implements(className = GpuDraws.CANVAS, isInAndroidSdk = false, callNativeMethodsByDefault = true)
public class GpuDraws extends ShadowNativeBaseRecordingCanvas {
    static final String CANVAS = "android.graphics.BaseRecordingCanvas";
    private static final Class<?> TYPE = ReflectionHelpers.loadClass(GpuDraws.class.getClassLoader(), CANVAS);
    private static final ColorMatrixColorFilter SAME = new ColorMatrixColorFilter(new ColorMatrix());
    /** Where a pixel's four samples are: VkPhysicalDeviceLimits::standardSampleLocations, and OpenGL's and Direct3D's too. */
    private static final float[][] SAMPLES = {{0.375f, 0.125f}, {0.875f, 0.375f}, {0.125f, 0.625f}, {0.625f, 0.875f}};
    /** A GPU counts a sample on a left or top edge as inside, the CPU one on a right or bottom edge. Skia's SkFDot6 has steps of a 64th. */
    private static final float ON_EDGE = 1 / 64f;
    /** The paint a canvas method just asked for its handle, which is all the drawing library's calls get. */
    private static final ThreadLocal<Paint> ASKED = new ThreadLocal<>();
    private static final ThreadLocal<Integer> ASKS = ThreadLocal.withInitial(() -> 0);
    private static final ThreadLocal<GpuDraws> TOOLS = ThreadLocal.withInitial(GpuDraws::new);

    /** The framework's own classes around handles that belong to others. */
    private final Canvas canvas = new Canvas();
    private final Path path = new Path();
    private final Paint sample = new Paint();
    private final Paint colour = new Paint();
    private final RectF bounds = new RectF();
    private final Matrix matrix = new Matrix();

    @Implements(value = Paint.class, isInAndroidSdk = false, callNativeMethodsByDefault = true)
    public static class Asked extends ShadowNativePaint {
        @RealObject private Paint real;

        @Implementation
        protected long getNativeInstance() {
            ASKED.set(real);
            ASKS.set(ASKS.get() + 1);
            return Shadow.directlyOn(real, Paint.class, "getNativeInstance");
        }
    }

    @Implementation
    protected static void nDrawBitmap(long canvas, long bitmap, float left, float top, long paint, int canvasDensity, int screenDensity, int bitmapDensity) {
        asTexture(paint, () -> {
            if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ShadowNativeBaseRecordingCanvas.nDrawBitmap(canvas, bitmap, left, top, paint, canvasDensity, screenDensity, bitmapDensity);
            } else {
                call(TYPE, "nDrawBitmap", of(canvas), of(bitmap), of(left), of(top), of(paint), of(canvasDensity), of(screenDensity), of(bitmapDensity));
            }
        });
    }

    @Implementation
    protected static void nDrawBitmap(long canvas, long bitmap, float fromLeft, float fromTop, float fromRight, float fromBottom,
            float left, float top, float right, float bottom, long paint, int screenDensity, int bitmapDensity) {
        asTexture(paint, () -> {
            if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ShadowNativeBaseRecordingCanvas.nDrawBitmap(canvas, bitmap, fromLeft, fromTop, fromRight, fromBottom, left, top, right, bottom, paint, screenDensity, bitmapDensity);
            } else {
                call(TYPE, "nDrawBitmap", of(canvas), of(bitmap), of(fromLeft), of(fromTop), of(fromRight), of(fromBottom), of(left), of(top), of(right), of(bottom),
                    of(paint), of(screenDensity), of(bitmapDensity));
            }
        });
    }

    @Implementation
    protected static void nDrawPath(long canvas, long path, long paint) {
        Paint asked = asked();
        if (asked != null && TOOLS.get().multisample(canvas, path, asked)) return;
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) ShadowNativeBaseRecordingCanvas.nDrawPath(canvas, path, paint);
        else call(TYPE, "nDrawPath", of(canvas), of(path), of(paint));
    }

    @Implementation
    protected static void nDrawRect(long canvas, float left, float top, float right, float bottom, long paint) {
        Paint asked = asked();
        if (asked != null && RoundClips.takes(canvas, TOOLS.get().on(canvas), new RectF(left, top, right, bottom), asked)) return;
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) ShadowNativeBaseRecordingCanvas.nDrawRect(canvas, left, top, right, bottom, paint);
        else call(TYPE, "nDrawRect", of(canvas), of(left), of(top), of(right), of(bottom), of(paint));
    }

    @Implementation
    protected static void nDrawRoundRect(long canvas, float left, float top, float right, float bottom, float radiusX, float radiusY, long paint) {
        Paint asked = asked();
        if (asked != null && radiusX == radiusY && RoundCorners.stroke(TOOLS.get().on(canvas), new RectF(left, top, right, bottom), radiusX, asked)) return;
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) ShadowNativeBaseRecordingCanvas.nDrawRoundRect(canvas, left, top, right, bottom, radiusX, radiusY, paint);
        else call(TYPE, "nDrawRoundRect", of(canvas), of(left), of(top), of(right), of(bottom), of(radiusX), of(radiusY), of(paint));
    }

    @Implementation
    protected static void nDrawLine(long canvas, float fromX, float fromY, float toX, float toY, long paint) {
        Paint asked = asked();
        if (asked != null && TOOLS.get().rectangle(canvas, fromX, fromY, toX, toY, asked)) return;
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) ShadowNativeBaseRecordingCanvas.nDrawLine(canvas, fromX, fromY, toX, toY, paint);
        else call(TYPE, "nDrawLine", of(canvas), of(fromX), of(fromY), of(toX), of(toY), of(paint));
    }

    /** From Android 15 on Robolectric has no methods of its own for these; the framework calls its library itself. */
    static void call(Class<?> type, String name, ClassParameter<?>... all) {
        ReflectionHelpers.callStaticMethod(type, Shadow.directNativeMethodName(type.getName(), name), all);
    }

    /** How many paints were asked for on this thread. */
    static int asks() {
        return ASKS.get();
    }

    private Canvas on(long handle) {
        ReflectionHelpers.setField(canvas, "mNativeCanvasWrapper", handle);
        return canvas;
    }

    private static Paint asked() {
        Paint paint = ASKED.get();
        ASKED.remove();
        return paint;
    }

    private static void asTexture(long handle, Runnable draws) {
        Paint paint = asked();
        // A tint has the precise pipeline or needs none.
        if (handle == 0 || paint == null || paint.getColorFilter() != null) {
            draws.run();
            return;
        }
        boolean dithered = paint.isDither();
        paint.setDither(false);
        filter(handle, ReflectionHelpers.callInstanceMethod(SAME, "getNativeInstance"));
        draws.run();
        filter(handle, 0);
        paint.setDither(dithered);
    }

    private static void filter(long paint, long filter) {
        ReflectionHelpers.callStaticMethod(Paint.class, "nSetColorFilter", of(paint), of(filter));
    }

    /** Draws a line as the rectangle it covers. A slanted one is a path for the CPU either way. */
    private boolean rectangle(long canvasHandle, float fromX, float fromY, float toX, float toY, Paint paint) {
        boolean level = fromY == toY;
        if (!level && fromX != toX || paint.getStrokeWidth() == 0 || paint.getStrokeCap() == Paint.Cap.ROUND) return false;
        if (paint.getPathEffect() != null || paint.getMaskFilter() != null) return false;
        float half = paint.getStrokeWidth() / 2;
        float end = paint.getStrokeCap() == Paint.Cap.SQUARE ? half : 0;
        bounds.set(Math.min(fromX, toX), Math.min(fromY, toY), Math.max(fromX, toX), Math.max(fromY, toY));
        bounds.inset(level ? -end : -half, level ? -half : -end);
        colour.set(paint);
        colour.setStyle(Paint.Style.FILL);
        on(canvasHandle).drawRect(bounds, colour);
        return true;
    }

    /** Draws a path as four samples a pixel see it, unless a phone has a shader for it. */
    private boolean multisample(long canvasHandle, long pathHandle, Paint paint) {
        boolean filled = paint.getStyle() == Paint.Style.FILL;
        BlendMode blend = paint.getBlendMode();
        if (!paint.isAntiAlias() || blend != null && blend != BlendMode.SRC_OVER || paint.getMaskFilter() != null || paint.getShadowLayerRadius() > 0) return false;
        if (!filled && paint.getStrokeWidth() == 0) return false;
        ReflectionHelpers.setField(path, "mNativePath", pathHandle);
        if (filled && path.isConvex()) return false;
        path.computeBounds(bounds, true);
        if (bounds.isEmpty() && filled) return false;
        on(canvasHandle).getMatrix(matrix);
        Matrix back = new Matrix();
        if (!matrix.invert(back)) return false;
        float around = filled ? 0 : paint.getStrokeWidth() * Math.max(1, paint.getStrokeJoin() == Paint.Join.MITER ? paint.getStrokeMiter() : 1);
        float[] pixel = {1, 0, 0, 1};
        back.mapVectors(pixel);
        around += Math.abs(pixel[0]) + Math.abs(pixel[1]) + Math.abs(pixel[2]) + Math.abs(pixel[3]);
        bounds.inset(-around, -around);

        canvas.saveLayer(bounds, null);
        sample.set(paint);
        sample.setAntiAlias(false);
        sample.setShader(null);
        sample.setColorFilter(null);
        sample.setBlendMode(BlendMode.PLUS);
        for (int at = 0; at < SAMPLES.length; at++) {
            // Together 255.
            sample.setColor(Color.argb(at == 0 ? 63 : 64, 0, 0, 0));
            float[] move = {0.5f - SAMPLES[at][0] - ON_EDGE, 0.5f - SAMPLES[at][1] - ON_EDGE};
            back.mapVectors(move);
            canvas.save();
            canvas.translate(move[0], move[1]);
            canvas.drawPath(path, sample);
            canvas.restore();
        }
        colour.set(paint);
        colour.setStyle(Paint.Style.FILL);
        colour.setPathEffect(null);
        colour.setBlendMode(BlendMode.SRC_IN);
        canvas.drawPaint(colour);
        canvas.restore();
        return true;
    }

    private static ClassParameter<Long> of(long value) {
        return ClassParameter.from(long.class, value);
    }

    private static ClassParameter<Float> of(float value) {
        return ClassParameter.from(float.class, value);
    }

    private static ClassParameter<Integer> of(int value) {
        return ClassParameter.from(int.class, value);
    }
}
