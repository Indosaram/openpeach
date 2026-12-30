import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** One physical phone's own values, so an app draws here at its exact size, text and system bars. */
export interface RealDevice {
  model: string | null;
  androidVersion: string | null;
  sdk: number;
  buildId: string | null;
  buildFingerprint: string | null;
  sizePx: { width: number; height: number };
  density: number;
  fontScale: number | null;
  /** A BCP 47 language tag. */
  locale: string | null;
  timeZone: string | null;
  hour24: boolean | null;
  navigationMode: NavigationMode | null;
  insetsPx: { statusBar: number; navigationBar: number; displayCutoutTop: number | null };
  /** A copy of the phone's /system/fonts, with its /system/etc/fonts.xml inside or beside it. */
  fontsDir: string | null;
}

export type NavigationMode = 'gesture' | 'two-button' | 'three-button';
const NAVIGATION_MODES: readonly NavigationMode[] = ['gesture', 'two-button', 'three-button'];

type Fields = Record<string, unknown>;

/**
 * Reads a phone's inventory: the values themselves, or an object that has them as `device`. A value that couldn't be
 * read from the phone is null there, and OpenPeach's own default stands in for it.
 */
export function readRealDevice(file: string): RealDevice {
  const refuse = (name: string, wanted: string): never => {
    throw new Error(`${file}: ${name} must be ${wanted}`);
  };
  const object = (value: unknown, name: string): Fields =>
    typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : refuse(name, 'an object');
  const number = (from: Fields, name: string): number => {
    const value = from[name];
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : refuse(name, 'a number');
  };
  const optional = <T>(from: Fields, name: string, read: () => T): T | null => (from[name] === null || from[name] === undefined ? null : read());
  const text = (from: Fields, name: string): string | null =>
    optional(from, name, () => {
      const value = from[name];
      return typeof value === 'string' ? value : refuse(name, 'a string or null');
    });

  const whole = object(JSON.parse(fs.readFileSync(file, 'utf8')), 'the file');
  const device = whole['device'] === undefined ? whole : object(whole['device'], 'device');
  const size = object(device['sizePx'], 'sizePx');
  const insets = object(device['insetsPx'], 'insetsPx');
  const fontsDir = text(device, 'fontsDir');
  return {
    model: text(device, 'model'),
    androidVersion: text(device, 'androidVersion'),
    sdk: number(device, 'sdk'),
    buildId: text(device, 'buildId'),
    buildFingerprint: text(device, 'buildFingerprint'),
    sizePx: { width: number(size, 'width'), height: number(size, 'height') },
    density: number(device, 'density') || refuse('density', 'above 0'),
    fontScale: optional(device, 'fontScale', () => number(device, 'fontScale')),
    locale: text(device, 'locale'),
    timeZone: text(device, 'timeZone'),
    hour24: optional(device, 'hour24', () => (typeof device['hour24'] === 'boolean' ? device['hour24'] : refuse('hour24', 'true, false or null'))),
    navigationMode: optional(device, 'navigationMode', () =>
      NAVIGATION_MODES.find((mode) => mode === device['navigationMode']) ?? refuse('navigationMode', NAVIGATION_MODES.join(', '))),
    insetsPx: {
      statusBar: number(insets, 'statusBar'),
      navigationBar: number(insets, 'navigationBar'),
      displayCutoutTop: optional(insets, 'displayCutoutTop', () => number(insets, 'displayCutoutTop')),
    },
    fontsDir: fontsDir === null ? null : path.resolve(path.dirname(file), fontsDir),
  };
}

/** A temporary directory with fonts.xml next to its fonts, as Android's parser wants them. Links, because a phone's fonts are its maker's. */
export function linkSystemFonts(fontsDir: string): string {
  const configs = [path.join(fontsDir, 'fonts.xml'), path.join(path.dirname(fontsDir), 'fonts.xml')];
  const config = configs.find((candidate) => fs.existsSync(candidate));
  if (!config) throw new Error(`No fonts.xml in or beside ${fontsDir}`);
  const linked = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-fonts-'));
  for (const name of fs.readdirSync(fontsDir)) if (name !== 'fonts.xml') fs.symlinkSync(path.join(fontsDir, name), path.join(linked, name));
  fs.symlinkSync(config, path.join(linked, 'fonts.xml'));
  return linked;
}
