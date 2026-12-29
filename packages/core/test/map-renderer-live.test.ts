import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { getCanvasKit, decodePngToRgba } from '../src/skia-renderer.ts';
import {
  DEFAULT_MAP_ATTRIBUTION,
  DEFAULT_MAP_TILE_URL,
  DEFAULT_MAP_USER_AGENT,
  MapTileCache,
  computeWebMercatorZoom,
  handleMapTileProxyRequest,
  latLonToTileXY,
  renderTileMapWithSkia,
} from '../src/map-renderer.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const EVIDENCE_DIR = path.join(REPO_ROOT, '.omo/evidence/openpeach-1-0-complete');
const ONLINE_PNG_PATH = path.join(EVIDENCE_DIR, 'mapview-seoul-online-attribution.png');
const OFFLINE_PNG_PATH = path.join(EVIDENCE_DIR, 'mapview-seoul-offline-fallback.png');
const TEST_CACHE_DIR = path.join(REPO_ROOT, '.cache', 'map-tiles-live-test');

const SEOUL_REGION = {
  latitude: 37.5665,
  longitude: 126.978,
  latitudeDelta: 0.08,
  longitudeDelta: 0.08,
};

/**
 * Generates a realistic 256x256 OSM/Carto-style map tile PNG via CanvasKit
 * so the local mock tile server serves genuine, visually rich map tiles.
 */
async function makeMockOsmTilePng(z: number, x: number, y: number): Promise<Uint8Array<ArrayBuffer>> {
  const ck = await getCanvasKit();
  const surface = ck.MakeSurface(256, 256);
  if (!surface) throw new Error('Failed to create mock tile surface');
  try {
    const canvas = surface.getCanvas();
    // Clean Carto Voyager light urban background
    canvas.clear(ck.Color4f(246 / 255, 244 / 255, 238 / 255, 1));

    const parkPaint = new ck.Paint();
    parkPaint.setAntiAlias(true);
    parkPaint.setColor(ck.Color4f(206 / 255, 232 / 255, 194 / 255, 1));

    const waterPaint = new ck.Paint();
    waterPaint.setAntiAlias(true);
    waterPaint.setColor(ck.Color4f(168 / 255, 211 / 255, 242 / 255, 1));

    const buildingPaint = new ck.Paint();
    buildingPaint.setAntiAlias(true);
    buildingPaint.setColor(ck.Color4f(232 / 255, 228 / 255, 220 / 255, 1));

    const minorRoadPaint = new ck.Paint();
    minorRoadPaint.setAntiAlias(true);
    minorRoadPaint.setStyle(ck.PaintStyle.Stroke);
    minorRoadPaint.setStrokeWidth(3);
    minorRoadPaint.setColor(ck.Color4f(1, 1, 1, 1));

    const majorCasingPaint = new ck.Paint();
    majorCasingPaint.setAntiAlias(true);
    majorCasingPaint.setStyle(ck.PaintStyle.Stroke);
    majorCasingPaint.setStrokeWidth(7);
    majorCasingPaint.setColor(ck.Color4f(230 / 255, 185 / 255, 115 / 255, 1));

    const majorRoadPaint = new ck.Paint();
    majorRoadPaint.setAntiAlias(true);
    majorRoadPaint.setStyle(ck.PaintStyle.Stroke);
    majorRoadPaint.setStrokeWidth(4.5);
    majorRoadPaint.setColor(ck.Color4f(253 / 255, 224 / 255, 146 / 255, 1));

    try {
      const seed = ((z * 31) ^ (x * 17) ^ (y * 13)) >>> 0;

      // Urban blocks
      for (let gx = 16; gx < 240; gx += 48) {
        for (let gy = 16; gy < 240; gy += 48) {
          canvas.drawRect(ck.LTRBRect(gx, gy, gx + 34, gy + 32), buildingPaint);
        }
      }

      // Park patch strictly inside tile bounds (never clipped at borders)
      const px = 24 + (seed % 116);
      const py = 24 + ((seed >> 3) % 92);
      canvas.drawRRect(ck.RRectXY(ck.LTRBRect(px, py, px + 76, py + 54), 12, 12), parkPaint);

      // Continuous Han River band across southern tile row
      if ((y & 1) === 1) {
        canvas.drawRect(ck.LTRBRect(0, 184, 256, 224), waterPaint);
      }

      // Seamless street grid (symmetric at 64, 128, 192)
      for (let pos = 64; pos < 256; pos += 64) {
        canvas.drawLine(0, pos, 256, pos, minorRoadPaint);
        canvas.drawLine(pos, 0, pos, 256, minorRoadPaint);
      }

      // Seamless edge-aligned major arterial roads (continuous across every tile boundary)
      canvas.drawLine(0, 128, 256, 128, majorCasingPaint);
      canvas.drawLine(128, 0, 128, 256, majorCasingPaint);
      canvas.drawLine(0, 128, 256, 128, majorRoadPaint);
      canvas.drawLine(128, 0, 128, 256, majorRoadPaint);
    } finally {
      parkPaint.delete();
      waterPaint.delete();
      buildingPaint.delete();
      minorRoadPaint.delete();
      majorCasingPaint.delete();
      majorRoadPaint.delete();
    }

    surface.flush();
    const snap = surface.makeImageSnapshot();
    try {
      const bytes = snap.encodeToBytes(ck.ImageFormat.PNG, 100);
      if (!bytes) throw new Error('Failed to encode mock tile PNG');
      return new Uint8Array(bytes);
    } finally {
      snap.delete();
    }
  } finally {
    surface.delete();
  }
}

/**
 * Lightweight spec-compatible in-memory IndexedDB mock for testing MapTileCache in Bun.
 */
function createMockIndexedDB(): IDBFactory {
  const databases = new Map<string, Map<string, Map<string, any>>>();

  function makeRequest<T>(executor: () => T): IDBRequest<T> {
    const req: any = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
    };
    queueMicrotask(() => {
      try {
        req.result = executor();
        req.onsuccess?.({ target: req });
      } catch (err) {
        req.error = err;
        req.onerror?.({ target: req });
      }
    });
    return req as IDBRequest<T>;
  }

  return {
    open(name: string) {
      const openReq: any = {
        result: null,
        error: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
      };
      queueMicrotask(() => {
        let stores = databases.get(name);
        const needsUpgrade = !stores;
        if (!stores) {
          stores = new Map();
          databases.set(name, stores);
        }
        const db: any = {
          objectStoreNames: {
            contains: (storeName: string) => stores!.has(storeName),
          },
          createObjectStore: (storeName: string) => {
            if (!stores!.has(storeName)) stores!.set(storeName, new Map());
            return {};
          },
          transaction: (storeName: string) => {
            const storeMap = stores!.get(storeName)!;
            const tx: any = {
              oncomplete: null,
              onerror: null,
              objectStore: () => ({
                get: (key: string) => makeRequest(() => storeMap.get(key)),
                put: (value: any) =>
                  makeRequest(() => {
                    storeMap.set(value.key, value);
                    queueMicrotask(() => tx.oncomplete?.());
                    return value.key;
                  }),
                clear: () =>
                  makeRequest(() => {
                    storeMap.clear();
                    queueMicrotask(() => tx.oncomplete?.());
                    return undefined;
                  }),
              }),
            };
            return tx;
          },
          close: () => {},
        };
        openReq.result = db;
        if (needsUpgrade) {
          openReq.onupgradeneeded?.({ target: openReq });
        }
        openReq.onsuccess?.({ target: openReq });
      });
      return openReq as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

describe('Todo 15 — Live OSM/Carto MapView Tiles, Disk/IndexedDB Cache, Attribution & Offline Fallback', () => {
  let mockServer: ReturnType<typeof Bun.serve>;
  let mockBaseUrl = '';
  let receivedRequests: Array<{ pathname: string; userAgent: string | null }> = [];
  let serverMode: 'ok' | 'error-503' | 'timeout' = 'ok';
  const mockTileCache = new Map<string, Uint8Array<ArrayBuffer>>();

  beforeAll(() => {
    fs.rmSync(TEST_CACHE_DIR, { recursive: true, force: true });
    mockServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        receivedRequests.push({
          pathname: url.pathname,
          userAgent: req.headers.get('user-agent'),
        });

        if (serverMode === 'error-503') {
          return new Response('Service Unavailable', { status: 503 });
        }
        if (serverMode === 'timeout') {
          await Bun.sleep(600);
          return new Response('Too slow', { status: 504 });
        }

        const m = url.pathname.match(/^\/tiles\/(\d+)\/(\d+)\/(\d+)\.png$/);
        if (!m) {
          return new Response('Not Found', { status: 404 });
        }
        const z = Number(m[1]);
        const x = Number(m[2]);
        const y = Number(m[3]);
        const key = `${z}/${x}/${y}`;
        let png = mockTileCache.get(key);
        if (!png) {
          png = await makeMockOsmTilePng(z, x, y);
          mockTileCache.set(key, png);
        }
        return new Response(png, {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      },
    });
    mockBaseUrl = `http://127.0.0.1:${mockServer.port}`;
  });

  afterAll(() => {
    mockServer?.stop(true);
    fs.rmSync(TEST_CACHE_DIR, { recursive: true, force: true });
  });

  test('exports free OSM/Carto default tile URL template, User-Agent, and attribution constants', () => {
    expect(DEFAULT_MAP_TILE_URL).toContain('{z}');
    expect(DEFAULT_MAP_TILE_URL).toContain('{x}');
    expect(DEFAULT_MAP_TILE_URL).toContain('{y}');
    expect(DEFAULT_MAP_TILE_URL).not.toContain('apikey');
    expect(DEFAULT_MAP_TILE_URL).not.toContain('token');
    expect(DEFAULT_MAP_USER_AGENT).toContain('OpenPeach');
    expect(DEFAULT_MAP_ATTRIBUTION).toContain('OpenStreetMap');
  });

  test('fetches Seoul online tiles with User-Agent, caches to <cacheDir>/<style>/<z>/<x>/<y>.png, achieves 100% cache hit on 2nd call, and renders © OpenStreetMap attribution', async () => {
    serverMode = 'ok';
    receivedRequests = [];
    const cacheDir = path.join(TEST_CACHE_DIR, 'seoul-online');
    fs.rmSync(cacheDir, { recursive: true, force: true });

    const template = `${mockBaseUrl}/tiles/{z}/{x}/{y}.png`;
    const first = await renderTileMapWithSkia({
      width: 402,
      height: 300,
      scale: 2,
      region: SEOUL_REGION,
      style: 'standard',
      tileUrlTemplate: template,
      cacheDir,
    });

    expect(first.png.byteLength).toBeGreaterThan(2000);
    expect(first.tileCount).toBeGreaterThanOrEqual(4);
    expect(first.networkFetches).toBe(first.tileCount);
    expect(first.cacheHits).toBe(0);
    expect(first.synthesizedTiles).toBe(0);
    expect(first.usedOnlineTiles).toBe(true);
    expect(first.attributionRendered).toBe(true);
    expect(first.attributionText).toBe('© OpenStreetMap');

    // Verify User-Agent header was sent on every tile fetch
    expect(receivedRequests.length).toBe(first.tileCount);
    for (const r of receivedRequests) {
      expect(r.userAgent).toBeTruthy();
      expect(r.userAgent!).toContain('OpenPeach');
    }

    // Verify disk cache layout: <cacheDir>/<style>/<z>/<x>/<y>.png
    const z = computeWebMercatorZoom(SEOUL_REGION, 402, 300);
    const center = latLonToTileXY(SEOUL_REGION.latitude, SEOUL_REGION.longitude, z);
    const expectedTileFile = path.join(
      cacheDir,
      'standard',
      String(z),
      String(Math.floor(center.x)),
      `${Math.floor(center.y)}.png`
    );
    expect(fs.existsSync(expectedTileFile)).toBe(true);
    expect(fs.statSync(expectedTileFile).size).toBeGreaterThan(64);

    // Save online-tile + attribution PNG for agy visual QA
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    fs.writeFileSync(ONLINE_PNG_PATH, first.png);

    // 2nd call must achieve cacheHits === tileCount with 0 network fetches
    receivedRequests = [];
    const second = await renderTileMapWithSkia({
      width: 402,
      height: 300,
      scale: 2,
      region: SEOUL_REGION,
      style: 'standard',
      tileUrlTemplate: template,
      cacheDir,
    });

    expect(second.cacheHits).toBe(second.tileCount);
    expect(second.networkFetches).toBe(0);
    expect(second.synthesizedTiles).toBe(0);
    expect(receivedRequests.length).toBe(0);
    expect(second.usedOnlineTiles).toBe(true);
    expect(second.attributionRendered).toBe(true);

    // Verify attribution badge actually changes bottom-right pixels vs showAttribution: false
    const noAttr = await renderTileMapWithSkia({
      width: 402,
      height: 300,
      scale: 2,
      region: SEOUL_REGION,
      style: 'standard',
      tileUrlTemplate: template,
      cacheDir,
      showAttribution: false,
    });
    expect(noAttr.attributionRendered).toBe(false);

    const withAttrDecoded = await decodePngToRgba(second.png);
    const noAttrDecoded = await decodePngToRgba(noAttr.png);
    let bottomRightDiffPixels = 0;
    const w = withAttrDecoded.width;
    const h = withAttrDecoded.height;
    for (let py = Math.floor(h * 0.85); py < h; py++) {
      for (let px = Math.floor(w * 0.65); px < w; px++) {
        const idx = (py * w + px) * 4;
        const dr = Math.abs(withAttrDecoded.rgba[idx]! - noAttrDecoded.rgba[idx]!);
        const dg = Math.abs(withAttrDecoded.rgba[idx + 1]! - noAttrDecoded.rgba[idx + 1]!);
        const db = Math.abs(withAttrDecoded.rgba[idx + 2]! - noAttrDecoded.rgba[idx + 2]!);
        if (dr + dg + db > 15) bottomRightDiffPixels++;
      }
    }
    expect(bottomRightDiffPixels).toBeGreaterThan(200);
  }, 15_000);

  test('falls back seamlessly to deterministic Skia vector tiles on HTTP 503 and timeout without throwing', async () => {
    const cacheDir503 = path.join(TEST_CACHE_DIR, 'fallback-503');
    fs.rmSync(cacheDir503, { recursive: true, force: true });

    // HTTP 503
    serverMode = 'error-503';
    receivedRequests = [];
    const res503 = await renderTileMapWithSkia({
      width: 402,
      height: 300,
      scale: 2,
      region: SEOUL_REGION,
      style: 'standard',
      tileUrlTemplate: `${mockBaseUrl}/tiles/{z}/{x}/{y}.png`,
      cacheDir: cacheDir503,
      fetchTimeoutMs: 1000,
    });

    expect(res503.png.byteLength).toBeGreaterThan(2000);
    expect(res503.networkFetches).toBe(0);
    expect(res503.synthesizedTiles).toBe(res503.tileCount);
    expect(res503.usedOnlineTiles).toBe(false);
    expect(res503.attributionRendered).toBe(false);

    // Timeout
    const cacheDirTimeout = path.join(TEST_CACHE_DIR, 'fallback-timeout');
    fs.rmSync(cacheDirTimeout, { recursive: true, force: true });
    serverMode = 'timeout';
    const resTimeout = await renderTileMapWithSkia({
      width: 402,
      height: 300,
      scale: 2,
      region: SEOUL_REGION,
      style: 'standard',
      tileUrlTemplate: `${mockBaseUrl}/tiles/{z}/{x}/{y}.png`,
      cacheDir: cacheDirTimeout,
      fetchTimeoutMs: 120,
    });

    expect(resTimeout.png.byteLength).toBeGreaterThan(2000);
    expect(resTimeout.networkFetches).toBe(0);
    expect(resTimeout.synthesizedTiles).toBe(resTimeout.tileCount);
    expect(resTimeout.usedOnlineTiles).toBe(false);
    expect(resTimeout.attributionRendered).toBe(false);

    serverMode = 'ok';
  }, 15_000);

  test('offlineOnly: true skips network completely and renders deterministic vector tiles', async () => {
    serverMode = 'ok';
    receivedRequests = [];
    const cacheDir = path.join(TEST_CACHE_DIR, 'seoul-offline');
    fs.rmSync(cacheDir, { recursive: true, force: true });

    const offline1 = await renderTileMapWithSkia({
      width: 402,
      height: 300,
      scale: 2,
      region: SEOUL_REGION,
      style: 'standard',
      tileUrlTemplate: `${mockBaseUrl}/tiles/{z}/{x}/{y}.png`,
      cacheDir,
      offlineOnly: true,
    });

    expect(receivedRequests.length).toBe(0);
    expect(offline1.networkFetches).toBe(0);
    expect(offline1.synthesizedTiles).toBe(offline1.tileCount);
    expect(offline1.usedOnlineTiles).toBe(false);
    expect(offline1.attributionRendered).toBe(false);

    // Save offline fallback PNG for agy visual QA
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    fs.writeFileSync(OFFLINE_PNG_PATH, offline1.png);

    const offline2 = await renderTileMapWithSkia({
      width: 402,
      height: 300,
      scale: 2,
      region: SEOUL_REGION,
      style: 'standard',
      tileUrlTemplate: `${mockBaseUrl}/tiles/{z}/{x}/{y}.png`,
      cacheDir,
      offlineOnly: true,
    });

    expect(receivedRequests.length).toBe(0);
    expect(offline2.cacheHits).toBe(offline2.tileCount);
    expect(offline2.synthesizedTiles).toBe(0);
    const hash1 = new Bun.CryptoHasher('sha256').update(offline1.png).digest('hex');
    const hash2 = new Bun.CryptoHasher('sha256').update(offline2.png).digest('hex');
    expect(hash1).toBe(hash2);
  }, 15_000);

  test('/api/map-tiles/:z/:x/:y.png proxy handler caches & serves tiles with CORS headers + MapTileCache IndexedDB helper', async () => {
    serverMode = 'ok';
    receivedRequests = [];
    const proxyCacheDir = path.join(TEST_CACHE_DIR, 'proxy-cache');
    fs.rmSync(proxyCacheDir, { recursive: true, force: true });

    const proxyOpts = {
      cacheDir: proxyCacheDir,
      tileUrlTemplate: `${mockBaseUrl}/tiles/{z}/{x}/{y}.png`,
    };

    // 1. Preflight OPTIONS
    const preflight = await handleMapTileProxyRequest(
      new Request('http://127.0.0.1:4173/api/map-tiles/12/3492/1587.png', { method: 'OPTIONS' }),
      proxyOpts
    );
    expect(preflight).not.toBeNull();
    expect(preflight!.status).toBe(204);
    expect(preflight!.headers.get('access-control-allow-origin')).toBe('*');

    // 2. First GET fetches from upstream mock server & caches
    const resp1 = await handleMapTileProxyRequest(
      new Request('http://127.0.0.1:4173/api/map-tiles/12/3492/1587.png?style=standard'),
      proxyOpts
    );
    expect(resp1).not.toBeNull();
    expect(resp1!.status).toBe(200);
    expect(resp1!.headers.get('content-type')).toBe('image/png');
    expect(resp1!.headers.get('access-control-allow-origin')).toBe('*');
    expect(resp1!.headers.get('x-openpeach-tile-source')).toBe('network');
    const bytes1 = new Uint8Array(await resp1!.arrayBuffer());
    expect(bytes1.byteLength).toBeGreaterThan(64);
    expect(receivedRequests.length).toBe(1);

    // 3. Second GET hits disk cache with 0 upstream fetches
    receivedRequests = [];
    const resp2 = await handleMapTileProxyRequest(
      new Request('http://127.0.0.1:4173/api/map-tiles/12/3492/1587.png?style=standard'),
      proxyOpts
    );
    expect(resp2).not.toBeNull();
    expect(resp2!.status).toBe(200);
    expect(resp2!.headers.get('x-openpeach-tile-source')).toBe('cache');
    expect(resp2!.headers.get('access-control-allow-origin')).toBe('*');
    expect(receivedRequests.length).toBe(0);

    // 4. Invalid coordinates return 400 with CORS
    const badResp = await handleMapTileProxyRequest(
      new Request('http://127.0.0.1:4173/api/map-tiles/99/0/0.png'),
      proxyOpts
    );
    expect(badResp).not.toBeNull();
    expect(badResp!.status).toBe(400);
    expect(badResp!.headers.get('access-control-allow-origin')).toBe('*');

    // 5. Browser IndexedDB cache helper (MapTileCache)
    const mockIDB = createMockIndexedDB();
    let fetchCount = 0;
    const proxyFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      fetchCount++;
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const proxied = await handleMapTileProxyRequest(new Request(`http://127.0.0.1:4173${url}`), proxyOpts);
      if (!proxied) return new Response('Not Found', { status: 404 });
      return proxied;
    }) as typeof fetch;

    const clientCache1 = new MapTileCache({
      indexedDB: mockIDB,
      fetchImpl: proxyFetch,
      proxyBaseUrl: '/api/map-tiles',
    });

    // First fetch hits proxy and stores into IndexedDB
    const tile1 = await clientCache1.fetchTile(12, 3492, 1587, 'standard');
    expect(tile1.source).toBe('network');
    expect(tile1.bytes.byteLength).toBe(bytes1.byteLength);
    expect(fetchCount).toBe(1);

    // Second fetch on same instance hits memory cache
    const tile2 = await clientCache1.fetchTile(12, 3492, 1587, 'standard');
    expect(tile2.source).toBe('memory');
    expect(fetchCount).toBe(1);
    clientCache1.close();

    // Fresh instance (empty memory, same IndexedDB) hits IndexedDB with 0 network fetches
    const clientCache2 = new MapTileCache({
      indexedDB: mockIDB,
      fetchImpl: proxyFetch,
      proxyBaseUrl: '/api/map-tiles',
    });
    const tile3 = await clientCache2.fetchTile(12, 3492, 1587, 'standard');
    expect(tile3.source).toBe('indexeddb');
    expect(tile3.bytes.byteLength).toBe(bytes1.byteLength);
    expect(fetchCount).toBe(1);

    await clientCache2.clear();
    const afterClear = await clientCache2.get(12, 3492, 1587, 'standard');
    expect(afterClear).toBeNull();
    clientCache2.close();
  }, 15_000);
});
