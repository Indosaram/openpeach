/**
 * @openpeach/web — Accessibility DOM Mirror (`window.__openpeachA11y`)
 *
 * Mirrors OpenPeach `SceneNode` / `AccessibilityNode` trees into a real semantic
 * DOM container positioned with logical device bounds so screen readers and
 * browser automation tools can interact directly with the simulated app.
 *
 * Pure browser-safe TypeScript, zero external dependencies.
 */

export type A11yMirrorMode = 'off' | 'delayed' | 'active';
export type A11yMirrorDepth = 'shallow' | 'deep';

export interface A11yBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface A11yMirrorActionBase {
  nodeId: string;
  testID: string | null;
  role: string;
  label: string | null;
  bounds: A11yBounds;
  originalEvent?: unknown;
}

export type A11yMirrorAction =
  | (A11yMirrorActionBase & { type: 'tap'; x: number; y: number })
  | (A11yMirrorActionBase & { type: 'type'; value: string; x: number; y: number })
  | (A11yMirrorActionBase & {
      type: 'scroll';
      scrollLeft: number;
      scrollTop: number;
      deltaX: number;
      deltaY: number;
    })
  | (A11yMirrorActionBase & {
      type: 'key';
      key: string;
      code: string;
      shiftKey: boolean;
      ctrlKey: boolean;
      altKey: boolean;
      metaKey: boolean;
    })
  | (A11yMirrorActionBase & { type: 'focus'; x: number; y: number });

export type A11yMirrorActionHandler = (action: A11yMirrorAction) => void;

export interface MirrorStyleLike {
  [prop: string]: string;
}

export interface MirrorElementLike {
  tagName: string;
  style: MirrorStyleLike;
  textContent: string | null;
  value?: string;
  type?: string;
  disabled?: boolean;
  scrollLeft?: number;
  scrollTop?: number;
  tabIndex?: number;
  ownerDocument?: MirrorDocumentLike | null;
  setAttribute(name: string, value: string): void;
  getAttribute?(name: string): string | null;
  removeAttribute?(name: string): void;
  appendChild(child: MirrorElementLike): MirrorElementLike;
  removeChild?(child: MirrorElementLike): MirrorElementLike;
  addEventListener(type: string, listener: (event: any) => void): void;
  removeEventListener(type: string, listener: (event: any) => void): void;
  children?: ArrayLike<MirrorElementLike>;
  firstChild?: MirrorElementLike | null;
  innerHTML?: string;
}

export interface MirrorDocumentLike {
  createElement(tagName: string): MirrorElementLike;
}

export interface A11yMirroredNodeSnapshot {
  nodeId: string;
  tagName: string;
  role: string;
  testID: string | null;
  label: string | null;
  hint: string | null;
  value: string | number | null;
  checked: boolean | 'mixed' | null;
  disabled: boolean;
  scrollable: boolean;
  bounds: A11yBounds;
  children: A11yMirroredNodeSnapshot[];
}

export interface A11yMirrorSnapshot {
  mode: A11yMirrorMode;
  depth: A11yMirrorDepth;
  active: boolean;
  mirroredCount: number;
  lastSyncedAt: number | null;
  nodes: A11yMirroredNodeSnapshot[];
}

export interface A11yDomMirrorOptions {
  mode?: A11yMirrorMode;
  depth?: A11yMirrorDepth;
  delayedThrottleMs?: number;
  activeThrottleMs?: number;
  document?: MirrorDocumentLike;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

export interface A11yDomMirrorHandle {
  sync(scene: unknown): void;
  setMode(mode: A11yMirrorMode): void;
  setDepth(depth: A11yMirrorDepth): void;
  getMode(): A11yMirrorMode;
  getDepth(): A11yMirrorDepth;
  active(): boolean;
  getMirroredCount(): number;
  getSnapshot(): A11yMirrorSnapshot;
  flush(): void;
  dispose(): void;
}

export interface GlobalA11yMirrorHandle {
  active(): boolean;
  setMode(mode: A11yMirrorMode): void;
  setDepth(depth: A11yMirrorDepth): void;
  getMode(): A11yMirrorMode;
  getDepth(): A11yMirrorDepth;
  getMirroredCount(): number;
  getSnapshot(): A11yMirrorSnapshot;
  uninstall(): void;
}

export const DEFAULT_DELAYED_THROTTLE_MS = 100;
export const DEFAULT_ACTIVE_THROTTLE_MS = 30;

interface NormalizedA11ySource {
  nodeId: string;
  type: string;
  testID: string | null;
  role: string;
  tagName: 'button' | 'a' | 'input' | 'textarea' | 'h2' | 'img' | 'div' | 'span';
  inputType?: string;
  label: string | null;
  hint: string | null;
  text: string | null;
  placeholder: string | null;
  valueNow: number | null;
  valueMin: number | null;
  valueMax: number | null;
  valueText: string | null;
  inputValue: string | null;
  checked: boolean | 'mixed' | null;
  disabled: boolean;
  selected: boolean | null;
  expanded: boolean | null;
  busy: boolean | null;
  focused: boolean;
  interactive: boolean;
  accessible: boolean;
  scrollable: boolean;
  contentWidth: number | null;
  contentHeight: number | null;
  scrollOffsetX: number;
  scrollOffsetY: number;
  bounds: A11yBounds;
  children: NormalizedA11ySource[];
}

function asFiniteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function unwrapSceneRoot(scene: unknown): Record<string, any> | null {
  if (!scene || typeof scene !== 'object') return null;
  const obj = scene as Record<string, any>;
  if (obj.root && typeof obj.root === 'object') return obj.root as Record<string, any>;
  if (obj.scene && typeof obj.scene === 'object') return obj.scene as Record<string, any>;
  return obj;
}

function extractRawBounds(node: Record<string, any>): A11yBounds | null {
  const f =
    node.presentationRect ??
    node.bounds ??
    node.modelRect ??
    node.frame ??
    node.rect ??
    node.layout;
  if (f && typeof f === 'object') {
    const x = asFiniteNumber(f.x ?? f.left, Number.NaN);
    const y = asFiniteNumber(f.y ?? f.top, Number.NaN);
    const width = asFiniteNumber(f.width ?? f.w, Number.NaN);
    const height = asFiniteNumber(f.height ?? f.h, Number.NaN);
    if (
      Number.isFinite(x) &&
      Number.isFinite(y) &&
      Number.isFinite(width) &&
      Number.isFinite(height)
    ) {
      return { x, y, width, height };
    }
  }
  if (
    typeof node.x === 'number' &&
    Number.isFinite(node.x) &&
    typeof node.y === 'number' &&
    Number.isFinite(node.y) &&
    typeof node.width === 'number' &&
    Number.isFinite(node.width) &&
    typeof node.height === 'number' &&
    Number.isFinite(node.height)
  ) {
    return { x: node.x, y: node.y, width: node.width, height: node.height };
  }
  return null;
}

function isNodeHidden(node: Record<string, any>): boolean {
  const style = (node.style && typeof node.style === 'object' ? node.style : {}) as Record<
    string,
    any
  >;
  if (
    node.hidden === true ||
    node.visible === false ||
    style.hidden === true ||
    style.display === 'none' ||
    style.opacity === 0
  ) {
    return true;
  }
  const pt = node.presentationTransform as Record<string, any> | undefined;
  if (pt && typeof pt.opacity === 'number' && pt.opacity <= 0) {
    return true;
  }
  return false;
}

function inferRole(node: Record<string, any>): string {
  const explicit =
    asNonEmptyString(node.accessibilityRole) ??
    asNonEmptyString(node.props?.accessibilityRole) ??
    asNonEmptyString(node.role);
  if (explicit) return explicit.toLowerCase();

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
    case 'TextInput':
    case 'TextField':
    case 'TextArea':
    case 'SearchBar':
      return type === 'SearchBar' ? 'search' : 'textbox';
    case 'Switch':
      return 'switch';
    case 'Checkbox':
      return 'checkbox';
    case 'Slider':
      return 'slider';
    case 'Image':
      return 'img';
    case 'Heading':
    case 'H1':
    case 'H2':
    case 'H3':
    case 'Header':
      return 'heading';
    case 'ScrollView':
    case 'FlatList':
    case 'SectionList':
      return 'scrollview';
    case 'Text':
      return 'text';
    default:
      if (typeof node.onPress === 'function' || typeof node.props?.onPress === 'function') {
        return 'button';
      }
      if (
        typeof node.onChangeText === 'function' ||
        typeof node.props?.onChangeText === 'function' ||
        node.editable === true
      ) {
        return 'textbox';
      }
      return 'generic';
  }
}

function isScrollableNode(node: Record<string, any>, role: string): boolean {
  const type = typeof node.type === 'string' ? node.type : '';
  const style = (node.style && typeof node.style === 'object' ? node.style : {}) as Record<
    string,
    any
  >;
  return (
    role === 'scrollview' ||
    type === 'ScrollView' ||
    type === 'FlatList' ||
    type === 'SectionList' ||
    style.overflow === 'scroll' ||
    typeof node.onScroll === 'function' ||
    Boolean(
      node.scrollMetrics &&
        (asFiniteNumber(node.scrollMetrics.maxScrollY, 0) > 0 ||
          asFiniteNumber(node.scrollMetrics.maxScrollX, 0) > 0)
    )
  );
}

function isMultilineInput(node: Record<string, any>): boolean {
  const type = typeof node.type === 'string' ? node.type : '';
  const props = (node.props && typeof node.props === 'object' ? node.props : {}) as Record<
    string,
    any
  >;
  return (
    type === 'TextArea' ||
    node.multiline === true ||
    props.multiline === true ||
    asFiniteNumber(node.numberOfLines ?? props.numberOfLines, 1) > 1
  );
}

function chooseSemanticTag(
  node: Record<string, any>,
  role: string,
  interactive: boolean,
  scrollable: boolean
): { tagName: NormalizedA11ySource['tagName']; inputType?: string } {
  const type = typeof node.type === 'string' ? node.type : '';
  const props = (node.props && typeof node.props === 'object' ? node.props : {}) as Record<
    string,
    any
  >;

  if (role === 'link' || type === 'Link') {
    return { tagName: 'a' };
  }
  if (role === 'heading' || role === 'header' || /^H[1-6]$/i.test(type) || type === 'Heading') {
    return { tagName: 'h2' };
  }
  if (
    role === 'textbox' ||
    role === 'textarea' ||
    role === 'search' ||
    role === 'searchbox' ||
    type === 'TextInput' ||
    type === 'TextField' ||
    type === 'TextArea' ||
    type === 'SearchBar'
  ) {
    if (isMultilineInput(node)) {
      return { tagName: 'textarea' };
    }
    const inputType =
      node.secureTextEntry === true || props.secureTextEntry === true
        ? 'password'
        : role === 'search' || role === 'searchbox' || type === 'SearchBar'
          ? 'search'
          : 'text';
    return { tagName: 'input', inputType };
  }
  if (role === 'slider' || role === 'adjustable' || type === 'Slider') {
    return { tagName: 'input', inputType: 'range' };
  }
  if (scrollable) {
    return { tagName: 'div' };
  }
  if (
    role === 'button' ||
    role === 'tab' ||
    role === 'switch' ||
    role === 'checkbox' ||
    role === 'radio' ||
    role === 'menuitem' ||
    role === 'imagebutton' ||
    interactive
  ) {
    return { tagName: 'button' };
  }
  if (role === 'img' || role === 'image' || type === 'Image') {
    return { tagName: 'img' };
  }
  if (role === 'text' || type === 'Text') {
    return { tagName: 'span' };
  }
  return { tagName: 'div' };
}

function collectDescendantText(node: Record<string, any>): string | null {
  const own = asNonEmptyString(node.text);
  if (own) return own;
  const children = Array.isArray(node.children) ? node.children : [];
  const parts: string[] = [];
  for (const child of children) {
    if (!child || typeof child !== 'object') continue;
    const t = collectDescendantText(child as Record<string, any>);
    if (t) parts.push(t);
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

function parseAccessibilityState(node: Record<string, any>): {
  checked: boolean | 'mixed' | null;
  disabled: boolean;
  selected: boolean | null;
  expanded: boolean | null;
  busy: boolean | null;
} {
  const state = (
    node.accessibilityState && typeof node.accessibilityState === 'object'
      ? node.accessibilityState
      : node.props?.accessibilityState && typeof node.props.accessibilityState === 'object'
        ? node.props.accessibilityState
        : {}
  ) as Record<string, any>;

  let checked: boolean | 'mixed' | null = null;
  if (typeof state.checked === 'boolean' || state.checked === 'mixed') {
    checked = state.checked;
  } else if (typeof node.checked === 'boolean') {
    checked = node.checked;
  } else if (typeof node.value === 'boolean' && (node.type === 'Switch' || node.type === 'Checkbox')) {
    checked = node.value;
  }

  const disabled = Boolean(state.disabled === true || node.disabled === true || node.props?.disabled === true);
  const selected = typeof state.selected === 'boolean' ? state.selected : null;
  const expanded = typeof state.expanded === 'boolean' ? state.expanded : null;
  const busy = typeof state.busy === 'boolean' ? state.busy : null;
  return { checked, disabled, selected, expanded, busy };
}

function parseAccessibilityValue(node: Record<string, any>): {
  valueNow: number | null;
  valueMin: number | null;
  valueMax: number | null;
  valueText: string | null;
  inputValue: string | null;
} {
  const a11yVal = (
    node.accessibilityValue && typeof node.accessibilityValue === 'object'
      ? node.accessibilityValue
      : node.props?.accessibilityValue && typeof node.props.accessibilityValue === 'object'
        ? node.props.accessibilityValue
        : null
  ) as Record<string, any> | null;

  let valueNow: number | null = null;
  let valueMin: number | null = null;
  let valueMax: number | null = null;
  let valueText: string | null = null;

  if (a11yVal) {
    if (typeof a11yVal.now === 'number' && Number.isFinite(a11yVal.now)) valueNow = a11yVal.now;
    if (typeof a11yVal.min === 'number' && Number.isFinite(a11yVal.min)) valueMin = a11yVal.min;
    if (typeof a11yVal.max === 'number' && Number.isFinite(a11yVal.max)) valueMax = a11yVal.max;
    valueText = asNonEmptyString(a11yVal.text);
  }
  if (valueNow === null && typeof node.value === 'number' && Number.isFinite(node.value)) {
    valueNow = node.value;
  }
  if (valueMin === null && typeof node.minimumValue === 'number' && Number.isFinite(node.minimumValue)) {
    valueMin = node.minimumValue;
  }
  if (valueMax === null && typeof node.maximumValue === 'number' && Number.isFinite(node.maximumValue)) {
    valueMax = node.maximumValue;
  }

  let inputValue: string | null = null;
  if (typeof node.value === 'string') {
    inputValue = node.value;
  } else if (typeof node.props?.value === 'string') {
    inputValue = node.props.value;
  } else if (
    (node.type === 'TextInput' || node.type === 'TextField' || node.type === 'TextArea' || node.type === 'SearchBar') &&
    typeof node.text === 'string'
  ) {
    inputValue = node.text;
  }

  return { valueNow, valueMin, valueMax, valueText, inputValue };
}

function normalizeTree(
  node: Record<string, any> | null,
  path: string,
  scrollAccumX: number,
  scrollAccumY: number
): NormalizedA11ySource | null {
  if (!node || typeof node !== 'object' || isNodeHidden(node)) return null;

  const rawBounds = extractRawBounds(node) ?? { x: 0, y: 0, width: 0, height: 0 };
  const pt = (
    node.presentationTransform && typeof node.presentationTransform === 'object'
      ? node.presentationTransform
      : {}
  ) as Record<string, any>;
  const tx = asFiniteNumber(pt.translateX, 0);
  const ty = asFiniteNumber(pt.translateY, 0);

  const bounds: A11yBounds = {
    x: Math.round((rawBounds.x + tx - scrollAccumX) * 100) / 100,
    y: Math.round((rawBounds.y + ty - scrollAccumY) * 100) / 100,
    width: Math.max(0, Math.round(rawBounds.width * 100) / 100),
    height: Math.max(0, Math.round(rawBounds.height * 100) / 100),
  };

  const role = inferRole(node);
  const scrollable = isScrollableNode(node, role);
  const interactive = Boolean(
    node.interactive === true ||
      typeof node.onPress === 'function' ||
      typeof node.props?.onPress === 'function' ||
      typeof node.onChangeText === 'function' ||
      typeof node.props?.onChangeText === 'function' ||
      typeof node.onValueChange === 'function' ||
      typeof node.props?.onValueChange === 'function' ||
      node.editable === true ||
      role === 'button' ||
      role === 'link' ||
      role === 'textbox' ||
      role === 'textarea' ||
      role === 'search' ||
      role === 'searchbox' ||
      role === 'switch' ||
      role === 'checkbox' ||
      role === 'radio' ||
      role === 'tab' ||
      role === 'slider' ||
      role === 'adjustable' ||
      role === 'menuitem'
  );

  const { tagName, inputType } = chooseSemanticTag(node, role, interactive, scrollable);
  const testID =
    asNonEmptyString(node.testID) ??
    asNonEmptyString(node.props?.testID) ??
    asNonEmptyString(node.id);
  const nodeId =
    asNonEmptyString(node.id) ??
    testID ??
    `${typeof node.type === 'string' && node.type ? node.type : 'Node'}@${path}`;

  const explicitLabel =
    asNonEmptyString(node.accessibilityLabel) ??
    asNonEmptyString(node.props?.accessibilityLabel) ??
    asNonEmptyString(node.label);
  const text = asNonEmptyString(node.text);
  const placeholder = asNonEmptyString(node.placeholder) ?? asNonEmptyString(node.props?.placeholder);
  const label =
    explicitLabel ??
    text ??
    (interactive ? collectDescendantText(node) : null) ??
    placeholder ??
    null;

  const hint =
    asNonEmptyString(node.accessibilityHint) ??
    asNonEmptyString(node.props?.accessibilityHint) ??
    asNonEmptyString(node.hint);

  const state = parseAccessibilityState(node);
  const values = parseAccessibilityValue(node);

  const accessible = Boolean(
    node.accessible === true ||
      node.props?.accessible === true ||
      interactive ||
      scrollable ||
      explicitLabel !== null ||
      hint !== null ||
      role === 'heading' ||
      role === 'header' ||
      role === 'img' ||
      role === 'image' ||
      role === 'alert' ||
      (role === 'text' && text !== null)
  );

  const scrollOffsetX = asFiniteNumber(node.scrollOffsetX, 0);
  const scrollOffsetY = asFiniteNumber(node.scrollOffsetY ?? node.scrollOffset, 0);
  const metrics = (
    node.scrollMetrics && typeof node.scrollMetrics === 'object' ? node.scrollMetrics : null
  ) as Record<string, any> | null;
  const contentWidth = metrics ? asFiniteNumber(metrics.contentWidth, bounds.width) : null;
  const contentHeight = metrics ? asFiniteNumber(metrics.contentHeight, bounds.height) : null;

  const rawChildren = Array.isArray(node.children) ? node.children : [];
  const children: NormalizedA11ySource[] = [];
  for (let i = 0; i < rawChildren.length; i++) {
    const child = rawChildren[i];
    if (!child || typeof child !== 'object') continue;
    const normalizedChild = normalizeTree(
      child as Record<string, any>,
      `${path}.${i}`,
      scrollAccumX + scrollOffsetX,
      scrollAccumY + scrollOffsetY
    );
    if (normalizedChild) children.push(normalizedChild);
  }

  return {
    nodeId,
    type: typeof node.type === 'string' && node.type ? node.type : 'Node',
    testID,
    role,
    tagName,
    inputType,
    label,
    hint,
    text,
    placeholder,
    valueNow: values.valueNow,
    valueMin: values.valueMin,
    valueMax: values.valueMax,
    valueText: values.valueText,
    inputValue: values.inputValue,
    checked: state.checked,
    disabled: state.disabled,
    selected: state.selected,
    expanded: state.expanded,
    busy: state.busy,
    focused: Boolean(node.focused),
    interactive,
    accessible,
    scrollable,
    contentWidth,
    contentHeight,
    scrollOffsetX,
    scrollOffsetY,
    bounds,
    children,
  };
}

function shouldIncludeInShallow(node: NormalizedA11ySource): boolean {
  if (node.bounds.width <= 0 || node.bounds.height <= 0) return false;
  if (node.interactive || node.scrollable) return true;
  if (node.tagName === 'h2' || node.tagName === 'a' || node.tagName === 'img') {
    return Boolean(node.label || node.testID);
  }
  if (node.testID && (node.accessible || node.label)) return true;
  if (node.accessible && node.label && node.children.length === 0) return true;
  return false;
}

function shouldIncludeInDeep(node: NormalizedA11ySource): boolean {
  if (node.interactive || node.scrollable) return true;
  if (node.tagName === 'h2' || node.tagName === 'a' || node.tagName === 'img') return true;
  if (node.accessible && (node.label || node.testID || node.hint)) return true;
  return node.children.some((child) => shouldIncludeInDeep(child));
}

function mapAriaRole(node: NormalizedA11ySource): string {
  switch (node.role) {
    case 'scrollview':
      return 'region';
    case 'header':
      return 'heading';
    case 'image':
      return 'img';
    case 'adjustable':
      return 'slider';
    case 'search':
      return 'searchbox';
    case 'generic':
      return node.scrollable ? 'region' : 'group';
    default:
      return node.role;
  }
}

function clearContainer(container: MirrorElementLike): void {
  if (typeof container.removeChild === 'function' && container.firstChild !== undefined) {
    while (container.firstChild) {
      container.removeChild(container.firstChild);
    }
    return;
  }
  if (typeof container.innerHTML === 'string') {
    container.innerHTML = '';
  }
}

/**
 * Creates a semantic Accessibility DOM Mirror bound to `container`.
 * Synchronizes OpenPeach scene/accessibility trees into positioned ARIA DOM
 * elements and forwards DOM `click`, `input`, `keydown`, `scroll`, and `focus`
 * interactions back into `onAction`.
 */
export function createA11yDomMirror(
  container: MirrorElementLike,
  onAction: A11yMirrorActionHandler,
  opts: A11yDomMirrorOptions = {}
): A11yDomMirrorHandle {
  let mode: A11yMirrorMode = opts.mode ?? 'delayed';
  let depth: A11yMirrorDepth = opts.depth ?? 'shallow';
  const delayedThrottleMs =
    typeof opts.delayedThrottleMs === 'number' && opts.delayedThrottleMs >= 0
      ? opts.delayedThrottleMs
      : DEFAULT_DELAYED_THROTTLE_MS;
  const activeThrottleMs =
    typeof opts.activeThrottleMs === 'number' && opts.activeThrottleMs >= 0
      ? opts.activeThrottleMs
      : DEFAULT_ACTIVE_THROTTLE_MS;

  const nowFn = opts.now ?? (() => Date.now());
  const setTimerFn = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimerFn = opts.clearTimer ?? ((id) => clearTimeout(id));
  const doc: MirrorDocumentLike | null =
    opts.document ??
    container.ownerDocument ??
    (typeof document !== 'undefined' ? (document as unknown as MirrorDocumentLike) : null);

  let disposed = false;
  let lastSyncAt: number | null = null;
  let lastScene: unknown = null;
  let pendingScene: unknown = null;
  let hasPendingScene = false;
  let throttleTimer: ReturnType<typeof setTimeout> | null = null;
  let mirroredCount = 0;
  let snapshotNodes: A11yMirroredNodeSnapshot[] = [];
  const detachCallbacks: Array<() => void> = [];

  function cancelPendingTimer(): void {
    if (throttleTimer !== null) {
      clearTimerFn(throttleTimer);
      throttleTimer = null;
    }
    hasPendingScene = false;
    pendingScene = null;
  }

  function teardownMirroredElements(): void {
    for (const detach of detachCallbacks) {
      try {
        detach();
      } catch {
        // Ignore teardown listener failures
      }
    }
    detachCallbacks.length = 0;
    clearContainer(container);
    mirroredCount = 0;
    snapshotNodes = [];
  }

  function getThrottleMs(): number {
    return mode === 'active' ? activeThrottleMs : delayedThrottleMs;
  }

  function appendScrollSpacer(el: MirrorElementLike, node: NormalizedA11ySource): void {
    if (
      !node.scrollable ||
      !doc ||
      !((node.contentWidth && node.contentWidth > node.bounds.width) ||
        (node.contentHeight && node.contentHeight > node.bounds.height))
    ) {
      return;
    }
    const spacer = doc.createElement('div');
    spacer.setAttribute('aria-hidden', 'true');
    spacer.setAttribute('data-a11y-scroll-spacer', 'true');
    spacer.style.position = 'absolute';
    spacer.style.left = '0px';
    spacer.style.top = '0px';
    spacer.style.width = `${Math.max(node.bounds.width, node.contentWidth ?? node.bounds.width)}px`;
    spacer.style.height = `${Math.max(node.bounds.height, node.contentHeight ?? node.bounds.height)}px`;
    spacer.style.pointerEvents = 'none';
    el.appendChild(spacer);
  }

  function createDomElementForNode(
    node: NormalizedA11ySource,
    originX: number,
    originY: number
  ): {
    el: MirrorElementLike;
    snapshot: A11yMirroredNodeSnapshot;
    applyScrollOffsets: () => void;
  } {
    if (!doc) {
      throw new Error('createA11yDomMirror requires a DOM document (global document or opts.document)');
    }
    const el = doc.createElement(node.tagName);
    const ariaRole = mapAriaRole(node);
    const relX = Math.round((node.bounds.x - originX) * 100) / 100;
    const relY = Math.round((node.bounds.y - originY) * 100) / 100;

    el.setAttribute('data-a11y-mirror', 'true');
    el.setAttribute('data-node-id', node.nodeId);
    el.setAttribute('data-node-type', node.type);
    el.setAttribute('role', ariaRole);
    if (node.testID) el.setAttribute('data-testid', node.testID);
    if (node.label) el.setAttribute('aria-label', node.label);
    if (node.hint) {
      el.setAttribute('aria-hint', node.hint);
      el.setAttribute('aria-description', node.hint);
    }
    if (node.valueNow !== null) {
      el.setAttribute('aria-valuenow', String(node.valueNow));
    }
    if (node.valueMin !== null) {
      el.setAttribute('aria-valuemin', String(node.valueMin));
    }
    if (node.valueMax !== null) {
      el.setAttribute('aria-valuemax', String(node.valueMax));
    }
    if (node.valueText !== null) {
      el.setAttribute('aria-valuetext', node.valueText);
    }
    if (node.checked !== null) {
      el.setAttribute('aria-checked', String(node.checked));
    }
    if (node.disabled) {
      el.setAttribute('aria-disabled', 'true');
    }
    if (node.selected !== null) {
      el.setAttribute('aria-selected', String(node.selected));
    }
    if (node.expanded !== null) {
      el.setAttribute('aria-expanded', String(node.expanded));
    }
    if (node.busy !== null) {
      el.setAttribute('aria-busy', String(node.busy));
    }

    if (node.tagName === 'button') {
      el.setAttribute('type', 'button');
      if (node.disabled) {
        el.disabled = true;
        el.setAttribute('disabled', '');
      }
      if (node.label) el.textContent = node.label;
    } else if (node.tagName === 'a') {
      el.setAttribute('href', '#');
      if (node.label) el.textContent = node.label;
    } else if (node.tagName === 'h2') {
      el.setAttribute('aria-level', '2');
      if (node.label) el.textContent = node.label;
    } else if (node.tagName === 'img') {
      el.setAttribute('alt', node.label ?? '');
    } else if (node.tagName === 'input') {
      const inputType = node.inputType ?? 'text';
      el.setAttribute('type', inputType);
      el.type = inputType;
      if (inputType === 'range') {
        if (node.valueMin !== null) el.setAttribute('min', String(node.valueMin));
        if (node.valueMax !== null) el.setAttribute('max', String(node.valueMax));
        if (node.valueNow !== null) {
          el.value = String(node.valueNow);
          el.setAttribute('value', String(node.valueNow));
        }
      } else {
        const val = node.inputValue ?? '';
        el.value = val;
        el.setAttribute('value', val);
        if (node.placeholder) el.setAttribute('placeholder', node.placeholder);
      }
      if (node.disabled) {
        el.disabled = true;
        el.setAttribute('disabled', '');
      }
    } else if (node.tagName === 'textarea') {
      const val = node.inputValue ?? '';
      el.value = val;
      el.textContent = val;
      if (node.placeholder) el.setAttribute('placeholder', node.placeholder);
      if (node.disabled) {
        el.disabled = true;
        el.setAttribute('disabled', '');
      }
    } else if (node.tagName === 'span') {
      if (node.label) el.textContent = node.label;
    }

    el.style.position = 'absolute';
    el.style.left = `${relX}px`;
    el.style.top = `${relY}px`;
    el.style.width = `${node.bounds.width}px`;
    el.style.height = `${node.bounds.height}px`;
    el.style.boxSizing = 'border-box';
    el.style.margin = '0';
    el.style.padding = '0';
    el.style.border = '0';
    el.style.background = 'transparent';
    el.style.color = 'transparent';

    if (node.scrollable) {
      el.setAttribute('data-scrollable', 'true');
      el.setAttribute('tabindex', '0');
      el.tabIndex = 0;
      el.style.overflow = 'auto';
    }

    const baseInfo: A11yMirrorActionBase = {
      nodeId: node.nodeId,
      testID: node.testID,
      role: ariaRole,
      label: node.label,
      bounds: { ...node.bounds },
    };
    const centerX = Math.round((node.bounds.x + node.bounds.width / 2) * 100) / 100;
    const centerY = Math.round((node.bounds.y + node.bounds.height / 2) * 100) / 100;

    let lastScrollLeft = node.scrollOffsetX;
    let lastScrollTop = node.scrollOffsetY;
    let applyingScroll = false;

    const applyScrollOffsets = () => {
      if (!node.scrollable) return;
      applyingScroll = true;
      try {
        el.scrollLeft = node.scrollOffsetX;
        el.scrollTop = node.scrollOffsetY;
        lastScrollLeft = asFiniteNumber(el.scrollLeft, node.scrollOffsetX);
        lastScrollTop = asFiniteNumber(el.scrollTop, node.scrollOffsetY);
      } finally {
        applyingScroll = false;
      }
    };

    const addListener = (eventName: string, handler: (ev: any) => void) => {
      el.addEventListener(eventName, handler);
      detachCallbacks.push(() => el.removeEventListener(eventName, handler));
    };

    if (node.interactive || node.tagName === 'button' || node.tagName === 'a') {
      addListener('click', (ev: any) => {
        ev?.stopPropagation?.();
        if (node.tagName === 'a') ev?.preventDefault?.();
        if (node.disabled) return;
        onAction({
          ...baseInfo,
          type: 'tap',
          x: centerX,
          y: centerY,
          originalEvent: ev,
        });
      });
    }

    if (node.tagName === 'input' || node.tagName === 'textarea') {
      addListener('input', (ev: any) => {
        if (node.disabled) return;
        const target = ev?.target ?? el;
        const value = typeof target?.value === 'string' ? target.value : String(target?.value ?? '');
        onAction({
          ...baseInfo,
          type: 'type',
          value,
          x: centerX,
          y: centerY,
          originalEvent: ev,
        });
      });
    }

    addListener('keydown', (ev: any) => {
      if (ev?.target && ev.target !== el) return;
      ev?.stopPropagation?.();
      if (node.disabled) return;
      onAction({
        ...baseInfo,
        type: 'key',
        key: typeof ev?.key === 'string' ? ev.key : '',
        code: typeof ev?.code === 'string' ? ev.code : '',
        shiftKey: Boolean(ev?.shiftKey),
        ctrlKey: Boolean(ev?.ctrlKey),
        altKey: Boolean(ev?.altKey),
        metaKey: Boolean(ev?.metaKey),
        originalEvent: ev,
      });
    });

    if (node.scrollable) {
      addListener('scroll', (ev: any) => {
        if (applyingScroll) return;
        const target = ev?.target ?? el;
        const scrollLeft = asFiniteNumber(target?.scrollLeft, 0);
        const scrollTop = asFiniteNumber(target?.scrollTop, 0);
        const deltaX = scrollLeft - lastScrollLeft;
        const deltaY = scrollTop - lastScrollTop;
        lastScrollLeft = scrollLeft;
        lastScrollTop = scrollTop;
        onAction({
          ...baseInfo,
          type: 'scroll',
          scrollLeft,
          scrollTop,
          deltaX,
          deltaY,
          originalEvent: ev,
        });
      });
    }

    addListener('focus', (ev: any) => {
      onAction({
        ...baseInfo,
        type: 'focus',
        x: centerX,
        y: centerY,
        originalEvent: ev,
      });
    });

    mirroredCount += 1;

    const snapshot: A11yMirroredNodeSnapshot = {
      nodeId: node.nodeId,
      tagName: node.tagName,
      role: ariaRole,
      testID: node.testID,
      label: node.label,
      hint: node.hint,
      value: node.valueNow ?? node.inputValue ?? node.valueText ?? null,
      checked: node.checked,
      disabled: node.disabled,
      scrollable: node.scrollable,
      bounds: { ...node.bounds },
      children: [],
    };

    return { el, snapshot, applyScrollOffsets };
  }

  function renderShallow(root: NormalizedA11ySource): A11yMirroredNodeSnapshot[] {
    const out: A11yMirroredNodeSnapshot[] = [];
    const visit = (node: NormalizedA11ySource) => {
      const include = shouldIncludeInShallow(node);
      if (include) {
        const { el, snapshot, applyScrollOffsets } = createDomElementForNode(node, 0, 0);
        container.appendChild(el);
        if (node.scrollable) {
          appendScrollSpacer(el, node);
          applyScrollOffsets();
        }
        out.push(snapshot);
        // For leaf interactive controls (buttons/links/inputs), don't duplicate purely decorative child text spans
        if (
          node.interactive &&
          !node.scrollable &&
          !node.children.some((c) => c.interactive || c.scrollable)
        ) {
          return;
        }
      }
      for (const child of node.children) {
        visit(child);
      }
    };
    visit(root);
    return out;
  }

  function renderDeep(
    node: NormalizedA11ySource,
    parentEl: MirrorElementLike,
    originX: number,
    originY: number
  ): A11yMirroredNodeSnapshot[] {
    if (!shouldIncludeInDeep(node)) return [];

    const includeSelf =
      node.interactive ||
      node.scrollable ||
      node.tagName === 'h2' ||
      node.tagName === 'a' ||
      node.tagName === 'img' ||
      Boolean(node.testID && node.accessible) ||
      (node.accessible && node.children.length === 0);

    if (!includeSelf) {
      const promoted: A11yMirroredNodeSnapshot[] = [];
      for (const child of node.children) {
        promoted.push(...renderDeep(child, parentEl, originX, originY));
      }
      return promoted;
    }

    const { el, snapshot, applyScrollOffsets } = createDomElementForNode(node, originX, originY);
    parentEl.appendChild(el);

    appendScrollSpacer(el, node);

    // Inputs & textareas cannot host child DOM elements; skip descending into them
    if (node.tagName !== 'input' && node.tagName !== 'textarea' && node.tagName !== 'img') {
      const nextOriginX = node.bounds.x - (node.scrollable ? node.scrollOffsetX : 0);
      const nextOriginY = node.bounds.y - (node.scrollable ? node.scrollOffsetY : 0);
      for (const child of node.children) {
        const childSnapshots = renderDeep(child, el, nextOriginX, nextOriginY);
        snapshot.children.push(...childSnapshots);
      }
    }

    if (node.scrollable) {
      applyScrollOffsets();
    }

    return [snapshot];
  }

  function performSync(scene: unknown): void {
    if (disposed || mode === 'off') return;
    teardownMirroredElements();
    lastSyncAt = nowFn();

    const rawRoot = unwrapSceneRoot(scene);
    if (!rawRoot) return;
    const normalized = normalizeTree(rawRoot, '0', 0, 0);
    if (!normalized) return;

    container.setAttribute('data-a11y-mirror-mode', mode);
    container.setAttribute('data-a11y-mirror-depth', depth);
    container.style.position = container.style.position || 'relative';

    if (depth === 'shallow') {
      snapshotNodes = renderShallow(normalized);
    } else {
      snapshotNodes = renderDeep(normalized, container, 0, 0);
    }
  }

  function sync(scene: unknown): void {
    if (disposed) return;
    lastScene = scene;
    if (mode === 'off') return;

    const now = nowFn();
    const throttleMs = getThrottleMs();
    if (lastSyncAt !== null && now < lastSyncAt) {
      lastSyncAt = now;
    }
    if (lastSyncAt === null || throttleMs <= 0 || now - lastSyncAt >= throttleMs) {
      cancelPendingTimer();
      performSync(scene);
      return;
    }

    pendingScene = scene;
    hasPendingScene = true;
    if (throttleTimer === null) {
      const waitMs = Math.min(throttleMs, Math.max(1, throttleMs - (now - lastSyncAt)));
      throttleTimer = setTimerFn(() => {
        throttleTimer = null;
        if (disposed || mode === 'off' || !hasPendingScene) return;
        const next = pendingScene;
        hasPendingScene = false;
        pendingScene = null;
        performSync(next);
      }, waitMs);
    }
  }

  function flush(): void {
    if (disposed || mode === 'off') return;
    if (hasPendingScene) {
      const next = pendingScene;
      cancelPendingTimer();
      performSync(next);
    }
  }

  function setMode(nextMode: A11yMirrorMode): void {
    if (disposed) return;
    if (nextMode !== 'off' && nextMode !== 'delayed' && nextMode !== 'active') {
      throw new Error(`Invalid A11yMirrorMode: ${String(nextMode)}`);
    }
    if (mode === nextMode) return;
    mode = nextMode;
    cancelPendingTimer();
    if (mode === 'off') {
      teardownMirroredElements();
      container.setAttribute('data-a11y-mirror-mode', 'off');
      return;
    }
    if (lastScene !== null) {
      performSync(lastScene);
    }
  }

  function setDepth(nextDepth: A11yMirrorDepth): void {
    if (disposed) return;
    if (nextDepth !== 'shallow' && nextDepth !== 'deep') {
      throw new Error(`Invalid A11yMirrorDepth: ${String(nextDepth)}`);
    }
    if (depth === nextDepth) return;
    depth = nextDepth;
    if (mode !== 'off' && lastScene !== null) {
      cancelPendingTimer();
      performSync(lastScene);
    }
  }

  function active(): boolean {
    return !disposed && mode !== 'off';
  }

  function getMirroredCount(): number {
    return mirroredCount;
  }

  function getSnapshot(): A11yMirrorSnapshot {
    return {
      mode,
      depth,
      active: active(),
      mirroredCount,
      lastSyncedAt: lastSyncAt,
      nodes: structuredCloneSafe(snapshotNodes),
    };
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    cancelPendingTimer();
    teardownMirroredElements();
    lastScene = null;
  }

  return {
    sync,
    setMode,
    setDepth,
    getMode: () => mode,
    getDepth: () => depth,
    active,
    getMirroredCount,
    getSnapshot,
    flush,
    dispose,
  };
}

function structuredCloneSafe<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value)) as T;
  }
}

/**
 * Installs `window.__openpeachA11y` delegating to the supplied mirror handle.
 */
export function installGlobalA11yMirrorHandle(
  mirror: A11yDomMirrorHandle,
  targetWindow?: Record<string, any>
): GlobalA11yMirrorHandle {
  const host =
    targetWindow ??
    (typeof globalThis !== 'undefined' ? (globalThis as unknown as Record<string, any>) : null);

  let uninstalled = false;
  const uninstall = () => {
    if (uninstalled) return;
    uninstalled = true;
    if (host && host.__openpeachA11y === handle) {
      delete host.__openpeachA11y;
    }
  };

  const handle: GlobalA11yMirrorHandle = {
    active: () => mirror.active(),
    setMode: (m: A11yMirrorMode) => mirror.setMode(m),
    setDepth: (d: A11yMirrorDepth) => mirror.setDepth(d),
    getMode: () => mirror.getMode(),
    getDepth: () => mirror.getDepth(),
    getMirroredCount: () => mirror.getMirroredCount(),
    getSnapshot: () => mirror.getSnapshot(),
    uninstall,
  };

  if (host) {
    host.__openpeachA11y = handle;
  }

  const origDispose = mirror.dispose;
  if (typeof origDispose === 'function') {
    mirror.dispose = () => {
      try {
        origDispose.call(mirror);
      } finally {
        uninstall();
      }
    };
  }

  return handle;
}
