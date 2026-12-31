/**
 * @openpeach/web — Runtime Introspection & Automation Test Bridge (`window.__openpeachTest`)
 *
 * Exposes deterministic node lookup, querying, inspection, tree dumps,
 * animation tracing, cull/image/worklet/worker diagnostics, network & log
 * capture, focus/keyboard/scroll/navigation snapshots, and direct action
 * dispatch for browser QA and coding-agent harnesses.
 *
 * Pure browser-safe TypeScript, zero external dependencies.
 */

export interface RectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OpenPeachNodeInfo {
  nodeId: string;
  type: string;
  id: string | null;
  testID: string | null;
  text: string | null;
  style: Record<string, unknown>;
  layout: RectBox;
  absolutePosition: RectBox;
  childCount: number;
  pressed: boolean;
  pressable: boolean;
  accessible: boolean;
  accessibilityLabel: string | null;
  accessibilityRole: string | null;
  accessibilityHint: string | null;
  accessibilityState: Record<string, unknown> | null;
  accessibilityValue: Record<string, unknown> | string | number | null;
}

export interface OpenPeachNodeQuery {
  type?: string | string[];
  hasText?: boolean | string | RegExp;
  hasId?: boolean | string;
  hasRole?: boolean | string;
  hasLabel?: boolean | string | RegExp;
  hasHint?: boolean | string | RegExp;
  hasState?: boolean | string | Record<string, unknown>;
}

export interface OpenPeachInspectHit {
  node: OpenPeachNodeInfo;
  ancestorPath: string[];
  depth: number;
  bounds: RectBox;
}

export interface TrackedAnimation {
  id: string;
  nodeId?: string | null;
  kind: 'timing' | 'spring' | 'decay' | 'transition' | string;
  property?: string;
  status: 'running' | 'paused' | 'completed' | 'cancelled';
  progress: number;
  value: number;
  fromValue?: number;
  toValue?: number;
  startedAt: number;
  updatedAt: number;
  durationMs?: number;
}

export interface AnimationTraceEvent {
  timestamp: number;
  animationId: string;
  nodeId?: string | null;
  event: 'start' | 'frame' | 'complete' | 'cancel';
  value: number;
  progress: number;
  property?: string;
}

export interface CullStats {
  totalNodes: number;
  visibleNodes: number;
  culledNodes: number;
  cullRatio: number;
  viewport: { width: number; height: number } | null;
}

export interface ImageLoaderStats {
  loaded: number;
  pending: number;
  failed: number;
  cacheHits: number;
  cacheMisses: number;
  totalBytes: number;
}

export interface WorkletSlotStats {
  activeSlots: number;
  peakSlots: number;
  capacity: number;
  executions: number;
  averageDurationMs: number;
}

export interface WorkerDebugState {
  mode: 'workers' | 'single-thread-fallback';
  topology: string[];
  sharedArrayBuffer: {
    supported: boolean;
    active: boolean;
    crossOriginIsolated: boolean;
  };
  webgpuGraphite: {
    preferredBackend: string;
    webgpuSupported: boolean;
    graphiteEligible: boolean;
  };
  backpressure: {
    threshold: number;
    windowMs: number;
    totalSent: number;
    immediateSent: number;
    coalescedBatches: number;
    coalescedMessages: number;
    droppedCount: number;
  };
  workers: Record<string, { state: string; messagesProcessed?: number }>;
  framesRendered: number;
}

export interface RecordedRequest {
  id: string;
  method: string;
  url: string;
  status: number | null;
  ok: boolean;
  durationMs: number;
  startedAt: number;
  error: string | null;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
}

export interface RequestCounts {
  total: number;
  pending: number;
  succeeded: number;
  failed: number;
  byMethod: Record<string, number>;
}

export type LogLevel = 'debug' | 'log' | 'info' | 'warn' | 'error';

export interface RecordedLogEntry {
  id: number;
  timestamp: number;
  level: LogLevel;
  message: string;
  source: string;
  args?: unknown[];
}

export interface FocusKeyboardSnapshot {
  focusedNode: OpenPeachNodeInfo | null;
  keyboardVisible: boolean;
  keyboardHeight: number;
  keyboardFrame: RectBox | null;
  inputValue: string | null;
  selectionStart: number | null;
  selectionEnd: number | null;
}

export interface ScrollStateSnapshot {
  nodeId: string;
  testID: string | null;
  offsetX: number;
  offsetY: number;
  contentWidth: number;
  contentHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  maxScrollX: number;
  maxScrollY: number;
}

export interface NavigationSnapshot {
  currentRoute: string;
  stack: string[];
  tabIndex: number;
  tabs: string[];
  transitioning: boolean;
  deepLink: string | null;
}

export interface ScrollToOptions {
  id?: string;
  x?: number;
  y?: number;
  animated?: boolean;
}

export interface WaitForTransitionsOptions {
  timeoutMs?: number;
  settleMs?: number;
  pollIntervalMs?: number;
}

export interface OpenPeachTestBridge {
  // Find
  findByText(text: string | RegExp, opts?: { exact?: boolean }): OpenPeachNodeInfo | null;
  findById(id: string): OpenPeachNodeInfo | null;
  findByTestId(testID: string): OpenPeachNodeInfo | null;
  findByLabel(label: string | RegExp, opts?: { exact?: boolean }): OpenPeachNodeInfo | null;
  findByRole(role: string): OpenPeachNodeInfo | null;
  findAllByRole(role: string): OpenPeachNodeInfo[];
  findByA11yState(
    stateOrKey: string | Record<string, unknown>,
    expectedValue?: unknown
  ): OpenPeachNodeInfo | null;

  // Query
  queryAll(filter?: OpenPeachNodeQuery): OpenPeachNodeInfo[];

  // Inspect
  getStyle(id: string): Record<string, unknown> | null;
  getLayout(id: string): RectBox | null;
  getAbsolutePosition(id: string): RectBox | null;
  isVisible(id: string): boolean;
  getNodeCount(): number;
  inspectAt(x: number, y: number): OpenPeachInspectHit | null;
  inspectHoverAt(x: number, y: number): OpenPeachInspectHit | null;
  inspectSetStyleOverride(id: string, stylePatch: Record<string, unknown> | null): boolean;

  // Debug
  dumpTree(maxDepth?: number): string;
  dumpAccessibilityTree(maxDepth?: number): string;
  waitForTree(timeoutMs?: number): Promise<boolean>;
  waitForScreenTransitions(opts?: WaitForTransitionsOptions): Promise<boolean>;

  // Animation tracing
  listAnimations(): TrackedAnimation[];
  getAnimation(id: string): TrackedAnimation | null;
  enableAnimationTrace(): void;
  disableAnimationTrace(): void;
  getAnimationTrace(): AnimationTraceEvent[];

  // Perf & diagnostics
  getCullStats(): CullStats;
  getImageLoaderStats(): ImageLoaderStats;
  getWorkletSlotStats(): WorkletSlotStats;
  workerDebugState(): WorkerDebugState;

  // Network & logs
  getRequests(filter?: { method?: string; url?: string | RegExp; status?: number }): RecordedRequest[];
  getFailedRequests(): RecordedRequest[];
  getRequestCounts(): RequestCounts;
  clearRequests(): void;
  getLogs(filter?: { level?: LogLevel; source?: string }): RecordedLogEntry[];
  clearLogs(): void;

  // Input & scroll & navigation
  getFocusedNode(): OpenPeachNodeInfo | null;
  getFocusKeyboardSnapshot(): FocusKeyboardSnapshot;
  getTextInputValue(id: string): string | null;
  getScrollState(id?: string): ScrollStateSnapshot | null;
  getNavigationSnapshot(): NavigationSnapshot;
  isNavigationIdle(): boolean;

  // Direct dispatch
  activatePressByText(text: string | RegExp, opts?: { exact?: boolean }): boolean;
  activatePressById(id: string): boolean;
  openDeepLink(url: string): boolean;
  scrollTo(idOrOpts: string | ScrollToOptions, opts?: ScrollToOptions): boolean;
}

export interface OpenPeachTestBridgeAdapter {
  getScene: () => unknown;
  getViewport?: () => { width: number; height: number } | null;
  onTap?: (x: number, y: number, node: OpenPeachNodeInfo) => void | boolean;
  onPress?: (node: OpenPeachNodeInfo) => void | boolean;
  onScrollTo?: (nodeId: string, opts: { x?: number; y?: number; animated?: boolean }) => void | boolean;
  onDeepLink?: (url: string) => void | boolean;
  onStyleOverride?: (nodeId: string, stylePatch: Record<string, unknown> | null) => void;
  onHoverChange?: (hit: OpenPeachInspectHit | null) => void;
  getFocusedNodeId?: () => string | null;
  getKeyboardState?: () => Partial<FocusKeyboardSnapshot>;
  getNavigationSnapshot?: () => Partial<NavigationSnapshot>;
  getImageLoaderStats?: () => Partial<ImageLoaderStats>;
  getWorkletSlotStats?: () => Partial<WorkletSlotStats>;
  getWorkerDebugState?: () => Partial<WorkerDebugState>;
  getAnimations?: () => TrackedAnimation[];
  now?: () => number;
}

export interface OpenPeachTestBridgeController {
  notifyTreeUpdated(): void;
  registerAnimation(anim: Omit<TrackedAnimation, 'startedAt' | 'updatedAt'> & { startedAt?: number; updatedAt?: number }): TrackedAnimation;
  updateAnimation(id: string, patch: Partial<TrackedAnimation>): TrackedAnimation | null;
  completeAnimation(id: string, finalValue?: number): TrackedAnimation | null;
  recordRequest(req: Omit<RecordedRequest, 'id' | 'startedAt'> & { id?: string; startedAt?: number }): RecordedRequest;
  recordLog(level: LogLevel, message: string, source?: string, args?: unknown[]): RecordedLogEntry;
  setNavigationState(patch: Partial<NavigationSnapshot>): void;
  setKeyboardState(patch: Partial<FocusKeyboardSnapshot>): void;
  setImageLoaderStats(patch: Partial<ImageLoaderStats>): void;
  setWorkletSlotStats(patch: Partial<WorkletSlotStats>): void;
  setWorkerDebugState(patch: Partial<WorkerDebugState>): void;
  getHoveredHit(): OpenPeachInspectHit | null;
  getStyleOverrides(): Record<string, Record<string, unknown>>;
}

export interface OpenPeachTestBridgeInstance {
  api: OpenPeachTestBridge;
  controller: OpenPeachTestBridgeController;
  install(targetWindow?: Record<string, any>): OpenPeachTestBridge;
  uninstall(targetWindow?: Record<string, any>): void;
}

interface IndexedNode {
  raw: Record<string, any>;
  info: OpenPeachNodeInfo;
  parent: IndexedNode | null;
  children: IndexedNode[];
  depth: number;
  ancestorPath: string[];
  hiddenByAncestor: boolean;
  scrollable: boolean;
  scrollOffsetX: number;
  scrollOffsetY: number;
  contentWidth: number;
  contentHeight: number;
}

const MAX_TRACE_EVENTS = 2000;
const MAX_REQUESTS = 500;
const MAX_LOGS = 1000;

function asFinite(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.length > 0 ? value : null;
}

function unwrapScene(scene: unknown): Record<string, any> | null {
  if (!scene || typeof scene !== 'object') return null;
  const s = scene as Record<string, any>;
  if (s.root && typeof s.root === 'object') return s.root as Record<string, any>;
  if (s.scene && typeof s.scene === 'object') return s.scene as Record<string, any>;
  return s;
}

function extractRect(node: Record<string, any>, preferPresentation: boolean): RectBox {
  const candidates = preferPresentation
    ? [node.presentationRect, node.bounds, node.modelRect, node.frame, node.rect, node.layout]
    : [node.modelRect, node.layout, node.frame, node.bounds, node.presentationRect, node.rect];
  for (const c of candidates) {
    if (c && typeof c === 'object') {
      const x = asFinite(c.x ?? c.left, Number.NaN);
      const y = asFinite(c.y ?? c.top, Number.NaN);
      const width = asFinite(c.width ?? c.w, Number.NaN);
      const height = asFinite(c.height ?? c.h, Number.NaN);
      if (
        Number.isFinite(x) &&
        Number.isFinite(y) &&
        Number.isFinite(width) &&
        Number.isFinite(height)
      ) {
        return { x, y, width, height };
      }
    }
  }
  return {
    x: asFinite(node.x, 0),
    y: asFinite(node.y, 0),
    width: asFinite(node.width, 0),
    height: asFinite(node.height, 0),
  };
}

function inferRole(node: Record<string, any>): string | null {
  const explicit =
    asString(node.accessibilityRole) ??
    asString(node.props?.accessibilityRole) ??
    asString(node.role);
  if (explicit) return explicit;

  const type = typeof node.type === 'string' ? node.type : '';
  switch (type) {
    case 'Button':
    case 'Pressable':
    case 'TouchableOpacity':
    case 'TouchableHighlight':
    case 'TouchableWithoutFeedback':
      return 'button';
    case 'Link':
      return 'link';
    case 'Text':
      return 'text';
    case 'TextInput':
    case 'TextField':
    case 'TextArea':
      return 'textbox';
    case 'Image':
      return 'image';
    case 'Switch':
      return 'switch';
    case 'Checkbox':
      return 'checkbox';
    case 'Slider':
      return 'slider';
    case 'ScrollView':
    case 'FlatList':
    case 'SectionList':
      return 'scrollview';
    case 'Heading':
    case 'Header':
      return 'heading';
    default:
      if (typeof node.onPress === 'function' || typeof node.props?.onPress === 'function') {
        return 'button';
      }
      return null;
  }
}

function isPressableNode(node: Record<string, any>, role: string | null): boolean {
  const type = typeof node.type === 'string' ? node.type : '';
  const lowerRole = role ? role.toLowerCase() : '';
  return Boolean(
    node.pressable === true ||
      node.interactive === true ||
      typeof node.onPress === 'function' ||
      typeof node.props?.onPress === 'function' ||
      type === 'Button' ||
      type === 'Pressable' ||
      type === 'TouchableOpacity' ||
      type === 'TouchableHighlight' ||
      type === 'TouchableWithoutFeedback' ||
      type === 'Link' ||
      lowerRole === 'button' ||
      lowerRole === 'link' ||
      lowerRole === 'tab' ||
      lowerRole === 'switch' ||
      lowerRole === 'checkbox'
  );
}

function isScrollableRaw(node: Record<string, any>, role: string | null): boolean {
  const type = typeof node.type === 'string' ? node.type : '';
  const style = (node.style && typeof node.style === 'object' ? node.style : {}) as Record<
    string,
    any
  >;
  return Boolean(
    type === 'ScrollView' ||
      type === 'FlatList' ||
      type === 'SectionList' ||
      role?.toLowerCase() === 'scrollview' ||
      style.overflow === 'scroll' ||
      typeof node.onScroll === 'function' ||
      node.scrollMetrics
  );
}

function matchStringOrRegex(
  candidate: string | null,
  matcher: string | RegExp,
  exact = false
): boolean {
  if (candidate === null) return false;
  if (matcher instanceof RegExp) {
    matcher.lastIndex = 0;
    return matcher.test(candidate);
  }
  return exact ? candidate === matcher : candidate.includes(matcher);
}

function matchA11yState(
  state: Record<string, unknown> | null,
  expected: Record<string, unknown>
): boolean {
  if (!state) return false;
  for (const [key, val] of Object.entries(expected)) {
    if (state[key] !== val) return false;
  }
  return true;
}

function formatSegment(info: OpenPeachNodeInfo): string {
  const key = info.id ?? info.testID;
  if (key) return `${info.type}#${key}`;
  if (info.text) {
    const snippet = info.text.length > 20 ? `${info.text.slice(0, 19)}…` : info.text;
    return `${info.type}("${snippet}")`;
  }
  return info.type;
}

function isRawHidden(node: Record<string, any>): boolean {
  const style = (node.style && typeof node.style === 'object' ? node.style : {}) as Record<
    string,
    any
  >;
  const pt = (
    node.presentationTransform && typeof node.presentationTransform === 'object'
      ? node.presentationTransform
      : null
  ) as Record<string, any> | null;
  return Boolean(
    node.hidden === true ||
      node.visible === false ||
      style.hidden === true ||
      style.display === 'none' ||
      style.opacity === 0 ||
      (pt && typeof pt.opacity === 'number' && pt.opacity <= 0)
  );
}

/**
 * Creates the full `window.__openpeachTest` runtime introspection & automation bridge.
 */
export function createTestBridge(adapter: OpenPeachTestBridgeAdapter): OpenPeachTestBridgeInstance {
  const nowFn = adapter.now ?? (() => Date.now());

  const styleOverrides = new Map<string, Record<string, unknown>>();
  const overrideAliases = new Map<string, string>();
  const animations = new Map<string, TrackedAnimation>();
  const animationTrace: AnimationTraceEvent[] = [];
  let traceEnabled = false;

  const requests: RecordedRequest[] = [];
  let requestSeq = 0;

  const logs: RecordedLogEntry[] = [];
  let logSeq = 0;

  let hoveredHit: OpenPeachInspectHit | null = null;
  const treeWaiters = new Set<() => void>();
  const activeWaitCleanups = new Set<() => void>();

  const localNav: NavigationSnapshot = {
    currentRoute: '/',
    stack: ['/'],
    tabIndex: 0,
    tabs: [],
    transitioning: false,
    deepLink: null,
  };

  const localKeyboard: FocusKeyboardSnapshot = {
    focusedNode: null,
    keyboardVisible: false,
    keyboardHeight: 0,
    keyboardFrame: null,
    inputValue: null,
    selectionStart: null,
    selectionEnd: null,
  };

  const localImageStats: ImageLoaderStats = {
    loaded: 0,
    pending: 0,
    failed: 0,
    cacheHits: 0,
    cacheMisses: 0,
    totalBytes: 0,
  };

  const localWorkletStats: WorkletSlotStats = {
    activeSlots: 0,
    peakSlots: 0,
    capacity: 64,
    executions: 0,
    averageDurationMs: 0,
  };

  let localWorkerState: WorkerDebugState = {
    mode: 'single-thread-fallback',
    topology: ['host', 'tenant', 'shell', 'compositor'],
    sharedArrayBuffer: {
      supported: typeof SharedArrayBuffer !== 'undefined',
      active: false,
      crossOriginIsolated: Boolean((globalThis as Record<string, any>).crossOriginIsolated),
    },
    webgpuGraphite: {
      preferredBackend: 'webgl2-ganesh',
      webgpuSupported: false,
      graphiteEligible: false,
    },
    backpressure: {
      threshold: 600,
      windowMs: 100,
      totalSent: 0,
      immediateSent: 0,
      coalescedBatches: 0,
      coalescedMessages: 0,
      droppedCount: 0,
    },
    workers: {
      tenant: { state: 'idle' },
      shell: { state: 'idle' },
      compositor: { state: 'idle' },
    },
    framesRendered: 0,
  };

  function buildIndex(): { root: IndexedNode | null; all: IndexedNode[] } {
    const rawRoot = unwrapScene(adapter.getScene());
    if (!rawRoot) return { root: null, all: [] };

    const all: IndexedNode[] = [];

    function walk(
      raw: Record<string, any>,
      parent: IndexedNode | null,
      path: string,
      depth: number,
      ancestors: string[],
      ancestorHidden: boolean,
      scrollAccumX: number,
      scrollAccumY: number
    ): IndexedNode {
      const type = typeof raw.type === 'string' && raw.type ? raw.type : 'Node';
      const id = asString(raw.id) ?? asString(raw.props?.id);
      const testID = asString(raw.testID) ?? asString(raw.props?.testID);
      const nodeId = id ?? testID ?? `${type}@${path}`;

      const baseStyle =
        raw.style && typeof raw.style === 'object' ? { ...(raw.style as Record<string, unknown>) } : {};
      const override =
        styleOverrides.get(nodeId) ??
        (id ? styleOverrides.get(id) : undefined) ??
        (testID ? styleOverrides.get(testID) : undefined);
      const mergedStyle = override ? { ...baseStyle, ...override } : baseStyle;

      const layout = extractRect(raw, false);
      const rawAbs = extractRect(raw, true);
      const pt = (
        raw.presentationTransform && typeof raw.presentationTransform === 'object'
          ? raw.presentationTransform
          : {}
      ) as Record<string, any>;
      const absolutePosition: RectBox = {
        x: Math.round((rawAbs.x + asFinite(pt.translateX, 0) - scrollAccumX) * 100) / 100,
        y: Math.round((rawAbs.y + asFinite(pt.translateY, 0) - scrollAccumY) * 100) / 100,
        width: Math.round(rawAbs.width * 100) / 100,
        height: Math.round(rawAbs.height * 100) / 100,
      };

      const role = inferRole(raw);
      const pressable = isPressableNode(raw, role);
      const scrollable = isScrollableRaw(raw, role);
      const accessibilityLabel =
        asString(raw.accessibilityLabel) ??
        asString(raw.props?.accessibilityLabel) ??
        asString(raw.label);
      const accessibilityHint =
        asString(raw.accessibilityHint) ??
        asString(raw.props?.accessibilityHint) ??
        asString(raw.hint);
      const rawState =
        raw.accessibilityState && typeof raw.accessibilityState === 'object'
          ? { ...(raw.accessibilityState as Record<string, unknown>) }
          : raw.props?.accessibilityState && typeof raw.props.accessibilityState === 'object'
            ? { ...(raw.props.accessibilityState as Record<string, unknown>) }
            : null;
      const rawValue =
        raw.accessibilityValue !== undefined
          ? raw.accessibilityValue
          : raw.props?.accessibilityValue !== undefined
            ? raw.props.accessibilityValue
            : typeof raw.value === 'string' || typeof raw.value === 'number'
              ? raw.value
              : null;

      const text =
        typeof raw.text === 'string'
          ? raw.text
          : typeof raw.props?.text === 'string'
            ? raw.props.text
            : null;

      const rawChildren = Array.isArray(raw.children) ? raw.children : [];
      const accessible = Boolean(
        raw.accessible === true ||
          raw.props?.accessible === true ||
          pressable ||
          scrollable ||
          accessibilityLabel !== null ||
          accessibilityHint !== null ||
          role === 'heading' ||
          role === 'textbox' ||
          role === 'image' ||
          role === 'img'
      );

      const info: OpenPeachNodeInfo = {
        nodeId,
        type,
        id,
        testID,
        text,
        style: mergedStyle,
        layout,
        absolutePosition,
        childCount: rawChildren.length,
        pressed: Boolean(raw.pressed === true || raw.props?.pressed === true),
        pressable,
        accessible,
        accessibilityLabel,
        accessibilityRole: role,
        accessibilityHint,
        accessibilityState: rawState,
        accessibilityValue:
          rawValue && typeof rawValue === 'object'
            ? { ...(rawValue as Record<string, unknown>) }
            : (rawValue as string | number | null),
      };

      const nextAncestors = [...ancestors, formatSegment(info)];
      const selfHidden =
        ancestorHidden ||
        isRawHidden(raw) ||
        mergedStyle.hidden === true ||
        mergedStyle.display === 'none' ||
        mergedStyle.opacity === 0;

      const scrollOffsetX = asFinite(raw.scrollOffsetX, 0);
      const scrollOffsetY = asFinite(raw.scrollOffsetY ?? raw.scrollOffset, 0);
      const metrics = (
        raw.scrollMetrics && typeof raw.scrollMetrics === 'object' ? raw.scrollMetrics : null
      ) as Record<string, any> | null;

      const indexed: IndexedNode = {
        raw,
        info,
        parent,
        children: [],
        depth,
        ancestorPath: nextAncestors,
        hiddenByAncestor: selfHidden,
        scrollable,
        scrollOffsetX,
        scrollOffsetY,
        contentWidth: metrics ? asFinite(metrics.contentWidth, layout.width) : layout.width,
        contentHeight: metrics ? asFinite(metrics.contentHeight, layout.height) : layout.height,
      };
      all.push(indexed);

      for (let i = 0; i < rawChildren.length; i++) {
        const child = rawChildren[i];
        if (!child || typeof child !== 'object') continue;
        const childIndexed = walk(
          child as Record<string, any>,
          indexed,
          `${path}.${i}`,
          depth + 1,
          nextAncestors,
          selfHidden,
          scrollAccumX + scrollOffsetX,
          scrollAccumY + scrollOffsetY
        );
        indexed.children.push(childIndexed);
      }

      return indexed;
    }

    const root = walk(rawRoot, null, '0', 0, [], false, 0, 0);
    return { root, all };
  }

  function locateIndexedById(id: string): IndexedNode | null {
    const { all } = buildIndex();
    return (
      all.find((n) => n.info.id === id) ??
      all.find((n) => n.info.nodeId === id) ??
      all.find((n) => n.info.testID === id) ??
      null
    );
  }

  function isIndexedVisible(node: IndexedNode): boolean {
    if (node.hiddenByAncestor) return false;
    const pos = node.info.absolutePosition;
    if (pos.width <= 0 || pos.height <= 0) return false;
    const vp = adapter.getViewport?.() ?? null;
    if (vp && vp.width > 0 && vp.height > 0) {
      if (
        pos.x + pos.width <= 0 ||
        pos.y + pos.height <= 0 ||
        pos.x >= vp.width ||
        pos.y >= vp.height
      ) {
        return false;
      }
    }
    return true;
  }

  function getMergedAnimations(): TrackedAnimation[] {
    const list: TrackedAnimation[] = [];
    const seen = new Set<string>();
    const external = adapter.getAnimations?.() ?? [];
    for (const a of external) {
      seen.add(a.id);
      list.push({ ...a });
    }
    for (const a of animations.values()) {
      if (!seen.has(a.id)) list.push({ ...a });
    }
    return list;
  }

  function pushTrace(ev: AnimationTraceEvent): void {
    if (!traceEnabled) return;
    animationTrace.push(ev);
    if (animationTrace.length > MAX_TRACE_EVENTS) {
      animationTrace.splice(0, animationTrace.length - MAX_TRACE_EVENTS);
    }
  }

  function hitTestIndexed(x: number, y: number): OpenPeachInspectHit | null {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const { root } = buildIndex();
    if (!root) return null;

    function walkHit(node: IndexedNode): IndexedNode | null {
      if (node.hiddenByAncestor) return null;
      for (let i = node.children.length - 1; i >= 0; i--) {
        const hit = walkHit(node.children[i]!);
        if (hit) return hit;
      }
      const b = node.info.absolutePosition;
      if (b.width > 0 && b.height > 0 && x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) {
        return node;
      }
      return null;
    }

    const hit = walkHit(root);
    if (!hit) return null;
    return {
      node: hit.info,
      ancestorPath: [...hit.ancestorPath],
      depth: hit.depth,
      bounds: { ...hit.info.absolutePosition },
    };
  }

  function dispatchPressForIndexed(target: IndexedNode | null): boolean {
    if (!target) return false;
    // Walk up to nearest pressable ancestor if target itself is e.g. a label Text inside a Button
    let current: IndexedNode | null = target;
    let pressTarget: IndexedNode = target;
    while (current) {
      if (
        typeof current.raw.onPress === 'function' ||
        typeof current.raw.props?.onPress === 'function' ||
        current.info.pressable
      ) {
        pressTarget = current;
        break;
      }
      current = current.parent;
    }

    const bounds = pressTarget.info.absolutePosition;
    const cx = bounds.x + bounds.width / 2;
    const cy = bounds.y + bounds.height / 2;

    if (typeof pressTarget.raw.onPress === 'function') {
      pressTarget.raw.onPress({ x: cx, y: cy, frameNumber: 0 });
      return true;
    }
    if (typeof pressTarget.raw.props?.onPress === 'function') {
      pressTarget.raw.props.onPress({ x: cx, y: cy, frameNumber: 0 });
      return true;
    }
    if (adapter.onPress) {
      const res = adapter.onPress(pressTarget.info);
      return res !== false;
    }
    if (adapter.onTap) {
      const res = adapter.onTap(cx, cy, pressTarget.info);
      return res !== false;
    }
    return false;
  }

  function getNavSnapshot(): NavigationSnapshot {
    const ext = adapter.getNavigationSnapshot?.();
    return ext ? { ...localNav, ...ext } : { ...localNav, stack: [...localNav.stack], tabs: [...localNav.tabs] };
  }

  function isNavIdle(): boolean {
    const nav = getNavSnapshot();
    if (nav.transitioning) return false;
    const activeTransition = getMergedAnimations().some(
      (a) => a.status === 'running' && (a.kind === 'transition' || a.property === 'navigation')
    );
    return !activeTransition;
  }

  const api: OpenPeachTestBridge = {
    findByText(text, opts) {
      const exact = opts?.exact === true;
      const { all } = buildIndex();
      return all.find((n) => matchStringOrRegex(n.info.text, text, exact))?.info ?? null;
    },

    findById(id) {
      return locateIndexedById(id)?.info ?? null;
    },

    findByTestId(testID) {
      const { all } = buildIndex();
      return all.find((n) => n.info.testID === testID)?.info ?? null;
    },

    findByLabel(label, opts) {
      const exact = opts?.exact === true;
      const { all } = buildIndex();
      return all.find((n) => matchStringOrRegex(n.info.accessibilityLabel, label, exact))?.info ?? null;
    },

    findByRole(role) {
      const target = role.toLowerCase();
      const { all } = buildIndex();
      return all.find((n) => n.info.accessibilityRole?.toLowerCase() === target)?.info ?? null;
    },

    findAllByRole(role) {
      const target = role.toLowerCase();
      const { all } = buildIndex();
      return all
        .filter((n) => n.info.accessibilityRole?.toLowerCase() === target)
        .map((n) => n.info);
    },

    findByA11yState(stateOrKey, expectedValue = true) {
      const expected: Record<string, unknown> =
        typeof stateOrKey === 'string' ? { [stateOrKey]: expectedValue } : stateOrKey;
      const { all } = buildIndex();
      return all.find((n) => matchA11yState(n.info.accessibilityState, expected))?.info ?? null;
    },

    queryAll(filter = {}) {
      const { all } = buildIndex();
      return all
        .filter(({ info }) => {
          if (filter.type !== undefined) {
            const types = Array.isArray(filter.type) ? filter.type : [filter.type];
            if (!types.includes(info.type)) return false;
          }
          if (filter.hasText !== undefined) {
            if (typeof filter.hasText === 'boolean') {
              const present = info.text !== null && info.text.length > 0;
              if (present !== filter.hasText) return false;
            } else if (!matchStringOrRegex(info.text, filter.hasText, false)) {
              return false;
            }
          }
          if (filter.hasId !== undefined) {
            if (typeof filter.hasId === 'boolean') {
              const present = info.id !== null || info.testID !== null;
              if (present !== filter.hasId) return false;
            } else if (info.id !== filter.hasId && info.testID !== filter.hasId && info.nodeId !== filter.hasId) {
              return false;
            }
          }
          if (filter.hasRole !== undefined) {
            if (typeof filter.hasRole === 'boolean') {
              const present = info.accessibilityRole !== null;
              if (present !== filter.hasRole) return false;
            } else if (info.accessibilityRole?.toLowerCase() !== filter.hasRole.toLowerCase()) {
              return false;
            }
          }
          if (filter.hasLabel !== undefined) {
            if (typeof filter.hasLabel === 'boolean') {
              const present = info.accessibilityLabel !== null && info.accessibilityLabel.length > 0;
              if (present !== filter.hasLabel) return false;
            } else if (!matchStringOrRegex(info.accessibilityLabel, filter.hasLabel, false)) {
              return false;
            }
          }
          if (filter.hasHint !== undefined) {
            if (typeof filter.hasHint === 'boolean') {
              const present = info.accessibilityHint !== null && info.accessibilityHint.length > 0;
              if (present !== filter.hasHint) return false;
            } else if (!matchStringOrRegex(info.accessibilityHint, filter.hasHint, false)) {
              return false;
            }
          }
          if (filter.hasState !== undefined) {
            if (typeof filter.hasState === 'boolean') {
              const present =
                info.accessibilityState !== null && Object.keys(info.accessibilityState).length > 0;
              if (present !== filter.hasState) return false;
            } else if (typeof filter.hasState === 'string') {
              if (!info.accessibilityState || !info.accessibilityState[filter.hasState]) return false;
            } else if (!matchA11yState(info.accessibilityState, filter.hasState)) {
              return false;
            }
          }
          return true;
        })
        .map((n) => n.info);
    },

    getStyle(id) {
      const node = locateIndexedById(id);
      return node ? { ...node.info.style } : null;
    },

    getLayout(id) {
      const node = locateIndexedById(id);
      return node ? { ...node.info.layout } : null;
    },

    getAbsolutePosition(id) {
      const node = locateIndexedById(id);
      return node ? { ...node.info.absolutePosition } : null;
    },

    isVisible(id) {
      const node = locateIndexedById(id);
      return node ? isIndexedVisible(node) : false;
    },

    getNodeCount() {
      return buildIndex().all.length;
    },

    inspectAt(x, y) {
      return hitTestIndexed(x, y);
    },

    inspectHoverAt(x, y) {
      hoveredHit = hitTestIndexed(x, y);
      adapter.onHoverChange?.(hoveredHit);
      return hoveredHit;
    },

    inspectSetStyleOverride(id, stylePatch) {
      const node = locateIndexedById(id);
      if (stylePatch === null) {
        const keysToDelete = new Set<string>([id]);
        const aliased = overrideAliases.get(id);
        if (aliased) keysToDelete.add(aliased);
        if (node) {
          keysToDelete.add(node.info.nodeId);
          if (node.info.id) keysToDelete.add(node.info.id);
          if (node.info.testID) keysToDelete.add(node.info.testID);
        }
        let deleted = false;
        for (const key of keysToDelete) {
          if (styleOverrides.delete(key)) deleted = true;
        }
        for (const [alias, target] of overrideAliases.entries()) {
          if (keysToDelete.has(alias) || keysToDelete.has(target)) {
            overrideAliases.delete(alias);
          }
        }
        if (node || deleted) {
          adapter.onStyleOverride?.(node ? node.info.nodeId : aliased ?? id, null);
          return true;
        }
        return false;
      }
      if (!node) return false;
      const key = node.info.nodeId;
      const prev =
        styleOverrides.get(key) ??
        (node.info.id ? styleOverrides.get(node.info.id) : undefined) ??
        (node.info.testID ? styleOverrides.get(node.info.testID) : undefined) ??
        {};
      const next = { ...prev, ...stylePatch };
      styleOverrides.set(key, next);
      if (id !== key) overrideAliases.set(id, key);
      if (node.info.id && node.info.id !== key) overrideAliases.set(node.info.id, key);
      if (node.info.testID && node.info.testID !== key) overrideAliases.set(node.info.testID, key);
      adapter.onStyleOverride?.(key, next);
      return true;
    },

    dumpTree(maxDepth = Number.POSITIVE_INFINITY) {
      const { root } = buildIndex();
      if (!root) return '<empty>';
      const lines: string[] = [];
      const visit = (node: IndexedNode) => {
        if (node.depth > maxDepth) return;
        const indent = '  '.repeat(node.depth);
        const idPart = node.info.id
          ? `#${node.info.id}`
          : node.info.testID
            ? `[testID="${node.info.testID}"]`
            : '';
        const rolePart = node.info.accessibilityRole ? ` role=${node.info.accessibilityRole}` : '';
        const textPart = node.info.text !== null ? ` text=${JSON.stringify(node.info.text)}` : '';
        const b = node.info.absolutePosition;
        lines.push(
          `${indent}${node.info.type}${idPart}${rolePart}${textPart} (${b.x},${b.y} ${b.width}x${b.height})`
        );
        for (const child of node.children) visit(child);
      };
      visit(root);
      return lines.join('\n');
    },

    dumpAccessibilityTree(maxDepth = Number.POSITIVE_INFINITY) {
      const { root } = buildIndex();
      if (!root) return '<empty>';
      const lines: string[] = [];
      const visit = (node: IndexedNode, a11yDepth: number) => {
        if (a11yDepth > maxDepth) return;
        const info = node.info;
        const include = info.accessible || a11yDepth === 0;
        let nextDepth = a11yDepth;
        if (include) {
          const indent = '  '.repeat(a11yDepth);
          const role = info.accessibilityRole ?? info.type.toLowerCase();
          const labelPart = info.accessibilityLabel ? ` label=${JSON.stringify(info.accessibilityLabel)}` : '';
          const hintPart = info.accessibilityHint ? ` hint=${JSON.stringify(info.accessibilityHint)}` : '';
          const testIdPart = info.testID ? ` testID=${JSON.stringify(info.testID)}` : '';
          const statePart = info.accessibilityState
            ? ` state=${JSON.stringify(info.accessibilityState)}`
            : '';
          const valPart =
            info.accessibilityValue !== null
              ? ` value=${JSON.stringify(info.accessibilityValue)}`
              : '';
          lines.push(`${indent}[${role}]${labelPart}${hintPart}${testIdPart}${statePart}${valPart}`);
          nextDepth = a11yDepth + 1;
        }
        for (const child of node.children) visit(child, nextDepth);
      };
      visit(root, 0);
      return lines.join('\n');
    },

    waitForTree(timeoutMs = 5000) {
      try {
        if (buildIndex().all.length > 0) return Promise.resolve(true);
      } catch (err) {
        return Promise.reject(err);
      }
      return new Promise<boolean>((resolve, reject) => {
        let done = false;
        let pollTimer: ReturnType<typeof setInterval> | null = null;
        let deadlineTimer: ReturnType<typeof setTimeout> | null = null;

        const cleanup = () => {
          treeWaiters.delete(check);
          activeWaitCleanups.delete(cancel);
          if (pollTimer !== null) {
            clearInterval(pollTimer);
            pollTimer = null;
          }
          if (deadlineTimer !== null) {
            clearTimeout(deadlineTimer);
            deadlineTimer = null;
          }
        };

        const finish = (ok: boolean) => {
          if (done) return;
          done = true;
          cleanup();
          resolve(ok);
        };

        const fail = (err: unknown) => {
          if (done) return;
          done = true;
          cleanup();
          reject(err);
        };

        const cancel = () => finish(false);

        const check = () => {
          try {
            if (buildIndex().all.length > 0) finish(true);
          } catch (err) {
            fail(err);
          }
        };

        treeWaiters.add(check);
        activeWaitCleanups.add(cancel);
        pollTimer = setInterval(check, 16);
        deadlineTimer = setTimeout(() => {
          try {
            finish(buildIndex().all.length > 0);
          } catch (err) {
            fail(err);
          }
        }, Math.max(0, timeoutMs));
      });
    },

    waitForScreenTransitions(opts = {}) {
      const timeoutMs = opts.timeoutMs ?? 5000;
      const settleMs = opts.settleMs ?? 50;
      const pollIntervalMs = Math.max(5, opts.pollIntervalMs ?? 15);

      return new Promise<boolean>((resolve, reject) => {
        let done = false;
        let timer: ReturnType<typeof setInterval> | null = null;

        const cleanup = () => {
          activeWaitCleanups.delete(cancel);
          if (timer !== null) {
            clearInterval(timer);
            timer = null;
          }
        };

        const finish = (ok: boolean) => {
          if (done) return;
          done = true;
          cleanup();
          resolve(ok);
        };

        const fail = (err: unknown) => {
          if (done) return;
          done = true;
          cleanup();
          reject(err);
        };

        const cancel = () => finish(false);

        let start: number;
        let idleSince: number | null;
        try {
          start = nowFn();
          idleSince = isNavIdle() ? start : null;
        } catch (err) {
          reject(err);
          return;
        }
        if (idleSince !== null && settleMs <= 0) {
          resolve(true);
          return;
        }

        activeWaitCleanups.add(cancel);
        timer = setInterval(() => {
          try {
            const now = nowFn();
            if (isNavIdle()) {
              if (idleSince === null) idleSince = now;
              if (now - idleSince >= settleMs) {
                finish(true);
                return;
              }
            } else {
              idleSince = null;
            }
            if (now - start >= timeoutMs) {
              finish(false);
            }
          } catch (err) {
            fail(err);
          }
        }, pollIntervalMs);
      });
    },

    listAnimations() {
      return getMergedAnimations();
    },

    getAnimation(id) {
      return getMergedAnimations().find((a) => a.id === id) ?? null;
    },

    enableAnimationTrace() {
      traceEnabled = true;
    },

    disableAnimationTrace() {
      traceEnabled = false;
    },

    getAnimationTrace() {
      return animationTrace.map((e) => ({ ...e }));
    },

    getCullStats() {
      const { all } = buildIndex();
      const viewport = adapter.getViewport?.() ?? null;
      let visibleNodes = 0;
      for (const n of all) {
        if (isIndexedVisible(n)) visibleNodes += 1;
      }
      const totalNodes = all.length;
      const culledNodes = Math.max(0, totalNodes - visibleNodes);
      return {
        totalNodes,
        visibleNodes,
        culledNodes,
        cullRatio: totalNodes > 0 ? Math.round((culledNodes / totalNodes) * 1000) / 1000 : 0,
        viewport: viewport ? { ...viewport } : null,
      };
    },

    getImageLoaderStats() {
      const ext = adapter.getImageLoaderStats?.();
      return ext ? { ...localImageStats, ...ext } : { ...localImageStats };
    },

    getWorkletSlotStats() {
      const ext = adapter.getWorkletSlotStats?.();
      return ext ? { ...localWorkletStats, ...ext } : { ...localWorkletStats };
    },

    workerDebugState() {
      const ext = adapter.getWorkerDebugState?.();
      if (!ext) {
        return {
          ...localWorkerState,
          topology: [...localWorkerState.topology],
          sharedArrayBuffer: { ...localWorkerState.sharedArrayBuffer },
          webgpuGraphite: { ...localWorkerState.webgpuGraphite },
          backpressure: { ...localWorkerState.backpressure },
          workers: { ...localWorkerState.workers },
        };
      }
      return {
        ...localWorkerState,
        ...ext,
        sharedArrayBuffer: {
          ...localWorkerState.sharedArrayBuffer,
          ...(ext.sharedArrayBuffer ?? {}),
        },
        webgpuGraphite: {
          ...localWorkerState.webgpuGraphite,
          ...(ext.webgpuGraphite ?? {}),
        },
        backpressure: {
          ...localWorkerState.backpressure,
          ...(ext.backpressure ?? {}),
        },
        workers: {
          ...localWorkerState.workers,
          ...(ext.workers ?? {}),
        },
      };
    },

    getRequests(filter) {
      return requests
        .filter((r) => {
          if (filter?.method && r.method.toUpperCase() !== filter.method.toUpperCase()) return false;
          if (filter?.status !== undefined && r.status !== filter.status) return false;
          if (filter?.url !== undefined && !matchStringOrRegex(r.url, filter.url, false)) {
            return false;
          }
          return true;
        })
        .map((r) => ({ ...r }));
    },

    getFailedRequests() {
      return requests
        .filter((r) => r.error !== null || !r.ok || (r.status !== null && (r.status === 0 || r.status >= 400)))
        .map((r) => ({ ...r }));
    },

    getRequestCounts() {
      const byMethod: Record<string, number> = {};
      let pending = 0;
      let succeeded = 0;
      let failed = 0;
      for (const r of requests) {
        const m = r.method.toUpperCase();
        byMethod[m] = (byMethod[m] ?? 0) + 1;
        if (r.status === null && r.error === null) {
          pending += 1;
        } else if (r.error !== null || !r.ok || (r.status !== null && (r.status === 0 || r.status >= 400))) {
          failed += 1;
        } else {
          succeeded += 1;
        }
      }
      return {
        total: requests.length,
        pending,
        succeeded,
        failed,
        byMethod,
      };
    },

    clearRequests() {
      requests.length = 0;
    },

    getLogs(filter) {
      return logs
        .filter((l) => {
          if (filter?.level && l.level !== filter.level) return false;
          if (filter?.source && l.source !== filter.source) return false;
          return true;
        })
        .map((l) => ({ ...l }));
    },

    clearLogs() {
      logs.length = 0;
    },

    getFocusedNode() {
      const focusedId = adapter.getFocusedNodeId?.();
      if (focusedId) {
        return locateIndexedById(focusedId)?.info ?? null;
      }
      const { all } = buildIndex();
      return all.find((n) => n.raw.focused === true || n.raw.props?.focused === true)?.info ?? null;
    },

    getFocusKeyboardSnapshot() {
      const focusedNode = api.getFocusedNode();
      const ext = adapter.getKeyboardState?.() ?? {};
      const focusedIndexed = focusedNode ? locateIndexedById(focusedNode.nodeId) : null;
      const inputValue =
        ext.inputValue !== undefined
          ? ext.inputValue
          : focusedIndexed
            ? (asString(focusedIndexed.raw.value) ??
              asString(focusedIndexed.raw.props?.value) ??
              focusedIndexed.info.text)
            : localKeyboard.inputValue;
      return {
        ...localKeyboard,
        ...ext,
        focusedNode,
        inputValue,
        selectionStart:
          ext.selectionStart ??
          (typeof focusedIndexed?.raw.selectionStart === 'number'
            ? focusedIndexed.raw.selectionStart
            : localKeyboard.selectionStart),
        selectionEnd:
          ext.selectionEnd ??
          (typeof focusedIndexed?.raw.selectionEnd === 'number'
            ? focusedIndexed.raw.selectionEnd
            : localKeyboard.selectionEnd),
      };
    },

    getTextInputValue(id) {
      const node = locateIndexedById(id);
      if (!node) return null;
      if (typeof node.raw.value === 'string') return node.raw.value;
      if (typeof node.raw.props?.value === 'string') return node.raw.props.value;
      if (typeof node.info.text === 'string') return node.info.text;
      return '';
    },

    getScrollState(id) {
      const { all } = buildIndex();
      const target = id
        ? locateIndexedById(id)
        : all.find((n) => n.scrollable) ?? null;
      if (!target) return null;
      const metrics = (
        target.raw.scrollMetrics && typeof target.raw.scrollMetrics === 'object'
          ? target.raw.scrollMetrics
          : null
      ) as Record<string, any> | null;
      const viewportWidth = metrics
        ? asFinite(metrics.viewportWidth, target.info.layout.width)
        : target.info.layout.width;
      const viewportHeight = metrics
        ? asFinite(metrics.viewportHeight, target.info.layout.height)
        : target.info.layout.height;
      const contentWidth = metrics ? asFinite(metrics.contentWidth, viewportWidth) : target.contentWidth;
      const contentHeight = metrics ? asFinite(metrics.contentHeight, viewportHeight) : target.contentHeight;
      const maxScrollX = metrics
        ? asFinite(metrics.maxScrollX, Math.max(0, contentWidth - viewportWidth))
        : Math.max(0, contentWidth - viewportWidth);
      const maxScrollY = metrics
        ? asFinite(metrics.maxScrollY, Math.max(0, contentHeight - viewportHeight))
        : Math.max(0, contentHeight - viewportHeight);

      return {
        nodeId: target.info.nodeId,
        testID: target.info.testID,
        offsetX: target.scrollOffsetX,
        offsetY: target.scrollOffsetY,
        contentWidth,
        contentHeight,
        viewportWidth,
        viewportHeight,
        maxScrollX,
        maxScrollY,
      };
    },

    getNavigationSnapshot() {
      return getNavSnapshot();
    },

    isNavigationIdle() {
      return isNavIdle();
    },

    activatePressByText(text, opts) {
      const exact = opts?.exact === true;
      const { all } = buildIndex();
      const match =
        all.find((n) => matchStringOrRegex(n.info.text, text, exact)) ??
        all.find((n) => matchStringOrRegex(n.info.accessibilityLabel, text, exact)) ??
        null;
      return dispatchPressForIndexed(match);
    },

    activatePressById(id) {
      const match = locateIndexedById(id);
      return dispatchPressForIndexed(match);
    },

    openDeepLink(url) {
      if (typeof url !== 'string' || !url.trim()) return false;
      const trimmed = url.trim();
      localNav.deepLink = url;
      try {
        const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);
        let route: string;
        if (hasScheme) {
          const parsed = new URL(trimmed);
          if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            route = `${parsed.pathname || '/'}${parsed.search}`;
          } else {
            const hostPart = parsed.host ? `/${parsed.host}` : '';
            const pathPart =
              parsed.pathname && parsed.pathname !== '/'
                ? parsed.pathname.startsWith('/')
                  ? parsed.pathname
                  : `/${parsed.pathname}`
                : hostPart
                  ? ''
                  : '/';
            route = `${hostPart}${pathPart}${parsed.search}`;
          }
        } else {
          const parsed = new URL(trimmed, 'https://openpeach.local');
          route = `${parsed.pathname || '/'}${parsed.search}`;
        }
        localNav.currentRoute = route;
        if (localNav.stack[localNav.stack.length - 1] !== route) {
          localNav.stack.push(route);
        }
      } catch {
        localNav.currentRoute = trimmed;
        if (localNav.stack[localNav.stack.length - 1] !== trimmed) {
          localNav.stack.push(trimmed);
        }
      }
      if (adapter.onDeepLink) {
        const res = adapter.onDeepLink(url);
        return res !== false;
      }
      return true;
    },

    scrollTo(idOrOpts, opts) {
      const resolved: ScrollToOptions =
        typeof idOrOpts === 'string' ? { ...(opts ?? {}), id: idOrOpts } : { ...idOrOpts };
      const { all } = buildIndex();
      const target = resolved.id
        ? locateIndexedById(resolved.id)
        : all.find((n) => n.scrollable) ?? null;
      if (!target) return false;

      const prevY = target.scrollOffsetY;
      const nextX = typeof resolved.x === 'number' && Number.isFinite(resolved.x) ? resolved.x : target.scrollOffsetX;
      const nextY = typeof resolved.y === 'number' && Number.isFinite(resolved.y) ? resolved.y : target.scrollOffsetY;
      target.raw.scrollOffsetX = nextX;
      target.raw.scrollOffsetY = nextY;
      target.raw.scrollOffset = nextY;

      if (typeof target.raw.onScroll === 'function') {
        target.raw.onScroll(nextY - prevY);
      }
      if (adapter.onScrollTo) {
        const res = adapter.onScrollTo(target.info.nodeId, {
          x: nextX,
          y: nextY,
          animated: resolved.animated,
        });
        return res !== false;
      }
      return true;
    },
  };

  const controller: OpenPeachTestBridgeController = {
    notifyTreeUpdated() {
      for (const cb of treeWaiters) cb();
    },

    registerAnimation(anim) {
      const now = nowFn();
      const record: TrackedAnimation = {
        ...anim,
        startedAt: anim.startedAt ?? now,
        updatedAt: anim.updatedAt ?? now,
      };
      animations.set(record.id, record);
      pushTrace({
        timestamp: record.startedAt,
        animationId: record.id,
        nodeId: record.nodeId,
        event: 'start',
        value: record.value,
        progress: record.progress,
        property: record.property,
      });
      return { ...record };
    },

    updateAnimation(id, patch) {
      const existing = animations.get(id);
      if (!existing) return null;
      const updated: TrackedAnimation = {
        ...existing,
        ...patch,
        updatedAt: patch.updatedAt ?? nowFn(),
      };
      animations.set(id, updated);
      pushTrace({
        timestamp: updated.updatedAt,
        animationId: updated.id,
        nodeId: updated.nodeId,
        event: updated.status === 'cancelled' ? 'cancel' : updated.status === 'completed' ? 'complete' : 'frame',
        value: updated.value,
        progress: updated.progress,
        property: updated.property,
      });
      return { ...updated };
    },

    completeAnimation(id, finalValue) {
      const existing = animations.get(id);
      if (!existing) return null;
      return controller.updateAnimation(id, {
        status: 'completed',
        progress: 1,
        value: finalValue ?? existing.toValue ?? existing.value,
      });
    },

    recordRequest(req) {
      requestSeq += 1;
      const entry: RecordedRequest = {
        ...req,
        id: req.id ?? `req-${requestSeq}`,
        startedAt: req.startedAt ?? nowFn(),
      };
      requests.push(entry);
      if (requests.length > MAX_REQUESTS) {
        requests.splice(0, requests.length - MAX_REQUESTS);
      }
      return { ...entry };
    },

    recordLog(level, message, source = 'runtime', args) {
      logSeq += 1;
      const entry: RecordedLogEntry = {
        id: logSeq,
        timestamp: nowFn(),
        level,
        message,
        source,
        ...(args !== undefined ? { args } : {}),
      };
      logs.push(entry);
      if (logs.length > MAX_LOGS) {
        logs.splice(0, logs.length - MAX_LOGS);
      }
      return { ...entry };
    },

    setNavigationState(patch) {
      Object.assign(localNav, patch);
    },

    setKeyboardState(patch) {
      Object.assign(localKeyboard, patch);
    },

    setImageLoaderStats(patch) {
      Object.assign(localImageStats, patch);
    },

    setWorkletSlotStats(patch) {
      Object.assign(localWorkletStats, patch);
    },

    setWorkerDebugState(patch) {
      localWorkerState = {
        ...localWorkerState,
        ...patch,
        sharedArrayBuffer: {
          ...localWorkerState.sharedArrayBuffer,
          ...(patch.sharedArrayBuffer ?? {}),
        },
        webgpuGraphite: {
          ...localWorkerState.webgpuGraphite,
          ...(patch.webgpuGraphite ?? {}),
        },
        backpressure: {
          ...localWorkerState.backpressure,
          ...(patch.backpressure ?? {}),
        },
        workers: {
          ...localWorkerState.workers,
          ...(patch.workers ?? {}),
        },
      };
    },

    getHoveredHit() {
      return hoveredHit;
    },

    getStyleOverrides() {
      const out: Record<string, Record<string, unknown>> = {};
      for (const [k, v] of styleOverrides.entries()) {
        out[k] = { ...v };
      }
      return out;
    },
  };

  function install(targetWindow?: Record<string, any>): OpenPeachTestBridge {
    const host =
      targetWindow ??
      (typeof globalThis !== 'undefined' ? (globalThis as unknown as Record<string, any>) : null);
    if (host) {
      host.__openpeachTest = api;
      // Drop-in compatibility alias for Peach / SootSim test drivers.
      if (host.__sootsimTest === undefined || host.__sootsimTest === api) {
        host.__sootsimTest = api;
      }
    }
    return api;
  }

  function uninstall(targetWindow?: Record<string, any>): void {
    for (const cancel of Array.from(activeWaitCleanups)) {
      cancel();
    }
    activeWaitCleanups.clear();
    treeWaiters.clear();
    const host =
      targetWindow ??
      (typeof globalThis !== 'undefined' ? (globalThis as unknown as Record<string, any>) : null);
    if (host) {
      if (host.__openpeachTest === api) {
        delete host.__openpeachTest;
      }
      if (host.__sootsimTest === api) {
        delete host.__sootsimTest;
      }
    }
  }

  return { api, controller, install, uninstall };
}

/**
 * Convenience helper to create and install `window.__openpeachTest` in one call.
 */
export function installOpenPeachTestBridge(
  adapter: OpenPeachTestBridgeAdapter,
  targetWindow?: Record<string, any>
): OpenPeachTestBridgeInstance {
  const instance = createTestBridge(adapter);
  instance.install(targetWindow);
  return instance;
}
