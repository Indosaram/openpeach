import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CModuleLaunch } from '../../core/src/c-module-bridge.ts';
import type { CModuleHostProgram } from '../../core/src/c-module-library.ts';
import { cModuleEndpoint } from '../../web/src/c-module-launch.ts';
import { CModuleEndpoint, withCModuleSockets } from '../src/c-module-endpoint.ts';
import { freeLoopbackPort } from './loopback-port.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-c-endpoint-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

/** Stands in for a library: says who it is on its log and lives until its input ends. */
function program(name: string): CModuleHostProgram {
  const containerDir = path.join(root, name);
  fs.mkdirSync(containerDir, { recursive: true });
  const executablePath = path.join(root, `${name}.sh`);
  fs.writeFileSync(executablePath, '#!/bin/sh\nexec cat > /dev/null\n', { mode: 0o755 });
  return { executablePath, containerDir };
}

/** An address of this computer that other computers reach it at. */
const lanAddress = Object.values(os.networkInterfaces())
  .flat()
  .find((entry) => entry?.family === 'IPv4' && !entry.internal)?.address;

let endpoint: CModuleEndpoint;
let server: ReturnType<typeof serveEndpoint>;
let origin: string;
let sockets: WebSocket[] = [];
let token: string;

/** A server that has sockets of its own too, which echo. */
const serveEndpoint = (hostname: string, port: number) =>
  Bun.serve({
    hostname,
    port,
    fetch: async (req, server) => {
      if (new URL(req.url).pathname === '/ws') return void server.upgrade(req, { data: { name: 'own' } });
      return (await endpoint.handle(req, server)) ?? new Response(endpoint.pageToken(req, server));
    },
    websocket: withCModuleSockets<{ name: string }>({
      message: (socket, message) => void socket.send(`${socket.data.name} ${message}`),
    }),
  });

async function listen(hostname: string) {
  endpoint = new CModuleEndpoint();
  endpoint.serve(program('first'));
  server = serveEndpoint(hostname, await freeLoopbackPort());
  origin = `http://127.0.0.1:${server.port}`;
  token = await (await fetch(origin)).text();
}

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  endpoint.close();
  await server.stop(true);
});

interface Attempt {
  base?: string;
  token?: string;
  headers?: Record<string, string>;
}

function open({ base = origin, token: used = token, headers }: Attempt = {}): Promise<Response> {
  return fetch(`${base}${cModuleEndpoint(used)}/open`, { method: 'POST', headers: { Origin: base, ...headers } });
}

const eventsPath = (launch: string, used = token) => `${cModuleEndpoint(used)}/events?launch=${launch}`;

/** What the server says about the launch. The library starts when the page connects to its events. */
async function launchOf(response: Response): Promise<CModuleLaunch> {
  expect(response.status).toBe(200);
  return JSON.parse(new TextDecoder().decode((await response.bytes()).subarray(8))) as CModuleLaunch;
}

async function launched(response: Response) {
  const launch = await launchOf(response);
  // Bun's own constructor, which the DOM's types hide, sends headers.
  const options: Bun.WebSocketOptions = { headers: { Origin: origin } };
  const socket: WebSocket = Reflect.construct(WebSocket, [`${origin.replace('http', 'ws')}${eventsPath(launch.launch)}`, options]);
  sockets.push(socket);
  const closed = new Promise<string>((resolve) => (socket.onclose = ({ reason }) => resolve(reason)));
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  return { closed, launch };
}

/** What the server answers a WebSocket handshake. */
async function handshake(url: string, headers: Record<string, string>): Promise<number> {
  const controller = new AbortController();
  const { status } = await fetch(url, {
    headers: {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
      ...headers,
    },
    signal: controller.signal,
  });
  controller.abort();
  return status;
}

// The defaults of `run` and `studio`, and every IPv6 address, where IPv4 peers have a mapped address.
describe.each(['127.0.0.1', '0.0.0.0', '::'])('the C module endpoint of a server bound to %s', (hostname) => {
  beforeEach(() => listen(hostname));

  test('launches the library for the page it served on this computer', async () => {
    const { launch } = await launched(await open());
    expect(launch.homeDirectory).toBe(path.join(root, 'first'));
  });

  test.skipIf(!lanAddress || hostname === '127.0.0.1')('refuses a request that did not arrive on the loopback address', async () => {
    const base = `http://${lanAddress}:${server.port}`;
    expect((await open({ base })).status).toBe(403);
    // Naming a loopback host doesn't make it one.
    expect((await open({ base, headers: { Host: `127.0.0.1:${server.port}`, Origin: origin } })).status).toBe(403);
    expect(await (await fetch(base)).text()).toBe('');
  });

  test.each([
    ['CF-Connecting-IP', '203.0.113.1'],
    ['Cf-Ray', '230b030023ae2822-SJC'],
    ['CDN-Loop', 'cloudflare'],
    ['X-Forwarded-For', '203.0.113.1'],
    ['X-Forwarded-Host', 'example.ngrok.app'],
    ['X-Forwarded-Proto', 'https'],
    ['Tailscale-Funnel-Request', '?1'],
    ['Tailscale-User-Login', 'someone@example.com'],
    ['Forwarded', 'for=203.0.113.1'],
    ['Via', '1.1 proxy'],
  ])('refuses a request with the tunnel header %s', async (name, value) => {
    expect((await open({ headers: { [name]: value } })).status).toBe(403);
    expect(await (await fetch(origin, { headers: { [name]: value } })).text()).toBe('');
  });

  test('refuses a foreign Origin and a foreign Host', async () => {
    const port = server.port;
    expect((await open({ headers: { Origin: 'http://elsewhere.example' } })).status).toBe(403);
    // Another server on this computer is another origin.
    expect((await open({ headers: { Origin: 'http://127.0.0.1:1' } })).status).toBe(403);
    // A sandboxed frame.
    expect((await open({ headers: { Origin: 'null' } })).status).toBe(403);
    const rebound = { Host: `elsewhere.example:${port}`, Origin: `http://elsewhere.example:${port}` };
    expect((await open({ headers: rebound })).status).toBe(403);
    expect(await (await fetch(origin, { headers: rebound })).text()).toBe('');
  });

  test('refuses a local program that sends no Origin, even with the token', async () => {
    const { launch } = await launched(await open());
    for (const action of ['open', `exchange?launch=${launch.launch}`]) {
      expect((await fetch(`${origin}${cModuleEndpoint(token)}/${action}`, { method: 'POST' })).status).toBe(403);
    }
  });

  test('refuses a missing or wrong token, for calls as well', async () => {
    expect((await open({ token: '0'.repeat(token.length) })).status).toBe(403);
    const { launch } = await launched(await open());
    const bare = (action: string) => fetch(`${origin}/api/c-modules/${action}`, { method: 'POST', headers: { Origin: origin } });
    expect((await bare('open')).status).toBe(403);
    expect((await bare(`exchange?launch=${launch.launch}`)).status).toBe(403);
    expect((await bare(`exchange/exchange?launch=${launch.launch}`)).status).toBe(403);
  });

  test('lets only that page connect the socket that starts the library', async () => {
    const { launch } = await launchOf(await open());
    const port = server.port;
    const rebound = { Host: `elsewhere.example:${port}`, Origin: `http://elsewhere.example:${port}` };
    const url = `${origin}${eventsPath(launch)}`;
    const refused: Array<Record<string, string>> = [
      {},
      { Origin: 'http://elsewhere.example' },
      rebound,
      { Origin: origin, Via: '1.1 proxy' },
    ];
    for (const headers of refused) {
      expect(await handshake(url, headers)).toBe(403);
    }
    expect(await handshake(`${origin}${eventsPath(launch, '0'.repeat(token.length))}`, { Origin: origin })).toBe(403);
    if (lanAddress && hostname !== '127.0.0.1') {
      const lan = `http://${lanAddress}:${port}`;
      expect(await handshake(`${lan}${eventsPath(launch)}`, { Origin: lan })).toBe(403);
    }
    // None of them used up the launch.
    expect(await handshake(url, { Origin: origin })).toBe(101);
    expect(await handshake(url, { Origin: origin })).toBe(400);
  });

  test('leaves the sockets of the server itself to it', async () => {
    const socket = new WebSocket(`${origin.replace('http', 'ws')}/ws`);
    sockets.push(socket);
    const answer = new Promise((resolve, reject) => {
      socket.onmessage = ({ data }) => resolve(data);
      socket.onerror = reject;
    });
    socket.onopen = () => socket.send('hello');
    expect(await answer).toBe('own hello');
  });

  test('every server run has a token of its own', () => {
    const local = new Request(origin, { headers: { Host: `127.0.0.1:${server.port}` } });
    const here = { port: server.port, requestIP: () => ({ address: '127.0.0.1', family: 'IPv4' as const, port: 1 }), timeout() {}, upgrade: () => false };
    const other = new CModuleEndpoint().pageToken(local, here);
    expect(other).toMatch(/^[0-9a-f]{64}$/);
    expect(other).not.toBe(token);
  });

  test('a rebuild ends the running library and the next launch gets the new one', async () => {
    const before = await launched(await open());
    endpoint.serve(program('second'));
    expect(await before.closed).toContain('dev server ended it');
    const after = await launched(await open());
    expect(after.launch.homeDirectory).toBe(path.join(root, 'second'));

    endpoint.serve(null);
    expect(await after.closed).toContain('dev server ended it');
    expect(endpoint.isHosting).toBe(false);
    expect((await open()).status).toBe(404);
  });
});
