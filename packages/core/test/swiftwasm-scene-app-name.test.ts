import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSwiftUIProject } from '../src/swiftui-project-runtime.ts';
import { instantiateSwiftWasmApp } from '../src/swiftwasm-runtime.ts';
import { SWIFTWASM_COLD_COMPILE_TIMEOUT_MS } from './swiftwasm-compile-timeout.ts';

function makeTempSwiftUIApp(appTypeName: string, label: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `openpeach-app-name-${appTypeName}-`));
  fs.writeFileSync(
    path.join(dir, `${appTypeName}.swift`),
    `import SwiftUI

@main
struct ${appTypeName}: App {
    var body: some Scene {
        WindowGroup {
            Text("${label}")
        }
    }
}
`,
    'utf8'
  );
  return dir;
}

/**
 * Minimal valid Wasm module exporting `memory` (1 page) and `op_run_loop_tick() -> i32 { return 0; }`,
 * with no app entry metadata.
 */
function buildMinimalCommitChannelWasm(): Uint8Array {
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, // \0asm
    0x01, 0x00, 0x00, 0x00, // version 1
    // Type section (id=1): 1 type: () -> i32
    0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7f,
    // Function section (id=3): 1 func of type 0
    0x03, 0x02, 0x01, 0x00,
    // Memory section (id=5): 1 memory, min=1 page
    0x05, 0x03, 0x01, 0x00, 0x01,
    // Export section (id=7): "memory" (mem 0), "op_run_loop_tick" (func 0)
    0x07, 0x1d, 0x02,
    0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00,
    0x10, 0x6f, 0x70, 0x5f, 0x72, 0x75, 0x6e, 0x5f, 0x6c, 0x6f, 0x6f, 0x70, 0x5f, 0x74, 0x69, 0x63, 0x6b, 0x00, 0x00,
    // Code section (id=10): 1 body: i32.const 0; end
    0x0a, 0x06, 0x01, 0x04, 0x00, 0x41, 0x00, 0x0b,
  ]);
}

describe('SwiftWasm scene.app reports real @main entry type name', () => {
  test(
    'reports two distinct @main App struct names from compiled SwiftWasm apps without hard-coding',
    async () => {
      const alphaDir = makeTempSwiftUIApp('AlphaAtlasApp', 'Alpha');
      const zephyrDir = makeTempSwiftUIApp('ZephyrPulseApp', 'Zephyr');
      try {
        const alphaRuntime = await loadSwiftUIProject(alphaDir);
        const alphaScene = alphaRuntime.handle.render();
        expect(alphaScene.app).toBe('AlphaAtlasApp');

        const zephyrRuntime = await loadSwiftUIProject(zephyrDir);
        const zephyrScene = zephyrRuntime.handle.render();
        expect(zephyrScene.app).toBe('ZephyrPulseApp');

        // Also verify direct instantiation from the built .wasm carries the entry type name
        const directAlpha = await instantiateSwiftWasmApp({
          wasmBytes: new Uint8Array(fs.readFileSync(alphaRuntime.build.wasmPath)),
        });
        expect(directAlpha.render().app).toBe('AlphaAtlasApp');

        const directZephyr = await instantiateSwiftWasmApp({
          wasmBytes: new Uint8Array(fs.readFileSync(zephyrRuntime.build.wasmPath)),
        });
        expect(directZephyr.render().app).toBe('ZephyrPulseApp');
      } finally {
        fs.rmSync(alphaDir, { recursive: true, force: true });
        fs.rmSync(zephyrDir, { recursive: true, force: true });
      }
    },
    SWIFTWASM_COLD_COMPILE_TIMEOUT_MS
  );

  test('reports null honestly instead of inventing an app name when no entry type is known', async () => {
    const handle = await instantiateSwiftWasmApp({
      wasmBytes: buildMinimalCommitChannelWasm(),
    });
    expect(handle.render().app).toBeNull();
    expect(handle.toggleFavorites().app).toBeNull();
    expect(handle.selectLandmark(1).app).toBeNull();
    expect(handle.navigateBack().app).toBeNull();
  });
});
