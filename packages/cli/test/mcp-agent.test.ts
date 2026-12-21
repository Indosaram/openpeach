import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CLI_ENTRY = path.join(REPO_ROOT, 'packages/cli/src/cli.ts');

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

    // 2. tools/list
    await client.sendNewline({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const listRes = await client.readLineJson();
    const toolNames = listRes.result.tools.map((t: { name: string }) => t.name);
    expect(toolNames).toEqual([
      'openpeach_list_targets',
      'openpeach_describe',
      'openpeach_do',
      'openpeach_screenshot',
      'openpeach_reset',
    ]);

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
