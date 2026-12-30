import { afterAll, expect, test } from 'bun:test';
import { findChromium } from '../src/chromium.ts';
import { renderStagePage } from '../src/stage-page.ts';

/** One red pixel. */
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const chromium = findChromium();

/** Stands in for the adapter: one stream of events and the inputs the page sent. */
class Stage {
  readonly inputs: unknown[] = [];
  private streams = new Set<ReadableStreamDefaultController<string>>();
  private waiting = new Set<() => void>();
  private server: ReturnType<typeof Bun.serve> | null = null;
  starting = false;

  listen(port: number): number {
    this.server = Bun.serve({
      port, hostname: '127.0.0.1', idleTimeout: 0,
      fetch: async (request) => {
        const { pathname } = new URL(request.url);
        if (pathname === '/stage/index.html') return new Response(renderStagePage('/stage'), { headers: { 'Content-Type': 'text/html' } });
        if (pathname === '/stage/frame.png') return new Response(PIXEL);
        if (pathname === '/stage/events') {
          if (this.starting) {
            this.starting = false;
            return new Response('Not yet', { status: 404 });
          }
          const stream = new ReadableStream<string>({
            start: (controller) => {
              this.streams.add(controller);
              this.wake();
            },
          });
          return new Response(stream.pipeThrough(new TextEncoderStream()), { headers: { 'Content-Type': 'text/event-stream' } });
        }
        this.inputs.push(pathname === '/stage/input' ? await request.json() : pathname);
        this.wake();
        return Response.json({});
      },
    });
    return this.server.port ?? 0;
  }

  async stop(): Promise<void> {
    this.streams.clear();
    await this.server?.stop(true);
  }

  async until(check: () => boolean): Promise<void> {
    while (!check()) await new Promise<void>((resolve) => this.waiting.add(resolve));
  }

  connected(): Promise<void> {
    return this.until(() => this.streams.size > 0);
  }

  send(event: string, data: unknown): void {
    for (const stream of this.streams) stream.enqueue(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  private wake(): void {
    for (const resolve of this.waiting) resolve();
    this.waiting.clear();
  }
}

const stage = new Stage();
afterAll(() => stage.stop());

test.skipIf(!chromium)('an open page follows a server that started again, and sends an input method\'s words and pasted text', async () => {
  const port = stage.listen(0);
  await using view = new Bun.WebView({ backend: { type: 'chrome', path: chromium ?? '' }, width: 200, height: 400 });
  await view.navigate(`http://127.0.0.1:${port}/stage/index.html`);
  const shown = (text: string) => view.evaluate(`new Promise((resolve) => {
    const nodes = document.getElementById('nodes');
    const look = () => nodes.textContent === ${JSON.stringify(text)} && resolve(true);
    new MutationObserver(look).observe(nodes, { childList: true });
    look();
  })`);
  const frame = (sequence: number, text: string) => ({ sequence, width: 200, height: 400, nodes: [{ x: 0, y: 0, width: 50, height: 20, role: 'text', text }] });
  await stage.connected();
  stage.send('frame', frame(90, 'before'));
  expect(await shown('before')).toBe(true);

  // The first answer of the new server isn't a stream, as while it still starts. Its frames count from one again.
  await stage.stop();
  stage.starting = true;
  stage.listen(port);
  await stage.connected();
  stage.send('frame', frame(1, 'after'));
  expect(await shown('after')).toBe(true);

  await view.click('#screen');
  const compose = async (text: string) => view.cdp('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  await compose('\u314e');
  await compose('\ud55c');
  await view.cdp('Input.insertText', { text: '\ud55c' });
  await view.evaluate(`(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'pasted');
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  })()`);
  const words = () => stage.inputs.filter((input): input is { cmd: string; text: string } => typeof input === 'object' && input !== null && 'text' in input);
  await stage.until(() => words().filter(({ cmd }) => cmd === 'type').length >= 2);
  expect(words().at(0)).toEqual({ cmd: 'compose', text: '\u314e' });
  expect(words().filter(({ cmd }) => cmd === 'type')).toEqual([{ cmd: 'type', text: '\ud55c' }, { cmd: 'type', text: 'pasted' }]);

  // An app that ended says why and can be opened again.
  stage.send('failure', { error: 'boom', canOpen: true });
  await view.evaluate(`new Promise((resolve) => {
    const failure = document.getElementById('failure');
    const look = () => !failure.hidden && resolve(true);
    new MutationObserver(look).observe(failure, { attributes: true });
    look();
  })`);
  expect(await view.evaluate("document.getElementById('failure').innerText")).toContain('boom');
  await view.click('#failure button');
  await stage.until(() => stage.inputs.includes('/stage/open'));
}, 60_000);
