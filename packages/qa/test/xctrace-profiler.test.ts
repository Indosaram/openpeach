import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import {
  DEFAULT_XCTRACE_TEMPLATE,
  XctraceProfiler,
  createDefaultXctraceProcessRunner,
  evaluatePerformanceBudgets,
  parseXctraceTocSchemas,
  parseXctraceXmlTables,
  type XctraceProcessRunner,
  type XctraceRunOptions,
  type XctraceRunResult,
} from '../src/xctrace-profiler';
import type { PerformanceBudgets } from '../src/native-verify-types';

// ---------------------------------------------------------------------------
// Realistic Apple Instruments XML Fixtures
// ---------------------------------------------------------------------------

const TOC_ALL_SCHEMAS_XML = `<?xml version="1.0"?>
<trace-toc>
  <run number="1">
    <info>
      <target><device name="iPhone 16 Pro"/></target>
    </info>
    <data>
      <table schema="time-profile" target-pid="4242"/>
      <table schema="os-signpost"/>
      <table schema="allocations" target-pid="4242"/>
      <table schema="core-animation-fps"/>
      <table schema="hitches"/>
      <table schema="app-launch"/>
      <table schema="time-profile"/>
    </data>
  </run>
</trace-toc>`;

const TIME_PROFILER_XML = `<?xml version="1.0"?>
<trace-query-result>
  <node xpath='/trace-toc/run[@number="1"]/data/table[@schema="time-profile"]'>
    <schema name="time-profile">
      <col><mnemonic>time</mnemonic><name>Sample Time</name></col>
      <col><mnemonic>weight</mnemonic><name>Weight</name></col>
      <col><mnemonic>cpu-percent</mnemonic><name>CPU %</name></col>
    </schema>
    <row>
      <sample-time id="1" fmt="00:00.100.000">100000000</sample-time>
      <weight id="2" fmt="1.00 ms">1000000</weight>
      <cpu-percent id="3" fmt="22.5%">22.5</cpu-percent>
    </row>
    <row>
      <sample-time id="4" fmt="00:00.200.000">200000000</sample-time>
      <weight ref="2"/>
      <cpu-percent id="5" fmt="38.0%">38.0</cpu-percent>
    </row>
    <row>
      <sample-time id="6" fmt="00:00.300.000">300000000</sample-time>
      <weight ref="2"/>
      <cpu-percent ref="5"/>
    </row>
  </node>
</trace-query-result>`;

const TIME_PROFILER_WEIGHT_DURATION_XML = `<?xml version="1.0"?>
<trace-query-result>
  <node>
    <row>
      <weight id="10" fmt="2.50 ms">2500000</weight>
      <duration id="11" fmt="10.00 ms">10000000</duration>
    </row>
    <row>
      <weight id="12" fmt="4.20 ms">4200000</weight>
      <duration ref="11"/>
    </row>
  </node>
</trace-query-result>`;

const ALLOCATIONS_SNAPSHOT_XML = `<?xml version="1.0"?>
<trace-query-result>
  <node xpath='/trace-toc/run[@number="1"]/data/table[@schema="allocations"]'>
    <row>
      <size id="1" fmt="96.00 MiB">100663296</size>
    </row>
    <row>
      <size id="2" fmt="142.00 MiB">148897792</size>
    </row>
    <row>
      <size ref="1"/>
    </row>
  </node>
</trace-query-result>`;

const ALLOCATIONS_LIFECYCLE_XML = `<?xml version="1.0"?>
<trace-query-result>
  <node>
    <row>
      <event-type id="1">Malloc</event-type>
      <size id="2" fmt="100.00 MiB">104857600</size>
    </row>
    <row>
      <event-type ref="1"/>
      <size id="3" fmt="80.00 MiB">83886080</size>
    </row>
    <row>
      <event-type id="4">Free</event-type>
      <size ref="3"/>
    </row>
    <row>
      <event-type ref="1"/>
      <size id="5" fmt="20.00 MiB">20971520</size>
    </row>
  </node>
</trace-query-result>`;

const CORE_ANIMATION_FPS_XML = `<?xml version="1.0"?>
<trace-query-result>
  <node xpath='/trace-toc/run[@number="1"]/data/table[@schema="core-animation-fps"]'>
    <row><fps id="1" fmt="60.0 FPS">60.0</fps></row>
    <row><fps id="2" fmt="58.2 FPS">58.2</fps></row>
    <row><fps id="3" fmt="57.0 FPS">57.0</fps></row>
  </node>
</trace-query-result>`;

const HITCHES_DURATION_XML = `<?xml version="1.0"?>
<trace-query-result>
  <node xpath='/trace-toc/run[@number="1"]/data/table[@schema="hitches"]'>
    <row>
      <start-time id="1" fmt="00:01.000.000">1000000000</start-time>
      <hitch-duration id="2" fmt="35.00 ms">35000000</hitch-duration>
      <total-duration id="3" fmt="5.00 s">5000000000</total-duration>
    </row>
    <row>
      <start-time id="4" fmt="00:03.000.000">3000000000</start-time>
      <hitch-duration id="5" fmt="65.00 ms">65000000</hitch-duration>
    </row>
  </node>
</trace-query-result>`;

const HITCHES_MS_PER_SEC_XML = `<?xml version="1.0"?>
<trace-query-result>
  <node>
    <row>
      <hitch-time-ratio fmt="18.0 ms/s">18.0 ms/s</hitch-time-ratio>
    </row>
    <row>
      <hitch-time-ratio fmt="22.0 ms/s">22.0 ms/s</hitch-time-ratio>
    </row>
  </node>
</trace-query-result>`;

const APP_LAUNCH_XML = `<?xml version="1.0"?>
<trace-query-result>
  <node xpath='/trace-toc/run[@number="1"]/data/table[@schema="app-launch"]'>
    <row>
      <start-time id="1" fmt="00:00.000.000">0</start-time>
      <duration id="2" fmt="320.00 ms">320000000</duration>
    </row>
    <row>
      <start-time id="3" fmt="00:00.320.000">320000000</start-time>
      <duration id="4" fmt="540.00 ms">540000000</duration>
    </row>
    <row>
      <start-time id="5" fmt="00:00.860.000">860000000</start-time>
      <duration id="6" fmt="490.00 ms">490000000</duration>
    </row>
  </node>
</trace-query-result>`;

// ---------------------------------------------------------------------------
// 1. TOC & Per-Template XML Parsing
// ---------------------------------------------------------------------------

describe('parseXctraceTocSchemas', () => {
  test('extracts unique supported schemas from run 1 and ignores unknown schemas', () => {
    const schemas = parseXctraceTocSchemas(TOC_ALL_SCHEMAS_XML);
    expect(schemas).toEqual([
      'time-profile',
      'allocations',
      'core-animation-fps',
      'hitches',
      'app-launch',
    ]);
  });

  test('returns empty array on empty or malformed TOC', () => {
    expect(parseXctraceTocSchemas('')).toEqual([]);
    expect(parseXctraceTocSchemas('not xml at all')).toEqual([]);
    expect(parseXctraceTocSchemas('<trace-toc><run number="1"><data></data></run></trace-toc>')).toEqual([]);
  });
});

describe('parseXctraceXmlTables — per-template and combined fixtures', () => {
  test('Time Profiler fixture parses cpuPeakPercent and leaves non-emitted metrics null', () => {
    const metrics = parseXctraceXmlTables(
      { 'time-profile': TIME_PROFILER_XML },
      { templateUsed: 'Time Profiler', coldLaunchMs: 910, tracePath: '/tmp/run.trace' },
    );
    expect(metrics).toEqual({
      coldLaunchMs: 910,
      peakMemoryMb: null,
      avgFps: null,
      hitchRatioPercent: null,
      cpuPeakPercent: 38,
      templateUsed: 'Time Profiler',
      tracePath: '/tmp/run.trace',
    });
  });

  test('Time Profiler falls back to weight/duration ratio with <ref> deduplication', () => {
    const metrics = parseXctraceXmlTables({ 'time-profile': TIME_PROFILER_WEIGHT_DURATION_XML });
    expect(metrics.cpuPeakPercent).toBe(42);
    expect(metrics.peakMemoryMb).toBeNull();
  });

  test('Allocations snapshot fixture parses peakMemoryMb with <ref> deduplication', () => {
    const metrics = parseXctraceXmlTables(
      { allocations: ALLOCATIONS_SNAPSHOT_XML },
      { templateUsed: 'Allocations' },
    );
    expect(metrics.peakMemoryMb).toBe(142);
    expect(metrics.cpuPeakPercent).toBeNull();
    expect(metrics.avgFps).toBeNull();
  });

  test('Allocations lifecycle fixture tracks peak live memory across Malloc/Free', () => {
    const metrics = parseXctraceXmlTables({ allocations: ALLOCATIONS_LIFECYCLE_XML });
    // 100 + 80 = 180 peak; then -80 = 100; then +20 = 120 -> peak is 180 MB
    expect(metrics.peakMemoryMb).toBe(180);
  });

  test('Animation Hitches fixture parses avgFps and hitchRatioPercent', () => {
    const metrics = parseXctraceXmlTables(
      {
        'core-animation-fps': CORE_ANIMATION_FPS_XML,
        hitches: HITCHES_DURATION_XML,
      },
      { templateUsed: 'Animation Hitches' },
    );
    // (60.0 + 58.2 + 57.0) / 3 = 58.4
    expect(metrics.avgFps).toBe(58.4);
    // (35 + 65) / 5000 * 100 = 2.0%
    expect(metrics.hitchRatioPercent).toBe(2);
    expect(metrics.peakMemoryMb).toBeNull();
  });

  test('Hitches fixture supports Apple ms/s hitch-time-ratio conversion', () => {
    const metrics = parseXctraceXmlTables({ hitches: HITCHES_MS_PER_SEC_XML });
    // average of 18 ms/s (1.8%) and 22 ms/s (2.2%) = 2.0%
    expect(metrics.hitchRatioPercent).toBe(2);
  });

  test('App Launch fixture computes coldLaunchMs from phase spans and overrides passed coldLaunchMs', () => {
    const metrics = parseXctraceXmlTables(
      { 'app-launch': APP_LAUNCH_XML },
      { templateUsed: 'App Launch', coldLaunchMs: 9999 },
    );
    // 0 -> 860 + 490 = 1350 ms
    expect(metrics.coldLaunchMs).toBe(1350);
    expect(metrics.cpuPeakPercent).toBeNull();
  });

  test('Combined multi-table fixture populates all 5 metrics accurately', () => {
    const metrics = parseXctraceXmlTables(
      {
        'time-profile': TIME_PROFILER_XML,
        allocations: ALLOCATIONS_SNAPSHOT_XML,
        'core-animation-fps': CORE_ANIMATION_FPS_XML,
        hitches: HITCHES_DURATION_XML,
        'app-launch': APP_LAUNCH_XML,
      },
      { templateUsed: 'Custom Combined', tracePath: '/tmp/combined.trace' },
    );
    expect(metrics).toEqual({
      coldLaunchMs: 1350,
      peakMemoryMb: 142,
      avgFps: 58.4,
      hitchRatioPercent: 2,
      cpuPeakPercent: 38,
      templateUsed: 'Custom Combined',
      tracePath: '/tmp/combined.trace',
    });
  });

  test('Malformed, empty, and truncated XML return graceful null metrics without throwing', () => {
    const malformed = parseXctraceXmlTables(
      {
        'time-profile': '<<<totally not valid xml>>>',
        allocations: '<trace-query-result><row><size>NaN</size></row></trace-query-result>',
        'core-animation-fps': '<trace-query-result><row><fps>60.0', // truncated mid-row
        hitches: '',
        'app-launch': '<trace-query-result><row><duration>not-a-number</duration></row>',
      },
      { templateUsed: 'Time Profiler', coldLaunchMs: 750 },
    );

    expect(malformed).toEqual({
      coldLaunchMs: 750,
      peakMemoryMb: null,
      avgFps: null,
      hitchRatioPercent: null,
      cpuPeakPercent: null,
      templateUsed: 'Time Profiler',
    });
  });

  test('recursively indexes nested <id> elements and resolves nested <ref> metric deduplication', () => {
    const nestedTimeProfileXml = `<?xml version="1.0"?>
<trace-query-result>
  <node>
    <row>
      <thread id="2" fmt="Main Thread">
        <process id="3" fmt="MyApp">
          <weight id="4" fmt="2.50 ms">2500000</weight>
          <duration id="5" fmt="10.00 ms">10000000</duration>
        </process>
      </thread>
    </row>
    <row>
      <thread ref="2"/>
      <weight id="6" fmt="6.00 ms">6000000</weight>
      <duration ref="5"/>
    </row>
    <row>
      <weight ref="4"/>
      <duration ref="5"/>
    </row>
  </node>
</trace-query-result>`;

    const metrics = parseXctraceXmlTables({ 'time-profile': nestedTimeProfileXml });
    // Row 1: 2.5 / 10 = 25%, Row 2: 6.0 / 10 = 60% (using <duration ref="5"/> nested inside <thread><process>), Row 3: 2.5 / 10 = 25%
    expect(metrics.cpuPeakPercent).toBe(60);
  });
});

// ---------------------------------------------------------------------------
// 2. Integration with evaluatePerformanceBudgets
// ---------------------------------------------------------------------------

describe('Integration with evaluatePerformanceBudgets', () => {
  const strictBudgets: PerformanceBudgets = {
    maxColdLaunchMs: 2_000,
    maxPeakMemoryMb: 250,
    minAvgFps: 55,
    maxHitchRatioPercent: 3,
    maxBuildMs: 120_000,
  };

  test('combined fixture passes strict budgets', () => {
    const metrics = parseXctraceXmlTables({
      'time-profile': TIME_PROFILER_XML,
      allocations: ALLOCATIONS_SNAPSHOT_XML,
      'core-animation-fps': CORE_ANIMATION_FPS_XML,
      hitches: HITCHES_DURATION_XML,
      'app-launch': APP_LAUNCH_XML,
    });
    const evalRes = evaluatePerformanceBudgets(metrics, strictBudgets, 45_000);
    expect(evalRes.passed).toBe(true);
    expect(evalRes.violations).toEqual([]);
  });

  test('null metrics from Time Profiler template are skipped by budget evaluator', () => {
    const metrics = parseXctraceXmlTables(
      { 'time-profile': TIME_PROFILER_XML },
      { templateUsed: 'Time Profiler', coldLaunchMs: 1_200 },
    );
    expect(metrics.peakMemoryMb).toBeNull();
    expect(metrics.avgFps).toBeNull();
    expect(metrics.hitchRatioPercent).toBeNull();

    const evalRes = evaluatePerformanceBudgets(metrics, {
      maxColdLaunchMs: 2_000,
      maxPeakMemoryMb: 50,
      minAvgFps: 60,
      maxHitchRatioPercent: 0.5,
    });
    expect(evalRes.passed).toBe(true);
    expect(evalRes.violations).toEqual([]);
  });

  test('detects exact memory and FPS budget violations from parsed XML', () => {
    const heavyAllocXml = `<trace-query-result><row><size fmt="420.00 MiB">440401920</size></row></trace-query-result>`;
    const lowFpsXml = `<trace-query-result><row><fps>41.2</fps></row><row><fps>43.8</fps></row></trace-query-result>`;

    const metrics = parseXctraceXmlTables({
      allocations: heavyAllocXml,
      'core-animation-fps': lowFpsXml,
    });
    expect(metrics.peakMemoryMb).toBe(420);
    expect(metrics.avgFps).toBe(42.5);

    const evalRes = evaluatePerformanceBudgets(metrics, strictBudgets);
    expect(evalRes.passed).toBe(false);
    expect(evalRes.violations).toEqual([
      { metric: 'peakMemoryMb', observed: 420, limit: 250, unit: 'MB' },
      { metric: 'avgFps', observed: 42.5, limit: 55, unit: 'fps' },
    ]);
  });
});

// ---------------------------------------------------------------------------
// 3. XctraceProfiler Orchestration & Graceful Fallbacks
// ---------------------------------------------------------------------------

describe('XctraceProfiler orchestration', () => {
  function makeMockRunner(
    handler: (command: string, args: string[], opts?: XctraceRunOptions) => XctraceRunResult | Promise<XctraceRunResult>,
  ): { runner: XctraceProcessRunner; calls: Array<{ command: string; args: string[]; opts?: XctraceRunOptions }> } {
    const calls: Array<{ command: string; args: string[]; opts?: XctraceRunOptions }> = [];
    const runner: XctraceProcessRunner = {
      async run(command, args, opts) {
        calls.push({ command, args, opts });
        return await handler(command, args, opts);
      },
    };
    return { runner, calls };
  }

  function ok(stdout = ''): XctraceRunResult {
    return {
      exitCode: 0,
      stdout,
      stderr: '',
      timedOut: false,
      aborted: false,
      signalSent: null,
      killedWithSigkill: false,
    };
  }

  test('isAvailable returns false on non-darwin without invoking runner', async () => {
    const { runner, calls } = makeMockRunner(() => ok('xctrace version 16.0'));
    const profiler = new XctraceProfiler({ runner, platform: 'linux' });
    expect(await profiler.isAvailable()).toBe(false);
    expect(calls.length).toBe(0);
  });

  test('isAvailable returns true on exit 0 and false when xcrun fails or throws', async () => {
    const okMock = makeMockRunner(() => ok('xctrace version 16.2'));
    const p1 = new XctraceProfiler({ runner: okMock.runner, platform: 'darwin' });
    expect(await p1.isAvailable()).toBe(true);
    expect(okMock.calls[0]?.args).toEqual(['xctrace', 'version']);

    const failMock = makeMockRunner(() => ({
      exitCode: 1,
      stdout: '',
      stderr: 'xcrun: error: unable to find utility "xctrace"',
      timedOut: false,
      aborted: false,
      signalSent: null,
      killedWithSigkill: false,
    }));
    const p2 = new XctraceProfiler({ runner: failMock.runner, platform: 'darwin' });
    expect(await p2.isAvailable()).toBe(false);

    const throwMock = makeMockRunner(() => {
      throw new Error('ENOENT');
    });
    const p3 = new XctraceProfiler({ runner: throwMock.runner, platform: 'darwin' });
    expect(await p3.isAvailable()).toBe(false);
  });

  test('defaults empty template to Time Profiler, uses --attach <pid>, exports TOC & schemas, preserves coldLaunchMs', async () => {
    const { runner, calls } = makeMockRunner((_cmd, args) => {
      if (args[1] === 'record') return ok();
      if (args[1] === 'export' && args.includes('--toc')) return ok(TOC_ALL_SCHEMAS_XML);
      const xpathIdx = args.indexOf('--xpath');
      const xpath = xpathIdx >= 0 ? args[xpathIdx + 1] : '';
      if (xpath.includes('time-profile')) return ok(TIME_PROFILER_XML);
      if (xpath.includes('allocations')) return ok(ALLOCATIONS_SNAPSHOT_XML);
      if (xpath.includes('core-animation-fps')) return ok(CORE_ANIMATION_FPS_XML);
      if (xpath.includes('hitches')) return ok(HITCHES_DURATION_XML);
      return ok('');
    });

    const profiler = new XctraceProfiler({ runner });
    const metrics = await profiler.profileSession({
      udid: 'SIM-UDID-1234',
      pid: 4242,
      bundleId: 'com.example.App',
      template: '',
      durationSec: 5,
      outTracePath: '/tmp/out.trace',
      coldLaunchMs: 880,
    });

    expect(calls[0]?.command).toBe('xcrun');
    expect(calls[0]?.args).toEqual([
      'xctrace',
      'record',
      '--template',
      DEFAULT_XCTRACE_TEMPLATE,
      '--device',
      'SIM-UDID-1234',
      '--time-limit',
      '5s',
      '--output',
      '/tmp/out.trace',
      '--attach',
      '4242',
    ]);
    expect(calls[0]?.opts?.flushSignal).toBe('SIGINT');

    expect(calls[1]?.args).toEqual(['xctrace', 'export', '--input', '/tmp/out.trace', '--toc']);
    expect(calls[2]?.args).toEqual([
      'xctrace',
      'export',
      '--input',
      '/tmp/out.trace',
      '--xpath',
      '/trace-toc/run[@number="1"]/data/table[@schema="time-profile"]',
    ]);

    expect(metrics.templateUsed).toBe('Time Profiler');
    expect(metrics.coldLaunchMs).toBe(880);
    expect(metrics.cpuPeakPercent).toBe(38);
    expect(metrics.peakMemoryMb).toBe(142);
    expect(metrics.avgFps).toBe(58.4);
    expect(metrics.hitchRatioPercent).toBe(2);
    expect(metrics.tracePath).toBe('/tmp/out.trace');
  });

  test('App Launch template uses --launch -- <bundleId> even when pid is null', async () => {
    const { runner, calls } = makeMockRunner((_cmd, args) => {
      if (args[1] === 'record') return ok();
      if (args[1] === 'export' && args.includes('--toc')) {
        return ok('<trace-toc><run number="1"><data><table schema="app-launch"/></data></run></trace-toc>');
      }
      if (args.some((a) => a.includes('app-launch'))) return ok(APP_LAUNCH_XML);
      return ok('');
    });

    const profiler = new XctraceProfiler({ runner });
    const metrics = await profiler.profileSession({
      udid: 'SIM-UDID-9999',
      pid: null,
      bundleId: 'com.example.LaunchApp',
      template: 'App Launch',
      durationSec: 10,
      outTracePath: '/tmp/launch.trace',
      coldLaunchMs: 5000,
    });

    expect(calls[0]?.args).toEqual([
      'xctrace',
      'record',
      '--template',
      'App Launch',
      '--device',
      'SIM-UDID-9999',
      '--time-limit',
      '10s',
      '--output',
      '/tmp/launch.trace',
      '--launch',
      '--',
      'com.example.LaunchApp',
    ]);
    expect(metrics.coldLaunchMs).toBe(1350);
    expect(metrics.templateUsed).toBe('App Launch');
  });

  test('non-App-Launch template with null pid returns graceful null metrics without invoking xctrace', async () => {
    const { runner, calls } = makeMockRunner(() => ok());
    const profiler = new XctraceProfiler({ runner });
    const metrics = await profiler.profileSession({
      udid: 'SIM-UDID-1234',
      pid: null,
      bundleId: 'com.example.App',
      template: 'Allocations',
      durationSec: 5,
      outTracePath: '/tmp/alloc.trace',
      coldLaunchMs: 1120,
    });

    expect(calls.length).toBe(0);
    expect(metrics).toEqual({
      coldLaunchMs: 1120,
      peakMemoryMb: null,
      avgFps: null,
      hitchRatioPercent: null,
      cpuPeakPercent: null,
      templateUsed: 'Allocations',
    });
  });

  test('graceful fallback when xctrace record fails or TOC export returns malformed XML', async () => {
    const failRecord = makeMockRunner(() => ({
      exitCode: 127,
      stdout: '',
      stderr: 'xcrun: command not found',
      timedOut: false,
      aborted: false,
      signalSent: null,
      killedWithSigkill: false,
    }));
    const p1 = new XctraceProfiler({ runner: failRecord.runner });
    const m1 = await p1.profileSession({
      udid: 'SIM-1',
      pid: 100,
      bundleId: 'com.example.App',
      template: 'Time Profiler',
      durationSec: 3,
      outTracePath: '/tmp/fail.trace',
      coldLaunchMs: 650,
    });
    expect(m1.coldLaunchMs).toBe(650);
    expect(m1.cpuPeakPercent).toBeNull();
    expect(m1.templateUsed).toBe('Time Profiler');

    const badXml = makeMockRunner((_cmd, args) => {
      if (args[1] === 'record') return ok();
      if (args.includes('--toc')) return ok('<<<CORRUPT TOC>>>');
      return ok('');
    });
    const p2 = new XctraceProfiler({ runner: badXml.runner });
    const m2 = await p2.profileSession({
      udid: 'SIM-1',
      pid: 100,
      bundleId: 'com.example.App',
      template: 'Time Profiler',
      durationSec: 3,
      outTracePath: '/tmp/corrupt.trace',
      coldLaunchMs: 700,
    });
    expect(m2.coldLaunchMs).toBe(700);
    expect(m2.cpuPeakPercent).toBeNull();
    expect(m2.tracePath).toBe('/tmp/corrupt.trace');
  });

  test('removes pre-existing .trace bundle before xctrace record and matches App Launch case-insensitively', async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), 'xctrace-cleanup-'));
    const tracePath = path.join(tmpDir, 'profile.trace');
    try {
      mkdirSync(tracePath, { recursive: true });
      writeFileSync(path.join(tracePath, 'stale-run.xml'), '<stale/>', 'utf8');
      expect(existsSync(tracePath)).toBe(true);

      let existedWhenRecordRan = true;
      const { runner, calls } = makeMockRunner((_cmd, args) => {
        if (args[1] === 'record') {
          existedWhenRecordRan = existsSync(tracePath);
          return ok();
        }
        if (args[1] === 'export' && args.includes('--toc')) {
          return ok('<trace-toc><run number="1"><data><table schema="app-launch"/></data></run></trace-toc>');
        }
        if (args.some((a) => a.includes('app-launch'))) {
          return ok(APP_LAUNCH_XML);
        }
        return ok('');
      });

      const profiler = new XctraceProfiler({ runner, platform: 'darwin' });
      const metrics = await profiler.profileSession({
        udid: 'SIM-UDID-CLEANUP',
        pid: null,
        bundleId: 'com.example.App',
        template: 'app launch',
        durationSec: 5,
        outTracePath: tracePath,
      });

      expect(existedWhenRecordRan).toBe(false);
      expect(calls[0]?.args).toContain('--launch');
      expect(calls[0]?.args).toContain('App Launch');
      expect(metrics.coldLaunchMs).toBe(1350);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// 4. POSIX Process-Group SIGINT Flush + SIGKILL Fallback
// ---------------------------------------------------------------------------

describe('createDefaultXctraceProcessRunner — SIGINT flush & SIGKILL fallback', () => {
  test('uses detached: true and sends SIGINT to -pid on abort, escalating to SIGKILL after killGraceMs', async () => {
    const killLog: Array<{ pid: number; signal: NodeJS.Signals | number | undefined }> = [];
    let capturedSpawnOpts: SpawnOptions | undefined;

    class FakeChild extends EventEmitter {
      pid = 54321;
      stdout = new EventEmitter();
      stderr = new EventEmitter();
    }
    const fakeChild = new FakeChild();

    const runner = createDefaultXctraceProcessRunner({
      platform: 'darwin',
      spawnImpl: ((_cmd: string, _args: readonly string[], opts?: SpawnOptions) => {
        capturedSpawnOpts = opts;
        return fakeChild as unknown as ChildProcess;
      }) as typeof import('node:child_process').spawn,
      killImpl: (pid, signal) => {
        killLog.push({ pid, signal });
        if (signal === 'SIGKILL') {
          setTimeout(() => fakeChild.emit('close', null), 5);
        }
        return true;
      },
    });

    const controller = new AbortController();
    const runPromise = runner.run('xcrun', ['xctrace', 'record'], {
      signal: controller.signal,
      flushSignal: 'SIGINT',
      killGraceMs: 40,
    });

    setTimeout(() => controller.abort(), 15);
    const result = await runPromise;

    expect(capturedSpawnOpts?.detached).toBe(true);
    expect(killLog).toEqual([
      { pid: -54321, signal: 'SIGINT' },
      { pid: -54321, signal: 'SIGKILL' },
    ]);
    expect(result.aborted).toBe(true);
    expect(result.signalSent).toBe('SIGINT');
    expect(result.killedWithSigkill).toBe(true);
  });

  test('returns immediately without spawning when AbortSignal is already aborted', async () => {
    let spawned = false;
    const runner = createDefaultXctraceProcessRunner({
      spawnImpl: (() => {
        spawned = true;
        throw new Error('should not spawn');
      }) as unknown as typeof import('node:child_process').spawn,
    });

    const controller = new AbortController();
    controller.abort();
    const res = await runner.run('xcrun', ['xctrace', 'version'], { signal: controller.signal });
    expect(spawned).toBe(false);
    expect(res.aborted).toBe(true);
    expect(res.exitCode).toBeNull();
  });

  test('real POSIX subprocess: SIGINT flushes cleanly without SIGKILL escalation', async () => {
    if (process.platform === 'win32') return;
    const runner = createDefaultXctraceProcessRunner();
    const controller = new AbortController();

    // Subprocess traps SIGINT, writes FLUSHED_OK, and exits cleanly with 0
    const script = `
      process.on('SIGINT', () => {
        process.stdout.write('FLUSHED_OK');
        process.exit(0);
      });
      process.stdout.write('READY\\n');
      setInterval(() => {}, 1000);
    `;

    const runPromise = runner.run(process.execPath, ['-e', script], {
      signal: controller.signal,
      flushSignal: 'SIGINT',
      killGraceMs: 2_000,
    });

    setTimeout(() => controller.abort(), 150);
    const res = await runPromise;

    expect(res.aborted).toBe(true);
    expect(res.signalSent).toBe('SIGINT');
    expect(res.killedWithSigkill).toBe(false);
    expect(res.stdout).toContain('FLUSHED_OK');
    expect(res.exitCode).toBe(0);
  });

  test('real POSIX subprocess: ignores SIGINT and escalates to SIGKILL after killGraceMs on timeout', async () => {
    if (process.platform === 'win32') return;
    const runner = createDefaultXctraceProcessRunner();

    // Subprocess intentionally ignores SIGINT so runner must escalate to SIGKILL
    const script = `
      process.on('SIGINT', () => {
        process.stdout.write('IGNORED_SIGINT\\n');
      });
      setInterval(() => {}, 1000);
    `;

    const res = await runner.run(process.execPath, ['-e', script], {
      timeoutMs: 120,
      flushSignal: 'SIGINT',
      killGraceMs: 120,
    });

    expect(res.timedOut).toBe(true);
    expect(res.signalSent).toBe('SIGINT');
    expect(res.killedWithSigkill).toBe(true);
  });
});
