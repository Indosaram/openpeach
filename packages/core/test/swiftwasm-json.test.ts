import { afterAll, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSwiftWasmProjectAsync } from '../src/swiftwasm-builder.ts';
import { instantiateSwiftWasmApp } from '../src/swiftwasm-runtime.ts';
import { SWIFTWASM_COLD_COMPILE_TIMEOUT_MS } from './swiftwasm-compile-timeout.ts';

const APP = `import Foundation
import SwiftUI

@main
struct JSONApp: App {
    init() {
        let width: CGFloat = 378
        let size: [String: Any] = ["do": "size", "width": width, "sides": [CGFloat(1.5), 2] as [Any], "at": ["x": CGFloat(3)]]
        let data = try? JSONSerialization.data(withJSONObject: size, options: [.sortedKeys])
        print("json", data.map { String(decoding: $0, as: UTF8.self) } ?? "nothing")
        print("valid", JSONSerialization.isValidJSONObject(size), JSONSerialization.isValidJSONObject(["x": CGFloat.nan]))
        print("read", ((try? JSONSerialization.jsonObject(with: data ?? Data())) as? [String: Any])?["width"] as? Double ?? -1)
    }
    var body: some Scene { WindowGroup { Text("page") } }
}
`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-json-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

test('a CGFloat is a number in JSON, as on Apple platforms', async () => {
  const projectDir = path.join(dir, 'app');
  fs.mkdirSync(projectDir);
  fs.writeFileSync(path.join(projectDir, 'App.swift'), APP);
  const { wasmPath } = await buildSwiftWasmProjectAsync(projectDir, { cacheRoot: path.join(dir, 'cache') });
  const app = await instantiateSwiftWasmApp({ wasmBytes: await Bun.file(wasmPath).bytes() });
  app.runLoopTick({ timestamp: 100 });
  expect(app.getStdout().trim().split('\n')).toEqual([
    'json {"at":{"x":3},"do":"size","sides":[1.5,2],"width":378}',
    'valid true false',
    'read 378.0',
  ]);
}, SWIFTWASM_COLD_COMPILE_TIMEOUT_MS);
