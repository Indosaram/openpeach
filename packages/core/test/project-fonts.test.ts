import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createSkiaTextMeasurer,
  discoverProjectFonts,
  readProjectFontFace,
  resolveBundledFontsDir,
  resolveProjectFont,
  setProjectFonts,
} from '../src/index.ts';
import { getCanvasKit } from '../src/skia-renderer.ts';
import { SceneCommitApplier } from '../src/scene-commit.ts';
import { commitTextToSceneText } from '../src/swift-host-text.ts';
import {
  encodeCommit,
  OP_CONTENT,
  OP_FONT_TRAIT,
  OP_KIND,
  OP_LINE_BREAK,
  OP_TEXT_ALIGN,
  OP_VCMD,
  type CommitText,
} from '../src/scene-commit-format.ts';

const INTER = path.join(resolveBundledFontsDir(), 'Inter-Variable.ttf');
const MONO = path.join(resolveBundledFontsDir(), 'JetBrainsMono-Variable.ttf');
const tempDirs: string[] = [];

function makeProject(files: Record<string, string | { copyOf: string }>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-fonts-'));
  tempDirs.push(root);
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(root, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    if (typeof content === 'string') fs.writeFileSync(full, content);
    else fs.copyFileSync(content.copyOf, full);
  }
  return root;
}

function face(file: string) {
  const read = readProjectFontFace(new Uint8Array(fs.readFileSync(file)));
  if (!read) throw new Error(`unreadable font ${file}`);
  return read;
}

afterEach(() => {
  setProjectFonts([]);
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('fonts an app bundles', () => {
  test('a variable font answers to its family and to each named instance', () => {
    const mono = face(MONO);
    expect(mono.family).toBe('JetBrains Mono');
    expect(mono.lineHeightRatio).toBeGreaterThan(1);
    setProjectFonts([mono]);

    const family = 'JetBrainsMono-Regular';
    expect(resolveProjectFont('JetBrains Mono', 600)).toEqual({ family, weight: 600 });
    expect(resolveProjectFont('JetBrainsMonoRoman-Bold', 400)).toEqual({ family, weight: 700 });
    expect(resolveProjectFont('JetBrainsMonoRoman-Bold', 300)).toEqual({ family, weight: 300 });
    expect(resolveProjectFont('Unbundled', 400)).toBeNull();
  });

  test('a static family picks the one file closest to the weight and slant asked for', () => {
    const base = face(INTER);
    const file = (postScriptName: string, weight: number, italic: boolean) => ({
      ...base,
      family: 'Serif',
      names: ['Serif', postScriptName],
      postScriptName,
      weight,
      italic,
      instances: [],
    });
    setProjectFonts([file('Serif', 400, false), file('Serif-Italic', 400, true), file('Serif-Bold', 700, false)]);
    expect(resolveProjectFont('serif', 400)).toEqual({ family: 'Serif', weight: 400 });
    expect(resolveProjectFont('Serif-Italic', 400)).toEqual({ family: 'Serif-Italic', weight: 400 });
    expect(resolveProjectFont('Serif', 400, true)).toEqual({ family: 'Serif-Italic', weight: 400 });
    expect(resolveProjectFont('Serif', 600)).toEqual({ family: 'Serif-Bold', weight: 700 });
    expect(resolveProjectFont('SERIF-BOLD', 400)).toEqual({ family: 'Serif-Bold', weight: 700 });
  });

  test('a damaged font is skipped and named, and the other fonts stay', () => {
    const bytes = fs.readFileSync(MONO);
    const table = [...Array(bytes.readUInt16BE(4)).keys()]
      .map((i) => 12 + i * 16)
      .find((record) => bytes.toString('latin1', record, record + 4) === 'fvar')!;
    // The instance count of the variations table, which now runs past the end of the table.
    bytes.writeUInt16BE(0xffff, bytes.readUInt32BE(table + 8) + 12);
    const project = makeProject({
      'Info.plist': '<plist><dict><key>UIAppFonts</key><array><string>Bad.ttf</string><string>Good.ttf</string></array></dict></plist>',
      'Good.ttf': { copyOf: INTER },
    });
    fs.writeFileSync(path.join(project, 'Bad.ttf'), bytes);
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(discoverProjectFonts(project, 'ios').map((f) => f.family)).toEqual(['Inter']);
      expect(warn.mock.calls.flat().join()).toContain(path.join(project, 'Bad.ttf'));
    } finally {
      warn.mockRestore();
    }
  });

  test('rejects bytes that are not a font', () => {
    expect(readProjectFontFace(new Uint8Array(64))).toBeNull();
  });

  test('UIAppFonts is read from Info.plist and from an XcodeGen spec whose fonts sit outside the project', () => {
    const plistApp = makeProject({
      'App/Info.plist': '<plist><dict><key>UIAppFonts</key><array><string>Fonts/Body.ttf</string></array></dict></plist>',
      'App/Fonts/Body.ttf': { copyOf: INTER },
      'App/Fonts/Unlisted.ttf': { copyOf: MONO },
    });
    expect(discoverProjectFonts(plistApp, 'ios').map((f) => path.basename(f.filePath))).toEqual(['Body.ttf']);

    const workspace = makeProject({
      'ios/project.yml':
        'targets:\n  App:\n    sources:\n      - path: ../shared/Code.ttf\n    info:\n      properties:\n        UIAppFonts: [Code.ttf]\n',
      'shared/Code.ttf': { copyOf: MONO },
    });
    expect(discoverProjectFonts(path.join(workspace, 'ios'), 'ios').map((f) => f.family)).toEqual(['JetBrains Mono']);
  });

  test('a binary Info.plist and a link to a font elsewhere in the project are followed', () => {
    const project = makeProject({ 'Shared/Real.ttf': { copyOf: INTER }, 'App/Fonts/.keep': '' });
    // `plutil -convert binary1` of {CFBundleName: "앱", N: 3, UIAppFonts: ["Fonts/Body.ttf"]}.
    fs.writeFileSync(path.join(project, 'App/Info.plist'), Buffer.from('YnBsaXN0MDDTAQIDBAUHUU5aVUlBcHBGb250c1xDRkJ1bmRsZU5hbWUQA6EGXkZvbnRzL0JvZHkudHRmYcVxCA8RHCkrLTwAAAAAAAABAQAAAAAAAAAIAAAAAAAAAAAAAAAAAAAAPw==', 'base64'));
    fs.symlinkSync('../../Shared/Real.ttf', path.join(project, 'App/Fonts/Body.ttf'));
    expect(discoverProjectFonts(project, 'ios').map((f) => f.family)).toEqual(['Inter']);

    const outside = makeProject({ 'Body.ttf': { copyOf: INTER } });
    fs.rmSync(path.join(project, 'App/Fonts/Body.ttf'));
    fs.symlinkSync(path.join(outside, 'Body.ttf'), path.join(project, 'App/Fonts/Body.ttf'));
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    expect(discoverProjectFonts(project, 'ios')).toEqual([]);
    warn.mockRestore();
  });

  test('every face of a collection becomes a font a shaper can read', async () => {
    const project = makeProject({
      'Info.plist': '<plist><dict><key>UIAppFonts</key><array><string>Both.ttc</string></array></dict></plist>',
    });
    const parts = [INTER, MONO].map((file) => fs.readFileSync(file));
    const header = Buffer.alloc(12 + parts.length * 4);
    header.write('ttcf');
    header.writeUInt32BE(0x00010000, 4);
    header.writeUInt32BE(parts.length, 8);
    let at = header.byteLength;
    parts.forEach((part, i) => {
      header.writeUInt32BE(at, 12 + i * 4);
      // Table offsets count from the start of the collection.
      for (let t = 0; t < part.readUInt16BE(4); t++) part.writeUInt32BE(part.readUInt32BE(20 + t * 16) + at, 20 + t * 16);
      at += part.byteLength;
    });
    fs.writeFileSync(path.join(project, 'Both.ttc'), Buffer.concat([header, ...parts]));
    const savedCache = process.env.OPENPEACH_FONT_CACHE_DIR;
    process.env.OPENPEACH_FONT_CACHE_DIR = path.join(project, 'cache');
    try {
      const fonts = discoverProjectFonts(project, 'ios');
      expect(fonts.map((f) => f.family)).toEqual(['Inter', 'JetBrains Mono']);
      const ck = await getCanvasKit();
      const provider = ck.TypefaceFontProvider.Make();
      const bytes = fs.readFileSync(fonts[1]!.filePath);
      provider.registerFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), 'Second');
      const width = (text: string) =>
        createSkiaTextMeasurer(ck, provider)(text, { fontSize: 20, fontFamily: 'Second' }, Infinity)!.lineMetrics![0]!.width;
      // The second face is monospaced.
      expect(width('iiii')).toBeCloseTo(width('WWWW'), 3);
      provider.delete();
    } finally {
      if (savedCache === undefined) delete process.env.OPENPEACH_FONT_CACHE_DIR;
      else process.env.OPENPEACH_FONT_CACHE_DIR = savedCache;
    }
  });

  test('an Android font resource also answers to its resource name', () => {
    const project = makeProject({ 'app/src/main/res/font/code_regular.ttf': { copyOf: MONO } });
    const [font] = discoverProjectFonts(project, 'android');
    expect(font?.names).toContain('code_regular');
    expect(font?.names).toContain('JetBrains Mono');
  });

  test('SDK text asked for by PostScript name is shaped with the family and weight of that face', () => {
    setProjectFonts([face(MONO)]);
    const scene = commitTextToSceneText({
      alignment: OP_TEXT_ALIGN.NATURAL,
      lineBreakMode: OP_LINE_BREAK.TRUNCATE_TAIL,
      numberOfLines: 1,
      lineSpacing: 0,
      lineHeightMultiple: 0,
      minimumLineHeight: 0,
      maximumLineHeight: 0,
      runs: [
        {
          text: 'code',
          fontFamily: 'JetBrainsMonoRoman-Bold',
          fontSize: 14,
          fontWeight: 0,
          fontTraits: 0,
          color: [0, 0, 0, 1],
          kern: 0,
          underlineStyle: 0,
          strikethroughStyle: 0,
          baselineOffset: 0,
        },
      ],
    });
    expect(scene.style.fontFamily).toBe('JetBrainsMono-Regular');
    expect(scene.style.fontWeight).toBe(700);
  });

  test('labels and canvas text carry the font name they were measured with, which the page registers', () => {
    const mono = face(MONO);
    setProjectFonts([mono]);
    const run = { fontSize: 14, fontWeight: 0, fontTraits: OP_FONT_TRAIT.ITALIC, color: [0, 0, 0, 1], kern: 0 } as const;
    for (const fontFamily of ['JetBrainsMonoRoman-Bold', 'jetbrains mono', 'JetBrainsMono-Regular']) {
      const text: CommitText = {
        alignment: OP_TEXT_ALIGN.NATURAL,
        lineBreakMode: OP_LINE_BREAK.TRUNCATE_TAIL,
        numberOfLines: 0,
        lineSpacing: 0,
        lineHeightMultiple: 0,
        minimumLineHeight: 0,
        maximumLineHeight: 0,
        runs: ['a', 'b'].map((letter, i) => ({
          ...run,
          text: letter,
          fontFamily,
          color: [i, 0, 0, 1],
          underlineStyle: 0,
          strikethroughStyle: 0,
          baselineOffset: 0,
        })),
      };
      const applier = new SceneCommitApplier();
      applier.applyBytes(
        encodeCommit({
          sequence: 1,
          ops: [
            { op: 'create', id: 1, kind: OP_KIND.ROOT },
            { op: 'create', id: 2, kind: OP_KIND.LAYER },
            { op: 'create', id: 3, kind: OP_KIND.LAYER },
            { op: 'insert', parent: 1, id: 2, index: 0 },
            { op: 'insert', parent: 1, id: 3, index: 1 },
            { op: 'setContent', id: 2, content: { kind: OP_CONTENT.TEXT, text } },
            {
              op: 'setContent',
              id: 3,
              content: { kind: OP_CONTENT.CANVAS, commands: [{ op: OP_VCMD.DRAW_TEXT, rect: [0, 0, 50, 20], text }] },
            },
          ],
        })
      );
      const [label, canvas] = applier.toSceneInput()!.children!;
      const { fontFamily: measured, fontWeight } = commitTextToSceneText(text).style;
      expect(mono.names).toContain(measured!);
      expect(label!.style).toMatchObject({ fontFamily: measured, fontWeight });
      expect(label!.style!.textRuns!.map((r) => r.fontFamily)).toEqual([measured, measured]);
      expect(canvas!.vectorDrawList!.ops[0]).toMatchObject({ type: 'text', fontFamily: measured, fontWeight });
    }
  });

  test('a bundled font is measured with its own line height', async () => {
    const mono = face(MONO);
    setProjectFonts([mono]);
    const ck = await getCanvasKit();
    const provider = ck.TypefaceFontProvider.Make();
    const bytes = fs.readFileSync(MONO);
    provider.registerFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), mono.family);
    const measured = createSkiaTextMeasurer(ck, provider)('code', { fontSize: 20, fontFamily: mono.family }, Infinity);
    provider.delete();
    const pixel = 1 / 3; // iPhone 17 Pro, the measurer's pixel grid (device-presets.ts scale 3).
    expect(Math.abs(measured!.height - 20 * mono.lineHeightRatio)).toBeLessThanOrEqual(pixel);
  });
});
