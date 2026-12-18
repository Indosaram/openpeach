import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AndroidJvmWorker,
  computeKotlinRuntimeHash,
  ensureRuntimeHostJar,
  parseKotlincDiagnostics,
} from '../src/jvm-worker.ts';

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

const sharedCacheRoot = makeTempDir('openpeach-android-jvm-cache-');

afterAll(() => {
  fs.rmSync(sharedCacheRoot, { recursive: true, force: true });
});

describe('Android JVM Worker & Incremental kotlinc Compiler Bridge', () => {
  test('parseKotlincDiagnostics extracts file, line, column, severity, message, and phase: compile', () => {
    const sampleStderr = [
      '/tmp/app/MainScreen.kt:14:9: error: unresolved reference: unknownSymbol',
      '        unknownSymbol()',
      '        ^',
      '/tmp/app/Theme.kt:3:1: warning: parameter is never used',
      '/tmp/app/Other.kt:22: error: expecting a top level declaration',
      'error: source file or directory not found: Missing.kt',
    ].join('\n');

    const diags = parseKotlincDiagnostics(sampleStderr);
    expect(diags.length).toBe(4);
    expect(diags[0]).toEqual({
      file: '/tmp/app/MainScreen.kt',
      line: 14,
      column: 9,
      severity: 'error',
      message: 'unresolved reference: unknownSymbol',
      phase: 'compile',
    });
    expect(diags[1]).toEqual({
      file: '/tmp/app/Theme.kt',
      line: 3,
      column: 1,
      severity: 'warning',
      message: 'parameter is never used',
      phase: 'compile',
    });
    expect(diags[2]).toEqual({
      file: '/tmp/app/Other.kt',
      line: 22,
      column: 1,
      severity: 'error',
      message: 'expecting a top level declaration',
      phase: 'compile',
    });
    expect(diags[3]).toEqual({
      file: '',
      line: 0,
      column: 0,
      severity: 'error',
      message: 'source file or directory not found: Missing.kt',
      phase: 'compile',
    });
  });

  test('computeKotlinRuntimeHash is deterministic and rejects cacheRoot inside user projectDir', () => {
    const h1 = computeKotlinRuntimeHash();
    const h2 = computeKotlinRuntimeHash();
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{16}$/);

    const projectDir = makeTempDir('openpeach-android-guardrail-');
    try {
      expect(
        () =>
          new AndroidJvmWorker({
            projectDir,
            cacheRoot: path.join(projectDir, '.omo', 'build-cache'),
          })
      ).toThrow(/Refusing to write Android build cache inside user project directory/);
    } finally {
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
  });

  test(
    'precompiles and caches runtime-host-<hash>.jar across calls',
    async () => {
      const first = await ensureRuntimeHostJar({ cacheRoot: sharedCacheRoot });
      expect(first.cached).toBe(false);
      expect(fs.existsSync(first.jarPath)).toBe(true);
      expect(path.basename(first.jarPath)).toBe(`runtime-host-${first.hash}.jar`);
      expect(fs.statSync(first.jarPath).size).toBeGreaterThan(0);

      const second = await ensureRuntimeHostJar({ cacheRoot: sharedCacheRoot });
      expect(second.cached).toBe(true);
      expect(second.compileMs).toBe(0);
      expect(second.jarPath).toBe(first.jarPath);
      expect(second.hash).toBe(first.hash);
    },
    90_000
  );

  test(
    'initial compile + render, interactive tap/text/scroll, state-preserving hot-swap, compile-error recovery, crash recovery, pruning, and clean shutdown',
    async () => {
      const projectDir = makeTempDir('openpeach-android-live-');
      const mainScreenPath = path.join(
        projectDir,
        'app',
        'src',
        'main',
        'java',
        'com',
        'example',
        'counter',
        'MainScreen.kt'
      );
      const labelsPath = path.join(
        projectDir,
        'app',
        'src',
        'main',
        'java',
        'com',
        'example',
        'counter',
        'Labels.kt'
      );

      writeFile(path.join(projectDir, 'settings.gradle.kts'), 'rootProject.name = "LiveCounter"\n');
      writeFile(
        path.join(projectDir, 'app', 'build.gradle.kts'),
        'android {\n  namespace = "com.example.counter"\n}\n'
      );
      writeFile(
        path.join(projectDir, 'app', 'src', 'main', 'res', 'values', 'strings.xml'),
        '<resources>\n  <string name="app_name">Live Counter</string>\n</resources>\n'
      );
      writeFile(
        path.join(projectDir, 'app', 'src', 'main', 'res', 'drawable-xhdpi', 'ic_peach.png'),
        'png-placeholder'
      );
      writeFile(
        labelsPath,
        'package com.example.counter\n\nconst val BUTTON_LABEL = "Tap Me"\n'
      );

      const makeMainScreen = (bannerText: string) => `package com.example.counter

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp

@Composable
fun App() {
    var count by remember { mutableStateOf(0) }
    var note by remember("note") { mutableStateOf("initial") }
    var enabled by remember("toggle") { mutableStateOf(false) }

    Column(modifier = Modifier.padding(16.dp).testTag("root-col")) {
        Text(text = stringResource(R.string.app_name), modifier = Modifier.testTag("app-title"))
        Text(text = "${bannerText}: $count", modifier = Modifier.testTag("counter-label"))
        Image(
            painter = painterResource(R.drawable.ic_peach),
            contentDescription = "Peach",
            modifier = Modifier.size(48.dp).testTag("logo-img")
        )
        Button(
            onClick = { count += 1 },
            modifier = Modifier.testTag("inc-btn")
        ) {
            Text(text = BUTTON_LABEL)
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
            items(listOf("Alpha", "Beta", "Gamma")) { item ->
                Text(text = item)
            }
        }
    }
}
`;

      writeFile(mainScreenPath, makeMainScreen('Banner v1'));
      const initialProjectFiles = listAllRelativeFiles(projectDir);

      const worker = new AndroidJvmWorker({
        projectDir,
        cacheRoot: sharedCacheRoot,
      });

      try {
        // 1. Initial compile + render
        const v1 = await worker.compileAndReload('MainScreen.kt');
        expect(v1.ok).toBe(true);
        if (!v1.ok) throw new Error(v1.error);
        expect(v1.version).toBe(1);
        expect(v1.classLoaderId).toBe(1);
        expect(findNodeByTestId(v1.scene, 'app-title')?.text).toBe('Live Counter');
        expect(findNodeByTestId(v1.scene, 'counter-label')?.text).toBe('Banner v1: 0');
        expect(findNodeByTestId(v1.scene, 'logo-img')?.imagePath).toBe('/assets/android/ic_peach.png');
        const initialPid = worker.getWorkerPid();
        expect(initialPid).not.toBeNull();

        // 2. Dispatch tap, text, switch, and scroll inputs
        const tap1 = await worker.dispatchInput({ type: 'tap', targetId: 'inc-btn' });
        expect(tap1.ok).toBe(true);
        if (!tap1.ok) throw new Error(tap1.error);
        expect(tap1.handled).toBe(true);
        expect(findNodeByTestId(tap1.scene, 'counter-label')?.text).toBe('Banner v1: 1');

        const text1 = await worker.dispatchInput({
          type: 'text',
          targetId: 'note-input',
          text: 'hot-swap-state',
        });
        expect(text1.ok).toBe(true);
        if (!text1.ok) throw new Error(text1.error);
        expect(findNodeByTestId(text1.scene, 'note-input')?.text).toBe('hot-swap-state');

        const switch1 = await worker.dispatchInput({ type: 'tap', targetId: 'feature-switch' });
        expect(switch1.ok).toBe(true);
        if (!switch1.ok) throw new Error(switch1.error);
        expect(findNodeByTestId(switch1.scene, 'feature-switch')?.props?.checked).toBe(true);

        const scroll1 = await worker.dispatchInput({
          type: 'scroll',
          targetId: 'items-list',
          deltaY: 64,
        });
        expect(scroll1.ok).toBe(true);
        if (!scroll1.ok) throw new Error(scroll1.error);
        expect(findNodeByTestId(scroll1.scene, 'items-list')?.scrollOffset).toBe(64);

        // 3. Edit MainScreen.kt -> incremental recompile + URLClassLoader hot-swap preserving state
        writeFile(mainScreenPath, makeMainScreen('HotReloaded v2'));
        const v2 = await worker.compileAndReload('MainScreen.kt');
        expect(v2.ok).toBe(true);
        if (!v2.ok) throw new Error(v2.error);
        expect(v2.version).toBe(2);
        expect(v2.classLoaderId).toBe(2);
        expect(v2.statePreserved).toBe(true);
        expect(worker.getWorkerPid()).toBe(initialPid);
        expect(findNodeByTestId(v2.scene, 'counter-label')?.text).toBe('HotReloaded v2: 1');
        expect(findNodeByTestId(v2.scene, 'note-input')?.text).toBe('hot-swap-state');
        expect(findNodeByTestId(v2.scene, 'feature-switch')?.props?.checked).toBe(true);

        // 4. Inject Kotlin syntax error -> structured compile diagnostic while preserving live JVM + state
        writeFile(
          mainScreenPath,
          'package com.example.counter\n\n@Composable\nfun App() {\n    val broken: Int = "not-an-int"\n}\n'
        );
        const broken = await worker.compileAndReload('MainScreen.kt');
        expect(broken.ok).toBe(false);
        if (broken.ok) throw new Error('Expected compile failure');
        expect(broken.phase).toBe('compile');
        expect(broken.diagnostics && broken.diagnostics.length > 0).toBe(true);
        expect(broken.file?.endsWith('MainScreen.kt')).toBe(true);
        expect((broken.line ?? 0) > 0).toBe(true);
        expect((broken.column ?? 0) > 0).toBe(true);

        // Persistent JVM worker stays alive with v2 classes & state intact
        expect(worker.isRunning()).toBe(true);
        expect(worker.getWorkerPid()).toBe(initialPid);
        const tapDuringError = await worker.dispatchInput({ type: 'tap', targetId: 'inc-btn' });
        expect(tapDuringError.ok).toBe(true);
        if (!tapDuringError.ok) throw new Error(tapDuringError.error);
        expect(findNodeByTestId(tapDuringError.scene, 'counter-label')?.text).toBe('HotReloaded v2: 2');

        // 5. Fix Kotlin source -> immediate recovery preserving counter == 2
        writeFile(mainScreenPath, makeMainScreen('Recovered v4'));
        const recovered = await worker.compileAndReload('MainScreen.kt');
        expect(recovered.ok).toBe(true);
        if (!recovered.ok) throw new Error(recovered.error);
        expect(recovered.statePreserved).toBe(true);
        expect(findNodeByTestId(recovered.scene, 'counter-label')?.text).toBe('Recovered v4: 2');
        expect(findNodeByTestId(recovered.scene, 'note-input')?.text).toBe('hot-swap-state');

        // Older v1 directory should have been pruned automatically
        const v1Dir = path.join(worker.getProjectCacheDir(), 'v1');
        expect(fs.existsSync(v1Dir)).toBe(false);

        // 6. Automatic crash recovery: kill JVM externally and verify next input respawns & restores state
        const pidBeforeCrash = worker.getWorkerPid()!;
        process.kill(pidBeforeCrash, 'SIGKILL');
        // Wait for process exit event to propagate
        for (let i = 0; i < 40 && worker.isRunning(); i++) {
          await new Promise((r) => setTimeout(r, 50));
        }
        expect(worker.isRunning()).toBe(false);

        const afterCrashTap = await worker.dispatchInput({ type: 'tap', targetId: 'inc-btn' });
        expect(afterCrashTap.ok).toBe(true);
        if (!afterCrashTap.ok) throw new Error(afterCrashTap.error);
        expect(findNodeByTestId(afterCrashTap.scene, 'counter-label')?.text).toBe('Recovered v4: 3');
        const pidAfterCrash = worker.getWorkerPid();
        expect(pidAfterCrash).not.toBeNull();
        expect(pidAfterCrash).not.toBe(pidBeforeCrash);

        // 7. Zero mutation of user project directory
        const finalProjectFiles = listAllRelativeFiles(projectDir);
        expect(finalProjectFiles).toEqual(initialProjectFiles);

        // 8. Clean POSIX process-group shutdown with zero leaked java processes
        await worker.stop();
        expect(worker.isRunning()).toBe(false);
        expect(worker.getWorkerPid()).toBeNull();
        expect(isProcessAlive(pidAfterCrash!)).toBe(false);
      } finally {
        await worker.stop();
        fs.rmSync(projectDir, { recursive: true, force: true });
      }
    },
    120_000
  );
});
