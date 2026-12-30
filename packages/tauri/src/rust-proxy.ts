import type { ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRebuildScheduler, type RebuildScheduler } from '../../cli/src/rebuild-scheduler.ts';
import { resolvePackageRoot } from '../../core/src/package-paths.ts';
import type { HmrErrorMessage, TauriReloadMessage } from '../../streaming/src/protocol.ts';
import { killProcessGroup, spawnProcessGroup } from './dev-supervisor.ts';
import {
  scanTauriProject,
  type TauriCommandParam,
  type TauriProjectScanResult,
  type TauriRustCommand,
} from './project-scanner.ts';

export interface TauriInvokeSuccess {
  ok: true;
  result: unknown;
}

export interface TauriInvokeError {
  ok: false;
  phase: 'ipc' | 'compile';
  error: string;
}

export type TauriInvokeResult = TauriInvokeSuccess | TauriInvokeError;

export interface TauriRustProxyOptions {
  projectDir: string;
  cacheBaseDir?: string;
  watch?: boolean;
  debounceMs?: number;
  buildTimeoutMs?: number;
  readyTimeoutMs?: number;
  cargoBin?: string;
  onEvent?: (msg: TauriReloadMessage | HmrErrorMessage) => void;
}

export interface ResolveCargoBinaryOptions {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  platform?: NodeJS.Platform;
  existsSync?: (candidatePath: string) => boolean;
}

type CargoBinarySource = 'path' | 'cargo_home' | 'home_cargo' | 'bare';

interface ResolvedCargoBinary {
  bin: string;
  source: CargoBinarySource;
}

function isExecutableCargoFile(candidatePath: string, platform: NodeJS.Platform): boolean {
  try {
    const stat = fs.statSync(candidatePath);
    if (!stat.isFile()) return false;
    if (platform !== 'win32') {
      fs.accessSync(candidatePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function resolveCargoBinaryWithSource(
  options: ResolveCargoBinaryOptions = {}
): ResolvedCargoBinary {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const checkExists =
    options.existsSync ??
    ((candidatePath: string) => isExecutableCargoFile(candidatePath, platform));
  const exe = platform === 'win32' ? 'cargo.exe' : 'cargo';
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;

  // 1. Respect PATH first whenever PATH has a cargo executable.
  const rawPath =
    platform === 'win32'
      ? (env.PATH ?? env.Path ?? env.path ?? '')
      : (env.PATH ?? '');
  if (rawPath) {
    const seen = new Set<string>();
    for (const rawDir of rawPath.split(pathImpl.delimiter)) {
      const cleaned = rawDir.trim().replace(/^"(.*)"$/, '$1');
      if (!cleaned) continue;
      const candidate = pathImpl.join(cleaned, exe);
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      if (checkExists(candidate)) {
        return { bin: candidate, source: 'path' };
      }
    }
  }

  // 2. Fallback to $CARGO_HOME/bin/cargo(.exe) only when PATH has none.
  const cargoHome = env.CARGO_HOME?.trim();
  if (cargoHome) {
    const candidate = pathImpl.join(cargoHome, 'bin', exe);
    if (checkExists(candidate)) {
      return { bin: candidate, source: 'cargo_home' };
    }
  }

  // 3. Fallback to <home>/.cargo/bin/cargo(.exe) only when PATH and CARGO_HOME have none.
  const homeDir =
    options.homeDir ?? env.HOME?.trim() ?? env.USERPROFILE?.trim() ?? os.homedir();
  if (homeDir) {
    const defaultCandidate = pathImpl.join(homeDir, '.cargo', 'bin', exe);
    if (checkExists(defaultCandidate)) {
      return { bin: defaultCandidate, source: 'home_cargo' };
    }
  }

  return { bin: 'cargo', source: 'bare' };
}

/**
 * Resolves the `cargo` executable:
 * 1. `cargo(.exe)` on `PATH` whenever `PATH` has one (respecting the user's choice / wrappers)
 * 2. `$CARGO_HOME/bin/cargo(.exe)` only when `PATH` has none
 * 3. `<homedir>/.cargo/bin/cargo(.exe)` only when `PATH` and `CARGO_HOME` have none
 * 4. Falls back to bare `'cargo'`
 */
export function resolveCargoBinary(options: ResolveCargoBinaryOptions = {}): string {
  return resolveCargoBinaryWithSource(options).bin;
}

export interface TauriRustProxyStartResult {
  port: number;
  commands: string[];
  buildMs: number;
  scratchDir: string;
  sharedTargetDir: string;
}

interface ActiveSidecar {
  child: ChildProcess;
  port: number;
  binaryPath: string;
  version: number;
  commands: string[];
}

const BRIDGE_CRATE_NAME = 'openpeach_tauri_bridge_runner';
const BRIDGE_BIN_NAME = 'openpeach-tauri-bridge';

function computeProjectHash(projectDir: string): string {
  let canonical = path.resolve(projectDir);
  try {
    canonical = fs.realpathSync(canonical);
  } catch {
    // Use resolved path if realpath fails
  }
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

/**
 * Returns the default Tauri build cache root under `<packageRoot>/.omo/build-cache/tauri`,
 * anchored to the OpenPeach installation rather than `process.cwd()`.
 */
export function resolveDefaultTauriCacheRoot(): string {
  return path.join(resolvePackageRoot(), '.omo', 'build-cache', 'tauri');
}

function canonicalizePath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/**
 * Ensures a cache directory is strictly outside the user's project directory.
 */
function assertOutsideProjectDir(targetDir: string, projectDir: string): void {
  const isInsideOrSame = (child: string, parent: string): boolean => {
    const rel = path.relative(parent, child);
    return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
  };
  const resolvedTarget = path.resolve(targetDir);
  const resolvedProject = path.resolve(projectDir);
  const canonicalTarget = canonicalizePath(resolvedTarget);
  const canonicalProject = canonicalizePath(resolvedProject);

  if (
    isInsideOrSame(resolvedTarget, resolvedProject) ||
    isInsideOrSame(canonicalTarget, canonicalProject)
  ) {
    throw new Error(
      `Refusing to write Tauri build cache inside user project directory: ${resolvedTarget}`
    );
  }
}

function escapeRustString(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
}

/**
 * Writes the zero-dependency local `tauri` stub crate so real Tauri `lib.rs` / `main.rs` files
 * referencing `tauri::Builder`, `tauri::State`, `tauri::AppHandle`, `tauri::Window`,
 * `tauri::generate_handler!`, and `tauri::generate_context!` compile quickly without GUI deps.
 */
function ensureTauriStubCrate(scratchDir: string): void {
  const stubDir = path.join(scratchDir, 'openpeach-tauri-stub');
  const stubSrcDir = path.join(stubDir, 'src');
  fs.mkdirSync(stubSrcDir, { recursive: true });

  const stubCargoToml = `[package]
name = "tauri"
version = "2.0.0"
edition = "2021"
`;

  const stubLibRs = `#![allow(dead_code, unused_variables, unused_imports)]
use std::fmt;
use std::marker::PhantomData;
use std::ops::Deref;

pub trait Runtime: 'static {}

#[derive(Debug, Default, Clone, Copy)]
pub struct Wry;
impl Runtime for Wry {}

#[derive(Debug)]
pub struct Error(pub String);

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;

pub struct State<'r, T: Send + Sync + 'static>(&'r T);

impl<'r, T: Send + Sync + 'static> State<'r, T> {
    pub fn inner(&self) -> &'r T {
        self.0
    }
}

impl<'r, T: Send + Sync + 'static> Deref for State<'r, T> {
    type Target = T;
    fn deref(&self) -> &Self::Target {
        self.0
    }
}

#[derive(Clone)]
pub struct AppHandle<R: Runtime = Wry>(PhantomData<R>);

impl<R: Runtime> AppHandle<R> {
    pub fn emit<S: Clone>(&self, _event: &str, _payload: S) -> Result<()> {
        Ok(())
    }
}

#[derive(Clone)]
pub struct Window<R: Runtime = Wry>(PhantomData<R>);

impl<R: Runtime> Window<R> {
    pub fn label(&self) -> &str {
        "main"
    }
    pub fn emit<S: Clone>(&self, _event: &str, _payload: S) -> Result<()> {
        Ok(())
    }
}

#[derive(Clone)]
pub struct WebviewWindow<R: Runtime = Wry>(PhantomData<R>);

impl<R: Runtime> WebviewWindow<R> {
    pub fn label(&self) -> &str {
        "main"
    }
    pub fn emit<S: Clone>(&self, _event: &str, _payload: S) -> Result<()> {
        Ok(())
    }
}

#[derive(Clone)]
pub struct Webview<R: Runtime = Wry>(PhantomData<R>);

pub struct App<R: Runtime = Wry>(PhantomData<R>);

pub trait Manager<R: Runtime> {
    fn app_handle(&self) -> &AppHandle<R>;
}

pub trait Emitter<R: Runtime> {
    fn emit<S: Clone>(&self, _event: &str, _payload: S) -> Result<()> {
        Ok(())
    }
}

impl<R: Runtime> Emitter<R> for AppHandle<R> {}
impl<R: Runtime> Emitter<R> for Window<R> {}
impl<R: Runtime> Emitter<R> for WebviewWindow<R> {}
impl<R: Runtime> Emitter<R> for App<R> {}

pub struct Context<R: Runtime = Wry>(PhantomData<R>);

impl<R: Runtime> Default for Context<R> {
    fn default() -> Self {
        Self(PhantomData)
    }
}

pub mod ipc {
    use std::marker::PhantomData;

    pub struct Request<'a>(PhantomData<&'a ()>);
    pub struct Channel<T = ()>(PhantomData<T>);
    impl<T> Channel<T> {
        pub fn send(&self, _data: T) -> crate::Result<()> {
            Ok(())
        }
    }
}

pub struct Builder<R: Runtime = Wry>(PhantomData<R>);

impl Builder<Wry> {
    pub fn default() -> Self {
        Self(PhantomData)
    }
}

impl<R: Runtime> Builder<R> {
    pub fn plugin<P>(self, _plugin: P) -> Self {
        self
    }
    pub fn manage<T: Send + Sync + 'static>(self, _state: T) -> Self {
        self
    }
    pub fn setup<F>(self, _setup: F) -> Self
    where
        F: FnOnce(&mut App<R>) -> std::result::Result<(), Box<dyn std::error::Error>> + Send + 'static,
    {
        self
    }
    pub fn invoke_handler<F>(self, _handler: F) -> Self {
        self
    }
    pub fn run(self, _context: Context<R>) -> Result<()> {
        Ok(())
    }
}

#[macro_export]
macro_rules! generate_handler {
    ($($cmd:path),* $(,)?) => {
        || {}
    };
}

#[macro_export]
macro_rules! generate_context {
    ($($tt:tt)*) => {
        $crate::Context::<$crate::Wry>::default()
    };
}
`;

  const cargoPath = path.join(stubDir, 'Cargo.toml');
  const libPath = path.join(stubSrcDir, 'lib.rs');
  if (!fs.existsSync(cargoPath) || fs.readFileSync(cargoPath, 'utf8') !== stubCargoToml) {
    fs.writeFileSync(cargoPath, stubCargoToml, 'utf8');
  }
  if (!fs.existsSync(libPath) || fs.readFileSync(libPath, 'utf8') !== stubLibRs) {
    fs.writeFileSync(libPath, stubLibRs, 'utf8');
  }
}

/**
 * Rewrites user's `src-tauri/Cargo.toml` into `<scratchDir>/Cargo.toml`:
 * - Uses fixed bridge package/lib/bin names
 * - Replaces `tauri` with local `./openpeach-tauri-stub`
 * - Strips `tauri-build` and `tauri-plugin-*` (which would otherwise pull full GUI/WebKit deps)
 * - Rewrites relative `path = "..."` dependencies to absolute paths anchored at `tauriDir`
 */
function generateScratchCargoToml(
  scan: TauriProjectScanResult
): { cargoToml: string; hasSerdeJson: boolean } {
  const rawCargo = fs.readFileSync(scan.cargoTomlPath, 'utf8');
  const lines = rawCargo.split(/\r?\n/);

  let section = '';
  const keptDepLines: string[] = [];
  let hasSerdeJson = false;

  for (const line of lines) {
    const trimmed = line.trim();
    const secMatch = /^\[([^\]]+)\]\s*$/.exec(trimmed);
    if (secMatch) {
      section = secMatch[1]!.trim();
      continue;
    }

    if (section === 'dependencies') {
      if (!trimmed || trimmed.startsWith('#')) {
        continue;
      }
      const keyMatch = /^([A-Za-z0-9_-]+)\s*=/.exec(trimmed);
      if (!keyMatch) {
        keptDepLines.push(line);
        continue;
      }
      const depName = keyMatch[1]!;
      if (
        depName === 'tauri' ||
        depName === 'tauri-build' ||
        depName.startsWith('tauri-plugin-')
      ) {
        continue;
      }
      if (depName === 'serde_json') {
        hasSerdeJson = true;
      }

      // Rewrite relative `path = "..."` to absolute path anchored at `scan.tauriDir`
      const rewritten = line.replace(
        /\bpath\s*=\s*"([^"]+)"/g,
        (_full, relPath: string) => {
          const absPath = path.isAbsolute(relPath)
            ? relPath
            : path.resolve(scan.tauriDir, relPath);
          return `path = "${absPath.replace(/\\/g, '/')}"`;
        }
      );
      keptDepLines.push(rewritten);
    }
  }

  const edition = scan.cargo.edition ?? '2021';
  const cargoToml = `[package]
name = "${BRIDGE_CRATE_NAME}"
version = "0.1.0"
edition = "${edition}"

[lib]
name = "${BRIDGE_CRATE_NAME}"
path = "src/lib.rs"

[[bin]]
name = "${BRIDGE_BIN_NAME}"
path = "src/main.rs"

[dependencies]
tauri = { path = "./openpeach-tauri-stub" }
${keptDepLines.join('\n')}
`;

  return { cargoToml, hasSerdeJson };
}

/**
 * Transforms a mirrored Rust source file (ONLY in the scratch directory, never in user project):
 * - Strips `#[tauri::command]` / `#[tauri::command(...)]` and `#[cfg_attr(..., tauri::mobile_entry_point)]`
 * - Strips crate-level `#![cfg_attr(..., windows_subsystem = ...)]`
 * - Promotes `#[tauri::command]` functions (even private `fn`) to `pub` so `src/main.rs` can invoke them
 * - Promotes private `mod foo;` / `mod foo {` to `pub mod foo` so submodule commands are reachable
 * - Stubs out `tauri_plugin_*::init()` calls inside GUI launcher functions
 * - Optionally renames `fn main(` to `pub fn __openpeach_user_main(` when mirroring `main.rs` as a library module
 */
function transformMirroredRustSource(source: string, opts: { renameMain?: boolean }): string {
  let out = source;

  // Strip windows_subsystem inner attributes
  out = out.replace(/#!\[cfg_attr\([^)]*windows_subsystem\s*=\s*"[^"]*"\s*\)\]/g, '');
  out = out.replace(/#!\[windows_subsystem\s*=\s*"[^"]*"\]/g, '');

  // Strip mobile_entry_point attributes
  out = out.replace(/#\[cfg_attr\([^)]*tauri::mobile_entry_point[^)]*\)\]/g, '');
  out = out.replace(/#\[tauri::mobile_entry_point\]/g, '');

  // Stub out tauri_plugin_*::init() calls in Builder::default().plugin(...)
  out = out.replace(/\btauri_plugin_[A-Za-z0-9_]+::init\s*\(\s*\)/g, '()');

  // Strip #[tauri::command] / #[tauri::command(...)] and promote the following fn to `pub`
  out = out.replace(
    /#\[(?:tauri::)?command(?:\([^)]*\))?\](\s*(?:#\[[^\]]*\]\s*)*(?:\/\/[^\n]*\n\s*)*)(?:pub(?:\s*\([^)]*\))?\s+)?((?:async\s+)?(?:unsafe\s+)?fn\s+[A-Za-z_][A-Za-z0-9_]*)/g,
    (_full, between: string, fnHead: string) => `${between}pub ${fnHead}`
  );

  // Promote private `mod <name>;` and `mod <name> {` to `pub mod`
  out = out.replace(
    /^([ \t]*)(?:pub\s*\([^)]*\)\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)(\s*[;{])/gm,
    (_full, indent: string, modName: string, tail: string) => `${indent}pub mod ${modName}${tail}`
  );

  if (opts.renameMain) {
    out = out.replace(
      /^([ \t]*)(?:pub(?:\s*\([^)]*\))?\s+)?(async\s+)?fn\s+main\s*\(/gm,
      (_full, indent: string, asyncKw: string | undefined) =>
        `${indent}#[allow(dead_code)] pub ${asyncKw ?? ''}fn __openpeach_user_main(`
    );
  }

  return out;
}

interface MirroredFileCacheEntry {
  srcPath: string;
  srcMtimeNs: bigint;
  srcSize: bigint;
  destMtimeNs: bigint;
  destSize: bigint;
  modeKey: string;
}

const MAX_MIRRORED_FILE_CACHE_ENTRIES = 20_000;
const mirroredFileCache = new Map<string, MirroredFileCacheEntry>();

function tryBigIntStat(filePath: string): fs.BigIntStats | null {
  try {
    return fs.statSync(filePath, { bigint: true });
  } catch {
    return null;
  }
}

function tryLstat(filePath: string): fs.Stats | null {
  try {
    return fs.lstatSync(filePath);
  } catch {
    return null;
  }
}

function writeUtf8IfChanged(filePath: string, content: string): boolean {
  const existingLstat = tryLstat(filePath);
  if (existingLstat?.isDirectory()) {
    fs.rmSync(filePath, { recursive: true, force: true });
  } else if (existingLstat?.isFile()) {
    try {
      const existing = fs.readFileSync(filePath, 'utf8');
      if (existing === content) {
        return false;
      }
    } catch {
      // Fall through and overwrite
    }
  }
  fs.writeFileSync(filePath, content, 'utf8');
  return true;
}

function syncFileIncremental(
  srcPath: string,
  destPath: string,
  modeKey: string,
  produceContent: () => string | Buffer
): void {
  const srcStat = tryBigIntStat(srcPath);
  const destStat = tryBigIntStat(destPath);

  if (srcStat && destStat && destStat.isFile()) {
    const cached = mirroredFileCache.get(destPath);
    if (
      cached &&
      cached.srcPath === srcPath &&
      cached.modeKey === modeKey &&
      cached.srcMtimeNs === srcStat.mtimeNs &&
      cached.srcSize === srcStat.size &&
      cached.destMtimeNs === destStat.mtimeNs &&
      cached.destSize === destStat.size
    ) {
      return;
    }
  }

  const content = produceContent();
  let wrote = false;
  if (typeof content === 'string') {
    wrote = writeUtf8IfChanged(destPath, content);
  } else {
    const existingLstat = tryLstat(destPath);
    if (existingLstat?.isDirectory()) {
      fs.rmSync(destPath, { recursive: true, force: true });
      fs.writeFileSync(destPath, content);
      wrote = true;
    } else if (existingLstat?.isFile() && existingLstat.size === content.length) {
      try {
        const existingBuf = fs.readFileSync(destPath);
        if (Buffer.compare(existingBuf, content) !== 0) {
          fs.writeFileSync(destPath, content);
          wrote = true;
        }
      } catch {
        fs.writeFileSync(destPath, content);
        wrote = true;
      }
    } else {
      fs.writeFileSync(destPath, content);
      wrote = true;
    }
  }

  if (srcStat) {
    const updatedDestStat = wrote ? tryBigIntStat(destPath) : destStat;
    if (updatedDestStat && updatedDestStat.isFile()) {
      if (mirroredFileCache.size >= MAX_MIRRORED_FILE_CACHE_ENTRIES) {
        mirroredFileCache.clear();
      }
      mirroredFileCache.set(destPath, {
        srcPath,
        srcMtimeNs: srcStat.mtimeNs,
        srcSize: srcStat.size,
        destMtimeNs: updatedDestStat.mtimeNs,
        destSize: updatedDestStat.size,
        modeKey,
      });
    }
  }
}

function pruneStaleDestEntries(
  destRoot: string,
  currentDir: string,
  expectedFiles: ReadonlySet<string>,
  expectedDirs: ReadonlySet<string>,
  preserveFiles: ReadonlySet<string>
): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    const rel = path.relative(destRoot, fullPath).split(path.sep).join('/');

    if (entry.isDirectory()) {
      if (!expectedDirs.has(rel)) {
        fs.rmSync(fullPath, { recursive: true, force: true });
      } else {
        pruneStaleDestEntries(destRoot, fullPath, expectedFiles, expectedDirs, preserveFiles);
      }
      continue;
    }

    if (!expectedFiles.has(rel) && !preserveFiles.has(rel)) {
      fs.rmSync(fullPath, { force: true });
      mirroredFileCache.delete(fullPath);
    }
  }
}

export function copyAndTransformSrcDir(
  srcRoot: string,
  destRoot: string,
  scan: TauriProjectScanResult,
  opts?: { preserveFiles?: ReadonlySet<string> }
): void {
  fs.mkdirSync(destRoot, { recursive: true });

  const libCommands = scan.commands.filter(
    (c) => scan.crateStructure.libRsPath && path.resolve(c.filePath) === path.resolve(scan.crateStructure.libRsPath)
  );
  const mainCommands = scan.commands.filter(
    (c) => scan.crateStructure.mainRsPath && path.resolve(c.filePath) === path.resolve(scan.crateStructure.mainRsPath)
  );

  const useMainAsLib = !scan.crateStructure.hasLibRs && scan.crateStructure.hasMainRs;
  const includeMainSubmod =
    scan.crateStructure.hasLibRs && scan.crateStructure.hasMainRs && mainCommands.length > 0;

  const expectedFiles = new Set<string>();
  const expectedDirs = new Set<string>();
  const preserveFiles = opts?.preserveFiles ?? new Set<string>();

  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      const relNative = path.relative(srcRoot, fullPath);
      const rel = relNative.split(path.sep).join('/');
      const destPath = path.join(destRoot, relNative);

      if (entry.isDirectory()) {
        if (entry.name === 'target' || entry.name === '.git') continue;
        expectedDirs.add(rel);
        const existing = tryLstat(destPath);
        if (existing && !existing.isDirectory()) {
          fs.rmSync(destPath, { force: true });
          mirroredFileCache.delete(destPath);
        }
        fs.mkdirSync(destPath, { recursive: true });
        walk(fullPath);
        continue;
      }

      if (!entry.isFile()) continue;

      // Skip copying main.rs to destRoot/main.rs directly because destRoot/main.rs is our bridge runner!
      if (rel === 'main.rs') {
        if (useMainAsLib) {
          const libDest = path.join(destRoot, 'lib.rs');
          expectedFiles.add('lib.rs');
          syncFileIncremental(fullPath, libDest, 'main-as-lib', () =>
            transformMirroredRustSource(fs.readFileSync(fullPath, 'utf8'), { renameMain: true })
          );
        } else if (includeMainSubmod) {
          const submodDest = path.join(destRoot, '__openpeach_bin_main.rs');
          expectedFiles.add('__openpeach_bin_main.rs');
          syncFileIncremental(fullPath, submodDest, 'main-submod', () =>
            transformMirroredRustSource(fs.readFileSync(fullPath, 'utf8'), { renameMain: true })
          );
        }
        continue;
      }

      if (rel === 'lib.rs') {
        expectedFiles.add('lib.rs');
        const modeKey = includeMainSubmod ? 'lib-with-submod' : 'lib-plain';
        syncFileIncremental(fullPath, destPath, modeKey, () => {
          const raw = fs.readFileSync(fullPath, 'utf8');
          let transformed = transformMirroredRustSource(raw, { renameMain: false });
          if (includeMainSubmod) {
            transformed += '\npub mod __openpeach_bin_main;\n';
          }
          return transformed;
        });
        continue;
      }

      expectedFiles.add(rel);
      if (entry.name.endsWith('.rs')) {
        syncFileIncremental(fullPath, destPath, 'rs', () =>
          transformMirroredRustSource(fs.readFileSync(fullPath, 'utf8'), { renameMain: false })
        );
      } else {
        syncFileIncremental(fullPath, destPath, 'raw', () => fs.readFileSync(fullPath));
      }
    }
  };

  if (fs.existsSync(srcRoot)) {
    walk(srcRoot);
  }

  // Ensure lib.rs always exists even if src-tauri/src was empty
  if (!expectedFiles.has('lib.rs')) {
    const destLibPath = path.join(destRoot, 'lib.rs');
    expectedFiles.add('lib.rs');
    writeUtf8IfChanged(destLibPath, '// Empty mirrored crate root\n');
    mirroredFileCache.delete(destLibPath);
  }

  // Prune any stale files or subdirectories removed from srcRoot
  pruneStaleDestEntries(destRoot, destRoot, expectedFiles, expectedDirs, preserveFiles);

  // Silence unused variable warning for libCommands if unused
  void libCommands;
}

function normalizeRustType(rustType: string): string {
  return rustType.replace(/\s+/g, ' ').trim();
}

function buildArgExtractionCode(
  param: TauriCommandParam,
  hasSerdeJson: boolean
): { decl: string; passExpr: string } {
  const varName = `__arg_${param.name}`;
  const jsKey = escapeRustString(param.jsName);
  const rustKey = escapeRustString(param.name);
  const ty = normalizeRustType(param.rustType);

  // `&str` requires owning a String first and passing `.as_str()`
  if (ty === '&str' || /^&'[_a-zA-Z0-9]+\s+str$/.test(ty)) {
    const decl = `let ${varName}: String = __openpeach_json::get_required_string(&args_obj, "${jsKey}", "${rustKey}")
            .map_err(|e| (400u16, e))?;`;
    return { decl, passExpr: `${varName}.as_str()` };
  }

  if (ty === 'String' || ty === 'std::string::String') {
    const decl = `let ${varName}: String = __openpeach_json::get_required_string(&args_obj, "${jsKey}", "${rustKey}")
            .map_err(|e| (400u16, e))?;`;
    return { decl, passExpr: varName };
  }

  if (ty === 'bool') {
    const decl = `let ${varName}: bool = __openpeach_json::get_required_bool(&args_obj, "${jsKey}", "${rustKey}")
            .map_err(|e| (400u16, e))?;`;
    return { decl, passExpr: varName };
  }

  if (/^(i8|i16|i32|i64|i128|isize|u8|u16|u32|u64|u128|usize)$/.test(ty)) {
    const decl = `let ${varName}: ${ty} = __openpeach_json::get_required_int::<${ty}>(&args_obj, "${jsKey}", "${rustKey}")
            .map_err(|e| (400u16, e))?;`;
    return { decl, passExpr: varName };
  }

  if (ty === 'f32' || ty === 'f64') {
    const decl = `let ${varName}: ${ty} = __openpeach_json::get_required_float::<${ty}>(&args_obj, "${jsKey}", "${rustKey}")
            .map_err(|e| (400u16, e))?;`;
    return { decl, passExpr: varName };
  }

  const optMatch = /^Option\s*<\s*(.+)\s*>$/.exec(ty);
  if (optMatch) {
    const inner = optMatch[1]!.trim();
    if (inner === 'String') {
      const decl = `let ${varName}: Option<String> = __openpeach_json::get_optional_string(&args_obj, "${jsKey}", "${rustKey}")
            .map_err(|e| (400u16, e))?;`;
      return { decl, passExpr: varName };
    }
    if (inner === 'bool') {
      const decl = `let ${varName}: Option<bool> = __openpeach_json::get_optional_bool(&args_obj, "${jsKey}", "${rustKey}")
            .map_err(|e| (400u16, e))?;`;
      return { decl, passExpr: varName };
    }
    if (/^(i8|i16|i32|i64|i128|isize|u8|u16|u32|u64|u128|usize)$/.test(inner)) {
      const decl = `let ${varName}: Option<${inner}> = __openpeach_json::get_optional_int::<${inner}>(&args_obj, "${jsKey}", "${rustKey}")
            .map_err(|e| (400u16, e))?;`;
      return { decl, passExpr: varName };
    }
    if (inner === 'f32' || inner === 'f64') {
      const decl = `let ${varName}: Option<${inner}> = __openpeach_json::get_optional_float::<${inner}>(&args_obj, "${jsKey}", "${rustKey}")
            .map_err(|e| (400u16, e))?;`;
      return { decl, passExpr: varName };
    }
  }

  if (hasSerdeJson) {
    const decl = `let ${varName}: ${ty} = {
            let __raw = __openpeach_json::get_raw_field(&args_obj, "${jsKey}", "${rustKey}").unwrap_or("null");
            serde_json::from_str::<${ty}>(__raw).map_err(|e| (400u16, format!("Invalid argument '${jsKey}': {}", e)))?
        };`;
    return { decl, passExpr: varName };
  }

  // Fallback for Vec<String> / Vec<i64> etc. without serde_json
  const vecMatch = /^Vec\s*<\s*(.+)\s*>$/.exec(ty);
  if (vecMatch && vecMatch[1]!.trim() === 'String') {
    const decl = `let ${varName}: Vec<String> = __openpeach_json::get_required_string_vec(&args_obj, "${jsKey}", "${rustKey}")
            .map_err(|e| (400u16, e))?;`;
    return { decl, passExpr: varName };
  }

  const decl = `return Err((400u16, format!("Unsupported parameter type '${escapeRustString(ty)}' for argument '${jsKey}' without serde_json")));`;
  return { decl, passExpr: '' };
}

function buildReturnSerializationExpr(expr: string, hasSerdeJson: boolean): string {
  if (hasSerdeJson) {
    return `serde_json::to_string(&${expr}).map_err(|e| (500u16, format!("Failed to serialize return value: {}", e)))?`;
  }
  return `__openpeach_json::ToJsonValue::to_json_string(&${expr})`;
}

function resolveCommandCallPath(cmd: TauriRustCommand, scan: TauriProjectScanResult): string {
  const isFromMainWithLib =
    scan.crateStructure.hasLibRs &&
    scan.crateStructure.mainRsPath !== null &&
    path.resolve(cmd.filePath) === path.resolve(scan.crateStructure.mainRsPath);

  if (isFromMainWithLib) {
    return `${BRIDGE_CRATE_NAME}::__openpeach_bin_main::${cmd.name}`;
  }
  if (cmd.modulePath.length > 0) {
    return `${BRIDGE_CRATE_NAME}::${cmd.modulePath.join('::')}::${cmd.name}`;
  }
  return `${BRIDGE_CRATE_NAME}::${cmd.name}`;
}

export function generateBridgeMainRs(scan: TauriProjectScanResult, hasSerdeJson: boolean): string {
  const commandNamesJson = JSON.stringify(scan.commands.map((c) => c.name));
  const matchArms: string[] = [];

  for (const cmd of scan.commands) {
    const cmdNameEsc = escapeRustString(cmd.name);
    const unsupportedReasons: string[] = [...cmd.unsupportedInjectedParams];
    if (cmd.usesState && !unsupportedReasons.some((r) => r.includes('State'))) {
      unsupportedReasons.push('tauri::State');
    }

    if (unsupportedReasons.length > 0) {
      const msg = escapeRustString(
        `Command '${cmd.name}' requires unsupported Tauri runtime parameter(s): ${unsupportedReasons.join(', ')}`
      );
      matchArms.push(`        "${cmdNameEsc}" => {
            Err((400u16, "${msg}".to_string()))
        }`);
      continue;
    }

    const argDecls: string[] = [];
    const passExprs: string[] = [];
    let hasUnsupportedArg = false;

    for (const arg of cmd.args) {
      const built = buildArgExtractionCode(arg, hasSerdeJson);
      argDecls.push(built.decl);
      if (!built.passExpr) {
        hasUnsupportedArg = true;
        break;
      }
      passExprs.push(built.passExpr);
    }

    if (hasUnsupportedArg) {
      matchArms.push(`        "${cmdNameEsc}" => {
            ${argDecls.join('\n            ')}
        }`);
      continue;
    }

    const callPath = resolveCommandCallPath(cmd, scan);
    const rawCall = `${callPath}(${passExprs.join(', ')})`;
    const invokeExpr = cmd.isAsync ? `__openpeach_block_on(${rawCall})` : rawCall;

    let body: string;
    if (cmd.returnsResult) {
      const ser = buildReturnSerializationExpr('__ok_val', hasSerdeJson);
      body = `let __res = ${invokeExpr};
            match __res {
                Ok(__ok_val) => Ok(${ser}),
                Err(__err_val) => Err((400u16, format!("{:?}", __err_val))),
            }`;
    } else if (!cmd.returnType || normalizeRustType(cmd.returnType) === '()') {
      body = `let _ = ${invokeExpr};
            Ok("null".to_string())`;
    } else {
      const ser = buildReturnSerializationExpr('__ret_val', hasSerdeJson);
      body = `let __ret_val = ${invokeExpr};
            Ok(${ser})`;
    }

    matchArms.push(`        "${cmdNameEsc}" => {
            ${argDecls.join('\n            ')}
            ${body}
        }`);
  }

  return `#![allow(dead_code, unused_variables, unused_imports)]
use std::collections::HashMap;
use std::future::Future;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::pin::Pin;
use std::task::{Context, Poll, RawWaker, RawWakerVTable, Waker};
use std::thread;

fn __openpeach_block_on<F: Future>(mut fut: F) -> F::Output {
    fn clone_waker(_: *const ()) -> RawWaker {
        RawWaker::new(std::ptr::null(), &VTABLE)
    }
    fn noop(_: *const ()) {}
    static VTABLE: RawWakerVTable = RawWakerVTable::new(clone_waker, noop, noop, noop);
    let waker = unsafe { Waker::from_raw(RawWaker::new(std::ptr::null(), &VTABLE)) };
    let mut cx = Context::from_waker(&waker);
    let mut fut = unsafe { Pin::new_unchecked(&mut fut) };
    loop {
        match fut.as_mut().poll(&mut cx) {
            Poll::Ready(val) => return val,
            Poll::Pending => thread::yield_now(),
        }
    }
}

mod __openpeach_json {
    use std::collections::HashMap;
    use std::str::FromStr;

    pub fn escape_json_str(s: &str) -> String {
        let mut out = String::with_capacity(s.len() + 2);
        out.push('"');
        for ch in s.chars() {
            match ch {
                '"' => out.push_str("\\\\\\""),
                '\\\\' => out.push_str("\\\\\\\\"),
                '\\n' => out.push_str("\\\\n"),
                '\\r' => out.push_str("\\\\r"),
                '\\t' => out.push_str("\\\\t"),
                c if (c as u32) < 0x20 => {
                    out.push_str(&format!("\\\\u{:04x}", c as u32));
                }
                c => out.push(c),
            }
        }
        out.push('"');
        out
    }

    pub trait ToJsonValue {
        fn to_json_string(&self) -> String;
    }

    impl ToJsonValue for () {
        fn to_json_string(&self) -> String { "null".to_string() }
    }
    impl ToJsonValue for bool {
        fn to_json_string(&self) -> String { if *self { "true" } else { "false" }.to_string() }
    }
    impl ToJsonValue for String {
        fn to_json_string(&self) -> String { escape_json_str(self) }
    }
    impl ToJsonValue for &str {
        fn to_json_string(&self) -> String { escape_json_str(self) }
    }
    macro_rules! impl_num_json {
        ($($t:ty),*) => {
            $(impl ToJsonValue for $t {
                fn to_json_string(&self) -> String { self.to_string() }
            })*
        };
    }
    impl_num_json!(i8, i16, i32, i64, i128, isize, u8, u16, u32, u64, u128, usize, f32, f64);

    impl<T: ToJsonValue> ToJsonValue for Option<T> {
        fn to_json_string(&self) -> String {
            match self {
                Some(v) => v.to_json_string(),
                None => "null".to_string(),
            }
        }
    }

    impl<T: ToJsonValue> ToJsonValue for Vec<T> {
        fn to_json_string(&self) -> String {
            let parts: Vec<String> = self.iter().map(|v| v.to_json_string()).collect();
            format!("[{}]", parts.join(","))
        }
    }

    fn skip_ws(bytes: &[u8], i: &mut usize) {
        while *i < bytes.len() && matches!(bytes[*i], b' ' | b'\\t' | b'\\r' | b'\\n') {
            *i += 1;
        }
    }

    pub fn parse_json_string(s: &str, i: &mut usize) -> Result<String, String> {
        let bytes = s.as_bytes();
        skip_ws(bytes, i);
        if *i >= bytes.len() || bytes[*i] != b'"' {
            return Err("Expected JSON string".to_string());
        }
        *i += 1;
        let mut out = String::new();
        while *i < bytes.len() {
            let ch = s[*i..].chars().next().ok_or_else(|| "Unexpected EOF in string".to_string())?;
            *i += ch.len_utf8();
            if ch == '"' {
                return Ok(out);
            }
            if ch == '\\\\' {
                let esc = s[*i..].chars().next().ok_or_else(|| "Unexpected EOF in escape".to_string())?;
                *i += esc.len_utf8();
                match esc {
                    '"' => out.push('"'),
                    '\\\\' => out.push('\\\\'),
                    '/' => out.push('/'),
                    'b' => out.push('\\u{0008}'),
                    'f' => out.push('\\u{000c}'),
                    'n' => out.push('\\n'),
                    'r' => out.push('\\r'),
                    't' => out.push('\\t'),
                    'u' => {
                        if *i + 4 > bytes.len() {
                            return Err("Invalid \\\\u escape".to_string());
                        }
                        let hex = &s[*i..*i + 4];
                        *i += 4;
                        let code = u32::from_str_radix(hex, 16).map_err(|_| "Invalid hex escape".to_string())?;
                        if let Some(c) = char::from_u32(code) {
                            out.push(c);
                        }
                    }
                    other => out.push(other),
                }
            } else {
                out.push(ch);
            }
        }
        Err("Unterminated JSON string".to_string())
    }

    fn skip_json_value(s: &str, i: &mut usize) -> Result<String, String> {
        let bytes = s.as_bytes();
        skip_ws(bytes, i);
        let start = *i;
        if *i >= bytes.len() {
            return Err("Unexpected EOF".to_string());
        }
        match bytes[*i] {
            b'"' => {
                let _ = parse_json_string(s, i)?;
                Ok(s[start..*i].to_string())
            }
            b'{' => {
                *i += 1;
                let mut depth = 1usize;
                while *i < bytes.len() && depth > 0 {
                    match bytes[*i] {
                        b'"' => { let _ = parse_json_string(s, i)?; }
                        b'{' => { depth += 1; *i += 1; }
                        b'}' => { depth -= 1; *i += 1; }
                        _ => { *i += 1; }
                    }
                }
                Ok(s[start..*i].to_string())
            }
            b'[' => {
                *i += 1;
                let mut depth = 1usize;
                while *i < bytes.len() && depth > 0 {
                    match bytes[*i] {
                        b'"' => { let _ = parse_json_string(s, i)?; }
                        b'[' => { depth += 1; *i += 1; }
                        b']' => { depth -= 1; *i += 1; }
                        _ => { *i += 1; }
                    }
                }
                Ok(s[start..*i].to_string())
            }
            _ => {
                while *i < bytes.len() && !matches!(bytes[*i], b',' | b'}' | b']' | b' ' | b'\\t' | b'\\r' | b'\\n') {
                    *i += 1;
                }
                Ok(s[start..*i].to_string())
            }
        }
    }

    pub fn parse_json_object(s: &str) -> Result<HashMap<String, String>, String> {
        let bytes = s.as_bytes();
        let mut i = 0usize;
        skip_ws(bytes, &mut i);
        let mut map = HashMap::new();
        if i >= bytes.len() {
            return Ok(map);
        }
        if bytes[i] == b'n' && s[i..].starts_with("null") {
            return Ok(map);
        }
        if bytes[i] != b'{' {
            return Err("Expected JSON object".to_string());
        }
        i += 1;
        loop {
            skip_ws(bytes, &mut i);
            if i >= bytes.len() {
                return Err("Unterminated JSON object".to_string());
            }
            if bytes[i] == b'}' {
                return Ok(map);
            }
            let key = parse_json_string(s, &mut i)?;
            skip_ws(bytes, &mut i);
            if i >= bytes.len() || bytes[i] != b':' {
                return Err("Expected ':' in JSON object".to_string());
            }
            i += 1;
            let raw_val = skip_json_value(s, &mut i)?;
            map.insert(key, raw_val);
            skip_ws(bytes, &mut i);
            if i < bytes.len() && bytes[i] == b',' {
                i += 1;
                continue;
            }
            if i < bytes.len() && bytes[i] == b'}' {
                return Ok(map);
            }
            return Err("Expected ',' or '}' in JSON object".to_string());
        }
    }

    pub fn get_raw_field<'a>(obj: &'a HashMap<String, String>, js_key: &str, rust_key: &str) -> Option<&'a str> {
        obj.get(js_key).or_else(|| obj.get(rust_key)).map(|s| s.as_str())
    }

    pub fn get_required_string(obj: &HashMap<String, String>, js_key: &str, rust_key: &str) -> Result<String, String> {
        let raw = get_raw_field(obj, js_key, rust_key)
            .ok_or_else(|| format!("Missing required string argument '{}'", js_key))?;
        let mut i = 0usize;
        parse_json_string(raw, &mut i)
    }

    pub fn get_optional_string(obj: &HashMap<String, String>, js_key: &str, rust_key: &str) -> Result<Option<String>, String> {
        match get_raw_field(obj, js_key, rust_key) {
            None => Ok(None),
            Some("null") => Ok(None),
            Some(raw) => {
                let mut i = 0usize;
                Ok(Some(parse_json_string(raw, &mut i)?))
            }
        }
    }

    pub fn get_required_bool(obj: &HashMap<String, String>, js_key: &str, rust_key: &str) -> Result<bool, String> {
        let raw = get_raw_field(obj, js_key, rust_key)
            .ok_or_else(|| format!("Missing required bool argument '{}'", js_key))?;
        match raw.trim() {
            "true" => Ok(true),
            "false" => Ok(false),
            _ => Err(format!("Invalid bool argument '{}': {}", js_key, raw)),
        }
    }

    pub fn get_optional_bool(obj: &HashMap<String, String>, js_key: &str, rust_key: &str) -> Result<Option<bool>, String> {
        match get_raw_field(obj, js_key, rust_key) {
            None => Ok(None),
            Some("null") => Ok(None),
            Some(_) => Ok(Some(get_required_bool(obj, js_key, rust_key)?)),
        }
    }

    pub fn get_required_int<T: FromStr>(obj: &HashMap<String, String>, js_key: &str, rust_key: &str) -> Result<T, String> {
        let raw = get_raw_field(obj, js_key, rust_key)
            .ok_or_else(|| format!("Missing required integer argument '{}'", js_key))?;
        raw.trim().parse::<T>().map_err(|_| format!("Invalid integer argument '{}': {}", js_key, raw))
    }

    pub fn get_optional_int<T: FromStr>(obj: &HashMap<String, String>, js_key: &str, rust_key: &str) -> Result<Option<T>, String> {
        match get_raw_field(obj, js_key, rust_key) {
            None => Ok(None),
            Some("null") => Ok(None),
            Some(_) => Ok(Some(get_required_int::<T>(obj, js_key, rust_key)?)),
        }
    }

    pub fn get_required_float<T: FromStr>(obj: &HashMap<String, String>, js_key: &str, rust_key: &str) -> Result<T, String> {
        let raw = get_raw_field(obj, js_key, rust_key)
            .ok_or_else(|| format!("Missing required float argument '{}'", js_key))?;
        raw.trim().parse::<T>().map_err(|_| format!("Invalid float argument '{}': {}", js_key, raw))
    }

    pub fn get_optional_float<T: FromStr>(obj: &HashMap<String, String>, js_key: &str, rust_key: &str) -> Result<Option<T>, String> {
        match get_raw_field(obj, js_key, rust_key) {
            None => Ok(None),
            Some("null") => Ok(None),
            Some(_) => Ok(Some(get_required_float::<T>(obj, js_key, rust_key)?)),
        }
    }

    pub fn get_required_string_vec(obj: &HashMap<String, String>, js_key: &str, rust_key: &str) -> Result<Vec<String>, String> {
        let raw = get_raw_field(obj, js_key, rust_key)
            .ok_or_else(|| format!("Missing required array argument '{}'", js_key))?;
        let bytes = raw.as_bytes();
        let mut i = 0usize;
        skip_ws(bytes, &mut i);
        if i >= bytes.len() || bytes[i] != b'[' {
            return Err(format!("Expected array for argument '{}'", js_key));
        }
        i += 1;
        let mut items = Vec::new();
        loop {
            skip_ws(bytes, &mut i);
            if i >= bytes.len() {
                return Err("Unterminated array".to_string());
            }
            if bytes[i] == b']' {
                return Ok(items);
            }
            items.push(parse_json_string(raw, &mut i)?);
            skip_ws(bytes, &mut i);
            if i < bytes.len() && bytes[i] == b',' {
                i += 1;
                continue;
            }
            if i < bytes.len() && bytes[i] == b']' {
                return Ok(items);
            }
            return Err("Expected ',' or ']' in array".to_string());
        }
    }
}

fn dispatch_command(cmd: &str, args_obj: HashMap<String, String>) -> Result<String, (u16, String)> {
    match cmd {
${matchArms.join('\n')}
        _ => Err((404u16, format!("Unknown Tauri command: {}", cmd))),
    }
}

fn write_http_json(stream: &mut TcpStream, status: u16, reason: &str, body: &str, keep_alive: bool) -> bool {
    let conn = if keep_alive { "keep-alive" } else { "close" };
    let resp = format!(
        "HTTP/1.1 {} {}\\r\\nContent-Type: application/json; charset=utf-8\\r\\nContent-Length: {}\\r\\nConnection: {}\\r\\n\\r\\n{}",
        status,
        reason,
        body.len(),
        conn,
        body
    );
    stream.write_all(resp.as_bytes()).is_ok() && stream.flush().is_ok()
}

fn handle_client(mut stream: TcpStream) {
    let _ = stream.set_nodelay(true);
    let mut reader = BufReader::new(match stream.try_clone() {
        Ok(s) => s,
        Err(_) => return,
    });

    let mut request_line = String::new();
    let mut header_line = String::new();

    loop {
        request_line.clear();
        match reader.read_line(&mut request_line) {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }
        let trimmed_req = request_line.trim();
        if trimmed_req.is_empty() {
            continue;
        }
        let parts: Vec<&str> = trimmed_req.split_whitespace().collect();
        if parts.len() < 2 {
            let _ = write_http_json(&mut stream, 400, "Bad Request", "{\\"ok\\":false,\\"phase\\":\\"ipc\\",\\"error\\":\\"Malformed HTTP request\\"}", false);
            return;
        }
        let method = parts[0];
        let path = parts[1];
        let http_version = parts.get(2).copied().unwrap_or("HTTP/1.1");
        let mut keep_alive = !http_version.eq_ignore_ascii_case("HTTP/1.0");

        let mut content_length: usize = 0;
        loop {
            header_line.clear();
            match reader.read_line(&mut header_line) {
                Ok(0) | Err(_) => return,
                Ok(_) => {}
            }
            if header_line == "\\r\\n" || header_line == "\\n" {
                break;
            }
            if let Some((k, v)) = header_line.split_once(':') {
                let key = k.trim();
                let val = v.trim();
                if key.eq_ignore_ascii_case("content-length") {
                    content_length = val.parse::<usize>().unwrap_or(0);
                } else if key.eq_ignore_ascii_case("connection") {
                    if val.split(',').any(|t| t.trim().eq_ignore_ascii_case("close")) {
                        keep_alive = false;
                    } else if val.split(',').any(|t| t.trim().eq_ignore_ascii_case("keep-alive")) {
                        keep_alive = true;
                    }
                }
            }
        }

        let mut body_buf = vec![0u8; content_length];
        if content_length > 0 && reader.read_exact(&mut body_buf).is_err() {
            let _ = write_http_json(&mut stream, 400, "Bad Request", "{\\"ok\\":false,\\"phase\\":\\"ipc\\",\\"error\\":\\"Failed to read request body\\"}", false);
            return;
        }
        let body_str = String::from_utf8_lossy(&body_buf);

        let wrote_ok = if method == "GET" && path == "/health" {
            let body = format!("{{\\"ok\\":true,\\"commands\\":${escapeRustString(commandNamesJson)}}}", );
            write_http_json(&mut stream, 200, "OK", &body, keep_alive)
        } else if method == "POST" && path == "/shutdown" {
            let _ = write_http_json(&mut stream, 200, "OK", "{\\"ok\\":true}", false);
            std::process::exit(0);
        } else if method == "POST" && path == "/invoke" {
            match __openpeach_json::parse_json_object(&body_str) {
                Err(e) => {
                    let err_json = format!("{{\\"ok\\":false,\\"phase\\":\\"ipc\\",\\"error\\":{}}}", __openpeach_json::escape_json_str(&e));
                    write_http_json(&mut stream, 400, "Bad Request", &err_json, keep_alive)
                }
                Ok(payload) => match __openpeach_json::get_required_string(&payload, "cmd", "command") {
                    Err(e) => {
                        let err_json = format!("{{\\"ok\\":false,\\"phase\\":\\"ipc\\",\\"error\\":{}}}", __openpeach_json::escape_json_str(&e));
                        write_http_json(&mut stream, 400, "Bad Request", &err_json, keep_alive)
                    }
                    Ok(cmd_name) => {
                        let args_raw = payload.get("args").map(|s| s.as_str()).unwrap_or("{}");
                        match __openpeach_json::parse_json_object(args_raw) {
                            Err(e) => {
                                let err_json = format!("{{\\"ok\\":false,\\"phase\\":\\"ipc\\",\\"error\\":{}}}", __openpeach_json::escape_json_str(&e));
                                write_http_json(&mut stream, 400, "Bad Request", &err_json, keep_alive)
                            }
                            Ok(args_obj) => match dispatch_command(&cmd_name, args_obj) {
                                Ok(result_json) => {
                                    let resp_body = format!("{{\\"ok\\":true,\\"result\\":{}}}", result_json);
                                    write_http_json(&mut stream, 200, "OK", &resp_body, keep_alive)
                                }
                                Err((_code, err_msg)) => {
                                    let resp_body = format!(
                                        "{{\\"ok\\":false,\\"phase\\":\\"ipc\\",\\"error\\":{}}}",
                                        __openpeach_json::escape_json_str(&err_msg)
                                    );
                                    write_http_json(&mut stream, 200, "OK", &resp_body, keep_alive)
                                }
                            }
                        }
                    }
                }
            }
        } else {
            write_http_json(&mut stream, 404, "Not Found", "{\\"ok\\":false,\\"phase\\":\\"ipc\\",\\"error\\":\\"Endpoint not found\\"}", keep_alive)
        };

        if !keep_alive || !wrote_ok {
            return;
        }
    }
}

fn main() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("failed to bind loopback sidecar port");
    let port = listener.local_addr().expect("failed to get local addr").port();
    println!("OPENPEACH_TAURI_SIDECAR_READY {{\\"port\\":{},\\"commands\\":${escapeRustString(commandNamesJson)}}}", port);
    let _ = std::io::stdout().flush();

    for incoming in listener.incoming() {
        if let Ok(stream) = incoming {
            thread::spawn(move || handle_client(stream));
        }
    }
}
`;
}

/**
 * Extracts readable Rust compiler error diagnostics from `cargo build --message-format=json` output.
 */
export function extractCargoDiagnostics(
  stdout: string,
  stderr: string,
  scratchSrcDir?: string
): string {
  const errors: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const msg = JSON.parse(trimmed) as {
        reason?: string;
        message?: { level?: string; rendered?: string; message?: string };
      };
      if (msg.reason === 'compiler-message' && msg.message?.level === 'error') {
        const rendered = msg.message.rendered ?? msg.message.message;
        if (rendered) {
          errors.push(rendered.trim());
        }
      }
    } catch {
      // Non-JSON line
    }
  }

  let combined = errors.length > 0 ? errors.join('\n\n') : stderr.trim() || 'cargo build failed';
  if (scratchSrcDir) {
    const normalizedScratch = scratchSrcDir.replace(/\\/g, '/');
    combined = combined
      .replaceAll(scratchSrcDir, 'src-tauri/src')
      .replaceAll(normalizedScratch, 'src-tauri/src');
  }
  return combined;
}

export function stageVersionedBinary(builtBinary: string, versionedBinary: string): void {
  try {
    if (fs.existsSync(versionedBinary)) {
      fs.rmSync(versionedBinary, { force: true });
    }
    fs.linkSync(builtBinary, versionedBinary);
  } catch {
    fs.copyFileSync(builtBinary, versionedBinary);
  }
  if (process.platform !== 'win32') {
    fs.chmodSync(versionedBinary, 0o755);
  }
}

export class TauriRustProxy {
  private readonly projectDir: string;
  private readonly cacheBaseDir: string;
  private readonly scratchDir: string;
  private readonly sharedTargetDir: string;
  private readonly binDir: string;
  private readonly watchEnabled: boolean;
  private readonly debounceMs: number;
  private readonly buildTimeoutMs: number;
  private readonly readyTimeoutMs: number;
  private readonly cargoBin?: string;
  private readonly onEvent?: (msg: TauriReloadMessage | HmrErrorMessage) => void;

  private scanResult: TauriProjectScanResult | null = null;
  private activeSidecar: ActiveSidecar | null = null;
  private activeBuildChild: ChildProcess | null = null;
  private startPromise: Promise<TauriRustProxyStartResult> | null = null;
  private lastError: HmrErrorMessage | null = null;
  private version = 0;
  private watchers: fs.FSWatcher[] = [];
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingScope: 'rust' | 'config' = 'rust';
  private pendingChangedFile = '';
  private scheduler: RebuildScheduler;
  private stopped = false;

  constructor(options: TauriRustProxyOptions) {
    this.projectDir = path.resolve(options.projectDir);
    this.cacheBaseDir = path.resolve(options.cacheBaseDir ?? resolveDefaultTauriCacheRoot());
    assertOutsideProjectDir(this.cacheBaseDir, this.projectDir);
    const hash = computeProjectHash(this.projectDir);
    this.scratchDir = path.join(this.cacheBaseDir, hash, 'bridge-runner');
    this.sharedTargetDir = path.join(this.cacheBaseDir, 'shared-target');
    this.binDir = path.join(this.scratchDir, 'bin');
    this.watchEnabled = options.watch !== false;
    this.debounceMs = options.debounceMs ?? 250;
    this.buildTimeoutMs = options.buildTimeoutMs ?? 90_000;
    this.readyTimeoutMs = options.readyTimeoutMs ?? 15_000;
    this.cargoBin = options.cargoBin;
    this.onEvent = options.onEvent;

    this.scheduler = createRebuildScheduler({
      build: () => this.compileAndSwap(this.pendingChangedFile || 'src-tauri/src/lib.rs', this.pendingScope),
      onBuilt: (result) => {
        if (this.stopped) return;
        this.lastError = null;
        this.onEvent?.(result);
      },
      onError: (err, reason) => {
        if (this.stopped) return;
        const msg: HmrErrorMessage = {
          type: 'hmr_error',
          version: this.version,
          changedFile: reason,
          phase: 'compile',
          error: err instanceof Error ? err.message : String(err),
          rebuildMs: 0,
          timestampMs: Date.now(),
        };
        this.lastError = msg;
        this.onEvent?.(msg);
      },
    });
  }

  getScratchDir(): string {
    return this.scratchDir;
  }

  getSharedTargetDir(): string {
    return this.sharedTargetDir;
  }

  getCommands(): TauriRustCommand[] {
    return this.scanResult?.commands ?? [];
  }

  getScanResult(): TauriProjectScanResult | null {
    return this.scanResult;
  }

  getLastError(): HmrErrorMessage | null {
    return this.lastError;
  }

  getActivePort(): number | null {
    return this.activeSidecar?.port ?? null;
  }

  getActivePid(): number | null {
    return this.activeSidecar?.child.pid ?? null;
  }

  async start(): Promise<TauriRustProxyStartResult> {
    if (this.startPromise) {
      return this.startPromise;
    }
    this.stopped = false;
    const run = (async (): Promise<TauriRustProxyStartResult> => {
      const t0 = performance.now();
      const reloadMsg = await this.compileAndSwap('initial', 'rust');
      this.lastError = null;
      if (this.watchEnabled) {
        this.startWatchers();
      }
      return {
        port: this.activeSidecar!.port,
        commands: reloadMsg.commands,
        buildMs: Math.round(performance.now() - t0),
        scratchDir: this.scratchDir,
        sharedTargetDir: this.sharedTargetDir,
      };
    })();
    this.startPromise = run;
    try {
      return await run;
    } finally {
      if (this.startPromise === run) {
        this.startPromise = null;
      }
    }
  }

  /**
   * Waits for an in-flight `start()` ready signal with a bounded timeout (no polling/sleeps).
   */
  async waitUntilReady(
    timeoutMs = this.readyTimeoutMs
  ): Promise<{ ready: true } | { ready: false; timedOut: boolean; reason: string }> {
    if (this.activeSidecar) {
      return { ready: true };
    }
    const pending = this.startPromise;
    if (!pending) {
      return {
        ready: false,
        timedOut: false,
        reason: this.lastError?.error ?? 'Tauri Rust backend sidecar is not running',
      };
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const outcome = await Promise.race([
        pending.then(
          () => ({ kind: 'done' as const }),
          (err: unknown) => ({
            kind: 'error' as const,
            message: err instanceof Error ? err.message : String(err),
          })
        ),
        new Promise<{ kind: 'timeout' }>((resolve) => {
          timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs);
        }),
      ]);

      if (outcome.kind === 'timeout') {
        return {
          ready: false,
          timedOut: true,
          reason: `Tauri Rust backend sidecar is still starting (timed out after ${timeoutMs}ms waiting for ready signal)`,
        };
      }
      if (outcome.kind === 'error') {
        return { ready: false, timedOut: false, reason: outcome.message };
      }
      return this.activeSidecar
        ? { ready: true }
        : { ready: false, timedOut: false, reason: 'Tauri Rust backend sidecar is not running' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Triggers a serialized debounced-free rebuild through `createRebuildScheduler` and awaits completion.
   */
  async rebuild(changedFile = 'src-tauri/src/lib.rs', scope: 'rust' | 'config' = 'rust'): Promise<void> {
    this.pendingChangedFile = changedFile;
    this.pendingScope = scope;
    await this.scheduler.request(changedFile);
  }

  /**
   * Invokes a compiled Rust `#[tauri::command]` on the active loopback sidecar.
   */
  async invoke(cmd: string, args: Record<string, unknown> = {}): Promise<TauriInvokeResult> {
    if (!this.activeSidecar && this.startPromise) {
      const waited = await this.waitUntilReady(this.readyTimeoutMs);
      if (!waited.ready) {
        return {
          ok: false,
          phase: 'ipc',
          error: waited.reason,
        };
      }
    }
    const sidecar = this.activeSidecar;
    if (!sidecar) {
      return {
        ok: false,
        phase: 'ipc',
        error: 'Tauri Rust backend sidecar is not running',
      };
    }

    try {
      const res = await fetch(`http://127.0.0.1:${sidecar.port}/invoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cmd, args }),
      });
      const parsed = (await res.json()) as TauriInvokeResult;
      return parsed;
    } catch (err) {
      return {
        ok: false,
        phase: 'ipc',
        error: `Failed to reach Rust sidecar: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  private mirrorProjectToScratch(scan: TauriProjectScanResult): void {
    fs.mkdirSync(this.scratchDir, { recursive: true });
    fs.mkdirSync(this.sharedTargetDir, { recursive: true });
    fs.mkdirSync(this.binDir, { recursive: true });

    ensureTauriStubCrate(this.scratchDir);

    const { cargoToml, hasSerdeJson } = generateScratchCargoToml(scan);
    const cargoPath = path.join(this.scratchDir, 'Cargo.toml');
    if (!fs.existsSync(cargoPath) || fs.readFileSync(cargoPath, 'utf8') !== cargoToml) {
      fs.writeFileSync(cargoPath, cargoToml, 'utf8');
    }

    const scratchSrcDir = path.join(this.scratchDir, 'src');
    copyAndTransformSrcDir(scan.crateStructure.srcDir, scratchSrcDir, scan, {
      preserveFiles: new Set(['main.rs']),
    });

    const mainRs = generateBridgeMainRs(scan, hasSerdeJson);
    writeUtf8IfChanged(path.join(scratchSrcDir, 'main.rs'), mainRs);
  }

  private async runCargoBuild(): Promise<string> {
    const manifestPath = path.join(this.scratchDir, 'Cargo.toml');
    const resolvedCargo: ResolvedCargoBinary = this.cargoBin
      ? { bin: this.cargoBin, source: 'path' }
      : resolveCargoBinaryWithSource();
    const cargoBin = resolvedCargo.bin;
    const buildEnv: Record<string, string> = {
      CARGO_TARGET_DIR: this.sharedTargetDir,
      RUSTC_WRAPPER: '',
      CARGO_BUILD_RUSTC_WRAPPER: '',
    };
    // Only prepend cargo's bin dir to child PATH when falling back to CARGO_HOME or ~/.cargo/bin;
    // never alter child PATH when cargo came from PATH.
    if (
      (resolvedCargo.source === 'cargo_home' || resolvedCargo.source === 'home_cargo') &&
      path.isAbsolute(cargoBin)
    ) {
      const cargoDir = path.dirname(cargoBin);
      const pathKey =
        Object.keys(process.env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
      const currentPath = process.env[pathKey] ?? '';
      const sep = process.platform === 'win32' ? ';' : ':';
      const parts = currentPath ? currentPath.split(sep) : [];
      if (parts[0] !== cargoDir) {
        buildEnv[pathKey] = currentPath ? `${cargoDir}${sep}${currentPath}` : cargoDir;
      }
    }
    const child = spawnProcessGroup(
      cargoBin,
      ['build', '--manifest-path', manifestPath, '--message-format=json'],
      {
        cwd: this.scratchDir,
        env: buildEnv,
        stdio: 'pipe',
      }
    );
    this.activeBuildChild = child;

    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        void killProcessGroup(child).finally(() => {
          reject(new Error(`cargo build timed out after ${this.buildTimeoutMs}ms`));
        });
      }, this.buildTimeoutMs);

      child.once('error', (err) => {
        clearTimeout(timer);
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          reject(
            new Error(
              `Rust toolchain binary "cargo" not found (tried "${cargoBin}"; checked PATH, CARGO_HOME, and ~/.cargo/bin). Install Rust via rustup or set CARGO_HOME.`
            )
          );
          return;
        }
        reject(err);
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });

    this.activeBuildChild = null;

    if (exitCode !== 0) {
      const diag = extractCargoDiagnostics(stdout, stderr, path.join(this.scratchDir, 'src'));
      throw new Error(diag);
    }

    const builtBinary = path.join(
      this.sharedTargetDir,
      'debug',
      process.platform === 'win32' ? `${BRIDGE_BIN_NAME}.exe` : BRIDGE_BIN_NAME
    );
    if (!fs.existsSync(builtBinary)) {
      throw new Error(`Expected compiled Rust sidecar binary at ${builtBinary}`);
    }
    return builtBinary;
  }

  private async spawnSidecar(binaryPath: string, version: number): Promise<ActiveSidecar> {
    const child = spawnProcessGroup(binaryPath, [], {
      cwd: this.scratchDir,
      stdio: 'pipe',
    });

    let stdoutBuf = '';
    let stderrBuf = '';

    const ready = await new Promise<{ port: number; commands: string[] }>((resolve, reject) => {
      const timer = setTimeout(() => {
        void killProcessGroup(child).finally(() => {
          reject(
            new Error(
              `Timed out after ${this.readyTimeoutMs}ms waiting for Rust sidecar ready signal${stderrBuf ? `:\n${stderrBuf}` : ''}`
            )
          );
        });
      }, this.readyTimeoutMs);

      const onStdout = (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf8');
        for (const line of stdoutBuf.split(/\r?\n/)) {
          const prefix = 'OPENPEACH_TAURI_SIDECAR_READY ';
          const idx = line.indexOf(prefix);
          if (idx !== -1) {
            try {
              const info = JSON.parse(line.slice(idx + prefix.length)) as {
                port: number;
                commands: string[];
              };
              clearTimeout(timer);
              child.stdout?.off('data', onStdout);
              resolve(info);
              return;
            } catch {
              // Wait for complete line
            }
          }
        }
      };

      child.stdout?.on('data', onStdout);
      child.stderr?.on('data', (chunk: Buffer) => {
        stderrBuf = (stderrBuf + chunk.toString('utf8')).slice(-2000);
      });
      child.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        reject(
          new Error(
            `Rust sidecar exited prematurely (code=${code}, signal=${signal})${stderrBuf ? `:\n${stderrBuf}` : ''}`
          )
        );
      });
    });

    return {
      child,
      port: ready.port,
      binaryPath,
      version,
      commands: ready.commands,
    };
  }

  private pruneOldBinaries(currentVersion: number): void {
    try {
      for (const entry of fs.readdirSync(this.binDir)) {
        const match = /^bridge-v(\d+)/.exec(entry);
        if (match) {
          const ver = Number(match[1]);
          if (Number.isFinite(ver) && ver <= currentVersion - 3) {
            fs.rmSync(path.join(this.binDir, entry), { force: true });
          }
        }
      }
    } catch {
      // Best-effort cleanup
    }
  }

  private async compileAndSwap(
    changedFile: string,
    scope: 'rust' | 'config'
  ): Promise<TauriReloadMessage> {
    const t0 = performance.now();
    const nextVersion = this.version + 1;
    const scan = scanTauriProject(this.projectDir);
    this.mirrorProjectToScratch(scan);

    const builtBinary = await this.runCargoBuild();
    if (this.stopped) {
      throw new Error('TauriRustProxy stopped during build');
    }

    const versionedBinary = path.join(
      this.binDir,
      process.platform === 'win32' ? `bridge-v${nextVersion}.exe` : `bridge-v${nextVersion}`
    );
    stageVersionedBinary(builtBinary, versionedBinary);

    const newSidecar = await this.spawnSidecar(versionedBinary, nextVersion);
    if (this.stopped) {
      await killProcessGroup(newSidecar.child);
      throw new Error('TauriRustProxy stopped during sidecar startup');
    }

    const previousSidecar = this.activeSidecar;
    this.activeSidecar = newSidecar;
    this.scanResult = scan;
    this.version = nextVersion;

    if (previousSidecar) {
      await killProcessGroup(previousSidecar.child);
    }
    this.pruneOldBinaries(nextVersion);

    return {
      type: 'tauri_reload',
      version: nextVersion,
      scope,
      changedFile,
      rebuildMs: Math.round(performance.now() - t0),
      commands: newSidecar.commands,
      timestampMs: Date.now(),
    };
  }

  private shouldIgnoreWatchPath(relPath: string): boolean {
    const normalized = relPath.replace(/\\/g, '/');
    const parts = normalized.split('/');
    if (parts.some((p) => p === 'target' || p === '.git' || p === 'gen' || p === 'node_modules')) {
      return true;
    }
    if (normalized.endsWith('.rs')) return false;
    const base = path.basename(normalized);
    if (base === 'Cargo.toml' || base === 'tauri.conf.json') return false;
    return true;
  }

  private startWatchers(): void {
    if (this.stopped) return;
    const tauriDir = this.scanResult?.tauriDir ?? path.join(this.projectDir, 'src-tauri');
    if (!fs.existsSync(tauriDir)) return;

    const handleChange = (filename: string | Buffer | null) => {
      if (this.stopped || !filename) return;
      const rel = String(filename).replace(/\\/g, '/');
      if (this.shouldIgnoreWatchPath(rel)) return;

      const scope: 'rust' | 'config' = path.basename(rel) === 'tauri.conf.json' ? 'config' : 'rust';
      this.pendingChangedFile = path.posix.join('src-tauri', rel);
      this.pendingScope = scope;

      if (this.debounceTimer) {
        clearTimeout(this.debounceTimer);
      }
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        if (this.stopped) return;
        void this.scheduler.request(this.pendingChangedFile);
      }, this.debounceMs);
    };

    const ignoredRustDirs = new Set(['target', '.git', 'node_modules', 'gen']);
    const dirWatchers = new Map<string, { watcher: fs.FSWatcher; ino: number }>();
    const evictDirTree = (dirAbs: string): void => {
      if (!dirWatchers.has(dirAbs)) return;
      const prefix = dirAbs.endsWith(path.sep) ? dirAbs : dirAbs + path.sep;
      for (const [k, entry] of dirWatchers) {
        if (k === dirAbs || k.startsWith(prefix)) {
          dirWatchers.delete(k);
          try {
            entry.watcher.close();
          } catch {
            // ignore
          }
        }
      }
    };
    const attachNonRecursiveTree = (rootDir: string, prefix: string): void => {
      if (this.stopped) return;
      let st: fs.Stats;
      try {
        st = fs.lstatSync(rootDir);
      } catch {
        return;
      }
      if (!st.isDirectory() || st.isSymbolicLink()) return;
      const existing = dirWatchers.get(rootDir);
      if (existing) {
        if (existing.ino === st.ino) return;
        evictDirTree(rootDir);
      }
      try {
        const w = fs.watch(rootDir, { recursive: false }, (_eventType, filename) => {
          if (this.stopped || !filename) return;
          const name = String(filename);
          if (ignoredRustDirs.has(name)) return;
          const full = path.join(rootDir, name);
          try {
            const cst = fs.lstatSync(full);
            if (cst.isDirectory() && !cst.isSymbolicLink()) {
              attachNonRecursiveTree(full, `${prefix}${name}/`);
            }
          } catch {
            evictDirTree(full);
          }
          handleChange(`${prefix}${name}`);
        });
        w.on('error', () => {
          evictDirTree(rootDir);
        });
        dirWatchers.set(rootDir, { watcher: w, ino: st.ino });
        this.watchers.push(w);
      } catch {
        return;
      }
      try {
        for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
          if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
          if (ignoredRustDirs.has(entry.name)) continue;
          attachNonRecursiveTree(path.join(rootDir, entry.name), `${prefix}${entry.name}/`);
        }
      } catch {
        // ignore unreadable dir
      }
    };

    const attachFallbackWatchers = (): void => {
      const srcDir = path.join(tauriDir, 'src');
      try {
        const topWatcher = fs.watch(tauriDir, { recursive: false }, (_eventType, filename) => {
          if (this.stopped) return;
          if (filename && String(filename) === 'src') {
            attachNonRecursiveTree(srcDir, 'src/');
          }
          handleChange(filename);
        });
        topWatcher.on('error', () => {});
        this.watchers.push(topWatcher);
      } catch {
        // ignore
      }
      if (fs.existsSync(srcDir)) {
        attachNonRecursiveTree(srcDir, 'src/');
      }
    };

    if (process.platform === 'linux') {
      attachFallbackWatchers();
      return;
    }

    try {
      const watcher = fs.watch(tauriDir, { recursive: true }, (_eventType, filename) => {
        handleChange(filename);
      });
      watcher.on('error', () => {});
      this.watchers.push(watcher);
    } catch {
      attachFallbackWatchers();
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    for (const watcher of this.watchers.splice(0)) {
      try {
        watcher.close();
      } catch {
        // Ignore
      }
    }

    const buildChild = this.activeBuildChild;
    this.activeBuildChild = null;
    if (buildChild) {
      await killProcessGroup(buildChild);
    }

    const sidecar = this.activeSidecar;
    this.activeSidecar = null;
    if (sidecar) {
      await killProcessGroup(sidecar.child);
    }
  }
}
