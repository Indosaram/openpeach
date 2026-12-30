import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hostDeviceForReal } from '../src/framework-host.ts';
import { linkSystemFonts, readRealDevice } from '../src/real-device.ts';

const made: string[] = [];
const directory = () => {
  const at = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-real-device-'));
  made.push(at);
  return at;
};
afterEach(() => {
  for (const at of made.splice(0)) fs.rmSync(at, { recursive: true, force: true });
});

const PHONE = {
  model: 'PH-1', androidVersion: '13', sdk: 33, buildId: 'AB1C', buildFingerprint: 'maker/product/device:13/AB1C/7:user/release-keys',
  sizePx: { width: 1000, height: 2000 }, density: 400, fontScale: 1.15, locale: 'pt-BR', timeZone: 'America/Sao_Paulo', hour24: true,
  navigationMode: 'three-button', insetsPx: { statusBar: 90, navigationBar: 110, displayCutoutTop: 80 }, fontsDir: 'fonts',
};
const written = (inventory: unknown) => {
  const file = path.join(directory(), 'device.json');
  fs.writeFileSync(file, JSON.stringify(inventory));
  return file;
};

test('a phone inventory becomes the exact screen, bars, language and clock the framework starts with', () => {
  const file = written({ device: PHONE, pages: [] });
  const phone = readRealDevice(file);
  expect(phone.fontsDir).toBe(path.join(path.dirname(file), 'fonts'));
  expect(hostDeviceForReal(phone, 33, { dark: false, fontScale: 1 })).toEqual({
    // Before Android 15 an app's height in dp leaves out both bars: (2000 - 90 - 110) / 2.5.
    qualifiers: 'b+pt+BR-sw400dp-w400dp-h720dp-port-notnight-400dpi',
    widthPx: 1000, heightPx: 2000, topInsetPx: 90, bottomInsetPx: 110, cutoutTopPx: 80,
    navigation: 0, fontScale: 1.15, hour24: true,
    build: { model: 'PH-1', id: 'AB1C', fingerprint: 'maker/product/device:13/AB1C/7:user/release-keys' },
  });
  // The dashboard's own settings come on top of the phone's.
  const chosen = hostDeviceForReal(phone, 35, { dark: true, fontScale: 1.5 });
  expect(chosen.qualifiers).toBe('b+pt+BR-sw400dp-w400dp-h800dp-port-night-400dpi');
  expect(chosen.fontScale).toBeCloseTo(1.15 * 1.5);
});

test('a value that was not read from the phone leaves the default, and a wrong one is refused by name', () => {
  const unread = { model: null, buildId: null, buildFingerprint: null, fontScale: null, locale: null, timeZone: null, hour24: null, navigationMode: null, fontsDir: null };
  const phone = readRealDevice(written({ ...PHONE, ...unread, insetsPx: { statusBar: 90, navigationBar: 110, displayCutoutTop: null } }));
  expect(hostDeviceForReal(phone, 33, { dark: false, fontScale: 1 })).toEqual({
    qualifiers: 'sw400dp-w400dp-h720dp-port-notnight-400dpi', widthPx: 1000, heightPx: 2000, topInsetPx: 90, bottomInsetPx: 110, navigation: 2, fontScale: 1, build: {},
  });
  expect(() => readRealDevice(written({ ...PHONE, density: '400' }))).toThrow('density must be a number');
  expect(() => readRealDevice(written({ ...PHONE, navigationMode: 'swipe' }))).toThrow('navigationMode must be gesture, two-button, three-button');
});

test('a phone\'s fonts are linked next to the fonts.xml beside them, not copied', () => {
  const copy = directory();
  fs.mkdirSync(path.join(copy, 'fonts'));
  fs.writeFileSync(path.join(copy, 'fonts', 'Phone-Regular.ttf'), 'font');
  expect(() => linkSystemFonts(path.join(copy, 'fonts'))).toThrow('No fonts.xml');
  fs.writeFileSync(path.join(copy, 'fonts.xml'), '<familyset/>');
  const linked = linkSystemFonts(path.join(copy, 'fonts'));
  made.push(linked);
  expect(fs.readdirSync(linked).sort()).toEqual(['Phone-Regular.ttf', 'fonts.xml']);
  expect(fs.readlinkSync(path.join(linked, 'Phone-Regular.ttf'))).toBe(path.join(copy, 'fonts', 'Phone-Regular.ttf'));
});
