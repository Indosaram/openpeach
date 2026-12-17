/**
 * Icon-font glyphs for the @expo/vector-icons / react-native-vector-icons shim.
 *
 * react-native-vector-icons renders <Text style={{ fontFamily }}>{glyph}</Text>, so an icon is the
 * outline of one glyph of the family's shipped .ttf, looked up through the family's glyphmap JSON.
 * `readVectorIconFont` reads any family straight from the files an app installs (every glyph,
 * any package version); `vectorIconFamilySources` finds those files from the package's own family
 * modules; packages an app has not installed come from generated/vector-icons/
 * (native/vector-icon-extract.ts). Outlines match fontTools' SVGPathPen through
 * TransformPen((1, 0, 0, -1, 0, 0)) glyph for glyph.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import PINNED_VECTOR_ICON_FONTS from './generated/vector-icon-fonts.json';

export interface VectorIconGlyph {
  codepoint: number;
  /** Advance width in font units. */
  advance: number;
  /** Outline in font units, y down, baseline at 0. */
  d: string;
}

export interface VectorIconFont {
  source: string;
  sha256: string;
  unitsPerEm: number;
  /** hhea metrics in font units (descender positive, below the baseline). */
  ascender: number;
  descender: number;
  lineGap: number;
  glyphs: Record<string, VectorIconGlyph>;
}

/**
 * The glyphs the bundled vector-icons shim embeds today, from @expo/vector-icons@13.0.0 and
 * react-native-vector-icons@9.2.0 (test/vector-icon-glyphs.test.ts keeps them equal to
 * generated/vector-icons/).
 */
export const VECTOR_ICON_FONTS: Record<string, VectorIconFont> = PINNED_VECTOR_ICON_FONTS;

type Point = { x: number; y: number; implied: boolean };

/** Python's str() of the coordinate: fontTools keeps explicit points as ints and implied ones as floats. */
function formatCoordinate(value: number, implied: boolean): string {
  return implied && Number.isInteger(value) ? `${value}.0` : String(value);
}

/** fontTools SVGPathPen, including its command-letter elision rules. */
class SvgPathPen {
  private commands: string[] = [];
  private lastCommand: string | undefined;
  private lastX: number | undefined;
  private lastY: number | undefined;

  private point(p: Point): string {
    return `${formatCoordinate(p.x, p.implied)} ${formatCoordinate(p.y, p.implied)}`;
  }

  moveTo(p: Point): void {
    if (this.lastCommand === 'M') this.commands.pop();
    this.commands.push(`M${this.point(p)}`);
    this.lastCommand = 'M';
    this.lastX = p.x;
    this.lastY = p.y;
  }

  lineTo(p: Point): void {
    if (p.x === this.lastX && p.y === this.lastY) return;
    let cmd: string | undefined;
    let pts: string;
    if (p.x === this.lastX) {
      cmd = 'V';
      pts = formatCoordinate(p.y, p.implied);
    } else if (p.y === this.lastY) {
      cmd = 'H';
      pts = formatCoordinate(p.x, p.implied);
    } else if (this.lastCommand === 'M') {
      pts = ` ${this.point(p)}`;
    } else {
      cmd = 'L';
      pts = this.point(p);
    }
    if (cmd) this.lastCommand = cmd;
    this.commands.push((cmd ?? '') + pts);
    this.lastX = p.x;
    this.lastY = p.y;
  }

  /** BasePen.qCurveTo: off-curve points then the on-curve end (null for an all-off-curve contour). */
  qCurveTo(points: Array<Point | null>): void {
    let pts = points;
    if (pts[pts.length - 1] === null) {
      const last = pts[pts.length - 2]!;
      const first = pts[0]!;
      const start = { x: 0.5 * (last.x + first.x), y: 0.5 * (last.y + first.y), implied: true };
      this.moveTo(start);
      pts = [...pts.slice(0, -1), start];
    }
    const on = pts as Point[];
    if (on.length === 1) {
      this.lineTo(on[0]!);
      return;
    }
    for (let i = 0; i < on.length - 2; i++) {
      const a = on[i]!;
      const b = on[i + 1]!;
      this.quad(a, { x: 0.5 * (a.x + b.x), y: 0.5 * (a.y + b.y), implied: true });
    }
    this.quad(on[on.length - 2]!, on[on.length - 1]!);
  }

  private quad(control: Point, end: Point): void {
    this.commands.push(`Q${this.point(control)} ${this.point(end)}`);
    this.lastCommand = 'Q';
    this.lastX = end.x;
    this.lastY = end.y;
  }

  closePath(): void {
    this.commands.push('Z');
    this.lastCommand = 'Z';
    this.lastX = this.lastY;
  }

  get d(): string {
    return this.commands.join('');
  }
}

/** A TrueType (glyf) font: metrics, cmap and outlines, parsed lazily per glyph. */
export class TrueTypeFont {
  readonly unitsPerEm: number;
  readonly ascender: number;
  readonly descender: number;
  readonly lineGap: number;
  private readonly view: DataView;
  private readonly tables = new Map<string, number>();
  private readonly cmap = new Map<number, number>();
  private readonly numberOfHMetrics: number;
  private readonly longLoca: boolean;

  constructor(
    bytes: Uint8Array,
    private readonly name: string
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const numTables = this.view.getUint16(4);
    for (let i = 0; i < numTables; i++) {
      const rec = 12 + i * 16;
      const tag = String.fromCharCode(...bytes.subarray(rec, rec + 4));
      this.tables.set(tag, this.view.getUint32(rec + 8));
    }
    if (!this.tables.has('glyf')) throw new Error(`${name}: not a TrueType (glyf) font`);
    const head = this.table('head');
    this.unitsPerEm = this.view.getUint16(head + 18);
    this.longLoca = this.view.getInt16(head + 50) === 1;
    const hhea = this.table('hhea');
    this.ascender = this.view.getInt16(hhea + 4);
    this.descender = -this.view.getInt16(hhea + 6);
    this.lineGap = this.view.getInt16(hhea + 8);
    this.numberOfHMetrics = this.view.getUint16(hhea + 34);
    this.readCmap();
  }

  private table(tag: string): number {
    const offset = this.tables.get(tag);
    if (offset === undefined) throw new Error(`${this.name}: missing '${tag}' table`);
    return offset;
  }

  /** fontTools getBestCmap order: (3,10), (0,6), (0,4), (3,1), (0,3), (0,2), (0,1), (0,0). */
  private readCmap(): void {
    const cmap = this.table('cmap');
    const subtables = new Map<string, number>();
    const count = this.view.getUint16(cmap + 2);
    for (let i = 0; i < count; i++) {
      const rec = cmap + 4 + i * 8;
      subtables.set(`${this.view.getUint16(rec)},${this.view.getUint16(rec + 2)}`, cmap + this.view.getUint32(rec + 4));
    }
    for (const key of ['3,10', '0,6', '0,4', '3,1', '0,3', '0,2', '0,1', '0,0']) {
      const sub = subtables.get(key);
      if (sub === undefined) continue;
      const format = this.view.getUint16(sub);
      if (format === 4) return this.readCmap4(sub);
      if (format === 12) return this.readCmap12(sub);
    }
    throw new Error(`${this.name}: no format 4 or 12 Unicode cmap`);
  }

  private readCmap4(sub: number): void {
    const segCount = this.view.getUint16(sub + 6) / 2;
    const ends = sub + 14;
    const starts = ends + segCount * 2 + 2;
    const deltas = starts + segCount * 2;
    const rangeOffsets = deltas + segCount * 2;
    for (let s = 0; s < segCount; s++) {
      const end = this.view.getUint16(ends + s * 2);
      const start = this.view.getUint16(starts + s * 2);
      const delta = this.view.getInt16(deltas + s * 2);
      const rangeOffsetAt = rangeOffsets + s * 2;
      const rangeOffset = this.view.getUint16(rangeOffsetAt);
      for (let c = start; c <= end && c !== 0xffff; c++) {
        let gid: number;
        if (rangeOffset === 0) {
          gid = (c + delta) & 0xffff;
        } else {
          const raw = this.view.getUint16(rangeOffsetAt + rangeOffset + (c - start) * 2);
          gid = raw === 0 ? 0 : (raw + delta) & 0xffff;
        }
        if (gid !== 0) this.cmap.set(c, gid);
      }
    }
  }

  private readCmap12(sub: number): void {
    const groups = this.view.getUint32(sub + 12);
    for (let g = 0; g < groups; g++) {
      const rec = sub + 16 + g * 12;
      const start = this.view.getUint32(rec);
      const end = this.view.getUint32(rec + 4);
      const firstGid = this.view.getUint32(rec + 8);
      for (let c = start; c <= end; c++) this.cmap.set(c, firstGid + (c - start));
    }
  }

  glyphId(codepoint: number): number | undefined {
    return this.cmap.get(codepoint);
  }

  advance(gid: number): number {
    const hmtx = this.table('hmtx');
    return this.view.getUint16(hmtx + Math.min(gid, this.numberOfHMetrics - 1) * 4);
  }

  private leftSideBearing(gid: number): number {
    const hmtx = this.table('hmtx');
    return gid < this.numberOfHMetrics
      ? this.view.getInt16(hmtx + gid * 4 + 2)
      : this.view.getInt16(hmtx + this.numberOfHMetrics * 4 + (gid - this.numberOfHMetrics) * 2);
  }

  /** The glyph outline as fontTools draws it through TransformPen((1, 0, 0, -1, 0, 0)) into SVGPathPen. */
  path(gid: number): string {
    const loca = this.table('loca');
    const start = this.longLoca ? this.view.getUint32(loca + gid * 4) : this.view.getUint16(loca + gid * 2) * 2;
    const end = this.longLoca ? this.view.getUint32(loca + gid * 4 + 4) : this.view.getUint16(loca + gid * 2 + 2) * 2;
    const pen = new SvgPathPen();
    if (end === start) return pen.d;
    const at = this.table('glyf') + start;
    const contourCount = this.view.getInt16(at);
    if (contourCount < 0) throw new Error(`${this.name}: composite glyph ${gid} is not supported`);
    const endPts: number[] = [];
    for (let i = 0; i < contourCount; i++) endPts.push(this.view.getUint16(at + 10 + i * 2));
    const pointCount = contourCount ? endPts[contourCount - 1]! + 1 : 0;
    let p = at + 10 + contourCount * 2;
    p += 2 + this.view.getUint16(p);
    const flags: number[] = [];
    while (flags.length < pointCount) {
      const flag = this.view.getUint8(p++);
      flags.push(flag);
      if (flag & 0x08) {
        let repeat = this.view.getUint8(p++);
        while (repeat-- > 0) flags.push(flag);
      }
    }
    const read = (shortBit: number, sameBit: number): number[] => {
      const values: number[] = [];
      let v = 0;
      for (const flag of flags) {
        if (flag & shortBit) {
          const delta = this.view.getUint8(p++);
          v += flag & sameBit ? delta : -delta;
        } else if (!(flag & sameBit)) {
          v += this.view.getInt16(p);
          p += 2;
        }
        values.push(v);
      }
      return values;
    };
    const xs = read(0x02, 0x10);
    const ys = read(0x04, 0x20);
    // fontTools' glyph set draws the outline shifted so that xMin lands on the hmtx left side bearing.
    const xOffset = this.leftSideBearing(gid) - this.view.getInt16(at + 2);
    let first = 0;
    for (const last of endPts) {
      // fontTools Glyph.draw, with the y flip of TransformPen((1, 0, 0, -1, 0, 0)).
      let contour: Point[] = [];
      let onCurve: boolean[] = [];
      for (let i = first; i <= last; i++) {
        contour.push({ x: xs[i]! + xOffset, y: ys[i] === 0 ? 0 : -ys[i]!, implied: false });
        onCurve.push((flags[i]! & 0x01) !== 0);
      }
      first = last + 1;
      if (!onCurve.includes(true)) {
        pen.qCurveTo([...contour, null]);
      } else {
        const firstOn = onCurve.indexOf(true) + 1;
        contour = [...contour.slice(firstOn), ...contour.slice(0, firstOn)];
        onCurve = [...onCurve.slice(firstOn), ...onCurve.slice(0, firstOn)];
        pen.moveTo(contour[contour.length - 1]!);
        while (contour.length) {
          const nextOn = onCurve.indexOf(true) + 1;
          if (nextOn === 1) {
            if (contour.length > 1) pen.lineTo(contour[0]!);
          } else {
            pen.qCurveTo(contour.slice(0, nextOn));
          }
          contour = contour.slice(nextOn);
          onCurve = onCurve.slice(nextOn);
        }
      }
      pen.closePath();
    }
    return pen.d;
  }
}

/**
 * The family's font as the shim needs it, with the glyphs for `names` (every glyph in the glyphmap
 * when omitted). Names the glyphmap or font does not have are left out.
 */
export function readVectorIconFont(
  ttfPath: string,
  glyphmapPath: string,
  source: string,
  names?: Iterable<string>
): VectorIconFont {
  const bytes = readFileSync(ttfPath);
  const font = new TrueTypeFont(bytes, ttfPath);
  const glyphmap = JSON.parse(readFileSync(glyphmapPath, 'utf8')) as Record<string, number | string>;
  const glyphs: Record<string, VectorIconGlyph> = {};
  for (const name of names ?? Object.keys(glyphmap)) {
    const raw = glyphmap[name];
    const codepoint = typeof raw === 'string' ? raw.codePointAt(0) : raw;
    const gid = codepoint === undefined ? undefined : font.glyphId(codepoint);
    if (codepoint === undefined || gid === undefined) continue;
    glyphs[name] = { codepoint, advance: font.advance(gid), d: font.path(gid) };
  }
  return {
    source,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    unitsPerEm: font.unitsPerEm,
    ascender: font.ascender,
    descender: font.descender,
    lineGap: font.lineGap,
    glyphs,
  };
}

export interface VectorIconFamilySource {
  /** Glyphmap JSON (icon name -> codepoint). */
  glyphmap: string;
  /** Font file per style; single-font families use the key `default`. */
  fonts: Record<string, string>;
  /** FontAwesome 5/6 metadata JSON (style -> icon names), when the family is multi-style. */
  meta?: string;
}

const FONT_OR_JSON_IMPORT = /(?:from\s+|require\(\s*)['"]([^'"]+\.(?:ttf|json))['"]/g;
const STYLE_FONT = /(\w+)\s*:\s*require\(\s*['"]([^'"]+\.ttf)['"]\s*\)/g;
const FONT_FILE_NAME = /['"]([\w-]+\.ttf)['"]/;

/**
 * Font and glyphmap files of each family an icon package ships, read from the package's own
 * family modules (`build/<Family>.js` in @expo/vector-icons, `<Family>.js` in
 * react-native-vector-icons). Keyed by family module name (`Ionicons`, `FontAwesome5`, ...).
 * react-native-vector-icons names its font by file name (resolved in `Fonts/`) and picks
 * FontAwesome 5/6 style fonts by name at run time, so those come from `Fonts/<Family>_<Style>.ttf`.
 */
export function vectorIconFamilySources(packageDir: string): Record<string, VectorIconFamilySource> {
  const moduleDir = existsSync(join(packageDir, 'build')) ? join(packageDir, 'build') : packageDir;
  const fontDir = join(packageDir, 'Fonts');
  const shippedFonts = existsSync(fontDir) ? readdirSync(fontDir).filter((f) => f.endsWith('.ttf')) : [];
  const out: Record<string, VectorIconFamilySource> = {};
  for (const file of readdirSync(moduleDir).sort()) {
    if (!/^[A-Z]\w*\.js$/.test(file)) continue;
    const family = file.slice(0, -3);
    const modulePath = join(moduleDir, file);
    const code = readFileSync(modulePath, 'utf8');
    const imports = [...code.matchAll(FONT_OR_JSON_IMPORT)].map((m) => resolve(dirname(modulePath), m[1]!));
    const jsons = imports.filter((p) => p.endsWith('.json') && existsSync(p));
    const glyphmap = jsons.find((p) => !p.endsWith('_meta.json'));
    if (!glyphmap) continue;
    const meta = jsons.find((p) => p.endsWith('_meta.json'));
    const fonts: Record<string, string> = {};
    for (const m of code.matchAll(STYLE_FONT)) fonts[m[1]!] = resolve(dirname(modulePath), m[2]!);
    if (Object.keys(fonts).length === 0) {
      const imported = imports.find((p) => p.endsWith('.ttf'));
      const named = code.match(FONT_FILE_NAME)?.[1];
      if (imported) fonts.default = imported;
      else if (named) fonts.default = join(fontDir, named);
      else if (meta) {
        for (const f of shippedFonts) {
          if (f.startsWith(`${family}_`)) fonts[f.slice(family.length + 1, -4)] = join(fontDir, f);
        }
      }
    }
    if (Object.values(fonts).length === 0 || !Object.values(fonts).every((p) => existsSync(p))) continue;
    out[family] = meta ? { glyphmap, fonts, meta } : { glyphmap, fonts };
  }
  return out;
}

export interface GeneratedVectorIconPackage {
  source: string;
  package: string;
  version: string;
  /** npm `dist.integrity` of the tarball the fonts were read from. */
  integrity: string;
  /** Font file per style (`default` for single-font families) and FontAwesome 5/6 style metadata. */
  families: Record<string, { fonts: Record<string, string>; meta?: Record<string, string[]> }>;
}

const GENERATED_VECTOR_ICONS = join(import.meta.dir, 'generated/vector-icons');
const packageCache = new Map<string, GeneratedVectorIconPackage>();
const fontCache = new Map<string, VectorIconFont>();

function packageDirName(pkg: string, version: string): string {
  return `${pkg.replace('/', '+')}@${version}`;
}

/**
 * The generated version of `pkg` (vector-icon-extract.ts) an app declaring `range` gets: the one
 * with the range's major version. Undefined when that major was not generated.
 */
export function generatedVectorIconVersion(pkg: string, range: string): string | undefined {
  const major = range.match(/\d+/)?.[0];
  if (!major) return undefined;
  const prefix = `${pkg.replace('/', '+')}@${major}.`;
  return readdirSync(GENERATED_VECTOR_ICONS)
    .filter((d) => d.startsWith(prefix))
    .map((d) => d.slice(d.lastIndexOf('@') + 1))[0];
}

/**
 * The @expo/vector-icons range an Expo app gets from its Expo SDK (expo/bundledNativeModules.json):
 * the SDK of its `expo` dependency, else the SDK whose pinned expo-router has the app's expo-router
 * major. Undefined when neither identifies an SDK.
 */
export function expoVectorIconsRange(dependencies: Record<string, string>): string | undefined {
  const table = JSON.parse(readFileSync(join(GENERATED_VECTOR_ICONS, 'expo-sdk.json'), 'utf8')) as {
    sdks: Record<string, { range: string; expoRouter?: string }>;
  };
  const major = (range: string | undefined) => range?.match(/\d+/)?.[0];
  const expo = major(dependencies.expo);
  if (expo) return table.sdks[expo]?.range;
  const router = major(dependencies['expo-router']);
  if (!router) return undefined;
  return Object.values(table.sdks).find((sdk) => major(sdk.expoRouter) === router)?.range;
}

export function generatedVectorIconPackage(pkg: string, version: string): GeneratedVectorIconPackage {
  const key = packageDirName(pkg, version);
  let index = packageCache.get(key);
  if (!index) {
    index = JSON.parse(readFileSync(join(GENERATED_VECTOR_ICONS, key, 'index.json'), 'utf8')) as GeneratedVectorIconPackage;
    packageCache.set(key, index);
  }
  return index;
}

/**
 * A family font of a generated package with the glyphs for `names` (all glyphs when omitted).
 * Undefined when the package has no such family or style.
 */
export function generatedVectorIconFont(
  pkg: string,
  version: string,
  family: string,
  style = 'default',
  names?: Iterable<string>
): VectorIconFont | undefined {
  const file = generatedVectorIconPackage(pkg, version).families[family]?.fonts[style];
  if (!file) return undefined;
  const key = `${packageDirName(pkg, version)}/${file}`;
  let font = fontCache.get(key);
  if (!font) {
    const path = join(GENERATED_VECTOR_ICONS, packageDirName(pkg, version), file);
    font = JSON.parse(gunzipSync(readFileSync(path)).toString('utf8')) as VectorIconFont;
    fontCache.set(key, font);
  }
  if (!names) return font;
  const glyphs: Record<string, VectorIconGlyph> = {};
  for (const name of names) {
    const glyph = font.glyphs[name];
    if (glyph) glyphs[name] = glyph;
  }
  return { ...font, glyphs };
}

const STRING_LITERAL = /(['"`])([^'"`\\\n]+)\1/g;

/** Every string literal in `sources` (icon and symbol names are passed as literals). */
export function sourceStringLiterals(sources: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const source of sources) for (const m of source.matchAll(STRING_LITERAL)) out.add(m[2]!);
  return out;
}
