import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveDevicePreset } from '../../core/src/device-presets.ts';
import { decodePngToRgba } from '../../core/src/skia-renderer.ts';
import { findChromium } from '../src/chromium.ts';
import { ANDROID_STAGE_PREFIX, AndroidGradleAdapter } from '../src/gradle-adapter.ts';
import { BUILD_MS, canBuildAndroid, waitForPicture, waitForWords, writeGradleProject } from './gradle-fixture.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-drawing-e2e-'));

/** Letters at the top, a layer of its own, and a blue end below more than the view can show. */
const PAGE = `<!doctype html><meta name="viewport" content="width=device-width">
<style>body { margin: 0; background: #fff; color: #000; font-family: sans-serif } div { position: absolute; left: 0 }</style>
<div id="letters" style="top: 10px; font-size: 15px; line-height: 20px">zzzzzzzz</div>
<div style="left: 120px; top: 20px; width: 60px; height: 30px; background: #f00; transform: rotate(20deg); will-change: transform"></div>
<div style="top: 500px; width: 100%; height: 20px; background: #0f0"></div>
<div style="top: 580px; width: 100%; height: 20px; background: #00f"></div>
<script>
  // Android's Chromium moves a pixel from the ascent to the descent where it rounded the descent down (font_metrics.cc).
  const { ascent, descent } = JSON.parse(Native.metrics());
  const wrong = [];
  for (let size = 10; size <= 24; size++) {
    const line = document.createElement('div');
    line.style.fontSize = size + 'px';
    line.innerHTML = '<span>z<i style="display: inline-block"></i></span>';
    document.body.append(line);
    const pixels = size * devicePixelRatio;
    const lowered = Math.round(descent * pixels) < descent * pixels ? 1 : 0;
    const box = line.firstChild.getBoundingClientRect();
    const baseline = line.querySelector('i').getBoundingClientRect().bottom;
    const seen = Math.round((baseline - box.top) * devicePixelRatio);
    if (seen !== Math.round(ascent * pixels) - lowered) wrong.push(size + ' has ' + seen);
    line.remove();
  }
  Native.say('ascents ' + (wrong.join(', ') || 'right'));
</script>`;

const FILES: Record<string, string> = {
  'app/build.gradle.kts': `plugins { id("com.android.application") version "8.11.0" }
android {
    namespace = "dev.fixture"
    compileSdk = 35
    defaultConfig { applicationId = "dev.fixture"; minSdk = 28; targetSdk = 35 }
}
`,
  'app/src/main/AndroidManifest.xml': `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <application android:label="Fixture" android:theme="@android:style/Theme.DeviceDefault.Light.NoActionBar">
    <activity android:name=".Start" android:exported="true">
      <intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter>
    </activity>
  </application>
</manifest>`,
  'app/src/main/assets/page.html': PAGE,
  'app/src/main/java/dev/fixture/Start.java': `package dev.fixture;
import android.app.Activity;
import android.graphics.*;
import android.os.Bundle;
import android.view.*;
import android.webkit.*;
import android.widget.*;
public class Start extends Activity {
    class Native {
        @JavascriptInterface public void say(String words) { runOnUiThread(() -> setTitleText(words)); }
        @JavascriptInterface public String metrics() {
            Paint paint = new Paint();
            paint.setTypeface(Typeface.SANS_SERIF);
            paint.setTextSize(1000);
            Paint.FontMetrics its = paint.getFontMetrics();
            return "{\\"ascent\\": " + -its.ascent / 1000 + ", \\"descent\\": " + its.descent / 1000 + "}";
        }
    }

    /** What a phone's GPU draws otherwise than Skia on a CPU does by itself. */
    static class Drawing extends View {
        final Bitmap ramp = Bitmap.createBitmap(1, 2, Bitmap.Config.ARGB_8888);
        Drawing(android.content.Context context) { super(context); ramp.setPixel(0, 0, Color.BLACK); ramp.setPixel(0, 1, Color.WHITE); }
        @Override protected void onDraw(Canvas canvas) {
            canvas.drawColor(Color.WHITE);
            Paint line = new Paint(Paint.ANTI_ALIAS_FLAG);
            line.setStrokeWidth(3);
            // From 10.3 to 13.3.
            canvas.drawLine(10, 11.8f, 90, 11.8f, line);
            Path slant = new Path();
            slant.moveTo(10, 30);
            slant.lineTo(60, 45);
            slant.lineTo(90, 31);
            line.setStyle(Paint.Style.STROKE);
            canvas.drawPath(slant, line);
            canvas.drawBitmap(ramp, null, new Rect(10, 60, 90, 260), new Paint(Paint.FILTER_BITMAP_FLAG | Paint.DITHER_FLAG));
            line.setStrokeWidth(4.25f);
            canvas.drawRoundRect(12.125f, 272.125f, 81.875f, 321.875f, 8.5f, 8.5f, line);
        }
    }

    /** A solid rectangle that its view's round outline cuts to a circle. */
    static class Dot extends View {
        Dot(android.content.Context context) {
            super(context);
            setClipToOutline(true);
            setOutlineProvider(new ViewOutlineProvider() {
                @Override public void getOutline(View view, Outline outline) { outline.setOval(0, 0, view.getWidth(), view.getHeight()); }
            });
        }
        @Override protected void onDraw(Canvas canvas) { canvas.drawRect(0, 0, getWidth(), getHeight(), new Paint()); }
    }

    /** Two halves, stretched from the lower end while a finger is on them. */
    static class Stretched extends View {
        final EdgeEffect edge = new EdgeEffect(getContext());
        Stretched(android.content.Context context) { super(context); }
        @Override public boolean onTouchEvent(MotionEvent event) {
            if (event.getActionMasked() == MotionEvent.ACTION_DOWN) edge.onPull(1);
            else if (event.getActionMasked() == MotionEvent.ACTION_UP) edge.finish();
            invalidate();
            return true;
        }
        @Override protected void onDraw(Canvas canvas) {
            Paint paint = new Paint();
            paint.setColor(Color.GREEN);
            canvas.drawRect(0, 0, getWidth(), getHeight() / 2, paint);
            paint.setColor(Color.BLUE);
            canvas.drawRect(0, getHeight() / 2, getWidth(), getHeight(), paint);
            if (edge.isFinished()) return;
            canvas.rotate(180, getWidth() / 2f, getHeight() / 2f);
            edge.setSize(getWidth(), getHeight());
            edge.draw(canvas);
        }
    }

    /** Two solid halves, which a round outline cuts one by one. */
    static class Halves extends View {
        Halves(android.content.Context context) {
            super(context);
            setClipToOutline(true);
            setOutlineProvider(new ViewOutlineProvider() {
                @Override public void getOutline(View view, Outline outline) { outline.setRoundRect(0, 0, view.getWidth(), view.getHeight(), 11.25f); }
            });
        }
        @Override protected void onDraw(Canvas canvas) {
            canvas.drawRect(0, 0, getWidth() / 2, getHeight(), new Paint());
            canvas.drawRect(getWidth() / 2, 0, getWidth(), getHeight(), new Paint());
        }
    }

    static float kern(Paint paint, String pair) { return wide(paint, pair) - wide(paint, pair.substring(0, 1)) - wide(paint, pair.substring(1)); }
    static float wide(Paint paint, String text) { return paint.getRunAdvance(text, 0, text.length(), 0, text.length(), false, text.length()); }

    TextView words;
    String kerning;
    void setTitleText(String said) { words.setText(said + "; " + kerning); }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        FrameLayout all = new FrameLayout(this);
        all.setBackgroundColor(Color.WHITE);
        WebView web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.addJavascriptInterface(new Native(), "Native");
        web.loadUrl("file:///android_asset/page.html");
        all.addView(web, place(0, 200, 600, 600));
        ScrollView rows = new ScrollView(this);
        LinearLayout inside = new LinearLayout(this);
        inside.setOrientation(LinearLayout.VERTICAL);
        for (int color : new int[] {Color.WHITE, Color.GREEN, Color.WHITE, Color.BLUE}) {
            View row = new View(this);
            row.setBackgroundColor(color);
            inside.addView(row, new LinearLayout.LayoutParams(300, color == Color.WHITE ? 500 : 50));
        }
        rows.addView(inside);
        all.addView(rows, place(0, 900, 300, 600));
        all.addView(new Drawing(this), place(400, 900, 100, 340));
        all.addView(new Dot(this), place(520, 900, 51, 51));
        all.addView(new Halves(this), place(520, 960, 66, 54));
        all.addView(new Stretched(this), place(700, 1100, 200, 200));
        TextView same = new TextView(this);
        same.setText("zzzzzzzz");
        same.setTextColor(Color.BLACK);
        same.setTypeface(Typeface.SANS_SERIF);
        same.setTextSize(15);
        all.addView(same, place(600, 900, 400, 100));
        // Every pair of letters is kerned by the nearest 256th of a pixel.
        Paint kerned = new Paint(Paint.SUBPIXEL_TEXT_FLAG | Paint.LINEAR_TEXT_FLAG);
        String wrong = "";
        for (String pair : new String[] {"AV", "To", "Ty", "P,"}) {
            kerned.setTextSize(2048);
            float whole = kern(kerned, pair);
            if (whole == 0) wrong += " " + pair + " has no kerning";
            for (int size = 11; size < 60; size++) {
                kerned.setTextSize(size);
                if (Math.abs(kern(kerned, pair) - whole * size / 2048) * 256 > 0.51f) wrong += " " + pair + size;
            }
        }
        kerning = "kerning on " + android.os.Build.VERSION.SDK_INT + (wrong.isEmpty() ? " right" : wrong);
        words = new TextView(this);
        all.addView(words, place(0, 1600, 1000, 200));
        setContentView(all);
    }

    static FrameLayout.LayoutParams place(int left, int top, int width, int height) {
        FrameLayout.LayoutParams at = new FrameLayout.LayoutParams(width, height);
        at.leftMargin = left;
        at.topMargin = top;
        return at;
    }
}
`,
};

/** Stands before Chromium and refuses the first look at a page's changes, as Chromium does between two documents. */
const LATE_CHROMIUM = `#!${process.execPath}
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const chromium = spawn(${JSON.stringify(findChromium())}, process.argv.slice(2), { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
const [to, from] = [chromium.stdio[3], chromium.stdio[4]];
const answers = fs.createWriteStream('', { fd: 4 });
let refused = false;
let rest = '';
fs.createReadStream('', { fd: 3, encoding: 'utf8' }).on('data', (words) => {
  const all = (rest + words).split('\\0');
  rest = all.pop();
  for (const one of all) {
    if (refused || !one.includes('"Page.startScreencast"')) {
      to.write(one + '\\0');
      continue;
    }
    refused = true;
    const { id, sessionId } = JSON.parse(one);
    answers.write(JSON.stringify({ id, sessionId, error: { code: -32000, message: 'Not attached to an active page' } }) + '\\0');
  }
}).on('end', () => to.end());
from.on('data', (words) => answers.write(words));
chromium.on('exit', () => process.exit());
`;

const device = resolveDevicePreset('pixel-9');
/** The rows where the page and the other views start, in pixels. */
const [PAGE_TOP, VIEWS_TOP] = [200, 900];

describe.skipIf(!canBuildAndroid || !findChromium())('draws like a phone', () => {
  const chosen = process.env['OPENPEACH_CHROME'];
  let adapter: AndroidGradleAdapter;
  let events: ReadableStreamDefaultReader<string>;
  const seen = { text: '' };
  const picture = () => decodePngToRgba(Buffer.from(adapter.getFrame()?.png ?? '', 'base64'));
  type Picture = Awaited<ReturnType<typeof picture>>;
  const at = ({ rgba, width }: Picture, x: number, y: number) => [...rgba.slice(4 * (y * width + x), 4 * (y * width + x) + 3)].join();
  const gray = ({ rgba, width }: Picture, x: number, y: number) => rgba[4 * (y * width + x)] ?? -1;
  /** The rows in which a column has a color. */
  const rows = (image: Picture, x: number, from: number, to: number, color: string) =>
    Array.from({ length: to - from }, (_, row) => from + row).filter((y) => at(image, x, y) === color);
  const touch = (action: 'down' | 'move' | 'up', x: number, y: number) => adapter.handleHttp(
    new Request('http://a/x', { method: 'POST', body: JSON.stringify({ cmd: 'touch', action, x: x / device.scale, y: y / device.scale }) }), `${ANDROID_STAGE_PREFIX}/input`
  );

  beforeAll(async () => {
    const project = await writeGradleProject(root, FILES);
    const late = path.join(root, 'chromium.ts');
    fs.writeFileSync(late, LATE_CHROMIUM, { mode: 0o755 });
    process.env['OPENPEACH_CHROME'] = late;
    adapter = new AndroidGradleAdapter(project, { cacheRoot: path.join(root, 'cache') });
    await adapter.start({ projectDir: project, device, hmr: false, openpeachPort: 0 });
    expect(adapter.getLastHmrError()?.error ?? null).toBeNull();
    const stream = await adapter.handleHttp(new Request('http://a/x'), `${ANDROID_STAGE_PREFIX}/events`);
    if (!stream?.body) throw new Error('no event stream');
    events = stream.body.pipeThrough(new TextDecoderStream()).getReader();
    await waitForWords(events, seen, 'ascents ');
    await waitForPicture(events, seen, async () => at(await picture(), Math.round(150 * device.scale), PAGE_TOP + Math.round(35 * device.scale)) === '255,0,0');
  }, 2 * BUILD_MS);
  afterAll(async () => {
    if (chosen === undefined) delete process.env['OPENPEACH_CHROME'];
    else process.env['OPENPEACH_CHROME'] = chosen;
    await events?.cancel();
    await adapter?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('puts the lines of a page where Android rounds them to', () => {
    expect(seen.text.match(/ascents [^";]*/)?.[0]).toBe('ascents right');
  });

  test('hints the letters of a page and weighs their edges as Android does', async () => {
    const image = await picture();
    const [left, right, top, bottom] = [0, 70 * device.scale, PAGE_TOP + 10 * device.scale, PAGE_TOP + 30 * device.scale].map(Math.round);
    // The level bars of a z start and end at whole rows.
    const levels = Array.from({ length: bottom - top }, (_, row) => {
      let darkest = 255;
      for (let x = left; x < right; x++) darkest = Math.min(darkest, gray(image, x, top + row));
      return darkest;
    });
    const letters = levels.slice(levels.findIndex((level) => level < 255), levels.findLastIndex((level) => level < 255) + 1);
    expect(letters.length).toBeGreaterThan(15);
    expect(Math.max(letters[0] ?? 255, letters.at(-1) ?? 255)).toBeLessThan(8);
    // As much ink as Android's own text in the same font and size.
    const ink = (x: number, y: number, width: number, height: number) => {
      let sum = 0;
      for (let row = y; row < y + height; row++) for (let column = x; column < x + width; column++) sum += 255 - gray(image, column, row);
      return sum;
    };
    expect(ink(left, top, right, bottom - top) / ink(600, VIEWS_TOP, 400, 100)).toBeCloseTo(1, 1);
  });

  test('leaves the edges of a page\'s layers hard', async () => {
    const image = await picture();
    const colors = new Set<string>();
    for (let y = PAGE_TOP; y < PAGE_TOP + 70 * device.scale; y++) for (let x = Math.round(110 * device.scale); x < 190 * device.scale; x++) colors.add(at(image, x, y));
    expect([...colors].sort()).toEqual(['255,0,0', '255,255,255']);
  });

  test('draws lines, paths and pictures as a phone\'s GPU does', async () => {
    const image = await picture();
    // A level line covers its rows exactly: seven tenths of the first, three of the last.
    const line = [9, 10, 11, 12, 13, 14].map((y) => gray(image, 450, VIEWS_TOP + y));
    [255, 76.5, 0, 0, 178.5, 255].forEach((level, row) => expect(Math.abs((line[row] ?? -1) - level)).toBeLessThan(2));
    // A path's edges have four samples a pixel.
    const levels = new Set<number>();
    for (let y = VIEWS_TOP + 25; y < VIEWS_TOP + 55; y++) for (let x = 400; x < 500; x++) levels.add(Math.round(gray(image, x, y) / 255 * 100));
    expect([...levels].sort((one, other) => one - other)).toEqual([0, 25, 50, 75, 100]);
    // An enlarged picture has no pattern in it, and steps finer than sixteenths.
    for (let y = 0; y < 200; y++) {
      const row = new Set(Array.from({ length: 80 }, (_, x) => gray(image, 410 + x, VIEWS_TOP + 60 + y)));
      expect(row.size).toBe(1);
      const exact = Math.min(1, Math.max(0, (y + 0.5) / 100 - 0.5)) * 255;
      expect(Math.abs(([...row][0] ?? -1) - exact)).toBeLessThan(2);
    }
  });

  test('covers round corners as a phone\'s GPU does', async () => {
    const image = await picture();
    const covered = (x: number, y: number) => 1 - gray(image, x, y) / 255;
    const share = (value: number) => Math.min(1, Math.max(0, value));
    // The circle of a corner: pixels count by how far their centres are from its edges.
    const [centerX, centerY] = [412.125 + 8.5, VIEWS_TOP + 272.125 + 8.5];
    // A circle that cuts a solid rectangle counts by its implicit function (GrFillRRectOp).
    const [middle, radius] = [25.5, 25.5];
    for (let y = 0; y < 11; y++) for (let x = 0; x < 11; x++) {
      const far = Math.hypot(centerX - (410.5 + x), centerY - (VIEWS_TOP + 270.5 + y));
      expect(Math.abs(covered(410 + x, VIEWS_TOP + 270 + y) - share(8.5 + 2.125 + 0.5 - far) * share(far - (8.5 - 2.125) + 0.5))).toBeLessThan(0.01);
      const [across, down] = [middle - x - 0.5, middle - y - 0.5];
      const cut = share(0.5 - (across ** 2 + down ** 2 - radius ** 2) / (2 * (across + down)));
      expect(Math.abs(covered(520 + x, VIEWS_TOP + y) - cut)).toBeLessThan(0.01);
      // Other clips cover the part inside them, which is up to 0.036 off the formula by its nature, but not in steps of quarters.
      const inside = share(11.25 + 0.5 - Math.hypot(11.25 - x - 0.5, 11.25 - y - 0.5));
      expect(Math.abs(covered(520 + x, VIEWS_TOP + 60 + y) - inside)).toBeLessThan(0.045);
    }
  });

  test('shows how a page changes that Chromium would not watch at first', async () => {
    await touch('down', 300, 700);
    for (let y = 650; y >= 300; y -= 50) await touch('move', 300, y);
    await touch('up', 300, 300);
    // The red box at the top of the page is out of sight.
    const scrolled = async () => rows(await picture(), Math.round(150 * device.scale), PAGE_TOP, PAGE_TOP + 600, '255,0,0').length === 0;
    await waitForPicture(events, seen, scrolled);
    expect(await scrolled()).toBe(true);
  }, 2 * BUILD_MS);

  test('leaves nothing of a stretch behind', async () => {
    const [x, top] = [800, VIEWS_TOP + 200];
    const blue = async () => rows(await picture(), x, top, top + 200, '0,0,255').length;
    await waitForPicture(events, seen, async () => (await blue()) === 100);
    await touch('down', x, top + 100);
    await waitForPicture(events, seen, async () => (await blue()) > 100);
    expect(await blue()).toBeGreaterThan(100);
    await touch('up', x, top + 100);
    // The answer to a touch comes with the frame it led to.
    expect(await blue()).toBe(100);
  }, BUILD_MS);

  test.each([['a page', 300, PAGE_TOP, 600], ['a ScrollView', 150, VIEWS_TOP, 600]])('stretches %s that is pulled past its end', async (_, x, top, height) => {
    const [first, last] = [top + 100, top + height - 100];
    // To the end, and the finger rests there.
    for (let pull = 0; pull < 4; pull++) {
      await touch('down', x, last);
      for (let y = last - 50; y >= first; y -= 50) await touch('move', x, y);
      await touch('move', x, first);
      await touch('up', x, first);
    }
    const bottom = top + height - 1;
    const rest = { green: 0, blue: 0 };
    await waitForPicture(events, seen, async () => {
      const image = await picture();
      rest.green = rows(image, x, top, bottom + 1, '0,255,0').length;
      rest.blue = rows(image, x, top, bottom + 1, '0,0,255').length;
      return at(image, x, bottom) === '0,0,255' && rest.blue === rest.green;
    });
    expect(rest.blue).toBe(rest.green);
    await touch('down', x, last);
    for (let y = last - 50; y >= first; y -= 50) await touch('move', x, y);
    // What is nearest to the end gives way most, and the end stays where it is.
    const pulled = async () => rows(await picture(), x, top, bottom + 1, '0,0,255').length > rest.blue;
    await waitForPicture(events, seen, pulled);
    expect(await pulled()).toBe(true);
    expect(at(await picture(), x, bottom - 2)).toBe('0,0,255');
    await touch('up', x, first);
    const released = async () => rows(await picture(), x, top, bottom + 1, '0,0,255').length === rest.blue;
    await waitForPicture(events, seen, released);
    expect(await released()).toBe(true);
  }, BUILD_MS);

  // Android 13 has another native library than Android 15.
  test('rounds the kerning of letters to the nearest', async () => {
    await adapter.onDeviceChange(resolveDevicePreset('galaxy-note20'));
    await waitForWords(events, seen, 'kerning on 33');
    expect(seen.text.match(/kerning on [^"]*/g)?.filter((said) => !said.endsWith(' right'))).toEqual([]);
  }, BUILD_MS);
});
