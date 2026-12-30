import { afterAll, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SceneNodeInput } from '../src/scene.ts';
import { OP_TICK } from '../src/scene-commit-format.ts';
import { buildSwiftWasmProjectAsync } from '../src/swiftwasm-builder.ts';
import { instantiateSwiftWasmApp } from '../src/swiftwasm-runtime.ts';
import { SWIFTWASM_COLD_COMPILE_TIMEOUT_MS } from './swiftwasm-compile-timeout.ts';

const APP = `import SwiftUI

@main
struct ConcurrencyApp: App {
    var body: some Scene { WindowGroup { Content() } }
}

actor Counter {
    private var count = 0
    func next() -> Int { count += 1; return count }
}

func twice(_ number: Int) async -> Int {
    await Task.yield()
    return number * 2
}

struct Content: View {
    @State private var modifier = "no modifier"
    @State private var unstructured = "no task"
    @State private var children = "no children"
    @State private var hops = "no hops"
    @State private var nap = "awake"

    var body: some View {
        VStack { Text(modifier); Text(unstructured); Text(children); Text(hops); Text(nap) }
            .task { modifier = "modifier" }
            .onAppear {
                Task { unstructured = "task" }
                Task {
                    async let one = twice(1)
                    async let two = twice(2)
                    children = "children \\(await one + two)"
                }
                Task {
                    let counter = Counter()
                    while await counter.next() < 100 {}
                    hops = "hops"
                }
                Task {
                    nap = "asleep"
                    try await Task.sleep(for: .seconds(2))
                    nap = "slept"
                }
            }
    }
}
`;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-concurrency-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function sceneTexts(node: SceneNodeInput | null): string[] {
  return node ? [...(node.text ? [node.text] : []), ...(node.children ?? []).flatMap(sceneTexts)] : [];
}

test('Swift tasks run with the frames, and sleep by their clock', async () => {
  const projectDir = path.join(root, 'app');
  fs.mkdirSync(projectDir);
  fs.writeFileSync(path.join(projectDir, 'App.swift'), APP);
  const { wasmPath } = await buildSwiftWasmProjectAsync(projectDir, { cacheRoot: path.join(root, 'cache') });
  const app = await instantiateSwiftWasmApp({ wasmBytes: await Bun.file(wasmPath).bytes() });
  const showFrame = (timestamp: number): { isWaiting: boolean; texts: string[] } => {
    const status = app.runLoopTick({ timestamp });
    return { isWaiting: (status & OP_TICK.NEEDS_FRAME) !== 0, texts: sceneTexts(app.getCommitScene()) };
  };

  // The first frame shows the view, whose tasks then ask for the next one.
  expect(showFrame(100).isWaiting).toBe(true);
  showFrame(100.1);
  const done = ['modifier', 'task', 'children 6', 'hops'];
  expect(showFrame(100.2)).toEqual({ isWaiting: true, texts: [...done, 'asleep'] });
  expect(showFrame(101.9)).toEqual({ isWaiting: true, texts: [...done, 'asleep'] });
  showFrame(102.2);
  expect(showFrame(102.3)).toEqual({ isWaiting: false, texts: [...done, 'slept'] });
}, SWIFTWASM_COLD_COMPILE_TIMEOUT_MS);
