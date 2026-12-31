import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseAndroidManifest,
  parseAndroidResources,
  parseGradleAndCatalog,
  resolveLaunchActivity,
} from '../src/manifest-gradle.ts';
import {
  AndroidActivityLifecycle,
  computeAndroidWindowInsets,
  PredictiveBackDispatcher,
} from '../src/lifecycle.ts';
import {
  compileAndroidModule,
  probeKotlinWasmCapability,
} from '../src/wasm-compiler.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

describe('Android Manifest, Gradle + TOML Catalog + Compose BOM, and Resources', () => {
  test('parseAndroidManifest & resolveLaunchActivity handle launcher, aliases, --activity names, and Android-accurate errors', () => {
    const manifestXml = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="com.example.peach">
    <uses-sdk android:minSdkVersion="26" android:targetSdkVersion="35" />
    <application
        android:name=".PeachApp"
        android:theme="@style/Theme.Peach"
        android:enableOnBackInvokedCallback="true">
        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:configChanges="uiMode|orientation|screenSize"
            android:windowSoftInputMode="adjustResize">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
        <activity
            android:name=".SettingsActivity"
            android:exported="true"
            android:theme="@style/Theme.Peach.Settings" />
        <activity
            android:name=".PrivateActivity"
            android:exported="false" />
        <activity
            android:name=".DisabledActivity"
            android:exported="true"
            android:enabled="false" />
        <activity-alias
            android:name=".SettingsAlias"
            android:targetActivity=".SettingsActivity"
            android:exported="true" />
    </application>
</manifest>
`;

    const parsed = parseAndroidManifest(manifestXml, 'app/src/main/AndroidManifest.xml');
    expect(parsed.ok).toBe(true);
    expect(parsed.packageName).toBe('com.example.peach');
    expect(parsed.application?.name).toBe('.PeachApp');
    expect(parsed.application?.theme).toBe('@style/Theme.Peach');
    expect(parsed.activities.length).toBe(4);
    expect(parsed.activityAliases.length).toBe(1);

    // Default launcher resolution
    const defaultLaunch = resolveLaunchActivity(parsed);
    expect(defaultLaunch.ok).toBe(true);
    if (defaultLaunch.ok) {
      expect(defaultLaunch.activity.fqcn).toBe('com.example.peach.MainActivity');
      expect(defaultLaunch.activity.configChanges).toEqual(['uiMode', 'orientation', 'screenSize']);
      expect(defaultLaunch.activity.windowSoftInputMode).toEqual(['adjustResize']);
      expect(defaultLaunch.activity.enableOnBackInvokedCallback).toBe(true);
    }

    // Explicit --activity via short dot name and FQCN
    const shortRes = resolveLaunchActivity(parsed, '.SettingsActivity');
    expect(shortRes.ok).toBe(true);
    if (shortRes.ok) {
      expect(shortRes.activity.fqcn).toBe('com.example.peach.SettingsActivity');
      expect(shortRes.activity.effectiveTheme).toBe('@style/Theme.Peach.Settings');
    }

    const fqcnRes = resolveLaunchActivity(parsed, 'com.example.peach.SettingsActivity');
    expect(fqcnRes.ok).toBe(true);

    // Alias resolves to target activity
    const aliasRes = resolveLaunchActivity(parsed, '.SettingsAlias');
    expect(aliasRes.ok).toBe(true);
    if (aliasRes.ok) {
      expect(aliasRes.activity.fqcn).toBe('com.example.peach.SettingsActivity');
      expect(aliasRes.alias?.fqcn).toBe('com.example.peach.SettingsAlias');
    }

    // Not exported -> ACTIVITY_NOT_EXPORTED
    const notExported = resolveLaunchActivity(parsed, '.PrivateActivity');
    expect(notExported.ok).toBe(false);
    if (!notExported.ok) {
      expect(notExported.code).toBe('ACTIVITY_NOT_EXPORTED');
    }

    // Disabled -> ACTIVITY_DISABLED
    const disabled = resolveLaunchActivity(parsed, '.DisabledActivity');
    expect(disabled.ok).toBe(false);
    if (!disabled.ok) {
      expect(disabled.code).toBe('ACTIVITY_DISABLED');
    }

    // Missing -> ACTIVITY_NOT_FOUND
    const missing = resolveLaunchActivity(parsed, '.DoesNotExist');
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.code).toBe('ACTIVITY_NOT_FOUND');
    }
  });

  test('parseAndroidManifest rejects <provider>, android:process, android:appComponentFactory, and ${...} placeholders with file & line', () => {
    const badXml = `<manifest package="com.example.bad">
  <application
      android:appComponentFactory="com.example.CustomFactory"
      android:label="\${appLabel}">
    <activity android:name=".Main" android:process=":remote" android:exported="true" />
    <provider android:name=".MyProvider" android:authorities="com.example.provider" />
  </application>
</manifest>
`;
    const parsed = parseAndroidManifest(badXml, 'app/src/main/AndroidManifest.xml');
    expect(parsed.ok).toBe(false);

    const byCode = new Map(parsed.errors.map((e) => [e.code, e]));
    expect(byCode.get('UNSUPPORTED_APP_COMPONENT_FACTORY')?.line).toBe(3);
    expect(byCode.get('UNSUPPORTED_MANIFEST_PLACEHOLDER')?.line).toBe(4);
    expect(byCode.get('UNSUPPORTED_ANDROID_PROCESS')?.line).toBe(5);
    expect(byCode.get('UNSUPPORTED_PROVIDER')?.line).toBe(6);
    expect(parsed.errors.every((e) => e.filePath === 'app/src/main/AndroidManifest.xml')).toBe(true);
  });

  test('parseGradleAndCatalog resolves libs.versions.toml + Compose BOM and rejects unsupported plugins/deps/dynamic expressions with file & line', () => {
    const dir = makeTempDir('openpeach-gradle-ok-');
    const badDir = makeTempDir('openpeach-gradle-bad-');
    try {
      // Valid Compose project using version catalog & Compose BOM
      writeFile(
        path.join(dir, 'gradle', 'libs.versions.toml'),
        `[versions]
agp = "8.7.2"
kotlin = "2.1.0"
composeBom = "2024.10.01"

[libraries]
androidx-compose-bom = { group = "androidx.compose", name = "compose-bom", version.ref = "composeBom" }
androidx-compose-ui = { group = "androidx.compose.ui", name = "ui" }
androidx-compose-material3 = { module = "androidx.compose.material3:material3" }
androidx-activity-compose = "androidx.activity:activity-compose:1.9.3"

[plugins]
android-application = { id = "com.android.application", version.ref = "agp" }
kotlin-android = { id = "org.jetbrains.kotlin.android", version.ref = "kotlin" }
kotlin-compose = { id = "org.jetbrains.kotlin.plugin.compose", version.ref = "kotlin" }
`,
      );

      writeFile(
        path.join(dir, 'app', 'build.gradle.kts'),
        `plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "com.example.composeapp"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.example.composeapp"
        minSdk = 26
        targetSdk = 35
    }
}

dependencies {
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.activity.compose)
    implementation("androidx.core:core-ktx:1.15.0")
}
`,
      );

      const okGradle = parseGradleAndCatalog(dir);
      expect(okGradle.ok).toBe(true);
      expect(okGradle.namespace).toBe('com.example.composeapp');
      expect(okGradle.applicationId).toBe('com.example.composeapp');
      expect(okGradle.targetSdk).toBe(35);
      expect(okGradle.composeBomCoordinate).toBe('androidx.compose:compose-bom:2024.10.01');
      expect(okGradle.plugins.map((p) => p.id)).toEqual([
        'com.android.application',
        'org.jetbrains.kotlin.android',
        'org.jetbrains.kotlin.plugin.compose',
      ]);
      expect(okGradle.dependencies.length).toBe(5);

      // Invalid Gradle project with unsupported plugin, unsupported dependency, and dynamic expression
      const badGradlePath = path.join(badDir, 'app', 'build.gradle.kts');
      writeFile(
        badGradlePath,
        `plugins {
    id("com.android.application")
    id("com.google.dagger.hilt.android") version "2.52"
}

dependencies {
    implementation("com.squareup.retrofit2:retrofit:2.11.0")
    implementation(project(":shared-native"))
    implementation("androidx.core:core-ktx:$coreVersion")
}
`,
      );

      const badGradle = parseGradleAndCatalog(badDir, { strictComposeClosure: true });
      expect(badGradle.ok).toBe(false);
      expect(badGradle.unsupportedPlugins.length).toBe(1);
      expect(badGradle.unsupportedPlugins[0]!.id).toBe('com.google.dagger.hilt.android');
      expect(badGradle.unsupportedPlugins[0]!.line).toBe(3);

      expect(badGradle.unsupportedDependencies.length).toBe(1);
      expect(badGradle.unsupportedDependencies[0]!.id).toBe('com.squareup.retrofit2:retrofit:2.11.0');
      expect(badGradle.unsupportedDependencies[0]!.line).toBe(7);

      expect(badGradle.nonLiteralExpressions.length).toBe(2);
      expect(badGradle.nonLiteralExpressions[0]!.line).toBe(8);
      expect(badGradle.nonLiteralExpressions[1]!.line).toBe(9);
      expect(badGradle.diagnostics.every((d) => d.filePath === badGradlePath)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(badDir, { recursive: true, force: true });
    }
  });

  test('parseAndroidResources resolves light & night colors.xml and themes.xml', () => {
    const dir = makeTempDir('openpeach-res-');
    try {
      writeFile(
        path.join(dir, 'app', 'src', 'main', 'res', 'values', 'colors.xml'),
        `<resources>
  <color name="surface">#FFFFFF</color>
  <color name="accent">#FF6B4A</color>
  <color name="primary">@color/accent</color>
</resources>`,
      );
      writeFile(
        path.join(dir, 'app', 'src', 'main', 'res', 'values-night', 'colors.xml'),
        `<resources>
  <color name="surface">#121212</color>
  <color name="accent">#FF9478</color>
</resources>`,
      );
      writeFile(
        path.join(dir, 'app', 'src', 'main', 'res', 'values', 'themes.xml'),
        `<resources>
  <style name="Theme.Base" parent="Theme.Material3.DayNight">
    <item name="android:colorBackground">@color/surface</item>
  </style>
  <style name="Theme.Peach" parent="Theme.Base">
    <item name="colorPrimary">@color/primary</item>
  </style>
</resources>`,
      );

      const res = parseAndroidResources(dir);
      expect(res.resolveColor('surface', false)).toBe('#FFFFFF');
      expect(res.resolveColor('surface', true)).toBe('#121212');
      expect(res.resolveColor('@color/primary', false)).toBe('#FF6B4A');
      expect(res.resolveColor('@color/primary', true)).toBe('#FF9478');

      expect(res.resolveThemeAttributes('@style/Theme.Peach', false)).toEqual({
        'android:colorBackground': '#FFFFFF',
        colorPrimary: '#FF6B4A',
      });
      expect(res.resolveThemeAttributes('Theme.Peach', true)).toEqual({
        'android:colorBackground': '#121212',
        colorPrimary: '#FF9478',
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Android Activity Lifecycle, ViewModel/rememberSaveable, Predictive Back, Edge-to-Edge & Wasm Compiler', () => {
  test('cold start, background/foreground, dark-mode recreation preserves ViewModelStore & rememberSaveable, and finish() clears ViewModelStore', () => {
    let customSavedDraft = 'initial-draft';
    let restoredCustomDraft: string | null = null;

    const lifecycle = new AndroidActivityLifecycle({
      activityName: 'com.example.peach.MainActivity',
      configChanges: [],
      onSaveInstanceState: (bundle) => {
        bundle.draft = customSavedDraft;
      },
      onRestoreInstanceState: (bundle) => {
        restoredCustomDraft = (bundle.draft as string) ?? null;
      },
    });

    // 1. Cold start
    lifecycle.coldStart();
    expect(lifecycle.getInstanceId()).toBe(1);
    expect(lifecycle.getState()).toBe('RESUMED');
    expect(lifecycle.getEvents().map((e) => `${e.target}.${e.callback}`)).toEqual([
      'Application.onCreate',
      'Activity.onCreate',
      'Activity.onStart',
      'Activity.onResume',
    ]);

    // Populate ViewModel & rememberSaveable state
    let clearedCount = 0;
    const vm = lifecycle.viewModelStore.getOrCreate('counterVM', () => ({
      count: 42,
      onCleared: () => {
        clearedCount += 1;
      },
    }));
    let scrollPos = 320;
    lifecycle.rememberSaveable.registerProvider('feedScrollY', () => scrollPos);
    customSavedDraft = 'updated-draft';

    // 2. Background & return to foreground
    lifecycle.clearEvents();
    lifecycle.moveToBackground();
    expect(lifecycle.getState()).toBe('STOPPED');
    expect(lifecycle.getEvents().map((e) => e.callback)).toEqual([
      'onPause',
      'onStop',
      'onSaveInstanceState',
    ]);

    lifecycle.clearEvents();
    lifecycle.returnToForeground();
    expect(lifecycle.getState()).toBe('RESUMED');
    expect(lifecycle.getEvents().map((e) => e.callback)).toEqual([
      'onRestart',
      'onStart',
      'onResume',
    ]);

    // 3. Dark-mode config change WITHOUT configChanges="uiMode" -> recreates Activity
    lifecycle.clearEvents();
    const change = lifecycle.applyConfigurationChange({ uiMode: 'dark' });
    expect(change.recreated).toBe(true);
    expect(change.changedFlags).toEqual(['uiMode']);
    expect(change.instanceId).toBe(2);
    expect(lifecycle.getConfiguration().uiMode).toBe('dark');
    expect(lifecycle.getEvents().map((e) => e.callback)).toEqual([
      'onPause',
      'onStop',
      'onSaveInstanceState',
      'onDestroy',
      'onCreate',
      'onStart',
      'onResume',
    ]);

    // ViewModelStore survived (same object, not cleared!)
    expect(clearedCount).toBe(0);
    expect(lifecycle.viewModelStore.get('counterVM')).toBe(vm);
    // savedInstanceState & rememberSaveable survived!
    expect(restoredCustomDraft as string | null).toBe('updated-draft');
    expect(lifecycle.rememberSaveable.consumeRestored<number>('feedScrollY')).toBe(320);

    // 4. Permanent finish() clears ViewModelStore
    lifecycle.finish();
    expect(lifecycle.getState()).toBe('DESTROYED');
    expect(clearedCount).toBe(1);
    expect(lifecycle.viewModelStore.getClearedKeys()).toEqual(['counterVM']);
  });

  test('configChanges="uiMode" dispatches onConfigurationChanged without recreating Activity', () => {
    const lifecycle = new AndroidActivityLifecycle({
      activityName: 'com.example.peach.ManualThemeActivity',
      configChanges: ['uiMode'],
    });
    lifecycle.coldStart();
    lifecycle.clearEvents();

    const res = lifecycle.applyConfigurationChange({ uiMode: 'dark' });
    expect(res.recreated).toBe(false);
    expect(res.instanceId).toBe(1);
    expect(lifecycle.getConfiguration().uiMode).toBe('dark');
    expect(lifecycle.getEvents().map((e) => e.callback)).toEqual(['onConfigurationChanged']);
  });

  test('PredictiveBackDispatcher honors priority, LIFO order, gesture progress/cancel, and unhandled Back backgrounding', () => {
    const lifecycle = new AndroidActivityLifecycle({
      activityName: 'com.example.peach.MainActivity',
    });
    lifecycle.coldStart();

    const log: string[] = [];
    const unregBase = lifecycle.predictiveBack.register({
      id: 'base-nav',
      priority: 0,
      onBackInvoked: () => {
        log.push('base-nav');
      },
    });
    const unregSheet = lifecycle.predictiveBack.register({
      id: 'sheet',
      priority: 0,
      onBackStarted: () => log.push('sheet:start'),
      onBackProgressed: (ev) => log.push(`sheet:prog:${ev.progress}`),
      onBackCancelled: () => log.push('sheet:cancel'),
      onBackInvoked: () => {
        log.push('sheet:invoked');
      },
    });
    const unregModal = lifecycle.predictiveBack.register({
      id: 'high-priority-modal',
      priority: 10,
      onBackInvoked: () => {
        log.push('modal:invoked');
      },
    });

    // Higher priority wins first
    const r1 = lifecycle.dispatchBack();
    expect(r1).toEqual({ handledByApp: true, handledById: 'high-priority-modal', sentToBackground: false });
    unregModal();

    // LIFO within same priority: sheet beats base-nav; test start -> progress -> cancel
    expect(
      lifecycle.predictiveBack.startBackGesture({ touchX: 10, touchY: 200, progress: 0, swipeEdge: 'left' }),
    ).toBe('sheet');
    lifecycle.predictiveBack.progressBackGesture({ touchX: 80, touchY: 200, progress: 0.4, swipeEdge: 'left' });
    lifecycle.predictiveBack.cancelBackGesture();

    // Commit dispatches to sheet
    const r2 = lifecycle.dispatchBack();
    expect(r2.handledById).toBe('sheet');
    unregSheet();
    unregBase();

    // Unhandled back sends task to background
    const r3 = lifecycle.dispatchBack();
    expect(r3).toEqual({ handledByApp: false, handledById: null, sentToBackground: true });
    expect(lifecycle.isTaskInBackground()).toBe(true);
    expect(lifecycle.getState()).toBe('STOPPED');
    expect(log).toEqual(['modal:invoked', 'sheet:start', 'sheet:prog:0.4', 'sheet:cancel', 'sheet:invoked']);

    // Standalone dispatcher also respects disabled callbacks
    const standalone = new PredictiveBackDispatcher();
    let called = false;
    standalone.register({ id: 'disabled-cb', enabled: false, onBackInvoked: () => { called = true; } });
    expect(standalone.dispatchBack().sentToBackground).toBe(true);
    expect(called).toBe(false);
  });

  test('computeAndroidWindowInsets handles SDK 35 edge-to-edge default, SDK 34 opt-in, cutouts, and animated IME', () => {
    const sdk35 = computeAndroidWindowInsets({
      sdkInt: 35,
      orientation: 'portrait',
      navigationMode: 'gesture',
      statusBarHeightDp: 28,
      displayCutout: { top: 44 },
      imeTargetHeightDp: 300,
      imeAnimationProgress: 0.5,
    });
    expect(sdk35.edgeToEdgeEnabled).toBe(true);
    expect(sdk35.ime.bottom).toBe(150);
    expect(sdk35.ime.visible).toBe(true);
    expect(sdk35.safeDrawing).toEqual({ top: 44, bottom: 150, left: 0, right: 0 });
    expect(sdk35.windowContentInsets).toEqual(sdk35.safeDrawing);

    const sdk34Legacy = computeAndroidWindowInsets({
      sdkInt: 34,
      imeTargetHeightDp: 280,
      imeAnimationProgress: 1.0,
    });
    expect(sdk34Legacy.edgeToEdgeEnabled).toBe(false);
    expect(sdk34Legacy.windowContentInsets).toEqual({ top: 0, bottom: 280, left: 0, right: 0 });

    const landscapeThreeBtn = computeAndroidWindowInsets({
      sdkInt: 35,
      orientation: 'landscape',
      navigationMode: 'threeButton',
    });
    expect(landscapeThreeBtn.navigationBars.right).toBe(48);
    expect(landscapeThreeBtn.displayCutout.left).toBe(32);
  });

  test('probeKotlinWasmCapability & compileAndroidModule validate manifest/Gradle first and cleanly select Kotlin/Wasm or JVM fallback with lifecycle', async () => {
    const dir = makeTempDir('openpeach-android-orch-');
    try {
      // Valid project
      writeFile(
        path.join(dir, 'app', 'src', 'main', 'AndroidManifest.xml'),
        `<manifest package="com.example.orch">
  <application android:theme="@style/Theme.Orch">
    <activity android:name=".MainActivity" android:exported="true" android:configChanges="uiMode">
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
      </intent-filter>
    </activity>
  </application>
</manifest>`,
      );
      writeFile(
        path.join(dir, 'app', 'build.gradle.kts'),
        `plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
}
android {
  namespace = "com.example.orch"
  defaultConfig { targetSdk = 35 }
}
dependencies {
  implementation(platform("androidx.compose:compose-bom:2024.10.01"))
  implementation("androidx.compose.ui:ui")
}
`,
      );
      writeFile(
        path.join(dir, 'app', 'src', 'main', 'res', 'values', 'colors.xml'),
        `<resources><color name="bg">#FFFFFF</color></resources>`,
      );

      // Probe with mocked kotlinc (JVM only -> fallback to jvm-worker)
      const capJvm = probeKotlinWasmCapability({
        projectDir: dir,
        spawnSyncFn: ((bin: string) => {
          if (bin === 'kotlinc') {
            return { status: 0, stdout: '', stderr: 'info: kotlinc-jvm 2.3.20\n', pid: 1, output: [], signal: null };
          }
          return { status: 1, stdout: '', stderr: '', pid: 1, output: [], signal: null };
        }) as unknown as typeof import('node:child_process').spawnSync,
      });
      expect(capJvm.kotlincAvailable).toBe(true);
      expect(capJvm.kotlincVersion).toBe('2.3.20');
      expect(capJvm.selectedBackend).toBe('jvm-worker');

      const jvmRes = await compileAndroidModule({
        projectDir: dir,
        executeWorker: false,
        spawnSyncFn: ((bin: string) => {
          if (bin === 'kotlinc') {
            return { status: 0, stdout: '', stderr: 'info: kotlinc-jvm 2.3.20\n', pid: 1, output: [], signal: null };
          }
          return { status: 1, stdout: '', stderr: '', pid: 1, output: [], signal: null };
        }) as unknown as typeof import('node:child_process').spawnSync,
      });
      expect(jvmRes.ok).toBe(true);
      if (jvmRes.ok) {
        expect(jvmRes.backend).toBe('jvm-worker');
        expect(jvmRes.launchedActivity?.fqcn).toBe('com.example.orch.MainActivity');
        expect(jvmRes.lifecycle.getState()).toBe('RESUMED');
        expect(jvmRes.resources.resolveColor('bg', false)).toBe('#FFFFFF');
        expect(jvmRes.worker).not.toBeNull();
        await jvmRes.worker?.stop();
      }

      // Now simulate a bad manifest (<provider>) -> fails fast in manifest phase
      writeFile(
        path.join(dir, 'app', 'src', 'main', 'AndroidManifest.xml'),
        `<manifest package="com.example.orch"><application><provider android:name=".P" /></application></manifest>`,
      );
      const manifestFail = await compileAndroidModule({ projectDir: dir, executeWorker: false });
      expect(manifestFail.ok).toBe(false);
      if (!manifestFail.ok) {
        expect(manifestFail.phase).toBe('manifest');
        expect(manifestFail.code).toBe('UNSUPPORTED_PROVIDER');
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('Slice 3A regressions: exported=false launcher rejection, single-quoted XML, AGP 8+ namespace resolution, debugImplementation/single-line/TOML/bundle/style inheritance', async () => {
    const dir = makeTempDir('openpeach-android-reg-');
    try {
      // 1. Default MAIN/LAUNCHER activity with android:exported="false" must fail with ACTIVITY_NOT_EXPORTED
      const privateLauncherXml = `<manifest package='com.example.priv'>
  <application>
    <activity android:name='.MainActivity' android:exported='false'>
      <intent-filter>
        <action android:name='android.intent.action.MAIN' />
        <category android:name='android.intent.category.LAUNCHER' />
      </intent-filter>
    </activity>
  </application>
</manifest>`;
      const parsedPriv = parseAndroidManifest(privateLauncherXml);
      expect(parsedPriv.activities[0]!.isMainLauncher).toBe(true);
      const privRes = resolveLaunchActivity(parsedPriv);
      expect(privRes.ok).toBe(false);
      if (!privRes.ok) {
        expect(privRes.code).toBe('ACTIVITY_NOT_EXPORTED');
      }

      // 2. AGP 8+ manifest without `package=` resolves via Gradle `namespace`, plus TOML ordering,
      //    multiline bundles, inline `version = { ref = "..." }`, `#` inside quotes, trailing closure,
      //    single-quoted resources, and implicit dot-notation style inheritance!
      writeFile(
        path.join(dir, 'app', 'src', 'main', 'AndroidManifest.xml'),
        `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <application android:theme="@style/Theme.MyApp.NoActionBar">
    <activity android:name=".MainActivity" android:exported="true">
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
      </intent-filter>
    </activity>
  </application>
</manifest>`,
      );
      writeFile(
        path.join(dir, 'gradle', 'libs.versions.toml'),
        `[libraries]
compose-bom = { group = "androidx.compose", name = "compose-bom", version = { ref = "bomVer" } }
compose-ui = { module = "androidx.compose.ui:ui" }
compose-mat3 = { group = "androidx.compose.material3", name = "material3" }

[bundles]
compose = [
  "compose-ui", # inline comment
  "compose-mat3",
]

[plugins]
android-app = { id = "com.android.application", version = { ref = "agp" } }

[versions]
agp = "8.7.2"
bomVer = "2024.10.01" # comment after value
hashNote = "1.0#keep"
`,
      );
      writeFile(
        path.join(dir, 'app', 'build.gradle.kts'),
        `plugins { alias(libs.plugins.android.app) }
android {
  namespace = "com.example.agp8"
  defaultConfig { targetSdk = 35 }
}
dependencies {
  implementation(platform(libs.compose.bom))
  implementation(libs.bundles.compose)
  implementation("androidx.compose.ui:ui") { exclude(group = "androidx.lifecycle") }
}
`,
      );
      writeFile(
        path.join(dir, 'app', 'src', 'main', 'res', 'values', 'colors.xml'),
        `<resources><color name='brand'>#112233</color></resources>`,
      );
      writeFile(
        path.join(dir, 'app', 'src', 'main', 'res', 'values', 'themes.xml'),
        `<resources>
  <style name='Theme.MyApp'>
    <item name='colorPrimary'>@color/brand</item>
  </style>
  <style name='Theme.MyApp.NoActionBar'>
    <item name='windowNoTitle'>true</item>
  </style>
</resources>`,
      );

      const compiled = await compileAndroidModule({
        projectDir: dir,
        executeWorker: false,
        spawnSyncFn: (() => ({ status: 1, stdout: '', stderr: '', pid: 1, output: [], signal: null })) as unknown as typeof import('node:child_process').spawnSync,
      });
      expect(compiled.ok).toBe(true);
      if (compiled.ok) {
        expect(compiled.gradle.catalog.versions.hashnote).toBe('1.0#keep');
        expect(compiled.gradle.composeBomCoordinate).toBe('androidx.compose:compose-bom:2024.10.01');
        expect(compiled.launchedActivity?.fqcn).toBe('com.example.agp8.MainActivity');
        expect(compiled.lifecycle.activityName).toBe('com.example.agp8.MainActivity');
        expect(compiled.resources.resolveColor('brand')).toBe('#112233');
        expect(compiled.resources.resolveThemeAttributes('Theme.MyApp.NoActionBar')).toEqual({
          colorPrimary: '#112233',
          windowNoTitle: 'true',
        });
        await compiled.worker?.stop();
      }

      // 3. debugImplementation closure enforcement, single-line blocks, and unknown bundle member alias
      const badDir = makeTempDir('openpeach-android-reg-bad-');
      try {
        writeFile(
          path.join(badDir, 'gradle', 'libs.versions.toml'),
          `[libraries]
compose-ui = { module = "androidx.compose.ui:ui" }
[bundles]
broken = ["compose-ui", "missing-lib"]
`,
        );
        writeFile(
          path.join(badDir, 'app', 'build.gradle.kts'),
          `plugins { id("com.android.application"); id("com.google.dagger.hilt.android") }
dependencies { debugImplementation("com.squareup.retrofit2:retrofit:2.11.0"); implementation(libs.bundles.broken) }
`,
        );
        const badGradle = parseGradleAndCatalog(badDir, { strictComposeClosure: true });
        expect(badGradle.ok).toBe(false);
        expect(badGradle.unsupportedPlugins.map((d) => d.id)).toContain('com.google.dagger.hilt.android');
        expect(badGradle.unsupportedDependencies.map((d) => d.id)).toContain('com.squareup.retrofit2:retrofit:2.11.0');
        expect(badGradle.diagnostics.some((d) => d.kind === 'UNKNOWN_CATALOG_ALIAS' && d.id.includes('missing-lib'))).toBe(true);
      } finally {
        fs.rmSync(badDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('Slice 3A regressions: lifecycle non-resurrection, background config change, PredictiveBack duplicate-ID disposal, and wasmJs :app: task detection', async () => {
    // 1. INITIALIZED & DESTROYED config change updates config without resurrecting or emitting callbacks
    const lc = new AndroidActivityLifecycle({ activityName: 'com.example.Life' });
    const initRes = lc.applyConfigurationChange({ uiMode: 'dark' });
    expect(initRes.recreated).toBe(false);
    expect(lc.getState()).toBe('INITIALIZED');
    expect(lc.getConfiguration().uiMode).toBe('dark');
    expect(lc.getEvents()).toEqual([]);

    lc.coldStart();
    lc.moveToBackground();
    lc.clearEvents();

    // 2. Backgrounded config change recreates into STOPPED (not RESUMED), then returnToForeground() resumes
    const bgRes = lc.applyConfigurationChange({ uiMode: 'light' });
    expect(bgRes.recreated).toBe(true);
    expect(lc.getState()).toBe('STOPPED');
    expect(lc.isTaskInBackground()).toBe(true);
    expect(lc.getEvents().map((e) => e.callback)).toEqual([
      'onSaveInstanceState',
      'onDestroy',
      'onCreate',
      'onStart',
      'onStop',
    ]);

    lc.clearEvents();
    lc.returnToForeground();
    expect(lc.getState()).toBe('RESUMED');
    expect(lc.isTaskInBackground()).toBe(false);
    expect(lc.getEvents().map((e) => e.callback)).toEqual(['onRestart', 'onStart', 'onResume']);

    // Finish -> DESTROYED -> config change must NOT resurrect or emit onDestroy/onCreate
    lc.finish();
    lc.clearEvents();
    const deadRes = lc.applyConfigurationChange({ orientation: 'landscape' });
    expect(deadRes.recreated).toBe(false);
    expect(lc.getState()).toBe('DESTROYED');
    expect(lc.getConfiguration().orientation).toBe('landscape');
    expect(lc.getEvents()).toEqual([]);

    // 3. PredictiveBackDispatcher duplicate-ID disposal removes only the exact entry
    const dispatcher = new PredictiveBackDispatcher();
    const fired: string[] = [];
    dispatcher.register({ id: 'dup', onBackInvoked: () => { fired.push('first'); } });
    const disposeSecond = dispatcher.register({ id: 'dup', onBackInvoked: () => { fired.push('second'); } });
    disposeSecond();
    const backRes = dispatcher.dispatchBack();
    expect(backRes.handledByApp).toBe(true);
    expect(fired).toEqual(['first']);

    // 4. wasmJs task detection under `:app:` and aligned capability probe
    const wasmDir = makeTempDir('openpeach-wasmjs-app-');
    try {
      writeFile(path.join(wasmDir, 'gradlew'), '#!/bin/sh\n');
      writeFile(
        path.join(wasmDir, 'app', 'build.gradle.kts'),
        `plugins {
  id("org.jetbrains.kotlin.multiplatform")
}
kotlin {
  wasmJs {
    browser()
  }
}
`,
      );
      const cap = probeKotlinWasmCapability({
        projectDir: wasmDir,
        spawnSyncFn: (() => ({ status: 1, stdout: '', stderr: '', pid: 1, output: [], signal: null })) as unknown as typeof import('node:child_process').spawnSync,
      });
      expect(cap.wasmTargetConfigured).toBe(true);
      expect(cap.wasmTarget).toBe('wasmJs');
      expect(cap.gradleTask).toBe(':app:compileDevelopmentExecutableKotlinWasmJs');
      expect(cap.wasmCompileAvailable).toBe(true);
      expect(cap.selectedBackend).toBe('kotlin-wasm');

      let invokedArgs: string[] = [];
      const wasmCompile = await compileAndroidModule({
        projectDir: wasmDir,
        strictGradle: true,
        spawnSyncFn: ((bin: string, args: string[]) => {
          if (bin.endsWith('gradlew')) {
            invokedArgs = args;
            writeFile(
              path.join(
                wasmDir,
                'app',
                'build',
                'compileSync',
                'wasmJs',
                'main',
                'developmentExecutable',
                'kotlin',
                'app.wasm',
              ),
              'wasm-bytes',
            );
            return { status: 0, stdout: '', stderr: '', pid: 1, output: [], signal: null };
          }
          return { status: 1, stdout: '', stderr: '', pid: 1, output: [], signal: null };
        }) as unknown as typeof import('node:child_process').spawnSync,
      });
      expect(wasmCompile.ok).toBe(true);
      if (wasmCompile.ok) {
        expect(wasmCompile.backend).toBe('kotlin-wasm');
        expect(invokedArgs).toEqual([':app:compileDevelopmentExecutableKotlinWasmJs']);
        expect(wasmCompile.wasmOutputPath).toEndWith('app.wasm');
      }
    } finally {
      fs.rmSync(wasmDir, { recursive: true, force: true });
    }
  });
});
