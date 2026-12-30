import { describe, expect, test } from 'bun:test';
import { createMcpStdinFramer, type FramingMode } from '../src/commands/mcp.ts';

interface CapturedMessage {
  rawJson: string;
  mode: FramingMode;
}

function makeContentLengthFrame(body: string, sep: '\r\n\r\n' | '\n\n' = '\r\n\r\n'): Buffer {
  const byteLen = Buffer.byteLength(body, 'utf8');
  return Buffer.from(`Content-Length: ${byteLen}${sep}${body}`, 'utf8');
}

describe('createMcpStdinFramer', () => {
  test('parses Content-Length headers and body split across 1-byte chunks', () => {
    const received: CapturedMessage[] = [];
    const framer = createMcpStdinFramer((rawJson, mode) => received.push({ rawJson, mode }));

    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
    const frame = makeContentLengthFrame(body, '\r\n\r\n');

    for (let i = 0; i < frame.length; i++) {
      framer.push(frame.subarray(i, i + 1));
    }
    framer.end();

    expect(received).toEqual([{ rawJson: body, mode: 'content-length' }]);
  });

  test('handles \\r\\n\\r\\n and \\n\\n header separators split right across chunk boundaries', () => {
    const received: CapturedMessage[] = [];
    const framer = createMcpStdinFramer((rawJson, mode) => received.push({ rawJson, mode }));

    const body1 = '{"id":1}';
    const body2 = '{"id":2}';

    // Split \r\n\r\n right between \r\n\r and \n
    framer.push(`Content-Length: ${Buffer.byteLength(body1)}\r\n\r`);
    framer.push(`\n${body1}`);

    // Split \n\n right between \n and \n
    framer.push(`Content-Length: ${Buffer.byteLength(body2)}\n`);
    framer.push(`\n${body2}`);
    framer.end();

    expect(received).toEqual([
      { rawJson: body1, mode: 'content-length' },
      { rawJson: body2, mode: 'content-length' },
    ]);
  });

  test('handles Content-Length with additional headers and case-insensitive header name', () => {
    const received: CapturedMessage[] = [];
    const framer = createMcpStdinFramer((rawJson, mode) => received.push({ rawJson, mode }));

    const body = '{"jsonrpc":"2.0","id":7,"method":"tools/list"}';
    const raw =
      `content-length: ${Buffer.byteLength(body)}\r\n` +
      `Content-Type: application/vscode-jsonrpc; charset=utf-8\r\n\r\n` +
      body;
    framer.push(raw.slice(0, 28));
    framer.push(raw.slice(28, 60));
    framer.push(raw.slice(60));
    framer.end();

    expect(received).toEqual([{ rawJson: body, mode: 'content-length' }]);
  });

  test('handles multi-message single-chunk bursts (Content-Length and mixed separators)', () => {
    const received: CapturedMessage[] = [];
    const framer = createMcpStdinFramer((rawJson, mode) => received.push({ rawJson, mode }));

    const m1 = '{"id":1,"method":"ping"}';
    const m2 = '{"id":2,"method":"tools/list"}';
    const m3 = '{"id":3,"method":"initialize"}';

    const burst = Buffer.concat([
      Buffer.from('\r\n\r\n'),
      makeContentLengthFrame(m1, '\n\n'),
      makeContentLengthFrame(m2, '\r\n\r\n'),
      Buffer.from('\r\n'),
      makeContentLengthFrame(m3, '\r\n\r\n'),
    ]);

    framer.push(burst);
    framer.end();

    expect(received).toEqual([
      { rawJson: m1, mode: 'content-length' },
      { rawJson: m2, mode: 'content-length' },
      { rawJson: m3, mode: 'content-length' },
    ]);
  });

  test('uses UTF-8 byte length (not char length) and preserves split multi-byte characters', () => {
    const received: CapturedMessage[] = [];
    const framer = createMcpStdinFramer((rawJson, mode) => received.push({ rawJson, mode }));

    const payload = {
      jsonrpc: '2.0',
      id: 42,
      params: { text: '안녕하세요 🍑 OpenPeach — café naïve 日本語' },
    };
    const body = JSON.stringify(payload);
    expect(Buffer.byteLength(body, 'utf8')).toBeGreaterThan(body.length);

    const frame = makeContentLengthFrame(body);
    // Slice in 5-byte chunks so multi-byte UTF-8 sequences are split across chunk boundaries
    for (let i = 0; i < frame.length; i += 5) {
      framer.push(frame.subarray(i, Math.min(i + 5, frame.length)));
    }
    framer.end();

    expect(received).toHaveLength(1);
    expect(received[0]!.mode).toBe('content-length');
    expect(JSON.parse(received[0]!.rawJson)).toEqual(payload);
  });

  test('handles newline-delimited mode with multi-chunk lines, bursts, and EOF flush', () => {
    const received: CapturedMessage[] = [];
    const framer = createMcpStdinFramer((rawJson, mode) => received.push({ rawJson, mode }));

    framer.push('{"jsonrpc":"2.0","id":1,');
    framer.push('"method":"ping"}\n{"jsonrpc":"2.0","id":2,"method":"tools/list"}\r\n');
    framer.push('\n\r\n');
    // Trailing line without final newline flushed on end()
    framer.push('{"jsonrpc":"2.0","id":3,');
    framer.push('"method":"ping"}');
    framer.end();

    expect(received).toEqual([
      { rawJson: '{"jsonrpc":"2.0","id":1,"method":"ping"}', mode: 'newline' },
      { rawJson: '{"jsonrpc":"2.0","id":2,"method":"tools/list"}', mode: 'newline' },
      { rawJson: '{"jsonrpc":"2.0","id":3,"method":"ping"}', mode: 'newline' },
    ]);
  });

  test('ignores empty Buffer and empty string chunks interspersed with data', () => {
    const received: CapturedMessage[] = [];
    const framer = createMcpStdinFramer((rawJson, mode) => received.push({ rawJson, mode }));

    const body = '{"id":9}';
    const frame = makeContentLengthFrame(body);

    framer.push(Buffer.alloc(0));
    framer.push('');
    framer.push(frame.subarray(0, 10));
    framer.push(Buffer.alloc(0));
    framer.push(frame.subarray(10, 22));
    framer.push('');
    framer.push(frame.subarray(22));
    framer.push(Buffer.alloc(0));
    framer.end();

    expect(received).toEqual([{ rawJson: body, mode: 'content-length' }]);
  });

  test('skips malformed non-numeric Content-Length header and recovers on next frame', () => {
    const received: CapturedMessage[] = [];
    const framer = createMcpStdinFramer((rawJson, mode) => received.push({ rawJson, mode }));

    const validBody = '{"id":10,"ok":true}';
    framer.push(`Content-Length: not-a-number\r\n\r\n`);
    framer.push(makeContentLengthFrame(validBody));
    framer.end();

    expect(received).toEqual([{ rawJson: validBody, mode: 'content-length' }]);
  });

  test('discards incomplete Content-Length frame or header cleanly on abrupt EOF', () => {
    const received1: CapturedMessage[] = [];
    const framer1 = createMcpStdinFramer((rawJson, mode) => received1.push({ rawJson, mode }));
    framer1.push('Content-Length: 500\r\n\r\n{"partial":true');
    framer1.end();
    expect(received1).toEqual([]);

    const received2: CapturedMessage[] = [];
    const framer2 = createMcpStdinFramer((rawJson, mode) => received2.push({ rawJson, mode }));
    framer2.push('Content-Length: 50');
    framer2.end();
    expect(received2).toEqual([]);
  });

  test('handles 4 MB and 16 MB Content-Length payloads in 4 KB chunks in linear time', () => {
    for (const targetBytes of [4 * 1024 * 1024, 16 * 1024 * 1024]) {
      const received: CapturedMessage[] = [];
      const framer = createMcpStdinFramer((rawJson, mode) => received.push({ rawJson, mode }));

      const prefix = '{"jsonrpc":"2.0","id":1,"params":{"blob":"';
      const suffix = '"}}';
      const padLen = targetBytes - prefix.length - suffix.length;
      const body = `${prefix}${'a'.repeat(padLen)}${suffix}`;
      const frame = makeContentLengthFrame(body);

      const chunkSize = 4096;
      const start = performance.now();
      for (let i = 0; i < frame.length; i += chunkSize) {
        framer.push(frame.subarray(i, Math.min(i + chunkSize, frame.length)));
      }
      framer.end();
      const elapsedMs = performance.now() - start;

      expect(received).toHaveLength(1);
      expect(received[0]!.mode).toBe('content-length');
      expect(received[0]!.rawJson.length).toBe(body.length);
      expect(received[0]!.rawJson.startsWith(prefix)).toBe(true);
      expect(received[0]!.rawJson.endsWith(suffix)).toBe(true);
      // Even on a busy CI runner, O(N) 16 MB framing should stay well under 250 ms (was ~1000+ ms O(N^2))
      expect(elapsedMs).toBeLessThan(250);
    }
  });
});
