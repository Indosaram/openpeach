/**
 * The part of a web view that runs in its page: `webViewAgent` is written into every page the host
 * makes (web-view-page.ts), before any of the page's own scripts, and talks to the host.
 *
 * The page's scripts share its globals and may replace any of them. What it says goes over a port that
 * only its closure holds and that no event ever names; what it hears comes as messages to the window,
 * whose sender the browser vouches for. The host still takes nothing it hears on trust (web-view-message.ts).
 */

import type { StorageArea } from './web-view-storage.ts';

export type ColorScheme = 'light' | 'dark';

export interface AgentConfig {
  /** Names this document to the frame around it. */
  key: string;
  main: boolean;
  /** How many frames lie between this one and the main frame. */
  depth: number;
  url: string;
  referrer: string;
  schemes: readonly string[];
  handlers: readonly string[];
  endScripts: readonly string[];
  userAgent?: string;
  local: Record<string, string>;
  session: Record<string, string>;
  cookie: string;
  state: unknown;
  historyLength: number;
  historyIndex: number;
  storageLimit: number;
  /** The app's appearance, where the browser does not give it to a frame itself. */
  scheme: ColorScheme | null;
  refresh?: { seconds: number; url: string };
}

export interface FrameBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FrameText extends FrameBox {
  text: string;
  role: string;
}

export interface FrameRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: ArrayBuffer;
}

export type TouchPhase = 'down' | 'move' | 'up' | 'cancel';

/** What a page tells the host. A child frame's texts and touches come back through its parent, which knows where it is. */
export type FrameMessage =
  | { op: 'message'; name: string; body: unknown }
  | { op: 'title'; title: string }
  | { op: 'loaded' }
  | { op: 'address'; url: string; state: unknown; replace: boolean }
  | { op: 'go'; delta: number }
  | ({ op: 'navigate'; type: number; target: 'self' | 'blank' | 'top' | 'parent'; download: boolean; replace: boolean } & FrameRequest)
  | ({ op: 'fetch'; id: number } & FrameRequest)
  | { op: 'abort'; id: number }
  | { op: 'resource'; id: number; url: string; kind: 'image' | 'media' | 'script' | 'module' | 'style' }
  | { op: 'open'; id: number; url?: string; html?: string; sandbox: string | null }
  | { op: 'ask'; id: number; event: string; values: Record<string, unknown> }
  | { op: 'evaluated'; call: number; value?: unknown; error?: string }
  | { op: 'touch'; phase: TouchPhase; pointer: number; type: string; x: number; y: number }
  | { op: 'texts'; texts: FrameText[] }
  | { op: 'picture'; id: number; picture?: FramePicture; error?: string }
  | { op: 'childPicture'; id: number; key: string }
  | { op: 'store'; area: StorageArea; key: string; value: string | null }
  | { op: 'viewport'; width: number | 'device' | null; scale: number | null }
  | { op: 'closed' }
  /** The document ends, and what comes after it in the frame may be no page of the host's. */
  | { op: 'left' };

/** What the host tells a page. */
export type HostMessage =
  | { op: 'handlers'; handlers: readonly string[] }
  | { op: 'evaluate'; call: number; source: string; names?: string[]; values?: unknown[] }
  | { op: 'pop'; url: string; state: unknown }
  | { op: 'length'; length: number; index: number }
  | { op: 'fragment'; url: string }
  | { op: 'scheme'; scheme: ColorScheme }
  | { op: 'response'; id: number; status: number; mime: string; headers: Record<string, string> }
  | { op: 'data'; id: number; bytes: Uint8Array<ArrayBuffer> }
  | { op: 'end'; id: number; error?: string }
  | { op: 'reply'; id: number; value: unknown }
  | { op: 'childTexts'; key: string; texts: FrameText[] }
  | { op: 'childTouch'; key: string; phase: TouchPhase; pointer: number; type: string; x: number; y: number }
  | { op: 'child'; key: string; made: FrameDocument }
  | { op: 'picture'; id: number };

/** A page as an SVG image of its size in CSS pixels. */
export interface FramePicture {
  svg: string;
  width: number;
  height: number;
}

/** A resource the host fetched for a page. */
export interface FrameResource {
  mime: string;
  bytes: Uint8Array<ArrayBuffer>;
}

/** What a frame of a page shows: a document the host made, or an address the browser loads itself. */
export interface FrameDocument {
  key: string;
  html?: string;
  url?: string;
  sandbox: string | null;
}

/** Runs in the page, from its source text: nothing outside the function exists there. */
export function webViewAgent(config: AgentConfig, rewriteScript: (source: string) => string): void {
  type Loose = Record<string, unknown>;
  interface TrustedPolicy {
    createHTML(text: string): string;
    createScript(text: string): string;
    createScriptURL(text: string): string;
  }
  const globals = window as unknown as Loose;
  // Made first, because the page's own policy may forbid making one.
  const trusted = (globals['trustedTypes'] as { createPolicy(name: string, rules: TrustedPolicy): TrustedPolicy } | undefined)?.createPolicy(
    'openpeach',
    { createHTML: (text) => text, createScript: (text) => text, createScriptURL: (text) => text }
  );
  const realParent = window.parent;
  /** The host's own window: past the frame it puts around the main page. */
  let host = realParent.parent;
  for (let level = 0; level < config.depth; level += 1) host = host.parent;
  const { port1, port2 } = new MessageChannel();
  host.postMessage({ openPeachFrame: config.key }, '*', [port2]);
  const tell = port1.postMessage.bind(port1) as (message: FrameMessage) => void;
  /** A property of the browser's own, out of reach of what the page puts in its place. */
  const native = <Owner extends object, Name extends keyof Owner>(prototype: Owner, name: Name): ((object: Owner) => Owner[Name]) => {
    const get = Object.getOwnPropertyDescriptor(prototype, name)!.get!;
    return Function.prototype.call.bind(get) as (object: Owner) => Owner[Name];
  };
  window.addEventListener('pagehide', () => tell({ op: 'left' }));

  const nativeFetch = window.fetch.bind(window);
  const define = (target: object, properties: Record<string, PropertyDescriptor>) => {
    for (const [name, property] of Object.entries(properties)) {
      Object.defineProperty(target, name, { configurable: true, enumerable: true, ...property });
    }
  };

  // MARK: Asking the host

  let lastId = 0;
  const replies = new Map<number, (value: unknown) => void>();
  const ask = <Value>(make: (id: number) => FrameMessage): Promise<Value> => {
    const id = ++lastId;
    return new Promise<Value>((resolve) => {
      replies.set(id, (value) => resolve(value as Value));
      tell(make(id));
    });
  };
  const askApp = (event: string, values: Record<string, unknown> = {}) =>
    ask<unknown>((id) => ({ op: 'ask', id, event, values }));

  /** A value as WebKit hands it to the app; throws for one that has no counterpart there. */
  const plain = (value: unknown, around: unknown[] = []): unknown => {
    if (value === undefined || value === null) return null;
    if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') return value;
    if (value instanceof Date) return value.getTime() / 1000;
    if (typeof value !== 'object' || value instanceof Node || value === window || value instanceof Promise || around.includes(value)) {
      throw new TypeError('JavaScript execution returned a result of an unsupported type');
    }
    const inside = [...around, value];
    if (Array.isArray(value)) return value.map((item) => plain(item, inside));
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item, inside)]));
  };

  // MARK: Address and history

  let here = new URL(config.url);
  let state = config.state;
  let { historyLength, historyIndex } = config;
  const noteEntry = (isNew: boolean) => {
    if (isNew) historyLength = (historyIndex += 1) + 1;
  };
  const isApp = (url: URL) => config.schemes.includes(url.protocol.slice(0, -1));
  const absolute = (address: string): URL => (address.startsWith('#') ? new URL(address, here) : new URL(address, document.baseURI));
  const originOf = (url: URL) => (url.origin === 'null' && url.host ? `${url.protocol}//${url.host}` : url.origin);

  const showFragment = () => {
    const name = decodeURIComponent(here.hash.slice(1));
    const target = document.getElementById(name) ?? document.getElementsByName(name)[0];
    if (target) target.scrollIntoView();
    else if (name === '' || name === 'top') window.scrollTo(0, 0);
  };
  const run = (source: string): unknown => (0, eval)(trusted ? trusted.createScript(source) : source);

  interface Move {
    type?: number;
    target?: string;
    download?: boolean;
    replace?: boolean;
    method?: string;
    headers?: Record<string, string>;
    body?: ArrayBuffer;
  }
  const moveToFragment = (url: URL) => {
    const old = here.href;
    here = url;
    state = null;
    window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL: old, newURL: url.href }));
    showFragment();
  };
  const move = (url: URL, options: Move = {}) => {
    const { type = -1, target = '', download = false, replace = false, method = 'GET', headers = {}, body } = options;
    const name = target.toLowerCase();
    const isHere = name === '' || name === '_self' || (config.main && (name === '_top' || name === '_parent'));
    if (url.protocol === 'javascript:') {
      if (isHere) run(decodeURIComponent(url.href.slice('javascript:'.length)));
      return;
    }
    const [before, after] = [here.href.split('#')[0], url.href.split('#')[0]];
    if (isHere && !download && method === 'GET' && url.href.includes('#') && before === after) {
      if (here.href === url.href) return showFragment();
      noteEntry(!replace);
      tell({ op: 'address', url: url.href, state: null, replace });
      return moveToFragment(url);
    }
    const place = isHere ? 'self' : name === '_top' ? 'top' : name === '_parent' ? 'parent' : 'blank';
    tell({ op: 'navigate', url: url.href, method, headers, type, target: place, download, replace, ...(body ? { body } : {}) });
  };

  const address: Loose = {};
  for (const part of ['protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'] as const) {
    define(address, {
      [part]: {
        get: () => here[part],
        set: (value: string) => {
          const next = new URL(here.href);
          next[part] = value;
          move(next);
        },
      },
    });
  }
  define(address, {
    href: { get: () => here.href, set: (value: unknown) => move(absolute(String(value))) },
    origin: { get: () => originOf(here) },
    ancestorOrigins: { value: [] },
    assign: { value: (value: unknown) => move(absolute(String(value))) },
    replace: { value: (value: unknown) => move(absolute(String(value)), { replace: true }) },
    reload: { value: () => tell({ op: 'go', delta: 0 }) },
    toString: { value: () => here.href },
  });
  const standIn = { get: () => address, set: (value: unknown) => move(absolute(String(value))) };
  let top: Window = window;
  for (let level = 0; level < config.depth; level += 1) top = top.parent;
  define(window, {
    __openPeachLocation: standIn,
    __openPeachTop: { value: top },
    __openPeachParent: { value: config.main ? window : realParent },
  });
  define(document, {
    __openPeachLocation: standIn,
    URL: { get: () => here.href },
    documentURI: { get: () => here.href },
    referrer: { value: config.referrer },
  });
  // For a variable of a script that may hold the window, and may hold something else (web-view-script.ts).
  Object.defineProperty(Object.prototype, '__openPeachLocation', {
    configurable: true,
    get(this: { location: unknown }) {
      return this.location;
    },
    set(this: { location: unknown }, value: unknown) {
      this.location = value;
    },
  });
  /** A script made while the page runs, as text or as what a policy of the page made of it. */
  const readScript = (source: unknown): unknown => {
    if (typeof source === 'string') return rewriteScript(source);
    const isTrusted = trusted && source instanceof (globals['TrustedScript'] as new () => object);
    return isTrusted ? trusted.createScript(rewriteScript(String(source))) : source;
  };
  const nativeEval = window.eval;
  const NativeFunction = window.Function;
  const readFunction = (parts: unknown[]): string[] => [...parts.slice(0, -1), readScript(parts.at(-1) ?? '')] as string[];
  define(window, {
    __openPeachScript: { value: readScript, enumerable: false },
    __openPeachEval: { value: (source: unknown) => nativeEval(readScript(source) as string), enumerable: false },
    Function: {
      writable: true,
      enumerable: false,
      value: new Proxy(NativeFunction, {
        apply: (_, __, parts: unknown[]) => NativeFunction(...readFunction(parts)),
        construct: (_, parts: unknown[]) => new NativeFunction(...readFunction(parts)),
      }),
    },
  });
  // A sandboxed frame has an opaque origin in WebKit too.
  if (config.main) define(window, { origin: { value: originOf(here) } });

  const setState = (next: unknown, address: unknown, replace: boolean) => {
    if (address !== undefined && address !== null) {
      const url = absolute(String(address));
      if (originOf(url) !== originOf(here)) throw new DOMException('Blocked a history state with another origin', 'SecurityError');
      here = url;
    }
    state = structuredClone(next);
    noteEntry(!replace);
    tell({ op: 'address', url: here.href, state, replace });
  };
  define(History.prototype, {
    state: { get: () => state },
    length: { get: () => historyLength },
    pushState: { value: (next: unknown, _title: string, address?: unknown) => setState(next, address, false) },
    replaceState: { value: (next: unknown, _title: string, address?: unknown) => setState(next, address, true) },
    go: { value: (delta = 0) => tell({ op: 'go', delta }) },
    back: { value: () => tell({ op: 'go', delta: -1 }) },
    forward: { value: () => tell({ op: 'go', delta: 1 }) },
  });

  // MARK: What an opaque origin has no storage for

  const storage = (area: 'local' | 'session', stored: Record<string, string>): Storage => {
    const items = new Map(Object.entries(stored));
    // As WebKit counts: one byte a character, or two when any lies past Latin-1.
    const sizeOf = (text: string) => (/[^\0-\xff]/.test(text) ? 2 : 1) * text.length;
    let size = 0;
    for (const [key, value] of items) size += sizeOf(key) + sizeOf(value);
    const methods: Loose = {
      getItem: (key: unknown) => items.get(String(key)) ?? null,
      setItem: (name: unknown, content: unknown) => {
        const [key, value, old] = [String(name), String(content), items.get(String(name))];
        const next = size + sizeOf(value) - (old === undefined ? -sizeOf(key) : sizeOf(old));
        if (next > config.storageLimit) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        size = next;
        items.set(key, value);
        tell({ op: 'store', area, key, value });
      },
      removeItem: (name: unknown) => {
        const [key, old] = [String(name), items.get(String(name))];
        if (old === undefined) return;
        size -= sizeOf(key) + sizeOf(old);
        items.delete(key);
        tell({ op: 'store', area, key, value: null });
      },
      clear: () => [...items.keys()].forEach((key) => (methods['removeItem'] as (key: string) => void)(key)),
      key: (index: number) => [...items.keys()][index] ?? null,
    };
    return new Proxy(methods, {
      get: (_, key) => (key === 'length' ? items.size : typeof key === 'string' ? (methods[key] ?? items.get(key)) : undefined),
      set: (_, key, value) => {
        (methods['setItem'] as (key: unknown, value: unknown) => void)(key, value);
        return true;
      },
      deleteProperty: (_, key) => {
        (methods['removeItem'] as (key: unknown) => void)(key);
        return true;
      },
      has: (_, key) => items.has(String(key)),
      ownKeys: () => [...items.keys()],
      getOwnPropertyDescriptor: (_, key) =>
        items.has(String(key)) ? { value: items.get(String(key)), configurable: true, enumerable: true, writable: true } : undefined,
    }) as unknown as Storage;
  };
  const cookies = new Map(
    config.cookie
      .split('; ')
      .filter(Boolean)
      .map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)] as const)
  );
  if (config.main) {
    const local = storage('local', config.local);
    const session = storage('session', config.session);
    define(window, { localStorage: { get: () => local }, sessionStorage: { get: () => session } });
    define(document, {
      cookie: {
        get: () => [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
        set: (text: unknown) => {
          const [pair = '', ...attributes] = String(text).split(';');
          const at = pair.indexOf('=');
          const [name, value] = [pair.slice(0, at).trim(), pair.slice(at + 1).trim()];
          const isOver = attributes.some((attribute) => {
            const [key = '', limit = ''] = attribute.trim().split('=');
            if (key.toLowerCase() === 'max-age') return Number(limit) <= 0;
            return key.toLowerCase() === 'expires' && Date.parse(limit) <= Date.now();
          });
          if (isOver) cookies.delete(name);
          else cookies.set(name, value);
          tell({ op: 'store', area: 'cookie', key: name, value: isOver ? null : value });
        },
      },
    });
  }
  if (config.userAgent !== undefined) define(Navigator.prototype, { userAgent: { value: config.userAgent } });

  // MARK: Appearance

  let { scheme } = config;
  const nativeMatchMedia = window.matchMedia.bind(window);
  const SCHEME_QUERY = /\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/gi;
  const TOUCH_TRUE_QUERY = /\(\s*(?:(?:any-)?pointer\s*:\s*coarse|(?:any-)?hover\s*:\s*none)\s*\)/gi;
  const TOUCH_FALSE_QUERY = /\(\s*(?:(?:any-)?pointer\s*:\s*fine|(?:any-)?hover\s*:\s*hover)\s*\)/gi;
  const nativeScheme = (): ColorScheme => (nativeMatchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  /** A media query with mobile touch and appearance answered: one side holds for every width. */
  const rewriteTouch = (query: string) =>
    query.replace(TOUCH_TRUE_QUERY, '(min-width: 0px)').replace(TOUCH_FALSE_QUERY, '(max-width: -1px)');
  const answered = (query: string, by: ColorScheme | null) => {
    const touched = rewriteTouch(query);
    if (by === null) return touched;
    return touched.replace(SCHEME_QUERY, (_, wanted: string) => (wanted.toLowerCase() === by ? '(min-width: 0px)' : '(max-width: -1px)'));
  };
  const askedQueries = new Set<() => void>();
  const ownQueries = new WeakMap<object, string>();
  /** Gives the page's style sheets the app's appearance. */
  const applyScheme = () => {
    if (scheme === null) return;
    const turn = (media: MediaList | undefined, owner: object) => {
      const query = ownQueries.get(owner) ?? media?.mediaText;
      if (!media || query === undefined || query.search(SCHEME_QUERY) < 0) return;
      ownQueries.set(owner, query);
      const next = answered(query, scheme!);
      if (media.mediaText !== next) media.mediaText = next;
    };
    const visit = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if (rule instanceof CSSMediaRule) turn(rule.media, rule);
        if (rule instanceof CSSImportRule && rule.styleSheet) turn(rule.media, rule);
        const inside = rule instanceof CSSImportRule ? rule.styleSheet : (rule as CSSGroupingRule);
        if (inside && 'cssRules' in inside) visit(inside.cssRules);
      }
    };
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
      turn(sheet.media, sheet);
      try {
        visit(sheet.cssRules);
      } catch {
        console.warn(`[OpenPeach] ${sheet.href ?? 'a style sheet'} keeps the computer's appearance: the page may not read it`);
      }
    }
    const root = document.documentElement;
    const named = document.querySelector('meta[name=color-scheme i]')?.getAttribute('content') ?? '';
    const isForced = root.style.colorScheme === (scheme === 'dark' ? 'light' : 'dark');
    if (isForced || /light.*dark|dark.*light/.test(`${named};${getComputedStyle(root).colorScheme}`)) root.style.colorScheme = scheme;
  };
  // The phone's scroll bars lie over the page, and Safari there knows no `::-webkit-scrollbar`
  // (https://developer.mozilla.org/docs/Web/CSS/::-webkit-scrollbar#browser_compatibility).
  const bars = new CSSStyleSheet();
  bars.replaceSync('*{scrollbar-width:none!important}');
  const adopted = Object.getOwnPropertyDescriptor(Document.prototype, 'adoptedStyleSheets')!;
  Object.defineProperty(Document.prototype, 'adoptedStyleSheets', {
    ...adopted,
    set(this: Document, sheets: CSSStyleSheet[]) {
      adopted.set!.call(this, this === document ? [...sheets].filter((sheet) => sheet !== bars).concat(bars) : sheets);
    },
  });
  document.adoptedStyleSheets = [];
  window.matchMedia = (query) => {
    const hasScheme = scheme !== null && query.search(SCHEME_QUERY) >= 0;
    const hasTouch = query.search(TOUCH_TRUE_QUERY) >= 0 || query.search(TOUCH_FALSE_QUERY) >= 0;
    if (!hasScheme && !hasTouch) return nativeMatchMedia(query);
    if (!hasScheme) {
      const list = nativeMatchMedia(rewriteTouch(query));
      define(list, { media: { value: query } });
      return list;
    }
    const list = new EventTarget() as MediaQueryList;
    const matches = () => nativeMatchMedia(answered(query, scheme)).matches;
    let last = matches();
    define(list, {
      media: { value: query },
      matches: { get: matches },
      onchange: { value: null, writable: true },
      addListener: { value: (listener: EventListener) => list.addEventListener('change', listener) },
      removeListener: { value: (listener: EventListener) => list.removeEventListener('change', listener) },
    });
    const check = () => {
      if (matches() === last) return;
      last = !last;
      const event = new MediaQueryListEvent('change', { media: query, matches: last });
      list.dispatchEvent(event);
      list.onchange?.(event);
    };
    askedQueries.add(check);
    return list;
  };
  if (scheme !== null) {
    document.addEventListener('load', applyScheme, true);
  }

  // MARK: Messages, dialogs and windows

  const setHandlers = (names: readonly string[]) => {
    if (names.length === 0) {
      delete globals['webkit'];
      return;
    }
    const messageHandlers = Object.fromEntries(
      names.map((name) => [name, { postMessage: (body: unknown) => tell({ op: 'message', name, body: plain(body) }) }])
    );
    globals['webkit'] = { messageHandlers };
  };
  setHandlers(config.handlers);

  // A frame cannot wait for the app: no browser lets one block without leaving its process, and Chrome
  // answers these for a frame of another origin at once, unseen. So an alert does not hold the page, and
  // `confirm` and `prompt`, whose answers it needs at once, answer as WebKit does for an app without a
  // delegate, and say so. The app is not asked for an answer that would come too late.
  const cannotAsk = (name: string, message: unknown) =>
    console.error(`[OpenPeach] ${name}(${JSON.stringify(String(message ?? ''))}) was not shown to the app: a page in a browser frame cannot wait for its answer`);
  window.confirm = (message?: string) => {
    cannotAsk('confirm', message);
    return false;
  };
  window.prompt = (message?: string) => {
    cannotAsk('prompt', message);
    return null;
  };
  window.alert = (message?: unknown) => void askApp('alert', { message: message === undefined ? '' : String(message) });
  window.close = () => tell({ op: 'closed' });
  window.open = (url?: string | URL, target?: string) => {
    move(url === undefined || url === '' ? new URL('about:blank') : absolute(String(url)), { target: target || '_blank' });
    return null;
  };

  // MARK: Loading through the app

  interface Transfer {
    response(message: Extract<HostMessage, { op: 'response' }>): void;
    data(bytes: Uint8Array<ArrayBuffer>): void;
    end(error?: string): void;
  }
  const transfers = new Map<number, Transfer>();

  const appFetch = async (url: URL, init: RequestInit): Promise<Response> => {
    const { signal } = init;
    signal?.throwIfAborted();
    const headers = new Headers(init.headers);
    let body: ArrayBuffer | undefined;
    if (init.body !== undefined && init.body !== null) {
      const packed = new Response(init.body);
      const type = packed.headers.get('content-type');
      if (type && !headers.has('content-type')) headers.set('content-type', type);
      body = await packed.arrayBuffer();
    }
    const id = ++lastId;
    return new Promise<Response>((resolve, reject) => {
      let into: ReadableStreamDefaultController<Uint8Array> | undefined;
      const fail = (reason: unknown) => {
        transfers.delete(id);
        reject(reason);
        into?.error(reason);
      };
      signal?.addEventListener('abort', () => {
        if (!transfers.has(id)) return;
        tell({ op: 'abort', id });
        fail(signal.reason);
      });
      /** A body that ends early fails with the reason the stream has, which the browser swallows. */
      const finish = (response: Response): Response => {
        const readers = (['arrayBuffer', 'blob', 'bytes', 'formData', 'json', 'text'] as const).flatMap((name) => {
          const read = response[name] as (() => Promise<unknown>) | undefined;
          return read
            ? [[name, { value: () => read.call(response).catch((error: unknown) => Promise.reject(signal?.aborted ? signal.reason : error)) }] as const]
            : [];
        });
        const clone = response.clone.bind(response);
        define(response, { ...Object.fromEntries(readers), url: { value: url.href }, clone: { value: () => finish(clone()) } });
        return response;
      };
      const stream = new ReadableStream<Uint8Array>({
        start: (controller) => void (into = controller),
        cancel: () => {
          transfers.delete(id);
          tell({ op: 'abort', id });
        },
      });
      transfers.set(id, {
        response: ({ status, headers, mime }) => {
          const all = new Headers();
          for (const [name, value] of Object.entries(headers)) {
            // A header holds bytes; what is past Latin-1 goes as UTF-8, as a server sends it.
            const bytes = /^[\0-\xff]*$/.test(value) ? value : String.fromCharCode(...new TextEncoder().encode(value));
            try {
              all.append(name, bytes);
            } catch {
              console.warn(`[OpenPeach] the app's answer for ${url.href} has a header no page can be given: ${name}`);
            }
          }
          if (!all.has('content-type')) all.set('content-type', mime);
          const isEmpty = status === 204 || status === 205 || status === 304;
          resolve(finish(new Response(isEmpty ? null : stream, { status, headers: all })));
        },
        data: (bytes) => into?.enqueue(bytes),
        end: (error) => {
          if (error !== undefined) return fail(new TypeError(`Load failed: ${error}`));
          transfers.delete(id);
          into?.close();
        },
      });
      const method = (init.method ?? 'GET').toUpperCase();
      tell({ op: 'fetch', id, url: url.href, method, headers: Object.fromEntries(headers), ...(body ? { body } : {}) });
    });
  };

  const fetchAny = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : null;
    const url = absolute(request ? request.url : String(input));
    if (!isApp(url)) return nativeFetch(input, init);
    if (!request) return appFetch(url, init ?? {});
    const body = init?.body ?? (request.body ? await request.arrayBuffer() : undefined);
    const { method, headers, signal } = request;
    return appFetch(url, { method, headers, signal, ...init, ...(body === undefined ? {} : { body }) });
  };
  define(window, { fetch: { value: fetchAny, writable: true } });

  const NativeRequest = window.XMLHttpRequest;
  class AppRequest extends NativeRequest {
    private app: { url: URL; method: string; headers: Headers; abort: AbortController } | null = null;
    private done: { status: number; headers: Headers; bytes: ArrayBuffer; url: string } | null = null;
    private step = 0;
    private wanted: XMLHttpRequestResponseType = '';

    override open(method: string, url: string | URL, async = true, user?: string | null, password?: string | null): void {
      const target = absolute(String(url));
      this.app = null;
      if (!isApp(target)) return super.open(method, target.href, async, user, password);
      if (!async) throw new DOMException('An app cannot answer a synchronous request', 'InvalidAccessError');
      this.app = { url: target, method, headers: new Headers(), abort: new AbortController() };
      this.done = null;
      this.enter(1);
    }
    override setRequestHeader(name: string, value: string): void {
      if (this.app) this.app.headers.append(name, value);
      else super.setRequestHeader(name, value);
    }
    override send(body?: Document | XMLHttpRequestBodyInit | null): void {
      const { app } = this;
      if (!app) return super.send(body);
      const { url, method, headers } = app;
      const content = body instanceof Document ? new XMLSerializer().serializeToString(body) : body;
      void appFetch(url, { method, headers, signal: app.abort.signal, body: content ?? null }).then(
        async (response) => {
          const bytes = await response.arrayBuffer();
          if (this.app !== app) return;
          this.done = { status: response.status, headers: response.headers, bytes, url: url.href };
          this.enter(2);
          this.enter(3);
          this.finish('load', bytes.byteLength);
        },
        () => {
          if (this.app === app) this.finish(app.abort.signal.aborted ? 'abort' : 'error', 0);
        }
      );
    }
    override abort(): void {
      if (this.app) this.app.abort.abort();
      else super.abort();
    }
    private enter(step: number): void {
      this.step = step;
      this.dispatchEvent(new Event('readystatechange'));
    }
    private finish(event: string, loaded: number): void {
      this.enter(4);
      this.dispatchEvent(new ProgressEvent(event, { lengthComputable: true, loaded, total: loaded }));
      this.dispatchEvent(new ProgressEvent('loadend', { lengthComputable: true, loaded, total: loaded }));
    }
    override get readyState(): number {
      return this.app ? this.step : super.readyState;
    }
    override get status(): number {
      return this.app ? (this.done?.status ?? 0) : super.status;
    }
    override get responseURL(): string {
      return this.app ? (this.done?.url ?? '') : super.responseURL;
    }
    override get responseType(): XMLHttpRequestResponseType {
      return this.app ? this.wanted : super.responseType;
    }
    override set responseType(type: XMLHttpRequestResponseType) {
      this.wanted = type;
      super.responseType = type;
    }
    override get responseText(): string {
      return this.app ? new TextDecoder().decode(this.done?.bytes) : super.responseText;
    }
    override get response(): unknown {
      if (!this.app) return super.response;
      if (this.wanted === '' || this.wanted === 'text') return this.responseText;
      if (!this.done) return null;
      const type = this.done.headers.get('content-type') ?? '';
      if (this.wanted === 'arraybuffer') return this.done.bytes;
      if (this.wanted === 'blob') return new Blob([this.done.bytes], { type });
      if (this.wanted === 'json') return JSON.parse(this.responseText);
      return new DOMParser().parseFromString(this.responseText, type.includes('xml') ? 'application/xml' : 'text/html');
    }
    override getResponseHeader(name: string): string | null {
      return this.app ? (this.done?.headers.get(name) ?? null) : super.getResponseHeader(name);
    }
    override getAllResponseHeaders(): string {
      if (!this.app) return super.getAllResponseHeaders();
      return [...(this.done?.headers ?? [])].map(([name, value]) => `${name}: ${value}\r\n`).join('');
    }
  }
  window.XMLHttpRequest = AppRequest;

  // MARK: Elements that load

  interface Held {
    address: string;
    ready: Promise<void>;
  }
  type Kind = 'image' | 'media' | 'script' | 'style' | 'frame' | 'markup';
  /** Addresses of the app that elements were given; the element itself gets what the host made of them. */
  const held = new WeakMap<Element, Map<string, Held>>();
  const frames = new Map<string, HTMLIFrameElement>();
  const nativeSetAttribute = Element.prototype.setAttribute;
  const nativeGetAttribute = Element.prototype.getAttribute;
  /** What the first load of the page still waits for. */
  let waiting = 0;
  let isLoaded = false;

  const LOADS: [string, string, Kind][] = [
    ['HTMLImageElement', 'src', 'image'],
    ['HTMLInputElement', 'src', 'image'],
    ['HTMLScriptElement', 'src', 'script'],
    ['HTMLLinkElement', 'href', 'style'],
    ['HTMLMediaElement', 'src', 'media'],
    ['HTMLSourceElement', 'src', 'media'],
    ['HTMLVideoElement', 'poster', 'image'],
    ['HTMLEmbedElement', 'src', 'media'],
    ['HTMLObjectElement', 'data', 'media'],
    ['HTMLIFrameElement', 'src', 'frame'],
    ['HTMLIFrameElement', 'srcdoc', 'markup'],
  ];
  const prototypeOf = (name: string) => (globals[name] as { prototype: Element }).prototype;
  const kindOf = (element: Element, attribute: string): Kind | undefined =>
    LOADS.find(([name, its]) => its === attribute && prototypeOf(name).isPrototypeOf(element))?.[2];

  /** What `setNative` last wrote, so that the observer below leaves it alone. */
  const placed = new WeakMap<Element, Map<string, string>>();
  const setNative = (element: Element, attribute: string, value: string) => {
    placed.set(element, (placed.get(element) ?? new Map<string, string>()).set(attribute, value));
    const isScript = attribute === 'src' && element instanceof HTMLScriptElement;
    const text = !trusted ? value : isScript ? trusted.createScriptURL(value) : trusted.createHTML(value);
    nativeSetAttribute.call(element, attribute, attribute === 'srcdoc' || isScript ? text : value);
  };
  const showFrame = (frame: HTMLIFrameElement, made: FrameDocument) => {
    for (const [key, other] of frames) if (other === frame) frames.delete(key);
    frames.set(made.key, frame);
    if (made.sandbox !== null) nativeSetAttribute.call(frame, 'sandbox', made.sandbox);
    if (made.html !== undefined) return setNative(frame, 'srcdoc', made.html);
    frame.removeAttribute('srcdoc');
    setNative(frame, 'src', made.url ?? 'about:blank');
  };
  const load = async (element: Element, attribute: string, kind: Kind, value: string): Promise<void> => {
    if (kind === 'frame' || kind === 'markup') {
      const frame = element as HTMLIFrameElement;
      const sandbox = nativeGetAttribute.call(frame, 'sandbox');
      const source = kind === 'frame' ? { url: absolute(value).href } : { html: value };
      const made = await ask<FrameDocument | null>((id) => ({ op: 'open', id, sandbox, ...source }));
      if (made && held.get(frame)?.get(attribute)?.address === value) showFrame(frame, made);
      return;
    }
    const url = absolute(value);
    const as = kind === 'script' && (element as HTMLScriptElement).type === 'module' ? 'module' : kind;
    const found = await ask<FrameResource | null>((id) => ({ op: 'resource', id, url: url.href, kind: as }));
    if (held.get(element)?.get(attribute)?.address !== value) return;
    if (!found) {
      element.dispatchEvent(new Event('error'));
      return;
    }
    const blob = URL.createObjectURL(new Blob([found.bytes], { type: found.mime }));
    setNative(element, attribute, blob + url.hash);
  };
  /** True when the host has to load `value` for the element, which then waits for it. */
  const hold = (element: Element, attribute: string, value: string): boolean => {
    const kind = kindOf(element, attribute);
    if (!kind) return false;
    if (kind === 'style' && !/\bstylesheet\b/i.test((element as HTMLLinkElement).rel || 'stylesheet')) return false;
    if (kind !== 'markup' && !(URL.canParse(value, document.baseURI) && isApp(absolute(value)))) {
      held.get(element)?.delete(attribute);
      return false;
    }
    const all = held.get(element) ?? new Map<string, Held>();
    held.set(element, all);
    if (element instanceof HTMLIFrameElement && all.size === 0) {
      // Without an address yet, the frame has loaded an empty page the element never asked for.
      element.addEventListener(
        'load',
        (event) => {
          if (![...frames.values()].includes(element)) event.stopImmediatePropagation();
        },
        true
      );
    }
    const isFirst = !isLoaded;
    if (isFirst) waiting += 1;
    // The element's other attributes are read once the script that makes it has set them.
    const ready = Promise.resolve()
      .then(() => load(element, attribute, kind, value))
      .finally(() => {
        if (isFirst) waiting -= 1;
        reportLoaded();
      });
    all.set(attribute, { address: value, ready });
    return true;
  };

  for (const [name, attribute] of LOADS) {
    const prototype = prototypeOf(name);
    const native = Object.getOwnPropertyDescriptor(prototype, attribute)!;
    define(prototype, {
      [attribute]: {
        get(this: Element) {
          const own = held.get(this)?.get(attribute)?.address;
          if (own === undefined) return native.get!.call(this);
          return attribute === 'srcdoc' ? own : absolute(own).href;
        },
        set(this: Element, value: unknown) {
          if (!hold(this, attribute, String(value))) native.set!.call(this, value);
        },
      },
    });
  }
  Element.prototype.setAttribute = function (name, value) {
    if (!hold(this, name.toLowerCase(), String(value))) nativeSetAttribute.call(this, name, value);
  };
  Element.prototype.getAttribute = function (name) {
    return held.get(this)?.get(name.toLowerCase())?.address ?? nativeGetAttribute.call(this, name);
  };
  const nativeDecode = HTMLImageElement.prototype.decode;
  HTMLImageElement.prototype.decode = async function () {
    await held.get(this)?.get('src')?.ready;
    return nativeDecode.call(this);
  };

  /** Takes over what the parser or `innerHTML` set without calling a setter. */
  const adopt = (element: Element) => {
    for (const { name, value } of [...element.attributes]) {
      const attribute = name.startsWith('data-openpeach-') ? name.slice('data-openpeach-'.length) : name;
      if (attribute === name && placed.get(element)?.get(name) === value) continue;
      if (hold(element, attribute, value)) element.removeAttribute(name);
    }
  };

  // MARK: Leaving the page

  const pack = async (form: HTMLFormElement, submitter: HTMLElement | null) => {
    const attribute = (name: string) => submitter?.getAttribute(`form${name}`) ?? form.getAttribute(name) ?? '';
    const data = new FormData(form, submitter);
    const url = absolute(attribute('action') || here.href);
    const method = attribute('method').toUpperCase() === 'POST' ? 'POST' : 'GET';
    const target = attribute('target');
    const pairs = [...data].map(([key, value]) => [key, typeof value === 'string' ? value : value.name]);
    if (method === 'GET') {
      url.search = new URLSearchParams(pairs).toString();
      return move(url, { type: 1, target });
    }
    const body = new Response(attribute('enctype') === 'multipart/form-data' ? data : new URLSearchParams(pairs));
    const headers = { 'Content-Type': body.headers.get('content-type')! };
    move(url, { type: 1, target, method, headers, body: await body.arrayBuffer() });
  };
  HTMLFormElement.prototype.submit = function () {
    void pack(this, null);
  };
  window.addEventListener('submit', (event) => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    if ((event.submitter?.getAttribute('formmethod') ?? form.method) === 'dialog') form.closest('dialog')?.close();
    else void pack(form, event.submitter);
  });

  let isBrowsersOwn = false;
  const chooseFiles = async (input: HTMLInputElement) => {
    const answer = await askApp('files', { multiple: input.multiple });
    if (!Array.isArray(answer)) {
      isBrowsersOwn = true;
      input.click();
      isBrowsersOwn = false;
      return;
    }
    if (answer.length === 0) {
      input.dispatchEvent(new Event('cancel', { bubbles: true }));
      return;
    }
    const files = new DataTransfer();
    for (const { name, data } of answer as { name: string; data: string }[]) {
      files.items.add(new File([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], name));
    }
    input.files = files.files;
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  window.addEventListener('click', (event) => {
    if (event.defaultPrevented) return;
    const path = event.composedPath();
    const input = path[0];
    if (input instanceof HTMLInputElement && input.type === 'file' && !isBrowsersOwn) {
      event.preventDefault();
      void chooseFiles(input);
      return;
    }
    const link = path.find((node) => (node instanceof HTMLAnchorElement || node instanceof HTMLAreaElement) && node.hasAttribute('href'));
    if (!link) return;
    event.preventDefault();
    const anchor = link as HTMLAnchorElement;
    const target = anchor.target || document.querySelector('base[target]')?.getAttribute('target') || '';
    move(absolute(anchor.getAttribute('href')!), { type: 0, target, download: anchor.hasAttribute('download') });
  });
  window.addEventListener('contextmenu', (event) => {
    if (event.defaultPrevented) return;
    const link = event.composedPath().find((node) => node instanceof HTMLAnchorElement);
    if (!link) return;
    event.preventDefault();
    void askApp('menu', { link: (link as HTMLAnchorElement).href });
  });

  // MARK: Permissions

  const devices = navigator.mediaDevices as MediaDevices | undefined;
  if (devices) {
    // Browsers give a page at an opaque origin no camera ("Invalid security origin" in Chrome), so the app
    // is not asked to allow what the page then cannot have.
    devices.getUserMedia = () => {
      const reason = 'OpenPeach cannot give a web page the camera or microphone: browsers refuse them to the separate origin it runs at';
      console.error(`[OpenPeach] ${reason}`);
      return Promise.reject(new DOMException(reason, 'NotAllowedError'));
    };
  }
  const requestPermission = async () => ((await askApp('motion')) === false ? 'denied' : 'granted');
  for (const name of ['DeviceMotionEvent', 'DeviceOrientationEvent']) {
    if (globals[name]) define(globals[name] as object, { requestPermission: { value: requestPermission } });
  }

  // MARK: Touches

  interface Drag {
    pointer: number;
    x: number;
    y: number;
    time: number;
    scroller: Element;
    speedX: number;
    speedY: number;
    isOn: boolean;
  }
  /** How far a finger moves before UIScrollView's pan begins, in points. */
  const PAN_SLOP = 10;
  /** Sets the fingers' numbers, which start at 0, apart from the mouse's pointer, which is 1. */
  const FIRST_FINGER = 2;
  /** UIScrollView.DecelerationRate.normal, per millisecond. */
  const DECELERATION = 0.998;
  let drag: Drag | null = null;
  let glide = 0;
  let swallowsClick = false;

  /** What a finger on `target` scrolls, or null where the page keeps the drag for itself. */
  const scrollerOf = (target: EventTarget | null): Element | null => {
    let found: Element | null = null;
    for (let element = target instanceof Element ? target : null; element; element = element.parentElement) {
      if (element.matches('input, textarea, select, [contenteditable]')) return null;
      const style = getComputedStyle(element);
      if (style.touchAction === 'none') return null;
      const scrolls = (overflow: string, inner: number, outer: number) => /auto|scroll/.test(overflow) && inner > outer;
      const isScroller =
        scrolls(style.overflowY, element.scrollHeight, element.clientHeight) || scrolls(style.overflowX, element.scrollWidth, element.clientWidth);
      if (!found && isScroller) found = element;
    }
    return found ?? document.scrollingElement;
  };
  const [xOf, yOf] = [native(MouseEvent.prototype, 'clientX'), native(MouseEvent.prototype, 'clientY')];
  const [pointerOf, pointerTypeOf] = [native(PointerEvent.prototype, 'pointerId'), native(PointerEvent.prototype, 'pointerType')];
  const touch = (phase: TouchPhase, event: PointerEvent) => {
    const type = pointerTypeOf(event);
    if (!event.isTrusted || type === 'touch') return;
    tell({ op: 'touch', phase, pointer: pointerOf(event), type, x: xOf(event), y: yOf(event) });
  };
  // The browser ends a finger's pointer when it starts to scroll, but the app's recognizers follow it on.
  // Safari on a Mac has no touch events.
  if ('TouchEvent' in window) {
    const changedOf = native(TouchEvent.prototype, 'changedTouches');
    const countOf = native(TouchList.prototype, 'length');
    const [fingerOf, leftOf, topOf] = [native(Touch.prototype, 'identifier'), native(Touch.prototype, 'clientX'), native(Touch.prototype, 'clientY')];
    for (const [name, phase] of [['touchstart', 'down'], ['touchmove', 'move'], ['touchend', 'up'], ['touchcancel', 'cancel']] as const) {
      window.addEventListener(
        name,
        (event) => {
          if (!event.isTrusted) return;
          const changed = changedOf(event);
          for (let index = 0; index < countOf(changed); index += 1) {
            const finger = changed[index]!;
            tell({ op: 'touch', phase, pointer: FIRST_FINGER + fingerOf(finger), type: 'touch', x: leftOf(finger), y: topOf(finger) });
          }
        },
        { capture: true, passive: true }
      );
    }
  }
  window.addEventListener(
    'pointerdown',
    (event) => {
      touch('down', event);
      cancelAnimationFrame(glide);
      swallowsClick = false;
      const scroller = event.pointerType === 'mouse' && event.button === 0 ? scrollerOf(event.composedPath()[0] ?? null) : null;
      drag = scroller && {
        pointer: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp, scroller, speedX: 0, speedY: 0, isOn: false,
      };
    },
    true
  );
  window.addEventListener(
    'pointermove',
    (event) => {
      if (event.buttons !== 0) touch('move', event);
      if (!drag || drag.pointer !== event.pointerId) return;
      const [dx, dy] = [event.clientX - drag.x, event.clientY - drag.y];
      if (!drag.isOn && Math.hypot(dx, dy) < PAN_SLOP) return;
      if (!drag.isOn) {
        drag.isOn = true;
        swallowsClick = true;
        getSelection()?.removeAllRanges();
      }
      const elapsed = Math.max(1, event.timeStamp - drag.time);
      drag.scroller.scrollBy({ left: -dx, top: -dy, behavior: 'instant' });
      Object.assign(drag, { x: event.clientX, y: event.clientY, time: event.timeStamp, speedX: dx / elapsed, speedY: dy / elapsed });
    },
    true
  );
  const endDrag = (event: PointerEvent) => {
    const ended = drag;
    drag = null;
    if (!ended?.isOn || event.type === 'pointercancel') return;
    let { speedX, speedY } = ended;
    let before = event.timeStamp;
    const step = (now: number) => {
      const elapsed = Math.max(0, now - before);
      before = now;
      ended.scroller.scrollBy({ left: -speedX * elapsed, top: -speedY * elapsed, behavior: 'instant' });
      speedX *= DECELERATION ** elapsed;
      speedY *= DECELERATION ** elapsed;
      if (Math.hypot(speedX, speedY) * elapsed > 1 / devicePixelRatio || elapsed === 0) glide = requestAnimationFrame(step);
    };
    glide = requestAnimationFrame(step);
  };
  window.addEventListener('pointerup', (event) => (touch('up', event), endDrag(event)), true);
  window.addEventListener('pointercancel', (event) => (touch('cancel', event), endDrag(event)), true);
  window.addEventListener('selectstart', (event) => drag?.isOn && event.preventDefault(), true);
  window.addEventListener('dragstart', (event) => drag && event.preventDefault(), true);
  window.addEventListener(
    'click',
    (event) => {
      if (!swallowsClick) return;
      swallowsClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true
  );

  // MARK: What the page shows

  const shadows = new WeakMap<Element, ShadowRoot>();
  const nativeAttachShadow = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (options) {
    const shadow = nativeAttachShadow.call(this, options);
    shadows.set(this, shadow);
    return shadow;
  };
  const shadowOf = (element: Element): ShadowRoot | null => element.shadowRoot ?? shadows.get(element) ?? null;
  const childTexts = new Map<string, FrameText[]>();
  let lastTexts = '';
  let isTextDue = false;
  /** The part of the time that may go into looking for texts that moved, which no event tells of. */
  const LOOKING_SHARE = 0.05;

  const roleOf = (element: Element): string => {
    if (element.closest('a[href], [role=link]')) return 'link';
    if (element.closest('button, [role=button], summary')) return 'button';
    if (element.closest('h1, h2, h3, h4, h5, h6, [role=heading]')) return 'heading';
    return 'text';
  };
  const intersect = (a: FrameBox, b: FrameBox): FrameBox | null => {
    const [x, y] = [Math.max(a.x, b.x), Math.max(a.y, b.y)];
    const [right, bottom] = [Math.min(a.x + a.width, b.x + b.width), Math.min(a.y + a.height, b.y + b.height)];
    return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
  };
  /** The part of `box` that the boxes around `element` let show. */
  const seen = (element: Element, box: FrameBox): FrameBox | null => {
    let left: FrameBox | null = intersect(box, { x: 0, y: 0, width: innerWidth, height: innerHeight });
    for (let around: Element | null = element; around && left; around = around.parentElement) {
      const isRoot = around === document.documentElement || around === document.body;
      if (!isRoot && getComputedStyle(around).overflow !== 'visible') left = intersect(left, around.getBoundingClientRect());
    }
    return left;
  };
  const isShown = (element: Element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const collectTexts = (): FrameText[] => {
    const texts: FrameText[] = [];
    const add = (element: Element, text: string, box: FrameBox, role: string) => {
      const words = text.replace(/\s+/g, ' ').trim();
      if (!words || !isShown(element) || !seen(element, box)) return;
      texts.push({ text: words, role, x: box.x, y: box.y, width: box.width, height: box.height });
    };
    const walk = (root: Node) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node instanceof Text) {
          const element = node.parentElement ?? (node.getRootNode() as ShadowRoot).host;
          if (!node.data.trim() || !element || element.matches('script, style, noscript, textarea, option, title')) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          add(element, node.data, range.getBoundingClientRect(), roleOf(element));
          continue;
        }
        const element = node as Element;
        const shadow = shadowOf(element);
        if (shadow) walk(shadow);
        if (element instanceof HTMLImageElement) add(element, element.alt, element.getBoundingClientRect(), 'image');
        else if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
          if (element.type === 'hidden' || element.type === 'file') continue;
          const text = element.type === 'password' ? '•'.repeat(element.value.length) : element.value;
          add(element, text || element.placeholder, element.getBoundingClientRect(), /^(?:submit|button|reset)$/.test(element.type) ? 'button' : 'textbox');
        } else if (element instanceof HTMLSelectElement) {
          add(element, element.selectedOptions[0]?.text ?? '', element.getBoundingClientRect(), 'button');
        } else if (element instanceof HTMLIFrameElement) {
          const key = [...frames].find(([, frame]) => frame === element)?.[0];
          const box = element.getBoundingClientRect();
          const [left, top] = [box.x + element.clientLeft, box.y + element.clientTop];
          const inside = { x: left, y: top, width: element.clientWidth, height: element.clientHeight };
          for (const text of (key && childTexts.get(key)) || []) {
            const moved = { ...text, x: text.x + left, y: text.y + top };
            if (intersect(moved, inside)) add(element, text.text, moved, text.role);
          }
        }
      }
    };
    if (document.body) walk(document.body);
    return texts;
  };
  let nextLook: ReturnType<typeof setTimeout> | undefined;
  const noteTexts = () => {
    if (isTextDue) return;
    isTextDue = true;
    requestAnimationFrame(() => {
      isTextDue = false;
      const start = performance.now();
      const texts = collectTexts();
      const next = JSON.stringify(texts);
      clearTimeout(nextLook);
      nextLook = setTimeout(noteTexts, (performance.now() - start) / LOOKING_SHARE);
      if (next === lastTexts) return;
      lastTexts = next;
      tell({ op: 'texts', texts });
    });
  };

  let lastTitle = '';
  let lastViewport: string | null = null;
  /** The viewport a page asks for in its `<meta name="viewport">`, which a browser heeds for a main page only. */
  const noteViewport = () => {
    const content = document.querySelector('meta[name=viewport i]')?.getAttribute('content') ?? '';
    if (!config.main || !isParsed || content === lastViewport) return;
    lastViewport = content;
    const wants = new Map(content.toLowerCase().split(/[,;]/).map((pair) => {
      const [name = '', value = ''] = pair.split('=');
      return [name.trim(), value.trim()] as const;
    }));
    const scale = Number.parseFloat(wants.get('initial-scale') ?? '');
    const width = wants.get('width') ?? '';
    // Without either, WebKit lays a page out 980 points wide (ViewportConfiguration::webpageParameters).
    const fallback = Number.isFinite(scale) ? null : 980;
    const asked = width === 'device-width' ? 'device' : Number.parseFloat(width) || fallback;
    tell({ op: 'viewport', width: asked, scale: Number.isFinite(scale) ? scale : null });
  };
  const noteChanges = () => {
    applyScheme();
    if (document.title !== lastTitle) {
      lastTitle = document.title;
      tell({ op: 'title', title: lastTitle });
    }
    noteViewport();
    noteTexts();
  };

  let isParsed = false;
  let isWindowLoaded = false;
  const reportLoaded = () => {
    if (isLoaded || !isWindowLoaded || waiting > 0) return;
    isLoaded = true;
    tell({ op: 'loaded' });
    noteTexts();
  };
  new MutationObserver((records) => {
    for (const { target, addedNodes, attributeName } of records) {
      if (attributeName !== null) adopt(target as Element);
      for (const node of addedNodes) {
        if (!(node instanceof Element)) continue;
        adopt(node);
        node.querySelectorAll('*').forEach(adopt);
      }
    }
    noteChanges();
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  window.addEventListener('scroll', noteTexts, { capture: true, passive: true });
  window.addEventListener('resize', noteTexts);
  document.addEventListener('transitionend', noteTexts, true);
  document.addEventListener('animationend', noteTexts, true);
  document.addEventListener('input', noteTexts, true);
  document.addEventListener('DOMContentLoaded', () => {
    isParsed = true;
    noteChanges();
    for (const source of config.endScripts) {
      try {
        run(source);
      } catch (error) {
        reportError(error);
      }
    }
    if (here.hash) showFragment();
    const { refresh } = config;
    if (refresh) setTimeout(() => move(absolute(refresh.url), { replace: true }), refresh.seconds * 1000);
  });
  window.addEventListener('load', (event) => {
    if (event.target !== document) return;
    isWindowLoaded = true;
    if (here.hash) showFragment();
    reportLoaded();
  });

  // MARK: Picture

  const pictures = new Map<string, string>();
  const asData = async (address: string): Promise<string> => {
    const known = pictures.get(address);
    if (known) return known;
    const blob = await (await nativeFetch(address)).blob();
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    pictures.set(address, data);
    return data;
  };
  const still = (source: HTMLImageElement | HTMLVideoElement, width: number, height: number): string => {
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [Math.max(1, width), Math.max(1, height)];
    canvas.getContext('2d')!.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL();
  };
  /**
   * The page as an SVG image, because nothing outside a frame may read its pixels. The host paints it.
   * It holds a copy of the document as it stands, with every picture written into it.
   */
  const PLACING = [
    'align-self', 'background', 'border', 'border-radius', 'box-shadow', 'display', 'flex', 'float', 'grid-area', 'inset', 'justify-self', 'margin',
    'object-fit', 'opacity', 'order', 'padding', 'position', 'transform', 'vertical-align', 'z-index',
  ];
  /** The pixels of an element, or a clear one when they hold a picture of a site that lets no page read it. */
  const readable = (source: Element, read: () => string): string => {
    try {
      return read();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error;
      console.warn(`[OpenPeach] a capture leaves a ${source.localName} blank: it shows a picture of a site that lets no page read it`);
      return 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
    }
  };
  const picture = async (): Promise<FramePicture> => {
    const { innerWidth: width, innerHeight: height } = window;
    const root = document.documentElement;
    // Made in a document of their own, where custom elements are only markup.
    const inert = document.implementation.createHTMLDocument('');
    const pairs: [Element, HTMLElement][] = [];
    /** Copies the tree as it is drawn: what a shadow tree shows takes the place of what is in its host. */
    const copyOf = (source: Element, isInShadow: boolean): HTMLElement => {
      const target = inert.importNode(source, false) as HTMLElement;
      const shadow = shadowOf(source);
      if (isInShadow || shadow) {
        // The rules of a shadow tree reach nothing outside it.
        const style = getComputedStyle(source);
        for (const name of style) target.style.setProperty(name, style.getPropertyValue(name));
      }
      pairs.push([source, target]);
      const slotted = source instanceof HTMLSlotElement ? source.assignedNodes({ flatten: true }) : [];
      for (const node of slotted.length > 0 ? slotted : (shadow ?? source).childNodes) {
        if (node instanceof Element) target.append(copyOf(node, Boolean(shadow) || isInShadow));
        else if (node instanceof Text) target.append(inert.importNode(node));
      }
      return target;
    };
    const copy = copyOf(root, false);
    const animated = new Set(document.getAnimations().map(({ effect }) => (effect as KeyframeEffect | null)?.target));
    const replaceBy = async (target: HTMLElement, source: Element, address: string) => {
      const image = document.createElement('img');
      const style = getComputedStyle(source);
      nativeSetAttribute.call(image, 'src', address);
      nativeSetAttribute.call(image, 'style', target.getAttribute('style') ?? '');
      image.className = target.className;
      image.id = target.id;
      // Rules that name the element's type do not reach its image.
      for (const name of PLACING) image.style.setProperty(name, style.getPropertyValue(name));
      const { offsetWidth, offsetHeight } = source as HTMLElement;
      Object.assign(image.style, { width: `${offsetWidth}px`, height: `${offsetHeight}px`, boxSizing: 'border-box' });
      target.replaceWith(image);
    };
    await Promise.all(
      pairs.map(async ([source, target]) => {
        if (animated.has(source)) {
          const { opacity, transform } = getComputedStyle(source);
          Object.assign(target.style, { opacity, transform });
        }
        if (source instanceof HTMLCanvasElement) await replaceBy(target, source, readable(source, () => source.toDataURL()));
        else if (source instanceof HTMLVideoElement && source.readyState > 1) {
          await replaceBy(target, source, readable(source, () => still(source, source.videoWidth, source.videoHeight)));
        } else if (source instanceof HTMLOptionElement) target.toggleAttribute('selected', source.selected);
        else if (source instanceof HTMLIFrameElement) {
          const key = [...frames].find(([, frame]) => frame === source)?.[0];
          const inside = key && (await ask<string | null>((id) => ({ op: 'childPicture', id, key })));
          if (inside) await replaceBy(target, source, inside);
        } else if (source instanceof HTMLImageElement && source.currentSrc && !source.currentSrc.startsWith('data:')) {
          target.removeAttribute('srcset');
          const data = source.currentSrc.startsWith('blob:') ? await asData(source.currentSrc) : await asData(source.currentSrc).catch(() => '');
          nativeSetAttribute.call(target, 'src', data);
        } else if (source instanceof HTMLInputElement) {
          nativeSetAttribute.call(target, 'value', source.value);
          target.toggleAttribute('checked', source.checked);
        } else if (source.matches(':any-link')) {
          // An image has no links, so `:link` and what the browser gives links are lost in it.
          const { color, textDecoration } = getComputedStyle(source);
          Object.assign(target.style, { color, textDecoration });
        } else if (source instanceof HTMLTextAreaElement) target.textContent = source.value;
        if (source !== root && (source.scrollTop !== 0 || source.scrollLeft !== 0)) {
          for (const child of target.children) {
            (child as HTMLElement).style.translate = `${-source.scrollLeft}px ${-source.scrollTop}px`;
          }
        }
      })
    );
    copy.querySelectorAll('script, link, meta, base, noscript, style').forEach((element) => element.remove());
    let css = '';
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
      try {
        css += [...sheet.cssRules].map((rule) => rule.cssText).join('\n');
      } catch {
        console.warn(`[OpenPeach] a capture leaves out the styles of ${sheet.href ?? 'a sheet'}, which the page may not read`);
      }
    }
    for (const [address] of css.matchAll(/blob:[^"')\s]+/g)) css = css.replaceAll(address, await asData(address));
    // An image follows the computer's appearance, a page the app's.
    css = answered(css, scheme ?? nativeScheme());
    // The root of an image is its `<svg>`, so `:root` would miss the page's own; strings stay as they are.
    nativeSetAttribute.call(copy, 'data-openpeach-root', '');
    css = css.replace(/"(?:[^"\\]|\\.)*"|:root(?![-\w])/g, (found) => (found === ':root' ? '[data-openpeach-root]' : found));
    const style = document.createElement('style');
    style.textContent = `${css}\n*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}`;
    copy.querySelector('head')?.append(style);
    const [page, body] = [getComputedStyle(root), document.body && getComputedStyle(document.body)];
    const isBare = page.backgroundColor === 'rgba(0, 0, 0, 0)' && page.backgroundImage === 'none';
    // The background of the body covers the whole canvas when the root has none (CSS Backgrounds 3, section 2.11.2).
    if (isBare && body) copy.style.background = body.background;
    // What the page got of `light dark`, which may stand in a `<meta>`: its own colour of text says.
    const probe = root.appendChild(document.createElement('span'));
    probe.style.cssText = 'display:none;color:CanvasText';
    copy.style.colorScheme = `only ${getComputedStyle(probe).color === 'rgb(0, 0, 0)' ? 'light' : 'dark'}`;
    probe.remove();
    // In an image the root is a box like any other, which the margin of its first child would move.
    if (page.display === 'block') copy.style.display = 'flow-root';
    Object.assign(copy.style, { position: 'relative', left: `${-scrollX}px`, top: `${-scrollY}px`, width: `${root.clientWidth}px`, minHeight: `${Math.max(root.scrollHeight, height)}px` });
    const markup = new XMLSerializer().serializeToString(copy);
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" style="font-size:${page.fontSize}">` +
      `<foreignObject width="100%" height="100%">${markup}</foreignObject></svg>`;
    return { svg, width, height };
  };

  // MARK: Hearing the host and the frames inside

  const evaluate = async ({ call, source, names, values }: Extract<HostMessage, { op: 'evaluate' }>) => {
    let outcome: { value?: unknown; error?: string };
    try {
      const result = names
        ? await (run(`(async function(${names.join(',')}){${source}\n})`) as (...values: unknown[]) => Promise<unknown>)(...(values ?? []))
        : run(source);
      outcome = { value: plain(result) };
    } catch (error) {
      outcome = { error: String(error) };
    }
    if (call !== 0) tell({ op: 'evaluated', call, ...outcome });
  };
  const hear = (data: HostMessage) => {
    switch (data.op) {
      case 'handlers':
        return setHandlers(data.handlers);
      case 'evaluate':
        return void evaluate(data);
      case 'length':
        return void ({ length: historyLength, index: historyIndex } = data);
      case 'scheme':
        scheme = data.scheme;
        applyScheme();
        return askedQueries.forEach((check) => check());
      case 'fragment':
        return moveToFragment(new URL(data.url));
      case 'pop': {
        const old = here;
        here = new URL(data.url);
        state = data.state;
        window.dispatchEvent(new PopStateEvent('popstate', { state }));
        if (old.hash !== here.hash) {
          window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL: old.href, newURL: here.href }));
          showFragment();
        }
        return;
      }
      case 'response':
        return transfers.get(data.id)?.response(data);
      case 'data':
        return transfers.get(data.id)?.data(data.bytes);
      case 'end':
        return transfers.get(data.id)?.end(data.error);
      case 'reply':
        replies.get(data.id)?.(data.value);
        replies.delete(data.id);
        return;
      case 'child': {
        const frame = frames.get(data.key);
        if (frame) showFrame(frame, data.made);
        return;
      }
      case 'childTexts':
        childTexts.set(data.key, data.texts);
        return noteTexts();
      case 'childTouch': {
        const frame = frames.get(data.key);
        if (!frame) return;
        const box = frame.getBoundingClientRect();
        const { phase, pointer, type } = data;
        return tell({ op: 'touch', phase, pointer, type, x: data.x + box.x + frame.clientLeft, y: data.y + box.y + frame.clientTop });
      }
      case 'picture':
        return void picture().then(
          (made) => tell({ op: 'picture', id: data.id, picture: made }),
          (error: unknown) => tell({ op: 'picture', id: data.id, error: String(error) })
        );
    }
  };
  const [sourceOf, dataOf] = [native(MessageEvent.prototype, 'source'), native(MessageEvent.prototype, 'data')];
  // Added before any listener of the page, which therefore never sees what the host says.
  window.addEventListener(
    'message',
    (event) => {
      if (sourceOf(event) !== host) return;
      event.stopImmediatePropagation();
      hear(dataOf(event) as HostMessage);
    },
    true
  );
  // MARK: iOS WKWebView Floating Edit Menu (Cut / Copy / Paste / Select All)
  (() => {
    let pasteboard = '';
    let menu: HTMLDivElement | null = null;
    const isEditable = (el: Element | null): el is HTMLInputElement | HTMLTextAreaElement | HTMLElement => {
      if (!el) return false;
      const tag = el.tagName?.toUpperCase();
      if (tag === 'TEXTAREA') return !(el as HTMLTextAreaElement).readOnly && !(el as HTMLTextAreaElement).disabled;
      if (tag === 'INPUT') {
        const inp = el as HTMLInputElement;
        return /^(?:text|search|url|tel|email|password|number)$/i.test(inp.type || 'text') && !inp.readOnly && !inp.disabled;
      }
      return (el as HTMLElement).isContentEditable === true;
    };
    const hideMenu = () => { if (menu) menu.style.display = 'none'; };
    const getSelText = (el: Element | null): string => {
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
        const f = el as HTMLInputElement | HTMLTextAreaElement;
        const s = f.selectionStart ?? 0;
        const e = f.selectionEnd ?? s;
        return e > s ? f.value.slice(s, e) : '';
      }
      return window.getSelection?.()?.toString() ?? '';
    };
    const runAction = async (kind: 'cut' | 'copy' | 'paste' | 'selectAll') => {
      const active = document.activeElement;
      const isField = Boolean(active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA'));
      if (kind === 'copy' || kind === 'cut') {
        const txt = getSelText(active);
        if (!txt) return;
        pasteboard = txt;
        try { await navigator.clipboard?.writeText?.(txt); } catch { try { document.execCommand('copy'); } catch {} }
        if (kind === 'cut' && isEditable(active)) {
          if (isField) {
            const f = active as HTMLInputElement | HTMLTextAreaElement;
            const s = f.selectionStart ?? 0;
            const e = f.selectionEnd ?? s;
            f.value = f.value.slice(0, s) + f.value.slice(e);
            f.setSelectionRange?.(s, s);
            f.dispatchEvent(new Event('input', { bubbles: true }));
          } else {
            const sel = window.getSelection?.();
            if (sel && sel.rangeCount > 0) sel.getRangeAt(0).deleteContents();
          }
        }
        hideMenu();
      } else if (kind === 'paste' && isEditable(active)) {
        let txt = pasteboard;
        try { const c = await navigator.clipboard?.readText?.(); if (c) txt = c; } catch {}
        if (!txt) return;
        if (isField) {
          const f = active as HTMLInputElement | HTMLTextAreaElement;
          const s = f.selectionStart ?? f.value.length;
          const e = f.selectionEnd ?? s;
          f.value = f.value.slice(0, s) + txt + f.value.slice(e);
          f.setSelectionRange?.(s + txt.length, s + txt.length);
          f.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
          const sel = window.getSelection?.();
          if (sel && sel.rangeCount > 0) {
            const r = sel.getRangeAt(0);
            r.deleteContents();
            const n = document.createTextNode(txt);
            r.insertNode(n);
            r.setStartAfter(n);
            r.collapse(true);
          }
        }
        hideMenu();
      } else if (kind === 'selectAll') {
        if (isField) {
          const f = active as HTMLInputElement | HTMLTextAreaElement;
          f.setSelectionRange?.(0, f.value.length);
        } else if (document.body) {
          const r = document.createRange();
          r.selectNodeContents(isEditable(active) ? active : document.body);
          const sel = window.getSelection?.();
          sel?.removeAllRanges();
          sel?.addRange(r);
        }
      }
    };
    const showMenu = (x: number, y: number) => {
      const active = document.activeElement;
      const txt = getSelText(active);
      const editable = isEditable(active);
      const actions: Array<['cut' | 'copy' | 'paste' | 'selectAll', string]> = [];
      if (txt && editable) actions.push(['cut', 'Cut']);
      if (txt) actions.push(['copy', 'Copy']);
      if (editable) actions.push(['paste', 'Paste']);
      actions.push(['selectAll', 'Select All']);
      if (!txt && !editable) { hideMenu(); return; }
      if (!menu && document.body) {
        menu = document.createElement('div');
        menu.setAttribute('data-openpeach-edit-menu', 'true');
        menu.setAttribute('role', 'menu');
        menu.style.cssText = 'position:fixed;z-index:2147483647;display:none;align-items:center;gap:1px;padding:2px;border-radius:10px;background:rgba(28,28,30,0.94);box-shadow:0 8px 24px rgba(0,0,0,0.28);font:500 13px -apple-system,sans-serif;user-select:none';
        document.body.appendChild(menu);
      }
      if (!menu) return;
      menu.textContent = '';
      for (const [id, label] of actions) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.style.cssText = 'border:none;background:transparent;color:#fff;padding:6px 10px;cursor:pointer;font:inherit';
        b.addEventListener('mousedown', (ev) => ev.preventDefault());
        b.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); void runAction(id); });
        menu.appendChild(b);
      }
      menu.style.left = `${Math.max(8, Math.round(x - 70))}px`;
      menu.style.top = `${Math.max(8, Math.round(y - 42))}px`;
      menu.style.display = 'inline-flex';
    };
    document.addEventListener('selectionchange', () => {
      const sel = window.getSelection?.();
      const txt = getSelText(document.activeElement);
      if (!txt) { hideMenu(); return; }
      const rect = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).getBoundingClientRect() : document.activeElement?.getBoundingClientRect();
      if (rect) showMenu(rect.x + rect.width / 2, rect.y);
    });
    document.addEventListener('contextmenu', (ev) => {
      if (getSelText(document.activeElement) || isEditable(document.activeElement)) {
        ev.preventDefault();
        showMenu(ev.clientX, ev.clientY);
      }
    });
    document.addEventListener('pointerdown', (ev) => {
      if (menu && menu.style.display !== 'none' && !menu.contains(ev.target as Node)) hideMenu();
    }, true);
  })();

  document.currentScript?.remove();
}
