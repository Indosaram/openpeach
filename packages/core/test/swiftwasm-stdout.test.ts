import { afterAll, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { instantiateSwiftWasmApp } from '../src/swiftwasm-runtime.ts';
import { run, sdkPaths, toolsDir } from './c-module-testing.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-stdout-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

test('what an app prints arrives line by line, as in a terminal', async () => {
  const source = path.join(dir, 'app.c');
  const wasmPath = path.join(dir, 'app.wasm');
  fs.writeFileSync(source, '#include <stdio.h>\nunsigned op_run_loop_tick(void) { static int tick; printf("tick %d\\n", ++tick); return 0; }\n');
  run([
    path.join(toolsDir, 'clang'), '--target=wasm32-unknown-wasip1', `--sysroot=${sdkPaths.sdkRootPath}`,
    '-mexec-model=reactor', '-nodefaultlibs', source, '-lc', '-Wl,--export=op_run_loop_tick', '-Wl,--allow-undefined', '-o', wasmPath,
  ]);
  const app = await instantiateSwiftWasmApp({ wasmBytes: await Bun.file(wasmPath).bytes() });
  app.runLoopTick();
  expect(app.getStdout()).toBe('tick 1\n');
  app.runLoopTick();
  expect(app.getStdout()).toBe('tick 1\ntick 2\n');
});
