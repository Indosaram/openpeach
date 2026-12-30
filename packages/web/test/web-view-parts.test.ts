import { afterEach, describe, expect, test } from 'bun:test';
import type { LayoutNode, Rect } from '../../core/src/scene.ts';
import { hidUsage, keyModifiers, retype } from '../src/hardware-keys.ts';
import { onCapture, pageCompositor } from '../src/served-page.ts';
import { PageMaker } from '../src/web-view-page.ts';
import { pagePolicy, policySandbox } from '../src/web-view-policy.ts';
import { ContentRules } from '../src/web-view-rules.ts';
import { findWebViews, mapPoint, partScene } from '../src/web-view-scene.ts';
import { rewriteScript } from '../src/web-view-script.ts';

describe('scripts of a page, whose frame has no address of the app', () => {
  test('read the address and the windows around them through stand-ins', () => {
    expect(rewriteScript('location.href="x";window.top===self')).toBe(
      '__openPeachLocation.href="x";window.__openPeachTop===self'
    );
  });

  test('keep the word where it is no such name', () => {
    for (const source of ['a.b.location', '"location"', '/location/.test(x)', '({location:1})', 'class A{location=1}']) {
      expect(rewriteScript(source)).toBe(source);
    }
  });

  test.each([
    ["window['location'].href", 'window["__openPeachLocation"].href'],
    ['const w=window;w.location.href', 'const w=window;w.__openPeachLocation.href'],
    ['document.defaultView.location', 'document.defaultView.__openPeachLocation'],
    ['if(top!==self)go()', 'if(__openPeachTop!==self)go()'],
    ['if (top === self) go()', 'if (__openPeachTop === self) go()'],
    ['self != top', 'self != __openPeachTop'],
    ['parent.postMessage(1)', '__openPeachParent.postMessage(1)'],
    ['if (y) /location/.test(y)', 'if (y) /location/.test(y)'],
    ['a = (b) / location / 2', 'a = (b) / __openPeachLocation / 2'],
    ['eval("location" + (1))', 'eval(__openPeachScript("location" + (1)))'],
    ['(0, eval)(text)', '(0, __openPeachEval)(text)'],
  ])('finds the window in %s', (source, rewritten) => {
    expect(rewriteScript(source)).toBe(rewritten);
  });

  test("leave a script's own variables alone", () => {
    const own = [
      'const {top, left} = box; if (top === 0) move()',
      'function up(parent){while(parent!==window)parent=parent.parentNode}',
      'let top=1;top.location',
      'store.location',
      'a.eval(x)',
      'for (const parent of all) parent.postMessage(1)',
    ];
    for (const source of own) expect(rewriteScript(source)).toBe(source);
  });

  test('import modules under the names the host gives them', () => {
    const resolve = (specifier: string) => `app:${specifier}`;
    expect(rewriteScript('import a from "./x.js";import("./y.js")', { resolve, url: 'demo://p/m.js' })).toContain('"app:./x.js"');
  });
});

describe('the policy of a page', () => {
  const options = { url: 'demo://page/index.html', schemes: ['demo', 'demo-app'] };

  test("lets in what the host inlines where the policy admits the app's scheme", () => {
    const policy = pagePolicy("default-src 'none'; img-src 'self'; font-src https://fonts.example", options);
    expect(policy).toContain('img-src data: blob:');
    expect(policy).toContain('font-src https://fonts.example');
    expect(policy).toContain("connect-src 'none'");
  });

  test('gives the hash of a script the host rewrote', () => {
    const hashes = new Map([["'sha256-old'", "'sha256-new'"]]);
    expect(pagePolicy("script-src 'sha256-old'", { ...options, hashes })).toBe("script-src 'sha256-new' 'unsafe-eval'");
  });

  test('hands its sandbox to the frame', () => {
    expect(policySandbox("default-src 'none'; sandbox allow-scripts allow-forms")).toEqual(['allow-scripts', 'allow-forms']);
    expect(policySandbox("default-src 'none'")).toBeNull();
    expect(pagePolicy('sandbox allow-scripts', options)).toBe('');
  });
});

test('content rules block what the last matching rule leaves blocked', () => {
  const rules = new ContentRules([
    JSON.stringify([
      { trigger: { 'url-filter': '.*' }, action: { type: 'block' } },
      { trigger: { 'url-filter': '^demo:' }, action: { type: 'ignore-previous-rules' } },
      { trigger: { 'url-filter': '.*' }, action: { type: 'css-display-none', selector: '.ad' } },
    ]),
  ]);
  const page = 'demo://page/';
  expect(rules.blocks({ url: 'https://tracker.example/x.gif', page, type: 'image' })).toBe(true);
  expect(rules.blocks({ url: 'demo://page/x.gif', page, type: 'image' })).toBe(false);
  expect(rules.opensNetwork).toBe(false);
  expect(rules.hidden(page)).toEqual(['.ad']);
});

describe('the drawing around a web view', () => {
  const node = (key: string, presentationRect: Rect, children: LayoutNode[] = [], backgroundColor = 'red'): LayoutNode => ({
    type: 'View', key, style: { backgroundColor }, modelRect: presentationRect, presentationRect, children,
    presentationTransform: { translateX: 0, translateY: 0, scale: 1, scaleX: 1, scaleY: 1, rotate: 0, anchorX: 0.5, anchorY: 0.5, opacity: 1 },
  });
  const at = (x: number, y: number, size = 10): Rect => ({ x, y, width: size, height: size });
  const web = { key: 'layer:2', seen: at(0, 0, 100) };

  test('stays whole while nothing drawn later meets the page', () => {
    const root = node('layer:1', at(0, 0, 300), [node('layer:2', web.seen), node('layer:3', at(200, 200))]);
    expect(partScene(root, [web])).toEqual({ base: root, above: new Map(), order: ['layer:2'] });
  });

  test('parts at the page when something drawn later covers it', () => {
    const button = node('layer:3', at(50, 50));
    const root = node('layer:1', at(0, 0, 300), [node('layer:2', web.seen, [node('layer:4', at(1, 1))]), button]);
    const { base, above } = partScene(root, [web]);
    expect(above.get('layer:2')!.painted).toEqual([button]);
    // What is in the web view itself lies below its page.
    expect(JSON.stringify(above.get('layer:2')!.scene)).not.toContain('layer:4');
    expect(base.children[1]!.style).toHaveProperty('hidden', true);
    expect(base.children[0]).toBe(root.children[0]!);
  });

  test('parts for a node that only its transform brings over the page', () => {
    const button = node('layer:3', at(50, 200));
    button.presentationTransform!.translateY = -150;
    const root = node('layer:1', at(0, 0, 300), [node('layer:2', web.seen), button]);
    expect(partScene(root, [web]).above.get('layer:2')).toMatchObject({ painted: [button], outline: 'M 50 50 L 60 50 L 60 60 L 50 60 Z' });
  });

  test('gives each web view only what lies between it and the next', () => {
    const [button, badge] = [node('layer:3', at(50, 50)), node('layer:5', at(55, 55))];
    const root = node('layer:1', at(0, 0, 300), [node('layer:2', web.seen), button, node('layer:4', at(40, 40, 100)), badge]);
    const { above, order } = partScene(root, [web, { key: 'layer:4', seen: at(40, 40, 100) }]);
    expect(order).toEqual(['layer:2', 'layer:4']);
    expect(above.get('layer:2')!.painted).toEqual([button, root.children[2]!]);
    expect(above.get('layer:4')!.painted).toEqual([badge]);
  });

  test('says where a web view is, turned and cut as the layers around it are', () => {
    const page = node('layer:2', at(50, 50, 100));
    page.style!.borderRadius = 10;
    page.presentationTransform!.rotate = Math.PI / 2;
    const around = node('layer:3', at(40, 40, 200), [page]);
    around.presentationTransform!.opacity = 0.5;
    around.presentationTransform!.translateX = 7;
    around.style!['mask'] = { type: 'View', style: { left: 0, top: 0, width: 200, height: 200 }, vectorDrawList: { ops: [{ type: 'path', d: 'M 0 0 L 90 0 L 0 90 Z' }] } };
    const found = findWebViews(node('layer:1', at(0, 0, 300), [around]), new Set(['layer:2'])).get('layer:2')!;
    expect(found).toMatchObject({ rect: at(50, 50, 100), alpha: 0.5 });
    expect(found.clips[0]).toBe('M 47 40 L 137 40 L 47 130 Z');
    expect(found.clips).toHaveLength(2);
    const [x, y] = mapPoint(found.matrix, 50, 50);
    expect([Math.round(x), Math.round(y)]).toEqual([157, 50]);
  });

  test('finds no web view that nothing shows of', () => {
    const page = node('layer:2', at(200, 200));
    const list = node('layer:3', at(0, 0, 100), [page]);
    list.style!.overflow = 'hidden';
    expect(findWebViews(list, new Set(['layer:2'])).size).toBe(0);
  });

  test('does not part for a clear node', () => {
    const root = node('layer:1', at(0, 0, 300), [node('layer:2', web.seen), node('layer:3', at(5, 5), [], 'rgba(0, 0, 0, 0)')]);
    expect(partScene(root, [web]).above.size).toBe(0);
  });
});

describe('hardware keys', () => {
  test('are USB HID usages', () => {
    const usages = { KeyA: 0x04, KeyZ: 0x1d, Digit1: 0x1e, Digit0: 0x27, Enter: 0x28, Backspace: 0x2a, Space: 0x2c, Slash: 0x38, F12: 0x45, Delete: 0x4c, ArrowRight: 0x4f, ArrowUp: 0x52, Numpad0: 0x62, MetaLeft: 0xe3, MetaRight: 0xe7 };
    expect(Object.fromEntries(Object.keys(usages).map((code) => [code, hidUsage(code)]))).toEqual(usages);
    expect(hidUsage('BrowserBack')).toBeNull();
  });

  test('carry the modifiers as UIKeyModifierFlags', () => {
    const event = { code: 'Numpad1', shiftKey: true, ctrlKey: false, altKey: false, metaKey: true, getModifierState: () => false };
    expect(keyModifiers(event)).toBe((1 << 17) | (1 << 20) | (1 << 21));
  });

  test('an input method replaces only what it changed', () => {
    const typed: string[] = [];
    const sink = { insertText: (text: string) => void typed.push(text), deleteBackward: () => void typed.push('<') };
    retype('', '\u314e', sink);
    retype('\u314e', '\ud55c', sink);
    retype('\ud55c', '\ud55c\u3131', sink);
    expect(typed).toEqual(['\u314e', '<', '\ud55c', '\u3131']);
  });
});

describe('the page around the app', () => {
  const page = globalThis as Record<string, unknown>;
  const names = ['__OPENPEACH_ON_CAPTURE_RESULT__', '__OPENPEACH_STATIC_CONFIG__', 'resolveStaticAssetUrl', 'resolveStaticBaseHref', 'location'];
  const saved = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  afterEach(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });

  test('gets each capture changed once, however it swaps its handlers', async () => {
    const name = '__OPENPEACH_ON_CAPTURE_RESULT__';
    const got: string[] = [];
    const done = Promise.withResolvers<void>();
    type Result = { type: string; requestId: string; ok: boolean; blob: Blob };
    page[name] = async ({ blob }: Result) => {
      got.push(await blob.text());
      done.resolve();
    };
    const stop = onCapture(async (blob) => new Blob([await blob.text(), '+pages']));
    // What the Studio capture of index.html does.
    const previous = page[name] as (result: Result) => void;
    page[name] = (result: Result) => {
      page[name] = previous;
      previous(result);
    };
    (page[name] as (result: Result) => void)({ type: 'capture_png_result', requestId: '1', ok: true, blob: new Blob(['app']) });
    await done.promise;
    expect(got).toEqual(['app+pages']);
    stop();
    expect(Object.getOwnPropertyDescriptor(globalThis, name)).toHaveProperty('writable', true);
  });

  test('starts a second compositor as it started its own', () => {
    page['location'] = { origin: 'http://127.0.0.1:4173' };
    expect(pageCompositor()).toEqual({ url: '/compositor-worker.js', baseUrl: 'http://127.0.0.1:4173/' });
    page['__OPENPEACH_STATIC_CONFIG__'] = { mode: 'static', compositorWorkerUrl: 'worker.1.js', assets: { font: 'a' } };
    page['resolveStaticAssetUrl'] = (path: string) => `https://site.example/app/${path}`;
    page['resolveStaticBaseHref'] = () => 'https://site.example/app/';
    expect(pageCompositor()).toEqual({ url: 'https://site.example/app/worker.1.js', baseUrl: 'https://site.example/app/', assets: { font: 'a' } });
  });
});

describe('touch pointer and hover media queries in web views', () => {
  const maker = () =>
    new PageMaker({
      agent: {
        key: 'k', main: true, depth: 0, url: 'app://page/', referrer: '', schemes: ['app'],
        handlers: [], endScripts: [], local: {}, session: {}, cookie: '', state: null,
        historyLength: 1, historyIndex: 0, storageLimit: 1024, scheme: null,
      },
      startScripts: [], hidden: [], network: false,
      load: async () => null,
    });

  test('rewrites coarse/none touch media queries to match mobile iOS web views', async () => {
    const css = [
      '@media (pointer: coarse) { :root { --h: 44px; } }',
      '@media (hover: none) and (any-pointer: coarse) { .a { color: red; } }',
      '@media (hover: hover) and (pointer: fine) { .b { color: blue; } }',
      '.note::after { content: "(pointer: coarse)"; }',
    ].join('\n');
    const out = await maker().style(css, 'app://page/');
    expect(out).toContain('@media (min-width: 0px) { :root { --h: 44px; } }');
    expect(out).toContain('@media (min-width: 0px) and (min-width: 0px) { .a { color: red; } }');
    expect(out).toContain('@media (max-width: -1px) and (max-width: -1px) { .b { color: blue; } }');
    expect(out).toContain('content: "(pointer: coarse)"');
  });

  test('rewrites -apple-system to SF Pro / system-ui stack and injects mobile iOS typography defaults', async () => {
    const css = 'body { font-family: -apple-system, sans-serif; } .x { --my-apple-system-var: 1; }';
    const out = await maker().style(css, 'app://page/');
    expect(out).toContain('"SF Pro Text", "SF Pro Display", system-ui');
    expect(out).toContain('--my-apple-system-var: 1');

    // Also test page() injects low-specificity mobile iOS typography defaults even when color-scheme is set
    const savedDOMParser = globalThis.DOMParser;
    if (typeof savedDOMParser === 'function') {
      const html = await maker().page({
        url: 'app://page/',
        html: '<!doctype html><html><head><meta name="color-scheme" content="light"><style>body{font-family:-apple-system}</style></head><body><p>Hi</p></body></html>',
      });
      expect(html).toContain('-webkit-text-size-adjust:100%');
      expect(html).toContain('-webkit-font-smoothing:antialiased');
      expect(html).toContain('font-kerning:normal');
    }
  });
});
