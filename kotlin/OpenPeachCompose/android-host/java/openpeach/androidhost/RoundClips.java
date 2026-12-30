package openpeach.androidhost;

import android.graphics.Canvas;
import android.graphics.Outline;
import android.graphics.Paint;
import android.graphics.RecordingCanvas;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.RenderNode;
import android.os.Build;
import java.util.HashMap;
import java.util.Map;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.annotation.RealObject;
import org.robolectric.shadow.api.Shadow;
import org.robolectric.shadows.ShadowNativeRecordingCanvas;
import org.robolectric.shadows.ShadowNativeRenderNode;
import org.robolectric.util.ReflectionHelpers;
import org.robolectric.util.ReflectionHelpers.ClassParameter;

/**
 * Lets a solid rectangle that fills a node with round corners become the round rectangle itself, as Skia does on a phone's GPU
 * (SurfaceDrawContext::attemptQuadOptimization). Cut by the node's clip instead, its corners have a different coverage. So what
 * is drawn in such a node goes to a node of its own that is drawn with the clip, and the rectangle is drawn below that, without one.
 */
@Implements(value = RenderNode.class, minSdk = Build.VERSION_CODES.Q, isInAndroidSdk = false, callNativeMethodsByDefault = true)
public class RoundClips extends ShadowNativeRenderNode {
    /** The nodes that are being recorded and still have nothing in them, by their canvas. */
    private static final ThreadLocal<Map<Long, RoundClips>> EMPTY = ThreadLocal.withInitial(HashMap::new);

    @RealObject private RenderNode real;
    private final Rect rect = new Rect();
    private float radius;
    private boolean clips;
    private boolean receives;
    /** What was drawn in this node, with its clip, or null when it has that itself. */
    private RenderNode content;
    private boolean recording;
    private int asked;
    private Paint fill;

    @Implements(value = RecordingCanvas.class, minSdk = Build.VERSION_CODES.Q, isInAndroidSdk = false, callNativeMethodsByDefault = true)
    public static class Nodes extends ShadowNativeRecordingCanvas {
        @Implementation
        protected static void nDrawRenderNode(long canvas, long node) {
            EMPTY.get().remove(canvas);
            if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) ShadowNativeRecordingCanvas.nDrawRenderNode(canvas, node);
            else GpuDraws.call(RecordingCanvas.class, "nDrawRenderNode", ClassParameter.from(long.class, canvas), ClassParameter.from(long.class, node));
        }
    }

    @Implementation
    protected RecordingCanvas beginRecording(int width, int height) {
        if (!clips || radius <= 0 || receives) {
            if (content != null) {
                content = null;
                clip(clips);
            }
            return record(width, height);
        }
        if (content == null) {
            content = new RenderNode("content");
            content.setClipToBounds(false);
            clip(false);
        }
        content.setPosition(0, 0, width, height);
        recording = true;
        fill = null;
        RecordingCanvas canvas = content.beginRecording(width, height);
        asked = GpuDraws.asks();
        EMPTY.get().put(handle(canvas), this);
        return canvas;
    }

    @Implementation
    protected void endRecording() {
        if (!recording) {
            Shadow.directlyOn(real, RenderNode.class, "endRecording");
            return;
        }
        recording = false;
        EMPTY.get().values().remove(this);
        content.endRecording();
        compose();
    }

    /** Takes a rectangle for a node's fill when it is the first in it, covers its outline and hides whatever is behind. */
    static boolean takes(long canvasHandle, Canvas canvas, RectF drawn, Paint paint) {
        RoundClips node = EMPTY.get().remove(canvasHandle);
        // The rectangle's own paint is the only one that was asked for since.
        if (node == null || GpuDraws.asks() != node.asked + 1) return false;
        if (paint.getStyle() != Paint.Style.FILL || paint.getAlpha() != 255 || paint.getShader() != null || !RoundCorners.plain(paint)) return false;
        Rect seen = new Rect();
        if (!canvas.getClipBounds(seen) || !seen.contains(node.at(canvas))) return false;
        if (!drawn.contains(new RectF(node.at(canvas)))) return false;
        node.fill = new Paint(paint);
        return true;
    }

    /** The outline's rectangle where a canvas that has only moved is now, or an endless one for any other. */
    private Rect at(Canvas canvas) {
        float[] moved = RoundCorners.moved(canvas);
        if (moved == null || moved[0] != Math.round(moved[0]) || moved[1] != Math.round(moved[1])) return new Rect(Integer.MIN_VALUE, Integer.MIN_VALUE, Integer.MAX_VALUE, Integer.MAX_VALUE);
        Rect at = new Rect(rect);
        at.offset(-Math.round(moved[0]), -Math.round(moved[1]));
        return at;
    }

    private void compose() {
        RecordingCanvas canvas = record(content.getWidth(), content.getHeight());
        if (fill != null && (!clips || radius <= 0 || !RoundCorners.fill(canvas, new RectF(rect), radius, fill))) canvas.drawRect(rect, fill);
        canvas.save();
        if (clips && radius > 0) canvas.clipPath(RoundCorners.clip(rect, radius));
        canvas.drawRenderNode(content);
        canvas.restore();
        Shadow.directlyOn(real, RenderNode.class, "endRecording");
    }

    @Implementation
    protected boolean setOutline(Outline outline) {
        boolean changed = Shadow.directlyOn(real, RenderNode.class, "setOutline", ClassParameter.from(Outline.class, outline));
        rect.setEmpty();
        radius = outline != null && outline.getRect(rect) ? outline.getRadius() : 0;
        if (content != null && changed && !recording) compose();
        return changed;
    }

    @Implementation
    protected boolean setClipToOutline(boolean on) {
        boolean changed = clips != on;
        clips = on;
        if (content == null) return clip(on);
        if (changed && !recording) compose();
        return changed;
    }

    @Implementation
    protected boolean getClipToOutline() {
        return clips;
    }

    @Implementation
    protected boolean setProjectionReceiver(boolean on) {
        receives = on;
        return Shadow.directlyOn(real, RenderNode.class, "setProjectionReceiver", ClassParameter.from(boolean.class, on));
    }

    private boolean clip(boolean on) {
        return Shadow.directlyOn(real, RenderNode.class, "setClipToOutline", ClassParameter.from(boolean.class, on));
    }

    private RecordingCanvas record(int width, int height) {
        return Shadow.directlyOn(real, RenderNode.class, "beginRecording", ClassParameter.from(int.class, width), ClassParameter.from(int.class, height));
    }

    private static long handle(Canvas canvas) {
        return ReflectionHelpers.getField(canvas, "mNativeCanvasWrapper");
    }
}
