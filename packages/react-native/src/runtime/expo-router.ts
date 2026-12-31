/**
 * @openpeach/react-native — Expo Router Runtime Bridge (`expo-router.ts`)
 *
 * Browser-safe, zero-DOM-history file-based router runtime for Expo Router apps:
 *   - Typed `ExpoRouterManifest` route matching (static, index, `[id]`, `[...slug]`,
 *     `[[...slug]]`, route groups `(tabs)` / `(auth)`, `+not-found`)
 *   - Nested `_layout.tsx` composition via `<Slot>`, `<Stack>`, and `<Tabs>`
 *   - SceneTree-lowered navigation headers, iOS bottom tab bars, and modal overlays
 *   - Full hook suite: `useRouter`, `useLocalSearchParams`, `useGlobalSearchParams`,
 *     `usePathname`, `useSegments`, `useFocusEffect`, `useNavigation`
 *   - Bidirectional `Linking` / `MockBridgeBus` deep-link synchronization
 *     (e.g. `myapp://item/42?tab=info` -> `/item/42` with `{ id: '42', tab: 'info' }`)
 */

import React, {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from 'react';
import { mockBridgeBus } from './mock-bus.ts';
import { getActiveDevicePreset } from './expo-extended.ts';
import { getTabBarSfSymbolGlyph } from './sf-symbol-glyphs.ts';
import { SafeAreaInsetsContext } from '../index.ts';
import {
  IOS_FLOATING_TAB_BAR_MEASUREMENTS,
  IOS_NAVIGATION_BAR_MEASUREMENTS,
  type IOSFloatingTabBarMeasurement,
  type SafeAreaInsets,
  type Rgb255,
} from '../../../core/src/device-presets.ts';
import { iosSystemTextBoxHeight } from '../../../core/src/ios-system-font.ts';

/** `DefaultTheme.colors.background` of @react-navigation/native, the screens' background colour. */
const NAVIGATION_THEME_BACKGROUND = 'rgb(242, 242, 242)';

const NAVIGATION_IOS_FONTS = {
  regular: { fontFamily: 'System', fontWeight: '400' as const },
  medium: { fontFamily: 'System', fontWeight: '500' as const },
  bold: { fontFamily: 'System', fontWeight: '600' as const },
  heavy: { fontFamily: 'System', fontWeight: '700' as const },
};

export interface NavigationTheme {
  dark: boolean;
  colors: {
    primary: string;
    background: string;
    card: string;
    text: string;
    border: string;
    notification: string;
  };
  fonts: {
    regular: { fontFamily: string; fontWeight: string };
    medium: { fontFamily: string; fontWeight: string };
    bold: { fontFamily: string; fontWeight: string };
    heavy: { fontFamily: string; fontWeight: string };
  };
}

export const DefaultTheme: NavigationTheme = {
  dark: false,
  colors: {
    primary: 'rgb(0, 122, 255)',
    background: NAVIGATION_THEME_BACKGROUND,
    card: 'rgb(255, 255, 255)',
    text: 'rgb(28, 28, 30)',
    border: 'rgb(216, 216, 216)',
    notification: 'rgb(255, 59, 48)',
  },
  fonts: NAVIGATION_IOS_FONTS,
};

export const DarkTheme: NavigationTheme = {
  dark: true,
  colors: {
    primary: 'rgb(10, 132, 255)',
    background: 'rgb(1, 1, 1)',
    card: 'rgb(18, 18, 18)',
    text: 'rgb(229, 229, 231)',
    border: 'rgb(39, 39, 41)',
    notification: 'rgb(255, 69, 58)',
  },
  fonts: NAVIGATION_IOS_FONTS,
};

const NavigationThemeContext = createContext<NavigationTheme>(DefaultTheme);

export interface ThemeProviderProps {
  value?: NavigationTheme;
  children?: ReactNode;
}

export function ThemeProvider(props: ThemeProviderProps): ReactElement {
  return React.createElement(
    NavigationThemeContext.Provider,
    { value: props.value ?? DefaultTheme },
    props.children ?? null
  );
}

export function useTheme(): NavigationTheme {
  return useContext(NavigationThemeContext);
}

// ============================================================================
// 1. Typed Route Manifest & Navigation Types
// ============================================================================

export type ExpoRouterSegmentKind =
  | 'static'
  | 'index'
  | 'dynamic'
  | 'catch-all'
  | 'optional-catch-all'
  | 'group'
  | 'not-found';

export type ExpoRouterPresentation =
  | 'card'
  | 'modal'
  | 'transparentModal'
  | 'fullScreenModal'
  | 'containedModal'
  | 'formSheet';

export interface ExpoRouterSegment {
  raw: string;
  kind: ExpoRouterSegmentKind;
  paramName?: string;
  groupName?: string;
}

export interface ExpoRouterScreenOptions {
  title?: string;
  headerTitle?: string;
  headerShown?: boolean;
  presentation?: ExpoRouterPresentation;
  tabBarLabel?: string;
  tabBarShowLabel?: boolean;
  tabBarIcon?: (props: { focused: boolean; color: string; size: number }) => ReactNode;
  tabBarActiveTintColor?: string;
  tabBarInactiveTintColor?: string;
  tabBarStyle?: Record<string, unknown>;
  tabBarLabelStyle?: Record<string, unknown>;
  tabBarItemStyle?: Record<string, unknown>;
  tabBarButtonTestID?: string;
  href?: string | null;
  animation?: string;
  gestureEnabled?: boolean;
}

export interface ExpoRouterLayoutEntry {
  /** POSIX path relative to appDir without extension (e.g. `"_layout"`, `"(tabs)/_layout"`). */
  id: string;
  /** Directory prefix relative to appDir (e.g. `""`, `"(tabs)"`). */
  dirPath: string;
  /** Absolute file path on disk (optional when constructed synthetically in memory/browser). */
  filePath: string;
  /** POSIX relative path from projectDir. */
  relativePath: string;
  /** Enclosing route groups in order (e.g. `["tabs"]`). */
  groups: string[];
  /** Static `<Stack.Screen>` / `<Tabs.Screen>` options extracted at scan time. */
  screenOptions: Record<string, ExpoRouterScreenOptions>;
}

export interface ExpoRouterRouteEntry {
  /** Canonical route key relative to appDir without extension (e.g. `"(tabs)/index"`, `"item/[id]"`). */
  routeKey: string;
  /** Express-like URL pattern without route groups (e.g. `"/"`, `"/item/:id"`, `"/docs/*slug"`). */
  pattern: string;
  /** Expo Router pathname template (e.g. `"/"`, `"/settings"`, `"/item/[id]"`). */
  pathnamePattern: string;
  /** Absolute file path on disk. */
  filePath: string;
  /** POSIX relative path from projectDir. */
  relativePath: string;
  /** All segments including route groups. */
  segments: ExpoRouterSegment[];
  /** Public URL segments excluding route groups and trailing `index`. */
  urlSegments: ExpoRouterSegment[];
  /** Route groups enclosing this route (e.g. `["tabs"]`). */
  groups: string[];
  /** Ordered ancestor `_layout` IDs from root to nearest layout. */
  layoutChain: string[];
  isIndex: boolean;
  isNotFound: boolean;
  isDynamic: boolean;
  paramNames: string[];
  presentation: ExpoRouterPresentation;
  /** Deterministic ranking score: higher wins (static > dynamic > catch-all). */
  specificity: number;
}

export interface ExpoRouterManifest {
  appDir: string;
  appDirRelative: string;
  layouts: ExpoRouterLayoutEntry[];
  routes: ExpoRouterRouteEntry[];
  notFoundRoute?: ExpoRouterRouteEntry;
  initialRoute: string;
}

export type ExpoRouterHrefObject = {
  pathname: string;
  params?: Record<string, string | number | boolean | string[] | undefined | null>;
};

export type ExpoRouterHref = string | ExpoRouterHrefObject;

export type ExpoRouterParams = Record<string, string | string[]>;

export interface ExpoRouterMatchResult {
  matched: boolean;
  pathname: string;
  search: string;
  route: ExpoRouterRouteEntry | null;
  routeKey: string;
  segments: string[];
  params: ExpoRouterParams;
  presentation: ExpoRouterPresentation;
}

export interface ExpoRouterHistoryEntry {
  pathname: string;
  search: string;
  params: ExpoRouterParams;
  route: ExpoRouterRouteEntry | null;
  routeKey: string;
  segments: string[];
  matched: boolean;
  presentation: ExpoRouterPresentation;
}

export interface ExpoRouterInstance {
  push(href: ExpoRouterHref): void;
  replace(href: ExpoRouterHref): void;
  navigate(href: ExpoRouterHref): void;
  back(): void;
  canGoBack(): boolean;
  dismiss(count?: number): void;
  dismissAll(): void;
  canDismiss(): boolean;
  setParams(params: Record<string, string | number | boolean | string[] | undefined | null>): void;
}

export type ExpoRouterComponentMap = Record<string, ComponentType<any>>;

// ============================================================================
// 2. URL Parsing, Deep-Link Normalization & Route Matching
// ============================================================================

export function isModalPresentation(presentation?: ExpoRouterPresentation): boolean {
  return (
    presentation === 'modal' ||
    presentation === 'transparentModal' ||
    presentation === 'fullScreenModal' ||
    presentation === 'containedModal' ||
    presentation === 'formSheet'
  );
}

export function normalizePathname(raw: string): string {
  if (!raw || typeof raw !== 'string') return '/';
  let cleaned = raw.trim();
  const hashIdx = cleaned.indexOf('#');
  if (hashIdx >= 0) cleaned = cleaned.slice(0, hashIdx);
  const queryIdx = cleaned.indexOf('?');
  if (queryIdx >= 0) cleaned = cleaned.slice(0, queryIdx);
  if (!cleaned.startsWith('/')) cleaned = `/${cleaned}`;
  cleaned = cleaned.replace(/\/{2,}/g, '/');
  if (cleaned.length > 1 && cleaned.endsWith('/')) {
    cleaned = cleaned.slice(0, -1);
  }
  return cleaned || '/';
}

function parseQueryString(search: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!search) return out;
  const raw = search.startsWith('?') ? search.slice(1) : search;
  if (!raw) return out;
  for (const part of raw.split('&')) {
    if (!part) continue;
    const eqIdx = part.indexOf('=');
    const key = eqIdx >= 0 ? part.slice(0, eqIdx) : part;
    const val = eqIdx >= 0 ? part.slice(eqIdx + 1) : '';
    try {
      const decodedKey = decodeURIComponent(key.replace(/\+/g, ' '));
      const decodedVal = decodeURIComponent(val.replace(/\+/g, ' '));
      if (decodedKey) {
        out[decodedKey] = decodedVal;
      }
    } catch {
      if (key) out[key] = val;
    }
  }
  return out;
}

function serializeQueryParams(params: Record<string, string | string[]>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) {
      for (const item of v) {
        parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(item))}`);
      }
    } else {
      parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
    }
  }
  return parts.length > 0 ? `?${parts.join('&')}` : '';
}

/**
 * Converts a deep-link URL (`myapp://item/42?tab=info`, `https://app.example/item/42`)
 * or relative/absolute path into a normalized Expo Router href (`"/item/42?tab=info"`).
 */
export function parseDeepLinkToHref(url: string): string | null {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('/')) {
    const qIdx = trimmed.indexOf('?');
    const pathPart = normalizePathname(qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed);
    const searchPart = qIdx >= 0 ? trimmed.slice(qIdx).split('#')[0] ?? '' : '';
    return `${pathPart}${searchPart}`;
  }

  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.*)$/.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1]!.toLowerCase();
    const rest = schemeMatch[2] ?? '';
    const withoutHash = rest.split('#')[0] ?? '';
    const qIdx = withoutHash.indexOf('?');
    const authorityAndPath = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
    const searchPart = qIdx >= 0 ? withoutHash.slice(qIdx) : '';

    if (scheme === 'http' || scheme === 'https') {
      // Strip host for http/https universal links: https://example.com/item/42 -> /item/42
      const slashIdx = authorityAndPath.indexOf('/');
      const rawPath = slashIdx >= 0 ? authorityAndPath.slice(slashIdx) : '/';
      return `${normalizePathname(rawPath)}${searchPart}`;
    }

    // Custom app scheme: myapp://item/42?tab=info -> /item/42?tab=info
    // Note: authority segment ("item") is the first route segment!
    const rawPath = authorityAndPath ? `/${authorityAndPath}` : '/';
    return `${normalizePathname(rawPath)}${searchPart}`;
  }

  return null;
}

export function parseHref(href: ExpoRouterHref): {
  pathname: string;
  search: string;
  queryParams: Record<string, string>;
} {
  if (typeof href === 'string') {
    const deep = parseDeepLinkToHref(href);
    const effective = deep ?? (href.startsWith('/') ? href : `/${href}`);
    const hashIdx = effective.indexOf('#');
    const clean = hashIdx >= 0 ? effective.slice(0, hashIdx) : effective;
    const qIdx = clean.indexOf('?');
    const rawPath = qIdx >= 0 ? clean.slice(0, qIdx) : clean;
    const search = qIdx >= 0 ? clean.slice(qIdx) : '';
    return {
      pathname: normalizePathname(rawPath),
      search,
      queryParams: parseQueryString(search),
    };
  }

  let rawPath = typeof href?.pathname === 'string' ? href.pathname : '/';
  const remainingQuery: Record<string, string> = {};
  const inputParams = href?.params ?? {};
  const consumedKeys = new Set<string>();

  // Interpolate `[id]` and `[...slug]` placeholders if caller passed template pathname
  rawPath = rawPath.replace(/\[\[\.\.\.([^\]]+)\]\]|\[\.\.\.([^\]]+)\]|\[([^\]]+)\]/g, (full, optCatch, catchAll, dyn) => {
    const key = optCatch || catchAll || dyn;
    if (!key) return full;
    const val = inputParams[key];
    if (val === undefined || val === null) {
      return optCatch ? '' : full;
    }
    consumedKeys.add(key);
    if (Array.isArray(val)) {
      return val.map((v) => encodeURIComponent(String(v))).join('/');
    }
    return encodeURIComponent(String(val));
  });

  const qIdx = rawPath.indexOf('?');
  const existingQuery = qIdx >= 0 ? parseQueryString(rawPath.slice(qIdx)) : {};
  Object.assign(remainingQuery, existingQuery);

  for (const [k, v] of Object.entries(inputParams)) {
    if (consumedKeys.has(k) || v === undefined || v === null) continue;
    remainingQuery[k] = Array.isArray(v) ? v.join(',') : String(v);
  }

  const pathname = normalizePathname(qIdx >= 0 ? rawPath.slice(0, qIdx) : rawPath);
  const search = serializeQueryParams(remainingQuery);
  return { pathname, search, queryParams: remainingQuery };
}

function tryMatchRouteEntry(
  route: ExpoRouterRouteEntry,
  pathParts: string[]
): ExpoRouterParams | null {
  const urlSegs = route.urlSegments;
  const params: ExpoRouterParams = {};

  let pIdx = 0;
  for (let sIdx = 0; sIdx < urlSegs.length; sIdx++) {
    const seg = urlSegs[sIdx]!;
    if (seg.kind === 'catch-all') {
      if (pIdx >= pathParts.length) return null;
      const rest = pathParts.slice(pIdx).map((part) => {
        try {
          return decodeURIComponent(part);
        } catch {
          return part;
        }
      });
      if (seg.paramName) {
        params[seg.paramName] = rest;
      }
      return params;
    }
    if (seg.kind === 'optional-catch-all') {
      const rest = pathParts.slice(pIdx).map((part) => {
        try {
          return decodeURIComponent(part);
        } catch {
          return part;
        }
      });
      if (seg.paramName && rest.length > 0) {
        params[seg.paramName] = rest;
      }
      return params;
    }
    if (pIdx >= pathParts.length) {
      return null;
    }
    const part = pathParts[pIdx]!;
    if (seg.kind === 'dynamic') {
      if (seg.paramName) {
        try {
          params[seg.paramName] = decodeURIComponent(part);
        } catch {
          params[seg.paramName] = part;
        }
      }
      pIdx++;
    } else if (seg.kind === 'static') {
      if (part !== seg.raw) return null;
      pIdx++;
    }
  }

  if (pIdx !== pathParts.length) {
    return null;
  }
  return params;
}

interface CompiledRoute {
  route: ExpoRouterRouteEntry;
  order: number;
  specificity: number;
  displaySegments: string[];
}

interface RouteIndex {
  routesRef: ExpoRouterRouteEntry[];
  routesLen: number;
  staticMap: Map<string, CompiledRoute>;
  dynamicByLenAndFirst: Map<string, CompiledRoute[]>;
  dynamicWildcardByLen: Map<number, CompiledRoute[]>;
  catchAllByFirst: Map<string, CompiledRoute[]>;
  catchAllWildcard: CompiledRoute[];
}

const EMPTY_PATH_PARTS: string[] = [];
const routeIndexCache = new WeakMap<ExpoRouterManifest, RouteIndex>();

function compareCompiledRoutes(a: CompiledRoute, b: CompiledRoute): number {
  return b.specificity - a.specificity || a.order - b.order;
}

function beatsCandidate(candidate: CompiledRoute, currentBest: CompiledRoute | null): boolean {
  if (!currentBest) return true;
  return (
    candidate.specificity > currentBest.specificity ||
    (candidate.specificity === currentBest.specificity && candidate.order < currentBest.order)
  );
}

function buildRouteIndex(routes: ExpoRouterRouteEntry[]): RouteIndex {
  const staticMap = new Map<string, CompiledRoute>();
  const dynamicByLenAndFirst = new Map<string, CompiledRoute[]>();
  const dynamicWildcardByLen = new Map<number, CompiledRoute[]>();
  const catchAllByFirst = new Map<string, CompiledRoute[]>();
  const catchAllWildcard: CompiledRoute[] = [];

  for (let i = 0; i < routes.length; i++) {
    const route = routes[i]!;
    if (route.isNotFound) continue;

    const displaySegments: string[] = [];
    for (let s = 0; s < route.segments.length; s++) {
      const seg = route.segments[s]!;
      if (seg.kind !== 'index') {
        displaySegments.push(seg.raw);
      }
    }

    const compiled: CompiledRoute = {
      route,
      order: i,
      specificity: route.specificity,
      displaySegments,
    };

    const urlSegs = route.urlSegments;
    let hasDynamic = false;
    let hasCatchAllOrSpecial = false;

    for (let s = 0; s < urlSegs.length; s++) {
      const seg = urlSegs[s]!;
      if (seg.kind === 'static') {
        if (seg.raw.length === 0 || seg.raw.includes('/')) {
          hasCatchAllOrSpecial = true;
          break;
        }
      } else if (seg.kind === 'dynamic') {
        hasDynamic = true;
      } else {
        hasCatchAllOrSpecial = true;
        break;
      }
    }

    if (hasCatchAllOrSpecial) {
      const firstSeg = urlSegs[0];
      if (
        firstSeg &&
        firstSeg.kind === 'static' &&
        firstSeg.raw.length > 0 &&
        !firstSeg.raw.includes('/')
      ) {
        let bucket = catchAllByFirst.get(firstSeg.raw);
        if (!bucket) {
          bucket = [];
          catchAllByFirst.set(firstSeg.raw, bucket);
        }
        bucket.push(compiled);
      } else {
        catchAllWildcard.push(compiled);
      }
    } else if (!hasDynamic) {
      const staticKey =
        urlSegs.length === 0 ? '/' : `/${urlSegs.map((s) => s.raw).join('/')}`;
      const existing = staticMap.get(staticKey);
      if (!existing || beatsCandidate(compiled, existing)) {
        staticMap.set(staticKey, compiled);
      }
    } else {
      const len = urlSegs.length;
      const firstSeg = urlSegs[0]!;
      if (firstSeg.kind === 'static') {
        const key = `${len}:${firstSeg.raw}`;
        let bucket = dynamicByLenAndFirst.get(key);
        if (!bucket) {
          bucket = [];
          dynamicByLenAndFirst.set(key, bucket);
        }
        bucket.push(compiled);
      } else {
        let bucket = dynamicWildcardByLen.get(len);
        if (!bucket) {
          bucket = [];
          dynamicWildcardByLen.set(len, bucket);
        }
        bucket.push(compiled);
      }
    }
  }

  for (const bucket of dynamicByLenAndFirst.values()) {
    if (bucket.length > 1) bucket.sort(compareCompiledRoutes);
  }
  for (const bucket of dynamicWildcardByLen.values()) {
    if (bucket.length > 1) bucket.sort(compareCompiledRoutes);
  }
  for (const bucket of catchAllByFirst.values()) {
    if (bucket.length > 1) bucket.sort(compareCompiledRoutes);
  }
  if (catchAllWildcard.length > 1) {
    catchAllWildcard.sort(compareCompiledRoutes);
  }

  return {
    routesRef: routes,
    routesLen: routes.length,
    staticMap,
    dynamicByLenAndFirst,
    dynamicWildcardByLen,
    catchAllByFirst,
    catchAllWildcard,
  };
}

function getRouteIndex(manifest: ExpoRouterManifest): RouteIndex {
  const routes = manifest.routes;
  const cached = routeIndexCache.get(manifest);
  if (cached && cached.routesRef === routes && cached.routesLen === routes.length) {
    return cached;
  }
  const built = buildRouteIndex(routes);
  routeIndexCache.set(manifest, built);
  return built;
}

export function matchExpoRoute(
  manifest: ExpoRouterManifest | null,
  href: ExpoRouterHref
): ExpoRouterMatchResult {
  const { pathname, search, queryParams } = parseHref(href);

  if (manifest && Array.isArray(manifest.routes)) {
    const index = getRouteIndex(manifest);
    const pathParts = pathname === '/' ? EMPTY_PATH_PARTS : pathname.slice(1).split('/');

    let best: CompiledRoute | null = index.staticMap.get(pathname) ?? null;
    let bestParams: ExpoRouterParams | null = null;

    if (pathParts.length > 0) {
      const firstPart = pathParts[0]!;
      const firstBucket = index.dynamicByLenAndFirst.get(`${pathParts.length}:${firstPart}`);
      if (firstBucket) {
        for (let i = 0; i < firstBucket.length; i++) {
          const candidate = firstBucket[i]!;
          if (!beatsCandidate(candidate, best)) break;
          const params = tryMatchRouteEntry(candidate.route, pathParts);
          if (params !== null) {
            best = candidate;
            bestParams = params;
            break;
          }
        }
      }

      const wildBucket = index.dynamicWildcardByLen.get(pathParts.length);
      if (wildBucket) {
        for (let i = 0; i < wildBucket.length; i++) {
          const candidate = wildBucket[i]!;
          if (!beatsCandidate(candidate, best)) break;
          const params = tryMatchRouteEntry(candidate.route, pathParts);
          if (params !== null) {
            best = candidate;
            bestParams = params;
            break;
          }
        }
      }

      const catchAllFirst = index.catchAllByFirst.get(firstPart);
      if (catchAllFirst) {
        for (let i = 0; i < catchAllFirst.length; i++) {
          const candidate = catchAllFirst[i]!;
          if (!beatsCandidate(candidate, best)) break;
          const params = tryMatchRouteEntry(candidate.route, pathParts);
          if (params !== null) {
            best = candidate;
            bestParams = params;
            break;
          }
        }
      }
    }

    const catchAllWild = index.catchAllWildcard;
    for (let i = 0; i < catchAllWild.length; i++) {
      const candidate = catchAllWild[i]!;
      if (!beatsCandidate(candidate, best)) break;
      const params = tryMatchRouteEntry(candidate.route, pathParts);
      if (params !== null) {
        best = candidate;
        bestParams = params;
        break;
      }
    }

    if (best !== null) {
      const mergedParams: ExpoRouterParams = bestParams
        ? { ...queryParams, ...bestParams }
        : { ...queryParams };
      return {
        matched: true,
        pathname,
        search,
        route: best.route,
        routeKey: best.route.routeKey,
        segments: best.displaySegments.slice(),
        params: mergedParams,
        presentation: best.route.presentation,
      };
    }
  }

  const notFound = manifest?.notFoundRoute ?? null;
  return {
    matched: false,
    pathname,
    search,
    route: notFound,
    routeKey: notFound ? notFound.routeKey : '+not-found',
    segments: ['+not-found'],
    params: { ...queryParams },
    presentation: 'card',
  };
}

// ============================================================================
// 3. Reactive ExpoRouterStore (Zero DOM History API dependency)
// ============================================================================

export type ExpoRouterListener = (entry: ExpoRouterHistoryEntry) => void;

export interface CreateExpoRouterStoreOptions {
  manifest?: ExpoRouterManifest | null;
  components?: ExpoRouterComponentMap;
  initialUrl?: string;
  scheme?: string;
  syncLinking?: boolean;
}

export class ExpoRouterStore {
  private manifest: ExpoRouterManifest | null = null;
  private components: Map<string, ComponentType<any>> = new Map();
  private history: ExpoRouterHistoryEntry[] = [];
  private index = 0;
  private scheme = 'myapp';
  private listeners = new Set<ExpoRouterListener>();
  private unsubLinking: (() => void) | null = null;
  private unsubCallLog: (() => void) | null = null;
  private syncingFromRouter = false;

  constructor(options: CreateExpoRouterStoreOptions = {}) {
    if (options.scheme) this.scheme = options.scheme;
    if (options.components) {
      this.registerComponents(options.components);
    }
    this.manifest = options.manifest ?? null;
    const initialHref =
      options.initialUrl ??
      parseDeepLinkToHref(mockBridgeBus.getInitialURL() ?? '') ??
      this.manifest?.initialRoute ??
      '/';
    this.history = [this.createEntry(initialHref)];
    this.index = 0;

    if (options.syncLinking !== false) {
      this.attachLinkingSync();
    }
  }

  private createEntry(href: ExpoRouterHref): ExpoRouterHistoryEntry {
    const m = matchExpoRoute(this.manifest, href);
    return {
      pathname: m.pathname,
      search: m.search,
      params: m.params,
      route: m.route,
      routeKey: m.routeKey,
      segments: m.segments,
      matched: m.matched,
      presentation: m.presentation,
    };
  }

  private emit(): void {
    const current = this.getCurrentEntry();
    for (const listener of Array.from(this.listeners)) {
      listener(current);
    }
  }

  private syncUrlToMockBus(entry: ExpoRouterHistoryEntry): void {
    if (this.syncingFromRouter) return;
    this.syncingFromRouter = true;
    try {
      const normalized = entry.pathname === '/' ? '' : entry.pathname.slice(1);
      const url = `${this.scheme}://${normalized}${entry.search}`;
      mockBridgeBus.setInitialURL(url);
    } finally {
      this.syncingFromRouter = false;
    }
  }

  private attachLinkingSync(): void {
    this.detachLinkingSync();

    this.unsubLinking = mockBridgeBus.addLinkingListener(({ url }) => {
      if (this.syncingFromRouter) return;
      const href = parseDeepLinkToHref(url);
      if (href) {
        this.push(href, true);
      }
    });

    this.unsubCallLog = mockBridgeBus.onCallLog((entry) => {
      if (this.syncingFromRouter) return;
      if (
        entry.module === 'Linking' &&
        entry.method === 'openURL' &&
        entry.status === 'ok' &&
        typeof entry.args?.[0] === 'string'
      ) {
        const href = parseDeepLinkToHref(entry.args[0]);
        if (href) {
          this.push(href, true);
        }
      }
    });
  }

  detachLinkingSync(): void {
    if (this.unsubLinking) {
      this.unsubLinking();
      this.unsubLinking = null;
    }
    if (this.unsubCallLog) {
      this.unsubCallLog();
      this.unsubCallLog = null;
    }
  }

  setManifest(manifest: ExpoRouterManifest | null, initialUrl?: string): void {
    this.manifest = manifest;
    const current = this.history[this.index];
    const targetHref =
      initialUrl ??
      (current ? `${current.pathname}${current.search}` : manifest?.initialRoute ?? '/');
    this.history = [this.createEntry(targetHref)];
    this.index = 0;
    this.emit();
  }

  getManifest(): ExpoRouterManifest | null {
    return this.manifest;
  }

  registerComponents(components: ExpoRouterComponentMap): void {
    for (const [key, comp] of Object.entries(components)) {
      if (comp) {
        this.components.set(key, comp);
      }
    }
  }

  getComponent(key: string): ComponentType<any> | undefined {
    return this.components.get(key);
  }

  getCurrentEntry(): ExpoRouterHistoryEntry {
    return this.history[this.index] ?? this.createEntry('/');
  }

  getPreviousNonModalEntry(): ExpoRouterHistoryEntry | null {
    for (let i = this.index - 1; i >= 0; i--) {
      const entry = this.history[i];
      if (entry && !isModalPresentation(entry.presentation)) {
        return entry;
      }
    }
    return null;
  }

  getHistory(): readonly ExpoRouterHistoryEntry[] {
    return this.history.slice(0, this.index + 1);
  }

  subscribe(listener: ExpoRouterListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  push(href: ExpoRouterHref, fromDeepLink = false): void {
    const nextEntry = this.createEntry(href);
    this.history = [...this.history.slice(0, this.index + 1), nextEntry];
    this.index = this.history.length - 1;
    mockBridgeBus.recordCall({
      module: 'expo-router',
      method: fromDeepLink ? 'deepLinkNavigate' : 'push',
      args: [href],
      status: 'ok',
      result: { pathname: nextEntry.pathname, routeKey: nextEntry.routeKey, matched: nextEntry.matched },
    });
    if (!fromDeepLink) {
      this.syncUrlToMockBus(nextEntry);
    }
    this.emit();
  }

  replace(href: ExpoRouterHref): void {
    const nextEntry = this.createEntry(href);
    const updated = this.history.slice(0, this.index + 1);
    updated[this.index] = nextEntry;
    this.history = updated;
    mockBridgeBus.recordCall({
      module: 'expo-router',
      method: 'replace',
      args: [href],
      status: 'ok',
      result: { pathname: nextEntry.pathname, routeKey: nextEntry.routeKey, matched: nextEntry.matched },
    });
    this.syncUrlToMockBus(nextEntry);
    this.emit();
  }

  /** Replaces the current entry with `route` itself, for routes that share their URL with another. */
  replaceWithRoute(route: ExpoRouterRouteEntry): void {
    const nextEntry: ExpoRouterHistoryEntry = {
      pathname: normalizePathname(route.pathnamePattern),
      search: '',
      params: {},
      route,
      routeKey: route.routeKey,
      segments: route.segments.filter((s) => s.kind !== 'index').map((s) => s.raw),
      matched: true,
      presentation: route.presentation,
    };
    this.history = [...this.history.slice(0, this.index), nextEntry];
    this.syncUrlToMockBus(nextEntry);
    this.emit();
  }

  navigate(href: ExpoRouterHref): void {
    const candidate = this.createEntry(href);
    const current = this.getCurrentEntry();
    if (candidate.pathname === current.pathname && candidate.search === current.search) {
      return;
    }
    this.push(href);
  }

  canGoBack(): boolean {
    return this.index > 0;
  }

  back(): void {
    if (!this.canGoBack()) return;
    this.index -= 1;
    this.history = this.history.slice(0, this.index + 1);
    const current = this.getCurrentEntry();
    mockBridgeBus.recordCall({
      module: 'expo-router',
      method: 'back',
      status: 'ok',
      result: { pathname: current.pathname, routeKey: current.routeKey },
    });
    this.syncUrlToMockBus(current);
    this.emit();
  }

  canDismiss(): boolean {
    return this.index > 0;
  }

  dismiss(count = 1): void {
    const steps = Math.max(1, Math.floor(count));
    for (let i = 0; i < steps && this.canGoBack(); i++) {
      this.index -= 1;
    }
    this.history = this.history.slice(0, this.index + 1);
    const current = this.getCurrentEntry();
    this.syncUrlToMockBus(current);
    this.emit();
  }

  dismissAll(): void {
    if (this.index === 0) return;
    this.index = 0;
    this.history = this.history.slice(0, 1);
    const current = this.getCurrentEntry();
    this.syncUrlToMockBus(current);
    this.emit();
  }

  setParams(params: Record<string, string | number | boolean | string[] | undefined | null>): void {
    const current = this.getCurrentEntry();
    const nextParams: ExpoRouterParams = { ...current.params };
    for (const [k, v] of Object.entries(params ?? {})) {
      if (v === undefined || v === null) {
        delete nextParams[k];
      } else if (Array.isArray(v)) {
        nextParams[k] = v.map(String);
      } else {
        nextParams[k] = String(v);
      }
    }
    const pathParamSet = new Set(current.route?.paramNames ?? []);
    const queryOnly: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(nextParams)) {
      if (!pathParamSet.has(k)) {
        queryOnly[k] = v;
      }
    }
    const updatedEntry: ExpoRouterHistoryEntry = {
      ...current,
      params: nextParams,
      search: serializeQueryParams(queryOnly),
    };
    const nextHistory = [...this.history];
    nextHistory[this.index] = updatedEntry;
    this.history = nextHistory;
    mockBridgeBus.recordCall({
      module: 'expo-router',
      method: 'setParams',
      args: [params],
      status: 'ok',
      result: { pathname: updatedEntry.pathname, params: updatedEntry.params },
    });
    this.syncUrlToMockBus(updatedEntry);
    this.emit();
  }

  reset(initialUrl = '/'): void {
    this.manifest = null;
    this.components.clear();
    this.history = [this.createEntry(initialUrl)];
    this.index = 0;
    this.emit();
  }

  asRouter(): ExpoRouterInstance {
    return {
      push: (href) => this.push(href),
      replace: (href) => this.replace(href),
      navigate: (href) => this.navigate(href),
      back: () => this.back(),
      canGoBack: () => this.canGoBack(),
      dismiss: (count) => this.dismiss(count),
      dismissAll: () => this.dismissAll(),
      canDismiss: () => this.canDismiss(),
      setParams: (params) => this.setParams(params),
    };
  }
}

export function createExpoRouterStore(options?: CreateExpoRouterStoreOptions): ExpoRouterStore {
  return new ExpoRouterStore(options);
}

export const expoRouterStore = new ExpoRouterStore();

export function resetExpoRouterStore(initialUrl = '/'): void {
  expoRouterStore.reset(initialUrl);
}

export const router: ExpoRouterInstance = expoRouterStore.asRouter();

// ============================================================================
// 4. React Contexts & Hooks
// ============================================================================

interface RouterContextValue {
  store: ExpoRouterStore;
  entry: ExpoRouterHistoryEntry;
}

interface SlotContextValue {
  childElement: ReactNode;
  layoutEntry: ExpoRouterLayoutEntry | null;
  activeEntry: ExpoRouterHistoryEntry;
  underlyingElement: ReactNode | null;
}

interface RouteFocusContextValue {
  routeKey: string;
  isFocused: boolean;
}

const RouterContext = createContext<RouterContextValue | null>(null);
const SlotContext = createContext<SlotContextValue | null>(null);
const RouteFocusContext = createContext<RouteFocusContextValue>({
  routeKey: '',
  isFocused: true,
});

function useRouterStoreContext(): RouterContextValue {
  const ctx = useContext(RouterContext);
  if (ctx) return ctx;
  return {
    store: expoRouterStore,
    entry: expoRouterStore.getCurrentEntry(),
  };
}

export function useRouter(): ExpoRouterInstance {
  const { store } = useRouterStoreContext();
  return useMemo(() => store.asRouter(), [store]);
}

export function useLocalSearchParams<
  T extends Record<string, string | string[]> = ExpoRouterParams,
>(): T {
  const { entry } = useRouterStoreContext();
  return entry.params as T;
}

export function useGlobalSearchParams<
  T extends Record<string, string | string[]> = ExpoRouterParams,
>(): T {
  const { entry } = useRouterStoreContext();
  return entry.params as T;
}

export function usePathname(): string {
  const { entry } = useRouterStoreContext();
  return entry.pathname;
}

export function useSegments(): string[] {
  const { entry } = useRouterStoreContext();
  return entry.segments;
}

export function useFocusEffect(effect: () => void | (() => void)): void {
  const focusCtx = useContext(RouteFocusContext);
  const { entry } = useRouterStoreContext();
  const activeKey = `${focusCtx.routeKey || entry.routeKey}:${focusCtx.isFocused ? '1' : '0'}`;

  useEffect(() => {
    if (!focusCtx.isFocused) return;
    const cleanup = effect();
    return () => {
      if (typeof cleanup === 'function') {
        cleanup();
      }
    };
  }, [effect, activeKey, focusCtx.isFocused]);
}

export function useNavigation() {
  const r = useRouter();
  return useMemo(
    () => ({
      navigate: (nameOrHref: string, params?: Record<string, string>) => {
        if (nameOrHref.startsWith('/')) {
          r.navigate(params ? { pathname: nameOrHref, params } : nameOrHref);
        } else {
          r.navigate(params ? { pathname: `/${nameOrHref}`, params } : `/${nameOrHref}`);
        }
      },
      goBack: () => r.back(),
      canGoBack: () => r.canGoBack(),
      setOptions: (_options: ExpoRouterScreenOptions) => {},
    }),
    [r]
  );
}

export function useRootNavigationState() {
  const { store, entry } = useRouterStoreContext();
  const history = store.getHistory();
  return {
    key: 'expo-router-root',
    index: history.length - 1,
    routes: history.map((h, i) => ({
      key: `${h.routeKey}-${i}`,
      name: h.routeKey,
      path: h.pathname,
      params: h.params,
    })),
    stale: false,
    type: 'stack',
    current: entry,
  };
}

// ============================================================================
// 5. SceneTree-Lowered Navigation Components (`Slot`, `Stack`, `Tabs`, `Link`,
//    `Redirect`, `Unmatched`, `ExpoRouterProvider`)
// ============================================================================

export function Unmatched(props: { pathname?: string } = {}): ReactElement {
  const { entry } = useRouterStoreContext();
  const r = useRouter();
  const targetPath = props.pathname ?? entry.pathname;

  return React.createElement(
    'View',
    {
      testID: 'expo-router-not-found',
      style: {
        flex: 1,
        backgroundColor: '#F2F2F7',
        justifyContent: 'center',
        alignItems: 'center',
        padding: 24,
        gap: 12,
      },
    },
    React.createElement(
      'Text',
      {
        testID: 'expo-router-not-found-title',
        style: { fontSize: 22, fontWeight: '700', color: '#1C1C1E' },
      },
      'Unmatched Route'
    ),
    React.createElement(
      'Text',
      {
        testID: 'expo-router-not-found-path',
        style: { fontSize: 15, color: '#636366' },
      },
      `Page could not be found: ${targetPath}`
    ),
    React.createElement(
      'Pressable',
      {
        testID: 'expo-router-not-found-home',
        onPress: () => {
          r.dismissAll();
          r.replace('/');
        },
        style: {
          marginTop: 8,
          paddingHorizontal: 18,
          paddingVertical: 10,
          borderRadius: 10,
          backgroundColor: '#007AFF',
        },
      },
      React.createElement(
        'Text',
        { style: { color: '#FFFFFF', fontSize: 15, fontWeight: '600' } },
        'Go Home'
      )
    )
  );
}

export function Slot(): ReactElement | null {
  const slot = useContext(SlotContext);
  if (!slot || slot.childElement == null) {
    return null;
  }
  return React.createElement(
    'View',
    { testID: 'expo-router-slot', style: { flex: 1 } },
    slot.childElement
  );
}

export interface StackScreenProps {
  name?: string;
  options?: ExpoRouterScreenOptions | ((args: { route: { name: string; params: ExpoRouterParams } }) => ExpoRouterScreenOptions);
}

function StackScreen(_props: StackScreenProps): null {
  return null;
}
StackScreen.displayName = 'ExpoRouterStackScreen';

export interface ProtectedProps {
  guard: boolean;
  /** Where to go when `guard` is false. Defaults to the previous screen, else the first open one. */
  redirectTo?: ExpoRouterHref;
  children?: ReactNode;
}

function Protected(_props: ProtectedProps): null {
  return null;
}
Protected.displayName = 'ExpoRouterProtected';

interface GuardedScreen {
  name: string;
  redirectTo?: ExpoRouterHref;
}

/** Lifts screens out of `<Protected>`: `open` can be shown, `blocked` sit behind a failing guard. */
function resolveGuards(children: ReactNode): { open: ReactElement[]; blocked: GuardedScreen[] } {
  const open: ReactElement[] = [];
  const blocked: GuardedScreen[] = [];
  const visit = (nodes: ReactNode, failed: ProtectedProps | null): void => {
    Children.forEach(nodes, (child) => {
      if (!isValidElement(child)) return;
      if (child.type === Protected) {
        const guardProps = child.props as ProtectedProps;
        visit(guardProps.children, failed ?? (guardProps.guard ? null : guardProps));
        return;
      }
      const name = (child.props as { name?: string }).name;
      if (!failed) open.push(child);
      else if (name) blocked.push({ name, redirectTo: failed.redirectTo });
    });
  };
  visit(children, null);
  return { open, blocked };
}

function isRouteOfScreen(routeKey: string, layoutDir: string, screenName: string): boolean {
  const name = screenName.replace(/^\/+|\/+$/g, '');
  const fullKey = layoutDir ? `${layoutDir}/${name}` : name;
  return routeKey === fullKey || routeKey.startsWith(`${fullKey}/`);
}

/** Leaves the active route when it is behind a failing guard. Returns whether it is. */
function useBlockedRouteExit(
  blocked: GuardedScreen[],
  open: ReactElement[],
  initialRouteName: string | undefined
): boolean {
  const { store, entry } = useRouterStoreContext();
  const layoutDir = useContext(SlotContext)?.layoutEntry?.dirPath ?? '';
  const guardOf = (routeKey: string) => blocked.find((s) => isRouteOfScreen(routeKey, layoutDir, s.name));
  const activeGuard = guardOf(entry.routeKey);

  useEffect(() => {
    if (!activeGuard || store.getCurrentEntry() !== entry) return;
    if (activeGuard.redirectTo !== undefined) {
      store.replace(activeGuard.redirectTo);
      return;
    }
    if (store.canGoBack()) {
      store.back();
      return;
    }
    const openRoutes = (store.getManifest()?.routes ?? []).filter(
      (route) => !route.isNotFound && !route.isDynamic && !guardOf(route.routeKey)
    );
    const preferred = [initialRouteName, 'index', ...open.map((s) => (s.props as { name?: string }).name)];
    for (const name of preferred) {
      const candidates = name ? openRoutes.filter((r) => isRouteOfScreen(r.routeKey, layoutDir, name)) : [];
      const target = candidates.find((r) => r.isIndex) ?? candidates[0];
      if (target) {
        store.replaceWithRoute(target);
        return;
      }
    }
  });

  return activeGuard !== undefined;
}

export interface StackProps {
  screenOptions?: ExpoRouterScreenOptions;
  initialRouteName?: string;
  children?: ReactNode;
}

function resolveScreenOptions(
  raw: StackScreenProps['options'],
  routeName: string,
  params: ExpoRouterParams
): ExpoRouterScreenOptions {
  if (!raw) return {};
  if (typeof raw === 'function') {
    try {
      return raw({ route: { name: routeName, params } }) ?? {};
    } catch {
      return {};
    }
  }
  return raw;
}

function matchDeclaredScreenName(
  declaredName: string,
  activeEntry: ExpoRouterHistoryEntry,
  layoutDirPrefix: string
): boolean {
  if (!declaredName) return false;
  const normalizedDeclared = declaredName.replace(/^\/+|\/+$/g, '');
  const fullKey = layoutDirPrefix
    ? `${layoutDirPrefix}/${normalizedDeclared}`
    : normalizedDeclared;
  if (activeEntry.routeKey === fullKey || activeEntry.routeKey === normalizedDeclared) {
    return true;
  }
  if (activeEntry.routeKey.startsWith(`${fullKey}/`)) {
    return true;
  }
  if (
    normalizedDeclared === 'index' &&
    (activeEntry.pathname === '/' || activeEntry.routeKey === `${layoutDirPrefix}/index`)
  ) {
    return true;
  }
  return false;
}

export function Stack(props: StackProps = {}): ReactElement {
  const { store, entry } = useRouterStoreContext();
  const slot = useContext(SlotContext);
  const r = useRouter();

  const layoutDir = slot?.layoutEntry?.dirPath ?? '';
  const { open, blocked } = resolveGuards(props.children);
  const isBlocked = useBlockedRouteExit(blocked, open, props.initialRouteName);
  const declaredScreens: Array<{ name: string; options: ExpoRouterScreenOptions }> = [];
  open.forEach((child) => {
    if (isValidElement<StackScreenProps>(child) && child.props?.name) {
      declaredScreens.push({
        name: child.props.name,
        options: resolveScreenOptions(child.props.options, child.props.name, entry.params),
      });
    }
  });

  const matchedDeclared = declaredScreens.find((s) =>
    matchDeclaredScreenName(s.name, entry, layoutDir)
  );
  const manifestDeclared =
    slot?.layoutEntry?.screenOptions?.[entry.routeKey] ??
    (matchedDeclared ? slot?.layoutEntry?.screenOptions?.[matchedDeclared.name] : undefined);

  const mergedOptions: ExpoRouterScreenOptions = {
    headerShown: true,
    ...(props.screenOptions ?? {}),
    ...(manifestDeclared ?? {}),
    ...(matchedDeclared?.options ?? {}),
  };

  const effectivePresentation: ExpoRouterPresentation =
    mergedOptions.presentation ?? entry.presentation ?? 'card';
  const showAsModal = isModalPresentation(effectivePresentation);
  const headerShown = mergedOptions.headerShown !== false;
  // native-stack falls back to the route name: the route key relative to this layout.
  const headerTitle =
    mergedOptions.title ??
    matchedDeclared?.name ??
    (layoutDir && entry.routeKey.startsWith(`${layoutDir}/`)
      ? entry.routeKey.slice(layoutDir.length + 1)
      : entry.routeKey);
  const insets = useContext(SafeAreaInsetsContext);

  const activeChild = slot?.childElement ?? null;

  if (isBlocked) {
    return React.createElement('View', { testID: 'expo-router-stack', style: { flex: 1 } });
  }

  if (showAsModal) {
    const modalContent = React.createElement(
      'View',
      {
        testID: 'expo-router-modal',
        style: {
          position: 'absolute',
          left: 0,
          top: 0,
          right: 0,
          bottom: 0,
          zIndex: 1050,
          backgroundColor:
            effectivePresentation === 'transparentModal'
              ? 'rgba(0, 0, 0, 0.25)'
              : 'rgba(0, 0, 0, 0.45)',
          justifyContent:
            effectivePresentation === 'fullScreenModal' ? 'flex-start' : 'flex-end',
        },
      },
      React.createElement(
        'View',
        {
          testID: 'expo-router-modal-sheet',
          style: {
            width: '100%',
            minHeight: effectivePresentation === 'fullScreenModal' ? '100%' : 360,
            backgroundColor: '#FFFFFF',
            borderRadius: effectivePresentation === 'fullScreenModal' ? 0 : 24,
            padding: 16,
            gap: 12,
          },
        },
        React.createElement(
          'View',
          {
            testID: 'expo-router-modal-header',
            style: {
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingBottom: 8,
            },
          },
          React.createElement(
            'Text',
            {
              testID: 'expo-router-modal-title',
              style: { fontSize: 17, fontWeight: '600', color: '#1C1C1E' },
            },
            headerTitle
          ),
          React.createElement(
            'Pressable',
            {
              testID: 'expo-router-modal-dismiss',
              onPress: () => r.back(),
              style: {
                paddingHorizontal: 12,
                paddingVertical: 6,
                borderRadius: 8,
                backgroundColor: '#E5E5EA',
              },
            },
            React.createElement(
              'Text',
              { style: { fontSize: 14, fontWeight: '600', color: '#007AFF' } },
              'Close'
            )
          )
        ),
        React.createElement(
          'View',
          { testID: 'expo-router-modal-body', style: { flex: 1 } },
          activeChild
        )
      )
    );

    return React.createElement(
      'View',
      { testID: 'expo-router-stack', style: { flex: 1, position: 'relative' } },
      slot?.underlyingElement ?? null,
      modalContent
    );
  }

  const bar = IOS_NAVIGATION_BAR_MEASUREMENTS[getActiveDevicePreset().id];
  if (headerShown && !bar) {
    throw new Error(`expo-router Stack: no measured UINavigationBar for ${getActiveDevicePreset().id}`);
  }
  const headerHeight = headerShown && bar ? insets.top + bar.barHeightPt : 0;
  return React.createElement(
    'View',
    { testID: 'expo-router-stack', style: { flex: 1, flexDirection: 'column' } },
    headerShown && bar
      ? React.createElement(
          'View',
          {
            testID: 'expo-router-stack-header',
            style: { height: headerHeight, backgroundColor: rgbCss(bar.backgroundColor) },
          },
          store.canGoBack()
            ? React.createElement('Pressable', {
                testID: 'expo-router-stack-back',
                onPress: () => r.back(),
                style: { position: 'absolute', left: 0, top: insets.top, width: bar.barHeightPt, height: bar.barHeightPt },
              })
            : null,
          React.createElement(
            'Text',
            {
              testID: 'expo-router-stack-title',
              style: {
                position: 'absolute',
                left: 0,
                right: 0,
                top:
                  insets.top +
                  bar.titleCenterYPt -
                  iosSystemTextBoxHeight(1, bar.titleFontSizePt, getActiveDevicePreset().scale) / 2,
                textAlign: 'center',
                fontSize: bar.titleFontSizePt,
                fontWeight: String(bar.titleFontWeight),
                color: rgbCss(bar.titleColor),
              },
            },
            headerTitle
          )
        )
      : null,
    React.createElement(
      'View',
      {
        testID: 'expo-router-stack-content',
        // react-native-screens gives each screen the navigation theme's background.
        style: { flex: 1, backgroundColor: NAVIGATION_THEME_BACKGROUND },
      },
      React.createElement(
        SafeAreaInsetsContext.Provider,
        { value: headerShown ? { ...insets, top: 0 } : insets },
        activeChild
      )
    ),
    headerShown && bar
      ? React.createElement('View', {
          testID: 'expo-router-stack-header-shadow',
          style: {
            position: 'absolute',
            left: 0,
            right: 0,
            top: headerHeight,
            height: bar.shadowHeightPt,
            backgroundColor: `rgba(${bar.shadowColorRgba.join(', ')})`,
          },
        })
      : null
  );
}
Stack.Screen = StackScreen;
Stack.Protected = Protected;

export interface TabsScreenProps {
  name?: string;
  options?: ExpoRouterScreenOptions;
}

function TabsScreen(_props: TabsScreenProps): null {
  return null;
}
TabsScreen.displayName = 'ExpoRouterTabsScreen';

export interface TabsProps {
  screenOptions?: ExpoRouterScreenOptions & Record<string, unknown>;
  initialRouteName?: string;
  /** @react-navigation/bottom-tabs `tabBar`: renders the bar from `{ state, descriptors, navigation, insets }`. */
  tabBar?: (props: BottomTabBarProps) => ReactNode;
  children?: ReactNode;
}

interface BottomTabBarProps {
  state: { index: number; routes: Array<{ key: string; name: string }> };
  descriptors: Record<string, { options: Record<string, unknown> }>;
  navigation: { navigate: (name: string) => void };
  insets: SafeAreaInsets;
}

/**
 * @react-navigation/elements `Header` on a portrait iPhone: `getDefaultHeaderHeight` is 44 plus the
 * top inset, on the theme's card colour, with an iOS shadow of the border colour at opacity 0.85
 * and a hairline offset.
 */
const ELEMENTS_HEADER_HEIGHT_IOS_PORTRAIT = 44;
const NAVIGATION_THEME_CARD = 'rgb(255, 255, 255)';
const NAVIGATION_THEME_TEXT = 'rgb(28, 28, 30)';
const ELEMENTS_HEADER_SHADOW = 'rgba(216, 216, 216, 0.85)';

function ElementsHeader(props: { title: string; insets: SafeAreaInsets }): ReactElement {
  const height = props.insets.top + ELEMENTS_HEADER_HEIGHT_IOS_PORTRAIT;
  return React.createElement(
    'View',
    { testID: 'navigation-header', style: { height, backgroundColor: NAVIGATION_THEME_CARD } },
    React.createElement(
      'Text',
      {
        style: {
          position: 'absolute',
          left: 0,
          right: 0,
          top: props.insets.top + (ELEMENTS_HEADER_HEIGHT_IOS_PORTRAIT - iosSystemTextBoxHeight(1, 17, getActiveDevicePreset().scale)) / 2,
          textAlign: 'center',
          fontSize: 17,
          fontWeight: '600',
          color: NAVIGATION_THEME_TEXT,
        },
      },
      props.title
    ),
    React.createElement('View', {
      style: {
        position: 'absolute',
        left: 0,
        right: 0,
        top: height,
        height: 1 / getActiveDevicePreset().scale,
        backgroundColor: ELEMENTS_HEADER_SHADOW,
      },
    })
  );
}

interface TabItemDescriptor {
  name: string;
  title: string;
  href: string;
  routeKey: string;
}

export function Tabs(props: TabsProps = {}): ReactElement {
  const { store, entry } = useRouterStoreContext();
  const insets = useContext(SafeAreaInsetsContext);
  const slot = useContext(SlotContext);
  const r = useRouter();
  const manifest = store.getManifest();
  const layoutDir = slot?.layoutEntry?.dirPath ?? '';

  const { open, blocked } = resolveGuards(props.children);
  const isBlocked = useBlockedRouteExit(blocked, open, props.initialRouteName);
  const declaredTabs: TabItemDescriptor[] = [];
  open.forEach((child) => {
    if (isValidElement<TabsScreenProps>(child) && child.props?.name) {
      const name = child.props.name;
      const opts = child.props.options ?? {};
      if (opts.href === null) return;
      const routeKey = layoutDir ? `${layoutDir}/${name}` : name;
      const href =
        typeof opts.href === 'string'
          ? opts.href
          : name === 'index'
            ? '/'
            : `/${name}`;
      declaredTabs.push({
        name,
        title: opts.tabBarLabel ?? opts.title ?? (name === 'index' ? 'Home' : name),
        href,
        routeKey,
      });
    }
  });

  // Fallback: auto-discover sibling tab routes from the manifest when Tabs has no explicit Screens
  if (declaredTabs.length === 0 && manifest) {
    for (const rt of manifest.routes) {
      if (rt.isNotFound || blocked.some((s) => isRouteOfScreen(rt.routeKey, layoutDir, s.name))) continue;
      const rtDir = rt.routeKey.includes('/')
        ? rt.routeKey.slice(0, rt.routeKey.lastIndexOf('/'))
        : '';
      if (rtDir === layoutDir) {
        const leaf = rt.routeKey.includes('/')
          ? rt.routeKey.slice(rt.routeKey.lastIndexOf('/') + 1)
          : rt.routeKey;
        declaredTabs.push({
          name: leaf,
          title: leaf === 'index' ? 'Home' : leaf,
          href: rt.pathnamePattern,
          routeKey: rt.routeKey,
        });
      }
    }
  }

  const screenOptionsByName: Record<string, Record<string, unknown>> = {};
  open.forEach((child) => {
    if (isValidElement<{ name?: string; options?: Record<string, unknown> }>(child) && child.props?.name) {
      screenOptionsByName[child.props.name] = { ...(props.screenOptions ?? {}), ...(child.props.options ?? {}) };
    }
  });
  const routes = declaredTabs.map((t) => ({ key: t.name, name: t.name }));
  const index = Math.max(
    0,
    declaredTabs.findIndex((t) => entry.routeKey === t.routeKey || entry.pathname === normalizePathname(t.href))
  );
  const focusedRouteName = routes[index]?.name ?? '';
  const focusedOptions: Record<string, unknown> = screenOptionsByName[focusedRouteName] ?? {
    ...(props.screenOptions ?? {}),
  };
  const headerShown = focusedOptions.headerShown !== false;
  const headerTitle =
    typeof focusedOptions.headerTitle === 'string'
      ? focusedOptions.headerTitle
      : typeof focusedOptions.title === 'string'
        ? focusedOptions.title
        : focusedRouteName;

  const contentElement = React.createElement(
    'View',
    { testID: 'expo-router-tabs-content', style: { flex: 1, backgroundColor: NAVIGATION_THEME_BACKGROUND } },
    headerShown
      ? React.createElement(ElementsHeader, {
          title: headerTitle,
          insets,
        })
      : null,
    React.createElement(
      SafeAreaInsetsContext.Provider,
      { value: headerShown ? { ...insets, top: 0 } : insets },
      React.createElement('View', { style: { flex: 1 } }, isBlocked ? null : slot?.childElement ?? null)
    )
  );

  if (props.tabBar) {
    const tabBarProps: BottomTabBarProps = {
      state: { index, routes },
      descriptors: Object.fromEntries(routes.map((rt) => [rt.key, { options: screenOptionsByName[rt.name] ?? {} }])),
      navigation: {
        navigate: (name) => {
          const tab = declaredTabs.find((t) => t.name === name);
          if (tab) r.navigate(tab.href);
        },
      },
      insets,
    };
    // BottomTabView: the screen column, then whatever `tabBar` renders.
    return React.createElement(
      'View',
      { testID: 'expo-router-tabs', style: { flex: 1, flexDirection: 'column' } },
      contentElement,
      props.tabBar(tabBarProps)
    );
  }

  // Default @react-navigation/bottom-tabs v7 BottomTabBar (UIKit portrait iPhone metrics:
  // 49pt content height + bottom safe-area inset, card background, hairline top border).
  const TABBAR_HEIGHT_UIKIT = 49;
  const ICON_SIZE_WIDE = 31;
  const ICON_SIZE_TALL = 28;
  const ICON_SIZE_ROUND = 25;
  const paddingBottom = Math.max(insets.bottom, 0);
  const hairline = 1 / getActiveDevicePreset().scale;
  const tabBarStyleOverride = focusedOptions.tabBarStyle as Record<string, unknown> | undefined;

  return React.createElement(
    'View',
    { testID: 'expo-router-tabs', style: { flex: 1, flexDirection: 'column' } },
    contentElement,
    React.createElement(
      'View',
      {
        testID: 'expo-router-tab-bar',
        style: {
          height: TABBAR_HEIGHT_UIKIT + paddingBottom,
          paddingBottom,
          paddingHorizontal: Math.max(insets.left, insets.right),
          flexDirection: 'row',
          backgroundColor: NAVIGATION_THEME_CARD,
          borderTopWidth: hairline,
          borderColor: 'rgb(216, 216, 216)',
          ...(tabBarStyleOverride ?? {}),
        },
      },
      ...declaredTabs.map((tab, tabIdx) => {
        const isActive = tabIdx === index;
        const opts = screenOptionsByName[tab.name] ?? { ...(props.screenOptions ?? {}) };
        const activeTintColor =
          typeof opts.tabBarActiveTintColor === 'string' ? opts.tabBarActiveTintColor : 'rgb(0, 122, 255)';
        const inactiveTintColor =
          typeof opts.tabBarInactiveTintColor === 'string' ? opts.tabBarInactiveTintColor : '#8E8E8F';
        const color = isActive ? activeTintColor : inactiveTintColor;
        const showLabel = opts.tabBarShowLabel !== false;
        const iconFn = typeof opts.tabBarIcon === 'function'
          ? (opts.tabBarIcon as (p: { focused: boolean; color: string; size: number }) => ReactNode)
          : null;
        const iconEl = iconFn
          ? React.createElement(
              'View',
              { style: { width: ICON_SIZE_WIDE, height: ICON_SIZE_TALL } },
              React.createElement(
                'View',
                {
                  style: {
                    position: 'absolute',
                    alignSelf: 'center',
                    alignItems: 'center',
                    justifyContent: 'center',
                    height: '100%',
                    width: '100%',
                  },
                },
                iconFn({ focused: isActive, color, size: ICON_SIZE_ROUND })
              )
            )
          : null;
        const labelEl = showLabel
          ? React.createElement(
              'Text',
              {
                testID: `expo-router-tab-label-${tab.name}`,
                style: {
                  textAlign: 'center',
                  fontSize: 10,
                  fontWeight: '500',
                  color,
                  ...((opts.tabBarLabelStyle as Record<string, unknown> | undefined) ?? {}),
                },
              },
              tab.title
            )
          : null;

        return React.createElement(
          'Pressable',
          {
            key: tab.name,
            testID:
              typeof opts.tabBarButtonTestID === 'string'
                ? opts.tabBarButtonTestID
                : `expo-router-tab-${tab.name}`,
            accessibilityRole: 'tab',
            accessibilityState: { selected: isActive },
            onPress: () => r.navigate(tab.href),
            style: {
              flex: 1,
              alignItems: 'center',
              justifyContent: iconEl ? 'flex-start' : 'center',
              flexDirection: 'column',
              padding: 5,
              backgroundColor: 'transparent',
              ...((opts.tabBarItemStyle as Record<string, unknown> | undefined) ?? {}),
            },
          },
          iconEl,
          labelEl
        );
      })
    )
  );
}
Tabs.Screen = TabsScreen;
Tabs.Protected = Protected;

export interface LinkProps {
  href: ExpoRouterHref;
  replace?: boolean;
  asChild?: boolean;
  testID?: string;
  style?: Record<string, unknown>;
  onPress?: (event?: unknown) => void;
  children?: ReactNode;
}

export function Link(props: LinkProps): ReactElement {
  const r = useRouter();
  const handlePress = useCallback(
    (event?: unknown) => {
      if (typeof props.onPress === 'function') {
        props.onPress(event);
      }
      if (props.replace) {
        r.replace(props.href);
      } else {
        r.push(props.href);
      }
    },
    [props.onPress, props.replace, props.href, r]
  );

  if (props.asChild && isValidElement<Record<string, any>>(props.children)) {
    const childOnPress = props.children.props?.onPress;
    return cloneElement(props.children, {
      testID: props.testID ?? props.children.props?.testID,
      onPress: (event?: unknown) => {
        if (typeof childOnPress === 'function') {
          childOnPress(event);
        }
        handlePress(event);
      },
    });
  }

  const content =
    typeof props.children === 'string' || typeof props.children === 'number'
      ? React.createElement(
          'Text',
          { style: { color: '#007AFF', fontSize: 15, fontWeight: '500' } },
          String(props.children)
        )
      : props.children;

  return React.createElement(
    'Pressable',
    {
      testID: props.testID ?? 'expo-router-link',
      accessibilityRole: 'link',
      onPress: handlePress,
      style: props.style,
    },
    content
  );
}

export interface RedirectProps {
  href: ExpoRouterHref;
}

export function Redirect(props: RedirectProps): null {
  const r = useRouter();
  const hrefKey =
    typeof props.href === 'string'
      ? props.href
      : `${props.href.pathname}?${JSON.stringify(props.href.params ?? {})}`;

  useEffect(() => {
    r.replace(props.href);
  }, [r, hrefKey]);

  return null;
}

// expo-router/native-tabs: `NativeTabs` is react-native-screens' native tab bar controller, so on
// iOS 26+ it draws UIKit's floating tab bar. Triggers only describe the tabs; NativeTabs reads them.
function NativeTabsTriggerLabel(_props: { children?: ReactNode } = {}): null {
  return null;
}
function NativeTabsTriggerIcon(_props: NativeTabsIconProps = {}): null {
  return null;
}
function NativeTabsTrigger(_props: { name?: string; children?: ReactNode } = {}): null {
  return null;
}
NativeTabsTrigger.Label = NativeTabsTriggerLabel;
NativeTabsTrigger.Icon = NativeTabsTriggerIcon;

interface NativeTabsIconProps {
  sf?: string | { default?: string; selected?: string };
}

interface NativeTabDescriptor {
  name: string;
  label: string;
  sfDefault?: string;
  sfSelected?: string;
}

function readNativeTabTriggers(children: ReactNode): NativeTabDescriptor[] {
  const tabs: NativeTabDescriptor[] = [];
  Children.forEach(children, (trigger) => {
    if (!isValidElement<{ name?: string; children?: ReactNode }>(trigger) || !trigger.props.name) return;
    const tab: NativeTabDescriptor = { name: trigger.props.name, label: trigger.props.name };
    Children.forEach(trigger.props.children, (part) => {
      if (!isValidElement(part)) return;
      if (part.type === NativeTabsTriggerLabel) {
        tab.label = Children.toArray((part.props as { children?: ReactNode }).children).join('');
      } else if (part.type === NativeTabsTriggerIcon) {
        const sf = (part.props as NativeTabsIconProps).sf;
        tab.sfDefault = typeof sf === 'string' ? sf : sf?.default;
        tab.sfSelected = typeof sf === 'string' ? sf : (sf?.selected ?? sf?.default);
      }
    });
    tabs.push(tab);
  });
  return tabs;
}

const rgbCss = (c: Rgb255): string => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;

/** The selected item's colour as the glass selection lens composites the app's tintColor. */
function selectedItemColor(m: IOSFloatingTabBarMeasurement, tintColor: string): string {
  const key = tintColor.trim().toLowerCase();
  const measured = m.selectedItemColorByTint[key];
  if (!measured) {
    throw new Error(`NativeTabs: no measured selected-item colour for tintColor ${key} (IOS_FLOATING_TAB_BAR_MEASUREMENTS)`);
  }
  return rgbCss(measured);
}

function floatingTabBarItem(
  m: IOSFloatingTabBarMeasurement,
  tab: NativeTabDescriptor,
  left: number,
  selected: boolean,
  tintColor: string
): ReactElement {
  const color = selected ? selectedItemColor(m, tintColor) : rgbCss(m.normalItemColor);
  const symbol = selected ? tab.sfSelected : tab.sfDefault;
  const glyph = symbol ? getTabBarSfSymbolGlyph(symbol) : undefined;
  return React.createElement(
    'View',
    {
      key: tab.name,
      testID: `native-tab-${tab.name}`,
      accessibilityRole: 'tab',
      accessibilityState: { selected },
      style: { position: 'absolute', left, top: m.buttonInsetPt, width: m.buttonWidthPt, height: m.buttonHeightPt },
    },
    selected
      ? React.createElement('View', {
          testID: 'native-tab-selection-lens',
          style: {
            position: 'absolute',
            left: 0,
            top: 0,
            width: m.buttonWidthPt,
            height: m.buttonHeightPt,
            borderRadius: m.buttonHeightPt / 2,
            backgroundColor: rgbCss(m.glass.selectionLens),
          },
        })
      : null,
    glyph
      ? React.createElement('View', {
          testID: `native-tab-icon-${symbol}`,
          vectorDrawList: {
            viewBox: { x: 0, y: 0, width: glyph.width, height: glyph.height },
            ops: [{ type: 'path', d: glyph.d, paint: { fill: color } }],
          },
          style: {
            position: 'absolute',
            left: (m.buttonWidthPt - glyph.width) / 2,
            top: m.iconCenterYPt - glyph.height / 2,
            width: glyph.width,
            height: glyph.height,
          },
        })
      : null,
    React.createElement(
      'Text',
      {
        testID: `native-tab-label-${tab.name}`,
        style: {
          position: 'absolute',
          left: 0,
          top: m.labelTopPt,
          width: m.buttonWidthPt,
          textAlign: 'center',
          fontSize: m.labelFontSizePt,
          fontWeight: String(selected ? m.labelFontWeightSelected : m.labelFontWeightNormal),
          color,
        },
      },
      tab.label
    )
  );
}

export function NativeTabs(
  props: { children?: ReactNode; tintColor?: string; backgroundColor?: string } = {}
): ReactElement {
  const { entry } = useRouterStoreContext();
  const slot = useContext(SlotContext);
  const insets = useContext(SafeAreaInsetsContext);
  const device = getActiveDevicePreset();
  const tabs = readNativeTabTriggers(props.children);
  const m = IOS_FLOATING_TAB_BAR_MEASUREMENTS[device.id];
  const platterWidth = m?.platterWidthPtByItemCount[tabs.length];
  if (!m || platterWidth === undefined) {
    throw new Error(
      `expo-router NativeTabs: no measured iOS floating tab bar for ${device.id} with ${tabs.length} tabs ` +
        '(IOS_FLOATING_TAB_BAR_MEASUREMENTS)'
    );
  }
  const layoutDir = slot?.layoutEntry?.dirPath ?? '';
  const selectedIndex = Math.max(
    0,
    tabs.findIndex((t) => (layoutDir ? `${layoutDir}/${t.name}` : t.name) === entry.routeKey)
  );
  const pitch = tabs.length > 1 ? (platterWidth - 2 * m.buttonInsetPt - m.buttonWidthPt) / (tabs.length - 1) : 0;
  const tintColor = props.tintColor ?? rgbCss(m.normalItemColor);

  return React.createElement(
    'View',
    { testID: 'native-tabs', style: { flex: 1 } },
    React.createElement(
      'View',
      { testID: 'native-tabs-screen', style: { flex: 1, backgroundColor: props.backgroundColor } },
      React.createElement(
        SafeAreaInsetsContext.Provider,
        { value: { ...insets, bottom: m.barHeightPt } },
        slot?.childElement ?? null
      )
    ),
    React.createElement(
      'View',
      {
        testID: 'native-tab-bar',
        accessibilityRole: 'tabbar',
        style: {
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          height: m.barHeightPt,
          alignItems: 'center',
        },
      },
      React.createElement(
        'View',
        {
          testID: 'native-tab-bar-platter',
          style: {
            marginTop: m.barHeightPt - m.platterBottomGapPt - m.platterHeightPt,
            width: platterWidth,
            height: m.platterHeightPt,
            borderRadius: m.platterHeightPt / 2,
            backgroundColor: rgbCss(m.glass.platter),
          },
        },
        ...tabs.map((tab, i) =>
          floatingTabBarItem(m, tab, m.buttonInsetPt + i * pitch, i === selectedIndex, tintColor)
        )
      )
    )
  );
}
NativeTabs.Trigger = NativeTabsTrigger;

// ============================================================================
// 6. ExpoRouterProvider — Composes Nested `_layout.tsx` Chain Around Active Route
// ============================================================================

export interface ExpoRouterProviderProps {
  manifest: ExpoRouterManifest;
  components: ExpoRouterComponentMap;
  initialUrl?: string;
  store?: ExpoRouterStore;
  children?: ReactNode;
}

function renderEntryWithLayouts(
  store: ExpoRouterStore,
  manifest: ExpoRouterManifest,
  entry: ExpoRouterHistoryEntry,
  isFocused: boolean,
  underlyingElement: ReactNode | null
): ReactNode {
  const ScreenComp =
    (entry.matched ? store.getComponent(entry.routeKey) : undefined) ??
    (!entry.matched && manifest.notFoundRoute
      ? store.getComponent(manifest.notFoundRoute.routeKey)
      : undefined);

  let currentElement: ReactNode = ScreenComp
    ? React.createElement(
        RouteFocusContext.Provider,
        { value: { routeKey: entry.routeKey, isFocused } },
        React.createElement(ScreenComp, { params: entry.params })
      )
    : React.createElement(
        RouteFocusContext.Provider,
        { value: { routeKey: '+not-found', isFocused } },
        React.createElement<{ pathname?: string }>(Unmatched, { pathname: entry.pathname })
      );

  const layoutChain =
    entry.route?.layoutChain ??
    (manifest.layouts.some((l) => l.id === '_layout') ? ['_layout'] : []);

  // Compose layouts from innermost to outermost so `_layout` wraps `(tabs)/_layout` wraps screen
  for (let i = layoutChain.length - 1; i >= 0; i--) {
    const layoutId = layoutChain[i]!;
    const LayoutComp = store.getComponent(layoutId);
    const layoutEntry = manifest.layouts.find((l) => l.id === layoutId) ?? null;
    if (!LayoutComp) continue;

    const childForThisLayout: ReactNode = currentElement;
    const isRootLayout = i === 0;
    currentElement = React.createElement(
      SlotContext.Provider,
      {
        key: `layout-${layoutId}`,
        value: {
          childElement: childForThisLayout,
          layoutEntry,
          activeEntry: entry,
          underlyingElement: isRootLayout ? underlyingElement : null,
        },
      },
      React.createElement(LayoutComp, null)
    );
  }

  return currentElement;
}

export function ExpoRouterProvider(props: ExpoRouterProviderProps): ReactElement {
  const storeRef = useRef<ExpoRouterStore>(props.store ?? expoRouterStore);
  const store = storeRef.current;

  // Initialize manifest & component map synchronously on first render
  const initializedRef = useRef(false);
  if (!initializedRef.current) {
    initializedRef.current = true;
    store.registerComponents(props.components);
    store.setManifest(props.manifest, props.initialUrl);
  }

  const [entry, setEntry] = useState<ExpoRouterHistoryEntry>(() => store.getCurrentEntry());

  useEffect(() => {
    store.registerComponents(props.components);
  }, [store, props.components]);

  useEffect(() => {
    const unsub = store.subscribe((next) => {
      setEntry(next);
    });
    // Catch up if state changed before effect attached
    setEntry(store.getCurrentEntry());
    return unsub;
  }, [store]);

  const underlyingEntry = isModalPresentation(entry.presentation)
    ? store.getPreviousNonModalEntry()
    : null;

  const underlyingElement = underlyingEntry
    ? renderEntryWithLayouts(store, props.manifest, underlyingEntry, false, null)
    : null;

  const tree = renderEntryWithLayouts(store, props.manifest, entry, true, underlyingElement);

  const ctxValue = useMemo<RouterContextValue>(
    () => ({ store, entry }),
    [store, entry]
  );

  return React.createElement(
    RouterContext.Provider,
    { value: ctxValue },
    React.createElement(
      'View',
      { testID: 'expo-router-root', style: { flex: 1 } },
      tree,
      props.children ?? null
    )
  );
}

export function ErrorBoundary(props: { error?: Error; retry?: () => Promise<void> | void } = {}): ReactElement {
  return React.createElement(
    'View',
    { style: { flex: 1, padding: 16, justifyContent: 'center', alignItems: 'center' } },
    React.createElement(
      'Text',
      { style: { fontSize: 16, fontWeight: '600', color: '#FF3B30' } },
      props.error?.message || 'Something went wrong'
    )
  );
}

export function useLoaderData<T = unknown>(): T | undefined {
  return undefined;
}

// ============================================================================
// 7. Namespace & Default Export
// ============================================================================

export const ExpoRouter = {
  ExpoRouterProvider,
  ExpoRouterStore,
  createExpoRouterStore,
  expoRouterStore,
  resetExpoRouterStore,
  router,
  Stack,
  Tabs,
  Slot,
  Link,
  Redirect,
  Unmatched,
  ErrorBoundary,
  NativeTabs,
  useRouter,
  useLocalSearchParams,
  useGlobalSearchParams,
  usePathname,
  useSegments,
  useFocusEffect,
  useNavigation,
  useRootNavigationState,
  useLoaderData,
  matchExpoRoute,
  parseHref,
  parseDeepLinkToHref,
  normalizePathname,
  DefaultTheme,
  DarkTheme,
  ThemeProvider,
  useTheme,
};

export default ExpoRouter;
