#!/usr/bin/env bun
/**
 * Cross-platform task runner for root `package.json` scripts so native builds
 * and Swift/Kotlin test commands work identically on macOS, Linux, and Windows.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchSkia } from './fetch-skia.ts';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

function quoteWinCmdArg(arg: string): string {
  if (/[\0\r\n]/.test(arg)) {
    throw new Error(`Invalid control character in command argument: ${JSON.stringify(arg)}`);
  }
  if (arg.length === 0) return '""';
  if (!/[\s"&|<>()^;=%]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

function runChecked(bin: string, args: string[], cwd: string = REPO_ROOT): void {
  if (process.platform === 'win32') {
    const resolved =
      Bun.which(bin) ??
      (/\.(?:exe|bat|cmd)$/i.test(bin) ? null : Bun.which(`${bin}.bat`) ?? Bun.which(`${bin}.cmd`));
    const target = resolved ?? bin;
    if (/\.(?:bat|cmd)$/i.test(target)) {
      const cmdLine = `"${[quoteWinCmdArg(target), ...args.map(quoteWinCmdArg)].join(' ')}"`;
      const proc = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdLine], {
        cwd,
        stdio: 'inherit',
        windowsVerbatimArguments: true,
        windowsHide: true,
      });
      if (proc.error) {
        console.error(proc.error.message);
        process.exit(1);
      }
      if ((proc.status ?? 1) !== 0) {
        process.exit(proc.status ?? 1);
      }
      return;
    }
    const proc = Bun.spawnSync([target, ...args], {
      cwd,
      stdout: 'inherit',
      stderr: 'inherit',
      stdin: 'inherit',
    });
    if (proc.exitCode !== 0) {
      process.exit(proc.exitCode ?? 1);
    }
    return;
  }
  const proc = Bun.spawnSync([bin, ...args], {
    cwd,
    stdout: 'inherit',
    stderr: 'inherit',
    stdin: 'inherit',
  });
  if (proc.exitCode !== 0) {
    process.exit(proc.exitCode ?? 1);
  }
}

async function buildCompositor(): Promise<void> {
  const { skiaDir } = await fetchSkia();
  runChecked('cmake', [
    '-S',
    'native/compositor',
    '-B',
    'native/compositor/build',
    `-DSKIA_DIR=${skiaDir}`,
  ]);
  runChecked('cmake', ['--build', 'native/compositor/build', '--config', 'Release', '--parallel']);
}

async function buildNative(): Promise<void> {
  runChecked('cmake', ['-S', 'native/engine', '-B', 'native/engine/build']);
  runChecked('cmake', ['--build', 'native/engine/build', '--config', 'Release', '--parallel']);
  await buildCompositor();
}

function buildWasm(): void {
  runChecked('cargo', [
    'build',
    '--manifest-path',
    'native/wasm-engine/Cargo.toml',
    '--target',
    'wasm32-unknown-unknown',
    '--release',
  ]);
  const src = path.join(
    REPO_ROOT,
    'native',
    'wasm-engine',
    'target',
    'wasm32-unknown-unknown',
    'release',
    'openpeach_engine.wasm',
  );
  const dst = path.join(REPO_ROOT, 'packages', 'web', 'public', 'openpeach_engine.wasm');
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function testSwift(): void {
  const swiftBin = process.env.OPENPEACH_SWIFT_BIN?.trim() || 'swift';
  const sdkDir = path.join(REPO_ROOT, 'swift', 'OpenPeachSDK');
  const args = [
    'test',
    '--package-path',
    sdkDir,
    '-Xswiftc',
    '-I',
    '-Xswiftc',
    path.join(sdkDir, 'Sources', 'OpenPeachCommit', 'include'),
  ];
  if (process.platform === 'darwin') {
    args.push(
      '-Xswiftc',
      '-I',
      '-Xswiftc',
      path.join(sdkDir, 'Sources', 'UniformTypeIdentifiers', 'HostBridge', 'include'),
      '-Xswiftc',
      '-I',
      '-Xswiftc',
      path.join(sdkDir, 'Sources', 'os', 'HostBridge', 'include'),
    );
  }
  runChecked(swiftBin, args);
}

function testKotlin(): void {
  const srcDir = path.join(REPO_ROOT, 'kotlin', 'OpenPeachCompose', 'src');
  const shimsDir = path.join(srcDir, 'shims');
  const shimFiles = fs.existsSync(shimsDir)
    ? fs
        .readdirSync(shimsDir)
        .filter((f) => f.endsWith('.kt'))
        .sort()
        .map((f) => path.join(shimsDir, f))
    : [];
  const sources = [
    path.join(srcDir, 'OpenPeachCompose.kt'),
    path.join(srcDir, 'OpenPeachComposeShims.kt'),
    path.join(srcDir, 'OpenPeachRuntimeHost.kt'),
    ...shimFiles,
  ];
  const jarPath = path.join(os.tmpdir(), `openpeach-compose-${process.pid}.jar`);
  try {
    runChecked('kotlinc', [...sources, '-include-runtime', '-d', jarPath]);
    runChecked('java', ['-cp', jarPath, 'openpeach.compose.OpenPeachComposeKt']);
  } finally {
    fs.rmSync(jarPath, { force: true });
  }
}

const task = process.argv[2];
switch (task) {
  case 'build:compositor':
    await buildCompositor();
    break;
  case 'build:native':
    await buildNative();
    break;
  case 'build:wasm':
    buildWasm();
    break;
  case 'test:swift':
    testSwift();
    break;
  case 'test:kotlin':
    testKotlin();
    break;
  default:
    console.error(
      `Unknown task "${task ?? ''}". Expected one of: build:compositor, build:native, build:wasm, test:swift, test:kotlin`,
    );
    process.exit(2);
}
