import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSwiftWasmProjectAsync, prepareEphemeralSwiftWasmPackage } from '../src/swiftwasm-builder.ts';
import { instantiateSwiftWasmApp } from '../src/swiftwasm-runtime.ts';
import { SWIFTWASM_STACK_SIZE_BYTES } from '../src/swiftwasm-shrink.ts';
import { SWIFTWASM_COLD_COMPILE_TIMEOUT_MS } from './swiftwasm-compile-timeout.ts';

const NESTED_APP = `import SwiftUI

@main
struct NestedApp: App {
    var body: some Scene {
        WindowGroup { Nest(depth: Int(CommandLine.arguments[1])!) }
    }
}

struct Nest: View {
    let depth: Int
    var body: some View {
        if depth == 0 {
            Text("leaf")
        } else {
            VStack { HStack { Nest(depth: depth - 1).padding(1) } }
        }
    }
}
`;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-stack-size-'));
const projectDir = path.join(root, 'app');
fs.mkdirSync(projectDir);
fs.writeFileSync(path.join(projectDir, 'NestedApp.swift'), NESTED_APP);
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('stack of a SwiftWasm app', () => {
  test('a deep view tree renders without writing over the app\'s data', async () => {
    const { wasmPath, linkMode } = await buildSwiftWasmProjectAsync(projectDir, { cacheRoot: path.join(root, 'cache') });
    expect(linkMode).toBe('direct-manifest');
    const wasmModule = await WebAssembly.compile(await Bun.file(wasmPath).bytes());
    const layerCount = async (depth: number): Promise<number> => {
      const app = await instantiateSwiftWasmApp({ wasmModule, launchArguments: [String(depth)] });
      app.runLoopTick();
      return app.getCommitApplier().layerCount;
    };
    // Two stacks and a padding per level: 100 levels took 693,848 bytes of stack.
    const [shallow, deep] = [await layerCount(1), await layerCount(100)];
    expect(deep - shallow).toBe(3 * 99);
  }, SWIFTWASM_COLD_COMPILE_TIMEOUT_MS);

  test('is the same size when SwiftPM links the app', () => {
    const { packageSwiftContent } = prepareEphemeralSwiftWasmPackage(projectDir, {
      cacheRoot: path.join(root, 'swiftpm'),
    });
    expect(packageSwiftContent).toContain(`"-Xlinker", "stack-size=${SWIFTWASM_STACK_SIZE_BYTES}"`);
  });
});
