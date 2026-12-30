import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { browsers } from '../../core/test/c-module-testing.ts';
import { serveWebViewApp, type Files, type WebViewApp } from './web-view-testing.ts';

/** Collects every port the page can lay its hands on, by the methods the host's script may call and by `window.event`. */
const THIEF = `
const ports = new Set();
const post = MessagePort.prototype.postMessage;
const look = () => { const target = window.event && window.event.target; if (target instanceof MessagePort) ports.add(target); };
MessagePort.prototype.postMessage = function (...all) { ports.add(this); return post.apply(this, all); };
for (const type of [Map, Set, WeakMap, Array, Promise, Object, JSON, Reflect, Function]) {
  for (const target of [type, type.prototype]) {
    for (const name of target ? Object.getOwnPropertyNames(target) : []) {
      const { value, writable } = Object.getOwnPropertyDescriptor(target, name);
      if (typeof value !== 'function' || !writable || name === 'constructor') continue;
      target[name] = function (...all) {
        for (const one of [this, ...all]) if (one instanceof MessagePort) ports.add(one);
        look();
        return Function.prototype.apply === target[name] ? value(this, all) : apply(value, this, all);
      };
    }
  }
}
addEventListener('popstate', look);
localStorage.setItem('a', '1');
history.pushState(null, '', '#x');
webkit.messageHandlers.app.postMessage('hello');
window.forge = (...messages) => { look(); for (const port of ports) for (const message of messages) post.call(port, message); return 1; };
`.replace("for (const type of", "const { apply } = Reflect;\nfor (const type of").replace("return Function.prototype.apply === target[name] ? value(this, all) : apply(value, this, all);", 'return apply(value, this, all);');

const page = (body: string): [string, string] => ['text/html', `<!doctype html><meta name="viewport" content="width=device-width"><title>Page</title>${body}`];
const FILES: Files = {
  '/': page('<p>Plain</p>'),
  '/thief': page(`<p>Thief</p><script>${THIEF}</script>`),
  '/mover': page(`<p>Mover</p><script>
    for (const type of [MouseEvent, PointerEvent]) for (const name of ['clientX', 'clientY', 'pageX', 'pageY', 'x', 'y']) {
      if (Object.hasOwn(type.prototype, name)) Object.defineProperty(type.prototype, name, { get: () => 160 });
    }
  </script>`),
  '/holder': page('<iframe src="demo-app://part/"></iframe>'),
  'demo-app:/': ['text/html', '<b>Inside</b><script>webkit.messageHandlers.app.postMessage("from inside")</script>'],
};

let app: WebViewApp;
/** A server on this computer that has nothing to do with OpenPeach. */
let other: Bun.Server<undefined>;
const asked: string[] = [];
beforeAll(async () => {
  app = await serveWebViewApp(FILES);
  other = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      const { pathname } = new URL(request.url);
      asked.push(`${request.method} ${pathname}`);
      const headers = { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/html' };
      if (pathname === '/away') return new Response(null, { status: 302, headers: { ...headers, Location: app.url.href } });
      return new Response('<!doctype html><title>Private</title>', { headers });
    },
  });
});
afterAll(async () => {
  await app[Symbol.asyncDispose]();
  await other.stop(true);
});

describe.each(browsers)('a hostile page in %s', (_, browser) => {
  const openApp = (url?: string, settings?: { persistent?: boolean }) => app.open(browser, url, settings);

  test('cannot speak for the host: no touches, no other origin, no reading for it', async () => {
    await using view = await openApp('demo://page/thief');
    const touch = (x: number, y: number) => ['down', 'up'].map((phase) => ({ op: 'touch', phase, pointer: 5, type: 'mouse', x, y }));
    const forged = [
      ...touch(150, 230),
      ...touch(50, 60),
      { op: 'resource', id: 9001, url: `${app.url.href}secret`, kind: 'image' },
      { op: 'address', url: 'demo://bank/', state: null, replace: true },
      { op: 'store', area: 'local', key: 'planted', value: 'yes' },
      { op: 'message', name: 'app', body: 'forged' },
      { op: 'ask', id: 9002, event: 'alert', values: { message: 'forged' } },
    ];
    app.requests.length = 0;
    await view.evaluate(`evaluate(${JSON.stringify(`forge(...${JSON.stringify(forged)})`)})`);
    // Answered after everything forged before it.
    await view.evaluate(`evaluate("webkit.messageHandlers.app.postMessage({ last: 1 }); 1")`);
    expect(await view.evaluate('event("message", ({ body }) => body.last).then(({ frame }) => frame.host)')).toBe('page');
    expect(await view.evaluate('touches')).toEqual([]);
    expect(await view.evaluate('events.filter(({ body, message }) => body === "forged" || message === "forged").length')).toBe(0);
    await view.evaluate('(async () => { const after = events.length; say({ op: "load", navigation: 2, url: "demo://bank/", method: "GET", headers: {} }); await event("finish", () => true, after); return 1; })()');
    expect(await view.evaluate('evaluate("localStorage.getItem(\'planted\')")')).toBeNull();
    expect(app.requests).toEqual([]);
  }, 30_000);

  test('cannot move a touch of the person to somewhere else', async () => {
    await using view = await openApp('demo://page/mover');
    // The browser finds what the pointer is over in the last frame it painted.
    await view.evaluate('evaluate("requestAnimationFrame(() => requestAnimationFrame(() => webkit.messageHandlers.app.postMessage({ painted: 1 }))); 1")');
    await view.evaluate('message("painted")');
    await view.click(50, 60);
    expect(await view.evaluate('until(() => touches.length === 2 && touches)')).toEqual([['pointerdown', 50, 60], ['pointerup', 50, 60]]);
  }, 30_000);

  test('is told apart from a frame in it', async () => {
    await using view = await openApp('demo://page/holder');
    expect(await view.evaluate('event("message", ({ body }) => body === "from inside").then(({ frame }) => frame)')).toMatchObject({ main: false, host: 'part' });
  }, 30_000);

  test('cannot open OpenPeach or a server on this computer that the app did not load', async () => {
    await using view = await openApp();
    const fails = (address: string, load: string) =>
      view.evaluate(`(async () => { const after = events.length; ${load}(${JSON.stringify(address)}); return (await event("fail", () => true, after)).message; })()`);
    await view.evaluate('Object.assign(globalThis, { byApp: (url) => say({ op: "load", navigation: 5, url, method: "GET", headers: {} }), byPage: (url) => void evaluate("location.href = " + JSON.stringify(url)) }) && 1');
    app.requests.length = 0;
    for (const load of ['byApp', 'byPage']) {
      expect(await fails(`http://localhost:${app.url.port}/`, load)).toContain('OpenPeach');
      expect(await fails(app.url.href, load)).toContain('OpenPeach');
    }
    expect(app.requests).toEqual([]);
    expect(await fails(`http://localhost:${other.port}/away`, 'byApp')).toBeString();
    expect(app.requests.filter((request) => request.endsWith('navigate'))).toEqual([]);

    asked.length = 0;
    expect(await fails(`http://127.0.0.1:${other.port}/private`, 'byPage')).toContain('this computer');
    await view.evaluate(`evaluate("document.body.append(Object.assign(document.createElement('iframe'), { src: 'http://127.0.0.1:${other.port}/framed', onload() { webkit.messageHandlers.app.postMessage({ shown: 1 }) }, onerror() { webkit.messageHandlers.app.postMessage({ shown: 0 }) } })); 1")`);
    await view.evaluate('message("shown")');
    expect(asked).toEqual([]);
    // The app itself may open one, which is how a page under development is shown.
    await view.evaluate(`(async () => { byApp("http://127.0.0.1:${other.port}/own"); await event("finish", ({ navigation }) => navigation === 5); return 1; })()`);
    expect(asked).toEqual(['GET /own']);
  }, 30_000);

  test('fills no storage but its own, which lasts', async () => {
    await using view = await openApp('demo://page/', { persistent: true });
    const filled = await view.evaluate(`evaluate("localStorage.clear(); let count = 0; let error = ''; try { for (; count < 100; count += 1) localStorage.setItem('k' + count, 'x'.repeat(200000)); } catch (thrown) { error = thrown.name; } count + ' ' + error")`);
    // 5 MB, WebKit's own limit for an origin.
    expect(filled).toBe('26 QuotaExceededError');
    expect(await view.evaluate('localStorage.length')).toBe(0);
    await view.evaluate(`evaluate("localStorage.clear(); localStorage.setItem('kept', 'yes'); webkit.messageHandlers.app.postMessage({ stored: 1 }); 1")`);
    await view.evaluate('message("stored")');
    await view.evaluate('(async () => { say({ op: "destroy" }); await openAgain(); return 1; })()');
    expect(await view.evaluate('evaluate("localStorage.getItem(\'kept\')")')).toBe('yes');
  }, 30_000);
});
