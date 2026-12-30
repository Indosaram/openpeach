import { afterAll, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isGradleSource, SourceWatcher } from '../src/gradle-watch.ts';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-gradle-watch-')));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

test('knows every file that is part of the running app', () => {
  for (const file of [
    'app/src/main/java/dev/Start.java', 'app/src/debug/kotlin/Main.kt', 'app/src/main/cpp/jni.c', 'app/src/main/res/layout/start.xml',
    'app/src/main/AndroidManifest.xml', 'app/src/main/assets/page.html', 'gradle/libs.versions.toml', 'app/build.gradle.kts', 'gradle.properties',
  ]) expect([file, isGradleSource(file)]).toEqual([file, true]);
  for (const file of [
    'app/build/generated/src/main/R.java', 'app/src/test/java/StartTest.java', 'app/src/androidTest/java/T.java', 'app/.cxx/CMakeLists.txt',
    '.gradle/8.14/checksums.lock', 'app/src/main/java/.Start.java.swp', 'app/src/main/java/Start.java~', 'README.md', '.idea/workspace.xml',
  ]) expect([file, isGradleSource(file)]).toEqual([file, false]);
});

test('tells of a change in the project and in the folders a build named, once per content', async () => {
  const project = path.join(root, 'android');
  const crate = path.join(root, 'crate/src');
  const source = path.join(project, 'app/src/main/java/Start.java');
  const rust = path.join(crate, 'lib.rs');
  for (const file of [source, rust]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'one');
  }
  const told: string[] = [];
  let awaited = { name: '', heard: Promise.withResolvers<void>() };
  const watcher = new SourceWatcher(project, (files) => {
    told.push(...files);
    if (files.includes(awaited.name)) awaited.heard.resolve();
  });
  // A system can still report the files' creation, so each change waits for its own name.
  const change = async (file: string, content: string) => {
    awaited = { name: path.relative(project, file), heard: Promise.withResolvers<void>() };
    fs.writeFileSync(file, content);
    await awaited.heard.promise;
  };
  watcher.follow([crate, path.join(root, 'missing')]);
  await change(source, 'two');
  await change(rust, 'two');
  // Written again as it was, as a build does with a source it generates, and then changed.
  const before = told.length;
  fs.writeFileSync(rust, 'two');
  await change(source, 'three');
  expect(told.slice(before)).toEqual(['app/src/main/java/Start.java']);
  watcher.close();
});
