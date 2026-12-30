import { afterAll, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSwiftWasmProjectAsync } from '../src/swiftwasm-builder.ts';
import { instantiateSwiftWasmApp } from '../src/swiftwasm-runtime.ts';
import { SWIFTWASM_COLD_COMPILE_TIMEOUT_MS } from './swiftwasm-compile-timeout.ts';

const APP = `import Foundation
import SwiftUI

/// CoreFoundation takes bits 8 to 17 of an object's first field for its type. Here they are 0, which is no type.
final class Mark: NSObject {
    let number: UInt32
    init(_ number: UInt32) { self.number = number }
    override func isEqual(_ other: Any?) -> Bool { (other as? Mark)?.number == number }
    override var hash: Int { Int(number) }
}

@main
struct RunsApp: App {
    init() {
        let text = NSMutableAttributedString(string: "")
        for number: UInt32 in [1, 2, 2] {
            text.append(NSAttributedString(string: "a", attributes: [NSAttributedString.Key("mark"): Mark(number)]))
        }
        var lengths: [Int] = []
        text.enumerateAttributes(in: NSRange(location: 0, length: 3), options: []) { _, range, _ in lengths.append(range.length) }
        print(lengths)
    }
    var body: some Scene { WindowGroup { Text("page") } }
}
`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-runs-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

test('attributes of any class can be compared', async () => {
  const projectDir = path.join(dir, 'app');
  fs.mkdirSync(projectDir);
  fs.writeFileSync(path.join(projectDir, 'App.swift'), APP);
  const { wasmPath } = await buildSwiftWasmProjectAsync(projectDir, { cacheRoot: path.join(dir, 'cache') });
  const app = await instantiateSwiftWasmApp({ wasmBytes: await Bun.file(wasmPath).bytes() });
  app.runLoopTick({ timestamp: 100 });
  expect(app.getStdout()).toBe('[1, 2]\n');
}, SWIFTWASM_COLD_COMPILE_TIMEOUT_MS);
