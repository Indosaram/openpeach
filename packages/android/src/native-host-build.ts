import fs from 'node:fs';
import path from 'node:path';
import type { CmakeBuild, GradleExport } from './gradle-build.ts';
import { resolveAndroidHostDir } from './gradle-build.ts';
import { runCommandAsync } from './jvm-worker.ts';

/** The NDK headers that also hold on a computer: JNI's (its C types differ from the JDK's) and liblog's. */
const HOST_NDK_HEADERS = ['jni.h', 'android/log.h'];

/**
 * Self-contained host shim headers for Android NDK APIs that commonly appear in JNI C/C++
 * code (`android/bitmap.h`, `android/asset_manager.h`, `android/native_window.h`) so host
 * desktop builds compile and link cleanly without Android-only sysroot dependencies.
 */
export const HOST_SHIM_HEADERS: Readonly<Record<string, string>> = {
  'android/bitmap.h': `#ifndef OPENPEACH_HOST_ANDROID_BITMAP_H
#define OPENPEACH_HOST_ANDROID_BITMAP_H

#include <stdint.h>
#include <jni.h>

#ifdef __cplusplus
extern "C" {
#endif

#define ANDROID_BITMAP_RESULT_SUCCESS           0
#define ANDROID_BITMAP_RESULT_BAD_PARAMETER    -1
#define ANDROID_BITMAP_RESULT_JNI_EXCEPTION    -2
#define ANDROID_BITMAP_RESULT_ALLOCATION_FAILED -3

enum AndroidBitmapFormat {
    ANDROID_BITMAP_FORMAT_NONE      = 0,
    ANDROID_BITMAP_FORMAT_RGBA_8888 = 1,
    ANDROID_BITMAP_FORMAT_RGB_565   = 4,
    ANDROID_BITMAP_FORMAT_RGBA_4444 = 7,
    ANDROID_BITMAP_FORMAT_A_8       = 8,
    ANDROID_BITMAP_FORMAT_RGBA_F16  = 9
};

typedef struct AndroidBitmapInfo {
    uint32_t width;
    uint32_t height;
    uint32_t stride;
    int32_t  format;
    uint32_t flags;
} AndroidBitmapInfo;

static inline int AndroidBitmap_getInfo(JNIEnv* env, jobject jbitmap, AndroidBitmapInfo* info) {
    (void)env;
    (void)jbitmap;
    if (!info) return ANDROID_BITMAP_RESULT_BAD_PARAMETER;
    info->width = 0;
    info->height = 0;
    info->stride = 0;
    info->format = ANDROID_BITMAP_FORMAT_NONE;
    info->flags = 0;
    return ANDROID_BITMAP_RESULT_SUCCESS;
}

static inline int AndroidBitmap_lockPixels(JNIEnv* env, jobject jbitmap, void** addrPtr) {
    (void)env;
    (void)jbitmap;
    if (!addrPtr) return ANDROID_BITMAP_RESULT_BAD_PARAMETER;
    *addrPtr = (void*)0;
    return ANDROID_BITMAP_RESULT_BAD_PARAMETER;
}

static inline int AndroidBitmap_unlockPixels(JNIEnv* env, jobject jbitmap) {
    (void)env;
    (void)jbitmap;
    return ANDROID_BITMAP_RESULT_SUCCESS;
}

#ifdef __cplusplus
}
#endif

#endif /* OPENPEACH_HOST_ANDROID_BITMAP_H */
`,
  'android/asset_manager.h': `#ifndef OPENPEACH_HOST_ANDROID_ASSET_MANAGER_H
#define OPENPEACH_HOST_ANDROID_ASSET_MANAGER_H

#include <stddef.h>
#include <stdint.h>
#include <sys/types.h>

#ifdef __cplusplus
extern "C" {
#endif

struct AAssetManager;
typedef struct AAssetManager AAssetManager;

struct AAssetDir;
typedef struct AAssetDir AAssetDir;

struct AAsset;
typedef struct AAsset AAsset;

enum {
    AASSET_MODE_UNKNOWN   = 0,
    AASSET_MODE_RANDOM    = 1,
    AASSET_MODE_STREAMING = 2,
    AASSET_MODE_BUFFER    = 3
};

static inline AAssetDir* AAssetManager_openDir(AAssetManager* mgr, const char* dirName) {
    (void)mgr;
    (void)dirName;
    return (AAssetDir*)0;
}

static inline AAsset* AAssetManager_open(AAssetManager* mgr, const char* filename, int mode) {
    (void)mgr;
    (void)filename;
    (void)mode;
    return (AAsset*)0;
}

static inline const char* AAssetDir_getNextFileName(AAssetDir* assetDir) {
    (void)assetDir;
    return (const char*)0;
}

static inline void AAssetDir_rewind(AAssetDir* assetDir) {
    (void)assetDir;
}

static inline void AAssetDir_close(AAssetDir* assetDir) {
    (void)assetDir;
}

static inline int AAsset_read(AAsset* asset, void* buf, size_t count) {
    (void)asset;
    (void)buf;
    (void)count;
    return -1;
}

static inline off_t AAsset_seek(AAsset* asset, off_t offset, int whence) {
    (void)asset;
    (void)offset;
    (void)whence;
    return (off_t)-1;
}

static inline int64_t AAsset_seek64(AAsset* asset, int64_t offset, int whence) {
    (void)asset;
    (void)offset;
    (void)whence;
    return -1;
}

static inline void AAsset_close(AAsset* asset) {
    (void)asset;
}

static inline const void* AAsset_getBuffer(AAsset* asset) {
    (void)asset;
    return (const void*)0;
}

static inline off_t AAsset_getLength(AAsset* asset) {
    (void)asset;
    return 0;
}

static inline int64_t AAsset_getLength64(AAsset* asset) {
    (void)asset;
    return 0;
}

static inline off_t AAsset_getRemainingLength(AAsset* asset) {
    (void)asset;
    return 0;
}

static inline int64_t AAsset_getRemainingLength64(AAsset* asset) {
    (void)asset;
    return 0;
}

static inline int AAsset_openFileDescriptor(AAsset* asset, off_t* outStart, off_t* outLength) {
    (void)asset;
    if (outStart) *outStart = 0;
    if (outLength) *outLength = 0;
    return -1;
}

static inline int AAsset_isAllocated(AAsset* asset) {
    (void)asset;
    return 0;
}

#ifdef __cplusplus
}
#endif

#endif /* OPENPEACH_HOST_ANDROID_ASSET_MANAGER_H */
`,
  'android/native_window.h': `#ifndef OPENPEACH_HOST_ANDROID_NATIVE_WINDOW_H
#define OPENPEACH_HOST_ANDROID_NATIVE_WINDOW_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct ARect {
    int32_t left;
    int32_t top;
    int32_t right;
    int32_t bottom;
} ARect;

struct ANativeWindow;
typedef struct ANativeWindow ANativeWindow;

enum ANativeWindow_LegacyFormat {
    WINDOW_FORMAT_RGBA_8888 = 1,
    WINDOW_FORMAT_RGBX_8888 = 2,
    WINDOW_FORMAT_RGB_565   = 4
};

typedef struct ANativeWindow_Buffer {
    int32_t  width;
    int32_t  height;
    int32_t  stride;
    int32_t  format;
    void*    bits;
    uint32_t reserved[6];
} ANativeWindow_Buffer;

static inline void ANativeWindow_acquire(ANativeWindow* window) {
    (void)window;
}

static inline void ANativeWindow_release(ANativeWindow* window) {
    (void)window;
}

static inline int32_t ANativeWindow_getWidth(ANativeWindow* window) {
    (void)window;
    return 0;
}

static inline int32_t ANativeWindow_getHeight(ANativeWindow* window) {
    (void)window;
    return 0;
}

static inline int32_t ANativeWindow_getFormat(ANativeWindow* window) {
    (void)window;
    return WINDOW_FORMAT_RGBA_8888;
}

static inline int32_t ANativeWindow_setBuffersGeometry(
    ANativeWindow* window,
    int32_t width,
    int32_t height,
    int32_t format
) {
    (void)window;
    (void)width;
    (void)height;
    (void)format;
    return 0;
}

static inline int32_t ANativeWindow_lock(
    ANativeWindow* window,
    ANativeWindow_Buffer* outBuffer,
    ARect* inOutDirtyBounds
) {
    (void)window;
    (void)inOutDirtyBounds;
    if (!outBuffer) return -22;
    outBuffer->width = 0;
    outBuffer->height = 0;
    outBuffer->stride = 0;
    outBuffer->format = WINDOW_FORMAT_RGBA_8888;
    outBuffer->bits = (void*)0;
    return -1;
}

static inline int32_t ANativeWindow_unlockAndPost(ANativeWindow* window) {
    (void)window;
    return 0;
}

static inline int32_t ANativeWindow_setFrameRate(
    ANativeWindow* window,
    float frameRate,
    int8_t compatibility
) {
    (void)window;
    (void)frameRate;
    (void)compatibility;
    return 0;
}

#ifdef __cplusplus
}
#endif

#endif /* OPENPEACH_HOST_ANDROID_NATIVE_WINDOW_H */
`,
};

/** Writes minimal host shim headers for Android NDK APIs into `headersDir`. */
export function writeHostNdkShimHeaders(headersDir: string): string[] {
  const written: string[] = [];
  for (const [relPath, content] of Object.entries(HOST_SHIM_HEADERS)) {
    const dest = path.join(headersDir, relPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content, 'utf8');
    written.push(dest);
  }
  return written;
}

export class NativeBuildError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NativeBuildError';
  }
}

interface CargoLibrary {
  workspaceDir: string;
  packageName: string;
  /** Its `[lib] name`, which names the file Cargo writes. */
  libraryName: string;
  release: boolean;
}

export interface NativeLibraries {
  /** What `System.loadLibrary` searches. */
  dir: string;
  /** The files outside the Gradle project the libraries were built from, as Cargo lists them. */
  sources: string[];
}

interface RunLimits {
  timeoutMs: number;
  signal?: AbortSignal;
}

interface CargoMetadata {
  packages: Array<{ name: string; targets: Array<{ kind: string[]; name: string }> }>;
}

async function run(bin: string, args: string[], cwd: string, { timeoutMs, signal }: RunLimits, what: string): Promise<string> {
  const done = await runCommandAsync(bin, args, timeoutMs, { cwd, signal }).catch((err: unknown) => {
    throw new NativeBuildError(`${what}: ${err instanceof Error ? err.message : String(err)}`);
  });
  if (done.timedOut) throw new NativeBuildError(`${what} timed out after ${timeoutMs}ms`);
  const output = `${done.stdout}\n${done.stderr}`;
  if (done.exitCode !== 0) {
    const lines = output.trim().split('\n');
    const first = lines.findIndex((line) => /\berror\b/i.test(line));
    throw new NativeBuildError(`${what} failed:\n${lines.slice(first < 0 ? -20 : first).slice(0, 20).join('\n')}`);
  }
  return output;
}

/** The ABI Android has for this computer's processor, which project build files switch on. */
export function hostAbi(arch: string = process.arch): string {
  if (arch === 'arm64') return 'arm64-v8a';
  if (arch === 'x64') return 'x86_64';
  throw new NativeBuildError(`Android has no ABI for ${arch}`);
}

function findNdkInclude(sdkDir: string): string {
  const ndks = path.join(sdkDir, 'ndk');
  const versions = fs.existsSync(ndks) ? fs.readdirSync(ndks) : [];
  versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  for (const version of versions) {
    const prebuilt = path.join(ndks, version, 'toolchains', 'llvm', 'prebuilt');
    if (!fs.existsSync(prebuilt)) continue;
    for (const host of fs.readdirSync(prebuilt)) {
      const include = path.join(prebuilt, host, 'sysroot', 'usr', 'include');
      if (fs.existsSync(path.join(include, 'jni.h'))) return include;
    }
  }
  throw new NativeBuildError(`This app has native code, which needs an Android NDK in ${ndks}`);
}

function findCmake(sdkDir: string): string {
  const onPath = Bun.which('cmake');
  if (onPath) return onPath;
  const installed = path.join(sdkDir, 'cmake');
  const versions = fs.existsSync(installed) ? fs.readdirSync(installed) : [];
  versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  const bin = versions.map((version) => path.join(installed, version, 'bin', 'cmake')).find((file) => fs.existsSync(file));
  if (!bin) throw new NativeBuildError('This app has native code, which needs CMake. Install it, or add it to the Android SDK');
  return bin;
}

/** The project's own repository: Cargo builds run code, so nothing outside it is looked for. */
function repositoryRoot(projectDir: string): string {
  const project = fs.realpathSync(projectDir);
  for (let dir = project; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
  }
  return project;
}

/**
 * Finds the crate behind an Android library a CMakeLists.txt imports: Cargo puts it at
 * `<target dir>/<triple>/<debug|release>/lib<crate>.a`, and its workspace is a directory above.
 */
async function findCargoLibrary(location: string, projectDir: string, limits: RunLimits): Promise<CargoLibrary | null> {
  const name = path.basename(location).match(/^lib(.+)\.(?:a|so)$/)?.[1];
  const profile = path.basename(path.dirname(location));
  if (!name || (profile !== 'debug' && profile !== 'release')) return null;
  const root = repositoryRoot(projectDir);
  // A clean project has no target directory yet.
  let nearest = path.dirname(path.normalize(location));
  while (!fs.existsSync(nearest)) nearest = path.dirname(nearest);
  for (let dir = fs.realpathSync(nearest); dir === root || dir.startsWith(root + path.sep); dir = path.dirname(dir)) {
    if (!fs.existsSync(path.join(dir, 'Cargo.toml'))) continue;
    const said = await run('cargo', ['metadata', '--no-deps', '--format-version', '1'], dir, limits, 'cargo metadata');
    const line = said.split('\n').find((candidate) => candidate.startsWith('{'));
    const metadata = JSON.parse(line ?? '{"packages":[]}') as CargoMetadata;
    const found = metadata.packages.find((pkg) =>
      pkg.targets.some((target) => target.name.replace(/-/g, '_') === name && target.kind.some((kind) => /lib/.test(kind)))
    );
    if (found) return { workspaceDir: dir, packageName: found.name, libraryName: name, release: profile === 'release' };
  }
  return null;
}

/** Splits rustc's `-framework Security -lSystem` into the items a CMake link list keeps whole. */
export function parseNativeStaticLibs(output: string): string[] {
  const words = output.match(/native-static-libs: (.*)/)?.[1]?.trim().split(/\s+/) ?? [];
  const libs: string[] = [];
  for (let at = 0; at < words.length; at += 1) {
    if (words[at] === '-framework' && words[at + 1]) libs.push(`-framework ${words[++at]}`);
    else libs.push(words[at]!);
  }
  return [...new Set(libs)];
}

async function buildCargoLibrary(
  crate: CargoLibrary,
  targetDir: string,
  limits: RunLimits
): Promise<{ file: string; links: string[]; sources: string[] }> {
  const args = ['rustc', '-p', crate.packageName, '--lib', '--crate-type', 'staticlib', '--target-dir', targetDir];
  if (crate.release) args.push('--release');
  if (fs.existsSync(path.join(crate.workspaceDir, 'Cargo.lock'))) args.push('--locked');
  const output = await run(
    'cargo', [...args, '--', '--print', 'native-static-libs'], crate.workspaceDir, limits, `cargo rustc -p ${crate.packageName}`
  );
  const built = path.join(targetDir, crate.release ? 'release' : 'debug');
  const file = path.join(built, `lib${crate.libraryName}.a`);
  const manifests = ['Cargo.toml', 'Cargo.lock'].map((name) => path.join(crate.workspaceDir, name));
  return { file, links: parseNativeStaticLibs(output), sources: [...manifests, ...readDepInfo(file.replace(/\.a$/, '.d'))] };
}

/** The sources in Cargo's dep-info file, `<library>: <source> <source>` with spaces in a path escaped as in a makefile. */
function readDepInfo(file: string): string[] {
  const words = fs.readFileSync(file, 'utf8').split('\n')[0]?.replace(/^.*?[^\\]: ?/, '') ?? '';
  return words.split(/(?<!\\) /).filter(Boolean).map((word) => word.replace(/\\ /g, ' '));
}

function cmakeArguments(build: CmakeBuild, options: { headers: string; lib: string; minSdk: number | null }): string[] {
  const flags = (language: string, words: string[]) => (words.length ? [`-DCMAKE_${language}_FLAGS=${words.join(' ')}`] : []);
  return [
    `-DCMAKE_PROJECT_INCLUDE=${path.join(resolveAndroidHostDir(), 'native', 'host.cmake')}`,
    `-DOPENPEACH_NDK_HEADERS=${options.headers}`,
    `-DCMAKE_LIBRARY_OUTPUT_DIRECTORY=${options.lib}`,
    '-DCMAKE_BUILD_TYPE=Debug',
    // CMake 4 refuses projects that ask for less than 3.5; the Android SDK's own CMake 3 accepts them.
    '-DCMAKE_POLICY_VERSION_MINIMUM=3.5',
    `-DANDROID_ABI=${hostAbi()}`,
    ...(options.minSdk === null ? [] : [`-DANDROID_PLATFORM=android-${options.minSdk}`]),
    ...flags('C', build.cFlags),
    ...flags('CXX', build.cppFlags),
    ...build.arguments,
  ];
}

/**
 * Builds the JNI libraries a Gradle module declares with `externalNativeBuild` for this computer, from the
 * project's own CMakeLists.txt.
 */
export async function buildNativeLibraries(options: {
  app: Pick<GradleExport, 'cmake' | 'ndkBuild' | 'sdkDir' | 'minSdk'>;
  projectDir: string;
  cacheDir: string;
} & RunLimits): Promise<NativeLibraries | null> {
  const { app, cacheDir, projectDir, ...limits } = options;
  if (app.ndkBuild) throw new NativeBuildError(`OpenPeach builds native code from CMake, and ${app.ndkBuild} is for ndk-build`);
  if (!app.cmake) return null;

  const headers = path.join(cacheDir, 'ndk-headers');
  const include = findNdkInclude(app.sdkDir);
  for (const header of HOST_NDK_HEADERS) {
    fs.mkdirSync(path.dirname(path.join(headers, header)), { recursive: true });
    fs.copyFileSync(path.join(include, header), path.join(headers, header));
  }
  writeHostNdkShimHeaders(headers);

  const cmake = findCmake(app.sdkDir);
  const source = path.dirname(app.cmake.path);
  const binary = path.join(cacheDir, 'cmake');
  const lib = path.join(cacheDir, 'lib');
  const args = ['-S', source, '-B', binary, ...cmakeArguments(app.cmake, { headers, lib, minSdk: app.minSdk })];
  await run(cmake, args, source, limits, 'CMake');

  const sources: string[] = [];
  const imports = fs.readFileSync(path.join(binary, 'openpeach-imports.txt'), 'utf8').split('\n').filter(Boolean);
  const replaced: string[] = [];
  for (const line of imports) {
    const [target, location] = line.split('\t');
    if (!target || !location) continue;
    const crate = await findCargoLibrary(location, projectDir, limits);
    if (!crate) {
      throw new NativeBuildError(
        `${app.cmake.path} links ${location}, which is built for Android. OpenPeach can rebuild it only when it comes from a Cargo workspace in the project's own repository`
      );
    }
    const built = await buildCargoLibrary(crate, path.join(cacheDir, 'cargo'), limits);
    sources.push(...built.sources);
    replaced.push(`-DOPENPEACH_IMPORT_${target}=${built.file}`, `-DOPENPEACH_IMPORT_LIBS_${target}=${built.links.join(';')}`);
  }
  if (replaced.length > 0) await run(cmake, [...args, ...replaced], source, limits, 'CMake');
  const targets = app.cmake.targets.flatMap((target) => ['--target', target]);
  await run(cmake, ['--build', binary, '--parallel', ...targets], source, limits, 'The native build');
  return { dir: lib, sources };
}
