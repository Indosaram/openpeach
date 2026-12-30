import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveDevicePreset } from '../../core/src/device-presets.ts';
import type { ServerStreamMessage } from '../../streaming/src/protocol.ts';
import type { AndroidNode } from '../src/framework-host.ts';
import { ANDROID_STAGE_PREFIX, AndroidGradleAdapter } from '../src/gradle-adapter.ts';
import { BUILD_MS, canBuildAndroid, waitForWords, writeGradleProject } from './gradle-fixture.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-gradle-lifecycle-'));
const GREETING = 'app/src/main/java/dev/fixture/Greeting.java';
const strings = (note: string) => `<resources><string name="second">Second screen</string><string name="note">${note}</string></resources>`;
const greeting = (words: string) => `package dev.fixture;\nclass Greeting { static final String WORDS = ${words}; }\n`;

const FILES: Record<string, string> = {
  'app/build.gradle.kts': `plugins { id("com.android.application") version "8.11.0" }
android {
    namespace = "dev.fixture"
    compileSdk = 35
    defaultConfig { applicationId = "dev.fixture"; minSdk = 28; targetSdk = 35 }
}
val slow by tasks.registering(Exec::class) {
    workingDir(rootDir)
    commandLine("sh", "-c", "if [ -f hold ]; then echo $$ > pid.part; mv pid.part pid; exec sleep 600; fi")
}
tasks.named("preBuild") { dependsOn(slow) }
`,
  'app/src/main/AndroidManifest.xml': `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <application android:label="Fixture" android:theme="@android:style/Theme.DeviceDefault.DayNight">
    <activity android:name=".Start" android:exported="true">
      <intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter>
    </activity>
    <activity android:name=".Second"/>
  </application>
</manifest>`,
  'app/src/main/res/values/words.xml': strings('First note'),
  [GREETING]: greeting('"first words"'),
  'app/src/main/java/dev/fixture/Second.java': `package dev.fixture;
import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.widget.*;
public class Second extends Activity {
    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        Button done = new Button(this);
        done.setText(R.string.second);
        done.setAllCaps(false);
        done.setOnClickListener(view -> { setResult(RESULT_OK, new Intent().putExtra("said", "seven")); finish(); });
        LinearLayout all = new LinearLayout(this);
        all.setFitsSystemWindows(true);
        all.addView(done);
        setContentView(all);
    }
}
`,
  'app/src/main/java/dev/fixture/Start.java': `package dev.fixture;
import android.app.Activity;
import android.content.Intent;
import android.content.res.Configuration;
import android.os.Bundle;
import android.widget.*;
public class Start extends Activity {
    TextView said;
    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        LinearLayout all = new LinearLayout(this);
        all.setOrientation(LinearLayout.VERTICAL);
        all.setFitsSystemWindows(true);
        said = new TextView(this);
        said.setText(Greeting.WORDS);
        all.addView(said);
        TextView note = new TextView(this);
        note.setText(R.string.note);
        all.addView(note);
        TextView look = new TextView(this);
        Configuration now = getResources().getConfiguration();
        look.setText("night " + ((now.uiMode & Configuration.UI_MODE_NIGHT_YES) != 0) + " scale " + now.fontScale);
        all.addView(look);
        TextView time = new TextView(this);
        time.setText("time " + System.currentTimeMillis());
        all.addView(time);
        TextView slop = new TextView(this);
        slop.setText("slop " + android.view.ViewConfiguration.get(this).getScaledTouchSlop());
        all.addView(slop);
        android.net.ConnectivityManager networks = getSystemService(android.net.ConnectivityManager.class);
        android.net.NetworkCapabilities network = networks.getNetworkCapabilities(networks.getActiveNetwork());
        TextView has = new TextView(this);
        has.setText("has " + getPackageManager().hasSystemFeature("android.hardware.camera.any") + " " + getPackageManager().hasSystemFeature("android.hardware.touchscreen")
            + " " + network.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI) + " " + network.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED));
        all.addView(has);
        // Something that never stops moving, like a loading spinner.
        android.animation.ValueAnimator pulse = android.animation.ValueAnimator.ofFloat(0, 1);
        pulse.setRepeatCount(android.animation.ValueAnimator.INFINITE);
        pulse.start();
        all.addView(new EditText(this));
        button(all, "Open", () -> startActivityForResult(new Intent(this, Second.class), 7));
        button(all, "Ask", () -> new android.app.AlertDialog.Builder(this).setMessage("Sure?").show());
        button(all, "Crash", () -> { throw new IllegalStateException("boom on the main thread"); });
        button(all, "Crash elsewhere", () -> new Thread(() -> { throw new IllegalStateException("boom on another thread"); }).start());
        ScrollView scroll = new ScrollView(this);
        LinearLayout rows = new LinearLayout(this);
        rows.setOrientation(LinearLayout.VERTICAL);
        for (int at = 0; at < 60; at++) {
            TextView row = new TextView(this);
            row.setText("Row " + at);
            rows.addView(row);
        }
        scroll.addView(rows);
        scroll.setOnScrollChangeListener((view, x, y, oldX, oldY) -> said.setText("scrolled " + (y > 0)));
        all.addView(scroll);
        setContentView(all);
    }
    void button(LinearLayout all, String words, Runnable does) {
        Button button = new Button(this);
        button.setText(words);
        button.setAllCaps(false);
        button.setOnClickListener(view -> does.run());
        all.addView(button);
    }
    @Override protected void onActivityResult(int request, int result, Intent data) {
        said.setText("result " + request + " " + (result == RESULT_OK) + " " + data.getStringExtra("said"));
    }
}
`,
};

/** What the app says the time was as its first screen opened. */
const time = (adapter: AndroidGradleAdapter) =>
  Number(adapter.getFrame()?.nodes.map(({ text }) => text?.match(/^time (\d+)$/)?.[1]).find(Boolean));

const device = resolveDevicePreset('pixel-9');
const cacheRoot = path.join(root, 'cache');

describe.skipIf(!canBuildAndroid)('an app from its own Gradle build', () => {
  let project = '';
  let adapter: AndroidGradleAdapter;
  let events: ReadableStreamDefaultReader<string>;
  const messages: ServerStreamMessage[] = [];

  const watch = async () => {
    await events?.cancel();
    const stream = await adapter.handleHttp(new Request('http://a/x'), `${ANDROID_STAGE_PREFIX}/events`);
    if (!stream?.body) throw new Error('no event stream');
    events = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  };
  /** Waits for words in what the app shows from now on. */
  const sees = (...words: string[]) => waitForWords(events, { text: '' }, ...words);
  const post = (route: string, body?: unknown) =>
    adapter.handleHttp(new Request('http://a/x', { method: 'POST', body: JSON.stringify(body ?? {}) }), `${ANDROID_STAGE_PREFIX}/${route}`);
  const node = (check: (node: AndroidNode) => boolean) => {
    const found = adapter.getFrame()?.nodes.find(check);
    if (!found) throw new Error('no such view');
    return { x: found.x + found.width / 2, y: found.y + found.height / 2 };
  };
  const tap = (words: string) => adapter.handleInput({ type: 'tap', ...node(({ text }) => text === words) });
  const write = (file: string, content: string) => fs.writeFileSync(path.join(project, file), content);

  // Each test reads what the app shows from its own start.
  beforeEach(watch);
  beforeAll(async () => {
    project = await writeGradleProject(root, FILES);
    adapter = new AndroidGradleAdapter(project, { cacheRoot });
    adapter.onMessage((message) => messages.push(message));
    // Two starts of one project at the same moment, as from two terminals, share its build folder.
    // One of them has its own clock, which only macOS can give it.
    const clock = process.platform === 'darwin' ? '2019-04-05T06:07:08Z' : undefined;
    const other = new AndroidGradleAdapter(project, { cacheRoot, clock });
    await Promise.all([
      adapter.start({ projectDir: project, device, hmr: true, openpeachPort: 0 }),
      other.start({ projectDir: project, device, hmr: false, openpeachPort: 0 }),
    ]);
    expect([adapter.getLastHmrError()?.error, other.getLastHmrError()?.error]).toEqual([undefined, undefined]);
    expect(other.getFrame()?.nodes.some(({ text }) => text === 'first words')).toBe(true);
    expect(Math.abs(time(other) - (clock ? Date.parse(clock) : Date.now()))).toBeLessThan(BUILD_MS);
    await other.stop();
  }, 2 * BUILD_MS);

  afterAll(async () => {
    await adapter?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('takes the words of an input method, pasted text and the wheel', async () => {
    await adapter.handleInput({ type: 'tap', ...node(({ role }) => role === 'textbox') });
    for (const text of ['\u314e', '\ud558', '\ud55c']) await post('input', { cmd: 'compose', text });
    await sees('"\ud55c"');
    await post('input', { cmd: 'type', text: '\ud55c' });
    await post('input', { cmd: 'compose', text: '\uad6d' });
    await post('input', { cmd: 'type', text: '\uad6d' });
    await post('input', { cmd: 'type', text: ' and pasted' });
    await sees('"\ud55c\uad6d and pasted"');
    await post('input', { cmd: 'scroll', ...node(({ text }) => text === 'Row 1'), deltaY: 120 });
    await sees('"scrolled true"');
  }, BUILD_MS);

  test('tells the app the time', () => {
    expect(Math.abs(time(adapter) - Date.now())).toBeLessThan(BUILD_MS);
  });

  test('scrolls once a finger moved as far as on a phone', () => {
    // config_viewConfigurationTouchSlop in Android's own resources is 8dp.
    expect(adapter.getFrame()?.nodes.map(({ text }) => text)).toContain(`slop ${8 * device.scale}`);
  });

  test('has what phones have, and Wi-Fi', () => {
    expect(adapter.getFrame()?.nodes.map(({ text }) => text)).toContain('has true true true true');
  });

  test('opens and closes its own screens and hands over a result', async () => {
    await tap('Open');
    await sees('"Second screen"');
    expect(adapter.getFrame()?.nodes.some(({ text }) => text === 'Open')).toBe(false);
    await tap('Second screen');
    await sees('"result 7 true seven"');
  }, BUILD_MS);

  test('reads only what a dialog lets anyone reach', async () => {
    const has = (words: string) => adapter.getFrame()?.nodes.some(({ text }) => text === words);
    await tap('Ask');
    await sees('"Sure?"');
    expect(has('Open')).toBe(false);
    await adapter.handleInput({ type: 'key', key: 'Escape' });
    await sees('"Open"');
    expect(has('Sure?')).toBe(false);
  }, BUILD_MS);

  test('tells the accessibility panel what is on the screen', async () => {
    const reads = () => JSON.stringify(adapter.getInitialKeyframePacket()?.accessibilityTree);
    expect(reads()).toContain('"Open"');
    messages.length = 0;
    await tap('Ask');
    await sees('"Sure?"');
    expect(reads()).toContain('"Sure?"');
    expect(reads()).not.toContain('"Open"');
    expect(messages.map((message) => message.type === 'scene_diff' && JSON.stringify(message.accessibilityTree)).at(-1)).toBe(reads());
    await adapter.handleInput({ type: 'key', key: 'Escape' });
    await sees('"Open"');
  }, BUILD_MS);

  test('stays on its device when asked for one without Android', async () => {
    const pid = adapter.getHostPid();
    await expect(adapter.onDeviceChange(resolveDevicePreset('iphone-17-pro'))).rejects.toThrow('iPhone 17 Pro has no Android');
    expect([adapter.getHostPid(), adapter.getRunConfig()['device'], adapter.getLastHmrError()]).toEqual([pid, device.id, null]);
  });

  test('follows the dark theme and the text size', async () => {
    expect(adapter.getFrame()?.nodes.some(({ text }) => text === 'night false scale 1.0')).toBe(true);
    await adapter.onThemeChange({ colorScheme: 'dark', dynamicTypeScale: 1.3 });
    await sees('"night true scale 1.3"');
    await adapter.onThemeChange({ colorScheme: 'light', dynamicTypeScale: 1 });
    await sees('"night false scale 1.0"');
  }, BUILD_MS);

  test('shows Java and resource edits, and takes a compile error off the screen once it is fixed', async () => {
    write(GREETING, greeting('"second words"'));
    await sees('"second words"');
    write('app/src/main/res/values/words.xml', strings('Edited note'));
    await sees('"Edited note"');

    write(GREETING, greeting('missing'));
    await sees('event: failure', 'Greeting.java:2');
    expect(messages.at(-1)).toMatchObject({ type: 'hmr_error', phase: 'compile' });
    write(GREETING, greeting('"third words"'));
    await sees('"third words"');
    await adapter.rebuild('');
    expect(messages.findLast(({ type }) => type.startsWith('hmr_'))).toMatchObject({ type: 'hmr_update' });
    expect(adapter.getLastHmrError()).toBeNull();
  }, BUILD_MS);

  test.each([['Crash', 'boom on the main thread'], ['Crash elsewhere', 'boom on another thread']])('ends at an uncaught exception: %s', async (button, words) => {
    const pid = adapter.getHostPid() ?? 0;
    await tap(button);
    await sees('event: failure', words, '"canOpen":true');
    expect(messages.at(-1)).toMatchObject({ type: 'hmr_error', phase: 'render' });
    expect(adapter.getHostPid()).toBeNull();
    await post('open');
    await sees('"third words"');
    expect(await Bun.$`pgrep -g ${pid}`.nothrow().text()).toBe('');
  }, BUILD_MS);

  test('closes with Back on its first screen and opens again', async () => {
    await adapter.handleInput({ type: 'key', key: 'Escape' });
    await sees('The app closed itself', '"canOpen":true');
    expect(adapter.getHostPid()).toBeNull();
    // Whoever looks now is told too.
    await watch();
    await sees('The app closed itself');
    await post('open');
    await sees('"third words"');
    expect(adapter.getLastHmrError()).toBeNull();
  }, BUILD_MS);

  test('ends a running build when it is stopped', async () => {
    const started = Promise.withResolvers<void>();
    const watcher = fs.watch(project, () => { if (fs.existsSync(path.join(project, 'pid'))) started.resolve(); });
    fs.writeFileSync(path.join(project, 'hold'), '');
    const rebuilt = adapter.rebuild('');
    await started.promise;
    watcher.close();
    const pid = Number(fs.readFileSync(path.join(project, 'pid'), 'utf8'));
    await adapter.stop();
    await rebuilt;
    expect(() => process.kill(pid, 0)).toThrow();
    expect(await Bun.$`pgrep -f ${cacheRoot}`.nothrow().text()).toBe('');
  }, BUILD_MS);
});
