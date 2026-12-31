import { describe, expect, test } from 'bun:test';
import { isNativeCompositorAvailable } from '../../core/src/compositor-ffi.ts';
import { findByTestId } from '../../core/src/scene.ts';
import {
  ApkSecurityError,
  HERMES_BYTECODE_MAGIC,
  OPCM_HEADER_SIZE,
  OPCM_MAGIC,
  OPCM_VERSION_MAJOR,
  OPCM_VERSION_MINOR,
  OP_CODE_CREATE,
  OP_CODE_INSERT,
  OP_CODE_SET_LAYER,
  OpcmDecodeError,
  bootRnApkSession,
  decodeOpcmV21Commit,
  encodeComposeOpcmV21Frame,
  opcmV21ToSceneTree,
  renderComposeOpcmNative,
} from '../src/index.ts';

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

const SAMPLE_PLAIN_MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<manifest package="com.openpeach.counter" android:versionName="1.4.2" android:versionCode="14">
  <uses-permission android:name="android.permission.INTERNET" />
  <uses-permission android:name="android.permission.VIBRATE" />
  <application>
    <activity android:name=".MainActivity" />
  </application>
</manifest>`;

const INTERACTIVE_COUNTER_RN_BUNDLE = `
const React = require('react');
const {
  AppRegistry,
  View,
  Text,
  TouchableOpacity,
  TextInput,
  ScrollView,
} = require('react-native');

function CounterApp() {
  const [count, setCount] = React.useState(0);
  const [note, setNote] = React.useState('');

  return React.createElement(
    ScrollView,
    { testID: 'main-scroll', style: { flex: 1, padding: 16, backgroundColor: '#F8FAFC' } },
    React.createElement(
      View,
      { testID: 'counter-card', style: { padding: 16, backgroundColor: '#FFFFFF', borderRadius: 12 } },
      React.createElement(
        Text,
        { testID: 'counter-value', style: { fontSize: 24, color: '#0F172A' } },
        'Count: ' + count
      ),
      React.createElement(
        TouchableOpacity,
        {
          testID: 'increment-btn',
          accessibilityLabel: 'Increment',
          onPress: () => setCount((c) => c + 1),
          style: { backgroundColor: '#2563EB', padding: 12, marginTop: 12 },
        },
        React.createElement(Text, { style: { color: '#FFFFFF' } }, 'Increment')
      ),
      React.createElement(TextInput, {
        testID: 'note-input',
        placeholder: 'Add note',
        value: note,
        onChangeText: (val) => setNote(val),
        style: { marginTop: 12 },
      }),
      React.createElement(
        Text,
        { testID: 'note-echo', style: { marginTop: 8, color: '#334155' } },
        'Note: ' + note
      )
    )
  );
}

AppRegistry.registerComponent('OpenPeachCounter', () => CounterApp);
`;

describe('Interactive RN Android .apk Runner', () => {
  test('boots a synthetic RN APK with interactive counter JS bundle, handles tap/typeText/scroll and renders RGBA frames', () => {
    const apkBytes = buildMinimalZip([
      { name: 'AndroidManifest.xml', data: new TextEncoder().encode(SAMPLE_PLAIN_MANIFEST) },
      { name: 'classes.dex', data: new Uint8Array([0x64, 0x65, 0x78, 0x0a]) },
      {
        name: 'assets/index.android.bundle',
        data: new TextEncoder().encode(INTERACTIVE_COUNTER_RN_BUNDLE),
      },
      { name: 'lib/arm64-v8a/libreactnative.so', data: new Uint8Array([0x7f, 0x45, 0x4c, 0x46]) },
    ]);

    const session = bootRnApkSession(apkBytes, {
      device: 'pixel-9',
      width: 240,
      height: 400,
      apkPath: 'counter-debug.apk',
    });

    const meta = session.getMetadata();
    expect(meta.packageName).toBe('com.openpeach.counter');
    expect(meta.launchActivity).toBe('.MainActivity');
    expect(meta.permissions).toEqual([
      'android.permission.INTERNET',
      'android.permission.VIBRATE',
    ]);
    expect(meta.bundleKind).toBe('plain-js');
    expect(meta.registeredAppKeys).toEqual(['OpenPeachCounter']);
    expect(meta.hermesDiagnostic).toBeNull();
    expect(meta.evalError).toBeNull();

    // Initial render
    const initialCount = findByTestId(session.getScene(), 'counter-value');
    expect(initialCount?.text).toBe('Count: 0');

    // Tap by testID
    const tap1 = session.tap('increment-btn');
    expect(tap1.matched).toBe(true);
    expect(findByTestId(tap1.scene, 'counter-value')?.text).toBe('Count: 1');

    // Tap by visible text (walks up from Text child to TouchableOpacity parent)
    const tap2 = session.tap('Increment');
    expect(tap2.matched).toBe(true);
    expect(findByTestId(tap2.scene, 'counter-value')?.text).toBe('Count: 2');

    // Type text into TextInput and verify live state update
    const typed = session.typeText('note-input', 'Ship it');
    expect(typed.matched).toBe(true);
    expect(findByTestId(typed.scene, 'note-input')?.text).toBe('Ship it');
    expect(findByTestId(typed.scene, 'note-echo')?.text).toBe('Note: Ship it');

    // Scroll ScrollView
    const scrolled = session.scroll(120, 'main-scroll');
    expect(scrolled.matched).toBe(true);
    expect(findByTestId(scrolled.scene, 'main-scroll')?.scrollOffset).toBe(120);

    // Render RGBA frame via streamer + OPCM compositor
    const rendered = session.renderFrame();
    expect(rendered.frame.frameNumber).toBe(1);
    expect(rendered.frame.packageName).toBe('com.openpeach.counter');
    expect(rendered.width).toBe(240);
    expect(rendered.height).toBe(400);
    expect(rendered.rgba.byteLength).toBe(240 * 400 * 4);
    expect(rendered.nonZeroPixels).toBeGreaterThan(0);

    session.close();
    expect(() => session.renderFrame()).toThrow();
  });

  test('detects Hermes .hbc bytecode magic without crashing and surfaces structured diagnostic', () => {
    const hbcPayload = new Uint8Array(32);
    hbcPayload.set(HERMES_BYTECODE_MAGIC, 0);
    new DataView(hbcPayload.buffer).setUint32(8, 96, true); // Hermes bytecode v96

    const hbcApk = buildMinimalZip([
      { name: 'AndroidManifest.xml', data: new TextEncoder().encode(SAMPLE_PLAIN_MANIFEST) },
      { name: 'assets/index.android.bundle', data: hbcPayload },
    ]);

    const session = bootRnApkSession(hbcApk, { width: 200, height: 320 });
    const meta = session.getMetadata();

    expect(meta.bundleKind).toBe('hermes-bytecode');
    expect(meta.hermesDiagnostic).not.toBeNull();
    expect(meta.hermesDiagnostic?.detected).toBe(true);
    expect(meta.hermesDiagnostic?.bytecodeVersion).toBe(96);
    expect(meta.hermesDiagnostic?.magicHex).toBe('c6 1f bc 03 c1 03 19 1f');
    expect(meta.hermesDiagnostic?.message).toContain('Hermes bytecode');

    // Diagnostic fallback scene & frame rendering still succeed cleanly
    const diagTitle = findByTestId(session.getScene(), 'apk-diagnostic-title');
    expect(diagTitle?.text).toContain('Hermes Bytecode');

    const frame = session.renderFrame();
    expect(frame.rgba.byteLength).toBe(200 * 320 * 4);
    expect(frame.nonZeroPixels).toBeGreaterThan(0);
    session.close();
  });

  test('inherits APK ZIP security checks and rejects zip-slip entries', () => {
    const evilApk = buildMinimalZip([
      { name: '../../escape.js', data: new TextEncoder().encode('alert(1)') },
    ]);
    expect(() => bootRnApkSession(evilApk)).toThrow(ApkSecurityError);
  });

  test('blocks VM sandbox prototype/codeGeneration escapes and bounds recursive/throwing guest apps', () => {
    const escapeBundle = `
      const React = require('react');
      const { AppRegistry, View, Text, StyleSheet } = require('react-native');
      let leaked = 'blocked';
      const tryFn = (fn) => {
        try {
          if (typeof fn === 'function') {
            const res = fn('return typeof process')();
            if (res && res !== 'undefined') leaked = 'ESCAPED:' + res;
          }
        } catch {}
      };
      // 1. Direct host function .constructor & .prototype
      tryFn(require.constructor);
      tryFn(React.createElement.prototype && React.createElement.prototype.constructor && React.createElement.prototype.constructor.constructor);
      tryFn(React.useState.prototype && React.useState.prototype.constructor && React.useState.prototype.constructor.constructor);
      tryFn(StyleSheet.flatten.prototype && StyleSheet.flatten.prototype.constructor && StyleSheet.flatten.prototype.constructor.constructor);
      // 2. Host Array returned by createElement
      const sampleEl = React.createElement(View, null, 'a', 'b');
      tryFn(sampleEl.children && sampleEl.children.constructor && sampleEl.children.constructor.constructor);
      // 3. Host Error thrown by require(Object.create(null))
      try {
        require(Object.create(null));
      } catch (e) {
        tryFn(e && e.constructor && e.constructor.constructor);
      }
      // 4. Spoofed element with hostile .map() callback thief
      const spoofed = {
        $$openpeachElement: true,
        type: 'View',
        props: {},
        children: { map(cb) { tryFn(cb && cb.constructor); return []; } },
      };
      // 5. Global this constructor
      tryFn(this.constructor && this.constructor.constructor);
      // 6. Verify no trampoline leaked on globalThis
      if (Object.getOwnPropertyNames(globalThis).some((k) => k.includes('Invoke')) || Object.getOwnPropertySymbols(globalThis).length > 0) {
        leaked = 'ESCAPED:trampoline';
      }
      AppRegistry.registerComponent('EscapeCheck', () => () =>
        React.createElement(View, null, spoofed, React.createElement(Text, { testID: 'escape-res' }, leaked))
      );
    `;
    const escapeApk = buildMinimalZip([
      { name: 'AndroidManifest.xml', data: new TextEncoder().encode(SAMPLE_PLAIN_MANIFEST) },
      { name: 'assets/index.android.bundle', data: new TextEncoder().encode(escapeBundle) },
    ]);
    const escapeSession = bootRnApkSession(escapeApk, { width: 200, height: 200 });
    expect(findByTestId(escapeSession.getScene(), 'escape-res')?.text).toBe('blocked');
    escapeSession.close();

    // Shared-reference 2^25 children DAG must hit node budget cleanly instead of hanging/OOMing
    const dagBundle = `
      const React = require('react');
      const { AppRegistry, View } = require('react-native');
      let arr = ['leaf'];
      for (let i = 0; i < 25; i++) arr = [arr, arr];
      AppRegistry.registerComponent('DagApp', () => () => React.createElement(View, null, arr));
    `;
    const dagApk = buildMinimalZip([
      { name: 'AndroidManifest.xml', data: new TextEncoder().encode(SAMPLE_PLAIN_MANIFEST) },
      { name: 'assets/index.android.bundle', data: new TextEncoder().encode(dagBundle) },
    ]);
    const dagSession = bootRnApkSession(dagApk, { width: 200, height: 200 });
    expect(dagSession.getMetadata().evalError).toContain('Maximum children count');
    dagSession.close();

    // Unkeyed ScrollView without testID still updates scrollOffset
    const unkeyedScrollBundle = `
      const React = require('react');
      const { AppRegistry, ScrollView, Text } = require('react-native');
      AppRegistry.registerComponent('ScrollApp', () => () =>
        React.createElement(ScrollView, null, React.createElement(Text, null, 'Body'))
      );
    `;
    const unkeyedApk = buildMinimalZip([
      { name: 'AndroidManifest.xml', data: new TextEncoder().encode(SAMPLE_PLAIN_MANIFEST) },
      { name: 'assets/index.android.bundle', data: new TextEncoder().encode(unkeyedScrollBundle) },
    ]);
    const unkeyedSession = bootRnApkSession(unkeyedApk, { width: 200, height: 200 });
    const unkeyedScroll = unkeyedSession.scroll(85);
    expect(unkeyedScroll.matched).toBe(true);
    expect(unkeyedScroll.scene.children[0]?.scrollOffset).toBe(85);
    unkeyedSession.close();

    // Infinite recursion inside component render must fall back safely without crashing host
    const recursiveBundle = `
      const React = require('react');
      const { AppRegistry } = require('react-native');
      function Loop() { return React.createElement(Loop, null); }
      AppRegistry.registerComponent('LoopApp', () => Loop);
    `;
    const recursiveApk = buildMinimalZip([
      { name: 'AndroidManifest.xml', data: new TextEncoder().encode(SAMPLE_PLAIN_MANIFEST) },
      { name: 'assets/index.android.bundle', data: new TextEncoder().encode(recursiveBundle) },
    ]);
    const recSession = bootRnApkSession(recursiveApk, { width: 200, height: 200 });
    expect(recSession.getMetadata().evalError).toContain('maximum depth');
    expect(findByTestId(recSession.getScene(), 'apk-diagnostic-title')?.text).toContain('Render Error');
    recSession.close();

    // Throwing guest onPress callback must be caught cleanly instead of crashing host
    const throwingTapBundle = `
      const React = require('react');
      const { AppRegistry, TouchableOpacity, Text } = require('react-native');
      AppRegistry.registerComponent('ThrowApp', () => () =>
        React.createElement(
          TouchableOpacity,
          { testID: 'boom-btn', onPress: () => { throw new Error('guest boom'); } },
          React.createElement(Text, null, 'Boom')
        )
      );
    `;
    const throwApk = buildMinimalZip([
      { name: 'AndroidManifest.xml', data: new TextEncoder().encode(SAMPLE_PLAIN_MANIFEST) },
      { name: 'assets/index.android.bundle', data: new TextEncoder().encode(throwingTapBundle) },
    ]);
    const throwSession = bootRnApkSession(throwApk, { width: 200, height: 200 });
    const tapRes = throwSession.tap('boom-btn');
    expect(tapRes.matched).toBe(true);
    expect(throwSession.getMetadata().evalError).toContain('guest boom');
    throwSession.close();
  });
});

describe('Kotlin/Wasm Compose OPCM v2.1 Encoder, Decoder & Native Compositor E2E', () => {
  test('encodes and decodes OPCM v2.1 frames matching OpenPeachWasmBridge.kt and materializes SceneNode tree', () => {
    const bytes = encodeComposeOpcmV21Frame(7, 320, 240, [
      { id: 1, x: 10, y: 20, width: 100, height: 60, argbColor: 0xffff3366 },
      { id: 2, x: 130, y: 40, width: 140, height: 80, argbColor: 0xff22aa55, text: 'Hello Compose' },
    ]);

    const decoded = decodeOpcmV21Commit(bytes);
    expect(decoded.header.magic).toBe(OPCM_MAGIC);
    expect(decoded.header.versionMajor).toBe(OPCM_VERSION_MAJOR);
    expect(decoded.header.versionMinor).toBe(OPCM_VERSION_MINOR);
    expect(decoded.header.headerSize).toBe(OPCM_HEADER_SIZE);
    expect(decoded.header.byteLength).toBe(bytes.byteLength);
    expect(decoded.header.sequence).toBe(7);
    // 2 root ops (CREATE + SET_LAYER) + node 1 (3 ops) + node 2 text (4 ops incl. OP_CODE_SET_CONTENT) = 9 ops
    expect(decoded.header.opCount).toBe(9);
    expect(decoded.records).toHaveLength(9);
    expect(decoded.records[0]!.opcode).toBe(OP_CODE_CREATE);
    expect(decoded.records[2]!.opcode).toBe(OP_CODE_CREATE);
    expect(decoded.records[3]!.opcode).toBe(OP_CODE_INSERT);
    expect(decoded.records[4]!.opcode).toBe(OP_CODE_SET_LAYER);

    const scene = opcmV21ToSceneTree(decoded);
    expect(scene.testID).toBe('opcm-root');
    expect(scene.modelRect).toEqual({ x: 0, y: 0, width: 320, height: 240 });
    expect(scene.children).toHaveLength(2);

    const first = scene.children[0]!;
    expect(first.type).toBe('View');
    expect(first.modelRect).toEqual({ x: 10, y: 20, width: 100, height: 60 });
    expect(first.style?.backgroundColor).toBe('rgba(255, 51, 102, 1)');

    const second = scene.children[1]!;
    expect(second.type).toBe('Text');
    expect(second.text).toBe('Hello Compose');
    expect(second.modelRect).toEqual({ x: 130, y: 40, width: 140, height: 80 });
    expect(second.style?.backgroundColor).toBe('rgba(34, 170, 85, 1)');
  });

  test('strictly rejects malformed or truncated OPCM v2.1 buffers', () => {
    expect(() => decodeOpcmV21Commit(new Uint8Array(10))).toThrow(OpcmDecodeError);

    const badMagic = encodeComposeOpcmV21Frame(1, 100, 100, []);
    badMagic[0] = 0x00;
    expect(() => decodeOpcmV21Commit(badMagic)).toThrow(OpcmDecodeError);

    const badMajor = encodeComposeOpcmV21Frame(1, 100, 100, []);
    new DataView(badMajor.buffer).setUint16(4, 1, true);
    expect(() => decodeOpcmV21Commit(badMajor)).toThrow(OpcmDecodeError);

    const valid = encodeComposeOpcmV21Frame(1, 100, 100, [
      { id: 1, x: 0, y: 0, width: 50, height: 50, argbColor: 0xff00ff00 },
    ]);
    const truncated = valid.slice(0, valid.byteLength - 16);
    expect(() => decodeOpcmV21Commit(truncated)).toThrow(OpcmDecodeError);

    // Trailing undeclared bytes (byteLength > end of last record) must be rejected
    const withTrailing = new Uint8Array(valid.byteLength + 4);
    withTrailing.set(valid, 0);
    new DataView(withTrailing.buffer).setUint32(12, withTrailing.byteLength, true);
    expect(() => decodeOpcmV21Commit(withTrailing)).toThrow(OpcmDecodeError);

    // OP_VT_BYTES 32-bit length overflow (0xfffffffd) must be rejected instead of wrapping align4
    const overflowBuf = new Uint8Array(24 + 24);
    const ov = new DataView(overflowBuf.buffer);
    ov.setUint32(0, OPCM_MAGIC, true);
    ov.setUint16(4, OPCM_VERSION_MAJOR, true);
    ov.setUint16(6, OPCM_VERSION_MINOR, true);
    ov.setUint32(8, 24, true);
    ov.setUint32(12, 48, true);
    ov.setUint32(16, 1, true);
    ov.setUint32(20, 1, true);
    // SET_LAYER record (24 bytes): header(8) + layerId(4) + fieldCount(4) + fieldHdr(4: id=1, type=7 OP_VT_BYTES) + len(4: 0xfffffffd)
    ov.setUint16(24, OP_CODE_SET_LAYER, true);
    ov.setUint32(28, 24, true);
    ov.setUint32(32, 1, true);
    ov.setUint32(36, 1, true);
    ov.setUint16(40, 1, true);
    overflowBuf[42] = 7; // OP_VT_BYTES
    ov.setUint32(44, 0xfffffffd, true);
    expect(() => decodeOpcmV21Commit(overflowBuf)).toThrow(OpcmDecodeError);

    // Cyclic layer insertion (layer 2 -> layer 3 -> layer 2) must throw OpcmDecodeError
    const cyclicCommit = {
      header: {
        magic: OPCM_MAGIC,
        versionMajor: OPCM_VERSION_MAJOR,
        versionMinor: OPCM_VERSION_MINOR,
        headerSize: OPCM_HEADER_SIZE,
        byteLength: 24,
        opCount: 4,
        sequence: 1,
      },
      records: [
        { opcode: OP_CODE_CREATE as typeof OP_CODE_CREATE, flags: 0, recordLength: 16, layerId: 1, kind: 5 },
        { opcode: OP_CODE_CREATE as typeof OP_CODE_CREATE, flags: 0, recordLength: 16, layerId: 2, kind: 1 },
        { opcode: OP_CODE_INSERT as typeof OP_CODE_INSERT, flags: 0, recordLength: 20, parentId: 1, layerId: 2, index: 0 },
        { opcode: OP_CODE_INSERT as typeof OP_CODE_INSERT, flags: 0, recordLength: 20, parentId: 2, layerId: 1, index: 0 },
      ],
    };
    expect(() => opcmV21ToSceneTree(cyclicCommit)).toThrow(OpcmDecodeError);

    // Duplicate OP_CODE_CREATE diamond DAG must NOT exponentially multiply nodes
    const dupCreateRecords: Array<any> = [
      { opcode: OP_CODE_CREATE, flags: 0, recordLength: 16, layerId: 1, kind: 5 },
    ];
    for (let i = 1; i <= 18; i++) {
      dupCreateRecords.push(
        { opcode: OP_CODE_CREATE, flags: 0, recordLength: 16, layerId: i + 1, kind: 1 },
        { opcode: OP_CODE_INSERT, flags: 0, recordLength: 20, parentId: i, layerId: i + 1, index: 0 },
        { opcode: OP_CODE_CREATE, flags: 0, recordLength: 16, layerId: i + 1, kind: 1 },
        { opcode: OP_CODE_INSERT, flags: 0, recordLength: 20, parentId: i, layerId: i + 1, index: 1 }
      );
    }
    const diamondScene = opcmV21ToSceneTree({
      header: {
        magic: OPCM_MAGIC,
        versionMajor: OPCM_VERSION_MAJOR,
        versionMinor: OPCM_VERSION_MINOR,
        headerSize: OPCM_HEADER_SIZE,
        byteLength: 24,
        opCount: dupCreateRecords.length,
        sequence: 1,
      },
      records: dupCreateRecords,
    });
    // Each level has exactly 1 child (linear 19 nodes total, never 2^18)
    let cur = diamondScene;
    let count = 1;
    while (cur.children.length > 0) {
      expect(cur.children).toHaveLength(1);
      cur = cur.children[0]!;
      count += 1;
    }
    expect(count).toBe(19);

    // Deep linear chain > 256 throws OpcmDecodeError cleanly instead of RangeError stack overflow
    const deepRecords: Array<any> = [
      { opcode: OP_CODE_CREATE, flags: 0, recordLength: 16, layerId: 1, kind: 5 },
    ];
    for (let i = 1; i <= 300; i++) {
      deepRecords.push(
        { opcode: OP_CODE_CREATE, flags: 0, recordLength: 16, layerId: i + 1, kind: 1 },
        { opcode: OP_CODE_INSERT, flags: 0, recordLength: 20, parentId: i, layerId: i + 1, index: 0 }
      );
    }
    expect(() =>
      opcmV21ToSceneTree({
        header: {
          magic: OPCM_MAGIC,
          versionMajor: OPCM_VERSION_MAJOR,
          versionMinor: OPCM_VERSION_MINOR,
          headerSize: OPCM_HEADER_SIZE,
          byteLength: 24,
          opCount: deepRecords.length,
          sequence: 1,
        },
        records: deepRecords,
      })
    ).toThrow(OpcmDecodeError);

    // NaN viewport dimensions rejected cleanly
    expect(() => renderComposeOpcmNative(valid, Number.NaN, 100)).toThrow(OpcmDecodeError);
  });

  test('feeds real OPCM v2.1 bytes into NativeCompositorSession.commitAndRender and reads back non-empty RGBA pixels', () => {
    const width = 160;
    const height = 120;
    const commitBytes = encodeComposeOpcmV21Frame(1, width, height, [
      { id: 1, x: 0, y: 0, width: 160, height: 120, argbColor: 0xff102030 },
      { id: 2, x: 20, y: 20, width: 80, height: 60, argbColor: 0xffe63946 },
    ]);

    const result = renderComposeOpcmNative(commitBytes, width, height, { backend: 'cpu' });
    expect(result.width).toBe(width);
    expect(result.height).toBe(height);
    expect(result.rgba.byteLength).toBe(width * height * 4);
    expect(result.nonZeroPixels).toBeGreaterThan(0);

    if (isNativeCompositorAvailable()) {
      expect(result.usedNativeCompositor).toBe(true);
      expect(result.stats).not.toBeNull();
      expect(result.stats!.commitCount).toBeGreaterThanOrEqual(1);
      expect(result.stats!.layerCount).toBeGreaterThanOrEqual(3);
    }

    // Verify center pixel of the red card at (60, 50) matches 0xFFE63946 (230, 57, 70, 255)
    const sampleOff = (50 * width + 60) * 4;
    expect(result.rgba[sampleOff]!).toBeGreaterThanOrEqual(225);
    expect(result.rgba[sampleOff + 1]!).toBeLessThanOrEqual(65);
    expect(result.rgba[sampleOff + 2]!).toBeLessThanOrEqual(78);
    expect(result.rgba[sampleOff + 3]!).toBe(255);
  });
});
