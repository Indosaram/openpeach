package openpeach.androidhost.webview;

import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.drawable.Drawable;
import android.os.Bundle;
import android.os.Handler;
import android.text.InputType;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityNodeProvider;
import android.view.inputmethod.BaseInputConnection;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import org.json.JSONArray;
import org.json.JSONObject;

/** A WebView as a view: the framework's ViewDelegate and ScrollDelegate roles, by name. */
final class PageView {
    private static final Class<?>[] TWO = {int.class, int.class};

    private final Page page;
    private boolean attached;

    PageView(Page page) {
        this.page = page;
    }

    // Size, place and pixels.

    public void onDraw(Canvas canvas) {
        Bitmap picture = page.picture();
        if (picture == null) {
            canvas.drawColor(page.background());
            return;
        }
        // The canvas is already moved by the page's scroll position, which the picture includes.
        canvas.save();
        canvas.translate(page.web.getScrollX(), page.web.getScrollY());
        canvas.drawBitmap(picture, 0, 0, null);
        canvas.restore();
        page.pull().draw(canvas);
    }

    public void onMeasure(int widthSpec, int heightSpec) {
        JSONObject seen = page.observed();
        page.access("setMeasuredDimension", TWO, measured(widthSpec, seen.optInt("width")), measured(heightSpec, seen.optInt("natural")));
    }

    private int measured(int spec, int dp) {
        int room = View.MeasureSpec.getSize(spec);
        int wanted = (int) Math.ceil(dp * page.density());
        switch (View.MeasureSpec.getMode(spec)) {
            case View.MeasureSpec.EXACTLY: return room;
            case View.MeasureSpec.AT_MOST: return Math.min(room, wanted);
            default: return wanted;
        }
    }

    public boolean setFrame(int left, int top, int right, int bottom) {
        return (Boolean) page.access("super_setFrame", new Class<?>[] {int.class, int.class, int.class, int.class}, left, top, right, bottom);
    }

    public void onSizeChanged(int width, int height, int oldWidth, int oldHeight) {
        page.resize();
    }

    public void onConfigurationChanged(Configuration changed) {
        page.resize();
    }

    public void setLayoutParams(ViewGroup.LayoutParams params) {
        page.access("super_setLayoutParams", new Class<?>[] {ViewGroup.LayoutParams.class}, params);
    }

    public void setBackgroundColor(int color) {
        page.setBackground(color);
    }

    public void onDrawVerticalScrollBar(Canvas canvas, Drawable bar, int left, int top, int right, int bottom) {
        page.access("super_onDrawVerticalScrollBar", new Class<?>[] {Canvas.class, Drawable.class, int.class, int.class, int.class, int.class},
            canvas, bar, left, top, right, bottom);
    }

    public WindowInsets onApplyWindowInsets(WindowInsets insets) {
        return (WindowInsets) page.access("super_onApplyWindowInsets", new Class<?>[] {WindowInsets.class}, insets);
    }

    public void onAttachedToWindow() {
        attached = true;
        page.shows(page.web.isShown());
    }

    public void onDetachedFromWindow() {
        attached = false;
        page.shows(false);
    }

    public void onVisibilityChanged(View changed, int visibility) {
        page.shows(attached && page.web.isShown());
    }

    public void onWindowVisibilityChanged(int visibility) {
        page.shows(attached && visibility == View.VISIBLE && page.web.isShown());
    }

    // Scrolling. The page scrolls itself and tells the view; an app's scrollTo goes the other way.

    public void onScrollChanged(int left, int top, int oldLeft, int oldTop) {
        JSONObject seen = page.observed();
        if (Math.round((float) seen.optDouble("x", 0) * page.density()) == left && Math.round((float) seen.optDouble("y", 0) * page.density()) == top) return;
        page.send("Runtime.evaluate", "expression", "scrollTo({left: " + left / page.density() + ", top: " + top / page.density() + ", behavior: 'instant'})");
    }

    public void onOverScrolled(int x, int y, boolean clampedX, boolean clampedY) {
        page.access("super_scrollTo", TWO, x, y);
    }

    public int computeHorizontalScrollRange() { return Math.max(page.web.getWidth(), Math.round(page.getContentWidth() * page.density())); }
    public int computeHorizontalScrollOffset() { return page.web.getScrollX(); }
    public int computeVerticalScrollRange() { return Math.max(page.web.getHeight(), Math.round(page.getContentHeight() * page.density())); }
    public int computeVerticalScrollOffset() { return page.web.getScrollY(); }
    public int computeVerticalScrollExtent() { return page.web.getHeight(); }
    public void computeScroll() {}

    // Input. Chromium's own gesture recognition turns the touches into taps, scrolls and flings.

    public boolean onTouchEvent(MotionEvent event) {
        if (!page.pull().touched(event)) return true;
        String type;
        int lifted = -1;
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                if (!page.web.hasFocus()) page.web.requestFocus();
                type = "touchStart";
                break;
            case MotionEvent.ACTION_POINTER_DOWN: type = "touchStart"; break;
            case MotionEvent.ACTION_MOVE: type = "touchMove"; break;
            case MotionEvent.ACTION_UP: case MotionEvent.ACTION_POINTER_UP:
                type = "touchEnd";
                lifted = event.getActionIndex();
                break;
            case MotionEvent.ACTION_CANCEL: type = "touchCancel"; break;
            default: return true;
        }
        JSONArray points = new JSONArray();
        for (int at = 0; at < event.getPointerCount() && !type.equals("touchCancel"); at++) {
            if (at == lifted) continue;
            points.put(Page.json("x", (double) (event.getX(at) / page.density()), "y", (double) (event.getY(at) / page.density()), "id", event.getPointerId(at)));
        }
        page.input("Input.dispatchTouchEvent", "type", type, "touchPoints", points);
        return true;
    }

    public boolean onGenericMotionEvent(MotionEvent event) {
        if (event.getAction() != MotionEvent.ACTION_SCROLL || !event.isFromSource(InputDevice.SOURCE_CLASS_POINTER)) {
            return (Boolean) page.access("super_onGenericMotionEvent", new Class<?>[] {MotionEvent.class}, event);
        }
        float across = event.getAxisValue(MotionEvent.AXIS_HSCROLL) * (Float) page.access("getHorizontalScrollFactor", new Class<?>[0]);
        float down = event.getAxisValue(MotionEvent.AXIS_VSCROLL) * (Float) page.access("getVerticalScrollFactor", new Class<?>[0]);
        page.input("Input.dispatchMouseEvent", "type", "mouseWheel", "x", (double) (event.getX() / page.density()), "y", (double) (event.getY() / page.density()),
            "deltaX", (double) (across / page.density()), "deltaY", (double) (-down / page.density()));
        return true;
    }

    public boolean onHoverEvent(MotionEvent event) {
        return (Boolean) page.access("super_onHoverEvent", new Class<?>[] {MotionEvent.class}, event);
    }

    public boolean performLongClick() {
        return page.web.getParent() != null && (Boolean) page.access("super_performLongClick", new Class<?>[0]);
    }

    public boolean requestFocus(int direction, Rect before) {
        return (Boolean) page.access("super_requestFocus", new Class<?>[] {int.class, Rect.class}, direction, before);
    }

    public void onFocusChanged(boolean focused, int direction, Rect before) {
        page.send("Emulation.setFocusEmulationEnabled", "enabled", focused);
    }

    public boolean dispatchKeyEvent(KeyEvent event) {
        String key;
        int code;
        String text = "";
        switch (event.getKeyCode()) {
            // Windows virtual key codes, which DOM events report as keyCode.
            case KeyEvent.KEYCODE_ENTER: key = "Enter"; code = 13; text = "\r"; break;
            case KeyEvent.KEYCODE_DEL: key = "Backspace"; code = 8; break;
            case KeyEvent.KEYCODE_FORWARD_DEL: key = "Delete"; code = 46; break;
            case KeyEvent.KEYCODE_TAB: key = "Tab"; code = 9; break;
            case KeyEvent.KEYCODE_DPAD_LEFT: key = "ArrowLeft"; code = 37; break;
            case KeyEvent.KEYCODE_DPAD_UP: key = "ArrowUp"; code = 38; break;
            case KeyEvent.KEYCODE_DPAD_RIGHT: key = "ArrowRight"; code = 39; break;
            case KeyEvent.KEYCODE_DPAD_DOWN: key = "ArrowDown"; code = 40; break;
            default:
                if (event.getUnicodeChar() == 0) return (Boolean) page.access("super_dispatchKeyEvent", new Class<?>[] {KeyEvent.class}, event);
                text = String.valueOf((char) event.getUnicodeChar());
                key = text;
                code = Character.toUpperCase(text.charAt(0));
        }
        JSONObject pressed = Page.json("type", event.getAction() == KeyEvent.ACTION_UP ? "keyUp" : text.isEmpty() ? "rawKeyDown" : "keyDown",
            "key", key, "code", key.length() > 1 ? key : "", "windowsVirtualKeyCode", code, "autoRepeat", event.getRepeatCount() > 0);
        if (event.getAction() == KeyEvent.ACTION_DOWN && !text.isEmpty()) {
            page.input("Input.dispatchKeyEvent", with(pressed, "text", text));
        } else {
            page.input("Input.dispatchKeyEvent", pressed);
        }
        return true;
    }

    private static JSONObject with(JSONObject given, String name, Object value) {
        try {
            return given.put(name, value);
        } catch (org.json.JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    public boolean onCheckIsTextEditor() {
        return page.observed().optBoolean("editable");
    }

    public InputConnection onCreateInputConnection(EditorInfo about) {
        if (!onCheckIsTextEditor()) return null;
        about.inputType = InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_WEB_EDIT_TEXT;
        about.imeOptions = EditorInfo.IME_FLAG_NO_FULLSCREEN;
        return new BaseInputConnection(page.web, false) {
            @Override
            public boolean commitText(CharSequence words, int cursor) {
                page.input("Input.insertText", "text", words.toString());
                return true;
            }

            @Override
            public boolean setComposingText(CharSequence words, int cursor) {
                page.input("Input.imeSetComposition", "text", words.toString(), "selectionStart", words.length(), "selectionEnd", words.length());
                return true;
            }

            @Override
            public boolean finishComposingText() {
                return true;
            }

            @Override
            public boolean deleteSurroundingText(int before, int after) {
                for (int at = 0; at < before; at++) press(KeyEvent.KEYCODE_DEL);
                for (int at = 0; at < after; at++) press(KeyEvent.KEYCODE_FORWARD_DEL);
                return true;
            }

            @Override
            public boolean performEditorAction(int action) {
                press(KeyEvent.KEYCODE_ENTER);
                return true;
            }

            @Override
            public boolean performContextMenuAction(int id) {
                if (id != android.R.id.selectAll) return super.performContextMenuAction(id);
                page.input("Input.dispatchKeyEvent", "type", "rawKeyDown", "commands", new JSONArray().put("selectAll"));
                return true;
            }

            private void press(int key) {
                dispatchKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN, key));
                dispatchKeyEvent(new KeyEvent(KeyEvent.ACTION_UP, key));
            }
        };
    }

    public AccessibilityNodeProvider getAccessibilityNodeProvider() {
        return page.words();
    }

    public boolean performAccessibilityAction(int action, Bundle arguments) {
        return (Boolean) page.access("super_performAccessibilityAction", new Class<?>[] {int.class, Bundle.class}, action, arguments);
    }

    public Handler getHandler(Handler original) { return original; }
    public View findFocus(View original) { return original; }
    public boolean shouldDelayChildPressedState() { return true; }

    /** The view has already described itself, and a page adds nothing to that. */
    public void onInitializeAccessibilityNodeInfo(AccessibilityNodeInfo info) {}

    // Chromium takes part in these on a phone, but nothing of a page depends on them here.
    public void preDispatchDraw(Canvas canvas) {}
    public void setLayerType(int type, Paint paint) {}
    public void setOverScrollMode(int mode) {}
    public void setScrollBarStyle(int style) {}
    public void onWindowFocusChanged(boolean focused) {}
    public void onStartTemporaryDetach() {}
    public void onFinishTemporaryDetach() {}
    public void onMovedToDisplay(int display, Configuration config) {}
    public boolean onKeyDown(int code, KeyEvent event) { return false; }
    public boolean onKeyUp(int code, KeyEvent event) { return false; }
}
