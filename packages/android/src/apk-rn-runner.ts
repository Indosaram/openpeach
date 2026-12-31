/**
 * @openpeach/android — Production Interactive React Native `.apk` Session Runner (`apk-rn-runner.ts`)
 *
 * Boots an Android `.apk` directly into an interactive OpenPeach `SceneNode` session:
 *   1. Uses `inspectApkBytes` / `extractApkZipEntries` (inheriting zip-slip, duplicate-entry,
 *      total uncompressed byte limit, and zip-bomb ratio enforcement).
 *   2. Detects `assets/index.android.bundle` and distinguishes plain JS bundles from
 *      Hermes bytecode (`.hbc` magic `c6 1f bc 03 c1 03 19 1f`). When a compatible Meta
 *      Hermes runtime (`hvm`/`hermes` or `openpeach-hermes-jsi-host`) is installed,
 *      executes `.hbc` bundles via `packages/qa/src/hermes-vm.ts` to produce a live rendered
 *      scene; otherwise surfaces a structured diagnostic scene with `openpeach setup` hint.
 *   3. Evaluates plain JS bundles inside a security-hardened `node:vm` sandbox wired with
 *      rich React Native primitives (`View`, `Text`, `ScrollView`, `FlatList`, `SectionList`,
 *      `Image` resolving APK `res/`/`assets/` bytes, `Pressable`, `TouchableOpacity`,
 *      `Button`, `TextInput`, `Switch`, `Modal`, `SafeAreaView`, `StyleSheet`, `Animated`,
 *      `AppRegistry`, and stateful `React` hooks + Context).
 *   4. Computes real OpenPeach flexbox layout (`computeLayout`) and renders RGBA8888
 *      frames via `createApkCanvasStreamer` + full OPCM v2.1 native Skia compositor.
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {
  resolveDevicePreset,
  VALID_DEVICE_PRESET_IDS,
  type DevicePresetId,
} from '../../core/src/device-presets.ts';
import {
  computeLayout,
  type NodeStyle,
  type SceneNode,
  type SceneNodeInput,
} from '../../core/src/scene.ts';
import {
  convertFabricTreeToSceneInput,
  findHermesJsiHost,
  findHermesToolchain,
  runHermesBytecode,
  type FabricCommittedTree,
  type HermesSceneNode,
  type HermesScenePayload,
} from '../../qa/src/hermes-vm.ts';
import {
  createApkCanvasStreamer,
  detectApkAssetMimeType,
  extractApkZipEntries,
  inspectApkBytes,
  resolveApkAssetEntry,
  type ApkCanvasFrame,
  type ApkZipEntry,
  type InspectedApk,
} from './apk-loader.ts';
import {
  collectComposeNodeImages,
  encodeComposeOpcmV21Frame,
  renderComposeOpcmNative,
  type ComposeWasmNode,
} from './compose-opcm-decoder.ts';

// ============================================================================
// Constants & Types
// ============================================================================

/** Standard Hermes bytecode (`.hbc`) 8-byte file magic. */
export const HERMES_BYTECODE_MAGIC = new Uint8Array([
  0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f,
]);

/** Minimum size of a real Meta Hermes `.hbc` file header (matching `hermes-vm.ts`). */
const MIN_EXECUTABLE_HBC_BYTES = 48;

export type RnApkBundleKind = 'plain-js' | 'hermes-bytecode' | 'none';

export interface HermesBytecodeDiagnostic {
  readonly detected: true;
  readonly magicHex: string;
  readonly bytecodeVersion: number | null;
  readonly sizeBytes: number;
  readonly message: string;
  readonly remediation: string;
}

export interface RnApkMetadata {
  readonly apkPath: string;
  readonly packageName: string | null;
  readonly versionName: string | null;
  readonly versionCode: number | null;
  readonly launchActivity: string | null;
  readonly permissions: readonly string[];
  readonly bundleKind: RnApkBundleKind;
  readonly bundlePath: string | null;
  readonly bundleBytes: number;
  readonly registeredAppKeys: readonly string[];
  readonly hermesDiagnostic: HermesBytecodeDiagnostic | null;
  readonly hermesExecuted: boolean;
  readonly hermesRuntimeBin: string | null;
  readonly evalError: string | null;
  readonly dexFiles: readonly string[];
  readonly nativeAbis: readonly string[];
  readonly device: DevicePresetId;
  readonly viewport: { readonly width: number; readonly height: number };
}

export interface RnApkInteractionResult {
  readonly matched: boolean;
  readonly targetTestId: string | null;
  readonly targetText: string | null;
  readonly scene: SceneNode;
}

export interface RnApkRenderedFrame {
  readonly frame: ApkCanvasFrame;
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
  readonly nonZeroPixels: number;
  readonly usedNativeCompositor: boolean;
  readonly opcmBytes: Uint8Array;
}

export interface BootRnApkOptions {
  readonly device?: string;
  readonly width?: number;
  readonly height?: number;
  readonly apkPath?: string;
  readonly evalTimeoutMs?: number;
  /** Optional custom Meta Hermes binary override for `.hbc` execution. */
  readonly hermesBin?: string;
  /** Optional custom OpenPeach Hermes JSI host binary override for `.hbc` execution. */
  readonly jsiHostBin?: string;
  /** Execute `.hbc` bundles via `hermes-vm.ts` when a compatible runtime binary is installed (default: `true`). */
  readonly executeHermes?: boolean;
  /** Prefer `openpeach-hermes-jsi-host` over `hvm`/`hermes -b` when available (default: `true`). */
  readonly preferJsiHost?: boolean;
}

export interface RnApkSession {
  readonly apk: InspectedApk;
  getScene(): SceneNode;
  tap(testIdOrText: string): RnApkInteractionResult;
  typeText(testId: string, text: string): RnApkInteractionResult;
  scroll(dy: number, testId?: string): RnApkInteractionResult;
  renderFrame(): RnApkRenderedFrame;
  getMetadata(): RnApkMetadata;
  getConsoleLogs(): readonly string[];
  close(): void;
}

// ============================================================================
// Hermes Bytecode Detection & `hermes-vm.ts` Bridge
// ============================================================================

export function isHermesBytecode(bytes: Uint8Array): boolean {
  if (bytes.byteLength < HERMES_BYTECODE_MAGIC.byteLength) return false;
  for (let i = 0; i < HERMES_BYTECODE_MAGIC.byteLength; i++) {
    if (bytes[i] !== HERMES_BYTECODE_MAGIC[i]) return false;
  }
  return true;
}

export function inspectHermesBytecodeDiagnostic(bytes: Uint8Array): HermesBytecodeDiagnostic | null {
  if (!isHermesBytecode(bytes)) return null;
  let bytecodeVersion: number | null = null;
  if (bytes.byteLength >= 12) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    bytecodeVersion = view.getUint32(8, true);
  }
  const magicHex = Array.from(HERMES_BYTECODE_MAGIC)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(' ');
  const versionText = bytecodeVersion !== null ? `v${bytecodeVersion}` : 'unknown version';
  return {
    detected: true,
    magicHex,
    bytecodeVersion,
    sizeBytes: bytes.byteLength,
    message: `Detected compiled Hermes bytecode (.hbc ${versionText}, ${bytes.byteLength} bytes) in assets/index.android.bundle. No compatible local Hermes runtime executed this bundle; running diagnostic fallback scene. Run \`openpeach setup\` to install a matching Hermes runtime.`,
    remediation:
      'Run `openpeach setup` to install a compatible Meta Hermes runtime for .hbc execution, or rebuild the debug APK with `hermesEnabled=false` in android/gradle.properties.',
  };
}

function convertHermesSceneNodeToSceneInput(node: HermesSceneNode): SceneNodeInput {
  const style: NodeStyle = { ...(node.style ?? {}) };
  const children = (node.children ?? []).map(convertHermesSceneNodeToSceneInput);
  if (node.type === 'text') {
    return {
      type: 'Text',
      testID: node.id,
      text: node.text ?? '',
      accessibilityRole: 'text',
      accessibilityLabel: node.accessibilityLabel ?? node.text,
      style: { color: '#111827', fontSize: 16, ...style },
      children: [],
    };
  }
  if (node.type === 'button') {
    const btnChildren =
      children.length > 0
        ? children
        : node.text
          ? [
              {
                type: 'Text',
                text: node.text,
                style: { color: '#FFFFFF', fontSize: 16, fontWeight: '600' },
                children: [],
              },
            ]
          : [];
    return {
      type: 'Button',
      testID: node.id,
      text: node.text,
      accessibilityRole: 'button',
      accessibilityLabel: node.accessibilityLabel ?? node.text ?? 'Button',
      style: {
        backgroundColor: '#2563EB',
        borderRadius: 8,
        paddingVertical: 12,
        paddingHorizontal: 16,
        alignItems: 'center',
        justifyContent: 'center',
        ...style,
      },
      children: btnChildren,
    };
  }
  if (node.type === 'input') {
    return {
      type: 'TextInput',
      testID: node.id,
      text: node.text ?? '',
      placeholder: node.placeholder ?? '',
      editable: true,
      accessibilityRole: 'textbox',
      accessibilityLabel: node.accessibilityLabel ?? node.placeholder ?? 'TextInput',
      style: {
        backgroundColor: '#F3F4F6',
        borderRadius: 8,
        paddingVertical: 10,
        paddingHorizontal: 12,
        fontSize: 16,
        color: '#111827',
        ...style,
      },
      children: [],
    };
  }
  return {
    type: node.type === 'scroll' ? 'ScrollView' : 'View',
    testID: node.id,
    accessibilityLabel: node.accessibilityLabel,
    style: { flexDirection: 'column', ...style },
    children,
  };
}

interface HermesExecResult {
  readonly executed: boolean;
  readonly runtimeBin: string | null;
  readonly sceneInput: SceneNodeInput | null;
  readonly appKeys: string[];
  readonly diagnosticOverride: string | null;
}

function wrapHermesRootScene(
  viewport: { width: number; height: number },
  child: SceneNodeInput
): SceneNodeInput {
  return {
    type: 'View',
    testID: 'apk-root',
    style: {
      width: viewport.width,
      height: viewport.height,
      backgroundColor: '#FFFFFF',
      flexDirection: 'column',
    },
    children: [child],
  };
}

/**
 * Synchronously executes a real `.hbc` payload via installed Meta Hermes (`openpeach-hermes-jsi-host`
 * or `hvm`/`hermes -b`, discovered via `packages/qa/src/hermes-vm.ts`) when a bytecode-version-matching
 * runtime binary exists on the host.
 */
function tryExecuteHermesHbcSync(
  hbcBytes: Uint8Array,
  bytecodeVersion: number | null,
  viewport: { width: number; height: number },
  deviceId: DevicePresetId,
  options: BootRnApkOptions
): HermesExecResult {
  if (options.executeHermes === false || hbcBytes.byteLength < MIN_EXECUTABLE_HBC_BYTES) {
    return { executed: false, runtimeBin: null, sceneInput: null, appKeys: [], diagnosticOverride: null };
  }

  const targetVer = bytecodeVersion ?? undefined;
  const jsiHost =
    options.preferJsiHost !== false
      ? findHermesJsiHost(targetVer, options.jsiHostBin)
      : null;
  const toolchain = findHermesToolchain(options.hermesBin, targetVer);

  const matchingJsi = jsiHost && (targetVer === undefined || jsiHost.hbcVersion === targetVer)
    ? jsiHost
    : null;
  const matchingTc =
    toolchain && (targetVer === undefined || toolchain.hbcVersion === targetVer)
      ? toolchain
      : null;

  if (!matchingJsi && !matchingTc) {
    return {
      executed: false,
      runtimeBin: toolchain?.hermesBin ?? jsiHost?.binPath ?? null,
      sceneInput: null,
      appKeys: [],
      diagnosticOverride: null,
    };
  }

  const preset = resolveDevicePreset(deviceId);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-apk-hbc-'));
  const tmpHbcPath = path.join(tmpDir, 'index.android.bundle');
  const tmpTreePath = path.join(tmpDir, 'fabric-tree.json');
  const timeoutMs = Math.max(2000, options.evalTimeoutMs ?? 15_000);

  try {
    fs.writeFileSync(tmpHbcPath, hbcBytes);

    // 1. Prefer native Hermes JSI host if installed and version-matched
    if (matchingJsi) {
      const hostArgs = [
        '--bundle',
        tmpHbcPath,
        '--platform',
        'android',
        '--width',
        String(viewport.width),
        '--height',
        String(viewport.height),
        '--scale',
        String(preset.scale),
        '--tree-out',
        tmpTreePath,
      ];
      const proc = spawnSync(matchingJsi.binPath, hostArgs, {
        encoding: 'utf8',
        timeout: timeoutMs,
      });
      if (!proc.error && proc.status === 0 && fs.existsSync(tmpTreePath)) {
        try {
          const fabricTree = JSON.parse(fs.readFileSync(tmpTreePath, 'utf8')) as FabricCommittedTree;
          if (fabricTree && fabricTree.nodeCount > 0) {
            const converted = convertFabricTreeToSceneInput(fabricTree, {
              width: viewport.width,
              height: viewport.height,
              scale: preset.scale,
              platform: 'android',
              safeArea: preset.safeArea,
              baseDir: tmpDir,
            });
            return {
              executed: true,
              runtimeBin: matchingJsi.binPath,
              sceneInput: wrapHermesRootScene(viewport, converted),
              appKeys: ['HermesFabricApp'],
              diagnosticOverride: null,
            };
          }
        } catch {
          // Fall through to hvm/hermes if tree JSON could not be parsed
        }
      }
    }

    // 2. Fallback to Meta Hermes VM (`hvm` / `hermes -b`)
    if (matchingTc) {
      const bin = matchingTc.hvmBin ?? matchingTc.hermesBin;
      const args = matchingTc.hvmBin ? [tmpHbcPath] : ['-b', tmpHbcPath];
      const proc = spawnSync(bin, args, {
        encoding: 'utf8',
        timeout: timeoutMs,
      });
      if (!proc.error && proc.status === 0) {
        const marker = '__OPENPEACH_SCENE_JSON__:';
        const line = (proc.stdout ?? '').split('\n').find((l) => l.startsWith(marker));
        if (line) {
          const payload = JSON.parse(line.slice(marker.length)) as HermesScenePayload;
          if (payload?.root) {
            const converted = convertHermesSceneNodeToSceneInput(payload.root);
            return {
              executed: true,
              runtimeBin: bin,
              sceneInput: wrapHermesRootScene(viewport, converted),
              appKeys: payload.appKey ? [payload.appKey] : ['HermesApp'],
              diagnosticOverride: null,
            };
          }
        }
      }
    }
  } catch {
    // Cleanly fall back to structured diagnostic screen below
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return {
    executed: false,
    runtimeBin: matchingJsi?.binPath ?? matchingTc?.hermesBin ?? null,
    sceneInput: null,
    appKeys: [],
    diagnosticOverride: null,
  };
}

// ============================================================================
// Sandboxed React + React Native Runtime for Plain JS Bundles
// ============================================================================

interface SandboxElement {
  readonly $$openpeachElement: true;
  readonly type: string | ((props: Record<string, unknown>) => unknown);
  readonly props: Record<string, unknown>;
  readonly children: unknown[];
}

interface SandboxRuntime {
  readonly registeredComponents: Map<string, () => unknown>;
  readonly consoleLogs: string[];
  renderRegisteredRoot(scrollOffsets: Map<string, number>, textOverrides: Map<string, string>): SceneNodeInput;
  evalBundle(source: string, timeoutMs: number): void;
  invokeGuarded(fn: (...args: unknown[]) => unknown, args: unknown[], timeoutMs: number): unknown;
}

const MAX_TREE_DEPTH = 64;
const MAX_NODE_COUNT = 4096;
const MAX_STYLE_BUDGET = MAX_NODE_COUNT * 4;
const MAX_FLATTEN_DEPTH = 32;
const MAX_CONSOLE_LOGS = 1000;
const MAX_LOG_ENTRY_LENGTH = 4096;
const DISALLOWED_STYLE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const HOST_ERR_BRAND = Object.freeze(Object.create(null));
const HOST_FN_FALLBACK_ERR = Object.freeze(
  Object.assign(Object.create(null), {
    __opErr: true,
    __opBrand: HOST_ERR_BRAND,
    message: 'Host bridge error',
  })
);

function nullProto<T extends Record<string, unknown>>(entries: T): T {
  return Object.assign(Object.create(null), entries) as T;
}

function safeErrorText(err: unknown): string {
  try {
    if (typeof err === 'string') return err;
    if (err && typeof err === 'object') {
      const msg = (err as { message?: unknown }).message;
      if (typeof msg === 'string') return msg;
    }
  } catch {
    // ignore hostile getter
  }
  return 'Sandbox runtime error';
}

function safeFormatValue(val: unknown): string {
  if (typeof val === 'string') return val;
  if (
    val === null ||
    val === undefined ||
    typeof val === 'number' ||
    typeof val === 'boolean' ||
    typeof val === 'bigint'
  ) {
    return `${val}`;
  }
  if (typeof val === 'symbol') {
    return val.description ? `Symbol(${val.description})` : 'Symbol()';
  }
  try {
    const json = JSON.stringify(val);
    if (typeof json === 'string') return json;
  } catch {
    // fall through for circular or hostile objects
  }
  return '[Object]';
}

function unwrapAnimatedScalar(val: unknown): unknown {
  if (val !== null && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (obj.$$openpeachAnimated === true) {
      if (typeof obj.__getValue === 'function') {
        return (obj.__getValue as () => unknown)();
      }
      if (typeof obj._value === 'number') {
        return obj._value + (typeof obj._offset === 'number' ? obj._offset : 0);
      }
    }
  }
  return val;
}

function createSandboxRuntime(
  viewport: { width: number; height: number },
  metadata: {
    packageName: string | null;
    launchActivity: string | null;
    safeArea: { top: number; bottom: number; left: number; right: number };
    apkEntries: ReadonlyMap<string, ApkZipEntry>;
  }
): SandboxRuntime {
  const registeredComponents = new Map<string, () => unknown>();
  const consoleLogs: string[] = [];

  // Per-component-path hook state store so useState / useReducer / useRef persist across re-renders
  const hookStore = new Map<string, unknown[]>();
  const contextValues = new WeakMap<object, unknown[]>();
  let activeHookPath = 'root';
  let activeHookIndex = 0;

  // Track authentic host-constructed elements so spoofed guest objects cannot masquerade as SandboxElements
  const validElements = new WeakSet<object>();
  const elementHostChildren = new WeakMap<object, unknown[]>();
  const validContextProviders = new WeakMap<object, object>();

  // One-shot non-reentrant trampoline: consumes pendingCall BEFORE invoking and stores result
  // strictly in host closure memory (never returning host objects into guest realm).
  let pendingCall: { fn: (...args: unknown[]) => unknown; args: unknown[] } | null = null;
  let pendingResult: unknown = undefined;
  let pendingHostError: unknown = null;
  let hasPendingHostError = false;

  const sandboxGlobal: Record<string, unknown> = Object.create(null);
  const sandboxContext = vm.createContext(sandboxGlobal, {
    codeGeneration: { strings: false, wasm: false },
  });

  // Bind an unguessable lexical const inside the VM context (NOT on globalThis / not enumerable),
  // install the VM-realm host-function shim factory (with stack-headroom probe + VM Error conversion),
  // AND construct Animated strictly inside the guest realm so zero host prototypes/Errors leak.
  const invokeIdent = `__op_inv_${crypto.randomBytes(12).toString('hex')}__`;
  const bootstrapHelpers = new vm.Script(
    `const ${invokeIdent} = (() => {
      let slot = null;
      return {
        bind(fn) { slot = fn; },
        run() { if (slot) slot(); },
      };
    })();
    ((runPendingHost, errBrand) => {
      const GArray = Array;
      const GError = Error;
      const reflectApply = Reflect.apply;
      ${invokeIdent}.bind(runPendingHost);

      // Non-tail-recursive stack headroom probe so stack exhaustion ALWAYS throws VM-realm RangeError
      function probeStack(n) {
        if (n <= 0) return 0;
        return (probeStack(n - 1) + 1) | 0;
      }

      function wrapHostFn(rawHostFn) {
        return (...args) => {
          probeStack(256);
          const res = reflectApply(rawHostFn, undefined, args);
          if (
            res !== null &&
            typeof res === 'object' &&
            res.__opErr === true &&
            res.__opBrand === errBrand
          ) {
            throw new GError(typeof res.message === 'string' ? res.message : 'Host bridge error');
          }
          return res;
        };
      }

      function lerpRange(input, inRange, outRange, extrapolate) {
        if (!inRange || !outRange || inRange.length === 0 || outRange.length === 0) return input;
        const n = Math.min(inRange.length, outRange.length);
        if (n === 1) return outRange[0];
        let seg = 0;
        if (input <= inRange[0]) {
          if (extrapolate === 'clamp') return outRange[0];
          seg = 0;
        } else if (input >= inRange[n - 1]) {
          if (extrapolate === 'clamp') return outRange[n - 1];
          seg = n - 2;
        } else {
          for (let i = 0; i < n - 1; i++) {
            if (input >= inRange[i] && input <= inRange[i + 1]) { seg = i; break; }
          }
        }
        const inMin = inRange[seg];
        const inMax = inRange[seg + 1];
        const t = inMax === inMin ? 0 : (input - inMin) / (inMax - inMin);
        const o0 = outRange[seg];
        const o1 = outRange[seg + 1];
        if (typeof o0 === 'number' && typeof o1 === 'number') {
          return o0 + (o1 - o0) * t;
        }
        return t < 0.5 ? o0 : o1;
      }

      class AnimatedValue {
        constructor(initial) {
          this.$$openpeachAnimated = true;
          this._value = typeof initial === 'number' ? initial : 0;
          this._offset = 0;
          this._listeners = {};
          this._nextListenerId = 1;
        }
        __getValue() { return this._value + this._offset; }
        setValue(v) {
          this._value = typeof v === 'number' ? v : 0;
          const cur = this.__getValue();
          for (const k of Object.keys(this._listeners)) {
            try { this._listeners[k]({ value: cur }); } catch {}
          }
        }
        setOffset(o) { this._offset = typeof o === 'number' ? o : 0; }
        flattenOffset() { this._value += this._offset; this._offset = 0; }
        extractOffset() { this._offset += this._value; this._value = 0; }
        addListener(cb) {
          const id = String(this._nextListenerId++);
          if (typeof cb === 'function') this._listeners[id] = cb;
          return id;
        }
        removeListener(id) { delete this._listeners[String(id)]; }
        removeAllListeners() { this._listeners = {}; }
        stopAnimation(cb) { if (typeof cb === 'function') cb(this.__getValue()); }
        interpolate(config) {
          const parent = this;
          const cfg = config || {};
          return {
            $$openpeachAnimated: true,
            __getValue() {
              return lerpRange(parent.__getValue(), cfg.inputRange, cfg.outputRange, cfg.extrapolate || 'extend');
            },
          };
        }
      }

      class AnimatedValueXY {
        constructor(init) {
          this.$$openpeachAnimated = true;
          this.x = new AnimatedValue(init && typeof init.x === 'number' ? init.x : 0);
          this.y = new AnimatedValue(init && typeof init.y === 'number' ? init.y : 0);
        }
        setValue(v) {
          if (v && typeof v === 'object') {
            if (typeof v.x === 'number') this.x.setValue(v.x);
            if (typeof v.y === 'number') this.y.setValue(v.y);
          }
        }
        __getValue() { return { x: this.x.__getValue(), y: this.y.__getValue() }; }
        getLayout() { return { left: this.x, top: this.y }; }
        getTranslateTransform() { return [{ translateX: this.x }, { translateY: this.y }]; }
      }

      function makeCompositeAnim(target, config) {
        return {
          start(cb) {
            if (target && config && config.toValue !== undefined) {
              if (typeof target.setValue === 'function') {
                const tv = config.toValue;
                target.setValue(tv && typeof tv.__getValue === 'function' ? tv.__getValue() : tv);
              }
            }
            if (typeof cb === 'function') cb({ finished: true });
          },
          stop() {},
          reset() {},
        };
      }

      const Animated = Object.freeze({
        Value: AnimatedValue,
        ValueXY: AnimatedValueXY,
        View: 'View',
        Text: 'Text',
        Image: 'Image',
        ScrollView: 'ScrollView',
        FlatList: 'FlatList',
        createAnimatedComponent: (comp) => comp,
        timing: makeCompositeAnim,
        spring: makeCompositeAnim,
        decay: makeCompositeAnim,
        delay: () => ({ start(cb) { if (typeof cb === 'function') cb({ finished: true }); }, stop() {} }),
        sequence: (anims) => ({
          start(cb) {
            if (Array.isArray(anims)) {
              for (let i = 0; i < anims.length; i++) {
                if (anims[i] && typeof anims[i].start === 'function') anims[i].start();
              }
            }
            if (typeof cb === 'function') cb({ finished: true });
          },
          stop() {},
        }),
        parallel: (anims) => ({
          start(cb) {
            if (Array.isArray(anims)) {
              for (let i = 0; i < anims.length; i++) {
                if (anims[i] && typeof anims[i].start === 'function') anims[i].start();
              }
            }
            if (typeof cb === 'function') cb({ finished: true });
          },
          stop() {},
        }),
        stagger: (_ms, anims) => ({
          start(cb) {
            if (Array.isArray(anims)) {
              for (let i = 0; i < anims.length; i++) {
                if (anims[i] && typeof anims[i].start === 'function') anims[i].start();
              }
            }
            if (typeof cb === 'function') cb({ finished: true });
          },
          stop() {},
        }),
        loop: (anim) => ({
          start(cb) {
            if (anim && typeof anim.start === 'function') anim.start(cb);
            else if (typeof cb === 'function') cb({ finished: true });
          },
          stop() {},
        }),
        add: (a, b) => ({
          $$openpeachAnimated: true,
          __getValue: () => (a && a.__getValue ? a.__getValue() : Number(a) || 0) + (b && b.__getValue ? b.__getValue() : Number(b) || 0),
        }),
        subtract: (a, b) => ({
          $$openpeachAnimated: true,
          __getValue: () => (a && a.__getValue ? a.__getValue() : Number(a) || 0) - (b && b.__getValue ? b.__getValue() : Number(b) || 0),
        }),
        multiply: (a, b) => ({
          $$openpeachAnimated: true,
          __getValue: () => (a && a.__getValue ? a.__getValue() : Number(a) || 0) * (b && b.__getValue ? b.__getValue() : Number(b) || 0),
        }),
      });

      return {
        makePair: (a, b) => { const r = new GArray(2); r[0] = a; r[1] = b; return r; },
        makeArray: (items, len) => { const r = new GArray(len); for (let i = 0; i < len; i++) r[i] = items[i]; return r; },
        makeError: (msg) => new GError(typeof msg === 'string' ? msg : 'Sandbox error'),
        wrapHostFn,
        Animated,
      };
    })`,
    { filename: 'openpeach-sandbox-bootstrap.js' }
  ).runInContext(sandboxContext) as (
    runPendingHost: () => void,
    errBrand: object
  ) => {
    makePair: (a: unknown, b: unknown) => [unknown, unknown];
    makeArray: (items: readonly unknown[], len: number) => unknown[];
    makeError: (msg: string) => unknown;
    wrapHostFn: <T extends (...args: any[]) => any>(rawHostFn: T) => T;
    Animated: Record<string, unknown>;
  };

  const runPendingHost = () => {
    const current = pendingCall;
    pendingCall = null; // Consume immediately before invocation to block re-entrancy
    if (!current) return;
    try {
      pendingResult = current.fn(...current.args);
    } catch (err) {
      pendingHostError = err;
      hasPendingHostError = true;
    }
  };
  Object.setPrototypeOf(runPendingHost, null);

  const guestHelpers = bootstrapHelpers(runPendingHost, HOST_ERR_BRAND);
  const makeGuestPair = guestHelpers.makePair;
  const makeGuestArray = guestHelpers.makeArray;
  const makeGuestError = guestHelpers.makeError;
  const wrapGuestHostFn = guestHelpers.wrapHostFn;
  const Animated = guestHelpers.Animated;

  // Wrap EVERY host function exposed to guest code in a VM-realm shim that:
  // 1. Probes VM stack headroom before crossing to host (exhaustion -> VM-realm RangeError)
  // 2. Catches ALL host exceptions into a null-proto branded error envelope (zero-call fallback)
  // 3. Rethrows as a VM-realm Error inside the VM shim.
  const guardHostFn = <T extends (...args: any[]) => any>(fn: T): T => {
    const rawWrapped = ((...args: unknown[]) => {
      try {
        return fn(...args);
      } catch (err) {
        try {
          return Object.assign(Object.create(null), {
            __opErr: true,
            __opBrand: HOST_ERR_BRAND,
            message: safeErrorText(err),
          });
        } catch {
          return HOST_FN_FALLBACK_ERR;
        }
      }
    }) as unknown as T;
    Object.setPrototypeOf(rawWrapped, null);
    return wrapGuestHostFn(rawWrapped);
  };

  function flattenChildren(
    items: readonly unknown[],
    depth = 0,
    budget: { count: number } = { count: 0 }
  ): unknown[] {
    if (depth > MAX_FLATTEN_DEPTH) {
      throw new Error(`Maximum children nesting depth (${MAX_FLATTEN_DEPTH}) exceeded`);
    }
    const out: unknown[] = [];
    const len = items.length;
    if (len > Math.max(0, MAX_NODE_COUNT - budget.count)) {
      throw new Error(`Maximum children count (${MAX_NODE_COUNT}) exceeded`);
    }
    for (let i = 0; i < len; i++) {
      budget.count += 1;
      if (budget.count > MAX_NODE_COUNT) {
        throw new Error(`Maximum children count (${MAX_NODE_COUNT}) exceeded`);
      }
      const item = items[i];
      if (item === null || item === undefined || typeof item === 'boolean') continue;
      if (Array.isArray(item)) {
        const nested = flattenChildren(item, depth + 1, budget);
        for (let j = 0; j < nested.length; j++) {
          out.push(nested[j]);
        }
      } else {
        out.push(item);
      }
    }
    return out;
  }

  function sanitizePlainRecord(
    raw: unknown,
    budget: { count: number } = { count: 0 },
    maxKeys = MAX_NODE_COUNT
  ): Record<string, unknown> {
    const out: Record<string, unknown> = Object.create(null);
    if (!raw || typeof raw !== 'object') return out;
    const keys = Object.keys(raw as Record<string, unknown>);
    const remaining = Math.max(0, maxKeys - budget.count);
    if (keys.length > remaining) {
      throw new Error(`Maximum object property count (${maxKeys}) exceeded`);
    }
    budget.count += keys.length;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      if (DISALLOWED_STYLE_KEYS.has(key)) continue;
      out[key] = (raw as Record<string, unknown>)[key];
    }
    return out;
  }

  const createElement = guardHostFn(
    (
      type: string | ((props: Record<string, unknown>) => unknown),
      rawProps: Record<string, unknown> | null | undefined,
      ...rawChildren: unknown[]
    ): SandboxElement => {
      const props = sanitizePlainRecord(rawProps);
      const budget = { count: 0 };
      const hostChildren =
        rawChildren.length > 0
          ? flattenChildren(rawChildren, 0, budget)
          : props.children !== undefined
            ? flattenChildren(
                Array.isArray(props.children) ? props.children : [props.children],
                0,
                budget
              )
            : [];
      const guestChildren = makeGuestArray(hostChildren, hostChildren.length);
      if (hostChildren.length > 0) {
        props.children = hostChildren.length === 1 ? hostChildren[0] : guestChildren;
      }
      const el = Object.freeze(
        nullProto({
          $$openpeachElement: true as const,
          type,
          props,
          children: guestChildren,
        })
      );
      validElements.add(el);
      elementHostChildren.set(el, hostChildren);
      return el;
    }
  );

  const Fragment = guardHostFn((props: Record<string, unknown>) => props?.children ?? null);

  function useStateInternal<T>(
    initial: T | (() => T)
  ): { value: T; setState: (next: T | ((prev: T) => T)) => void } {
    const pathKey = activeHookPath;
    const idx = activeHookIndex++;
    let slots = hookStore.get(pathKey);
    if (!slots) {
      slots = [];
      hookStore.set(pathKey, slots);
    }
    if (idx >= slots.length) {
      slots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
    }
    const setState = guardHostFn((next: T | ((prev: T) => T)) => {
      const currentSlots = hookStore.get(pathKey) ?? [];
      const prev = currentSlots[idx] as T;
      currentSlots[idx] = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
      hookStore.set(pathKey, currentSlots);
    });
    return { value: slots[idx] as T, setState };
  }

  const useState = guardHostFn(
    <T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] => {
      const { value, setState } = useStateInternal(initial);
      return makeGuestPair(value, setState) as [T, (next: T | ((prev: T) => T)) => void];
    }
  );

  const useReducer = guardHostFn(
    <S, A>(
      reducer: (state: S, action: A) => S,
      initialArg: S,
      init?: (arg: S) => S
    ): [S, (action: A) => void] => {
      const { value, setState } = useStateInternal<S>(() =>
        init ? init(initialArg) : initialArg
      );
      const dispatch = guardHostFn((action: A) => {
        setState((prev) => reducer(prev, action));
      });
      return makeGuestPair(value, dispatch) as [S, (action: A) => void];
    }
  );

  const useRef = guardHostFn(<T>(initialValue: T): { current: T } => {
    const { value } = useStateInternal<{ current: T }>(() => nullProto({ current: initialValue }));
    return value;
  });

  const useMemo = guardHostFn(<T>(factory: () => T): T => factory());

  const useCallback = guardHostFn(
    <T extends (...args: never[]) => unknown>(fn: T): T => fn
  );

  const useEffect = guardHostFn((): void => {
    // No-op in deterministic synchronous evaluation
  });

  const createContext = guardHostFn(<T>(defaultValue: T) => {
    const Provider = guardHostFn((props: Record<string, unknown>) => props?.children ?? null);
    const ctx = Object.freeze(
      nullProto({
        _defaultValue: defaultValue,
        Provider,
      })
    );
    validContextProviders.set(Provider, ctx);
    contextValues.set(ctx, [defaultValue]);
    return ctx;
  });

  const useContext = guardHostFn(<T>(ctx: unknown): T => {
    if (ctx && typeof ctx === 'object') {
      const stack = contextValues.get(ctx);
      if (stack && stack.length > 0) return stack[stack.length - 1] as T;
      return (ctx as { _defaultValue?: T })._defaultValue as T;
    }
    return undefined as T;
  });

  const memo = guardHostFn(<T>(comp: T): T => comp);

  const forwardRef = guardHostFn(
    (render: (props: Record<string, unknown>, ref: unknown) => unknown) =>
      guardHostFn((props: Record<string, unknown>) => render(props, props?.ref ?? null))
  );

  const ReactApi = Object.freeze(
    nullProto({
      createElement,
      Fragment,
      useState,
      useReducer,
      useRef,
      useMemo,
      useCallback,
      useEffect,
      createContext,
      useContext,
      memo,
      forwardRef,
    })
  );

  // Primitive component tokens
  const View = 'View';
  const SafeAreaView = 'SafeAreaView';
  const Text = 'Text';
  const Button = 'Button';
  const TouchableOpacity = 'TouchableOpacity';
  const TouchableHighlight = 'TouchableOpacity';
  const TouchableWithoutFeedback = 'Pressable';
  const Pressable = 'Pressable';
  const TextInput = 'TextInput';
  const ScrollView = 'ScrollView';
  const FlatList = 'FlatList';
  const SectionList = 'SectionList';
  const Image = 'Image';
  const Switch = 'Switch';
  const Modal = 'Modal';
  const ActivityIndicator = 'ActivityIndicator';
  const StatusBar = 'StatusBar';
  const KeyboardAvoidingView = 'View';

  function flattenStyleInternal(
    style: unknown,
    depth = 0,
    budget: { count: number } = { count: 0 },
    maxBudget = MAX_NODE_COUNT
  ): Record<string, unknown> {
    if (depth > MAX_FLATTEN_DEPTH) return Object.create(null);
    budget.count += 1;
    if (budget.count > maxBudget) {
      throw new Error(`Maximum style entries (${maxBudget}) exceeded`);
    }
    if (!style) return Object.create(null);
    if (Array.isArray(style)) {
      const acc: Record<string, unknown> = Object.create(null);
      const len = style.length;
      if (len > Math.max(0, maxBudget - budget.count)) {
        throw new Error(`Maximum style entries (${maxBudget}) exceeded`);
      }
      for (let i = 0; i < len; i++) {
        Object.assign(acc, flattenStyleInternal(style[i], depth + 1, budget, maxBudget));
      }
      return acc;
    }
    if (typeof style === 'object') {
      const raw = sanitizePlainRecord(style, budget, maxBudget);
      const out: Record<string, unknown> = Object.create(null);
      const keys = Object.keys(raw);
      for (const key of keys) {
        const val = raw[key];
        if (key === 'transform' && Array.isArray(val)) {
          if (val.length > Math.max(0, maxBudget - budget.count)) {
            throw new Error(`Maximum style entries (${maxBudget}) exceeded`);
          }
          for (let t = 0; t < val.length; t++) {
            budget.count += 1;
            if (budget.count > maxBudget) {
              throw new Error(`Maximum style entries (${maxBudget}) exceeded`);
            }
            const entry = val[t];
            if (!entry || typeof entry !== 'object') continue;
            const rec = sanitizePlainRecord(entry, budget, maxBudget);
            const tKeys = Object.keys(rec);
            if (tKeys.length > Math.max(0, maxBudget - budget.count)) {
              throw new Error(`Maximum style entries (${maxBudget}) exceeded`);
            }
            for (const tk of tKeys) {
              budget.count += 1;
              if (budget.count > maxBudget) {
                throw new Error(`Maximum style entries (${maxBudget}) exceeded`);
              }
              const unwrapped = unwrapAnimatedScalar(rec[tk]);
              if (typeof unwrapped === 'number' && Number.isFinite(unwrapped)) {
                out[tk] = unwrapped;
              } else if (tk === 'rotate' && typeof unwrapped === 'string') {
                const deg = Number.parseFloat(unwrapped);
                if (Number.isFinite(deg)) out.rotate = deg;
              }
            }
          }
        } else {
          out[key] = unwrapAnimatedScalar(val);
        }
      }
      return out;
    }
    return Object.create(null);
  }

  const flattenStyle = guardHostFn((style: unknown): Record<string, unknown> =>
    flattenStyleInternal(style, 0, { count: 0 }, MAX_NODE_COUNT)
  );

  const absoluteFillObject = Object.freeze(
    nullProto({ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 })
  );

  const StyleSheet = Object.freeze(
    nullProto({
      create: guardHostFn(<T extends Record<string, unknown>>(styles: T): T => styles),
      flatten: flattenStyle,
      compose: guardHostFn((s1: unknown, s2: unknown) => makeGuestArray([s1, s2], 2)),
      hairlineWidth: 1,
      absoluteFillObject,
      absoluteFill: absoluteFillObject,
    })
  );

  const Platform = Object.freeze(
    nullProto({
      OS: 'android' as const,
      Version: 35,
      select: guardHostFn(
        <T>(spec: { android?: T; native?: T; default?: T }): T | undefined =>
          spec?.android ?? spec?.native ?? spec?.default
      ),
    })
  );

  const Dimensions = Object.freeze(
    nullProto({
      get: guardHostFn((_dim: 'window' | 'screen') =>
        nullProto({
          width: viewport.width,
          height: viewport.height,
          scale: 2.625,
          fontScale: 1,
        })
      ),
    })
  );

  const AppRegistry = Object.freeze(
    nullProto({
      registerComponent: guardHostFn((appKey: string, componentProvider: () => unknown): string => {
        if (typeof appKey === 'string' && typeof componentProvider === 'function') {
          registeredComponents.set(appKey, componentProvider);
        }
        return appKey;
      }),
      getAppKeys: guardHostFn((): string[] => {
        const keys = Array.from(registeredComponents.keys());
        return makeGuestArray(keys, keys.length) as string[];
      }),
    })
  );

  const logWithLevel = (level: string, args: unknown[]) => {
    if (consoleLogs.length >= MAX_CONSOLE_LOGS) return;
    const parts: string[] = [];
    for (let i = 0; i < args.length; i++) {
      parts.push(safeFormatValue(args[i]));
    }
    const line = `[${level}] ${parts.join(' ')}`;
    consoleLogs.push(
      line.length > MAX_LOG_ENTRY_LENGTH ? `${line.slice(0, MAX_LOG_ENTRY_LENGTH)}…` : line
    );
  };

  const sandboxModule: { exports: Record<string, unknown> } = nullProto({
    exports: Object.create(null) as Record<string, unknown>,
  });

  const sandboxConsole = Object.freeze(
    nullProto({
      log: guardHostFn((...args: unknown[]) => logWithLevel('log', args)),
      info: guardHostFn((...args: unknown[]) => logWithLevel('info', args)),
      warn: guardHostFn((...args: unknown[]) => logWithLevel('warn', args)),
      error: guardHostFn((...args: unknown[]) => logWithLevel('error', args)),
    })
  );

  const ReactNativeApi = Object.freeze(
    nullProto({
      View,
      SafeAreaView,
      Text,
      Button,
      TouchableOpacity,
      TouchableHighlight,
      TouchableWithoutFeedback,
      Pressable,
      TextInput,
      ScrollView,
      FlatList,
      SectionList,
      Image,
      Switch,
      Modal,
      ActivityIndicator,
      StatusBar,
      KeyboardAvoidingView,
      StyleSheet,
      Platform,
      Dimensions,
      AppRegistry,
      Animated,
    })
  );

  const sandboxRequire = guardHostFn((modName: string): unknown => {
    if (modName === 'react') return ReactApi;
    if (modName === 'react-native') return ReactNativeApi;
    throw new Error(
      `Module "${safeFormatValue(modName)}" is not available in the OpenPeach APK sandbox.`
    );
  });

  Object.assign(sandboxGlobal, {
    React: ReactApi,
    View,
    SafeAreaView,
    Text,
    Button,
    TouchableOpacity,
    TouchableHighlight,
    TouchableWithoutFeedback,
    Pressable,
    TextInput,
    ScrollView,
    FlatList,
    SectionList,
    Image,
    Switch,
    Modal,
    ActivityIndicator,
    StatusBar,
    KeyboardAvoidingView,
    StyleSheet,
    Platform,
    Dimensions,
    AppRegistry,
    Animated,
    require: sandboxRequire,
    module: sandboxModule,
    exports: sandboxModule.exports,
    __DEV__: true,
    console: sandboxConsole,
    setTimeout: guardHostFn(() => 0),
    clearTimeout: guardHostFn(() => {}),
  });
  sandboxGlobal.global = sandboxGlobal;
  sandboxGlobal.globalThis = sandboxGlobal;

  const guardedInvokeScript = new vm.Script(`${invokeIdent}.run();`, {
    filename: 'openpeach-sandbox-invoke.js',
  });

  function invokeGuarded(
    fn: (...args: unknown[]) => unknown,
    args: unknown[],
    timeoutMs: number
  ): unknown {
    const prevCall = pendingCall;
    const prevResult = pendingResult;
    const prevErr = pendingHostError;
    const prevHasErr = hasPendingHostError;
    pendingCall = { fn, args };
    pendingResult = undefined;
    pendingHostError = null;
    hasPendingHostError = false;
    try {
      guardedInvokeScript.runInContext(sandboxContext, { timeout: timeoutMs });
      if (hasPendingHostError) {
        throw pendingHostError;
      }
      return pendingResult;
    } finally {
      pendingCall = prevCall;
      pendingResult = prevResult;
      pendingHostError = prevErr;
      hasPendingHostError = prevHasErr;
    }
  }

  function renderOptionalComponentSlot(
    slot: unknown,
    slotPath: string,
    scrollOffsets: Map<string, number>,
    textOverrides: Map<string, string>,
    depth: number,
    counter: { count: number },
    styleBudget: { count: number }
  ): SceneNodeInput | null {
    if (!slot) return null;
    if (typeof slot === 'function') {
      const el = createElement(slot as (props: Record<string, unknown>) => unknown, nullProto({}));
      return toSceneNodeInput(el, slotPath, scrollOffsets, textOverrides, depth + 1, counter, styleBudget);
    }
    return toSceneNodeInput(slot, slotPath, scrollOffsets, textOverrides, depth + 1, counter, styleBudget);
  }

  function collectTextChildren(
    children: readonly unknown[],
    depth = 0,
    counter: { count: number } = { count: 0 }
  ): string {
    if (depth > MAX_FLATTEN_DEPTH) return '';
    const len = children.length;
    if (len > Math.max(0, MAX_NODE_COUNT - counter.count)) {
      throw new Error(`RN scene tree exceeded maximum node count (${MAX_NODE_COUNT})`);
    }
    const parts: string[] = [];
    for (let i = 0; i < len; i++) {
      counter.count += 1;
      if (counter.count > MAX_NODE_COUNT) {
        throw new Error(`RN scene tree exceeded maximum node count (${MAX_NODE_COUNT})`);
      }
      const ch = children[i];
      if (typeof ch === 'string' || typeof ch === 'number') {
        parts.push(String(ch));
      } else if (Array.isArray(ch)) {
        parts.push(collectTextChildren(ch, depth + 1, counter));
      } else if (ch && typeof ch === 'object' && validElements.has(ch)) {
        const el = ch as SandboxElement;
        if (el.type === 'Text') {
          const nested = elementHostChildren.get(ch) ?? [];
          parts.push(collectTextChildren(nested, depth + 1, counter));
        }
      }
    }
    return parts.join('');
  }

  function normalizeResizeMode(mode: unknown): 'cover' | 'contain' | 'fill' {
    switch (mode) {
      case 'contain':
      case 'center':
        return 'contain';
      case 'stretch':
      case 'fill':
        return 'fill';
      case 'cover':
      default:
        return 'cover';
    }
  }

  function toSceneNodeInput(
    node: unknown,
    pathKey: string,
    scrollOffsets: Map<string, number>,
    textOverrides: Map<string, string>,
    depth = 0,
    counter: { count: number } = { count: 0 },
    styleBudget: { count: number } = { count: 0 }
  ): SceneNodeInput | null {
    if (depth > MAX_TREE_DEPTH) {
      throw new Error(`RN scene tree exceeded maximum depth (${MAX_TREE_DEPTH})`);
    }
    counter.count += 1;
    if (counter.count > MAX_NODE_COUNT) {
      throw new Error(`RN scene tree exceeded maximum node count (${MAX_NODE_COUNT})`);
    }
    if (node === null || node === undefined || typeof node === 'boolean') return null;

    if (typeof node === 'string' || typeof node === 'number') {
      return {
        type: 'Text',
        text: String(node),
        style: { fontSize: 16, color: '#111827' },
      };
    }

    if (Array.isArray(node)) {
      const children: SceneNodeInput[] = [];
      const len = node.length;
      if (len > Math.max(0, MAX_NODE_COUNT - counter.count)) {
        throw new Error(`RN scene tree exceeded maximum node count (${MAX_NODE_COUNT})`);
      }
      for (let idx = 0; idx < len; idx++) {
        const mapped = toSceneNodeInput(
          node[idx],
          `${pathKey}.${idx}`,
          scrollOffsets,
          textOverrides,
          depth + 1,
          counter,
          styleBudget
        );
        if (mapped !== null) children.push(mapped);
      }
      return {
        type: 'View',
        style: { flexDirection: 'column' },
        children,
      };
    }

    if (typeof node !== 'object') return null;

    const isAuthenticElement = validElements.has(node);
    const candidate = node as Partial<SandboxElement> & Record<string, unknown>;

    // Function component element (only authentic host-constructed elements)
    if (isAuthenticElement && typeof candidate.type === 'function') {
      const ctxObj = validContextProviders.get(candidate.type);
      const safeProps: Record<string, unknown> =
        candidate.props && typeof candidate.props === 'object'
          ? (candidate.props as Record<string, unknown>)
          : nullProto({});
      if (ctxObj) {
        const stack = contextValues.get(ctxObj) ?? [];
        stack.push(safeProps.value);
        contextValues.set(ctxObj, stack);
        try {
          const rendered = candidate.type(safeProps);
          return toSceneNodeInput(
            rendered,
            `${pathKey}.ctx`,
            scrollOffsets,
            textOverrides,
            depth + 1,
            counter,
            styleBudget
          );
        } finally {
          stack.pop();
        }
      }

      const prevPath = activeHookPath;
      const prevIdx = activeHookIndex;
      activeHookPath = pathKey;
      activeHookIndex = 0;
      try {
        const rendered = candidate.type(safeProps);
        return toSceneNodeInput(
          rendered,
          `${pathKey}.r`,
          scrollOffsets,
          textOverrides,
          depth + 1,
          counter,
          styleBudget
        );
      } finally {
        activeHookPath = prevPath;
        activeHookIndex = prevIdx;
      }
    }

    // Host element (authentic SandboxElement or plain SceneNodeInput-shaped object)
    const rawType = typeof candidate.type === 'string' ? candidate.type : 'View';
    const props = (
      isAuthenticElement
        ? candidate.props ?? nullProto({})
        : sanitizePlainRecord(candidate, styleBudget, MAX_STYLE_BUDGET)
    ) as Record<string, unknown>;
    const rawChildren: unknown[] = isAuthenticElement
      ? elementHostChildren.get(node) ?? []
      : Array.isArray(candidate.children)
        ? candidate.children
        : [];

    if (rawType === 'StatusBar') return null;

    if (rawType === 'Modal' && props.visible === false) {
      return null;
    }

    const rawStyleProp =
      rawType === 'Pressable' && typeof props.style === 'function'
        ? (props.style as (state: Record<string, unknown>) => unknown)(nullProto({ pressed: false }))
        : props.style;
    const flatStyle = flattenStyleInternal(rawStyleProp, 0, styleBudget, MAX_STYLE_BUDGET);
    const testID = typeof props.testID === 'string' ? props.testID : undefined;
    const accessibilityLabel =
      typeof props.accessibilityLabel === 'string' ? props.accessibilityLabel : undefined;
    const disabled = props.disabled === true;
    const onPress =
      !disabled && typeof props.onPress === 'function' ? (props.onPress as () => void) : undefined;
    const onChangeText =
      typeof props.onChangeText === 'function'
        ? (props.onChangeText as (value: string) => void)
        : undefined;
    const onScroll =
      typeof props.onScroll === 'function' ? (props.onScroll as (dy: number) => void) : undefined;

    if (rawType === 'Button') {
      const title = typeof props.title === 'string' ? props.title : 'Button';
      const bg = typeof props.color === 'string' ? props.color : '#2563EB';
      return {
        type: 'Button',
        testID,
        text: title,
        accessibilityRole: 'button',
        accessibilityLabel: accessibilityLabel ?? title,
        onPress,
        style: {
          backgroundColor: bg,
          paddingVertical: 12,
          paddingHorizontal: 16,
          borderRadius: 8,
          minHeight: 44,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: disabled ? 0.5 : 1,
          ...flatStyle,
        },
        children: [
          {
            type: 'Text',
            text: title,
            style: { color: '#FFFFFF', fontSize: 16, fontWeight: '600' },
          },
        ],
      };
    }

    if (rawType === 'Switch') {
      const checked = Boolean(props.value);
      const onValueChange =
        !disabled && typeof props.onValueChange === 'function'
          ? (props.onValueChange as (next: boolean) => void)
          : undefined;
      return {
        type: 'Switch',
        testID,
        text: checked ? 'true' : 'false',
        accessibilityRole: 'switch',
        accessibilityLabel: accessibilityLabel ?? (checked ? 'On' : 'Off'),
        props: { value: checked, checked, disabled },
        onPress: onValueChange ? () => onValueChange(!checked) : undefined,
        style: {
          width: 52,
          height: 32,
          borderRadius: 16,
          backgroundColor: checked ? '#2563EB' : '#CBD5E1',
          opacity: disabled ? 0.5 : 1,
          ...flatStyle,
        },
      };
    }

    if (rawType === 'ActivityIndicator') {
      const color = typeof props.color === 'string' ? props.color : '#2563EB';
      const sz = props.size === 'large' ? 36 : typeof props.size === 'number' ? props.size : 24;
      return {
        type: 'View',
        testID,
        accessibilityRole: 'progressbar',
        accessibilityLabel: accessibilityLabel ?? 'Loading',
        props: { animating: props.animating !== false },
        style: {
          width: sz,
          height: sz,
          borderRadius: sz / 2,
          borderWidth: 3,
          borderColor: color,
          ...flatStyle,
        },
      };
    }

    if (rawType === 'Image') {
      let sourceRef = '';
      if (typeof props.source === 'string') {
        sourceRef = props.source;
      } else if (props.source && typeof props.source === 'object') {
        const sObj = sanitizePlainRecord(props.source, styleBudget, MAX_STYLE_BUDGET);
        if (typeof sObj.uri === 'string') sourceRef = sObj.uri;
        else if (typeof sObj.name === 'string') sourceRef = sObj.name;
      }
      const apkEntry = sourceRef ? resolveApkAssetEntry(metadata.apkEntries, sourceRef) : null;
      const contentMode = normalizeResizeMode(props.resizeMode ?? flatStyle.resizeMode);
      return {
        type: 'Image',
        testID,
        imagePath: apkEntry ? apkEntry.name : undefined,
        imageBytes: apkEntry ? apkEntry.data : undefined,
        imageBase64: apkEntry ? Buffer.from(apkEntry.data).toString('base64') : undefined,
        contentMode,
        accessibilityRole: 'image',
        accessibilityLabel,
        props: apkEntry
          ? {
              resolvedApkAsset: apkEntry.name,
              assetMimeType: detectApkAssetMimeType(apkEntry.data, apkEntry.name),
            }
          : sourceRef
            ? { sourceUri: sourceRef }
            : undefined,
        style: {
          width: 48,
          height: 48,
          ...flatStyle,
        },
      };
    }

    if (rawType === 'TextInput') {
      const controlled =
        props.value !== undefined && props.value !== null
          ? safeFormatValue(props.value)
          : testID && textOverrides.has(testID)
            ? textOverrides.get(testID)!
            : typeof props.defaultValue === 'string'
              ? props.defaultValue
              : '';
      const placeholder = typeof props.placeholder === 'string' ? props.placeholder : undefined;
      return {
        type: 'TextInput',
        testID,
        text: controlled,
        placeholder,
        editable: props.editable !== false,
        accessibilityRole: 'textbox',
        accessibilityLabel: accessibilityLabel ?? placeholder,
        onChangeText,
        style: {
          backgroundColor: '#F3F4F6',
          borderRadius: 8,
          paddingVertical: 10,
          paddingHorizontal: 12,
          minHeight: 44,
          fontSize: 16,
          color: '#111827',
          ...flatStyle,
        },
      };
    }

    if (rawType === 'Text') {
      const textParts: string[] = [];
      if (typeof props.text === 'string') {
        textParts.push(props.text);
      }
      const nested = collectTextChildren(rawChildren, 0, counter);
      if (nested) textParts.push(nested);
      const textVal = textParts.join('');
      return {
        type: 'Text',
        testID,
        text: textVal,
        accessibilityRole: 'text',
        accessibilityLabel: accessibilityLabel ?? textVal,
        onPress,
        style: {
          fontSize: 16,
          color: '#111827',
          ...flatStyle,
        },
      };
    }

    if (rawType === 'FlatList') {
      const scrollKey = testID ?? pathKey;
      const offset = scrollOffsets.get(scrollKey) ?? 0;
      const horizontal = props.horizontal === true;
      const listChildren: SceneNodeInput[] = [];
      const header = renderOptionalComponentSlot(
        props.ListHeaderComponent,
        `${pathKey}.hdr`,
        scrollOffsets,
        textOverrides,
        depth,
        counter,
        styleBudget
      );
      if (header) listChildren.push(header);

      const data = Array.isArray(props.data) ? props.data : [];
      const renderItem = typeof props.renderItem === 'function'
        ? (props.renderItem as (info: Record<string, unknown>) => unknown)
        : null;

      if (data.length === 0) {
        const empty = renderOptionalComponentSlot(
          props.ListEmptyComponent,
          `${pathKey}.empty`,
          scrollOffsets,
          textOverrides,
          depth,
          counter,
          styleBudget
        );
        if (empty) listChildren.push(empty);
      } else if (renderItem) {
        const remaining = Math.max(0, MAX_NODE_COUNT - counter.count);
        if (data.length > remaining) {
          throw new Error(`RN scene tree exceeded maximum node count (${MAX_NODE_COUNT})`);
        }
        const itemCount = Math.min(data.length, remaining);
        for (let i = 0; i < itemCount; i++) {
          counter.count += 1;
          if (counter.count > MAX_NODE_COUNT) {
            throw new Error(`RN scene tree exceeded maximum node count (${MAX_NODE_COUNT})`);
          }
          if (i > 0 && props.ItemSeparatorComponent) {
            const sep = renderOptionalComponentSlot(
              props.ItemSeparatorComponent,
              `${pathKey}.sep.${i}`,
              scrollOffsets,
              textOverrides,
              depth,
              counter,
              styleBudget
            );
            if (sep) listChildren.push(sep);
          }
          const rendered = renderItem(nullProto({ item: data[i], index: i }));
          const mapped = toSceneNodeInput(
            rendered,
            `${pathKey}.item.${i}`,
            scrollOffsets,
            textOverrides,
            depth + 1,
            counter,
            styleBudget
          );
          if (mapped !== null) listChildren.push(mapped);
        }
      }

      const footer = renderOptionalComponentSlot(
        props.ListFooterComponent,
        `${pathKey}.ftr`,
        scrollOffsets,
        textOverrides,
        depth,
        counter,
        styleBudget
      );
      if (footer) listChildren.push(footer);

      const contentStyle = flattenStyleInternal(props.contentContainerStyle, 0, styleBudget, MAX_STYLE_BUDGET);
      return {
        type: 'ScrollView',
        testID,
        accessibilityRole: 'list',
        accessibilityLabel,
        props: { __scrollKey: scrollKey, component: 'FlatList', horizontal, itemCount: data.length },
        scrollOffset: offset,
        onScroll,
        style: {
          flex: 1,
          flexDirection: horizontal ? 'row' : 'column',
          ...contentStyle,
          ...flatStyle,
        },
        children: listChildren,
      };
    }

    if (rawType === 'SectionList') {
      const scrollKey = testID ?? pathKey;
      const offset = scrollOffsets.get(scrollKey) ?? 0;
      const listChildren: SceneNodeInput[] = [];
      const header = renderOptionalComponentSlot(
        props.ListHeaderComponent,
        `${pathKey}.hdr`,
        scrollOffsets,
        textOverrides,
        depth,
        counter,
        styleBudget
      );
      if (header) listChildren.push(header);

      const sections = Array.isArray(props.sections) ? props.sections : [];
      const defaultRenderItem =
        typeof props.renderItem === 'function'
          ? (props.renderItem as (info: Record<string, unknown>) => unknown)
          : null;
      const renderSectionHeader =
        typeof props.renderSectionHeader === 'function'
          ? (props.renderSectionHeader as (info: Record<string, unknown>) => unknown)
          : null;
      const renderSectionFooter =
        typeof props.renderSectionFooter === 'function'
          ? (props.renderSectionFooter as (info: Record<string, unknown>) => unknown)
          : null;

      if (sections.length === 0) {
        const empty = renderOptionalComponentSlot(
          props.ListEmptyComponent,
          `${pathKey}.empty`,
          scrollOffsets,
          textOverrides,
          depth,
          counter,
          styleBudget
        );
        if (empty) listChildren.push(empty);
      } else {
        const secRemaining = Math.max(0, MAX_NODE_COUNT - counter.count);
        if (sections.length > secRemaining) {
          throw new Error(`RN scene tree exceeded maximum node count (${MAX_NODE_COUNT})`);
        }
        const secLimit = Math.min(sections.length, secRemaining);
        for (let s = 0; s < secLimit; s++) {
          counter.count += 1;
          if (counter.count > MAX_NODE_COUNT) {
            throw new Error(`RN scene tree exceeded maximum node count (${MAX_NODE_COUNT})`);
          }
          const sec = sections[s];
          if (!sec || typeof sec !== 'object') continue;
          const secObj = sanitizePlainRecord(sec, styleBudget, MAX_STYLE_BUDGET);
          if (renderSectionHeader) {
            const hdrEl = renderSectionHeader(nullProto({ section: secObj }));
            const mappedHdr = toSceneNodeInput(
              hdrEl,
              `${pathKey}.sec.${s}.hdr`,
              scrollOffsets,
              textOverrides,
              depth + 1,
              counter,
              styleBudget
            );
            if (mappedHdr) listChildren.push(mappedHdr);
          }
          const secData = Array.isArray(secObj.data) ? secObj.data : [];
          const itemFn =
            typeof secObj.renderItem === 'function'
              ? (secObj.renderItem as (info: Record<string, unknown>) => unknown)
              : defaultRenderItem;
          if (itemFn) {
            const itemRemaining = Math.max(0, MAX_NODE_COUNT - counter.count);
            if (secData.length > itemRemaining) {
              throw new Error(`RN scene tree exceeded maximum node count (${MAX_NODE_COUNT})`);
            }
            const itemLimit = Math.min(secData.length, itemRemaining);
            for (let i = 0; i < itemLimit; i++) {
              counter.count += 1;
              if (counter.count > MAX_NODE_COUNT) {
                throw new Error(`RN scene tree exceeded maximum node count (${MAX_NODE_COUNT})`);
              }
              const itemEl = itemFn(nullProto({ item: secData[i], index: i, section: secObj }));
              const mappedItem = toSceneNodeInput(
                itemEl,
                `${pathKey}.sec.${s}.item.${i}`,
                scrollOffsets,
                textOverrides,
                depth + 1,
                counter,
                styleBudget
              );
              if (mappedItem) listChildren.push(mappedItem);
            }
          }
          if (renderSectionFooter) {
            const ftrEl = renderSectionFooter(nullProto({ section: secObj }));
            const mappedFtr = toSceneNodeInput(
              ftrEl,
              `${pathKey}.sec.${s}.ftr`,
              scrollOffsets,
              textOverrides,
              depth + 1,
              counter,
              styleBudget
            );
            if (mappedFtr) listChildren.push(mappedFtr);
          }
        }
      }

      const footer = renderOptionalComponentSlot(
        props.ListFooterComponent,
        `${pathKey}.ftr`,
        scrollOffsets,
        textOverrides,
        depth,
        counter,
        styleBudget
      );
      if (footer) listChildren.push(footer);

      const contentStyle = flattenStyleInternal(props.contentContainerStyle, 0, styleBudget, MAX_STYLE_BUDGET);
      return {
        type: 'ScrollView',
        testID,
        accessibilityRole: 'list',
        accessibilityLabel,
        props: { __scrollKey: scrollKey, component: 'SectionList', sectionCount: sections.length },
        scrollOffset: offset,
        onScroll,
        style: {
          flex: 1,
          flexDirection: 'column',
          ...contentStyle,
          ...flatStyle,
        },
        children: listChildren,
      };
    }

    // Handle Pressable render-prop children: `children: ({ pressed }) => element`
    const effectiveRawChildren: unknown[] =
      rawType === 'Pressable' &&
      rawChildren.length === 1 &&
      typeof rawChildren[0] === 'function'
        ? [(rawChildren[0] as (state: Record<string, unknown>) => unknown)(nullProto({ pressed: false }))]
        : rawChildren;

    const mappedChildren: SceneNodeInput[] = [];
    if (effectiveRawChildren.length > Math.max(0, MAX_NODE_COUNT - counter.count)) {
      throw new Error(`RN scene tree exceeded maximum node count (${MAX_NODE_COUNT})`);
    }
    for (let idx = 0; idx < effectiveRawChildren.length; idx++) {
      const mapped = toSceneNodeInput(
        effectiveRawChildren[idx],
        `${pathKey}.${idx}`,
        scrollOffsets,
        textOverrides,
        depth + 1,
        counter,
        styleBudget
      );
      if (mapped !== null) mappedChildren.push(mapped);
    }

    if (rawType === 'ScrollView') {
      const scrollKey = testID ?? pathKey;
      const offset = scrollOffsets.get(scrollKey) ?? 0;
      const horizontal = props.horizontal === true;
      const contentStyle = flattenStyleInternal(props.contentContainerStyle, 0, styleBudget, MAX_STYLE_BUDGET);
      return {
        type: 'ScrollView',
        testID,
        props: { __scrollKey: scrollKey, horizontal },
        accessibilityLabel,
        scrollOffset: offset,
        onScroll,
        style: {
          flex: 1,
          flexDirection: horizontal ? 'row' : 'column',
          ...contentStyle,
          ...flatStyle,
        },
        children: mappedChildren,
      };
    }

    if (rawType === 'Modal') {
      const transparent = props.transparent === true;
      return {
        type: 'View',
        testID,
        overlayRole: 'modal',
        trapsHitTest: true,
        accessibilityRole: 'dialog',
        accessibilityLabel,
        props: {
          component: 'Modal',
          visible: true,
          transparent,
        },
        style: {
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          flexDirection: 'column',
          backgroundColor: transparent ? 'rgba(0, 0, 0, 0.45)' : '#FFFFFF',
          ...flatStyle,
        },
        children: mappedChildren,
      };
    }

    if (rawType === 'SafeAreaView') {
      return {
        type: 'View',
        testID,
        accessibilityLabel,
        props: { component: 'SafeAreaView' },
        style: {
          flex: 1,
          flexDirection: 'column',
          paddingTop: metadata.safeArea.top,
          paddingBottom: metadata.safeArea.bottom,
          ...flatStyle,
        },
        children: mappedChildren,
      };
    }

    const isTouchable = rawType === 'TouchableOpacity' || rawType === 'Pressable';
    return {
      type: isTouchable ? 'Button' : rawType,
      testID,
      accessibilityRole: isTouchable ? 'button' : undefined,
      accessibilityLabel,
      onPress,
      style: {
        flexDirection: 'column',
        ...(isTouchable
          ? {
              minHeight: 40,
              paddingVertical: 10,
              paddingHorizontal: 14,
              borderRadius: 8,
              backgroundColor: '#1D4ED8',
              ...(disabled ? { opacity: 0.5 } : {}),
            }
          : {}),
        ...flatStyle,
      },
      children: mappedChildren,
    };
  }

  return {
    registeredComponents,
    consoleLogs,
    invokeGuarded,
    evalBundle(source: string, timeoutMs: number): void {
      const scriptOptions = {
        filename: 'assets/index.android.bundle',
        importModuleDynamically: () => {
          throw makeGuestError('Dynamic import is disabled in the OpenPeach APK sandbox.');
        },
      } as vm.ScriptOptions;
      const script = new vm.Script(source, scriptOptions);
      script.runInContext(sandboxContext, { timeout: timeoutMs });
    },
    renderRegisteredRoot(
      scrollOffsets: Map<string, number>,
      textOverrides: Map<string, string>
    ): SceneNodeInput {
      let rootElement: unknown = null;
      const firstProvider = registeredComponents.values().next().value as
        | (() => unknown)
        | undefined;
      if (firstProvider) {
        const compOrEl = firstProvider();
        if (typeof compOrEl === 'function') {
          rootElement = createElement(
            compOrEl as (props: Record<string, unknown>) => unknown,
            nullProto({})
          );
        } else {
          rootElement = compOrEl;
        }
      } else if (
        sandboxModule.exports &&
        typeof sandboxModule.exports === 'object' &&
        typeof sandboxModule.exports.default === 'function'
      ) {
        rootElement = createElement(
          sandboxModule.exports.default as (props: Record<string, unknown>) => unknown,
          nullProto({})
        );
      }

      const converted = rootElement
        ? toSceneNodeInput(rootElement, 'app-root', scrollOffsets, textOverrides)
        : null;

      if (converted) {
        return {
          type: 'View',
          testID: 'apk-root',
          style: {
            width: viewport.width,
            height: viewport.height,
            backgroundColor: '#FFFFFF',
            flexDirection: 'column',
          },
          children: [converted],
        };
      }

      return {
        type: 'View',
        testID: 'apk-root',
        style: {
          width: viewport.width,
          height: viewport.height,
          backgroundColor: '#F8FAFC',
          padding: 20,
          flexDirection: 'column',
        },
        children: [
          {
            type: 'Text',
            testID: 'apk-package-name',
            text: metadata.packageName ?? 'unknown.apk',
            style: { fontSize: 18, fontWeight: '600', color: '#0F172A' },
          },
          {
            type: 'Text',
            testID: 'apk-launch-activity',
            text: metadata.launchActivity ?? '.MainActivity',
            style: { fontSize: 14, color: '#475569' },
          },
        ],
      };
    },
  };
}

// ============================================================================
// SceneNode Helpers (Lookup, Color Parsing, OPCM Encoding)
// ============================================================================

function parseCssColorToArgb(color: unknown): number {
  if (typeof color !== 'string') return 0;
  const s = color.trim().toLowerCase();
  if (!s || s === 'transparent') return 0;

  const named: Record<string, number> = Object.assign(Object.create(null), {
    white: 0xffffffff,
    black: 0xff000000,
    red: 0xffff0000,
    green: 0xff008000,
    blue: 0xff0000ff,
    gray: 0xff808080,
    grey: 0xff808080,
  });
  if (Object.hasOwn(named, s)) return named[s]!;

  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      const r = Number.parseInt(hex[0]! + hex[0]!, 16);
      const g = Number.parseInt(hex[1]! + hex[1]!, 16);
      const b = Number.parseInt(hex[2]! + hex[2]!, 16);
      return ((0xff << 24) | (r << 16) | (g << 8) | b) >>> 0;
    }
    if (hex.length === 6) {
      const rgb = Number.parseInt(hex, 16);
      return ((0xff << 24) | (rgb & 0xffffff)) >>> 0;
    }
    if (hex.length === 8) {
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      const a = Number.parseInt(hex.slice(6, 8), 16);
      return ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
    }
  }

  const rgbaMatch = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(s);
  if (rgbaMatch) {
    const r = Math.min(255, Number(rgbaMatch[1]));
    const g = Math.min(255, Number(rgbaMatch[2]));
    const b = Math.min(255, Number(rgbaMatch[3]));
    const a = rgbaMatch[4] !== undefined ? Math.round(Math.min(1, Number(rgbaMatch[4])) * 255) : 255;
    return ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
  }

  return 0;
}

function parseFontWeightNumber(fw: unknown): number {
  if (typeof fw === 'number' && Number.isFinite(fw)) return fw;
  if (typeof fw === 'string') {
    if (fw === 'bold') return 700;
    if (fw === 'normal') return 400;
    const n = Number.parseFloat(fw);
    if (Number.isFinite(n)) return n;
  }
  return 400;
}

function collectSceneComposeNodes(root: SceneNode): ComposeWasmNode[] {
  const out: ComposeWasmNode[] = [];
  let nextId = 1;

  const visit = (node: SceneNode) => {
    const bg = parseCssColorToArgb(node.style?.backgroundColor);
    const borderColor = parseCssColorToArgb(node.style?.borderColor);
    const borderWidth = typeof node.style?.borderWidth === 'number' ? node.style.borderWidth : 0;
    const cornerRadius = typeof node.style?.borderRadius === 'number' ? node.style.borderRadius : 0;
    const opacity = typeof node.style?.opacity === 'number' ? node.style.opacity : 1;
    const clipsToBounds = node.style?.overflow === 'hidden';
    const isImage = node.type === 'Image' && (Boolean(node.imagePath) || Boolean(node.imageBytes));
    const isText = node.type === 'Text' && typeof node.text === 'string' && node.text.length > 0;
    const textColor = isText ? parseCssColorToArgb(node.style?.color) || 0xff111827 : 0;

    if (
      node.modelRect.width > 0 &&
      node.modelRect.height > 0 &&
      (bg !== 0 || isText || isImage || borderWidth > 0)
    ) {
      out.push({
        id: nextId++,
        x: node.modelRect.x,
        y: node.modelRect.y,
        width: node.modelRect.width,
        height: node.modelRect.height,
        argbColor: bg,
        text: isText ? node.text! : null,
        fontSize: typeof node.style?.fontSize === 'number' ? node.style.fontSize : 16,
        fontWeight: parseFontWeightNumber(node.style?.fontWeight),
        fontFamily: typeof node.style?.fontFamily === 'string' ? node.style.fontFamily : '',
        textColor,
        textAlign: node.style?.textAlign,
        lineHeight: typeof node.style?.lineHeight === 'number' ? node.style.lineHeight : 0,
        imageUri: isImage ? node.imagePath ?? null : null,
        imageBytes: isImage ? node.imageBytes ?? null : null,
        contentMode: isImage ? node.contentMode ?? 'cover' : undefined,
        cornerRadius,
        borderWidth,
        borderColor,
        opacity,
        clipsToBounds,
      });
    }
    for (const child of node.children) {
      visit(child);
    }
  };

  visit(root);
  return out;
}

function findNodeWithAncestors(
  root: SceneNode,
  predicate: (node: SceneNode) => boolean,
  ancestors: SceneNode[] = []
): { node: SceneNode; ancestors: SceneNode[] } | null {
  if (predicate(root)) {
    return { node: root, ancestors };
  }
  const nextAncestors = [...ancestors, root];
  for (const child of root.children) {
    const found = findNodeWithAncestors(child, predicate, nextAncestors);
    if (found) return found;
  }
  return null;
}

function resolveAndroidDeviceId(device?: string): DevicePresetId {
  if (device && (VALID_DEVICE_PRESET_IDS as readonly string[]).includes(device)) {
    return device as DevicePresetId;
  }
  return 'pixel-9';
}

function buildDiagnosticFallbackScene(
  viewport: { width: number; height: number },
  apk: InspectedApk,
  title: string,
  detail: string
): SceneNodeInput {
  return {
    type: 'View',
    testID: 'apk-diagnostic-root',
    style: {
      width: viewport.width,
      height: viewport.height,
      backgroundColor: '#0F172A',
      padding: 24,
      flexDirection: 'column',
      gap: 12,
    },
    children: [
      {
        type: 'Text',
        testID: 'apk-diagnostic-title',
        text: title,
        style: { fontSize: 20, fontWeight: '700', color: '#F8FAFC' },
      },
      {
        type: 'Text',
        testID: 'apk-package-name',
        text: apk.manifest?.packageName ?? 'unknown.apk',
        style: { fontSize: 15, color: '#38BDF8' },
      },
      {
        type: 'Text',
        testID: 'apk-diagnostic-message',
        text: detail,
        style: { fontSize: 14, color: '#CBD5E1' },
      },
    ],
  };
}

// ============================================================================
// Public Entrypoints: bootRnApkSession & bootRnApkSessionAsync
// ============================================================================

function createRnApkSessionInternal(
  apkBytes: Uint8Array,
  options: BootRnApkOptions,
  precomputedHermes?: HermesExecResult | null
): RnApkSession {
  const apkPath = options.apkPath ?? 'app.apk';
  // Security-validated ZIP extraction + binary AXML/resources inspection
  const entries = extractApkZipEntries(apkBytes);
  const apk = inspectApkBytes(apkBytes, apkPath);

  const deviceId = resolveAndroidDeviceId(options.device);
  const preset = resolveDevicePreset(deviceId);
  const viewport = {
    width: Math.max(1, Math.round(options.width ?? preset.width)),
    height: Math.max(1, Math.round(options.height ?? preset.height)),
  };

  const bundleEntry = entries.get('assets/index.android.bundle') ?? null;
  let bundleKind: RnApkBundleKind = 'none';
  let hermesDiagnostic: HermesBytecodeDiagnostic | null = null;
  let hermesSceneInput: SceneNodeInput | null = null;
  let hermesExecuted = false;
  let hermesRuntimeBin: string | null = null;
  let hermesAppKeys: string[] = [];
  let evalError: string | null = null;

  const scrollOffsets = new Map<string, number>();
  const textOverrides = new Map<string, string>();
  const runtime = createSandboxRuntime(viewport, {
    packageName: apk.manifest?.packageName ?? null,
    launchActivity: apk.manifest?.launchActivity ?? null,
    safeArea: preset.safeArea,
    apkEntries: entries,
  });

  const evalTimeoutMs = options.evalTimeoutMs ?? 2000;

  if (bundleEntry) {
    const hbcDiag = inspectHermesBytecodeDiagnostic(bundleEntry.data);
    if (hbcDiag) {
      bundleKind = 'hermes-bytecode';
      hermesDiagnostic = hbcDiag;
      const execRes =
        precomputedHermes !== undefined
          ? precomputedHermes
          : tryExecuteHermesHbcSync(
              bundleEntry.data,
              hbcDiag.bytecodeVersion,
              viewport,
              deviceId,
              options
            );
      if (execRes?.executed && execRes.sceneInput) {
        hermesExecuted = true;
        hermesRuntimeBin = execRes.runtimeBin;
        hermesSceneInput = execRes.sceneInput;
        hermesAppKeys = execRes.appKeys;
      } else if (execRes?.runtimeBin) {
        hermesRuntimeBin = execRes.runtimeBin;
      }
    } else {
      bundleKind = 'plain-js';
      const jsSource = new TextDecoder('utf-8').decode(bundleEntry.data);
      try {
        runtime.evalBundle(jsSource, evalTimeoutMs);
      } catch (err) {
        evalError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  const computeCurrentScene = (): SceneNode => {
    let rootInput: SceneNodeInput;
    if (hermesSceneInput) {
      rootInput = hermesSceneInput;
    } else if (hermesDiagnostic) {
      rootInput = buildDiagnosticFallbackScene(
        viewport,
        apk,
        'Hermes Bytecode (.hbc) Detected',
        hermesDiagnostic.message
      );
    } else if (evalError) {
      rootInput = buildDiagnosticFallbackScene(
        viewport,
        apk,
        'RN Bundle Evaluation Error',
        evalError
      );
    } else if (bundleKind === 'plain-js') {
      try {
        rootInput = runtime.invokeGuarded(
          () => runtime.renderRegisteredRoot(scrollOffsets, textOverrides),
          [],
          evalTimeoutMs
        ) as SceneNodeInput;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        evalError = msg;
        runtime.consoleLogs.push(`[error] RN render failed: ${msg}`);
        rootInput = buildDiagnosticFallbackScene(
          viewport,
          apk,
          'RN Bundle Render Error',
          msg
        );
      }
    } else {
      rootInput = buildDiagnosticFallbackScene(
        viewport,
        apk,
        'Native Android APK (No RN Bundle)',
        `Package ${apk.manifest?.packageName ?? 'unknown.apk'} has no assets/index.android.bundle.`
      );
    }
    return computeLayout(
      rootInput,
      { x: 0, y: 0, width: viewport.width, height: viewport.height },
      { borderBox: true }
    );
  };

  let currentScene = computeCurrentScene();
  const streamer = createApkCanvasStreamer(apk, {
    width: viewport.width,
    height: viewport.height,
  });

  const runGuestHandler = (label: string, fn: (...args: unknown[]) => unknown, args: unknown[]) => {
    try {
      runtime.invokeGuarded(fn, args, evalTimeoutMs);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      evalError = `${label} handler failed: ${msg}`;
      runtime.consoleLogs.push(`[error] ${evalError}`);
    }
  };

  return {
    apk,

    getScene(): SceneNode {
      return currentScene;
    },

    tap(testIdOrText: string): RnApkInteractionResult {
      const match =
        findNodeWithAncestors(currentScene, (n) => n.testID === testIdOrText) ??
        findNodeWithAncestors(
          currentScene,
          (n) => n.text === testIdOrText || n.accessibilityLabel === testIdOrText
        ) ??
        findNodeWithAncestors(
          currentScene,
          (n) =>
            (typeof n.text === 'string' && n.text.includes(testIdOrText)) ||
            (typeof n.accessibilityLabel === 'string' &&
              n.accessibilityLabel.includes(testIdOrText))
        );

      if (!match) {
        return {
          matched: false,
          targetTestId: null,
          targetText: null,
          scene: currentScene,
        };
      }

      // Invoke node's own onPress or nearest interactive ancestor's onPress
      let handler: (() => void) | undefined = match.node.onPress;
      if (!handler) {
        for (let i = match.ancestors.length - 1; i >= 0; i--) {
          if (typeof match.ancestors[i]!.onPress === 'function') {
            handler = match.ancestors[i]!.onPress;
            break;
          }
        }
      }

      if (handler) {
        runGuestHandler('onPress', handler, []);
        currentScene = computeCurrentScene();
      }

      return {
        matched: true,
        targetTestId: match.node.testID ?? null,
        targetText: match.node.text ?? match.node.accessibilityLabel ?? null,
        scene: currentScene,
      };
    },

    typeText(testId: string, text: string): RnApkInteractionResult {
      const match = findNodeWithAncestors(currentScene, (n) => n.testID === testId);
      if (!match) {
        return {
          matched: false,
          targetTestId: null,
          targetText: null,
          scene: currentScene,
        };
      }
      textOverrides.set(testId, text);
      if (typeof match.node.onChangeText === 'function') {
        runGuestHandler('onChangeText', match.node.onChangeText as (...args: unknown[]) => unknown, [text]);
      }
      currentScene = computeCurrentScene();
      return {
        matched: true,
        targetTestId: match.node.testID ?? testId,
        targetText: text,
        scene: currentScene,
      };
    },

    scroll(dy: number, testId?: string): RnApkInteractionResult {
      const match = testId
        ? findNodeWithAncestors(currentScene, (n) => n.testID === testId)
        : findNodeWithAncestors(
            currentScene,
            (n) => n.type === 'ScrollView' || typeof n.onScroll === 'function'
          );

      if (!match) {
        return {
          matched: false,
          targetTestId: null,
          targetText: null,
          scene: currentScene,
        };
      }

      const key =
        match.node.testID ??
        (typeof match.node.props?.__scrollKey === 'string'
          ? (match.node.props.__scrollKey as string)
          : 'app-root');
      const nextOffset = Math.max(0, (scrollOffsets.get(key) ?? 0) + dy);
      scrollOffsets.set(key, nextOffset);
      if (typeof match.node.onScroll === 'function') {
        runGuestHandler('onScroll', match.node.onScroll as (...args: unknown[]) => unknown, [dy]);
      }
      currentScene = computeCurrentScene();
      return {
        matched: true,
        targetTestId: match.node.testID ?? null,
        targetText: null,
        scene: currentScene,
      };
    },

    renderFrame(): RnApkRenderedFrame {
      const frame = streamer.stepFrame();
      const composeNodes = collectSceneComposeNodes(currentScene);
      const images = collectComposeNodeImages(composeNodes);
      const opcmBytes = encodeComposeOpcmV21Frame(
        frame.frameNumber,
        viewport.width,
        viewport.height,
        composeNodes
      );
      const rendered = renderComposeOpcmNative(opcmBytes, viewport.width, viewport.height, {
        images,
      });
      return {
        frame,
        width: rendered.width,
        height: rendered.height,
        rgba: rendered.rgba,
        nonZeroPixels: rendered.nonZeroPixels,
        usedNativeCompositor: rendered.usedNativeCompositor,
        opcmBytes,
      };
    },

    getMetadata(): RnApkMetadata {
      const jsKeys = Array.from(runtime.registeredComponents.keys());
      return {
        apkPath: apk.apkPath,
        packageName: apk.manifest?.packageName ?? null,
        versionName: apk.manifest?.versionName ?? null,
        versionCode: apk.manifest?.versionCode ?? null,
        launchActivity: apk.manifest?.launchActivity ?? null,
        permissions: [...(apk.manifest?.permissions ?? [])],
        bundleKind,
        bundlePath: apk.reactNativeBundlePath,
        bundleBytes: apk.reactNativeBundleBytes,
        registeredAppKeys: jsKeys.length > 0 ? jsKeys : hermesAppKeys,
        hermesDiagnostic,
        hermesExecuted,
        hermesRuntimeBin,
        evalError,
        dexFiles: [...apk.dexFiles],
        nativeAbis: [...apk.nativeAbis],
        device: deviceId,
        viewport: { ...viewport },
      };
    },

    getConsoleLogs(): readonly string[] {
      return [...runtime.consoleLogs];
    },

    close(): void {
      streamer.stop();
    },
  };
}

/**
 * Boots an Android `.apk` buffer into an interactive OpenPeach React Native session.
 * Executes `.hbc` bundles via installed Meta Hermes when available, or falls back to
 * the structured diagnostic screen with `openpeach setup` hint.
 */
export function bootRnApkSession(
  apkBytes: Uint8Array,
  options: BootRnApkOptions = {}
): RnApkSession {
  return createRnApkSessionInternal(apkBytes, options, undefined);
}

/**
 * Async variant of `bootRnApkSession` that runs `runHermesBytecode` from
 * `packages/qa/src/hermes-vm.ts` (including full JSI host / Fabric tree conversion
 * and `hvm`/`hermes -b` execution) when an APK contains a `.hbc` bundle.
 */
export async function bootRnApkSessionAsync(
  apkBytes: Uint8Array,
  options: BootRnApkOptions = {}
): Promise<RnApkSession> {
  const entries = extractApkZipEntries(apkBytes);
  const bundleEntry = entries.get('assets/index.android.bundle') ?? null;
  if (
    !bundleEntry ||
    options.executeHermes === false ||
    bundleEntry.data.byteLength < MIN_EXECUTABLE_HBC_BYTES ||
    !isHermesBytecode(bundleEntry.data)
  ) {
    return createRnApkSessionInternal(apkBytes, options, undefined);
  }

  const hbcDiag = inspectHermesBytecodeDiagnostic(bundleEntry.data);
  const deviceId = resolveAndroidDeviceId(options.device);
  const preset = resolveDevicePreset(deviceId);
  const viewport = {
    width: Math.max(1, Math.round(options.width ?? preset.width)),
    height: Math.max(1, Math.round(options.height ?? preset.height)),
  };

  const targetVer = hbcDiag?.bytecodeVersion ?? undefined;
  const jsiHost =
    options.preferJsiHost !== false ? findHermesJsiHost(targetVer, options.jsiHostBin) : null;
  const matchingJsi = jsiHost && (targetVer === undefined || jsiHost.hbcVersion === targetVer)
    ? jsiHost
    : null;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-apk-hbc-async-'));
  const tmpHbcPath = path.join(tmpDir, 'index.android.bundle');
  let precomputed: HermesExecResult = {
    executed: false,
    runtimeBin: null,
    sceneInput: null,
    appKeys: [],
    diagnosticOverride: null,
  };

  try {
    fs.writeFileSync(tmpHbcPath, bundleEntry.data);

    if (matchingJsi) {
      const jsiRes = await runHermesBytecode({
        hbcPath: tmpHbcPath,
        platform: 'android',
        device: deviceId,
        viewport,
        useJsiHost: true,
        jsiHostBin: matchingJsi.binPath,
        timeoutMs: Math.max(2000, options.evalTimeoutMs ?? 15_000),
      });
      if (jsiRes.fabricTree && jsiRes.fabricTree.nodeCount > 0) {
        const converted = convertFabricTreeToSceneInput(jsiRes.fabricTree, {
          width: viewport.width,
          height: viewport.height,
          scale: preset.scale,
          platform: 'android',
          safeArea: preset.safeArea,
          baseDir: tmpDir,
        });
        precomputed = {
          executed: true,
          runtimeBin: jsiRes.hermesBin,
          sceneInput: wrapHermesRootScene(viewport, converted),
          appKeys: jsiRes.jsiReport?.registeredAppKeys?.length
            ? jsiRes.jsiReport.registeredAppKeys
            : ['HermesFabricApp'],
          diagnosticOverride: null,
        };
      }
    }

    if (!precomputed.executed) {
      const vmRes = await runHermesBytecode({
        hbcPath: tmpHbcPath,
        platform: 'android',
        device: deviceId,
        viewport,
        hermesBin: options.hermesBin,
        timeoutMs: Math.max(2000, options.evalTimeoutMs ?? 15_000),
      });
      if (vmRes.success && vmRes.scene?.root) {
        precomputed = {
          executed: true,
          runtimeBin: vmRes.hermesBin,
          sceneInput: wrapHermesRootScene(
            viewport,
            convertHermesSceneNodeToSceneInput(vmRes.scene.root)
          ),
          appKeys: vmRes.scene.appKey ? [vmRes.scene.appKey] : ['HermesApp'],
          diagnosticOverride: null,
        };
      } else if (vmRes.hermesBin) {
        precomputed = {
          ...precomputed,
          runtimeBin: vmRes.hermesBin,
        };
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return createRnApkSessionInternal(apkBytes, options, precomputed);
}
