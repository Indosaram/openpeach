import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ApkSecurityError,
  createApkCanvasStreamer,
  inspectApkBytes,
  parseAndroidResourcesArsc,
  parseBinaryAndroidManifest,
} from '../src/apk-loader.ts';
import { buildComposeWasmBrowserBundle } from '../src/wasm-compiler.ts';
import { buildRnAndroidGradlePlan } from '../src/rn-android-gradle.ts';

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
    lv.setUint16(8, 0, true); // stored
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

  const total = offset + cdSize + 22;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of localParts) { out.set(p, pos); pos += p.byteLength; }
  for (const p of cdParts) { out.set(p, pos); pos += p.byteLength; }
  out.set(eocd, pos);
  return out;
}

function buildUtf8StringPoolChunk(strings: string[]): Uint8Array {
  const encoded = strings.map((s) => {
    const b = new TextEncoder().encode(s);
    const entry = new Uint8Array(2 + b.length + 1);
    entry[0] = s.length;
    entry[1] = b.length;
    entry.set(b, 2);
    entry[2 + b.length] = 0;
    return entry;
  });
  const offsetsSize = strings.length * 4;
  const stringsStart = 28 + offsetsSize;
  const strDataSize = encoded.reduce((s, e) => s + e.byteLength, 0);
  const paddedSize = Math.ceil((stringsStart + strDataSize) / 4) * 4;
  const buf = new Uint8Array(paddedSize);
  const v = new DataView(buf.buffer);
  v.setUint16(0, 0x0001, true); // RES_STRING_POOL_TYPE
  v.setUint16(2, 28, true);
  v.setUint32(4, paddedSize, true);
  v.setUint32(8, strings.length, true);
  v.setUint32(16, 0x100, true); // UTF-8 flag
  v.setUint32(20, stringsStart, true);

  let relOff = 0;
  encoded.forEach((e, i) => {
    v.setUint32(28 + i * 4, relOff, true);
    buf.set(e, stringsStart + relOff);
    relOff += e.byteLength;
  });
  return buf;
}

function buildSyntheticBinaryManifest(): Uint8Array {
  const strings = [
    'manifest',
    'package',
    'com.openpeach.shop',
    'versionName',
    '2.1.0',
    'activity',
    'name',
    '.MainActivity',
    'uses-permission',
    'android.permission.INTERNET',
  ];
  const pool = buildUtf8StringPoolChunk(strings);

  const makeStartElem = (nameIdx: number, attrs: Array<[number, number]>) => {
    const size = 36 + attrs.length * 20;
    const b = new Uint8Array(size);
    const v = new DataView(b.buffer);
    v.setUint16(0, 0x0102, true); // START_ELEMENT
    v.setUint16(2, 16, true);
    v.setUint32(4, size, true);
    v.setInt32(16, -1, true); // ns
    v.setInt32(20, nameIdx, true);
    v.setUint16(24, 20, true); // attrStart from +16 -> +36
    v.setUint16(26, 20, true); // attrSize
    v.setUint16(28, attrs.length, true);
    attrs.forEach(([kIdx, vIdx], i) => {
      const off = 36 + i * 20;
      v.setInt32(off, -1, true);
      v.setInt32(off + 4, kIdx, true);
      v.setInt32(off + 8, vIdx, true);
      b[off + 15] = 0x03;
      v.setInt32(off + 16, vIdx, true);
    });
    return b;
  };

  const eManifest = makeStartElem(0, [[1, 2], [3, 4]]);
  const eAct = makeStartElem(5, [[6, 7]]);
  const ePerm = makeStartElem(8, [[6, 9]]);
  const total = 8 + pool.byteLength + eManifest.byteLength + eAct.byteLength + ePerm.byteLength;
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  v.setUint16(0, 0x0003, true); // RES_XML_TYPE
  v.setUint16(2, 8, true);
  v.setUint32(4, total, true);
  let pos = 8;
  for (const part of [pool, eManifest, eAct, ePerm]) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

function buildSyntheticResourcesArsc(): Uint8Array {
  const pool = buildUtf8StringPoolChunk(['app_name', 'OpenPeach Shop', 'res/mipmap-xxhdpi/ic_launcher.png']);
  const out = new Uint8Array(12 + pool.byteLength);
  const v = new DataView(out.buffer);
  v.setUint16(0, 0x0002, true); // RES_TABLE_TYPE
  v.setUint16(2, 12, true);
  v.setUint32(4, out.byteLength, true);
  v.setUint32(8, 1, true); // packageCount
  out.set(pool, 12);
  return out;
}

describe('Epic 3.4: Kotlin/Wasm OPCM v2 Browser Bundle, Direct .apk Loader & RN Android Gradle', () => {
  test('inspectApkBytes parses binary AXML AndroidManifest, resources.arsc, RN bundle, DEX, ABIs & streams to Canvas', () => {
    const manifestBytes = buildSyntheticBinaryManifest();
    const arscBytes = buildSyntheticResourcesArsc();

    const parsedManifest = parseBinaryAndroidManifest(manifestBytes);
    expect(parsedManifest.format).toBe('binary-axml');
    expect(parsedManifest.packageName).toBe('com.openpeach.shop');
    expect(parsedManifest.versionName).toBe('2.1.0');
    expect(parsedManifest.launchActivity).toBe('.MainActivity');
    expect(parsedManifest.permissions).toContain('android.permission.INTERNET');

    const parsedArsc = parseAndroidResourcesArsc(arscBytes);
    expect(parsedArsc.valid).toBe(true);
    expect(parsedArsc.packageCount).toBe(1);
    expect(parsedArsc.sampleStrings).toContain('OpenPeach Shop');

    const apkZip = buildMinimalZip([
      { name: 'AndroidManifest.xml', data: manifestBytes },
      { name: 'resources.arsc', data: arscBytes },
      { name: 'classes.dex', data: new Uint8Array([0x64, 0x65, 0x78, 0x0a]) },
      { name: 'assets/index.android.bundle', data: new TextEncoder().encode('console.log("RN Android");') },
      { name: 'lib/arm64-v8a/libhermes.so', data: new Uint8Array([0x7f, 0x45, 0x4c, 0x46]) },
      { name: 'res/mipmap-xxhdpi/ic_launcher.png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
    ]);

    const info = inspectApkBytes(apkZip, 'shop-release.apk');
    expect(info.manifest?.packageName).toBe('com.openpeach.shop');
    expect(info.resources?.valid).toBe(true);
    expect(info.dexFiles).toEqual(['classes.dex']);
    expect(info.nativeAbis).toEqual(['arm64-v8a']);
    expect(info.reactNativeBundlePath).toBe('assets/index.android.bundle');
    expect(info.iconPaths).toEqual(['res/mipmap-xxhdpi/ic_launcher.png']);

    const streamer = createApkCanvasStreamer(info);
    const f1 = streamer.stepFrame();
    expect(f1.frameNumber).toBe(1);
    expect(f1.packageName).toBe('com.openpeach.shop');
    expect(f1.mode).toBe('react-native-bundle');
    streamer.stop();
    expect(() => streamer.stepFrame()).toThrow();
  });

  test('APK ZIP extractor rejects zip-slip path traversal entries', () => {
    const evilZip = buildMinimalZip([
      { name: '../../etc/passwd', data: new TextEncoder().encode('root:x:0:0') },
    ]);
    expect(() => inspectApkBytes(evilZip, 'evil.apk')).toThrow(ApkSecurityError);
  });

  test('buildComposeWasmBrowserBundle emits valid zero-server OPCM v2 Wasm bundle and Kotlin bridge exists', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'openpeach-compose-wasm-'));
    try {
      const bundle = buildComposeWasmBrowserBundle({
        projectDir: dir,
        outDir: join(dir, 'dist'),
        appName: 'Jetsnack',
      });
      expect(bundle.commitProtocol).toBe('OPCM-v2');
      expect(existsSync(bundle.manifestPath)).toBe(true);
      expect(existsSync(bundle.wasmPath)).toBe(true);
      const wasmBytes = readFileSync(bundle.wasmPath);
      const mod = await WebAssembly.compile(wasmBytes);
      expect(mod).toBeDefined();

      const ktBridge = readFileSync(
        join(import.meta.dir, '../../../kotlin/OpenPeachCompose/src/OpenPeachWasmBridge.kt'),
        'utf8'
      );
      expect(ktBridge).toContain('OPCM_MAGIC');
      expect(ktBridge).toContain('encodeFrameCommit');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('buildRnAndroidGradlePlan autolinks Android ReactPackage modules and generates settings.gradle & PackageList.java', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openpeach-rn-gradle-'));
    try {
      const modAndroid = join(dir, 'node_modules', 'react-native-haptic-demo', 'android');
      const srcMain = join(modAndroid, 'src', 'main', 'java', 'com', 'demo');
      mkdirSync(srcMain, { recursive: true });
      writeFileSync(join(modAndroid, 'build.gradle'), "android { namespace 'com.demo.haptic' }\n");
      writeFileSync(
        join(srcMain, 'HapticPackage.kt'),
        'package com.demo.haptic\nclass HapticPackage : ReactPackage {}\n'
      );

      const plan = buildRnAndroidGradlePlan(dir);
      expect(plan.modules).toHaveLength(1);
      expect(plan.modules[0]!.gradleProjectName).toBe(':react-native-haptic-demo');
      expect(plan.modules[0]!.reactPackageClasses).toEqual(['com.demo.haptic.HapticPackage']);
      expect(plan.settingsGradleSnippet).toContain("include ':react-native-haptic-demo'");
      expect(plan.packageListJavaSource).toContain('new com.demo.haptic.HapticPackage()');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
