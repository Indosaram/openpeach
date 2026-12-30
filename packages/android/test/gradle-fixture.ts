import { expect } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { resolveAndroidSdk } from '../src/gradle-build.ts';
import { runCommandAsync } from '../src/jvm-worker.ts';

const sdk = resolveAndroidSdk();
export const canBuildAndroid = Boolean(sdk && Bun.which('gradle'));
export const canBuildNative = Boolean(canBuildAndroid && fs.existsSync(path.join(sdk ?? '', 'ndk')) && Bun.which('cmake'));
/** A machine that never built an Android app downloads Gradle, the plugin and the framework first. */
export const BUILD_MS = 15 * 60_000;
/** Ends a wait for words that never come, so the test can name them. */
const WORDS_MS = 5 * 60_000;

const SETTINGS: Record<string, string> = {
  'settings.gradle.kts': `pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }
dependencyResolutionManagement { repositories { google(); mavenCentral() } }
rootProject.name = "fixture"
include(":app")
`,
  // One Gradle process that ends with the build, so the test leaves no daemon behind.
  'gradle.properties': 'org.gradle.daemon=false\nandroid.useAndroidX=true\n',
};

/** Writes an app project with its own Gradle wrapper under `root` and returns its directory. */
export async function writeGradleProject(root: string, files: Record<string, string>): Promise<string> {
  const wrapper = path.join(root, 'wrapper');
  fs.mkdirSync(wrapper);
  fs.writeFileSync(path.join(wrapper, 'settings.gradle'), '');
  const wrapped = await runCommandAsync(
    'gradle', ['--no-daemon', 'wrapper', '--gradle-version', '8.14.3', '--no-validate-url'], BUILD_MS, { cwd: wrapper }
  );
  expect(wrapped.exitCode).toBe(0);
  const project = path.join(root, 'project');
  for (const [file, content] of Object.entries({ ...SETTINGS, ...files })) {
    fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    fs.writeFileSync(path.join(project, file), content);
  }
  fs.cpSync(path.join(wrapper, 'gradle'), path.join(project, 'gradle'), { recursive: true });
  fs.cpSync(path.join(wrapper, 'gradlew'), path.join(project, 'gradlew'));
  return project;
}

/** Reads an adapter's event stream until its frames said every one of `words`. */
export async function waitForWords(
  events: ReadableStreamDefaultReader<string>, seen: { text: string }, ...words: string[]
): Promise<void> {
  const missing = () => words.filter((word) => !seen.text.includes(word));
  const limit = setTimeout(() => void events.cancel(), WORDS_MS);
  while (missing().length > 0) {
    const { value, done } = await events.read();
    if (done) throw new Error(`the stream ended before ${missing().join(', ')}`);
    seen.text += value;
  }
  clearTimeout(limit);
}

/** Reads an adapter's event stream until a frame shows what `check` looks for. A page's words can come before its picture. */
export async function waitForPicture(
  events: ReadableStreamDefaultReader<string>, seen: { text: string }, check: () => Promise<boolean>
): Promise<void> {
  const limit = setTimeout(() => void events.cancel(), WORDS_MS);
  while (!(await check())) {
    const { value, done } = await events.read();
    if (done) break;
    seen.text += value;
  }
  clearTimeout(limit);
}
