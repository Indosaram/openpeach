import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { browsers } from '../../core/test/c-module-testing.ts';
import { serveWebViewApp, type Files, type WebViewApp } from './web-view-testing.ts';

const STRICT_SCRIPT = 'document.title = "at " + location.pathname';
const STRICT_HASH = new Bun.CryptoHasher('sha256').update(STRICT_SCRIPT).digest('base64');
const FILES: Files = {
  '/': [
    'text/html',
    `<!doctype html><title>First</title><meta name="viewport" content="width=device-width">
     <link rel="stylesheet" href="look.css"><h1>Heading</h1><p id="data"></p><a id="next" href="second">Next</a>
     <input id="field"><input id="file" type="file"><button id="ask" onclick="alert('Hello')">Ask</button>
     <iframe sandbox="allow-scripts" src="demo-app://part/#shade"></iframe>
     <script src="main.js"></script>`,
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self'; connect-src 'self'; frame-src demo-app:",
  ],
  '/main.js': [
    'text/javascript',
    `const tell = (value) => webkit.messageHandlers.app.postMessage(value);
     addEventListener('message', ({ data, source }) => tell({ part: data, isMine: source === document.querySelector('iframe').contentWindow }));
     fetch('data.json').then((r) => r.json()).then(async ({ word }) => {
       document.querySelector('#data').textContent = word;
       const server = await fetch(HOST_ORIGIN + 'secret').then((r) => r.text(), (error) => error.name);
       tell({ word, path: location.pathname, first: window.first, origin, server, size: innerWidth + 'x' + innerHeight });
     });
     document.querySelector('#file').addEventListener('change', async ({ target }) => tell({ file: target.files[0].name, text: await target.files[0].text() }));`,
  ],
  '/look.css': ['text/css', 'body{margin:0;font:16px sans-serif}h1{margin:0;font-size:20px;line-height:30px;color:rgb(1, 2, 3)}'],
  '/data.json': ['application/json', '{"word":"answered"}'],
  '/second': ['text/html', '<!doctype html><meta name="viewport" content="width=device-width"><title>Second</title><p>Other page</p>'],
  '/named': ['text/plain', 'x', undefined, { headers: { 'Content-Disposition': 'attachment; filename=\ud55c\uae00.txt', 'Bad Name': '1' } }],
  '/endless': ['text/plain', 'x', undefined, { endless: true }],
  '/buster': ['text/html', "<!doctype html><title>Alone</title><script>const w = window; if (top !== self || self != top) document.title = 'framed'; document.title += [window['location'].pathname, w.location.pathname, document.defaultView.location.pathname, eval('location.pathname'), (0, eval)('location.pathname'), new Function('return location.pathname')()].join(' ')</script>"],
  '/look': [
    'text/html',
    `<!doctype html><meta name="viewport" content="width=device-width"><style>body{margin:0;background:rgb(0, 0, 255)}p{margin:20px 0;height:10px}</style><p></p>
     <div id="host" style="height:40px"></div><canvas width="100" height="20" style="display:block"></canvas>
     <select style="position:absolute;top:80px;width:30px;height:10px"><option>one</option><option>two</option></select>
     <div style="position:absolute;top:90px;width:100%;height:20px;background:red"></div>
     <script>
       document.querySelector('#host').attachShadow({ mode: 'closed' }).innerHTML = '<style>div{background:green;height:40px}</style><div></div>';
       document.querySelector('select').selectedIndex = 1;
       HTMLCanvasElement.prototype.toDataURL = () => { throw new DOMException('Tainted canvases may not be exported', 'SecurityError'); };
     </script>`,
  ],
  '/both': [
    'text/html',
    `<!doctype html><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><style>
     body{margin:0}div{height:50px}#text{background:CanvasText}#asks{background:green}@media (prefers-color-scheme: dark){#asks{background:red}}</style><div id="text"></div><div id="asks"></div>`,
  ],
  '/strict': [
    'text/html',
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${STRICT_HASH}'; require-trusted-types-for 'script'; trusted-types 'none'"><script>${STRICT_SCRIPT}</script><p>Strict</p><script>document.title = 'not allowed'</script>`,
  ],
  'demo-app:/': ['text/html', '<b>Part</b><script>parent.postMessage(location.hash, "*")</script>', "script-src 'unsafe-inline'; sandbox allow-scripts"],
};

let app: WebViewApp;
beforeAll(async () => {
  app = await serveWebViewApp(FILES);
});
afterAll(() => app[Symbol.asyncDispose]());

describe.each(browsers)('web views in %s', (name, browser) => {
  // Fingers, keys and the computer's appearance can be played in Chrome only.
  const inChrome = test.skipIf(name !== 'Chrome');
  const openApp = (url?: string) => app.open(browser, url);

  test('a page of the app runs at an origin of its own', async () => {
    await using view = await openApp();
    expect(await view.evaluate('message("word")')).toEqual({
      word: 'answered', path: '/', first: true, origin: 'demo://page', server: 'TypeError', size: '100x200',
    });
    expect(await view.evaluate('message("part")')).toEqual({ part: '#shade', isMine: true });
    // Neither side reaches the other's document.
    expect(await view.evaluate('[document.querySelector("iframe").contentDocument, document.querySelector("iframe").sandbox.contains("allow-same-origin")]')).toEqual([null, false]);
    expect(await view.evaluate('evaluate("document.title + getComputedStyle(document.querySelector(\'h1\')).color")')).toBe('Firstrgb(1, 2, 3)');
    expect(await view.evaluate('evaluate("nothing.here")')).toContain('nothing');
  }, 30_000);

  test('a page keeps its own policy, which the app itself is not held to', async () => {
    await using view = await openApp('demo://page/strict');
    expect(await view.evaluate('evaluate("document.title")')).toBe('at /strict');
  }, 30_000);

  inChrome('a finger scrolls the page and reaches the app', async () => {
    await using view = await openApp('demo://page/second');
    await view.evaluate(`evaluate("document.body.style.height = '2000px'; addEventListener('scroll', () => webkit.messageHandlers.app.postMessage({ scrolled: scrollY > 0 }), { once: true }); requestAnimationFrame(() => requestAnimationFrame(() => webkit.messageHandlers.app.postMessage({ painted: true }))); 1")`);
    // The browser finds what a finger touches in the last frame it painted.
    expect(await view.evaluate('message("painted")')).toEqual({ painted: true });
    const at = (y: number) => [{ x: 50, y }];
    await view.cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(150) });
    for (const y of [130, 110, 90, 70]) await view.cdp('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(y) });
    await view.cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    expect(await view.evaluate('message("scrolled")')).toEqual({ scrolled: true });
    // The browser scrolls, and the app hears the finger to its end all the same.
    expect(await view.evaluate('until(() => touches.length === 2 && touches)')).toEqual([['pointerdown', 50, 150], ['pointerup', 50, 70]]);
  }, 30_000);

  test('links, history, alerts and files go by the app', async () => {
    await using view = await openApp();
    await view.evaluate('evaluate("document.querySelector(\'#ask\').click()")');
    expect(await view.evaluate('event("alert").then(({ message }) => message)')).toBe('Hello');
    await view.evaluate('evaluate("document.querySelector(\'#file\').click()")');
    expect(await view.evaluate('message("file")')).toEqual({ file: 'a.txt', text: 'picked' });
    await view.evaluate('evaluate("document.querySelector(\'#next\').click()")');
    expect(await view.evaluate('event("action", ({ url }) => url === "demo://page/second").then(({ type }) => type)')).toBe(0);
    expect(await view.evaluate('event("state", ({ title }) => title === "Second").then(() => event("state", ({ canGoBack }) => canGoBack)).then(({ url }) => url)')).toBe('demo://page/second');
    expect(await view.evaluate('(async () => { const after = events.length; say({ op: "back", navigation: 9 }); await event("finish", ({ navigation }) => navigation === 9, after); return evaluate("location.href"); })()')).toBe('demo://page/');
    expect(await view.evaluate('(async () => { const after = events.length; evaluate("location.href = \'https://refused.example/\'"); await event("action", ({ url }) => url.includes("refused"), after); return evaluate("location.href"); })()')).toBe('demo://page/');
  }, 30_000);

  test('scripts find the window of the page by every usual name', async () => {
    await using view = await openApp('demo://page/buster');
    expect(await view.evaluate('evaluate("document.title")')).toBe(`Alone${Array(6).fill('/buster').join(' ')}`);
    expect(await view.evaluate(`evaluate("const before = history.length; history.pushState(1, ''); history.pushState(2, ''); history.replaceState(3, ''); history.length - before")`)).toBe(2);
  }, 30_000);

  test('answers of the app reach the page whole, broken off or failed', async () => {
    await using view = await openApp('demo://page/second');
    const ask = (source: string) => view.evaluate(`(evaluate(${JSON.stringify(`${source}.then((said) => webkit.messageHandlers.app.postMessage({ said })); 1`)}), message("said").finally(() => events.length = 0))`);
    const header = await ask("fetch('named').then((r) => r.headers.get('content-disposition'))");
    expect(new TextDecoder().decode(Uint8Array.from((header as { said: string }).said, (char) => char.charCodeAt(0)))).toBe('attachment; filename=\ud55c\uae00.txt');
    expect(await ask("(() => { const c = new AbortController(); return fetch('endless', { signal: c.signal }).then((r) => { const text = r.text(); c.abort(); return text; }).catch((error) => error.name); })()")).toEqual({ said: 'AbortError' });
    expect(await ask("fetch('missing').catch((error) => error.name + ' ' + error.message)")).toEqual({ said: 'TypeError Load failed: No such feed' });
    const failed = await view.evaluate('(say({ op: "load", navigation: 4, url: "demo://page/missing", method: "GET", headers: {} }), event("fail"))');
    expect(failed).toMatchObject({ navigation: 4, domain: 'Feed', code: 7, message: 'No such feed' });
  }, 30_000);

  test('what a frame cannot do fails at once', async () => {
    await using view = await openApp('demo://page/second');
    expect(await view.evaluate(`evaluate("[confirm('Sure?'), prompt('Name?')]")`)).toEqual([false, null]);
    await view.evaluate(`evaluate("navigator.mediaDevices.getUserMedia({ audio: true }).catch((error) => webkit.messageHandlers.app.postMessage({ refused: error.name })); 1")`);
    // A browser without media devices for this page has nothing to refuse.
    if (await view.evaluate('evaluate("Boolean(navigator.mediaDevices)")')) expect(await view.evaluate('message("refused")')).toEqual({ refused: 'NotAllowedError' });
  }, 30_000);

  test('the app goes to a part of the page without loading it again', async () => {
    await using view = await openApp('demo://page/second');
    await view.evaluate(`evaluate("addEventListener('hashchange', () => webkit.messageHandlers.app.postMessage({ hash: location.hash, kept: window.mark })); window.mark = 1")`);
    await view.evaluate('(say({ op: "load", navigation: 5, url: "demo://page/second#part", method: "GET", headers: {} }), 1)');
    expect(await view.evaluate('message("hash")')).toEqual({ hash: '#part', kept: 1 });
    expect(await view.evaluate('event("state", ({ canGoBack }) => canGoBack).then(({ url }) => url)')).toBe('demo://page/second#part');
  }, 30_000);

  test('a site that lets no other page read it shows, and is asked once for what changes it', async () => {
    const asked: string[] = [];
    await using site = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        asked.push(`${request.method} ${new URL(request.url).pathname}`);
        return new Response('<!doctype html>Closed', { headers: { 'Content-Type': 'text/html' } });
      },
    });
    await using view = await openApp('demo://page/second');
    const load = (navigation: number, path: string, method = 'GET') =>
      view.evaluate(`(say({ op: "load", navigation: ${navigation}, url: ${JSON.stringify(site.url.href + path)}, method: "${method}", headers: {} }), until(() => events.find((one) => one.navigation === ${navigation} && (one.event === "finish" || one.event === "fail"))))`);
    expect(await load(6, 'login', 'POST')).toMatchObject({ event: 'fail', message: expect.stringContaining('POST') });
    expect(asked).toEqual(['POST /login']);
    expect(await load(7, 'page')).toMatchObject({ event: 'finish' });
    expect(await view.evaluate('evaluate("1")')).toContain('CORS');
    asked.length = 0;
    expect(await load(8, 'next')).toMatchObject({ event: 'finish' });
    expect(asked).toEqual(['GET /next']);
    expect(await view.evaluate(`(say({ op: "load", navigation: 9, url: "http://127.0.0.1:1/", method: "GET", headers: {} }), event("fail", ({ navigation }) => navigation === 9).then(({ code }) => code))`)).toBe(-1004);
  }, 30_000);

  test('the accessibility list has the texts of the page at their place in the window', async () => {
    await using view = await openApp();
    const [heading] = (await view.evaluate('texts()')) as { label: string; role: string; bounds: { x: number; y: number; height: number } }[];
    expect(heading).toMatchObject({ label: 'Heading', role: 'heading', bounds: { x: 10 } });
    // The heading's line is 30 points high and starts where the web view does.
    expect(heading!.bounds.y).toBeGreaterThanOrEqual(20);
    expect(heading!.bounds.y + heading!.bounds.height).toBeLessThanOrEqual(50);
  }, 30_000);

  test('what the app draws over a page shows over it, takes its touches and is in captures', async () => {
    await using view = await openApp();
    expect(await view.evaluate('cover().children[1].style.hidden')).toBe(true);
    const colors = await view.evaluate(`evaluate("document.body.innerHTML = ''; document.body.style.background = 'rgb(0, 0, 255)'").then(capture).then((at) => [at(5, 5), at(50, 150), at(90, 60), at(50, 180)])`);
    // The app's ground, the page, the button over it, and below the clip the ground again.
    expect(colors).toEqual([[255, 255, 0], [0, 0, 255], [0, 200, 0], [255, 255, 0]]);
    await view.click(100, 60);
    expect(await view.evaluate('touches')).toEqual([['pointerdown', 100, 60], ['pointerup', 100, 60]]);
  }, 30_000);

  /** The colours a capture has at `points` of the page. */
  const colorsOf = (view: Bun.WebView, points: [number, number][]) =>
    view.evaluate(`capture().then((at) => ${JSON.stringify(points)}.map(([x, y]) => at(x + 10, y + 20)))`);

  test('a capture has the page as it shows', async () => {
    await using view = await openApp('demo://page/look');
    await view.evaluate('cover() && 1');
    expect(await colorsOf(view, [[50, 1], [50, 60], [50, 100], [5, 140]])).toEqual([[0, 0, 255], [0, 128, 0], [255, 0, 0], [0, 0, 255]]);
    const { svg } = (await view.evaluate('pictureOf()')) as { svg: string };
    expect(svg).toMatch(/<option selected="[^"]*">two/);
  }, 30_000);

  test('a capture knows the root of the page, whose styles build on each other', async () => {
    await using view = await openApp();
    await view.evaluate('cover() && 1');
    await view.evaluate(`evaluate("document.documentElement.setAttribute('style', '--paint: rgb(0, 0, 255)'); const look = document.createElement('style'); look.textContent = ':root { --ground: var(--paint) } :root > body { background: none } p { margin: 0; height: 100px; background: var(--ground) }'; document.head.append(look); document.body.innerHTML = '<p>'; 1")`);
    expect(await colorsOf(view, [[50, 90]])).toEqual([[0, 0, 255]]);
  }, 30_000);

  test('scroll bars take no room from the page, as on the phone', async () => {
    await using view = await openApp();
    expect(await view.evaluate(`evaluate("document.body.innerHTML = '<p style=height:5000px><div style=overflow:scroll;width:90px;height:90px><style>::-webkit-scrollbar { width: 15px }</style>'; document.adoptedStyleSheets = [new CSSStyleSheet()]; const inner = document.querySelector('div'); [innerWidth - document.documentElement.clientWidth, inner.offsetWidth - inner.clientWidth]")`)).toEqual([0, 0]);
  }, 30_000);

  test("the page and its capture follow the app's appearance, not the computer's", async () => {
    await using view = await openApp('demo://page/both');
    await view.evaluate('cover() && 1');
    // WebKit has the appearance of this computer, dark or not.
    if (name === 'Chrome') await view.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    const isDark = () => view.evaluate(`evaluate("matchMedia('(prefers-color-scheme: dark)').matches")`);
    expect(await isDark()).toBe(false);
    expect(await colorsOf(view, [[50, 20], [50, 70]])).toEqual([[0, 0, 0], [0, 128, 0]]);
    await view.evaluate(`evaluate("matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => webkit.messageHandlers.app.postMessage({ turned: 1 })); 1")`);
    await view.evaluate("host.setColorScheme('dark')");
    await view.evaluate('message("turned")');
    expect(await isDark()).toBe(true);
    expect(await colorsOf(view, [[50, 20], [50, 70]])).toEqual([[255, 255, 255], [255, 0, 0]]);
  }, 30_000);

  test('markup without an address shows, and so does markup in it', async () => {
    await using view = await openApp();
    await view.evaluate(`(say({ op: 'html', navigation: 3, url: 'about:blank', html: '<title>Bare</title><iframe srcdoc="<script>webkit.messageHandlers.app.postMessage({ inner: 1 })</script>"></iframe>' }), event('finish', ({ navigation }) => navigation === 3))`);
    expect(await view.evaluate('message("inner")')).toEqual({ inner: 1 });
    expect(await view.evaluate('evaluate("document.title + location.href")')).toBe('Bareabout:blank');
  }, 30_000);

  test('the accessibility list follows what moves without a change of the document', async () => {
    await using view = await openApp('demo://page/second');
    const place = (y: number) => view.evaluate(`until(() => host.accessibility()[0]?.children.find(({ label, bounds }) => label === "Other page" && bounds.y > ${y})?.label)`);
    expect(await place(0)).toBe('Other page');
    await view.evaluate(`evaluate("document.head.append(document.createElement('style')); 1")`);
    await view.evaluate(`evaluate("document.styleSheets[0].insertRule('p { margin-top: 60px }'); 1")`);
    expect(await place(75)).toBe('Other page');
    await view.evaluate(`evaluate("document.querySelector('p').animate([{ transform: 'none' }, { transform: 'translateY(40px)' }], { duration: 1, fill: 'forwards' }); 1")`);
    expect(await place(115)).toBe('Other page');
  }, 30_000);

  inChrome('the wheel moves a finger over the app, which ends as no tap', async () => {
    await using view = await openApp('demo://page/second');
    for (const deltaY of [30, 10]) await view.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 150, y: 250, deltaX: 0, deltaY });
    // The app is twice as large here as its canvas.
    expect(await view.evaluate('until(() => wheeled.length === 4 && wheeled)')).toEqual([
      ['began', 300, 500], ['moved', 300, 440], ['moved', 300, 420], ['cancelled', 300, 420],
    ]);
  }, 30_000);

  inChrome('keys reach the app as HID usages and text, unless something else takes them', async () => {
    await using view = await openApp();
    await view.click(150, 280);
    for (const type of ['rawKeyDown', 'keyUp']) await view.cdp('Input.dispatchKeyEvent', { type, code: 'Backspace', key: 'Backspace' });
    await view.type('hi');
    expect(await view.evaluate('typed')).toEqual([[0, 0x2a], [1, 0x2a], 'hi']);
    await view.evaluate('document.querySelector("#other").focus()');
    await view.type('no');
    expect(await view.evaluate('[typed.length, document.querySelector("#other").value]')).toEqual([3, 'no']);
  }, 30_000);
});
