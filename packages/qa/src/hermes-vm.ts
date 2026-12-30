/**
 * @openpeach/qa — Zero-VM / Zero-Xcode Hermes `.hbc` Bytecode Runner
 *
 * Executes compiled Meta Hermes bytecode (`.hbc`) natively on the host using the
 * real Meta Hermes VM (`hvm` / `hermes -b`) with ZERO Xcode and ZERO iOS Simulator.
 *
 * Also inspects HBC binary headers (`magic`, `version`, `functionCount`, `stringCount`)
 * and honestly reports bytecode version compatibility against the installed Hermes VM.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  listZipEntries,
  readZipEntryDataFromFile,
  type ZipEntryMeta,
} from './ipa-loader.ts';
import {
  computeLayout,
  installSkiaTextMeasurer,
  registerSkiaFont,
  renderSceneWithSkia,
  resolveDevicePreset,
  type DevicePresetId,
  type NodeStyle,
  type SceneNodeInput,
} from '../../core/src/index.ts';
import {
  applyReactNativeFlexLayout,
  roundLayoutTreeToPixelGrid,
} from '../../react-native/src/rn-flex-layout.ts';

type FabricTextRun = NonNullable<NodeStyle['textRuns']>[number];

/** Standard Hermes Bytecode (HBC) 8-byte magic header (little-endian 0x1f1903c103bc1fc6). */
export const HBC_MAGIC_BYTES = Buffer.from([0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f]);

export interface HermesToolchainInfo {
  hermesBin: string;
  hermescBin: string | null;
  hvmBin: string | null;
  hbcdumpBin: string | null;
  jsiHostBin: string | null;
  releaseVersion: string | null;
  hbcVersion: number | null;
}

export interface HermesJsiHostInfo {
  binPath: string;
  hbcVersion: number;
}

export interface HermesJsiLevels {
  level1_bytecodeLoaded: boolean;
  level2_globalEvalCompleted: boolean;
  level3_appRegistryRegistered: boolean;
  level4_runApplicationCompleted: boolean;
  level5_uiCallsRecorded: boolean;
}

export interface HermesJsiUiCall {
  surface: string;
  method: string;
  phase?: string;
  args: string;
}

export interface HermesJsiNoopCall {
  module: string;
  method: string;
  count: number;
  reason: string;
}

export interface HermesJsiLevelsWithNoops {
  level2_globalEvalCompleted: boolean;
  level3_appRegistryRegistered: boolean;
  level4_runApplicationCompleted: boolean;
  level5_uiCallsRecorded: boolean;
}

export interface RemoteImageFailure {
  url: string;
  reason: string;
}

export interface RemoteImagePrefetchResult {
  resolved: Map<string, string>;
  failures: RemoteImageFailure[];
}

export interface HermesJsiHostReport {
  runtime: string;
  hermesHbcVersion: number;
  bundlePath: string;
  platform: string;
  levels: HermesJsiLevels;
  usedNoops?: boolean;
  levelsReachedWithNoops?: HermesJsiLevelsWithNoops;
  registeredAppKeys: string[];
  appKeys?: string[];
  invokedAppKey: string;
  globalEvalError: string;
  runApplicationError: string;
  hasFatalExceptions: boolean;
  counts: {
    moduleRequests: number;
    implementedModulesHit: number;
    partialModules?: number;
    unavailableModules?: number;
    unimplementedModules: number;
    unimplementedMethods: number;
    noopCalls?: number;
    remoteImageFailures?: number;
    uiCalls: number;
    runApplicationUiCalls?: number;
    committedRootCount?: number;
    committedNodeCount?: number;
    dispatchedFabricEvents?: number;
    jsLogs: number;
    exceptions: number;
  };
  implementedModulesHit: string[];
  partialModules?: string[];
  unavailableModules?: string[];
  unimplementedModules: string[];
  unimplementedMethods: string[];
  noopCalls?: HermesJsiNoopCall[];
  remoteImageFailures?: RemoteImageFailure[];
  uiCalls: HermesJsiUiCall[];
  exceptions: string[];
}

export interface HbcHeaderInfo {
  validMagic: boolean;
  hbcVersion: number;
  fileLength: number;
  functionCount: number;
  stringCount: number;
  byteLength: number;
}

export interface HbcCompatibilityReport {
  hbcPath: string;
  validHbc: boolean;
  bundleHbcVersion: number | null;
  runtimeHbcVersion: number | null;
  runtimeReleaseVersion: string | null;
  functionCount: number;
  stringCount: number;
  compatible: boolean;
  reason: string;
}

export interface HermesSceneNode {
  id: string;
  type: 'box' | 'text' | 'button' | 'input' | 'scroll';
  text?: string;
  placeholder?: string;
  interactive?: boolean;
  accessibilityLabel?: string;
  style?: Record<string, unknown>;
  children?: HermesSceneNode[];
}

export interface HermesScenePayload {
  runtime: 'openpeach-hermes-vm';
  zeroVm: true;
  appKey: string;
  viewport: { width: number; height: number };
  root: HermesSceneNode;
}

export interface FabricShadowNode {
  reactTag: number;
  viewName: string;
  rootTag: number;
  props: Record<string, unknown> | null;
  children: FabricShadowNode[];
}

export interface FabricCommittedTree {
  rootTag: number;
  viewport: { width: number; height: number; scale: number };
  committedRootCount: number;
  nodeCount: number;
  children: FabricShadowNode[];
}

export interface ApkManifestMetadata {
  bundleId?: string;
  appVersion?: string;
  buildNumber?: string;
  appName?: string;
  bugsnagApiKey?: string;
}

export interface HermesVmRunOptions {
  hbcPath: string;
  apkPath?: string;
  bundleId?: string;
  appName?: string;
  appVersion?: string;
  buildNumber?: string;
  deviceId?: string;
  locale?: string;
  timezone?: string;
  device?: DevicePresetId;
  viewport?: { width: number; height: number };
  scale?: number;
  physicalSize?: { width: number; height: number };
  safeArea?: { top: number; right: number; bottom: number; left: number };
  statusBarHeight?: number;
  fontScale?: number;
  colorScheme?: 'light' | 'dark';
  screenshotOutPath?: string;
  sceneOutPath?: string;
  treeOutPath?: string;
  interactScriptPath?: string;
  nextTreeOutPath?: string;
  systemBoundaryPath?: string;
  storageDir?: string;
  hermesBin?: string;
  useJsiHost?: boolean;
  jsiHostBin?: string;
  platform?: 'android' | 'ios';
  jsonReportOutPath?: string;
  maxTimerTicks?: number;
  timeoutMs?: number;
}

export interface HermesVmRunResult {
  success: boolean;
  zeroVm: true;
  hbcPath: string;
  hermesBin: string | null;
  runtimeHbcVersion: number | null;
  bundleHbcVersion: number | null;
  exitCode: number;
  durationMs: number;
  scene: HermesScenePayload | null;
  fabricTree?: FabricCommittedTree | null;
  nextFabricTree?: FabricCommittedTree | null;
  jsiReport?: HermesJsiHostReport | null;
  remoteImageFailures?: RemoteImageFailure[];
  nodeCount: number;
  interactiveCount: number;
  screenshotPath: string | null;
  screenshotBytes: number;
  stdout: string;
  stderr: string;
  error: string | null;
  compatibility: HbcCompatibilityReport;
}

function spawnSyncText(cmd: string[], timeoutMs = 15000): {
  exitCode: number;
  stdout: string;
  stderr: string;
} {
  try {
    const proc = Bun.spawnSync(cmd, {
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: timeoutMs,
    });
    return {
      exitCode: proc.exitCode ?? -1,
      stdout: proc.stdout ? new TextDecoder().decode(proc.stdout) : '',
      stderr: proc.stderr ? new TextDecoder().decode(proc.stderr) : '',
    };
  } catch (err) {
    return {
      exitCode: -1,
      stdout: '',
      stderr: err instanceof Error ? err.message : String(err),
    };
  }
}

async function spawnAsyncText(cmd: string[], timeoutMs = 30000): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
}> {
  try {
    const proc = Bun.spawn(cmd, {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill();
      } catch {
        // already exited
      }
    }, timeoutMs);
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    clearTimeout(timer);
    return {
      exitCode: timedOut ? -1 : exitCode,
      stdout,
      stderr: timedOut ? `${stderr}\nProcess timed out after ${timeoutMs}ms` : stderr,
    };
  } catch (err) {
    return {
      exitCode: -1,
      stdout: '',
      stderr: err instanceof Error ? err.message : String(err),
    };
  }
}

function probeJsiHostBinary(binPath: string): HermesJsiHostInfo | null {
  if (!binPath || !fs.existsSync(binPath)) return null;
  const res = spawnSyncText([binPath, '--version'], 5000);
  if (res.exitCode !== 0) return null;
  const combined = `${res.stdout}\n${res.stderr}`;
  if (!combined.includes('openpeach-hermes-jsi-host')) return null;
  const hbcMatch = combined.match(/HBC bytecode version:\s*(\d+)/);
  if (!hbcMatch) return null;
  return {
    binPath,
    hbcVersion: Number(hbcMatch[1]),
  };
}

/**
 * Discovers all built native OpenPeach Hermes JSI host binaries (`openpeach-hermes-jsi-host`).
 */
export function findAllHermesJsiHosts(customJsiHostBin?: string): HermesJsiHostInfo[] {
  const jsiHostExe = process.platform === 'win32' ? 'openpeach-hermes-jsi-host.exe' : 'openpeach-hermes-jsi-host';
  const candidates: string[] = [];
  if (customJsiHostBin) candidates.push(customJsiHostBin);
  if (process.env.OPENPEACH_HERMES_JSI_HOST_BIN) {
    candidates.push(process.env.OPENPEACH_HERMES_JSI_HOST_BIN);
  }
  const localBuild = path.resolve(
    import.meta.dir,
    '../../../.omo/work/jsi-host-build-local',
    jsiHostExe,
  );
  if (fs.existsSync(localBuild)) {
    candidates.push(localBuild);
  }

  const toolsRoot = path.join(os.homedir(), '.openpeach', 'tools', 'hermes');
  candidates.push(path.join(toolsRoot, 'bin', jsiHostExe));
  candidates.push(path.join(toolsRoot, jsiHostExe));
  if (fs.existsSync(toolsRoot)) {
    for (const entry of fs.readdirSync(toolsRoot)) {
      const sub = path.join(toolsRoot, entry, jsiHostExe);
      if (fs.existsSync(sub)) candidates.push(sub);
      const subBin = path.join(toolsRoot, entry, 'bin', jsiHostExe);
      if (fs.existsSync(subBin)) candidates.push(subBin);
    }
  }

  const seen = new Set<string>();
  const found: HermesJsiHostInfo[] = [];
  for (const cand of candidates) {
    const resolved = path.resolve(cand);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    const info = probeJsiHostBinary(resolved);
    if (info) found.push(info);
  }
  return found;
}

/**
 * Locates a verified OpenPeach Hermes JSI host binary, preferring one matching `targetHbcVersion`.
 */
export function findHermesJsiHost(
  targetHbcVersion?: number,
  customJsiHostBin?: string,
): HermesJsiHostInfo | null {
  const all = findAllHermesJsiHosts(customJsiHostBin);
  if (all.length === 0) return null;
  if (targetHbcVersion !== undefined) {
    return all.find((h) => h.hbcVersion === targetHbcVersion) ?? null;
  }
  return all[0]!;
}

function probeHermesBinary(
  binPath: string,
  jsiHosts: HermesJsiHostInfo[],
): HermesToolchainInfo | null {
  if (!binPath || !fs.existsSync(binPath)) return null;
  const res = spawnSyncText([binPath, '--version'], 5000);
  const combined = `${res.stdout}\n${res.stderr}`;
  // Reject non-Meta binaries (e.g. broken Python hermes-agent symlink)
  if (!combined.includes('Hermes') || !combined.includes('HBC bytecode version')) {
    return null;
  }

  const relMatch = combined.match(/Hermes release version:\s*([^\s\n]+)/);
  const hbcMatch = combined.match(/HBC bytecode version:\s*(\d+)/);
  const hbcVersion = hbcMatch ? Number(hbcMatch[1]) : null;
  const dir = path.dirname(binPath);
  const exeExt = process.platform === 'win32' ? '.exe' : '';
  const sibling = (name: string): string | null => {
    const withExt = path.join(dir, `${name}${exeExt}`);
    if (fs.existsSync(withExt)) return withExt;
    if (exeExt) {
      const bare = path.join(dir, name);
      if (fs.existsSync(bare)) return bare;
    }
    return null;
  };

  const siblingHost = sibling('openpeach-hermes-jsi-host');
  const matchedHost =
    siblingHost ??
    (hbcVersion !== null
      ? (jsiHosts.find((h) => h.hbcVersion === hbcVersion)?.binPath ?? null)
      : null);

  return {
    hermesBin: binPath,
    hermescBin: sibling('hermesc'),
    hvmBin: sibling('hvm'),
    hbcdumpBin: sibling('hbcdump'),
    jsiHostBin: matchedHost,
    releaseVersion: relMatch ? relMatch[1] : null,
    hbcVersion,
  };
}

/**
 * Discovers all installed Meta Hermes toolchains across versioned directories
 * (`~/.openpeach/tools/hermes/`, `~/.openpeach/tools/hermes/v<N>/`, `OPENPEACH_HERMES_BIN`, `PATH`).
 * Never mistakes unrelated binaries (such as Python `hermes-agent`) for Meta Hermes.
 */
export function findAllHermesToolchains(customHermesBin?: string): HermesToolchainInfo[] {
  const candidates: string[] = [];
  if (customHermesBin) candidates.push(customHermesBin);
  if (process.env.OPENPEACH_HERMES_BIN) candidates.push(process.env.OPENPEACH_HERMES_BIN);

  const hermesExe = process.platform === 'win32' ? 'hermes.exe' : 'hermes';
  const toolsRoot = path.join(os.homedir(), '.openpeach', 'tools', 'hermes');
  candidates.push(path.join(toolsRoot, 'bin', hermesExe));
  candidates.push(path.join(toolsRoot, hermesExe));
  if (fs.existsSync(toolsRoot)) {
    for (const entry of fs.readdirSync(toolsRoot)) {
      const sub = path.join(toolsRoot, entry, hermesExe);
      if (fs.existsSync(sub)) candidates.push(sub);
      const subBin = path.join(toolsRoot, entry, 'bin', hermesExe);
      if (fs.existsSync(subBin)) candidates.push(subBin);
    }
  }

  const whichHermes = typeof Bun !== 'undefined' ? Bun.which('hermes') : null;
  if (whichHermes) candidates.push(whichHermes);
  const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path');
  const rawPath = pathKey ? process.env[pathKey] : undefined;
  if (rawPath) {
    for (const dir of rawPath.split(path.delimiter)) {
      if (!dir) continue;
      const cand = path.join(dir, hermesExe);
      if (fs.existsSync(cand)) candidates.push(cand);
    }
  }

  const jsiHosts = findAllHermesJsiHosts();
  const seen = new Set<string>();
  const found: HermesToolchainInfo[] = [];
  for (const cand of candidates) {
    const resolved = path.resolve(cand);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    const info = probeHermesBinary(resolved, jsiHosts);
    if (info) found.push(info);
  }
  return found;
}

/**
 * Locates a verified Meta Hermes runtime, preferring one that matches `targetHbcVersion`
 * when multiple versions are installed.
 */
export function findHermesToolchain(
  customHermesBin?: string,
  targetHbcVersion?: number,
): HermesToolchainInfo | null {
  const all = findAllHermesToolchains(customHermesBin);
  if (all.length === 0) return null;
  if (targetHbcVersion !== undefined) {
    const exact = all.find((t) => t.hbcVersion === targetHbcVersion);
    if (exact) return exact;
  }
  return all[0]!;
}

/**
 * Runs Meta `hbcdump -show-section-ranges` on a compatible `.hbc` bundle to inspect
 * bytecode section layout without executing it.
 */
export function inspectHbcSections(hbcPath: string, hermesBin?: string): {
  ok: boolean;
  sectionsText: string;
  hbcdumpBin: string | null;
} {
  const header = readHbcHeader(hbcPath);
  const tc = findHermesToolchain(hermesBin, header.validMagic ? header.hbcVersion : undefined);
  if (!tc?.hbcdumpBin) {
    return { ok: false, sectionsText: '', hbcdumpBin: null };
  }
  const res = spawnSyncText([tc.hbcdumpBin, '-show-section-ranges', '-c', 'quit', hbcPath], 10000);
  return {
    ok: res.exitCode === 0,
    sectionsText: res.stdout.trim(),
    hbcdumpBin: tc.hbcdumpBin,
  };
}

/**
 * Parses the binary header of a Hermes `.hbc` file.
 */
export function readHbcHeader(hbcPath: string): HbcHeaderInfo {
  const buf = fs.readFileSync(hbcPath);
  if (buf.byteLength < 48) {
    return {
      validMagic: false,
      hbcVersion: 0,
      fileLength: 0,
      functionCount: 0,
      stringCount: 0,
      byteLength: buf.byteLength,
    };
  }
  const validMagic = buf.subarray(0, 8).equals(HBC_MAGIC_BYTES);
  const hbcVersion = buf.readUInt32LE(8);
  // Standard HBC header layout after 8-byte magic + 4-byte version + 20-byte SHA1:
  // offset 32: fileLength (uint32), offset 36: globalCodeIndex (uint32),
  // offset 40: functionCount (uint32), offset 44: stringKindCount (uint32) / stringCount
  const fileLength = buf.readUInt32LE(32);
  const functionCount = buf.readUInt32LE(40);
  const stringCount = buf.byteLength >= 56 ? buf.readUInt32LE(52) : 0;

  return {
    validMagic,
    hbcVersion,
    fileLength,
    functionCount,
    stringCount,
    byteLength: buf.byteLength,
  };
}

/**
 * Inspects an `.hbc` file and honestly checks whether its HBC bytecode version
 * matches the installed Meta Hermes runtime.
 */
export async function inspectHbcCompatibility(
  hbcPath: string,
  hermesBin?: string,
): Promise<HbcCompatibilityReport> {
  const absPath = path.resolve(hbcPath);
  if (!fs.existsSync(absPath)) {
    return {
      hbcPath: absPath,
      validHbc: false,
      bundleHbcVersion: null,
      runtimeHbcVersion: null,
      runtimeReleaseVersion: null,
      functionCount: 0,
      stringCount: 0,
      compatible: false,
      reason: `HBC file not found: ${absPath}`,
    };
  }

  const header = readHbcHeader(absPath);
  const toolchain = findHermesToolchain(hermesBin, header.validMagic ? header.hbcVersion : undefined);

  if (!header.validMagic) {
    return {
      hbcPath: absPath,
      validHbc: false,
      bundleHbcVersion: null,
      runtimeHbcVersion: toolchain?.hbcVersion ?? null,
      runtimeReleaseVersion: toolchain?.releaseVersion ?? null,
      functionCount: 0,
      stringCount: 0,
      compatible: false,
      reason: 'File does not start with valid Hermes bytecode magic (0x1f1903c103bc1fc6).',
    };
  }

  if (!toolchain) {
    return {
      hbcPath: absPath,
      validHbc: true,
      bundleHbcVersion: header.hbcVersion,
      runtimeHbcVersion: null,
      runtimeReleaseVersion: null,
      functionCount: header.functionCount,
      stringCount: header.stringCount,
      compatible: false,
      reason: `Valid HBC v${header.hbcVersion} bytecode, but no Meta Hermes runtime binary is installed in ~/.openpeach/tools/hermes/.`,
    };
  }

  const compatible = toolchain.hbcVersion === header.hbcVersion;
  const reason = compatible
    ? `HBC v${header.hbcVersion} matches installed Meta Hermes runtime (${toolchain.releaseVersion ?? 'unknown'}, HBC v${toolchain.hbcVersion}).`
    : `HBC version mismatch: bundle is HBC v${header.hbcVersion}, but installed Meta Hermes runtime supports HBC v${toolchain.hbcVersion}.`;

  return {
    hbcPath: absPath,
    validHbc: true,
    bundleHbcVersion: header.hbcVersion,
    runtimeHbcVersion: toolchain.hbcVersion,
    runtimeReleaseVersion: toolchain.releaseVersion,
    functionCount: header.functionCount,
    stringCount: header.stringCount,
    compatible,
    reason,
  };
}

/**
 * Minimal ES5-compatible OpenPeach React / React Native bridge preamble compiled
 * alongside JS bundles for Zero-VM Hermes execution.
 */
export function buildOpenPeachHermesBridgePreamble(viewport = { width: 393, height: 852 }): string {
  return `
(function(g) {
  if (g.__OPENPEACH_HERMES_BRIDGE__) return;
  g.__OPENPEACH_HERMES_BRIDGE__ = true;
  if (typeof g.console === 'undefined') {
    g.console = {
      log: function() {},
      warn: function() {},
      error: function() {},
      info: function() {},
    };
  }
  var registeredApps = {};
  var nodeSeq = 0;

  function flattenChildren(list, out) {
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (item === null || item === undefined || item === false || item === true) continue;
      if (Array.isArray(item)) {
        flattenChildren(item, out);
      } else {
        out.push(item);
      }
    }
    return out;
  }

  var ReactShim = {
    createElement: function(type, props) {
      var rawChildren = [];
      for (var i = 2; i < arguments.length; i++) rawChildren.push(arguments[i]);
      var children = flattenChildren(rawChildren, []);
      var p = props ? Object.assign({}, props) : {};
      p.children = children;
      return { $$typeof: 'openpeach.element', type: type, props: p };
    },
    Fragment: function(props) { return props.children; },
  };

  function flattenStyle(style) {
    if (!style) return {};
    if (Array.isArray(style)) {
      var merged = {};
      for (var i = 0; i < style.length; i++) {
        if (style[i]) Object.assign(merged, flattenStyle(style[i]));
      }
      return merged;
    }
    return Object.assign({}, style);
  }

  function toSceneNode(el) {
    if (el === null || el === undefined || typeof el === 'boolean') return null;
    if (typeof el === 'string' || typeof el === 'number') {
      return {
        id: 'hbc_' + (nodeSeq++),
        type: 'text',
        text: String(el),
        style: { color: '#000000', fontSize: 16 },
        children: [],
      };
    }
    if (typeof el.type === 'function') {
      var rendered = el.type(el.props || {});
      return toSceneNode(rendered);
    }
    var tag = String(el.type || 'View');
    var props = el.props || {};
    var style = flattenStyle(props.style);
    var kids = [];
    var rawKids = Array.isArray(props.children) ? props.children : (props.children !== undefined ? [props.children] : []);
    for (var i = 0; i < rawKids.length; i++) {
      var childNode = toSceneNode(rawKids[i]);
      if (childNode) kids.push(childNode);
    }

    if (tag === 'Text') {
      var textParts = [];
      for (var j = 0; j < rawKids.length; j++) {
        if (typeof rawKids[j] === 'string' || typeof rawKids[j] === 'number') {
          textParts.push(String(rawKids[j]));
        }
      }
      return {
        id: props.testID || ('hbc_' + (nodeSeq++)),
        type: 'text',
        text: textParts.join(''),
        accessibilityLabel: props.accessibilityLabel || textParts.join(''),
        style: style,
        children: [],
      };
    }

    if (tag === 'TouchableOpacity' || tag === 'Pressable' || tag === 'Button') {
      return {
        id: props.testID || ('hbc_' + (nodeSeq++)),
        type: 'button',
        text: props.title || undefined,
        interactive: true,
        accessibilityLabel: props.accessibilityLabel || props.title || 'Button',
        style: style,
        children: kids,
      };
    }

    if (tag === 'TextInput') {
      return {
        id: props.testID || ('hbc_' + (nodeSeq++)),
        type: 'input',
        text: props.value || props.defaultValue || '',
        placeholder: props.placeholder || '',
        interactive: true,
        accessibilityLabel: props.accessibilityLabel || props.placeholder || 'TextInput',
        style: style,
        children: [],
      };
    }

    return {
      id: props.testID || ('hbc_' + (nodeSeq++)),
      type: tag === 'ScrollView' ? 'scroll' : 'box',
      accessibilityLabel: props.accessibilityLabel,
      style: style,
      children: kids,
    };
  }

  var AppRegistry = {
    registerComponent: function(appKey, componentProvider) {
      registeredApps[appKey] = componentProvider;
    },
    getAppKeys: function() {
      return Object.keys(registeredApps);
    },
    runApplication: function(appKey) {
      var provider = registeredApps[appKey];
      if (!provider) throw new Error('AppRegistry: unknown appKey ' + appKey);
      var RootComp = provider();
      var tree = toSceneNode(ReactShim.createElement(RootComp, {}));
      var payload = {
        runtime: 'openpeach-hermes-vm',
        zeroVm: true,
        appKey: appKey,
        viewport: { width: ${viewport.width}, height: ${viewport.height} },
        root: tree || { id: 'hbc_root', type: 'box', style: {}, children: [] },
      };
      print('__OPENPEACH_SCENE_JSON__:' + JSON.stringify(payload));
      return payload;
    },
  };

  g.React = ReactShim;
  g.ReactNative = {
    View: 'View',
    SafeAreaView: 'View',
    ScrollView: 'ScrollView',
    Text: 'Text',
    TouchableOpacity: 'TouchableOpacity',
    Pressable: 'Pressable',
    Button: 'Button',
    TextInput: 'TextInput',
    StyleSheet: { create: function(s) { return s; } },
    AppRegistry: AppRegistry,
  };
  g.AppRegistry = AppRegistry;
  g.__openpeachEmitRegisteredApps = function() {
    var keys = AppRegistry.getAppKeys();
    if (keys.length > 0) {
      AppRegistry.runApplication(keys[0]);
    }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
`;
}

/**
 * Compiles JavaScript source into genuine Meta Hermes `.hbc` bytecode using `hermesc`.
 */
export async function compileJsToHbc(
  jsSource: string,
  outHbcPath: string,
  options?: {
    withOpenPeachBridge?: boolean;
    viewport?: { width: number; height: number };
    hermesBin?: string;
  },
): Promise<{ hbcPath: string; hbcVersion: number; byteLength: number }> {
  const toolchain = findHermesToolchain(options?.hermesBin);
  const compiler = toolchain?.hermescBin || toolchain?.hermesBin;
  if (!compiler) {
    throw new Error('Meta Hermes compiler (hermesc/hermes) not found in ~/.openpeach/tools/hermes/.');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-hbc-compile-'));
  const srcPath = path.join(tmpDir, 'bundle.js');
  const absOut = path.resolve(outHbcPath);
  fs.mkdirSync(path.dirname(absOut), { recursive: true });

  const finalSource = options?.withOpenPeachBridge
    ? `${buildOpenPeachHermesBridgePreamble(options.viewport)}\n${jsSource}\n;if (typeof globalThis.__openpeachEmitRegisteredApps === 'function') { globalThis.__openpeachEmitRegisteredApps(); }\n`
    : jsSource;

  fs.writeFileSync(srcPath, finalSource, 'utf-8');
  try {
    const res = spawnSyncText([compiler, '-emit-binary', '-out', absOut, srcPath], 30000);
    if (res.exitCode !== 0) {
      throw new Error(`hermesc compilation failed: ${res.stderr || res.stdout}`);
    }
    const header = readHbcHeader(absOut);
    if (!header.validMagic) {
      throw new Error('hermesc output does not have a valid HBC magic header.');
    }
    return {
      hbcPath: absOut,
      hbcVersion: header.hbcVersion,
      byteLength: header.byteLength,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function convertHermesNodeToSceneInput(node: HermesSceneNode): SceneNodeInput {
  const style = { ...(node.style ?? {}) };
  if (node.type === 'text') {
    return {
      id: node.id,
      type: 'text',
      text: node.text ?? '',
      accessibilityLabel: node.accessibilityLabel ?? node.text,
      style: {
        color: '#000000',
        fontSize: 16,
        ...style,
      },
      children: [],
    };
  }

  if (node.type === 'button') {
    const children = (node.children ?? []).map(convertHermesNodeToSceneInput);
    if (children.length === 0 && node.text) {
      children.push({
        id: `${node.id}_label`,
        type: 'text',
        text: node.text,
        style: { color: '#FFFFFF', fontSize: 16, fontWeight: '600' },
        children: [],
      });
    }
    return {
      id: node.id,
      type: 'box',
      accessibilityRole: 'button',
      accessibilityLabel: node.accessibilityLabel ?? node.text ?? 'Button',
      style: {
        backgroundColor: '#007AFF',
        borderRadius: 10,
        paddingVertical: 12,
        paddingHorizontal: 16,
        alignItems: 'center',
        justifyContent: 'center',
        ...style,
      },
      children,
    };
  }

  if (node.type === 'input') {
    return {
      id: node.id,
      type: 'box',
      accessibilityRole: 'textfield',
      accessibilityLabel: node.accessibilityLabel ?? node.placeholder ?? 'TextInput',
      style: {
        backgroundColor: '#F2F2F7',
        borderRadius: 8,
        borderWidth: 1,
        borderColor: '#C7C7CC',
        paddingVertical: 10,
        paddingHorizontal: 12,
        ...style,
      },
      children: [
        {
          id: `${node.id}_val`,
          type: 'text',
          text: node.text || node.placeholder || '',
          style: { color: node.text ? '#000000' : '#8E8E93', fontSize: 15 },
          children: [],
        },
      ],
    };
  }

  return {
    id: node.id,
    type: 'box',
    accessibilityLabel: node.accessibilityLabel,
    style,
    children: (node.children ?? []).map(convertHermesNodeToSceneInput),
  };
}

function countSceneNodes(node: HermesSceneNode): { total: number; interactive: number } {
  let total = 1;
  let interactive = node.interactive ? 1 : 0;
  for (const child of node.children ?? []) {
    const sub = countSceneNodes(child);
    total += sub.total;
    interactive += sub.interactive;
  }
  return { total, interactive };
}

function parseJsiHostReport(stdout: string): HermesJsiHostReport | null {
  const begin = '__OPENPEACH_JSI_REPORT_BEGIN__';
  const end = '__OPENPEACH_JSI_REPORT_END__';
  const startIdx = stdout.indexOf(begin);
  const endIdx = stdout.indexOf(end);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) return null;
  const raw = stdout.slice(startIdx + begin.length, endIdx).trim();
  try {
    return JSON.parse(raw) as HermesJsiHostReport;
  } catch {
    return null;
  }
}

/**
 * Converts a React Native Fabric color value (CSS string or signed 32-bit Android ARGB integer)
 * into a CSS hex/rgba string understood by OpenPeach's Skia renderer.
 */
export function normalizeFabricColor(val: unknown): string | undefined {
  if (typeof val === 'string') return val;
  if (typeof val !== 'number' || !Number.isFinite(val)) return undefined;
  const u32 = val >>> 0;
  const a = (u32 >>> 24) & 0xff;
  const r = (u32 >>> 16) & 0xff;
  const g = (u32 >>> 8) & 0xff;
  const b = u32 & 0xff;
  if (a === 0) return 'transparent';
  if (a === 255) {
    return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
  }
  const alpha = Math.round((a / 255) * 1000) / 1000;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function inferFontWeightFromFamily(family: string): string | undefined {
  const lower = family.toLowerCase();
  if (lower.includes('extrabold') || lower.includes('ultrabold')) return '800';
  if (lower.includes('semibold') || lower.includes('demibold')) return '600';
  if (lower.includes('bold')) return '700';
  if (lower.includes('black') || lower.includes('heavy')) return '900';
  if (lower.includes('medium')) return '500';
  if (lower.includes('light')) return '300';
  if (lower.includes('thin') || lower.includes('hairline')) return '200';
  return undefined;
}

function numOrUndefined(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function extractFabricStyle(
  props: Record<string, unknown>,
  ctx?: { platform?: 'android' | 'ios'; scale?: number },
): NodeStyle {
  const style: NodeStyle = {};
  const setNum = (key: keyof NodeStyle & string, raw: unknown) => {
    const n = numOrUndefined(raw);
    if (n !== undefined) {
      (style as Record<string, unknown>)[key] = n;
    }
  };

  if (props.position === 'relative' || props.position === 'absolute') {
    style.position = props.position;
  }
  setNum('top', props.top);
  setNum('left', props.left ?? props.start);
  setNum('right', props.right ?? props.end);
  setNum('bottom', props.bottom);

  setNum('flex', props.flex);
  setNum('flexGrow', props.flexGrow);
  if (
    style.flex === undefined &&
    typeof props.flexGrow === 'number' &&
    props.flexGrow > 0 &&
    (props.flexBasis === 0 || props.flexShrink === 1)
  ) {
    style.flex = props.flexGrow;
  }

  if (props.flexDirection === 'row' || props.flexDirection === 'column') {
    style.flexDirection = props.flexDirection;
  }
  if (
    props.flexWrap === 'nowrap' ||
    props.flexWrap === 'wrap' ||
    props.flexWrap === 'wrap-reverse'
  ) {
    style.flexWrap = props.flexWrap;
  }
  if (
    props.alignItems === 'flex-start' ||
    props.alignItems === 'center' ||
    props.alignItems === 'flex-end' ||
    props.alignItems === 'stretch'
  ) {
    style.alignItems = props.alignItems;
  }
  if (
    props.alignSelf === 'auto' ||
    props.alignSelf === 'flex-start' ||
    props.alignSelf === 'center' ||
    props.alignSelf === 'flex-end' ||
    props.alignSelf === 'stretch'
  ) {
    style.alignSelf = props.alignSelf;
  }
  if (
    props.justifyContent === 'flex-start' ||
    props.justifyContent === 'center' ||
    props.justifyContent === 'flex-end' ||
    props.justifyContent === 'space-between' ||
    props.justifyContent === 'space-around' ||
    props.justifyContent === 'space-evenly'
  ) {
    style.justifyContent = props.justifyContent;
  }

  const gapVal = numOrUndefined(props.gap) ?? numOrUndefined(props.rowGap) ?? numOrUndefined(props.columnGap);
  if (gapVal !== undefined) style.gap = gapVal;

  // Dimensions (number or percentage string)
  if (typeof props.width === 'number' || typeof props.width === 'string') {
    style.width = props.width;
  }
  if (typeof props.height === 'number' || typeof props.height === 'string') {
    style.height = props.height;
  }
  setNum('minWidth', props.minWidth);
  setNum('maxWidth', props.maxWidth);
  setNum('minHeight', props.minHeight);
  setNum('maxHeight', props.maxHeight);

  // Margins (expand shorthands to explicit edges for computeLayout)
  const margin = numOrUndefined(props.margin);
  const marginV = numOrUndefined(props.marginVertical) ?? margin;
  const marginH = numOrUndefined(props.marginHorizontal) ?? margin;
  const marginTop = numOrUndefined(props.marginTop) ?? marginV;
  const marginBottom = numOrUndefined(props.marginBottom) ?? marginV;
  const marginLeft = numOrUndefined(props.marginLeft) ?? numOrUndefined(props.marginStart) ?? marginH;
  const marginRight = numOrUndefined(props.marginRight) ?? numOrUndefined(props.marginEnd) ?? marginH;
  if (marginTop !== undefined) style.marginTop = marginTop;
  if (marginBottom !== undefined) style.marginBottom = marginBottom;
  if (marginLeft !== undefined) style.marginLeft = marginLeft;
  if (marginRight !== undefined) style.marginRight = marginRight;

  // Paddings (expand shorthands to explicit edges for computeLayout)
  const padding = numOrUndefined(props.padding);
  const paddingV = numOrUndefined(props.paddingVertical) ?? padding;
  const paddingH = numOrUndefined(props.paddingHorizontal) ?? padding;
  const paddingTop = numOrUndefined(props.paddingTop) ?? paddingV;
  const paddingBottom = numOrUndefined(props.paddingBottom) ?? paddingV;
  const paddingLeft = numOrUndefined(props.paddingLeft) ?? numOrUndefined(props.paddingStart) ?? paddingH;
  const paddingRight = numOrUndefined(props.paddingRight) ?? numOrUndefined(props.paddingEnd) ?? paddingH;
  if (paddingTop !== undefined) style.paddingTop = paddingTop;
  if (paddingBottom !== undefined) style.paddingBottom = paddingBottom;
  if (paddingLeft !== undefined) style.paddingLeft = paddingLeft;
  if (paddingRight !== undefined) style.paddingRight = paddingRight;

  // Colors & borders (preserve per-side borderWidth/borderColor so Skia draws only specified edges)
  const bg = normalizeFabricColor(props.backgroundColor);
  if (bg !== undefined) style.backgroundColor = bg;
  const color = normalizeFabricColor(props.color);
  if (color !== undefined) style.color = color;
  const borderColor = normalizeFabricColor(props.borderColor);
  if (borderColor !== undefined) style.borderColor = borderColor;
  const borderTopColor = normalizeFabricColor(props.borderTopColor);
  if (borderTopColor !== undefined) style.borderTopColor = borderTopColor;
  const borderRightColor = normalizeFabricColor(props.borderRightColor ?? props.borderEndColor);
  if (borderRightColor !== undefined) style.borderRightColor = borderRightColor;
  const borderBottomColor = normalizeFabricColor(props.borderBottomColor);
  if (borderBottomColor !== undefined) style.borderBottomColor = borderBottomColor;
  const borderLeftColor = normalizeFabricColor(props.borderLeftColor ?? props.borderStartColor);
  if (borderLeftColor !== undefined) style.borderLeftColor = borderLeftColor;
  setNum('borderRadius', props.borderRadius);
  setNum('borderWidth', props.borderWidth);
  setNum('borderTopWidth', props.borderTopWidth);
  setNum('borderRightWidth', props.borderRightWidth ?? props.borderEndWidth);
  setNum('borderBottomWidth', props.borderBottomWidth);
  setNum('borderLeftWidth', props.borderLeftWidth ?? props.borderStartWidth);

  // Typography
  if (typeof props.fontFamily === 'string' && props.fontFamily.length > 0) {
    style.fontFamily = props.fontFamily;
  }
  setNum('fontSize', props.fontSize);
  // React Native Android TextAttributes.getEffectiveFontSize() rounds fontSize up to
  // integer physical pixels: `(int) Math.ceil(PixelUtil.toPixelFromSP(fontSize))`.
  if (
    ctx?.platform === 'android' &&
    typeof style.fontSize === 'number' &&
    typeof ctx.scale === 'number' &&
    Number.isFinite(ctx.scale) &&
    ctx.scale > 0
  ) {
    style.fontSize = Math.ceil(style.fontSize * ctx.scale) / ctx.scale;
  }
  if (typeof props.fontWeight === 'string' || typeof props.fontWeight === 'number') {
    style.fontWeight = props.fontWeight;
  } else if (typeof props.fontFamily === 'string') {
    const inferred = inferFontWeightFromFamily(props.fontFamily);
    if (inferred) style.fontWeight = inferred;
  }
  setNum('lineHeight', props.lineHeight);
  setNum('letterSpacing', props.letterSpacing);
  if (Array.isArray(props.fontVariant) && props.fontVariant.includes('tabular-nums')) {
    style.fontTraits = (style.fontTraits ?? 0) | 2;
  }
  if (
    props.textAlign === 'left' ||
    props.textAlign === 'center' ||
    props.textAlign === 'right' ||
    props.textAlign === 'justify' ||
    props.textAlign === 'start' ||
    props.textAlign === 'end'
  ) {
    style.textAlign = props.textAlign;
  } else if (props.textAlign === 'auto') {
    style.textAlign = 'left';
  }

  if (props.overflow === 'visible' || props.overflow === 'hidden' || props.overflow === 'scroll') {
    style.overflow = props.overflow;
  }
  setNum('opacity', props.opacity);
  setNum('zIndex', props.zIndex);

  // Transform array: [{ translateX }, { translateY }, { scale }, { scaleX }, { scaleY }]
  if (Array.isArray(props.transform)) {
    for (const item of props.transform) {
      if (!item || typeof item !== 'object') continue;
      const t = item as Record<string, unknown>;
      setNum('translateX', t.translateX);
      setNum('translateY', t.translateY);
      setNum('scale', t.scale);
      setNum('scaleX', t.scaleX);
      setNum('scaleY', t.scaleY);
    }
  }

  return style;
}

function collectFabricTextRuns(
  node: FabricShadowNode,
  inherited: {
    fontFamily?: string;
    fontSize?: number;
    fontWeight?: string | number;
    color?: string;
    letterSpacing?: number;
    fontTraits?: number;
  },
  outRuns: FabricTextRun[],
  ctx?: { platform?: 'android' | 'ios'; scale?: number },
): void {
  const props = node.props ?? {};
  if (node.viewName === 'RCTRawText' || node.viewName === 'RawText') {
    const txt = typeof props.text === 'string' ? props.text : '';
    if (txt.length > 0) {
      outRuns.push({
        text: txt,
        fontFamily: inherited.fontFamily,
        fontSize: inherited.fontSize,
        fontWeight: inherited.fontWeight,
        color: inherited.color,
        letterSpacing: inherited.letterSpacing,
        fontTraits: inherited.fontTraits,
      });
    }
    return;
  }

  const ownStyle = extractFabricStyle(props, ctx);
  const nextInherited = {
    fontFamily: ownStyle.fontFamily ?? inherited.fontFamily,
    fontSize: ownStyle.fontSize ?? inherited.fontSize,
    fontWeight: ownStyle.fontWeight ?? inherited.fontWeight,
    color: ownStyle.color ?? inherited.color,
    letterSpacing: ownStyle.letterSpacing ?? inherited.letterSpacing,
    fontTraits: ownStyle.fontTraits ?? inherited.fontTraits,
  };
  for (const child of node.children ?? []) {
    collectFabricTextRuns(child, nextInherited, outRuns, ctx);
  }
}

interface CachedApkZipIndex {
  absApk: string;
  entries: ZipEntryMeta[];
  byName: Map<string, ZipEntryMeta>;
}

const MAX_CACHED_APK_INDICES = 8;
const apkZipCache = new Map<string, CachedApkZipIndex>();

function getCachedApkZip(apkPath: string): CachedApkZipIndex | null {
  const absApk = path.resolve(apkPath);
  if (!fs.existsSync(absApk)) return null;
  const stat = fs.statSync(absApk);
  const key = `${absApk}:${stat.size}:${stat.mtimeMs}`;
  const cached = apkZipCache.get(key);
  if (cached) {
    apkZipCache.delete(key);
    apkZipCache.set(key, cached);
    return cached;
  }
  try {
    const buf = fs.readFileSync(absApk);
    const entries = listZipEntries(buf, 200_000);
    const byName = new Map<string, ZipEntryMeta>();
    for (const entry of entries) {
      byName.set(entry.name, entry);
    }
    const record: CachedApkZipIndex = { absApk, entries, byName };
    if (apkZipCache.size >= MAX_CACHED_APK_INDICES) {
      const oldestKey = apkZipCache.keys().next().value;
      if (oldestKey !== undefined) apkZipCache.delete(oldestKey);
    }
    apkZipCache.set(key, record);
    return record;
  } catch {
    return null;
  }
}

function listApkEntries(apkPath: string): string[] {
  const zip = getCachedApkZip(apkPath);
  if (!zip) return [];
  return zip.entries.map((e) => e.name);
}

function readApkEntryBytes(apkPath: string, entryPath: string): Uint8Array | null {
  const zip = getCachedApkZip(apkPath);
  if (!zip) return null;
  const entry = zip.byName.get(entryPath);
  if (!entry) return null;
  try {
    const data = readZipEntryDataFromFile(
      zip.absApk,
      entry,
      Math.max(entry.uncompressedSize + 1024, 64 * 1024 * 1024),
    );
    if (data.byteLength === 0) return null;
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  } catch {
    return null;
  }
}

function findAapt2Binary(): string | null {
  const fromPath = typeof Bun !== 'undefined' ? Bun.which('aapt2') : null;
  if (fromPath) {
    return fromPath;
  }
  const aapt2Exe = process.platform === 'win32' ? 'aapt2.exe' : 'aapt2';
  const localAppData = process.env.LOCALAPPDATA?.trim();
  const sdkRoots = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    path.join(os.homedir(), 'Library', 'Android', 'sdk'),
    path.join(os.homedir(), 'Android', 'Sdk'),
    ...(localAppData ? [path.join(localAppData, 'Android', 'Sdk')] : []),
  ].filter((p): p is string => Boolean(p && fs.existsSync(p)));

  for (const sdkRoot of sdkRoots) {
    const btDir = path.join(sdkRoot, 'build-tools');
    if (!fs.existsSync(btDir)) continue;
    const versions = fs.readdirSync(btDir).sort().reverse();
    for (const ver of versions) {
      const candidate = path.join(btDir, ver, aapt2Exe);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Reads package/bundleId, versionName, versionCode, and application label
 * directly from an Android APK manifest via `aapt2 dump badging`.
 */
export function readApkManifestMetadata(apkPath: string): ApkManifestMetadata | null {
  const absApk = path.resolve(apkPath);
  if (!fs.existsSync(absApk)) return null;
  const aapt2 = findAapt2Binary();
  if (!aapt2) return null;
  const res = spawnSyncText([aapt2, 'dump', 'badging', absApk], 15000);
  if (res.exitCode !== 0 || !res.stdout) return null;

  const meta: ApkManifestMetadata = {};
  const pkgLine = res.stdout.split(/\r?\n/).find((l) => l.startsWith('package:'));
  if (pkgLine) {
    const nameMatch = pkgLine.match(/name='([^']+)'/);
    const codeMatch = pkgLine.match(/versionCode='([^']+)'/);
    const verMatch = pkgLine.match(/versionName='([^']+)'/);
    if (nameMatch?.[1]) meta.bundleId = nameMatch[1];
    if (codeMatch?.[1]) meta.buildNumber = codeMatch[1];
    if (verMatch?.[1]) meta.appVersion = verMatch[1];
  }
  const labelMatch = res.stdout.match(/^application-label:'([^']+)'/m);
  if (labelMatch?.[1]) meta.appName = labelMatch[1];

  const xmlRes = spawnSyncText(
    [aapt2, 'dump', 'xmltree', absApk, '--file', 'AndroidManifest.xml'],
    15000,
  );
  if (xmlRes.exitCode === 0 && xmlRes.stdout) {
    const bugsnagMatch = xmlRes.stdout.match(
      /com\.bugsnag\.android\.API_KEY[\s\S]{0,200}?android:value\([^)]*\)=\"([^\"]+)\"/,
    );
    if (bugsnagMatch?.[1]) {
      meta.bugsnagApiKey = bugsnagMatch[1];
    }
  }

  return meta.bundleId || meta.appVersion || meta.buildNumber || meta.appName ? meta : null;
}

const DENSITY_RANK: Record<string, number> = {
  xxxhdpi: 6,
  xxhdpi: 5,
  xhdpi: 4,
  hdpi: 3,
  mdpi: 2,
  ldpi: 1,
  nodpi: 2,
  anydpi: 2,
};

/**
 * General Android drawable lookup against an APK archive (handling AAPT2 `-v4` density qualifiers
 * such as `res/drawable-mdpi-v4/<name>.png`). Extracts the matched raster resource to a cache
 * directory and returns its filesystem path.
 */
export function resolveAndroidDrawableFromApk(
  apkPath: string,
  resourceName: string,
  preferredDensity?: string,
  extractDir?: string,
): string | undefined {
  const cleanName = resourceName.replace(/\.(png|webp|jpe?g)$/i, '');
  if (!cleanName) return undefined;
  const entries = listApkEntries(apkPath);
  if (entries.length === 0) return undefined;

  const escaped = cleanName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matcher = new RegExp(`^res/drawable(?:-([^/]+))?/${escaped}\\.(png|webp|jpe?g)$`, 'i');
  const candidates: Array<{ entry: string; score: number }> = [];

  for (const entry of entries) {
    const m = entry.match(matcher);
    if (!m) continue;
    const qualifier = (m[1] ?? '').toLowerCase();
    const parts = qualifier ? qualifier.split('-') : [];
    const density = parts.find((p) => p in DENSITY_RANK);
    let score = density ? (DENSITY_RANK[density] ?? 0) : 0;
    if (preferredDensity && density === preferredDensity.toLowerCase()) {
      score += 100;
    }
    candidates.push({ entry, score });
  }

  if (candidates.length === 0) return undefined;
  candidates.sort((a, b) => b.score - a.score);
  const chosen = candidates[0]!.entry;

  const absApk = path.resolve(apkPath);
  const apkHash = crypto.createHash('sha1').update(absApk).digest('hex').slice(0, 12);
  const cacheRoot = extractDir
    ? path.resolve(extractDir)
    : path.join(os.tmpdir(), `openpeach-apk-res-${apkHash}`);
  const outPath = path.join(cacheRoot, chosen);
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
    return outPath;
  }
  const bytes = readApkEntryBytes(absApk, chosen);
  if (!bytes) return undefined;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, bytes);
  return outPath;
}

/**
 * Extracts and registers all `.ttf`/`.otf` fonts shipped inside an Android APK
 * (`assets/fonts/` and `res/font/`) with OpenPeach's Skia font registry.
 */
export function loadApkFonts(apkPath: string): string[] {
  const absApk = path.resolve(apkPath);
  const entries = listApkEntries(absApk);
  const registered: string[] = [];
  for (const entry of entries) {
    if (!/^(assets\/fonts|res\/font)\/.+\.(ttf|otf)$/i.test(entry)) continue;
    const bytes = readApkEntryBytes(absApk, entry);
    if (!bytes || bytes.byteLength === 0) continue;
    const family = path.basename(entry, path.extname(entry));
    if (registerSkiaFont(family, bytes)) {
      registered.push(family);
    }
  }
  return registered;
}

const FABRIC_IMAGE_VIEW_NAMES = new Set([
  'RCTImageView',
  'ViewManagerAdapter_ExpoImage',
  'ExpoImage',
  'FastImageView',
]);

function extractFabricImageSource(props: Record<string, unknown>): {
  uri?: string;
  headers?: Record<string, string>;
} {
  const src = props.source ?? props.src;
  const extractObj = (obj: Record<string, unknown>) => {
    const uri = typeof obj.uri === 'string' ? obj.uri : undefined;
    let headers: Record<string, string> | undefined;
    if (obj.headers && typeof obj.headers === 'object' && !Array.isArray(obj.headers)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(obj.headers as Record<string, unknown>)) {
        if (typeof v === 'string') out[k] = v;
      }
      if (Object.keys(out).length > 0) headers = out;
    }
    return { uri, headers };
  };
  if (typeof src === 'string') return { uri: src };
  if (Array.isArray(src) && src.length > 0 && src[0] && typeof src[0] === 'object') {
    return extractObj(src[0] as Record<string, unknown>);
  }
  if (src && typeof src === 'object') {
    return extractObj(src as Record<string, unknown>);
  }
  return {};
}

function sniffImageExtension(bytes: Uint8Array, contentType: string | null): string | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return '.png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return '.jpg';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return '.webp';
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return '.gif';
  }
  const ct = (contentType ?? '').toLowerCase();
  if (ct.includes('image/png')) return '.png';
  if (ct.includes('image/jpeg') || ct.includes('image/jpg')) return '.jpg';
  if (ct.includes('image/webp')) return '.webp';
  if (ct.includes('image/gif')) return '.gif';
  return null;
}

function sanitizeRemoteImageUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return rawUrl.split(/[?#]/, 1)[0] ?? rawUrl;
  }
}

function hasRequestHeaders(headers?: Record<string, string>): boolean {
  return Boolean(headers && Object.keys(headers).length > 0);
}

/**
 * Prefetches any remote `http://` / `https://` images referenced by image nodes in a
 * committed Fabric shadow tree to a local disk cache so Skia can decode and draw them.
 * Failures are never cached and are returned with sanitized URLs (no query strings, headers, or tokens).
 */
export async function prefetchRemoteFabricImages(
  tree: FabricCommittedTree,
  cacheDir?: string,
  timeoutMs = 10000,
): Promise<RemoteImagePrefetchResult> {
  const toFetch = new Map<string, Record<string, string> | undefined>();
  const walk = (node: FabricShadowNode) => {
    if (FABRIC_IMAGE_VIEW_NAMES.has(node.viewName)) {
      const { uri, headers } = extractFabricImageSource(node.props ?? {});
      if (uri && (uri.startsWith('http://') || uri.startsWith('https://')) && !toFetch.has(uri)) {
        toFetch.set(uri, headers);
      }
    }
    for (const child of node.children ?? []) {
      walk(child);
    }
  };
  for (const child of tree.children ?? []) {
    walk(child);
  }

  const resolved = new Map<string, string>();
  const failures: RemoteImageFailure[] = [];
  if (toFetch.size === 0) return { resolved, failures };

  const rootDir = cacheDir
    ? path.resolve(cacheDir)
    : path.join(os.tmpdir(), 'openpeach-remote-images');
  fs.mkdirSync(rootDir, { recursive: true });

  await Promise.all(
    Array.from(toFetch.entries()).map(async ([uri, headers]) => {
      const safeUrl = sanitizeRemoteImageUrl(uri);
      const carriesHeaders = hasRequestHeaders(headers);
      const hash = crypto.createHash('sha256').update(uri).digest('hex').slice(0, 24);
      // Do not reuse a cached file for requests that carry headers.
      if (!carriesHeaders) {
        for (const ext of ['.png', '.jpg', '.webp', '.gif']) {
          const existing = path.join(rootDir, `${hash}${ext}`);
          if (fs.existsSync(existing) && fs.statSync(existing).size > 0) {
            resolved.set(uri, existing);
            return;
          }
        }
      }
      try {
        const resp = await fetch(uri, {
          redirect: 'follow',
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!resp.ok) {
          const statusDetail = resp.statusText ? `${resp.status} ${resp.statusText}` : String(resp.status);
          failures.push({ url: safeUrl, reason: `HTTP ${statusDetail}` });
          return;
        }
        const bytes = new Uint8Array(await resp.arrayBuffer());
        if (bytes.byteLength === 0) {
          failures.push({ url: safeUrl, reason: 'empty body (0 bytes)' });
          return;
        }
        const contentType = resp.headers.get('content-type');
        const ext = sniffImageExtension(bytes, contentType);
        if (!ext) {
          failures.push({
            url: safeUrl,
            reason: contentType ? `unknown image format (content-type: ${contentType})` : 'unknown image format',
          });
          return;
        }
        const outName = carriesHeaders
          ? `${hash}-hdr-${crypto.randomBytes(6).toString('hex')}${ext}`
          : `${hash}${ext}`;
        const outPath = path.join(rootDir, outName);
        fs.writeFileSync(outPath, bytes);
        resolved.set(uri, outPath);
      } catch (err) {
        if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
          failures.push({ url: safeUrl, reason: `timeout after ${timeoutMs}ms: ${err.message}` });
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          failures.push({ url: safeUrl, reason: `network error: ${msg}` });
        }
      }
    }),
  );

  return { resolved, failures };
}

function extractFabricImagePath(
  props: Record<string, unknown>,
  baseDir?: string,
  apkPath?: string,
  resourceExtractDir?: string,
  remoteImages?: Map<string, string>,
): string | undefined {
  const { uri } = extractFabricImageSource(props);
  if (!uri) return undefined;
  if (uri.startsWith('data:')) return uri;
  if (uri.startsWith('http://') || uri.startsWith('https://')) {
    return remoteImages?.get(uri);
  }
  let stripped = uri;
  if (uri.startsWith('file://')) {
    try {
      stripped = fileURLToPath(uri);
    } catch {
      stripped = uri.slice('file://'.length);
    }
  }
  if (fs.existsSync(stripped)) return stripped;
  if (baseDir) {
    const resolved = path.resolve(baseDir, stripped);
    if (fs.existsSync(resolved)) return resolved;
  }
  // General Android drawable lookup (handles RN AssetSourceResolver `drawable-<density>/<name>.<ext>`
  // against APK `res/drawable-<density>-v4/<name>.<ext>` or bare drawable resource names).
  if (apkPath) {
    const normalizedDrawable = stripped.replace(/\\/g, '/');
    const drawableMatch = normalizedDrawable.match(/(?:^|\/)drawable(?:-([a-z0-9-]+))?\/([^/]+)$/i);
    if (drawableMatch?.[2]) {
      const preferredDensity = drawableMatch[1]?.split('-').find((p) => p in DENSITY_RANK);
      const fromApk = resolveAndroidDrawableFromApk(
        apkPath,
        drawableMatch[2],
        preferredDensity,
        resourceExtractDir,
      );
      if (fromApk) return fromApk;
    } else if (!normalizedDrawable.includes('/') && !normalizedDrawable.includes(':')) {
      const fromApk = resolveAndroidDrawableFromApk(
        apkPath,
        normalizedDrawable,
        undefined,
        resourceExtractDir,
      );
      if (fromApk) return fromApk;
    }
  }
  return undefined;
}

interface SafeAreaInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

interface FabricConvertContext {
  platform: 'android' | 'ios';
  scale: number;
  canGoBack: boolean;
  baseDir?: string;
  apkPath?: string;
  resourceExtractDir?: string;
  remoteImages?: Map<string, string>;
}

/**
 * Converts a visible `RNSScreenStackHeaderConfig` into a native-equivalent header bar
 * matching `react-native-screens` (`ScreenStackHeaderConfig.kt` on Android: 56dp AppCompat
 * Toolbar height, 44dp on iOS, optional top inset when `topInsetEnabled`, back button when
 * `canGoBack && !hideBackButton && !backButtonInCustomView`, title, and header subviews).
 * Returns `null` when `hidden === true`.
 */
function convertRnsHeaderConfigToSceneInput(
  node: FabricShadowNode,
  safeArea: SafeAreaInsets,
  ctx: FabricConvertContext,
): { headerNode: SceneNodeInput | null; consumedTopInset: boolean; translucent: boolean } {
  const props = node.props ?? {};
  if (props.hidden === true) {
    return { headerNode: null, consumedTopInset: false, translucent: false };
  }

  const barHeight = ctx.platform === 'ios' ? 44 : 56;
  const applyTopInset =
    safeArea.top > 0 && (props.topInsetEnabled === true || props.consumeTopInset === true);
  const topInset = applyTopInset ? safeArea.top : 0;
  const translucent = props.translucent === true;
  const bgColor =
    normalizeFabricColor(props.backgroundColor) ?? (ctx.platform === 'ios' ? '#f8f8f8' : '#ffffff');
  const tintColor = normalizeFabricColor(props.color) ?? '#000000';
  const titleColor = normalizeFabricColor(props.titleColor) ?? tintColor;
  const titleText = typeof props.title === 'string' ? props.title : '';
  const titleFontSize =
    typeof props.titleFontSize === 'number' && Number.isFinite(props.titleFontSize)
      ? props.titleFontSize
      : ctx.platform === 'ios'
        ? 17
        : 20;
  const titleFontFamily =
    typeof props.titleFontFamily === 'string' ? props.titleFontFamily : undefined;
  const titleFontWeight =
    typeof props.titleFontWeight === 'string' || typeof props.titleFontWeight === 'number'
      ? String(props.titleFontWeight)
      : ctx.platform === 'ios'
        ? '600'
        : '500';

  const leftChildren: SceneNodeInput[] = [];
  const backChildren: SceneNodeInput[] = [];
  const centerChildren: SceneNodeInput[] = [];
  const rightChildren: SceneNodeInput[] = [];

  for (const child of node.children ?? []) {
    if (child.viewName === 'RNSScreenStackHeaderSubview') {
      const subType = typeof child.props?.type === 'string' ? child.props.type : 'left';
      const subConverted = convertFabricShadowNodeToSceneInput(
        child,
        { top: 0, right: 0, bottom: 0, left: 0 },
        ctx,
      );
      if (!subConverted) continue;
      if (subType === 'right') {
        rightChildren.push(subConverted);
      } else if (subType === 'center') {
        centerChildren.push(subConverted);
      } else if (subType === 'back') {
        backChildren.push(subConverted);
      } else {
        leftChildren.push(subConverted);
      }
    }
  }

  // ScreenStackHeaderConfig.kt: show back button when canNavigateBack && !hideBackButton,
  // unless a LEFT subview replaces it without backButtonInCustomView=true.
  const wantsBackButton =
    ctx.canGoBack &&
    props.hideBackButton !== true &&
    (leftChildren.length === 0 || props.backButtonInCustomView === true);

  if (wantsBackButton) {
    const backNode: SceneNodeInput =
      backChildren.length > 0
        ? {
            type: 'View',
            testID: 'rns-header-back-button',
            accessibilityRole: 'button',
            accessibilityLabel: 'Back',
            style: {
              minWidth: 40,
              height: barHeight,
              alignItems: 'center',
              justifyContent: 'center',
            },
            children: backChildren,
          }
        : {
            type: 'View',
            testID: 'rns-header-back-button',
            accessibilityRole: 'button',
            accessibilityLabel: 'Back',
            style: {
              width: 40,
              height: barHeight,
              alignItems: 'center',
              justifyContent: 'center',
            },
            children: [
              {
                type: 'Text',
                text: ctx.platform === 'ios' ? '‹' : '←',
                style: {
                  color: tintColor,
                  fontSize: ctx.platform === 'ios' ? 28 : 22,
                  fontWeight: '400',
                },
                children: [],
              },
            ],
          };
    leftChildren.unshift(backNode);
  }

  if (centerChildren.length === 0 && titleText.length > 0) {
    centerChildren.push({
      type: 'Text',
      testID: 'rns-header-title',
      text: titleText,
      style: {
        color: titleColor,
        fontSize: titleFontSize,
        fontFamily: titleFontFamily,
        fontWeight: titleFontWeight,
      },
      children: [],
    });
  }

  const rowChildren: SceneNodeInput[] = [];
  if (leftChildren.length > 0) {
    rowChildren.push({
      type: 'View',
      style: {
        flexDirection: 'row',
        alignItems: 'center',
        marginRight: 8,
      },
      children: leftChildren,
    });
  }
  rowChildren.push({
    type: 'View',
    style: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: ctx.platform === 'ios' ? 'center' : 'flex-start',
    },
    children: centerChildren,
  });
  if (rightChildren.length > 0) {
    rowChildren.push({
      type: 'View',
      style: {
        flexDirection: 'row',
        alignItems: 'center',
        marginLeft: 8,
      },
      children: rightChildren,
    });
  }

  const headerStyle: NodeStyle = {
    width: '100%',
    height: barHeight + topInset,
    paddingTop: topInset,
    paddingLeft: 8,
    paddingRight: 8,
    backgroundColor: bgColor,
    flexDirection: 'row',
    alignItems: 'center',
  };
  if (props.hideShadow !== true) {
    headerStyle.borderBottomWidth = ctx.scale > 0 ? 1 / ctx.scale : 0.5;
    headerStyle.borderBottomColor = '#d8d8d8';
  }
  if (translucent) {
    headerStyle.position = 'absolute';
    headerStyle.top = 0;
    headerStyle.left = 0;
    headerStyle.right = 0;
    headerStyle.zIndex = 10;
  }

  return {
    headerNode: {
      type: 'View',
      testID: 'rns-screen-stack-header',
      style: headerStyle,
      children: rowChildren,
    },
    consumedTopInset: applyTopInset,
    translucent,
  };
}

function convertFabricShadowNodeToSceneInput(
  node: FabricShadowNode,
  safeArea: SafeAreaInsets,
  ctx: FabricConvertContext,
): SceneNodeInput | null {
  const props = node.props ?? {};
  const viewName = node.viewName;

  if (props.display === 'none') return null;

  // Native navigation header config view: handled inside RNSScreen (or standalone fallback)
  if (viewName === 'RNSScreenStackHeaderConfig') {
    const { headerNode } = convertRnsHeaderConfigToSceneInput(node, safeArea, ctx);
    return headerNode;
  }

  // Hidden/unmounted negative-zIndex overlay container with no children
  if (typeof props.zIndex === 'number' && props.zIndex < 0 && (node.children?.length ?? 0) === 0) {
    return null;
  }

  const style = extractFabricStyle(props, ctx);
  const testID = typeof props.testID === 'string' ? props.testID : undefined;
  const accessibilityLabel =
    typeof props.accessibilityLabel === 'string' ? props.accessibilityLabel : undefined;
  const accessibilityRole =
    typeof props.accessibilityRole === 'string' ? props.accessibilityRole : undefined;

  // Paragraph / Text views: fold RCTRawText & RCTVirtualText into text + rich textRuns
  if (
    viewName === 'RCTText' ||
    viewName === 'RCTParagraphComponentView' ||
    viewName === 'Paragraph'
  ) {
    if (style.fontSize === undefined) style.fontSize = 14;
    const runs: FabricTextRun[] = [];
    collectFabricTextRuns(
      node,
      {
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        color: style.color ?? '#000000',
        letterSpacing: style.letterSpacing,
        fontTraits: style.fontTraits,
      },
      runs,
      ctx,
    );
    const fullText = runs.map((r) => r.text).join('');
    if (runs.length > 1) {
      style.textRuns = runs;
    }
    return {
      type: 'Text',
      testID,
      accessibilityLabel: accessibilityLabel ?? (fullText || undefined),
      accessibilityRole,
      text: fullText,
      style,
      children: [],
    };
  }

  if (viewName === 'RCTRawText' || viewName === 'RawText') {
    const txt = typeof props.text === 'string' ? props.text : '';
    return {
      type: 'Text',
      text: txt,
      style: { color: '#000000', fontSize: 14, ...style },
      children: [],
    };
  }

  // TextInput views
  if (
    viewName === 'AndroidTextInput' ||
    viewName === 'RCTSinglelineTextInputView' ||
    viewName === 'RCTMultilineTextInputView' ||
    viewName === 'RCTTextInput'
  ) {
    const textVal =
      typeof props.text === 'string' && props.text.length > 0
        ? props.text
        : typeof props.value === 'string'
          ? props.value
          : '';
    const placeholder = typeof props.placeholder === 'string' ? props.placeholder : '';
    const placeholderColor = normalizeFabricColor(props.placeholderTextColor);
    if (style.fontSize === undefined) style.fontSize = 16;
    if (placeholderColor) {
      (style as Record<string, unknown>).__placeholderColor = placeholderColor;
    }
    return {
      type: 'TextInput',
      testID,
      accessibilityRole: accessibilityRole ?? 'textfield',
      accessibilityLabel: accessibilityLabel ?? (placeholder || undefined),
      text: textVal,
      placeholder,
      props: placeholderColor ? { placeholderTextColor: placeholderColor } : undefined,
      style,
      children: [],
    };
  }

  // Image views
  if (FABRIC_IMAGE_VIEW_NAMES.has(viewName)) {
    const imagePath = extractFabricImagePath(
      props,
      ctx.baseDir,
      ctx.apkPath,
      ctx.resourceExtractDir,
      ctx.remoteImages,
    );
    const imgTint = normalizeFabricColor(props.tintColor);
    if (imgTint !== undefined) {
      style.contentsTintColor = imgTint;
    }
    const rawFit = typeof props.contentFit === 'string'
      ? props.contentFit
      : typeof props.resizeMode === 'string'
        ? props.resizeMode
        : undefined;
    const contentMode: 'cover' | 'contain' | 'fill' =
      rawFit === 'cover'
        ? 'cover'
        : rawFit === 'fill' || rawFit === 'stretch'
          ? 'fill'
          : 'contain';
    return {
      type: 'Image',
      testID,
      accessibilityLabel,
      accessibilityRole,
      imagePath,
      contentMode,
      style,
      children: [],
    };
  }

  // SafeAreaView inset propagation
  let nextSafeArea = safeArea;
  if (viewName === 'RNCSafeAreaView' || viewName === 'RCTSafeAreaView') {
    const rawEdges = props.edges;
    const hasEdge = (edge: 'top' | 'bottom' | 'left' | 'right'): boolean => {
      if (Array.isArray(rawEdges)) return (rawEdges as string[]).includes(edge);
      if (rawEdges && typeof rawEdges === 'object') {
        const mode = (rawEdges as Record<string, unknown>)[edge];
        return mode !== undefined && mode !== 'off';
      }
      return true;
    };
    const applyTop = hasEdge('top');
    const applyBottom = hasEdge('bottom');
    const applyLeft = hasEdge('left');
    const applyRight = hasEdge('right');
    if (applyTop && safeArea.top > 0) {
      style.paddingTop = (style.paddingTop ?? 0) + safeArea.top;
    }
    if (applyBottom && safeArea.bottom > 0) {
      style.paddingBottom = (style.paddingBottom ?? 0) + safeArea.bottom;
    }
    if (applyLeft && safeArea.left > 0) {
      style.paddingLeft = (style.paddingLeft ?? 0) + safeArea.left;
    }
    if (applyRight && safeArea.right > 0) {
      style.paddingRight = (style.paddingRight ?? 0) + safeArea.right;
    }
    nextSafeArea = {
      top: applyTop ? 0 : safeArea.top,
      right: applyRight ? 0 : safeArea.right,
      bottom: applyBottom ? 0 : safeArea.bottom,
      left: applyLeft ? 0 : safeArea.left,
    };
  }

  // ScrollView defaults
  const isScroll = viewName === 'RCTScrollView' || viewName === 'AndroidHorizontalScrollView';
  if (isScroll) {
    if (style.flex === undefined && style.height === undefined) style.flex = 1;
    if (style.flexDirection === undefined) {
      style.flexDirection = props.horizontal ? 'row' : 'column';
    }
    style.overflow = 'hidden';
  }

  // Wrapper views that fill available space in RN
  if (
    viewName === 'RNCSafeAreaProvider' ||
    viewName === 'RNGestureHandlerRootView' ||
    viewName === 'KeyboardControllerView' ||
    viewName === 'RNSScreenStack' ||
    viewName === 'RNSScreenContentWrapper'
  ) {
    if (style.flex === undefined && style.height === undefined) {
      style.flex = 1;
    }
  }

  const children: SceneNodeInput[] = [];
  if (viewName === 'RNSScreenStack') {
    const rawChildren = node.children ?? [];
    const activeScreens: Array<{ index: number; opaque: boolean }> = [];
    for (let i = 0; i < rawChildren.length; i++) {
      const child = rawChildren[i]!;
      if (child.viewName !== 'RNSScreen') continue;
      const childProps = child.props ?? {};
      if (childProps.activityState === 0) continue;
      const pres = typeof childProps.stackPresentation === 'string' ? childProps.stackPresentation : 'push';
      const opaque =
        pres !== 'transparentModal' &&
        pres !== 'containedTransparentModal' &&
        pres !== 'formSheet' &&
        pres !== 'pageSheet';
      activeScreens.push({ index: i, opaque });
    }
    let topOpaqueIndex = -1;
    for (let j = activeScreens.length - 1; j >= 0; j--) {
      if (activeScreens[j]!.opaque) {
        topOpaqueIndex = activeScreens[j]!.index;
        break;
      }
    }
    let screenIndex = 0;
    for (let i = 0; i < rawChildren.length; i++) {
      const child = rawChildren[i]!;
      const isScreen = child.viewName === 'RNSScreen';
      if (isScreen && (child.props ?? {}).activityState === 0) continue;
      const childCtx = isScreen ? { ...ctx, canGoBack: screenIndex > 0 } : ctx;
      if (isScreen) screenIndex++;
      const converted = convertFabricShadowNodeToSceneInput(child, nextSafeArea, childCtx);
      if (converted) {
        if (isScreen) {
          if (!converted.style) converted.style = {};
          if (converted.style.position === undefined) {
            converted.style.position = 'absolute';
            converted.style.top = 0;
            converted.style.right = 0;
            converted.style.bottom = 0;
            converted.style.left = 0;
          }
          if (topOpaqueIndex > i) {
            converted.style.opacity = 0;
          }
        }
        children.push(converted);
      }
    }
  } else if (viewName === 'RNSScreen') {
    const rawChildren = node.children ?? [];
    const headerConfigNode = rawChildren.find((c) => c.viewName === 'RNSScreenStackHeaderConfig');
    let headerRes: {
      headerNode: SceneNodeInput | null;
      consumedTopInset: boolean;
      translucent: boolean;
    } = { headerNode: null, consumedTopInset: false, translucent: false };
    if (headerConfigNode) {
      headerRes = convertRnsHeaderConfigToSceneInput(headerConfigNode, nextSafeArea, ctx);
    }
    const contentSafeArea = headerRes.consumedTopInset
      ? { ...nextSafeArea, top: 0 }
      : nextSafeArea;
    if (headerRes.headerNode && !headerRes.translucent) {
      children.push(headerRes.headerNode);
    }
    for (const child of rawChildren) {
      if (child === headerConfigNode) continue;
      const converted = convertFabricShadowNodeToSceneInput(child, contentSafeArea, ctx);
      if (converted) children.push(converted);
    }
    if (headerRes.headerNode && headerRes.translucent) {
      children.push(headerRes.headerNode);
    }
  } else {
    for (const child of node.children ?? []) {
      const converted = convertFabricShadowNodeToSceneInput(child, nextSafeArea, ctx);
      if (converted) children.push(converted);
    }
  }

  const isButton = viewName === 'RNGestureHandlerButton' || accessibilityRole === 'button';

  return {
    type: isScroll ? 'ScrollView' : 'View',
    testID,
    accessibilityLabel,
    accessibilityRole: isButton ? 'button' : accessibilityRole,
    style,
    children,
  };
}

/**
 * Converts a committed Fabric shadow tree JSON (emitted by `openpeach-hermes-jsi-host --tree-out`)
 * into OpenPeach's standard `SceneNodeInput` tree for `computeLayout` and `renderSceneWithSkia`.
 */
export function convertFabricTreeToSceneInput(
  tree: FabricCommittedTree,
  options?: {
    width?: number;
    height?: number;
    scale?: number;
    platform?: 'android' | 'ios';
    safeArea?: SafeAreaInsets;
    baseDir?: string;
    apkPath?: string;
    resourceExtractDir?: string;
    remoteImages?: Map<string, string>;
  },
): SceneNodeInput {
  const width = options?.width ?? tree.viewport.width;
  const height = options?.height ?? tree.viewport.height;
  const safeArea = options?.safeArea ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const ctx: FabricConvertContext = {
    platform: options?.platform ?? 'android',
    scale: options?.scale ?? tree.viewport.scale ?? 1,
    canGoBack: false,
    baseDir: options?.baseDir,
    apkPath: options?.apkPath,
    resourceExtractDir: options?.resourceExtractDir,
    remoteImages: options?.remoteImages,
  };
  const children: SceneNodeInput[] = [];
  for (const child of tree.children ?? []) {
    const converted = convertFabricShadowNodeToSceneInput(child, safeArea, ctx);
    if (converted) children.push(converted);
  }
  return {
    type: 'View',
    style: {
      width,
      height,
      flexDirection: 'column',
      backgroundColor: '#ffffff',
    },
    children,
  };
}

function countSceneInputNodes(node: SceneNodeInput): { total: number; interactive: number } {
  let total = 1;
  let interactive =
    node.accessibilityRole === 'button' ||
    node.accessibilityRole === 'textfield' ||
    node.type === 'TextInput'
      ? 1
      : 0;
  for (const child of node.children ?? []) {
    const sub = countSceneInputNodes(child);
    total += sub.total;
    interactive += sub.interactive;
  }
  return { total, interactive };
}

/** Collects all non-empty rendered text strings from a committed Fabric shadow tree. */
export function extractFabricTextStrings(tree: FabricCommittedTree | null | undefined): string[] {
  if (!tree) return [];
  const out: string[] = [];
  const walk = (node: FabricShadowNode) => {
    if (
      (node.viewName === 'RCTRawText' || node.viewName === 'RawText') &&
      typeof node.props?.text === 'string' &&
      node.props.text.trim().length > 0
    ) {
      out.push(node.props.text);
    }
    for (const child of node.children ?? []) {
      walk(child);
    }
  };
  for (const child of tree.children ?? []) {
    walk(child);
  }
  return out;
}

/**
 * Executes a compiled Hermes `.hbc` bytecode bundle directly on macOS via the real
 * Meta Hermes VM (`hvm` / `hermes -b`) or the native C++ JSI host (`openpeach-hermes-jsi-host`)
 * — ZERO Xcode, ZERO iOS Simulator.
 */
export async function runHermesBytecode(options: HermesVmRunOptions): Promise<HermesVmRunResult> {
  const startedAt = Date.now();
  const absHbc = path.resolve(options.hbcPath);
  const compatibility = await inspectHbcCompatibility(absHbc, options.hermesBin);
  const targetVer = compatibility.bundleHbcVersion ?? undefined;
  const toolchain = findHermesToolchain(options.hermesBin, targetVer);

  if (options.useJsiHost) {
    const jsiHost = options.jsiHostBin
      ? probeJsiHostBinary(options.jsiHostBin)
      : (toolchain?.jsiHostBin ? probeJsiHostBinary(toolchain.jsiHostBin) : null) ??
        findHermesJsiHost(targetVer);

    if (!compatibility.validHbc) {
      return {
        success: false,
        zeroVm: true,
        hbcPath: absHbc,
        hermesBin: jsiHost?.binPath ?? null,
        runtimeHbcVersion: jsiHost?.hbcVersion ?? null,
        bundleHbcVersion: compatibility.bundleHbcVersion,
        exitCode: -1,
        durationMs: Date.now() - startedAt,
        scene: null,
        jsiReport: null,
        nodeCount: 0,
        interactiveCount: 0,
        screenshotPath: null,
        screenshotBytes: 0,
        stdout: '',
        stderr: '',
        error: compatibility.reason,
        compatibility,
      };
    }

    if (!jsiHost || (targetVer !== undefined && jsiHost.hbcVersion !== targetVer)) {
      return {
        success: false,
        zeroVm: true,
        hbcPath: absHbc,
        hermesBin: jsiHost?.binPath ?? null,
        runtimeHbcVersion: jsiHost?.hbcVersion ?? null,
        bundleHbcVersion: compatibility.bundleHbcVersion,
        exitCode: -1,
        durationMs: Date.now() - startedAt,
        scene: null,
        jsiReport: null,
        nodeCount: 0,
        interactiveCount: 0,
        screenshotPath: null,
        screenshotBytes: 0,
        stdout: '',
        stderr: '',
        error: jsiHost
          ? `HBC version mismatch: bundle is HBC v${targetVer}, but native JSI host supports HBC v${jsiHost.hbcVersion}.`
          : `Native Hermes JSI host binary (openpeach-hermes-jsi-host) for HBC v${targetVer ?? '?'} not found. Build packages/qa/native/hermes-jsi-host first.`,
        compatibility,
      };
    }

    const inferredDeviceId: DevicePresetId =
      options.device ?? (options.platform === 'ios' ? 'iphone-17-pro' : 'pixel-9');
    const device = resolveDevicePreset(inferredDeviceId);
    const platform =
      options.platform ?? (device.os === 'ios' || device.os === 'ipados' ? 'ios' : 'android');
    const scale = options.scale ?? device.scale;
    const width =
      options.viewport?.width ??
      (options.physicalSize ? options.physicalSize.width / scale : device.width);
    const height =
      options.viewport?.height ??
      (options.physicalSize ? options.physicalSize.height / scale : device.height);
    const physicalWidth =
      options.physicalSize?.width ??
      (options.viewport !== undefined || options.scale !== undefined
        ? Math.round(width * scale)
        : device.physicalWidth);
    const physicalHeight =
      options.physicalSize?.height ??
      (options.viewport !== undefined || options.scale !== undefined
        ? Math.round(height * scale)
        : device.physicalHeight);
    const safeArea = options.safeArea ?? device.safeArea;
    const statusBarHeight =
      options.statusBarHeight ?? options.safeArea?.top ?? device.statusBarHeight;

    const hostCmd = [
      jsiHost.binPath,
      '--bundle',
      absHbc,
      '--platform',
      platform,
      '--width',
      String(width),
      '--height',
      String(height),
      '--scale',
      String(scale),
      '--physical-width',
      String(physicalWidth),
      '--physical-height',
      String(physicalHeight),
      '--status-bar-height',
      String(statusBarHeight),
      '--inset-top',
      String(safeArea.top),
      '--inset-bottom',
      String(safeArea.bottom),
      '--inset-left',
      String(safeArea.left),
      '--inset-right',
      String(safeArea.right),
      '--os-version',
      device.osVersion,
      '--brand',
      device.brand,
      '--manufacturer',
      device.manufacturer,
      '--model-name',
      device.modelName,
      '--device-name',
      device.name,
      '--form-factor',
      device.formFactor,
    ];
    if (options.fontScale !== undefined) {
      hostCmd.push('--font-scale', String(options.fontScale));
    }
    if (options.colorScheme !== undefined) {
      hostCmd.push('--color-scheme', options.colorScheme);
    }
    if (options.maxTimerTicks !== undefined) {
      hostCmd.push('--max-timer-ticks', String(options.maxTimerTicks));
    }
    const absApk = options.apkPath ? path.resolve(options.apkPath) : undefined;
    const apkMeta = absApk ? readApkManifestMetadata(absApk) : null;
    const resolvedAppVersion = options.appVersion ?? apkMeta?.appVersion;
    const resolvedBuildNumber = options.buildNumber ?? apkMeta?.buildNumber;
    const resolvedBundleId = options.bundleId ?? apkMeta?.bundleId;
    const hostLocale =
      options.locale !== undefined
        ? options.locale
        : Intl.DateTimeFormat().resolvedOptions().locale;
    const hostTimezone =
      options.timezone !== undefined
        ? options.timezone
        : Intl.DateTimeFormat().resolvedOptions().timeZone;

    if (options.appName) {
      hostCmd.push('--app', options.appName);
    }
    if (resolvedAppVersion) {
      hostCmd.push('--app-version', resolvedAppVersion);
    }
    if (resolvedBuildNumber) {
      hostCmd.push('--build-number', resolvedBuildNumber);
    }
    if (resolvedBundleId) {
      hostCmd.push('--bundle-id', resolvedBundleId);
    }
    if (options.deviceId) {
      hostCmd.push('--device-id', options.deviceId);
    }
    if (hostLocale) {
      hostCmd.push('--locale', hostLocale);
    }
    if (hostTimezone) {
      hostCmd.push('--timezone', hostTimezone);
    }
    if (apkMeta?.bugsnagApiKey) {
      hostCmd.push('--bugsnag-api-key', apkMeta.bugsnagApiKey);
    }
    if (options.storageDir) {
      const absStorage = path.resolve(options.storageDir);
      fs.mkdirSync(absStorage, { recursive: true });
      hostCmd.push('--storage-dir', absStorage);
    }
    if (options.jsonReportOutPath) {
      const absReport = path.resolve(options.jsonReportOutPath);
      fs.mkdirSync(path.dirname(absReport), { recursive: true });
      hostCmd.push('--json-report', absReport);
    }
    if (options.interactScriptPath) {
      hostCmd.push('--interact', path.resolve(options.interactScriptPath));
    }
    if (options.systemBoundaryPath) {
      hostCmd.push('--system-boundary', path.resolve(options.systemBoundaryPath));
    }
    let absNextTreePath: string | null = null;
    if (options.nextTreeOutPath) {
      absNextTreePath = path.resolve(options.nextTreeOutPath);
      fs.mkdirSync(path.dirname(absNextTreePath), { recursive: true });
      hostCmd.push('--next-tree-out', absNextTreePath);
    }

    let tmpTreeDir: string | null = null;
    let absTreePath: string;
    if (options.treeOutPath) {
      absTreePath = path.resolve(options.treeOutPath);
      fs.mkdirSync(path.dirname(absTreePath), { recursive: true });
    } else {
      tmpTreeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-jsi-tree-'));
      absTreePath = path.join(tmpTreeDir, 'fabric-tree.json');
    }
    hostCmd.push('--tree-out', absTreePath);

    let fabricTree: FabricCommittedTree | null = null;
    let nextFabricTree: FabricCommittedTree | null = null;
    let screenshotPath: string | null = null;
    let screenshotBytes = 0;
    let sceneNodeCount = 0;
    let interactiveCount = 0;

    let exec: { exitCode: number; stdout: string; stderr: string };
    try {
      exec = await spawnAsyncText(hostCmd, options.timeoutMs ?? 30000);
      if (fs.existsSync(absTreePath)) {
        try {
          fabricTree = JSON.parse(fs.readFileSync(absTreePath, 'utf-8')) as FabricCommittedTree;
        } catch {
          fabricTree = null;
        }
      }
      if (absNextTreePath && fs.existsSync(absNextTreePath)) {
        try {
          nextFabricTree = JSON.parse(fs.readFileSync(absNextTreePath, 'utf-8')) as FabricCommittedTree;
        } catch {
          nextFabricTree = null;
        }
      }
    } finally {
      if (tmpTreeDir) {
        fs.rmSync(tmpTreeDir, { recursive: true, force: true });
      }
    }

    const jsiReport = parseJsiHostReport(exec.stdout);
    const activeTree = nextFabricTree && nextFabricTree.nodeCount > 0 ? nextFabricTree : fabricTree;
    let remoteImageFailures: RemoteImageFailure[] = [];

    if (activeTree && activeTree.nodeCount > 0) {
      if (absApk) {
        loadApkFonts(absApk);
      }
      const prefetched = await prefetchRemoteFabricImages(activeTree);
      const remoteImages = prefetched.resolved;
      remoteImageFailures = prefetched.failures;
      for (const failure of remoteImageFailures) {
        console.warn(`[openpeach] remote image fetch failed: ${failure.url} (${failure.reason})`);
      }
      if (jsiReport) {
        jsiReport.counts.remoteImageFailures = remoteImageFailures.length;
        jsiReport.remoteImageFailures = remoteImageFailures;
        if (options.jsonReportOutPath) {
          const absReport = path.resolve(options.jsonReportOutPath);
          fs.writeFileSync(absReport, JSON.stringify(jsiReport, null, 2), 'utf-8');
        }
      }
      const sceneInput = convertFabricTreeToSceneInput(activeTree, {
        width,
        height,
        scale,
        platform,
        safeArea,
        baseDir: path.dirname(absHbc),
        apkPath: absApk,
        remoteImages,
      });
      const counts = countSceneInputNodes(sceneInput);
      sceneNodeCount = activeTree.nodeCount;
      interactiveCount = counts.interactive;

      if (options.screenshotOutPath) {
        const uninstallMeasurer = await installSkiaTextMeasurer({ scale });
        try {
          const layoutViewport = { x: 0, y: 0, width, height };
          const layoutTree = roundLayoutTreeToPixelGrid(
            applyReactNativeFlexLayout(
              computeLayout(sceneInput, layoutViewport, { borderBox: true }),
              layoutViewport,
            ),
            scale,
          );
          const rendered = await renderSceneWithSkia(layoutTree, {
            device: device.id,
            width,
            height,
            scale,
          });
          const absShot = path.resolve(options.screenshotOutPath);
          fs.mkdirSync(path.dirname(absShot), { recursive: true });
          fs.writeFileSync(absShot, rendered.png);
          screenshotPath = absShot;
          screenshotBytes = rendered.png.byteLength;
        } finally {
          uninstallMeasurer();
        }
      }
    }

    const allLevelsPassed =
      jsiReport !== null &&
      jsiReport.levels.level1_bytecodeLoaded &&
      jsiReport.levels.level2_globalEvalCompleted &&
      jsiReport.levels.level3_appRegistryRegistered &&
      jsiReport.levels.level4_runApplicationCompleted &&
      jsiReport.levels.level5_uiCallsRecorded &&
      !jsiReport.hasFatalExceptions;
    const jsiSuccess = exec.exitCode === 0 && allLevelsPassed;

    return {
      success: jsiSuccess,
      zeroVm: true,
      hbcPath: absHbc,
      hermesBin: jsiHost.binPath,
      runtimeHbcVersion: jsiHost.hbcVersion,
      bundleHbcVersion: compatibility.bundleHbcVersion,
      exitCode: exec.exitCode,
      durationMs: Date.now() - startedAt,
      scene: null,
      fabricTree,
      nextFabricTree,
      jsiReport,
      remoteImageFailures,
      nodeCount: sceneNodeCount > 0 ? sceneNodeCount : (jsiReport?.counts.uiCalls ?? 0),
      interactiveCount,
      screenshotPath,
      screenshotBytes,
      stdout: exec.stdout,
      stderr: exec.stderr,
      error: jsiSuccess
        ? null
        : jsiReport?.globalEvalError ||
          jsiReport?.runApplicationError ||
          (jsiReport && !allLevelsPassed
            ? `Hermes JSI host did not satisfy all 5 levels cleanly (levels=${JSON.stringify(jsiReport.levels)}, hasFatalExceptions=${jsiReport.hasFatalExceptions})`
            : null) ||
          exec.stderr.trim() ||
          `Hermes JSI host exited with code ${exec.exitCode}`,
      compatibility,
    };
  }

  if (!compatibility.compatible || !toolchain) {
    return {
      success: false,
      zeroVm: true,
      hbcPath: absHbc,
      hermesBin: toolchain?.hermesBin ?? null,
      runtimeHbcVersion: toolchain?.hbcVersion ?? null,
      bundleHbcVersion: compatibility.bundleHbcVersion,
      exitCode: -1,
      durationMs: Date.now() - startedAt,
      scene: null,
      nodeCount: 0,
      interactiveCount: 0,
      screenshotPath: null,
      screenshotBytes: 0,
      stdout: '',
      stderr: '',
      error: compatibility.reason,
      compatibility,
    };
  }

  const execCmd = toolchain.hvmBin
    ? [toolchain.hvmBin, absHbc]
    : [toolchain.hermesBin, '-b', absHbc];

  const exec = spawnSyncText(execCmd, options.timeoutMs ?? 15000);

  let scene: HermesScenePayload | null = null;
  const marker = '__OPENPEACH_SCENE_JSON__:';
  const sceneLine = exec.stdout.split('\n').find((line) => line.startsWith(marker));
  if (sceneLine) {
    scene = JSON.parse(sceneLine.slice(marker.length)) as HermesScenePayload;
    if (options.sceneOutPath) {
      fs.mkdirSync(path.dirname(path.resolve(options.sceneOutPath)), { recursive: true });
      fs.writeFileSync(options.sceneOutPath, JSON.stringify(scene, null, 2), 'utf-8');
    }
  }

  let screenshotPath: string | null = null;
  let screenshotBytes = 0;

  if (scene && options.screenshotOutPath) {
    const device = resolveDevicePreset(options.device ?? 'iphone-17-pro');
    const width = options.viewport?.width ?? scene.viewport.width ?? device.width;
    const height = options.viewport?.height ?? scene.viewport.height ?? device.height;
    await installSkiaTextMeasurer();
    const sceneInput = convertHermesNodeToSceneInput(scene.root);
    const layoutTree = computeLayout(sceneInput, { x: 0, y: 0, width, height });
    const rendered = await renderSceneWithSkia(layoutTree, {
      device: device.id,
      width,
      height,
      scale: 2,
    });
    fs.mkdirSync(path.dirname(path.resolve(options.screenshotOutPath)), { recursive: true });
    fs.writeFileSync(options.screenshotOutPath, rendered.png);
    screenshotPath = path.resolve(options.screenshotOutPath);
    screenshotBytes = rendered.png.byteLength;
  }

  const counts = scene ? countSceneNodes(scene.root) : { total: 0, interactive: 0 };

  return {
    success: exec.exitCode === 0 && scene !== null,
    zeroVm: true,
    hbcPath: absHbc,
    hermesBin: execCmd[0],
    runtimeHbcVersion: toolchain.hbcVersion,
    bundleHbcVersion: compatibility.bundleHbcVersion,
    exitCode: exec.exitCode,
    durationMs: Date.now() - startedAt,
    scene,
    nodeCount: counts.total,
    interactiveCount: counts.interactive,
    screenshotPath,
    screenshotBytes,
    stdout: exec.stdout,
    stderr: exec.stderr,
    error:
      exec.exitCode === 0 && scene
        ? null
        : exec.stderr.trim() ||
          (exec.exitCode === 0
            ? 'Hermes VM executed bytecode (exit 0) but no OpenPeach SceneTree JSON was emitted.'
            : `Hermes VM exited with code ${exec.exitCode}`),
    compatibility,
  };
}
