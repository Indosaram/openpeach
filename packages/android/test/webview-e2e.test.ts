import { afterAll, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveDevicePreset } from '../../core/src/device-presets.ts';
import { decodePngToRgba } from '../../core/src/skia-renderer.ts';
import { findChromium } from '../src/chromium.ts';
import { ANDROID_STAGE_PREFIX, AndroidGradleAdapter } from '../src/gradle-adapter.ts';
import { BUILD_MS, canBuildAndroid, waitForPicture, waitForWords, writeGradleProject } from './gradle-fixture.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-webview-e2e-'));
let adapter: AndroidGradleAdapter | null = null;
/** Stands in for the dev server, on the same computer the page's Chromium runs on. */
const devServerHits: string[] = [];
const devServer = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch(request) {
    devServerHits.push(new URL(request.url).pathname);
    return new Response('secret', { headers: { 'Access-Control-Allow-Origin': '*' } });
  },
});
afterAll(async () => {
  await adapter?.stop();
  await devServer.stop(true);
  fs.rmSync(root, { recursive: true, force: true });
});

const PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Fixture page</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src app-files:; frame-src app-files:; connect-src *">
<style>@layer base { .mono { font-family: monospace } } .own { font-family: -apple-system, 'Helvetica Neue', sans-serif }</style>
</head><body style="margin:0">
<div style="position:absolute;top:900px;font-size:100px;white-space:nowrap"><span>Wide iii</span><br><span class="mono">Wide iii</span><br><span class="own">Wide iii</span></div>
<div style="width:50px;height:50px;background:#f00"></div>
<img src="app-files://pictures/blue.svg" style="position:absolute;left:60px;top:0;width:40px;height:40px">
<iframe src="app-files://frames/inside.html" sandbox="allow-scripts" style="position:absolute;left:0;top:110px;width:10px;height:10px;border:0"></iframe>
<button onclick="Native.say('tapped:' + Native.twice(++taps) + '.')" style="position:absolute;left:0;top:64px;width:104px;height:40px">Tap me</button>
<nav aria-label="Ways" style="position:absolute;left:120px;top:0"><button aria-label="Close">x</button><button aria-label="Filter" aria-pressed="true">f</button><a href="#">Up</a></nav>
<div style="position:absolute;top:220px;width:300px;height:50px;background:#ff0"></div>
<div style="position:absolute;left:0;top:130.5px;width:50px;height:80px;overflow:auto"><div style="height:200px;padding-top:50px">Near</div></div>
<div id="far" style="position:absolute;left:50px;top:130.5px;width:50px;height:80px;overflow:auto"><div style="height:200px;padding-top:50px">Far</div></div>
<div style="height:1500px"></div>
<script>
  document.getElementById('far').scrollTop = 28 / devicePixelRatio;
  Native.say('js:' + Native.twice(21) + Native.join(['a', 'b'], true));
  Native.say('early:' + window.early);
  const today = new Date();
  Native.say('date:' + [today.getFullYear(), today instanceof Date, typeof Date(), new Date(0).getTime(), Math.abs(Date.now() - Native.now()) < 60000]);
  Native.say('agent:' + navigator.userAgent.match(/Chrome\\/([\\d.]+)/)[1]);
  bridge.onmessage = (event) => Native.say('reply:' + event.data);
  bridge.postMessage('hello');
  // The answer comes while the page is busy with calls, which it has to wait for.
  for (let call = 0; call < 200; call++) Native.twice(call);
  onmessage = (event) => Native.say('frame:' + event.data);
  const reach = (name, port) => fetch('http://127.0.0.1:' + port + '/page').then((r) => r.text(), () => 'unreachable')
    .then((said) => Native.say(name + ':' + said));
  // Fingers go on while the app answers.
  addEventListener('touchstart', () => Native.say('touched'));
  let taps = 0;
  // The device's fonts, which this page's security policy would not let it fetch.
  const [plain, mono, own] = [...document.querySelectorAll('span')].map((span) => span.getBoundingClientRect().width);
  const same = (width, family) => Math.abs(width - Native.wide(family, 'Wide iii')) < 1;
  Native.say('fonts:' + [same(plain, 'sans-serif'), same(mono, 'monospace'), same(own, 'sans-serif')]);
  Promise.all([...document.fonts].map((face) => face.load())).then(() => Native.say('faces:loaded'), () => Native.say('faces:refused'));
  reach('dev', Native.devPort()).then(() => reach('own', Native.ownPort()));
</script></body></html>`;

const FILES: Record<string, string> = {
  'app/build.gradle.kts': `plugins { id("com.android.application") version "8.11.0" }
android {
    namespace = "dev.fixture"
    compileSdk = 35
    defaultConfig { applicationId = "dev.fixture"; minSdk = 28; targetSdk = 35 }
}
dependencies { implementation("androidx.webkit:webkit:1.14.0") }
`,
  'app/src/main/AndroidManifest.xml': `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <uses-permission android:name="android.permission.INTERNET"/>
  <application android:label="Fixture" android:theme="@android:style/Theme.DeviceDefault.NoActionBar">
    <activity android:name=".Start" android:exported="true">
      <intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter>
    </activity>
  </application>
</manifest>`,
  'app/src/main/assets/page.html': PAGE,
  'app/src/main/assets/local.html': '<title>from android_asset</title>',
  'app/src/main/java/dev/fixture/Start.java': `package dev.fixture;
import android.app.Activity;
import android.graphics.*;
import android.net.Uri;
import android.os.Bundle;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import androidx.webkit.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
public class Start extends Activity {
    static final String PAGE = "https://appassets.androidplatform.net/assets/page.html";
    TextView words;
    ServerSocket own;
    int px(int dp) { return Math.round(dp * getResources().getDisplayMetrics().density); }
    // The newest on top: words below the edge of the screen change no picture, so nobody would hear of them.
    void say(String said) { runOnUiThread(() -> words.setText(said + "\\n" + words.getText())); }

    class Native {
        @JavascriptInterface public int twice(int of) { return of * 2; }
        @JavascriptInterface public String join(String[] all, boolean loud) { return loud ? String.join("+", all) : ""; }
        @JavascriptInterface public void say(String said) { Start.this.say(said); }
        @JavascriptInterface public double now() { return System.currentTimeMillis(); }
        @JavascriptInterface public int devPort() { return getIntent().getIntExtra("DevPort", 0); }
        @JavascriptInterface public int ownPort() { return own.getLocalPort(); }
        @JavascriptInterface public float wide(String family, String text) {
            Paint paint = new Paint(Paint.SUBPIXEL_TEXT_FLAG | Paint.LINEAR_TEXT_FLAG);
            paint.setTypeface(Typeface.create(family, Typeface.NORMAL));
            paint.setTextSize(100);
            return paint.measureText(text);
        }
        public void hidden() {}
    }

    static WebResourceResponse served(String type, String body) {
        return new WebResourceResponse(type, "utf-8", new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8)));
    }

    class Client extends WebViewClient {
        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(Start.this)).build();
        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (url.toString().equals("app-files://pictures/blue.svg")) {
                return served("image/svg+xml", "<svg xmlns='http://www.w3.org/2000/svg' width='40' height='40'><rect width='40' height='40' fill='#00f'/></svg>");
            }
            if (url.toString().equals("app-files://frames/inside.html")) {
                return served("text/html", "<script>parent.postMessage(Native.twice(2) + ' ' + typeof Native.hidden, '*')</script>");
            }
            return loader.shouldInterceptRequest(url);
        }
        @Override public void onPageFinished(WebView view, String url) {
            say("finished:" + url + " " + view.getTitle());
            view.evaluateJavascript("({a: [1, 'b'], none: null})", json -> say("eval:" + json + " tall:" + (view.getContentHeight() >= 1500)));
        }
    }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        FrameLayout all = new FrameLayout(this);
        all.setBackgroundColor(Color.GREEN);
        words = new TextView(this);
        all.addView(words, place(0, 420, 400, 400));
        try {
            own = new ServerSocket(0, 5, InetAddress.getLoopbackAddress());
            Thread serves = new Thread(() -> {
                while (true) {
                    try (Socket asked = own.accept()) {
                        BufferedReader in = new BufferedReader(new InputStreamReader(asked.getInputStream()));
                        while (!in.readLine().isEmpty()) {}
                        asked.getOutputStream().write("HTTP/1.1 200 OK\\r\\nAccess-Control-Allow-Origin: *\\r\\nContent-Length: 4\\r\\nConnection: close\\r\\n\\r\\nmine".getBytes());
                    } catch (IOException gone) { return; }
                }
            });
            serves.setDaemon(true);
            serves.start();
        } catch (IOException failed) { throw new RuntimeException(failed); }

        // Shorter than the page's view, which it clips.
        FrameLayout clip = new FrameLayout(this);
        WebView web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        web.getSettings().setJavaScriptEnabled(true);
        web.setWebViewClient(new Client());
        web.addJavascriptInterface(new Native(), "Native");
        web.setOnScrollChangeListener((view, x, y, oldX, oldY) -> { if (oldY == 0 && y > 0) say("scrolled"); });
        Set<String> everywhere = Collections.singleton("*");
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(web, "bridge", everywhere, (view, message, origin, isMain, reply) -> {
                say("msg:" + message.getData() + " " + origin + " " + isMain);
                reply.postMessage("pong");
            });
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(web, "window.early = 'yes'", everywhere);
        }
        say("version:" + WebViewCompat.getCurrentWebViewPackage(this).versionName);
        clip.addView(web, new FrameLayout.LayoutParams(px(300), px(400)));
        all.addView(clip, place(20, 100, 300, 200));
        View over = new View(this);
        over.setBackgroundColor(Color.MAGENTA);
        all.addView(over, place(55, 100, 30, 30));
        web.loadUrl(PAGE);
        all.addView(local("file:///android_asset/local.html"), place(0, 0, 1, 1));
        all.addView(local("file://" + getIntent().getStringExtra("Outside")), place(0, 0, 1, 1));

        WebView grows = new WebView(this);
        grows.getSettings().setJavaScriptEnabled(true);
        grows.setWebViewClient(new WebViewClient() {
            @Override public void onPageFinished(WebView view, String url) { grow(view, 40); }
            void grow(WebView view, int to) {
                // The first size starts a picture of the page, and the second comes while Chromium takes it.
                view.getLayoutParams().width = px(to);
                for (int width : new int[] {to - 10, to}) view.layout(view.getLeft(), view.getTop(), view.getLeft() + px(width), view.getBottom());
                view.postVisualStateCallback(to, new WebView.VisualStateCallback() {
                    @Override public void onComplete(long id) {
                        view.evaluateJavascript("innerWidth", seen -> {
                            if (to < 50 && seen.equals(String.valueOf(to))) grow(view, to + 1);
                            else say("grown:" + seen + ".");
                        });
                    }
                });
            }
        });
        grows.loadData("<p>o</p>", "text/html", null);
        all.addView(grows, place(320, 320, 20, 20));

        // A page is as large as its view to the pixel, and a page that names its width gets that one.
        WebView exact = asks("<!doctype html><style>html { height: 100% }</style>",
            "(({width, height}) => [width, height].map((side) => Math.round(side * devicePixelRatio)).join('x'))(document.documentElement.getBoundingClientRect())", "exact");
        all.addView(exact, 0, new FrameLayout.LayoutParams(500, 500));
        WebView wide = asks("<!doctype html><meta name=viewport content='width=980'>", "document.documentElement.clientWidth", "wide");
        wide.getSettings().setUseWideViewPort(true);
        all.addView(wide, 0, new FrameLayout.LayoutParams(500, 500));

        TextureView film = new TextureView(this);
        film.setSurfaceTextureListener(new TextureView.SurfaceTextureListener() {
            @Override public void onSurfaceTextureAvailable(SurfaceTexture texture, int width, int height) {
                try {
                    android.media.MediaCodec.createDecoderByType("video/avc");
                } catch (IOException missing) { say("codec:missing"); }
                say("texture:" + (width == px(40)) + (height == px(40)));
                Surface surface = new Surface(texture);
                Canvas canvas = surface.lockCanvas(null);
                canvas.drawColor(Color.CYAN);
                surface.unlockCanvasAndPost(canvas);
            }
            @Override public void onSurfaceTextureUpdated(SurfaceTexture texture) {
                say("drawn:" + (film.getBitmap(4, 4).getPixel(2, 2) == Color.CYAN));
            }
            @Override public void onSurfaceTextureSizeChanged(SurfaceTexture texture, int width, int height) {}
            @Override public boolean onSurfaceTextureDestroyed(SurfaceTexture texture) { return true; }
        });
        all.addView(film, place(20, 320, 40, 40));
        setContentView(all);
    }

    WebView asks(String page, String question, String name) {
        WebView web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageFinished(WebView view, String url) {
                view.postVisualStateCallback(0, new WebView.VisualStateCallback() {
                    @Override public void onComplete(long id) { view.evaluateJavascript(question, said -> say(name + ":" + said + ".")); }
                });
            }
        });
        web.loadDataWithBaseURL(null, page, "text/html", "utf-8", null);
        return web;
    }

    WebView local(String url) {
        WebView web = new WebView(this);
        web.getSettings().setAllowFileAccess(true);
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageFinished(WebView view, String at) { say("local:" + view.getTitle()); }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                say("refused:" + request.getUrl() + " " + request.isForMainFrame());
            }
        });
        web.loadUrl(url);
        return web;
    }

    FrameLayout.LayoutParams place(int left, int top, int width, int height) {
        FrameLayout.LayoutParams at = new FrameLayout.LayoutParams(px(width), px(height));
        at.leftMargin = px(left);
        at.topMargin = px(top);
        return at;
    }
}
`,
};

const chromium = findChromium();

test.skipIf(!canBuildAndroid || !chromium)('an app shows real pages in WebViews and draws on a TextureView', async () => {
  const outside = path.join(root, 'outside.html');
  fs.writeFileSync(outside, '<title>outside the app</title>');
  const project = await writeGradleProject(root, FILES);
  adapter = new AndroidGradleAdapter(project, {
    ...(process.platform === 'darwin' ? { clock: '2019-04-05T06:07:08Z' } : {}),
    cacheRoot: path.join(root, 'cache'),
    launchArguments: ['--ei', 'DevPort', String(devServer.port), '--es', 'Outside', outside],
  });
  const device = resolveDevicePreset('pixel-9');
  await adapter.start({ projectDir: project, device, hmr: false, openpeachPort: 0 });
  expect(adapter.getLastHmrError()?.error ?? null).toBeNull();

  const stream = await adapter.handleHttp(new Request('http://a/x'), `${ANDROID_STAGE_PREFIX}/events`);
  if (!stream?.body) throw new Error('no event stream');
  const events = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  const seen = { text: '' };
  await waitForWords(
    events, seen,
    // Synchronous answers, arrays and booleans through a JavaScript interface, before the page finished parsing.
    'js:42a+b', 'early:yes',
    // The page and Java read the device's clock.
    `date:${process.platform === 'darwin' ? 2019 : new Date().getFullYear()},true,string,0,true`,
    'msg:hello https://appassets.androidplatform.net true', 'reply:pong',
    'fonts:true,true,true', 'faces:loaded',
    // The sandboxed frame has the interface too, but only its annotated methods.
    'frame:4 undefined',
    'finished:https://appassets.androidplatform.net/assets/page.html Fixture page',
    String.raw`eval:{\"a\":[1,\"b\"],\"none\":null} tall:true`,
    // This computer's other servers and files are not the phone's; the app's own server is.
    'dev:unreachable', 'own:mine',
    'local:from android_asset', `refused:file://${outside} true`,
    'codec:missing', 'texture:truetrue', 'drawn:true'
  );
  // A page is as wide as its view, also when that changed during a picture.
  await waitForWords(events, seen, 'grown:', 'exact:', 'wide:');
  expect(seen.text.match(/grown:\d+/)?.[0]).toBe('grown:50');
  // 500 pixels are 190.476 dp here, and no whole number of dp.
  expect(seen.text.match(/exact:[^.]*/)?.[0]).toBe('exact:\\"500x500\\"');
  expect(seen.text.match(/wide:\d+/)?.[0]).toBe('wide:980');
  expect(devServerHits).toEqual([]);
  expect(seen.text).not.toContain('outside the app');
  const version = seen.text.match(/version:([\d.]+)/)?.[1];
  expect(version).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  // Chrome's user agent keeps only the major version.
  expect(seen.text).toContain(`agent:${version?.split('.')[0]}.`);

  const color = async (x: number, y: number): Promise<number[]> => {
    const image = await decodePngToRgba(Buffer.from(adapter?.getFrame()?.png ?? '', 'base64'));
    const at = 4 * (Math.round(y * device.scale) * image.width + Math.round(x * device.scale));
    return [...image.rgba.slice(at, at + 3)];
  };
  const green = [0, 255, 0];
  await waitForPicture(events, seen, async () => String(await color(100, 135)) === '0,0,255');
  expect(await color(25, 105)).toEqual([255, 0, 0]);
  expect(await color(100, 135)).toEqual([0, 0, 255]);
  expect(await color(220, 130)).toEqual(green);
  // The native view over the page, and the page's part its parent clips.
  expect(await color(65, 105)).toEqual([255, 0, 255]);
  expect(await color(60, 340)).toEqual(green);
  expect(await color(40, 335)).toEqual([0, 255, 255]);

  // The page's own parts have a place on the screen, like every view. Eight dp are whole pixels here.
  const button = () => adapter?.getFrame()?.nodes.find((node) => node.text === 'Tap me');
  await waitForPicture(events, seen, async () => button() !== undefined);
  const { x, y, width, height } = button() ?? {};
  expect([x, y, width, height].map((side) => Math.round(side ?? -1))).toEqual([20, 164, 104, 40]);

  // In a scrolled box they have moved by whole CSS pixels only, as in WebView: 28 pixels are 10.67 of them here.
  const top = (text: string) => adapter?.getFrame()?.nodes.find((node) => node.text === text)?.y ?? Number.NaN;
  expect(Math.round((top('Near') - top('Far')) * device.scale)).toBe(Math.round(10 * device.scale));

  // As on a phone, a button's own name is a description, a toggle's and a container's are neither that nor text.
  const names = adapter.getFrame()?.nodes.flatMap((node) => [node.text, node.label]) ?? [];
  expect(names).toContain('Close');
  expect(names).not.toContain('Filter');
  expect(names).not.toContain('Ways');
  // A link's text has a place of its own beside the link's.
  expect(names.filter((name) => name === 'Up')).toHaveLength(2);

  // None is lost while the page is in a call that hearing of the finger led to.
  for (let taps = 1; taps <= 30; taps++) {
    await adapter.handleInput({ type: 'tap', x: 20 + 50, y: 100 + 80 });
    await waitForWords(events, seen, 'touched', `tapped:${2 * taps}.`);
  }
  const touch = async (action: 'down' | 'move' | 'up', x: number, y: number) => {
    const body = JSON.stringify({ cmd: 'touch', action, x, y });
    await adapter?.handleHttp(new Request('http://a/x', { method: 'POST', body }), `${ANDROID_STAGE_PREFIX}/input`);
  };
  // A finger may slip by less than Android's 8 dp and still tap.
  await touch('down', 70, 180);
  await touch('move', 70, 187);
  await touch('up', 70, 187);
  await waitForWords(events, seen, 'tapped:62.');
  await touch('down', 200, 280);
  for (const y of [260, 240, 200, 160]) await touch('move', 200, y);
  await touch('up', 200, 160);
  await waitForWords(events, seen, 'scrolled');
  await events.cancel();

  const pid = adapter.getHostPid();
  await adapter.stop();
  const left = await Bun.$`pgrep -g ${pid}`.nothrow().text();
  expect(left).toBe('');
}, 2 * BUILD_MS);
