import { afterAll, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSwiftWasmProject } from '../src/swiftwasm-builder.ts';
import { instantiateSwiftWasmApp } from '../src/swiftwasm-runtime.ts';
import { SWIFTWASM_COLD_COMPILE_TIMEOUT_MS } from './swiftwasm-compile-timeout.ts';

const dirs: string[] = [];
const makeDir = (): string => {
  dirs.push(fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-open-url-')));
  return dirs.at(-1)!;
};
afterAll(() => dirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

const app = (modifier: string) => `import SwiftUI

@main
struct LinksApp: App {
    var body: some Scene { WindowGroup { LinkView() } }
}

struct LinkView: View {
    @State private var link = "nothing yet"

    var body: some View {
        Text("Opened \\(link)")${modifier}
    }
}
`;

async function launch(source: string) {
  const project = makeDir();
  fs.writeFileSync(path.join(project, 'LinksApp.swift'), source);
  const { wasmPath, cacheDir } = buildSwiftWasmProject(project, { sharedCacheDir: makeDir() });
  dirs.push(cacheDir);
  return instantiateSwiftWasmApp({ wasmBytes: await Bun.file(wasmPath).bytes() });
}

test(
  'a link opened by the page reaches onOpenURL of a built app and redraws it',
  async () => {
    const handle = await launch(app('.onOpenURL { link = $0.absoluteString }'));
    expect(JSON.stringify(handle.render())).toContain('Opened nothing yet');
    expect(handle.openURL('links://page/2?q=caf%C3%A9')).toBe(true);
    handle.runLoopTick();
    expect(JSON.stringify(handle.render())).toContain('Opened links://page/2?q=caf%C3%A9');
    expect(handle.openURL('')).toBe(false);
  },
  SWIFTWASM_COLD_COMPILE_TIMEOUT_MS
);

test(
  'an app that takes no links says so',
  async () => {
    const handle = await launch(app(''));
    handle.render();
    expect(handle.openURL('links://page/2')).toBe(false);
  },
  SWIFTWASM_COLD_COMPILE_TIMEOUT_MS
);

test('an app built without the export takes no links', async () => {
  // (module (memory (export "memory") 1))
  const wasmBytes = Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 5, 3, 1, 0, 1, 7, 10, 1, 6, ...Buffer.from('memory'), 2, 0]);
  expect((await instantiateSwiftWasmApp({ wasmBytes })).openURL('links://page/2')).toBe(false);
});
