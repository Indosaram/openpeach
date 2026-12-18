import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveDevicePreset } from '../../core/src/device-presets.ts';
import { computeLayout, type LayoutNode, type SceneNodeInput } from '../../core/src/scene.ts';
import {
  applySceneDiff,
  type HmrErrorMessage,
  type HmrUpdateMessage,
  type SceneDiffPacket,
  type ServerStreamMessage,
} from '../../streaming/src/protocol.ts';
import {
  createAndroidProjectAdapter,
  detectAndroidProject,
  hitTestAndroidScene,
  shouldWatchAndroidPath,
} from '../src/index.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(filePath: string, content: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function findNodeByTestId(node: any, testId: string): any | null {
  if (!node || typeof node !== 'object') return null;
  if (node.testID === testId) return node;
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const found = findNodeByTestId(child, testId);
      if (found) return found;
    }
  }
  return null;
}

function findFirstTextMatching(node: any, predicate: (text: string) => boolean): string | null {
  if (!node || typeof node !== 'object') return null;
  if (typeof node.text === 'string' && predicate(node.text)) {
    return node.text;
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const found = findFirstTextMatching(child, predicate);
      if (found !== null) return found;
    }
  }
  return null;
}

function listAllRelativeFiles(rootDir: string, dir: string = rootDir): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listAllRelativeFiles(rootDir, full));
    } else if (entry.isFile()) {
      out.push(path.relative(rootDir, full).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err?.code === 'EPERM';
  }
}

async function waitForMessage<T extends ServerStreamMessage>(
  messages: ServerStreamMessage[],
  predicate: (msg: ServerStreamMessage) => msg is T,
  startIndex: number,
  timeoutMs = 45_000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (let i = startIndex; i < messages.length; i++) {
      const candidate = messages[i]!;
      if (predicate(candidate)) {
        return candidate;
      }
    }
    await Bun.sleep(50);
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for expected HMR message (seen ${messages.length - startIndex} messages since index ${startIndex})`
  );
}

const sharedCacheRoot = makeTempDir('openpeach-android-hmr-cache-');

afterAll(() => {
  fs.rmSync(sharedCacheRoot, { recursive: true, force: true });
});

describe('AndroidHmrWatcher & AndroidProjectAdapter', () => {
  test('shouldWatchAndroidPath matches Kotlin/resource/Gradle files and ignores build/cache dirs', () => {
    expect(shouldWatchAndroidPath('app/src/main/java/com/example/MainScreen.kt')).toBe(true);
    expect(shouldWatchAndroidPath('MainScreen.kt')).toBe(true);
    expect(shouldWatchAndroidPath('app/src/main/res/values/strings.xml')).toBe(true);
    expect(shouldWatchAndroidPath('app/src/main/res/values-ko/strings.xml')).toBe(true);
    expect(shouldWatchAndroidPath('app/src/main/res/drawable/ic_logo.png')).toBe(true);
    expect(shouldWatchAndroidPath('app/src/main/res/drawable-xxhdpi/hero.webp')).toBe(true);
    expect(shouldWatchAndroidPath('build.gradle.kts')).toBe(true);
    expect(shouldWatchAndroidPath('app/build.gradle')).toBe(true);
    expect(shouldWatchAndroidPath('settings.gradle.kts')).toBe(true);

    expect(shouldWatchAndroidPath('build/classes/MainScreen.kt')).toBe(false);
    expect(shouldWatchAndroidPath('app/build/generated/R.kt')).toBe(false);
    expect(shouldWatchAndroidPath('.gradle/caches/foo.kt')).toBe(false);
    expect(shouldWatchAndroidPath('.git/HEAD')).toBe(false);
    expect(shouldWatchAndroidPath('.omo/build-cache/android/R.kt')).toBe(false);
    expect(shouldWatchAndroidPath('.idea/workspace.xml')).toBe(false);
    expect(shouldWatchAndroidPath('MainScreen.kt~')).toBe(false);
    expect(shouldWatchAndroidPath('../outside.kt')).toBe(false);
  });

  test('hitTestAndroidScene resolves nested Button, TextInput, and ScrollView to testID and nodePath', () => {
    const rawScene: SceneNodeInput = {
      type: 'View',
      testID: 'root-screen',
      style: {
        width: 412,
        height: 915,
        paddingTop: 48,
        padding: 16,
        flexDirection: 'column',
        gap: 12,
      },
      children: [
        {
          type: 'Text',
          testID: 'title-text',
          text: 'Hello Compose',
          style: { fontSize: 22, height: 32 },
        },
        {
          type: 'Button',
          testID: 'tap-btn',
          accessibilityRole: 'button',
          style: { width: 200, height: 48, padding: 12 },
          children: [
            {
              type: 'Text',
              text: 'Tap Me',
              style: { fontSize: 16 },
            },
          ],
        },
        {
          type: 'TextInput',
          testID: 'name-field',
          accessibilityRole: 'textbox',
          text: '',
          style: { width: 300, height: 44 },
        },
        {
          type: 'ScrollView',
          testID: 'feed-list',
          accessibilityRole: 'list',
          style: { width: 360, height: 220, overflow: 'hidden' },
          children: [
            { type: 'Text', text: 'Item 1', style: { height: 40 } },
            { type: 'Text', text: 'Item 2', style: { height: 40 } },
          ],
        },
      ],
    };

    const laidOut: LayoutNode = computeLayout(rawScene, { x: 0, y: 0, width: 412, height: 915 });
    const btn = findNodeByTestId(laidOut, 'tap-btn') as LayoutNode;
    const input = findNodeByTestId(laidOut, 'name-field') as LayoutNode;
    const list = findNodeByTestId(laidOut, 'feed-list') as LayoutNode;

    expect(btn.modelRect.width).toBeGreaterThan(0);
    expect(btn.modelRect.height).toBeGreaterThan(0);

    // Tapping the center of the Button (over its inner Text child) resolves to the Button itself
    const btnHit = hitTestAndroidScene(
      laidOut,
      btn.modelRect.x + btn.modelRect.width / 2,
      btn.modelRect.y + btn.modelRect.height / 2,
      'tap'
    );
    expect(btnHit?.testID).toBe('tap-btn');
    expect(btnHit?.nodePath).toBe('root/1');

    // Tapping inside TextInput resolves to the TextInput
    const inputHit = hitTestAndroidScene(
      laidOut,
      input.modelRect.x + 10,
      input.modelRect.y + 10,
      'tap'
    );
    expect(inputHit?.testID).toBe('name-field');
    expect(inputHit?.nodePath).toBe('root/2');

    // Scrolling over ScrollView resolves to the ScrollView
    const scrollHit = hitTestAndroidScene(
      laidOut,
      list.modelRect.x + 20,
      list.modelRect.y + 20,
      'scroll'
    );
    expect(scrollHit?.testID).toBe('feed-list');
    expect(scrollHit?.nodePath).toBe('root/3');
  });

  test('detectAndroidProject uses scanner to accept Android/Compose and reject other frameworks', () => {
    const androidDir = makeTempDir('openpeach-detect-android-');
    const rnDir = makeTempDir('openpeach-detect-rn-');
    const emptyDir = makeTempDir('openpeach-detect-empty-');

    try {
      writeFile(
        path.join(androidDir, 'MainScreen.kt'),
        'package com.example.demo\nimport androidx.compose.runtime.Composable\n@Composable fun MainScreen() {}\n'
      );
      const detected = detectAndroidProject(androidDir);
      expect(detected).not.toBeNull();
      expect(detected?.kind).toBe('android');
      expect(detected?.packageName).toBe('com.example.demo');
      expect(detected?.entryPoint?.functionName).toBe('MainScreen');

      writeFile(
        path.join(rnDir, 'package.json'),
        JSON.stringify({ name: 'rn-app', dependencies: { 'react-native': '0.76.0' } })
      );
      writeFile(path.join(rnDir, 'android', 'build.gradle'), '// rn android dir');
      expect(detectAndroidProject(rnDir)).toBeNull();

      expect(detectAndroidProject(emptyDir)).toBeNull();
    } finally {
      fs.rmSync(androidDir, { recursive: true, force: true });
      fs.rmSync(rnDir, { recursive: true, force: true });
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  test(
    'full AndroidProjectAdapter lifecycle: start, (x,y) tap hit-test, live .kt HMR with preserved state, compile error & recovery, asset serving, switchDevice, and 0 leaked java processes',
    async () => {
      const projectDir = makeTempDir('openpeach-android-adapter-live-');
      const mainScreenPath = path.join(
        projectDir,
        'app',
        'src',
        'main',
        'java',
        'com',
        'example',
        'hmrtest',
        'MainScreen.kt'
      );
      const logoPath = path.join(projectDir, 'app', 'src', 'main', 'res', 'drawable', 'ic_logo.png');

      // Minimal valid 1x1 PNG header bytes
      const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

      writeFile(path.join(projectDir, 'settings.gradle.kts'), 'rootProject.name = "HmrCounter"\n');
      writeFile(
        path.join(projectDir, 'app', 'build.gradle.kts'),
        'android {\n  namespace = "com.example.hmrtest"\n}\n'
      );
      writeFile(
        path.join(projectDir, 'app', 'src', 'main', 'res', 'values', 'strings.xml'),
        '<resources>\n  <string name="app_name">Hmr Counter</string>\n</resources>\n'
      );
      writeFile(logoPath, fakePng);

      const renderMainScreen = (labelPrefix: string) => `package com.example.hmrtest

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import openpeach.compose.ComposeScope

@Composable
fun ComposeScope.MainScreen() {
    val count = remember("counter") { mutableStateOf(0) }
    val name = remember("name") { mutableStateOf("") }

    Column(modifier = Modifier.testTag("root-col")) {
        Text(
            text = "${labelPrefix}: " + count.value,
            modifier = Modifier.testTag("counter-label")
        )
        Text(
            text = "Hello " + (if (name.value.isEmpty()) "World" else name.value),
            modifier = Modifier.testTag("greeting-label")
        )
        Button(
            onClick = { count.value = count.value + 1 },
            modifier = Modifier.testTag("increment-btn")
        ) {
            Text(text = "Increment")
        }
        TextField(
            value = name.value,
            onValueChange = { next -> name.value = next },
            modifier = Modifier.testTag("name-input")
        )
    }
}
`;

      writeFile(mainScreenPath, renderMainScreen('Count'));
      const initialFiles = listAllRelativeFiles(projectDir);

      const adapter = createAndroidProjectAdapter(projectDir, {
        cacheRoot: sharedCacheRoot,
        debounceMs: 120,
      });

      const messages: ServerStreamMessage[] = [];
      adapter.onMessage((msg) => messages.push(msg));

      let workerPid: number | null = null;
      try {
        // 1. Start adapter
        const pixel9 = resolveDevicePreset('pixel-9');
        await adapter.start({
          projectDir,
          device: pixel9,
          hmr: true,
          openpeachPort: 4567,
        });

        workerPid = adapter.getWatcher()?.getWorkerPid() ?? null;
        expect(workerPid).not.toBeNull();
        expect(isProcessAlive(workerPid!)).toBe(true);

        // 2. Verify getRunConfig()
        const runConfig = adapter.getRunConfig();
        expect(runConfig.framework).toBe('android');
        expect(runConfig.renderMode).toBe('scene');
        expect(runConfig.packageName).toBe('com.example.hmrtest');
        expect(runConfig.entryComposable).toBe('MainScreen');
        expect(runConfig.device).toBe('pixel-9');
        expect(runConfig.assetsPrefix).toBe('/assets/android');

        // 3. Verify initial laid-out keyframe & getScene()
        const keyframe = adapter.getInitialKeyframePacket();
        expect(keyframe).not.toBeNull();
        expect(keyframe!.type).toBe('scene_diff');
        expect(keyframe!.isKeyframe).toBe(true);
        expect(keyframe!.fullScene).toBeTruthy();
        expect(keyframe!.accessibilityTree).toBeTruthy();

        const initialSnap = adapter.getScene();
        expect(initialSnap.scene).toBeTruthy();
        expect(initialSnap.scene!.modelRect!.width).toBeCloseTo(pixel9.width, 1);
        expect(initialSnap.scene!.modelRect!.height).toBeCloseTo(pixel9.height, 1);
        expect(findNodeByTestId(initialSnap.scene, 'counter-label')?.text).toBe('Count: 0');

        // 4. Verify canonicalized /assets/android/* serving & traversal protection
        const assetRes = await adapter.handleHttp(
          new Request('http://127.0.0.1:4567/assets/android/ic_logo.png'),
          '/assets/android/ic_logo.png',
          new URLSearchParams()
        );
        expect(assetRes?.status).toBe(200);
        expect(assetRes?.headers.get('content-type')).toBe('image/png');

        const traversalRes = await adapter.handleHttp(
          new Request('http://127.0.0.1:4567/assets/android/..%2F..%2Fetc%2Fpasswd'),
          '/assets/android/..%2F..%2Fetc%2Fpasswd',
          new URLSearchParams()
        );
        expect(traversalRes?.status).toBe(403);

        // 5. Coordinate (x, y) tap hit-test on increment-btn -> mutates remember state & emits scene_diff
        const btnNode = findNodeByTestId(initialSnap.scene, 'increment-btn');
        expect(btnNode).toBeTruthy();
        const btnRect = btnNode.presentationRect ?? btnNode.modelRect;
        expect(btnRect.width).toBeGreaterThan(0);
        expect(btnRect.height).toBeGreaterThan(0);

        const prevSceneBeforeTap = adapter.getScene().scene;
        const msgIdxBeforeTap = messages.length;
        const tapPacket = await adapter.handleInput({
          type: 'tap',
          x: btnRect.x + btnRect.width / 2,
          y: btnRect.y + btnRect.height / 2,
        });
        expect(tapPacket).not.toBeNull();
        expect(tapPacket!.type).toBe('scene_diff');
        expect(tapPacket!.isKeyframe).toBe(false);
        expect(tapPacket!.patches.length).toBeGreaterThan(0);

        const appliedAfterTap = applySceneDiff(prevSceneBeforeTap, tapPacket!);
        expect(findNodeByTestId(appliedAfterTap, 'counter-label')?.text).toBe('Count: 1');
        expect(
          messages.slice(msgIdxBeforeTap).some((m) => m.type === 'scene_diff' && m.seq === tapPacket!.seq)
        ).toBe(true);

        // 6. Text input updates state via TextField handler
        const textPacket = await adapter.handleInput({
          type: 'text',
          testID: 'name-input',
          value: 'Compose',
        });
        expect(textPacket).not.toBeNull();
        expect(findNodeByTestId(adapter.getScene().scene, 'greeting-label')?.text).toBe('Hello Compose');

        // 7. Live .kt edit triggers debounced fs.watch hot-reload with preserved remember state
        const msgIdxBeforeEdit = messages.length;
        writeFile(mainScreenPath, renderMainScreen('Total'));

        const hmrUpdate = await waitForMessage<HmrUpdateMessage>(
          messages,
          (m): m is HmrUpdateMessage => m.type === 'hmr_update',
          msgIdxBeforeEdit,
          60_000
        );
        expect(hmrUpdate.statePreserved).toBe(true);
        expect(hmrUpdate.changedFile).toContain('MainScreen.kt');
        expect(hmrUpdate.diff.type).toBe('scene_diff');
        expect(findNodeByTestId(adapter.getScene().scene, 'counter-label')?.text).toBe('Total: 1');
        expect(findNodeByTestId(adapter.getScene().scene, 'greeting-label')?.text).toBe('Hello Compose');

        // 8. Syntax error emits hmr_error (phase: 'compile') while keeping previous scene alive
        const msgIdxBeforeError = messages.length;
        writeFile(
          mainScreenPath,
          `package com.example.hmrtest
import androidx.compose.runtime.Composable
import openpeach.compose.ComposeScope

@Composable
fun ComposeScope.MainScreen() {
    val broken = unresolvedSymbol(
}
`
        );

        const hmrError = await waitForMessage<HmrErrorMessage>(
          messages,
          (m): m is HmrErrorMessage => m.type === 'hmr_error',
          msgIdxBeforeError,
          60_000
        );
        expect(hmrError.phase).toBe('compile');
        expect(hmrError.error.length).toBeGreaterThan(0);
        expect(adapter.getLastHmrError()?.phase).toBe('compile');
        // Previous healthy scene remains intact during compile error
        expect(findNodeByTestId(adapter.getScene().scene, 'counter-label')?.text).toBe('Total: 1');

        // 9. Fixing syntax error recovers automatically via debounced fs.watch
        const msgIdxBeforeRecovery = messages.length;
        writeFile(mainScreenPath, renderMainScreen('Recovered'));

        const recoveryUpdate = await waitForMessage<HmrUpdateMessage>(
          messages,
          (m): m is HmrUpdateMessage => m.type === 'hmr_update',
          msgIdxBeforeRecovery,
          60_000
        );
        expect(recoveryUpdate.statePreserved).toBe(true);
        expect(adapter.getLastHmrError()).toBeNull();
        expect(findNodeByTestId(adapter.getScene().scene, 'counter-label')?.text).toBe('Recovered: 1');
        expect(findFirstTextMatching(adapter.getScene().scene, (t) => t === 'Hello Compose')).toBe(
          'Hello Compose'
        );

        // 10. switchDevice re-layouts at new viewport dimensions and emits fresh keyframe
        const ipad = resolveDevicePreset('ipad-pro-11');
        const msgIdxBeforeSwitch = messages.length;
        const switchedPacket = await adapter.switchDevice('ipad-pro-11');
        expect(switchedPacket).not.toBeNull();
        expect(switchedPacket!.isKeyframe).toBe(true);
        expect(switchedPacket!.fullScene?.modelRect?.width).toBeCloseTo(ipad.width, 1);
        expect(switchedPacket!.fullScene?.modelRect?.height).toBeCloseTo(ipad.height, 1);
        expect(adapter.getRunConfig().device).toBe('ipad-pro-11');
        expect(
          messages
            .slice(msgIdxBeforeSwitch)
            .some((m) => m.type === 'scene_diff' && (m as SceneDiffPacket).isKeyframe)
        ).toBe(true);

        // 11. Zero user-project mutation guardrail
        expect(listAllRelativeFiles(projectDir)).toEqual(initialFiles);
      } finally {
        await adapter.stop();
        fs.rmSync(projectDir, { recursive: true, force: true });
      }

      // 12. Verify 0 leaked java processes after stop()
      if (workerPid !== null) {
        await Bun.sleep(100);
        expect(isProcessAlive(workerPid)).toBe(false);
      }
    },
    120_000
  );
});
