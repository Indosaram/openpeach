/**
 * The host's side of an app's web views. The protocol is documented in
 * swift/OpenPeachSDK/Sources/WebKit/WebViewHost.swift; web-view-agent.ts is the part inside a page.
 */

import type { AccessibilityNode, LayoutNode } from '../../core/src/scene.ts';
import { base64ToBytes, bytesToBase64 } from './base64.ts';
import { isOwnServer, isThisComputer } from './web-view-address.ts';
import type { ColorScheme, FrameDocument, FrameMessage, FramePicture, FrameRequest, FrameText, HostMessage } from './web-view-agent.ts';
import { readFrameMessage } from './web-view-message.ts';
import { PageMaker, type LoadedResource } from './web-view-page.ts';
import { guardPolicy, policySandbox } from './web-view-policy.ts';
import { ContentRules } from './web-view-rules.ts';
import { rewriteScript } from './web-view-script.ts';
import { paintPicture, type PageFrame, type WebViewPlace, type WebViewStage } from './web-view-stage.ts';
import { STORAGE_LIMIT_BYTES, WebViewStorage, type StorageArea } from './web-view-storage.ts';

/** NSURLError.h. */
const URL_ERROR = {
  cancelled: -999, cannotFindHost: -1003, cannotConnectToHost: -1004, cannotLoadFromNetwork: -2000, needsSecureConnection: -1022, unsupportedURL: -1002,
} as const;
const URL_ERROR_DOMAIN = 'NSURLErrorDomain';
/** WebKitErrorFrameLoadInterruptedByPolicyChange of WebKitErrors.h. */
const INTERRUPTED_BY_POLICY = { domain: 'WebKitErrorDomain', code: 102 } as const;
/** What WebKit reports as soon as a load starts (ProgressTracker.cpp, initialProgressValue). */
const INITIAL_PROGRESS = 0.1;
/** How long a page may take to describe itself for a capture; the page that asks for one gives up after 2.5 s. */
const PICTURE_TIMEOUT_MS = 1500;
const NAVIGATION = { link: 0, form: 1, backForward: 2, reload: 3, other: -1 } as const;
const SHOWABLE = /^(?:text\/|image\/|application\/(?:json|javascript|xhtml\+xml|xml))/;
const MARKUP = /^(?:text\/html|application\/xhtml\+xml)/;

type AppEvent = { view: number; event: string } & Record<string, unknown>;

interface Settings {
  scripts: { source: string; atEnd: boolean; mainOnly: boolean }[];
  handlers: string[];
  schemes: string[];
  rules: string[];
  userAgent?: string;
  persistent: boolean;
  proxied: boolean;
}

/** What the app tells the host: `op` and its values, for the web view `view`. */
export type AppMessage = { view: number } & (
  | ({ op: 'create' | 'configure' } & Settings)
  | ({ op: 'place' } & WebViewPlace)
  | { op: 'load'; navigation: number; url: string; method: string; headers: Record<string, string>; body?: string }
  | { op: 'html'; navigation: number; html: string; url: string }
  | { op: 'data'; navigation: number; data: string; mime: string; url: string }
  | { op: 'reload' | 'back' | 'forward'; navigation: number }
  | { op: 'stop' | 'destroy' }
  | { op: 'evaluate'; call: number; source: string; arguments?: Record<string, unknown> }
  | { op: 'schemeResponse'; task: number; status: number; mime: string; headers: Record<string, string> }
  | { op: 'schemeData'; task: number; data: string }
  | { op: 'schemeEnd'; task: number; error?: string; domain?: string; code?: number }
  | { op: 'answer'; request: number; value: unknown }
);

/** The web view exports of an app, as its runtime hands them on. */
export interface WebViewAppHandle {
  pollWebViews(): string | null;
  deliverWebViews(events: string): void;
}

export function isWebViewApp(handle: object): handle is WebViewAppHandle {
  return 'pollWebViews' in handle && 'deliverWebViews' in handle;
}

export interface WebViewApp {
  /** The app's next batch of messages, as JSON. */
  poll(): string | null;
  deliver(events: string): void;
  /** Runs the app's next turn. */
  wake(): void;
}

interface Answer {
  url: string;
  status: number;
  mime: string;
  headers: Record<string, string>;
  bytes: Uint8Array<ArrayBuffer>;
}

interface Entry {
  request: FrameRequest;
  /** A page the app handed over itself. */
  given?: Answer;
  state: unknown;
  /** Entries of one document share it, so moving between them loads nothing. */
  document: symbol;
}

interface Step {
  entry: Entry;
  navigation: number;
  type: number;
  /** Where the entry goes in the history. */
  to: 'push' | 'replace' | number;
  source?: Session;
}

interface Task {
  response(status: number, mime: string, headers: Record<string, string>): void;
  data(bytes: Uint8Array<ArrayBuffer>): void;
  end(error?: LoadError): void;
}

interface Session {
  key: string;
  parent: Session | null;
  url: string;
  isSandboxed: boolean;
  /** For a main page: the frame around the one it is in. */
  frame: HTMLIFrameElement | null;
  /** Where the page is, once it runs; null for one the host cannot speak with. */
  window: Window | null;
  port: MessagePort | null;
  /** The pointers that are down in it. */
  pointers: Set<number>;
  /** Called once the page runs. */
  began: () => void;
  tasks: Map<number, number>;
}

class LoadError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly domain: string = URL_ERROR_DOMAIN
  ) {
    super(message);
  }
}

/** The origin of an address as pages see it, which `URL` gives for the web's own schemes only. */
const originOf = (address: string): string => {
  const { origin, protocol, host } = new URL(address);
  return origin === 'null' && host ? `${protocol}//${host}` : origin;
};
const withoutFragment = (address: string): string => address.split('#')[0]!;

const headerOf = (headers: Record<string, string>, name: string): string | undefined =>
  Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];

function decodeText({ bytes, mime }: Pick<Answer, 'bytes' | 'mime'>): string {
  const label = /charset=["']?([^"';\s]+)/i.exec(mime)?.[1] ?? 'utf-8';
  return new TextDecoder(label).decode(bytes);
}

const escapeText = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');

/** The page a browser makes around something that is no page. */
function documentOf(answer: Answer): string {
  if (MARKUP.test(answer.mime)) return decodeText(answer);
  if (answer.mime.startsWith('image/')) {
    const source = `data:${answer.mime};base64,${bytesToBase64(answer.bytes)}`;
    return `<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><img src="${source}">`;
  }
  return `<!doctype html><meta name="viewport" content="width=device-width"><pre style="white-space:pre-wrap">${escapeText(decodeText(answer))}</pre>`;
}

class WebView {
  private rules: ContentRules;
  private readonly entries: Entry[] = [];
  private index = -1;
  private main: Session | null = null;
  private pending: { step: Step; abort: AbortController } | null = null;
  private isFinished = true;
  private navigation = 0;
  private lastTask = 0;
  private lastRequest = 0;
  private readonly tasks = new Map<number, Task>();
  private readonly requests = new Map<number, (value: unknown) => void>();
  private readonly sessions = new Map<string, Session>();
  private readonly pictures = new Map<number, (picture: FramePicture | null) => void>();
  /** Origins the app itself loaded, plain ones and those on this computer included. */
  private readonly appOrigins = new Set<string>();
  /** Origins whose pages no other page may read. */
  private readonly closedOrigins = new Set<string>();
  /** Storage that ends with the web view. */
  private readonly passing = new WebViewStorage('');
  title = '';
  texts: FrameText[] = [];

  constructor(
    private readonly view: number,
    private settings: Settings,
    private readonly host: WebViewHost
  ) {
    this.rules = new ContentRules(settings.rules);
  }

  private tell(event: string, values: Record<string, unknown> = {}): void {
    this.host.tell({ view: this.view, event, ...values });
  }

  private ask(event: string, values: Record<string, unknown>): Promise<unknown> {
    const request = ++this.lastRequest;
    return new Promise((resolve) => {
      this.requests.set(request, resolve);
      this.tell(event, { request, ...values });
    });
  }

  receive(message: AppMessage): void {
    switch (message.op) {
      case 'create':
        return;
      case 'configure':
        this.settings = message;
        this.rules = new ContentRules(message.rules);
        for (const session of this.sessions.values()) this.send(session, { op: 'handlers', handlers: message.handlers });
        return;
      case 'place':
        return this.host.stage.place(this.view, message);
      case 'load': {
        const { url, method, headers, body } = message;
        const request = { url, method, headers, ...(body === undefined ? {} : { body: base64ToBytes(body).buffer }) };
        if (/^https?:/.test(url)) this.appOrigins.add(new URL(url).origin);
        return void this.go({ entry: this.entry(request), navigation: message.navigation, type: NAVIGATION.other, to: 'push' });
      }
      case 'html':
      case 'data': {
        const { url } = message;
        const isHtml = message.op === 'html';
        const bytes = isHtml ? new TextEncoder().encode(message.html) : base64ToBytes(message.data);
        const given = { url, status: 200, mime: isHtml ? 'text/html; charset=utf-8' : message.mime, headers: {}, bytes };
        const entry = { ...this.entry({ url, method: 'GET', headers: {} }), given };
        return void this.go({ entry, navigation: message.navigation, type: NAVIGATION.other, to: 'push' });
      }
      case 'reload':
        return this.traverse(0, message.navigation);
      case 'back':
        return this.traverse(-1, message.navigation);
      case 'forward':
        return this.traverse(1, message.navigation);
      case 'stop':
        return this.stop();
      case 'evaluate': {
        const { call, source } = message;
        const values = message.arguments;
        if (!this.main?.port) {
          const error = this.main
            ? `OpenPeach cannot run scripts in ${this.main.url}: the site lets no other page read it (it sends no CORS headers)`
            : 'The web view has no page';
          if (call !== 0) this.tell('evaluated', { call, error });
          return;
        }
        const rewritten = rewriteScript(source);
        return this.send(this.main, {
          op: 'evaluate', call, source: rewritten, ...(values ? { names: Object.keys(values), values: Object.values(values) } : {}),
        });
      }
      case 'schemeResponse':
        return this.tasks.get(message.task)?.response(message.status, message.mime, message.headers);
      case 'schemeData':
        return this.tasks.get(message.task)?.data(base64ToBytes(message.data));
      case 'schemeEnd': {
        const task = this.tasks.get(message.task);
        this.tasks.delete(message.task);
        const { error, code = URL_ERROR.cannotFindHost, domain } = message;
        return task?.end(error === undefined ? undefined : new LoadError(code, error, domain));
      }
      case 'answer':
        this.requests.get(message.request)?.(message.value);
        this.requests.delete(message.request);
        return;
      case 'destroy':
        this.pending?.abort.abort();
        this.closeSession(this.main);
        return this.host.stage.remove(this.view);
    }
  }

  // MARK: Loading

  private entry(request: FrameRequest): Entry {
    return { request, state: null, document: Symbol(request.url) };
  }

  /** Starts a scheme task of the app; returns how to stop it. */
  private startTask(request: FrameRequest, task: Task): () => void {
    const number = ++this.lastTask;
    this.tasks.set(number, task);
    const { url, method, headers, body } = request;
    this.tell('schemeStart', { task: number, url, method, headers, ...(body ? { body: bytesToBase64(new Uint8Array(body)) } : {}) });
    return () => {
      if (this.tasks.delete(number)) this.tell('schemeStop', { task: number });
    };
  }

  private isOfApp(url: string): boolean {
    return this.settings.schemes.includes(new URL(url).protocol.slice(0, -1));
  }

  private get pageUrl(): string {
    return this.pending?.step.entry.request.url ?? this.main?.url ?? 'about:blank';
  }

  private async read(request: FrameRequest, type: string, signal?: AbortSignal): Promise<Answer> {
    const { url, method, headers, body } = request;
    if (this.rules.blocks({ url, page: this.pageUrl, type })) throw new LoadError(URL_ERROR.cannotLoadFromNetwork, 'A content rule list blocks the address');
    if (url.startsWith('about:')) return { url, status: 200, mime: 'text/html', headers: {}, bytes: new Uint8Array() };
    if (this.isOfApp(url)) {
      return new Promise((resolve, reject) => {
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        let answer: Omit<Answer, 'bytes'> = { url, status: 200, mime: '', headers: {} };
        const stop = this.startTask(request, {
          response: (status, mime, all) => (answer = { url, status, mime: headerOf(all, 'content-type') ?? mime, headers: all }),
          data: (bytes) => chunks.push(bytes),
          end: (error) => {
            if (error) return reject(error);
            void new Blob(chunks).arrayBuffer().then((bytes) => resolve({ ...answer, bytes: new Uint8Array(bytes) }));
          },
        });
        signal?.addEventListener('abort', () => {
          stop();
          reject(new LoadError(URL_ERROR.cancelled, 'cancelled'));
        });
      });
    }
    const isData = url.startsWith('data:');
    if (!isData && !/^https?:/.test(url)) throw new LoadError(URL_ERROR.unsupportedURL, 'unsupported URL');
    if (this.settings.proxied && !isData) throw new LoadError(URL_ERROR.cannotLoadFromNetwork, "A browser cannot use the web view's proxy");
    if (!isData) this.checkServer(url);
    const response = await fetch(url, { method, headers, credentials: 'omit', referrerPolicy: 'no-referrer', ...(body ? { body } : {}), ...(signal ? { signal } : {}) });
    if (!isData) this.checkServer(response.url);
    return {
      url: isData ? url : response.url,
      status: response.status,
      mime: response.headers.get('content-type') ?? 'application/octet-stream',
      headers: Object.fromEntries(response.headers),
      bytes: new Uint8Array(await response.arrayBuffer()),
    };
  }

  /**
   * Throws for a server a page may not have: OpenPeach's own, one on this computer that only the app may
   * name, and one App Transport Security refuses (`NSAllowsArbitraryLoads` defaults to NO).
   */
  private checkServer(address: string): void {
    const url = new URL(address);
    if (isOwnServer(url, location)) throw new LoadError(URL_ERROR.cannotConnectToHost, "The address is OpenPeach's own server");
    if (this.appOrigins.has(url.origin)) return;
    if (isThisComputer(url.hostname)) {
      throw new LoadError(URL_ERROR.cannotConnectToHost, 'A page may not open a server on this computer that the app did not load');
    }
    if (url.protocol === 'http:') {
      throw new LoadError(
        URL_ERROR.needsSecureConnection,
        'The resource could not be loaded because the App Transport Security policy requires the use of a secure connection.'
      );
    }
  }

  private async load(url: string, type: string): Promise<LoadedResource | null> {
    try {
      const answer = await this.read({ url, method: 'GET', headers: {} }, type);
      return answer.status < 400 ? answer : null;
    } catch (error) {
      if (!(error instanceof LoadError)) throw error;
      console.warn(`[OpenPeach] a web view could not load ${url}: ${error.message}`);
      return null;
    }
  }

  private async make(answer: Answer, session: Session, state: unknown): Promise<string> {
    const { settings } = this;
    const isMain = session.parent === null;
    const scripts = settings.scripts.filter(({ mainOnly }) => isMain || !mainOnly);
    let depth = 0;
    for (let { parent } = session; parent; { parent } = parent) depth += 1;
    const { userAgent } = settings;
    const own = isMain ? await this.stored(answer.url) : { local: {}, session: {}, cookie: '' };
    const maker = new PageMaker({
      agent: {
        key: session.key,
        main: isMain,
        depth,
        url: answer.url,
        referrer: session.parent?.url ?? '',
        schemes: settings.schemes,
        handlers: settings.handlers,
        endScripts: scripts.filter(({ atEnd }) => atEnd).map(({ source }) => rewriteScript(source)),
        ...(userAgent === undefined ? {} : { userAgent: userAgent.startsWith('Mozilla/') ? userAgent : `${navigator.userAgent} ${userAgent}` }),
        ...own,
        state,
        historyLength: Math.max(1, this.entries.length),
        historyIndex: Math.max(0, this.index),
        storageLimit: STORAGE_LIMIT_BYTES,
        scheme: this.host.sentScheme,
      },
      startScripts: scripts.filter(({ atEnd }) => !atEnd).map(({ source }) => source),
      hidden: this.rules.hidden(this.pageUrl),
      network: this.usesNetwork,
      load: (url, type) => this.load(url, type),
    });
    const policy = headerOf(answer.headers, 'content-security-policy');
    let around = session;
    while (around.url.startsWith('about:') && around.parent) around = around.parent;
    return maker.page({ html: documentOf(answer), url: answer.url, base: around.url, ...(policy === undefined ? {} : { policy }) });
  }

  private fail(step: Step, error: unknown, provisional = true): void {
    const { code, domain } = error instanceof LoadError ? error : { code: URL_ERROR.cannotFindHost, domain: URL_ERROR_DOMAIN };
    this.tell('state', { loading: false });
    this.tell('fail', { navigation: step.navigation, provisional, code, domain, message: error instanceof Error ? error.message : String(error) });
  }

  private async go(step: Step): Promise<void> {
    const { entry, navigation, type } = step;
    const { url, method, headers, body } = entry.request;
    this.cancelPending();
    const turn = { step, abort: new AbortController() };
    this.pending = turn;
    const isOver = () => this.pending !== turn;
    const target = this.frameInfo(this.main);
    const isAllowed = await this.ask('action', {
      url, method, headers, ...(body ? { body: bytesToBase64(new Uint8Array(body)) } : {}), type,
      frame: step.source ? this.frameInfo(step.source) : target, target, download: false,
    });
    if (isOver()) return;
    if (isAllowed !== true) {
      this.pending = null;
      this.tell('state', { url: this.main?.url ?? url, loading: false });
      return;
    }
    const current = this.entries[this.index];
    if (this.main?.port && current && step.to === 'push' && !entry.given && method === 'GET' && url.includes('#') && withoutFragment(url) === withoutFragment(this.main.url)) {
      this.pending = null;
      this.send(this.main, { op: 'fragment', url });
      return this.enter(this.main, url, null, false);
    }
    this.tell('state', { url, loading: true, progress: INITIAL_PROGRESS });
    this.tell('start', { navigation });
    const isWeb = /^https?:/.test(url);
    const { origin } = new URL(url);
    // Asked for once more, a page that cannot be read would only reach its server twice.
    const isClosed = isWeb && method === 'GET' && this.closedOrigins.has(origin);
    let answer: Answer | null = null;
    try {
      if (isClosed) this.checkServer(url);
      else {
        answer = entry.given ?? (await this.read(entry.request, 'document', turn.abort.signal));
        if (isOver()) return;
        const mime = answer.mime.split(';')[0]!;
        const response = { url: answer.url, status: answer.status, mime, headers: answer.headers, main: true, canShow: SHOWABLE.test(mime) };
  if (!entry.given && (await this.ask('response', response)) !== true) {
          throw new LoadError(INTERRUPTED_BY_POLICY.code, 'Frame load interrupted', INTERRUPTED_BY_POLICY.domain);
        }
      }
    } catch (error) {
      if (isOver()) return;
      const problem = error instanceof TypeError && isWeb ? await this.whyUnread(url, method) : error;
      if (isOver()) return;
      if (problem) {
        this.pending = null;
        return this.fail(step, problem);
      }
      this.closedOrigins.add(origin);
    }
    if (isOver()) return;
    if (answer) {
      const session = this.newSession(null, answer.url, false);
      let html: string;
      try {
        html = await this.make(answer, session, entry.state);
      } catch (error) {
        console.error('[OpenPeach] a page of a web view could not be made', error);
        if (isOver()) return;
        this.pending = null;
        return this.fail(step, error);
      }
      if (isOver()) return;
      const frame = this.host.stage.frame(this.view, { html }, guardPolicy(this.usesNetwork));
      session.frame = frame.element;
      session.began = () => {
        if (isOver()) return frame.element.remove();
        this.commit(step, frame, session);
      };
    } else {
      console.warn(`[OpenPeach] ${url} lets no other page read it (it sends no CORS headers). It shows, but the app cannot reach into it.`);
      const frame = this.host.stage.frame(this.view, { url }, guardPolicy(this.usesNetwork, url));
      const session = this.newSession(null, url, false);
      const came = await frame.shown;
      if (isOver() || !came) frame.element.remove();
      if (isOver()) return;
      if (!came) {
        this.pending = null;
        return this.fail(step, new LoadError(URL_ERROR.cannotConnectToHost, 'The site sent the page on to a server it may not open'));
      }
      this.commit(step, frame, session);
      this.finish();
    }
  }

  private get usesNetwork(): boolean {
    return !this.settings.proxied && this.rules.opensNetwork;
  }

  /** Null for a site that answers but lets no other page read it, which can still be shown. */
  private async whyUnread(url: string, method: string): Promise<LoadError | null> {
    if (method !== 'GET') {
      // Showing the answer in a frame would send the request a second time.
      return new LoadError(URL_ERROR.cannotLoadFromNetwork, `OpenPeach cannot show the answer to a ${method} request: the site lets no other page read it (it sends no CORS headers)`);
    }
    try {
      await fetch(url, { method: 'HEAD', mode: 'no-cors', credentials: 'omit', referrerPolicy: 'no-referrer' });
      return null;
    } catch {
      return new LoadError(URL_ERROR.cannotConnectToHost, 'Could not connect to the server.');
    }
  }

  private commit({ entry, navigation, to }: Step, frame: PageFrame, session: Session): void {
    this.closeSession(this.main);
    this.main = session;
    this.pending = null;
    this.isFinished = false;
    this.navigation = navigation;
    this.title = '';
    this.texts = [];
    if (to === 'push') {
      this.entries.splice(this.index + 1, Infinity, entry);
      this.index += 1;
    } else {
      if (to !== 'replace') this.index = to;
      this.index = Math.max(0, this.index);
      this.entries[this.index] = entry;
    }
    this.host.stage.show(this.view, frame.element);
    this.tellHistory({ url: session.url, title: '' });
    this.tell('commit', { navigation });
  }

  /** Takes the page's address for a new entry of the same document. */
  private enter(session: Session, url: string, state: unknown, replace: boolean): void {
    session.url = url;
    const current = this.entries[this.index]!;
    const next = { ...current, request: { ...current.request, url }, state };
    if (replace) this.entries[this.index] = next;
    else this.entries.splice(++this.index, Infinity, next);
    this.tellHistory({ url });
  }

  private finish(): void {
    if (this.isFinished) return;
    this.isFinished = true;
    this.tell('state', { loading: false, progress: 1 });
    this.tell('finish', { navigation: this.navigation });
  }

  private tellHistory(values: Record<string, unknown> = {}): void {
    this.tell('state', { ...values, canGoBack: this.index > 0, canGoForward: this.index < this.entries.length - 1 });
    if (this.main) this.send(this.main, { op: 'length', length: this.entries.length, index: this.index });
  }

  private cancelPending(): void {
    const { pending } = this;
    this.pending = null;
    if (!pending) return;
    pending.abort.abort();
    this.fail(pending.step, new LoadError(URL_ERROR.cancelled, 'cancelled'));
  }

  private stop(): void {
    this.cancelPending();
    if (this.isFinished) return;
    this.isFinished = true;
    this.fail({ navigation: this.navigation } as Step, new LoadError(URL_ERROR.cancelled, 'cancelled'), false);
  }

  private traverse(delta: number, navigation = 0, source?: Session): void {
    const index = this.index + delta;
    const entry = this.entries[index];
    if (!entry) return this.tell('state', { loading: false });
    if (delta !== 0 && entry.document === this.entries[this.index]!.document && this.main) {
      this.index = index;
      this.main.url = entry.request.url;
      this.send(this.main, { op: 'pop', url: entry.request.url, state: entry.state });
      return this.tellHistory({ url: entry.request.url, loading: false });
    }
    const type = delta === 0 ? NAVIGATION.reload : NAVIGATION.backForward;
    void this.go({ entry, navigation, type, to: index, ...(source ? { source } : {}) });
  }

  // MARK: Frames

  private newSession(parent: Session | null, url: string, isSandboxed: boolean): Session {
    const key = crypto.getRandomValues(new Uint32Array(4)).join('-');
    const session: Session = {
      key, parent, url, isSandboxed, frame: null, window: null, port: null, pointers: new Set(), began: () => {}, tasks: new Map(),
    };
    this.sessions.set(key, session);
    return session;
  }

  /** The port a page of this web view sent on starting; false when the page is none of its. */
  connect(key: string, port: MessagePort, from: Window): boolean {
    const session = this.sessions.get(key);
    const around = session?.parent ? session.parent.window : session?.frame?.contentWindow;
    if (!session || session.port || !around || from.parent !== around) return false;
    session.window = from;
    session.port = port;
    port.onmessage = ({ data }: MessageEvent<unknown>) => {
      const message = readFrameMessage(data);
      if (message) void this.hear(session, message);
      else console.warn(`[OpenPeach] dropped a message of ${session.url} that is none a page sends`);
    };
    session.began();
    return true;
  }

  private closeSession(session: Session | null): void {
    if (!session) return;
    for (const other of [...this.sessions.values()]) if (other.parent === session) this.closeSession(other);
    this.sessions.delete(session.key);
    session.port?.close();
    for (const pointer of session.pointers) this.host.stage.touch(this.view, 'cancel', pointer, 'touch', 0, 0);
    for (const number of session.tasks.values()) if (this.tasks.delete(number)) this.tell('schemeStop', { task: number });
  }

  private send(session: Session, message: HostMessage, moves: Transferable[] = []): void {
    session.window?.postMessage(message, '*', moves);
  }

  private frameInfo(session: Session | null): Record<string, unknown> {
    if (!session) return { main: true, url: 'about:blank', scheme: '', host: '', port: 0 };
    const { url, parent } = session;
    // An origin of its own has no parts.
    const from = session.isSandboxed ? null : new URL(url.startsWith('about:') && parent ? parent.url : url);
    return { main: parent === null, url, scheme: from?.protocol.slice(0, -1) ?? '', host: from?.hostname ?? '', port: Number(from?.port ?? 0) };
  }

  private async open(parent: Session, request: FrameRequest | { html: string }, sandbox: string | null, before: Session | null, type: number, source = parent): Promise<FrameDocument | null> {
    const isGiven = 'html' in request;
    const url = isGiven ? 'about:srcdoc' : request.url;
    const target = before ? this.frameInfo(before) : { ...this.frameInfo(parent), main: false, url: 'about:blank' };
    const { method = 'GET', headers = {} } = isGiven ? {} : request;
    if ((await this.ask('action', { url, method, headers, type, frame: this.frameInfo(source), target, download: false })) !== true) return null;
    let answer: Answer;
    try {
      answer = isGiven
        ? { url, status: 200, mime: 'text/html', headers: {}, bytes: new TextEncoder().encode(request.html) }
        : await this.read(request, 'document');
    } catch (error) {
      if (error instanceof TypeError && /^https?:/.test(url)) return { key: this.newSession(parent, url, sandbox !== null).key, url, sandbox };
      if (!(error instanceof LoadError)) throw error;
      console.warn(`[OpenPeach] a frame of a web view could not load ${url}: ${error.message}`);
      return null;
    }
    const mime = answer.mime.split(';')[0]!;
    const response = { url: answer.url, status: answer.status, mime, headers: answer.headers, main: false, canShow: SHOWABLE.test(mime) };
    if (!isGiven && (await this.ask('response', response)) !== true) return null;
    const own = policySandbox(headerOf(answer.headers, 'content-security-policy') ?? '');
    const asked = sandbox?.split(/\s+/);
    const both = own && asked ? asked.filter((token) => own.includes(token)) : (own ?? asked ?? null);
    const session = this.newSession(parent, answer.url, both !== null && !both.includes('allow-same-origin'));
    return { key: session.key, html: await this.make(answer, session, null), sandbox: both?.join(' ') ?? null };
  }

  private async hear(session: Session, message: FrameMessage): Promise<void> {
    if (!this.sessions.has(session.key)) return;
    const isMain = session === this.main;
    switch (message.op) {
      case 'message':
        if (!this.settings.handlers.includes(message.name)) return;
        return this.tell('message', { name: message.name, body: message.body, frame: this.frameInfo(session) });
      case 'title':
        if (!isMain) return;
        this.title = message.title;
        return this.tell('state', { title: message.title });
      case 'loaded':
        if (isMain) this.finish();
        return;
      case 'viewport':
        if (isMain) this.host.stage.setViewport(this.view, message);
        return;
      case 'closed':
        return this.tell('closed');
      case 'left':
        session.window = null;
        return;
      case 'address': {
        const { url } = message;
        // A page has no say in where it comes from.
        const isOwn = originOf(url) === originOf(session.url) && (originOf(url) !== 'null' || withoutFragment(url) === withoutFragment(session.url));
        if (!isOwn) return;
        if (isMain) return this.enter(session, url, message.state, message.replace);
        session.url = url;
        return;
      }
      case 'go':
        if (message.delta === 0 && !isMain) return this.replaceChild(session, { url: session.url, method: 'GET', headers: {} }, NAVIGATION.reload, session);
        return this.traverse(message.delta, 0, session);
      case 'navigate':
        return this.leave(session, message);
      case 'fetch':
        return this.relay(session, message);
      case 'abort': {
        const number = session.tasks.get(message.id);
        if (number !== undefined && this.tasks.delete(number)) this.tell('schemeStop', { task: number });
        return;
      }
      case 'resource': {
        const { id, url, kind } = message;
        // The page's own requests to the network are the browser's to judge, by the page's origin.
        if (!this.isOfApp(url)) return this.send(session, { op: 'reply', id, value: null });
        const type = kind === 'script' || kind === 'module' ? 'script' : kind === 'style' ? 'style-sheet' : kind;
        const loaded = await this.load(url, type);
        if (!loaded) return this.send(session, { op: 'reply', id, value: null });
        let { mime, bytes } = loaded;
        if (type === 'script' || type === 'style-sheet') {
          const text = decodeText(loaded);
          bytes = new TextEncoder().encode(type === 'script' ? rewriteScript(text) : await this.styleOf(session, text, url));
          mime = type === 'script' ? 'text/javascript' : 'text/css';
        }
        return this.send(session, { op: 'reply', id, value: { mime, bytes } }, [bytes.buffer]);
      }
      case 'open': {
        const request = message.url === undefined ? { html: message.html ?? '' } : { url: message.url, method: 'GET', headers: {} };
        const made = await this.open(session, request, message.sandbox, null, NAVIGATION.other);
        return this.send(session, { op: 'reply', id: message.id, value: made });
      }
      case 'ask': {
        const { id, event, values } = message;
        const value = await this.ask(event, { ...values, frame: this.frameInfo(session) });
        return this.send(session, { op: 'reply', id, value });
      }
      case 'evaluated': {
        const { call, value, error } = message;
        return this.tell('evaluated', error === undefined ? { call, value } : { call, error });
      }
      case 'touch': {
        const { phase, pointer, type, x, y } = message;
        const isKnown = session.pointers.has(pointer);
        if (isKnown === (phase === 'down')) return;
        if (phase === 'down') session.pointers.add(pointer);
        else if (phase !== 'move') session.pointers.delete(pointer);
        if (session.parent) return this.send(session.parent, { op: 'childTouch', key: session.key, phase, pointer, type, x, y });
        return this.host.stage.touch(this.view, phase, pointer, type, x, y);
      }
      case 'texts':
        if (session.parent) return this.send(session.parent, { op: 'childTexts', key: session.key, texts: message.texts });
        if (!isMain) return;
        this.texts = message.texts;
        return this.host.wake();
      case 'picture':
        if (message.error !== undefined) console.warn(`[OpenPeach] a web view's page could not be captured: ${message.error}`);
        this.pictures.get(message.id)?.(message.picture ?? null);
        this.pictures.delete(message.id);
        return;
      case 'childPicture': {
        const child = this.sessions.get(message.key);
        const picture = child?.parent === session ? await this.pictureOf(child) : null;
        const value = picture && (await paintPicture(picture, devicePixelRatio)).toDataURL();
        return this.send(session, { op: 'reply', id: message.id, value });
      }
      case 'store':
        return this.store(session, message.area, message.key, message.value);
    }
  }

  private async styleOf(session: Session, css: string, url: string): Promise<string> {
    const { schemes } = this.settings;
    const agent = {
      key: session.key, main: false, depth: 0, url, referrer: '', schemes, handlers: [], endScripts: [], local: {}, session: {}, cookie: '', state: null,
      historyLength: 1, historyIndex: 0, storageLimit: 0, scheme: null,
    };
    return new PageMaker({ agent, startScripts: [], hidden: [], network: false, load: (address, type) => this.load(address, type) }).style(css, url);
  }

  /** Streams an answer of the app to the page that fetched it. */
  private relay(session: Session, { id, url, method, headers, body }: Extract<FrameMessage, { op: 'fetch' }>): void {
    if (!this.isOfApp(url)) return this.send(session, { op: 'end', id, error: 'The app answers no such address' });
    if (this.rules.blocks({ url, page: this.pageUrl, type: 'fetch' })) {
      return this.send(session, { op: 'end', id, error: 'A content rule list blocks the address' });
    }
    this.startTask({ url, method, headers, ...(body ? { body } : {}) }, {
      response: (status, mime, all) => this.send(session, { op: 'response', id, status, mime, headers: all }),
      data: (bytes) => this.send(session, { op: 'data', id, bytes }, [bytes.buffer]),
      end: (error) => {
        session.tasks.delete(id);
        this.send(session, { op: 'end', id, ...(error ? { error: error.message } : {}) });
      },
    });
    session.tasks.set(id, this.lastTask);
  }

  private async leave(session: Session, message: Extract<FrameMessage, { op: 'navigate' }>): Promise<void> {
    const { url, method, headers, body, type, download, replace } = message;
    const request = { url, method, headers, ...(body ? { body } : {}) };
    const target = message.target === 'top' ? this.main : message.target === 'parent' ? (session.parent ?? session) : session;
    if (message.target === 'blank' || download || !target) {
      const values = { url, method, headers, type, frame: this.frameInfo(session), download };
      if (download) await this.ask('action', { ...values, target: this.frameInfo(session) });
      else if ((await this.ask('action', values)) === true) await this.ask('window', values);
      return;
    }
    if (target.parent) return this.replaceChild(target, request, type, session);
    return this.go({ entry: this.entry(request), navigation: 0, type, to: replace ? 'replace' : 'push', source: session });
  }

  private async replaceChild(session: Session, request: FrameRequest, type: number, source: Session): Promise<void> {
    const parent = session.parent!;
    const made = await this.open(parent, request, null, session, type, source);
    if (!made) return;
    this.closeSession(session);
    this.send(parent, { op: 'child', key: session.key, made });
  }

  // MARK: Storage

  /** Where storage of an area lies, and whether it outlasts the web view. */
  private storeOf(area: StorageArea): { store: WebViewStorage; lasts: boolean } {
    const lasts = area !== 'session' && this.settings.persistent;
    return { store: lasts ? this.host.storage : this.passing, lasts };
  }

  private async items(area: StorageArea, url: string): Promise<Record<string, string>> {
    const { store, lasts } = this.storeOf(area);
    return Object.fromEntries(await store.items(area, originOf(url), lasts));
  }

  private async stored(url: string): Promise<{ local: Record<string, string>; session: Record<string, string>; cookie: string }> {
    const [local, session, cookies] = await Promise.all([this.items('local', url), this.items('session', url), this.items('cookie', url)]);
    return { local, session, cookie: Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join('; ') };
  }

  private async store({ parent, url }: Session, area: StorageArea, key: string, value: string | null): Promise<void> {
    // A frame in the page keeps nothing.
    if (parent) return;
    const { store, lasts } = this.storeOf(area);
    if (!(await store.set(area, originOf(url), lasts, key, value))) console.warn(`[OpenPeach] ${originOf(url)} has no room left for ${key}`);
  }

  setColorScheme(scheme: ColorScheme): void {
    for (const session of this.sessions.values()) this.send(session, { op: 'scheme', scheme });
  }

  // MARK: Pictures

  picture(): Promise<FramePicture | null> {
    return this.main?.port ? this.pictureOf(this.main) : Promise.resolve(null);
  }

  private pictureOf(session: Session): Promise<FramePicture | null> {
    const id = ++this.lastRequest;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pictures.delete(id);
        console.warn(`[OpenPeach] a capture leaves out ${session.url}, which did not answer in ${PICTURE_TIMEOUT_MS} ms`);
        resolve(null);
      }, PICTURE_TIMEOUT_MS);
      this.pictures.set(id, (picture) => {
        clearTimeout(timer);
        resolve(picture);
      });
      this.send(session, { op: 'picture', id });
    });
  }
}

/** True where a frame takes the appearance of the element around it (CSS Color Adjust 1, section 2.4), as WebKit's do not. */
function framesFollowScheme(): boolean {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:absolute;width:0;height:0;border:0';
  document.body.append(frame);
  const query = frame.contentWindow!.matchMedia('(prefers-color-scheme: dark)');
  const [inDark, inLight] = ['dark', 'light'].map((scheme) => {
    frame.style.colorScheme = scheme;
    return query.matches;
  });
  frame.remove();
  return inDark === true && inLight === false;
}

export interface WebViewHostOptions {
  app: WebViewApp;
  colorScheme: ColorScheme;
  /** Makes the stage once the app has a web view. */
  makeStage(picture: (view: number) => Promise<FramePicture | null>): WebViewStage;
  /** Names the app, whose pages' storage is kept apart from other apps'. */
  preview: string;
}

export class WebViewHost {
  private readonly views = new Map<number, WebView>();
  private events: AppEvent[] = [];
  private isDue = false;
  private made: WebViewStage | null = null;
  private scheme: ColorScheme;
  private framesFollow: boolean | null = null;
  readonly storage: WebViewStorage;

  constructor(private readonly options: WebViewHostOptions) {
    this.scheme = options.colorScheme;
    this.storage = new WebViewStorage(options.preview);
  }

  get stage(): WebViewStage {
    if (!this.made) {
      this.made = this.options.makeStage((view) => this.views.get(view)?.picture() ?? Promise.resolve(null));
      this.made.setColorScheme(this.scheme);
    }
    return this.made;
  }

  /** What pages have to be told of the appearance, or null where the browser does. */
  get sentScheme(): ColorScheme | null {
    this.framesFollow ??= framesFollowScheme();
    return this.framesFollow ? null : this.scheme;
  }

  setColorScheme(scheme: ColorScheme): void {
    this.scheme = scheme;
    this.made?.setColorScheme(scheme);
    if (this.sentScheme) for (const view of this.views.values()) view.setColorScheme(scheme);
  }

  /** Hears a page that started, by way of the frame around it. */
  private readonly onMessage = ({ data, source, ports: [port] }: MessageEvent) => {
    const key = (data as { openPeachFrame?: unknown } | null)?.openPeachFrame;
    if (typeof key !== 'string' || !port || !source || !('parent' in source)) return;
    for (const view of this.views.values()) if (view.connect(key, port, source)) return;
  };

  /** Takes what the app has to say; call it after each of its turns. */
  pump(): void {
    const batch = this.options.app.poll();
    if (batch === null) return;
    for (const message of JSON.parse(batch) as AppMessage[]) {
      if (message.op === 'create') {
        if (this.views.size === 0) window.addEventListener('message', this.onMessage);
        this.views.set(message.view, new WebView(message.view, message, this));
      } else {
        this.views.get(message.view)?.receive(message);
        if (message.op === 'destroy') this.views.delete(message.view);
      }
    }
  }

  tell(event: AppEvent): void {
    this.events.push(event);
    if (this.isDue) return;
    this.isDue = true;
    queueMicrotask(() => {
      this.isDue = false;
      const events = this.events;
      this.events = [];
      this.options.app.deliver(JSON.stringify(events));
      this.pump();
      this.wake();
    });
  }

  wake(): void {
    this.options.app.wake();
  }

  /** Puts what lies above a page on a canvas above it; returns what is left for the app's own. */
  part(scene: LayoutNode): LayoutNode {
    return this.made?.part(scene) ?? scene;
  }

  /** The texts of the pages, one node per web view. */
  accessibility(): AccessibilityNode[] {
    const { made } = this;
    return made ? [...this.views].flatMap(([number, view]) => made.accessibility(number, view.title, view.texts) ?? []) : [];
  }

  forStage(change: (stage: WebViewStage) => void): void {
    if (this.made) change(this.made);
  }

  close(): void {
    window.removeEventListener('message', this.onMessage);
    this.views.clear();
    this.made?.close();
    this.made = null;
  }
}
