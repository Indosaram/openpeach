import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFrameSplitter, readChunks, type CModuleLaunch } from '../src/c-module-bridge.ts';
import { CModuleHost, handleCModuleRequest } from '../src/c-module-host.ts';
import { C_FRAME, CFrameReader, CFrameWriter } from '../src/c-module-interface.ts';
import type { PreparedCModules } from '../src/c-module-library.ts';
import { FakeApp } from './c-module-fake-app.ts';
import { hostCLibrary, launchDirectly } from './c-module-testing.ts';

const HEADER = `#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#define SHELF_KEY_BYTES (8 + 8)
typedef struct Shelf Shelf;
typedef struct Crate Crate;
typedef void (*ShelfHear)(void *context, int32_t number);
enum ShelfKind : uint8_t { ShelfWood = 3, ShelfSteel = 7 };
typedef struct { enum ShelfKind kind; uint8_t rows; uint16_t weight; int32_t number; } ShelfLabel;

Shelf *shelf_open(int32_t number);
void shelf_close(Shelf *shelf);
int32_t shelf_number(const Shelf *shelf);
const Crate *shelf_crate(const Shelf *shelf);
int64_t shelf_sum(const int32_t *numbers, size_t count);
size_t shelf_length(const char *text);
void shelf_key(uint8_t key[SHELF_KEY_BYTES]);
bool shelf_fill(uint8_t *bytes, size_t *length);
void shelf_split(int32_t total, int32_t parts, int32_t shares[parts]);
void shelf_dump(uint8_t *bytes);
void shelf_corners(float *corners);
int32_t shelf_at(const Shelf *shelf, const int32_t *numbers, size_t index);
void shelf_draw(const char *text, int font_size);
uintptr_t shelf_address(const Shelf *shelf);
size_t shelf_huge(void);
int32_t shelf_read(const ShelfLabel *label);
const char *shelf_environment(const char *name);
void shelf_listen(ShelfHear hear, void *context);
void shelf_flush(int32_t times);
void shelf_work(int32_t seconds);
void shelf_hang(void);
`;

const SOURCE = `#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
struct Crate { int32_t weight; };
struct Shelf { int32_t number; struct Crate crate; };
static ShelfHear listener;
static void *listener_context;

Shelf *shelf_open(int32_t number) {
  Shelf *shelf = calloc(1, sizeof *shelf);
  shelf->number = number;
  return shelf;
}
void shelf_close(Shelf *shelf) { free(shelf); }
int32_t shelf_number(const Shelf *shelf) { return shelf->number; }
const Crate *shelf_crate(const Shelf *shelf) { return &shelf->crate; }
int64_t shelf_sum(const int32_t *numbers, size_t count) {
  int64_t sum = 0;
  for (size_t at = 0; at < count; at++) sum += numbers[at];
  return sum;
}
size_t shelf_length(const char *text) { return strlen(text); }
void shelf_key(uint8_t key[SHELF_KEY_BYTES]) { for (int at = 0; at < SHELF_KEY_BYTES; at++) key[at] += at; }
bool shelf_fill(uint8_t *bytes, size_t *length) {
  size_t needed = 4000;
  bool fits = *length >= needed;
  if (fits) memset(bytes, 7, needed);
  *length = needed;
  return fits;
}
void shelf_split(int32_t total, int32_t parts, int32_t shares[parts]) {
  for (int32_t at = 0; at < parts; at++) shares[at] = total / parts;
}
void shelf_dump(uint8_t *bytes) { memset(bytes, 7, 4000); }
void shelf_corners(float *corners) { memset(corners, 0, 8 * sizeof *corners); }
int32_t shelf_at(const Shelf *shelf, const int32_t *numbers, size_t index) { return numbers[index]; }
void shelf_draw(const char *text, int font_size) {}
uintptr_t shelf_address(const Shelf *shelf) { return (uintptr_t)shelf; }
size_t shelf_huge(void) { return 5000000000; }
int32_t shelf_read(const ShelfLabel *label) {
  return label->kind * 10000 + label->rows * 1000 + label->weight * 100 + label->number;
}
const char *shelf_environment(const char *name) { return getenv(name); }
void shelf_listen(ShelfHear hear, void *context) { listener = hear; listener_context = context; }
static void *tell(void *times) {
  for (intptr_t at = 1; at <= (intptr_t)times; at++) listener(listener_context, (int32_t)at);
  return NULL;
}
void shelf_flush(int32_t times) {
  pthread_t worker;
  pthread_create(&worker, NULL, tell, (void *)(intptr_t)times);
  pthread_join(worker, NULL);
}
void shelf_work(int32_t milliseconds) { usleep(milliseconds * 1000); }
void shelf_hang(void) { for (;;) pause(); }
`;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-c-safety-'));
let prepared: PreparedCModules;
beforeAll(async () => {
  prepared = await hostCLibrary(path.join(root, 'shelf'), 'shelf', HEADER, SOURCE);
}, 300_000);
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

type Cells = (frame: CFrameWriter) => void;

/** One call as a page sends it, with whatever the page likes in it. */
function call(name: string, cells: Cells = () => {}): Uint8Array<ArrayBuffer> {
  const frame = new CFrameWriter();
  frame.integer(C_FRAME.call);
  frame.integer(prepared.hosted!.interface.functions.findIndex((fn) => fn.name === name));
  cells(frame);
  return frame.finish();
}

/** Posts frames to the endpoint like a page that has read its source. */
async function openPage(host: CModuleHost) {
  const request = async (action: string, body?: Uint8Array<ArrayBuffer>): Promise<Response> =>
    (await handleCModuleRequest(
      new Request(`http://localhost/api/c-modules/${action}`, { method: 'POST', body: body ?? null }),
      { timeout: () => {} },
      host,
      () => null
    ))!;
  const opened = Promise.withResolvers<Uint8Array>();
  const stream = (await request('open')).body!;
  void readChunks(stream, createFrameSplitter((frame) => opened.resolve(frame)));
  const { launch } = JSON.parse(new TextDecoder().decode(await opened.promise)) as CModuleLaunch;
  return {
    exchange: (frame: Uint8Array<ArrayBuffer>, heard?: number) =>
      request(`exchange?launch=${launch}${heard === undefined ? '' : `&heard=${heard}`}`, frame),
    /** What the call returned, or why the server says it can't. */
    async result(name: string, cells?: Cells): Promise<bigint | string> {
      const response = await this.exchange(call(name, cells));
      if (response.status !== 200) return response.text();
      const answer = new CFrameReader(await response.bytes());
      answer.integer();
      return answer.integer();
    },
  };
}

function withHost<Result>(body: (host: CModuleHost) => Promise<Result>, limits?: ConstructorParameters<typeof CModuleHost>[1]): Promise<Result> {
  const host = new CModuleHost(() => prepared.hosted!.program, limits);
  return body(host).finally(() => host.close());
}

describe('a page that makes up its frames', () => {
  test('gets handles instead of addresses, and only the ones its own launch was given', () =>
    withHost(async (host) => {
      const page = await openPage(host);
      const shelf = (await page.result('shelf_open', (frame) => frame.integer(41))) as bigint;
      expect(await page.result('shelf_number', (frame) => frame.integer(shelf))).toBe(41n);
      // The same object is the same handle, so an app can compare them.
      const crate = (await page.result('shelf_crate', (frame) => frame.integer(shelf))) as bigint;
      expect(await page.result('shelf_crate', (frame) => frame.integer(shelf))).toBe(crate);

      const other = await openPage(host);
      const refused = 'got a Shelf that this launch of the library';
      expect(await other.result('shelf_number', (frame) => frame.integer(shelf))).toContain(refused);
      expect(await page.result('shelf_number', (frame) => frame.integer(crate))).toContain(refused);

      const nearby = await openPage(host);
      const known = (await nearby.result('shelf_open', (frame) => frame.integer(1))) as bigint;
      expect(await nearby.result('shelf_number', (frame) => frame.integer(known + 8n))).toContain(refused);
    }));

  test("can't use what the library has freed, or anything inside it", () =>
    withHost(async (host) => {
      for (const stale of ['shelf_number', 'shelf_crate'] as const) {
        const page = await openPage(host);
        const shelf = (await page.result('shelf_open', (frame) => frame.integer(1))) as bigint;
        await page.result('shelf_close', (frame) => frame.integer(shelf));
        // The allocator gives the next shelf the same address; its handle is a new one.
        const next = (await page.result('shelf_open', (frame) => frame.integer(2))) as bigint;
        expect(next).not.toBe(shelf);
        expect(await page.result(stale, (frame) => frame.integer(shelf))).toContain('got a Shelf that');
      }
    }));

  test("can't make the library read past what it sent", () =>
    withHost(async (host) => {
      const attempts: Array<[string, Cells]> = [
        ['shelf_sum', (frame) => (frame.data(new Uint8Array(4)), frame.integer(4_000))],
        ['shelf_sum', (frame) => (frame.data(new Uint8Array(4)), frame.integer(1n << 62n))],
        ['shelf_sum', (frame) => (frame.data(null), frame.integer(1 << 20))],
        ['shelf_key', (frame) => frame.data(new Uint8Array(15))],
        ['shelf_fill', (frame) => (frame.data(new Uint8Array(1)), frame.integer(1), frame.integer(4_000))],
      ];
      for (const [name, cells] of attempts) {
        expect(await (await openPage(host)).result(name, cells)).toContain(`${name} got fewer elements than its count says`);
      }
      // "abc", with its padding filled in so that no NUL ends the text.
      const text = call('shelf_length', (frame) => frame.data(new TextEncoder().encode('abc')));
      text.fill(0x78, text.length - 5);
      const answer = new CFrameReader(await (await (await openPage(host)).exchange(text)).bytes());
      expect([answer.integer(), answer.integer()]).toEqual([0n, 3n]);
    }));

  test("doesn't learn the server's environment", async () => {
    process.env.OPENPEACH_TEST_SECRET = 'token';
    const library = launchDirectly(prepared.hosted!.program, root);
    try {
      await withHost(async (host) => {
        const page = await openPage(host);
        const get = (name: string) => page.result('shelf_environment', (frame) => frame.data(new TextEncoder().encode(name)));
        expect(await get('OPENPEACH_TEST_SECRET')).toBe(0n);
        expect(await get('PATH')).toBe(0n);
        expect(await get('HOME')).not.toBe(0n);
      });
    } finally {
      delete process.env.OPENPEACH_TEST_SECRET;
      library.close();
    }
  });
});

describe('what the header says about sizes', () => {
  const withApp = (body: (app: FakeApp, library: FakeApp['library']) => void): void => {
    const direct = launchDirectly(prepared.hosted!.program, root);
    try {
      const app = new FakeApp(prepared.hosted!.interface, direct.transport);
      body(app, app.library);
    } finally {
      direct.close();
    }
  };

  test('output buffers have the declared length, or the capacity the app passes', () =>
    withApp((app, library) => {
      const key = app.place(new Uint8Array(24).fill(100));
      library.shelf_key!(key);
      expect([...app.bytes(key, 18)]).toEqual([...Array.from({ length: 16 }, (_, at) => 100 + at), 100, 100]);

      const buffer = app.allocate(5_000);
      const length = app.allocate(4);
      const size = new DataView(app.memory.buffer, length, 4);
      size.setUint32(0, 10, true);
      expect(library.shelf_fill!(buffer, length)).toBe(0);
      expect(size.getUint32(0, true)).toBe(4_000);
      expect(library.shelf_fill!(buffer, length)).toBe(1);
      expect([...app.bytes(buffer + 3_998, 4)]).toEqual([7, 7, 0, 0]);

      const shares = app.allocate(12);
      library.shelf_split!(12, 3, shares);
      expect([...new Int32Array(app.memory.buffer, shares, 3)]).toEqual([4, 4, 4]);
    }));

  test('functions that leave a size open are refused with the reason', () => {
    const refused = Object.fromEntries(
      prepared.hosted!.interface.functions.flatMap((fn) => ('unsupported' in fn ? [[fn.name, fn.unsupported]] : []))
    );
    expect(refused).toEqual({
      shelf_dump: 'writes to bytes, and the header doesn\'t say how much room it needs ("uint8_t *")',
      shelf_corners: 'writes to corners, and the header doesn\'t say how much room it needs ("float *")',
      shelf_at: 'numbers points to "const int32_t *" values without saying how many',
      shelf_address: 'uses "uintptr_t", an address with 64 bits in the library and 32 in the app',
    });
    const draw = prepared.hosted!.interface.functions.find((fn) => fn.name === 'shelf_draw');
    expect(draw).toMatchObject({ params: [{ kind: 'text' }, { kind: 'scalar', scalar: 'i32' }] });
  });

  test('a size that has no room in the app is an error instead of a smaller number', () =>
    withApp((_, library) => {
      expect(() => library.shelf_huge!()).toThrow("5000000000, which doesn't fit into the app's 32 bits");
    }));

  test('an enum takes the space its declaration gives it', () =>
    withApp((app, library) => {
      const label = app.allocate(8);
      const view = new DataView(app.memory.buffer, label, 8);
      view.setUint8(0, 2);
      view.setUint8(1, 3);
      view.setUint16(2, 5, true);
      view.setInt32(4, 4, true);
      expect(library.shelf_read!(label)).toBe(23_504);
    }));

  test('what a joined thread called back has happened when the function returns', () =>
    withApp((app, library) => {
      const heard: number[] = [];
      let returned = 0;
      const hear = app.callback((context, number) => {
        heard.push(number!);
        // A callback may call the library itself, before the ones behind it have run.
        if (number === 1) library.shelf_flush!(0);
        expect([context, returned]).toEqual([77, 0]);
      });
      library.shelf_listen!(hear, 77);
      library.shelf_flush!(3);
      returned = 1;
      expect(heard).toEqual([1, 2, 3]);
    }));
});

describe('a library that takes its time', () => {
  /** The frames of an answer: those of other threads, then the one of the call. */
  const framesOf = async (response: Response): Promise<CFrameReader[]> => {
    const frames: CFrameReader[] = [];
    createFrameSplitter((frame) => frames.push(new CFrameReader(frame)))(await response.bytes());
    return frames;
  };

  test('hands over what its other threads said together with the answer', () =>
    withHost(async (host) => {
      const page = await openPage(host);
      await page.exchange(call('shelf_listen', (frame) => (frame.integer(5), frame.integer(9))), 0);
      const kindsAfter = async (heard: number): Promise<number[]> =>
        (await framesOf(await page.exchange(call('shelf_flush', (frame) => frame.integer(2)), heard))).map((frame) =>
          Number(frame.integer())
        );
      const { posted, result } = C_FRAME;
      expect(await kindsAfter(0)).toEqual([posted, posted, result]);
      // The page heard one of the two, so it gets the other again.
      expect(await kindsAfter(1)).toEqual([posted, posted, posted, result]);
    }));

  test('lets the page ask again instead of keeping one request open', () =>
    withHost(
      async (host) => {
        const page = await openPage(host);
        let response = await page.exchange(call('shelf_work', (frame) => frame.integer(200)), 0);
        expect(response.status).toBe(202);
        while (response.status === 202) response = await page.exchange(new Uint8Array(0), 0);
        expect((await framesOf(response)).map((frame) => frame.integer())).toEqual([0n]);
      },
      { waitMs: 20, answerMs: 60_000 }
    ));

  test('is ended when it never answers', () =>
    withHost(
      async (host) => {
        const page = await openPage(host);
        const response = await page.exchange(call('shelf_hang'), 0);
        expect([response.status, await response.text()]).toEqual([410, expect.stringContaining("didn't return within 0.2 s")]);
        expect((await page.exchange(call('shelf_huge'), 0)).status).toBe(410);
      },
      { waitMs: 60_000, answerMs: 200 }
    ));
});
