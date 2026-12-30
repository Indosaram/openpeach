import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';

interface FakeSocket {
  readyState: number;
  binaryType: string;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

describe('Dashboard connectWebSocket stale-socket invariants', () => {
  test('stale socket onclose must not clobber active connected WS pill or schedule reconnect', () => {
    const htmlPath = path.resolve(import.meta.dir, '../public/index.html');
    const html = fs.readFileSync(htmlPath, 'utf8');

    const startMarker = 'let wsReconnectTimer = null;';
    const endMarker = 'socket.onmessage = (ev) => {';
    const startIdx = html.indexOf(startMarker);
    const endIdx = html.indexOf(endMarker, startIdx);
    expect(startIdx).toBeGreaterThan(-1);
    expect(endIdx).toBeGreaterThan(startIdx);

    const snippet = html.slice(startIdx, endIdx) + '};';
    const createdSockets: FakeSocket[] = [];
    const scheduledTimers: Array<() => void> = [];
    const wsPill = { textContent: '', className: '' };

    class MockWebSocket implements FakeSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = MockWebSocket.CONNECTING;
      binaryType = '';
      onopen: (() => void) | null = null;
      onclose: (() => void) | null = null;
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      constructor(_url: string) {
        createdSockets.push(this);
      }
    }

    const harness = new Function(
      'IS_STATIC_MODE',
      'document',
      'WebSocket',
      'location',
      'nativeBuildStudio',
      'setTimeout',
      'clearTimeout',
      'studioAccess',
      'onStreamOpened',
      'onStreamClosed',
      `let ws = null;\n${snippet}\nreturn { connectWebSocket, getWs: () => ws };`,
    );

    const { connectWebSocket } = harness(
      false,
      { getElementById: (id: string) => (id === 'pill-ws' ? wsPill : null) },
      MockWebSocket,
      { protocol: 'http:', host: '127.0.0.1:4200' },
      null,
      (fn: () => void) => {
        scheduledTimers.push(fn);
        return scheduledTimers.length;
      },
      () => {},
      { socketPath: (socketPath: string) => socketPath },
      () => {},
      () => {},
    ) as { connectWebSocket: () => void; getWs: () => FakeSocket | null };

    // Socket 1 starts closing, then Socket 2 connects and opens
    connectWebSocket();
    const sock1 = createdSockets[0]!;
    sock1.readyState = MockWebSocket.CLOSING;

    connectWebSocket();
    const sock2 = createdSockets[1]!;
    sock2.readyState = MockWebSocket.OPEN;
    sock2.onopen?.();
    expect(wsPill.textContent).toBe('WS: Connected');
    expect(scheduledTimers.length).toBe(0);

    // Late onclose fires on stale Socket 1 -> must be ignored!
    sock1.readyState = MockWebSocket.CLOSED;
    sock1.onclose?.();

    expect(wsPill.textContent).toBe('WS: Connected');
    expect(wsPill.className).toBe('pill ws-ok');
    expect(scheduledTimers.length).toBe(0);
  });
});
