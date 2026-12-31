/**
 * OpenPeach QA — Automated WCAG 2.1 Accessibility Auditor
 *
 * Audits a rendered scene's layout tree and RGBA framebuffer against:
 * 1. WCAG AA text contrast ratio (`>= 4.5:1` normal text, `>= 3.0:1` large text
 *    `>= 18pt` or bold `>= 14pt`) sampled directly from actual RGBA pixels.
 * 2. Minimum touch target dimensions (`>= 44x44pt` on iOS, `>= 48x48dp` on Android).
 * 3. Missing `accessibilityLabel` (or visible text fallback) on interactive nodes.
 * 4. Duplicate `testID` values across the tree.
 */

import type { LayoutNode, Rect } from '../../core/src/scene.ts';

export type A11yAuditViolationKind =
  | 'contrast'
  | 'touch-target'
  | 'missing-label'
  | 'duplicate-testid';

export type A11yAuditSeverity = 'error' | 'warning';

export interface A11yAuditNodeLike {
  type?: string;
  testID?: string;
  text?: string;
  placeholder?: string;
  accessibilityLabel?: string;
  accessibilityRole?: string;
  accessibilityState?: {
    disabled?: boolean;
    [key: string]: unknown;
  };
  disabled?: boolean;
  enabled?: boolean;
  semantics?: {
    roleName?: string;
    title?: string;
    textValue?: string;
    disabled?: boolean;
  };
  style?: {
    hidden?: boolean;
    opacity?: number;
    fontSize?: number;
    fontWeight?: string | number;
    [key: string]: unknown;
  };
  props?: Record<string, unknown>;
  onPress?: unknown;
  onLongPress?: unknown;
  onChangeText?: unknown;
  onValueChange?: unknown;
  presentationRect?: Rect;
  modelRect?: Rect;
  presentationTransform?: {
    opacity?: number;
    translateX?: number;
    translateY?: number;
  };
  children?: A11yAuditNodeLike[];
}

export interface A11yAuditViolation {
  kind: A11yAuditViolationKind;
  severity: A11yAuditSeverity;
  message: string;
  nodeType: string;
  testID?: string;
  bounds?: Rect;
  details?: Record<string, unknown>;
}

export interface A11yAuditOptions {
  /** Target mobile platform determining touch target bar (`ios` = 44pt, `android` = 48dp). Defaults to `'ios'`. */
  platform?: 'ios' | 'android';
  /** Override minimum interactive touch target dimension in logical pt/dp. */
  minTouchTargetPt?: number;
  /** Minimum contrast ratio for normal text (default `4.5`). */
  normalTextMinContrast?: number;
  /** Minimum contrast ratio for large text (`>= 18pt` or bold `>= 14pt`, default `3.0`). */
  largeTextMinContrast?: number;
}

export interface A11yAuditSummary {
  passed: boolean;
  platform: 'ios' | 'android';
  nodesAudited: number;
  textNodesChecked: number;
  interactiveNodesChecked: number;
  violationCount: number;
  countsByKind: Record<A11yAuditViolationKind, number>;
  violations: A11yAuditViolation[];
}

const INTERACTIVE_TYPES = new Set([
  'Button',
  'Pressable',
  'TouchableOpacity',
  'TouchableHighlight',
  'TouchableWithoutFeedback',
  'TextInput',
  'TextField',
  'Switch',
  'Toggle',
  'Slider',
  'NavigationLink',
]);

const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'textbox',
  'search',
  'switch',
  'checkbox',
  'radio',
  'slider',
  'adjustable',
  'tab',
  'menuitem',
]);

/**
 * WCAG 2.1 relative luminance for an sRGB triplet (`0..255`).
 */
export function relativeLuminance(r: number, g: number, b: number): number {
  const linearize = (channel: number): number => {
    const s = Math.max(0, Math.min(255, channel)) / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

/**
 * WCAG 2.1 contrast ratio (`1.0` to `21.0`) between two sRGB triplets (`0..255`).
 */
export function contrastRatio(
  fg: readonly [number, number, number],
  bg: readonly [number, number, number]
): number {
  const l1 = relativeLuminance(fg[0], fg[1], fg[2]);
  const l2 = relativeLuminance(bg[0], bg[1], bg[2]);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function isNodeVisible(node: A11yAuditNodeLike): boolean {
  if (node.style?.hidden === true) return false;
  const opacity = node.presentationTransform?.opacity ?? node.style?.opacity ?? 1;
  if (typeof opacity === 'number' && opacity <= 0.01) return false;
  return true;
}

function isNodeDisabled(node: A11yAuditNodeLike): boolean {
  return (
    node.disabled === true ||
    node.enabled === false ||
    node.accessibilityState?.disabled === true ||
    node.semantics?.disabled === true ||
    node.props?.disabled === true
  );
}

function isInteractiveNode(node: A11yAuditNodeLike): boolean {
  const type = node.type ?? '';
  if (INTERACTIVE_TYPES.has(type)) return true;
  const role = (node.accessibilityRole ?? node.semantics?.roleName ?? '').trim().toLowerCase();
  if (role && INTERACTIVE_ROLES.has(role)) return true;
  if (
    typeof node.onPress === 'function' ||
    typeof node.onLongPress === 'function' ||
    typeof node.onChangeText === 'function' ||
    typeof node.onValueChange === 'function' ||
    typeof node.props?.onPress === 'function' ||
    typeof node.props?.onLongPress === 'function' ||
    typeof node.props?.onChangeText === 'function'
  ) {
    return true;
  }
  return false;
}

function getNodeBounds(node: A11yAuditNodeLike): Rect | null {
  const raw = node.presentationRect ?? node.modelRect;
  if (!raw) return null;
  const tx = node.presentationTransform?.translateX ?? 0;
  const ty = node.presentationTransform?.translateY ?? 0;
  return {
    x: raw.x + tx,
    y: raw.y + ty,
    width: raw.width,
    height: raw.height,
  };
}

function hasAccessibleLabel(node: A11yAuditNodeLike): boolean {
  if (typeof node.accessibilityLabel === 'string' && node.accessibilityLabel.trim().length > 0) {
    return true;
  }
  if (typeof node.props?.accessibilityLabel === 'string' && node.props.accessibilityLabel.trim().length > 0) {
    return true;
  }
  if (typeof node.text === 'string' && node.text.trim().length > 0) {
    return true;
  }
  if (typeof node.placeholder === 'string' && node.placeholder.trim().length > 0) {
    return true;
  }
  if (typeof node.semantics?.title === 'string' && node.semantics.title.trim().length > 0) {
    return true;
  }
  if (typeof node.semantics?.textValue === 'string' && node.semantics.textValue.trim().length > 0) {
    return true;
  }
  for (const child of node.children ?? []) {
    if (!isNodeVisible(child)) continue;
    if (hasAccessibleLabel(child)) return true;
  }
  return false;
}

function isBoldWeight(weight: string | number | undefined): boolean {
  if (typeof weight === 'number') return weight >= 700;
  if (typeof weight === 'string') {
    const lower = weight.trim().toLowerCase();
    if (lower === 'bold' || lower === 'heavy' || lower === 'black') return true;
    const num = Number.parseInt(lower, 10);
    if (Number.isFinite(num) && num >= 700) return true;
  }
  return false;
}

interface SampledContrast {
  ratio: number;
  foreground: [number, number, number];
  background: [number, number, number];
  sampledPixels: number;
}

/**
 * Samples actual RGBA pixels inside a text node's bounding box to estimate
 * background vs foreground text color and compute WCAG contrast ratio.
 */
function sampleTextContrastFromRgba(
  rgba: Uint8Array,
  width: number,
  height: number,
  bounds: Rect,
  scale: number
): SampledContrast | null {
  const x0 = Math.max(0, Math.min(width, Math.floor(bounds.x * scale)));
  const y0 = Math.max(0, Math.min(height, Math.floor(bounds.y * scale)));
  const x1 = Math.max(0, Math.min(width, Math.ceil((bounds.x + bounds.width) * scale)));
  const y1 = Math.max(0, Math.min(height, Math.ceil((bounds.y + bounds.height) * scale)));

  const boxW = x1 - x0;
  const boxH = y1 - y0;
  if (boxW <= 0 || boxH <= 0) return null;

  const totalPixels = boxW * boxH;
  const stride = totalPixels > 4096 ? Math.max(1, Math.floor(Math.sqrt(totalPixels / 4096))) : 1;

  interface ColorBucket {
    count: number;
    rSum: number;
    gSum: number;
    bSum: number;
  }

  const buckets = new Map<number, ColorBucket>();
  const interiorBuckets = new Map<number, ColorBucket>();
  const hasInterior = boxW >= 4 && boxH >= 4;
  let sampledPixels = 0;

  for (let y = y0; y < y1; y += stride) {
    const isInteriorY = !hasInterior || (y > y0 && y < y1 - 1);
    for (let x = x0; x < x1; x += stride) {
      const idx = (y * width + x) * 4;
      const a = rgba[idx + 3] ?? 255;
      if (a === 0) continue;
      const r = rgba[idx] ?? 0;
      const g = rgba[idx + 1] ?? 0;
      const b = rgba[idx + 2] ?? 0;
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);

      let bkt = buckets.get(key);
      if (!bkt) {
        bkt = { count: 0, rSum: 0, gSum: 0, bSum: 0 };
        buckets.set(key, bkt);
      }
      bkt.count++;
      bkt.rSum += r;
      bkt.gSum += g;
      bkt.bSum += b;

      if (isInteriorY && (!hasInterior || (x > x0 && x < x1 - 1))) {
        let ib = interiorBuckets.get(key);
        if (!ib) {
          ib = { count: 0, rSum: 0, gSum: 0, bSum: 0 };
          interiorBuckets.set(key, ib);
        }
        ib.count++;
        ib.rSum += r;
        ib.gSum += g;
        ib.bSum += b;
      }

      sampledPixels++;
    }
  }

  if (sampledPixels === 0 || buckets.size === 0) return null;

  // Dominant bucket = background color
  let bgKey = -1;
  let bgBucket: ColorBucket | null = null;
  for (const [k, bkt] of buckets.entries()) {
    if (!bgBucket || bkt.count > bgBucket.count) {
      bgBucket = bkt;
      bgKey = k;
    }
  }
  const bgRgb: [number, number, number] = [
    Math.round(bgBucket!.rSum / bgBucket!.count),
    Math.round(bgBucket!.gSum / bgBucket!.count),
    Math.round(bgBucket!.bSum / bgBucket!.count),
  ];

  // Foreground candidate: highest-contrast bucket from background (prefer interior to ignore box borders)
  const searchPool = interiorBuckets.size > 1 ? interiorBuckets : buckets;
  const minCount = sampledPixels >= 400 ? Math.max(2, Math.floor(sampledPixels * 0.002)) : 1;

  let bestFg: [number, number, number] = bgRgb;
  let bestRatio = 1.0;

  for (const [k, bkt] of searchPool.entries()) {
    if (k === bgKey || bkt.count < minCount) continue;
    const candidate: [number, number, number] = [
      Math.round(bkt.rSum / bkt.count),
      Math.round(bkt.gSum / bkt.count),
      Math.round(bkt.bSum / bkt.count),
    ];
    const ratio = contrastRatio(candidate, bgRgb);
    if (ratio > bestRatio) {
      bestRatio = ratio;
      bestFg = candidate;
    }
  }

  // Fallback without minCount filter if every non-bg bucket was below minCount
  if (bestRatio === 1.0 && searchPool.size > 1) {
    for (const [k, bkt] of searchPool.entries()) {
      if (k === bgKey) continue;
      const candidate: [number, number, number] = [
        Math.round(bkt.rSum / bkt.count),
        Math.round(bkt.gSum / bkt.count),
        Math.round(bkt.bSum / bkt.count),
      ];
      const ratio = contrastRatio(candidate, bgRgb);
      if (ratio > bestRatio) {
        bestRatio = ratio;
        bestFg = candidate;
      }
    }
  }

  return {
    ratio: Math.round(bestRatio * 100) / 100,
    foreground: bestFg,
    background: bgRgb,
    sampledPixels,
  };
}

/**
 * Runs an automated WCAG 2.1 AA accessibility audit against a laid-out scene tree
 * and its rendered RGBA8888 framebuffer.
 */
export function auditSceneAccessibility(
  layoutRoot: LayoutNode | A11yAuditNodeLike | null,
  rgba: Uint8Array | null,
  width: number,
  height: number,
  scale = 1,
  options: A11yAuditOptions = {}
): A11yAuditSummary {
  const platform: 'ios' | 'android' = options.platform ?? 'ios';
  const minTouchTarget = options.minTouchTargetPt ?? (platform === 'android' ? 48 : 44);
  const normalMinContrast = options.normalTextMinContrast ?? 4.5;
  const largeMinContrast = options.largeTextMinContrast ?? 3.0;
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;

  const hasValidRgba =
    rgba !== null &&
    Number.isInteger(width) &&
    width > 0 &&
    Number.isInteger(height) &&
    height > 0 &&
    rgba.length === width * height * 4;

  const violations: A11yAuditViolation[] = [];
  const testIdCounts = new Map<string, Array<{ nodeType: string; bounds?: Rect }>>();

  let nodesAudited = 0;
  let textNodesChecked = 0;
  let interactiveNodesChecked = 0;

  const visit = (node: A11yAuditNodeLike, ancestorHidden: boolean): void => {
    nodesAudited++;
    const visible = !ancestorHidden && isNodeVisible(node);
    const bounds = getNodeBounds(node);
    const nodeType = node.type ?? 'Unknown';

    // Track testIDs across the entire mounted tree
    if (typeof node.testID === 'string' && node.testID.trim().length > 0) {
      const tid = node.testID.trim();
      const list = testIdCounts.get(tid) ?? [];
      list.push({ nodeType, ...(bounds ? { bounds } : {}) });
      testIdCounts.set(tid, list);
    }

    if (visible) {
      // 1. WCAG AA text contrast ratio sampled from actual RGBA pixels
      const hasOwnText = typeof node.text === 'string' && node.text.trim().length > 0;
      const isTextBearing =
        hasOwnText &&
        (nodeType === 'Text' ||
          nodeType === 'Button' ||
          nodeType === 'TextInput' ||
          nodeType === 'TextField' ||
          nodeType === 'NavigationLink');

      if (isTextBearing && bounds && bounds.width > 0 && bounds.height > 0 && hasValidRgba) {
        textNodesChecked++;
        const rawFontSize = node.style?.fontSize;
        const fontSize =
          typeof rawFontSize === 'number' && Number.isFinite(rawFontSize) && rawFontSize > 0
            ? rawFontSize
            : 14;
        const bold = isBoldWeight(node.style?.fontWeight);
        const isLargeText = fontSize >= 18 || (bold && fontSize >= 14);
        const requiredRatio = isLargeText ? largeMinContrast : normalMinContrast;

        const sampled = sampleTextContrastFromRgba(rgba!, width, height, bounds, safeScale);
        if (sampled && sampled.ratio < requiredRatio) {
          violations.push({
            kind: 'contrast',
            severity: 'error',
            message: `WCAG AA contrast failed for ${nodeType}${node.testID ? `#${node.testID}` : ''} ("${node.text!.trim().slice(0, 40)}"): ratio ${sampled.ratio.toFixed(2)}:1 < required ${requiredRatio.toFixed(1)}:1 (${isLargeText ? 'large' : 'normal'} text, ${fontSize}pt${bold ? ' bold' : ''})`,
            nodeType,
            ...(node.testID ? { testID: node.testID } : {}),
            bounds,
            details: {
              ratio: sampled.ratio,
              requiredRatio,
              isLargeText,
              fontSize,
              bold,
              foreground: sampled.foreground,
              background: sampled.background,
              sampledPixels: sampled.sampledPixels,
            },
          });
        }
      }

      // 2. Interactive node checks (touch target size + missing accessibilityLabel)
      if (isInteractiveNode(node) && !isNodeDisabled(node)) {
        interactiveNodesChecked++;

        if (bounds && (bounds.width < minTouchTarget || bounds.height < minTouchTarget)) {
          violations.push({
            kind: 'touch-target',
            severity: 'error',
            message: `Touch target too small for ${nodeType}${node.testID ? `#${node.testID}` : ''}: ${Math.round(bounds.width * 10) / 10}x${Math.round(bounds.height * 10) / 10}${platform === 'android' ? 'dp' : 'pt'} < minimum ${minTouchTarget}x${minTouchTarget}${platform === 'android' ? 'dp' : 'pt'} (${platform})`,
            nodeType,
            ...(node.testID ? { testID: node.testID } : {}),
            bounds,
            details: {
              width: bounds.width,
              height: bounds.height,
              minTouchTarget,
              platform,
            },
          });
        }

        if (!hasAccessibleLabel(node)) {
          violations.push({
            kind: 'missing-label',
            severity: 'error',
            message: `Interactive ${nodeType}${node.testID ? `#${node.testID}` : ''} is missing accessibilityLabel (and has no visible text fallback)`,
            nodeType,
            ...(node.testID ? { testID: node.testID } : {}),
            ...(bounds ? { bounds } : {}),
          });
        }
      }
    }

    for (const child of node.children ?? []) {
      visit(child, !visible);
    }
  };

  if (layoutRoot) {
    visit(layoutRoot as A11yAuditNodeLike, false);
  }

  // 3. Duplicate testIDs
  for (const [tid, occurrences] of testIdCounts.entries()) {
    if (occurrences.length > 1) {
      violations.push({
        kind: 'duplicate-testid',
        severity: 'error',
        message: `Duplicate testID "${tid}" found ${occurrences.length} times (${occurrences.map((o) => o.nodeType).join(', ')})`,
        nodeType: occurrences[0]!.nodeType,
        testID: tid,
        ...(occurrences[0]?.bounds ? { bounds: occurrences[0].bounds } : {}),
        details: {
          count: occurrences.length,
          nodeTypes: occurrences.map((o) => o.nodeType),
        },
      });
    }
  }

  const countsByKind: Record<A11yAuditViolationKind, number> = {
    contrast: 0,
    'touch-target': 0,
    'missing-label': 0,
    'duplicate-testid': 0,
  };
  for (const v of violations) {
    countsByKind[v.kind] += 1;
  }

  return {
    passed: violations.length === 0,
    platform,
    nodesAudited,
    textNodesChecked,
    interactiveNodesChecked,
    violationCount: violations.length,
    countsByKind,
    violations,
  };
}
