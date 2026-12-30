import { describe, expect, test } from 'bun:test';
import { comparePage, type PageCapture, type PageRect } from '../src/page-compare';

const SCALE = 3;
const WIDTH = 300;
const HEIGHT = 240;
const options = { scale: SCALE, tolerance: 1, channelTolerance: 0 };
const icon: PageRect = { x: 60, y: 10, width: 12, height: 12 };
const title: PageRect = { x: 10, y: 10, width: 30, height: 8 };

function page(marks: { frame: PageRect; colour?: number; text?: string }[]): PageCapture {
  const rgba = new Uint8Array(WIDTH * HEIGHT * 4).fill(255);
  for (const { frame, colour = 0 } of marks) {
    for (let y = frame.y * SCALE; y < (frame.y + frame.height) * SCALE; y++) {
      for (let x = frame.x * SCALE; x < (frame.x + frame.width) * SCALE; x++) {
        rgba.fill(colour, (y * WIDTH + x) * 4, (y * WIDTH + x) * 4 + 3);
      }
    }
  }
  const elements = marks.flatMap(({ text, frame }) => (text === undefined ? [] : [{ text, frame }]));
  return { width: WIDTH, height: HEIGHT, rgba, elements };
}

const moved = (frame: PageRect, by: number): PageRect => ({ ...frame, x: frame.x + by });
const device = page([{ frame: title, text: 'Threads' }, { frame: icon }]);
const kinds = (actual: PageCapture, masks?: PageRect[]) =>
  comparePage(device, actual, { ...options, masks }).differences.map((one) => one.kind);

describe('comparePage', () => {
  test('passes an identical page and one shifted by exactly the tolerance', () => {
    expect(comparePage(device, device, options)).toEqual({ passed: true, differences: [] });
    expect(kinds(page([{ frame: moved(title, 1), text: 'Threads' }, { frame: moved(icon, 1) }]))).toEqual([]);
  });

  test('fails a mark that moved further than the tolerance', () => {
    const result = comparePage(device, page([{ frame: moved(title, 3), text: 'Threads' }, { frame: icon }]), options);
    expect(result.passed).toBe(false);
    expect(result.differences[0]).toMatchObject({ kind: 'moved-text', text: 'Threads', offset: 3 });
  });

  test('finds a missing icon where it should be', () => {
    const result = comparePage(device, page([{ frame: title, text: 'Threads' }]), options);
    expect(result.differences).toHaveLength(1);
    expect(result.differences[0]).toMatchObject({ kind: 'pixels', frame: icon });
  });

  test('finds a recoloured icon and an extra one', () => {
    expect(kinds(page([{ frame: title, text: 'Threads' }, { frame: icon, colour: 40 }]))).toEqual(['pixels']);
    expect(
      kinds(page([{ frame: title, text: 'Threads' }, { frame: icon }, { frame: { ...icon, y: 50 } }]))
    ).toEqual(['pixels']);
  });

  test('reports cut-off text as both missing and extra', () => {
    expect(kinds(page([{ frame: title, text: 'Thre…' }, { frame: icon }]))).toEqual(['missing-text', 'extra-text']);
  });

  test('pairs repeated text by position, once each', () => {
    const second = { ...title, y: 40 };
    const twice = page([{ frame: title, text: 'Now' }, { frame: second, text: 'Now' }]);
    expect(comparePage(twice, page([{ frame: second, text: 'Now' }, { frame: title, text: 'Now' }]), options).passed).toBe(true);
    const once = comparePage(twice, page([{ frame: title, text: 'Now' }]), options);
    expect(once.differences.map((one) => one.kind)).toEqual(['missing-text', 'pixels']);
  });

  test('ignores a masked region only', () => {
    expect(kinds(page([{ frame: title, text: 'Threads' }]), [icon])).toEqual([]);
    expect(kinds(page([{ frame: icon }]), [icon])).toEqual(['missing-text', 'pixels']);
  });

  test('refuses captures of different sizes', () => {
    expect(() => comparePage(device, { ...device, width: WIDTH - 1 }, options)).toThrow(RangeError);
  });
});
