import { describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AndroidFrame } from '../src/framework-host.ts';
import { ANDROID_STAGE_PREFIX, AndroidGradleAdapter } from '../src/gradle-adapter.ts';
import { scanAndroidProject } from '../src/project-scanner.ts';

const PIXEL_1_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const PIXEL_2_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

describe('AndroidGradleAdapter frame PNG & project scan caching', () => {
  test('GET /frame.png returns byte-identical PNG while decoding base64 only once per show(frame)', async () => {
    const dir = makeTempDir('openpeach-frame-cache-');
    try {
      const adapter = new AndroidGradleAdapter(dir);
      const url = `http://127.0.0.1${ANDROID_STAGE_PREFIX}/frame.png`;

      const initial = await adapter.handleHttp(new Request(url), `${ANDROID_STAGE_PREFIX}/frame.png`);
      expect(initial?.status).toBe(404);

      const originalFrom = Buffer.from;
      let base64Decodes = 0;
      const spy = spyOn(Buffer, 'from').mockImplementation(((...args: unknown[]) => {
        if (args[1] === 'base64') base64Decodes += 1;
        return (originalFrom as (...a: unknown[]) => Buffer)(...args);
      }) as typeof Buffer.from);

      try {
        const frame1: AndroidFrame = { png: PIXEL_1_B64, width: 1, height: 1, nodes: [] };
        (adapter as unknown as { show(frame: AndroidFrame): void }).show(frame1);
        expect(base64Decodes).toBe(1);

        const expected1 = new Uint8Array(originalFrom(PIXEL_1_B64, 'base64'));
        for (let i = 0; i < 10; i += 1) {
          const res = await adapter.handleHttp(new Request(url), `${ANDROID_STAGE_PREFIX}/frame.png`);
          expect(res?.status).toBe(200);
          expect(res?.headers.get('Content-Type')).toBe('image/png');
          const body = new Uint8Array(await res!.arrayBuffer());
          expect(body).toEqual(expected1);
        }
        // Zero additional base64 decodes across all 10 GET /frame.png requests
        expect(base64Decodes).toBe(1);

        // Updating the frame decodes the new PNG once and serves the new bytes
        const frame2: AndroidFrame = { png: PIXEL_2_B64, width: 1, height: 1, nodes: [] };
        (adapter as unknown as { show(frame: AndroidFrame): void }).show(frame2);
        expect(base64Decodes).toBe(2);

        const expected2 = new Uint8Array(originalFrom(PIXEL_2_B64, 'base64'));
        const res2 = await adapter.handleHttp(new Request(url), `${ANDROID_STAGE_PREFIX}/frame.png`);
        expect(res2?.status).toBe(200);
        expect(new Uint8Array(await res2!.arrayBuffer())).toEqual(expected2);
        expect(base64Decodes).toBe(2);
      } finally {
        spy.mockRestore();
      }

      await adapter.stop();
      const afterStop = await adapter.handleHttp(new Request(url), `${ANDROID_STAGE_PREFIX}/frame.png`);
      expect(afterStop?.status).toBe(404);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('getRunConfig() caches project scan results and invalidates on rebuild() and stop()', async () => {
    const dir = makeTempDir('openpeach-runconfig-cache-');
    try {
      const settingsPath = path.join(dir, 'settings.gradle.kts');
      writeFile(settingsPath, 'rootProject.name = "InitialApp"\n');
      writeFile(path.join(dir, 'app', 'build.gradle.kts'), 'android { namespace = "com.example.initial" }\n');
      writeFile(
        path.join(dir, 'app', 'src', 'main', 'java', 'com', 'example', 'Main.kt'),
        'package com.example.initial\n@Composable\nfun App() {}\n'
      );

      const adapter = new AndroidGradleAdapter(dir);
      const first = adapter.getRunConfig();
      expect(first['appName']).toBe('InitialApp');
      expect(first['packageName']).toBe('com.example.initial');

      // Mutate project files on disk; cached getRunConfig() should not re-scan
      writeFile(settingsPath, 'rootProject.name = "RenamedApp"\n');
      const readdirSpy = spyOn(fs, 'readdirSync');
      try {
        const cached = adapter.getRunConfig();
        expect(cached['appName']).toBe('InitialApp');
        expect(readdirSpy).not.toHaveBeenCalled();
      } finally {
        readdirSpy.mockRestore();
      }

      // stop() invalidates the cached project metadata
      await adapter.stop();
      const afterStop = adapter.getRunConfig();
      expect(afterStop['appName']).toBe('RenamedApp');

      // rebuild() also invalidates the cached project metadata immediately
      writeFile(settingsPath, 'rootProject.name = "RebuiltApp"\n');
      // Running controller is already aborted after stop(), so rebuild() clears cache and exits cleanly
      await adapter.rebuild('settings.gradle.kts');
      const afterRebuild = adapter.getRunConfig();
      expect(afterRebuild['appName']).toBe('RebuiltApp');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('scanAndroidProject() skips redundant @Composable reads and reads each .kt file at most once', () => {
    const gradleDir = makeTempDir('openpeach-scanner-gradle-');
    const standaloneDir = makeTempDir('openpeach-scanner-standalone-');
    try {
      // Case 1: Gradle project without namespace in gradle/manifest so inferPackageName falls back to .kt files
      writeFile(path.join(gradleDir, 'build.gradle.kts'), '// gradle marker without namespace\n');
      for (let i = 0; i < 10; i += 1) {
        writeFile(
          path.join(gradleDir, 'src', 'main', 'kotlin', `Helper${i}.kt`),
          `package com.example.cached\nfun helper${i}() = ${i}\n`
        );
      }
      writeFile(
        path.join(gradleDir, 'src', 'main', 'kotlin', 'ZApp.kt'),
        'package com.example.cached\n@Composable\nfun App() {}\n'
      );

      const gradleReadCounts = new Map<string, number>();
      const origRead = fs.readFileSync;
      const readSpy = spyOn(fs, 'readFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
        if (typeof p === 'string' && p.endsWith('.kt')) {
          gradleReadCounts.set(p, (gradleReadCounts.get(p) ?? 0) + 1);
        }
        return (origRead as (...a: unknown[]) => unknown)(p, ...rest);
      }) as typeof fs.readFileSync);

      try {
        const scan = scanAndroidProject(gradleDir);
        expect(scan).not.toBeNull();
        expect(scan!.isGradleProject).toBe(true);
        expect(scan!.packageName).toBe('com.example.cached');
        expect(scan!.entryPoint?.functionName).toBe('App');
        for (const [file, count] of gradleReadCounts) {
          expect(count, `${file} should be read at most once`).toBe(1);
        }

        // Case 2: Standalone Compose project (no gradle/manifest marker) still reads each .kt file at most once
        gradleReadCounts.clear();
        writeFile(
          path.join(standaloneDir, 'AHelper.kt'),
          'package com.example.standalone\nfun helper() = 1\n'
        );
        writeFile(
          path.join(standaloneDir, 'MainScreen.kt'),
          'package com.example.standalone\n@Composable\nfun MainScreen() {}\n'
        );
        const standaloneScan = scanAndroidProject(standaloneDir);
        expect(standaloneScan).not.toBeNull();
        expect(standaloneScan!.isGradleProject).toBe(false);
        expect(standaloneScan!.packageName).toBe('com.example.standalone');
        expect(standaloneScan!.entryPoint?.functionName).toBe('MainScreen');
        for (const [file, count] of gradleReadCounts) {
          expect(count, `${file} should be read at most once`).toBe(1);
        }
      } finally {
        readSpy.mockRestore();
      }
    } finally {
      fs.rmSync(gradleDir, { recursive: true, force: true });
      fs.rmSync(standaloneDir, { recursive: true, force: true });
    }
  });

  test('scanAndroidProject() stays fast on a 5,000 .kt file Gradle project', () => {
    const dir = makeTempDir('openpeach-scanner-5k-');
    try {
      writeFile(path.join(dir, 'build.gradle.kts'), 'android { namespace = "com.example.large" }\n');
      const baseSrc = path.join(dir, 'app', 'src', 'main', 'kotlin', 'com', 'example', 'large');
      for (let b = 0; b < 50; b += 1) {
        const bucketDir = path.join(baseSrc, `pkg${b}`);
        fs.mkdirSync(bucketDir, { recursive: true });
        for (let i = 0; i < 100; i += 1) {
          fs.writeFileSync(
            path.join(bucketDir, `Model${i}.kt`),
            `package com.example.large.pkg${b}\ndata class Model${i}(val id: Int)\n`,
            'utf8'
          );
        }
      }
      writeFile(path.join(baseSrc, 'MainApp.kt'), 'package com.example.large\n@Composable\nfun App() {}\n');

      const startedAt = performance.now();
      const scan = scanAndroidProject(dir);
      const elapsedMs = performance.now() - startedAt;

      expect(scan).not.toBeNull();
      expect(scan!.kotlinFiles.length).toBe(5001);
      expect(scan!.entryPoint?.functionName).toBe('App');
      expect(scan!.packageName).toBe('com.example.large');
      expect(elapsedMs).toBeLessThan(5_000);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
