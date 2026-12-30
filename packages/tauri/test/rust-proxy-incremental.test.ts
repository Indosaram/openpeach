import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanRustCommands, scanTauriProject } from '../src/project-scanner.ts';
import {
  copyAndTransformSrcDir,
  generateBridgeMainRs,
  stageVersionedBinary,
} from '../src/rust-proxy.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function snapshotTree(dir: string, base = dir): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (entry.isDirectory()) {
      Object.assign(out, snapshotTree(full, base));
    } else if (entry.isFile()) {
      out[rel] = fs.readFileSync(full, 'utf8');
    }
  }
  return out;
}

function createSampleTauriProject(): { projectDir: string; srcDir: string } {
  const projectDir = makeTempDir('op-tauri-inc-proj-');
  const srcTauri = path.join(projectDir, 'src-tauri');
  const srcDir = path.join(srcTauri, 'src');

  writeFile(
    path.join(srcTauri, 'tauri.conf.json'),
    JSON.stringify({
      productName: 'IncTestApp',
      version: '0.1.0',
      identifier: 'com.openpeach.inctest',
      build: { devUrl: 'http://127.0.0.1:1420' },
    })
  );
  writeFile(
    path.join(srcTauri, 'Cargo.toml'),
    `[package]
name = "inc-test-app"
version = "0.1.0"
edition = "2021"

[dependencies]
tauri = "2"
`
  );
  writeFile(
    path.join(srcDir, 'lib.rs'),
    `mod commands;
mod helpers;

#[tauri::command]
fn greet(name: String) -> String {
    format!("Hello, {}!", name)
}

pub fn run() {
    let _ = tauri::generate_handler![greet, commands::math::add];
}
`
  );
  writeFile(
    path.join(srcDir, 'commands/mod.rs'),
    `pub mod math;\n`
  );
  writeFile(
    path.join(srcDir, 'commands/math.rs'),
    `#[tauri::command]
fn add(a: i32, b: i32) -> i32 {
    a + b
}
`
  );
  writeFile(
    path.join(srcDir, 'helpers/mod.rs'),
    `pub fn format_tag(s: &str) -> String {
    format!("[{}]", s)
}
`
  );
  writeFile(
    path.join(srcDir, 'helpers/template.txt'),
    `static-asset-v1\n`
  );

  return { projectDir, srcDir };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Incremental copyAndTransformSrcDir', () => {
  test('matches clean copy, preserves mtime on untouched files, updates changed files, and prunes deleted files/dirs', () => {
    const { projectDir, srcDir } = createSampleTauriProject();
    const destDir = makeTempDir('op-tauri-inc-dest-');
    const cleanDestDir = makeTempDir('op-tauri-clean-dest-');

    const scan1 = scanTauriProject(projectDir);
    copyAndTransformSrcDir(srcDir, destDir, scan1, {
      preserveFiles: new Set(['main.rs']),
    });
    // Simulate bridge main.rs written by mirrorProjectToScratch
    const bridgeMainPath = path.join(destDir, 'main.rs');
    fs.writeFileSync(bridgeMainPath, '// bridge main\n', 'utf8');

    // Backdate mtimes on dest files so any rewrite is unmistakably detected
    const oldTime = new Date(Date.now() - 60_000);
    const untouchedRs = path.join(destDir, 'helpers', 'mod.rs');
    const untouchedAsset = path.join(destDir, 'helpers', 'template.txt');
    const editedDestRs = path.join(destDir, 'commands', 'math.rs');
    fs.utimesSync(untouchedRs, oldTime, oldTime);
    fs.utimesSync(untouchedAsset, oldTime, oldTime);
    fs.utimesSync(bridgeMainPath, oldTime, oldTime);

    const untouchedRsMtimeBefore = fs.statSync(untouchedRs, { bigint: true }).mtimeNs;
    const untouchedAssetMtimeBefore = fs.statSync(untouchedAsset, { bigint: true }).mtimeNs;
    const bridgeMainMtimeBefore = fs.statSync(bridgeMainPath, { bigint: true }).mtimeNs;

    // 1. Re-sync with no source changes -> mtimes preserved and bridge main.rs preserved
    copyAndTransformSrcDir(srcDir, destDir, scan1, {
      preserveFiles: new Set(['main.rs']),
    });
    expect(fs.statSync(untouchedRs, { bigint: true }).mtimeNs).toBe(untouchedRsMtimeBefore);
    expect(fs.statSync(untouchedAsset, { bigint: true }).mtimeNs).toBe(untouchedAssetMtimeBefore);
    expect(fs.statSync(bridgeMainPath, { bigint: true }).mtimeNs).toBe(bridgeMainMtimeBefore);

    // 2. Edit one file, add a new subdir/file, and delete helpers/template.txt
    writeFile(
      path.join(srcDir, 'commands/math.rs'),
      `#[tauri::command]
fn add(a: i32, b: i32) -> i32 {
    a + b + 1
}
`
    );
    writeFile(path.join(srcDir, 'extra/nested/util.rs'), `pub fn ok() -> bool { true }\n`);
    fs.rmSync(path.join(srcDir, 'helpers/template.txt'));

    const scan2 = scanTauriProject(projectDir);
    copyAndTransformSrcDir(srcDir, destDir, scan2, {
      preserveFiles: new Set(['main.rs']),
    });

    // Untouched file mtime is STILL preserved
    expect(fs.statSync(untouchedRs, { bigint: true }).mtimeNs).toBe(untouchedRsMtimeBefore);
    expect(fs.statSync(bridgeMainPath, { bigint: true }).mtimeNs).toBe(bridgeMainMtimeBefore);
    // Edited file updated
    expect(fs.readFileSync(editedDestRs, 'utf8')).toContain('a + b + 1');
    // Added nested file present
    expect(fs.existsSync(path.join(destDir, 'extra/nested/util.rs'))).toBe(true);
    // Deleted file pruned
    expect(fs.existsSync(untouchedAsset)).toBe(false);

    // 3. Delete entire extra/ subtree -> pruned cleanly from destDir
    fs.rmSync(path.join(srcDir, 'extra'), { recursive: true, force: true });
    const scan3 = scanTauriProject(projectDir);
    copyAndTransformSrcDir(srcDir, destDir, scan3, {
      preserveFiles: new Set(['main.rs']),
    });
    expect(fs.existsSync(path.join(destDir, 'extra'))).toBe(false);

    // 4. Compare full tree against a brand-new clean sync (excluding preserved main.rs)
    copyAndTransformSrcDir(srcDir, cleanDestDir, scan3);
    const incTree = snapshotTree(destDir);
    delete incTree['main.rs'];
    const cleanTree = snapshotTree(cleanDestDir);
    expect(incTree).toEqual(cleanTree);
  });
});

describe('stageVersionedBinary hardlink with copy fallback', () => {
  test('hardlinks binary on same filesystem and replaces existing destination', () => {
    const dir = makeTempDir('op-tauri-stage-bin-');
    const built = path.join(dir, 'bridge');
    const staged = path.join(dir, 'bridge-v1');
    fs.writeFileSync(built, '#!/bin/sh\necho ok\n', 'utf8');

    stageVersionedBinary(built, staged);
    expect(fs.existsSync(staged)).toBe(true);
    expect(fs.readFileSync(staged, 'utf8')).toBe('#!/bin/sh\necho ok\n');
    expect(fs.statSync(staged).ino).toBe(fs.statSync(built).ino);

    // Replacing existing staged file succeeds cleanly
    const built2 = path.join(dir, 'bridge-new');
    fs.writeFileSync(built2, '#!/bin/sh\necho v2\n', 'utf8');
    stageVersionedBinary(built2, staged);
    expect(fs.readFileSync(staged, 'utf8')).toBe('#!/bin/sh\necho v2\n');
    expect(fs.statSync(staged).ino).toBe(fs.statSync(built2).ino);
  });
});

describe('Fast-path & mtime-cached scanRustCommands', () => {
  test('returns exact identical commands/handlers across cache hits, edits, handler changes, and deletions', () => {
    const { srcDir } = createSampleTauriProject();

    const scan1 = scanRustCommands(srcDir);
    expect(scan1.commands.map((c) => c.name).sort()).toEqual(['add', 'greet']);
    expect(scan1.commands.every((c) => c.registeredInHandler)).toBe(true);
    expect(scan1.registeredHandlers.map((h) => h.commandName).sort()).toEqual(['add', 'greet']);

    // Second scan hits cache and returns identical results
    const scan2 = scanRustCommands(srcDir);
    expect(scan2).toEqual(scan1);

    // Remove `commands::math::add` from generate_handler! in lib.rs without touching commands/math.rs:
    // cached command from commands/math.rs must now report registeredInHandler === false!
    writeFile(
      path.join(srcDir, 'lib.rs'),
      `mod commands;
mod helpers;

#[tauri::command]
fn greet(name: String) -> String {
    format!("Hello, {}!", name)
}

pub fn run() {
    let _ = tauri::generate_handler![greet];
}
`
    );
    const scan3 = scanRustCommands(srcDir);
    const addCmd3 = scan3.commands.find((c) => c.name === 'add');
    const greetCmd3 = scan3.commands.find((c) => c.name === 'greet');
    expect(addCmd3?.registeredInHandler).toBe(false);
    expect(greetCmd3?.registeredInHandler).toBe(true);

    // Add a new command in helpers/mod.rs (previously fast-path skipped)
    writeFile(
      path.join(srcDir, 'helpers/mod.rs'),
      `#[tauri::command]
pub fn helper_ping() -> String {
    "pong".to_string()
}
`
    );
    const scan4 = scanRustCommands(srcDir);
    expect(scan4.commands.map((c) => c.name).sort()).toEqual(['add', 'greet', 'helper_ping']);

    // Delete commands/math.rs -> command disappears immediately
    fs.rmSync(path.join(srcDir, 'commands/math.rs'));
    const scan5 = scanRustCommands(srcDir);
    expect(scan5.commands.map((c) => c.name).sort()).toEqual(['greet', 'helper_ping']);
  });
});

describe('Generated Rust bridge HTTP/1.1 keep-alive framing', () => {
  test('emits keep-alive loop, TCP_NODELAY, Connection: close handling, and required bridge endpoints', () => {
    const { projectDir } = createSampleTauriProject();
    const scan = scanTauriProject(projectDir);
    const mainRs = generateBridgeMainRs(scan, false);

    // Required bridge invariants
    expect(mainRs).toContain('OPENPEACH_TAURI_SIDECAR_READY');
    expect(mainRs).toContain('fn dispatch_command(');
    expect(mainRs).toContain('"/health"');
    expect(mainRs).toContain('"/invoke"');
    expect(mainRs).toContain('"/shutdown"');
    expect(mainRs).toContain('Content-Length:');

    // HTTP/1.1 keep-alive + TCP_NODELAY invariants
    expect(mainRs).toContain('stream.set_nodelay(true)');
    expect(mainRs).toContain('keep_alive: bool');
    expect(mainRs).toContain('if keep_alive { "keep-alive" } else { "close" }');
    expect(mainRs).toContain('eq_ignore_ascii_case("connection")');
    expect(mainRs).toContain('eq_ignore_ascii_case("close")');
    expect(mainRs).toContain('eq_ignore_ascii_case("HTTP/1.0")');
    expect(mainRs).toContain('Ok(0) | Err(_) => return');
    expect(mainRs).toContain('if !keep_alive || !wrote_ok');
  });
});
