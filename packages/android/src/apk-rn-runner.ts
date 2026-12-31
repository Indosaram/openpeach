/**
 * @openpeach/android — Interactive React Native `.apk` Session Runner (`apk-rn-runner.ts`)
 *
 * Boots an Android `.apk` directly into an interactive OpenPeach `SceneNode` session:
 *   1. Uses `inspectApkBytes` / `extractApkZipEntries` (inheriting zip-slip, duplicate-entry,
 *      total uncompressed byte limit, and zip-bomb ratio enforcement).
 *   2. Detects `assets/index.android.bundle` and distinguishes plain JS bundles from
 *      Hermes bytecode (`.hbc` magic `c6 1f bc 03 c1 03 19 1f`), surfacing a structured
 *      diagnostic & interactive fallback scene instead of crashing on `.hbc`.
 *   3. Evaluates plain JS bundles inside a `node:vm` sandbox wired with OpenPeach RN
 *      primitives (`View`, `Text`, `Button`, `TouchableOpacity`, `TextInput`, `ScrollView`,
 *      `AppRegistry`, plus stateful `React.useState` / `createElement` hooks).
 *   4. Computes real OpenPeach flexbox layout (`computeLayout`) and renders RGBA8888
 *      frames via `createApkCanvasStreamer` + OPCM v2.1 native Skia compositor.
 */

import vm from 'node:vm';
import {
  resolveDevicePreset,
  VALID_DEVICE_PRESET_IDS,
  type DevicePresetId,
} from '../../core/src/device-presets.ts';
import {
  computeLayout,
  type SceneNode,
  type SceneNodeInput,
} from '../../core/src/scene.ts';
import {
  createApkCanvasStreamer,
  extractApkZipEntries,
  inspectApkBytes,
  type ApkCanvasFrame,
  type InspectedApk,
} from './apk-loader.ts';
import {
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
// Hermes Bytecode Detection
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
    message: `Detected compiled Hermes bytecode (.hbc ${versionText}, ${bytes.byteLength} bytes) in assets/index.android.bundle. Direct JS VM execution requires a plain JavaScript bundle; running diagnostic fallback scene.`,
    remediation:
      'Rebuild the debug APK with `hermesEnabled=false` in android/gradle.properties or bundle with `react-native bundle --platform android --dev false` to enable interactive JS execution.',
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
const MAX_FLATTEN_DEPTH = 32;
const DISALLOWED_STYLE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function nullProto<T extends Record<string, unknown>>(entries: T): T {
  return Object.assign(Object.create(null), entries) as T;
}

function hardenHostFn<T extends Function>(fn: T): T {
  Object.setPrototypeOf(fn, null);
  return fn;
}

function createSandboxRuntime(
  viewport: { width: number; height: number },
  metadata: { packageName: string | null; launchActivity: string | null }
): SandboxRuntime {
  const registeredComponents = new Map<string, () => unknown>();
  const consoleLogs: string[] = [];

  // Per-component-path hook state store so useState / useReducer / useRef persist across re-renders
  const hookStore = new Map<string, unknown[]>();
  let activeHookPath = 'root';
  let activeHookIndex = 0;

  let makeGuestPair: (a: unknown, b: unknown) => [unknown, unknown] = (a, b) => [a, b];
  let makeGuestArray: (items: readonly unknown[]) => unknown[] = (items) => [...items];
  let makeGuestError: (message: string) => unknown = (message) =>
    Object.freeze(nullProto({ name: 'Error', message }));

  function flattenChildren(items: unknown[], depth = 0): unknown[] {
    if (depth > MAX_FLATTEN_DEPTH) {
      throw new Error(`Maximum children nesting depth (${MAX_FLATTEN_DEPTH}) exceeded`);
    }
    const out: unknown[] = [];
    for (const item of items) {
      if (item === null || item === undefined || typeof item === 'boolean') continue;
      if (Array.isArray(item)) {
        out.push(...flattenChildren(item, depth + 1));
      } else {
        out.push(item);
      }
    }
    return out;
  }

  function sanitizePlainRecord(raw: unknown): Record<string, unknown> {
    const out: Record<string, unknown> = Object.create(null);
    if (!raw || typeof raw !== 'object') return out;
    for (const key of Object.keys(raw as Record<string, unknown>)) {
      if (DISALLOWED_STYLE_KEYS.has(key)) continue;
      out[key] = (raw as Record<string, unknown>)[key];
    }
    return out;
  }

  const createElement = hardenHostFn(function createElement(
    type: string | ((props: Record<string, unknown>) => unknown),
    rawProps: Record<string, unknown> | null | undefined,
    ...rawChildren: unknown[]
  ): SandboxElement {
    const props = sanitizePlainRecord(rawProps);
    const children =
      rawChildren.length > 0
        ? flattenChildren(rawChildren)
        : props.children !== undefined
          ? flattenChildren(Array.isArray(props.children) ? props.children : [props.children])
          : [];
    if (children.length > 0) {
      props.children = children.length === 1 ? children[0] : children;
    }
    return nullProto({
      $$openpeachElement: true as const,
      type,
      props,
      children,
    });
  });

  const Fragment = hardenHostFn((props: Record<string, unknown>) => props?.children ?? null);

  const useState = hardenHostFn(function useState<T>(
    initial: T | (() => T)
  ): [T, (next: T | ((prev: T) => T)) => void] {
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
    const setState = hardenHostFn((next: T | ((prev: T) => T)) => {
      const currentSlots = hookStore.get(pathKey) ?? [];
      const prev = currentSlots[idx] as T;
      currentSlots[idx] = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
      hookStore.set(pathKey, currentSlots);
    });
    return makeGuestPair(slots[idx], setState) as [T, (next: T | ((prev: T) => T)) => void];
  });

  const useReducer = hardenHostFn(function useReducer<S, A>(
    reducer: (state: S, action: A) => S,
    initialArg: S,
    init?: (arg: S) => S
  ): [S, (action: A) => void] {
    const [state, setState] = useState<S>(() => (init ? init(initialArg) : initialArg));
    const dispatch = hardenHostFn((action: A) => {
      setState((prev) => reducer(prev, action));
    });
    return makeGuestPair(state, dispatch) as [S, (action: A) => void];
  });

  const useRef = hardenHostFn(function useRef<T>(initialValue: T): { current: T } {
    const [ref] = useState<{ current: T }>(() => nullProto({ current: initialValue }));
    return ref;
  });

  const useMemo = hardenHostFn(function useMemo<T>(factory: () => T): T {
    return factory();
  });

  const useCallback = hardenHostFn(function useCallback<T extends (...args: never[]) => unknown>(
    fn: T
  ): T {
    return fn;
  });

  const useEffect = hardenHostFn(function useEffect(): void {
    // No-op in deterministic synchronous evaluation
  });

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
    })
  );

  // Primitive component tokens
  const View = 'View';
  const SafeAreaView = 'View';
  const Text = 'Text';
  const Button = 'Button';
  const TouchableOpacity = 'TouchableOpacity';
  const Pressable = 'Pressable';
  const TextInput = 'TextInput';
  const ScrollView = 'ScrollView';
  const Image = 'Image';

  const flattenStyle = hardenHostFn(function flattenStyle(
    style: unknown,
    depth = 0
  ): Record<string, unknown> {
    if (!style || depth > MAX_FLATTEN_DEPTH) return Object.create(null);
    if (Array.isArray(style)) {
      const acc: Record<string, unknown> = Object.create(null);
      for (const item of style) {
        Object.assign(acc, flattenStyle(item, depth + 1));
      }
      return acc;
    }
    if (typeof style === 'object') return sanitizePlainRecord(style);
    return Object.create(null);
  });

  const StyleSheet = Object.freeze(
    nullProto({
      create: hardenHostFn(<T extends Record<string, unknown>>(styles: T): T => styles),
      flatten: flattenStyle,
      hairlineWidth: 1,
      absoluteFillObject: Object.freeze(
        nullProto({ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 })
      ),
    })
  );

  const Platform = Object.freeze(
    nullProto({
      OS: 'android' as const,
      Version: 35,
      select: hardenHostFn(
        <T>(spec: { android?: T; native?: T; default?: T }): T | undefined =>
          spec?.android ?? spec?.native ?? spec?.default
      ),
    })
  );

  const Dimensions = Object.freeze(
    nullProto({
      get: hardenHostFn((_dim: 'window' | 'screen') =>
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
      registerComponent: hardenHostFn((appKey: string, componentProvider: () => unknown): string => {
        if (typeof appKey === 'string' && typeof componentProvider === 'function') {
          registeredComponents.set(appKey, componentProvider);
        }
        return appKey;
      }),
      getAppKeys: hardenHostFn((): string[] =>
        makeGuestArray(Array.from(registeredComponents.keys())) as string[]
      ),
    })
  );

  const ReactNativeApi = Object.freeze(
    nullProto({
      View,
      SafeAreaView,
      Text,
      Button,
      TouchableOpacity,
      Pressable,
      TextInput,
      ScrollView,
      Image,
      StyleSheet,
      Platform,
      Dimensions,
      AppRegistry,
    })
  );

  const sandboxRequire = hardenHostFn((modName: string): unknown => {
    if (modName === 'react') return ReactApi;
    if (modName === 'react-native') return ReactNativeApi;
    throw makeGuestError(`Module "${String(modName)}" is not available in the OpenPeach APK sandbox.`);
  });

  const logWithLevel = (level: string, args: unknown[]) => {
    const formatted = args
      .map((a) => {
        if (typeof a === 'string') return a;
        try {
          return JSON.stringify(a);
        } catch {
          return String(a);
        }
      })
      .join(' ');
    consoleLogs.push(`[${level}] ${formatted}`);
  };

  const sandboxModule: { exports: Record<string, unknown> } = nullProto({
    exports: Object.create(null) as Record<string, unknown>,
  });

  const sandboxConsole = Object.freeze(
    nullProto({
      log: hardenHostFn((...args: unknown[]) => logWithLevel('log', args)),
      info: hardenHostFn((...args: unknown[]) => logWithLevel('info', args)),
      warn: hardenHostFn((...args: unknown[]) => logWithLevel('warn', args)),
      error: hardenHostFn((...args: unknown[]) => logWithLevel('error', args)),
    })
  );

  const sandboxGlobal: Record<string, unknown> = nullProto({
    React: ReactApi,
    View,
    SafeAreaView,
    Text,
    Button,
    TouchableOpacity,
    Pressable,
    TextInput,
    ScrollView,
    Image,
    StyleSheet,
    Platform,
    Dimensions,
    AppRegistry,
    require: sandboxRequire,
    module: sandboxModule,
    exports: sandboxModule.exports,
    __DEV__: true,
    console: sandboxConsole,
    setTimeout: hardenHostFn(() => 0),
    clearTimeout: hardenHostFn(() => {}),
  });
  sandboxGlobal.global = sandboxGlobal;
  sandboxGlobal.globalThis = sandboxGlobal;

  // Bounded execution context (disables guest eval/new Function/WebAssembly code generation)
  let pendingCall: { fn: (...args: unknown[]) => unknown; args: unknown[] } | null = null;
  const invokeTrampolineName = '__openpeachInvokeGuarded__';
  Object.defineProperty(sandboxGlobal, invokeTrampolineName, {
    value: hardenHostFn(() => {
      const current = pendingCall;
      if (!current) return undefined;
      return current.fn(...current.args);
    }),
    writable: false,
    configurable: false,
    enumerable: false,
  });

  const sandboxContext = vm.createContext(sandboxGlobal, {
    codeGeneration: { strings: false, wasm: false },
  });

  // Construct tuple/array/error factories inside the guest realm so returned objects never leak host prototypes
  makeGuestPair = new vm.Script('((a, b) => [a, b])', {
    filename: 'openpeach-sandbox-helpers.js',
  }).runInContext(sandboxContext) as (a: unknown, b: unknown) => [unknown, unknown];
  makeGuestArray = new vm.Script('((items) => { const out = []; for (let i = 0; i < items.length; i++) out.push(items[i]); return out; })', {
    filename: 'openpeach-sandbox-helpers.js',
  }).runInContext(sandboxContext) as (items: readonly unknown[]) => unknown[];
  makeGuestError = new vm.Script('((msg) => new Error(String(msg)))', {
    filename: 'openpeach-sandbox-helpers.js',
  }).runInContext(sandboxContext) as (message: string) => unknown;

  const guardedInvokeScript = new vm.Script(`${invokeTrampolineName}()`, {
    filename: 'openpeach-sandbox-invoke.js',
  });

  function invokeGuarded(
    fn: (...args: unknown[]) => unknown,
    args: unknown[],
    timeoutMs: number
  ): unknown {
    const prev = pendingCall;
    pendingCall = { fn, args };
    try {
      return guardedInvokeScript.runInContext(sandboxContext, { timeout: timeoutMs });
    } finally {
      pendingCall = prev;
    }
  }

  function toSceneNodeInput(
    node: unknown,
    pathKey: string,
    scrollOffsets: Map<string, number>,
    textOverrides: Map<string, string>,
    depth = 0,
    counter: { count: number } = { count: 0 }
  ): SceneNodeInput | null {
    if (node === null || node === undefined || typeof node === 'boolean') return null;
    if (depth > MAX_TREE_DEPTH) {
      throw new Error(`RN scene tree exceeded maximum depth (${MAX_TREE_DEPTH})`);
    }
    counter.count += 1;
    if (counter.count > MAX_NODE_COUNT) {
      throw new Error(`RN scene tree exceeded maximum node count (${MAX_NODE_COUNT})`);
    }

    if (typeof node === 'string' || typeof node === 'number') {
      return {
        type: 'Text',
        text: String(node),
        style: { fontSize: 16, color: '#111827' },
      };
    }

    if (Array.isArray(node)) {
      const children = node
        .map((c, idx) =>
          toSceneNodeInput(c, `${pathKey}.${idx}`, scrollOffsets, textOverrides, depth + 1, counter)
        )
        .filter((c): c is SceneNodeInput => c !== null);
      return {
        type: 'View',
        style: { flexDirection: 'column' },
        children,
      };
    }

    if (typeof node !== 'object') return null;

    const candidate = node as Partial<SandboxElement> & Record<string, unknown>;

    // Function component element
    if (candidate.$$openpeachElement && typeof candidate.type === 'function') {
      const prevPath = activeHookPath;
      const prevIdx = activeHookIndex;
      activeHookPath = pathKey;
      activeHookIndex = 0;
      try {
        const rendered = candidate.type(candidate.props ?? {});
        return toSceneNodeInput(
          rendered,
          `${pathKey}.r`,
          scrollOffsets,
          textOverrides,
          depth + 1,
          counter
        );
      } finally {
        activeHookPath = prevPath;
        activeHookIndex = prevIdx;
      }
    }

    // Host element (either SandboxElement or plain SceneNodeInput-shaped object)
    const rawType = typeof candidate.type === 'string' ? candidate.type : 'View';
    const props = (
      candidate.$$openpeachElement ? candidate.props ?? {} : candidate
    ) as Record<string, unknown>;
    const rawChildren = candidate.$$openpeachElement
      ? candidate.children ?? []
      : Array.isArray(candidate.children)
        ? candidate.children
        : [];

    const flatStyle = StyleSheet.flatten(props.style);
    const testID = typeof props.testID === 'string' ? props.testID : undefined;
    const accessibilityLabel =
      typeof props.accessibilityLabel === 'string' ? props.accessibilityLabel : undefined;
    const onPress = typeof props.onPress === 'function' ? (props.onPress as () => void) : undefined;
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

    if (rawType === 'TextInput') {
      const controlled =
        props.value !== undefined && props.value !== null
          ? String(props.value)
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
      for (const ch of rawChildren) {
        if (typeof ch === 'string' || typeof ch === 'number') {
          textParts.push(String(ch));
        }
      }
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

    const mappedChildren = rawChildren
      .map((c, idx) =>
        toSceneNodeInput(c, `${pathKey}.${idx}`, scrollOffsets, textOverrides, depth + 1, counter)
      )
      .filter((c): c is SceneNodeInput => c !== null);

    if (rawType === 'ScrollView') {
      const scrollKey = testID ?? pathKey;
      const offset = scrollOffsets.get(scrollKey) ?? 0;
      return {
        type: 'ScrollView',
        testID,
        accessibilityLabel,
        scrollOffset: offset,
        onScroll,
        style: {
          flex: 1,
          flexDirection: 'column',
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
      const script = new vm.Script(source, { filename: 'assets/index.android.bundle' });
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
            {}
          );
        } else {
          rootElement = compOrEl;
        }
      } else if (typeof sandboxModule.exports.default === 'function') {
        rootElement = createElement(
          sandboxModule.exports.default as (props: Record<string, unknown>) => unknown,
          {}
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

  const named: Record<string, number> = {
    white: 0xffffffff,
    black: 0xff000000,
    red: 0xffff0000,
    green: 0xff008000,
    blue: 0xff0000ff,
    gray: 0xff808080,
    grey: 0xff808080,
  };
  if (named[s] !== undefined) return named[s]!;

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

function collectSceneComposeNodes(root: SceneNode): ComposeWasmNode[] {
  const out: ComposeWasmNode[] = [];
  let nextId = 1;

  const visit = (node: SceneNode) => {
    const bg = parseCssColorToArgb(node.style?.backgroundColor);
    const fallbackColor =
      bg !== 0
        ? bg
        : node.type === 'Text' && node.text
          ? parseCssColorToArgb(node.style?.color) || 0xff111827
          : 0;

    if (node.modelRect.width > 0 && node.modelRect.height > 0 && (fallbackColor !== 0 || node.text)) {
      out.push({
        id: nextId++,
        x: node.modelRect.x,
        y: node.modelRect.y,
        width: node.modelRect.width,
        height: node.modelRect.height,
        argbColor: fallbackColor,
        text: node.text ?? null,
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
// Public Entrypoint: bootRnApkSession
// ============================================================================

/**
 * Boots an Android `.apk` buffer into an interactive OpenPeach React Native session.
 */
export function bootRnApkSession(
  apkBytes: Uint8Array,
  options: BootRnApkOptions = {}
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
  let evalError: string | null = null;

  const scrollOffsets = new Map<string, number>();
  const textOverrides = new Map<string, string>();
  const runtime = createSandboxRuntime(viewport, {
    packageName: apk.manifest?.packageName ?? null,
    launchActivity: apk.manifest?.launchActivity ?? null,
  });

  const evalTimeoutMs = options.evalTimeoutMs ?? 2000;

  if (bundleEntry) {
    const hbcDiag = inspectHermesBytecodeDiagnostic(bundleEntry.data);
    if (hbcDiag) {
      bundleKind = 'hermes-bytecode';
      hermesDiagnostic = hbcDiag;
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
    if (hermesDiagnostic) {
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

      const key = match.node.testID ?? 'app-root';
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
      const opcmBytes = encodeComposeOpcmV21Frame(
        frame.frameNumber,
        viewport.width,
        viewport.height,
        composeNodes
      );
      const rendered = renderComposeOpcmNative(opcmBytes, viewport.width, viewport.height);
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
        registeredAppKeys: Array.from(runtime.registeredComponents.keys()),
        hermesDiagnostic,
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
