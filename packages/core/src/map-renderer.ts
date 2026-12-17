/**
 * OpenPeach Universal Tile & Vector MapView Renderer (Web Mercator EPSG:3857)
 *
 * Replaces hardcoded single-location procedural maps with a universal renderer
 * supporting arbitrary `(latitude, longitude, latitudeDelta, longitudeDelta)`
 * coordinates anywhere on Earth, backed by:
 *   1. Exact Web Mercator (`EPSG:3857`) XYZ tile projection & sub-pixel compositing
 *   2. Default free OSM/Carto online XYZ tiles (configurable via `OPENPEACH_MAP_TILE_URL`
 *      or `tileUrlTemplate`, with compliant `User-Agent` and unobtrusive `© OpenStreetMap`
 *      attribution badge)
 *   3. Persistent local disk tile cache (`.cache/map-tiles/<style>/<z>/<x>/<y>.png`)
 *      plus CORS-free `/api/map-tiles/:z/:x/:y.png` proxy & browser IndexedDB `MapTileCache`
 *   4. Automatic deterministic Skia Web Mercator vector-tile fallback when offline,
 *      when upstream tiles fail/timeout, or when `offlineOnly: true` (for CI/oracle parity)
 */

import fs from 'node:fs';
import path from 'node:path';
import { getCanvasKit, getSkiaFontProvider } from './skia-renderer.ts';
export {
  MapTileCache,
  type MapTileCacheOptions,
  type MapTileFetchResult,
} from './map-tile-cache.ts';

export const DEFAULT_OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const DEFAULT_CARTO_TILE_URL =
  'https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png';
export const DEFAULT_MAP_TILE_URL = DEFAULT_OSM_TILE_URL;
export const DEFAULT_MAP_USER_AGENT = 'OpenPeach-MapView/1.0 (+https://openpeach.dev)';
export const DEFAULT_MAP_ATTRIBUTION = '© OpenStreetMap';

export type MapTileStyle = 'apple-light' | 'standard';

export interface MapRegion {
  latitude: number;
  longitude: number;
  latitudeDelta: number;
  longitudeDelta: number;
}

export interface TileMapRenderOptions {
  width: number;
  height: number;
  scale?: number;
  region: MapRegion;
  /** Disk cache root directory (defaults to `<cwd>/.cache/map-tiles`). */
  cacheDir?: string;
  /** Visual style preset: 'apple-light' (iOS MapKit pastel) | 'standard' (crisp topographic/road). */
  style?: MapTileStyle;
  /** Optional custom XYZ tile URL template containing `{z}`, `{x}`, `{y}` placeholders. Defaults to `OPENPEACH_MAP_TILE_URL` or free OSM tiles. */
  tileUrlTemplate?: string;
  /** Disable network fetches (use local offline disk cache + deterministic Web Mercator vector tiles only). */
  offlineOnly?: boolean;
  /** Per-tile fetch timeout in ms when fetching remote tiles. */
  fetchTimeoutMs?: number;
  /** Custom User-Agent header for OSM/Carto tile compliance. */
  userAgent?: string;
  /** Custom attribution label (defaults to `'© OpenStreetMap'`). */
  attributionText?: string;
  /** Explicitly show or hide attribution badge (defaults to `true` whenever online tiles are used). */
  showAttribution?: boolean;
}

export interface TileMapRenderResult {
  png: Uint8Array;
  zoom: number;
  tileCount: number;
  cacheHits: number;
  networkFetches: number;
  synthesizedTiles: number;
  cacheDir: string;
  usedOnlineTiles: boolean;
  attributionRendered: boolean;
  attributionText: string | null;
  tileUrlTemplate: string | null;
}

export interface MapTileResolveOptions {
  z: number;
  x: number;
  y: number;
  style?: MapTileStyle;
  tileUrlTemplate?: string;
  cacheDir?: string;
  offlineOnly?: boolean;
  fetchTimeoutMs?: number;
  userAgent?: string;
}

export interface MapTileResolveResult {
  bytes: Uint8Array<ArrayBuffer>;
  source: 'cache' | 'network' | 'synthesized';
  isOnlineTile: boolean;
}

export interface MapTileProxyOptions {
  cacheDir?: string;
  tileUrlTemplate?: string;
  offlineOnly?: boolean;
  fetchTimeoutMs?: number;
  userAgent?: string;
  defaultStyle?: MapTileStyle;
}

/** Converts WGS84 `(lat, lon)` to continuous Web Mercator tile coordinates at zoom `z`. */
export function latLonToTileXY(lat: number, lon: number, zoom: number): { x: number; y: number } {
  const n = Math.pow(2, zoom);
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const latRad = (clampedLat * Math.PI) / 180;
  const x = ((lon + 180) / 360) * n;
  const y =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { x, y };
}

/** Converts Web Mercator tile coordinates `(tx, ty, z)` back to WGS84 `(lat, lon)`. */
export function tileXYToLatLon(tx: number, ty: number, zoom: number): { lat: number; lon: number } {
  const n = Math.pow(2, zoom);
  const lon = (tx / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n)));
  const lat = (latRad * 180) / Math.PI;
  return { lat, lon };
}

/** Computes an appropriate integer Web Mercator zoom level from `(region, width, height)`. */
export function computeWebMercatorZoom(
  region: MapRegion,
  widthPt: number,
  heightPt: number
): number {
  const lonDelta = Math.max(0.0005, Math.min(360, Math.abs(region.longitudeDelta || 0.2)));
  const latDelta = Math.max(0.0005, Math.min(170, Math.abs(region.latitudeDelta || 0.2)));
  const cosLat = Math.max(0.1, Math.cos((region.latitude * Math.PI) / 180));
  const zLon = Math.log2((360 * Math.max(widthPt, 64)) / (256 * lonDelta));
  const zLat = Math.log2((180 * cosLat * Math.max(heightPt, 64)) / (256 * latDelta));
  const z = Math.round(Math.min(zLon, zLat));
  return Math.max(2, Math.min(17, Number.isFinite(z) ? z : 11));
}

function wrapTileX(x: number, n: number): number {
  return ((x % n) + n) % n;
}

function hashTile(z: number, x: number, y: number, salt = 0): number {
  let h = (z * 73856093) ^ (x * 19349663) ^ (y * 83492791) ^ (salt * 2654435761);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

function resolveTileUrlTemplate(explicitTemplate?: string): string {
  const candidate = explicitTemplate ?? process.env.OPENPEACH_MAP_TILE_URL;
  if (candidate && candidate.trim().length > 0) {
    return candidate.trim();
  }
  return DEFAULT_MAP_TILE_URL;
}

/**
 * Synthesizes a 256x256 Web Mercator vector map tile for `(z, x, y)` using Skia,
 * encodes it as PNG, and returns the raw bytes.
 */
function synthesizeVectorTilePng(
  ck: any,
  z: number,
  x: number,
  y: number,
  style: MapTileStyle
): Uint8Array<ArrayBuffer> {
  const tileSize = 256;
  const surface = ck.MakeSurface(tileSize, tileSize);
  if (!surface) {
    throw new Error(`Failed to allocate 256x256 tile surface for ${z}/${x}/${y}`);
  }

  try {
    const canvas = surface.getCanvas();
    const { lat, lon } = tileXYToLatLon(x + 0.5, y + 0.5, z);
    const seed = hashTile(z, x, y, 1);
    const seed2 = hashTile(z, x, y, 2);

    // Authentic Apple Maps light-mode palette vs crisp topographic standard palette
    const isAppleLight = style === 'apple-light';
    const baseR = isAppleLight ? 224 / 255 : 0.935;
    const baseG = isAppleLight ? 238 / 255 : 0.925;
    const baseB = isAppleLight ? 192 / 255 : 0.895;
    const latMod = isAppleLight ? Math.sin(lat * 0.17 + lon * 0.13) * 0.004 : 0;

    canvas.clear(
      ck.Color4f(
        Math.max(0, Math.min(1, baseR + latMod)),
        Math.max(0, Math.min(1, baseG + latMod * 0.8)),
        Math.max(0, Math.min(1, baseB - latMod * 0.5)),
        1
      )
    );

    const parkPaint = new ck.Paint();
    const hillPaint = new ck.Paint();
    const contourPaint = new ck.Paint();
    const roadCasingPaint = new ck.Paint();
    const roadPaint = new ck.Paint();
    const waterPaint = new ck.Paint();

    try {
      // 1. Natural park / terrain patches derived deterministically from (z, x, y)
      parkPaint.setAntiAlias(true);
      parkPaint.setStyle(ck.PaintStyle.Fill);
      parkPaint.setColor(
        isAppleLight
          ? ck.Color4f(213 / 255, 228 / 255, 180 / 255, 0.55)
          : ck.Color4f(0.80, 0.90, 0.75, 0.82)
      );

      for (let i = 0; i < 3; i++) {
        const s = hashTile(z, x, y, 10 + i);
        if (isAppleLight) {
          const cx = ((s & 0xff) / 255) * tileSize;
          const cy = (((s >>> 8) & 0xff) / 255) * tileSize;
          const rx = 34 + (((s >>> 16) & 0x3f) / 63) * 68;
          const ry = 28 + (((s >>> 22) & 0x3f) / 63) * 58;
          canvas.drawOval(ck.LTRBRect(cx - rx, cy - ry, cx + rx, cy + ry), parkPaint);
        } else {
          // Keep interior park patches strictly inside tile bounds so borders never slice ellipses
          const rx = 22 + (((s >>> 16) & 0x1f) / 31) * 24;
          const ry = 18 + (((s >>> 22) & 0x1f) / 31) * 20;
          const padX = rx + 10;
          const padY = ry + 10;
          const cx = padX + ((s & 0xff) / 255) * (tileSize - padX * 2);
          const cy = padY + (((s >>> 8) & 0xff) / 255) * (tileSize - padY * 2);
          canvas.drawOval(ck.LTRBRect(cx - rx, cy - ry, cx + rx, cy + ry), parkPaint);
        }
      }

      // 2. Soft terrain hillshade ellipses
      hillPaint.setAntiAlias(true);
      hillPaint.setStyle(ck.PaintStyle.Fill);
      hillPaint.setColor(
        isAppleLight
          ? ck.Color4f(230 / 255, 242 / 255, 200 / 255, 0.45)
          : ck.Color4f(0.89, 0.88, 0.84, 0.42)
      );
      const hx = isAppleLight
        ? ((seed & 0xff) / 255) * tileSize
        : 74 + ((seed & 0xff) / 255) * (tileSize - 148);
      const hy = isAppleLight
        ? (((seed >>> 8) & 0xff) / 255) * tileSize
        : 74 + (((seed >>> 8) & 0xff) / 255) * (tileSize - 148);
      const hillRadius = isAppleLight ? 54 + (seed % 42) : 34 + (seed % 20);
      canvas.drawCircle(hx, hy, hillRadius, hillPaint);

      // 3. Subtle elevation contour arcs
      contourPaint.setAntiAlias(true);
      contourPaint.setStyle(ck.PaintStyle.Stroke);
      contourPaint.setStrokeWidth(1.0);
      contourPaint.setColor(
        isAppleLight
          ? ck.Color4f(205 / 255, 222 / 255, 174 / 255, 0.35)
          : ck.Color4f(0.76, 0.75, 0.70, 0.42)
      );
      if (isAppleLight) {
        for (let r = 38; r <= 96; r += 28) {
          canvas.drawCircle(hx, hy, r, contourPaint);
        }
      } else {
        for (let r = 24; r <= 60; r += 18) {
          canvas.drawCircle(hx, hy, r, contourPaint);
        }
      }

      // 4. Water feature on deterministic subset of tiles (standard mode, strictly inside tile bounds)
      if (!isAppleLight && (seed2 & 3) === 0) {
        waterPaint.setAntiAlias(true);
        waterPaint.setStyle(ck.PaintStyle.Fill);
        waterPaint.setColor(ck.Color4f(0.67, 0.83, 0.96, 0.88));
        const wx = 56 + ((seed2 & 0xff) / 255) * (tileSize - 112);
        const wy = 40 + (((seed2 >>> 8) & 0xff) / 255) * (tileSize - 80);
        canvas.drawOval(ck.LTRBRect(wx - 40, wy - 20, wx + 40, wy + 20), waterPaint);
      }

      // 5. Continuous arterial road lines crossing tile edges cleanly
      const roadAlpha = isAppleLight ? 0.35 : 0.95;
      roadCasingPaint.setAntiAlias(true);
      roadCasingPaint.setStyle(ck.PaintStyle.Stroke);
      roadCasingPaint.setStrokeWidth(isAppleLight ? 2.0 : 4.2);
      if (!isAppleLight) roadCasingPaint.setStrokeCap(ck.StrokeCap.Round);
      roadCasingPaint.setColor(
        isAppleLight
          ? ck.Color4f(204 / 255, 220 / 255, 172 / 255, roadAlpha)
          : ck.Color4f(0.82, 0.79, 0.73, roadAlpha)
      );

      roadPaint.setAntiAlias(true);
      roadPaint.setStyle(ck.PaintStyle.Stroke);
      roadPaint.setStrokeWidth(isAppleLight ? 1.2 : 2.6);
      if (!isAppleLight) roadPaint.setStrokeCap(ck.StrokeCap.Round);
      roadPaint.setColor(
        isAppleLight
          ? ck.Color4f(238 / 255, 244 / 255, 224 / 255, roadAlpha)
          : ck.Color4f(1.0, 0.99, 0.96, roadAlpha)
      );

      // Edge-consistent anchor points (shared hash on horizontal/vertical tile borders)
      const leftY = (hashTile(z, x, y, 101) % 180) + 38;
      const rightY = (hashTile(z, x + 1, y, 101) % 180) + 38;
      const topX = (hashTile(z, x, y, 202) % 180) + 38;
      const botX = (hashTile(z, x, y + 1, 202) % 180) + 38;

      if (isAppleLight) {
        canvas.drawLine(0, leftY, tileSize, rightY, roadCasingPaint);
        canvas.drawLine(0, leftY, tileSize, rightY, roadPaint);
        canvas.drawLine(topX, 0, botX, tileSize, roadCasingPaint);
        canvas.drawLine(topX, 0, botX, tileSize, roadPaint);
      } else {
        // Draw both casings first, then both road fills so intersections and edges blend cleanly
        canvas.drawLine(0, leftY, tileSize, rightY, roadCasingPaint);
        canvas.drawLine(topX, 0, botX, tileSize, roadCasingPaint);
        canvas.drawLine(0, leftY, tileSize, rightY, roadPaint);
        canvas.drawLine(topX, 0, botX, tileSize, roadPaint);
      }
    } finally {
      parkPaint.delete();
      hillPaint.delete();
      contourPaint.delete();
      roadCasingPaint.delete();
      roadPaint.delete();
      waterPaint.delete();
    }

    surface.flush();
    const snap = surface.makeImageSnapshot();
    try {
      const encoded = snap.encodeToBytes(ck.ImageFormat.PNG, 100);
      if (!encoded) throw new Error('Failed to encode synthesized vector tile PNG');
      return new Uint8Array(encoded);
    } finally {
      snap.delete();
    }
  } finally {
    surface.delete();
  }
}

async function resolveTileBytes(options: {
  ck: any;
  z: number;
  x: number;
  y: number;
  style: MapTileStyle;
  template: string;
  cacheDir: string;
  offlineOnly: boolean;
  fetchTimeoutMs: number;
  userAgent: string;
}): Promise<MapTileResolveResult> {
  const { ck, z, x, y, style, template, cacheDir, offlineOnly, fetchTimeoutMs, userAgent } = options;

  if (offlineOnly) {
    const offlineTilePath = path.join(cacheDir, `${style}-offline`, String(z), String(x), `${y}.png`);
    if (fs.existsSync(offlineTilePath)) {
      const cached = fs.readFileSync(offlineTilePath);
      if (cached.length > 64) {
        return { bytes: new Uint8Array(cached), source: 'cache', isOnlineTile: false };
      }
    }
    const synthesized = synthesizeVectorTilePng(ck, z, x, y, style);
    fs.mkdirSync(path.dirname(offlineTilePath), { recursive: true });
    fs.writeFileSync(offlineTilePath, synthesized);
    return { bytes: synthesized, source: 'synthesized', isOnlineTile: false };
  }

  // Online mode: persistent local disk cache at <cacheDir>/<style>/<z>/<x>/<y>.png
  const onlineTilePath = path.join(cacheDir, style, String(z), String(x), `${y}.png`);
  if (fs.existsSync(onlineTilePath)) {
    const cached = fs.readFileSync(onlineTilePath);
    if (cached.length > 64) {
      return { bytes: new Uint8Array(cached), source: 'cache', isOnlineTile: true };
    }
  }

  // Fetch remote OSM/Carto tile with compliant User-Agent header
  if (template.includes('{z}') && template.includes('{x}') && template.includes('{y}')) {
    const url = template
      .replace('{z}', String(z))
      .replace('{x}', String(x))
      .replace('{y}', String(y));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), fetchTimeoutMs);
    try {
      const resp = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': userAgent,
          Accept: 'image/png,image/*;q=0.8',
        },
      });
      if (resp.ok) {
        const buf = new Uint8Array(await resp.arrayBuffer());
        if (buf.length > 64) {
          fs.mkdirSync(path.dirname(onlineTilePath), { recursive: true });
          fs.writeFileSync(onlineTilePath, buf);
          return { bytes: buf, source: 'network', isOnlineTile: true };
        }
      }
    } catch {
      // Seamless fallback to deterministic Skia Web Mercator vector tile
    } finally {
      clearTimeout(timer);
    }
  }

  // Fallback on failure/timeout: synthesize vector tile without polluting online disk cache
  const synthesized = synthesizeVectorTilePng(ck, z, x, y, style);
  return { bytes: synthesized, source: 'synthesized', isOnlineTile: false };
}

const inFlightTiles = new Map<string, Promise<MapTileResolveResult>>();

/**
 * Resolves a single Web Mercator `(z, x, y)` PNG tile using the shared disk cache,
 * remote OSM/Carto fetch, and deterministic Skia vector fallback.
 */
export async function resolveMapTile(
  options: MapTileResolveOptions
): Promise<MapTileResolveResult> {
  const ck = await getCanvasKit();
  const style: MapTileStyle = options.style ?? 'standard';
  const cacheDir = options.cacheDir ?? path.join(process.cwd(), '.cache', 'map-tiles');
  const offlineOnly = options.offlineOnly ?? false;
  const fetchTimeoutMs = options.fetchTimeoutMs ?? 4500;
  const userAgent = options.userAgent ?? DEFAULT_MAP_USER_AGENT;
  const template = resolveTileUrlTemplate(options.tileUrlTemplate);

  // Concurrent requests for the same tile (e.g. several proxy clients) share one
  // fetch and one disk write instead of racing each other.
  const key = [cacheDir, template, style, offlineOnly ? 'offline' : 'online', options.z, options.x, options.y].join('|');
  const pending = inFlightTiles.get(key);
  if (pending) return pending;
  const request = resolveTileBytes({
    ck,
    z: options.z,
    x: options.x,
    y: options.y,
    style,
    template,
    cacheDir,
    offlineOnly,
    fetchTimeoutMs,
    userAgent,
  }).finally(() => {
    inFlightTiles.delete(key);
  });
  inFlightTiles.set(key, request);
  return request;
}

const TILE_PROXY_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

/**
 * HTTP request handler for `/api/map-tiles/:z/:x/:y.png` used by the OpenPeach CLI server.
 * Fetches & caches tiles on disk and returns them with CORS headers so browser CanvasKit
 * and `MapTileCache` (IndexedDB) can consume them without CORS errors.
 */
export async function handleMapTileProxyRequest(
  req: Request,
  options: MapTileProxyOptions = {}
): Promise<Response | null> {
  const url = new URL(req.url);
  const match = url.pathname.match(/^\/api\/map-tiles\/(\d+)\/(\d+)\/(\d+)\.png$/);
  if (!match) return null;

  if (req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: TILE_PROXY_CORS_HEADERS,
    });
  }

  if (req.method !== 'GET') {
    return new Response('Method Not Allowed', {
      status: 405,
      headers: TILE_PROXY_CORS_HEADERS,
    });
  }

  const z = Number(match[1]);
  const x = Number(match[2]);
  const y = Number(match[3]);
  const maxCoord = Math.pow(2, z);
  if (
    !Number.isInteger(z) ||
    z < 0 ||
    z > 19 ||
    !Number.isInteger(x) ||
    x < 0 ||
    x >= maxCoord ||
    !Number.isInteger(y) ||
    y < 0 ||
    y >= maxCoord
  ) {
    return new Response('Invalid tile coordinates', {
      status: 400,
      headers: TILE_PROXY_CORS_HEADERS,
    });
  }

  const styleParam = url.searchParams.get('style');
  const style: MapTileStyle =
    styleParam === 'apple-light' || styleParam === 'standard'
      ? styleParam
      : (options.defaultStyle ?? 'standard');
  const offlineParam = url.searchParams.get('offline');
  const offlineOnly =
    offlineParam === '1' || offlineParam === 'true' ? true : (options.offlineOnly ?? false);

  const resolved = await resolveMapTile({
    z,
    x,
    y,
    style,
    cacheDir: options.cacheDir,
    tileUrlTemplate: options.tileUrlTemplate,
    offlineOnly,
    fetchTimeoutMs: options.fetchTimeoutMs,
    userAgent: options.userAgent,
  });

  return new Response(resolved.bytes, {
    status: 200,
    headers: {
      ...TILE_PROXY_CORS_HEADERS,
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=86400',
      'X-OpenPeach-Tile-Source': resolved.source,
      'X-OpenPeach-Map-Attribution': resolved.isOnlineTile
        ? DEFAULT_MAP_ATTRIBUTION
        : 'OpenPeach Offline Vector',
    },
  });
}

/**
 * Draws an unobtrusive `© OpenStreetMap` attribution pill badge in the bottom-right corner.
 */
function drawAttributionBadge(
  ck: any,
  canvas: any,
  pxW: number,
  pxH: number,
  scale: number,
  text: string
): void {
  const { fontProvider } = getSkiaFontProvider(ck);
  const fontSize = Math.max(9, Math.round(10 * scale));
  const padX = Math.round(6 * scale);
  const padY = Math.round(3 * scale);
  const margin = Math.round(6 * scale);
  const radius = Math.round(4 * scale);

  const paraStyle = new ck.ParagraphStyle({
    textStyle: {
      color: ck.Color4f(0.11, 0.11, 0.12, 0.88),
      fontFamilies: ['SF Pro Text', '.SF NS Text', 'SF Pro', 'Helvetica Neue', 'sans-serif'],
      fontSize,
      fontStyle: {
        weight: ck.FontWeight.Medium,
      },
    },
    maxLines: 1,
  });

  const builder = ck.ParagraphBuilder.MakeFromFontProvider(paraStyle, fontProvider);
  let paragraph: any = null;
  const bgPaint = new ck.Paint();
  const borderPaint = new ck.Paint();

  try {
    builder.addText(text);
    paragraph = builder.build();
    paragraph.layout(Math.max(120, pxW - margin * 2));

    const textW = Math.ceil(paragraph.getMaxIntrinsicWidth());
    const textH = Math.ceil(paragraph.getHeight());
    const pillW = Math.min(pxW - margin * 2, textW + padX * 2);
    const pillH = textH + padY * 2;
    const left = Math.max(margin, pxW - margin - pillW);
    const top = Math.max(margin, pxH - margin - pillH);
    const rect = ck.LTRBRect(left, top, left + pillW, top + pillH);
    const rrect = ck.RRectXY(rect, radius, radius);

    bgPaint.setAntiAlias(true);
    bgPaint.setStyle(ck.PaintStyle.Fill);
    bgPaint.setColor(ck.Color4f(1, 1, 1, 0.82));
    canvas.drawRRect(rrect, bgPaint);

    borderPaint.setAntiAlias(true);
    borderPaint.setStyle(ck.PaintStyle.Stroke);
    borderPaint.setStrokeWidth(Math.max(1, 0.5 * scale));
    borderPaint.setColor(ck.Color4f(0, 0, 0, 0.14));
    canvas.drawRRect(rrect, borderPaint);

    canvas.drawParagraph(paragraph, left + padX, top + padY);
  } finally {
    bgPaint.delete();
    borderPaint.delete();
    paragraph?.delete();
    builder.delete();
  }
}

/**
 * Renders any geographic `(latitude, longitude, latitudeDelta, longitudeDelta)` region
 * to a PNG buffer using Web Mercator XYZ tiles (defaulting to free OSM/Carto online tiles
 * with local disk caching, `© OpenStreetMap` attribution, and automatic deterministic
 * Skia vector fallback) composited on Skia.
 */
export async function renderTileMapWithSkia(
  options: TileMapRenderOptions
): Promise<TileMapRenderResult> {
  const ck = await getCanvasKit();
  const scale = options.scale ?? 3;
  const pxW = Math.max(1, Math.round(options.width * scale));
  const pxH = Math.max(1, Math.round(options.height * scale));
  const style: MapTileStyle = options.style ?? 'apple-light';
  const offlineOnly = options.offlineOnly ?? false;
  const template = resolveTileUrlTemplate(options.tileUrlTemplate);
  const cacheDir =
    options.cacheDir ?? path.join(process.cwd(), '.cache', 'map-tiles');
  const fetchTimeoutMs = options.fetchTimeoutMs ?? 4500;
  const userAgent = options.userAgent ?? DEFAULT_MAP_USER_AGENT;
  const attributionLabel = options.attributionText ?? DEFAULT_MAP_ATTRIBUTION;

  const zoom = computeWebMercatorZoom(options.region, options.width, options.height);
  const n = Math.pow(2, zoom);
  const center = latLonToTileXY(options.region.latitude, options.region.longitude, zoom);

  const tilePx = 256 * scale;
  const halfTilesX = pxW / (2 * tilePx);
  const halfTilesY = pxH / (2 * tilePx);

  const minTileX = Math.floor(center.x - halfTilesX);
  const maxTileX = Math.floor(center.x + halfTilesX);
  const minTileY = Math.max(0, Math.floor(center.y - halfTilesY));
  const maxTileY = Math.min(n - 1, Math.floor(center.y + halfTilesY));

  const tileCoords: Array<{ tx: number; ty: number; wrappedX: number }> = [];
  for (let ty = minTileY; ty <= maxTileY; ty++) {
    for (let tx = minTileX; tx <= maxTileX; tx++) {
      tileCoords.push({ tx, ty, wrappedX: wrapTileX(tx, n) });
    }
  }

  const resolved = await Promise.all(
    tileCoords.map(async (t) => ({
      ...t,
      ...(await resolveTileBytes({
        ck,
        z: zoom,
        x: t.wrappedX,
        y: t.ty,
        style,
        template,
        cacheDir,
        offlineOnly,
        fetchTimeoutMs,
        userAgent,
      })),
    }))
  );

  let cacheHits = 0;
  let networkFetches = 0;
  let synthesizedTiles = 0;
  let usedOnlineTiles = false;
  for (const r of resolved) {
    if (r.source === 'cache') cacheHits++;
    else if (r.source === 'network') networkFetches++;
    else synthesizedTiles++;
    if (r.isOnlineTile) usedOnlineTiles = true;
  }

  const attributionRendered = options.showAttribution ?? usedOnlineTiles;

  const surface = ck.MakeSurface(pxW, pxH);
  if (!surface) {
    throw new Error(`Failed to create Skia surface (${pxW}x${pxH}) for TileMap`);
  }

  try {
    const canvas = surface.getCanvas();
    canvas.clear(ck.Color4f(0.83, 0.90, 0.76, 1));

    const imgPaint = new ck.Paint();
    imgPaint.setAntiAlias(false);
    // Snap grid origin to integer pixels so adjacent tiles abut with zero sub-pixel seams
    const originX = Math.round(pxW / 2 - center.x * tilePx);
    const originY = Math.round(pxH / 2 - center.y * tilePx);
    try {
      for (const tile of resolved) {
        const dx = originX + tile.tx * tilePx;
        const dy = originY + tile.ty * tilePx;
        const skImg = ck.MakeImageFromEncoded(tile.bytes);
        if (skImg) {
          try {
            canvas.drawImageRect(
              skImg,
              ck.LTRBRect(0, 0, skImg.width(), skImg.height()),
              ck.LTRBRect(dx, dy, dx + tilePx, dy + tilePx),
              imgPaint
            );
          } finally {
            skImg.delete();
          }
        }
      }
    } finally {
      imgPaint.delete();
    }

    if (attributionRendered) {
      drawAttributionBadge(ck, canvas, pxW, pxH, scale, attributionLabel);
    }

    surface.flush();
    const snap = surface.makeImageSnapshot();
    try {
      const encoded = snap.encodeToBytes(ck.ImageFormat.PNG, 100);
      if (!encoded) throw new Error('Failed to encode composited TileMap PNG');
      return {
        png: new Uint8Array(encoded),
        zoom,
        tileCount: resolved.length,
        cacheHits,
        networkFetches,
        synthesizedTiles,
        cacheDir,
        usedOnlineTiles,
        attributionRendered,
        attributionText: attributionRendered ? attributionLabel : null,
        tileUrlTemplate: offlineOnly ? null : template,
      };
    } finally {
      snap.delete();
    }
  } finally {
    surface.delete();
  }
}
