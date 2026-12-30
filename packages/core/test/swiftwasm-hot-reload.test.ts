import { afterAll, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SceneNodeInput } from '../src/scene.ts';
import { buildSwiftWasmProjectAsync } from '../src/swiftwasm-builder.ts';
import { instantiateSwiftWasmApp } from '../src/swiftwasm-runtime.ts';
import { SWIFTWASM_COLD_COMPILE_TIMEOUT_MS } from './swiftwasm-compile-timeout.ts';

const app = (greeting: string): string => `import SwiftUI

@main
struct EditedApp: App {
    var body: some Scene { WindowGroup { Content() } }
}

struct Content: View {
    @State private var task = "no task"

    var body: some View {
        VStack { Text("${greeting}"); Text(task) }
            .task { task = "task" }
    }
}
`;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-hot-reload-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function sceneTexts(node: SceneNodeInput | null): string[] {
  return node ? [...(node.text ? [node.text] : []), ...(node.children ?? []).flatMap(sceneTexts)] : [];
}

// wasm-opt, which leaves out what it can't read, doesn't run on an edit. So a browser gets what the linker wrote.
test('an app runs after its source was edited', async () => {
  const projectDir = path.join(root, 'app');
  fs.mkdirSync(projectDir);
  for (const greeting of ['first', 'second', 'third']) {
    fs.writeFileSync(path.join(projectDir, 'App.swift'), app(greeting));
    const { wasmPath } = await buildSwiftWasmProjectAsync(projectDir, { cacheRoot: path.join(root, 'cache') });
    const wasmBytes = await Bun.file(wasmPath).bytes();
    // Fails with the place of the error, which `WebAssembly.validate` doesn't tell.
    await WebAssembly.compile(wasmBytes);
    const running = await instantiateSwiftWasmApp({ wasmBytes });
    running.runLoopTick();
    running.runLoopTick();
    expect(sceneTexts(running.getCommitScene())).toEqual([greeting, 'task']);
  }
}, SWIFTWASM_COLD_COMPILE_TIMEOUT_MS);
