/**
 * @openpeach/core — Fonts an app bundles itself (environment-agnostic, no Node imports).
 *
 * `readProjectFontFace` reads the names, weight and named instances a font file declares, and
 * `resolveProjectFont` maps the name an app asks for onto the one face to shape with. The server reads
 * the files, and the page and the compositor worker register the same bytes under `names`, so a scene
 * that carries the resolved name is drawn with the face it was measured with.
 */

export interface ProjectFontInstance {
  postScriptName: string;
  weight: number;
}

export interface ProjectFontFace {
  /** Typographic family name, shared by every weight of the family. */
  family: string;
  /** Every name the face answers to: family, legacy family, full and PostScript names. */
  names: string[];
  /** The one of `names` no other face shares. */
  postScriptName: string;
  /** `OS/2.usWeightClass`. */
  weight: number;
  /** `OS/2.fsSelection` bit 0. */
  italic: boolean;
  /** Named instances of a variable font's `wght` axis; empty for a static font. */
  instances: ProjectFontInstance[];
  /** `(ascender - descender + lineGap) / unitsPerEm` from `hhea`. */
  lineHeightRatio: number;
}

/** What the server tells the page about the running project at `/assets/project/manifest.json`. */
export interface ProjectManifest {
  fonts: Array<ProjectFontFace & { url: string }>;
  /** Pixels per point of every image in the asset catalogs, by image name. */
  imageScales: Record<string, number>;
  /** Catalog images whose `template-rendering-intent` is `template`. */
  templateImages: string[];
  /** Everything after `--` on the command line. */
  launchArguments: readonly string[];
}

/** OpenType `name` table IDs (OpenType spec, "name - Naming Table"). */
const NAME_ID = {
  FAMILY: 1,
  FULL: 4,
  POSTSCRIPT: 6,
  TYPOGRAPHIC_FAMILY: 16,
  VARIATIONS_POSTSCRIPT_PREFIX: 25,
} as const;

/** Table directory of a single SFNT font, or null when the bytes do not hold one. */
function sfntTables(bytes: ArrayBuffer | Uint8Array): Map<string, DataView> | null {
  const view =
    bytes instanceof Uint8Array ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new DataView(bytes);
  if (view.byteLength < 12) return null;
  const count = view.getUint16(4);
  if (12 + count * 16 > view.byteLength) return null;
  const tables = new Map<string, DataView>();
  for (let i = 0; i < count; i++) {
    const record = 12 + i * 16;
    const tag = String.fromCharCode(...[0, 1, 2, 3].map((k) => view.getUint8(record + k)));
    const offset = view.getUint32(record + 8);
    const length = view.getUint32(record + 12);
    if (offset + length <= view.byteLength) {
      tables.set(tag, new DataView(view.buffer, view.byteOffset + offset, length));
    }
  }
  return tables;
}

function lineHeightRatio(tables: Map<string, DataView>): number | null {
  const head = tables.get('head');
  const hhea = tables.get('hhea');
  if (!head || !hhea || head.byteLength < 20 || hhea.byteLength < 10) return null;
  const unitsPerEm = head.getUint16(18);
  if (unitsPerEm === 0) return null;
  const ratio = (hhea.getInt16(4) - hhea.getInt16(6) + hhea.getInt16(8)) / unitsPerEm;
  return ratio > 0 ? ratio : null;
}

/** `(ascender - descender + lineGap) / unitsPerEm` of a font file, or null when it is unreadable. */
export function readFontLineHeightRatio(bytes: ArrayBuffer | Uint8Array): number | null {
  const tables = sfntTables(bytes);
  return tables ? lineHeightRatio(tables) : null;
}

function readNames(name: DataView): Map<number, string> {
  const names = new Map<number, string>();
  if (name.byteLength < 6) return names;
  const count = name.getUint16(2);
  const storage = name.getUint16(4);
  for (let i = 0; i < count && 6 + i * 12 + 12 <= name.byteLength; i++) {
    const record = 6 + i * 12;
    const platform = name.getUint16(record);
    const language = name.getUint16(record + 4);
    const id = name.getUint16(record + 6);
    const length = name.getUint16(record + 8);
    const start = storage + name.getUint16(record + 10);
    if (start + length > name.byteLength) continue;
    // Unicode (0) and Windows (3) records are UTF-16BE; Macintosh (1) font names are ASCII.
    const step = platform === 1 ? 1 : 2;
    let text = '';
    for (let at = start; at + step <= start + length; at += step) {
      text += String.fromCharCode(step === 1 ? name.getUint8(at) : name.getUint16(at));
    }
    // US English Windows records are the names both platforms match on; others only fill gaps.
    if (text && (!names.has(id) || (platform === 3 && language === 0x409))) names.set(id, text);
  }
  return names;
}

function readWeightInstances(fvar: DataView, names: Map<number, string>, family: string): ProjectFontInstance[] {
  if (fvar.byteLength < 16) return [];
  const axesOffset = fvar.getUint16(4);
  const axisCount = fvar.getUint16(8);
  const axisSize = fvar.getUint16(10);
  const instanceCount = fvar.getUint16(12);
  const instanceSize = fvar.getUint16(14);
  let weightAxis = -1;
  for (let i = 0; i < axisCount; i++) {
    // Axis tags are four ASCII bytes; 0x77676874 is 'wght'.
    if (fvar.getUint32(axesOffset + i * axisSize) === 0x77676874) weightAxis = i;
  }
  if (weightAxis < 0) return [];
  const instances: ProjectFontInstance[] = [];
  for (let i = 0; i < instanceCount; i++) {
    const at = axesOffset + axisCount * axisSize + i * instanceSize;
    const coordinates = at + 4;
    const nameId = coordinates + axisCount * 4;
    const declared = instanceSize >= axisCount * 4 + 6 ? names.get(fvar.getUint16(nameId)) : undefined;
    const prefix = names.get(NAME_ID.VARIATIONS_POSTSCRIPT_PREFIX) ?? family;
    const generated = `${prefix}-${names.get(fvar.getUint16(at)) ?? ''}`.replace(/\s+/g, '');
    instances.push({
      postScriptName: declared ?? generated,
      weight: fvar.getInt32(coordinates + weightAxis * 4) / 65536,
    });
  }
  return instances;
}

/** Tag of a TrueType/OpenType collection, "ttcf". */
const COLLECTION_TAG = 0x74746366;

/**
 * Every face of a font file as a font of its own. Text shapers and `FontFace` read only the first
 * face of a collection, so each one's tables are copied out behind their own directory.
 */
export function splitFontCollection(bytes: Uint8Array): Uint8Array[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.byteLength < 12 || view.getUint32(0) !== COLLECTION_TAG) return [bytes];
  const faces = view.getUint32(8);
  if (12 + faces * 4 > view.byteLength) throw new RangeError('the collection lists more fonts than it holds');
  return Array.from({ length: faces }, (_, face) => {
    const directory = view.getUint32(12 + face * 4);
    const count = view.getUint16(directory + 4);
    const directoryLength = 12 + count * 16;
    // Tables start on four-byte boundaries (OpenType spec, "Table Directory").
    const padded = (length: number) => Math.ceil(length / 4) * 4;
    let size = directoryLength;
    for (let i = 0; i < count; i++) {
      const record = directory + 12 + i * 16;
      const length = view.getUint32(record + 12);
      if (view.getUint32(record + 8) + length > bytes.byteLength) throw new RangeError('a font table lies outside the file');
      size += padded(length);
    }
    const font = new Uint8Array(size);
    font.set(bytes.subarray(directory, directory + directoryLength));
    const records = new DataView(font.buffer);
    let at = directoryLength;
    for (let i = 0; i < count; i++) {
      const record = 12 + i * 16;
      const offset = records.getUint32(record + 8);
      const length = records.getUint32(record + 12);
      font.set(bytes.subarray(offset, offset + length), at);
      records.setUint32(record + 8, at);
      at += padded(length);
    }
    return font;
  });
}

/** Reads what a TrueType/OpenType file declares about itself; null for anything else. */
export function readProjectFontFace(bytes: ArrayBuffer | Uint8Array): ProjectFontFace | null {
  try {
    return readFace(bytes);
  } catch (err) {
    // A count or an offset in a damaged table points outside it.
    if (err instanceof RangeError) return null;
    throw err;
  }
}

function readFace(bytes: ArrayBuffer | Uint8Array): ProjectFontFace | null {
  const tables = sfntTables(bytes);
  const nameTable = tables?.get('name');
  if (!tables || !nameTable) return null;
  const names = readNames(nameTable);
  const ratio = lineHeightRatio(tables);
  const family = names.get(NAME_ID.TYPOGRAPHIC_FAMILY) ?? names.get(NAME_ID.FAMILY);
  if (!family || ratio === null) return null;
  const os2 = tables.get('OS/2');
  const fvar = tables.get('fvar');
  const aliases = [NAME_ID.FAMILY, NAME_ID.FULL, NAME_ID.POSTSCRIPT].map((id) => names.get(id));
  return {
    family,
    names: [...new Set([family, ...aliases.filter((name) => name !== undefined)])],
    postScriptName: names.get(NAME_ID.POSTSCRIPT) ?? family,
    weight: os2 && os2.byteLength >= 6 ? os2.getUint16(4) : 400,
    italic: os2 !== undefined && os2.byteLength >= 64 && (os2.getUint16(62) & 1) !== 0,
    instances: fvar ? readWeightInstances(fvar, names, family) : [],
    lineHeightRatio: ratio,
  };
}

let projectFonts: readonly ProjectFontFace[] = [];

/** Installs the running app's own fonts, replacing the previous app's. */
export function setProjectFonts(fonts: readonly ProjectFontFace[]): void {
  projectFonts = fonts;
}

/**
 * The face and CSS weight to shape with when an app asks for `name`, or null when the app bundles no
 * such font. `family` is the face's PostScript name, which selects that one file wherever the
 * project's fonts are registered. The name of one face (PostScript, full or a variable font's instance)
 * stands for that face unless another weight was asked for; a family name picks the closest face.
 */
export function resolveProjectFont(
  name: string,
  weight: number,
  italic = false
): { family: string; weight: number } | null {
  const wanted = name.toLowerCase();
  const matches = (candidate: string) => candidate.toLowerCase() === wanted;
  const isFamily = projectFonts.some((font) => matches(font.family));
  const named = isFamily
    ? undefined
    : projectFonts.find((font) => font.names.some(matches) || font.instances.some((i) => matches(i.postScriptName)));
  if (!isFamily && !named) return null;
  if (named && weight === 400 && (named.italic || !italic)) {
    const instance = named.instances.find((i) => matches(i.postScriptName));
    return { family: named.postScriptName, weight: instance?.weight ?? named.weight };
  }
  const family = named?.family ?? name;
  const slanted = italic || (named?.italic ?? false);
  // A variable font reaches every weight; slant counts before weight, as in CSS font matching.
  const distance = (font: ProjectFontFace) =>
    (font.italic === slanted ? 0 : 1000) + (font.instances.length > 0 ? 0 : Math.abs(font.weight - weight));
  const face = projectFonts
    .filter((font) => font.family.toLowerCase() === family.toLowerCase())
    .reduce((best, font) => (distance(font) < distance(best) ? font : best));
  return { family: face.postScriptName, weight: face.instances.length > 0 ? weight : face.weight };
}

/** Natural line height per point of a bundled font, or null when the app bundles no such font. */
export function projectFontLineHeightRatio(name: string): number | null {
  const face =
    projectFonts.find((font) => font.postScriptName === name) ?? projectFonts.find((font) => font.family === name);
  return face?.lineHeightRatio ?? null;
}
