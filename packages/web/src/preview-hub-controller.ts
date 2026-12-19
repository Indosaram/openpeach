/**
 * @openpeach/web — Zero-Backend Preview Hub (`previews.json`) Controller
 *
 * Pure-browser reactive controller and DOM mounter for browsing and switching
 * between published PR/branch static previews indexed by `previews.json`.
 *
 * Security & Static-Host Contract:
 *   - Manifest URL resolution priority:
 *       1. `?manifest=<url>` query parameter (allowlisted URL only)
 *       2. `window.__OPENPEACH_CONSOLE_CONFIG__?.manifestUrl` (allowlisted URL only)
 *       3. Same-origin `./previews.json` fallback (404 / offline hides cleanly)
 *   - Payload validated strictly via `parsePreviewManifest` from `@openpeach/core`.
 *   - Selection navigates strictly via top-level navigation (`window.location.assign`
 *     or injectable `navigate` callback) after allowlisting `http:`, `https:`, or
 *     single-slash relative `/...` (NEVER `//`, `javascript:`, `data:`, or `<iframe>`).
 *   - All untrusted manifest strings render strictly via `document.createElement`
 *     + `textContent` (NEVER `innerHTML`).
 */

import {
  PREVIEW_MANIFEST_FILENAME,
  parsePreviewManifest,
  type PreviewManifestEntry,
  type PreviewManifestV1,
} from '../../core/src/preview-manifest.ts';

export { PREVIEW_MANIFEST_FILENAME, parsePreviewManifest };
export type { PreviewManifestEntry, PreviewManifestV1 };

export const DEFAULT_PREVIEW_MANIFEST_URL = `./${PREVIEW_MANIFEST_FILENAME}`;

export interface OpenPeachConsoleConfig {
  manifestUrl?: string;
  githubOAuthClientId?: string;
  githubOAuthTokenExchangeUrl?: string;
  tokenExchangeUrl?: string;
}

export interface PreviewHubBrowserEnv {
  location?: {
    href: string;
    origin?: string;
    pathname?: string;
    search: string;
    assign?: (url: string) => void;
  };
  consoleConfig?: OpenPeachConsoleConfig | null;
}

export type PreviewHubFetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface PreviewHubState {
  available: boolean;
  loading: boolean;
  error: string | null;
  manifestUrl: string | null;
  updatedAt: string | null;
  previews: PreviewManifestEntry[];
  filterQuery: string;
  activePreviewId: string | null;
}

export type PreviewHubListener = (state: PreviewHubState) => void;

export interface PreviewHubControllerOptions {
  fetchImpl?: PreviewHubFetchLike;
  env?: PreviewHubBrowserEnv;
  manifestUrl?: string;
  navigate?: (url: string) => void;
  activePreviewId?: string | null;
}

/**
 * Validates that a candidate preview or manifest URL is safe for top-level
 * navigation or fetching:
 *   - Allows `http:` and `https:` absolute URLs
 *   - Allows single-leading-slash relative `/...` URLs
 *   - Rejects protocol-relative `//...`, `/\...`, control chars, `javascript:`,
 *     `data:`, `vbscript:`, `file:`, and empty strings.
 */
export function validatePreviewNavigationUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return null;

  // Reject ASCII control characters.
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    return null;
  }

  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
      return null;
    }
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  return trimmed;
}

/**
 * Throws if `rawUrl` fails the preview URL protocol allowlist.
 */
export function assertSafePreviewNavigationUrl(rawUrl: unknown): string {
  const safe = validatePreviewNavigationUrl(rawUrl);
  if (!safe) {
    throw new Error(
      `Disallowed preview URL: must be http:, https:, or relative /... (received "${String(rawUrl)}").`,
    );
  }
  return safe;
}

function getDefaultBrowserEnv(): PreviewHubBrowserEnv {
  const g = globalThis as Record<string, unknown>;
  const win = (typeof window !== 'undefined' ? window : g) as Record<string, unknown>;
  const location = win.location as PreviewHubBrowserEnv['location'] | undefined;
  const consoleConfig = (win.__OPENPEACH_CONSOLE_CONFIG__ ??
    null) as OpenPeachConsoleConfig | null;
  return {
    location,
    consoleConfig,
  };
}

export interface ResolvedManifestTarget {
  url: string;
  source: 'query' | 'config' | 'fallback';
}

/**
 * Resolves the `previews.json` manifest URL in strict priority order:
 *   1. `?manifest=<url>` query parameter (validated)
 *   2. `window.__OPENPEACH_CONSOLE_CONFIG__?.manifestUrl` (validated)
 *   3. Same-origin `./previews.json` fallback
 */
export function resolveManifestUrl(env?: PreviewHubBrowserEnv): ResolvedManifestTarget {
  const resolvedEnv = env ?? getDefaultBrowserEnv();

  const search = resolvedEnv.location?.search ?? '';
  if (search) {
    const params = new URLSearchParams(search);
    const queryManifest = params.get('manifest');
    if (queryManifest !== null) {
      const safeQueryUrl = validatePreviewNavigationUrl(queryManifest);
      if (safeQueryUrl) {
        return { url: safeQueryUrl, source: 'query' };
      }
    }
  }

  const configManifest = resolvedEnv.consoleConfig?.manifestUrl;
  if (typeof configManifest === 'string' && configManifest.trim().length > 0) {
    const safeConfigUrl = validatePreviewNavigationUrl(configManifest);
    if (safeConfigUrl) {
      return { url: safeConfigUrl, source: 'config' };
    }
  }

  return { url: DEFAULT_PREVIEW_MANIFEST_URL, source: 'fallback' };
}

/**
 * Filters `PreviewManifestEntry` items by query across:
 * `project`, `branch`, `prNumber` (supporting `#42`, `pr42`, `42`), `commitSha`,
 * `framework`, and `device`.
 */
export function filterPreviewEntries(
  previews: readonly PreviewManifestEntry[],
  filterQuery: string,
): PreviewManifestEntry[] {
  const normalized = filterQuery.trim().toLowerCase();
  if (!normalized) return [...previews];

  const tokens = normalized.split(/\s+/).filter(Boolean);
  return previews.filter((entry) => {
    const prTokens: string[] = [];
    if (typeof entry.prNumber === 'number') {
      prTokens.push(
        String(entry.prNumber),
        `#${entry.prNumber}`,
        `pr${entry.prNumber}`,
        `pr#${entry.prNumber}`,
      );
    }

    const haystack = [
      entry.project,
      entry.branch,
      entry.commitSha ?? '',
      entry.framework,
      entry.device,
      ...prTokens,
    ]
      .join(' ')
      .toLowerCase();

    return tokens.every((token) => haystack.includes(token));
  });
}

function defaultTopLevelNavigate(url: string, env?: PreviewHubBrowserEnv): void {
  const safe = assertSafePreviewNavigationUrl(url);
  const loc = env?.location ?? getDefaultBrowserEnv().location;
  if (loc && typeof loc.assign === 'function') {
    loc.assign(safe);
    return;
  }
  if (typeof window !== 'undefined' && window.location && typeof window.location.assign === 'function') {
    window.location.assign(safe);
  }
}

export class PreviewHubController {
  private readonly fetchImpl: PreviewHubFetchLike;
  private readonly env: PreviewHubBrowserEnv;
  private readonly navigateImpl: (url: string) => void;
  private readonly explicitManifestUrl: string | null;
  private readonly listeners = new Set<PreviewHubListener>();
  private state: PreviewHubState;
  private loadGeneration = 0;

  constructor(options: PreviewHubControllerOptions = {}) {
    this.env = options.env ?? getDefaultBrowserEnv();
    this.fetchImpl =
      options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.navigateImpl =
      options.navigate ?? ((url: string) => defaultTopLevelNavigate(url, this.env));

    if (options.manifestUrl !== undefined) {
      const safe = validatePreviewNavigationUrl(options.manifestUrl);
      this.explicitManifestUrl = safe;
    } else {
      this.explicitManifestUrl = null;
    }

    const resolved = this.resolveTarget();
    this.state = {
      available: false,
      loading: false,
      error: null,
      manifestUrl: resolved.url,
      updatedAt: null,
      previews: [],
      filterQuery: '',
      activePreviewId: options.activePreviewId ?? null,
    };
  }

  private resolveTarget(): ResolvedManifestTarget {
    if (this.explicitManifestUrl) {
      return { url: this.explicitManifestUrl, source: 'config' };
    }
    return resolveManifestUrl(this.env);
  }

  getState(): PreviewHubState {
    return {
      ...this.state,
      previews: [...this.state.previews],
    };
  }

  subscribe(listener: PreviewHubListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private setState(patch: Partial<PreviewHubState>): void {
    this.state = {
      ...this.state,
      ...patch,
    };
    this.emit();
  }

  setFilterQuery(query: string): void {
    this.setState({ filterQuery: query });
  }

  getFilteredPreviews(): PreviewManifestEntry[] {
    return filterPreviewEntries(this.state.previews, this.state.filterQuery);
  }

  /**
   * Fetches and validates the configured `previews.json` manifest.
   * When the manifest returns 404 (or network unavailable on the default
   * `./previews.json` fallback), hides cleanly with `available = false`
   * and `error = null`.
   */
  async load(): Promise<PreviewManifestV1 | null> {
    const generation = ++this.loadGeneration;
    const target = this.resolveTarget();
    this.setState({
      loading: true,
      error: null,
      manifestUrl: target.url,
    });

    let response: Response;
    try {
      response = await this.fetchImpl(target.url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
        },
      });
    } catch (err) {
      if (generation !== this.loadGeneration) return null;
      if (target.source === 'fallback') {
        this.setState({
          available: false,
          loading: false,
          error: null,
          previews: [],
          updatedAt: null,
        });
        return null;
      }
      this.setState({
        available: false,
        loading: false,
        error: err instanceof Error ? err.message : 'Failed to fetch preview manifest.',
        previews: [],
        updatedAt: null,
      });
      return null;
    }

    if (generation !== this.loadGeneration) return null;

    if (response.status === 404) {
      this.setState({
        available: false,
        loading: false,
        error: null,
        previews: [],
        updatedAt: null,
      });
      return null;
    }

    if (!response.ok) {
      this.setState({
        available: false,
        loading: false,
        error: `Failed to load preview manifest (HTTP ${response.status}).`,
        previews: [],
        updatedAt: null,
      });
      return null;
    }

    let rawJson: unknown;
    try {
      rawJson = await response.json();
    } catch {
      if (generation !== this.loadGeneration) return null;
      this.setState({
        available: false,
        loading: false,
        error: 'Preview manifest response is not valid JSON.',
        previews: [],
        updatedAt: null,
      });
      return null;
    }

    if (generation !== this.loadGeneration) return null;

    let manifest: PreviewManifestV1;
    try {
      manifest = parsePreviewManifest(rawJson);
    } catch (err) {
      this.setState({
        available: false,
        loading: false,
        error: err instanceof Error ? err.message : 'Invalid preview manifest.',
        previews: [],
        updatedAt: null,
      });
      return null;
    }

    const detectedActiveId =
      this.state.activePreviewId ?? this.detectActivePreviewId(manifest.previews);

    this.setState({
      available: true,
      loading: false,
      error: null,
      manifestUrl: target.url,
      updatedAt: manifest.updatedAt,
      previews: manifest.previews,
      activePreviewId: detectedActiveId,
    });

    return manifest;
  }

  private detectActivePreviewId(previews: readonly PreviewManifestEntry[]): string | null {
    const currentHref = this.env.location?.href ?? '';
    const currentPathname = this.env.location?.pathname ?? '';
    if (!currentHref && !currentPathname) return null;

    for (const entry of previews) {
      if (currentHref && entry.url === currentHref) {
        return entry.previewId;
      }
      if (currentPathname && entry.url === currentPathname) {
        return entry.previewId;
      }
    }
    return null;
  }

  /**
   * Navigates top-level to a validated preview URL.
   * Rejects `javascript:`, `data:`, protocol-relative `//`, and malformed URLs
   * without calling the `navigate` callback.
   */
  navigateToUrl(rawUrl: string): boolean {
    const safeUrl = validatePreviewNavigationUrl(rawUrl);
    if (!safeUrl) {
      this.setState({
        error: `Rejected unsafe preview URL: "${String(rawUrl)}".`,
      });
      return false;
    }
    this.navigateImpl(safeUrl);
    return true;
  }

  /**
   * Selects a preview entry by ID or object and triggers top-level navigation.
   */
  selectPreview(entryOrId: string | PreviewManifestEntry): boolean {
    const entry =
      typeof entryOrId === 'string'
        ? this.state.previews.find((item) => item.previewId === entryOrId)
        : entryOrId;

    if (!entry) {
      return false;
    }

    const safeUrl = validatePreviewNavigationUrl(entry.url);
    if (!safeUrl) {
      this.setState({
        error: `Rejected unsafe preview URL for "${entry.previewId}".`,
      });
      return false;
    }

    this.setState({
      activePreviewId: entry.previewId,
      error: null,
    });
    this.navigateImpl(safeUrl);
    return true;
  }
}

export interface PreviewHubClipboardLike {
  writeText: (text: string) => Promise<void> | void;
}

export interface MountPreviewHubOptions {
  controller: PreviewHubController;
  root: HTMLElement;
  doc?: Document;
  clipboard?: PreviewHubClipboardLike | null;
  autoLoad?: boolean;
  onCopyLink?: (entry: PreviewManifestEntry, url: string) => void;
}

export interface MountedPreviewHub {
  controller: PreviewHubController;
  render: () => void;
  unmount: () => void;
  elements: {
    root: HTMLElement;
    searchInput: HTMLInputElement;
    refreshButton: HTMLButtonElement;
    statusText: HTMLElement;
    list: HTMLElement;
  };
}

function clearElementChildren(el: HTMLElement): void {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

function formatCommitShort(commitSha?: string): string {
  if (!commitSha) return '';
  return commitSha.length > 7 ? commitSha.slice(0, 7) : commitSha;
}

function formatPixelDiff(pixelDiffPct?: number): string {
  if (typeof pixelDiffPct !== 'number' || !Number.isFinite(pixelDiffPct)) return '';
  return `${pixelDiffPct.toFixed(2)}% diff`;
}

/**
 * Mounts the zero-backend Preview Hub UI into `root`.
 *
 * Security invariant: EVERY untrusted manifest field (`project`, `branch`,
 * `commitSha`, `framework`, `device`, `pixelDiffPct`, `prNumber`) is rendered
 * strictly via `document.createElement` + `textContent` (NEVER `innerHTML`).
 * Navigation uses top-level `controller.selectPreview` (NEVER `<iframe>`).
 */
export function mountPreviewHub(options: MountPreviewHubOptions): MountedPreviewHub {
  const { controller, root } = options;
  const doc = options.doc ?? root.ownerDocument ?? document;
  const clipboard: PreviewHubClipboardLike | null =
    options.clipboard !== undefined
      ? options.clipboard
      : typeof navigator !== 'undefined' && navigator.clipboard
        ? navigator.clipboard
        : null;

  clearElementChildren(root);

  const header = doc.createElement('div');
  header.className = 'preview-hub-header';

  const title = doc.createElement('span');
  title.className = 'preview-hub-title';
  title.textContent = 'Preview Hub';
  header.appendChild(title);

  const searchInput = doc.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'preview-hub-search';
  searchInput.setAttribute('aria-label', 'Filter previews by project, branch, PR, device');
  searchInput.placeholder = 'Filter by branch, PR #42, device…';
  header.appendChild(searchInput);

  const refreshButton = doc.createElement('button');
  refreshButton.type = 'button';
  refreshButton.className = 'preview-hub-refresh';
  refreshButton.textContent = 'Refresh';
  header.appendChild(refreshButton);

  const statusText = doc.createElement('div');
  statusText.className = 'preview-hub-status';

  const list = doc.createElement('ul');
  list.className = 'preview-hub-list';

  root.appendChild(header);
  root.appendChild(statusText);
  root.appendChild(list);

  const onSearchInput = (): void => {
    controller.setFilterQuery(searchInput.value);
  };

  const onRefreshClick = (): void => {
    void controller.load();
  };

  searchInput.addEventListener('input', onSearchInput);
  refreshButton.addEventListener('click', onRefreshClick);

  const render = (): void => {
    const state = controller.getState();

    // Auto-hide cleanly when manifest is unavailable (e.g. 404 in local single run)
    const shouldHide = !state.available && !state.loading && !state.error;
    root.hidden = shouldHide;

    if (searchInput.value !== state.filterQuery) {
      searchInput.value = state.filterQuery;
    }

    refreshButton.disabled = state.loading;

    if (state.loading) {
      statusText.textContent = 'Loading previews…';
    } else if (state.error) {
      statusText.textContent = state.error;
    } else if (state.available) {
      const filtered = controller.getFilteredPreviews();
      statusText.textContent = `${filtered.length} of ${state.previews.length} previews`;
    } else {
      statusText.textContent = '';
    }

    clearElementChildren(list);

    if (!state.available) {
      return;
    }

    const filtered = controller.getFilteredPreviews();
    if (filtered.length === 0) {
      const emptyItem = doc.createElement('li');
      emptyItem.className = 'preview-hub-empty';
      emptyItem.textContent = 'No matching previews.';
      list.appendChild(emptyItem);
      return;
    }

    for (const entry of filtered) {
      const item = doc.createElement('li');
      item.className =
        entry.previewId === state.activePreviewId
          ? 'preview-hub-item preview-hub-item-active'
          : 'preview-hub-item';
      item.setAttribute('data-preview-id', entry.previewId);

      const selectButton = doc.createElement('button');
      selectButton.type = 'button';
      selectButton.className = 'preview-hub-select';
      selectButton.setAttribute('data-action', 'select-preview');

      const primaryRow = doc.createElement('span');
      primaryRow.className = 'preview-hub-primary';

      const projectSpan = doc.createElement('span');
      projectSpan.className = 'preview-hub-project';
      projectSpan.textContent = entry.project;
      primaryRow.appendChild(projectSpan);

      const branchSpan = doc.createElement('span');
      branchSpan.className = 'preview-hub-branch';
      branchSpan.textContent = entry.branch;
      primaryRow.appendChild(branchSpan);

      if (typeof entry.prNumber === 'number') {
        const prSpan = doc.createElement('span');
        prSpan.className = 'preview-hub-pr';
        prSpan.textContent = `PR #${entry.prNumber}`;
        primaryRow.appendChild(prSpan);
      }

      const metaRow = doc.createElement('span');
      metaRow.className = 'preview-hub-meta';

      const frameworkSpan = doc.createElement('span');
      frameworkSpan.className = 'preview-hub-framework';
      frameworkSpan.textContent = entry.framework;
      metaRow.appendChild(frameworkSpan);

      const deviceSpan = doc.createElement('span');
      deviceSpan.className = 'preview-hub-device';
      deviceSpan.textContent = entry.device;
      metaRow.appendChild(deviceSpan);

      const shortSha = formatCommitShort(entry.commitSha);
      if (shortSha) {
        const shaSpan = doc.createElement('span');
        shaSpan.className = 'preview-hub-sha';
        shaSpan.textContent = shortSha;
        metaRow.appendChild(shaSpan);
      }

      const diffLabel = formatPixelDiff(entry.pixelDiffPct);
      if (diffLabel) {
        const diffSpan = doc.createElement('span');
        diffSpan.className = 'preview-hub-diff';
        diffSpan.textContent = diffLabel;
        metaRow.appendChild(diffSpan);
      }

      selectButton.appendChild(primaryRow);
      selectButton.appendChild(metaRow);

      selectButton.addEventListener('click', () => {
        controller.selectPreview(entry);
      });

      const copyButton = doc.createElement('button');
      copyButton.type = 'button';
      copyButton.className = 'preview-hub-copy';
      copyButton.setAttribute('data-action', 'copy-link');
      copyButton.textContent = 'Copy link';
      copyButton.addEventListener('click', () => {
        const safeUrl = validatePreviewNavigationUrl(entry.url);
        if (!safeUrl) return;
        if (clipboard) {
          void Promise.resolve(clipboard.writeText(safeUrl));
        }
        options.onCopyLink?.(entry, safeUrl);
      });

      item.appendChild(selectButton);
      item.appendChild(copyButton);
      list.appendChild(item);
    }
  };

  const unsubscribe = controller.subscribe(() => {
    render();
  });

  render();

  if (options.autoLoad) {
    void controller.load();
  }

  return {
    controller,
    render,
    unmount: () => {
      unsubscribe();
      searchInput.removeEventListener('input', onSearchInput);
      refreshButton.removeEventListener('click', onRefreshClick);
    },
    elements: {
      root,
      searchInput,
      refreshButton,
      statusText,
      list,
    },
  };
}
