import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CModuleHost,
  cModuleSocketHandler,
  handleCModuleRequest,
  type CModuleHostLimits,
  type CModuleSocketData,
} from '../src/c-module-host.ts';
import type { PreparedCModules } from '../src/c-module-library.ts';
import { browsers, hostCLibrary } from './c-module-testing.ts';

const HEADER = `#pragma once
#include <stddef.h>
#include <stdint.h>
typedef void (*WireHear)(void *context, int32_t number);
void wire_listen(WireHear hear, void *context);
void wire_post(int32_t count);
void wire_flush(int32_t count);
int32_t wire_sum(const uint8_t *bytes, size_t count);
void wire_work(int32_t milliseconds);
void wire_hang(void);
`;

const SOURCE = `#include <pthread.h>
#include <unistd.h>
static WireHear listener;
static void *listener_context;
static void *tell(void *count) {
  int32_t last = (int32_t)(intptr_t)count, step = last < 0 ? -1 : 1;
  for (int32_t at = step; at != last + step; at += step) listener(listener_context, at);
  return NULL;
}
void wire_listen(WireHear hear, void *context) { listener = hear; listener_context = context; }
void wire_post(int32_t count) {
  pthread_t worker;
  pthread_create(&worker, NULL, tell, (void *)(intptr_t)count);
  pthread_detach(worker);
}
void wire_flush(int32_t count) {
  pthread_t worker;
  pthread_create(&worker, NULL, tell, (void *)(intptr_t)-count);
  pthread_join(worker, NULL);
}
int32_t wire_sum(const uint8_t *bytes, size_t count) {
  int32_t sum = 0;
  for (size_t at = 0; at < count; at++) sum += bytes[at];
  return sum;
}
void wire_work(int32_t milliseconds) { usleep(milliseconds * 1000); }
void wire_hang(void) { for (;;) pause(); }
`;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-c-transport-'));
let prepared: PreparedCModules;
let script: string;

beforeAll(async () => {
  prepared = await hostCLibrary(path.join(root, 'wire'), 'wire', HEADER, SOURCE);
  const pagePath = path.join(root, 'page.ts');
  fs.writeFileSync(
    pagePath,
    `import { openCModuleTransport } from ${JSON.stringify(path.join(import.meta.dir, '../src/c-module-bridge.ts'))};
import { FakeApp } from ${JSON.stringify(path.join(import.meta.dir, 'c-module-fake-app.ts'))};
globalThis.launchApp = async () => new FakeApp(${JSON.stringify(prepared.hosted!.interface)}, await openCModuleTransport());
`
  );
  const bundle = await Bun.build({ entrypoints: [pagePath], target: 'browser', format: 'iife' });
  script = await bundle.outputs[0]!.text();
}, 300_000);
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

/** Serves a page that has `launchApp`, and gives back what `expression` resolves to in it. */
async function evaluate(browser: Bun.WebView.ConstructorOptions, expression: string, limits?: CModuleHostLimits): Promise<unknown> {
  const host = new CModuleHost(() => prepared.hosted!.program, limits);
  using server = Bun.serve<CModuleSocketData>({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (req, server) =>
      (await handleCModuleRequest(req, server, host, () => null)) ??
      new Response(`<!doctype html><body><script>${script}</script>`, { headers: { 'Content-Type': 'text/html' } }),
    websocket: cModuleSocketHandler,
  });
  await using view = new Bun.WebView(browser);
  try {
    await view.navigate(server.url.href);
    await view.evaluate("new Promise((resolve) => document.readyState === 'complete' ? resolve() : addEventListener('load', resolve))");
    return await view.evaluate(expression);
  } finally {
    host.close();
  }
}

describe.each(browsers)('a hosted library in a page in %s', (_, browser) => {
  test('is heard in order, and before a function returns that waits for its thread', async () => {
    const heard = await evaluate(
      browser,
      `(async () => {
        const app = await launchApp();
        const heard = [];
        const all = Promise.withResolvers();
        app.library.wire_listen(app.callback((_, number) => {
          heard.push(number);
          if (number === 2000) all.resolve();
        }), 0);
        app.library.wire_post(2000);
        app.library.wire_flush(3);
        const joined = heard.filter((number) => number < 0);
        await all.promise;
        return { joined, posted: heard.filter((number) => number > 0) };
      })()`
    );
    expect(heard).toEqual({ joined: [-1, -2, -3], posted: Array.from({ length: 2000 }, (_, at) => at + 1) });
  }, 60_000);

  test('may take longer over a call than one request lasts', async () => {
    const sum = await evaluate(
      browser,
      `launchApp().then((app) => {
        app.library.wire_work(300);
        const bytes = new Uint8Array(3_000_000).fill(2);
        return app.library.wire_sum(app.place(bytes), bytes.length);
      })`,
      { waitMs: 50, answerMs: 60_000 }
    );
    expect(sum).toBe(6_000_000);
  }, 60_000);

  test('gives the page back when it hangs', async () => {
    const failure = await evaluate(
      browser,
      `launchApp().then((app) => { app.library.wire_hang(); }).catch((error) => error.message)`,
      { waitMs: 50, answerMs: 300 }
    );
    expect(failure).toContain("a function didn't return within 0.3 s");
  }, 60_000);

  test('leaves the browser connections for more pages than it opens to one server', async () => {
    // Browsers allow six HTTP connections to a server. A blocking call may go beyond that, and
    // leaves its connection to others, so all pages have to be open before the first call.
    const sums = await evaluate(
      browser,
      `(async () => {
        const apps = await Promise.all(Array.from({ length: 8 }, async (_, at) => {
          const frame = document.createElement('iframe');
          const loaded = new Promise((resolve) => { frame.onload = resolve; });
          frame.src = '/?' + at;
          document.body.append(frame);
          await loaded;
          return frame.contentWindow.launchApp();
        }));
        return apps.map((app, at) => app.library.wire_sum(app.place([at, 1]), 2));
      })()`
    );
    expect(sums).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  }, 60_000);
});
