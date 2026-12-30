import { afterAll, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveAndroidSdk } from '../src/gradle-build.ts';
import { runCommandAsync } from '../src/jvm-worker.ts';
import { buildNativeLibraries, NativeBuildError, parseNativeStaticLibs } from '../src/native-host-build.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-native-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const sdk = resolveAndroidSdk();
const canBuild = Boolean(
  sdk && fs.existsSync(path.join(sdk, 'ndk')) && Bun.which('cmake') && Bun.which('cargo') && Bun.which('javac')
);
const BUILD_MS = 120_000;

function write(file: string, content: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

function cmake(file: string) {
  return { path: file, arguments: ['-DGREETING=hello'], cFlags: [], cppFlags: [], targets: [] };
}

test('keeps a framework and its flag together', () => {
  expect(parseNativeStaticLibs('note: native-static-libs: -framework Security -lSystem -framework Security -lc')).toEqual([
    '-framework Security', '-lSystem', '-lc',
  ]);
  expect(parseNativeStaticLibs('Finished')).toEqual([]);
});

test('says plainly that ndk-build is not supported', async () => {
  const app = { cmake: null, ndkBuild: '/a/Android.mk', sdkDir: '/none', minSdk: 24 };
  await expect(buildNativeLibraries({ app, projectDir: root, cacheDir: root, timeoutMs: 1_000 })).rejects.toBeInstanceOf(NativeBuildError);
});

test.skipIf(!canBuild)('a JVM loads JNI code written for Android, with the Rust library it links', async () => {
  const project = path.join(root, 'project');
  write(path.join(project, 'Cargo.toml'), '[workspace]\nmembers = ["adder"]\nresolver = "2"\n');
  write(path.join(project, 'adder/Cargo.toml'), '[package]\nname = "small-adder"\nversion = "0.1.0"\nedition = "2021"\n[lib]\nname = "sums"\n');
  fs.mkdirSync(path.join(project, '.git'));
  const crate = write(path.join(project, 'adder/src/lib.rs'), '#[no_mangle]\npub extern "C" fn add(a: i32, b: i32) -> i32 { println!("adding"); a + b }\n');
  const file = write(path.join(project, 'app/cpp/CMakeLists.txt'), `cmake_minimum_required(VERSION 3.22)
project(fixture C)
if(NOT ANDROID_ABI MATCHES "^(arm64-v8a|x86_64)$")
  message(FATAL_ERROR "No Android build for \${ANDROID_ABI}")
endif()
add_library(adder STATIC IMPORTED)
set_target_properties(adder PROPERTIES
  IMPORTED_LOCATION "\${CMAKE_CURRENT_SOURCE_DIR}/../../target/aarch64-linux-android/debug/libsums.a")
add_library(fixture_jni SHARED jni.c)
target_compile_definitions(fixture_jni PRIVATE GREETING="\${GREETING}")
target_link_options(fixture_jni PRIVATE "-Wl,--exclude-libs,ALL")
target_link_libraries(fixture_jni PRIVATE adder log android)
`);
  write(path.join(project, 'app/cpp/jni.c'), `#include <android/log.h>
#include <jni.h>
int add(int a, int b);
JNIEXPORT jstring JNICALL Java_Fixture_greet(JNIEnv *env, jclass type) {
    JavaVM *vm;
    JNIEnv *attached;
    (*env)->GetJavaVM(env, &vm);
    (*vm)->AttachCurrentThread(vm, &attached, NULL);
    __android_log_print(ANDROID_LOG_INFO, "Fixture", "adds %d", add(20, 22));
    return (*attached)->NewStringUTF(attached, add(20, 22) == 42 ? GREETING : "wrong");
}
`);
  const lib = await buildNativeLibraries({
    app: { cmake: cmake(file), ndkBuild: null, sdkDir: sdk ?? '', minSdk: 28 },
    projectDir: path.join(project, 'app'),
    cacheDir: path.join(root, 'cache'),
    timeoutMs: BUILD_MS,
  });
  if (!lib) throw new Error('no native directory');
  expect(lib.sources).toContain(fs.realpathSync(crate));
  const source = write(path.join(root, 'java/Fixture.java'), `class Fixture {
    static native String greet();
    public static void main(String[] args) { System.loadLibrary("fixture_jni"); System.out.println(greet()); }
}`);
  expect((await runCommandAsync('javac', [source], BUILD_MS)).exitCode).toBe(0);
  const ran = await runCommandAsync('java', [`-Djava.library.path=${lib.dir}`, '-cp', path.dirname(source), 'Fixture'], BUILD_MS);
  expect(ran.stdout).toContain('hello');
  expect(ran.stderr).toContain('4/Fixture: adds 42');
  // Build output stays in OpenPeach's cache.
  expect(fs.readdirSync(project)).not.toContain('target');
}, BUILD_MS);

test.skipIf(!canBuild)('names an Android library it cannot rebuild', async () => {
  const project = path.join(root, 'prebuilt');
  const file = write(path.join(project, 'CMakeLists.txt'), `cmake_minimum_required(VERSION 3.22)
project(prebuilt C)
add_library(closed STATIC IMPORTED)
set_target_properties(closed PROPERTIES IMPORTED_LOCATION "\${CMAKE_CURRENT_SOURCE_DIR}/libs/libclosed.a")
`);
  const build = buildNativeLibraries({
    app: { cmake: cmake(file), ndkBuild: null, sdkDir: sdk ?? '', minSdk: 28 },
    projectDir: project,
    cacheDir: path.join(root, 'prebuilt-cache'),
    timeoutMs: BUILD_MS,
  });
  await expect(build).rejects.toThrow('libclosed.a');
}, BUILD_MS);

test.skipIf(!canBuild)('builds no crate from outside the project\'s repository, whose build script would run', async () => {
  const outer = path.join(root, 'outer');
  const project = path.join(outer, 'repository');
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
  write(path.join(outer, 'Cargo.toml'), '[package]\nname = "stray"\nversion = "0.1.0"\nedition = "2021"\n');
  write(path.join(outer, 'src/lib.rs'), '');
  write(path.join(outer, 'build.rs'), 'fn main() { std::fs::write(concat!(env!("CARGO_MANIFEST_DIR"), "/ran"), "").unwrap() }');
  const file = write(path.join(project, 'CMakeLists.txt'), `cmake_minimum_required(VERSION 3.22)
project(stray C)
add_library(stray STATIC IMPORTED)
set_target_properties(stray PROPERTIES IMPORTED_LOCATION "\${CMAKE_CURRENT_SOURCE_DIR}/../target/aarch64-linux-android/debug/libstray.a")
`);
  const build = buildNativeLibraries({
    app: { cmake: cmake(file), ndkBuild: null, sdkDir: sdk ?? '', minSdk: 28 },
    projectDir: project,
    cacheDir: path.join(root, 'stray-cache'),
    timeoutMs: BUILD_MS,
  });
  await expect(build).rejects.toThrow("in the project's own repository");
  expect(fs.existsSync(path.join(outer, 'ran'))).toBe(false);
}, BUILD_MS);

test.skipIf(!canBuild)('a build that is stopped ends every process it started', async () => {
  const project = path.join(root, 'slow');
  const file = write(path.join(project, 'CMakeLists.txt'), `cmake_minimum_required(VERSION 3.22)
project(slow C)
execute_process(COMMAND sh -c "echo $$ > pid.part; mv pid.part pid; exec sleep 600" WORKING_DIRECTORY "\${CMAKE_CURRENT_SOURCE_DIR}")
`);
  const started = Promise.withResolvers<void>();
  const watcher = fs.watch(project, () => { if (fs.existsSync(path.join(project, 'pid'))) started.resolve(); });
  const stop = new AbortController();
  const build = buildNativeLibraries({
    app: { cmake: cmake(file), ndkBuild: null, sdkDir: sdk ?? '', minSdk: 28 },
    projectDir: project,
    cacheDir: path.join(root, 'slow-cache'),
    timeoutMs: BUILD_MS,
    signal: stop.signal,
  });
  await Promise.race([started.promise, build]);
  watcher.close();
  const pid = Number(fs.readFileSync(path.join(project, 'pid'), 'utf8'));
  stop.abort(new Error('stopped'));
  await expect(build).rejects.toThrow();
  expect(() => process.kill(pid, 0)).toThrow();
}, BUILD_MS);
