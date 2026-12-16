import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  OPENPEACH_PR_COMMENT_MARKER,
  VisualReportError,
  formatVisualRegressionMarkdown,
  loadVisualReport,
  normalizeVisualReport,
  parsePrCommentArgs,
  postOrUpdateStickyPrComment,
  redactSecret,
  resolvePrNumber,
  runPrCommentCli,
} from '../src/pr-comment';

interface MockCommentRecord {
  id: number;
  body: string;
  html_url: string;
}

interface MockRequestLog {
  method: string;
  pathname: string;
  auth: string | null;
  body?: unknown;
}

function createMockGitHubServer(options: {
  initialComments?: MockCommentRecord[];
  forbidWrites?: boolean;
  forbidAll?: boolean;
  failStatus?: number;
  echoSecretInError?: string;
} = {}) {
  const comments: MockCommentRecord[] = [...(options.initialComments ?? [])];
  const requests: MockRequestLog[] = [];
  let nextId = 100;

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const auth = req.headers.get('authorization');
      let parsedBody: unknown;
      if (req.method === 'POST' || req.method === 'PATCH') {
        parsedBody = await req.json();
      }
      requests.push({
        method: req.method,
        pathname: url.pathname,
        auth,
        body: parsedBody,
      });

      if (options.failStatus) {
        return new Response(
          `Upstream failure ${options.echoSecretInError ?? ''}`.trim(),
          { status: options.failStatus },
        );
      }

      if (options.forbidAll) {
        return new Response(
          JSON.stringify({ message: 'Resource not accessible by integration' }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        );
      }

      // GET /repos/:owner/:repo/issues/:pr/comments
      const listMatch = url.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)\/comments$/);
      if (req.method === 'GET' && listMatch) {
        return new Response(JSON.stringify(comments), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // POST /repos/:owner/:repo/issues/:pr/comments
      if (req.method === 'POST' && listMatch) {
        if (options.forbidWrites) {
          return new Response(
            JSON.stringify({ message: 'Resource not accessible by integration' }),
            { status: 403, headers: { 'Content-Type': 'application/json' } },
          );
        }
        const id = ++nextId;
        const body = (parsedBody as { body: string }).body;
        const record: MockCommentRecord = {
          id,
          body,
          html_url: `https://github.com/${listMatch[1]}/${listMatch[2]}/pull/${listMatch[3]}#issuecomment-${id}`,
        };
        comments.push(record);
        return new Response(JSON.stringify(record), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // PATCH /repos/:owner/:repo/issues/comments/:commentId
      const patchMatch = url.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/issues\/comments\/(\d+)$/);
      if (req.method === 'PATCH' && patchMatch) {
        if (options.forbidWrites) {
          return new Response(
            JSON.stringify({ message: 'Resource not accessible by integration' }),
            { status: 403, headers: { 'Content-Type': 'application/json' } },
          );
        }
        const targetId = Number.parseInt(patchMatch[3], 10);
        const existing = comments.find((c) => c.id === targetId);
        if (!existing) {
          return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        }
        existing.body = (parsedBody as { body: string }).body;
        return new Response(JSON.stringify(existing), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    },
  });

  return {
    server,
    baseUrl: `http://127.0.0.1:${server.port}`,
    comments,
    requests,
  };
}

describe('Sticky PR Visual Regression Diff Bot (pr-comment.ts)', () => {
  let tmpDir: string;
  const activeServers: Array<{ stop: (close?: boolean) => void }> = [];

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-pr-comment-'));
  });

  afterEach(() => {
    while (activeServers.length > 0) {
      activeServers.pop()?.stop(true);
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const writeTempJson = (filename: string, data: unknown): string => {
    const filePath = path.join(tmpDir, filename);
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
    return filePath;
  };

  test('normalizes benchmark rollup, MultiScreenOracleReport, and single OracleGradeReport formats', () => {
    const rollup = normalizeVisualReport({
      simulator: 'iPhone 16 Pro (iOS 18.2)',
      timestamp: '2026-12-16T09:00:00Z',
      apps: [
        {
          id: 'landmarks',
          name: 'Landmarks',
          platform: 'swiftui',
          tier: 'core',
          diffPercent: 0.42,
          passed: true,
          previewUrl: 'https://preview.openpeach.dev/landmarks',
        },
        {
          id: 'hn-reader',
          name: 'HN Reader',
          platform: 'rn',
          tier: 'complex',
          diffPercent: 0.88,
          passed: true,
        },
      ],
    });
    expect(rollup.entries).toHaveLength(2);
    expect(rollup.allPassed).toBe(true);
    expect(rollup.passedCount).toBe(2);
    expect(rollup.failedCount).toBe(0);
    expect(rollup.maxObservedDiffPercent).toBeCloseTo(0.88, 5);
    expect(rollup.simulator).toBe('iPhone 16 Pro (iOS 18.2)');

    const multiScreen = normalizeVisualReport({
      allPassed: true,
      averageDiffPercent: 0.35,
      maxObservedDiffPercent: 0.5,
      results: [
        { screenName: 'Home', diffPercent: 0.2, maxDiffPercent: 1.0, passed: true },
        { screenName: 'Detail', diffPercent: 0.5, maxDiffPercent: 1.0, passed: true },
      ],
    });
    expect(multiScreen.entries).toHaveLength(2);
    expect(multiScreen.entries[0].name).toBe('Home');
    expect(multiScreen.allPassed).toBe(true);

    const singleOracle = normalizeVisualReport({
      screenName: 'Profile',
      diffPercent: 0.61,
      maxDiffPercent: 1.0,
      passed: true,
    });
    expect(singleOracle.entries).toHaveLength(1);
    expect(singleOracle.entries[0].diffPercent).toBeCloseTo(0.61, 5);
  });

  test('formats compact Markdown table with sticky marker, columns, badges, and preview link', () => {
    const report = normalizeVisualReport({
      apps: [
        {
          id: 'landmarks',
          name: 'Landmarks',
          platform: 'swiftui',
          tier: 'core',
          diffPercent: 0.31,
          passed: true,
          previewUrl: 'https://preview.openpeach.dev/landmarks',
        },
        {
          id: 'bluesky',
          name: 'Bluesky',
          platform: 'expo',
          tier: 'complex',
          diffPercent: 2.4,
          passed: false,
        },
      ],
    });

    const md = formatVisualRegressionMarkdown(report);
    expect(md.startsWith(OPENPEACH_PR_COMMENT_MARKER)).toBe(true);
    expect(md).toContain('| App | Platform | Tier | RGBA Diff % | Threshold | Status | Preview |');
    expect(md).toContain('| Landmarks | swiftui | core | 0.31% | <1.0% | PASS | [Preview](https://preview.openpeach.dev/landmarks) |');
    expect(md).toContain('| Bluesky | expo | complex | 2.40% | <1.0% | FAIL | — |');
    expect(md).toContain('Regression detected above threshold: Bluesky (2.40%)');
  });

  test('creates initial sticky PR comment via POST and updates in place via PATCH on second run without duplicates', async () => {
    const mock = createMockGitHubServer({
      initialComments: [
        {
          id: 42,
          body: 'Unrelated reviewer comment',
          html_url: 'https://github.com/o/r/pull/12#issuecomment-42',
        },
      ],
    });
    activeServers.push(mock.server);

    const reportPath1 = writeTempJson('report-1.json', {
      apps: [
        { id: 'landmarks', name: 'Landmarks', platform: 'swiftui', tier: 'core', diffPercent: 0.35, passed: true },
      ],
    });
    const reportPath2 = writeTempJson('report-2.json', {
      apps: [
        { id: 'landmarks', name: 'Landmarks', platform: 'swiftui', tier: 'core', diffPercent: 0.19, passed: true },
      ],
    });

    const token = 'ghp_test_super_secret_token_987654321';
    const out1: string[] = [];
    const err1: string[] = [];

    // Run 1: POST new sticky comment
    const code1 = await runPrCommentCli(
      ['--report', reportPath1, '--pr', '12', '--repo', 'o/r', '--api-base', mock.baseUrl],
      {
        env: { GITHUB_TOKEN: token },
        stdout: (s) => out1.push(s),
        stderr: (s) => err1.push(s),
      },
    );

    expect(code1).toBe(0);
    expect(err1).toHaveLength(0);
    expect(out1.join('\n')).toContain('Created sticky PR visual regression comment #101');
    expect(out1.join('\n')).not.toContain(token);
    expect(mock.comments).toHaveLength(2);
    expect(mock.comments[1].body).toContain(OPENPEACH_PR_COMMENT_MARKER);
    expect(mock.comments[1].body).toContain('0.35%');
    expect(mock.requests.map((r) => `${r.method} ${r.pathname}`)).toEqual([
      'GET /repos/o/r/issues/12/comments',
      'POST /repos/o/r/issues/12/comments',
    ]);

    // Run 2: PATCH existing sticky comment #101 (no duplicate comments!)
    const out2: string[] = [];
    const err2: string[] = [];
    const code2 = await runPrCommentCli(
      ['--report', reportPath2, '--pr', '12', '--repo', 'o/r', '--api-base', mock.baseUrl],
      {
        env: { GITHUB_TOKEN: token },
        stdout: (s) => out2.push(s),
        stderr: (s) => err2.push(s),
      },
    );

    expect(code2).toBe(0);
    expect(err2).toHaveLength(0);
    expect(out2.join('\n')).toContain('Updated sticky PR visual regression comment #101');
    expect(out2.join('\n')).not.toContain(token);
    expect(mock.comments).toHaveLength(2);
    expect(mock.comments[1].id).toBe(101);
    expect(mock.comments[1].body).toContain(OPENPEACH_PR_COMMENT_MARKER);
    expect(mock.comments[1].body).toContain('0.19%');
    expect(mock.comments[1].body).not.toContain('0.35%');
    expect(mock.requests.slice(2).map((r) => `${r.method} ${r.pathname}`)).toEqual([
      'GET /repos/o/r/issues/12/comments',
      'PATCH /repos/o/r/issues/comments/101',
    ]);
  });

  test('falls back gracefully to $GITHUB_STEP_SUMMARY on HTTP 403 (fork PR) and exits 0', async () => {
    const mock = createMockGitHubServer({ forbidWrites: true });
    activeServers.push(mock.server);

    const reportPath = writeTempJson('fork-report.json', {
      apps: [
        { id: 'fruta', name: 'Fruta', platform: 'swiftui', tier: 'core', diffPercent: 0.48, passed: true },
      ],
    });
    const summaryPath = path.join(tmpDir, 'github-step-summary.md');
    const token = 'ghp_fork_readonly_token_12345';
    const out: string[] = [];
    const err: string[] = [];

    const code = await runPrCommentCli(
      ['--report', reportPath, '--pr', '12', '--repo', 'o/r', '--api-base', mock.baseUrl],
      {
        env: {
          GITHUB_TOKEN: token,
          GITHUB_STEP_SUMMARY: summaryPath,
        },
        stdout: (s) => out.push(s),
        stderr: (s) => err.push(s),
      },
    );

    expect(code).toBe(0);
    expect(err).toHaveLength(0);
    expect(fs.existsSync(summaryPath)).toBe(true);
    const written = fs.readFileSync(summaryPath, 'utf8');
    expect(written).toContain(OPENPEACH_PR_COMMENT_MARKER);
    expect(written).toContain('| Fruta | swiftui | core | 0.48% | <1.0% | PASS | — |');
    expect(written).not.toContain(token);
    expect(out.join('\n')).toContain('| Fruta | swiftui | core | 0.48% | <1.0% | PASS | — |');
    expect(out.join('\n')).not.toContain(token);
  });

  test('also falls back gracefully when GET returns HTTP 403 (strictly restricted fork token)', async () => {
    const mock = createMockGitHubServer({ forbidAll: true });
    activeServers.push(mock.server);

    const report = normalizeVisualReport({
      apps: [{ id: 'hn', name: 'HN', platform: 'rn', tier: 'core', diffPercent: 0.25, passed: true }],
    });
    const summaryPath = path.join(tmpDir, 'summary-403-get.md');
    const result = await postOrUpdateStickyPrComment({
      markdown: formatVisualRegressionMarkdown(report),
      report,
      repo: 'o/r',
      prNumber: 77,
      token: 'ghp_restricted',
      apiBase: mock.baseUrl,
      stepSummaryPath: summaryPath,
    });

    expect(result.mode).toBe('step-summary');
    expect(result.exitCode).toBe(0);
    expect(result.fallbackReason).toContain('HTTP 403');
    expect(fs.readFileSync(summaryPath, 'utf8')).toContain(OPENPEACH_PR_COMMENT_MARKER);
  });

  test('enforces --fail-on-regression with 2.4% diff exiting 1 while still posting comment / step summary', async () => {
    const mock = createMockGitHubServer();
    activeServers.push(mock.server);

    const reportPath = writeTempJson('regression-report.json', {
      apps: [
        { id: 'landmarks', name: 'Landmarks', platform: 'swiftui', tier: 'core', diffPercent: 0.41, passed: true },
        { id: 'signal', name: 'Signal', platform: 'rn', tier: 'complex', diffPercent: 2.4, passed: false },
      ],
    });
    const out: string[] = [];
    const err: string[] = [];

    const code = await runPrCommentCli(
      [
        '--report',
        reportPath,
        '--pr',
        '12',
        '--repo',
        'o/r',
        '--api-base',
        mock.baseUrl,
        '--fail-on-regression',
      ],
      {
        env: { GITHUB_TOKEN: 'ghp_ci_token' },
        stdout: (s) => out.push(s),
        stderr: (s) => err.push(s),
      },
    );

    expect(code).toBe(1);
    expect(mock.comments).toHaveLength(1);
    expect(mock.comments[0].body).toContain('2.40%');
    expect(mock.comments[0].body).toContain('FAIL');
    expect(err.join('\n')).toContain('Visual regression check failed: 1 app(s) exceeded 1.0% threshold');
  });

  test('handles missing GITHUB_TOKEN and --dry-run by writing to $GITHUB_STEP_SUMMARY and stdout with exit 0', async () => {
    const reportPath = writeTempJson('dry-run-report.json', {
      apps: [
        { id: 'todo', name: 'Todo', platform: 'expo', tier: 'core', diffPercent: 0.12, passed: true },
      ],
    });
    const summaryPath = path.join(tmpDir, 'dry-summary.md');
    const out: string[] = [];

    const codeNoToken = await runPrCommentCli(['--report', reportPath], {
      env: { GITHUB_STEP_SUMMARY: summaryPath },
      stdout: (s) => out.push(s),
    });
    expect(codeNoToken).toBe(0);
    expect(fs.readFileSync(summaryPath, 'utf8')).toContain('| Todo | expo | core | 0.12% | <1.0% | PASS | — |');

    const outDry: string[] = [];
    const codeDry = await runPrCommentCli(['--report', reportPath, '--dry-run'], {
      env: { GITHUB_TOKEN: 'ghp_unused_in_dry_run' },
      stdout: (s) => outDry.push(s),
    });
    expect(codeDry).toBe(0);
    expect(outDry.join('\n')).toContain(OPENPEACH_PR_COMMENT_MARKER);
    expect(outDry.join('\n')).not.toContain('ghp_unused_in_dry_run');
  });

  test('never leaks GITHUB_TOKEN even when upstream GitHub API echoes it in an error response', async () => {
    const secret = 'ghp_ultra_sensitive_leak_check_xyz';
    const mock = createMockGitHubServer({
      failStatus: 500,
      echoSecretInError: `internal_debug=${secret}`,
    });
    activeServers.push(mock.server);

    const reportPath = writeTempJson('error-report.json', {
      apps: [{ id: 'a', name: 'App A', platform: 'rn', tier: 'core', diffPercent: 0.1, passed: true }],
    });
    const out: string[] = [];
    const err: string[] = [];

    const code = await runPrCommentCli(
      ['--report', reportPath, '--pr', '12', '--repo', 'o/r', '--api-base', mock.baseUrl],
      {
        env: { GITHUB_TOKEN: secret },
        stdout: (s) => out.push(s),
        stderr: (s) => err.push(s),
      },
    );

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('[REDACTED]');
    expect(err.join('\n')).not.toContain(secret);
    expect(out.join('\n')).not.toContain(secret);
    expect(redactSecret(`Bearer ${secret}`, secret)).toBe('Bearer [REDACTED]');
  });

  test('rejects malformed JSON, missing report files, and invalid payloads with clear diagnostics and exit 1', async () => {
    const badJsonPath = path.join(tmpDir, 'bad.json');
    fs.writeFileSync(badJsonPath, '{ not valid json', 'utf8');

    const emptyPayloadPath = writeTempJson('empty.json', { apps: [] });
    const missingDiffPath = writeTempJson('missing-diff.json', {
      apps: [{ id: 'broken', name: 'Broken App' }],
    });

    expect(() => loadVisualReport(path.join(tmpDir, 'does-not-exist.json'))).toThrow(
      VisualReportError,
    );
    expect(() => loadVisualReport(badJsonPath)).toThrow(VisualReportError);
    expect(() => loadVisualReport(emptyPayloadPath)).toThrow(VisualReportError);
    expect(() => loadVisualReport(missingDiffPath)).toThrow(VisualReportError);

    const err: string[] = [];
    const code = await runPrCommentCli(['--report', badJsonPath], {
      env: {},
      stderr: (s) => err.push(s),
    });
    expect(code).toBe(1);
    expect(err.join('\n')).toContain('Malformed JSON');
  });

  test('resolves PR number from --pr, PR_NUMBER, GITHUB_REF, and GITHUB_EVENT_PATH', () => {
    expect(resolvePrNumber({ explicitPr: 42, env: {} })).toBe(42);
    expect(resolvePrNumber({ env: { PR_NUMBER: '55' } })).toBe(55);
    expect(resolvePrNumber({ env: { GITHUB_REF: 'refs/pull/88/merge' } })).toBe(88);

    const eventPath = writeTempJson('event.json', { pull_request: { number: 123 } });
    expect(resolvePrNumber({ env: { GITHUB_EVENT_PATH: eventPath } })).toBe(123);

    const parsed = parsePrCommentArgs(
      ['--report', 'r.json', '--threshold', '0.5', '--fail-on-regression'],
      { GITHUB_REPOSITORY: 'openpeach/openpeach', GITHUB_REF: 'refs/pull/99/merge' },
    );
    expect(parsed.prNumber).toBe(99);
    expect(parsed.repo).toBe('openpeach/openpeach');
    expect(parsed.threshold).toBe(0.5);
    expect(parsed.failOnRegression).toBe(true);
  });

  test('executes end-to-end as a standalone Bun CLI subprocess against mock GitHub API', async () => {
    const mock = createMockGitHubServer();
    activeServers.push(mock.server);

    const reportPath = writeTempJson('cli-e2e.json', {
      apps: [
        { id: 'landmarks', name: 'Landmarks', platform: 'swiftui', tier: 'core', diffPercent: 0.22, passed: true },
      ],
    });

    const proc = Bun.spawn(
      [
        'bun',
        'run',
        path.resolve(import.meta.dir, '../src/pr-comment.ts'),
        '--report',
        reportPath,
        '--pr',
        '12',
        '--repo',
        'o/r',
        '--api-base',
        mock.baseUrl,
        '--fail-on-regression',
      ],
      {
        env: {
          ...process.env,
          GITHUB_TOKEN: 'ghp_subprocess_token_test',
        },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );

    const [exitCode, stdout] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
    ]);

    expect(exitCode).toBe(0);
    expect(stdout).toContain('Created sticky PR visual regression comment #101');
    expect(stdout).not.toContain('ghp_subprocess_token_test');
    expect(mock.comments).toHaveLength(1);
    expect(mock.comments[0].body).toContain(OPENPEACH_PR_COMMENT_MARKER);
  });
});
