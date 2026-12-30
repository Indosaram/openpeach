import type { LayoutNode, VectorDrawOp, VectorImageOp } from '../../core/src/scene.ts';

const SVG_DATA_URL = 'data:image/svg+xml';

/** Rasters kept at once; a size animation makes one per step, and older sizes are cheap to redraw. */
const DEFAULT_MAX_RASTERS = 1024;

/** Longest edge the compositor can upload: MAX_TEXTURE_SIZE of Apple GPUs (Metal Feature Set Tables). */
const MAX_EDGE = 16384;

type Fit = 'cover' | 'contain' | 'fill';

/** An image op the compositor draws from its own bytes instead of from the image registered under its id. */
type InlineImageOp = VectorImageOp & { imageBase64?: string };

/**
 * CanvasKit has no SVG decoder and `createImageBitmap` rejects SVG blobs, so the page draws each
 * vector image at the pixel size it is shown at and gives the compositor that PNG.
 */
export class SvgRasterizer {
  private readonly images = new Map<string, HTMLImageElement>();
  private readonly imageIds = new WeakMap<HTMLImageElement, number>();
  private readonly rasters = new Map<string, string | undefined>();
  private readonly maxRasters: number;
  private nextImageId = 1;
  private scratchCanvas: HTMLCanvasElement | null = null;
  private scratchContext: CanvasRenderingContext2D | null = null;

  constructor(maxRasters: number = DEFAULT_MAX_RASTERS) {
    this.maxRasters = Math.max(1, Math.floor(maxRasters));
  }

  /** Decodes an SVG data URL ahead of time, because frames are built synchronously. */
  async load(source: string | undefined): Promise<void> {
    if (!source?.startsWith(SVG_DATA_URL) || this.images.has(source)) return;
    const image = new Image();
    image.src = source;
    try {
      await image.decode();
    } catch (err) {
      console.warn('[OpenPeach] an SVG image could not be decoded and stays blank:', err);
      return;
    }
    this.images.set(source, image);
    this.imageIds.set(image, this.nextImageId++);
  }

  /** Releases cached rasters and the scratch canvas. */
  dispose(): void {
    this.rasters.clear();
    if (this.scratchCanvas) {
      this.scratchCanvas.width = 0;
      this.scratchCanvas.height = 0;
    }
    this.scratchCanvas = null;
    this.scratchContext = null;
  }

  /** Replaces every loaded SVG in a laid-out scene by a PNG with `pixelScale` pixels per point. */
  rasterizeScene(node: LayoutNode, pixelScale: number): void {
    const image = node.imageBase64 === undefined ? undefined : this.images.get(node.imageBase64);
    if (image) {
      const fit = node.contentMode ?? node.style?.contentMode ?? 'fill';
      node.imageBase64 = this.rasterize(image, node.modelRect.width * pixelScale, node.modelRect.height * pixelScale, fit);
    }
    const rawProps = node.props;
    if (rawProps && rawProps.canvasSvgImages && node.vectorDrawList) {
      const { canvasSvgImages, ...props } = rawProps;
      const sources = new Map(Object.entries(canvasSvgImages).map(([id, source]) => [Number(id), String(source)] as const));
      node.props = props;
      node.vectorDrawList = {
        ...node.vectorDrawList,
        ops: node.vectorDrawList.ops.map((op) => this.inlineImages(op, sources, pixelScale, pixelScale)),
      };
    }
    const children = node.children;
    if (children) {
      for (let i = 0; i < children.length; i++) this.rasterizeScene(children[i]!, pixelScale);
    }
  }

  private inlineImages(op: VectorDrawOp, sources: ReadonlyMap<number, string>, scaleX: number, scaleY: number): VectorDrawOp {
    const [a, b, c, d] = op.transform?.matrix ?? [1, 0, 0, 1];
    const sx = scaleX * Math.hypot(a, b);
    const sy = scaleY * Math.hypot(c, d);
    if (op.type === 'group' || op.type === 'clipPath') {
      return { ...op, children: op.children.map((child) => this.inlineImages(child, sources, sx, sy)) };
    }
    if (op.type !== 'image') return op;
    const image = this.images.get(sources.get(op.imageId) ?? '');
    if (!image) return op;
    // A canvas can move its images every frame; doubling steps keep that from making a raster each time.
    const step = (pixels: number, natural: number) => natural * 2 ** Math.ceil(Math.log2(pixels / natural));
    const width = step(op.width * sx, image.naturalWidth);
    const height = step(op.height * sy, image.naturalHeight);
    const inlined: InlineImageOp = { ...op, imageBase64: this.rasterize(image, width, height, 'fill') };
    return inlined;
  }

  private getImageId(image: HTMLImageElement): number {
    let id = this.imageIds.get(image);
    if (id === undefined) {
      id = this.nextImageId++;
      this.imageIds.set(image, id);
    }
    return id;
  }

  /** The drawing placed in a box of `width` by `height` pixels, so the compositor only copies it. */
  private rasterize(image: HTMLImageElement, width: number, height: number, fit: Fit): string | undefined {
    const boxWidth = Math.min(Math.ceil(width), MAX_EDGE);
    const boxHeight = Math.min(Math.ceil(height), MAX_EDGE);
    if (!(boxWidth > 0 && boxHeight > 0 && image.naturalWidth > 0 && image.naturalHeight > 0)) return undefined;
    const key = `${this.getImageId(image)}|${boxWidth}x${boxHeight}|${fit}`;
    if (this.rasters.has(key)) {
      const cached = this.rasters.get(key);
      this.rasters.delete(key);
      this.rasters.set(key, cached);
      return cached;
    }
    let canvas = this.scratchCanvas;
    let context = this.scratchContext;
    if (!canvas || !context) {
      canvas = document.createElement('canvas');
      context = canvas.getContext('2d');
      if (!context) throw new Error('SvgRasterizer: the page has no 2D canvas');
      this.scratchCanvas = canvas;
      this.scratchContext = context;
    }
    if (canvas.width !== boxWidth) canvas.width = boxWidth;
    if (canvas.height !== boxHeight) canvas.height = boxHeight;
    context.clearRect?.(0, 0, boxWidth, boxHeight);
    const zoomX = boxWidth / image.naturalWidth;
    const zoomY = boxHeight / image.naturalHeight;
    const zoom = fit === 'cover' ? Math.max(zoomX, zoomY) : Math.min(zoomX, zoomY);
    const drawnWidth = fit === 'fill' ? boxWidth : image.naturalWidth * zoom;
    const drawnHeight = fit === 'fill' ? boxHeight : image.naturalHeight * zoom;
    context.drawImage(image, (boxWidth - drawnWidth) / 2, (boxHeight - drawnHeight) / 2, drawnWidth, drawnHeight);
    const url = canvas.toDataURL('image/png');
    // A canvas larger than the browser can allocate encodes to an empty URL.
    const png = url.startsWith('data:image/png') ? url : undefined;
    if (!png) console.warn(`[OpenPeach] an SVG image of ${boxWidth}x${boxHeight} pixels is too large to draw`);
    if (this.rasters.size >= this.maxRasters) {
      const oldest = this.rasters.keys().next();
      if (!oldest.done) this.rasters.delete(oldest.value);
    }
    this.rasters.set(key, png);
    return png;
  }
}
