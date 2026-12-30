import path from 'node:path';

const SOURCES = path.join(import.meta.dir, '../src');

/**
 * What the app of the page answers for its schemes: by path for `demo:`, by scheme and slash for others.
 * It fails what is not there with an error of its own, and never ends an answer that is `endless`.
 */
export type Files = Record<string, [mime: string, text: string, policy?: string, more?: { headers?: Record<string, string>; endless?: boolean }]>;

/** Runs in the page: an app that is all protocol, with a canvas for its drawing. */
const pageOf = (files: Files) => `
import { WebViewHost } from ${JSON.stringify(path.join(SOURCES, 'web-view-host.ts'))};
import { WebViewStage } from ${JSON.stringify(path.join(SOURCES, 'web-view-stage.ts'))};
import { attachWheel } from ${JSON.stringify(path.join(SOURCES, 'wheel-scroll.ts'))};
import { attachHardwareKeys } from ${JSON.stringify(path.join(SOURCES, 'hardware-keys.ts'))};

const FILES = ${JSON.stringify(files)};
const settings = {
  view: 1, schemes: ['demo', 'demo-app'], handlers: ['app'], rules: [], persistent: false, proxied: false,
  scripts: [{ source: 'window.first = document.body === null; window.HOST_ORIGIN = ' + JSON.stringify(location.href), atEnd: false, mainOnly: true }],
};
let outbox = [];
const events = [];
const waiting = new Set();
const encode = (text) => btoa(text);
const say = (...messages) => {
  outbox.push(...messages.map((message) => ({ view: 1, ...message })));
  host.pump();
};
const app = {
  poll() {
    if (outbox.length === 0) return null;
    const batch = JSON.stringify(outbox);
    outbox = [];
    return batch;
  },
  deliver(text) {
    for (const event of JSON.parse(text)) {
      events.push(event);
      const answer = (value) => outbox.push({ view: 1, op: 'answer', request: event.request, value });
      if (event.event === 'schemeStart') {
        const url = new URL(event.url);
        const file = FILES[url.protocol === 'demo:' ? url.pathname : url.protocol + '/'];
        if (!file) {
          outbox.push({ view: 1, op: 'schemeEnd', task: event.task, error: 'No such feed', domain: 'Feed', code: 7 });
          continue;
        }
        const [mime, body, policy, more] = file;
        const headers = { 'Content-Type': mime, ...(policy ? { 'Content-Security-Policy': policy } : {}), ...more?.headers };
        outbox.push({ view: 1, op: 'schemeResponse', task: event.task, status: 200, mime, headers });
        outbox.push({ view: 1, op: 'schemeData', task: event.task, data: encode(body) });
        if (!more?.endless) outbox.push({ view: 1, op: 'schemeEnd', task: event.task });
      } else if (event.event === 'action') answer(!event.url.includes('refused'));
      else if (event.event === 'files') answer([{ name: 'a.txt', data: encode('picked') }]);
      else if (event.request) answer(true);
    }
    for (const check of [...waiting]) check();
  },
  wake() { for (const check of [...waiting]) check(); },
};

const canvas = document.querySelector('canvas');
const drawn = canvas.getContext('2d');
drawn.fillStyle = 'rgb(255, 255, 0)';
drawn.fillRect(0, 0, 200, 300);
let picture;
const makeHost = () => new WebViewHost({
  app, preview: 'test', colorScheme: 'light',
  makeStage: (ask) => {
    picture = ask;
    return new WebViewStage({ canvas, size: { width: 200, height: 300 }, compositor: { url: '/worker.js', baseUrl: location.href }, images: new Map(), picture: ask });
  },
});
let host = makeHost();
const until = (read) => new Promise((resolve) => {
  const check = () => {
    const value = read();
    if (!value) return;
    waiting.delete(check);
    resolve(value);
  };
  waiting.add(check);
  check();
});
const place = { x: 10, y: 20, width: 100, height: 200, clip: { x: 10, y: 20, width: 100, height: 150 }, alpha: 1, hidden: false, radius: 8, opaque: false, layer: 2 };
const event = (name, where = () => true, after = 0) => until(() => events.slice(after).find((one) => one.event === name && where(one)));
const message = (key) => event('message', ({ body }) => key in body).then(({ body }) => body);
const evaluate = async (source) => {
  const call = events.length + 1;
  say({ op: 'evaluate', call, source });
  const { value, error } = await event('evaluated', (one) => one.call === call);
  return error ?? value;
};
const typed = [];
const touches = [];
for (const name of ['pointerdown', 'pointerup', 'pointercancel']) {
  canvas.addEventListener(name, ({ offsetX, offsetY }) => { touches.push([name, offsetX, offsetY]); app.wake(); });
}
attachHardwareKeys(canvas, {
  key: (phase, usage) => { typed.push([phase, usage]); return usage === 0x2a; },
  insertText: (text) => typed.push(text),
  deleteBackward: () => typed.push('<'),
});
const wheeled = [];
attachWheel(canvas, () => ({ width: 400, height: 600 }), (...touch) => { wheeled.push(touch); app.wake(); });
Object.defineProperties(globalThis, { wheeled: { value: wheeled }, host: { get: () => host } });
Object.assign(globalThis, { say, events, event, message, evaluate, until, place, settings, typed, touches, canvas, ready: true });
globalThis.open = async (url = 'demo://page/') => {
  say({ op: 'create', ...settings }, { op: 'place', ...place }, { op: 'load', navigation: 1, url, method: 'GET', headers: {} });
  await event('finish');
};
/** Starts over with a host that knows nothing of the one before. */
globalThis.openAgain = async () => {
  events.length = 0;
  host.close();
  host = makeHost();
  await open('demo://page/');
};
globalThis.texts = () => until(() => {
  const nodes = host.accessibility()[0]?.children;
  return nodes?.length > 0 && nodes;
});
const node = (key, rect, children = [], style = { backgroundColor: 'red' }) => ({
  type: 'View', key, style, modelRect: rect, presentationRect: rect, children,
});
globalThis.cover = () => host.part(node('layer:1', { x: 0, y: 0, width: 200, height: 300 }, [
  node('layer:9', place.clip, [node('layer:2', place)], { overflow: 'hidden' }), node('layer:3', { x: 80, y: 40, width: 60, height: 40 }),
]));
globalThis.pictureOf = () => picture(1);
globalThis.capture = async () => {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve));
  const result = await new Promise((resolve) => {
    window.__OPENPEACH_ON_CAPTURE_RESULT__ = resolve;
    window.__OPENPEACH_ON_CAPTURE_RESULT__({ type: 'capture_png_result', requestId: '1', ok: true, blob });
  });
  const image = await createImageBitmap(result.blob);
  const copy = new OffscreenCanvas(image.width, image.height).getContext('2d');
  copy.drawImage(image, 0, 0);
  return (x, y) => [...copy.getImageData(x, y, 1, 1).data].slice(0, 3);
};
`;

/** Stands in for compositor-worker.js: draws green where the app's node above the page is. */
const WORKER = `
let context;
onmessage = async ({ data }) => {
  if (data.type === 'init') {
    if (data.transparent !== true) throw new Error('the canvas above a page has to be clear');
    context = data.canvas.getContext('2d');
    data.canvas.width = data.width;
    data.canvas.height = data.height;
  }
  if (data.type === 'render') {
    context.fillStyle = 'rgb(0, 200, 0)';
    context.fillRect(80, 40, 60, 40);
  }
  if (data.type === 'capture_png') {
    postMessage({ type: 'capture_png_result', requestId: data.requestId, ok: true, blob: await context.canvas.convertToBlob() });
  }
};`;

export interface WebViewApp extends AsyncDisposable {
  url: URL;
  /** Every request the server got: method, path and how the browser made it. */
  requests: string[];
  open(browser: Bun.WebView.ConstructorOptions, url?: string, settings?: { persistent?: boolean }): Promise<Bun.WebView>;
}

/** Serves a page that stands in for OpenPeach's, with an app that answers `files`. */
export async function serveWebViewApp(files: Files): Promise<WebViewApp> {
  const entry = path.join(import.meta.dir, 'web-views-page.ts');
  const bundle = await Bun.build({ entrypoints: [entry], files: { [entry]: pageOf(files) }, target: 'browser', format: 'esm' });
  const script = await bundle.outputs[0]!.text();
  const answers: Record<string, [string, string]> = {
    '/': ['text/html', '<!doctype html><title>Host page</title><body style="margin:0"><canvas width="200" height="300" style="display:block"></canvas><input id="other"><script type="module" src="page.js"></script>'],
    '/page.js': ['text/javascript', script],
    '/worker.js': ['text/javascript', WORKER],
    '/secret': ['text/plain', 'token'],
  };
  const requests: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      const { pathname } = new URL(request.url);
      requests.push([request.method, pathname, request.headers.get('sec-fetch-mode')].join(' '));
      const answer = answers[pathname];
      return answer ? new Response(answer[1], { headers: { 'Content-Type': answer[0] } }) : new Response(null, { status: 404 });
    },
  });
  return {
    url: server.url,
    requests,
    async open(browser, url = 'demo://page/', settings = {}) {
      const view = new Bun.WebView({ ...browser, width: 400, height: 400 });
      await view.navigate(server.url.href);
      await view.evaluate(`import("/page.js").then(() => Object.assign(settings, ${JSON.stringify(settings)}) && ready)`);
      await view.evaluate(`globalThis.open(${JSON.stringify(url)}).then(() => 1)`);
      return view;
    },
    [Symbol.asyncDispose]: () => server.stop(true),
  };
}
