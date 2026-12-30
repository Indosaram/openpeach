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
  insertBefore?(newNode: MirrorElementLike, referenceNode: MirrorElementLike | null): MirrorElementLike;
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
  hasDeepContent: boolean;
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

  const selfDeepContent =
    interactive ||
    scrollable ||
    tagName === 'h2' ||
    tagName === 'a' ||
    tagName === 'img' ||
    Boolean(accessible && (label || testID || hint));

  let hasDeepContent = selfDeepContent;
  if (!hasDeepContent) {
    for (let i = 0; i < children.length; i++) {
      if (children[i]!.hasDeepContent) {
        hasDeepContent = true;
        break;
      }
    }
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
    hasDeepContent,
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
  return node.hasDeepContent;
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

interface MirroredActionRef {
  nodeId: string;
  testID: string | null;
  role: string;
  label: string | null;
  bounds: A11yBounds;
  tagName: NormalizedA11ySource['tagName'];
  disabled: boolean;
  interactive: boolean;
  scrollable: boolean;
  centerX: number;
  centerY: number;
  lastScrollLeft: number;
  lastScrollTop: number;
  applyingScroll: boolean;
}

interface MirroredRecord {
  key: string;
  el: MirrorElementLike;
  tagName: NormalizedA11ySource['tagName'];
  parentEl: MirrorElementLike | null;
  lastNodeId: string | null;
  lastNodeType: string | null;
  lastRole: string | null;
  lastTestId: string | null;
  lastLabel: string | null;
  lastHint: string | null;
  lastValueNow: number | null;
  lastValueMin: number | null;
  lastValueMax: number | null;
  lastValueText: string | null;
  lastChecked: boolean | 'mixed' | null;
  lastDisabled: boolean;
  lastSelected: boolean | null;
  lastExpanded: boolean | null;
  lastBusy: boolean | null;
  lastPlaceholder: string | null;
  lastAlt: string | null;
  lastScrollable: boolean;
  lastText: string | null;
  lastValue: string | undefined;
  lastInputAttrValue: string | null;
  lastInputMin: string | null;
  lastInputMax: string | null;
  lastType: string | undefined;
  lastTabIndex: number | undefined;
  lastRelX: number;
  lastRelY: number;
  lastWidth: number;
  lastHeight: number;
  spacerEl: MirrorElementLike | null;
  spacerWidth: number;
  spacerHeight: number;
  actionRef: MirroredActionRef;
  cleanup: () => void;
  clickCleanup: (() => void) | null;
  scrollCleanup: (() => void) | null;
}

interface PendingScrollSync {
  record: MirroredRecord;
  node: NormalizedA11ySource;
  force: boolean;
}

function allocateRecordKey(
  baseId: string,
  frameKeyCounts: Map<string, number>,
  seenKeys: Set<string>
): string {
  let count = frameKeyCounts.get(baseId) ?? 0;
  let key = count === 0 ? baseId : `${baseId}#${count}`;
  while (seenKeys.has(key)) {
    count += 1;
    key = `${baseId}#${count}`;
  }
  frameKeyCounts.set(baseId, count + 1);
  seenKeys.add(key);
  return key;
}

function patchOptionalAttr(
  el: MirrorElementLike,
  name: string,
  nextVal: string | null
): void {
  if (nextVal === null) {
    el.removeAttribute?.(name);
  } else {
    el.setAttribute(name, nextVal);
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
  const recordsByKey = new Map<string, MirroredRecord>();
  let lastContainerMode: A11yMirrorMode | null = null;
  let lastContainerDepth: A11yMirrorDepth | null = null;
  let containerPositionInitialized = false;

  function cancelPendingTimer(): void {
    if (throttleTimer !== null) {
      clearTimerFn(throttleTimer);
      throttleTimer = null;
    }
    hasPendingScene = false;
    pendingScene = null;
  }

  function destroyRecord(record: MirroredRecord, detachFromParent: boolean): void {
    try {
      record.cleanup();
    } catch {
      // Ignore teardown listener failures
    }
    if (detachFromParent && record.parentEl) {
      try {
        record.parentEl.removeChild?.(record.el);
      } catch {
        // Ignore DOM detach failures
      }
    }
    record.parentEl = null;
    record.spacerEl = null;
  }

  function teardownMirroredElements(): void {
    for (const record of recordsByKey.values()) {
      destroyRecord(record, false);
    }
    recordsByKey.clear();
    clearContainer(container);
    mirroredCount = 0;
    snapshotNodes = [];
  }

  function getThrottleMs(): number {
    return mode === 'active' ? activeThrottleMs : delayedThrottleMs;
  }

  function attachClickListener(record: MirroredRecord): void {
    if (record.clickCleanup) return;
    const { el, actionRef } = record;
    const handler = (ev: any) => {
      ev?.stopPropagation?.();
      if (actionRef.tagName === 'a') ev?.preventDefault?.();
      if (actionRef.disabled) return;
      onAction({
        nodeId: actionRef.nodeId,
        testID: actionRef.testID,
        role: actionRef.role,
        label: actionRef.label,
        bounds: { ...actionRef.bounds },
        type: 'tap',
        x: actionRef.centerX,
        y: actionRef.centerY,
        originalEvent: ev,
      });
    };
    el.addEventListener('click', handler);
    record.clickCleanup = () => el.removeEventListener('click', handler);
  }

  function attachScrollListener(record: MirroredRecord): void {
    if (record.scrollCleanup) return;
    const { el, actionRef } = record;
    const handler = (ev: any) => {
      if (actionRef.applyingScroll) return;
      const target = ev?.target ?? el;
      const scrollLeft = asFiniteNumber(target?.scrollLeft, 0);
      const scrollTop = asFiniteNumber(target?.scrollTop, 0);
      const deltaX = scrollLeft - actionRef.lastScrollLeft;
      const deltaY = scrollTop - actionRef.lastScrollTop;
      actionRef.lastScrollLeft = scrollLeft;
      actionRef.lastScrollTop = scrollTop;
      onAction({
        nodeId: actionRef.nodeId,
        testID: actionRef.testID,
        role: actionRef.role,
        label: actionRef.label,
        bounds: { ...actionRef.bounds },
        type: 'scroll',
        scrollLeft,
        scrollTop,
        deltaX,
        deltaY,
        originalEvent: ev,
      });
    };
    el.addEventListener('scroll', handler);
    record.scrollCleanup = () => el.removeEventListener('scroll', handler);
  }

  function createMirroredRecord(
    key: string,
    node: NormalizedA11ySource,
    ariaRole: string
  ): MirroredRecord {
    if (!doc) {
      throw new Error('createA11yDomMirror requires a DOM document (global document or opts.document)');
    }
    const el = doc.createElement(node.tagName);

    // Static attributes & styles set once per element lifetime
    el.setAttribute('data-a11y-mirror', 'true');
    if (node.tagName === 'button') {
      el.setAttribute('type', 'button');
    } else if (node.tagName === 'a') {
      el.setAttribute('href', '#');
    } else if (node.tagName === 'h2') {
      el.setAttribute('aria-level', '2');
    }

    el.style.position = 'absolute';
    el.style.boxSizing = 'border-box';
    el.style.margin = '0';
    el.style.padding = '0';
    el.style.border = '0';
    el.style.background = 'transparent';
    el.style.color = 'transparent';

    const actionRef: MirroredActionRef = {
      nodeId: node.nodeId,
      testID: node.testID,
      role: ariaRole,
      label: node.label,
      bounds: { ...node.bounds },
      tagName: node.tagName,
      disabled: node.disabled,
      interactive: node.interactive,
      scrollable: node.scrollable,
      centerX: Math.round((node.bounds.x + node.bounds.width / 2) * 100) / 100,
      centerY: Math.round((node.bounds.y + node.bounds.height / 2) * 100) / 100,
      lastScrollLeft: node.scrollOffsetX,
      lastScrollTop: node.scrollOffsetY,
      applyingScroll: false,
    };

    const baseCleanups: Array<() => void> = [];
    const addBaseListener = (eventName: string, handler: (ev: any) => void) => {
      el.addEventListener(eventName, handler);
      baseCleanups.push(() => el.removeEventListener(eventName, handler));
    };

    if (node.tagName === 'input' || node.tagName === 'textarea') {
      addBaseListener('input', (ev: any) => {
        if (actionRef.disabled) return;
        const target = ev?.target ?? el;
        const value = typeof target?.value === 'string' ? target.value : String(target?.value ?? '');
        onAction({
          nodeId: actionRef.nodeId,
          testID: actionRef.testID,
          role: actionRef.role,
          label: actionRef.label,
          bounds: { ...actionRef.bounds },
          type: 'type',
          value,
          x: actionRef.centerX,
          y: actionRef.centerY,
          originalEvent: ev,
        });
      });
    }

    addBaseListener('keydown', (ev: any) => {
      if (ev?.target && ev.target !== el) return;
      ev?.stopPropagation?.();
      if (actionRef.disabled) return;
      onAction({
        nodeId: actionRef.nodeId,
        testID: actionRef.testID,
        role: actionRef.role,
        label: actionRef.label,
        bounds: { ...actionRef.bounds },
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

    addBaseListener('focus', (ev: any) => {
      onAction({
        nodeId: actionRef.nodeId,
        testID: actionRef.testID,
        role: actionRef.role,
        label: actionRef.label,
        bounds: { ...actionRef.bounds },
        type: 'focus',
        x: actionRef.centerX,
        y: actionRef.centerY,
        originalEvent: ev,
      });
    });

    const record: MirroredRecord = {
      key,
      el,
      tagName: node.tagName,
      parentEl: null,
      lastNodeId: null,
      lastNodeType: null,
      lastRole: null,
      lastTestId: null,
      lastLabel: null,
      lastHint: null,
      lastValueNow: null,
      lastValueMin: null,
      lastValueMax: null,
      lastValueText: null,
      lastChecked: null,
      lastDisabled: false,
      lastSelected: null,
      lastExpanded: null,
      lastBusy: null,
      lastPlaceholder: null,
      lastAlt: null,
      lastScrollable: false,
      lastText: null,
      lastValue: undefined,
      lastInputAttrValue: null,
      lastInputMin: null,
      lastInputMax: null,
      lastType: undefined,
      lastTabIndex: undefined,
      lastRelX: Number.NaN,
      lastRelY: Number.NaN,
      lastWidth: Number.NaN,
      lastHeight: Number.NaN,
      spacerEl: null,
      spacerWidth: Number.NaN,
      spacerHeight: Number.NaN,
      actionRef,
      cleanup: () => {
        for (let i = 0; i < baseCleanups.length; i++) {
          baseCleanups[i]!();
        }
        baseCleanups.length = 0;
        if (record.clickCleanup) {
          record.clickCleanup();
          record.clickCleanup = null;
        }
        if (record.scrollCleanup) {
          record.scrollCleanup();
          record.scrollCleanup = null;
        }
      },
      clickCleanup: null,
      scrollCleanup: null,
    };

    return record;
  }

  function reconcileScrollSpacer(record: MirroredRecord, node: NormalizedA11ySource): boolean {
    const needsSpacer = Boolean(
      node.scrollable &&
        doc &&
        ((node.contentWidth && node.contentWidth > node.bounds.width) ||
          (node.contentHeight && node.contentHeight > node.bounds.height))
    );

    if (!needsSpacer) {
      if (record.spacerEl) {
        record.el.removeChild?.(record.spacerEl);
        record.spacerEl = null;
        record.spacerWidth = Number.NaN;
        record.spacerHeight = Number.NaN;
        return true;
      }
      return false;
    }

    const widthNum = Math.max(node.bounds.width, node.contentWidth ?? node.bounds.width);
    const heightNum = Math.max(node.bounds.height, node.contentHeight ?? node.bounds.height);

    if (!record.spacerEl) {
      const spacer = doc!.createElement('div');
      spacer.setAttribute('aria-hidden', 'true');
      spacer.setAttribute('data-a11y-scroll-spacer', 'true');
      spacer.style.position = 'absolute';
      spacer.style.left = '0px';
      spacer.style.top = '0px';
      spacer.style.width = `${widthNum}px`;
      spacer.style.height = `${heightNum}px`;
      spacer.style.pointerEvents = 'none';
      record.spacerEl = spacer;
      record.spacerWidth = widthNum;
      record.spacerHeight = heightNum;
      return true;
    }

    let changed = false;
    if (record.spacerWidth !== widthNum) {
      record.spacerEl.style.width = `${widthNum}px`;
      record.spacerWidth = widthNum;
      changed = true;
    }
    if (record.spacerHeight !== heightNum) {
      record.spacerEl.style.height = `${heightNum}px`;
      record.spacerHeight = heightNum;
      changed = true;
    }
    return changed;
  }

  function syncScrollOffsets(
    record: MirroredRecord,
    node: NormalizedA11ySource,
    force: boolean
  ): void {
    if (!node.scrollable) return;
    const { el, actionRef } = record;
    const targetX = node.scrollOffsetX;
    const targetY = node.scrollOffsetY;
    if (!force && el.scrollLeft === targetX && el.scrollTop === targetY) {
      actionRef.lastScrollLeft = targetX;
      actionRef.lastScrollTop = targetY;
      return;
    }
    actionRef.applyingScroll = true;
    try {
      if (force || el.scrollLeft !== targetX) {
        el.scrollLeft = targetX;
      }
      if (force || el.scrollTop !== targetY) {
        el.scrollTop = targetY;
      }
      actionRef.lastScrollLeft = asFiniteNumber(el.scrollLeft, targetX);
      actionRef.lastScrollTop = asFiniteNumber(el.scrollTop, targetY);
    } finally {
      actionRef.applyingScroll = false;
    }
  }

  function patchMirroredRecord(
    record: MirroredRecord,
    node: NormalizedA11ySource,
    ariaRole: string,
    originX: number,
    originY: number
  ): void {
    const { el, actionRef } = record;

    // Update mutable actionRef so existing event listeners always see current frame state
    actionRef.nodeId = node.nodeId;
    actionRef.testID = node.testID;
    actionRef.role = ariaRole;
    actionRef.label = node.label;
    actionRef.bounds.x = node.bounds.x;
    actionRef.bounds.y = node.bounds.y;
    actionRef.bounds.width = node.bounds.width;
    actionRef.bounds.height = node.bounds.height;
    actionRef.disabled = node.disabled;
    actionRef.interactive = node.interactive;
    actionRef.scrollable = node.scrollable;
    actionRef.centerX = Math.round((node.bounds.x + node.bounds.width / 2) * 100) / 100;
    actionRef.centerY = Math.round((node.bounds.y + node.bounds.height / 2) * 100) / 100;

    // Core & ARIA attributes (monomorphic field checks; zero Map hashing)
    if (record.lastNodeId !== node.nodeId) {
      el.setAttribute('data-node-id', node.nodeId);
      record.lastNodeId = node.nodeId;
    }
    if (record.lastNodeType !== node.type) {
      el.setAttribute('data-node-type', node.type);
      record.lastNodeType = node.type;
    }
    if (record.lastRole !== ariaRole) {
      el.setAttribute('role', ariaRole);
      record.lastRole = ariaRole;
    }
    if (record.lastTestId !== node.testID) {
      patchOptionalAttr(el, 'data-testid', node.testID);
      record.lastTestId = node.testID;
    }
    if (record.lastLabel !== node.label) {
      patchOptionalAttr(el, 'aria-label', node.label);
      record.lastLabel = node.label;
    }
    if (record.lastHint !== node.hint) {
      patchOptionalAttr(el, 'aria-hint', node.hint);
      patchOptionalAttr(el, 'aria-description', node.hint);
      record.lastHint = node.hint;
    }
    if (record.lastValueNow !== node.valueNow) {
      patchOptionalAttr(el, 'aria-valuenow', node.valueNow !== null ? String(node.valueNow) : null);
      record.lastValueNow = node.valueNow;
    }
    if (record.lastValueMin !== node.valueMin) {
      patchOptionalAttr(el, 'aria-valuemin', node.valueMin !== null ? String(node.valueMin) : null);
      record.lastValueMin = node.valueMin;
    }
    if (record.lastValueMax !== node.valueMax) {
      patchOptionalAttr(el, 'aria-valuemax', node.valueMax !== null ? String(node.valueMax) : null);
      record.lastValueMax = node.valueMax;
    }
    if (record.lastValueText !== node.valueText) {
      patchOptionalAttr(el, 'aria-valuetext', node.valueText);
      record.lastValueText = node.valueText;
    }
    if (record.lastChecked !== node.checked) {
      patchOptionalAttr(el, 'aria-checked', node.checked !== null ? String(node.checked) : null);
      record.lastChecked = node.checked;
    }
    if (record.lastSelected !== node.selected) {
      patchOptionalAttr(el, 'aria-selected', node.selected !== null ? String(node.selected) : null);
      record.lastSelected = node.selected;
    }
    if (record.lastExpanded !== node.expanded) {
      patchOptionalAttr(el, 'aria-expanded', node.expanded !== null ? String(node.expanded) : null);
      record.lastExpanded = node.expanded;
    }
    if (record.lastBusy !== node.busy) {
      patchOptionalAttr(el, 'aria-busy', node.busy !== null ? String(node.busy) : null);
      record.lastBusy = node.busy;
    }
    const disabledChanged = record.lastDisabled !== node.disabled;
    if (disabledChanged) {
      patchOptionalAttr(el, 'aria-disabled', node.disabled ? 'true' : null);
      record.lastDisabled = node.disabled;
    }

    // Tag-specific properties & attributes
    if (node.tagName === 'button') {
      if (disabledChanged) {
        el.disabled = node.disabled;
        patchOptionalAttr(el, 'disabled', node.disabled ? '' : null);
      }
      if (record.lastText !== node.label) {
        el.textContent = node.label ?? '';
        record.lastText = node.label;
      }
    } else if (node.tagName === 'a' || node.tagName === 'h2' || node.tagName === 'span') {
      if (record.lastText !== node.label) {
        el.textContent = node.label ?? '';
        record.lastText = node.label;
      }
    } else if (node.tagName === 'img') {
      const nextAlt = node.label ?? '';
      if (record.lastAlt !== nextAlt) {
        el.setAttribute('alt', nextAlt);
        record.lastAlt = nextAlt;
      }
    } else if (node.tagName === 'input') {
      const inputType = node.inputType ?? 'text';
      if (record.lastType !== inputType) {
        el.setAttribute('type', inputType);
        el.type = inputType;
        record.lastType = inputType;
      }
      if (inputType === 'range') {
        const nextMin = node.valueMin !== null ? String(node.valueMin) : null;
        if (record.lastInputMin !== nextMin) {
          patchOptionalAttr(el, 'min', nextMin);
          record.lastInputMin = nextMin;
        }
        const nextMax = node.valueMax !== null ? String(node.valueMax) : null;
        if (record.lastInputMax !== nextMax) {
          patchOptionalAttr(el, 'max', nextMax);
          record.lastInputMax = nextMax;
        }
        if (record.lastPlaceholder !== null) {
          el.removeAttribute?.('placeholder');
          record.lastPlaceholder = null;
        }
        const nextAttrVal = node.valueNow !== null ? String(node.valueNow) : null;
        if (nextAttrVal !== null && record.lastValue !== nextAttrVal) {
          el.value = nextAttrVal;
          record.lastValue = nextAttrVal;
        }
        if (record.lastInputAttrValue !== nextAttrVal) {
          patchOptionalAttr(el, 'value', nextAttrVal);
          record.lastInputAttrValue = nextAttrVal;
        }
      } else {
        if (record.lastInputMin !== null) {
          el.removeAttribute?.('min');
          record.lastInputMin = null;
        }
        if (record.lastInputMax !== null) {
          el.removeAttribute?.('max');
          record.lastInputMax = null;
        }
        const val = node.inputValue ?? '';
        if (record.lastValue !== val) {
          el.value = val;
          record.lastValue = val;
        }
        if (record.lastInputAttrValue !== val) {
          el.setAttribute('value', val);
          record.lastInputAttrValue = val;
        }
        if (record.lastPlaceholder !== node.placeholder) {
          patchOptionalAttr(el, 'placeholder', node.placeholder);
          record.lastPlaceholder = node.placeholder;
        }
      }
      if (disabledChanged) {
        el.disabled = node.disabled;
        patchOptionalAttr(el, 'disabled', node.disabled ? '' : null);
      }
    } else if (node.tagName === 'textarea') {
      const val = node.inputValue ?? '';
      if (record.lastValue !== val) {
        el.value = val;
        record.lastValue = val;
      }
      if (record.lastText !== val) {
        el.textContent = val;
        record.lastText = val;
      }
      if (record.lastPlaceholder !== node.placeholder) {
        patchOptionalAttr(el, 'placeholder', node.placeholder);
        record.lastPlaceholder = node.placeholder;
      }
      if (disabledChanged) {
        el.disabled = node.disabled;
        patchOptionalAttr(el, 'disabled', node.disabled ? '' : null);
      }
    }

    // Dynamic layout styles (numeric comparison avoids `${n}px` string allocation on unchanged frames)
    const relX = Math.round((node.bounds.x - originX) * 100) / 100;
    const relY = Math.round((node.bounds.y - originY) * 100) / 100;
    if (record.lastRelX !== relX) {
      el.style.left = `${relX}px`;
      record.lastRelX = relX;
    }
    if (record.lastRelY !== relY) {
      el.style.top = `${relY}px`;
      record.lastRelY = relY;
    }
    if (record.lastWidth !== node.bounds.width) {
      el.style.width = `${node.bounds.width}px`;
      record.lastWidth = node.bounds.width;
    }
    if (record.lastHeight !== node.bounds.height) {
      el.style.height = `${node.bounds.height}px`;
      record.lastHeight = node.bounds.height;
    }

    // Scrollable state & conditional listeners
    if (record.lastScrollable !== node.scrollable) {
      record.lastScrollable = node.scrollable;
      patchOptionalAttr(el, 'data-scrollable', node.scrollable ? 'true' : null);
      patchOptionalAttr(el, 'tabindex', node.scrollable ? '0' : null);
      if (node.scrollable) {
        if (record.lastTabIndex !== 0) {
          el.tabIndex = 0;
          record.lastTabIndex = 0;
        }
        el.style.overflow = 'auto';
        attachScrollListener(record);
      } else {
        if (record.lastTabIndex === 0) {
          el.tabIndex = -1;
          record.lastTabIndex = -1;
        }
        el.style.overflow = '';
        if (record.scrollCleanup) {
          record.scrollCleanup();
          record.scrollCleanup = null;
        }
      }
    }

    const needsClick = node.interactive || node.tagName === 'button' || node.tagName === 'a';
    if (needsClick) {
      if (!record.clickCleanup) attachClickListener(record);
    } else if (record.clickCleanup) {
      record.clickCleanup();
      record.clickCleanup = null;
    }
  }

  function reconcileNodeRecord(
    node: NormalizedA11ySource,
    parentEl: MirrorElementLike,
    originX: number,
    originY: number,
    frameKeyCounts: Map<string, number>,
    seenKeys: Set<string>
  ): {
    record: MirroredRecord;
    isNew: boolean;
    snapshot: A11yMirroredNodeSnapshot;
  } {
    const key = allocateRecordKey(node.nodeId, frameKeyCounts, seenKeys);
    const ariaRole = mapAriaRole(node);
    let record = recordsByKey.get(key);
    let isNew = false;

    if (record && record.tagName !== node.tagName) {
      destroyRecord(record, true);
      recordsByKey.delete(key);
      record = undefined;
    }

    if (!record) {
      record = createMirroredRecord(key, node, ariaRole);
      recordsByKey.set(key, record);
      isNew = true;
    } else if (record.parentEl && record.parentEl !== parentEl) {
      record.parentEl.removeChild?.(record.el);
      record.parentEl = null;
    }

    record.parentEl = parentEl;
    patchMirroredRecord(record, node, ariaRole, originX, originY);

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

    return { record, isNew, snapshot };
  }

  function reconcileChildren(
    parentEl: MirrorElementLike,
    desiredChildren: MirrorElementLike[]
  ): void {
    const live = parentEl.children;
    if (live) {
      if (live.length === desiredChildren.length) {
        let same = true;
        for (let i = 0; i < desiredChildren.length; i++) {
          if (live[i] !== desiredChildren[i]) {
            same = false;
            break;
          }
        }
        if (same) return;
      }

      if (typeof parentEl.insertBefore === 'function') {
        const desiredSet = new Set(desiredChildren);
        for (let i = live.length - 1; i >= 0; i--) {
          const child = live[i]!;
          if (!desiredSet.has(child)) {
            parentEl.removeChild?.(child);
          }
        }
        for (let i = 0; i < desiredChildren.length; i++) {
          const desired = desiredChildren[i]!;
          const current = live[i] ?? null;
          if (current === desired) continue;
          if (current) {
            parentEl.insertBefore(desired, current);
          } else {
            parentEl.appendChild(desired);
          }
        }
        return;
      }

      let prefixLen = 0;
      const minLen = Math.min(live.length, desiredChildren.length);
      while (prefixLen < minLen && live[prefixLen] === desiredChildren[prefixLen]) {
        prefixLen += 1;
      }
      if (typeof parentEl.removeChild === 'function') {
        while (live.length > prefixLen) {
          parentEl.removeChild(live[prefixLen]!);
        }
      }
      for (let i = prefixLen; i < desiredChildren.length; i++) {
        parentEl.appendChild(desiredChildren[i]!);
      }
      return;
    }

    clearContainer(parentEl);
    for (let i = 0; i < desiredChildren.length; i++) {
      parentEl.appendChild(desiredChildren[i]!);
    }
  }

  function renderShallow(
    root: NormalizedA11ySource,
    frameKeyCounts: Map<string, number>,
    seenKeys: Set<string>,
    parentChildLists: Map<MirrorElementLike, MirrorElementLike[]>,
    pendingScrollSyncs: PendingScrollSync[]
  ): A11yMirroredNodeSnapshot[] {
    const out: A11yMirroredNodeSnapshot[] = [];
    const containerChildren: MirrorElementLike[] = [];
    parentChildLists.set(container, containerChildren);

    const visit = (node: NormalizedA11ySource) => {
      const include = shouldIncludeInShallow(node);
      if (include) {
        const { record, isNew, snapshot } = reconcileNodeRecord(
          node,
          container,
          0,
          0,
          frameKeyCounts,
          seenKeys
        );
        containerChildren.push(record.el);
        const spacerChanged = reconcileScrollSpacer(record, node);
        if (record.spacerEl) {
          parentChildLists.set(record.el, [record.spacerEl]);
        } else if (record.el.children && record.el.children.length > 0) {
          parentChildLists.set(record.el, []);
        }
        if (node.scrollable) {
          pendingScrollSyncs.push({ record, node, force: isNew || spacerChanged });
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
    parentChildren: MirrorElementLike[],
    originX: number,
    originY: number,
    frameKeyCounts: Map<string, number>,
    seenKeys: Set<string>,
    parentChildLists: Map<MirrorElementLike, MirrorElementLike[]>,
    pendingScrollSyncs: PendingScrollSync[]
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
        const childSnaps = renderDeep(
          child,
          parentEl,
          parentChildren,
          originX,
          originY,
          frameKeyCounts,
          seenKeys,
          parentChildLists,
          pendingScrollSyncs
        );
        for (let i = 0; i < childSnaps.length; i++) {
          promoted.push(childSnaps[i]!);
        }
      }
      return promoted;
    }

    const { record, isNew, snapshot } = reconcileNodeRecord(
      node,
      parentEl,
      originX,
      originY,
      frameKeyCounts,
      seenKeys
    );
    parentChildren.push(record.el);

    const spacerChanged = reconcileScrollSpacer(record, node);
    const ownChildren: MirrorElementLike[] = [];
    if (record.spacerEl) {
      ownChildren.push(record.spacerEl);
    }

    // Inputs & textareas cannot host child DOM elements; skip descending into them
    if (node.tagName !== 'input' && node.tagName !== 'textarea' && node.tagName !== 'img') {
      const nextOriginX = node.bounds.x - (node.scrollable ? node.scrollOffsetX : 0);
      const nextOriginY = node.bounds.y - (node.scrollable ? node.scrollOffsetY : 0);
      for (const child of node.children) {
        const childSnapshots = renderDeep(
          child,
          record.el,
          ownChildren,
          nextOriginX,
          nextOriginY,
          frameKeyCounts,
          seenKeys,
          parentChildLists,
          pendingScrollSyncs
        );
        for (let i = 0; i < childSnapshots.length; i++) {
          snapshot.children.push(childSnapshots[i]!);
        }
      }
    }

    if (ownChildren.length > 0 || (record.el.children && record.el.children.length > 0)) {
      parentChildLists.set(record.el, ownChildren);
    }

    if (node.scrollable) {
      pendingScrollSyncs.push({ record, node, force: isNew || spacerChanged });
    }

    return [snapshot];
  }

  function performSync(scene: unknown): void {
    if (disposed || mode === 'off') return;
    lastSyncAt = nowFn();

    const rawRoot = unwrapSceneRoot(scene);
    if (!rawRoot) {
      teardownMirroredElements();
      return;
    }
    const normalized = normalizeTree(rawRoot, '0', 0, 0);
    if (!normalized) {
      teardownMirroredElements();
      return;
    }

    if (lastContainerMode !== mode) {
      container.setAttribute('data-a11y-mirror-mode', mode);
      lastContainerMode = mode;
    }
    if (lastContainerDepth !== depth) {
      container.setAttribute('data-a11y-mirror-depth', depth);
      lastContainerDepth = depth;
    }
    if (!containerPositionInitialized) {
      if (!container.style.position) {
        container.style.position = 'relative';
      }
      containerPositionInitialized = true;
    }

    const seenKeys = new Set<string>();
    const frameKeyCounts = new Map<string, number>();
    const parentChildLists = new Map<MirrorElementLike, MirrorElementLike[]>();
    const pendingScrollSyncs: PendingScrollSync[] = [];

    if (depth === 'shallow') {
      snapshotNodes = renderShallow(
        normalized,
        frameKeyCounts,
        seenKeys,
        parentChildLists,
        pendingScrollSyncs
      );
    } else {
      const containerChildren: MirrorElementLike[] = [];
      parentChildLists.set(container, containerChildren);
      snapshotNodes = renderDeep(
        normalized,
        container,
        containerChildren,
        0,
        0,
        frameKeyCounts,
        seenKeys,
        parentChildLists,
        pendingScrollSyncs
      );
    }

    // Remove stale mirrored elements absent from this frame
    for (const [key, record] of recordsByKey) {
      if (!seenKeys.has(key)) {
        destroyRecord(record, true);
        recordsByKey.delete(key);
      }
    }

    // Reconcile sibling ordering top-down (Map insertion order starts with container)
    for (const [parentEl, desiredChildren] of parentChildLists) {
      reconcileChildren(parentEl, desiredChildren);
    }

    // Apply scroll offsets post-attach so browsers/clamping mocks preserve scrollTop/scrollLeft
    for (let i = 0; i < pendingScrollSyncs.length; i++) {
      const item = pendingScrollSyncs[i]!;
      syncScrollOffsets(item.record, item.node, item.force);
    }

    mirroredCount = seenKeys.size;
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
      lastContainerMode = 'off';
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
