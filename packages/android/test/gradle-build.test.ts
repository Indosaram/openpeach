import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AndroidProjectAdapter, createAndroidProjectAdapter } from '../src/adapter.ts';
import { hostDeviceFor } from '../src/framework-host.ts';
import { AndroidGradleAdapter } from '../src/gradle-adapter.ts';
import { frameworkApiFor, isGradleApplication, parseGradleDiagnostics, requiredJdk } from '../src/gradle-build.ts';
import { parseIntentExtras } from '../src/intent-extras.ts';
import { resolveDevicePreset } from '../../core/src/device-presets.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-gradle-build-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function project(name: string, files: Record<string, string>): string {
  const dir = path.join(root, name);
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
  return dir;
}

describe('choosing how an Android project runs', () => {
  const plugin = 'plugins { id("com.android.application") }';
  const app = 'package a\n@Composable fun App() {}';

  test('an app with its own wrapper runs from its Gradle build', () => {
    const dir = project('wrapped', { gradlew: '', 'app/build.gradle.kts': plugin, 'app/src/main/java/App.kt': app });
    expect(isGradleApplication(dir)).toBe(true);
    expect(createAndroidProjectAdapter(dir)).toBeInstanceOf(AndroidGradleAdapter);
  });

  test('version catalog aliases count', () => {
    const dir = project('catalog', { gradlew: '', 'app/build.gradle.kts': 'plugins { alias(libs.plugins.android.application) }' });
    expect(isGradleApplication(dir)).toBe(true);
  });

  test('sources without a wrapper, and libraries, keep the shim runtime', () => {
    const bare = project('bare', { 'app/build.gradle.kts': plugin, 'app/src/main/java/App.kt': app });
    expect(createAndroidProjectAdapter(bare)).toBeInstanceOf(AndroidProjectAdapter);
    expect(isGradleApplication(project('library', { gradlew: '', 'lib/build.gradle': "id 'com.android.library'" }))).toBe(false);
  });
});

describe('intent extras', () => {
  test('reads am start words and keeps their types', () => {
    expect(parseIntentExtras(['--es', 'Screen', 'two words', '--ez', 'Fast', 'true', '--ei', 'Count', '-2', '--el', 'Id', '9007199254740993', '--ef', 'Scale', '2.0'])).toEqual({
      Screen: { type: 'string', value: 'two words' },
      Fast: { type: 'boolean', value: true },
      Count: { type: 'int', value: -2 },
      Id: { type: 'long', value: '9007199254740993' },
      Scale: { type: 'float', value: 2 },
    });
  });

  test('keeps what an int and a long can hold, and any name', () => {
    const read = parseIntentExtras(['--ei', 'Low', '-2147483648', '--el', 'High', '9223372036854775807', '--ez', '__proto__', 'true']);
    expect(Object.entries(read)).toEqual([
      ['Low', { type: 'int', value: -2147483648 }], ['High', { type: 'long', value: '9223372036854775807' }], ['__proto__', { type: 'boolean', value: true }],
    ]);
    expect(() => parseIntentExtras(['--ei', 'Count', '2147483648'])).toThrow('--ei Count has 32 bits, too few for 2147483648');
    expect(() => parseIntentExtras(['--el', 'Id', '-9223372036854775809'])).toThrow('--el Id has 64 bits');
  });

  test.each([[['--es', 'Screen']], [['--ez', 'Fast', 'yes']], [['--ei', 'Count', '1.5']], [['--ef', 'Scale', '']], [['--eu', 'Link', 'a:b']]])(
    'refuses %j', (words) => {
      expect(() => parseIntentExtras(words)).toThrow();
    }
  );

  test('an unknown flag is named, with the ones there are', () => {
    expect(() => parseIntentExtras(['--activity-clear-task'])).toThrow('--activity-clear-task is no intent extra. Use --es, --ez, --ei, --el, --ef');
  });
});

test('finds Kotlin and Java errors in Gradle output', () => {
  const output = [
    '> Task :app:compileDebugKotlin FAILED',
    "e: file:///work/My%20App/Main.kt:12:5 Unresolved reference 'json'.",
    'w: file:///work/Main.kt:1:1 unused',
    '/work/Old.java:20: error: cannot find symbol',
    'e: file:///work/100%/Main.kt:3:7 Expecting an expression',
  ].join('\n');
  expect(parseGradleDiagnostics(output).map(({ file, line, column, message }) => ({ file, line, column, message }))).toEqual([
    { file: '/work/My App/Main.kt', line: 12, column: 5, message: "Unresolved reference 'json'." },
    { file: '/work/Old.java', line: 20, column: 1, message: 'cannot find symbol' },
    { file: '/work/100%/Main.kt', line: 3, column: 7, message: 'Expecting an expression' },
  ]);
});

test('runs the framework of the device, or the oldest one the app installs on', () => {
  expect(frameworkApiFor('15', 28)).toBe(35);
  expect(frameworkApiFor('13', 34)).toBe(34);
  expect(() => frameworkApiFor('3', null)).toThrow();
  expect(requiredJdk(35)).toBe(17);
  expect(requiredJdk(36)).toBe(21);
});

test('gives the host the exact pixels and insets of a preset', () => {
  const device = resolveDevicePreset('pixel-9');
  const host = hostDeviceFor(device, { dark: false, fontScale: 1.2 });
  expect(host.qualifiers).toBe('sw411dp-w411dp-h923dp-port-notnight-420dpi');
  expect(host.fontScale).toBe(1.2);
  expect(hostDeviceFor(device, { dark: true, fontScale: 1 }).qualifiers).toBe('sw411dp-w411dp-h923dp-port-night-420dpi');
  expect([host.widthPx, host.heightPx]).toEqual([device.physicalWidth, device.physicalHeight]);
  expect(host.topInsetPx).toBe(Math.round(device.safeArea.top * device.scale));
});
