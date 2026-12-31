/**
 * OpenPeach Detox-Compatible Driver (Detox 20.x API Surface)
 *
 * Provides a full drop-in Detox API surface (`by`, `element`, `expect`, `waitFor`, `device`)
 * backed by OpenPeach's deterministic `QARunner` and `FrameLoop`, while maintaining 100%
 * backwards compatibility with existing `createDetoxDriver(qaRunner)` callers.
 */

import { getVisualRectInScene } from '../../core/src/scene.ts';

export interface SceneRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SceneTransform {
  translateX?: number;
  translateY?: number;
  scale?: number;
  scaleX?: number;
  scaleY?: number;
  rotate?: number;
  opacity?: number;
}

export interface SceneNodeSemantics {
  role?: number;
  roleName?: string;
  boolValue?: boolean;
  numberValue?: number;
  textValue?: string;
  title?: string;
  disabled?: boolean;
}

export interface SceneNode {
  type: string;
  testID?: string;
  text?: string;
  value?: string | number | boolean;
  accessibilityRole?: string;
  accessibilityLabel?: string;
  accessibilityTraits?: string[] | string;
  accessibilityValue?: {
    text?: string;
    now?: number;
    min?: number;
    max?: number;
  };
  accessibilityState?: {
    disabled?: boolean;
    selected?: boolean;
    checked?: boolean | 'mixed';
    busy?: boolean;
    expanded?: boolean;
  };
  placeholder?: string;
  disabled?: boolean;
  enabled?: boolean;
  editable?: boolean;
  focused?: boolean;
  selected?: boolean;
  isOn?: boolean;
  checked?: boolean;
  sliderPosition?: number;
  scrollOffset?: number;
  scrollMetrics?: {
    contentWidth?: number;
    contentHeight?: number;
    viewportWidth?: number;
    viewportHeight?: number;
    maxScrollX?: number;
    maxScrollY?: number;
  };
  semantics?: SceneNodeSemantics;
  style?: {
    hidden?: boolean;
    opacity?: number;
    [key: string]: unknown;
  };
  props?: Record<string, unknown>;
  onPress?: (...args: any[]) => unknown;
  onLongPress?: (...args: any[]) => unknown;
  onChangeText?: (value: string) => unknown;
  onScroll?: (...args: any[]) => unknown;
  onSwipe?: (...args: any[]) => unknown;
  onPinch?: (...args: any[]) => unknown;
  onRotate?: (...args: any[]) => unknown;
  presentationRect?: SceneRect;
  modelRect?: SceneRect;
  presentationTransform?: SceneTransform;
  children?: SceneNode[];
  [key: string]: unknown;
}

export interface DetoxTraceEntry {
  action: 'tap' | 'typeText' | 'scroll';
  target: string;
  value?: string;
  deltaY?: number;
  frame: number;
  hash: string;
}

export interface QARunnerLike {
  loop: {
    scene: SceneNode | null;
    profile?: {
      id?: string;
      name?: string;
      os?: 'ios' | 'android' | string;
      width: number;
      height: number;
      scale?: number;
      fps?: number;
    };
    displayTimestampMs?: number;
    frameNumber?: number;
    frameDurationMs?: number;
    focusedTestId?: string | null;
    enqueueInput(event: any): void;
    step(dtMs?: number): { frameNumber: number; sceneHash: string; scene: SceneNode };
    computeSceneHash?(): string;
    dismissKeyboard?(): void;
  };
  trace: DetoxTraceEntry[];
  tap(testIDOrPoint: string | { x: number; y: number }): unknown;
  typeText(testID: string, value: string): unknown;
  scroll(testID: string, deltaY: number): unknown;
  advanceFrames?(count?: number): unknown;
}

export type DetoxDirection = 'up' | 'down' | 'left' | 'right';
export type DetoxEdge = 'top' | 'bottom' | 'left' | 'right';
export type DetoxSpeed = 'fast' | 'slow';
export type DetoxOrientation = 'portrait' | 'landscape';

export interface DetoxMatcherBase {
  and(other: DetoxMatcher): DetoxMatcher;
  withAncestor(ancestor: DetoxMatcher): DetoxMatcher;
  withDescendant(descendant: DetoxMatcher): DetoxMatcher;
}

export type DetoxMatcher = DetoxMatcherBase &
  (
    | { kind: 'id'; value: string | RegExp }
    | { kind: 'text'; value: string | RegExp }
    | { kind: 'label'; value: string | RegExp }
    | { kind: 'role'; value: string }
    | { kind: 'type'; value: string }
    | { kind: 'traits'; value: string[] }
    | { kind: 'and'; left: DetoxMatcher; right: DetoxMatcher }
    | { kind: 'withAncestor'; base: DetoxMatcher; ancestor: DetoxMatcher }
    | { kind: 'withDescendant'; base: DetoxMatcher; descendant: DetoxMatcher }
  );

export interface DetoxElementAttributes {
  identifier: string;
  text: string | undefined;
  label: string | undefined;
  value: string | number | boolean | undefined;
  enabled: boolean;
  visible: boolean;
  frame: SceneRect;
  elementSafeBounds: SceneRect;
  activationPoint: { x: number; y: number };
}

export interface DetoxScreenshotResult {
  name: string;
  path: string;
  width: number;
  height: number;
  buffer?: Uint8Array;
  rect?: SceneRect;
  fast?: boolean;
}

export interface DetoxLaunchAppOptions {
  newInstance?: boolean;
  delete?: boolean;
  url?: string;
  permissions?: Record<string, string>;
  launchArgs?: Record<string, unknown>;
  languageAndLocale?: { language?: string; locale?: string };
}

export interface DetoxElement {
  readonly matcher: DetoxMatcher;
  readonly index?: number;
  tap(point?: { x: number; y: number }): Promise<void>;
  tapAtPoint(point: { x: number; y: number }): Promise<void>;
  multiTap(times: number): Promise<void>;
  longPress(durationMs?: number): Promise<void>;
  longPressAndDrag(
    durationMs: number,
    startX: number,
    startY: number,
    targetElement: DetoxElement,
    endX: number,
    endY: number
  ): Promise<void>;
  typeText(text: string): Promise<void>;
  replaceText(text: string): Promise<void>;
  clearText(): Promise<void>;
  scroll(pixels: number, direction?: DetoxDirection): Promise<void>;
  scrollTo(edge: DetoxEdge): Promise<void>;
  swipe(direction: DetoxDirection, speed?: DetoxSpeed, percentage?: number): Promise<void>;
  pinch(scale: number, speed?: DetoxSpeed, angle?: number): Promise<void>;
  rotate(radians: number, speed?: DetoxSpeed): Promise<void>;
  adjustSliderToPosition(newPosition: number): Promise<void>;
  takeScreenshot(name: string): Promise<DetoxScreenshotResult>;
  getAttributes(): Promise<DetoxElementAttributes>;
  atIndex(index: number): DetoxElement;
}

export interface DetoxExpectationMethods {
  toExist(): Promise<void>;
  toNotExist(): Promise<void>;
  toBeVisible(percent?: number): Promise<void>;
  toBeNotVisible(): Promise<void>;
  toHaveText(expected: string | RegExp): Promise<void>;
  toNotHaveText(expected: string | RegExp): Promise<void>;
  toHaveId(id: string | RegExp): Promise<void>;
  toNotHaveId(id: string | RegExp): Promise<void>;
  toHaveLabel(label: string | RegExp): Promise<void>;
  toNotHaveLabel(label: string | RegExp): Promise<void>;
  toHaveAccessibilityRole(role: string): Promise<void>;
  toBeEnabled(): Promise<void>;
  toHaveValue(value: string | number | boolean): Promise<void>;
  toNotHaveValue(value: string | number | boolean): Promise<void>;
  toBeFocused(): Promise<void>;
  toBeNotFocused(): Promise<void>;
  toHaveSliderPosition(pos: number, tolerance?: number): Promise<void>;
  toHaveToggleValue(val: boolean): Promise<void>;
}

export interface DetoxExpectation extends DetoxExpectationMethods {
  readonly not: DetoxExpectation;
}

export interface DetoxWaitForWhileElement {
  scroll(
    pixels: number,
    direction?: DetoxDirection,
    startPositionX?: number,
    startPositionY?: number
  ): Promise<void>;
}

export interface DetoxWaitForAction {
  withTimeout(ms: number): Promise<void>;
  whileElement(scrollMatcher: DetoxMatcher): DetoxWaitForWhileElement;
}

export interface DetoxWaitForMethods {
  toExist(): DetoxWaitForAction;
  toNotExist(): DetoxWaitForAction;
  toBeVisible(percent?: number): DetoxWaitForAction;
  toBeNotVisible(): DetoxWaitForAction;
  toHaveText(expected: string | RegExp): DetoxWaitForAction;
  toNotHaveText(expected: string | RegExp): DetoxWaitForAction;
  toHaveValue(value: string | number | boolean): DetoxWaitForAction;
  toNotHaveValue(value: string | number | boolean): DetoxWaitForAction;
  toHaveLabel(label: string | RegExp): DetoxWaitForAction;
  toNotHaveLabel(label: string | RegExp): DetoxWaitForAction;
  toHaveId(id: string | RegExp): DetoxWaitForAction;
  toNotHaveId(id: string | RegExp): DetoxWaitForAction;
  toBeFocused(): DetoxWaitForAction;
  toBeNotFocused(): DetoxWaitForAction;
}

export interface DetoxWaitFor extends DetoxWaitForMethods {
  readonly not: DetoxWaitFor;
}

export interface DetoxDeviceState {
  platform: 'ios' | 'android';
  launched: boolean;
  terminated: boolean;
  inBackground: boolean;
  orientation: DetoxOrientation;
  location: { lat: number; lon: number } | null;
  lastUrl: string | null;
  lastLaunchOptions: DetoxLaunchAppOptions | null;
  urlBlacklist: string[];
  reloadCount: number;
  backCount: number;
  shakeCount: number;
  statusBar: Record<string, unknown> | null;
  biometricEnrolled: boolean;
  biometricMatchCount: number;
  biometricUnmatchCount: number;
  notifications: Array<Record<string, unknown>>;
  synchronizationEnabled: boolean;
}

export interface DetoxDevice {
  launchApp(opts?: DetoxLaunchAppOptions): Promise<void>;
  relaunchApp(opts?: DetoxLaunchAppOptions): Promise<void>;
  reloadReactNative(): Promise<void>;
  terminateApp(): Promise<void>;
  openURL(params: { url: string }): Promise<void>;
  takeScreenshot(name: string): Promise<DetoxScreenshotResult>;
  takeScreenshotFast(name: string): Promise<DetoxScreenshotResult>;
  getPlatform(): 'ios' | 'android';
  pressBack(): Promise<void>;
  setLocation(lat: number, lon: number): Promise<void>;
  sendToHome(): Promise<void>;
  setOrientation(orientation: DetoxOrientation): Promise<void>;
  installApp(): Promise<void>;
  uninstallApp(): Promise<void>;
  shake(): Promise<void>;
  setURLBlacklist(urls: string[]): Promise<void>;
  setStatusBar(flags: Record<string, unknown>): Promise<void>;
  resetStatusBar(): Promise<void>;
  setBiometricEnrollment(enrolled: boolean): Promise<void>;
  matchFace(): Promise<void>;
  unmatchFace(): Promise<void>;
  matchFinger(): Promise<void>;
  unmatchFinger(): Promise<void>;
  sendUserNotification(params: Record<string, unknown>): Promise<void>;
  disableSynchronization(): Promise<void>;
  enableSynchronization(): Promise<void>;
  readonly state: DetoxDeviceState;
}

export interface DetoxDriverOptions {
  platform?: 'ios' | 'android';
  getPlatform?: () => 'ios' | 'android';
  screenshotsDir?: string;
  /** Maximum iterations for `waitFor(...).whileElement(...).scroll(...)`. Defaults to 50. */
  maxScrollIterations?: number;
  /** When true, `waitFor().withTimeout(ms)` advances frames without wall-clock sleeps. */
  deterministicWait?: boolean;
  onScreenshot?: (info: {
    name: string;
    scene: SceneNode | null;
    element?: SceneNode;
    rect?: SceneRect;
    fast?: boolean;
  }) => Promise<string | DetoxScreenshotResult> | string | DetoxScreenshotResult;
  onLaunchApp?: (opts?: DetoxLaunchAppOptions) => Promise<void> | void;
  onTerminateApp?: () => Promise<void> | void;
  onReloadReactNative?: () => Promise<void> | void;
  onOpenURL?: (url: string) => Promise<void> | void;
  onPressBack?: () => Promise<void> | void;
  onSetLocation?: (lat: number, lon: number) => Promise<void> | void;
  onSendToHome?: () => Promise<void> | void;
  onSetOrientation?: (orientation: DetoxOrientation) => Promise<void> | void;
  onShake?: () => Promise<void> | void;
  onSetStatusBar?: (flags: Record<string, unknown>) => Promise<void> | void;
  onResetStatusBar?: () => Promise<void> | void;
  onSetBiometricEnrollment?: (enrolled: boolean) => Promise<void> | void;
  onMatchFace?: () => Promise<void> | void;
  onUnmatchFace?: () => Promise<void> | void;
  onMatchFinger?: () => Promise<void> | void;
  onUnmatchFinger?: () => Promise<void> | void;
  onSendUserNotification?: (params: Record<string, unknown>) => Promise<void> | void;
  onSetURLBlacklist?: (urls: string[]) => Promise<void> | void;
  onSynchronizationChange?: (enabled: boolean) => Promise<void> | void;
}

export interface DetoxDriver {
  by: {
    id(testID: string | RegExp): DetoxMatcher;
    text(text: string | RegExp): DetoxMatcher;
    label(label: string | RegExp): DetoxMatcher;
    role(role: string): DetoxMatcher;
    type(type: string): DetoxMatcher;
    traits(traits: string[]): DetoxMatcher;
  };
  element(matcher: DetoxMatcher): DetoxElement;
  expect(target: DetoxElement): DetoxExpectation;
  waitFor(target: DetoxElement): DetoxWaitFor;
  device: DetoxDevice;
}

// ---------------------------------------------------------------------------
// Matching Helpers (Detox 20.x Semantics)
// ---------------------------------------------------------------------------

/**
 * Matches a string candidate against an exact string or a Detox 20.x full-value RegExp.
 * RegExp flags preserve `i`, `s`, and `u`, explicitly dropping stateful `g`/`y` and
 * multiline `m` so `^...$` anchors strictly to start/end of the entire string.
 */
export function matchDetoxValue(
  candidate: string | undefined | null,
  expected: string | RegExp
): boolean {
  if (typeof candidate !== 'string') return false;
  if (typeof expected === 'string') {
    return candidate === expected;
  }
  const safeFlags = expected.flags.replace(/[^isu]/g, '');
  const fullPattern = new RegExp(`^(?:${expected.source})$`, safeFlags);
  return fullPattern.test(candidate);
}

function formatExpectedValue(value: string | RegExp): string {
  return value instanceof RegExp ? value.toString() : JSON.stringify(value);
}

function describeMatcher(matcher: DetoxMatcher): string {
  switch (matcher.kind) {
    case 'id':
      return `by.id(${formatExpectedValue(matcher.value)})`;
    case 'text':
      return `by.text(${formatExpectedValue(matcher.value)})`;
    case 'label':
      return `by.label(${formatExpectedValue(matcher.value)})`;
    case 'role':
      return `by.role(${JSON.stringify(matcher.value)})`;
    case 'type':
      return `by.type(${JSON.stringify(matcher.value)})`;
    case 'traits':
      return `by.traits(${JSON.stringify(matcher.value)})`;
    case 'and':
      return `${describeMatcher(matcher.left)}.and(${describeMatcher(matcher.right)})`;
    case 'withAncestor':
      return `${describeMatcher(matcher.base)}.withAncestor(${describeMatcher(matcher.ancestor)})`;
    case 'withDescendant':
      return `${describeMatcher(matcher.base)}.withDescendant(${describeMatcher(matcher.descendant)})`;
  }
}

function attachMatcherMethods<T extends Record<string, unknown>>(raw: T): DetoxMatcher {
  const matcher = raw as unknown as DetoxMatcher;
  Object.defineProperties(matcher, {
    and: {
      enumerable: false,
      value(other: DetoxMatcher): DetoxMatcher {
        return attachMatcherMethods({ kind: 'and', left: matcher, right: other });
      },
    },
    withAncestor: {
      enumerable: false,
      value(ancestor: DetoxMatcher): DetoxMatcher {
        return attachMatcherMethods({ kind: 'withAncestor', base: matcher, ancestor });
      },
    },
    withDescendant: {
      enumerable: false,
      value(descendant: DetoxMatcher): DetoxMatcher {
        return attachMatcherMethods({ kind: 'withDescendant', base: matcher, descendant });
      },
    },
  });
  return matcher;
}

function inferNodeRole(node: SceneNode): string {
  if (typeof node.accessibilityRole === 'string' && node.accessibilityRole.length > 0) {
    return node.accessibilityRole;
  }
  if (typeof node.semantics?.roleName === 'string' && node.semantics.roleName.length > 0) {
    return node.semantics.roleName.toLowerCase();
  }
  switch (node.type) {
    case 'Button':
      return 'button';
    case 'Text':
      return 'text';
    case 'TextInput':
    case 'TextField':
      return 'textbox';
    case 'ScrollView':
    case 'List':
      return 'scrollview';
    case 'Switch':
    case 'Toggle':
      return 'switch';
    case 'Slider':
      return 'adjustable';
    case 'Image':
      return 'image';
    case 'NavigationLink':
      return 'link';
    default:
      return 'container';
  }
}

function normalizeRoleName(role: string): string {
  const lower = role.trim().toLowerCase();
  switch (lower) {
    case 'textinput':
    case 'textfield':
    case 'search':
      return 'textbox';
    case 'toggle':
      return 'switch';
    case 'slider':
      return 'adjustable';
    default:
      return lower;
  }
}

const NATIVE_TYPE_ALIASES: Record<string, readonly string[]> = {
  RCTView: ['View'],
  UIView: ['View'],
  RCTTextView: ['Text', 'TextInput'],
  RCTSinglelineTextInputView: ['TextInput', 'TextField'],
  RCTMultilineTextInputView: ['TextInput', 'TextField'],
  UITextField: ['TextInput', 'TextField'],
  UITextView: ['TextInput', 'TextField'],
  UILabel: ['Text'],
  UIButton: ['Button'],
  UIScrollView: ['ScrollView', 'List'],
  RCTScrollView: ['ScrollView', 'List'],
  UISwitch: ['Switch', 'Toggle'],
  UISlider: ['Slider'],
  UIImageView: ['Image'],
};

function matchesNodeType(node: SceneNode, expectedType: string): boolean {
  if (node.type === expectedType) return true;
  const aliases = NATIVE_TYPE_ALIASES[expectedType];
  if (aliases && aliases.includes(node.type)) return true;
  return false;
}

function isNodeEnabled(node: SceneNode): boolean {
  if (node.enabled === false) return false;
  if (node.disabled === true) return false;
  if (node.editable === false && (node.type === 'TextInput' || node.type === 'TextField')) {
    return false;
  }
  if (node.accessibilityState?.disabled === true) return false;
  if (node.semantics?.disabled === true) return false;
  if (node.props?.disabled === true || node.props?.enabled === false) return false;
  return true;
}

function getNodeToggleValue(node: SceneNode): boolean | undefined {
  if (typeof node.isOn === 'boolean') return node.isOn;
  if (typeof node.checked === 'boolean') return node.checked;
  if (typeof node.accessibilityState?.checked === 'boolean') {
    return node.accessibilityState.checked;
  }
  if (typeof node.semantics?.boolValue === 'boolean') return node.semantics.boolValue;
  if (typeof node.value === 'boolean') return node.value;
  if (typeof node.props?.value === 'boolean') return node.props.value;
  if (typeof node.props?.isOn === 'boolean') return node.props.isOn;
  return undefined;
}

function getNodeSliderPosition(node: SceneNode): number | undefined {
  if (typeof node.sliderPosition === 'number' && Number.isFinite(node.sliderPosition)) {
    return node.sliderPosition;
  }
  if (typeof node.semantics?.numberValue === 'number' && Number.isFinite(node.semantics.numberValue)) {
    return node.semantics.numberValue;
  }
  if (typeof node.accessibilityValue?.now === 'number') {
    const min = node.accessibilityValue.min ?? 0;
    const max = node.accessibilityValue.max ?? 1;
    if (max > min) {
      return (node.accessibilityValue.now - min) / (max - min);
    }
    return node.accessibilityValue.now;
  }
  if (typeof node.value === 'number' && Number.isFinite(node.value)) {
    return node.value;
  }
  if (typeof node.props?.sliderPosition === 'number') return node.props.sliderPosition;
  if (typeof node.props?.value === 'number') return node.props.value;
  return undefined;
}

function getNodeTraits(node: SceneNode): Set<string> {
  const traits = new Set<string>();
  const addTrait = (raw: unknown) => {
    if (typeof raw === 'string' && raw.trim().length > 0) {
      traits.add(raw.trim().toLowerCase());
    }
  };

  if (Array.isArray(node.accessibilityTraits)) {
    for (const t of node.accessibilityTraits) addTrait(t);
  } else {
    addTrait(node.accessibilityTraits);
  }
  const propTraits = node.props?.accessibilityTraits;
  if (Array.isArray(propTraits)) {
    for (const t of propTraits) addTrait(t);
  } else {
    addTrait(propTraits);
  }

  const role = inferNodeRole(node).toLowerCase();
  if (node.type === 'Button' || role === 'button' || typeof node.onPress === 'function') {
    traits.add('button');
  }
  if (node.type === 'Text' || role === 'text') {
    traits.add('text');
    traits.add('statictext');
  }
  if (node.type === 'Image' || role === 'image') {
    traits.add('image');
  }
  if (role === 'link' || node.type === 'NavigationLink') {
    traits.add('link');
  }
  if (role === 'header') {
    traits.add('header');
  }
  if (node.type === 'Slider' || role === 'adjustable' || role === 'slider') {
    traits.add('adjustable');
  }
  if (node.selected === true || node.accessibilityState?.selected === true) {
    traits.add('selected');
  }
  if (!isNodeEnabled(node)) {
    traits.add('disabled');
    traits.add('notenabled');
  }
  if (getNodeToggleValue(node) === true) {
    traits.add('checked');
  }

  return traits;
}

function getNodeText(node: SceneNode): string | undefined {
  if (typeof node.text === 'string') return node.text;
  if (typeof node.semantics?.textValue === 'string') return node.semantics.textValue;
  if (typeof node.accessibilityLabel === 'string') return node.accessibilityLabel;
  for (const child of node.children ?? []) {
    if (child.type === 'Text' && typeof child.text === 'string') {
      return child.text;
    }
  }
  return undefined;
}

function getNodeLabel(node: SceneNode): string | undefined {
  if (typeof node.accessibilityLabel === 'string') return node.accessibilityLabel;
  if (typeof node.semantics?.title === 'string') return node.semantics.title;
  if (typeof node.text === 'string') return node.text;
  if (typeof node.placeholder === 'string') return node.placeholder;
  return undefined;
}

function getNodeValue(node: SceneNode): string | number | boolean | undefined {
  if (node.value !== undefined) return node.value;
  if (node.accessibilityValue?.text !== undefined) return node.accessibilityValue.text;
  if (node.accessibilityValue?.now !== undefined) return node.accessibilityValue.now;
  if (node.semantics?.textValue !== undefined) return node.semantics.textValue;
  if (node.semantics?.numberValue !== undefined) return node.semantics.numberValue;
  if (node.semantics?.boolValue !== undefined) return node.semantics.boolValue;
  if (node.props?.value !== undefined) {
    const pv = node.props.value;
    if (typeof pv === 'string' || typeof pv === 'number' || typeof pv === 'boolean') return pv;
  }
  if (node.type === 'TextInput' || node.type === 'TextField') {
    return node.text ?? '';
  }
  const toggle = getNodeToggleValue(node);
  if (toggle !== undefined) return toggle;
  const slider = getNodeSliderPosition(node);
  if (slider !== undefined) return slider;
  return undefined;
}

function isNodeFocused(node: SceneNode, qaRunner: QARunnerLike): boolean {
  if (node.focused === true) return true;
  if (node.props?.focused === true) return true;
  if (
    node.testID &&
    typeof qaRunner.loop.focusedTestId === 'string' &&
    qaRunner.loop.focusedTestId === node.testID
  ) {
    return true;
  }
  return false;
}

function matchesNode(
  node: SceneNode,
  ancestors: readonly SceneNode[],
  matcher: DetoxMatcher
): boolean {
  switch (matcher.kind) {
    case 'id':
      return matchDetoxValue(node.testID, matcher.value);
    case 'text':
      return (
        matchDetoxValue(node.text, matcher.value) ||
        matchDetoxValue(node.accessibilityLabel, matcher.value) ||
        matchDetoxValue(node.semantics?.textValue, matcher.value) ||
        matchDetoxValue(node.semantics?.title, matcher.value)
      );
    case 'label':
      return matchDetoxValue(getNodeLabel(node), matcher.value);
    case 'role': {
      const actualRole = inferNodeRole(node);
      return (
        actualRole.toLowerCase() === matcher.value.trim().toLowerCase() ||
        normalizeRoleName(actualRole) === normalizeRoleName(matcher.value)
      );
    }
    case 'type':
      return matchesNodeType(node, matcher.value);
    case 'traits': {
      if (matcher.value.length === 0) return true;
      const nodeTraits = getNodeTraits(node);
      return matcher.value.every((t) => nodeTraits.has(t.trim().toLowerCase()));
    }
    case 'and':
      return (
        matchesNode(node, ancestors, matcher.left) &&
        matchesNode(node, ancestors, matcher.right)
      );
    case 'withAncestor': {
      if (!matchesNode(node, ancestors, matcher.base)) return false;
      for (let i = 0; i < ancestors.length; i++) {
        const anc = ancestors[i]!;
        const ancPrefix = ancestors.slice(0, i);
        if (matchesNode(anc, ancPrefix, matcher.ancestor)) {
          return true;
        }
      }
      return false;
    }
    case 'withDescendant': {
      if (!matchesNode(node, ancestors, matcher.base)) return false;
      const hasDescendant = (parent: SceneNode, parentAncestors: readonly SceneNode[]): boolean => {
        const nextAncestors = [...parentAncestors, parent];
        for (const child of parent.children ?? []) {
          if (matchesNode(child, nextAncestors, matcher.descendant)) return true;
          if (hasDescendant(child, nextAncestors)) return true;
        }
        return false;
      };
      return hasDescendant(node, ancestors);
    }
  }
}

interface MatchedNodeEntry {
  node: SceneNode;
  ancestors: SceneNode[];
}

function findAllMatchingNodes(
  root: SceneNode | null,
  matcher: DetoxMatcher
): MatchedNodeEntry[] {
  const results: MatchedNodeEntry[] = [];
  if (!root) return results;

  const visit = (node: SceneNode, ancestors: SceneNode[]): void => {
    if (matchesNode(node, ancestors, matcher)) {
      results.push({ node, ancestors: [...ancestors] });
    }
    if (node.children && node.children.length > 0) {
      ancestors.push(node);
      for (const child of node.children) {
        visit(child, ancestors);
      }
      ancestors.pop();
    }
  };

  visit(root, []);
  return results;
}

function findMatchedEntry(
  root: SceneNode | null,
  matcher: DetoxMatcher,
  index?: number
): MatchedNodeEntry | null {
  const all = findAllMatchingNodes(root, matcher);
  if (index !== undefined) {
    if (!Number.isInteger(index) || index < 0 || index >= all.length) {
      return null;
    }
    return all[index] ?? null;
  }
  return all[0] ?? null;
}

function getNodeVisualRect(root: SceneNode | null, node: SceneNode): SceneRect {
  if (!node.presentationRect && !node.modelRect) {
    throw new Error('DetoxDriver: matched node has no layout rect');
  }
  const rect = getVisualRectInScene(root as any, node as any);
  if (rect) return rect;
  return node.presentationRect ?? node.modelRect!;
}

function getCenterPoint(root: SceneNode | null, node: SceneNode): { x: number; y: number } {
  const rect = getNodeVisualRect(root, node);
  return {
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  };
}

function isNodeHiddenOrOpaque(entry: MatchedNodeEntry | null): boolean {
  if (!entry) return false;
  const chain = [...entry.ancestors, entry.node];
  for (const n of chain) {
    if (n.style?.hidden === true) return false;
    const opacity = n.presentationTransform?.opacity ?? n.style?.opacity ?? 1;
    if (typeof opacity === 'number' && opacity <= 0.01) return false;
  }
  return true;
}

function computeVisiblePercent(
  root: SceneNode | null,
  entry: MatchedNodeEntry | null,
  viewport?: { width: number; height: number }
): number {
  if (!entry) return 0;
  if (!isNodeHiddenOrOpaque(entry)) return 0;

  const node = entry.node;
  const rawRect = node.presentationRect ?? node.modelRect;
  if (!rawRect) return 100;
  if (rawRect.width <= 0 || rawRect.height <= 0) return 0;

  const rect = getVisualRectInScene(root as any, node as any) ?? rawRect;
  if (rect.width <= 0 || rect.height <= 0) return 0;

  if (!viewport || viewport.width <= 0 || viewport.height <= 0) {
    return 100;
  }

  let clipLeft = 0;
  let clipTop = 0;
  let clipRight = viewport.width;
  let clipBottom = viewport.height;

  for (const anc of entry.ancestors) {
    if (
      anc.type === 'ScrollView' ||
      anc.style?.overflow === 'hidden' ||
      anc.style?.overflow === 'scroll'
    ) {
      const ancRect =
        getVisualRectInScene(root as any, anc as any) ?? anc.presentationRect ?? anc.modelRect;
      if (ancRect && ancRect.width > 0 && ancRect.height > 0) {
        clipLeft = Math.max(clipLeft, ancRect.x);
        clipTop = Math.max(clipTop, ancRect.y);
        clipRight = Math.min(clipRight, ancRect.x + ancRect.width);
        clipBottom = Math.min(clipBottom, ancRect.y + ancRect.height);
      }
    }
  }

  const interLeft = Math.max(clipLeft, rect.x);
  const interTop = Math.max(clipTop, rect.y);
  const interRight = Math.min(clipRight, rect.x + rect.width);
  const interBottom = Math.min(clipBottom, rect.y + rect.height);
  const interW = Math.max(0, interRight - interLeft);
  const interH = Math.max(0, interBottom - interTop);
  const area = rect.width * rect.height;
  if (area <= 0) return 0;
  return ((interW * interH) / area) * 100;
}

function isNodeVisible(
  root: SceneNode | null,
  entry: MatchedNodeEntry | null,
  viewport?: { width: number; height: number },
  minPercent?: number
): boolean {
  const pct = computeVisiblePercent(root, entry, viewport);
  if (minPercent !== undefined) {
    const threshold = Math.max(0, Math.min(100, minPercent));
    return pct >= threshold && pct > 0;
  }
  return pct > 0;
}

function resolveDragCoord(origin: number, size: number, coord: number): number {
  const safeOrigin = Number.isFinite(origin) ? origin : 0;
  const safeSize = Number.isFinite(size) && size > 0 ? size : 0;
  const safeCoord = Number.isFinite(coord) ? coord : 0.5;
  if (safeCoord >= 0 && safeCoord <= 1) {
    return safeOrigin + safeSize * safeCoord;
  }
  return safeOrigin + safeCoord;
}

function getSafeDragRect(
  root: SceneNode | null,
  node: SceneNode,
  viewport?: { width: number; height: number }
): SceneRect {
  const vpWidth = viewport && Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 0;
  const vpHeight = viewport && Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 0;
  const fallbackRect: SceneRect = { x: 0, y: 0, width: vpWidth, height: vpHeight };

  if (!node.presentationRect && !node.modelRect) {
    return fallbackRect;
  }
  const raw =
    getVisualRectInScene(root as any, node as any) ?? node.presentationRect ?? node.modelRect;
  if (!raw) return fallbackRect;

  const hasValidX = Number.isFinite(raw.x);
  const hasValidY = Number.isFinite(raw.y);
  const hasValidW = Number.isFinite(raw.width) && raw.width > 0;
  const hasValidH = Number.isFinite(raw.height) && raw.height > 0;

  return {
    x: hasValidX ? raw.x : 0,
    y: hasValidY ? raw.y : 0,
    width: hasValidW ? raw.width : hasValidX ? 0 : vpWidth,
    height: hasValidH ? raw.height : hasValidY ? 0 : vpHeight,
  };
}

function findFirstByTestId(root: SceneNode | null, testID: string): SceneNode | null {
  if (!root) return null;
  if (root.testID === testID) return root;
  for (const child of root.children ?? []) {
    const found = findFirstByTestId(child, testID);
    if (found) return found;
  }
  return null;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const MAX_DETOX_WAIT_TIMEOUT_MS = 60_000;
const MAX_DETOX_WAIT_STEPS = 4000;
const MAX_DETOX_MULTI_TAP_TIMES = 100;
const MAX_DETOX_LONG_PRESS_DURATION_MS = 60_000;

/**
 * Creates a Detox-compatible test driver backed by an OpenPeach `QARunner`.
 */
export function createDetoxDriver(
  qaRunner: QARunnerLike,
  options: DetoxDriverOptions = {}
): DetoxDriver {
  if (!qaRunner || !qaRunner.loop) {
    throw new TypeError('createDetoxDriver: a valid QARunner instance is required');
  }

  const by: DetoxDriver['by'] = {
    id(testID: string | RegExp): DetoxMatcher {
      return attachMatcherMethods({ kind: 'id', value: testID });
    },
    text(text: string | RegExp): DetoxMatcher {
      return attachMatcherMethods({ kind: 'text', value: text });
    },
    label(label: string | RegExp): DetoxMatcher {
      return attachMatcherMethods({ kind: 'label', value: label });
    },
    role(role: string): DetoxMatcher {
      return attachMatcherMethods({ kind: 'role', value: role });
    },
    type(type: string): DetoxMatcher {
      return attachMatcherMethods({ kind: 'type', value: type });
    },
    traits(traits: string[]): DetoxMatcher {
      return attachMatcherMethods({ kind: 'traits', value: [...traits] });
    },
  };

  function getViewport(): { width: number; height: number } | undefined {
    const p = qaRunner.loop.profile;
    if (p && p.width > 0 && p.height > 0) {
      return { width: p.width, height: p.height };
    }
    return undefined;
  }

  function formatTargetDesc(matcher: DetoxMatcher, index?: number): string {
    return index !== undefined
      ? `${describeMatcher(matcher)}.atIndex(${index})`
      : describeMatcher(matcher);
  }

  function resolveEntryOrThrow(
    matcher: DetoxMatcher,
    action: string,
    index?: number
  ): MatchedNodeEntry {
    const entry = findMatchedEntry(qaRunner.loop.scene, matcher, index);
    if (!entry) {
      throw new Error(
        `Detox.${action}: element matching ${formatTargetDesc(matcher, index)} not found`
      );
    }
    return entry;
  }

  function isUniqueTestIdNode(node: SceneNode): boolean {
    if (!node.testID) return false;
    return findFirstByTestId(qaRunner.loop.scene, node.testID) === node;
  }

  function setNodeTextValue(
    node: SceneNode,
    matcher: DetoxMatcher,
    index: number | undefined,
    nextText: string
  ): void {
    if (isUniqueTestIdNode(node)) {
      qaRunner.typeText(node.testID!, nextText);
      return;
    }
    const pt = getCenterPoint(qaRunner.loop.scene, node);
    qaRunner.tap(pt);
    if (typeof node.onChangeText === 'function') {
      node.text = nextText;
      node.onChangeText(nextText);
    } else {
      qaRunner.loop.enqueueInput({ type: 'text', value: nextText });
    }
    const frame = qaRunner.loop.step();
    qaRunner.trace.push({
      action: 'typeText',
      target: formatTargetDesc(matcher, index),
      value: nextText,
      frame: frame.frameNumber,
      hash: frame.sceneHash,
    });
  }

  function performScrollOnNode(
    node: SceneNode,
    matcher: DetoxMatcher,
    index: number | undefined,
    pixels: number,
    direction?: DetoxDirection
  ): void {
    let deltaY = 0;
    let deltaX = 0;
    if (direction === undefined || direction === 'down') {
      deltaY = pixels;
    } else if (direction === 'up') {
      deltaY = -Math.abs(pixels);
    } else if (direction === 'right') {
      deltaX = Math.abs(pixels);
    } else if (direction === 'left') {
      deltaX = -Math.abs(pixels);
    }

    if (deltaX !== 0) {
      if (typeof node.onScroll === 'function') {
        node.onScroll(deltaY, deltaX);
      } else {
        const pt = getCenterPoint(qaRunner.loop.scene, node);
        qaRunner.loop.enqueueInput({
          type: 'scroll',
          testID: node.testID,
          x: pt.x,
          y: pt.y,
          deltaY,
          deltaX,
        });
      }
      const frame = qaRunner.loop.step();
      qaRunner.trace.push({
        action: 'scroll',
        target: node.testID ?? formatTargetDesc(matcher, index),
        deltaY: deltaX,
        frame: frame.frameNumber,
        hash: frame.sceneHash,
      });
      return;
    }

    if (isUniqueTestIdNode(node)) {
      qaRunner.scroll(node.testID!, deltaY);
      return;
    }

    const pt = getCenterPoint(qaRunner.loop.scene, node);
    qaRunner.loop.enqueueInput({ type: 'scroll', x: pt.x, y: pt.y, deltaY });
    const frame = qaRunner.loop.step();
    qaRunner.trace.push({
      action: 'scroll',
      target: formatTargetDesc(matcher, index),
      deltaY,
      frame: frame.frameNumber,
      hash: frame.sceneHash,
    });
  }

  async function captureScreenshotInternal(
    name: string,
    extra: { element?: SceneNode; rect?: SceneRect; fast?: boolean } = {}
  ): Promise<DetoxScreenshotResult> {
    const vp = getViewport();
    const width = Math.round(extra.rect?.width ?? vp?.width ?? 0);
    const height = Math.round(extra.rect?.height ?? vp?.height ?? 0);
    const safeName = name.replace(/[^a-zA-Z0-9._-]+/g, '_');
    const dir = options.screenshotsDir ?? '.';
    const defaultPath = `${dir.replace(/[\\/]+$/, '')}/${safeName.endsWith('.png') ? safeName : `${safeName}.png`}`;

    if (options.onScreenshot) {
      const res = await options.onScreenshot({
        name,
        scene: qaRunner.loop.scene,
        element: extra.element,
        rect: extra.rect,
        fast: extra.fast,
      });
      if (typeof res === 'string') {
        return {
          name,
          path: res,
          width,
          height,
          ...(extra.rect ? { rect: extra.rect } : {}),
          ...(extra.fast !== undefined ? { fast: extra.fast } : {}),
        };
      }
      return {
        ...res,
        name: res.name ?? name,
        path: res.path ?? defaultPath,
        width: res.width ?? width,
        height: res.height ?? height,
        ...(res.fast === undefined && extra.fast !== undefined ? { fast: extra.fast } : {}),
      };
    }

    return {
      name,
      path: defaultPath,
      width,
      height,
      ...(extra.rect ? { rect: extra.rect } : {}),
      ...(extra.fast !== undefined ? { fast: extra.fast } : {}),
    };
  }

  function createElementHandle(matcher: DetoxMatcher, index?: number): DetoxElement {
    return {
      matcher,
      ...(index !== undefined ? { index } : {}),

      atIndex(nextIndex: number): DetoxElement {
        if (!Number.isInteger(nextIndex) || nextIndex < 0) {
          throw new RangeError(`Detox.atIndex: index must be a non-negative integer, got ${nextIndex}`);
        }
        return createElementHandle(matcher, nextIndex);
      },

      async tap(point?: { x: number; y: number }): Promise<void> {
        const { node } = resolveEntryOrThrow(matcher, 'tap', index);
        if (point) {
          const rect = getNodeVisualRect(qaRunner.loop.scene, node);
          qaRunner.tap({ x: rect.x + point.x, y: rect.y + point.y });
        } else if (isUniqueTestIdNode(node)) {
          qaRunner.tap(node.testID!);
        } else {
          qaRunner.tap(getCenterPoint(qaRunner.loop.scene, node));
        }
      },

      async tapAtPoint(point: { x: number; y: number }): Promise<void> {
        await this.tap(point);
      },

      async multiTap(times: number): Promise<void> {
        if (!Number.isInteger(times) || times < 1) {
          throw new RangeError(`Detox.multiTap: times must be an integer >= 1, got ${times}`);
        }
        const clampedTimes = Math.min(MAX_DETOX_MULTI_TAP_TIMES, times);
        for (let i = 0; i < clampedTimes; i++) {
          const { node } = resolveEntryOrThrow(matcher, 'multiTap', index);
          if (isUniqueTestIdNode(node)) {
            qaRunner.tap(node.testID!);
          } else {
            qaRunner.tap(getCenterPoint(qaRunner.loop.scene, node));
          }
        }
      },

      async longPress(durationMs = 600): Promise<void> {
        const { node } = resolveEntryOrThrow(matcher, 'longPress', index);
        const pt = getCenterPoint(qaRunner.loop.scene, node);
        const startTs = qaRunner.loop.displayTimestampMs ?? 0;
        const clampedDuration = Number.isFinite(durationMs)
          ? Math.max(0, Math.min(MAX_DETOX_LONG_PRESS_DURATION_MS, durationMs))
          : 600;
        const holdMs = Math.max(500, clampedDuration);
        qaRunner.loop.enqueueInput({ type: 'pointerDown', x: pt.x, y: pt.y, timestampMs: startTs });
        qaRunner.loop.step(0);

        // Advance time across the hold duration so GestureRecognizer fires onLongPress
        const steps = Math.max(2, Math.ceil(holdMs / 100));
        const dt = holdMs / steps;
        for (let i = 0; i < steps; i++) {
          qaRunner.loop.step(dt);
        }

        const endTs = qaRunner.loop.displayTimestampMs ?? startTs + holdMs;
        qaRunner.loop.enqueueInput({ type: 'pointerUp', x: pt.x, y: pt.y, timestampMs: endTs });
        const frame = qaRunner.loop.step(16);
        qaRunner.trace.push({
          action: 'tap',
          target: node.testID ?? formatTargetDesc(matcher, index),
          value: `longPress:${clampedDuration}`,
          frame: frame.frameNumber,
          hash: frame.sceneHash,
        });
      },

      async longPressAndDrag(
        durationMs: number,
        startX: number,
        startY: number,
        targetElement: DetoxElement,
        endX: number,
        endY: number
      ): Promise<void> {
        const { node: sourceNode } = resolveEntryOrThrow(matcher, 'longPressAndDrag', index);
        const { node: targetNode } = resolveEntryOrThrow(
          targetElement.matcher,
          'longPressAndDrag(target)',
          targetElement.index
        );
        const vp = getViewport();
        const srcRect = getSafeDragRect(qaRunner.loop.scene, sourceNode, vp);
        const dstRect = getSafeDragRect(qaRunner.loop.scene, targetNode, vp);

        const sx = resolveDragCoord(srcRect.x, srcRect.width, startX);
        const sy = resolveDragCoord(srcRect.y, srcRect.height, startY);
        const ex = resolveDragCoord(dstRect.x, dstRect.width, endX);
        const ey = resolveDragCoord(dstRect.y, dstRect.height, endY);

        const startTs = qaRunner.loop.displayTimestampMs ?? 0;
        qaRunner.loop.enqueueInput({ type: 'pointerDown', x: sx, y: sy, timestampMs: startTs });
        qaRunner.loop.step(0);

        const holdMs = Number.isFinite(durationMs)
          ? Math.max(0, Math.min(MAX_DETOX_LONG_PRESS_DURATION_MS, durationMs))
          : 0;
        if (holdMs > 0) {
          const holdSteps = Math.max(1, Math.ceil(holdMs / 100));
          for (let i = 0; i < holdSteps; i++) {
            qaRunner.loop.step(holdMs / holdSteps);
          }
        }

        const dragSteps = 6;
        for (let i = 1; i <= dragSteps; i++) {
          const t = i / dragSteps;
          const curTs = (qaRunner.loop.displayTimestampMs ?? startTs + holdMs) + 16;
          qaRunner.loop.enqueueInput({
            type: 'pointerMove',
            x: sx + (ex - sx) * t,
            y: sy + (ey - sy) * t,
            timestampMs: curTs,
          });
          qaRunner.loop.step(16);
        }

        const endTs = (qaRunner.loop.displayTimestampMs ?? startTs + holdMs) + 16;
        qaRunner.loop.enqueueInput({ type: 'pointerUp', x: ex, y: ey, timestampMs: endTs });
        const frame = qaRunner.loop.step(16);
        qaRunner.trace.push({
          action: 'scroll',
          target: sourceNode.testID ?? formatTargetDesc(matcher, index),
          deltaY: Math.round(ey - sy),
          frame: frame.frameNumber,
          hash: frame.sceneHash,
        });
      },

      async typeText(text: string): Promise<void> {
        const { node } = resolveEntryOrThrow(matcher, 'typeText', index);
        const isPlaceholderOnly =
          Boolean((node.style as Record<string, unknown> | undefined)?.__preferPlaceholder);
        const existing =
          !isPlaceholderOnly && typeof node.text === 'string' ? node.text : '';
        const nextText = existing.length > 0 ? `${existing}${text}` : text;
        setNodeTextValue(node, matcher, index, nextText);
      },

      async replaceText(text: string): Promise<void> {
        const { node } = resolveEntryOrThrow(matcher, 'replaceText', index);
        setNodeTextValue(node, matcher, index, text);
      },

      async clearText(): Promise<void> {
        const { node } = resolveEntryOrThrow(matcher, 'clearText', index);
        setNodeTextValue(node, matcher, index, '');
      },

      async scroll(pixels: number, direction?: DetoxDirection): Promise<void> {
        const { node } = resolveEntryOrThrow(matcher, 'scroll', index);
        performScrollOnNode(node, matcher, index, pixels, direction);
      },

      async scrollTo(edge: DetoxEdge): Promise<void> {
        const { node } = resolveEntryOrThrow(matcher, 'scrollTo', index);
        const hasMaxScrollY = typeof node.scrollMetrics?.maxScrollY === 'number';
        const hasMaxScrollX = typeof node.scrollMetrics?.maxScrollX === 'number';
        const maxScrollY = hasMaxScrollY ? node.scrollMetrics!.maxScrollY! : 10_000;
        const maxScrollX = hasMaxScrollX ? node.scrollMetrics!.maxScrollX! : 10_000;
        const currentY = node.scrollOffset ?? 0;
        const currentX =
          typeof (node as { scrollOffsetX?: unknown }).scrollOffsetX === 'number'
            ? ((node as { scrollOffsetX?: number }).scrollOffsetX ?? 0)
            : undefined;

        if (edge === 'top') {
          if (currentY <= 0) return;
          performScrollOnNode(node, matcher, index, currentY, 'up');
        } else if (edge === 'bottom') {
          if (hasMaxScrollY) {
            const remaining = Math.max(0, maxScrollY - currentY);
            if (remaining <= 0) return;
            performScrollOnNode(node, matcher, index, remaining, 'down');
          } else {
            performScrollOnNode(node, matcher, index, 10_000, 'down');
          }
        } else if (edge === 'left') {
          if (currentX !== undefined) {
            if (currentX <= 0) return;
            performScrollOnNode(node, matcher, index, currentX, 'left');
          } else {
            if (hasMaxScrollX && maxScrollX <= 0) return;
            performScrollOnNode(node, matcher, index, Math.max(10_000, maxScrollX), 'left');
          }
        } else if (edge === 'right') {
          if (hasMaxScrollX) {
            const remainingX = Math.max(0, maxScrollX - (currentX ?? 0));
            if (remainingX <= 0) return;
            performScrollOnNode(node, matcher, index, remainingX, 'right');
          } else {
            performScrollOnNode(node, matcher, index, 10_000, 'right');
          }
        }
      },

      async swipe(
        direction: DetoxDirection,
        speed: DetoxSpeed = 'fast',
        percentage = 0.75
      ): Promise<void> {
        const { node, ancestors } = resolveEntryOrThrow(matcher, 'swipe', index);
        const rect = getNodeVisualRect(qaRunner.loop.scene, node);
        const pct = Math.max(0.05, Math.min(0.95, percentage));
        const cx = rect.x + rect.width / 2;
        const cy = rect.y + rect.height / 2;
        const dx = (rect.width * pct) / 2;
        const dy = (rect.height * pct) / 2;

        let sx = cx;
        let sy = cy;
        let ex = cx;
        let ey = cy;

        if (direction === 'up') {
          sy = cy + dy;
          ey = cy - dy;
        } else if (direction === 'down') {
          sy = cy - dy;
          ey = cy + dy;
        } else if (direction === 'left') {
          sx = cx + dx;
          ex = cx - dx;
        } else if (direction === 'right') {
          sx = cx - dx;
          ex = cx + dx;
        }

        const totalMs = speed === 'slow' ? 420 : 120;
        const steps = 6;
        const dt = totalMs / steps;
        const startTs = qaRunner.loop.displayTimestampMs ?? 0;

        qaRunner.loop.enqueueInput({ type: 'pointerDown', x: sx, y: sy, timestampMs: startTs });
        qaRunner.loop.step(0);

        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          const curTs = (qaRunner.loop.displayTimestampMs ?? startTs) + dt;
          qaRunner.loop.enqueueInput({
            type: 'pointerMove',
            x: sx + (ex - sx) * t,
            y: sy + (ey - sy) * t,
            timestampMs: curTs,
          });
          qaRunner.loop.step(dt);
        }

        const endTs = (qaRunner.loop.displayTimestampMs ?? startTs) + dt;
        qaRunner.loop.enqueueInput({ type: 'pointerUp', x: ex, y: ey, timestampMs: endTs });
        const frame = qaRunner.loop.step(dt);

        // If swiping on a ScrollView without custom onSwipe, mirror natural scroll delta
        const scrollNode =
          node.type === 'ScrollView' || typeof node.onScroll === 'function'
            ? node
            : [...ancestors]
                .reverse()
                .find((a) => a.type === 'ScrollView' || typeof a.onScroll === 'function');

        if (scrollNode && typeof node.onSwipe !== 'function') {
          if (direction === 'up') {
            performScrollOnNode(scrollNode, matcher, index, Math.round(rect.height * pct), 'down');
            return;
          }
          if (direction === 'down') {
            performScrollOnNode(scrollNode, matcher, index, Math.round(rect.height * pct), 'up');
            return;
          }
        }

        qaRunner.trace.push({
          action: 'scroll',
          target: node.testID ?? formatTargetDesc(matcher, index),
          deltaY: Math.round(ey - sy),
          frame: frame.frameNumber,
          hash: frame.sceneHash,
        });
      },

      async pinch(scale: number, speed: DetoxSpeed = 'fast', angle = 0): Promise<void> {
        const { node } = resolveEntryOrThrow(matcher, 'pinch', index);
        const pt = getCenterPoint(qaRunner.loop.scene, node);
        if (typeof node.onPinch === 'function') {
          node.onPinch({ scale, speed, angle, x: pt.x, y: pt.y });
        }
        const frame = qaRunner.loop.step(speed === 'slow' ? 200 : 60);
        qaRunner.trace.push({
          action: 'tap',
          target: node.testID ?? formatTargetDesc(matcher, index),
          value: `pinch:${scale}`,
          frame: frame.frameNumber,
          hash: frame.sceneHash,
        });
      },

      async rotate(radians: number, speed: DetoxSpeed = 'fast'): Promise<void> {
        const { node } = resolveEntryOrThrow(matcher, 'rotate', index);
        const pt = getCenterPoint(qaRunner.loop.scene, node);
        if (typeof node.onRotate === 'function') {
          node.onRotate({ radians, speed, x: pt.x, y: pt.y });
        }
        const frame = qaRunner.loop.step(speed === 'slow' ? 200 : 60);
        qaRunner.trace.push({
          action: 'tap',
          target: node.testID ?? formatTargetDesc(matcher, index),
          value: `rotate:${radians}`,
          frame: frame.frameNumber,
          hash: frame.sceneHash,
        });
      },

      async adjustSliderToPosition(newPosition: number): Promise<void> {
        if (!Number.isFinite(newPosition)) {
          throw new RangeError(
            `Detox.adjustSliderToPosition: position must be a finite number in [0, 1], got ${newPosition}`
          );
        }
        const clamped = Math.max(0, Math.min(1, newPosition));
        const { node } = resolveEntryOrThrow(matcher, 'adjustSliderToPosition', index);
        node.sliderPosition = clamped;
        const min = node.accessibilityValue?.min ?? 0;
        const max = node.accessibilityValue?.max ?? 1;
        const scaledVal = min + (max - min) * clamped;
        node.value = scaledVal;
        if (node.accessibilityValue) {
          node.accessibilityValue.now = scaledVal;
        }
        if (node.semantics) {
          node.semantics.numberValue = clamped;
        }
        const onValueChange =
          (node as { onValueChange?: (v: number) => unknown }).onValueChange ??
          (node.props?.onValueChange as ((v: number) => unknown) | undefined);
        if (typeof onValueChange === 'function') {
          onValueChange(scaledVal);
        }
        const onSlidingComplete =
          (node as { onSlidingComplete?: (v: number) => unknown }).onSlidingComplete ??
          (node.props?.onSlidingComplete as ((v: number) => unknown) | undefined);
        if (typeof onSlidingComplete === 'function') {
          onSlidingComplete(scaledVal);
        }
        const frame = qaRunner.loop.step();
        qaRunner.trace.push({
          action: 'tap',
          target: node.testID ?? formatTargetDesc(matcher, index),
          value: `slider:${clamped}`,
          frame: frame.frameNumber,
          hash: frame.sceneHash,
        });
      },

      async takeScreenshot(name: string): Promise<DetoxScreenshotResult> {
        const { node } = resolveEntryOrThrow(matcher, 'takeScreenshot', index);
        const rect = getNodeVisualRect(qaRunner.loop.scene, node);
        return captureScreenshotInternal(name, { element: node, rect });
      },

      async getAttributes(): Promise<DetoxElementAttributes> {
        const entry = resolveEntryOrThrow(matcher, 'getAttributes', index);
        const { node } = entry;
        const rect = getNodeVisualRect(qaRunner.loop.scene, node);
        const vp = getViewport();
        const visible = isNodeVisible(qaRunner.loop.scene, entry, vp);
        return {
          identifier: node.testID ?? '',
          text: getNodeText(node),
          label: getNodeLabel(node),
          value: getNodeValue(node),
          enabled: isNodeEnabled(node),
          visible,
          frame: { ...rect },
          elementSafeBounds: { ...rect },
          activationPoint: {
            x: rect.x + rect.width / 2,
            y: rect.y + rect.height / 2,
          },
        };
      },
    };
  }

  function element(matcher: DetoxMatcher): DetoxElement {
    return createElementHandle(matcher, undefined);
  }

  // -------------------------------------------------------------------------
  // Assertion Evaluator (Shared between `expect` and `waitFor`)
  // -------------------------------------------------------------------------

  function evaluateAssertion(
    target: DetoxElement,
    assertion: string,
    args: unknown[],
    negated: boolean
  ): { ok: boolean; message: string } {
    const desc = formatTargetDesc(target.matcher, target.index);
    const entry = findMatchedEntry(qaRunner.loop.scene, target.matcher, target.index);
    const vp = getViewport();

    const finish = (positivePassed: boolean, positiveFailMsg: string, negatedFailMsg: string) => {
      if (!negated) {
        return { ok: positivePassed, message: positivePassed ? '' : positiveFailMsg };
      }
      return { ok: !positivePassed, message: !positivePassed ? '' : negatedFailMsg };
    };

    switch (assertion) {
      case 'toExist':
        return finish(
          entry !== null,
          `Detox assertion failed: expected ${desc} to exist`,
          `Detox assertion failed: expected ${desc} not to exist`
        );

      case 'toNotExist':
        return evaluateAssertion(target, 'toExist', args, !negated);

      case 'toBeVisible': {
        const minPercent = typeof args[0] === 'number' ? args[0] : undefined;
        const visible = isNodeVisible(qaRunner.loop.scene, entry, vp, minPercent);
        const pctLabel = minPercent !== undefined ? ` (at least ${minPercent}%)` : '';
        return finish(
          visible,
          `Detox assertion failed: expected ${desc} to be visible${pctLabel}`,
          `Detox assertion failed: expected ${desc} not to be visible${pctLabel}`
        );
      }

      case 'toBeNotVisible':
        return evaluateAssertion(target, 'toBeVisible', args, !negated);

      case 'toHaveText': {
        const expected = args[0] as string | RegExp;
        if (!entry) {
          return {
            ok: false,
            message: `Detox.expect.${negated ? 'not.' : ''}toHaveText: element matching ${desc} not found`,
          };
        }
        if (!negated && !isNodeVisible(qaRunner.loop.scene, entry, vp)) {
          return {
            ok: false,
            message: `Detox assertion failed: expected ${desc} to be visible with text ${formatExpectedValue(expected)}`,
          };
        }
        const actual = getNodeText(entry.node);
        const matched = matchDetoxValue(actual, expected);
        return finish(
          matched,
          `Detox assertion failed for ${desc}: expected text ${formatExpectedValue(expected)}, got ${JSON.stringify(actual)}`,
          `Detox assertion failed for ${desc}: expected text not to equal ${formatExpectedValue(expected)}`
        );
      }

      case 'toNotHaveText':
        return evaluateAssertion(target, 'toHaveText', args, !negated);

      case 'toHaveId': {
        const expected = args[0] as string | RegExp;
        if (!entry) {
          return {
            ok: false,
            message: `Detox.expect.${negated ? 'not.' : ''}toHaveId: element matching ${desc} not found`,
          };
        }
        const actual = entry.node.testID;
        const matched = matchDetoxValue(actual, expected);
        return finish(
          matched,
          `Detox assertion failed for ${desc}: expected id ${formatExpectedValue(expected)}, got ${JSON.stringify(actual)}`,
          `Detox assertion failed for ${desc}: expected id not to match ${formatExpectedValue(expected)}`
        );
      }

      case 'toNotHaveId':
        return evaluateAssertion(target, 'toHaveId', args, !negated);

      case 'toHaveLabel': {
        const expected = args[0] as string | RegExp;
        if (!entry) {
          return {
            ok: false,
            message: `Detox.expect.${negated ? 'not.' : ''}toHaveLabel: element matching ${desc} not found`,
          };
        }
        const actual = getNodeLabel(entry.node);
        const matched = matchDetoxValue(actual, expected);
        return finish(
          matched,
          `Detox assertion failed for ${desc}: expected label ${formatExpectedValue(expected)}, got ${JSON.stringify(actual)}`,
          `Detox assertion failed for ${desc}: expected label not to match ${formatExpectedValue(expected)}`
        );
      }

      case 'toNotHaveLabel':
        return evaluateAssertion(target, 'toHaveLabel', args, !negated);

      case 'toHaveAccessibilityRole': {
        const expectedRole = String(args[0] ?? '');
        if (!entry) {
          return {
            ok: false,
            message: `Detox.expect.toHaveAccessibilityRole: element matching ${desc} not found`,
          };
        }
        const actualRole = inferNodeRole(entry.node);
        const matched =
          actualRole.toLowerCase() === expectedRole.trim().toLowerCase() ||
          normalizeRoleName(actualRole) === normalizeRoleName(expectedRole);
        return finish(
          matched,
          `Detox assertion failed for ${desc}: expected accessibilityRole "${expectedRole}", got "${actualRole}"`,
          `Detox assertion failed for ${desc}: expected accessibilityRole not to be "${expectedRole}"`
        );
      }

      case 'toBeEnabled': {
        if (!entry) {
          return {
            ok: false,
            message: `Detox.expect.toBeEnabled: element matching ${desc} not found`,
          };
        }
        const enabled = isNodeEnabled(entry.node);
        return finish(
          enabled,
          `Detox assertion failed: expected ${desc} to be enabled`,
          `Detox assertion failed: expected ${desc} to be disabled`
        );
      }

      case 'toHaveValue': {
        const expected = args[0];
        if (!entry) {
          return {
            ok: false,
            message: `Detox.expect.${negated ? 'not.' : ''}toHaveValue: element matching ${desc} not found`,
          };
        }
        const actual = getNodeValue(entry.node);
        const matched =
          actual === expected ||
          (typeof expected === 'string' && actual !== undefined && String(actual) === expected);
        return finish(
          matched,
          `Detox assertion failed for ${desc}: expected value ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
          `Detox assertion failed for ${desc}: expected value not to equal ${JSON.stringify(expected)}`
        );
      }

      case 'toNotHaveValue':
        return evaluateAssertion(target, 'toHaveValue', args, !negated);

      case 'toBeFocused': {
        if (!entry) {
          return {
            ok: false,
            message: `Detox.expect.toBeFocused: element matching ${desc} not found`,
          };
        }
        const focused = isNodeFocused(entry.node, qaRunner);
        return finish(
          focused,
          `Detox assertion failed: expected ${desc} to be focused`,
          `Detox assertion failed: expected ${desc} not to be focused`
        );
      }

      case 'toBeNotFocused':
        return evaluateAssertion(target, 'toBeFocused', args, !negated);

      case 'toHaveSliderPosition': {
        const expectedPos = Number(args[0]);
        const tolerance = typeof args[1] === 'number' ? Math.max(0, args[1]) : 1e-4;
        if (!entry) {
          return {
            ok: false,
            message: `Detox.expect.toHaveSliderPosition: element matching ${desc} not found`,
          };
        }
        const actual = getNodeSliderPosition(entry.node);
        const matched =
          typeof actual === 'number' && Math.abs(actual - expectedPos) <= tolerance;
        return finish(
          matched,
          `Detox assertion failed for ${desc}: expected slider position ${expectedPos} (±${tolerance}), got ${String(actual)}`,
          `Detox assertion failed for ${desc}: expected slider position not to be ${expectedPos} (±${tolerance})`
        );
      }

      case 'toHaveToggleValue': {
        const expectedVal = Boolean(args[0]);
        if (!entry) {
          return {
            ok: false,
            message: `Detox.expect.toHaveToggleValue: element matching ${desc} not found`,
          };
        }
        const actual = getNodeToggleValue(entry.node);
        const matched = actual === expectedVal;
        return finish(
          matched,
          `Detox assertion failed for ${desc}: expected toggle value ${expectedVal}, got ${String(actual)}`,
          `Detox assertion failed for ${desc}: expected toggle value not to be ${expectedVal}`
        );
      }

      default:
        return { ok: false, message: `Detox assertion failed: unknown assertion "${assertion}"` };
    }
  }

  function createExpectation(target: DetoxElement, negated: boolean): DetoxExpectation {
    const assertNow = async (name: string, ...args: unknown[]): Promise<void> => {
      const res = evaluateAssertion(target, name, args, negated);
      if (!res.ok) {
        throw new Error(res.message);
      }
    };

    return {
      toExist: () => assertNow('toExist'),
      toNotExist: () => assertNow('toNotExist'),
      toBeVisible: (percent?: number) => assertNow('toBeVisible', percent),
      toBeNotVisible: () => assertNow('toBeNotVisible'),
      toHaveText: (expected: string | RegExp) => assertNow('toHaveText', expected),
      toNotHaveText: (expected: string | RegExp) => assertNow('toNotHaveText', expected),
      toHaveId: (id: string | RegExp) => assertNow('toHaveId', id),
      toNotHaveId: (id: string | RegExp) => assertNow('toNotHaveId', id),
      toHaveLabel: (label: string | RegExp) => assertNow('toHaveLabel', label),
      toNotHaveLabel: (label: string | RegExp) => assertNow('toNotHaveLabel', label),
      toHaveAccessibilityRole: (role: string) => assertNow('toHaveAccessibilityRole', role),
      toBeEnabled: () => assertNow('toBeEnabled'),
      toHaveValue: (value: string | number | boolean) => assertNow('toHaveValue', value),
      toNotHaveValue: (value: string | number | boolean) => assertNow('toNotHaveValue', value),
      toBeFocused: () => assertNow('toBeFocused'),
      toBeNotFocused: () => assertNow('toBeNotFocused'),
      toHaveSliderPosition: (pos: number, tolerance?: number) =>
        assertNow('toHaveSliderPosition', pos, tolerance),
      toHaveToggleValue: (val: boolean) => assertNow('toHaveToggleValue', val),
      get not(): DetoxExpectation {
        return createExpectation(target, !negated);
      },
    };
  }

  function expect(target: DetoxElement): DetoxExpectation {
    return createExpectation(target, false);
  }

  // -------------------------------------------------------------------------
  // waitFor(element)
  // -------------------------------------------------------------------------

  function createWaitFor(target: DetoxElement, negated: boolean): DetoxWaitFor {
    const makeAction = (assertion: string, ...args: unknown[]): DetoxWaitForAction => ({
      async withTimeout(ms: number): Promise<void> {
        const rawMs = Number.isFinite(ms) ? ms : 0;
        const timeoutMs = Math.max(0, Math.min(MAX_DETOX_WAIT_TIMEOUT_MS, rawMs));
        let last = evaluateAssertion(target, assertion, args, negated);
        if (last.ok) return;
        if (timeoutMs === 0) {
          throw new Error(last.message);
        }

        const frameDt = Math.max(1, qaRunner.loop.frameDurationMs ?? 16);
        if (options.deterministicWait) {
          const maxSteps = Math.min(MAX_DETOX_WAIT_STEPS, Math.max(1, Math.ceil(timeoutMs / frameDt)));
          for (let i = 0; i < maxSteps; i++) {
            qaRunner.loop.step(frameDt);
            last = evaluateAssertion(target, assertion, args, negated);
            if (last.ok) return;
          }
          throw new Error(`waitFor timed out after ${timeoutMs}ms: ${last.message}`);
        }

        const deadline = Date.now() + timeoutMs;
        // First run a quick synchronous frame burst so pure FrameLoop springs/animations settle immediately
        const quickSteps = Math.min(12, Math.max(1, Math.ceil(timeoutMs / frameDt)));
        for (let i = 0; i < quickSteps; i++) {
          qaRunner.loop.step(frameDt);
          last = evaluateAssertion(target, assertion, args, negated);
          if (last.ok) return;
        }

        let wallSteps = 0;
        while (Date.now() < deadline && wallSteps < MAX_DETOX_WAIT_STEPS) {
          wallSteps += 1;
          const remaining = deadline - Date.now();
          await sleepMs(Math.min(15, Math.max(1, remaining)));
          qaRunner.loop.step(frameDt);
          last = evaluateAssertion(target, assertion, args, negated);
          if (last.ok) return;
        }

        throw new Error(`waitFor timed out after ${timeoutMs}ms: ${last.message}`);
      },

      whileElement(scrollMatcher: DetoxMatcher): DetoxWaitForWhileElement {
        return {
          async scroll(
            pixels: number,
            direction: DetoxDirection = 'down',
            _startPositionX?: number,
            _startPositionY?: number
          ): Promise<void> {
            let last = evaluateAssertion(target, assertion, args, negated);
            if (last.ok) return;

            const maxIter = Math.max(1, options.maxScrollIterations ?? 50);
            let stagnantCount = 0;
            let prevHash = qaRunner.loop.computeSceneHash?.() ?? '';
            let prevOffset: number | undefined;

            for (let i = 0; i < maxIter; i++) {
              const scrollEntry = findMatchedEntry(qaRunner.loop.scene, scrollMatcher);
              if (!scrollEntry) {
                throw new Error(
                  `waitFor.whileElement: scroll element matching ${describeMatcher(scrollMatcher)} not found`
                );
              }
              const beforeOffset = scrollEntry.node.scrollOffset;
              performScrollOnNode(scrollEntry.node, scrollMatcher, undefined, pixels, direction);

              last = evaluateAssertion(target, assertion, args, negated);
              if (last.ok) return;

              const afterEntry = findMatchedEntry(qaRunner.loop.scene, scrollMatcher);
              const afterOffset = afterEntry?.node.scrollOffset;
              const nextHash = qaRunner.loop.computeSceneHash?.() ?? '';
              const sameOffset =
                beforeOffset !== undefined &&
                afterOffset !== undefined &&
                beforeOffset === afterOffset &&
                prevOffset === afterOffset;
              const sameHash = nextHash.length > 0 && nextHash === prevHash;

              if (sameHash && (beforeOffset === undefined || sameOffset)) {
                stagnantCount += 1;
                if (stagnantCount >= 2) break;
              } else {
                stagnantCount = 0;
              }
              prevHash = nextHash;
              prevOffset = afterOffset;
            }

            throw new Error(
              `waitFor.whileElement(${describeMatcher(scrollMatcher)}).scroll(${pixels}, "${direction}") exhausted: ${last.message}`
            );
          },
        };
      },
    });

    return {
      toExist: () => makeAction('toExist'),
      toNotExist: () => makeAction('toNotExist'),
      toBeVisible: (percent?: number) => makeAction('toBeVisible', percent),
      toBeNotVisible: () => makeAction('toBeNotVisible'),
      toHaveText: (expected: string | RegExp) => makeAction('toHaveText', expected),
      toNotHaveText: (expected: string | RegExp) => makeAction('toNotHaveText', expected),
      toHaveValue: (value: string | number | boolean) => makeAction('toHaveValue', value),
      toNotHaveValue: (value: string | number | boolean) => makeAction('toNotHaveValue', value),
      toHaveLabel: (label: string | RegExp) => makeAction('toHaveLabel', label),
      toNotHaveLabel: (label: string | RegExp) => makeAction('toNotHaveLabel', label),
      toHaveId: (id: string | RegExp) => makeAction('toHaveId', id),
      toNotHaveId: (id: string | RegExp) => makeAction('toNotHaveId', id),
      toBeFocused: () => makeAction('toBeFocused'),
      toBeNotFocused: () => makeAction('toBeNotFocused'),
      get not(): DetoxWaitFor {
        return createWaitFor(target, !negated);
      },
    };
  }

  function waitFor(target: DetoxElement): DetoxWaitFor {
    return createWaitFor(target, false);
  }

  // -------------------------------------------------------------------------
  // device
  // -------------------------------------------------------------------------

  const getLivePlatform = (): 'ios' | 'android' => {
    if (options.getPlatform) return options.getPlatform();
    if (options.platform) return options.platform;
    return qaRunner.loop.profile?.os === 'android' ? 'android' : 'ios';
  };

  const detectedPlatform: 'ios' | 'android' = getLivePlatform();

  const initialOrientation: DetoxOrientation =
    qaRunner.loop.profile && qaRunner.loop.profile.width > qaRunner.loop.profile.height
      ? 'landscape'
      : 'portrait';

  const deviceState: DetoxDeviceState = {
    platform: detectedPlatform,
    launched: true,
    terminated: false,
    inBackground: false,
    orientation: initialOrientation,
    location: null,
    lastUrl: null,
    lastLaunchOptions: null,
    urlBlacklist: [],
    reloadCount: 0,
    backCount: 0,
    shakeCount: 0,
    statusBar: null,
    biometricEnrolled: false,
    biometricMatchCount: 0,
    biometricUnmatchCount: 0,
    notifications: [],
    synchronizationEnabled: true,
  };

  const device: DetoxDevice = {
    get state(): DetoxDeviceState {
      const platform = getLivePlatform();
      deviceState.platform = platform;
      return {
        ...deviceState,
        platform,
        location: deviceState.location ? { ...deviceState.location } : null,
        lastLaunchOptions: deviceState.lastLaunchOptions
          ? { ...deviceState.lastLaunchOptions }
          : null,
        urlBlacklist: [...deviceState.urlBlacklist],
        statusBar: deviceState.statusBar ? { ...deviceState.statusBar } : null,
        notifications: deviceState.notifications.map((n) => ({ ...n })),
      };
    },

    async launchApp(opts?: DetoxLaunchAppOptions): Promise<void> {
      deviceState.launched = true;
      deviceState.terminated = false;
      deviceState.inBackground = false;
      deviceState.lastLaunchOptions = opts ? { ...opts } : {};
      if (opts?.url) {
        deviceState.lastUrl = opts.url;
      }
      if (options.onLaunchApp) {
        await options.onLaunchApp(opts);
      }
      qaRunner.loop.step(0);
    },

    async relaunchApp(opts?: DetoxLaunchAppOptions): Promise<void> {
      await device.terminateApp();
      await device.launchApp({ newInstance: true, ...(opts ?? {}) });
    },

    async reloadReactNative(): Promise<void> {
      deviceState.reloadCount += 1;
      if (options.onReloadReactNative) {
        await options.onReloadReactNative();
      }
      qaRunner.loop.step(0);
    },

    async terminateApp(): Promise<void> {
      deviceState.terminated = true;
      deviceState.launched = false;
      if (options.onTerminateApp) {
        await options.onTerminateApp();
      }
    },

    async openURL({ url }: { url: string }): Promise<void> {
      deviceState.lastUrl = url;
      if (options.onOpenURL) {
        await options.onOpenURL(url);
      }
      qaRunner.loop.step(0);
    },

    async takeScreenshot(name: string): Promise<DetoxScreenshotResult> {
      return captureScreenshotInternal(name, { fast: false });
    },

    async takeScreenshotFast(name: string): Promise<DetoxScreenshotResult> {
      return captureScreenshotInternal(name, { fast: true });
    },

    getPlatform(): 'ios' | 'android' {
      const platform = getLivePlatform();
      deviceState.platform = platform;
      return platform;
    },

    async pressBack(): Promise<void> {
      deviceState.backCount += 1;
      if (options.onPressBack) {
        await options.onPressBack();
      } else {
        qaRunner.loop.enqueueInput({ type: 'key', key: 'Escape' });
      }
      qaRunner.loop.step(16);
    },

    async setLocation(lat: number, lon: number): Promise<void> {
      deviceState.location = { lat, lon };
      if (options.onSetLocation) {
        await options.onSetLocation(lat, lon);
      }
    },

    async sendToHome(): Promise<void> {
      deviceState.inBackground = true;
      if (options.onSendToHome) {
        await options.onSendToHome();
      }
    },

    async setOrientation(orientation: DetoxOrientation): Promise<void> {
      deviceState.orientation = orientation;
      const profile = qaRunner.loop.profile;
      if (profile) {
        const w = profile.width;
        const h = profile.height;
        if (orientation === 'landscape' && w < h) {
          qaRunner.loop.profile = { ...profile, width: h, height: w };
        } else if (orientation === 'portrait' && w > h) {
          qaRunner.loop.profile = { ...profile, width: h, height: w };
        }
      }
      if (options.onSetOrientation) {
        await options.onSetOrientation(orientation);
      }
      qaRunner.loop.step(0);
    },

    async installApp(): Promise<void> {
      // Source-compat no-op in headless OpenPeach runtime
    },

    async uninstallApp(): Promise<void> {
      // Source-compat no-op in headless OpenPeach runtime
    },

    async shake(): Promise<void> {
      deviceState.shakeCount += 1;
      if (options.onShake) {
        await options.onShake();
      }
    },

    async setURLBlacklist(urls: string[]): Promise<void> {
      deviceState.urlBlacklist = [...urls];
      if (options.onSetURLBlacklist) {
        await options.onSetURLBlacklist([...urls]);
      }
    },

    async setStatusBar(flags: Record<string, unknown>): Promise<void> {
      deviceState.statusBar = { ...(deviceState.statusBar ?? {}), ...(flags ?? {}) };
      if (options.onSetStatusBar) {
        await options.onSetStatusBar({ ...deviceState.statusBar });
      }
    },

    async resetStatusBar(): Promise<void> {
      deviceState.statusBar = null;
      if (options.onResetStatusBar) {
        await options.onResetStatusBar();
      }
    },

    async setBiometricEnrollment(enrolled: boolean): Promise<void> {
      deviceState.biometricEnrolled = Boolean(enrolled);
      if (options.onSetBiometricEnrollment) {
        await options.onSetBiometricEnrollment(deviceState.biometricEnrolled);
      }
    },

    async matchFace(): Promise<void> {
      if (!deviceState.biometricEnrolled) {
        deviceState.biometricEnrolled = true;
      }
      deviceState.biometricMatchCount += 1;
      if (options.onMatchFace) {
        await options.onMatchFace();
      }
    },

    async unmatchFace(): Promise<void> {
      deviceState.biometricUnmatchCount += 1;
      if (options.onUnmatchFace) {
        await options.onUnmatchFace();
      }
    },

    async matchFinger(): Promise<void> {
      if (!deviceState.biometricEnrolled) {
        deviceState.biometricEnrolled = true;
      }
      deviceState.biometricMatchCount += 1;
      if (options.onMatchFinger) {
        await options.onMatchFinger();
      }
    },

    async unmatchFinger(): Promise<void> {
      deviceState.biometricUnmatchCount += 1;
      if (options.onUnmatchFinger) {
        await options.onUnmatchFinger();
      }
    },

    async sendUserNotification(params: Record<string, unknown>): Promise<void> {
      const payload = { ...(params ?? {}) };
      deviceState.notifications.push(payload);
      if (options.onSendUserNotification) {
        await options.onSendUserNotification(payload);
      }
      qaRunner.loop.step(0);
    },

    async disableSynchronization(): Promise<void> {
      deviceState.synchronizationEnabled = false;
      if (options.onSynchronizationChange) {
        await options.onSynchronizationChange(false);
      }
    },

    async enableSynchronization(): Promise<void> {
      deviceState.synchronizationEnabled = true;
      if (options.onSynchronizationChange) {
        await options.onSynchronizationChange(true);
      }
    },
  };

  return { by, element, expect, waitFor, device };
}

// ---------------------------------------------------------------------------
// Wire Serialization / Live HTTP RPC Dispatcher (`POST /__openpeach__/detox`)
// ---------------------------------------------------------------------------

function deserializeWireValue(raw: unknown): unknown {
  if (
    raw &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (raw as { __regex?: unknown }).__regex === true &&
    typeof (raw as { source?: unknown }).source === 'string'
  ) {
    const r = raw as { source: string; flags?: string };
    return new RegExp(r.source, typeof r.flags === 'string' ? r.flags : '');
  }
  return raw;
}

const MAX_DETOX_MATCHER_DEPTH = 32;

const VALID_DETOX_EXPECT_ASSERTIONS = new Set<string>([
  'toBeVisible',
  'toExist',
  'toBeFocused',
  'toHaveText',
  'toHaveLabel',
  'toHaveId',
  'toHaveValue',
  'toHaveToggleValue',
  'toHaveSliderPosition',
  'toBeNotVisible',
  'toNotExist',
  'toNotHaveText',
  'toNotHaveId',
  'toNotHaveLabel',
  'toNotHaveValue',
  'toBeNotFocused',
  'toHaveAccessibilityRole',
  'toBeEnabled',
]);

const VALID_DETOX_WAITFOR_ASSERTIONS = new Set<string>([
  'toBeVisible',
  'toExist',
  'toBeFocused',
  'toHaveText',
  'toHaveLabel',
  'toHaveId',
  'toHaveValue',
  'toBeNotVisible',
  'toNotExist',
  'toNotHaveText',
  'toNotHaveId',
  'toNotHaveLabel',
  'toNotHaveValue',
  'toBeNotFocused',
]);

/**
 * Reconstructs a live `DetoxMatcher` from a JSON-serialized RPC matcher descriptor.
 */
export function deserializeDetoxMatcher(
  driver: DetoxDriver,
  raw: unknown,
  depth = 0,
  maxDepth = MAX_DETOX_MATCHER_DEPTH
): DetoxMatcher {
  if (depth > maxDepth) {
    throw new Error(`Detox RPC: matcher nesting depth exceeded maximum (${maxDepth})`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Detox RPC: invalid matcher payload');
  }
  const spec = raw as Record<string, unknown>;
  switch (spec.kind) {
    case 'id':
      return driver.by.id(deserializeWireValue(spec.value) as string | RegExp);
    case 'text':
      return driver.by.text(deserializeWireValue(spec.value) as string | RegExp);
    case 'label':
      return driver.by.label(deserializeWireValue(spec.value) as string | RegExp);
    case 'role':
      return driver.by.role(String(spec.value ?? ''));
    case 'type':
      return driver.by.type(String(spec.value ?? ''));
    case 'traits':
      return driver.by.traits(Array.isArray(spec.value) ? spec.value.map(String) : [String(spec.value ?? '')]);
    case 'and':
      return deserializeDetoxMatcher(driver, spec.left, depth + 1, maxDepth).and(
        deserializeDetoxMatcher(driver, spec.right, depth + 1, maxDepth)
      );
    case 'withAncestor':
      return deserializeDetoxMatcher(driver, spec.base, depth + 1, maxDepth).withAncestor(
        deserializeDetoxMatcher(driver, spec.ancestor, depth + 1, maxDepth)
      );
    case 'withDescendant':
      return deserializeDetoxMatcher(driver, spec.base, depth + 1, maxDepth).withDescendant(
        deserializeDetoxMatcher(driver, spec.descendant, depth + 1, maxDepth)
      );
    default:
      throw new Error(`Detox RPC: unknown matcher kind "${String(spec.kind)}"`);
  }
}

function resolveRpcElement(
  driver: DetoxDriver,
  payload: Record<string, unknown>
): DetoxElement {
  const matcher = deserializeDetoxMatcher(driver, payload.matcher);
  const el = driver.element(matcher);
  return typeof payload.index === 'number' && Number.isInteger(payload.index)
    ? el.atIndex(payload.index)
    : el;
}

/**
 * Dispatches a JSON-RPC operation (`element.*`, `expect`, `waitFor.*`, `device.*`)
 * from `POST /__openpeach__/detox` against a live `DetoxDriver`.
 */
export async function dispatchDetoxRpc(
  driver: DetoxDriver,
  op: string,
  payload: Record<string, unknown> = {}
): Promise<unknown> {
  switch (op) {
    // --- element.* ---
    case 'element.tap':
    case 'element.tapAtPoint':
      await resolveRpcElement(driver, payload).tap(
        payload.point as { x: number; y: number } | undefined
      );
      return { ok: true };
    case 'element.multiTap':
      await resolveRpcElement(driver, payload).multiTap(Number(payload.times ?? 1));
      return { ok: true };
    case 'element.longPress':
      await resolveRpcElement(driver, payload).longPress(
        typeof payload.durationMs === 'number' ? payload.durationMs : undefined
      );
      return { ok: true };
    case 'element.longPressAndDrag': {
      const targetSpec = payload.target as Record<string, unknown>;
      const targetEl = resolveRpcElement(driver, targetSpec);
      await resolveRpcElement(driver, payload).longPressAndDrag(
        Number(payload.durationMs ?? 500),
        Number(payload.startX ?? 0.5),
        Number(payload.startY ?? 0.5),
        targetEl,
        Number(payload.endX ?? 0.5),
        Number(payload.endY ?? 0.5)
      );
      return { ok: true };
    }
    case 'element.typeText':
      await resolveRpcElement(driver, payload).typeText(String(payload.text ?? ''));
      return { ok: true };
    case 'element.replaceText':
      await resolveRpcElement(driver, payload).replaceText(String(payload.text ?? ''));
      return { ok: true };
    case 'element.clearText':
      await resolveRpcElement(driver, payload).clearText();
      return { ok: true };
    case 'element.scroll':
      await resolveRpcElement(driver, payload).scroll(
        Number(payload.pixels ?? 100),
        payload.direction as DetoxDirection | undefined
      );
      return { ok: true };
    case 'element.scrollTo':
      await resolveRpcElement(driver, payload).scrollTo(
        (payload.edge as DetoxEdge) ?? 'bottom'
      );
      return { ok: true };
    case 'element.swipe':
      await resolveRpcElement(driver, payload).swipe(
        (payload.direction as DetoxDirection) ?? 'up',
        payload.speed as DetoxSpeed | undefined,
        typeof payload.percentage === 'number' ? payload.percentage : undefined
      );
      return { ok: true };
    case 'element.pinch':
      await resolveRpcElement(driver, payload).pinch(
        Number(payload.scale ?? 1),
        payload.speed as DetoxSpeed | undefined,
        typeof payload.angle === 'number' ? payload.angle : undefined
      );
      return { ok: true };
    case 'element.rotate':
      await resolveRpcElement(driver, payload).rotate(
        Number(payload.radians ?? 0),
        payload.speed as DetoxSpeed | undefined
      );
      return { ok: true };
    case 'element.adjustSliderToPosition':
      await resolveRpcElement(driver, payload).adjustSliderToPosition(
        Number(payload.position ?? payload.newPosition ?? 0)
      );
      return { ok: true };
    case 'element.takeScreenshot': {
      const shot = await resolveRpcElement(driver, payload).takeScreenshot(
        String(payload.name ?? 'element-screenshot')
      );
      return {
        name: shot.name,
        path: shot.path,
        width: shot.width,
        height: shot.height,
        ...(shot.rect ? { rect: shot.rect } : {}),
      };
    }
    case 'element.getAttributes':
      return await resolveRpcElement(driver, payload).getAttributes();

    // --- expect ---
    case 'expect': {
      const el = resolveRpcElement(driver, payload);
      const assertion = String(payload.assertion ?? '');
      const args = Array.isArray(payload.args)
        ? payload.args.map(deserializeWireValue)
        : [];
      const baseExp = driver.expect(el);
      const targetExp = payload.negated ? baseExp.not : baseExp;
      const fn =
        VALID_DETOX_EXPECT_ASSERTIONS.has(assertion) && Object.hasOwn(targetExp, assertion)
          ? (targetExp as unknown as Record<string, unknown>)[assertion]
          : undefined;
      if (typeof fn !== 'function') {
        throw new Error(`Detox RPC: unknown expect assertion "${assertion}"`);
      }
      await (fn as (...a: unknown[]) => Promise<void>)(...args);
      return { ok: true };
    }

    // --- waitFor ---
    case 'waitFor.withTimeout': {
      const el = resolveRpcElement(driver, payload);
      const assertion = String(payload.assertion ?? '');
      const args = Array.isArray(payload.args)
        ? payload.args.map(deserializeWireValue)
        : [];
      const baseWait = driver.waitFor(el);
      const targetWait = payload.negated ? baseWait.not : baseWait;
      const fn =
        VALID_DETOX_WAITFOR_ASSERTIONS.has(assertion) && Object.hasOwn(targetWait, assertion)
          ? (targetWait as unknown as Record<string, unknown>)[assertion]
          : undefined;
      if (typeof fn !== 'function') {
        throw new Error(`Detox RPC: unknown waitFor assertion "${assertion}"`);
      }
      const action = (fn as (...a: unknown[]) => DetoxWaitForAction)(...args);
      await action.withTimeout(Number(payload.timeoutMs ?? 2000));
      return { ok: true };
    }
    case 'waitFor.whileElement.scroll': {
      const el = resolveRpcElement(driver, payload);
      const assertion = String(payload.assertion ?? '');
      const args = Array.isArray(payload.args)
        ? payload.args.map(deserializeWireValue)
        : [];
      const scrollMatcher = deserializeDetoxMatcher(driver, payload.scrollMatcher);
      const baseWait = driver.waitFor(el);
      const targetWait = payload.negated ? baseWait.not : baseWait;
      const fn =
        VALID_DETOX_WAITFOR_ASSERTIONS.has(assertion) && Object.hasOwn(targetWait, assertion)
          ? (targetWait as unknown as Record<string, unknown>)[assertion]
          : undefined;
      if (typeof fn !== 'function') {
        throw new Error(`Detox RPC: unknown waitFor assertion "${assertion}"`);
      }
      const action = (fn as (...a: unknown[]) => DetoxWaitForAction)(...args);
      await action
        .whileElement(scrollMatcher)
        .scroll(
          Number(payload.pixels ?? 200),
          payload.direction as DetoxDirection | undefined,
          typeof payload.startPositionX === 'number' ? payload.startPositionX : undefined,
          typeof payload.startPositionY === 'number' ? payload.startPositionY : undefined
        );
      return { ok: true };
    }

    // --- device.* ---
    case 'device.launchApp':
      await driver.device.launchApp(payload as DetoxLaunchAppOptions);
      return { ok: true, state: driver.device.state };
    case 'device.relaunchApp':
      await driver.device.relaunchApp(payload as DetoxLaunchAppOptions);
      return { ok: true, state: driver.device.state };
    case 'device.reloadReactNative':
      await driver.device.reloadReactNative();
      return { ok: true, state: driver.device.state };
    case 'device.terminateApp':
      await driver.device.terminateApp();
      return { ok: true, state: driver.device.state };
    case 'device.openURL':
      await driver.device.openURL({ url: String(payload.url ?? '') });
      return { ok: true, state: driver.device.state };
    case 'device.takeScreenshot': {
      const shot = await driver.device.takeScreenshot(String(payload.name ?? 'screenshot'));
      return {
        name: shot.name,
        path: shot.path,
        width: shot.width,
        height: shot.height,
        fast: shot.fast ?? false,
      };
    }
    case 'device.takeScreenshotFast': {
      const shot = await driver.device.takeScreenshotFast(String(payload.name ?? 'screenshot'));
      return {
        name: shot.name,
        path: shot.path,
        width: shot.width,
        height: shot.height,
        fast: true,
      };
    }
    case 'device.getPlatform':
      return driver.device.getPlatform();
    case 'device.pressBack':
      await driver.device.pressBack();
      return { ok: true, state: driver.device.state };
    case 'device.setLocation':
      await driver.device.setLocation(Number(payload.lat ?? 0), Number(payload.lon ?? 0));
      return { ok: true, state: driver.device.state };
    case 'device.sendToHome':
      await driver.device.sendToHome();
      return { ok: true, state: driver.device.state };
    case 'device.setOrientation':
      await driver.device.setOrientation(
        (payload.orientation as DetoxOrientation) ?? 'portrait'
      );
      return { ok: true, state: driver.device.state };
    case 'device.installApp':
      await driver.device.installApp();
      return { ok: true };
    case 'device.uninstallApp':
      await driver.device.uninstallApp();
      return { ok: true };
    case 'device.shake':
      await driver.device.shake();
      return { ok: true, state: driver.device.state };
    case 'device.setURLBlacklist':
      await driver.device.setURLBlacklist(
        Array.isArray(payload.urls) ? payload.urls.map(String) : []
      );
      return { ok: true, state: driver.device.state };
    case 'device.setStatusBar':
      await driver.device.setStatusBar(
        (payload.flags as Record<string, unknown>) ?? payload
      );
      return { ok: true, state: driver.device.state };
    case 'device.resetStatusBar':
      await driver.device.resetStatusBar();
      return { ok: true, state: driver.device.state };
    case 'device.setBiometricEnrollment':
      await driver.device.setBiometricEnrollment(Boolean(payload.enrolled));
      return { ok: true, state: driver.device.state };
    case 'device.matchFace':
      await driver.device.matchFace();
      return { ok: true, state: driver.device.state };
    case 'device.unmatchFace':
      await driver.device.unmatchFace();
      return { ok: true, state: driver.device.state };
    case 'device.matchFinger':
      await driver.device.matchFinger();
      return { ok: true, state: driver.device.state };
    case 'device.unmatchFinger':
      await driver.device.unmatchFinger();
      return { ok: true, state: driver.device.state };
    case 'device.sendUserNotification':
      await driver.device.sendUserNotification(payload);
      return { ok: true, state: driver.device.state };
    case 'device.disableSynchronization':
      await driver.device.disableSynchronization();
      return { ok: true, state: driver.device.state };
    case 'device.enableSynchronization':
      await driver.device.enableSynchronization();
      return { ok: true, state: driver.device.state };
    case 'device.getState':
      return driver.device.state;
    default:
      throw new Error(`Detox RPC: unknown operation "${op}"`);
  }
}

export {
  discoverDetoxSuite,
  generateDetoxShimModule,
  buildRemappedJestConfig,
  scaffoldDetoxStarter,
  runDetoxJestSuite,
  type DiscoveredDetoxSuite,
  type DetoxShimOptions,
  type GeneratedDetoxShim,
  type RemappedJestConfigOptions,
  type RemappedJestConfigResult,
  type ScaffoldDetoxOptions,
  type ScaffoldDetoxResult,
  type DetoxTestCaseResult,
  type DetoxSuiteResult,
  type DetoxSpawnResult,
  type DetoxProcessSpawner,
  type RunDetoxJestSuiteOptions,
} from './jest-remap.ts';
