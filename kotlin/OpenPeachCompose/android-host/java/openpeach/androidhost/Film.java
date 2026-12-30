package openpeach.androidhost;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.SurfaceTexture;
import android.os.Handler;
import android.view.Surface;
import android.view.TextureView;
import java.lang.ref.WeakReference;
import java.util.Collections;
import java.util.Map;
import java.util.WeakHashMap;
import org.robolectric.annotation.ClassName;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.annotation.RealObject;
import org.robolectric.shadow.api.Shadow;
import org.robolectric.shadows.ShadowNativeSurface;
import org.robolectric.shadows.ShadowSurfaceTexture;
import org.robolectric.shadows.ShadowView;
import org.robolectric.util.ReflectionHelpers;
import org.robolectric.util.ReflectionHelpers.ClassParameter;

/**
 * Moving pictures. On a phone a producer fills a SurfaceTexture's buffers on the GPU and a TextureView draws the newest
 * one. There is no GPU buffer queue here, so a buffer is a Bitmap: whatever draws on the Surface ends up in the view.
 */
public final class Film {
    private static final Map<SurfaceTexture, Film> FILMS = Collections.synchronizedMap(new WeakHashMap<>());

    private int width = 1;
    private int height = 1;
    private Bitmap waiting;
    private Bitmap shown;

    private Film() {}

    private static Film of(SurfaceTexture texture) {
        return FILMS.computeIfAbsent(texture, made -> new Film());
    }

    /** Queues a finished buffer, as Surface.queueBuffer does, and tells the texture's listener. */
    public static void queue(SurfaceTexture texture, Bitmap picture) {
        Film film = of(texture);
        synchronized (film) {
            film.waiting = picture;
        }
        ReflectionHelpers.callStaticMethod(SurfaceTexture.class, "postEventFromNative",
            ClassParameter.from(WeakReference.class, new WeakReference<>(texture)));
    }

    private synchronized boolean latch() {
        if (waiting == null) return false;
        shown = waiting;
        waiting = null;
        return true;
    }

    @Implements(SurfaceTexture.class)
    public static class Texture extends ShadowSurfaceTexture {
        @RealObject private SurfaceTexture real;

        @Implementation
        protected void nativeSetDefaultBufferSize(int width, int height) {
            Film film = of(real);
            synchronized (film) {
                film.width = Math.max(1, width);
                film.height = Math.max(1, height);
            }
        }

        @Implementation
        protected void nativeUpdateTexImage() {
            of(real).latch();
        }
    }

    /** Everything but a Surface on a SurfaceTexture stays Robolectric's native one, which frames are drawn on. */
    @Implements(value = Surface.class, isInAndroidSdk = false, callNativeMethodsByDefault = true)
    public static class Drawn extends ShadowNativeSurface {
        @RealObject private Surface real;
        private SurfaceTexture texture;
        private Bitmap buffer;

        @Implementation
        protected void __constructor__(SurfaceTexture of) {
            Shadow.invokeConstructor(Surface.class, real, ClassParameter.from(SurfaceTexture.class, of));
            texture = of;
        }

        @Implementation
        protected Canvas lockCanvas(Rect changed) {
            if (texture == null) return Shadow.directlyOn(real, Surface.class, "lockCanvas", ClassParameter.from(Rect.class, changed));
            Film film = of(texture);
            synchronized (film) {
                buffer = Bitmap.createBitmap(film.width, film.height, Bitmap.Config.ARGB_8888);
                // Only the changed part is drawn again, over what the last buffer had.
                if (changed != null && film.shown != null) new Canvas(buffer).drawBitmap(film.shown, 0, 0, null);
            }
            return new Canvas(buffer);
        }

        @Implementation
        protected Canvas lockHardwareCanvas() {
            if (texture == null) return Shadow.directlyOn(real, Surface.class, "lockHardwareCanvas");
            return lockCanvas(null);
        }

        @Implementation
        protected void unlockCanvasAndPost(Canvas canvas) {
            if (texture == null) super.unlockCanvasAndPost(canvas);
            else queue(texture, buffer);
        }
    }

    @Implements(TextureView.class)
    public static class Projector extends ShadowView {
        @RealObject private TextureView real;

        private <T> T field(String name) {
            return ReflectionHelpers.getField(real, name);
        }

        /** There is no GPU layer to draw. Android 12 moved the class. */
        @Implementation(maxSdk = 30, methodName = "getTextureLayer")
        protected @ClassName("android.view.TextureLayer") Object getTextureLayerToR() {
            return null;
        }

        @Implementation(minSdk = 31)
        protected @ClassName("android.graphics.TextureLayer") Object getTextureLayer() {
            return null;
        }

        /** The framework draws a layer of the GPU's here; the surface it makes along the way is what an app waits for. */
        @Implementation
        protected void draw(Canvas canvas) {
            Shadow.directlyOn(real, TextureView.class, "draw", ClassParameter.from(Canvas.class, canvas));
            SurfaceTexture texture = field("mSurface");
            Object window = ReflectionHelpers.getField(real, "mAttachInfo");
            if (texture == null && window != null) {
                texture = new SurfaceTexture(false);
                ReflectionHelpers.setField(real, "mSurface", texture);
                texture.setDefaultBufferSize(real.getWidth(), real.getHeight());
                Handler handler = ReflectionHelpers.getField(window, "mHandler");
                texture.setOnFrameAvailableListener(ReflectionHelpers.<SurfaceTexture.OnFrameAvailableListener>getField(real, "mUpdateListener"), handler);
                TextureView.SurfaceTextureListener listener = real.getSurfaceTextureListener();
                if (listener != null) listener.onSurfaceTextureAvailable(texture, real.getWidth(), real.getHeight());
            }
            if (texture == null) return;
            update(texture);
            paint(canvas, texture, real.getWidth(), real.getHeight(), ReflectionHelpers.<Matrix>getField(real, "mMatrix"));
        }

        /** Takes the newest buffer once, as TextureView.applyUpdate does with its layer. */
        private void update(SurfaceTexture texture) {
            if (!of(texture).latch()) return;
            TextureView.SurfaceTextureListener listener = real.getSurfaceTextureListener();
            if (listener != null) listener.onSurfaceTextureUpdated(texture);
        }

        private void paint(Canvas canvas, SurfaceTexture texture, int width, int height, Matrix matrix) {
            Bitmap picture = of(texture).shown;
            if (picture == null) return;
            canvas.save();
            canvas.concat(matrix);
            canvas.drawBitmap(picture, null, new RectF(0, 0, width, height), ReflectionHelpers.<Paint>getField(real, "mLayerPaint"));
            canvas.restore();
        }

        @Implementation
        protected Bitmap getBitmap(Bitmap into) {
            SurfaceTexture texture = field("mSurface");
            if (into == null || texture == null) return into;
            Film film = of(texture);
            film.latch();
            if (film.shown != null) {
                Paint smooth = new Paint(Paint.FILTER_BITMAP_FLAG);
                new Canvas(into).drawBitmap(film.shown, null, new RectF(0, 0, into.getWidth(), into.getHeight()), smooth);
            }
            return into;
        }
    }
}
