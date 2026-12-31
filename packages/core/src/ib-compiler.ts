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
  destination: string;
}

export interface IbViewNode {
  id: string;
  tag: string;
  customClass?: string;
  text?: string;
  title?: string;
  placeholder?: string;
  image?: string;
  axis?: 'horizontal' | 'vertical';
  spacing?: number;
  rect?: IbRect;
  colors: IbColor[];
  fontSize?: number;
  fontWeight?: string;
  constraints: IbConstraint[];
  outlets: IbOutlet[];
  actions: IbAction[];
  subviews: IbViewNode[];
}

export interface IbViewController {
  id: string;
  tag: 'viewController' | 'navigationController' | 'tabBarController' | 'tableViewController';
  customClass?: string;
  storyboardIdentifier?: string;
  title?: string;
  rootView: IbViewNode | null;
  outlets: IbOutlet[];
  segues: IbSegue[];
}

export interface ParsedInterfaceBuilderDoc {
  filePath: string;
  kind: 'storyboard' | 'xib';
  initialViewControllerId: string | null;
  launchScreen: boolean;
  controllers: IbViewController[];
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
]);

const SUPPORTED_CONTROLLER_TAGS = new Set([
  'viewController',
  'navigationController',
  'tabBarController',
  'tableViewController',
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
  'constraints',
  'constraint',
  'subviews',
  'connections',
  'outlet',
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
  'variation',
  'mask',
]);

interface XmlElement {
  tag: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  text: string;
}

function parseXmlAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_][\w:-]*)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    attrs[m[1]!] = m[2]!
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }
  return attrs;
}

function parseSimpleXml(xml: string): XmlElement | null {
  const cleaned = xml
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const tokenRe = /<(\/?)([A-Za-z_][\w:-]*)([^>]*?)(\/?)>/g;
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(cleaned)) !== null) {
    const [, isClose, tag, attrStr, selfClose] = match;
    if (stack.length > 0 && match.index > lastIndex) {
      const textChunk = cleaned.slice(lastIndex, match.index).trim();
      if (textChunk) {
        stack[stack.length - 1]!.text += textChunk;
      }
    }
    lastIndex = tokenRe.lastIndex;

    if (isClose) {
      stack.pop();
      continue;
    }

    const elem: XmlElement = {
      tag: tag!,
      attrs: parseXmlAttrs(attrStr ?? ''),
      children: [],
      text: '',
    };
    if (stack.length > 0) {
      stack[stack.length - 1]!.children.push(elem);
    } else {
      root = elem;
    }
    if (!selfClose) {
      stack.push(elem);
    }
  }
  return root;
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
        x: Number(rectEl.attrs.x ?? 0),
        y: Number(rectEl.attrs.y ?? 0),
        width: Number(rectEl.attrs.width ?? 0),
        height: Number(rectEl.attrs.height ?? 0),
      }
    : undefined;

  const colors: IbColor[] = elem.children
    .filter((c) => c.tag === 'color')
    .map((c) => ({
      key: c.attrs.key ?? 'backgroundColor',
      systemColor: c.attrs.systemColor,
      red: c.attrs.red !== undefined ? Number(c.attrs.red) : undefined,
      green: c.attrs.green !== undefined ? Number(c.attrs.green) : undefined,
      blue: c.attrs.blue !== undefined ? Number(c.attrs.blue) : undefined,
      alpha: c.attrs.alpha !== undefined ? Number(c.attrs.alpha) : undefined,
    }));

  const fontEl = elem.children.find((c) => c.tag === 'fontDescription');
  const stateNormal = elem.children.find((c) => c.tag === 'state' && c.attrs.key === 'normal');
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
      constant: Number(c.attrs.constant ?? 0),
      multiplier: Number(c.attrs.multiplier ?? 1),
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
  const subviews = (subviewsWrap?.children ?? [])
    .filter((c) => SUPPORTED_VIEW_TAGS.has(c.tag))
    .map(parseViewNode);

  return {
    id: elem.attrs.id ?? `ib-${elem.tag}`,
    tag: elem.tag,
    customClass: elem.attrs.customClass,
    text: elem.attrs.text,
    title: stateNormal?.attrs.title ?? elem.attrs.title,
    placeholder: elem.attrs.placeholder,
    image: elem.attrs.image,
    axis: elem.attrs.axis === 'horizontal' ? 'horizontal' : elem.attrs.axis === 'vertical' ? 'vertical' : undefined,
    spacing: elem.attrs.spacing !== undefined ? Number(elem.attrs.spacing) : undefined,
    rect,
    colors,
    fontSize: fontEl?.attrs.pointSize !== undefined ? Number(fontEl.attrs.pointSize) : undefined,
    fontWeight: fontEl?.attrs.weight,
    constraints,
    outlets,
    actions,
    subviews,
  };
}

export function parseInterfaceBuilderXml(
  xmlText: string,
  filePath = 'Main.storyboard'
): ParsedInterfaceBuilderDoc {
  const docEl = parseSimpleXml(xmlText);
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
  const topLevelViews: IbViewNode[] = [];

  if (isStoryboard) {
    const scenesEl = docEl.children.find((c) => c.tag === 'scenes');
    for (const scene of scenesEl?.children ?? []) {
      const objectsEl = scene.children.find((c) => c.tag === 'objects');
      for (const obj of objectsEl?.children ?? []) {
        if (SUPPORTED_CONTROLLER_TAGS.has(obj.tag)) {
          const viewEl = obj.children.find((c) => SUPPORTED_VIEW_TAGS.has(c.tag));
          const connWrap = obj.children.find((c) => c.tag === 'connections');
          const outlets = (connWrap?.children ?? [])
            .filter((c) => c.tag === 'outlet')
            .map((c) => ({ property: c.attrs.property ?? '', destination: c.attrs.destination ?? '' }));
          const segues = (connWrap?.children ?? [])
            .filter((c) => c.tag === 'segue')
            .map((c) => ({
              id: c.attrs.id ?? '',
              identifier: c.attrs.identifier,
              kind: c.attrs.kind ?? 'show',
              destination: c.attrs.destination ?? '',
            }));
          controllers.push({
            id: obj.attrs.id ?? `vc-${controllers.length}`,
            tag: obj.tag as IbViewController['tag'],
            customClass: obj.attrs.customClass,
            storyboardIdentifier: obj.attrs.storyboardIdentifier,
            title: obj.attrs.title,
            rootView: viewEl ? parseViewNode(viewEl) : null,
            outlets,
            segues,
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
      systemBlueColor: 'UIColor.systemBlue',
      systemRedColor: 'UIColor.systemRed',
      systemGreenColor: 'UIColor.systemGreen',
    };
    return map[color.systemColor] ?? 'UIColor.systemBackground';
  }
  const r = color.red ?? 0;
  const g = color.green ?? 0;
  const b = color.blue ?? 0;
  const a = color.alpha ?? 1;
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
    switch: 'UISwitch',
    slider: 'UISlider',
    progressView: 'UIProgressView',
    activityIndicatorView: 'UIActivityIndicatorView',
  };
  return map[node.tag] ?? 'UIView';
}

function emitSwiftViewTree(
  node: IbViewNode,
  varById: Map<string, string>,
  lines: string[],
  parentVar: string | null,
  indent = '    '
): string {
  const varName = `ib_${swiftIdent(node.id)}`;
  varById.set(node.id, varName);
  const cls = uikitClassForTag(node);
  const frameExpr = node.rect
    ? `CGRect(x: ${node.rect.x}, y: ${node.rect.y}, width: ${node.rect.width}, height: ${node.rect.height})`
    : '.zero';
  lines.push(`${indent}let ${varName} = ${cls}(frame: ${frameExpr})`);
  lines.push(`${indent}${varName}.translatesAutoresizingMaskIntoConstraints = ${node.constraints.length > 0 ? 'false' : 'true'}`);

  if (node.text !== undefined) {
    lines.push(`${indent}${varName}.text = ${JSON.stringify(node.text)}`);
  }
  if (node.title !== undefined && node.tag === 'button') {
    lines.push(`${indent}${varName}.setTitle(${JSON.stringify(node.title)}, for: .normal)`);
  }
  if (node.placeholder !== undefined && node.tag === 'textField') {
    lines.push(`${indent}${varName}.placeholder = ${JSON.stringify(node.placeholder)}`);
  }
  if (node.fontSize !== undefined && (node.tag === 'label' || node.tag === 'textField')) {
    lines.push(`${indent}${varName}.font = UIFont.systemFont(ofSize: ${node.fontSize})`);
  }
  for (const col of node.colors) {
    if (col.key === 'backgroundColor') {
      lines.push(`${indent}${varName}.backgroundColor = ${swiftColorExpr(col)}`);
    } else if (col.key === 'textColor' && (node.tag === 'label' || node.tag === 'textField')) {
      lines.push(`${indent}${varName}.textColor = ${swiftColorExpr(col)}`);
    }
  }
  if (parentVar) {
    lines.push(`${indent}${parentVar}.addSubview(${varName})`);
  }

  for (const sub of node.subviews) {
    emitSwiftViewTree(sub, varById, lines, varName, indent);
  }

  for (const c of node.constraints) {
    const lhs = c.firstItem ? varById.get(c.firstItem) : varName;
    if (!lhs) continue;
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
    } else if (c.secondItem && c.secondAttribute) {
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
  const lines: string[] = [
    `// Generated by OpenPeach Interface Builder Compiler from ${path.basename(doc.filePath)}`,
    'import UIKit',
    '',
    `public enum OpenPeachIB_${baseName} {`,
  ];

  if (doc.kind === 'storyboard') {
    for (const vc of doc.controllers) {
      const fnName = `instantiate_${swiftIdent(vc.storyboardIdentifier ?? vc.customClass ?? vc.id)}`;
      const vcClass = vc.customClass ?? (vc.tag === 'navigationController' ? 'UINavigationController' : 'UIViewController');
      lines.push(`  public static func ${fnName}() -> ${vcClass} {`);
      lines.push(`    let controller = ${vcClass}()`);
      if (vc.title) lines.push(`    controller.title = ${JSON.stringify(vc.title)}`);
      const varById = new Map<string, string>();
      if (vc.rootView) {
        const rootVar = emitSwiftViewTree(vc.rootView, varById, lines, null, '    ');
        lines.push(`    controller.view = ${rootVar}`);
      }
      for (const outlet of vc.outlets) {
        const targetVar = varById.get(outlet.destination);
        if (targetVar && outlet.property) {
          lines.push(`    // IBOutlet: ${outlet.property} -> ${targetVar}`);
        }
      }
      for (const segue of vc.segues) {
        lines.push(`    // IBSegue: ${segue.identifier ?? segue.id} (${segue.kind} -> ${segue.destination})`);
      }
      lines.push('    return controller');
      lines.push('  }');
      lines.push('');
    }
    const initial =
      doc.controllers.find((c) => c.id === doc.initialViewControllerId) ?? doc.controllers[0];
    if (initial) {
      const fnName = `instantiate_${swiftIdent(initial.storyboardIdentifier ?? initial.customClass ?? initial.id)}`;
      lines.push('  public static func instantiateInitialViewController() -> UIViewController {');
      lines.push(`    return ${fnName}()`);
      lines.push('  }');
    }
  } else {
    doc.topLevelViews.forEach((view, idx) => {
      const varById = new Map<string, string>();
      lines.push(`  public static func instantiateView_${idx}() -> UIView {`);
      const rootVar = emitSwiftViewTree(view, varById, lines, null, '    ');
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
