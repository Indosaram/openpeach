/** Compiles small C libraries the way the build does, and talks to their host program without a browser. */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFrameSplitter, type CModuleTransport } from '../src/c-module-bridge.ts';
import { C_FRAME, CFrameReader } from '../src/c-module-interface.ts';
import { prepareCModulesAsync, type CModuleHostProgram, type PreparedCModules } from '../src/c-module-library.ts';
import { resolveSwiftWasmSdkPaths } from '../src/swiftwasm-shrink.ts';

export const chromeBinary = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
].find((candidate) => fs.existsSync(candidate));

/** The browsers that this computer can run a page in. */
export const browsers: Array<[string, Bun.WebView.ConstructorOptions]> = [
  ...(chromeBinary ? [['Chrome', { backend: { type: 'chrome', path: chromeBinary } }] as [string, Bun.WebView.ConstructorOptions]] : []),
  ...(process.platform === 'darwin' ? [['WebKit', { backend: 'webkit' }] as [string, Bun.WebView.ConstructorOptions]] : []),
];

export const toolsDir = path.join(os.homedir(), '.swiftly/bin');
export const swiftcExec = path.join(toolsDir, 'swiftc');
export const sdkPaths = resolveSwiftWasmSdkPaths()!;

/** Environment in which cargo compiles for WASI, or `null` if no installed Rust toolchain can. */
export const rustForWasi = ((): Record<string, string | undefined> | null => {
  const rustcDirs = (env: Record<string, string | undefined>): string =>
    Bun.which('rustc') === null
      ? ''
      : Bun.spawnSync(['rustc', '--print', 'target-libdir', '--target', 'wasm32-wasip1'], { env, stderr: 'ignore' })
          .stdout.toString()
          .trim();
  const toolchains = Bun.which('rustup') ? run(['rustup', 'toolchain', 'list']).split('\n') : [];
  return (
    [process.env, ...toolchains.filter(Boolean).map((line) => ({ ...process.env, RUSTUP_TOOLCHAIN: line.split(' ')[0] }))].find(
      (env) => fs.existsSync(rustcDirs(env))
    ) ?? null
  );
})();

export function run(args: string[], cwd?: string): string {
  const { exitCode, stdout, stderr } = Bun.spawnSync(args, { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (exitCode !== 0) throw new Error(`${args[0]} failed: ${stderr}`);
  return stdout.toString();
}

/** Hosts a library written in C, as a Cargo package that compiles it. */
export async function hostCLibrary(dir: string, name: string, header: string, source: string): Promise<PreparedCModules> {
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  const write = (file: string, text: string): void => fs.writeFileSync(path.join(dir, file), text);
  write(`${name}.h`, header);
  write(`${name}.c`, `#include "${name}.h"\n${source}`);
  write('Cargo.toml', `[package]\nname = "${name}"\nversion = "0.0.0"\nedition = "2021"\n\n[workspace]\n`);
  write('Cargo.lock', `version = 4\n\n[[package]]\nname = "${name}"\nversion = "0.0.0"\n`);
  // The C functions are the library's interface, and rustc exports only the names it is told.
  const names = [...new Set(header.match(new RegExp(`\\b${name}_\\w+(?=\\()`, 'g')))];
  write('src/lib.rs', '');
  write(
    'build.rs',
    `use std::{env, process::Command};
fn main() {
    let object = format!("{}/library.o", env::var("OUT_DIR").unwrap());
    assert!(Command::new("cc").args(["-w", "-c", "-fPIC", "${name}.c", "-o", &object]).status().unwrap().success());
    println!("cargo:rustc-link-arg={object}");
    println!("cargo:rerun-if-changed=${name}.c");
    println!("cargo:rerun-if-changed=${name}.h");
    if env::var("CARGO_CFG_TARGET_OS").unwrap() == "macos" {
${names.map((symbol) => `        println!("cargo:rustc-link-arg=-Wl,-exported_symbol,_${symbol}");`).join('\n')}
    }
}
`
  );
  return prepareCModulesAsync({
    cModules: {
      modules: [{ name, moduleMapPath: path.join(dir, 'module.modulemap'), headers: [path.join(dir, `${name}.h`)] }],
      includeDirs: [dir],
      libraries: [name],
      builtLibraries: {},
    },
    projectDir: dir,
    workDir: path.join(dir, 'work'),
    swiftcExec,
    wasiSysroot: sdkPaths.sdkRootPath,
    mode: 'host',
  });
}

export interface DirectLaunch {
  transport: CModuleTransport;
  /** Delivers callbacks from the library's own threads until there were `total`, some of which may have come with answers. */
  deliverPosted: (total: number) => void;
  close: () => void;
}

/**
 * Talks to the host program over named pipes with blocking reads: outside a browser there is no
 * synchronous request, and a wasm import can't wait for a promise.
 */
export function launchDirectly(program: CModuleHostProgram, pipesIn: string): DirectLaunch {
  const dir = fs.mkdtempSync(path.join(pipesIn, 'pipes-'));
  const [requests, replies] = [path.join(dir, 'requests'), path.join(dir, 'replies')] as const;
  run(['mkfifo', requests, replies]);
  const child = Bun.spawn(['/bin/sh', '-c', 'exec "$0" < "$1" > "$2"', program.executablePath, requests, replies], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const input = fs.openSync(requests, 'w');
  const output = fs.openSync(replies, 'r');

  let onPosted: (frame: Uint8Array) => void = () => {};
  const posted: Uint8Array[] = [];
  let delivered = 0;
  const deliver = (): void => {
    for (let frame = posted.shift(); frame; frame = posted.shift()) {
      delivered += 1;
      onPosted(frame);
    }
  };
  const answers: Array<Uint8Array> = [];
  const split = createFrameSplitter((frame) => {
    const isPosted = Number(new CFrameReader(frame).integer()) === C_FRAME.posted;
    (isPosted ? posted : answers).push(frame);
  });
  const chunk = new Uint8Array(65_536);
  const readSome = (): void => {
    const count = fs.readSync(output, chunk);
    if (count === 0) throw new Error('The host program ended');
    split(chunk.slice(0, count));
  };
  return {
    transport: {
      homeDirectory: program.containerDir,
      exchange(frame) {
        const prefix = new Uint8Array(8);
        new DataView(prefix.buffer).setBigUint64(0, BigInt(frame.length), true);
        fs.writeSync(input, prefix);
        for (let sent = 0; sent < frame.length; ) sent += fs.writeSync(input, frame, sent);
        while (answers.length === 0) readSome();
        const answer = answers.shift()!;
        // The transport's promise: what other threads sent before the answer is heard first.
        deliver();
        return answer;
      },
      listen(onFrame) {
        onPosted = onFrame;
      },
    },
    deliverPosted(total) {
      while (delivered + posted.length < total) readSome();
      deliver();
    },
    close() {
      child.kill();
      fs.closeSync(input);
      fs.closeSync(output);
    },
  };
}
