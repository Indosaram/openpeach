/** Makes the document a web view's frame shows out of what the app or the network answered. */

import { bytesToBase64, bytesToDataUrl } from './base64.ts';
import { webViewAgent, type AgentConfig } from './web-view-agent.ts';
import { framePolicy, pagePolicy } from './web-view-policy.ts';
import { rewriteScript } from './web-view-script.ts';

export interface LoadedResource {
  mime: string;
  headers: Record<string, string>;
  bytes: Uint8Array<ArrayBuffer>;
}

export interface PageSource {
  html: string;
  url: string;
  /** What its addresses start from, when it has none itself. */
  base?: string;
  /** The `Content-Security-Policy` header it came with. */
  policy?: string;
}

export interface PageOptions {
  /** Everything of the agent's configuration but what the document itself says. */
  agent: Omit<AgentConfig, 'refresh'>;
  startScripts: readonly string[];
  /** Selectors of what a content rule list hides. */
  hidden: readonly string[];
  /** Whether the page may load from the network. */
  network: boolean;
  /** Loads an address of the app; null when that fails. */
  load(url: string, type: 'script' | 'style-sheet' | 'image' | 'font' | 'media'): Promise<LoadedResource | null>;
}

const JAVASCRIPT = /^(?:|(?:text|application)\/(?:x-)?(?:java|ecma)script)$/i;
/** Attributes whose address the agent loads once the page runs, by element. */
const LATE = 'img[src],input[src],audio[src],video[src],video[poster],source[src],track[src],embed[src],object[data],iframe[src],iframe[srcdoc]';
const CSS_ADDRESS = /(@import\s+)?(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]+))\s*\)|(?<=@import\s+)(?:"([^"]*)"|'([^']*)'))/gi;

/** WebKit's `-apple-system` system UI font stack for cross-platform Chrome parity with iOS WKWebView. */
const APPLE_SYSTEM_FONT = /(?<![\w-])-apple-system(?![\w-])/g;
const APPLE_SYSTEM_FONT_STACK = '"SF Pro Text", "SF Pro Display", system-ui';
const MOBILE_TYPOGRAPHY_BASE_CSS =
  ':where(:root){-webkit-text-size-adjust:100%;-webkit-font-smoothing:antialiased;font-kerning:normal}';
const NAMES_SCHEME = /(?<!prefers-)color-scheme/;
/** Mobile iOS WKWebView pointer/hover media feature queries (`pointer: coarse`, `hover: none`). */
const TOUCH_MEDIA_TRUE = /\(\s*(?:(?:any-)?pointer\s*:\s*coarse|(?:any-)?hover\s*:\s*none)\s*\)/gi;
const TOUCH_MEDIA_FALSE = /\(\s*(?:(?:any-)?pointer\s*:\s*fine|(?:any-)?hover\s*:\s*hover)\s*\)/gi;

/** Rewrites pointer/hover feature checks inside `@media` preludes to match mobile touch devices. */
function rewriteTouchMediaQueries(css: string): string {
  return css.replace(/@media\b([^{;]+)/gi, (full, prelude: string) => {
    const rewritten = prelude
      .replace(TOUCH_MEDIA_TRUE, '(min-width: 0px)')
      .replace(TOUCH_MEDIA_FALSE, '(max-width: -1px)');
    return rewritten === prelude ? full : `@media${rewritten}`;
  });
}

/** Script or JSON as the text of a `<script>`, whose end its strings must not spell. */
const scriptText = (source: string) => source.replaceAll(/<(?=\/script|!--)/gi, '\\u003c');

/** How long a page waits for its frame's size; a frame that does not show never gets one. */
const SIZE_TIMEOUT_MS = 100;

/**
 * Starts a page once its frame has its size. Chrome runs a sandboxed frame in a process of its own,
 * which hears the size only after the document began, so a page would find a window of 0 by 0. The
 * page is written into the waiting document because a second navigation would stay in the browser's
 * history.
 */
export function onceSized(html: string): string {
  const wait = (page: string, timeout: number) => {
    addEventListener('load', () => {
      const start = () => {
        clearTimeout(timer);
        removeEventListener('resize', start);
        document.open();
        document.write(page);
        document.close();
      };
      const timer = setTimeout(start, timeout);
      // Chrome fires no second `load` for a document written during the first.
      if (innerWidth > 0 && innerHeight > 0) setTimeout(start);
      else addEventListener('resize', start);
    });
  };
  return `<!doctype html><script>${scriptText(`(${wait})(${JSON.stringify(html)}, ${SIZE_TIMEOUT_MS})`)}</script>`;
}

export class PageMaker {
  private namesScheme = false;

  constructor(private readonly options: PageOptions) {}

  private isApp(url: URL): boolean {
    return this.options.agent.schemes.includes(url.protocol.slice(0, -1));
  }

  /** A style sheet that needs nothing more from the app. */
  async style(source: string, base: string): Promise<string> {
    const css = rewriteTouchMediaQueries(source.replaceAll(APPLE_SYSTEM_FONT, APPLE_SYSTEM_FONT_STACK));
    if (NAMES_SCHEME.test(css)) this.namesScheme = true;
    const found = [...css.matchAll(CSS_ADDRESS)];
    const parts = await Promise.all(
      found.map(async (match) => {
        const address = match[2] ?? match[3] ?? match[4] ?? match[5] ?? match[6] ?? '';
        if (address === '' || address.startsWith('#') || !URL.canParse(address, base)) return match[0];
        const url = new URL(address, base);
        const isSheet = match[1] !== undefined || match[5] !== undefined || match[6] !== undefined;
        const start = match[1] ?? '';
        if (!this.isApp(url)) return `${start}url("${url.href}")`;
        const loaded = await this.options.load(url.href, isSheet ? 'style-sheet' : /\.(?:woff2?|ttf|otf)$/i.test(url.pathname) ? 'font' : 'image');
        if (!loaded) return `${start}url("data:,")`;
        if (!isSheet) return `url("${bytesToDataUrl(loaded.bytes, loaded.mime)}${url.hash}")`;
        const inner = await this.style(new TextDecoder().decode(loaded.bytes), url.href);
        return `${start}url("${bytesToDataUrl(new TextEncoder().encode(inner), 'text/css')}")`;
      })
    );
    let at = 0;
    let out = '';
    found.forEach((match, index) => {
      out += css.slice(at, match.index) + parts[index];
      at = match.index + match[0].length;
    });
    return out + css.slice(at);
  }

  async page(source: PageSource): Promise<string> {
    const { options } = this;
    const { schemes } = options.agent;
    const page = new DOMParser().parseFromString(source.html, 'text/html');
    const named = page.querySelector('base[href]')?.getAttribute('href') ?? '';
    const from = source.base ?? source.url;
    const base = URL.canParse(named, from) ? new URL(named, from).href : from;
    const all = (selector: string) => [...page.querySelectorAll<HTMLElement>(selector)];
    const appUrl = (address: string | null): URL | null => {
      if (address === null || !URL.canParse(address, base)) return null;
      const url = new URL(address, base);
      return this.isApp(url) ? url : null;
    };

    const policies = all('meta[http-equiv="Content-Security-Policy" i]');
    const policyText = [source.policy ?? '', ...policies.map((meta) => meta.getAttribute('content') ?? '')].join(' ');
    const hashes = new Map<string, string>();
    /** The new text of an inline element, unless a policy names the hash of the old and this page cannot make another. */
    const allowed = async (text: string, next: string): Promise<string> => {
      if (next === text || !/'sha(?:256|384|512)-/.test(policyText)) return next;
      const digest = globalThis.crypto.subtle as SubtleCrypto | undefined;
      if (!digest) return text;
      for (const size of [256, 384, 512]) {
        const hash = async (value: string) =>
          `'sha${size}-${bytesToBase64(new Uint8Array(await digest.digest(`SHA-${size}`, new TextEncoder().encode(value))))}'`;
        hashes.set(await hash(text), await hash(next));
      }
      return next;
    };

    const imports: Record<string, string> = {};
    const modules = new Map<string, Promise<void>>();
    const waits: Promise<unknown>[] = [];
    const moduleText = (text: string, url: string): string =>
      rewriteScript(text, {
        url,
        resolve: (specifier) => {
          if (!/^(?:\.{0,2}\/|[a-z][a-z0-9+.-]*:)/i.test(specifier) || !URL.canParse(specifier, url)) return specifier;
          const target = new URL(specifier, url);
          if (this.isApp(target) && !modules.has(target.href)) {
            const job = options.load(target.href, 'script').then((loaded) => {
              if (!loaded) return;
              const inner = moduleText(new TextDecoder().decode(loaded.bytes), target.href);
              imports[target.href] = bytesToDataUrl(new TextEncoder().encode(inner), 'text/javascript');
            });
            modules.set(target.href, job);
          }
          return target.href;
        },
      });

    for (const script of all('script')) {
      const type = script.getAttribute('type') ?? '';
      if (type.toLowerCase() === 'importmap') {
        const map = JSON.parse(script.textContent) as { imports?: Record<string, string> };
        for (const [name, address] of Object.entries(map.imports ?? {})) {
          const url = appUrl(address);
          imports[name] = url ? url.href : address;
          if (url) moduleText(`import ${JSON.stringify(url.href)}`, base);
        }
        script.remove();
        continue;
      }
      const isModule = type.toLowerCase() === 'module';
      if (!isModule && !JAVASCRIPT.test(type)) continue;
      const address = script.getAttribute('src');
      const url = appUrl(address);
      const rewrite = (text: string) => (isModule ? moduleText(text, url?.href ?? base) : rewriteScript(text));
      if (url) {
        waits.push(
          options.load(url.href, 'script').then((loaded) => {
            const text = loaded ? rewrite(new TextDecoder().decode(loaded.bytes)) : '';
            script.setAttribute('src', loaded ? bytesToDataUrl(new TextEncoder().encode(text), 'text/javascript') : 'data:text/plain,');
            script.removeAttribute('integrity');
            script.removeAttribute('crossorigin');
          })
        );
      } else if (address === null) {
        waits.push(allowed(script.textContent, rewrite(script.textContent)).then((text) => void (script.textContent = text)));
      }
    }
    for (const link of all('link[href]')) {
      const url = appUrl(link.getAttribute('href'));
      if (!url) continue;
      if (!/\bstylesheet\b/i.test(link.getAttribute('rel') ?? '')) {
        link.remove();
        continue;
      }
      waits.push(
        options.load(url.href, 'style-sheet').then(async (loaded) => {
          const css = loaded ? await this.style(new TextDecoder().decode(loaded.bytes), url.href) : '';
          link.setAttribute('href', bytesToDataUrl(new TextEncoder().encode(css), 'text/css'));
          link.removeAttribute('integrity');
          link.removeAttribute('crossorigin');
        })
      );
    }
    for (const sheet of all('style')) {
      const css = sheet.textContent;
      waits.push(this.style(css, base).then((next) => allowed(css, next)).then((text) => void (sheet.textContent = text)));
    }
    for (const element of all('[style*="url("], [style*="-apple-system"]')) {
      waits.push(this.style(element.getAttribute('style')!, base).then((css) => element.setAttribute('style', css)));
    }
    for (const element of all('[srcset]')) {
      const first = element.getAttribute('srcset')!.trim().split(/\s+/)[0]!.replace(/,$/, '');
      if (!appUrl(first)) continue;
      if (!element.hasAttribute('src')) element.setAttribute('src', first);
      element.removeAttribute('srcset');
    }
    for (const element of all(LATE)) {
      for (const name of ['src', 'poster', 'data', 'srcdoc']) {
        const value = element.getAttribute(name);
        if (value === null || (name !== 'srcdoc' && !appUrl(value))) continue;
        element.setAttribute(`data-openpeach-${name}`, value);
        element.removeAttribute(name);
      }
    }
    await Promise.all(waits);
    // Loading a module can name more of them.
    for (const job of modules.values()) await job;

    const policyOptions = { url: source.url, schemes, hashes };
    for (const meta of policies) meta.setAttribute('content', pagePolicy(meta.getAttribute('content') ?? '', policyOptions));
    const refreshMeta = page.querySelector('meta[http-equiv=refresh i]');
    const refresh = /^\s*(\d+(?:\.\d+)?)\s*(?:[;,]\s*(?:url\s*=\s*)?["']?([^"']*))?/i.exec(refreshMeta?.getAttribute('content') ?? '');
    refreshMeta?.remove();
    page.querySelectorAll('base').forEach((element) => element.removeAttribute('href'));

    const head = page.createDocumentFragment();
    const add = (name: string, attributes: Record<string, string>, text = '') => {
      const element = page.createElement(name);
      for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
      element.textContent = text;
      head.append(element);
    };
    const agent: AgentConfig = {
      ...options.agent,
      ...(refresh ? { refresh: { seconds: Number(refresh[1]), url: refresh[2] || source.url } } : {}),
    };
    add('meta', { charset: 'utf-8' });
    add('meta', { 'http-equiv': 'Content-Security-Policy', content: framePolicy(options.network) });
    add('base', { href: base });
    add('script', {}, scriptText(`(${webViewAgent})(${JSON.stringify(agent)}, ${rewriteScript})`));
    for (const script of options.startScripts) add('script', {}, scriptText(rewriteScript(script)));
    if (options.hidden.length > 0) add('style', {}, `${options.hidden.join(',')}{display:none!important}`);
    add('style', {}, MOBILE_TYPOGRAPHY_BASE_CSS);
    // A frame whose colour scheme differs from the page around it is painted on an opaque ground, so a
    // page that names none takes the app's and keeps the black text WebKit gives it.
    if (!this.namesScheme && !page.querySelector('meta[name=color-scheme i], [style*=color-scheme]')) {
      add('style', {}, ':where(:root){color-scheme:light dark;color:#000}');
    }
    if (Object.keys(imports).length > 0) add('script', { type: 'importmap' }, scriptText(JSON.stringify({ imports })));
    const header = pagePolicy(source.policy ?? '', policyOptions);
    if (header) add('meta', { 'http-equiv': 'Content-Security-Policy', content: header });
    page.head.prepend(head);

    const { doctype } = page;
    const type = doctype ? `<!DOCTYPE ${doctype.name}${doctype.publicId ? ` PUBLIC "${doctype.publicId}"` : ''}${doctype.systemId ? `${doctype.publicId ? '' : ' SYSTEM'} "${doctype.systemId}"` : ''}>` : '';
    return onceSized(type + page.documentElement.outerHTML);
  }
}
