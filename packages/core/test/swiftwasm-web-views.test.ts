import { afterAll, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { instantiateSwiftWasmApp, type SwiftWasmAppHandle } from '../src/swiftwasm-runtime.ts';
import { run, sdkPaths, toolsDir } from './c-module-testing.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-web-views-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** An app with the exports of WebViewHost.swift. It gives back what it is told, and refuses other than arrays. */
const APP = `#include <stdlib.h>
#include <string.h>
static char batch[256];
static unsigned count;
void *op_alloc(unsigned size) { return malloc(size); }
void op_free(void *bytes) { memset(bytes, '?', 1); free(bytes); }
unsigned op_run_loop_tick(void) { return 0; }
#ifdef WEB_VIEWS
unsigned op_web_view_poll(void) { unsigned ready = count; count = 0; return ready; }
const char *op_web_view_batch(void) { return batch; }
unsigned op_web_view_deliver(const char *bytes, unsigned size) {
  if (bytes[0] != '[') return 1;
  memcpy(batch, bytes, size);
  count = size;
  return 0;
}
#endif
`;

async function launch(...flags: string[]): Promise<SwiftWasmAppHandle> {
  const source = path.join(dir, 'app.c');
  const wasmPath = path.join(dir, 'app.wasm');
  fs.writeFileSync(source, APP);
  const exports = ['op_alloc', 'op_free', 'op_run_loop_tick', 'op_web_view_poll', 'op_web_view_batch', 'op_web_view_deliver'];
  run([
    path.join(toolsDir, 'clang'), '--target=wasm32-unknown-wasip1', `--sysroot=${sdkPaths.sdkRootPath}`, ...flags,
    '-mexec-model=reactor', '-nodefaultlibs', source, '-lc', ...exports.map((name) => `-Wl,--export-if-defined=${name}`),
    '-Wl,--allow-undefined', '-o', wasmPath,
  ]);
  return instantiateSwiftWasmApp({ wasmBytes: await Bun.file(wasmPath).bytes() });
}

test('messages of web views pass between the app and the page', async () => {
  const app = await launch('-DWEB_VIEWS');
  expect(app.pollWebViews()).toBeNull();
  const events = JSON.stringify([{ op: 'finished', title: 'caf\u00e9 \ud55c\uad6d\uc5b4' }]);
  app.deliverWebViews(events);
  expect(app.pollWebViews()).toBe(events);
  expect(app.pollWebViews()).toBeNull();
  expect(() => app.deliverWebViews('{}')).toThrow("can't read {}");
});

test('an app without web views has no messages', async () => {
  expect((await launch()).pollWebViews()).toBeNull();
});
