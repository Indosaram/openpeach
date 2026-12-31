import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isNativeCompositorAvailable } from '../../core/src/compositor-ffi.ts';
import { decodeCommit } from '../../core/src/scene-commit-format.ts';
import { findByTestId } from '../../core/src/scene.ts';
import { compileJsToHbc, findHermesToolchain } from '../../qa/src/hermes-vm.ts';
import {
  AndroidJvmWorker,
  HERMES_BYTECODE_MAGIC,
  OPCM_HEADER_SIZE,
  OPCM_MAGIC,
  OPCM_VERSION_MAJOR,
  OPCM_VERSION_MINOR,
  OP_CODE_CREATE,
  OP_CODE_INSERT,
  OP_CODE_SET_CONTENT,
  OP_CODE_SET_LAYER,
  OP_CONTENT_IMAGE,
  OP_CONTENT_PATH,
  OP_CONTENT_TEXT,
  OP_FIELD_SEMANTICS,
  OP_PATH_CLOSE,
  OP_PATH_CUBIC,
  OP_PATH_LINE,
  OP_PATH_MOVE,
  OP_PATH_QUAD,
  OP_VT_BYTES,
  OpcmDecodeError,
  bootRnApkSession,
  bootRnApkSessionAsync,
  buildComposeWasmBrowserBundle,
  classifyGradleDependency,
  classifyGradlePlugin,
  collectComposeNodeImages,
  decodeComposeOpcmV21Frame,
  encodeComposeOpcmV21Frame,
  ensureRuntimeHostJar,
  findGradleBuildFiles,
  hashImageUriToId,
  instantiateComposeWasmModule,
  opcmV21ToSceneTree,
  parseGradleAndCatalog,
  parseGradleSettingsIncludes,
  renderComposeOpcmNative,
  resolveApkAssetEntry,
  extractApkZipEntries,
  type ComposeWasmNode,
} from '../src/index.ts';
import {
  buildGradleExportArgs,
  isGradleApplication,
  resolveAndroidHostDir,
  resolveAndroidSdk,
} from '../src/gradle-build.ts';
import { runCommandAsync } from '../src/jvm-worker.ts';
import {
  HOST_SHIM_HEADERS,
  buildNativeLibraries,
  writeHostNdkShimHeaders,
} from '../src/native-host-build.ts';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-phase4-android-'));
afterAll(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function writeFile(filePath: string, content: string | Uint8Array): string {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
  return filePath;
}

function buildMinimalZip(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = new TextEncoder().encode(f.name);
    const local = new Uint8Array(30 + nameBytes.length + f.data.byteLength);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(18, f.data.byteLength, true);
    lv.setUint32(22, f.data.byteLength, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(f.data, 30 + nameBytes.length);
    localParts.push(local);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(20, f.data.byteLength, true);
    cv.setUint32(24, f.data.byteLength, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += local.byteLength;
  }

  const cdSize = cdParts.reduce((s, p) => s + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + cdSize + 22);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  for (const p of cdParts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  out.set(eocd, pos);
  return out;
}

// Valid 1x1 red PNG bytes (67 bytes)
const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'base64'
);

const SAMPLE_MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<manifest package="com.openpeach.prod" android:versionName="3.0.0" android:versionCode="30">
  <application>
    <activity android:name=".MainActivity" android:exported="true" />
  </application>
</manifest>`;

// ============================================================================
// 1. Multi-Module Gradle, Variants, Open Capability Classifier & Host NDK Shims
// ============================================================================

describe('Phase 4.1: Multi-Module Gradle, Variants, Open Capabilities & NDK Shims', () => {
  test('discovers multi-module settings.gradle.kts includes and classifies production Android plugins/deps as gradle-supported', () => {
    const dir = path.join(tmpRoot, 'multi-module-prod');
    writeFile(
      path.join(dir, 'settings.gradle.kts'),
      `rootProject.name = "MultiModuleShop"
include(
    ":apps:mobile",
    ":core:ui",
    ":feature:home"
)
project(":feature:home").projectDir = file("modules/home")
`
    );
    writeFile(path.join(dir, 'gradlew'), '#!/bin/sh\n');
    writeFile(
      path.join(dir, 'apps', 'mobile', 'build.gradle.kts'),
      `plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("com.google.devtools.ksp") version "2.1.0-1.0.29"
    kotlin("kapt")
    id("com.google.dagger.hilt.android") version "2.52"
    kotlin("plugin.serialization") version "2.1.0"
    id("com.google.gms.google-services") version "4.4.2"
    id("androidx.room") version "2.6.1"
}

android {
    namespace = "com.example.shop.mobile"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.example.shop.mobile"
        minSdk = 26
        targetSdk = 35
    }
}

dependencies {
    implementation(project(":core:ui"))
    implementation(project(":feature:home"))
    implementation("androidx.room:room-runtime:2.6.1")
    ksp("androidx.room:room-compiler:2.6.1")
    implementation("com.google.dagger:hilt-android:2.52")
    kapt("com.google.dagger:hilt-compiler:2.52")
    implementation("io.coil-kt:coil-compose:2.7.0")
    implementation("com.squareup.retrofit2:retrofit:2.11.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("io.ktor:ktor-client-core:3.0.1")
    implementation("com.airbnb.android:lottie-compose:6.6.0")
    implementation("com.google.accompanist:accompanist-permissions:0.36.0")
    implementation("androidx.recyclerview:recyclerview:1.3.2")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.constraintlayout:constraintlayout:2.2.0")
    implementation("androidx.media3:media3-exoplayer:1.5.0")
    implementation("com.google.android.exoplayer:exoplayer-core:2.19.1")
}
`
    );
    writeFile(
      path.join(dir, 'core', 'ui', 'build.gradle.kts'),
      `plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}
dependencies {
    implementation("androidx.compose.material3:material3:1.3.1")
}
`
    );
    writeFile(
      path.join(dir, 'modules', 'home', 'build.gradle.kts'),
      `plugins {
    id("com.android.library")
}
dependencies {
    implementation(project(":core:ui"))
}
`
    );

    const includes = parseGradleSettingsIncludes(dir);
    expect(includes.map((m) => m.modulePath)).toEqual([':apps:mobile', ':core:ui', ':feature:home']);
    expect(includes[2]!.dir).toBe(path.resolve(dir, 'modules', 'home'));

    const buildFiles = findGradleBuildFiles(dir);
    expect(buildFiles).toHaveLength(3);
    expect(isGradleApplication(dir)).toBe(true);
    expect(isGradleApplication(dir, { module: ':apps:mobile' })).toBe(true);
    expect(isGradleApplication(dir, { module: ':core:ui' })).toBe(false);

    // Open mode (default): all standard production plugins & dependencies succeed as gradle-supported
    const openGradle = parseGradleAndCatalog(dir);
    expect(openGradle.ok).toBe(true);
    expect(openGradle.namespace).toBe('com.example.shop.mobile');
    expect(openGradle.includedModules).toHaveLength(3);
    expect(openGradle.unsupportedPlugins).toHaveLength(0);
    expect(openGradle.unsupportedDependencies).toHaveLength(0);

    // Verify capability classifications explicitly
    expect(classifyGradlePlugin('com.google.devtools.ksp')).toBe('gradle-supported');
    expect(classifyGradlePlugin('org.jetbrains.kotlin.kapt')).toBe('gradle-supported');
    expect(classifyGradlePlugin('com.google.dagger.hilt.android')).toBe('gradle-supported');
    expect(classifyGradlePlugin('org.jetbrains.kotlin.plugin.serialization')).toBe('gradle-supported');
    expect(classifyGradlePlugin('com.google.gms.google-services')).toBe('gradle-supported');
    expect(classifyGradlePlugin('androidx.room')).toBe('gradle-supported');
    expect(classifyGradleDependency('io.coil-kt', 'coil-compose')).toBe('gradle-supported');
    expect(classifyGradleDependency('com.squareup.retrofit2', 'retrofit')).toBe('gradle-supported');
    expect(classifyGradleDependency('com.squareup.okhttp3', 'okhttp')).toBe('gradle-supported');
    expect(classifyGradleDependency('io.ktor', 'ktor-client-core')).toBe('gradle-supported');
    expect(classifyGradleDependency('com.airbnb.android', 'lottie-compose')).toBe('gradle-supported');
    expect(classifyGradleDependency('com.google.accompanist', 'accompanist-permissions')).toBe('gradle-supported');
    expect(classifyGradleDependency('androidx.recyclerview', 'recyclerview')).toBe('gradle-supported');
    expect(classifyGradleDependency('androidx.appcompat', 'appcompat')).toBe('gradle-supported');
    expect(classifyGradleDependency('androidx.constraintlayout', 'constraintlayout')).toBe('gradle-supported');
    expect(classifyGradleDependency('androidx.media3', 'media3-exoplayer')).toBe('gradle-supported');
    expect(classifyGradleDependency('com.google.android.exoplayer', 'exoplayer-core')).toBe('gradle-supported');

    // Strict mode: closed Compose closure rejects production plugins & deps
    const strictGradle = parseGradleAndCatalog(dir, { strictComposeClosure: true });
    expect(strictGradle.ok).toBe(false);
    expect(strictGradle.unsupportedPlugins.length).toBeGreaterThanOrEqual(6);
    expect(strictGradle.unsupportedDependencies.length).toBeGreaterThanOrEqual(10);
  });

  test('buildGradleExportArgs & openpeach.init.gradle support arbitrary module paths and build variants', () => {
    const args = buildGradleExportArgs({
      projectDir: '/tmp/repo',
      cacheDir: '/tmp/cache',
      exportFile: '/tmp/cache/gradle-export.json',
      module: 'apps:mobile',
      variant: 'freeDebug',
    });
    expect(args).toContain('-Dopenpeach.module=:apps:mobile');
    expect(args).toContain('-Dopenpeach.variant=freeDebug');
    expect(args[args.length - 1]).toBe(':apps:mobile:openpeachExport');

    const initGradle = fs.readFileSync(
      path.join(resolveAndroidHostDir(), 'openpeach.init.gradle'),
      'utf8'
    );
    expect(initGradle).toContain("System.getProperty('openpeach.module')");
    expect(initGradle).toContain("System.getProperty('openpeach.variant')");
    expect(initGradle).toContain('variant: resolvedVariant');
  });

  test('writeHostNdkShimHeaders emits bitmap/asset_manager/native_window shims and compiles real JNI C code', async () => {
    const shimDir = path.join(tmpRoot, 'ndk-shims');
    const written = writeHostNdkShimHeaders(shimDir);
    expect(Object.keys(HOST_SHIM_HEADERS).sort()).toEqual([
      'android/asset_manager.h',
      'android/bitmap.h',
      'android/native_window.h',
    ]);
    expect(written).toHaveLength(3);
    for (const f of written) {
      expect(fs.existsSync(f)).toBe(true);
    }

    const sdk = resolveAndroidSdk();
    const canBuildC = Boolean(sdk && fs.existsSync(path.join(sdk, 'ndk')) && Bun.which('cmake'));
    if (!canBuildC) return;

    const proj = path.join(tmpRoot, 'jni-shims-proj');
    const cmakePath = writeFile(
      path.join(proj, 'cpp', 'CMakeLists.txt'),
      `cmake_minimum_required(VERSION 3.22)
project(shim_jni C)
add_library(shim_jni SHARED shim_jni.c)
target_link_libraries(shim_jni PRIVATE log android)
`
    );
    writeFile(
      path.join(proj, 'cpp', 'shim_jni.c'),
      `#include <jni.h>
#include <android/log.h>
#include <android/bitmap.h>
#include <android/asset_manager.h>
#include <android/native_window.h>

JNIEXPORT jint JNICALL Java_ShimTest_check(JNIEnv *env, jclass cls, jobject bmp) {
    AndroidBitmapInfo info;
    int rc = AndroidBitmap_getInfo(env, bmp, &info);
    AAsset *asset = AAssetManager_open((AAssetManager*)0, "hello.txt", AASSET_MODE_BUFFER);
    if (asset) AAsset_close(asset);
    ANativeWindow_Buffer wb;
    (void)ANativeWindow_lock((ANativeWindow*)0, &wb, (ARect*)0);
    __android_log_print(ANDROID_LOG_INFO, "ShimTest", "rc=%d", rc);
    return (jint)(rc == ANDROID_BITMAP_RESULT_SUCCESS ? 1 : 0);
}
`
    );

    const built = await buildNativeLibraries({
      app: {
        cmake: { path: cmakePath, arguments: [], cFlags: [], cppFlags: [], targets: ['shim_jni'] },
        ndkBuild: null,
        sdkDir: sdk!,
        minSdk: 28,
      },
      projectDir: proj,
      cacheDir: path.join(tmpRoot, 'jni-shims-cache'),
      timeoutMs: 60_000,
    });
    expect(built).not.toBeNull();
    expect(fs.readdirSync(built!.dir).some((f) => f.includes('shim_jni'))).toBe(true);
  }, 60_000);
});

// ============================================================================
// 2. Complete Binary OPCM v2.1 Text / Image / Vector / Layer Properties
// ============================================================================

describe('Phase 4.2: Complete OPCM v2.1 Text/Image/Shape/Layer Wire Codec & Kotlin Parity', () => {
  const richNodes: ComposeWasmNode[] = [
    {
      id: 1,
      x: 12,
      y: 16,
      width: 200,
      height: 44,
      argbColor: 0xff1e293b,
      text: 'Hello Peach 🍑',
      fontSize: 22,
      fontWeight: 700,
      fontFamily: 'Inter',
      textColor: 0xfff8fafc,
      textAlign: 'center',
      lineHeight: 28,
      maxLines: 2,
      cornerRadius: 12,
      borderWidth: 2,
      borderColor: 0xff38bdf8,
      opacity: 0.9,
      clipsToBounds: true,
      shadowColor: 0x66000000,
      shadowOpacity: 0.4,
      shadowRadius: 8,
      shadowOffsetX: 0,
      shadowOffsetY: 4,
    },
    {
      id: 2,
      x: 12,
      y: 72,
      width: 80,
      height: 80,
      imageUri: 'res/drawable-xhdpi/hero.png',
      imageBytes: TINY_PNG_BYTES,
      contentMode: 'contain',
      cornerRadius: 16,
      clipsToBounds: true,
      transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 5, 0, 1],
    },
    {
      id: 3,
      x: 108,
      y: 72,
      width: 100,
      height: 80,
      shape: {
        path: [
          { verb: OP_PATH_MOVE, points: [0, 0] },
          { verb: OP_PATH_LINE, points: [100, 0] },
          { verb: OP_PATH_QUAD, points: [100, 40, 50, 80] },
          { verb: OP_PATH_CUBIC, points: [25, 70, 10, 40, 0, 20] },
          { verb: OP_PATH_CLOSE },
        ],
        fillColor: 0xffe63946,
        strokeColor: 0xff1d3557,
        strokeWidth: 3,
        dashes: [6, 3],
      },
    },
  ];

  test('encodes, decodes, validates against core decodeCommit, preserves full SceneNode props, and renders via native Skia compositor', () => {
    const commitBytes = encodeComposeOpcmV21Frame(4, 240, 180, richNodes);

    // 1. Validate wire compatibility with `@openpeach/core` reference `decodeCommit`
    const coreDecoded = decodeCommit(commitBytes);
    expect(coreDecoded.sequence).toBe(4);
    expect(coreDecoded.ops.some((op) => op.op === 'setContent')).toBe(true);

    // 2. Decode with `decodeComposeOpcmV21Frame`
    const frame = decodeComposeOpcmV21Frame(commitBytes);
    const contentRecords = frame.records.filter((r) => r.opcode === OP_CODE_SET_CONTENT);
    expect(contentRecords).toHaveLength(3);
    expect((contentRecords[0] as any).content.contentKind).toBe(OP_CONTENT_TEXT);
    expect((contentRecords[1] as any).content.contentKind).toBe(OP_CONTENT_IMAGE);
    expect((contentRecords[2] as any).content.contentKind).toBe(OP_CONTENT_PATH);

    // 3. Verify full SceneNode materialization
    const [textNode, imageNode, shapeNode] = frame.scene.children;
    expect(textNode?.type).toBe('Text');
    expect(textNode?.text).toBe('Hello Peach 🍑');
    expect(textNode?.style?.fontSize).toBe(22);
    expect(textNode?.style?.fontWeight).toBe(700);
    expect(textNode?.style?.textAlign).toBe('center');
    expect(textNode?.style?.lineHeight).toBe(28);
    expect(textNode?.style?.borderRadius).toBe(12);
    expect(textNode?.style?.borderWidth).toBe(2);
    expect(textNode?.style?.borderColor).toBe('rgba(56, 189, 248, 1)');
    expect(textNode?.style?.opacity).toBeCloseTo(0.9, 4);
    expect(textNode?.style?.overflow).toBe('hidden');
    expect(textNode?.style?.shadowRadius).toBe(8);
    expect(textNode?.style?.shadowOffsetY).toBe(4);

    expect(imageNode?.type).toBe('Image');
    expect(imageNode?.imagePath).toBe('res/drawable-xhdpi/hero.png');
    expect(imageNode?.contentMode).toBe('contain');
    expect(imageNode?.props?.imageId).toBe(hashImageUriToId('res/drawable-xhdpi/hero.png'));
    expect(imageNode?.style?.translateX).toBe(10);
    expect(imageNode?.style?.translateY).toBe(5);
    expect(imageNode?.style?.transform3d).toHaveLength(16);

    expect(shapeNode?.type).toBe('Shape');
    expect(shapeNode?.svgPath).toContain('M 0 0 L 100 0 Q 100 40 50 80 C 25 70 10 40 0 20 Z');
    expect(shapeNode?.vectorDrawList?.ops).toHaveLength(1);

    // 4. Render directly through native C++ Skia compositor with registered image bytes
    const images = collectComposeNodeImages(richNodes);
    const rendered = renderComposeOpcmNative(commitBytes, 240, 180, {
      backend: 'cpu',
      images,
    });
    expect(rendered.rgba.byteLength).toBe(240 * 180 * 4);
    expect(rendered.nonZeroPixels).toBeGreaterThan(0);
    if (isNativeCompositorAvailable()) {
      expect(rendered.usedNativeCompositor).toBe(true);
      expect(rendered.stats!.layerCount).toBeGreaterThanOrEqual(4);
    }
  });

  test('Kotlin OpenPeachWasmBridge.encodeFrameCommit matches TypeScript encodeComposeOpcmV21Frame byte-for-byte', async () => {
    if (!Bun.which('kotlinc') || !Bun.which('java')) return;

    const cacheRoot = path.join(tmpRoot, 'kt-parity-cache');
    const hostJar = await ensureRuntimeHostJar({ cacheRoot });
    const harnessKt = writeFile(
      path.join(tmpRoot, 'kt-parity', 'ParityMain.kt'),
      `import dev.openpeach.compose.wasm.OpenPeachWasmBridge
import java.io.File

fun main(args: Array<String>) {
    val nodes = listOf(
        OpenPeachWasmBridge.ComposeWasmNode(
            id = 1,
            x = 12f,
            y = 16f,
            width = 200f,
            height = 44f,
            argbColor = 0xFF1E293B.toInt(),
            text = "Hello Peach 🍑",
            fontSize = 22f,
            fontWeight = 700f,
            fontFamily = "Inter",
            textColor = 0xFFF8FAFC.toInt(),
            textAlign = OpenPeachWasmBridge.OP_TEXT_ALIGN_CENTER,
            lineHeight = 28f,
            maxLines = 2,
            cornerRadius = 12f,
            borderWidth = 2f,
            borderColor = 0xFF38BDF8.toInt(),
            opacity = 0.9f,
            clipsToBounds = true,
            shadowColor = 0x66000000,
            shadowOpacity = 0.4f,
            shadowRadius = 8f,
            shadowOffsetX = 0f,
            shadowOffsetY = 4f
        ),
        OpenPeachWasmBridge.ComposeWasmNode(
            id = 2,
            x = 12f,
            y = 72f,
            width = 80f,
            height = 80f,
            imageUri = "res/drawable-xhdpi/hero.png",
            contentMode = OpenPeachWasmBridge.OP_GRAVITY_RESIZE_ASPECT,
            cornerRadius = 16f,
            clipsToBounds = true,
            transform = doubleArrayOf(1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 10.0, 5.0, 0.0, 1.0)
        ),
        OpenPeachWasmBridge.ComposeWasmNode(
            id = 3,
            x = 108f,
            y = 72f,
            width = 100f,
            height = 80f,
            shape = OpenPeachWasmBridge.ComposeWasmShape(
                path = listOf(
                    OpenPeachWasmBridge.ComposePathCommand(OpenPeachWasmBridge.OP_PATH_MOVE, doubleArrayOf(0.0, 0.0)),
                    OpenPeachWasmBridge.ComposePathCommand(OpenPeachWasmBridge.OP_PATH_LINE, doubleArrayOf(100.0, 0.0)),
                    OpenPeachWasmBridge.ComposePathCommand(OpenPeachWasmBridge.OP_PATH_QUAD, doubleArrayOf(100.0, 40.0, 50.0, 80.0)),
                    OpenPeachWasmBridge.ComposePathCommand(OpenPeachWasmBridge.OP_PATH_CUBIC, doubleArrayOf(25.0, 70.0, 10.0, 40.0, 0.0, 20.0)),
                    OpenPeachWasmBridge.ComposePathCommand(OpenPeachWasmBridge.OP_PATH_CLOSE)
                ),
                fillColor = 0xFFE63946.toInt(),
                strokeColor = 0xFF1D3557.toInt(),
                strokeWidth = 3f,
                dashes = doubleArrayOf(6.0, 3.0)
            )
        )
    )
    val bytes = OpenPeachWasmBridge.encodeFrameCommit(4, 240f, 180f, nodes)
    File(args[0]).writeBytes(bytes)
}
`
    );
    const harnessJar = path.join(tmpRoot, 'kt-parity', 'parity.jar');
    const outBin = path.join(tmpRoot, 'kt-parity', 'commit.opcm');
    const comp = await runCommandAsync('kotlinc', ['-cp', hostJar.jarPath, harnessKt, '-d', harnessJar], 60_000);
    expect(comp.exitCode).toBe(0);

    const run = await runCommandAsync(
      'java',
      ['-cp', `${hostJar.jarPath}${path.delimiter}${harnessJar}`, 'ParityMainKt', outBin],
      30_000
    );
    expect(run.exitCode).toBe(0);

    const ktBytes = new Uint8Array(fs.readFileSync(outBin));
    // Note: Float(0.9f).toDouble() in Kotlin is 0.8999999761581421, so pass Math.fround(0.9) and Math.fround(0.4)
    const tsNodesFloatAligned = richNodes.map((n) => ({
      ...n,
      opacity: n.opacity !== undefined ? Math.fround(n.opacity) : undefined,
      shadowOpacity: n.shadowOpacity !== undefined ? Math.fround(n.shadowOpacity) : undefined,
    }));
    const tsBytes = encodeComposeOpcmV21Frame(4, 240, 180, tsNodesFloatAligned);
    expect(Buffer.compare(Buffer.from(ktBytes), Buffer.from(tsBytes))).toBe(0);
  }, 90_000);
});

// ============================================================================
// 3. Expanded Compose Shims compiled & executed via real kotlinc + AndroidJvmWorker
// ============================================================================

describe('Phase 4.3: Expanded Material3, Coil, Navigation & Foundation Lazy/Canvas Shims', () => {
  test('compiles and runs Scaffold, TopAppBar, NavigationBar, Dialogs, Slider, Checkbox, RadioButton, Icon, AsyncImage, NavHost, LazyRow, LazyVerticalGrid & Canvas', async () => {
    if (!Bun.which('kotlinc') || !Bun.which('java')) return;

    const projDir = path.join(tmpRoot, 'compose-shims-app');
    const cacheRoot = path.join(tmpRoot, 'compose-shims-cache');
    writeFile(path.join(projDir, 'settings.gradle.kts'), 'rootProject.name = "ExpandedShims"\n');
    writeFile(
      path.join(projDir, 'app', 'build.gradle.kts'),
      'android {\n  namespace = "com.example.shims"\n}\n'
    );
    writeFile(
      path.join(projDir, 'app', 'src', 'main', 'java', 'com', 'example', 'shims', 'MainScreen.kt'),
      `package com.example.shims

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.Canvas
import androidx.compose.foundation.lazy.CornerRadius
import androidx.compose.foundation.lazy.GridCells
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.LazyVerticalGrid
import androidx.compose.foundation.lazy.Offset
import androidx.compose.foundation.lazy.Size
import androidx.compose.foundation.lazy.Stroke
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AsyncImage
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ContentScale
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Icons
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.NavHost
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.padding
import androidx.compose.material3.rememberNavController
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp

@Composable
fun App() {
    val navController = rememberNavController()
    var agreed by remember("agreed") { mutableStateOf(false) }
    var selectedPlan by remember("plan") { mutableStateOf("free") }
    var volume by remember("vol") { mutableFloatStateOf(0.5f) }
    var menuOpen by remember("menu") { mutableStateOf(true) }
    var showDialog by remember("dialog") { mutableStateOf(true) }
    var showSheet by remember("sheet") { mutableStateOf(true) }

    Scaffold(
        modifier = Modifier.testTag("main-scaffold"),
        topBar = {
            TopAppBar(
                title = { Text("Peach Studio", modifier = Modifier.testTag("topbar-title")) },
                navigationIcon = { Icon(Icons.Filled.Menu, contentDescription = "Menu", modifier = Modifier.testTag("nav-icon")) },
                modifier = Modifier.testTag("top-bar")
            )
        },
        bottomBar = {
            NavigationBar(modifier = Modifier.testTag("bottom-bar")) {
                NavigationBarItem(
                    selected = navController.currentRoute == "home",
                    onClick = { navController.navigate("home") },
                    icon = { Icon(Icons.Filled.Home, contentDescription = "Home") },
                    label = { Text("Home") },
                    modifier = Modifier.testTag("tab-home")
                )
                NavigationBarItem(
                    selected = navController.currentRoute?.startsWith("detail") == true,
                    onClick = { navController.navigate("detail/42") },
                    icon = { Icon(Icons.Filled.Settings, contentDescription = "Detail") },
                    label = { Text("Detail") },
                    modifier = Modifier.testTag("tab-detail")
                )
            }
        }
    ) { innerPadding ->
        Column(modifier = Modifier.padding(innerPadding).testTag("body-col")) {
            NavHost(
                navController = navController,
                startDestination = "home",
                modifier = Modifier.testTag("nav-host")
            ) {
                composable("home") {
                    Column(modifier = Modifier.testTag("home-screen")) {
                        AsyncImage(
                            model = "https://cdn.example.com/peach.png",
                            contentDescription = "Peach Banner",
                            contentScale = ContentScale.Fit,
                            modifier = Modifier.size(64.dp).testTag("coil-img")
                        )
                        Row {
                            Checkbox(
                                checked = agreed,
                                onCheckedChange = { agreed = it },
                                modifier = Modifier.testTag("agree-checkbox")
                            )
                            RadioButton(
                                selected = selectedPlan == "pro",
                                onClick = { selectedPlan = "pro" },
                                modifier = Modifier.testTag("pro-radio")
                            )
                        }
                        Slider(
                            value = volume,
                            onValueChange = { volume = it },
                            valueRange = 0f..1f,
                            modifier = Modifier.testTag("vol-slider")
                        )
                        LazyRow(modifier = Modifier.testTag("h-row")) {
                            items(listOf("Chip A", "Chip B")) { chip ->
                                Text(chip)
                            }
                        }
                        LazyVerticalGrid(
                            columns = GridCells.Fixed(2),
                            modifier = Modifier.testTag("cards-grid")
                        ) {
                            items(listOf("G1", "G2", "G3", "G4")) { card ->
                                Text(card)
                            }
                        }
                        Canvas(modifier = Modifier.size(120.dp).testTag("draw-canvas")) {
                            drawRect(color = Color.Blue, topLeft = Offset(0f, 0f), size = Size(120f, 40f))
                            drawRoundRect(color = Color.Green, topLeft = Offset(4f, 44f), size = Size(80f, 30f), cornerRadius = CornerRadius(8f, 8f))
                            drawCircle(color = Color.Red, radius = 16f, center = Offset(60f, 96f), style = Stroke(width = 2f))
                            drawLine(color = Color.Black, start = Offset(0f, 118f), end = Offset(120f, 118f), strokeWidth = 2f)
                        }
                        DropdownMenu(
                            expanded = menuOpen,
                            onDismissRequest = { menuOpen = false },
                            modifier = Modifier.testTag("ctx-menu")
                        ) {
                            DropdownMenuItem(
                                text = { Text("Close Menu") },
                                onClick = { menuOpen = false },
                                modifier = Modifier.testTag("menu-close")
                            )
                        }
                        if (showDialog) {
                            AlertDialog(
                                onDismissRequest = { showDialog = false },
                                title = { Text("Confirm") },
                                text = { Text("Proceed?") },
                                confirmButton = {
                                    Button(onClick = { showDialog = false }, modifier = Modifier.testTag("dlg-ok")) {
                                        Text("OK")
                                    }
                                },
                                modifier = Modifier.testTag("confirm-dialog")
                            )
                        }
                        if (showSheet) {
                            ModalBottomSheet(
                                onDismissRequest = { showSheet = false },
                                modifier = Modifier.testTag("options-sheet")
                            ) {
                                Text("Sheet Body")
                            }
                        }
                    }
                }
                composable("detail/{id}") { entry ->
                    Text(
                        text = "Item #" + (entry.arguments["id"] ?: "none"),
                        modifier = Modifier.testTag("detail-label")
                    )
                }
            }
        }
    }
}
`
    );

    const worker = new AndroidJvmWorker({ projectDir: projDir, cacheRoot });
    try {
      const res = await worker.compileAndReload('MainScreen.kt');
      expect(res.ok).toBe(true);
      if (!res.ok) throw new Error(res.error);

      const nodeProps = (node: unknown): Record<string, unknown> | undefined => {
        const p = (node as { props?: unknown } | null | undefined)?.props;
        return p && typeof p === 'object' ? (p as Record<string, unknown>) : undefined;
      };
      expect(findByTestId(res.scene, 'topbar-title')?.text).toBe('Peach Studio');
      expect(findByTestId(res.scene, 'coil-img')?.imagePath).toBe('https://cdn.example.com/peach.png');
      expect(findByTestId(res.scene, 'coil-img')?.contentMode).toBe('contain');
      expect(nodeProps(findByTestId(res.scene, 'h-row'))?.horizontal).toBe(true);
      expect(nodeProps(findByTestId(res.scene, 'cards-grid'))?.columns).toBe(2);
      expect(findByTestId(res.scene, 'cards-grid')?.children).toHaveLength(2); // 4 items / 2 cols = 2 rows
      expect(findByTestId(res.scene, 'confirm-dialog')?.accessibilityRole).toBe('alertdialog');
      expect(nodeProps(findByTestId(res.scene, 'options-sheet'))?.overlayRole).toBe('sheet');
      expect(findByTestId(res.scene, 'ctx-menu')?.accessibilityRole).toBe('menu');

      const canvasNode = findByTestId(res.scene, 'draw-canvas');
      const vdl = nodeProps(canvasNode)?.vectorDrawList as { ops: Array<{ type: string }> } | undefined;
      expect(vdl?.ops.map((o) => o.type)).toEqual(['rect', 'rect', 'circle', 'line']);

      // Interactive Checkbox, RadioButton, Slider & NavHost route navigation!
      const cb = await worker.dispatchInput({ type: 'tap', targetId: 'agree-checkbox' });
      expect(cb.ok && cb.handled).toBe(true);
      if (cb.ok) expect(nodeProps(findByTestId(cb.scene, 'agree-checkbox'))?.checked).toBe(true);

      const radio = await worker.dispatchInput({ type: 'tap', targetId: 'pro-radio' });
      expect(radio.ok && radio.handled).toBe(true);
      if (radio.ok) expect(nodeProps(findByTestId(radio.scene, 'pro-radio'))?.selected).toBe(true);

      const slider = await worker.dispatchInput({ type: 'text', targetId: 'vol-slider', text: '0.8' });
      expect(slider.ok && slider.handled).toBe(true);
      if (slider.ok) expect(Number(nodeProps(findByTestId(slider.scene, 'vol-slider'))?.value)).toBeCloseTo(0.8, 3);

      const nav = await worker.dispatchInput({ type: 'tap', targetId: 'tab-detail' });
      expect(nav.ok && nav.handled).toBe(true);
      if (nav.ok) {
        expect(nodeProps(findByTestId(nav.scene, 'nav-host'))?.currentRoute).toBe('detail/42');
        expect(findByTestId(nav.scene, 'detail-label')?.text).toBe('Item #42');
      }
    } finally {
      await worker.stop();
    }
  }, 120_000);
});

// ============================================================================
// 4. Real Kotlin/Wasm OPCM Runtime Instantiation
// ============================================================================

function encodeUleb(val: number): number[] {
  const out: number[] = [];
  let v = val >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    out.push(b);
  } while (v !== 0);
  return out;
}

function encodeSleb(val: number): number[] {
  const out: number[] = [];
  let v = val | 0;
  let more = true;
  while (more) {
    let byte = v & 0x7f;
    v >>= 7;
    if ((v === 0 && (byte & 0x40) === 0) || (v === -1 && (byte & 0x40) !== 0)) {
      more = false;
    } else {
      byte |= 0x80;
    }
    out.push(byte);
  }
  return out;
}

function wasmSection(id: number, body: number[]): number[] {
  return [id, ...encodeUleb(body.length), ...body];
}

function wasmStr(s: string): number[] {
  const b = Array.from(new TextEncoder().encode(s));
  return [...encodeUleb(b.length), ...b];
}

/**
 * Assembles a genuine executable WebAssembly module importing all 4 `openpeach_host`
 * functions (`op_commit_frame`, `op_text_measure`, `op_log`, `op_poll_input`) and
 * exporting `memory` + `op_run_loop_tick` which calls all 4 host imports against real
 * OPCM v2.1 commit bytes stored in linear memory.
 */
function buildExecutableComposeHostWasm(
  commitBytes: Uint8Array,
  logText: string,
  measureStr: string
): Uint8Array {
  const commitOff = 256;
  const logOff = 256 + commitBytes.byteLength + 16;
  const logBytes = new TextEncoder().encode(logText);
  const textOff = logOff + logBytes.byteLength + 16;
  const textBytes = new TextEncoder().encode(measureStr);
  const metricsOutOff = 2048;
  const inputOutOff = 2112;

  // Type section:
  // 0: (i32, i32) -> i32             [op_commit_frame]
  // 1: (i32, i32, f64, i32) -> i32   [op_text_measure]
  // 2: (i32, i32, i32) -> ()         [op_log]
  // 3: () -> i32                     [op_run_loop_tick]
  const typeSec = wasmSection(1, [
    4,
    0x60, 2, 0x7f, 0x7f, 1, 0x7f,
    0x60, 4, 0x7f, 0x7f, 0x7c, 0x7f, 1, 0x7f,
    0x60, 3, 0x7f, 0x7f, 0x7f, 0,
    0x60, 0, 1, 0x7f,
  ]);

  // Import section:
  // func 0: openpeach_host.op_commit_frame (type 0)
  // func 1: openpeach_host.op_text_measure (type 1)
  // func 2: openpeach_host.op_log          (type 2)
  // func 3: openpeach_host.op_poll_input   (type 0)
  const importSec = wasmSection(2, [
    4,
    ...wasmStr('openpeach_host'), ...wasmStr('op_commit_frame'), 0x00, 0,
    ...wasmStr('openpeach_host'), ...wasmStr('op_text_measure'), 0x00, 1,
    ...wasmStr('openpeach_host'), ...wasmStr('op_log'), 0x00, 2,
    ...wasmStr('openpeach_host'), ...wasmStr('op_poll_input'), 0x00, 0,
  ]);

  // Function section: func 4 (op_run_loop_tick) uses type 3
  const funcSec = wasmSection(3, [1, 3]);
  // Memory section: 1 page (64 KiB)
  const memSec = wasmSection(5, [1, 0x00, 1]);
  // Export section: memory + op_run_loop_tick (func 4)
  const exportSec = wasmSection(7, [
    2,
    ...wasmStr('memory'), 0x02, 0,
    ...wasmStr('op_run_loop_tick'), 0x00, 4,
  ]);

  // f64.const 180.0 bytes
  const f64Buf = new Uint8Array(8);
  new DataView(f64Buf.buffer).setFloat64(0, 180.0, true);

  // Code body for func 4:
  //   call op_poll_input(inputOutOff, 32); drop
  //   call op_text_measure(textOff, textBytes.length, 180.0, metricsOutOff); drop
  //   call op_log(1, logOff, logBytes.length)
  //   return call op_commit_frame(commitOff, commitBytes.length)
  const bodyInstrs: number[] = [
    0, // 0 locals
    0x41, ...encodeSleb(inputOutOff),
    0x41, ...encodeSleb(32),
    0x10, 3, // call op_poll_input
    0x1a,    // drop
    0x41, ...encodeSleb(textOff),
    0x41, ...encodeSleb(textBytes.length),
    0x44, ...Array.from(f64Buf), // f64.const 180.0
    0x41, ...encodeSleb(metricsOutOff),
    0x10, 1, // call op_text_measure
    0x1a,    // drop
    0x41, ...encodeSleb(1),
    0x41, ...encodeSleb(logOff),
    0x41, ...encodeSleb(logBytes.length),
    0x10, 2, // call op_log
    0x41, ...encodeSleb(commitOff),
    0x41, ...encodeSleb(commitBytes.byteLength),
    0x10, 0, // call op_commit_frame
    0x0b,    // end
  ];
  const codeSec = wasmSection(10, [1, ...encodeUleb(bodyInstrs.length), ...bodyInstrs]);

  // Data section: 3 passive/active memory segments
  const dataSeg = (offset: number, bytes: Uint8Array): number[] => [
    0x00,
    0x41, ...encodeSleb(offset), 0x0b,
    ...encodeUleb(bytes.byteLength),
    ...Array.from(bytes),
  ];
  const dataSec = wasmSection(11, [
    3,
    ...dataSeg(commitOff, commitBytes),
    ...dataSeg(logOff, logBytes),
    ...dataSeg(textOff, textBytes),
  ]);

  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...typeSec,
    ...importSec,
    ...funcSec,
    ...memSec,
    ...exportSec,
    ...codeSec,
    ...dataSec,
  ]);
}

describe('Phase 4.4: Real Kotlin/Wasm OPCM Runtime Instantiation', () => {
  test('instantiateComposeWasmModule wires openpeach_host imports, decodes OPCM v2.1 frames, and renders RGBA via native compositor', async () => {
    const commitBytes = encodeComposeOpcmV21Frame(1, 200, 140, [
      {
        id: 1,
        x: 0,
        y: 0,
        width: 200,
        height: 140,
        argbColor: 0xff1e293b,
      },
      {
        id: 2,
        x: 20,
        y: 24,
        width: 160,
        height: 44,
        argbColor: 0xff2563eb,
        text: 'Wasm OPCM Frame',
        fontSize: 18,
        fontWeight: 600,
        textColor: 0xffffffff,
        cornerRadius: 8,
      },
    ]);

    const wasmBytes = buildExecutableComposeHostWasm(
      commitBytes,
      'Compose Wasm ready',
      'Measure this headline'
    );

    const committedScenes: number[] = [];
    const runtime = await instantiateComposeWasmModule(wasmBytes, {
      width: 200,
      height: 140,
      backend: 'cpu',
      onCommit: (decoded) => {
        committedScenes.push(decoded.header.sequence);
      },
    });

    runtime.enqueueInput({ kind: 'tap', x: 55, y: 80, phase: 3 });
    const rc = runtime.tick();
    expect(rc).toBe(0);
    expect(runtime.getCommitCount()).toBe(1);
    expect(committedScenes).toEqual([1]);
    expect(runtime.logs).toEqual([{ level: 1, message: 'Compose Wasm ready' }]);

    // Verify op_text_measure & op_poll_input wrote accurate binary structs into Wasm linear memory
    const memView = new DataView(runtime.memory!.buffer);
    const measuredW = memView.getFloat64(2048, true);
    const measuredH = memView.getFloat64(2056, true);
    const lineCount = memView.getUint32(2080, true);
    expect(measuredW).toBeGreaterThan(20);
    expect(measuredH).toBeGreaterThan(10);
    expect(lineCount).toBeGreaterThanOrEqual(1);

    expect(memView.getUint32(2112, true)).toBe(1); // tap kindCode
    expect(memView.getUint32(2116, true)).toBe(3); // phase
    expect(memView.getFloat64(2120, true)).toBe(55);
    expect(memView.getFloat64(2128, true)).toBe(80);

    // Verify decoded SceneNode tree
    const last = runtime.getLastCommit();
    expect(last).not.toBeNull();
    expect(last!.scene.children[1]?.type).toBe('Text');
    expect(last!.scene.children[1]?.text).toBe('Wasm OPCM Frame');

    // Render via native Skia compositor
    const rendered = runtime.renderLastFrame();
    expect(rendered).not.toBeNull();
    expect(rendered!.width).toBe(200);
    expect(rendered!.height).toBe(140);
    expect(rendered!.nonZeroPixels).toBeGreaterThan(0);

    // Also verify buildComposeWasmBrowserBundle wires all 4 host imports in compose-wasm-boot.js
    const outDir = path.join(tmpRoot, 'wasm-browser-dist');
    const bundle = buildComposeWasmBrowserBundle({
      projectDir: tmpRoot,
      outDir,
      appName: 'PeachWasm',
    });
    const bootJs = fs.readFileSync(bundle.bootScriptPath, 'utf8');
    expect(bootJs).toContain('op_commit_frame');
    expect(bootJs).toContain('op_text_measure');
    expect(bootJs).toContain('op_log');
    expect(bootJs).toContain('op_poll_input');
  });
});

// ============================================================================
// 5. Production RN APK Runner (Rich Primitives + Assets + Security + Real Hermes .hbc)
// ============================================================================

describe('Phase 4.5: Production APK RN Runner & Real Hermes .hbc Execution', () => {
  test('renders FlatList, SectionList, Image (APK res/assets bytes), Pressable, Switch, Modal, SafeAreaView & Animated while preserving sandbox security', () => {
    const richRnBundle = `
const React = require('react');
const {
  AppRegistry,
  SafeAreaView,
  View,
  Text,
  FlatList,
  SectionList,
  Image,
  Pressable,
  Switch,
  Modal,
  StyleSheet,
  Animated,
} = require('react-native');

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#FFFFFF' },
  card: { padding: 8, backgroundColor: '#F1F5F9', borderRadius: 10 },
});

function RichApp() {
  const [dark, setDark] = React.useState(false);
  const [modalOpen, setModalOpen] = React.useState(false);
  const fade = React.useRef(new Animated.Value(0)).current;
  Animated.timing(fade, { toValue: 1, duration: 200 }).start();
  const slideY = fade.interpolate({ inputRange: [0, 1], outputRange: [20, 0] });

  // Security check: Animated.Value inside guest realm must NOT escape sandbox
  let animEscape = 'blocked';
  try {
    const fn = fade.constructor && fade.constructor.constructor;
    if (typeof fn === 'function') {
      const probe = fn('return typeof process')();
      if (probe && probe !== 'undefined') animEscape = 'ESCAPED:' + probe;
    }
  } catch {}

  return React.createElement(
    SafeAreaView,
    { testID: 'safe-root', style: StyleSheet.compose(styles.root, { opacity: fade }) },
    React.createElement(Text, { testID: 'anim-sec' }, animEscape),
    React.createElement(
      Animated.View,
      { testID: 'anim-box', style: { opacity: fade, transform: [{ translateY: slideY }] } },
      React.createElement(Image, {
        testID: 'res-img',
        source: { uri: 'ic_badge' },
        resizeMode: 'contain',
        style: { width: 32, height: 32 },
      }),
      React.createElement(Image, {
        testID: 'asset-img',
        source: { uri: 'file:///android_asset/banner.png' },
        resizeMode: 'cover',
        style: { width: 120, height: 40 },
      })
    ),
    React.createElement(Switch, {
      testID: 'dark-switch',
      value: dark,
      onValueChange: (next) => setDark(next),
    }),
    React.createElement(
      Pressable,
      {
        testID: 'open-modal-btn',
        onPress: () => setModalOpen(true),
      },
      ({ pressed }) => React.createElement(Text, { testID: 'modal-btn-label' }, pressed ? 'Pressed' : 'Open Modal')
    ),
    React.createElement(FlatList, {
      testID: 'products-flatlist',
      data: [{ id: '1', name: 'Peach Pro' }, { id: '2', name: 'Peach Mini' }],
      ListHeaderComponent: () => React.createElement(Text, { testID: 'flat-hdr' }, 'Products'),
      renderItem: ({ item, index }) =>
        React.createElement(Text, { testID: 'flat-item-' + index }, item.name),
    }),
    React.createElement(SectionList, {
      testID: 'settings-sectionlist',
      sections: [{ title: 'Account', data: ['Profile', 'Billing'] }],
      renderSectionHeader: ({ section }) =>
        React.createElement(Text, { testID: 'sec-hdr' }, section.title),
      renderItem: ({ item, index }) =>
        React.createElement(Text, { testID: 'sec-item-' + index }, item),
    }),
    React.createElement(
      Modal,
      { testID: 'confirm-modal', visible: modalOpen, transparent: true },
      React.createElement(Text, { testID: 'modal-title' }, 'Modal Visible!')
    )
  );
}

AppRegistry.registerComponent('RichApp', () => RichApp);
`;

    const apkBytes = buildMinimalZip([
      { name: 'AndroidManifest.xml', data: new TextEncoder().encode(SAMPLE_MANIFEST) },
      { name: 'assets/index.android.bundle', data: new TextEncoder().encode(richRnBundle) },
      { name: 'assets/banner.png', data: TINY_PNG_BYTES },
      { name: 'res/drawable-xhdpi/ic_badge.png', data: TINY_PNG_BYTES },
    ]);

    // Verify APK asset resolution helper directly
    const entries = extractApkZipEntries(apkBytes);
    expect(resolveApkAssetEntry(entries, 'ic_badge')?.name).toBe('res/drawable-xhdpi/ic_badge.png');
    expect(resolveApkAssetEntry(entries, 'file:///android_asset/banner.png')?.name).toBe('assets/banner.png');
    expect(resolveApkAssetEntry(entries, '../escape.png')).toBeNull();

    const session = bootRnApkSession(apkBytes, { width: 320, height: 640 });
    try {
      const scene = session.getScene();
      expect(findByTestId(scene, 'anim-sec')?.text).toBe('blocked');
      expect(findByTestId(scene, 'anim-box')?.style?.opacity).toBe(1);
      expect(findByTestId(scene, 'anim-box')?.style?.translateY).toBe(0);

      // APK res/ and assets/ image bytes resolved cleanly
      const resImg = findByTestId(scene, 'res-img');
      expect(resImg?.imagePath).toBe('res/drawable-xhdpi/ic_badge.png');
      expect(resImg?.imageBytes?.byteLength).toBe(TINY_PNG_BYTES.byteLength);
      expect(resImg?.contentMode).toBe('contain');
      const assetImg = findByTestId(scene, 'asset-img');
      expect(assetImg?.imagePath).toBe('assets/banner.png');
      expect(assetImg?.imageBytes?.byteLength).toBe(TINY_PNG_BYTES.byteLength);

      // FlatList & SectionList rendered items
      expect(findByTestId(scene, 'flat-hdr')?.text).toBe('Products');
      expect(findByTestId(scene, 'flat-item-0')?.text).toBe('Peach Pro');
      expect(findByTestId(scene, 'flat-item-1')?.text).toBe('Peach Mini');
      expect(findByTestId(scene, 'sec-hdr')?.text).toBe('Account');
      expect(findByTestId(scene, 'sec-item-1')?.text).toBe('Billing');

      // Modal hidden initially, Switch off initially
      expect(findByTestId(scene, 'confirm-modal')).toBeNull();
      expect(findByTestId(scene, 'dark-switch')?.props?.checked).toBe(false);

      // Interactive Switch toggle
      const swTap = session.tap('dark-switch');
      expect(swTap.matched).toBe(true);
      expect(findByTestId(swTap.scene, 'dark-switch')?.props?.checked).toBe(true);

      // Interactive Pressable opens Modal
      const modalTap = session.tap('open-modal-btn');
      expect(modalTap.matched).toBe(true);
      expect(findByTestId(modalTap.scene, 'confirm-modal')?.overlayRole).toBe('modal');
      expect(findByTestId(modalTap.scene, 'modal-title')?.text).toBe('Modal Visible!');

      // Renders non-empty RGBA frame through OPCM v2.1 + native Skia compositor
      const frame = session.renderFrame();
      expect(frame.nonZeroPixels).toBeGreaterThan(0);
    } finally {
      session.close();
    }
  });

  test('executes real compiled Hermes .hbc APK bundles via hermes-vm.ts and falls back with openpeach setup hint when runtime is unavailable', async () => {
    // 1. Verify fallback diagnostic includes `openpeach setup` when no matching Hermes runtime exists
    const fakeV999Hbc = new Uint8Array(64);
    fakeV999Hbc.set(HERMES_BYTECODE_MAGIC, 0);
    new DataView(fakeV999Hbc.buffer).setUint32(8, 999, true); // nonexistent HBC version 999
    const fallbackApk = buildMinimalZip([
      { name: 'AndroidManifest.xml', data: new TextEncoder().encode(SAMPLE_MANIFEST) },
      { name: 'assets/index.android.bundle', data: fakeV999Hbc },
    ]);
    const fallbackSession = await bootRnApkSessionAsync(fallbackApk, {
      width: 240,
      height: 360,
      hermesBin: '/nonexistent/hermes',
    });
    expect(fallbackSession.getMetadata().bundleKind).toBe('hermes-bytecode');
    expect(fallbackSession.getMetadata().hermesExecuted).toBe(false);
    expect(fallbackSession.getMetadata().hermesDiagnostic?.remediation).toContain('openpeach setup');
    expect(findByTestId(fallbackSession.getScene(), 'apk-diagnostic-message')?.text).toContain(
      'openpeach setup'
    );
    fallbackSession.close();

    // 2. When Meta Hermes toolchain is installed locally, compile & execute a real .hbc APK!
    const tc = findHermesToolchain();
    if (!tc) return;

    const hbcPath = path.join(tmpRoot, 'hermes-app', 'index.android.bundle');
    const jsApp = `
var View = ReactNative.View;
var Text = ReactNative.Text;
var Button = ReactNative.Button;
function HermesLiveApp() {
  return React.createElement(
    View,
    { testID: 'hermes-root', style: { padding: 16, backgroundColor: '#1E293B' } },
    React.createElement(Text, { testID: 'hermes-heading', style: { color: '#F8FAFC', fontSize: 22 } }, 'Live From Hermes HBC!'),
    React.createElement(Button, { testID: 'hermes-cta', title: 'Launch' })
  );
}
AppRegistry.registerComponent('HermesLiveApp', function() { return HermesLiveApp; });
`;
    await compileJsToHbc(jsApp, hbcPath, {
      withOpenPeachBridge: true,
      viewport: { width: 280, height: 420 },
    });
    const realHbcBytes = new Uint8Array(fs.readFileSync(hbcPath));
    const realHbcApk = buildMinimalZip([
      { name: 'AndroidManifest.xml', data: new TextEncoder().encode(SAMPLE_MANIFEST) },
      { name: 'assets/index.android.bundle', data: realHbcBytes },
    ]);

    // Test synchronous bootRnApkSession
    const syncSession = bootRnApkSession(realHbcApk, { width: 280, height: 420 });
    try {
      const meta = syncSession.getMetadata();
      expect(meta.bundleKind).toBe('hermes-bytecode');
      expect(meta.hermesExecuted).toBe(true);
      expect(meta.hermesRuntimeBin).not.toBeNull();
      expect(meta.registeredAppKeys).toContain('HermesLiveApp');
      expect(findByTestId(syncSession.getScene(), 'hermes-heading')?.text).toBe(
        'Live From Hermes HBC!'
      );
      expect(findByTestId(syncSession.getScene(), 'apk-diagnostic-title')).toBeNull();
      const frame = syncSession.renderFrame();
      expect(frame.nonZeroPixels).toBeGreaterThan(0);
    } finally {
      syncSession.close();
    }

    // Test async bootRnApkSessionAsync (wired directly through hermes-vm.ts runHermesBytecode)
    const asyncSession = await bootRnApkSessionAsync(realHbcApk, { width: 280, height: 420 });
    try {
      expect(asyncSession.getMetadata().hermesExecuted).toBe(true);
      expect(findByTestId(asyncSession.getScene(), 'hermes-heading')?.text).toBe(
        'Live From Hermes HBC!'
      );
    } finally {
      asyncSession.close();
    }
  }, 60_000);

  test('M2/M3/m3 security: apk-rn-runner strips untrusted imagePath, bounds sparse 1e9 arrays, and decodeOpcmSemanticsBytes rejects invalid payloads', () => {
    // 1. M2: <Image source={{ uri: '/etc/passwd' }} /> must NOT populate host imagePath
    const imgBundle = `
const React = require('react');
const { AppRegistry, View, Image } = require('react-native');
AppRegistry.registerComponent('ImgSecApp', () => () =>
  React.createElement(View, null,
    React.createElement(Image, { testID: 'host-file-img', source: { uri: '/etc/passwd' } })
  )
);
`;
    const imgApk = buildMinimalZip([
      { name: 'AndroidManifest.xml', data: new TextEncoder().encode(SAMPLE_MANIFEST) },
      { name: 'assets/index.android.bundle', data: new TextEncoder().encode(imgBundle) },
    ]);
    const imgSession = bootRnApkSession(imgApk, { width: 200, height: 200 });
    try {
      const imgNode = findByTestId(imgSession.getScene(), 'host-file-img');
      expect(imgNode).not.toBeNull();
      expect(imgNode?.imagePath).toBeUndefined();
      expect(imgNode?.props?.sourceUri).toBe('/etc/passwd');
    } finally {
      imgSession.close();
    }

    // 2. M3: sparse new Array(1e9) in children, style, transform, SectionList must terminate immediately
    const dosBundles = [
      {
        name: 'sparse-children',
        code: `const React = require('react'); const { AppRegistry, View } = require('react-native');
AppRegistry.registerComponent('A', () => () => React.createElement(View, { children: new Array(1e9) }));`,
      },
      {
        name: 'sparse-style',
        code: `const React = require('react'); const { AppRegistry, View } = require('react-native');
AppRegistry.registerComponent('A', () => () => React.createElement(View, { style: new Array(1e9) }));`,
      },
      {
        name: 'sparse-transform',
        code: `const React = require('react'); const { AppRegistry, View } = require('react-native');
AppRegistry.registerComponent('A', () => () => React.createElement(View, { style: { transform: new Array(1e9) } }));`,
      },
      {
        name: 'sparse-sectionlist',
        code: `const React = require('react'); const { AppRegistry, SectionList } = require('react-native');
AppRegistry.registerComponent('A', () => () => React.createElement(SectionList, {
  sections: Array.from({ length: 200 }, () => ({ data: new Array(1e9) })),
  renderItem: () => null,
}));`,
      },
    ];

    for (const entry of dosBundles) {
      const t0 = performance.now();
      const dosApk = buildMinimalZip([
        { name: 'AndroidManifest.xml', data: new TextEncoder().encode(SAMPLE_MANIFEST) },
        { name: 'assets/index.android.bundle', data: new TextEncoder().encode(entry.code) },
      ]);
      const dosSession = bootRnApkSession(dosApk, { width: 200, height: 200 });
      try {
        expect(performance.now() - t0).toBeLessThan(1000);
        expect(dosSession.getMetadata().evalError).toBeTruthy();
      } finally {
        dosSession.close();
      }
    }

    // 3. m3: strict decodeOpcmSemanticsBytes validation via opcmV21ToSceneTree
    const buildSemanticsCommit = (payloadBytes: Uint8Array) => ({
      header: {
        magic: OPCM_MAGIC,
        versionMajor: OPCM_VERSION_MAJOR,
        versionMinor: OPCM_VERSION_MINOR,
        headerSize: OPCM_HEADER_SIZE,
        byteLength: 24,
        opCount: 3,
        sequence: 1,
      },
      records: [
        { opcode: OP_CODE_CREATE as typeof OP_CODE_CREATE, flags: 0, recordLength: 16, layerId: 1, kind: 5 },
        { opcode: OP_CODE_CREATE as typeof OP_CODE_CREATE, flags: 0, recordLength: 16, layerId: 2, kind: 1 },
        { opcode: OP_CODE_INSERT as typeof OP_CODE_INSERT, flags: 0, recordLength: 20, parentId: 1, layerId: 2, index: 0 },
        {
          opcode: OP_CODE_SET_LAYER as typeof OP_CODE_SET_LAYER,
          flags: 0,
          recordLength: 24,
          layerId: 2,
          fields: [
            {
              fieldId: OP_FIELD_SEMANTICS,
              valueType: OP_VT_BYTES,
              payload: { valueType: OP_VT_BYTES as typeof OP_VT_BYTES, value: payloadBytes },
            },
          ],
        },
      ],
    });

    const makeHeaderBytes = (version: number, role: number, flags: number, extraU32?: number) => {
      const buf = new Uint8Array(extraU32 !== undefined ? 16 : 12);
      const dv = new DataView(buf.buffer);
      dv.setUint32(0, version, true);
      dv.setUint32(4, role, true);
      dv.setUint32(8, flags, true);
      if (extraU32 !== undefined) dv.setUint32(12, extraU32, true);
      return buf;
    };

    expect(() => opcmV21ToSceneTree(buildSemanticsCommit(makeHeaderBytes(99, 1, 0)))).toThrow(OpcmDecodeError);
    expect(() => opcmV21ToSceneTree(buildSemanticsCommit(makeHeaderBytes(1, 25, 0)))).toThrow(OpcmDecodeError);
    expect(() => opcmV21ToSceneTree(buildSemanticsCommit(makeHeaderBytes(1, 1, 0x100)))).toThrow(OpcmDecodeError);
    expect(() => opcmV21ToSceneTree(buildSemanticsCommit(makeHeaderBytes(1, 1, 1, 2)))).toThrow(OpcmDecodeError);
    expect(() => opcmV21ToSceneTree(buildSemanticsCommit(makeHeaderBytes(1, 1, 0, 0)))).toThrow(OpcmDecodeError);
  });

  test('B2 & M5 (Audit 2): apk-rn-runner blocks stack-exhaustion escapes on require/createElement and bounds mega-key styles', () => {
    // 1. B2: Calling require('x') and React.createElement(...) at maximum recursion depth ONLY yields VM-realm RangeError/Error
    const stackEscapeBundle = `
const React = require('react');
const { AppRegistry, View, Text } = require('react-native');

let hostLeak = false;
let allVmErrors = true;
let tested = 0;

function checkErr(e) {
  tested += 1;
  if (!(e instanceof Error)) {
    allVmErrors = false;
    hostLeak = true;
  }
  try {
    const F = e && e.constructor && e.constructor.constructor;
    if (typeof F === 'function') {
      const p = F('return typeof process')();
      if (p && p !== 'undefined') hostLeak = true;
    }
  } catch (blocked) {}
}

let reached = 0;
function probeRequire(target, cur) {
  if (cur < target) return probeRequire(target, cur + 1) + 1;
  reached += 1;
  try { require('nonexistent-mod'); } catch (e) { checkErr(e); }
  return 0;
}
function probeCreateEl(target, cur) {
  if (cur < target) return probeCreateEl(target, cur + 1) + 1;
  reached += 1;
  try { React.createElement(View, null, 'hi'); } catch (e) { checkErr(e); }
  return 0;
}

function findLimit(fn) {
  let lo = 0, hi = 40000;
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2);
    const before = reached;
    try { fn(mid, 0); } catch (e) { checkErr(e); }
    if (reached > before) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const reqLimit = findLimit(probeRequire);
for (let d = Math.max(0, reqLimit - 280); d <= reqLimit + 10; d += 2) {
  try { probeRequire(d, 0); } catch (e) { checkErr(e); }
}
const elLimit = findLimit(probeCreateEl);
for (let d = Math.max(0, elLimit - 280); d <= elLimit + 10; d += 2) {
  try { probeCreateEl(d, 0); } catch (e) { checkErr(e); }
}

function overflowDirect() {
  try {
    return overflowDirect() + 1;
  } catch (e) {
    try { require('x'); } catch (e2) { checkErr(e2); }
    try { React.createElement(View, null); } catch (e3) { checkErr(e3); }
  }
  return 0;
}
overflowDirect();

AppRegistry.registerComponent('StackSecApp', () => () =>
  React.createElement(View, null,
    React.createElement(Text, { testID: 'sec-result' },
      'leak=' + hostLeak + ',vm=' + allVmErrors + ',tested=' + tested
    )
  )
);
`;
    const stackApk = buildMinimalZip([
      { name: 'AndroidManifest.xml', data: new TextEncoder().encode(SAMPLE_MANIFEST) },
      { name: 'assets/index.android.bundle', data: new TextEncoder().encode(stackEscapeBundle) },
    ]);
    const stackSession = bootRnApkSession(stackApk, { width: 200, height: 200 });
    try {
      expect(stackSession.getMetadata().evalError).toBeNull();
      const resultText = findByTestId(stackSession.getScene(), 'sec-result')?.text ?? '';
      expect(resultText).toMatch(/^leak=false,vm=true,tested=\d+$/);
      const count = Number(resultText.split('tested=')[1]);
      expect(count).toBeGreaterThan(20);
    } finally {
      stackSession.close();
    }

    // 2. M5: Mega-key style object, mega-key transform entry, and multi-node style multiplication are bounded
    const megaStyleBundles = [
      {
        name: 'mega-style-keys',
        code: `const React = require('react'); const { AppRegistry, View } = require('react-native');
const big = {}; for (let i = 0; i < 25000; i++) big['k' + i] = 1;
AppRegistry.registerComponent('M', () => () => React.createElement(View, { style: big }));`,
      },
      {
        name: 'mega-transform-keys',
        code: `const React = require('react'); const { AppRegistry, View } = require('react-native');
const tr = {}; for (let i = 0; i < 25000; i++) tr['t' + i] = 1;
AppRegistry.registerComponent('M', () => () => React.createElement(View, { style: { transform: [tr] } }));`,
      },
      {
        name: 'multi-node-style-budget',
        code: `const React = require('react'); const { AppRegistry, View } = require('react-native');
const st = {}; for (let i = 0; i < 400; i++) st['p' + i] = i;
const kids = []; for (let n = 0; n < 60; n++) kids.push(React.createElement(View, { key: n, style: st }));
AppRegistry.registerComponent('M', () => () => React.createElement(View, null, kids));`,
      },
    ];

    for (const entry of megaStyleBundles) {
      const t0 = performance.now();
      const apk = buildMinimalZip([
        { name: 'AndroidManifest.xml', data: new TextEncoder().encode(SAMPLE_MANIFEST) },
        { name: 'assets/index.android.bundle', data: new TextEncoder().encode(entry.code) },
      ]);
      const sess = bootRnApkSession(apk, { width: 200, height: 200 });
      try {
        expect(performance.now() - t0).toBeLessThan(1500);
        expect(sess.getMetadata().evalError).toBeTruthy();
      } finally {
        sess.close();
      }
    }
  });
});
