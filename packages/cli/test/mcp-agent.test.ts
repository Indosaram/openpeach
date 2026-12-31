import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMcpServerController } from '../src/commands/mcp.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');

// Every test starts the CLI and some render through Skia, which takes longer than the default 5 s on
// a busy machine.
setDefaultTimeout(60_000);

function runCli(args: string[]) {
  return Bun.spawnSync(['bun', CLI_ENTRY, ...args], {
    cwd: REPO_ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

function isPngHeader(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength > 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  );
}

describe('CLI agent commands (describe, do, screenshot)', () => {
  test('describe prints compact deterministic tree and JSON output', () => {
    const compact = runCli(['describe', '--target', 'demo', '--device', 'iphone-17-pro']);
    const compactOut = Buffer.from(compact.stdout).toString('utf8');
    expect(compact.exitCode).toBe(0);
    expect(compactOut).toContain('OpenPeach Scene: counter-app');
    expect(compactOut).toContain('#btn-inc');
    expect(compactOut).toContain('Count: 0');
    expect(compactOut).toContain('[interactive]');

    const jsonProc = runCli(['describe', '--target', 'demo', '--json']);
    expect(jsonProc.exitCode).toBe(0);
    const parsed = JSON.parse(Buffer.from(jsonProc.stdout).toString('utf8'));
    expect(parsed.target).toBe('demo');
    expect(parsed.appName).toBe('counter-app');
    expect(parsed.device).toBe('iphone-17-pro');
    expect(parsed.nodeCount).toBeGreaterThan(5);
    expect(parsed.interactiveCount).toBeGreaterThanOrEqual(2);
    expect(parsed.tree).toBeTruthy();
  });

  test('do tap mutates counter-app state and prints diff', () => {
    const proc = runCli(['do', 'tap', 'btn-inc', '--target', 'demo', '--json']);
    expect(proc.exitCode).toBe(0);
    const result = JSON.parse(Buffer.from(proc.stdout).toString('utf8'));
    expect(result.action).toBe('tap');
    expect(result.target).toBe('btn-inc');
    expect(result.resolvedBy).toBe('testID');
    expect(result.stateChanged).toBe(true);
    expect(result.beforeHash).not.toBe(result.afterHash);

    const counterDiff = result.diff.changed.find(
      (c: { key: string; field: string }) => c.key === '#counter-value' && c.field === 'label'
    );
    expect(counterDiff).toBeTruthy();
    expect(counterDiff.before).toBe('Count: 0');
    expect(counterDiff.after).toBe('Count: 1');
  });

  test('screenshot writes a real PNG frame to disk', () => {
    const outPath = path.join(os.tmpdir(), `openpeach-agent-shot-${Date.now()}.png`);
    try {
      const proc = runCli(['screenshot', '--target', 'demo', '--out', outPath]);
      const stdout = Buffer.from(proc.stdout).toString('utf8');
      expect(proc.exitCode).toBe(0);
      expect(stdout).toContain(`SAVED ${outPath}`);
      expect(fs.existsSync(outPath)).toBe(true);
      const bytes = new Uint8Array(fs.readFileSync(outPath));
      expect(isPngHeader(bytes)).toBe(true);
      expect(bytes.byteLength).toBeGreaterThan(1000);
    } finally {
      if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
    }
  });
});

class McpStdioClient {
  private proc: ReturnType<typeof Bun.spawn>;
  private buffer = Buffer.alloc(0);
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private decoder = new TextDecoder();

  constructor(extraArgs: string[] = []) {
    this.proc = Bun.spawn(['bun', CLI_ENTRY, 'mcp', ...extraArgs], {
      cwd: REPO_ROOT,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    this.reader = (this.proc.stdout as ReadableStream<Uint8Array>).getReader();
  }

  sendRaw(data: string): void {
    (this.proc.stdin as import('bun').FileSink).write(data);
    (this.proc.stdin as import('bun').FileSink).flush();
  }

  async sendNewline(msg: Record<string, unknown>): Promise<void> {
    this.sendRaw(`${JSON.stringify(msg)}\n`);
  }

  async readLineJson(): Promise<any> {
    while (true) {
      const nlIdx = this.buffer.indexOf(0x0a);
      if (nlIdx !== -1) {
        const line = this.buffer.subarray(0, nlIdx).toString('utf8').trim();
        this.buffer = this.buffer.subarray(nlIdx + 1);
        if (line.length > 0) return JSON.parse(line);
        continue;
      }
      const { value, done } = await this.reader.read();
      if (done) {
        const tail = this.buffer.toString('utf8').trim();
        if (tail.length > 0) return JSON.parse(tail);
        throw new Error('MCP server closed stdout unexpectedly');
      }
      this.buffer = Buffer.concat([this.buffer, Buffer.from(value)]);
    }
  }

  async close(): Promise<number> {
    (this.proc.stdin as import('bun').FileSink).end();
    return await this.proc.exited;
  }
}

describe('MCP stdio server end-to-end', () => {
  test('supports initialize, tools/list, stateful openpeach_do -> describe -> screenshot, and clean shutdown', async () => {
    const client = new McpStdioClient(['--target', 'demo', '--device', 'iphone-17-pro']);

    // 1. initialize
    await client.sendNewline({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'mcp-agent-test', version: '1.0.0' },
      },
    });
    const initRes = await client.readLineJson();
    expect(initRes.id).toBe(1);
    expect(initRes.result.serverInfo.name).toBe('openpeach-mcp');
    expect(initRes.result.capabilities.tools).toBeDefined();

    // notification (no response expected)
    await client.sendNewline({ jsonrpc: '2.0', method: 'notifications/initialized' });

    // 2. tools/list (core openpeach_* tools + 1:1 CLI mirror tools)
    await client.sendNewline({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const listRes = await client.readLineJson();
    const toolNames = listRes.result.tools.map((t: { name: string }) => t.name);
    expect(toolNames.slice(0, 14)).toEqual([
      'openpeach_list_targets',
      'openpeach_describe',
      'openpeach_do',
      'openpeach_screenshot',
      'openpeach_reset',
      'openpeach_studio_status',
      'openpeach_studio_read',
      'openpeach_studio_edit',
      'openpeach_studio_screenshot',
      'openpeach_studio_tap',
      'openpeach_studio_undo',
      'openpeach_sim_command',
      'openpeach_test_maestro',
      'openpeach_compat',
    ]);
    expect(toolNames).toContain('describe');
    expect(toolNames).toContain('do');
    expect(toolNames).toContain('screenshot');
    expect(toolNames).toContain('config');

    // 3. initial describe (Count: 0)
    await client.sendNewline({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'openpeach_describe', arguments: {} },
    });
    const descBefore = await client.readLineJson();
    expect(descBefore.result.content[0].text).toContain('Count: 0');

    // 4. tap btn-inc (mutates live session state)
    await client.sendNewline({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'openpeach_do',
        arguments: { action: 'tap', target: 'btn-inc' },
      },
    });
    const tapRes = await client.readLineJson();
    expect(tapRes.result.content[0].text).toContain('changed=true');
    expect(tapRes.result.content[0].text).toContain('"Count: 0" -> "Count: 1"');

    // 5. describe again verifies state persisted across calls
    await client.sendNewline({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'openpeach_describe', arguments: {} },
    });
    const descAfter = await client.readLineJson();
    expect(descAfter.result.content[0].text).toContain('Count: 1');

    // 6. screenshot returns inline PNG image + metadata text
    await client.sendNewline({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'openpeach_screenshot', arguments: {} },
    });
    const shotRes = await client.readLineJson();
    const imgContent = shotRes.result.content.find((c: { type: string }) => c.type === 'image');
    expect(imgContent).toBeTruthy();
    expect(imgContent.mimeType).toBe('image/png');
    const pngBytes = new Uint8Array(Buffer.from(imgContent.data, 'base64'));
    expect(isPngHeader(pngBytes)).toBe(true);
    expect(pngBytes.byteLength).toBeGreaterThan(1000);

    // 7. reset returns state to Count: 0
    await client.sendNewline({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'openpeach_reset', arguments: {} },
    });
    const resetRes = await client.readLineJson();
    expect(resetRes.result.content[0].text).toContain('Count: 0');

    // 8. clean shutdown
    const exitCode = await client.close();
    expect(exitCode).toBe(0);
  });

  test('supports Content-Length LSP-style framing', async () => {
    const proc = Bun.spawn(['bun', CLI_ENTRY, 'mcp', '--target', 'demo'], {
      cwd: REPO_ROOT,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const payload = JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping' });
    const frame = `Content-Length: ${Buffer.byteLength(payload, 'utf8')}\r\n\r\n${payload}`;
    const stdin = proc.stdin as import('bun').FileSink;
    stdin.write(frame);
    stdin.flush();
    stdin.end();

    const stdoutText = await new Response(proc.stdout as ReadableStream<Uint8Array>).text();
    const exitCode = await proc.exited;
    expect(exitCode).toBe(0);
    expect(stdoutText).toContain('Content-Length:');
    const body = stdoutText.split('\r\n\r\n')[1];
    expect(body).toBeTruthy();
    const parsed = JSON.parse(body!);
    expect(parsed.id).toBe(99);
    expect(parsed.result).toEqual({});
  });
});

describe('MCP protocol', () => {
  function callTool(id: number, name: string, args: Record<string, unknown> = {}) {
    return { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } };
  }

  async function callText(controller: ReturnType<typeof createMcpServerController>, name: string, args = {}) {
    const response = (await controller.handleMessage(callTool(1, name, args))) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    return { isError: response.result.isError ?? false, text: response.result.content.at(-1)?.text ?? '' };
  }

  test('agrees on a protocol version it speaks', async () => {
    const controller = createMcpServerController();
    const negotiate = async (protocolVersion: string) => {
      const response = await controller.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion },
      });
      return (response as { result: { protocolVersion: string } }).result.protocolVersion;
    };
    expect(await negotiate('2024-11-05')).toBe('2024-11-05');
    expect(await negotiate('2025-06-18')).toBe('2025-06-18');
    expect(await negotiate('1999-01-01')).toBe('2025-11-25');
  });

  test('answers malformed requests and batches', async () => {
    const controller = createMcpServerController();
    const invalid = { jsonrpc: '2.0', id: null, error: { code: -32600 } };
    for (const message of [null, 7, 'ping', {}, { jsonrpc: '2.0', id: null, method: 'ping' }, []]) {
      expect(await controller.handleMessage(message)).toMatchObject(invalid);
    }
    const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
    const note = { jsonrpc: '2.0', method: 'notifications/initialized' };
    expect(await controller.handleMessage([ping, note, null])).toMatchObject([{ id: 1, result: {} }, invalid]);
    expect(await controller.handleMessage([note])).toBeNull();
  });

  test('checks tool names and arguments before running anything', async () => {
    const controller = createMcpServerController();
    expect(await controller.handleMessage(callTool(5, 'openpeach_nope'))).toMatchObject({
      id: 5,
      error: { code: -32602 },
    });
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['openpeach_do', { action: 'fly', target: 'x' }, 'arguments.action must be one of: tap, type, scroll'],
      ['openpeach_do', { action: 'tap' }, 'missing "target"'],
      ['openpeach_describe', { fromat: 'json' }, 'has no "fromat"'],
      ['openpeach_studio_tap', { x: 2, y: 0 }, 'arguments.x must be at most 1'],
      ['openpeach_studio_edit', { edits: [{ content: 'x' }] }, 'arguments.edits[0] is missing "path"'],
      ['openpeach_studio_edit', { edits: [] }, 'arguments.edits must not be empty'],
    ];
    for (const [name, args, message] of cases) {
      const { isError, text } = await callText(controller, name, args);
      expect(isError).toBe(true);
      expect(text).toContain(message);
    }
  });

  test('a failed reset keeps the session that was running', async () => {
    const controller = createMcpServerController({ target: 'demo' });
    await callText(controller, 'openpeach_do', { action: 'tap', target: 'btn-inc' });
    const failed = await callText(controller, 'openpeach_reset', { target: 'rn', project: '/nonexistent-project' });
    expect(failed.isError).toBe(true);
    const after = await callText(controller, 'openpeach_describe');
    expect(after).toMatchObject({ isError: false });
    expect(after.text).toContain('Count: 1');
  });

  test('refuses a project for a target that cannot open it', async () => {
    const controller = createMcpServerController({ target: 'swift', projectDir: REPO_ROOT });
    const { isError, text } = await callText(controller, 'openpeach_describe');
    expect(isError).toBe(true);
    expect(text).toContain('--target rn');
    expect(text).toContain('openpeach studio');
  });

  test('changes the app in a running Studio', async () => {
    const received: Array<{ route: string; body: unknown }> = [];
    const diagnostics = [{ file: 'App.swift', line: 2, column: 1, message: 'expected expression' }];
    const studio = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        const route = `${req.method} ${new URL(req.url).pathname.replace('/api/studio/', '')}`;
        if (route === 'GET status') return Response.json({ ok: true, studioMode: true, access: 'full' });
        if (route === 'GET file') return Response.json({ ok: true, path: 'App.swift', content: 'let a = 1', hash: 'h' });
        const body = (await req.json()) as { edits?: Array<{ content?: string }> };
        received.push({ route, body });
        if (route === 'POST preview') {
          return Response.json({ ok: true, version: 4, texts: ['1000 pts'], pngBase64: 'aW1n', mimeType: 'image/png' });
        }
        if (body.edits?.[0]?.content === 'broken') {
          return Response.json(
            { ok: false, code: 'build_failed', error: 'failed', diagnostics, rolledBack: true },
            { status: 422 }
          );
        }
        return Response.json({
          ok: true,
          activityId: 'a1',
          editStats: [{ path: 'App.swift', added: 1, removed: 1 }],
          build: { status: 'ok', version: 5 },
        });
      },
    });
    try {
      const controller = createMcpServerController({ studioUrl: `http://127.0.0.1:${studio.port}` });
      expect(await callText(controller, 'openpeach_studio_read', { path: 'App.swift' })).toEqual({
        isError: false,
        text: 'let a = 1',
      });
      const edits = [{ path: 'App.swift', oldText: '1', newText: '2' }];
      const edited = await callText(controller, 'openpeach_studio_edit', { edits, label: 'Two' });
      expect(edited.isError).toBe(false);
      expect(edited.text).toContain('version 5');
      const failed = await callText(controller, 'openpeach_studio_edit', {
        edits: [{ path: 'App.swift', content: 'broken' }],
      });
      expect(failed.isError).toBe(true);
      expect(failed.text).toContain('App.swift:2:1: expected expression');
      const tapped = await controller.handleMessage(callTool(9, 'openpeach_studio_tap', { x: 0.5, y: 0.25 }));
      expect(tapped).toMatchObject({
        id: 9,
        result: { content: [{ type: 'image', data: 'aW1n', mimeType: 'image/png' }, { type: 'text' }] },
      });
      expect(received[0]).toMatchObject({ route: 'POST edit', body: { source: 'mcp', label: 'Two', edits } });
      expect(received.at(-1)).toEqual({ route: 'POST preview', body: { action: 'tap', x: 0.5, y: 0.25 } });
    } finally {
      await studio.stop(true);
    }
  });

  test('answers a ping while a tool call is running', async () => {
    const asked = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const studio = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch() {
        asked.resolve();
        await gate.promise;
        return Response.json({ ok: true, studioMode: true, access: 'full', content: 'text' });
      },
    });
    const client = new McpStdioClient(['--studio', `http://127.0.0.1:${studio.port}`]);
    try {
      await client.sendNewline(callTool(1, 'openpeach_studio_read', { path: 'App.swift' }));
      await asked.promise;
      await client.sendNewline({ jsonrpc: '2.0', id: 2, method: 'ping' });
      expect(await client.readLineJson()).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
      gate.resolve();
      expect(await client.readLineJson()).toMatchObject({ id: 1, result: { content: [{ text: 'text' }] } });
    } finally {
      gate.resolve();
      expect(await client.close()).toBe(0);
      await studio.stop(true);
    }
  });

  test('keeps what the app prints out of the protocol stream', async () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-mcp-rn-'));
    fs.writeFileSync(
      path.join(projectDir, 'package.json'),
      JSON.stringify({ name: 'noisy', main: 'index.js', dependencies: { 'react-native': '*', react: '*' } })
    );
    fs.writeFileSync(
      path.join(projectDir, 'index.js'),
      [
        "import React from 'react';",
        "import { AppRegistry, Text } from 'react-native';",
        "console.log('noise from the app');",
        "AppRegistry.registerComponent('noisy', () => () => React.createElement(Text, null, 'Hello'));",
      ].join('\n')
    );
    const client = new McpStdioClient(['--target', 'rn', '--project', projectDir]);
    try {
      await client.sendNewline(callTool(1, 'openpeach_describe'));
      const response = await client.readLineJson();
      expect(response.id).toBe(1);
      expect(response.result.content[0].text).toContain('Hello');
    } finally {
      await client.close();
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
  });
});
