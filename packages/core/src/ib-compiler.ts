/**
 * @openpeach/core — Interface Builder (`.storyboard` & `.xib`) Compiler
 *
 * Parses Apple Interface Builder XML files (`.storyboard` and `.xib`) into a
 * structured UI hierarchy with Auto Layout constraints, `IBOutlet`, `IBAction`,
 * segues, custom classes, and Launch Storyboard metadata, then generates
 * clean-room Swift `UIKit` builder code.
 *
 * Strict policy: fails loudly with `InterfaceBuilderCompileError` naming the
 * exact file path and unsupported XML element tag rather than silently dropping UI.
 */

import fs from 'node:fs';
import path from 'node:path';

export class InterfaceBuilderCompileError extends Error {
  readonly filePath: string;
  readonly elementTag: string;

  constructor(filePath: string, elementTag: string, detail?: string) {
    super(
      `Unsupported Interface Builder element <${elementTag}> in ${filePath}${detail ? `: ${detail}` : ''}`
    );
    this.name = 'InterfaceBuilderCompileError';
    this.filePath = filePath;
    this.elementTag = elementTag;
  }
}

export interface IbRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface IbColor {
  key: string;
  systemColor?: string;
  red?: number;
  green?: number;
  blue?: number;
  alpha?: number;
}

export interface IbConstraint {
  id: string;
  firstItem?: string;
  firstAttribute: string;
  relation?: string;
  secondItem?: string;
  secondAttribute?: string;
  constant: number;
  multiplier: number;
  priority?: number;
}

export interface IbOutlet {
  property: string;
  destination: string;
}

export interface IbAction {
  selector: string;
  destination: string;
  eventType: string;
}

export interface IbSegue {
  id: string;
  identifier?: string;
  kind: string;
  relationship?: string;
  destination: string;
  customClass?: string;
}

export interface IbTraitVariation {
  key: string;
  includedIds: string[];
  excludedIds: string[];
}

export interface IbStoryboardReference {
  id: string;
  storyboardName: string;
  referencedIdentifier?: string;
  bundleIdentifier?: string;
}

export interface IbViewNode {
  id: string;
  tag: string;
  customClass?: string;
  reuseIdentifier?: string;
  text?: string;
  title?: string;
  placeholder?: string;
  image?: string;
  axis?: 'horizontal' | 'vertical';
  spacing?: number;
  numberOfPages?: number;
  currentPage?: number;
  datePickerMode?: string;
  rect?: IbRect;
  colors: IbColor[];
  fontSize?: number;
  fontWeight?: string;
  safeAreaLayoutGuideId?: string;
  constraints: IbConstraint[];
  outlets: IbOutlet[];
  actions: IbAction[];
  traitVariations?: IbTraitVariation[];
  subviews: IbViewNode[];
}

export interface IbViewController {
  id: string;
  tag:
    | 'viewController'
    | 'navigationController'
    | 'tabBarController'
    | 'tableViewController'
    | 'collectionViewController'
    | 'splitViewController'
    | 'pageViewController';
  customClass?: string;
  storyboardIdentifier?: string;
  title?: string;
  rootView: IbViewNode | null;
  outlets: IbOutlet[];
  segues: IbSegue[];
  traitVariations?: IbTraitVariation[];
}

export interface ParsedInterfaceBuilderDoc {
  filePath: string;
  kind: 'storyboard' | 'xib';
  initialViewControllerId: string | null;
  launchScreen: boolean;
  controllers: IbViewController[];
  storyboardReferences?: IbStoryboardReference[];
  topLevelViews: IbViewNode[];
}

const SUPPORTED_VIEW_TAGS = new Set([
  'view',
  'label',
  'button',
  'imageView',
  'textField',
  'textView',
  'stackView',
  'scrollView',
  'tableView',
  'tableViewCell',
  'collectionView',
  'collectionViewCell',
  'collectionReusableView',
  'switch',
  'slider',
  'segmentedControl',
  'progressView',
  'activityIndicatorView',
  'navigationBar',
  'tabBar',
  'toolbar',
  'searchBar',
  'visualEffectView',
  'mapView',
  'MKMapView',
  'wkWebView',
  'WKWebView',
  'datePicker',
  'pickerView',
  'pageControl',
  'containerView',
  'glkView',
  'scnView',
  'mtkView',
]);

const SUPPORTED_CONTROLLER_TAGS = new Set([
  'viewController',
  'navigationController',
  'tabBarController',
  'tableViewController',
  'collectionViewController',
  'splitViewController',
  'pageViewController',
]);

const SUPPORTED_META_TAGS = new Set([
  'document',
  'device',
  'dependencies',
  'deployment',
  'plugIn',
  'capability',
  'scenes',
  'scene',
  'objects',
  'placeholder',
  'rect',
  'color',
  'fontDescription',
  'autoresizingMask',
  'viewLayoutGuide',
  'layoutGuides',
  'viewControllerLayoutGuide',
  'constraints',
  'constraint',
  'subviews',
  'connections',
  'outlet',
  'outletCollection',
  'action',
  'segue',
  'state',
  'buttonConfiguration',
  'navigationItem',
  'barButtonItem',
  'tabBarItem',
  'resources',
  'image',
  'systemColor',
  'namedColor',
  'point',
  'size',
  'edgeInsets',
  'userDefinedRuntimeAttributes',
  'userDefinedRuntimeAttribute',
  'accessibility',
  'prototypes',
  'tableViewCellContentView',
  'collectionViewCellContentView',
  'collectionViewFlowLayout',
  'cells',
  'variation',
  'mask',
  'include',
  'exclude',
  'storyboardReference',
  'viewControllerPlaceholder',
  'segments',
  'segment',
  'nil',
  'string',
  'integer',
  'real',
  'boolean',
  'attributedString',
  'fragment',
  'attributes',
  'font',
  'paragraphStyle',
  'wkWebViewConfiguration',
  'audiovisualMediaTypes',
  'wkPreferences',
  'date',
  'locale',
  'calendar',
  'dataDetectorType',
  'textInputTraits',
  'navigationBarAppearance',
  'tabBarAppearance',
  'inferredMetricsTieBreakers',
  'exit',
  'firstResponder',
  'gestureRecognizers',
  'tapGestureRecognizer',
  'panGestureRecognizer',
  'pinchGestureRecognizer',
  'swipeGestureRecognizer',
  'longPressGestureRecognizer',
  'rotationGestureRecognizer',
  'screenEdgePanGestureRecognizer',
  'keyCommands',
  'keyCommand',
  'barMetrics',
  'freeformSimulatedSizeMetrics',
  'simulatedMetricsContainer',
  'colorSpace',
]);

interface XmlElement {
  tag: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  text: string;
}

function unescapeXmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_m, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        const codePoint =
          entity.startsWith('#x') || entity.startsWith('#X')
            ? parseInt(entity.slice(2), 16)
            : parseInt(entity.slice(1), 10);
        if (Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff) {
          return String.fromCodePoint(codePoint);
        }
        return `&${entity};`;
      }
    }
  });
}

function isXmlWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function isXmlNameChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    ch === '_' ||
    ch === '-' ||
    ch === ':' ||
    ch === '.'
  );
}

/**
 * Streaming character-by-character XML DOM parser with proper tag stack validation,
 * CDATA/comments/PI/DOCTYPE skipping, single/double-quoted attributes (including `>` in values),
 * and full XML entity unescaping.
 */
export function parseXmlDom(xml: string, filePath = 'Main.storyboard'): XmlElement | null {
  const n = xml.length;
  let i = 0;
  // Skip UTF-8 BOM if present
  if (n > 0 && xml.charCodeAt(0) === 0xfeff) i = 1;

  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;

  const appendText = (raw: string): void => {
    if (stack.length === 0 || raw.length === 0) return;
    const unescaped = unescapeXmlEntities(raw);
    if (unescaped.trim().length > 0) {
      const top = stack[stack.length - 1]!;
      top.text += top.text.length > 0 ? unescaped : unescaped.trim();
    }
  };

  while (i < n) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) {
      appendText(xml.slice(i));
      break;
    }
    if (lt > i) {
      appendText(xml.slice(i, lt));
    }
    i = lt;

    // Processing instruction: <? ... ?>
    if (xml.startsWith('<?', i)) {
      const end = xml.indexOf('?>', i + 2);
      if (end === -1) {
        throw new InterfaceBuilderCompileError(filePath, 'XML', 'Unterminated processing instruction');
      }
      i = end + 2;
      continue;
    }

    // Comment: <!-- ... -->
    if (xml.startsWith('<!--', i)) {
      const end = xml.indexOf('-->', i + 4);
      if (end === -1) {
        throw new InterfaceBuilderCompileError(filePath, 'XML', 'Unterminated XML comment');
      }
      i = end + 3;
      continue;
    }

    // CDATA: <![CDATA[ ... ]]>
    if (xml.startsWith('<![CDATA[', i)) {
      const end = xml.indexOf(']]>', i + 9);
      if (end === -1) {
        throw new InterfaceBuilderCompileError(filePath, 'XML', 'Unterminated CDATA section');
      }
      if (stack.length > 0) {
        stack[stack.length - 1]!.text += xml.slice(i + 9, end);
      }
      i = end + 3;
      continue;
    }

    // DOCTYPE / declaration: <! ... >
    if (xml.startsWith('<!', i)) {
      let depth = 0;
      let j = i + 2;
      let quote = '';
      while (j < n) {
        const ch = xml[j]!;
        if (quote) {
          if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '[') {
          depth += 1;
        } else if (ch === ']' && depth > 0) {
          depth -= 1;
        } else if (ch === '>' && depth === 0) {
          break;
        }
        j += 1;
      }
      if (j >= n) {
        throw new InterfaceBuilderCompileError(filePath, 'XML', 'Unterminated XML declaration');
      }
      i = j + 1;
      continue;
    }

    // Closing tag: </tagName>
    if (xml.startsWith('</', i)) {
      i += 2;
      while (i < n && isXmlWhitespace(xml[i]!)) i += 1;
      const nameStart = i;
      while (i < n && isXmlNameChar(xml[i]!)) i += 1;
      const closeTag = xml.slice(nameStart, i);
      while (i < n && isXmlWhitespace(xml[i]!)) i += 1;
      if (i >= n || xml[i] !== '>') {
        throw new InterfaceBuilderCompileError(filePath, closeTag || 'XML', 'Malformed closing tag');
      }
      i += 1;
      const top = stack.pop();
      if (!top || top.tag !== closeTag) {
        throw new InterfaceBuilderCompileError(
          filePath,
          closeTag || 'EOF',
          `Mismatched closing tag </${closeTag}> (expected </${top?.tag ?? 'EOF'}>)`
        );
      }
      continue;
    }

    // Opening or self-closing tag: <tagName attr="val" ... /?>
    i += 1;
    const tagStart = i;
    while (i < n && isXmlNameChar(xml[i]!)) i += 1;
    const tag = xml.slice(tagStart, i);
    if (!tag) {
      throw new InterfaceBuilderCompileError(filePath, 'XML', `Invalid tag start at offset ${lt}`);
    }

    const attrs: Record<string, string> = {};
    let selfClose = false;
    while (i < n) {
      while (i < n && isXmlWhitespace(xml[i]!)) i += 1;
      if (i >= n) {
        throw new InterfaceBuilderCompileError(filePath, tag, `Unterminated opening tag <${tag}>`);
      }
      if (xml[i] === '>') {
        i += 1;
        break;
      }
      if (xml[i] === '/' && xml[i + 1] === '>') {
        selfClose = true;
        i += 2;
        break;
      }
      const attrStart = i;
      while (i < n && isXmlNameChar(xml[i]!)) i += 1;
      const attrName = xml.slice(attrStart, i);
      if (!attrName) {
        throw new InterfaceBuilderCompileError(filePath, tag, `Unexpected character '${xml[i]}' in <${tag}>`);
      }
      while (i < n && isXmlWhitespace(xml[i]!)) i += 1;
      if (xml[i] === '=') {
        i += 1;
        while (i < n && isXmlWhitespace(xml[i]!)) i += 1;
        const q = xml[i];
        if (q !== '"' && q !== "'") {
          throw new InterfaceBuilderCompileError(filePath, tag, `Unquoted attribute value for ${attrName}`);
        }
        i += 1;
        const valStart = i;
        const valEnd = xml.indexOf(q, i);
        if (valEnd === -1) {
          throw new InterfaceBuilderCompileError(filePath, tag, `Unterminated attribute value for ${attrName}`);
        }
        attrs[attrName] = unescapeXmlEntities(xml.slice(valStart, valEnd));
        i = valEnd + 1;
      } else {
        attrs[attrName] = '';
      }
    }

    const elem: XmlElement = { tag, attrs, children: [], text: '' };
    if (stack.length > 0) {
      stack[stack.length - 1]!.children.push(elem);
    } else if (!root) {
      root = elem;
    }
    if (!selfClose) {
      stack.push(elem);
    }
  }

  if (stack.length > 0) {
    throw new InterfaceBuilderCompileError(
      filePath,
      stack[stack.length - 1]!.tag,
      `Unclosed XML element <${stack[stack.length - 1]!.tag}>`
    );
  }

  return root;
}

function parseOptionalFiniteNumber(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const parsed = Number(raw.trim());
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseFiniteNumber(raw: string | undefined, fallback: number): number {
  const parsed = parseOptionalFiniteNumber(raw);
  return parsed !== undefined ? parsed : fallback;
}

function parseNumericExpr(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;
  const trimmed = raw.trim();
  if (trimmed.includes('/')) {
    const parts = trimmed.split('/');
    if (parts.length === 2) {
      const num = Number(parts[0]);
      const den = Number(parts[1]);
      if (Number.isFinite(num) && Number.isFinite(den) && den !== 0) return num / den;
    }
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseTraitVariations(elem: XmlElement): IbTraitVariation[] {
  return elem.children
    .filter((c) => c.tag === 'variation')
    .map((v) => {
      const includedIds: string[] = [];
      const excludedIds: string[] = [];
      for (const child of v.children) {
        if (child.tag === 'mask') {
          for (const item of child.children) {
            if (item.tag === 'include' && item.attrs.reference) includedIds.push(item.attrs.reference);
            if (item.tag === 'exclude' && item.attrs.reference) excludedIds.push(item.attrs.reference);
          }
        }
      }
      return {
        key: v.attrs.key ?? 'default',
        includedIds,
        excludedIds,
      };
    });
}

function validateSupportedTags(elem: XmlElement, filePath: string): void {
  if (
    !SUPPORTED_VIEW_TAGS.has(elem.tag) &&
    !SUPPORTED_CONTROLLER_TAGS.has(elem.tag) &&
    !SUPPORTED_META_TAGS.has(elem.tag)
  ) {
    throw new InterfaceBuilderCompileError(filePath, elem.tag);
  }
  for (const child of elem.children) {
    validateSupportedTags(child, filePath);
  }
}

function parseViewNode(elem: XmlElement): IbViewNode {
  const rectEl = elem.children.find((c) => c.tag === 'rect');
  const rect: IbRect | undefined = rectEl
    ? {
        x: parseFiniteNumber(rectEl.attrs.x, 0),
        y: parseFiniteNumber(rectEl.attrs.y, 0),
        width: parseFiniteNumber(rectEl.attrs.width, 0),
        height: parseFiniteNumber(rectEl.attrs.height, 0),
      }
    : undefined;

  const colors: IbColor[] = elem.children
    .filter((c) => c.tag === 'color')
    .map((c) => ({
      key: c.attrs.key ?? 'backgroundColor',
      systemColor: c.attrs.systemColor,
      red: parseOptionalFiniteNumber(c.attrs.red),
      green: parseOptionalFiniteNumber(c.attrs.green),
      blue: parseOptionalFiniteNumber(c.attrs.blue),
      alpha: parseOptionalFiniteNumber(c.attrs.alpha),
    }));

  const fontEl = elem.children.find((c) => c.tag === 'fontDescription');
  const stateNormal = elem.children.find((c) => c.tag === 'state' && c.attrs.key === 'normal');
  const btnConfig = elem.children.find((c) => c.tag === 'buttonConfiguration');
  const safeAreaGuide = elem.children.find((c) => c.tag === 'viewLayoutGuide' && c.attrs.key === 'safeArea');
  const constraintsWrap = elem.children.find((c) => c.tag === 'constraints');
  const constraints: IbConstraint[] = (constraintsWrap?.children ?? [])
    .filter((c) => c.tag === 'constraint')
    .map((c) => ({
      id: c.attrs.id ?? '',
      firstItem: c.attrs.firstItem,
      firstAttribute: c.attrs.firstAttribute ?? 'top',
      relation: c.attrs.relation ?? 'equal',
      secondItem: c.attrs.secondItem,
      secondAttribute: c.attrs.secondAttribute,
      constant: parseNumericExpr(c.attrs.constant, 0),
      multiplier: parseNumericExpr(c.attrs.multiplier, 1),
      ...(parseOptionalFiniteNumber(c.attrs.priority) !== undefined
        ? { priority: parseOptionalFiniteNumber(c.attrs.priority) }
        : {}),
    }));

  const connWrap = elem.children.find((c) => c.tag === 'connections');
  const outlets: IbOutlet[] = (connWrap?.children ?? [])
    .filter((c) => c.tag === 'outlet')
    .map((c) => ({ property: c.attrs.property ?? '', destination: c.attrs.destination ?? '' }));
  const actions: IbAction[] = (connWrap?.children ?? [])
    .filter((c) => c.tag === 'action')
    .map((c) => ({
      selector: c.attrs.selector ?? '',
      destination: c.attrs.destination ?? '',
      eventType: c.attrs.eventType ?? 'touchUpInside',
    }));

  const subviewsWrap = elem.children.find((c) => c.tag === 'subviews');
  const directSubviews = (subviewsWrap?.children ?? [])
    .filter((c) => SUPPORTED_VIEW_TAGS.has(c.tag))
    .map(parseViewNode);
  // Also collect cell content views (`tableViewCellContentView` / `collectionViewCellContentView`)
  // and `prototypes`/`cells` definitions.
  const nestedCellViews: IbViewNode[] = [];
  for (const child of elem.children) {
    if (
      child.tag === 'tableViewCellContentView' ||
      child.tag === 'collectionViewCellContentView'
    ) {
      const innerSubs = child.children.find((c) => c.tag === 'subviews');
      for (const s of innerSubs?.children ?? []) {
        if (SUPPORTED_VIEW_TAGS.has(s.tag)) nestedCellViews.push(parseViewNode(s));
      }
    } else if (child.tag === 'prototypes' || child.tag === 'cells') {
      for (const cell of child.children) {
        if (SUPPORTED_VIEW_TAGS.has(cell.tag)) nestedCellViews.push(parseViewNode(cell));
      }
    }
  }
  const subviews = [...directSubviews, ...nestedCellViews];
  const traitVariations = parseTraitVariations(elem);

  const parsedSpacing = parseOptionalFiniteNumber(elem.attrs.spacing);
  const parsedNumberOfPages = parseOptionalFiniteNumber(elem.attrs.numberOfPages);
  const parsedCurrentPage = parseOptionalFiniteNumber(elem.attrs.currentPage);
  const parsedFontSize = parseOptionalFiniteNumber(fontEl?.attrs.pointSize);

  return {
    id: elem.attrs.id ?? `ib-${elem.tag}`,
    tag: elem.tag,
    customClass: elem.attrs.customClass,
    ...(elem.attrs.reuseIdentifier ? { reuseIdentifier: elem.attrs.reuseIdentifier } : {}),
    text: elem.attrs.text,
    title: stateNormal?.attrs.title ?? btnConfig?.attrs.title ?? elem.attrs.title,
    placeholder: elem.attrs.placeholder,
    image: elem.attrs.image,
    axis: elem.attrs.axis === 'horizontal' ? 'horizontal' : elem.attrs.axis === 'vertical' ? 'vertical' : undefined,
    spacing: parsedSpacing,
    ...(parsedNumberOfPages !== undefined ? { numberOfPages: parsedNumberOfPages } : {}),
    ...(parsedCurrentPage !== undefined ? { currentPage: parsedCurrentPage } : {}),
    ...(elem.attrs.datePickerMode ? { datePickerMode: elem.attrs.datePickerMode } : {}),
    rect,
    colors,
    fontSize: parsedFontSize,
    fontWeight: fontEl?.attrs.weight ?? (fontEl?.attrs.type === 'boldSystem' ? 'bold' : undefined),
    ...(safeAreaGuide?.attrs.id ? { safeAreaLayoutGuideId: safeAreaGuide.attrs.id } : {}),
    constraints,
    outlets,
    actions,
    ...(traitVariations.length > 0 ? { traitVariations } : {}),
    subviews,
  };
}

export function parseInterfaceBuilderXml(
  xmlText: string,
  filePath = 'Main.storyboard'
): ParsedInterfaceBuilderDoc {
  const docEl = parseXmlDom(xmlText, filePath);
  if (!docEl || docEl.tag !== 'document') {
    throw new InterfaceBuilderCompileError(filePath, docEl?.tag ?? 'EOF', 'Missing root <document> element');
  }

  validateSupportedTags(docEl, filePath);

  const isStoryboard =
    filePath.toLowerCase().endsWith('.storyboard') ||
    docEl.children.some((c) => c.tag === 'scenes');
  const launchScreen =
    docEl.attrs.launchScreen === 'YES' ||
    path.basename(filePath).toLowerCase().includes('launchscreen');
  const initialViewControllerId = docEl.attrs.initialViewController ?? null;

  const controllers: IbViewController[] = [];
  const storyboardReferences: IbStoryboardReference[] = [];
  const topLevelViews: IbViewNode[] = [];

  if (isStoryboard) {
    const scenesEl = docEl.children.find((c) => c.tag === 'scenes');
    for (const scene of scenesEl?.children ?? []) {
      const objectsEl = scene.children.find((c) => c.tag === 'objects');
      for (const obj of objectsEl?.children ?? []) {
        if (obj.tag === 'storyboardReference' || obj.tag === 'viewControllerPlaceholder') {
          storyboardReferences.push({
            id: obj.attrs.id ?? `ref-${storyboardReferences.length}`,
            storyboardName: obj.attrs.storyboardName ?? '',
            ...(obj.attrs.referencedIdentifier
              ? { referencedIdentifier: obj.attrs.referencedIdentifier }
              : {}),
            ...(obj.attrs.bundleIdentifier ? { bundleIdentifier: obj.attrs.bundleIdentifier } : {}),
          });
          continue;
        }
        if (SUPPORTED_CONTROLLER_TAGS.has(obj.tag)) {
          const viewEl = obj.children.find((c) => SUPPORTED_VIEW_TAGS.has(c.tag));
          const connWrap = obj.children.find((c) => c.tag === 'connections');
          const outlets = (connWrap?.children ?? [])
            .filter((c) => c.tag === 'outlet')
            .map((c) => ({ property: c.attrs.property ?? '', destination: c.attrs.destination ?? '' }));
          const segues: IbSegue[] = (connWrap?.children ?? [])
            .filter((c) => c.tag === 'segue')
            .map((c) => ({
              id: c.attrs.id ?? '',
              identifier: c.attrs.identifier,
              kind: c.attrs.kind ?? 'show',
              ...(c.attrs.relationship ? { relationship: c.attrs.relationship } : {}),
              destination: c.attrs.destination ?? '',
              ...(c.attrs.customClass ? { customClass: c.attrs.customClass } : {}),
            }));
          const traitVariations = parseTraitVariations(obj);
          controllers.push({
            id: obj.attrs.id ?? `vc-${controllers.length}`,
            tag: obj.tag as IbViewController['tag'],
            customClass: obj.attrs.customClass,
            storyboardIdentifier: obj.attrs.storyboardIdentifier,
            title: obj.attrs.title,
            rootView: viewEl ? parseViewNode(viewEl) : null,
            outlets,
            segues,
            ...(traitVariations.length > 0 ? { traitVariations } : {}),
          });
        }
      }
    }
  } else {
    const objectsEl = docEl.children.find((c) => c.tag === 'objects');
    for (const obj of objectsEl?.children ?? []) {
      if (SUPPORTED_VIEW_TAGS.has(obj.tag)) {
        topLevelViews.push(parseViewNode(obj));
      }
    }
  }

  return {
    filePath,
    kind: isStoryboard ? 'storyboard' : 'xib',
    initialViewControllerId,
    launchScreen,
    controllers,
    ...(storyboardReferences.length > 0 ? { storyboardReferences } : {}),
    topLevelViews,
  };
}

function swiftIdent(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[0-9]/.test(cleaned) ? `v_${cleaned}` : cleaned || 'view';
}

function swiftColorExpr(color: IbColor): string {
  if (color.systemColor) {
    const map: Record<string, string> = {
      systemBackgroundColor: 'UIColor.systemBackground',
      secondarySystemBackgroundColor: 'UIColor.secondarySystemBackground',
      labelColor: 'UIColor.label',
      secondaryLabelColor: 'UIColor.secondaryLabel',
      systemBlueColor: 'UIColor.systemBlue',
      systemRedColor: 'UIColor.systemRed',
      systemGreenColor: 'UIColor.systemGreen',
      systemGrayColor: 'UIColor.systemGray',
    };
    return map[color.systemColor] ?? 'UIColor.systemBackground';
  }
  const r = color.red !== undefined && Number.isFinite(color.red) ? color.red : 0;
  const g = color.green !== undefined && Number.isFinite(color.green) ? color.green : 0;
  const b = color.blue !== undefined && Number.isFinite(color.blue) ? color.blue : 0;
  const a = color.alpha !== undefined && Number.isFinite(color.alpha) ? color.alpha : 1;
  return `UIColor(red: ${r}, green: ${g}, blue: ${b}, alpha: ${a})`;
}

function uikitClassForTag(node: IbViewNode): string {
  if (node.customClass) return node.customClass;
  const map: Record<string, string> = {
    view: 'UIView',
    label: 'UILabel',
    button: 'UIButton',
    imageView: 'UIImageView',
    textField: 'UITextField',
    textView: 'UITextView',
    stackView: 'UIStackView',
    scrollView: 'UIScrollView',
    tableView: 'UITableView',
    tableViewCell: 'UITableViewCell',
    collectionView: 'UICollectionView',
    collectionViewCell: 'UICollectionViewCell',
    collectionReusableView: 'UICollectionReusableView',
    switch: 'UISwitch',
    slider: 'UISlider',
    progressView: 'UIProgressView',
    activityIndicatorView: 'UIActivityIndicatorView',
    mapView: 'MKMapView',
    MKMapView: 'MKMapView',
    wkWebView: 'WKWebView',
    WKWebView: 'WKWebView',
    datePicker: 'UIView',
    pickerView: 'UIView',
    pageControl: 'UIView',
    containerView: 'UIView',
  };
  return map[node.tag] ?? 'UIView';
}

function collectRequiredImports(node: IbViewNode | null, imports: Set<string>): void {
  if (!node) return;
  if (node.tag === 'mapView' || node.tag === 'MKMapView') imports.add('MapKit');
  if (node.tag === 'wkWebView' || node.tag === 'WKWebView') imports.add('WebKit');
  for (const sub of node.subviews) collectRequiredImports(sub, imports);
}

function emitSwiftViewTree(
  node: IbViewNode,
  varById: Map<string, string>,
  lines: string[],
  parentVar: string | null,
  parentTag: string | null = null,
  indent = '    '
): string {
  const varName = `ib_${swiftIdent(node.id)}`;
  varById.set(node.id, varName);
  if (node.safeAreaLayoutGuideId) {
    varById.set(node.safeAreaLayoutGuideId, varName);
  }
  const cls = uikitClassForTag(node);
  const frameExpr = node.rect
    ? `CGRect(x: ${Number.isFinite(node.rect.x) ? node.rect.x : 0}, y: ${Number.isFinite(node.rect.y) ? node.rect.y : 0}, width: ${Number.isFinite(node.rect.width) ? node.rect.width : 0}, height: ${Number.isFinite(node.rect.height) ? node.rect.height : 0})`
    : '.zero';
  if (cls === 'UICollectionView' && !node.customClass) {
    lines.push(`${indent}let ${varName} = UICollectionView(frame: ${frameExpr}, collectionViewLayout: UICollectionViewFlowLayout())`);
  } else {
    lines.push(`${indent}let ${varName} = ${cls}(frame: ${frameExpr})`);
  }
  lines.push(`${indent}${varName}.translatesAutoresizingMaskIntoConstraints = ${node.constraints.length > 0 ? 'false' : 'true'}`);

  if (node.text !== undefined && (node.tag === 'label' || node.tag === 'textField' || node.tag === 'textView')) {
    lines.push(`${indent}${varName}.text = ${JSON.stringify(node.text)}`);
  }
  if (node.title !== undefined && node.tag === 'button') {
    lines.push(`${indent}${varName}.setTitle(${JSON.stringify(node.title)}, for: .normal)`);
  }
  if (node.placeholder !== undefined && node.tag === 'textField') {
    lines.push(`${indent}${varName}.placeholder = ${JSON.stringify(node.placeholder)}`);
  }
  if (node.fontSize !== undefined && Number.isFinite(node.fontSize) && node.fontSize > 0 && (node.tag === 'label' || node.tag === 'textField')) {
    const weightExpr = node.fontWeight === 'bold' ? ', weight: .bold' : '';
    lines.push(`${indent}${varName}.font = UIFont.systemFont(ofSize: ${node.fontSize}${weightExpr})`);
  }
  for (const col of node.colors) {
    if (col.key === 'backgroundColor') {
      lines.push(`${indent}${varName}.backgroundColor = ${swiftColorExpr(col)}`);
    } else if (col.key === 'textColor' && (node.tag === 'label' || node.tag === 'textField')) {
      lines.push(`${indent}${varName}.textColor = ${swiftColorExpr(col)}`);
    }
  }
  if (node.tag === 'datePicker' && node.datePickerMode) {
    lines.push(`${indent}// IBDatePicker mode: ${node.datePickerMode}`);
  }
  if (node.tag === 'pageControl' && node.numberOfPages !== undefined) {
    lines.push(`${indent}// IBPageControl pages: ${node.numberOfPages}, current: ${node.currentPage ?? 0}`);
  }
  if (node.reuseIdentifier) {
    lines.push(`${indent}// IBReuseIdentifier: ${node.reuseIdentifier}`);
  }
  for (const v of node.traitVariations ?? []) {
    lines.push(`${indent}// IBTraitVariation(${v.key}): include=[${v.includedIds.join(',')}] exclude=[${v.excludedIds.join(',')}]`);
  }
  if (parentVar) {
    lines.push(`${indent}${parentVar}.addSubview(${varName})`);
  }

  for (const sub of node.subviews) {
    emitSwiftViewTree(sub, varById, lines, varName, node.tag, indent);
  }

  const validAnchorAttrs = new Set([
    'top',
    'bottom',
    'leading',
    'trailing',
    'left',
    'right',
    'width',
    'height',
    'centerX',
    'centerY',
  ]);
  for (const c of node.constraints) {
    const lhs = c.firstItem ? varById.get(c.firstItem) : varName;
    if (!lhs || !validAnchorAttrs.has(c.firstAttribute)) continue;
    const relMethod =
      c.relation === 'greaterThanOrEqual'
        ? 'greaterThanOrEqualTo'
        : c.relation === 'lessThanOrEqual'
          ? 'lessThanOrEqualTo'
          : 'equalTo';
    const constMethod =
      c.relation === 'greaterThanOrEqual'
        ? 'greaterThanOrEqualToConstant'
        : c.relation === 'lessThanOrEqual'
          ? 'lessThanOrEqualToConstant'
          : 'equalToConstant';
    if (!c.secondItem && (c.firstAttribute === 'width' || c.firstAttribute === 'height')) {
      lines.push(
        `${indent}${lhs}.${c.firstAttribute}Anchor.constraint(${constMethod}: ${c.constant}).isActive = true`
      );
    } else if (c.secondItem && c.secondAttribute && validAnchorAttrs.has(c.secondAttribute)) {
      const rhs = varById.get(c.secondItem);
      if (!rhs) continue;
      if ((c.firstAttribute === 'width' || c.firstAttribute === 'height') && c.multiplier !== 1) {
        lines.push(
          `${indent}${lhs}.${c.firstAttribute}Anchor.constraint(${relMethod}: ${rhs}.${c.secondAttribute}Anchor, multiplier: ${c.multiplier}, constant: ${c.constant}).isActive = true`
        );
      } else {
        lines.push(
          `${indent}${lhs}.${c.firstAttribute}Anchor.constraint(${relMethod}: ${rhs}.${c.secondAttribute}Anchor, constant: ${c.constant}).isActive = true`
        );
      }
    }
  }

  return varName;
}

/**
 * Generates clean-room Swift `UIKit` builder code for a parsed `.storyboard` or `.xib`.
 */
export function compileInterfaceBuilderToSwift(doc: ParsedInterfaceBuilderDoc): string {
  const baseName = swiftIdent(path.basename(doc.filePath, path.extname(doc.filePath)));
  const extraImports = new Set<string>();
  for (const vc of doc.controllers) collectRequiredImports(vc.rootView, extraImports);
  for (const v of doc.topLevelViews) collectRequiredImports(v, extraImports);

  const lines: string[] = [
    `// Generated by OpenPeach Interface Builder Compiler from ${path.basename(doc.filePath)}`,
    'import UIKit',
    ...Array.from(extraImports).sort().map((mod) => `import ${mod}`),
    '',
    `public enum OpenPeachIB_${baseName} {`,
  ];

  if (doc.kind === 'storyboard') {
    for (const ref of doc.storyboardReferences ?? []) {
      lines.push(
        `  // IBStoryboardReference: ${ref.id} -> ${ref.storyboardName}${ref.referencedIdentifier ? `#${ref.referencedIdentifier}` : ''}`
      );
    }
    for (const vc of doc.controllers) {
      const fnName = `instantiate_${swiftIdent(vc.storyboardIdentifier ?? vc.customClass ?? vc.id)}`;
      const vcClass =
        vc.customClass ?? (vc.tag === 'navigationController' ? 'UINavigationController' : 'UIViewController');
      lines.push(`  @MainActor public static func ${fnName}() -> ${vcClass} {`);
      lines.push(`    let controller = ${vcClass}()`);
      if (vc.title) lines.push(`    controller.title = ${JSON.stringify(vc.title)}`);
      const varById = new Map<string, string>();
      if (vc.rootView) {
        const rootVar = emitSwiftViewTree(vc.rootView, varById, lines, null, null, '    ');
        lines.push(`    controller.view = ${rootVar}`);
      }
      for (const outlet of vc.outlets) {
        const targetVar = varById.get(outlet.destination);
        if (targetVar && outlet.property) {
          lines.push(`    // IBOutlet: ${outlet.property} -> ${targetVar}`);
        }
      }
      for (const segue of vc.segues) {
        lines.push(
          `    // IBSegue: ${segue.identifier ?? segue.id} (${segue.kind}${segue.relationship ? `/${segue.relationship}` : ''} -> ${segue.destination})`
        );
      }
      for (const variation of vc.traitVariations ?? []) {
        lines.push(`    // IBTraitVariation(${variation.key})`);
      }
      lines.push('    return controller');
      lines.push('  }');
      lines.push('');
    }
    const initial =
      doc.controllers.find((c) => c.id === doc.initialViewControllerId) ?? doc.controllers[0];
    if (initial) {
      const fnName = `instantiate_${swiftIdent(initial.storyboardIdentifier ?? initial.customClass ?? initial.id)}`;
      lines.push('  @MainActor public static func instantiateInitialViewController() -> UIViewController {');
      lines.push(`    return ${fnName}()`);
      lines.push('  }');
    }
  } else {
    doc.topLevelViews.forEach((view, idx) => {
      const varById = new Map<string, string>();
      lines.push(`  @MainActor public static func instantiateView_${idx}() -> UIView {`);
      const rootVar = emitSwiftViewTree(view, varById, lines, null, null, '    ');
      lines.push(`    return ${rootVar}`);
      lines.push('  }');
    });
  }

  lines.push('}');
  lines.push('');
  return lines.join('\n');
}

export function compileInterfaceBuilderFile(filePath: string): {
  doc: ParsedInterfaceBuilderDoc;
  swiftSource: string;
} {
  const abs = path.resolve(filePath);
  const xml = fs.readFileSync(abs, 'utf8');
  const doc = parseInterfaceBuilderXml(xml, abs);
  return { doc, swiftSource: compileInterfaceBuilderToSwift(doc) };
}
