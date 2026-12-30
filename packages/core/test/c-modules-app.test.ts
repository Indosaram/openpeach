import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CModuleHost, cModuleSocketHandler, handleCModuleRequest, type CModuleSocketData } from '../src/c-module-host.ts';
import type { SceneNodeInput } from '../src/scene.ts';
import { buildSwiftWasmProjectAsync, prepareEphemeralSwiftWasmPackage, type SwiftWasmBuildResult } from '../src/swiftwasm-builder.ts';
import { instantiateSwiftWasmApp } from '../src/swiftwasm-runtime.ts';
import { browsers, rustForWasi } from './c-module-testing.ts';
import { SWIFTWASM_COLD_COMPILE_TIMEOUT_MS } from './swiftwasm-compile-timeout.ts';

const PROJECT_DIR = path.join(import.meta.dir, 'fixtures/c-module-app/ios');
const RUNTIME_PATH = path.join(import.meta.dir, '../src/swiftwasm-runtime.ts');
/** What the app shows once the library called back: during the call, and later from its own thread. */
const EXPECTED_TEXTS = ['42: 42 at home', 'first 42 \u2713', 'second 42 \u2713'];

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-c-modules-app-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const buildOptions = (cLibraries: 'host' | 'wasm') => ({
  cacheRoot: path.join(root, cLibraries),
  cLibraries,
  env: rustForWasi ?? process.env,
});

function build(cLibraries: 'host' | 'wasm'): Promise<SwiftWasmBuildResult> {
  return buildSwiftWasmProjectAsync(PROJECT_DIR, buildOptions(cLibraries));
}

function sceneTexts(node: SceneNodeInput | null): string[] {
  return node ? [...(node.text ? [node.text] : []), ...(node.children ?? []).flatMap(sceneTexts)] : [];
}

/** Runs in the page: starts the app and resolves once its layers show every expected text. */
const PAGE = `
import { instantiateSwiftWasmApp } from ${JSON.stringify(RUNTIME_PATH)};

const shown = Promise.withResolvers();
globalThis.shownTexts = shown.promise;
const texts = ${sceneTexts};
let app;
const tick = () => {
  // The library may call back while the app is still starting.
  app?.runLoopTick();
  const now = texts(app?.getCommitScene() ?? null);
  if (now.length === ${EXPECTED_TEXTS.length}) shown.resolve(now);
};
try {
  app = await instantiateSwiftWasmApp({ url: '/app.wasm', onCModuleCallback: () => tick() });
  tick();
} catch (error) {
  shown.reject(error);
}
`;

describe('an app that imports a C module backed by a Rust library', () => {
  test.each(browsers)('calls the library next to the dev server from a page in %s', async (_, browser) => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    const result = await build('host');
    const warnings = warn.mock.calls.flat();
    warn.mockRestore();
    expect(result.cModules!.unsupportedFunctions.map(({ name }) => name)).toEqual(['tally_print']);
    expect(warnings).toEqual([expect.stringContaining('C function tally_print will fail')]);
    expect(result.cModules?.libraries).toEqual([{ name: 'tally', route: 'host' }]);
    // A cache hit has to say which program to run as well.
    expect((await build('host')).cModules).toEqual(result.cModules);
    // SwiftPM, the fallback of the direct link, needs the same flags.
    const { packageSwiftContent } = prepareEphemeralSwiftWasmPackage(PROJECT_DIR, buildOptions('host'));
    expect(packageSwiftContent).toContain(`.unsafeFlags(["-I", "${path.join(PROJECT_DIR, 'Bridge')}"])`);
    expect(packageSwiftContent).toContain('"-Xlinker", "--allow-undefined-file=');

    const pagePath = path.join(root, 'page.ts');
    fs.writeFileSync(pagePath, PAGE);
    const bundle = await Bun.build({ entrypoints: [pagePath], target: 'browser', format: 'esm' });
    const script = await bundle.outputs[0]!.text();

    const host = new CModuleHost(() => result.cModules!.hostProgram);
    using server = Bun.serve<CModuleSocketData>({
      port: 0,
      hostname: '127.0.0.1',
      websocket: cModuleSocketHandler,
      async fetch(req, server) {
        const { pathname } = new URL(req.url);
        if (pathname === '/app.wasm') return new Response(Bun.file(result.wasmPath));
        if (pathname === '/page.js') return new Response(script, { headers: { 'Content-Type': 'text/javascript' } });
        return (
          (await handleCModuleRequest(req, server, host, () => null)) ??
          new Response('<!doctype html><script type="module" src="/page.js"></script>', {
            headers: { 'Content-Type': 'text/html' },
          })
        );
      },
    });
    await using view = new Bun.WebView(browser);
    try {
      await view.navigate(server.url.href);
      expect(await view.evaluate('import("/page.js").then(() => shownTexts)')).toEqual(EXPECTED_TEXTS);
    } finally {
      host.close();
    }
  }, SWIFTWASM_COLD_COMPILE_TIMEOUT_MS);

  test.skipIf(!rustForWasi)('carries the library inside the module when it compiles for WASI', async () => {
    const result = await build('wasm');
    expect(result.cModules).toEqual({
      libraries: [{ name: 'tally', route: 'wasm' }],
      hostProgram: null,
      unsupportedFunctions: [],
    });
    const app = await instantiateSwiftWasmApp({ wasmBytes: await Bun.file(result.wasmPath).bytes() });
    // The first tick runs what the callbacks put on the main queue, the second shows it.
    app.runLoopTick();
    app.runLoopTick();
    expect(sceneTexts(app.getCommitScene())).toEqual(EXPECTED_TEXTS);
  }, SWIFTWASM_COLD_COMPILE_TIMEOUT_MS);
});
