/** Where an app's web views show in the page: a frame per web view, with the app's drawing below and above it. */

import { parseColorRGBA } from '../../core/src/color.ts';
import type { AccessibilityNode, AffineMatrix2D, LayoutNode, Rect } from '../../core/src/scene.ts';
import { SceneDeltaEncoder } from './scene-delta.ts';
import { captureCompositor, onCapture, type PageCompositor } from './served-page.ts';
import type { FramePicture, FrameText, TouchPhase } from './web-view-agent.ts';
import { boxAround, findWebViews, IDENTITY, mapPoint, outlineOf, overlaps, partScene, type PlacedWebView, type WebViewGeometry } from './web-view-scene.ts';

/** `place` of the web view protocol (swift/OpenPeachSDK/Sources/WebKit/WebViewHost.swift). */
export interface WebViewPlace extends Rect {
  clip: Rect;
  alpha: number;
  hidden: boolean;
  radius: number;
  opaque: boolean;
  /** The web view's layer id in the commits. */
  layer: number;
}

/** A web view's page in the frame around it, which holds the page to where it may go. */
export interface PageFrame {
  element: HTMLIFrameElement;
  /** For a page the browser loads itself: whether it came, once that is known. */
  shown: Promise<boolean>;
}

/** What the frame around a page the browser loads itself runs, to tell the host how that went. */
function watchSite(): void {
  const say = (openPeachSite: boolean) => parent.postMessage({ openPeachSite }, '*');
  addEventListener('securitypolicyviolation', () => say(false));
  // WebKit reports a refused redirect right after the load of the empty page in its place.
  document.querySelector('iframe')!.addEventListener('load', () => setTimeout(say, 0, true));
}

const attributeText = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

/** How a page wants to be laid out, from its `<meta name="viewport">`. */
export interface PageViewport {
  width: number | 'device' | null;
  scale: number | null;
}

interface Shown {
  place: WebViewPlace;
  /** From the drawing once that has the web view, else from `place`; null while the web view is nowhere to be seen. */
  geometry: WebViewGeometry | null;
  isDrawn: boolean;
  /** As large as the screen, and cut to what the layers around the web view let show. */
  window: HTMLElement;
  /** The web view itself. */
  body: HTMLElement;
  frame: HTMLIFrameElement | null;
  viewport: PageViewport;
}

interface Glass {
  rect: Rect;
  radius: number;
  sigma: number;
  saturation: number;
}

interface Above {
  root: HTMLElement;
  /** Takes the touches where the app's drawing covers a page below it. */
  shield: HTMLElement;
  outline: string;
  worker: Worker;
  sceneDelta: SceneDeltaEncoder;
  glass: Glass[];
}

export interface StageOptions {
  /** The canvas the compositor draws the app on. */
  canvas: HTMLCanvasElement;
  size: { width: number; height: number };
  compositor: PageCompositor;
  /** Images the app's drawing names by id. */
  images: ReadonlyMap<number, Uint8Array>;
  picture(view: number): Promise<FramePicture | null>;
}

const SANDBOX = 'allow-scripts allow-forms allow-modals';
const FEATURES = 'autoplay; fullscreen; accelerometer; gyroscope; clipboard-write';

/**
 * Sets the pointers sent on to the canvas apart from the browser's own, because the page captures a
 * pointer it is told of, and capturing the real one would take it from the frame.
 */
const POINTER_OFFSET = 1000;
const POINTER_EVENTS: Record<TouchPhase, string> = { down: 'pointerdown', move: 'pointermove', up: 'pointerup', cancel: 'pointercancel' };

/** What paintLiquidGlassSkia of compositor-worker.js does to the ground below a glass node. */
function glassOf(node: LayoutNode): Glass | null {
  const { glassEffect } = node;
  if (!glassEffect) return null;
  const style = node.style ?? {};
  const sigma = style.backdropBlurSigma ?? Math.max(1.5, (glassEffect.blurRadius ?? 20) * 0.5);
  if (!(sigma > 0)) return null;
  const specular = style.glassSpecularOpacity ?? 0;
  const tint = style.backdropTint ?? glassEffect.tintColor;
  const [red, green, blue, alpha] = parseColorRGBA(tint ?? 'transparent');
  const isColored = Math.max(red, green, blue) - Math.min(red, green, blue) > 0.15;
  const isVibrant = specular === 0 && Math.min(red, green, blue) >= 0.95 && alpha > 0 && alpha <= 0.25;
  const saturation = isVibrant ? 1.1 : specular >= 0.35 && !isColored ? 1.8 : specular === 0 && sigma >= 20 ? 1.5 : 1;
  return { rect: node.presentationRect, radius: style.borderRadius ?? 0, sigma, saturation };
}

/** What a web view's own report says of its place: enough until the drawing has it. */
function geometryOf({ x, y, width, height, clip, alpha, hidden, radius }: WebViewPlace): WebViewGeometry | null {
  if (hidden || clip.width <= 0 || clip.height <= 0) return null;
  const rect = { x, y, width, height };
  const clips = [outlineOf(clip, IDENTITY), ...(radius > 0 ? [outlineOf(rect, IDENTITY, radius)] : [])];
  return { rect, matrix: IDENTITY, alpha, clips, seen: clip };
}

/** The matrix that lays the page's own coordinates on the screen. */
const pageMatrix = ({ rect, matrix: [a, b, c, d, e, f] }: WebViewGeometry, zoom = 1): AffineMatrix2D => {
  const [x, y] = mapPoint([a, b, c, d, e, f], rect.x, rect.y);
  return [a * zoom, b * zoom, x, d * zoom, e * zoom, y];
};
/** The same matrix in the order the browser writes one. */
const cssMatrix = ([a, b, c, d, e, f]: AffineMatrix2D): [number, number, number, number, number, number] => [a, d, b, e, c, f];

const SVG = 'http://www.w3.org/2000/svg';

function setBox(element: HTMLElement, { x, y, width, height }: Rect): void {
  Object.assign(element.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
}

export class WebViewStage {
  private readonly root = document.createElement('div');
  /** The outlines of web views that more than one of them cuts, for the browser to take together. */
  private readonly outlines = document.createElementNS(SVG, 'svg');
  /** The pointers whose touches began in what shows of a page. */
  private readonly touching = new Set<string>();
  private readonly pathTester = document.createElement('canvas').getContext('2d')!;
  private readonly shown = new Map<number, Shown>();
  private readonly aboves = new Map<number, Above>();
  private readonly resized: ResizeObserver;
  private readonly stopCaptures: () => void;
  private size: { width: number; height: number };
  private order: number[] = [];

  constructor(private readonly options: StageOptions) {
    const { canvas } = options;
    this.size = options.size;
    this.root.dataset['openpeach'] = 'web-views';
    Object.assign(this.root.style, { position: 'absolute', transformOrigin: '0 0', overflow: 'hidden', pointerEvents: 'none', zIndex: '0' });
    this.outlines.style.cssText = 'position:absolute;width:0;height:0';
    this.root.append(this.outlines);
    canvas.after(this.root);
    this.resized = new ResizeObserver(() => this.align());
    this.resized.observe(canvas);
    this.align();
    this.stopCaptures = onCapture((picture) => this.capture(picture));
  }

  close(): void {
    this.resized.disconnect();
    this.stopCaptures();
    for (const { worker, sceneDelta } of this.aboves.values()) {
      sceneDelta.reset();
      worker.terminate();
    }
    this.aboves.clear();
    this.root.remove();
  }

  setVisible(visible: boolean): void {
    this.root.style.display = visible ? '' : 'none';
  }

  setSize(width: number, height: number): void {
    this.size = { width, height };
    for (const { worker, sceneDelta } of this.aboves.values()) {
      sceneDelta.reset();
      worker.postMessage({ type: 'resize', width, height, dpr: devicePixelRatio });
    }
    this.align();
  }

  /** Pages follow the app's appearance, as `prefers-color-scheme` of a frame is that of the element around it. */
  setColorScheme(scheme: 'light' | 'dark'): void {
    this.root.style.colorScheme = scheme;
  }

  private align(): void {
    const { canvas } = this.options;
    const { width, height } = this.size;
    setBox(this.root, { x: canvas.offsetLeft, y: canvas.offsetTop, width, height });
    this.root.style.transform = `scale(${canvas.offsetWidth / width}, ${canvas.offsetHeight / height})`;
    this.root.style.borderRadius = getComputedStyle(canvas).borderRadius;
  }

  private makeShield(): HTMLElement {
    const shield = document.createElement('div');
    shield.style.cssText = 'position:absolute;inset:0;pointer-events:auto;touch-action:none';
    for (const [phase, name] of Object.entries(POINTER_EVENTS)) {
      shield.addEventListener(name, (event) => {
        const pointer = event as PointerEvent;
        if (phase === 'down') shield.setPointerCapture(pointer.pointerId);
        this.send(phase as TouchPhase, pointer.pointerId, pointer.pointerType, pointer.clientX, pointer.clientY);
      });
    }
    shield.addEventListener('wheel', (event) => {
      event.preventDefault();
      this.options.canvas.dispatchEvent(new WheelEvent('wheel', event));
    });
    return shield;
  }

  // MARK: Web views

  place(view: number, place: WebViewPlace): void {
    let shown = this.shown.get(view);
    if (!shown) {
      const [window, body] = [document.createElement('div'), document.createElement('div')];
      window.style.cssText = 'position:absolute;inset:0';
      body.style.cssText = 'position:absolute;left:0;top:0;overflow:hidden;pointer-events:auto;transform-origin:0 0';
      window.append(body);
      shown = { place, geometry: null, isDrawn: false, window, body, frame: null, viewport: { width: 'device', scale: null } };
      this.shown.set(view, shown);
      this.root.append(window);
    }
    shown.place = place;
    shown.body.style.background = place.opaque ? 'Canvas' : 'transparent';
    if (!shown.isDrawn) this.lay(view, shown, geometryOf(place));
  }

  private lay(view: number, shown: Shown, geometry: WebViewGeometry | null): void {
    shown.geometry = geometry;
    const { window, body } = shown;
    window.style.display = geometry ? '' : 'none';
    if (!geometry) return;
    const { rect, alpha, clips } = geometry;
    window.style.opacity = String(alpha);
    window.style.clipPath = this.clipOf(view, clips);
    Object.assign(body.style, {
      width: `${rect.width}px`, height: `${rect.height}px`, transform: `matrix(${cssMatrix(pageMatrix(geometry)).join(',')})`,
    });
    this.fit(shown);
  }

  /** A `clip-path` that lets show what every one of `clips` does. */
  private clipOf(view: number, clips: readonly string[]): string {
    const name = `openpeach-web-view-${view}`;
    const old = [...this.outlines.children].filter(({ id }) => id.startsWith(`${name}-`));
    if (clips.length < 2) {
      old.forEach((element) => element.remove());
      return clips[0] === undefined ? '' : `path("${clips[0]}")`;
    }
    clips.forEach((clip, index) => {
      let element = old[index];
      if (!element) {
        element = document.createElementNS(SVG, 'clipPath');
        element.id = `${name}-${index}`;
        element.append(document.createElementNS(SVG, 'path'));
        this.outlines.append(element);
      }
      element.firstElementChild!.setAttribute('d', clip);
      if (index > 0) element.setAttribute('clip-path', `url(#${name}-${index - 1})`);
    });
    old.slice(clips.length).forEach((element) => element.remove());
    return `url(#${name}-${clips.length - 1})`;
  }

  remove(view: number): void {
    this.shown.get(view)?.window.remove();
    this.clipOf(view, []);
    this.shown.delete(view);
    this.dropAbove(view);
  }

  /** A frame for the web view's next page, which stays out of sight until `show`. */
  frame(view: number, content: { html: string } | { url: string }, policy: string): PageFrame {
    const frame = document.createElement('iframe');
    // No `allow-same-origin`: the page gets an origin of its own, away from OpenPeach's page and server.
    frame.setAttribute('sandbox', SANDBOX);
    frame.allow = FEATURES;
    frame.referrerPolicy = 'no-referrer';
    frame.style.cssText = 'position:absolute;left:0;top:0;border:0;transform-origin:0 0;visibility:hidden';
    const source = 'html' in content ? `srcdoc="${attributeText(content.html)}"` : `src="${attributeText(content.url)}"`;
    frame.srcdoc =
      `<!doctype html><meta http-equiv="Content-Security-Policy" content="${attributeText(policy)}"><meta name="color-scheme" content="light dark">` +
      '<style>html,body{margin:0;height:100%;background:transparent}iframe{display:block;border:0;width:100%;height:100%}</style>' +
      `<iframe sandbox="${SANDBOX}" allow="${FEATURES}" referrerpolicy="no-referrer" ${source}></iframe>` +
      ('html' in content ? '' : `<script>(${watchSite})()</script>`);
    const came = new Promise<boolean>((resolve) => {
      const onMessage = ({ source, data }: MessageEvent) => {
        const isThere = (data as { openPeachSite?: unknown } | null)?.openPeachSite;
        if (source !== frame.contentWindow || typeof isThere !== 'boolean') return;
        window.removeEventListener('message', onMessage);
        resolve(isThere);
      };
      if (!('html' in content)) window.addEventListener('message', onMessage);
    });
    const shown = this.shown.get(view);
    if (shown) {
      this.fit(shown, frame);
      shown.body.append(frame);
    }
    return { element: frame, shown: came };
  }

  show(view: number, frame: HTMLIFrameElement): void {
    const shown = this.shown.get(view);
    if (!shown) return;
    shown.frame?.remove();
    shown.frame = frame;
    shown.viewport = { width: 'device', scale: null };
    frame.style.visibility = '';
    this.fit(shown);
  }

  setViewport(view: number, viewport: PageViewport): void {
    const shown = this.shown.get(view);
    if (!shown) return;
    shown.viewport = viewport;
    this.fit(shown);
  }

  private zoomOf({ geometry, place, viewport }: Shown): { width: number; height: number; zoom: number } {
    const own = geometry?.rect ?? place;
    const { width, scale } = viewport;
    const zoom = scale ?? (typeof width === 'number' ? own.width / width : 1);
    const across = typeof width === 'number' ? width : own.width / zoom;
    return { width: width === 'device' ? Math.max(own.width, across) : across, height: own.height / zoom, zoom };
  }

  private fit(shown: Shown, frame = shown.frame): void {
    if (!frame) return;
    const { width, height, zoom } = this.zoomOf(shown);
    Object.assign(frame.style, { width: `${width}px`, height: `${height}px`, transform: zoom === 1 ? '' : `scale(${zoom})` });
  }

  /**
   * A touch in the page of a web view, for the app's own recognizers. A page is not believed about where
   * it was touched: a touch counts only if it began where the page itself is what lies on top.
   */
  touch(view: number, phase: TouchPhase, pointer: number, type: string, x: number, y: number): void {
    const shown = this.shown.get(view);
    const name = `${view} ${pointer}`;
    if (phase === 'down') {
      if (!shown?.geometry) return;
      const at = mapPoint(pageMatrix(shown.geometry, this.zoomOf(shown).zoom), x, y);
      if (!this.isOnTop(view, shown, at)) return;
      this.touching.add(name);
    } else if (!this.touching.has(name)) return;
    if (phase === 'up' || phase === 'cancel') this.touching.delete(name);
    const matrix = shown?.geometry ? pageMatrix(shown.geometry, this.zoomOf(shown).zoom) : IDENTITY;
    const [left, top] = mapPoint(matrix, x, y);
    const box = this.options.canvas.getBoundingClientRect();
    this.send(phase, pointer, type, box.x + (left * box.width) / this.size.width, box.y + (top * box.height) / this.size.height);
  }

  private isOnTop(view: number, { geometry }: Shown, [x, y]: [number, number]): boolean {
    const isIn = (outline: string) => this.pathTester.isPointInPath(new Path2D(outline), x, y);
    if (!geometry || !isIn(outlineOf(geometry.rect, geometry.matrix)) || !geometry.clips.every(isIn)) return false;
    return this.order.slice(this.order.indexOf(view)).every((other, index) => {
      const above = this.aboves.get(other);
      if (above && above.root.style.display !== 'none' && above.outline && isIn(above.outline)) return false;
      const page = this.shown.get(other)?.geometry;
      return index === 0 || !page || !isIn(outlineOf(page.rect, page.matrix)) || !page.clips.every(isIn);
    });
  }

  private send(phase: TouchPhase, pointer: number, pointerType: string, clientX: number, clientY: number): void {
    const isDown = phase === 'down' || phase === 'move';
    const init = { pointerId: pointer + POINTER_OFFSET, pointerType, clientX, clientY, bubbles: true, cancelable: true, buttons: isDown ? 1 : 0 };
    this.options.canvas.dispatchEvent(new PointerEvent(POINTER_EVENTS[phase], init));
  }

  /** The texts a page shows, as nodes of the app's accessibility tree. */
  accessibility(view: number, title: string, texts: readonly FrameText[]): AccessibilityNode | null {
    const shown = this.shown.get(view);
    if (!shown?.geometry) return null;
    const { rect: own, matrix, seen } = shown.geometry;
    const onScreen = pageMatrix(shown.geometry, this.zoomOf(shown).zoom);
    const round = (rect: Rect): Rect => ({
      x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height),
    });
    const children = texts.flatMap((text): AccessibilityNode[] => {
      const rect = boxAround(text, onScreen);
      if (!overlaps(rect, seen)) return [];
      return [{ type: 'Text', testID: null, role: text.role, label: text.text, bounds: round(rect), children: [] }];
    });
    return { type: 'WebView', testID: null, role: 'webview', label: title || null, bounds: round(boxAround(own, matrix)), children };
  }

  // MARK: Drawing above

  /** Shows what lies above a page on a canvas of its own, and returns the drawing without it. */
  part(scene: LayoutNode): LayoutNode {
    const found = findWebViews(scene, new Set([...this.shown.values()].map(({ place }) => `layer:${place.layer}`)));
    const placed: PlacedWebView[] = [];
    const numbers = new Map<string, number>();
    for (const [view, shown] of this.shown) {
      const key = `layer:${shown.place.layer}`;
      const geometry = found.get(key) ?? null;
      shown.isDrawn = true;
      this.lay(view, shown, geometry);
      if (!geometry) continue;
      placed.push({ key, seen: geometry.seen });
      numbers.set(key, view);
    }
    const { base, above, order } = partScene(scene, placed);
    this.order = order.map((key) => numbers.get(key)!);
    for (const [view, { root, shield }] of this.aboves) if (!this.order.includes(view)) root.style.display = shield.style.display = 'none';
    order.forEach((key, index) => {
      const view = numbers.get(key)!;
      const part = above.get(key);
      this.shown.get(view)!.window.style.zIndex = String(index * 3);
      const drawn = this.aboves.get(view) ?? (part && this.makeAbove(view));
      if (!drawn) return;
      const { root, shield, worker, sceneDelta } = drawn;
      root.style.display = part ? '' : 'none';
      shield.style.display = part && part.outline ? '' : 'none';
      if (!part) return;
      root.style.zIndex = String(index * 3 + 1);
      shield.style.zIndex = String(index * 3 + 2);
      if (part.outline) shield.style.clipPath = `path("${part.outline}")`;
      drawn.outline = part.outline;
      drawn.glass = part.painted.flatMap((node) => glassOf(node) ?? []);
      this.showGlass(drawn);
      worker.postMessage({ type: 'render', sceneDelta: sceneDelta.encode(part.scene), damageRects: [], frameNumber: 0 });
    });
    return base;
  }

  private makeAbove(view: number): Above {
    const { compositor, images } = this.options;
    const { width, height } = this.size;
    const root = document.createElement('div');
    const canvas = document.createElement('canvas');
    root.style.cssText = 'position:absolute;inset:0';
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    root.append(canvas);
    const shield = this.makeShield();
    this.root.append(root, shield);
    const worker = new Worker(compositor.url);
    const surface = canvas.transferControlToOffscreen();
    const { baseUrl, assets } = compositor;
    worker.postMessage({ type: 'init', canvas: surface, width, height, dpr: devicePixelRatio, baseUrl, assets, transparent: true }, [surface]);
    for (const [imageId, bytes] of images) worker.postMessage({ type: 'register_image', imageId, bytes });
    const above: Above = { root, shield, outline: '', worker, sceneDelta: new SceneDeltaEncoder(), glass: [] };
    this.aboves.set(view, above);
    return above;
  }

  private dropAbove(view: number): void {
    const above = this.aboves.get(view);
    above?.sceneDelta.reset();
    above?.worker.terminate();
    above?.root.remove();
    above?.shield.remove();
    this.aboves.delete(view);
  }

  /** The compositor blurs what it has drawn itself; what is below its canvas, the browser blurs. */
  private showGlass({ root, glass }: Above): void {
    const panes = [...root.children].filter((child): child is HTMLDivElement => child instanceof HTMLDivElement);
    glass.forEach(({ rect, radius, sigma, saturation }, index) => {
      const pane = panes[index] ?? root.insertBefore(document.createElement('div'), root.lastChild);
      pane.style.position = 'absolute';
      setBox(pane, rect);
      pane.style.borderRadius = `${radius}px`;
      pane.style.backdropFilter = `blur(${sigma}px) saturate(${saturation})`;
    });
    panes.slice(glass.length).forEach((pane) => pane.remove());
  }

  // MARK: Captures

  /** Adds the pages and what lies above them to a picture of the app's own canvas. */
  private async capture(picture: Blob): Promise<Blob> {
    const views = this.order.filter((view) => this.shown.get(view)?.frame);
    if (this.root.style.display === 'none' || views.length === 0) return picture;
    const base = await createImageBitmap(picture);
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [base.width, base.height];
    const context = canvas.getContext('2d')!;
    context.drawImage(base, 0, 0);
    const scale = base.width / this.size.width;
    context.scale(scale, scale);
    for (const view of views) {
      await this.capturePage(context, this.shown.get(view)!, await this.options.picture(view), scale);
      const above = this.aboves.get(view);
      if (!above || above.root.style.display === 'none') continue;
      for (const { rect, radius, sigma, saturation } of above.glass) {
        context.save();
        context.beginPath();
        context.roundRect(rect.x, rect.y, rect.width, rect.height, radius);
        context.clip();
        context.filter = `blur(${sigma * scale}px) saturate(${saturation})`;
        context.drawImage(canvas, 0, 0, this.size.width, this.size.height);
        context.restore();
      }
      const drawing = await createImageBitmap(await captureCompositor(above.worker));
      context.drawImage(drawing, 0, 0, this.size.width, this.size.height);
    }
    return new Promise((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('the capture is too large to encode'))), 'image/png')
    );
  }

  private async capturePage(context: CanvasRenderingContext2D, shown: Shown, page: FramePicture | null, scale: number): Promise<void> {
    const { geometry, place, body } = shown;
    if (!geometry) return;
    const { zoom } = this.zoomOf(shown);
    const image = page && (await paintPicture(page, scale * zoom));
    context.save();
    for (const clip of [...geometry.clips, outlineOf(geometry.rect, geometry.matrix)]) context.clip(new Path2D(clip));
    context.globalAlpha = geometry.alpha;
    context.transform(...cssMatrix(pageMatrix(geometry)));
    if (place.opaque) {
      context.fillStyle = getComputedStyle(body).backgroundColor;
      context.fillRect(0, 0, geometry.rect.width, geometry.rect.height);
    }
    if (page && image) context.drawImage(image, 0, 0, page.width * zoom, page.height * zoom);
    context.restore();
  }
}

/** Paints the SVG image a page made of itself. */
export async function paintPicture({ svg, width, height }: FramePicture, scale: number): Promise<HTMLCanvasElement> {
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [Math.ceil(width * scale), Math.ceil(height * scale)];
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}
