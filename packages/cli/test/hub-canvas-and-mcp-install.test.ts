import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildHubCanvasHtml,
  startHubServer,
} from '../src/commands/hub.ts';
import { installOpenPeachMcpConfig } from '../src/commands/mcp.ts';

const MAX_TARBALL_BYTES = Math.floor(6.0 * 1024 * 1024);

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Track 4: Hub Live /canvas App, Official Docker/Compose, Tarball Diet & openpeach mcp install', () => {
  test('GET /canvas and GET /canvas-app.js serve offline-ready interactive canvas UI with XSS-safe rendering', async () => {
    const dataDir = makeTempDir('openpeach-hub-canvas-');
    const hub = startHubServer({ port: 0, dataDir, secret: 'canvas-test-secret' });

    try {
      // Seed live hub resources for hydration endpoints
      await fetch(`${hub.baseUrl}/api/v1/previews`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: '<img src=x onerror=alert(1)> Preview',
          project: 'demo-app',
          author: 'tester',
          device: 'iphone-17-pro',
        }),
      });
      await fetch(`${hub.baseUrl}/api/v1/builds`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project: 'demo-app', platform: 'ios', status: 'ready' }),
      });
      await fetch(`${hub.baseUrl}/api/v1/test-runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          project: 'demo-app',
          suite: 'smoke',
          status: 'passed',
          passedCount: 3,
          failedCount: 0,
        }),
      });

      const canvasRes = await fetch(`${hub.baseUrl}/canvas`);
      expect(canvasRes.status).toBe(200);
      expect(canvasRes.headers.get('content-type')).toContain('text/html');
      const html = await canvasRes.text();
      expect(html).toContain('id="openpeach-canvas-root"');
      // Always emits empty data-hub-url so /canvas-app.js uses same-origin window.location.origin
      expect(html).toContain('data-hub-url=""');
      expect(html).toContain('<script src="/canvas-app.js" defer></script>');
      // Zero external CDN dependencies
      expect(html).not.toMatch(/https?:\/\/(cdn\.|unpkg\.com|cdn\.jsdelivr\.net|fonts\.googleapis\.com)/i);

      // Cross-origin CSRF POST & text/plain simple-request POST must be rejected
      const csrfRes = await fetch(`${hub.baseUrl}/connect`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://evil.example',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(csrfRes.status).toBe(403);

      const textPlainRes = await fetch(`${hub.baseUrl}/connect`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(textPlainRes.status).toBe(415);

      // Malformed percent-encoding in simId returns 400 (not 500 URIError)
      const badUriRes = await fetch(`${hub.baseUrl}/api/v1/sims/%E0%A4%A/verify?token=abc`);
      expect(badUriRes.status).toBe(400);

      // HTML attribute escaping prevents XSS in hub URL injection
      const xssHtml = buildHubCanvasHtml('http://127.0.0.1:4400/"><script>alert(1)</script>');
      expect(xssHtml).not.toContain('"><script>alert(1)</script>');
      expect(xssHtml).toContain('&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;');

      const appJsRes = await fetch(`${hub.baseUrl}/canvas-app.js`);
      expect(appJsRes.status).toBe(200);
      expect(appJsRes.headers.get('content-type')).toContain('application/javascript');
      const js = await appJsRes.text();

      // Valid JavaScript syntax check
      expect(() => new Function(js)).not.toThrow();

      // Hydration endpoints & interactive controls
      expect(js).toContain('/health');
      expect(js).toContain('/api/v1/previews');
      expect(js).toContain('/api/v1/builds');
      expect(js).toContain('/api/v1/test-runs');
      expect(js).toContain('/api/v1/sims/');
      expect(js).toContain('/tokens');
      expect(js).toContain('data-action');
      expect(js).toContain('add-sim');
      expect(js).toContain('mint-token');
      expect(js).toContain('copy-embed');
      expect(js).toContain('toggle-symbols');
      expect(js).toContain('<openpeach-simulator');
      expect(js).toContain('escapeHtml');
      expect(js).toContain('textContent');
      // Never uses innerHTML
      expect(js).not.toContain('innerHTML');
    } finally {
      hub.stop();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }

    // Wildcard bind (0.0.0.0) emits empty data-hub-url, rejects whitespace secret,
    // and enforces Authorization: Bearer <secret> on mutating/admin routes.
    const wildcardDataDir = makeTempDir('openpeach-hub-wildcard-');
    const wildcardHub = startHubServer({
      host: '0.0.0.0',
      port: 0,
      dataDir: wildcardDataDir,
      secret: '   ',
    });
    try {
      const wildcardRes = await fetch(`http://127.0.0.1:${wildcardHub.port}/canvas`);
      expect(wildcardRes.status).toBe(200);
      const wildcardHtml = await wildcardRes.text();
      expect(wildcardHtml).toContain('data-hub-url=""');
      expect(wildcardHtml).not.toContain('http://0.0.0.0:');

      const unauthMint = await fetch(
        `http://127.0.0.1:${wildcardHub.port}/api/v1/sims/sim1/tokens`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ origin: '*', role: 'controller' }),
        }
      );
      expect(unauthMint.status).toBe(401);

      const badAuthMint = await fetch(
        `http://127.0.0.1:${wildcardHub.port}/api/v1/sims/sim1/tokens`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: 'Bearer wrong-secret',
          },
          body: JSON.stringify({ origin: '*', role: 'controller' }),
        }
      );
      expect(badAuthMint.status).toBe(403);

      const validAuthMint = await fetch(
        `http://127.0.0.1:${wildcardHub.port}/api/v1/sims/sim1/tokens`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${wildcardHub.secret}`,
          },
          body: JSON.stringify({ origin: 'https://docs.example.com', role: 'viewer' }),
        }
      );
      expect(validAuthMint.status).toBe(200);
    } finally {
      wildcardHub.stop();
      fs.rmSync(wildcardDataDir, { recursive: true, force: true });
    }
  });

  test('docker/hub Dockerfile, docker-compose.yml, and README.md satisfy self-hosted invariants', () => {
    const dockerfilePath = path.join(REPO_ROOT, 'docker', 'hub', 'Dockerfile');
    const composePath = path.join(REPO_ROOT, 'docker', 'hub', 'docker-compose.yml');
    const readmePath = path.join(REPO_ROOT, 'docker', 'hub', 'README.md');

    expect(fs.existsSync(dockerfilePath)).toBe(true);
    expect(fs.existsSync(composePath)).toBe(true);
    expect(fs.existsSync(readmePath)).toBe(true);

    const dockerfile = fs.readFileSync(dockerfilePath, 'utf8');
    expect(dockerfile).toMatch(/FROM\s+oven\/bun:1-(alpine|slim)\s+AS\s+builder/i);
    expect(dockerfile).toMatch(/FROM\s+oven\/bun:1-(alpine|slim)\s+AS\s+runtime/i);
    expect(dockerfile).toContain('COPY examples ./examples');
    expect(dockerfile).not.toContain('COPY kotlin');
    expect(dockerfile).toContain('USER openpeach');
    expect(dockerfile).toContain('HEALTHCHECK');
    expect(dockerfile).toContain('http://127.0.0.1:4400/health');
    expect(dockerfile).toMatch(/VOLUME\s+\[?"\/data"\]?/);
    expect(dockerfile).toContain('EXPOSE 4400');
    expect(dockerfile).toContain(
      'CMD ["bun", "dist/cli.js", "hub", "--host", "0.0.0.0", "--port", "4400", "--data-dir", "/data"]'
    );

    const compose = fs.readFileSync(composePath, 'utf8');
    expect(compose).toContain('openpeach-hub-data:/data');
    expect(compose).toContain('OPENPEACH_HUB_SECRET:?');
    expect(compose).not.toContain('change-me');
    expect(compose).toContain('restart:');
    expect(compose).toContain('127.0.0.1:4400:4400');

    const readme = fs.readFileSync(readmePath, 'utf8');
    expect(readme).toContain('docker compose up');
    expect(readme).toContain('OPENPEACH_HUB_SECRET');
    expect(readme).toContain('/canvas');
  });

  test('installOpenPeachMcpConfig merges Antigravity, Claude, Cursor JSON & Codex TOML without clobbering, supports dryRun & mcpbOutPath', () => {
    const tmpDir = makeTempDir('openpeach-mcp-install-');
    try {
      // Pre-populate existing configs to verify zero clobbering
      fs.writeFileSync(
        path.join(tmpDir, 'claude_desktop_config.json'),
        JSON.stringify(
          {
            globalShortcut: 'Cmd+Space',
            mcpServers: {
              filesystem: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem'] },
            },
          },
          null,
          2
        ),
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'mcp.json'),
        JSON.stringify(
          {
            mcpServers: {
              linear: { command: 'npx', args: ['linear-mcp'] },
            },
          },
          null,
          2
        ),
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'mcp_config.json'),
        JSON.stringify(
          {
            mcpServers: {
              github: { command: 'gh-mcp', args: ['stdio'] },
            },
          },
          null,
          2
        ),
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'config.toml'),
        `model = "o3"\n\n[mcp_servers.existing_tool]\ncommand = "node"\nargs = ["tool.js"]\n`,
        'utf8'
      );

      // 1. Dry-run must NOT modify existing files or create mcpb manifest
      const mcpbDir = path.join(tmpDir, 'mcpb-out');
      const dryRes = installOpenPeachMcpConfig({
        client: 'all',
        configDir: tmpDir,
        dryRun: true,
        mcpbOutPath: mcpbDir,
      });
      expect(dryRes.ok).toBe(true);
      expect(dryRes.dryRun).toBe(true);
      expect(dryRes.entries).toHaveLength(4);
      expect(dryRes.entries.every((e) => e.action === 'dry-run')).toBe(true);
      expect(fs.existsSync(path.join(mcpbDir, 'manifest.json'))).toBe(false);
      expect(fs.readFileSync(path.join(tmpDir, 'config.toml'), 'utf8')).not.toContain('openpeach');

      // 2. Real install across all 4 clients + .mcpb manifest
      const res = installOpenPeachMcpConfig({
        client: 'all',
        configDir: tmpDir,
        mcpbOutPath: mcpbDir,
      });
      expect(res.ok).toBe(true);
      expect(res.dryRun).toBe(false);
      expect(res.command).toBe('bunx');
      expect(res.args).toEqual(['-y', '@openpeach/cli', 'mcp']);
      expect(res.mcpbManifestPath).toBe(path.join(mcpbDir, 'manifest.json'));

      // Verify Claude JSON preserved existing server & top-level keys + 0o600 perms
      const claudePath = path.join(tmpDir, 'claude_desktop_config.json');
      const claudeJson = JSON.parse(fs.readFileSync(claudePath, 'utf8'));
      expect(claudeJson.globalShortcut).toBe('Cmd+Space');
      expect(claudeJson.mcpServers.filesystem).toBeDefined();
      expect(claudeJson.mcpServers.openpeach).toEqual({
        command: 'bunx',
        args: ['-y', '@openpeach/cli', 'mcp'],
      });
      expect(fs.statSync(claudePath).mode & 0o777).toBe(0o600);

      // Verify Cursor JSON preserved existing server
      const cursorJson = JSON.parse(fs.readFileSync(path.join(tmpDir, 'mcp.json'), 'utf8'));
      expect(cursorJson.mcpServers.linear).toBeDefined();
      expect(cursorJson.mcpServers.openpeach.command).toBe('bunx');

      // Verify Antigravity JSON preserved existing server
      const agJson = JSON.parse(fs.readFileSync(path.join(tmpDir, 'mcp_config.json'), 'utf8'));
      expect(agJson.mcpServers.github).toBeDefined();
      expect(agJson.mcpServers.openpeach.command).toBe('bunx');

      // Verify Codex TOML preserved existing section & added openpeach
      const codexPath = path.join(tmpDir, 'config.toml');
      const codexToml = fs.readFileSync(codexPath, 'utf8');
      expect(codexToml).toContain('model = "o3"');
      expect(codexToml).toContain('[mcp_servers.existing_tool]');
      expect(codexToml).toContain('[mcp_servers.openpeach]');
      expect(codexToml).toContain('command = "bunx"');
      expect(codexToml).toContain('args = ["-y", "@openpeach/cli", "mcp"]');
      expect(fs.statSync(codexPath).mode & 0o777).toBe(0o600);

      // Re-run with quoted Codex table header, 4-quote multiline string, empty quoted table,
      // and extra user keys inside [mcp_servers."openpeach"] to verify zero data loss
      fs.writeFileSync(
        codexPath,
        [
          'model = "o3"',
          'notes = ["""ends with quote""""]',
          '',
          '[mcp_servers."\\u006fpenpeach"]',
          'startup_timeout_sec = 45',
          'command = "old"',
          'args = [',
          '  "[not-a-header]",',
          '  "mcp"',
          ']',
          '',
          '[other.""]',
          'keep = true',
          '',
          '[mcp_servers.existing_tool]',
          'command = "node"',
          'args = ["tool.js"]',
          '',
        ].join('\n'),
        'utf8'
      );
      const customRes = installOpenPeachMcpConfig({
        client: 'codex',
        configDir: tmpDir,
        command: '/usr/local/bin/openpeach mcp --device pixel-9',
        mcpbOutPath: path.join(mcpbDir, 'custom.manifest.json'),
      });
      const codexUpdated = fs.readFileSync(codexPath, 'utf8');
      const parsedCodex = Bun.TOML.parse(codexUpdated) as {
        mcp_servers: Record<string, { command: string; args: string[]; startup_timeout_sec?: number }>;
        other: Record<string, { keep: boolean }>;
      };
      expect(parsedCodex.mcp_servers.openpeach).toEqual({
        startup_timeout_sec: 45,
        command: '/usr/local/bin/openpeach',
        args: ['mcp', '--device', 'pixel-9'],
      });
      expect(parsedCodex.other['']).toEqual({ keep: true });
      expect(parsedCodex.mcp_servers.existing_tool).toEqual({
        command: 'node',
        args: ['tool.js'],
      });

      // Inline table under [mcp_servers] must also update cleanly without duplicate-table parse error
      fs.writeFileSync(
        codexPath,
        `[mcp_servers]\nopenpeach = { command = "old", args = ["mcp"], timeout = 30 }\n`,
        'utf8'
      );
      installOpenPeachMcpConfig({
        client: 'codex',
        configDir: tmpDir,
        command: '"/Applications/Open Peach/openpeach" mcp --device iphone-17-pro',
      });
      const parsedInline = Bun.TOML.parse(fs.readFileSync(codexPath, 'utf8')) as {
        mcp_servers: { openpeach: { command: string; args: string[]; timeout?: number } };
      };
      expect(parsedInline.mcp_servers.openpeach).toEqual({
        command: '/Applications/Open Peach/openpeach',
        args: ['mcp', '--device', 'iphone-17-pro'],
        timeout: 30,
      });
      // Custom args must propagate into .mcpb manifest
      const customManifest = JSON.parse(
        fs.readFileSync(customRes.mcpbManifestPath!, 'utf8')
      ) as { server: { mcp_config: { command: string; args: string[] } } };
      expect(customManifest.server.mcp_config).toEqual({
        command: '/usr/local/bin/openpeach',
        args: ['mcp', '--device', 'pixel-9'],
      });

      // Verify .mcpb manifest was written with 0o600 perms
      const manifestPath = path.join(mcpbDir, 'manifest.json');
      expect(fs.existsSync(manifestPath)).toBe(true);
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      expect(manifest.name).toBe('openpeach');
      expect(Array.isArray(manifest.tools)).toBe(true);
      expect(fs.statSync(manifestPath).mode & 0o777).toBe(0o600);

      // 3. CLI end-to-end invocation: `openpeach mcp install --client claude --dry-run --json`
      const cliProc = Bun.spawnSync(
        [
          'bun',
          path.join(REPO_ROOT, 'packages', 'cli', 'src', 'cli.ts'),
          'mcp',
          'install',
          '--client',
          'claude',
          '--config-dir',
          tmpDir,
          '--dry-run',
          '--json',
        ],
        { cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe' }
      );
      expect(cliProc.exitCode).toBe(0);
      const cliJson = JSON.parse(cliProc.stdout.toString('utf8')) as {
        ok: boolean;
        dryRun: boolean;
        entries: Array<{ client: string; action: string }>;
      };
      expect(cliJson.ok).toBe(true);
      expect(cliJson.dryRun).toBe(true);
      expect(cliJson.entries).toHaveLength(1);
      expect(cliJson.entries[0]!.client).toBe('claude');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('tarball diet excludes dist/cli.js.map from packed .tgz and respects OPENPEACH_SOURCEMAP=0', () => {
    const packDir = makeTempDir('openpeach-diet-pack-');
    try {
      // 1. Verify OPENPEACH_SOURCEMAP=0 omits dist/cli.js.map on disk
      const noMapBuild = Bun.spawnSync(['bun', 'run', 'build:cli'], {
        cwd: REPO_ROOT,
        env: { ...process.env, OPENPEACH_SOURCEMAP: '0' },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(noMapBuild.exitCode).toBe(0);
      expect(fs.existsSync(path.join(REPO_ROOT, 'dist', 'cli.js'))).toBe(true);
      expect(fs.existsSync(path.join(REPO_ROOT, 'dist', 'cli.js.map'))).toBe(false);

      // 2. Restore default build (with local sourcemap) and pack — .tgz must still omit dist/cli.js.map!
      const defaultBuild = Bun.spawnSync(['bun', 'run', 'build:cli'], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(defaultBuild.exitCode).toBe(0);
      expect(fs.existsSync(path.join(REPO_ROOT, 'dist', 'cli.js.map'))).toBe(true);

      const packRes = Bun.spawnSync(['bun', 'pm', 'pack', '--destination', packDir], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(packRes.exitCode).toBe(0);

      const tgzFiles = fs.readdirSync(packDir).filter((f) => f.endsWith('.tgz'));
      expect(tgzFiles).toHaveLength(1);
      const tgzPath = path.join(packDir, tgzFiles[0]!);
      const tgzBytes = fs.statSync(tgzPath).size;
      expect(tgzBytes).toBeLessThanOrEqual(MAX_TARBALL_BYTES);
      // Must be strictly smaller than the pre-diet ~5.0 MiB tarball (5,211,082 bytes)
      expect(tgzBytes).toBeLessThan(4_800_000);

      const tarList = Bun.spawnSync(['tar', '-tzf', tgzPath], {
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(tarList.exitCode).toBe(0);
      const entries = tarList.stdout
        .toString('utf8')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      expect(entries).toContain('package/dist/cli.js');
      expect(entries).not.toContain('package/dist/cli.js.map');
    } finally {
      fs.rmSync(packDir, { recursive: true, force: true });
    }
  }, 60_000);
});
