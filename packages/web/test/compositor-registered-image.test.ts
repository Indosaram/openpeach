import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import type { CanvasKit, Image } from 'canvaskit-wasm';
import { getCanvasKit } from '../../core/src/index.ts';

const WORKER_PATH = path.resolve(import.meta.dir, '../public/compositor-worker.js');

type Registry = {
  registeredImages: Map<number, { bytes: Uint8Array; skImage: Image | null; failed: boolean }>;
  getRegisteredSkImage: (ck: CanvasKit, imageId: number) => Image | null;
};

function loadRegistry(): Registry {
  const src = fs.readFileSync(WORKER_PATH, 'utf8');
  const block = src.match(/const registeredImages = new Map\(\);[\s\S]*?function getRegisteredSkImage[\s\S]*?\n\}/);
  if (!block) throw new Error('compositor-worker.js has no registered image lookup');
  return new Function(`${block[0]}\nreturn { registeredImages, getRegisteredSkImage };`)() as Registry;
}

describe('compositor worker images drawn by id', () => {
  test('decodes a registered image once and returns nothing for an unknown id', async () => {
    const ck = await getCanvasKit();
    const surface = ck.MakeSurface(4, 2);
    if (!surface) throw new Error('no surface');
    const png = surface.makeImageSnapshot().encodeToBytes();
    surface.delete();
    if (!png) throw new Error('no png');

    const { registeredImages, getRegisteredSkImage } = loadRegistry();
    expect(getRegisteredSkImage(ck, 7)).toBeNull();
    registeredImages.set(7, { bytes: png, skImage: null, failed: false });
    const image = getRegisteredSkImage(ck, 7);
    expect([image?.width(), image?.height()]).toEqual([4, 2]);
    expect(getRegisteredSkImage(ck, 7)).toBe(image);
    image?.delete();
  });
});
