/**
 * Universal Incremental SwiftWasm Package Generator & Compiler Wrapper
 *
 * Consumes `scanSwiftUIProject(dir)`, generates an ephemeral SwiftPM package
 * inside `<workspaceRoot>/.build/swiftwasm-cache/<project-hash>/` linking the
 * scanned Swift sources (with `@main` cleanly stripped in the ephemeral copy),
 * OpenPeach's clean-room `SwiftUI` / `MapKit` / `CoreLocation` SDK modules,
 * an auto-generated `WasmBridge.swift`, and bundled JSON resources, and
 * compiles to a browser-ready `.wasm` binary with SHA-256 incremental caching.
 *
 * NEVER modifies the source project directory (e.g. `external-apps/`).
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { scanSwiftUIProject, type ScannedSwiftUIProject } from './swiftui-project-scanner.ts';

const DEFAULT_WORKSPACE_ROOT = path.resolve(import.meta.dir, '../../..');
const DEFAULT_SWIFT_SDK = 'swift-6.4.3-RELEASE_wasm';
const BRIDGE_GENERATOR_VERSION = 'openpeach-swiftwasm-bridge-v1';
const TARGET_NAME = 'OpenPeachWasmApp';

export interface SwiftCompilerDiagnostic {
  file: string;
  line: number;
  column: number;
  severity: 'error' | 'warning' | 'note';
  message: string;
}

export class SwiftWasmBuildError extends Error {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly diagnostics: SwiftCompilerDiagnostic[];
  readonly command: string;
  readonly projectDir: string;
  readonly cacheDir: string;

  constructor(params: {
    message: string;
    exitCode: number;
    stdout: string;
    stderr: string;
    diagnostics: SwiftCompilerDiagnostic[];
    command: string;
    projectDir: string;
    cacheDir: string;
  }) {
    super(params.message);
    this.name = 'SwiftWasmBuildError';
    this.exitCode = params.exitCode;
    this.stdout = params.stdout;
    this.stderr = params.stderr;
    this.diagnostics = params.diagnostics;
    this.command = params.command;
    this.projectDir = params.projectDir;
    this.cacheDir = params.cacheDir;
  }
}

export interface BuildSwiftWasmOptions {
  /** Override OpenPeach workspace root (defaults to repo root). */
  workspaceRoot?: string;
  /** Override cache root directory (defaults to `<workspaceRoot>/.build/swiftwasm-cache`). */
  cacheRoot?: string;
  /** Optional output `.wasm` path to copy the compiled binary to. */
  outWasmPath?: string;
  /** Force full rebuild even when the SHA-256 cache matches. */
  forceRebuild?: boolean;
  /** Override Swift SDK identifier (defaults to `swift-6.4.3-RELEASE_wasm`). */
  swiftSdk?: string;
}

export interface SwiftWasmBuildResult {
  projectDir: string;
  projectHash: string;
  cacheDir: string;
  wasmPath: string;
  wasmBytesSize: number;
  cacheHit: boolean;
  durationMs: number;
  sourceSha256: string;
  toolchainHash: string;
  buildKey: string;
  appStructName: string | null;
  rootViewName: string | null;
  scan: ScannedSwiftUIProject;
  /** Map of JSON resource filename -> absolute path in cache resources dir. */
  resourceFiles: Record<string, string>;
}

interface CacheMeta {
  buildKey: string;
  sourceSha256: string;
  toolchainHash: string;
  bridgeVersion: string;
  swiftSdk: string;
  appStructName: string | null;
  rootViewName: string | null;
  wasmBytesSize: number;
  builtAt: string;
}

function sha256Hex(input: string | Buffer | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

function hasValidWasmMagic(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < 8) return false;
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(4);
    const read = fs.readSync(fd, header, 0, 4, 0);
    return (
      read === 4 &&
      header[0] === 0x00 &&
      header[1] === 0x61 &&
      header[2] === 0x73 &&
      header[3] === 0x6d
    );
  } finally {
    fs.closeSync(fd);
  }
}

function resolveSwiftExecutable(): string {
  const swiftlySwift = path.join(process.env.HOME ?? '', '.swiftly/bin/swift');
  if (fs.existsSync(swiftlySwift)) return swiftlySwift;
  return 'swift';
}

function resolveSwiftcExecutable(): string {
  const swiftlySwiftc = path.join(process.env.HOME ?? '', '.swiftly/bin/swiftc');
  if (fs.existsSync(swiftlySwiftc)) return swiftlySwiftc;
  return 'swiftc';
}

/**
 * Ensures the host `OpenPeachPreviewMacros` plugin binary is built so
 * unmodified `#Preview { ... }` declarations compile cleanly in Wasm builds.
 */
function ensureMacroPluginBinary(workspaceRoot: string): string | null {
  const macroSrc = path.join(workspaceRoot, 'swift/OpenPeachSwiftUI/MacroPlugin/main.swift');
  if (!fs.existsSync(macroSrc)) return null;

  const sdkDir = path.join(workspaceRoot, '.build/openpeach-sdk');
  const macroBin = path.join(sdkDir, 'OpenPeachPreviewMacros');

  let needsBuild = !fs.existsSync(macroBin);
  if (!needsBuild) {
    const srcMtime = fs.statSync(macroSrc).mtimeMs;
    const binMtime = fs.statSync(macroBin).mtimeMs;
    if (srcMtime > binMtime) needsBuild = true;
  }

  if (needsBuild) {
    fs.mkdirSync(sdkDir, { recursive: true });
    const tmpBin = `${macroBin}.tmp.${process.pid}`;
    const swiftcExec = resolveSwiftcExecutable();
    const proc = Bun.spawnSync([swiftcExec, '-O', macroSrc, '-o', tmpBin], {
      cwd: workspaceRoot,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (proc.exitCode === 0 && fs.existsSync(tmpBin)) {
      fs.renameSync(tmpBin, macroBin);
    } else {
      fs.rmSync(tmpBin, { force: true });
      return fs.existsSync(macroBin) ? macroBin : null;
    }
  }

  return macroBin;
}

function computeToolchainHash(
  workspaceRoot: string,
  swiftSdk: string,
  appStructName: string | null,
  rootViewName: string | null
): string {
  const hash = createHash('sha256');
  hash.update(`bridge:${BRIDGE_GENERATOR_VERSION}\n`);
  hash.update(`sdk:${swiftSdk}\n`);
  hash.update(`appStruct:${appStructName ?? ''}\n`);
  hash.update(`rootView:${rootViewName ?? ''}\n`);

  const sdkFiles = [
    'swift/OpenPeachSwiftUI/CoreLocation/CoreLocation.swift',
    'swift/OpenPeachSwiftUI/SwiftUI/SwiftUI.swift',
    'swift/OpenPeachSwiftUI/MapKit/MapKit.swift',
    'swift/OpenPeachSwiftUI/LocalAuthentication/LocalAuthentication.swift',
    'swift/OpenPeachSwiftUI/MacroPlugin/main.swift',
  ];

  for (const rel of sdkFiles) {
    const abs = path.join(workspaceRoot, rel);
    hash.update(`file:${rel}\n`);
    if (fs.existsSync(abs)) {
      hash.update(fs.readFileSync(abs));
    }
    hash.update('\n');
  }

  return hash.digest('hex');
}

/**
 * Strips `@main` attributes outside Swift comments and string literals,
 * preserving line numbers for accurate compiler diagnostics.
 */
function stripMainAttribute(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;
  let inString = false;
  let blockDepth = 0;

  while (i < n) {
    const ch = source[i]!;
    const next = i + 1 < n ? source[i + 1]! : '';

    if (blockDepth > 0) {
      if (ch === '/' && next === '*') {
        blockDepth += 1;
        out += '/*';
        i += 2;
      } else if (ch === '*' && next === '/') {
        blockDepth -= 1;
        out += '*/';
        i += 2;
      } else {
        out += ch;
        i += 1;
      }
      continue;
    }

    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < n) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      out += '//';
      i += 2;
      while (i < n && source[i] !== '\n') {
        out += source[i]!;
        i += 1;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      blockDepth = 1;
      out += '/*';
      i += 2;
      continue;
    }

    if (ch === '@' && source.slice(i, i + 5) === '@main') {
      const after = i + 5 < n ? source[i + 5]! : '';
      if (!/[A-Za-z0-9_]/.test(after)) {
        out += '/* @main */';
        i += 5;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

function detectFallbackViewName(scan: ScannedSwiftUIProject): string {
  if (scan.rootViewName) return scan.rootViewName;
  const viewRe =
    /(?:(?:public|internal|private|fileprivate|final)\s+)*struct\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*[^{]*\bView\b/;
  let firstFound: string | null = null;
  for (const filePath of scan.swiftSources) {
    const content = fs.readFileSync(filePath, 'utf8');
    const match = viewRe.exec(content);
    if (match) {
      const name = match[1]!;
      if (name === 'ContentView') return name;
      if (!firstFound) firstFound = name;
    }
  }
  return firstFound ?? 'ContentView';
}

function generatePackageSwift(): string {
  return `// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "${TARGET_NAME}",
    products: [
        .executable(name: "${TARGET_NAME}", targets: ["${TARGET_NAME}"]),
    ],
    targets: [
        .target(
            name: "CoreLocation"
        ),
        .target(
            name: "SwiftUI"
        ),
        .target(
            name: "MapKit",
            dependencies: ["CoreLocation", "SwiftUI"]
        ),
        .target(
            name: "LocalAuthentication"
        ),
        .executableTarget(
            name: "${TARGET_NAME}",
            dependencies: ["CoreLocation", "SwiftUI", "MapKit", "LocalAuthentication"],
            swiftSettings: [
                .swiftLanguageMode(.v5),
            ],
            linkerSettings: [
                .unsafeFlags(
                    [
                        "-Xlinker", "--strip-all",
                        "-Xlinker", "--export=op_app_render",
                        "-Xlinker", "--export=op_app_get_buf_ptr",
                        "-Xlinker", "--export=op_app_get_buf_len",
                        "-Xlinker", "--export=op_landmarks_render",
                        "-Xlinker", "--export=op_landmarks_get_buf_ptr",
                        "-Xlinker", "--export=op_landmarks_get_buf_len",
                        "-Xlinker", "--export=op_landmarks_toggle_favorites",
                        "-Xlinker", "--export=op_landmarks_select_landmark",
                        "-Xlinker", "--export=op_landmarks_navigate_back",
                        "-Xlinker", "--export=op_landmarks_is_favorites_only",
                        "-Xlinker", "--export=op_landmarks_current_screen_id",
                    ],
                    .when(platforms: [.wasi])
                ),
            ]
        ),
    ]
)
`;
}

function generateWasmBridgeSwift(scan: ScannedSwiftUIProject): string {
  const hasAppStruct = typeof scan.appStructName === 'string' && scan.appStructName.length > 0;
  const synthesizedAppDecl = hasAppStruct
    ? ''
    : `
private struct OpenPeachSynthesizedApp: App {
    var body: some Scene {
        WindowGroup {
            ${detectFallbackViewName(scan)}()
        }
    }
}
`;
  const appTypeName = hasAppStruct ? scan.appStructName! : 'OpenPeachSynthesizedApp';

  return `import Foundation
@_exported import Observation
import SwiftUI
${synthesizedAppDecl}
@main
struct OpenPeachWasmEntry {
    static func main() {
        // WASI _start entry point; rendering is driven by exported C-ABI symbols.
    }
}

private final class OpenPeachWasmBridgeState {
    nonisolated(unsafe) static let shared = OpenPeachWasmBridgeState()

    var showFavoritesOnly: Bool = false
    var selectedItemId: Int32 = 0
    var utf8Buffer: [UInt8] = []

    func syncScreenMode() {
        if selectedItemId > 0 {
            OpenPeachScreenMode.overrideScreen = "detail:\\(selectedItemId)"
        } else if showFavoritesOnly {
            OpenPeachScreenMode.overrideScreen = "favorites"
        } else {
            OpenPeachScreenMode.overrideScreen = "list"
        }
    }

    func render() -> Int32 {
        syncScreenMode()
        let json = ${appTypeName}.renderOpenPeachSceneJSON()
        utf8Buffer = Array(json.utf8)
        return Int32(utf8Buffer.count)
    }
}

@_cdecl("op_app_render")
public func op_app_render() -> Int32 {
    OpenPeachWasmBridgeState.shared.render()
}

@_cdecl("op_app_get_buf_ptr")
public func op_app_get_buf_ptr() -> UnsafePointer<UInt8>? {
    let state = OpenPeachWasmBridgeState.shared
    if state.utf8Buffer.isEmpty {
        _ = state.render()
    }
    return state.utf8Buffer.withUnsafeBufferPointer { $0.baseAddress }
}

@_cdecl("op_app_get_buf_len")
public func op_app_get_buf_len() -> Int32 {
    Int32(OpenPeachWasmBridgeState.shared.utf8Buffer.count)
}

@_cdecl("op_landmarks_render")
public func op_landmarks_render() -> Int32 {
    OpenPeachWasmBridgeState.shared.render()
}

@_cdecl("op_landmarks_get_buf_ptr")
public func op_landmarks_get_buf_ptr() -> UnsafePointer<UInt8>? {
    op_app_get_buf_ptr()
}

@_cdecl("op_landmarks_get_buf_len")
public func op_landmarks_get_buf_len() -> Int32 {
    op_app_get_buf_len()
}

@_cdecl("op_landmarks_toggle_favorites")
public func op_landmarks_toggle_favorites() -> Int32 {
    let state = OpenPeachWasmBridgeState.shared
    state.showFavoritesOnly.toggle()
    state.selectedItemId = 0
    _ = state.render()
    return state.showFavoritesOnly ? 1 : 0
}

@_cdecl("op_landmarks_select_landmark")
public func op_landmarks_select_landmark(_ landmarkId: Int32) -> Int32 {
    let state = OpenPeachWasmBridgeState.shared
    state.selectedItemId = landmarkId
    return state.render()
}

@_cdecl("op_landmarks_navigate_back")
public func op_landmarks_navigate_back() -> Int32 {
    let state = OpenPeachWasmBridgeState.shared
    state.selectedItemId = 0
    return state.render()
}

@_cdecl("op_landmarks_is_favorites_only")
public func op_landmarks_is_favorites_only() -> Int32 {
    OpenPeachWasmBridgeState.shared.showFavoritesOnly ? 1 : 0
}

@_cdecl("op_landmarks_current_screen_id")
public func op_landmarks_current_screen_id() -> Int32 {
    OpenPeachWasmBridgeState.shared.selectedItemId
}
`;
}

function writeFileIfChanged(filePath: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (fs.existsSync(filePath)) {
    const existing = fs.readFileSync(filePath);
    const incoming = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
    if (existing.equals(incoming)) return;
  }
  fs.writeFileSync(filePath, content);
}

function ensureSymlink(linkPath: string, targetPath: string): void {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  try {
    const stat = fs.lstatSync(linkPath);
    if (stat.isSymbolicLink() && fs.readlinkSync(linkPath) === targetPath) {
      return;
    }
    fs.rmSync(linkPath, { recursive: true, force: true });
  } catch {
    // linkPath does not exist yet
  }
  fs.symlinkSync(targetPath, linkPath);
}

function collectFilesRecursive(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

function syncAppSources(cacheDir: string, scan: ScannedSwiftUIProject): void {
  const appSourcesRoot = path.join(cacheDir, 'Sources', TARGET_NAME, 'AppSources');
  fs.mkdirSync(appSourcesRoot, { recursive: true });

  const expectedFiles = new Set<string>();

  for (const absSrc of scan.swiftSources) {
    const relPosix = path.relative(scan.rootDir, absSrc).split(path.sep).join('/');
    const destPath = path.join(appSourcesRoot, relPosix);
    expectedFiles.add(destPath);

    const raw = fs.readFileSync(absSrc, 'utf8');
    let transformed = raw.includes('@main') ? stripMainAttribute(raw) : raw;
    // WASI FoundationEssentials marks Data.WritingOptions.atomic as unavailable; strip it in ephemeral copies only.
    if (transformed.includes('.atomic')) {
      transformed = transformed
        .replace(/\[\s*\.atomic\s*,\s*/g, '[')
        .replace(/,\s*\.atomic\s*\]/g, ']')
        .replace(/\[\s*\.atomic\s*\]/g, '[]');
    }
    writeFileIfChanged(destPath, transformed);
  }

  // Remove any stale Swift files that no longer exist in the scanned project
  for (const existing of collectFilesRecursive(appSourcesRoot)) {
    if (!expectedFiles.has(existing)) {
      fs.rmSync(existing, { force: true });
    }
  }
}

function syncJsonResources(
  cacheDir: string,
  scan: ScannedSwiftUIProject
): Record<string, string> {
  const resourcesDir = path.join(cacheDir, 'resources');
  fs.mkdirSync(resourcesDir, { recursive: true });

  const resourceFiles: Record<string, string> = {};
  const expectedFiles = new Set<string>();

  for (const res of scan.jsonResources) {
    const destPath = path.join(resourcesDir, res.name);
    expectedFiles.add(destPath);
    writeFileIfChanged(destPath, fs.readFileSync(res.path));
    resourceFiles[res.name] = destPath;
  }

  for (const existing of collectFilesRecursive(resourcesDir)) {
    if (!expectedFiles.has(existing)) {
      fs.rmSync(existing, { force: true });
    }
  }

  return resourceFiles;
}

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

function parseSwiftDiagnostics(output: string): SwiftCompilerDiagnostic[] {
  const clean = stripAnsi(output);
  const diagnostics: SwiftCompilerDiagnostic[] = [];
  const diagRe = /^(.+?):(\d+):(\d+):\s+(error|warning|note):\s+(.+)$/gm;
  let match: RegExpExecArray | null;
  while ((match = diagRe.exec(clean)) !== null) {
    diagnostics.push({
      file: match[1]!.trim(),
      line: Number(match[2]),
      column: Number(match[3]),
      severity: match[4] as 'error' | 'warning' | 'note',
      message: match[5]!.trim(),
    });
  }
  return diagnostics;
}

/**
 * Scans an arbitrary SwiftUI project directory, generates an ephemeral SwiftPM
 * package under `.build/swiftwasm-cache/<project-hash>/`, and compiles it to
 * a WebAssembly binary with SHA-256 incremental caching.
 */
export function buildSwiftWasmProject(
  projectDir: string,
  options: BuildSwiftWasmOptions = {}
): SwiftWasmBuildResult {
  const started = performance.now();
  const workspaceRoot = path.resolve(options.workspaceRoot ?? DEFAULT_WORKSPACE_ROOT);
  const cacheRoot = path.resolve(
    options.cacheRoot ?? path.join(workspaceRoot, '.build/swiftwasm-cache')
  );
  const swiftSdk = options.swiftSdk ?? DEFAULT_SWIFT_SDK;

  const scan = scanSwiftUIProject(projectDir);
  const projectHash = sha256Hex(scan.rootDir).slice(0, 16);
  const cacheDir = path.join(cacheRoot, projectHash);
  const cachedWasmPath = path.join(cacheDir, 'app.wasm');
  const cacheMetaPath = path.join(cacheDir, 'cache-meta.json');

  const toolchainHash = computeToolchainHash(
    workspaceRoot,
    swiftSdk,
    scan.appStructName,
    scan.rootViewName
  );
  const buildKey = sha256Hex(`${scan.sourceSha256}:${toolchainHash}`);

  // Fast SHA-256 cache hit check (<100ms)
  if (!options.forceRebuild && fs.existsSync(cacheMetaPath) && hasValidWasmMagic(cachedWasmPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(cacheMetaPath, 'utf8')) as CacheMeta;
      if (meta.buildKey === buildKey) {
        const resourceFiles: Record<string, string> = {};
        const resourcesDir = path.join(cacheDir, 'resources');
        let allResourcesPresent = true;
        for (const res of scan.jsonResources) {
          const cachedRes = path.join(resourcesDir, res.name);
          if (!fs.existsSync(cachedRes)) {
            allResourcesPresent = false;
            break;
          }
          resourceFiles[res.name] = cachedRes;
        }

        if (allResourcesPresent) {
          if (options.outWasmPath) {
            const resolvedOut = path.resolve(options.outWasmPath);
            fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
            fs.copyFileSync(cachedWasmPath, resolvedOut);
          }
          const wasmBytesSize = fs.statSync(cachedWasmPath).size;
          return {
            projectDir: scan.rootDir,
            projectHash,
            cacheDir,
            wasmPath: options.outWasmPath ? path.resolve(options.outWasmPath) : cachedWasmPath,
            wasmBytesSize,
            cacheHit: true,
            durationMs: performance.now() - started,
            sourceSha256: scan.sourceSha256,
            toolchainHash,
            buildKey,
            appStructName: scan.appStructName,
            rootViewName: scan.rootViewName,
            scan,
            resourceFiles,
          };
        }
      }
    } catch {
      // Fall through to full rebuild on corrupt cache metadata
    }
  }

  // Cache miss: invalidate cached artifact before building so failures never leave stale/corrupt .wasm
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.rmSync(cachedWasmPath, { force: true });
  fs.rmSync(cacheMetaPath, { force: true });

  // 1. Generate ephemeral SwiftPM manifest & link OpenPeachSwiftUI SDK modules
  writeFileIfChanged(path.join(cacheDir, 'Package.swift'), generatePackageSwift());

  const sdkBase = path.join(workspaceRoot, 'swift/OpenPeachSwiftUI');
  ensureSymlink(
    path.join(cacheDir, 'Sources/CoreLocation/CoreLocation.swift'),
    path.join(sdkBase, 'CoreLocation/CoreLocation.swift')
  );
  ensureSymlink(
    path.join(cacheDir, 'Sources/SwiftUI/SwiftUI.swift'),
    path.join(sdkBase, 'SwiftUI/SwiftUI.swift')
  );
  ensureSymlink(
    path.join(cacheDir, 'Sources/MapKit/MapKit.swift'),
    path.join(sdkBase, 'MapKit/MapKit.swift')
  );
  ensureSymlink(
    path.join(cacheDir, 'Sources/LocalAuthentication/LocalAuthentication.swift'),
    path.join(sdkBase, 'LocalAuthentication/LocalAuthentication.swift')
  );

  // 2. Sync scanned Swift sources (with @main stripped in ephemeral copies) + WasmBridge.swift
  syncAppSources(cacheDir, scan);
  writeFileIfChanged(
    path.join(cacheDir, 'Sources', TARGET_NAME, 'WasmBridge.swift'),
    generateWasmBridgeSwift(scan)
  );

  // 3. Sync bundled JSON resources
  const resourceFiles = syncJsonResources(cacheDir, scan);

  // 4. Ensure host macro plugin for `#Preview` support
  const macroBin = ensureMacroPluginBinary(workspaceRoot);

  // 5. Compile with SwiftWasm SDK
  const swiftExec = resolveSwiftExecutable();
  const buildArgs = [
    swiftExec,
    'build',
    '--package-path',
    cacheDir,
    '--swift-sdk',
    swiftSdk,
    '-c',
    'release',
    '-Xswiftc',
    '-Osize',
    '-Xlinker',
    '--strip-all',
  ];

  if (macroBin) {
    buildArgs.push(
      '-Xswiftc',
      '-load-plugin-executable',
      '-Xswiftc',
      `${macroBin}#OpenPeachPreviewMacros`
    );
  }

  const commandStr = buildArgs.join(' ');
  const proc = Bun.spawnSync(buildArgs, {
    cwd: workspaceRoot,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  const stdout = new TextDecoder().decode(proc.stdout);
  const stderr = new TextDecoder().decode(proc.stderr);

  if (proc.exitCode !== 0) {
    fs.rmSync(cachedWasmPath, { force: true });
    fs.rmSync(cacheMetaPath, { force: true });
    const combined = [stderr, stdout].filter(Boolean).join('\n');
    const diagnostics = parseSwiftDiagnostics(combined);
    const firstErr = diagnostics.find((d) => d.severity === 'error');
    const summary = firstErr
      ? `${firstErr.file}:${firstErr.line}:${firstErr.column}: ${firstErr.message}`
      : (stderr || stdout || 'unknown SwiftWasm compiler failure').trim().split('\n')[0]!;

    throw new SwiftWasmBuildError({
      message: `SwiftWasm build failed (exit ${proc.exitCode}): ${summary}`,
      exitCode: proc.exitCode,
      stdout,
      stderr,
      diagnostics,
      command: commandStr,
      projectDir: scan.rootDir,
      cacheDir,
    });
  }

  const releaseDir = path.join(cacheDir, '.build/release');
  const wasmFileName = fs.existsSync(releaseDir)
    ? fs
        .readdirSync(releaseDir)
        .find((f) => f === `${TARGET_NAME}.wasm` || (f.endsWith('.wasm') && !f.startsWith('._')))
    : undefined;

  if (!wasmFileName) {
    fs.rmSync(cachedWasmPath, { force: true });
    fs.rmSync(cacheMetaPath, { force: true });
    throw new SwiftWasmBuildError({
      message: `SwiftWasm build succeeded but no .wasm output was found in ${releaseDir}`,
      exitCode: 1,
      stdout,
      stderr,
      diagnostics: [],
      command: commandStr,
      projectDir: scan.rootDir,
      cacheDir,
    });
  }

  const builtWasmPath = path.join(releaseDir, wasmFileName);
  if (!hasValidWasmMagic(builtWasmPath)) {
    fs.rmSync(cachedWasmPath, { force: true });
    fs.rmSync(cacheMetaPath, { force: true });
    throw new SwiftWasmBuildError({
      message: `Compiled output ${builtWasmPath} does not have a valid WebAssembly header`,
      exitCode: 1,
      stdout,
      stderr,
      diagnostics: [],
      command: commandStr,
      projectDir: scan.rootDir,
      cacheDir,
    });
  }

  // Atomically commit compiled .wasm and metadata into cache
  const tmpWasm = `${cachedWasmPath}.tmp.${process.pid}`;
  fs.copyFileSync(builtWasmPath, tmpWasm);
  fs.renameSync(tmpWasm, cachedWasmPath);

  const wasmBytesSize = fs.statSync(cachedWasmPath).size;
  const meta: CacheMeta = {
    buildKey,
    sourceSha256: scan.sourceSha256,
    toolchainHash,
    bridgeVersion: BRIDGE_GENERATOR_VERSION,
    swiftSdk,
    appStructName: scan.appStructName,
    rootViewName: scan.rootViewName,
    wasmBytesSize,
    builtAt: new Date().toISOString(),
  };
  const tmpMeta = `${cacheMetaPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpMeta, JSON.stringify(meta, null, 2));
  fs.renameSync(tmpMeta, cacheMetaPath);

  let finalWasmPath = cachedWasmPath;
  if (options.outWasmPath) {
    const resolvedOut = path.resolve(options.outWasmPath);
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    fs.copyFileSync(cachedWasmPath, resolvedOut);
    finalWasmPath = resolvedOut;
  }

  return {
    projectDir: scan.rootDir,
    projectHash,
    cacheDir,
    wasmPath: finalWasmPath,
    wasmBytesSize,
    cacheHit: false,
    durationMs: performance.now() - started,
    sourceSha256: scan.sourceSha256,
    toolchainHash,
    buildKey,
    appStructName: scan.appStructName,
    rootViewName: scan.rootViewName,
    scan,
    resourceFiles,
  };
}
