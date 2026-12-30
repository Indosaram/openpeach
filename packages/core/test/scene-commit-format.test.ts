import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DEVICE_PRESETS } from '../src/device-presets';
import * as format from '../src/scene-commit-format';
import {
  OP_CODE,
  OP_COMMIT,
  OP_CONTENT,
  OP_FIELD,
  OP_HOST_IMPORTS,
  OP_HOST_MODULE,
  OP_IMAGE_RENDERING,
  OP_LINE_BREAK,
  OP_PATH,
  OP_SCREEN_METRICS,
  OP_STYLE,
  OP_TEXT_ALIGN,
  OP_VT,
  OP_VT_SIZE,
  OP_WASM_EXPORTS,
  type Commit,
  type CommitText,
  type Rgba,
  type WasmSignature,
  decodeColorPalette,
  decodeCommit,
  decodeCommitPath,
  decodeCommitText,
  encodeColorPalette,
  encodeCommit,
  encodeCommitPath,
  encodeCommitText,
  screenMetricsFromDevicePreset,
  writeScreenMetrics,
} from '../src/scene-commit-format';
import { SF_SYMBOL_VECTOR_PATHS, type SfSymbolVectorSpec } from '../src/sf-symbols';

const repoRoot = path.resolve(import.meta.dir, '../../..');
const headerSource = readFileSync(
  path.join(repoRoot, 'swift/OpenPeachSDK/Sources/OpenPeachCommit/include/op_commit.h'),
  'utf8'
);
const header = headerSource.replace(/\/\*[\s\S]*?\*\//g, '');
const fixtureDir = path.join(import.meta.dir, 'fixtures/scene-commit');

function headerDefines(): Map<string, number | string> {
  const defines = new Map<string, number | string>();
  for (const [, name, raw] of header.matchAll(/^#define\s+(\w+)[ \t]+(.+?)\s*$/gm)) {
    if (name === undefined || raw === undefined) continue;
    const literal = raw.match(/^(-?)(0x[0-9a-fA-F]+|\d+)u?$/);
    if (literal?.[2] !== undefined) defines.set(name, Number(literal[1] + literal[2]));
    else if (/^"[^"]*"$/.test(raw)) defines.set(name, raw.slice(1, -1));
  }
  return defines;
}

/** Every TS constant under the C macro name it mirrors (GROUP_PREFIX + KEY). */
function mirrorDefines(): Map<string, number | string> {
  const mirror = new Map<string, number | string>();
  const groups: Record<string, Record<string, number>> = {
    OP_COMMIT_: format.OP_COMMIT,
    OP_CODE_: format.OP_CODE,
    OP_VT_: format.OP_VT,
    OP_KIND_: format.OP_KIND,
    OP_CORNER_CURVE_: format.OP_CORNER_CURVE,
    OP_CORNER_: format.OP_CORNER,
    OP_GRAVITY_: format.OP_GRAVITY,
    OP_CONTENT_: format.OP_CONTENT,
    OP_VCMD_: format.OP_VCMD,
    OP_CLIP_FLAG_: format.OP_CLIP_FLAG,
    OP_GRADIENT_: format.OP_GRADIENT,
    OP_IMAGE_RENDERING_: format.OP_IMAGE_RENDERING,
    OP_PATH_: format.OP_PATH,
    OP_FILL_RULE_: format.OP_FILL_RULE,
    OP_LINE_CAP_: format.OP_LINE_CAP,
    OP_LINE_JOIN_: format.OP_LINE_JOIN,
    OP_TEXT_ALIGN_: format.OP_TEXT_ALIGN,
    OP_LINE_BREAK_: format.OP_LINE_BREAK,
    OP_FONT_TRAIT_: format.OP_FONT_TRAIT,
    OP_ANIM_: format.OP_ANIM,
    OP_ANIM_FLAG_: format.OP_ANIM_FLAG,
    OP_FILL_MODE_: format.OP_FILL_MODE,
    OP_CALCULATION_: format.OP_CALCULATION,
    OP_COMPONENT_: format.OP_COMPONENT,
    OP_TOUCH_PHASE_: format.OP_TOUCH_PHASE,
    OP_KEY_PHASE_: format.OP_KEY_PHASE,
    OP_IDIOM_: format.OP_IDIOM,
    OP_STYLE_: format.OP_STYLE,
    OP_ORIENTATION_: format.OP_ORIENTATION,
    OP_STATUS_: format.OP_STATUS,
    OP_TICK_: format.OP_TICK,
    OP_SCREEN_METRICS_: format.OP_SCREEN_METRICS,
    OP_TEXT_METRICS_: format.OP_TEXT_METRICS,
    OP_IMAGE_INFO_: format.OP_IMAGE_INFO,
    OP_FRAME_CLOCK_: format.OP_FRAME_CLOCK,
    OP_SEMANTICS_: format.OP_SEMANTICS,
    OP_ROLE_: format.OP_ROLE,
    OP_SEM_FLAG_: format.OP_SEM_FLAG,
  };
  for (const [prefix, values] of Object.entries(groups)) {
    for (const [key, value] of Object.entries(values)) mirror.set(prefix + key, value);
  }
  for (const [key, size] of Object.entries(OP_VT_SIZE)) mirror.set(`OP_VT_${key}_SIZE`, size);
  for (const [key, field] of Object.entries(OP_FIELD)) {
    mirror.set(`OP_FIELD_${key}`, field.id);
    mirror.set(`OP_FIELD_${key}_TYPE`, field.type);
  }
  mirror.set('OP_HOST_MODULE', OP_HOST_MODULE);
  return mirror;
}

function wasmType(cType: string): WasmSignature['result'] {
  const type = cType.trim();
  if (type === 'void') return null;
  if (type === 'double') return 'f64';
  if (type.includes('*') || /^u?int32_t$/.test(type)) return 'i32';
  throw new Error(`no wasm mapping for C type "${type}"`);
}

function wasmParams(params: string): WasmSignature['params'] {
  if (params.trim() === 'void') return [];
  return params.split(',').map((param) => {
    const declaration = param.trim();
    const type = declaration.replace(/\w+$/, '').trim();
    const result = wasmType(type);
    if (result === null) throw new Error(`void parameter in "${declaration}"`);
    return result;
  });
}

function sortedObject<T>(entries: Iterable<[string, T]>): Record<string, T> {
  return Object.fromEntries([...entries].sort(([a], [b]) => a.localeCompare(b)));
}

interface Fixture {
  name: string;
  byteLength: number;
  commit: Commit;
  hex: string[];
}

function loadFixtures(): Fixture[] {
  return readdirSync(fixtureDir)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) => JSON.parse(readFileSync(path.join(fixtureDir, file), 'utf8')) as Fixture);
}

function hexOf(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex');
}

describe('op_commit.h <-> scene-commit-format.ts parity', () => {
  test('every #define in the header has an equal TS constant and vice versa', () => {
    const defines = headerDefines();
    defines.delete('OP_COMMIT_H');
    expect(defines.size).toBeGreaterThan(150);
    expect(sortedObject(mirrorDefines())).toEqual(sortedObject(defines));
  });

  test('OpenPeachSDK and OpenPeachEmbeddedSDK op_commit.h headers are byte-identical', () => {
    const embeddedHeader = readFileSync(
      path.join(repoRoot, 'swift/OpenPeachEmbeddedSDK/Sources/OpenPeachCommit/include/op_commit.h'),
      'utf8'
    );
    expect(embeddedHeader).toBe(headerSource);
  });

  test('OP_STYLE remains untouched as { LIGHT: 1, DARK: 2 }', () => {
    expect(OP_STYLE).toEqual({ LIGHT: 1, DARK: 2 });
  });

  test('field ids and opcodes are unique', () => {
    const fieldIds = Object.values(OP_FIELD).map((field) => field.id);
    expect(new Set(fieldIds).size).toBe(fieldIds.length);
    expect(new Set(Object.values(OP_CODE)).size).toBe(Object.values(OP_CODE).length);
  });

  test('host import names and wasm signatures match the header prototypes', () => {
    const imports = new Map<string, WasmSignature>();
    for (const [, macroName, result, name, params] of header.matchAll(
      /OP_HOST_IMPORT\((\w+)\)\s+(\w+)\s+(\w+)\(([^)]*)\);/g
    )) {
      if (macroName === undefined || result === undefined || name === undefined || params === undefined) continue;
      expect(macroName).toBe(name);
      imports.set(name, { params: wasmParams(params), result: wasmType(result) });
    }
    expect(sortedObject(imports)).toEqual(sortedObject(Object.entries(OP_HOST_IMPORTS)));
  });

  test('the host-test import table has one member per import', () => {
    const table = header.match(/typedef struct op_host_imports \{([\s\S]*?)\} op_host_imports_t;/)?.[1] ?? '';
    const members = [...table.matchAll(/\(\*(\w+)\)/g)].map((match) => `op_${match[1]}`);
    expect(members.sort()).toEqual(Object.keys(OP_HOST_IMPORTS).sort());
  });

  test('wasm export names and signatures match the header typedefs', () => {
    const exports = new Map<string, WasmSignature>();
    for (const [, result, pointer, name, params] of header.matchAll(
      /typedef\s+(\w+)\s*(\*?)\s*(\w+)_export_t\(([^)]*)\);/g
    )) {
      if (result === undefined || name === undefined || params === undefined) continue;
      exports.set(name, { params: wasmParams(params), result: wasmType(result + (pointer ?? '')) });
    }
    expect(sortedObject(exports)).toEqual(sortedObject(Object.entries(OP_WASM_EXPORTS)));
  });
});

describe('golden commit fixtures', () => {
  const fixtures = loadFixtures();

  test('the fixture set is present', () => {
    expect(fixtures.map((fixture) => fixture.name)).toEqual([
      '01-single-layer',
      '02-nested-text-image',
      '03-shape-and-animations',
      '04-update-commit',
    ]);
  });

  for (const fixture of fixtures) {
    test(`${fixture.name}: encoder reproduces the golden bytes and they decode back`, () => {
      const golden = Buffer.from(fixture.hex.join(''), 'hex');
      expect(golden.length).toBe(fixture.byteLength);
      expect(hexOf(encodeCommit(fixture.commit))).toBe(fixture.hex.join(''));
      expect(decodeCommit(new Uint8Array(golden))).toEqual(fixture.commit);
    });
  }
});

describe('reference codec', () => {
  const singleLayer = loadFixtures()[0];
  if (!singleLayer) throw new Error('missing 01-single-layer fixture');
  const goldenBytes = () => new Uint8Array(Buffer.from(singleLayer.hex.join(''), 'hex'));

  test('header fields sit at the documented little-endian offsets', () => {
    const bytes = goldenBytes();
    const view = new DataView(bytes.buffer);
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('OPCM');
    expect(view.getUint16(OP_COMMIT.HEADER_OFFSET_VERSION_MAJOR, true)).toBe(OP_COMMIT.VERSION_MAJOR);
    expect(view.getUint32(OP_COMMIT.HEADER_OFFSET_BYTE_LENGTH, true)).toBe(bytes.length);
    expect(view.getUint32(OP_COMMIT.HEADER_OFFSET_OP_COUNT, true)).toBe(singleLayer.commit.ops.length);
    expect(view.getUint16(OP_COMMIT.HEADER_SIZE + OP_COMMIT.RECORD_OFFSET_OPCODE, true)).toBe(OP_CODE.CREATE);
  });

  test('a different major version is rejected', () => {
    const bytes = goldenBytes();
    new DataView(bytes.buffer).setUint16(OP_COMMIT.HEADER_OFFSET_VERSION_MAJOR, OP_COMMIT.VERSION_MAJOR + 1, true);
    expect(() => decodeCommit(bytes)).toThrow(format.CommitFormatError);
  });

  test('an unknown opcode from a newer minor version is skipped by its record length', () => {
    const bytes = goldenBytes();
    new DataView(bytes.buffer).setUint16(OP_COMMIT.HEADER_SIZE + OP_COMMIT.RECORD_OFFSET_OPCODE, 0xffff, true);
    expect(decodeCommit(bytes).ops).toEqual(singleLayer.commit.ops.slice(1));
  });

  test('a field with the wrong value type is rejected by the encoder', () => {
    const wrong = {
      sequence: 1,
      ops: [{ op: 'setLayer', id: 1, fields: [{ field: OP_FIELD.OPACITY.id, value: { type: OP_VT.U32, value: 1 } }] }],
    } satisfies Commit;
    expect(() => encodeCommit(wrong)).toThrow(format.CommitFormatError);
  });

  test('a truncated buffer is rejected', () => {
    const bytes = goldenBytes().subarray(0, OP_COMMIT.HEADER_SIZE + 4);
    expect(() => decodeCommit(new Uint8Array(bytes))).toThrow(format.CommitFormatError);
  });

  test('the text encoding (op_text_measure input) and path encoding round-trip on their own', () => {
    const text: CommitText = {
      alignment: OP_TEXT_ALIGN.CENTER,
      lineBreakMode: OP_LINE_BREAK.WORD_WRAP,
      numberOfLines: 0,
      lineSpacing: 2,
      minimumLineHeight: 0,
      maximumLineHeight: 0,
      lineHeightMultiple: 0,
      runs: [
        {
          text: 'Peach \u{1F351}',
          fontFamily: 'Inter',
          fontSize: 15,
          fontWeight: 0,
          fontTraits: 0,
          color: [0, 0, 0, 1],
          kern: 0,
          underlineStyle: 0,
          strikethroughStyle: 0,
          baselineOffset: 0,
        },
      ],
    };
    const encoded = encodeCommitText(text);
    expect(encoded.length % OP_COMMIT.ALIGNMENT).toBe(0);
    expect(decodeCommitText(encoded)).toEqual(text);
    const pathElements = [
      { verb: OP_PATH.MOVE, points: [[1, 2]] as [number, number][] },
      { verb: OP_PATH.CLOSE, points: [] },
    ];
    expect(decodeCommitPath(encodeCommitPath(pathElements))).toEqual(pathElements);
    const content = decodeCommit(
      encodeCommit({ sequence: 1, ops: [{ op: 'setContent', id: 1, content: { kind: OP_CONTENT.TEXT, text } }] })
    ).ops[0];
    expect(content).toEqual({ op: 'setContent', id: 1, content: { kind: OP_CONTENT.TEXT, text } });
  });

  test('v1.2 Liquid Glass & SF Symbol wire fields and color palette round-trip losslessly', () => {
    const palette: Rgba[] = [
      [1, 1, 1, 1],
      [0.2, 0.6, 1, 0.9],
      [1, 0.8, 0, 1],
    ];
    const encodedPalette = encodeColorPalette(palette);
    expect(decodeColorPalette(encodedPalette)).toEqual(palette);

    const commit: Commit = {
      sequence: 7,
      ops: [
        {
          op: 'setLayer',
          id: 42,
          fields: [
            { field: OP_FIELD.BACKDROP_BLUR_SIGMA.id, value: { type: OP_VT.F64, value: 24.5 } },
            { field: OP_FIELD.BACKDROP_TINT.id, value: { type: OP_VT.COLOR, value: [0.95, 0.97, 1, 0.35] } },
            { field: OP_FIELD.GLASS_SPECULAR_OPACITY.id, value: { type: OP_VT.F64, value: 0.42 } },
            {
              field: OP_FIELD.SYMBOL_RENDERING_MODE.id,
              value: { type: OP_VT.U32, value: OP_IMAGE_RENDERING.MULTICOLOR },
            },
            { field: OP_FIELD.FOREGROUND_PALETTE.id, value: { type: OP_VT.BYTES, value: encodedPalette } },
          ],
        },
        {
          op: 'setContent',
          id: 42,
          content: {
            kind: OP_CONTENT.IMAGE,
            imageId: 9,
            renderingMode: OP_IMAGE_RENDERING.HIERARCHICAL,
            tint: [0, 0.48, 1, 1],
          },
        },
      ],
    };

    const encoded = encodeCommit(commit);
    const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
    expect(view.getUint16(OP_COMMIT.HEADER_OFFSET_VERSION_MAJOR, true)).toBe(2);
    expect(view.getUint16(OP_COMMIT.HEADER_OFFSET_VERSION_MINOR, true)).toBe(1);
    expect(decodeCommit(encoded)).toEqual(commit);
    expect(OP_IMAGE_RENDERING).toEqual({
      ORIGINAL: 0,
      TEMPLATE: 1,
      HIERARCHICAL: 2,
      PALETTE: 3,
      MULTICOLOR: 4,
    });
  });

  test('SfSymbolVectorSpec supports backward-compatible multi-layer specs', () => {
    expect(Object.keys(SF_SYMBOL_VECTOR_PATHS).length).toBeGreaterThan(70);
    const multiLayerSpec: SfSymbolVectorSpec = {
      name: 'cloud.rain.fill',
      path: 'M4 14 H20 Z',
      viewBox: { width: 24, height: 24 },
      fillRule: 'nonzero',
      layers: [
        { path: 'M4 14 H20 Z', fillRule: 'nonzero', role: 'primary', multicolorDefault: '#FFFFFF', opacity: 1 },
        { path: 'M8 17 V21 M12 17 V22', role: 'secondary', multicolorDefault: '#38BDF8', opacity: 0.95 },
      ],
    };
    expect(multiLayerSpec.layers).toHaveLength(2);
    expect(multiLayerSpec.layers?.[0]?.role).toBe('primary');
    expect(multiLayerSpec.layers?.[1]?.multicolorDefault).toBe('#38BDF8');
  });

  test('v1.3 OP_FIELD_SEMANTICS round-trips all fields and fails loudly on version/flag mismatch', () => {
    const semBytes = format.encodeSemantics({
      role: format.OP_ROLE.TOGGLE,
      boolValue: true,
      numberValue: 3.5,
      textValue: 'on',
      title: 'Favorites only',
      imageName: 'turtlerock',
      systemImage: 'star.fill',
      actionTarget: 'toggle',
      disabled: true,
    });
    expect(format.decodeSemantics(semBytes)).toEqual({
      role: format.OP_ROLE.TOGGLE,
      roleName: 'Toggle',
      boolValue: true,
      numberValue: 3.5,
      textValue: 'on',
      title: 'Favorites only',
      imageName: 'turtlerock',
      systemImage: 'star.fill',
      actionTarget: 'toggle',
      disabled: true,
    });

    const commit: Commit = {
      sequence: 9,
      ops: [
        { op: 'create', id: 1, kind: format.OP_KIND.ROOT },
        { op: 'create', id: 2, kind: format.OP_KIND.LAYER },
        {
          op: 'setLayer',
          id: 2,
          fields: [{ field: OP_FIELD.SEMANTICS.id, value: { type: OP_VT.BYTES, value: semBytes } }],
        },
        { op: 'insert', parent: 1, id: 2, index: 0 },
      ],
    };
    const encoded = encodeCommit(commit);
    expect(decodeCommit(encoded)).toEqual(commit);

    // Direction 1: Old v1.2 producer (even without OP_FIELD_SEMANTICS) with new v2.0 reader must fail loudly.
    const plainV12 = encodeCommit({
      sequence: 1,
      ops: [{ op: 'create', id: 1, kind: format.OP_KIND.ROOT }],
    });
    const plainV12View = new DataView(plainV12.buffer, plainV12.byteOffset, plainV12.byteLength);
    plainV12View.setUint16(OP_COMMIT.HEADER_OFFSET_VERSION_MAJOR, 1, true);
    plainV12View.setUint16(OP_COMMIT.HEADER_OFFSET_VERSION_MINOR, 2, true);
    expect(() => decodeCommit(plainV12)).toThrow(/unsupported commit format version 1\.2 \(expected 2\.x\)/);

    const downgradedWithSem = encoded.slice();
    const dwView = new DataView(downgradedWithSem.buffer, downgradedWithSem.byteOffset, downgradedWithSem.byteLength);
    dwView.setUint16(OP_COMMIT.HEADER_OFFSET_VERSION_MAJOR, 1, true);
    dwView.setUint16(OP_COMMIT.HEADER_OFFSET_VERSION_MINOR, 2, true);
    expect(() => decodeCommit(downgradedWithSem)).toThrow(/unsupported commit format version 1\.2 \(expected 2\.x\)/);

    // Direction 2: New v2.0 producer with an old v1.2 reader (which checks major === 1) must fail loudly.
    const decodeAsOldV12Reader = (bytes: Uint8Array): void => {
      const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (v.getUint32(OP_COMMIT.HEADER_OFFSET_MAGIC, true) !== OP_COMMIT.MAGIC) {
        throw new format.CommitFormatError('bad magic', 0);
      }
      const major = v.getUint16(OP_COMMIT.HEADER_OFFSET_VERSION_MAJOR, true);
      if (major !== 1) {
        throw new format.CommitFormatError(`unsupported major version ${major}`, 4);
      }
    };
    expect(() => decodeAsOldV12Reader(encoded)).toThrow(/unsupported major version 2/);

    // Semantics payload version mismatch must fail loudly in both decodeSemantics and decodeCommit
    const badVersionBytes = semBytes.slice();
    new DataView(badVersionBytes.buffer).setUint32(0, format.OP_SEMANTICS.VERSION + 1, true);
    expect(() => format.decodeSemantics(badVersionBytes)).toThrow(format.CommitFormatError);
    const badSemCommit = encodeCommit({
      sequence: 10,
      ops: [
        {
          op: 'setLayer',
          id: 2,
          fields: [{ field: OP_FIELD.SEMANTICS.id, value: { type: OP_VT.BYTES, value: badVersionBytes } }],
        },
      ],
    });
    expect(() => decodeCommit(badSemCommit)).toThrow(format.CommitFormatError);

    // Unknown flag bit or unknown role must fail loudly
    const badFlags = new Uint8Array(12);
    const bfv = new DataView(badFlags.buffer);
    bfv.setUint32(0, format.OP_SEMANTICS.VERSION, true);
    bfv.setUint32(4, format.OP_ROLE.BUTTON, true);
    bfv.setUint32(8, 0x8000, true);
    expect(() => format.decodeSemantics(badFlags)).toThrow(format.CommitFormatError);

    const badRole = new Uint8Array(12);
    const brv = new DataView(badRole.buffer);
    brv.setUint32(0, format.OP_SEMANTICS.VERSION, true);
    brv.setUint32(4, format.OP_ROLE.MAX + 1, true);
    brv.setUint32(8, 0, true);
    expect(() => format.decodeSemantics(badRole)).toThrow(format.CommitFormatError);
  });
});

describe('screen metrics from device presets', () => {
  test('op_screen_metrics_t is written from the preset at the header offsets', () => {
    for (const preset of Object.values(DEVICE_PRESETS)) {
      const metrics = screenMetricsFromDevicePreset(preset, { orientation: 'portrait', userInterfaceStyle: OP_STYLE.DARK });
      const view = new DataView(new ArrayBuffer(OP_SCREEN_METRICS.SIZE + 8));
      writeScreenMetrics(view, 8, metrics);
      expect(view.getFloat64(8 + OP_SCREEN_METRICS.OFFSET_WIDTH, true)).toBe(preset.width);
      expect(view.getFloat64(8 + OP_SCREEN_METRICS.OFFSET_HEIGHT, true)).toBe(preset.height);
      expect(view.getFloat64(8 + OP_SCREEN_METRICS.OFFSET_SCALE, true)).toBe(preset.scale);
      expect(view.getFloat64(8 + OP_SCREEN_METRICS.OFFSET_SAFE_AREA_TOP, true)).toBe(preset.safeArea.top);
      expect(view.getFloat64(8 + OP_SCREEN_METRICS.OFFSET_SAFE_AREA_BOTTOM, true)).toBe(preset.safeArea.bottom);
      expect(view.getUint32(8 + OP_SCREEN_METRICS.OFFSET_MAXIMUM_FRAMES_PER_SECOND, true)).toBe(preset.fps);
      expect(view.getUint32(8 + OP_SCREEN_METRICS.OFFSET_USER_INTERFACE_STYLE, true)).toBe(OP_STYLE.DARK);
    }
  });

  test('landscape swaps the size and uses the landscape insets, mirrored for landscapeRight', () => {
    for (const preset of Object.values(DEVICE_PRESETS)) {
      const left = screenMetricsFromDevicePreset(preset, { orientation: 'landscapeLeft', userInterfaceStyle: OP_STYLE.LIGHT });
      const right = screenMetricsFromDevicePreset(preset, { orientation: 'landscapeRight', userInterfaceStyle: OP_STYLE.LIGHT });
      expect([left.width, left.height]).toEqual([preset.height, preset.width]);
      expect([left.safeAreaLeft, left.safeAreaRight]).toEqual([preset.safeAreaLandscape.left, preset.safeAreaLandscape.right]);
      expect([right.safeAreaLeft, right.safeAreaRight]).toEqual([preset.safeAreaLandscape.right, preset.safeAreaLandscape.left]);
    }
  });
});
