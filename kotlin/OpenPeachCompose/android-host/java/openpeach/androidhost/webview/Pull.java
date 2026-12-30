package openpeach.androidhost.webview;

import android.graphics.Canvas;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.widget.EdgeEffect;
import org.json.JSONObject;

/**
 * What a finger does past the end of a page: Android stretches the view. Follows android_webview's OverScrollGlow and
 * AwOverScrollHelper, but the page itself (webview-observer.js) tells how far it scrolled, as Chromium's DevTools don't.
 */
final class Pull {
    /** The pixels after which Chromium for desktops scrolls (GestureConfiguration's max_touch_move_in_pixels_for_click). */
    private static final int CHROMIUM_SLOP = 15;

    private final Page page;
    private final EdgeEffect top;
    private final EdgeEffect bottom;
    private final EdgeEffect left;
    private final EdgeEffect right;
    private boolean held;
    /** Where the finger came down, and what Chromium takes off its way before anything scrolls (ui::GestureProvider's OnScroll). */
    private float fromX;
    private float fromY;
    private Float slopX;
    private float slopY;
    private float pulledX;
    private float pulledY;

    Pull(Page page) {
        this.page = page;
        top = new EdgeEffect(page.web.getContext());
        bottom = new EdgeEffect(page.web.getContext());
        left = new EdgeEffect(page.web.getContext());
        right = new EdgeEffect(page.web.getContext());
    }

    /** Whether the page may hear of it: not of a move that Android takes for a tap's and Chromium for the start of a scroll. */
    boolean touched(MotionEvent event) {
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                held = true;
                fromX = event.getX();
                fromY = event.getY();
                slopX = null;
                pulledX = pulledY = 0;
                break;
            case MotionEvent.ACTION_MOVE: {
                double way = Math.hypot(event.getX() - fromX, event.getY() - fromY);
                int slop = ViewConfiguration.get(page.web.getContext()).getScaledTouchSlop();
                if (slopX != null) break;
                if (way <= slop) return way <= CHROMIUM_SLOP;
                slopX = (float) ((event.getX() - fromX) * slop / way);
                slopY = (float) ((event.getY() - fromY) * slop / way);
                break;
            }
            case MotionEvent.ACTION_UP: case MotionEvent.ACTION_CANCEL:
                held = false;
                for (EdgeEffect edge : new EdgeEffect[] {top, bottom, left, right}) edge.onRelease();
                page.web.postInvalidateOnAnimation();
                break;
            default:
        }
        return true;
    }

    /** The finger's way in the page and how far that scrolled it, both in CSS pixels. An axis that isn't at its end is left out. */
    void moved(JSONObject said) {
        if (!held || slopX == null || page.web.getOverScrollMode() == View.OVER_SCROLL_NEVER) return;
        int width = page.web.getWidth();
        int height = page.web.getHeight();
        if (said.has("x") && page.web.canScrollHorizontally(1) | page.web.canScrollHorizontally(-1)) {
            float now = past(said.optJSONArray("x").optDouble(0), said.optJSONArray("x").optDouble(1), slopX);
            pull(now < 0 || pulledX < 0 ? left : right, Math.abs(now) - Math.abs(pulledX), width);
            pulledX = now;
        }
        if (said.has("y")) {
            float now = past(said.optJSONArray("y").optDouble(0), said.optJSONArray("y").optDouble(1), slopY);
            pull(now < 0 || pulledY < 0 ? top : bottom, Math.abs(now) - Math.abs(pulledY), height);
            pulledY = now;
        }
    }

    /** How much of the finger's way scrolled nothing, in pixels in the direction of the scroll. */
    private float past(double way, double scrolled, float slop) {
        float past = (float) -(way + scrolled) * page.density() + slop;
        return way > 0 ? Math.min(0, past) : Math.max(0, past);
    }

    /**
     * WebView multiplies the pixels by the density once more (BrowserViewRenderer::DidOverscroll scales by dip_scale_ what is
     * in pixels already). Measured on WebView 159.0.8154.107, Android 13: a pull of 969 of 1835 pixels stretches as one of the whole view.
     */
    private void pull(EdgeEffect edge, float pixels, int length) {
        if (pixels == 0 || length == 0) return;
        edge.onPull(Math.round(pixels * page.density()) / (float) length);
        page.web.postInvalidateOnAnimation();
    }

    void draw(Canvas canvas) {
        int width = page.web.getWidth();
        int height = page.web.getHeight();
        boolean moving = draw(canvas, top, 0, 0, 0, width, height);
        moving |= draw(canvas, bottom, 180, width, height, width, height);
        moving |= draw(canvas, left, 270, 0, height, height, width);
        moving |= draw(canvas, right, 90, width, 0, height, width);
        if (moving) page.web.postInvalidateOnAnimation();
    }

    /** An effect draws at the top of its canvas, so the canvas turns to bring the edge there. */
    private boolean draw(Canvas canvas, EdgeEffect edge, int turn, int x, int y, int width, int height) {
        if (edge.isFinished()) return false;
        int saved = canvas.save();
        canvas.translate(page.web.getScrollX() + x, page.web.getScrollY() + y);
        canvas.rotate(turn);
        edge.setSize(width, height);
        boolean moving = edge.draw(canvas);
        canvas.restoreToCount(saved);
        return moving;
    }
}
