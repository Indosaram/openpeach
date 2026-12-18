import { describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AndroidProjectScanError,
  generateResourceStubKotlin,
  parseStringsXml,
  resolveKotlinRuntimeSources,
  scanAndroidProject,
  writeResourceStub,
} from '../src/project-scanner.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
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

describe('Android / Kotlin Compose project scanner', () => {
  test('detects Gradle Android project, excludes build/test dirs, parses strings.xml & drawables, and generates R.kt', () => {
    const dir = makeTempDir('openpeach-android-gradle-');
    const cacheDir = makeTempDir('openpeach-android-cache-');
    try {
      writeFile(
        path.join(dir, 'settings.gradle.kts'),
        `rootProject.name = "PeachNotes"\n`
      );
      writeFile(
        path.join(dir, 'app', 'build.gradle.kts'),
        `android {\n  namespace = "com.example.peachnotes"\n  defaultConfig { applicationId = "com.example.peachnotes" }\n}\n`
      );
      writeFile(
        path.join(dir, 'app', 'src', 'main', 'res', 'values', 'strings.xml'),
        `<resources>\n  <string name="app_name">Peach &amp; Notes</string>\n  <string name="greeting">Hello\\nCompose</string>\n</resources>\n`
      );
      writeFile(
        path.join(dir, 'app', 'src', 'main', 'res', 'drawable-xhdpi', 'ic_logo.png'),
        'fake-png-bytes'
      );
      writeFile(
        path.join(dir, 'app', 'src', 'main', 'java', 'com', 'example', 'peachnotes', 'MainScreen.kt'),
        `package com.example.peachnotes\n\nimport androidx.compose.runtime.*\n\n@Composable\nfun App() {}\n`
      );
      // Files that MUST be excluded
      writeFile(path.join(dir, 'build', 'Generated.kt'), `fun Ignored() {}`);
      writeFile(path.join(dir, '.gradle', 'Cache.kt'), `fun Ignored() {}`);
      writeFile(path.join(dir, 'app', 'src', 'test', 'UnitTest.kt'), `fun Ignored() {}`);
      writeFile(path.join(dir, 'app', 'src', 'androidTest', 'InstrumentedTest.kt'), `fun Ignored() {}`);

      const scan = scanAndroidProject(dir);
      expect(scan).not.toBeNull();
      expect(scan!.kind).toBe('android');
      expect(scan!.isGradleProject).toBe(true);
      expect(scan!.appName).toBe('Peach & Notes');
      expect(scan!.packageName).toBe('com.example.peachnotes');
      expect(scan!.kotlinFiles.length).toBe(1);
      expect(scan!.kotlinFiles[0]!.endsWith('MainScreen.kt')).toBe(true);
      expect(scan!.strings['app_name']).toBe('Peach & Notes');
      expect(scan!.strings['greeting']).toBe('Hello\nCompose');
      expect(scan!.drawables.length).toBe(1);
      expect(scan!.drawables[0]!.name).toBe('ic_logo');
      expect(scan!.drawables[0]!.assetUrl).toBe('/assets/android/ic_logo.png');
      expect(scan!.entryPoint).not.toBeNull();
      expect(scan!.entryPoint!.functionName).toBe('App');
      expect(scan!.entryPoint!.className).toBe('com.example.peachnotes.MainScreenKt');

      const rKt = generateResourceStubKotlin(scan!);
      expect(rKt).toContain('package com.example.peachnotes');
      expect(rKt).toContain('const val app_name: String = "Peach & Notes"');
      expect(rKt).toContain('const val ic_logo: String = "/assets/android/ic_logo.png"');

      // Writing R.kt into user project dir MUST throw (Guardrail #1: zero user project mutation)
      expect(() => writeResourceStub(scan!, path.join(dir, 'generated'))).toThrow(AndroidProjectScanError);

      // Writing R.kt into external cache dir succeeds
      const writtenPath = writeResourceStub(scan!, cacheDir);
      expect(fs.existsSync(writtenPath)).toBe(true);
      expect(fs.readFileSync(writtenPath, 'utf8')).toContain('object R');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  test('detects standalone Compose .kt directory and infers MainScreen / OpenPeachEntry', () => {
    const dir = makeTempDir('openpeach-android-standalone-');
    try {
      writeFile(
        path.join(dir, 'Home.kt'),
        `import openpeach.compose.*\n\nfun MainScreen() = composeScene {\n  Text("Hello")\n}\n`
      );
      const scan = scanAndroidProject(dir);
      expect(scan).not.toBeNull();
      expect(scan!.isGradleProject).toBe(false);
      expect(scan!.entryPoint?.functionName).toBe('MainScreen');
      expect(scan!.entryPoint?.className).toBe('HomeKt');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects RN/Expo, SwiftUI, Tauri, and empty directories', () => {
    const rnDir = makeTempDir('openpeach-rn-');
    const swiftDir = makeTempDir('openpeach-swift-');
    const tauriDir = makeTempDir('openpeach-tauri-');
    const emptyDir = makeTempDir('openpeach-empty-');
    try {
      // RN app (even with an android/ folder)
      writeFile(
        path.join(rnDir, 'package.json'),
        JSON.stringify({ name: 'rn-app', dependencies: { 'react-native': '0.76.0' } })
      );
      writeFile(path.join(rnDir, 'android', 'build.gradle'), '// rn android native');
      expect(scanAndroidProject(rnDir)).toBeNull();

      // SwiftUI app
      writeFile(path.join(swiftDir, 'Package.swift'), '// swift-tools-version: 6.0\n');
      writeFile(path.join(swiftDir, 'Sources', 'App.swift'), 'import SwiftUI\n');
      expect(scanAndroidProject(swiftDir)).toBeNull();

      // Tauri app
      writeFile(path.join(tauriDir, 'src-tauri', 'tauri.conf.json'), '{}');
      writeFile(path.join(tauriDir, 'src-tauri', 'Cargo.toml'), '[package]\nname="app"\n');
      expect(scanAndroidProject(tauriDir)).toBeNull();

      // Empty dir
      expect(scanAndroidProject(emptyDir)).toBeNull();
    } finally {
      fs.rmSync(rnDir, { recursive: true, force: true });
      fs.rmSync(swiftDir, { recursive: true, force: true });
      fs.rmSync(tauriDir, { recursive: true, force: true });
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  test('throws structured phase="resolve" error when entry Composable is missing and required', () => {
    const dir = makeTempDir('openpeach-android-no-entry-');
    try {
      writeFile(path.join(dir, 'build.gradle.kts'), '// empty gradle');
      writeFile(path.join(dir, 'Helper.kt'), `package com.example.noentry\nfun helper(x: Int) = x + 1\n`);

      let caught: unknown = null;
      try {
        scanAndroidProject(dir, { requireEntryPoint: true });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(AndroidProjectScanError);
      expect((caught as AndroidProjectScanError).phase).toBe('resolve');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('parseStringsXml decodes XML entities and escapes', () => {
    const parsed = parseStringsXml(`
      <resources>
        <string name="title">A &amp; B &lt;C&gt;</string>
        <string name="quote">It\\'s \\"great\\"</string>
      </resources>
    `);
    expect(parsed['title']).toBe('A & B <C>');
    expect(parsed['quote']).toBe(`It's "great"`);
  });

  test('resolveKotlinRuntimeSources locates OpenPeachCompose runtime and shims', () => {
    const sources = resolveKotlinRuntimeSources();
    expect(sources.length).toBeGreaterThanOrEqual(3);
    expect(sources.some((s) => s.endsWith('OpenPeachCompose.kt'))).toBe(true);
    expect(sources.some((s) => s.endsWith('OpenPeachComposeShims.kt'))).toBe(true);
    expect(sources.some((s) => s.endsWith('OpenPeachRuntimeHost.kt'))).toBe(true);
  });
});

describe('OpenPeachRuntimeHost JVM hot-swap & remember state preservation', () => {
  test(
    'compiles runtime host + androidx.compose shims, hot-swaps URLClassLoader v1 -> v2, preserves positional & keyed remember state, and recovers from load error',
    async () => {
      const workDir = makeTempDir('openpeach-jvm-host-test-');
      const projectDir = path.join(workDir, 'sample-android-app');
      const cacheDir = path.join(workDir, 'cache');
      const hostJar = path.join(cacheDir, 'runtime-host.jar');
      const v1Classes = path.join(cacheDir, 'v1', 'classes');
      const v2Classes = path.join(cacheDir, 'v2', 'classes');

      try {
        fs.mkdirSync(v1Classes, { recursive: true });
        fs.mkdirSync(v2Classes, { recursive: true });

        // 1. Compile OpenPeach runtime host + androidx.compose.* shims
        const runtimeSources = resolveKotlinRuntimeSources();
        const hostCompile = spawnSync(
          'kotlinc',
          [...runtimeSources, '-include-runtime', '-d', hostJar],
          { encoding: 'utf8', timeout: 60_000 }
        );
        if (hostCompile.status !== 0) {
          throw new Error(`Runtime host kotlinc failed:\n${hostCompile.stdout}\n${hostCompile.stderr}`);
        }
        expect(fs.existsSync(hostJar)).toBe(true);

        // 2. Create sample Android Compose project (v1) using androidx.compose.* shims & R.kt
        writeFile(
          path.join(projectDir, 'build.gradle.kts'),
          `android { namespace = "com.example.counter" }\n`
        );
        writeFile(
          path.join(projectDir, 'res', 'values', 'strings.xml'),
          `<resources><string name="app_name">Counter Demo</string></resources>\n`
        );
        writeFile(path.join(projectDir, 'res', 'drawable', 'ic_peach.png'), 'png');

        const mainScreenPath = path.join(projectDir, 'src', 'MainScreen.kt');
        const makeSource = (bannerText: string) => `package com.example.counter

import androidx.compose.runtime.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.Image
import androidx.compose.material3.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp

@Composable
fun App() {
    var count by remember { mutableStateOf(0) }
    var note by remember("note") { mutableStateOf("hello") }
    var enabled by remember("toggle") { mutableStateOf(false) }

    Column(modifier = Modifier.padding(16.dp).testTag("root-col")) {
        Text(text = stringResource(R.string.app_name), modifier = Modifier.testTag("app-title"))
        Text(text = "${bannerText}: $count", modifier = Modifier.testTag("counter-label"))
        Image(
            painter = painterResource(R.drawable.ic_peach),
            contentDescription = "Peach Logo",
            modifier = Modifier.size(48.dp).testTag("logo-img")
        )
        Button(
            onClick = { count += 1 },
            modifier = Modifier.testTag("inc-btn")
        ) {
            Text(text = "Increment")
        }
        TextField(
            value = note,
            onValueChange = { note = it },
            modifier = Modifier.testTag("note-input")
        )
        Switch(
            checked = enabled,
            onCheckedChange = { enabled = it },
            modifier = Modifier.testTag("feature-switch")
        )
        LazyColumn(modifier = Modifier.testTag("items-list")) {
            items(listOf("One", "Two")) { item ->
                Text(text = item)
            }
        }
    }
}
`;
        writeFile(mainScreenPath, makeSource('Count v1'));

        const scan = scanAndroidProject(projectDir, { requireEntryPoint: true })!;
        const rKtPath = writeResourceStub(scan, path.join(cacheDir, 'gen'));

        // Compile v1
        const v1Compile = spawnSync(
          'kotlinc',
          ['-cp', hostJar, ...scan.kotlinFiles, rKtPath, '-d', v1Classes],
          { encoding: 'utf8', timeout: 60_000 }
        );
        if (v1Compile.status !== 0) {
          throw new Error(`v1 kotlinc failed:\n${v1Compile.stdout}\n${v1Compile.stderr}`);
        }

        // 3. Spawn persistent OpenPeachRuntimeHost (user classesDir strictly excluded from parent JVM classpath)
        const child = spawn('java', ['-cp', hostJar, 'openpeach.compose.OpenPeachRuntimeHostKt'], {
          stdio: ['pipe', 'pipe', 'pipe'],
        });

        const pendingLines: string[] = [];
        let lineBuffer = '';
        let lineResolver: ((line: string) => void) | null = null;

        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
          lineBuffer += chunk;
          let idx: number;
          while ((idx = lineBuffer.indexOf('\n')) !== -1) {
            const line = lineBuffer.slice(0, idx).trim();
            lineBuffer = lineBuffer.slice(idx + 1);
            if (!line) continue;
            if (lineResolver) {
              const resolve = lineResolver;
              lineResolver = null;
              resolve(line);
            } else {
              pendingLines.push(line);
            }
          }
        });

        const sendRpc = async (payload: Record<string, unknown>): Promise<any> => {
          const linePromise = new Promise<string>((resolve, reject) => {
            if (pendingLines.length > 0) {
              resolve(pendingLines.shift()!);
              return;
            }
            const timer = setTimeout(() => {
              lineResolver = null;
              reject(new Error(`Timed out waiting for host response to ${JSON.stringify(payload)}`));
            }, 15_000);
            lineResolver = (line: string) => {
              clearTimeout(timer);
              resolve(line);
            };
          });
          child.stdin.write(JSON.stringify(payload) + '\n');
          const raw = await linePromise;
          return JSON.parse(raw);
        };

        try {
          // Load v1
          const loadV1 = await sendRpc({
            id: 1,
            cmd: 'load',
            classesDir: v1Classes,
            entryClass: scan.entryPoint!.className,
            entryFunction: scan.entryPoint!.functionName,
          });
          expect(loadV1.ok).toBe(true);
          expect(loadV1.classLoaderId).toBe(1);
          expect(findNodeByTestId(loadV1.scene, 'app-title')?.text).toBe('Counter Demo');
          expect(findNodeByTestId(loadV1.scene, 'counter-label')?.text).toBe('Count v1: 0');
          expect(findNodeByTestId(loadV1.scene, 'logo-img')?.imagePath).toBe('/assets/android/ic_peach.png');
          expect(findNodeByTestId(loadV1.scene, 'items-list')?.type).toBe('ScrollView');

          // Mutate positional state via Button tap
          const tapRes = await sendRpc({
            id: 2,
            cmd: 'input',
            type: 'tap',
            targetId: 'inc-btn',
          });
          expect(tapRes.ok).toBe(true);
          expect(tapRes.handled).toBe(true);
          expect(findNodeByTestId(tapRes.scene, 'counter-label')?.text).toBe('Count v1: 1');

          // Mutate keyed state via TextField text input & Switch tap
          const textRes = await sendRpc({
            id: 3,
            cmd: 'input',
            type: 'text',
            targetId: 'note-input',
            text: 'updated note',
          });
          expect(textRes.ok).toBe(true);
          expect(findNodeByTestId(textRes.scene, 'note-input')?.text).toBe('updated note');

          const switchRes = await sendRpc({
            id: 4,
            cmd: 'input',
            type: 'tap',
            targetId: 'feature-switch',
          });
          expect(switchRes.ok).toBe(true);
          expect(findNodeByTestId(switchRes.scene, 'feature-switch')?.props?.checked).toBe(true);

          // Mutate LazyColumn scroll offset
          const scrollRes = await sendRpc({
            id: 5,
            cmd: 'input',
            type: 'scroll',
            targetId: 'items-list',
            deltaY: 42,
          });
          expect(scrollRes.ok).toBe(true);
          expect(findNodeByTestId(scrollRes.scene, 'items-list')?.scrollOffset).toBe(42);

          // 4. Edit MainScreen.kt to v2 and compile into v2Classes
          writeFile(mainScreenPath, makeSource('HotReloaded v2'));
          const v2Compile = spawnSync(
            'kotlinc',
            ['-cp', hostJar, ...scan.kotlinFiles, rKtPath, '-d', v2Classes],
            { encoding: 'utf8', timeout: 60_000 }
          );
          if (v2Compile.status !== 0) {
            throw new Error(`v2 kotlinc failed:\n${v2Compile.stdout}\n${v2Compile.stderr}`);
          }

          // Hot-swap URLClassLoader to v2 with stateSnapshot
          const loadV2 = await sendRpc({
            id: 6,
            cmd: 'load',
            classesDir: v2Classes,
            entryClass: scan.entryPoint!.className,
            entryFunction: scan.entryPoint!.functionName,
            stateSnapshot: scrollRes.stateSnapshot,
          });
          expect(loadV2.ok).toBe(true);
          expect(loadV2.classLoaderId).toBe(2);
          expect(loadV2.statePreserved).toBe(true);
          expect(findNodeByTestId(loadV2.scene, 'counter-label')?.text).toBe('HotReloaded v2: 1');
          expect(findNodeByTestId(loadV2.scene, 'note-input')?.text).toBe('updated note');
          expect(findNodeByTestId(loadV2.scene, 'feature-switch')?.props?.checked).toBe(true);

          // 5. Structured evaluate error on missing class without crashing host
          const badLoad = await sendRpc({
            id: 7,
            cmd: 'load',
            classesDir: v2Classes,
            entryClass: 'com.example.DoesNotExistKt',
            entryFunction: 'App',
          });
          expect(badLoad.ok).toBe(false);
          expect(badLoad.phase).toBe('evaluate');

          // Host is still alive and can render v2 cleanly
          const recoverRender = await sendRpc({ id: 8, cmd: 'render' });
          expect(recoverRender.ok).toBe(true);
          expect(findNodeByTestId(recoverRender.scene, 'counter-label')?.text).toBe('HotReloaded v2: 1');

          // 6. Clean shutdown
          const shutdownRes = await sendRpc({ id: 9, cmd: 'shutdown' });
          expect(shutdownRes.ok).toBe(true);
          expect(shutdownRes.shutdown).toBe(true);

          const exitCode = await new Promise<number | null>((resolve) => {
            if (child.exitCode !== null) resolve(child.exitCode);
            else child.once('exit', (code) => resolve(code));
          });
          expect(exitCode).toBe(0);
        } finally {
          if (child.exitCode === null) {
            child.kill('SIGKILL');
          }
        }
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    },
    90_000
  );
});
