/**
 * @openpeach/qa — Zero-VM / Zero-Xcode Hermes `.hbc` Bytecode Runner
 *
 * Executes compiled Meta Hermes bytecode (`.hbc`) natively on the host using the
 * real Meta Hermes VM (`hvm` / `hermes -b`) with ZERO Xcode and ZERO iOS Simulator.
 *
 * Also inspects HBC binary headers (`magic`, `version`, `functionCount`, `stringCount`)
 * and honestly reports bytecode version compatibility against the installed Hermes VM.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computeLayout,
  installSkiaTextMeasurer,
  renderSceneWithSkia,
  resolveDevicePreset,
  type DevicePresetId,
  type SceneNodeInput,
} from '../../core/src/index.ts';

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
    unimplementedModules: number;
    unimplementedMethods: number;
    noopCalls?: number;
    uiCalls: number;
    runApplicationUiCalls?: number;
    jsLogs: number;
    exceptions: number;
  };
  implementedModulesHit: string[];
  partialModules?: string[];
  unimplementedModules: string[];
  unimplementedMethods: string[];
  noopCalls?: HermesJsiNoopCall[];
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

export interface HermesVmRunOptions {
  hbcPath: string;
  bundleId?: string;
  appName?: string;
  device?: DevicePresetId;
  viewport?: { width: number; height: number };
  screenshotOutPath?: string;
  sceneOutPath?: string;
  hermesBin?: string;
  useJsiHost?: boolean;
  jsiHostBin?: string;
  platform?: 'android' | 'ios';
  jsonReportOutPath?: string;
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
  jsiReport?: HermesJsiHostReport | null;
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
  const candidates: string[] = [];
  if (customJsiHostBin) candidates.push(customJsiHostBin);
  if (process.env.OPENPEACH_HERMES_JSI_HOST_BIN) {
    candidates.push(process.env.OPENPEACH_HERMES_JSI_HOST_BIN);
  }

  const toolsRoot = path.join(os.homedir(), '.openpeach', 'tools', 'hermes');
  candidates.push(path.join(toolsRoot, 'bin', 'openpeach-hermes-jsi-host'));
  candidates.push(path.join(toolsRoot, 'openpeach-hermes-jsi-host'));
  if (fs.existsSync(toolsRoot)) {
    for (const entry of fs.readdirSync(toolsRoot)) {
      const sub = path.join(toolsRoot, entry, 'openpeach-hermes-jsi-host');
      if (fs.existsSync(sub)) candidates.push(sub);
      const subBin = path.join(toolsRoot, entry, 'bin', 'openpeach-hermes-jsi-host');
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
  const sibling = (name: string): string | null => {
    const p = path.join(dir, name);
    return fs.existsSync(p) ? p : null;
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

  const toolsRoot = path.join(os.homedir(), '.openpeach', 'tools', 'hermes');
  candidates.push(path.join(toolsRoot, 'bin', 'hermes'));
  candidates.push(path.join(toolsRoot, 'hermes'));
  if (fs.existsSync(toolsRoot)) {
    for (const entry of fs.readdirSync(toolsRoot)) {
      const sub = path.join(toolsRoot, entry, 'hermes');
      if (fs.existsSync(sub)) candidates.push(sub);
      const subBin = path.join(toolsRoot, entry, 'bin', 'hermes');
      if (fs.existsSync(subBin)) candidates.push(subBin);
    }
  }

  const which = spawnSyncText(['/usr/bin/which', '-a', 'hermes'], 3000);
  if (which.exitCode === 0) {
    for (const line of which.stdout.split('\n')) {
      const trimmed = line.trim();
      if (trimmed) candidates.push(trimmed);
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
    const width = options.viewport?.width ?? device.width;
    const height = options.viewport?.height ?? device.height;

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
      String(device.scale),
      '--physical-width',
      String(device.physicalWidth),
      '--physical-height',
      String(device.physicalHeight),
      '--status-bar-height',
      String(device.statusBarHeight),
      '--inset-top',
      String(device.safeArea.top),
      '--inset-bottom',
      String(device.safeArea.bottom),
      '--inset-left',
      String(device.safeArea.left),
      '--inset-right',
      String(device.safeArea.right),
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
    if (options.appName) {
      hostCmd.push('--app', options.appName);
    }
    if (options.jsonReportOutPath) {
      const absReport = path.resolve(options.jsonReportOutPath);
      fs.mkdirSync(path.dirname(absReport), { recursive: true });
      hostCmd.push('--json-report', absReport);
    }

    const exec = spawnSyncText(hostCmd, options.timeoutMs ?? 30000);
    const jsiReport = parseJsiHostReport(exec.stdout);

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
      jsiReport,
      nodeCount: jsiReport?.counts.uiCalls ?? 0,
      interactiveCount: 0,
      screenshotPath: null,
      screenshotBytes: 0,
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
