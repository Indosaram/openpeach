/**
 * @openpeach/cli — Unified Test, Media Record, Advanced Screenshot & Metro Open Handlers
 *
 * Bridges `openpeach test` (Maestro YAML, Detox Jest remap, Report Card, live drafting),
 * `openpeach record` (MP4/WebM/GIF/frames export), `openpeach screenshot` (crop, layers,
 * App Store batch YAML composer), and `openpeach open` (Metro/Expo/One dev server & bundle).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  installSkiaTextMeasurer,
  renderSceneWithSkia,
  type DevicePreset,
} from '../../../core/src/index.ts';
import {
  MaestroDraftSession,
  MaestroRunner,
  createLocalMaestroDriver,
  formatMaestroCompatMatrix,
  formatMaestroJUnitXml,
  scaffoldMaestroStarter,
  validateMaestroFlow,
  type MaestroOrientation,
  type MaestroSuiteResult,
} from '../../../qa/src/maestro-runner.ts';
import {
  generateAndVerifyMaestroFlow,
  slugifyGoal,
  type AiFlowProvider,
} from '../../../qa/src/ai-flow-generator.ts';
import { runAiPrDemo } from '../../../qa/src/pr-demo-runner.ts';
import { formatAiPrDemoMarkdown } from '../../../qa/src/pr-comment.ts';
import {
  generateReportCard,
  loadSavedIosResults,
  type ReportCardSideInput,
} from '../../../qa/src/report-card.ts';
import {
  installDeterministicRuntime,
  type DeterministicRuntimeHandle,
} from '../../../qa/src/deterministic-runtime.ts';
import { NetworkReplayTape } from '../../../qa/src/network-replay.ts';
import { auditSceneAccessibility } from '../../../qa/src/a11y-auditor.ts';
import { decodePngToRgba } from '../../../qa/src/simctl-oracle.ts';
import { startDetoxRpcServer } from '../sim-bridge.ts';
import {
  captureCroppedScreenshot,
  captureIsolatedLayers,
  exportOprecToMedia,
  parseCropArea,
  runAppStoreScreenshotPlan,
  type MediaExportFormat,
} from '../../../qa/src/media-export.ts';
import {
  discoverDetoxSuite,
  runDetoxJestSuite,
  scaffoldDetoxStarter,
} from '../../../detox/src/jest-remap.ts';
import type { QARunnerLike } from '../../../detox/src/index.ts';
import {
  discoverRunningDevServers,
  fetchMetroBundle,
  parseMetroTarget,
} from '../../../react-native/src/metro-connector.ts';
import { loadOpenPeachConfig } from '../../../core/src/openpeach-config.ts';
import { createAgentSession, describeScene, type AgentSession } from './agent.ts';

function createSessionQaProxy(session: AgentSession): QARunnerLike {
  return {
    get loop() {
      return session.loop as unknown as QARunnerLike['loop'];
    },
    get trace() {
      return session.qa.trace;
    },
    tap(testIDOrPoint) {
      return session.qa.tap(testIDOrPoint);
    },
    typeText(testID, value) {
      return session.qa.typeText(testID, value);
    },
    scroll(testID, deltaY) {
      return session.qa.scroll(testID, deltaY);
    },
    advanceFrames(count) {
      return session.qa.advanceFrames(count);
    },
  };
}

function getFlag(args: readonly string[], ...names: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    for (const name of names) {
      if (a === name && args[i + 1] !== undefined) return args[i + 1];
      if (a.startsWith(`${name}=`)) return a.slice(name.length + 1);
    }
  }
  return undefined;
}

function getRepeatableFlags(args: readonly string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === name && args[i + 1] !== undefined) {
      out.push(args[i + 1]!);
      i += 1;
    } else if (a.startsWith(`${name}=`)) {
      out.push(a.slice(name.length + 1));
    }
  }
  return out;
}

function collectPositionals(args: readonly string[], valueFlags: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (valueFlags.has(a)) {
      i += 1;
      continue;
    }
    if (a.startsWith('-')) continue;
    out.push(a);
  }
  return out;
}

export function isExtendedTestInvocation(args: readonly string[]): boolean {
  const first = args[0];
  if (
    first === 'init' ||
    first === 'validate' ||
    first === 'generate' ||
    first === 'pr-demo' ||
    first === 'start' ||
    first === 'keep' ||
    first === 'end' ||
    first === 'compare'
  ) {
    return true;
  }
  const extendedFlags = [
    '--report-card',
    '--config',
    '--format',
    '--env',
    '--include-tags',
    '--exclude-tags',
    '--ios-results',
    '--baseline-dir',
    '--network-tape',
    '--record-network',
    '--deterministic',
    '--freeze-time',
    '--seed',
    '--retries',
  ];
  if (
    args.includes('--list-compat') ||
    args.includes('--detox') ||
    args.some((a) => extendedFlags.some((f) => a === f || a.startsWith(`${f}=`)))
  ) {
    return true;
  }
  const valueFlags = new Set([
    '--device',
    '--out',
    '--test-output-dir',
    '--state-file',
    '--grep',
    '--screenshot',
    '--mode',
    '--app',
    '--target',
    '--project',
    '--port',
    '--config',
    '--format',
    '--output',
    '-o',
    '--env',
    '--include-tags',
    '--exclude-tags',
    '--ios-results',
    '--baseline-dir',
    '--threshold',
    '--channel-threshold',
    '--ignore-top-px',
    '--ignore-bottom-px',
    '--network-tape',
    '--record-network',
    '--freeze-time',
    '--seed',
    '--retries',
    '-t',
  ]);
  const pos = collectPositionals(args, valueFlags);
  if (pos.length > 0) {
    const target = pos[0]!;
    if (/\.(ya?ml|test\.[jt]sx?|spec\.[jt]sx?)$/i.test(target)) return true;
    if (fs.existsSync(target)) {
      const stat = fs.statSync(target);
      if (stat.isDirectory()) {
        const base = path.basename(target).toLowerCase();
        if (base === '.maestro' || base === 'maestro' || base === 'e2e' || base === 'detox') {
          return true;
        }
        try {
          const entries = fs.readdirSync(target);
          if (entries.some((e) => /\.ya?ml$/i.test(e) || /\.test\.[jt]sx?$/i.test(e))) {
            return true;
          }
        } catch {
          // ignore
        }
      }
    }
  }
  return false;
}

function flattenA11yElements(
  node: Record<string, any> | null | undefined,
  out: Array<{
    id?: string;
    testID?: string;
    type?: string;
    text?: string;
    label?: string;
    interactive?: boolean;
  }> = []
) {
  if (!node || typeof node !== 'object') return out;
  const role = typeof node.role === 'string' ? node.role : typeof node.type === 'string' ? node.type : undefined;
  const testID = typeof node.testID === 'string' ? node.testID : undefined;
  const text = typeof node.text === 'string' ? node.text : undefined;
  const label = typeof node.label === 'string' ? node.label : undefined;
  const interactive = Boolean(node.interactive || role === 'button' || role === 'textbox' || role === 'switch');
  if (testID || text || label || interactive) {
    out.push({ id: testID, testID, type: role === 'button' ? 'Button' : role === 'textbox' ? 'TextInput' : role, text, label, interactive });
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) flattenA11yElements(child, out);
  }
  return out;
}

export async function runExtendedTestCommand(
  args: string[],
  devicePreset: DevicePreset,
  cwd: string = process.cwd()
): Promise<number> {
  if (args.includes('--list-compat')) {
    console.log(formatMaestroCompatMatrix());
    return 0;
  }

  const first = args[0];
  if (first === 'init') {
    if (args.includes('--detox')) {
      const res = scaffoldDetoxStarter(cwd);
      console.log(
        `Scaffolded Detox starter:\n  config: ${res.configPath}\n  test:   ${res.exampleTestPath}`
      );
      return 0;
    }
    const res = scaffoldMaestroStarter(cwd);
    console.log(`Scaffolded Maestro starter flow: ${res.flowPath}`);
    return 0;
  }

  if (first === 'generate') {
    const genPos = collectPositionals(
      args.slice(1),
      new Set([
        '--provider',
        '--model',
        '--out',
        '--output',
        '-o',
        '--app',
        '--app-id',
        '--target',
        '--project',
        '--device',
        '--endpoint',
        '--recording',
      ])
    );
    const goal = genPos.join(' ').trim();
    if (!goal) {
      console.error(
        'Usage: openpeach test generate "<goal>" [--project <dir>] [--provider openai|anthropic|gemini|ollama|custom|local] [--out .maestro/gen.yaml]'
      );
      return 2;
    }
    const providerRaw = (getFlag(args, '--provider') ?? 'local').toLowerCase();
    const provider: AiFlowProvider =
      providerRaw === 'openai' ||
      providerRaw === 'anthropic' ||
      providerRaw === 'gemini' ||
      providerRaw === 'ollama' ||
      providerRaw === 'custom'
        ? providerRaw
        : 'local';
    const outPath = path.resolve(
      cwd,
      getFlag(args, '--out', '--output', '-o') ?? path.join('.maestro', `${slugifyGoal(goal)}.yaml`)
    );
    const recordingOutPath = getFlag(args, '--recording')
      ? path.resolve(cwd, getFlag(args, '--recording')!)
      : path.resolve(cwd, '.openpeach-artifacts', `${slugifyGoal(goal)}.oprec.json`);

    await installSkiaTextMeasurer();
    const projectFlag = getFlag(args, '--project');
    const resolvedProjectDir = projectFlag ? path.resolve(cwd, projectFlag) : undefined;
    const targetFlag = getFlag(args, '--target');
    const appTarget = getFlag(args, '--app', '--app-id') ?? (resolvedProjectDir ? path.basename(resolvedProjectDir) : 'demo');
    const session = await createAgentSession({
      target: targetFlag ?? (resolvedProjectDir ? undefined : appTarget === 'rn' ? 'rn' : 'demo'),
      projectDir: resolvedProjectDir,
      device: devicePreset.id,
    });
    try {
      const desc = describeScene(session);
      const driver = createLocalMaestroDriver(createSessionQaProxy(session), {
        platform: devicePreset.os === 'android' ? 'android' : 'ios',
        getRuntimeErrors: () => (session.getErrors?.() ?? []).map((e) => `${e.kind}: ${e.message}`),
        onLaunchApp: async () => {
          await session.reset();
        },
      });

      const result = await generateAndVerifyMaestroFlow({
        goal,
        provider,
        model: getFlag(args, '--model'),
        endpoint: getFlag(args, '--endpoint'),
        outPath,
        recordingOutPath,
        driver,
        screen: {
          appId: appTarget,
          device: devicePreset.id,
          describeText: JSON.stringify(desc, null, 2),
          elements: flattenA11yElements(desc.tree as Record<string, any>),
        },
      });

      if (args.includes('--json')) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.passed) {
        console.log(
          `GENERATED & VERIFIED (${result.stepCount} steps, ${result.attempts} attempt(s), ${result.durationMs}ms)\n  flow:      ${result.outPath}\n  recording: ${result.recordingPath}\n  rationale: ${result.rationale}`
        );
      } else {
        console.error(
          `GENERATION VERIFICATION FAILED\n  partial flow:   ${result.partialFlowPath}\n  failure bundle: ${result.failureBundleDir}`
        );
      }
      return result.passed ? 0 : 1;
    } finally {
      await session.dispose?.();
    }
  }

  if (first === 'pr-demo') {
    const explicitProjectFlag = getFlag(args, '--project');
    const projectDir = explicitProjectFlag ? path.resolve(cwd, explicitProjectFlag) : cwd;
    const diffFile = getFlag(args, '--diff-file');
    let diffText = '';
    if (diffFile && fs.existsSync(path.resolve(cwd, diffFile))) {
      diffText = fs.readFileSync(path.resolve(cwd, diffFile), 'utf8');
    } else {
      const proc = Bun.spawnSync(['git', 'diff', 'HEAD~1..HEAD'], { cwd: projectDir });
      diffText = proc.exitCode === 0 ? proc.stdout.toString('utf8') : '';
    }
    const outDir = path.resolve(cwd, getFlag(args, '--out-dir', '--out') ?? '.openpeach-artifacts/pr-demo');
    const previewUrl = getFlag(args, '--preview-url') ?? (process.env.OP_PR_PREVIEW_URL || undefined);
    const providerRaw = (getFlag(args, '--provider') ?? 'local').toLowerCase();
    const provider: AiFlowProvider =
      providerRaw === 'openai' ||
      providerRaw === 'anthropic' ||
      providerRaw === 'gemini' ||
      providerRaw === 'ollama' ||
      providerRaw === 'custom'
        ? providerRaw
        : 'local';

    await installSkiaTextMeasurer();
    const targetFlag = getFlag(args, '--target');
    const appTarget = getFlag(args, '--app', '--app-id') ?? (explicitProjectFlag ? path.basename(projectDir) : 'demo');
    const session = await createAgentSession({
      target: targetFlag ?? (explicitProjectFlag ? undefined : appTarget === 'rn' ? 'rn' : 'demo'),
      projectDir: explicitProjectFlag ? projectDir : undefined,
      device: devicePreset.id,
    });
    try {
      const desc = describeScene(session);
      const driver = createLocalMaestroDriver(createSessionQaProxy(session), {
        platform: devicePreset.os === 'android' ? 'android' : 'ios',
        getRuntimeErrors: () => (session.getErrors?.() ?? []).map((e) => `${e.kind}: ${e.message}`),
        onLaunchApp: async () => {
          await session.reset();
        },
      });

      const report = await runAiPrDemo({
        diffText,
        provider,
        model: getFlag(args, '--model'),
        outDir,
        previewUrl,
        driver,
        screen: {
          appId: appTarget,
          device: devicePreset.id,
          describeText: JSON.stringify(desc, null, 2),
          elements: flattenA11yElements(desc.tree as Record<string, any>),
        },
      });
      const markdown = formatAiPrDemoMarkdown(report);
      const commentOut = getFlag(args, '--comment-out');
      if (commentOut) {
        const absComment = path.resolve(cwd, commentOut);
        fs.mkdirSync(path.dirname(absComment), { recursive: true });
        fs.writeFileSync(absComment, markdown);
      }
      if (args.includes('--json')) {
        console.log(JSON.stringify({ report, markdown }, null, 2));
      } else {
        console.log(markdown);
      }
      return report.passed ? 0 : 1;
    } finally {
      await session.dispose?.();
    }
  }

  if (first === 'validate') {
    const validatePos = collectPositionals(
      args.slice(1),
      new Set(['--device', '--out', '--output', '-o'])
    );
    const flowPath = validatePos[0];
    if (!flowPath) {
      console.error('Usage: openpeach test validate <flow.yaml>');
      return 2;
    }
    const res = validateMaestroFlow(path.resolve(cwd, flowPath));
    if (args.includes('--json')) {
      console.log(JSON.stringify(res, null, 2));
    } else if (res.valid) {
      console.log(`VALID ${flowPath} (${res.commandCount} step(s))`);
    } else {
      console.error(`INVALID ${flowPath}:\n${res.errors.map((e) => `  - ${e}`).join('\n')}`);
    }
    return res.valid ? 0 : 1;
  }

  if (first === 'start' || first === 'keep' || first === 'end') {
    const statePath = getFlag(args, '--state-file');
    if (first === 'start') {
      const appId = getFlag(args, '--app', '--app-id');
      MaestroDraftSession.start({ statePath, appId });
      console.log(
        'Started live Maestro flow draft. Run actions then `openpeach test keep` / `openpeach test end --output <path>`.'
      );
      return 0;
    }
    const draft = MaestroDraftSession.load(statePath);
    if (first === 'keep') {
      const kept = draft.keep();
      console.log(`Kept ${kept.length} step(s) (${draft.getState().commands.length} total in draft).`);
      return 0;
    }
    const outputPath = getFlag(args, '--output', '-o') ?? path.join(cwd, '.maestro', 'draft.yaml');
    const ended = draft.end(path.resolve(cwd, outputPath));
    console.log(`Saved Maestro flow (${ended.commandCount} step(s)) to ${ended.outPath}`);
    return 0;
  }

  const reportCardFlag = args.find((a) => a === '--report-card' || a.startsWith('--report-card='));
  const isCompare = first === 'compare' || Boolean(reportCardFlag);
  const reportMode: 'full' | 'minimal' =
    reportCardFlag === '--report-card=minimal' ? 'minimal' : 'full';

  const valueFlags = new Set([
    '--device',
    '--out',
    '--test-output-dir',
    '--state-file',
    '--grep',
    '--screenshot',
    '--mode',
    '--app',
    '--target',
    '--project',
    '--port',
    '--config',
    '--format',
    '--output',
    '-o',
    '--env',
    '--include-tags',
    '--exclude-tags',
    '--ios-results',
    '--baseline-dir',
    '--threshold',
    '--channel-threshold',
    '--ignore-top-px',
    '--ignore-bottom-px',
    '--network-tape',
    '--record-network',
    '--freeze-time',
    '--seed',
    '--retries',
    '-t',
  ]);
  const positionals = collectPositionals(
    isCompare && first === 'compare' ? args.slice(1) : args,
    valueFlags
  );
  const targetPath = positionals[0];

  const isDetoxRequested =
    args.includes('--detox') ||
    Boolean(getFlag(args, '--config')) ||
    Boolean(
      targetPath &&
        /(?:^|[\\/])(?:e2e|detox)(?:[\\/]|$)|\.test\.[jt]sx?$|\.spec\.[jt]sx?$/i.test(targetPath)
    );

  if (isDetoxRequested) {
    const discovered = discoverDetoxSuite(cwd, targetPath);
    if (!discovered.found) {
      console.error(
        'No Detox suite found (checked e2e/, test/e2e/, detox/). Run `openpeach test init --detox` to scaffold one.'
      );
      return 1;
    }

    const explicitApp = getFlag(args, '--app');
    let localSession: AgentSession | null = null;
    let rpcServer: ReturnType<typeof startDetoxRpcServer> | null = null;
    let appUrlOrPort: string | undefined = explicitApp;

    try {
      if (!explicitApp) {
        await installSkiaTextMeasurer();
        const projectFlag = getFlag(args, '--project');
        localSession = await createAgentSession({
          target: getFlag(args, '--target'),
          projectDir: projectFlag ? path.resolve(cwd, projectFlag) : undefined,
          device: devicePreset.id,
        });
        const shotOutDir = getFlag(args, '--out')
          ? path.resolve(cwd, getFlag(args, '--out')!)
          : undefined;
        rpcServer = startDetoxRpcServer(localSession, {
          port: 0,
          screenshotsDir: shotOutDir,
        });
        appUrlOrPort = rpcServer.url;
      }

      const res = await runDetoxJestSuite({
        cwd,
        target: targetPath,
        config: getFlag(args, '--config'),
        testNamePattern: getFlag(args, '-t', '--grep'),
        watch: args.includes('--watch'),
        app: appUrlOrPort,
        outDir: getFlag(args, '--out') ? path.resolve(cwd, getFlag(args, '--out')!) : undefined,
      });
      if (args.includes('--json')) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(
          `Detox suite ${res.passed ? 'PASS' : 'FAIL'} (runner=${res.runner}, exit=${res.exitCode}, ${res.durationMs}ms)`
        );
      }
      return res.passed ? 0 : 1;
    } finally {
      rpcServer?.stop();
      if (localSession) await localSession.dispose?.();
    }
  }

  // Maestro YAML workspace / flow execution
  const maestroTarget = targetPath
    ? path.resolve(cwd, targetPath)
    : fs.existsSync(path.join(cwd, '.maestro'))
      ? path.join(cwd, '.maestro')
      : path.join(cwd, 'maestro');

  const includeTags = getFlag(args, '--include-tags')
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const excludeTags = getFlag(args, '--exclude-tags')
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const envMap: Record<string, string> = {};
  for (const pair of getRepeatableFlags(args, '--env')) {
    const eq = pair.indexOf('=');
    if (eq > 0) envMap[pair.slice(0, eq)] = pair.slice(eq + 1);
  }

  // Deterministic runtime sandbox (--deterministic, --freeze-time, --seed)
  const deterministicFlag = args.includes('--deterministic');
  const freezeTimeFlag = getFlag(args, '--freeze-time');
  const seedRaw = getFlag(args, '--seed');
  const parsedSeed =
    seedRaw !== undefined && Number.isFinite(Number(seedRaw))
      ? Math.trunc(Number(seedRaw))
      : deterministicFlag
        ? 42
        : undefined;
  const retriesRaw = getFlag(args, '--retries');
  const retries =
    retriesRaw !== undefined && Number.isFinite(Number(retriesRaw)) && Number(retriesRaw) >= 0
      ? Math.floor(Number(retriesRaw))
      : 0;

  const networkTapePath = getFlag(args, '--network-tape');
  const recordNetworkPath = getFlag(args, '--record-network');
  let deterministicHandle: DeterministicRuntimeHandle | null = null;
  let networkTape: NetworkReplayTape | undefined;
  let restoreNetwork: (() => void) | null = null;
  let session: AgentSession | null = null;
  let bodyThrew = false;

  try {
    if (deterministicFlag || freezeTimeFlag !== undefined || parsedSeed !== undefined) {
      deterministicHandle = installDeterministicRuntime({
        freezeTimeIso: freezeTimeFlag ?? (deterministicFlag ? '2026-01-01T00:00:00.000Z' : undefined),
        seed: parsedSeed,
        locale: deterministicFlag ? 'en-US' : undefined,
        timeZone: deterministicFlag ? 'UTC' : undefined,
      });
    }

    // Network replay tape (--network-tape <path> / --record-network <path>)
    if (networkTapePath) {
      networkTape = NetworkReplayTape.loadFromFile(path.resolve(cwd, networkTapePath));
      restoreNetwork = networkTape.installGlobalNetwork({ strict: true });
    } else if (recordNetworkPath) {
      const origFetch = globalThis.fetch;
      networkTape = new NetworkReplayTape();
      restoreNetwork = networkTape.installGlobalNetwork({
        fallbackFetch: origFetch,
        recordOnMiss: true,
        strict: false,
      });
    }

    await installSkiaTextMeasurer();
    const projectFlag = getFlag(args, '--project');
    session = await createAgentSession({
      target: getFlag(args, '--target'),
      projectDir: projectFlag ? path.resolve(cwd, projectFlag) : undefined,
      device: devicePreset.id,
    });
    const activeSession = session;
    const outDir = getFlag(args, '--out', '--test-output-dir')
      ? path.resolve(cwd, getFlag(args, '--out', '--test-output-dir')!)
      : undefined;

    const screenshotsCaptured: Array<{ name: string; png: Uint8Array }> = [];
    const renderShot = async (): Promise<Uint8Array | null> => {
      if (!activeSession.loop.scene) return null;
      const rendered = await renderSceneWithSkia(activeSession.loop.scene, {
        device: activeSession.device.id,
        width: activeSession.device.width,
        height: activeSession.device.height,
        scale: activeSession.device.scale,
      });
      return rendered.png;
    };

    // Track full Maestro device/session lifecycle state across all driver callbacks
    const maestroState = {
      running: true,
      killed: false,
      lastLink: null as string | null,
      location: null as { lat: number; lon: number } | null,
      travelWaypoints: [] as Array<{ lat: number; lon: number }>,
      mediaFiles: [] as string[],
      permissions: {} as Record<string, string>,
      orientation: (activeSession.device.width > activeSession.device.height
        ? 'landscape'
        : 'portrait') as MaestroOrientation,
      airplaneMode: false,
      clearStateCount: 0,
      clearKeychainCount: 0,
      backCount: 0,
      consoleLogs: [] as string[],
    };

    const driver = createLocalMaestroDriver(createSessionQaProxy(activeSession), {
      platform: activeSession.device.os === 'android' ? 'android' : 'ios',
      consoleLogs: maestroState.consoleLogs,
      getRuntimeErrors: () => (activeSession.getErrors?.() ?? []).map((e) => `${e.kind}: ${e.message}`),
      onLaunchApp: async (opts) => {
        maestroState.running = true;
        maestroState.killed = false;
        if (opts?.permissions) {
          Object.assign(maestroState.permissions, opts.permissions);
        }
        await activeSession.reset();
      },
      onStopApp: async (appId) => {
        maestroState.running = false;
        maestroState.consoleLogs.push(`[maestro] stopApp ${appId ?? activeSession.appName}`);
      },
      onKillApp: async (appId) => {
        maestroState.running = false;
        maestroState.killed = true;
        maestroState.consoleLogs.push(`[maestro] killApp ${appId ?? activeSession.appName}`);
      },
      onOpenLink: async (url) => {
        maestroState.lastLink = url;
        maestroState.consoleLogs.push(`[maestro] openLink ${url}`);
        await activeSession.openURL?.(url);
        await activeSession.flushAsync?.();
      },
      onSetLocation: async (lat, lon) => {
        maestroState.location = { lat, lon };
        maestroState.consoleLogs.push(`[maestro] setLocation ${lat},${lon}`);
      },
      onTravel: async (waypoints, speed) => {
        maestroState.travelWaypoints.push(...waypoints);
        if (waypoints.length > 0) {
          maestroState.location = { ...waypoints[waypoints.length - 1]! };
        }
        maestroState.consoleLogs.push(
          `[maestro] travel ${waypoints.length} waypoints (speed=${speed ?? 40})`
        );
      },
      onClearState: async (appId) => {
        maestroState.clearStateCount += 1;
        maestroState.consoleLogs.push(`[maestro] clearState ${appId ?? activeSession.appName}`);
        await activeSession.reset();
      },
      onClearKeychain: async () => {
        maestroState.clearKeychainCount += 1;
        maestroState.consoleLogs.push('[maestro] clearKeychain');
      },
      onAddMedia: async (files) => {
        maestroState.mediaFiles.push(...files);
        maestroState.consoleLogs.push(`[maestro] addMedia ${files.join(', ')}`);
      },
      onBack: async () => {
        maestroState.backCount += 1;
        activeSession.loop.enqueueInput({ type: 'key', key: 'Escape' });
        activeSession.loop.step();
        await activeSession.flushAsync?.();
      },
      onSetPermissions: async (permissions) => {
        Object.assign(maestroState.permissions, permissions);
        maestroState.consoleLogs.push(`[maestro] setPermissions ${JSON.stringify(permissions)}`);
      },
      onSetOrientation: async (orientation) => {
        maestroState.orientation = orientation;
        maestroState.consoleLogs.push(`[maestro] setOrientation ${orientation}`);
      },
      onSetAirplaneMode: async (enabled) => {
        maestroState.airplaneMode = enabled;
        maestroState.consoleLogs.push(`[maestro] setAirplaneMode ${enabled}`);
      },
      onScreenshot: async (name: string) => {
        await activeSession.flushAsync?.();
        const png = await renderShot();
        if (!png) return '';
        screenshotsCaptured.push({ name, png });
        const shotDir = outDir ?? os.tmpdir();
        fs.mkdirSync(shotDir, { recursive: true });
        const shotPath = path.join(shotDir, `${name.replace(/[^a-zA-Z0-9._-]/g, '_')}.png`);
        fs.writeFileSync(shotPath, png);
        return shotPath;
      },
    });

    const runner = new MaestroRunner({
      driver,
      env: envMap,
      screenshotsDir: outDir,
      failureOutDir: outDir,
      seed: parsedSeed,
      networkTape,
      retries,
      renderScreenshot: renderShot,
    });
    const suiteResult: MaestroSuiteResult = await runner.runWorkspace(maestroTarget, {
      includeTags,
      excludeTags,
      retries,
    });

    const formatFlag = getFlag(args, '--format');
    if (formatFlag === 'junit') {
      const xml = formatMaestroJUnitXml(suiteResult);
      const outPath = getFlag(args, '--output', '-o');
      if (outPath) {
        const abs = path.resolve(cwd, outPath);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, xml, 'utf8');
        console.log(`Wrote JUnit XML report to ${abs}`);
      } else {
        console.log(xml);
      }
    } else if (args.includes('--json') && !isCompare) {
      console.log(JSON.stringify(suiteResult, null, 2));
    } else if (!isCompare) {
      console.log(
        `Maestro Suite: ${suiteResult.passed ? 'PASS' : 'FAIL'} (${suiteResult.passedFlows}/${suiteResult.totalFlows} flows, ${suiteResult.durationMs}ms)`
      );
      for (const flow of suiteResult.flows) {
        console.log(
          `  [${flow.passed ? 'PASS' : 'FAIL'}] ${flow.filePath ? path.basename(flow.filePath) : flow.name} (${flow.steps.length} steps, ${flow.durationMs}ms)${flow.flaky ? ' [FLAKY]' : ''}${flow.failureBundle ? ` -> bundle: ${flow.failureBundle.dir}` : ''}`
        );
        if (!flow.passed && flow.error) {
          console.error(`         ${flow.error}`);
        }
      }
    }

    if (isCompare) {
      const iosResultsDir = getFlag(args, '--ios-results');
      const baselineDir = getFlag(args, '--baseline-dir');
      const thresholdRaw = getFlag(args, '--threshold');
      const threshold = thresholdRaw ? Number(thresholdRaw) : 0.5;
      const channelThresholdRaw = getFlag(args, '--channel-threshold');
      const channelThreshold = channelThresholdRaw ? Number(channelThresholdRaw) : 0;
      const ignoreTopPxRaw = getFlag(args, '--ignore-top-px');
      const ignoreTopPx = ignoreTopPxRaw ? Number(ignoreTopPxRaw) : 0;
      const ignoreBottomPxRaw = getFlag(args, '--ignore-bottom-px');
      const ignoreBottomPx = ignoreBottomPxRaw ? Number(ignoreBottomPxRaw) : 0;
      const reportOutDir = outDir ?? path.join(cwd, 'openpeach-report-card');
      const finalTree = describeScene(activeSession).tree;

      // Optional WCAG 2.1 audit over final rendered frame
      let wcagAudit: ReturnType<typeof auditSceneAccessibility> | undefined;
      if (activeSession.loop.scene) {
        try {
          const lastPng =
            screenshotsCaptured.length > 0
              ? screenshotsCaptured[screenshotsCaptured.length - 1]!.png
              : await renderShot();
          if (lastPng) {
            const decoded = await decodePngToRgba(lastPng);
            wcagAudit = auditSceneAccessibility(
              activeSession.loop.scene,
              decoded.rgba,
              decoded.width,
              decoded.height,
              activeSession.device.scale,
              { platform: activeSession.device.os === 'android' ? 'android' : 'ios' }
            );
          }
        } catch {
          // Best-effort WCAG audit
        }
      }

      const openpeachSide: ReportCardSideInput = {
        durationMs: suiteResult.durationMs,
        tests: suiteResult.flows.map((f) => ({
          name: f.filePath ? path.basename(f.filePath) : f.name,
          passed: f.passed,
          durationMs: f.durationMs,
          error: f.error,
        })),
        screenshots: screenshotsCaptured.map((s) => ({
          name: s.name,
          pngBytes: s.png,
        })),
        accessibilityTrees: finalTree ? [{ name: 'final', tree: finalTree }] : [],
      };

      const hasExternalBaseline = Boolean(iosResultsDir || baselineDir);
      let iosSide: ReportCardSideInput | undefined;
      if (iosResultsDir) {
        const loaded = await loadSavedIosResults(path.resolve(cwd, iosResultsDir));
        iosSide = {
          durationMs: loaded.durationMs,
          appearance: loaded.appearance,
          tests: loaded.tests,
          screenshots: loaded.screenshots.map((s) => ({ name: s.name, pngPath: s.path })),
          accessibilityTrees: loaded.accessibilityTrees,
        };
      }

      const effectiveMode = hasExternalBaseline ? reportMode : 'self-check-only';
      const selfCheckWarning = hasExternalBaseline
        ? undefined
        : 'No --ios-results or --baseline-dir provided; running in self-check-only mode (grade: null). Pass --ios-results <dir> or --baseline-dir <dir> for parity grading.';

      const card = await generateReportCard({
        ...(iosSide ? { ios: iosSide } : {}),
        ...(baselineDir ? { baselineDir: path.resolve(cwd, baselineDir) } : {}),
        openpeach: openpeachSide,
        outDir: reportOutDir,
        threshold: Number.isFinite(threshold) ? threshold : 0.5,
        channelThreshold: Number.isFinite(channelThreshold) ? channelThreshold : 0,
        ignoreTopPx: Number.isFinite(ignoreTopPx) ? ignoreTopPx : 0,
        ignoreBottomPx: Number.isFinite(ignoreBottomPx) ? ignoreBottomPx : 0,
        mode: effectiveMode,
        warning: selfCheckWarning,
        wcagAudit,
        title: `OpenPeach Report Card (${devicePreset.id})`,
      });

      if (args.includes('--json')) {
        console.log(
          JSON.stringify(
            effectiveMode === 'minimal' ? card.minimalSummary : card.report,
            null,
            2
          )
        );
      } else {
        if (selfCheckWarning) {
          console.warn(`WARNING: ${selfCheckWarning}`);
        }
        const scoreText =
          card.gradeResult.score !== null
            ? `${card.gradeResult.score}/100 (${card.gradeResult.grade})`
            : 'N/A (self-check-only)';
        console.log(
          `OpenPeach Report Card: ${card.gradeResult.passed ? 'PASS' : 'FAIL'} — Score ${scoreText}\n  JSON: ${card.reportJsonPath}\n  HTML: ${card.reportHtmlPath}`
        );
      }
      return suiteResult.passed && card.gradeResult.passed ? 0 : 1;
    }

    return suiteResult.passed ? 0 : 1;
  } catch (err) {
    bodyThrew = true;
    throw err;
  } finally {
    let firstCleanupError: unknown = null;
    let hasCleanupError = false;
    const recordCleanupError = (err: unknown) => {
      if (!hasCleanupError) {
        hasCleanupError = true;
        firstCleanupError = err;
      }
    };
    try {
      if (recordNetworkPath && networkTape) {
        networkTape.saveToFile(path.resolve(cwd, recordNetworkPath));
      }
    } catch (err) {
      recordCleanupError(err);
    }
    try {
      restoreNetwork?.();
    } catch (err) {
      recordCleanupError(err);
    }
    try {
      deterministicHandle?.restore();
    } catch (err) {
      recordCleanupError(err);
    }
    try {
      await session?.dispose?.();
    } catch (err) {
      recordCleanupError(err);
    }
    if (!bodyThrew && hasCleanupError) {
      throw firstCleanupError;
    }
  }
}

export async function runMediaRecordCommand(
  args: string[],
  devicePreset: DevicePreset,
  cwd: string = process.cwd()
): Promise<number> {
  const first = args[0];
  let oprecInput: string | undefined;
  let formatRaw = getFlag(args, '--format');
  const framesFlag = getFlag(args, '--frames');
  const outArg = getFlag(args, '--output', '--out', '-o');
  const fpsFlag = getFlag(args, '--fps');

  if (first === 'render') {
    const renderPos = collectPositionals(
      args.slice(1),
      new Set([
        '--format',
        '--frames',
        '--output',
        '--out',
        '-o',
        '--fps',
        '--device',
        '--target',
        '--project',
      ])
    );
    if (renderPos[0]) {
      oprecInput = path.resolve(cwd, renderPos[0]);
    }
  }
  if (!formatRaw && framesFlag) {
    formatRaw = 'frames';
  }
  if (!formatRaw && outArg) {
    const ext = path.extname(outArg).toLowerCase();
    if (ext === '.mp4') formatRaw = 'mp4';
    else if (ext === '.webm') formatRaw = 'webm';
    else if (ext === '.gif') formatRaw = 'gif';
  }
  const format = (formatRaw ?? 'mp4').toLowerCase() as MediaExportFormat;
  const outPath = outArg
    ? path.resolve(cwd, outArg)
    : path.join(os.tmpdir(), format === 'frames' ? 'openpeach-frames' : `openpeach-recording.${format}`);

  await installSkiaTextMeasurer();
  let source: Parameters<typeof exportOprecToMedia>[0];
  if (oprecInput) {
    source = oprecInput;
  } else {
    const session = await createAgentSession({
      target: getFlag(args, '--target'),
      projectDir: getFlag(args, '--project'),
      device: devicePreset.id,
    });
    try {
      const snapshotScene = (scene: unknown) => JSON.parse(JSON.stringify(scene));
      const frames = [];
      if (session.loop.scene) frames.push(snapshotScene(session.loop.scene));
      for (let i = 0; i < 4; i++) {
        session.loop.step();
        if (session.loop.scene) frames.push(snapshotScene(session.loop.scene));
      }
      source = frames;
    } finally {
      await session.dispose?.();
    }
  }

  const res = await exportOprecToMedia(source, {
    format,
    outPath,
    device: devicePreset.id,
    fps: fpsFlag ? Number(fpsFlag) : 30,
    frameCount: framesFlag ? Number(framesFlag) : undefined,
  });

  if (args.includes('--json')) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(
      `Exported ${res.format} (${res.frameCount} frame(s), ${res.bytes} bytes) -> ${res.outputPath}`
    );
  }
  return 0;
}

export async function runAdvancedScreenshotCommand(
  args: string[],
  devicePreset: DevicePreset,
  cwd: string = process.cwd()
): Promise<number> {
  const sub = args[0];
  await installSkiaTextMeasurer();

  if (sub === 'appstore') {
    const planPath = getFlag(args, '--plan');
    if (!planPath) {
      console.error(
        'Usage: openpeach screenshot appstore --plan <plan.yaml> [--capture-only|--compose-only] [--out <dir>]'
      );
      return 2;
    }
    const resolvedPlan = path.resolve(cwd, planPath);
    const outDir = path.resolve(
      cwd,
      getFlag(args, '--out', '--output') ?? path.join(path.dirname(resolvedPlan), 'screenshots-out')
    );
    const res = await runAppStoreScreenshotPlan(resolvedPlan, {
      outDir,
      baseDir: path.dirname(resolvedPlan),
      captureOnly: args.includes('--capture-only'),
      composeOnly: args.includes('--compose-only'),
    });
    if (args.includes('--json')) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(
        `App Store screenshots complete: ${res.manifest.outputs.length} asset(s), manifest -> ${res.manifestPath}`
      );
    }
    return 0;
  }

  const session = await createAgentSession({
    target: getFlag(args, '--target'),
    projectDir: getFlag(args, '--project'),
    device: devicePreset.id,
  });
  try {
    if (!session.loop.scene) {
      console.error('Cannot capture screenshot: active scene is empty.');
      return 1;
    }

    if (sub === 'layers') {
      const rawIds = getFlag(args, '--ids');
      if (!rawIds) {
        console.error('Usage: openpeach screenshot layers --ids <testID,testID,...> [--out-dir <dir>]');
        return 2;
      }
      const ids = rawIds
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const outDir = path.resolve(
        cwd,
        getFlag(args, '--out-dir', '--out') ?? path.join(os.tmpdir(), 'openpeach-layers')
      );
      const res = await captureIsolatedLayers(session.loop.scene, ids, {
        outDir,
        device: session.device.id,
      });
      if (args.includes('--json')) {
        console.log(JSON.stringify(res.manifest, null, 2));
      } else {
        console.log(
          `Captured ${res.manifest.layers.length} isolated layer(s) -> ${path.join(outDir, 'manifest.json')}`
        );
      }
      return 0;
    }

    const areaRaw = getFlag(args, '--area', '--rect', '--crop');
    const nodeId = getFlag(args, '--id', '--testid');
    const nodeText = getFlag(args, '--text');
    const outPath = path.resolve(
      cwd,
      getFlag(args, '--output', '--out', '-o', '--file', '--path') ??
        path.join(os.tmpdir(), 'openpeach-screenshot.png')
    );

    const shot = await captureCroppedScreenshot(session.loop.scene, {
      device: session.device.id,
      area: areaRaw ? parseCropArea(areaRaw) : undefined,
      id: nodeId,
      text: nodeText,
      noShell: args.includes('--no-shell'),
      shellOnly: args.includes('--shell-only'),
      outPath,
    });

    if (args.includes('--base64')) {
      console.log(Buffer.from(shot.png).toString('base64'));
    } else if (args.includes('--json')) {
      console.log(
        JSON.stringify(
          {
            path: shot.outputPath ?? outPath,
            width: shot.width,
            height: shot.height,
            scale: shot.scale,
            bytes: shot.png.byteLength,
            cropLogicalRect: shot.logicalRect,
          },
          null,
          2
        )
      );
    } else {
      console.log(
        `SAVED ${shot.outputPath ?? outPath} (${shot.width}x${shot.height}@${shot.scale}x, ${shot.png.byteLength} bytes)`
      );
    }
    return 0;
  } finally {
    await session.dispose?.();
  }
}

export async function runMetroOpenCommand(
  targetInput: string | undefined,
  args: string[],
  devicePreset: DevicePreset,
  cwd: string = process.cwd()
): Promise<number> {
  const projectRoot = path.resolve(cwd, getFlag(args, '--project-root') ?? '.');
  const loadedConfig = await loadOpenPeachConfig(projectRoot);
  const platform: 'ios' | 'android' = devicePreset.os === 'android' ? 'android' : 'ios';

  if (!targetInput) {
    const discovered = await discoverRunningDevServers();
    if (args.includes('--json')) {
      console.log(JSON.stringify({ servers: discovered }, null, 2));
    } else if (discovered.length === 0) {
      console.log(
        'No running Metro/Expo/One dev servers found on default ports (8081, 8082, 19000, 19001, 19006, 3000).\nStart your dev server or pass a port/path: openpeach open 8081 | openpeach open ./your-app'
      );
    } else {
      console.log('Running dev servers:');
      for (const s of discovered) {
        console.log(`  - ${s.kind} at ${s.url} (port ${s.port})`);
      }
    }
    return 0;
  }

  const parsed = parseMetroTarget(targetInput);
  const fetched = await fetchMetroBundle(parsed, {
    platform,
    dev: !args.includes('--prod'),
    projectRoot,
    config: loadedConfig?.config,
  });

  if (args.includes('--json')) {
    console.log(
      JSON.stringify(
        {
          target: parsed,
          platform,
          device: devicePreset.id,
          bundleUrl: fetched.bundleUrl,
          serverUrl: fetched.serverUrl,
          bundleBytes: fetched.bytes,
          hasSourceMap: Boolean(fetched.sourceMap),
          configPath: loadedConfig?.configPath ?? null,
          configApplied: fetched.configApplied,
        },
        null,
        2
      )
    );
  } else {
    console.log(
      `Connected to ${parsed.kind} (${fetched.bundleUrl ?? parsed.input}) for ${devicePreset.id} (${platform}) — bundle ${fetched.bytes} bytes${loadedConfig?.configPath ? `, config=${path.basename(loadedConfig.configPath)}` : ''}`
    );
  }
  return 0;
}
