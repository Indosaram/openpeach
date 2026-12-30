import { afterAll, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveDevicePreset } from '../../core/src/device-presets.ts';
import { ANDROID_STAGE_PREFIX, AndroidGradleAdapter } from '../src/gradle-adapter.ts';
import { BUILD_MS, canBuildNative, waitForWords, writeGradleProject } from './gradle-fixture.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-gradle-e2e-'));
let adapter: AndroidGradleAdapter | null = null;
afterAll(async () => {
  await adapter?.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

const FILES: Record<string, string> = {
  'app/build.gradle.kts': `plugins { id("com.android.application") version "8.11.0" }
val out = layout.buildDirectory.dir("generated/words")
val words by tasks.registering {
    outputs.dir(out)
    doLast {
        val file = out.get().file("values/words.xml").asFile
        file.parentFile.mkdirs()
        file.writeText("<resources><string name=\\"generated\\">from a task</string></resources>")
    }
}
android {
    namespace = "dev.fixture"
    compileSdk = 35
    defaultConfig { applicationId = "dev.fixture"; minSdk = 28; targetSdk = 35 }
    externalNativeBuild { cmake { path = file("src/main/cpp/CMakeLists.txt") } }
    sourceSets["main"].res.srcDir(out)
}
tasks.named("preBuild") { dependsOn(words) }
`,
  'app/src/main/AndroidManifest.xml': `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <application android:label="Fixture">
    <activity android:name=".Start" android:exported="true">
      <intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter>
    </activity>
  </application>
</manifest>`,
  'app/src/main/cpp/CMakeLists.txt': 'cmake_minimum_required(VERSION 3.22)\nproject(f C)\nadd_library(f SHARED f.c)\ntarget_link_libraries(f log)\n',
  'app/src/main/cpp/f.c': `#include <jni.h>
JNIEXPORT jstring JNICALL Java_dev_fixture_Start_nativeJson(JNIEnv *env, jobject self) {
    return (*env)->NewStringUTF(env, "{\\"count\\": 41, \\"none\\": null}");
}
`,
  'app/src/main/java/dev/fixture/Start.java': `package dev.fixture;
import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.*;
import org.json.JSONObject;
public class Start extends Activity {
    static { System.loadLibrary("f"); }
    native String nativeJson();
    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        LinearLayout all = new LinearLayout(this);
        all.setOrientation(LinearLayout.VERTICAL);
        all.setFitsSystemWindows(true);
        TextView said = new TextView(this);
        TextView late = new TextView(this);
        Button more = new Button(this);
        EditText field = new EditText(this);
        try {
            JSONObject json = new JSONObject(nativeJson());
            // Android's org.json: optString gives "null" for a JSON null, unlike org.json's own library.
            said.setText(json.getInt("count") + "/" + json.optString("none", "fallback") + "/" + getString(R.string.generated)
                + "/" + getIntent().getStringExtra("Screen") + "/" + getIntent().getFloatExtra("Scale", 0) + "/" + getIntent().getLongExtra("Id", 0));
            more.setText("Add");
            more.setOnClickListener(v -> said.setText("now " + (json.optInt("count") + 1)));
        } catch (Exception failed) { throw new RuntimeException(failed); }
        TextView level = new TextView(this);
        level.setText("Android " + android.os.Build.VERSION.SDK_INT);
        for (android.view.View view : new android.view.View[] {said, more, field, late, level}) all.addView(view);
        setContentView(all);
        new Handler(Looper.getMainLooper()).postDelayed(() -> late.setText("later"), 300);
    }
}
`,
};

test.skipIf(!canBuildNative)('an unmodified Gradle app with JNI runs, takes extras and input, and streams its frames', async () => {
  const project = await writeGradleProject(root, FILES);
  const before = fs.readdirSync(project, { recursive: true }).sort();

  adapter = new AndroidGradleAdapter(project, {
    cacheRoot: path.join(root, 'cache'),
    launchArguments: ['--es', 'Screen', 'home', '--ef', 'Scale', '2.0', '--el', 'Id', '9007199254740993'],
  });
  const device = resolveDevicePreset('pixel-9');
  await adapter.start({ projectDir: project, device, hmr: false, openpeachPort: 0 });
  expect(adapter.getLastHmrError()?.error ?? null).toBeNull();

  const frame = adapter.getFrame();
  if (!frame) throw new Error('no frame');
  const said = frame.nodes.find((node) => node.text?.startsWith('41/'));
  expect(said?.text).toBe('41/null/from a task/home/2.0/9007199254740993');
  // The real density and insets: content starts under the status bar of this phone.
  const png = Buffer.from(frame.png, 'base64');
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([device.physicalWidth, device.physicalHeight]);
  expect(said?.y).toBeGreaterThanOrEqual(Math.floor(device.safeArea.top));

  const stream = await adapter.handleHttp(new Request('http://a/x'), `${ANDROID_STAGE_PREFIX}/events`);
  if (!stream?.body) throw new Error('no event stream');
  const events = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  const seen = { text: '' };
  // Drawn by the app on its own, without input.
  await waitForWords(events, seen, '"later"');

  const more = frame.nodes.find((node) => node.role === 'button');
  if (!more) throw new Error('no button');
  await adapter.handleInput({ type: 'tap', x: more.x + more.width / 2, y: more.y + more.height / 2 });
  await waitForWords(events, seen, '"now 42"');

  const field = frame.nodes.find((node) => node.role === 'textbox');
  if (!field) throw new Error('no field');
  await adapter.handleInput({ type: 'tap', x: field.x + field.width / 2, y: field.y + field.height / 2 });
  await adapter.handleInput({ type: 'text', value: 'first' });
  await adapter.handleInput({ type: 'text', value: 'typed' });
  await waitForWords(events, seen, '"typed"');

  const shownSize = () => {
    const shown = Buffer.from(adapter?.getFrame()?.png ?? '', 'base64');
    return [shown.readUInt32BE(16), shown.readUInt32BE(20)];
  };
  // A phone with an older Android gets that Android's framework, so the app starts again on it.
  const first = adapter.getHostPid();
  expect(seen.text).toContain('"Android 35"');
  const older = resolveDevicePreset('galaxy-note20');
  await adapter.onDeviceChange(older);
  expect(adapter.getLastHmrError()?.error ?? null).toBeNull();
  await waitForWords(events, seen, '"Android 33"');
  expect(shownSize()).toEqual([older.physicalWidth, older.physicalHeight]);
  const pid = adapter.getHostPid();
  expect(pid).not.toBe(first);

  // Another screen under the same Android version is a configuration change, not a restart.
  await adapter.onDeviceChange({ ...device, osVersion: older.osVersion });
  expect(shownSize()).toEqual([device.physicalWidth, device.physicalHeight]);
  expect(adapter.getHostPid()).toBe(pid);
  await events.cancel();

  expect(fs.readdirSync(project, { recursive: true }).sort()).toEqual(before);
  await adapter.stop();
  expect(() => process.kill(pid ?? 0, 0)).toThrow();
}, 2 * BUILD_MS);
