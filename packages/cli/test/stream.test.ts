import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodeRgbaToPng } from '../../core/src/skia-renderer.ts';
import {
  InvalidStreamInputError,
  LocalSimulatorStreamManager,
  buildSanitizedAndroidInputArgs,
  buildSanitizedIosSimctlInput,
  discoverLocalNativeSimulators,
  parseAdbDevicesOutput,
  parseSimctlBootedJson,
  renderStreamViewerHtml,
  runStreamCommand,
  validateSafeOpenUrl,
  type CommandRunner,
  type LocalNativeSimulator,
} from '../src/commands/stream.ts';

const activeManagers: LocalSimulatorStreamManager[] = [];
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeManagers.length > 0) {
    await activeManagers.pop()!.stopAll();
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function makeSolidPng(r: number, g: number, b: number): Promise<Uint8Array> {
  const w = 16;
  const h = 16;
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  return encodeRgbaToPng(rgba, w, h);
}

describe('local native simulator discovery', () => {
  test('parses simctl booted JSON and adb devices -l with mocked command runner', async () => {
    const simctlJson = JSON.stringify({
      devices: {
        'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [
          {
            udid: '11111111-2222-3333-4444-555555555555',
            name: 'iPhone 16 Pro',
            state: 'Booted',
            isAvailable: true,
          },
          {
            udid: 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE',
            name: 'iPhone SE',
            state: 'Shutdown',
            isAvailable: true,
          },
        ],
      },
    });
    const adbOut = [
      'List of devices attached',
      'emulator-5554          device product:sdk_gphone64_arm64 model:Pixel_9_Pro device:emu64a transport_id:1',
      'emulator-5556          offline transport_id:2',
      'FA89C1A01234           unauthorized transport_id:3',
      '',
    ].join('\n');

    expect(parseSimctlBootedJson(simctlJson).length).toBe(1);
    expect(parseAdbDevicesOutput(adbOut).length).toBe(1);

    const calls: Array<{ cmd: string; args: string[] }> = [];
    const runner: CommandRunner = (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'xcrun') return { exitCode: 0, stdout: simctlJson, stderr: '' };
      if (cmd === 'adb') return { exitCode: 0, stdout: adbOut, stderr: '' };
      return { exitCode: 1, stdout: '', stderr: 'not found' };
    };

    const sims = await discoverLocalNativeSimulators({
      platform: 'darwin',
      runner,
    });

    expect(calls.length).toBe(2);
    expect(sims.length).toBe(2);
    expect(sims[0]).toMatchObject({
      id: 'ios-11111111-2222-3333-4444-555555555555',
      platform: 'ios',
      name: 'iPhone 16 Pro',
      udid: '11111111-2222-3333-4444-555555555555',
      runtime: 'iOS 18 2',
      state: 'booted',
    });
    expect(sims[1]).toMatchObject({
      id: 'android-emulator-5554',
      platform: 'android',
      name: 'Pixel 9 Pro',
      serial: 'emulator-5554',
      model: 'Pixel_9_Pro',
      transportId: '1',
      state: 'booted',
    });
  });
});

describe('strict input sanitization against shell injection', () => {
  test('builds sanitized argv arrays for valid Android and iOS inputs', () => {
    expect(buildSanitizedAndroidInputArgs('emulator-5554', { type: 'tap', x: 120.4, y: 340.7 })).toEqual({
      command: 'adb',
      args: ['-s', 'emulator-5554', 'shell', 'input', 'tap', '120', '341'],
    });
    expect(
      buildSanitizedAndroidInputArgs('emulator-5554', {
        type: 'swipe',
        x1: 100,
        y1: 500,
        x2: 100,
        y2: 100,
        durationMs: 300,
      })
    ).toEqual({
      command: 'adb',
      args: ['-s', 'emulator-5554', 'shell', 'input', 'swipe', '100', '500', '100', '100', '300'],
    });
    expect(
      buildSanitizedAndroidInputArgs('emulator-5554', { type: 'text', text: 'hello world' })
    ).toEqual({
      command: 'adb',
      args: ['-s', 'emulator-5554', 'shell', 'input', 'text', "'hello%sworld'"],
    });
    expect(
      buildSanitizedAndroidInputArgs('emulator-5554', {
        type: 'openurl',
        url: 'https://openpeach.dev/app/home',
      })
    ).toEqual({
      command: 'adb',
      args: [
        '-s',
        'emulator-5554',
        'shell',
        'am',
        'start',
        '-a',
        'android.intent.action.VIEW',
        '-d',
        "'https://openpeach.dev/app/home'",
      ],
    });
    expect(buildSanitizedAndroidInputArgs('emulator-5554', { type: 'key', key: 'Enter' })).toEqual({
      command: 'adb',
      args: ['-s', 'emulator-5554', 'shell', 'input', 'keyevent', 'KEYCODE_ENTER'],
    });
    expect(buildSanitizedAndroidInputArgs('emulator-5554', { type: 'key', key: 66 })).toEqual({
      command: 'adb',
      args: ['-s', 'emulator-5554', 'shell', 'input', 'keyevent', '66'],
    });

    expect(
      buildSanitizedIosSimctlInput('11111111-2222-3333-4444-555555555555', {
        type: 'openurl',
        url: 'myapp://settings/profile',
      })
    ).toEqual({
      command: 'xcrun',
      args: ['simctl', 'openurl', '11111111-2222-3333-4444-555555555555', 'myapp://settings/profile'],
    });
    expect(
      buildSanitizedIosSimctlInput('11111111-2222-3333-4444-555555555555', {
        type: 'clipboard',
        text: 'secret; $(id) stays safely on stdin',
      })
    ).toEqual({
      command: 'xcrun',
      args: ['simctl', 'pbcopy', '11111111-2222-3333-4444-555555555555'],
      stdin: 'secret; $(id) stays safely on stdin',
    });
  });

  test('rejects shell injection payloads, bad coordinates, bad keycodes, and bad URLs', () => {
    const badTextPayloads = [
      'hello; rm -rf /',
      '$(whoami)',
      'test`id`',
      'foo | cat /etc/passwd',
      'foo && reboot',
      'line1\nline2',
      'quote"break',
      "single'break",
      'null\0byte',
    ];
    for (const payload of badTextPayloads) {
      expect(() =>
        buildSanitizedAndroidInputArgs('emulator-5554', { type: 'text', text: payload })
      ).toThrow(InvalidStreamInputError);
    }

    expect(() =>
      buildSanitizedAndroidInputArgs('emulator-5554', { type: 'text', text: '-leading-dash' })
    ).toThrow(InvalidStreamInputError);
    expect(() =>
      buildSanitizedAndroidInputArgs('emulator-5554', { type: 'text', text: 'glob?char' })
    ).toThrow(InvalidStreamInputError);
    expect(() =>
      buildSanitizedAndroidInputArgs('-emulator-5554', { type: 'tap', x: 10, y: 10 })
    ).toThrow(InvalidStreamInputError);
    expect(() =>
      buildSanitizedAndroidInputArgs('emulator..5554', { type: 'tap', x: 10, y: 10 })
    ).toThrow(InvalidStreamInputError);
    expect(() =>
      buildSanitizedAndroidInputArgs('emulator-5554; id', { type: 'tap', x: 10, y: 10 })
    ).toThrow(InvalidStreamInputError);
    expect(() =>
      buildSanitizedAndroidInputArgs('emulator-5554', { type: 'tap', x: Number.NaN, y: 10 })
    ).toThrow(InvalidStreamInputError);
    expect(() =>
      buildSanitizedAndroidInputArgs('emulator-5554', { type: 'tap', x: -5, y: 10 })
    ).toThrow(InvalidStreamInputError);
    expect(() =>
      buildSanitizedAndroidInputArgs('emulator-5554', { type: 'key', key: 'KEYCODE_HOME; reboot' })
    ).toThrow(InvalidStreamInputError);
    expect(() => validateSafeOpenUrl('javascript:alert(1)')).toThrow(InvalidStreamInputError);
    expect(() => validateSafeOpenUrl('intent://scan/#Intent;end')).toThrow(InvalidStreamInputError);
    expect(() => validateSafeOpenUrl('content://com.example/secret')).toThrow(InvalidStreamInputError);
    expect(() => validateSafeOpenUrl('vbscript:msgbox(1)')).toThrow(InvalidStreamInputError);
    expect(() => validateSafeOpenUrl('https://example.com/a?b=1')).toThrow(InvalidStreamInputError);
    expect(() => validateSafeOpenUrl('https://example.com/(foo)')).toThrow(InvalidStreamInputError);
    expect(() => validateSafeOpenUrl('https://example.com;rm -rf /')).toThrow(InvalidStreamInputError);
  });
});

async function sendRawHttpRequest(port: number, rawRequest: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    let response = '';
    const timeout = setTimeout(() => reject(new Error('Raw HTTP request timed out')), 3000);
    void Bun.connect({
      hostname: '127.0.0.1',
      port,
      socket: {
        open(socket) {
          socket.write(rawRequest);
        },
        data(_socket, data) {
          response += Buffer.from(data).toString('utf8');
        },
        close() {
          clearTimeout(timeout);
          resolve(response);
        },
        error(_socket, err) {
          clearTimeout(timeout);
          reject(err);
        },
      },
    });
  });
}

describe('LocalSimulatorStreamManager HTTP/WS lifecycle, on-demand capture, --no-input, and recording', () => {
  test('serves viewer HTML, /api/streams metadata, on-demand WS binary frames, and forwards sanitized input', async () => {
    const pngBytes = await makeSolidPng(255, 128, 96);
    const adbCalls: string[][] = [];
    let captureCalls = 0;

    const runner: CommandRunner = (cmd, args) => {
      if (cmd === 'adb') {
        adbCalls.push(args);
        return { exitCode: 0, stdout: '', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const manager = new LocalSimulatorStreamManager({ port: 0, runner });
    activeManagers.push(manager);

    const device: LocalNativeSimulator = {
      id: 'android-emulator-5554',
      platform: 'android',
      name: 'Pixel 9 <Test>',
      serial: 'emulator-5554',
      state: 'booted',
    };

    const meta = await manager.startStream({
      device,
      fps: 20,
      allowInput: true,
      captureFrame: async () => {
        captureCalls += 1;
        return pngBytes;
      },
    });

    // On-demand check: zero frames captured before any viewer connects!
    await Bun.sleep(60);
    expect(captureCalls).toBe(0);

    // Verify GET /api/streams JSON metadata
    const apiRes = await fetch(`${manager.serverUrl}/api/streams`);
    expect(apiRes.status).toBe(200);
    const apiJson = (await apiRes.json()) as { ok: boolean; streams: Array<{ id: string; allowInput: boolean }> };
    expect(apiJson.ok).toBe(true);
    expect(apiJson.streams.length).toBe(1);
    expect(apiJson.streams[0]?.id).toBe(meta.id);
    expect(apiJson.streams[0]?.allowInput).toBe(true);

    // Verify GET /stream/<id> HTML viewer escapes device name & contains WS wiring
    const htmlRes = await fetch(meta.viewerUrl);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('Pixel 9 &lt;Test&gt;');
    expect(html).not.toContain('Pixel 9 <Test>');
    expect(html).toContain('/ws/stream/');
    expect(html).toContain('Interactive');

    // Verify GET /api/streams/<id>/frame returns valid PNG
    const frameRes = await fetch(meta.frameUrl);
    expect(frameRes.status).toBe(200);
    expect(frameRes.headers.get('content-type')).toBe('image/png');
    const frameBuf = new Uint8Array(await frameRes.arrayBuffer());
    expect(frameBuf[0]).toBe(0x89);
    expect(frameBuf[1]).toBe(0x50); // 'P'

    // Connect WebSocket viewer: verify hello + binary frame delivery + sanitized input forwarding
    const ws = new WebSocket(meta.wsUrl);
    ws.binaryType = 'arraybuffer';

    const messages: Array<string | Uint8Array> = [];
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('WS frame timeout')), 4000);
      ws.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
          messages.push(ev.data);
        } else {
          messages.push(new Uint8Array(ev.data as ArrayBuffer));
          clearTimeout(timeout);
          resolve();
        }
      };
      ws.onerror = (err) => {
        clearTimeout(timeout);
        reject(err);
      };
    });

    const helloMsg = JSON.parse(messages.find((m): m is string => typeof m === 'string')!) as {
      type: string;
      streamId: string;
    };
    expect(helloMsg.type).toBe('hello');
    expect(helloMsg.streamId).toBe(meta.id);
    const binFrame = messages.find((m): m is Uint8Array => m instanceof Uint8Array)!;
    expect(binFrame.byteLength).toBe(pngBytes.byteLength);

    // Send valid tap + injection payload over WebSocket
    const acks: Array<{ type: string; ok: boolean; error?: string }> = [];
    const ackPromise = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('WS ack timeout')), 3000);
      ws.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
          const parsed = JSON.parse(ev.data);
          if (parsed.type === 'input_ack') {
            acks.push(parsed);
            if (acks.length === 2) {
              clearTimeout(timeout);
              resolve();
            }
          }
        }
      };
    });
    ws.send(JSON.stringify({ type: 'tap', x: 150, y: 300 }));
    ws.send(JSON.stringify({ type: 'text', text: 'bad; rm -rf /' }));
    await ackPromise;

    expect(acks[0]?.ok).toBe(true);
    expect(acks[1]?.ok).toBe(false);
    expect(adbCalls).toEqual([['-s', 'emulator-5554', 'shell', 'input', 'tap', '150', '300']]);

    // Disconnect viewer and ensure on-demand capture pauses
    ws.close();
    await Bun.sleep(100);
    const countAfterClose = captureCalls;
    await Bun.sleep(120);
    expect(manager.getStream(meta.id)?.viewerCount).toBe(0);
    expect(captureCalls - countAfterClose).toBeLessThanOrEqual(1);
  });

  test('enforces --no-input view-only mode on both HTTP and WebSocket', async () => {
    const pngBytes = await makeSolidPng(32, 64, 128);
    let inputCalls = 0;
    const runner: CommandRunner = () => {
      inputCalls += 1;
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const manager = new LocalSimulatorStreamManager({ port: 0, runner });
    activeManagers.push(manager);

    const meta = await manager.startStream({
      device: {
        id: 'android-viewonly',
        platform: 'android',
        name: 'ViewOnly Pixel',
        serial: 'emulator-5558',
        state: 'booted',
      },
      allowInput: false,
      captureFrame: async () => pngBytes,
    });

    const viewerHtml = await (await fetch(meta.viewerUrl)).text();
    expect(viewerHtml).toContain('View-Only (--no-input)');

    const httpInputRes = await fetch(`${manager.serverUrl}/api/streams/${encodeURIComponent(meta.id)}/input`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'tap', x: 50, y: 50 }),
    });
    expect(httpInputRes.status).toBe(403);

    const ws = new WebSocket(meta.wsUrl);
    const wsAck = await new Promise<{ ok: boolean; error?: string }>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('WS view-only ack timeout')), 3000);
      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'tap', x: 50, y: 50 }));
      };
      ws.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
          const parsed = JSON.parse(ev.data);
          if (parsed.type === 'input_ack') {
            clearTimeout(timeout);
            resolve(parsed);
          }
        }
      };
    });
    ws.close();

    expect(wsAck.ok).toBe(false);
    expect(wsAck.error).toContain('--no-input');
    expect(inputCalls).toBe(0);
  });

  test('saves local MP4 recording on stopStream and supports runStreamCommand list/start/stop', async () => {
    const dir = makeTempDir('openpeach-stream-rec-');
    const mp4Out = path.join(dir, 'recorded.mp4');
    const png1 = await makeSolidPng(255, 80, 80);
    const png2 = await makeSolidPng(80, 120, 255);
    let idx = 0;

    const manager = new LocalSimulatorStreamManager({ port: 0 });
    activeManagers.push(manager);

    const meta = await manager.startStream({
      device: {
        id: 'openpeach-local-sim',
        platform: 'openpeach',
        name: 'Local OpenPeach Sim',
        state: 'booted',
      },
      fps: 15,
      recordPath: mp4Out,
      captureFrame: async () => (idx++ % 2 === 0 ? png1 : png2),
    });

    await Bun.sleep(220);
    if (Bun.which('ffmpeg')) {
      const stopped = await manager.stopStream(meta.id);
      expect(stopped.stopped).toBe(true);
      expect(stopped.recording).toBeDefined();
      expect(stopped.recording!.frameCount).toBeGreaterThanOrEqual(2);
      expect(fs.existsSync(mp4Out)).toBe(true);
      const buf = fs.readFileSync(mp4Out);
      expect(buf.subarray(4, 8).toString('ascii')).toBe('ftyp');
    }

    // Exercise `runStreamCommand` list -> start (detached) -> stop via stateFile
    const stateFile = path.join(dir, 'streams-state.json');
    const adbOut = 'List of devices attached\nemulator-5554 device model:Pixel_9 transport_id:1\n';
    const mockRunner: CommandRunner = (cmd) => {
      if (cmd === 'adb') return { exitCode: 0, stdout: adbOut, stderr: '' };
      return { exitCode: 1, stdout: '', stderr: 'not available' };
    };

    const listOut: string[] = [];
    const listCode = await runStreamCommand(['list', '--json'], {
      platform: 'linux',
      runner: mockRunner,
      stdout: (l) => listOut.push(l),
    });
    expect(listCode).toBe(0);
    const listed = JSON.parse(listOut.join('\n')) as { ok: boolean; simulators: LocalNativeSimulator[] };
    expect(listed.ok).toBe(true);
    expect(listed.simulators.length).toBe(1);

    const startOut: string[] = [];
    let createdManager: LocalSimulatorStreamManager | undefined;
    const startCode = await runStreamCommand(['start', 'android', '--port', '0', '--no-input', '--json'], {
      platform: 'linux',
      runner: mockRunner,
      stateFilePath: stateFile,
      detach: true,
      onManagerCreated: (m) => {
        createdManager = m;
        activeManagers.push(m);
      },
      stdout: (l) => startOut.push(l),
    });
    expect(startCode).toBe(0);
    expect(createdManager).toBeDefined();
    expect(fs.existsSync(stateFile)).toBe(true);

    const stopOut: string[] = [];
    const stopCode = await runStreamCommand(['stop', '--all', '--json'], {
      stateFilePath: stateFile,
      stdout: (l) => stopOut.push(l),
    });
    expect(stopCode).toBe(0);
    const stoppedJson = JSON.parse(stopOut.join('\n')) as { ok: boolean; stoppedIds: string[] };
    expect(stoppedJson.ok).toBe(true);
    expect(stoppedJson.stoppedIds).toContain('android-emulator-5554');
  });

  test('enforces loopback Host/Origin/proxy/Content-Type security, rejects malformed %ZZ URIs with 400, escapes script HTML, and matches uppercase UDIDs', async () => {
    const pngBytes = await makeSolidPng(10, 20, 30);
    const manager = new LocalSimulatorStreamManager({ port: 0 });
    activeManagers.push(manager);

    const meta = await manager.startStream({
      device: {
        id: 'ios-AABBCCDD-1111-2222-3333-444455556666',
        platform: 'ios',
        name: 'iPhone 17 Pro',
        udid: 'AABBCCDD-1111-2222-3333-444455556666',
        state: 'booted',
      },
      captureFrame: async () => pngBytes,
    });

    // No wildcard CORS header on responses
    const okRes = await fetch(`${manager.serverUrl}/api/streams`);
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('access-control-allow-origin')).toBeNull();

    // Reject cross-origin and cross-port localhost Origin headers with 403
    const evilOriginRes = await fetch(`${manager.serverUrl}/api/streams`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    expect(evilOriginRes.status).toBe(403);

    const crossPortOriginRes = await fetch(`${manager.serverUrl}/api/streams`, {
      headers: { Origin: `http://127.0.0.1:${(manager.port ?? 4317) + 1}` },
    });
    expect(crossPortOriginRes.status).toBe(403);

    // Same-host Origin is allowed
    const sameOriginRes = await fetch(`${manager.serverUrl}/api/streams`, {
      headers: { Origin: manager.serverUrl! },
    });
    expect(sameOriginRes.status).toBe(200);

    // Reject proxy headers (x-forwarded-for, x-real-ip)
    const proxyRes = await fetch(`${manager.serverUrl}/api/streams`, {
      headers: { 'x-real-ip': '203.0.113.10' },
    });
    expect(proxyRes.status).toBe(403);

    // Reject non-loopback Host header via raw HTTP
    const rawEvilHost = await sendRawHttpRequest(
      manager.port!,
      'GET /api/streams HTTP/1.1\r\nHost: evil.example.com\r\nConnection: close\r\n\r\n'
    );
    expect(rawEvilHost).toContain('403');

    // Reject POST without application/json Content-Type with 415
    const badCtInput = await fetch(`${manager.serverUrl}/api/streams/${encodeURIComponent(meta.id)}/input`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ type: 'tap', x: 10, y: 10 }),
    });
    expect(badCtInput.status).toBe(415);

    const badCtStop = await fetch(`${manager.serverUrl}/api/streams/stop-all`, {
      method: 'POST',
    });
    expect(badCtStop.status).toBe(415);

    // Malformed percent-encoding %ZZ returns HTTP 400 JSON instead of 500
    const malformedMeta = await fetch(`${manager.serverUrl}/api/streams/%ZZ`);
    expect(malformedMeta.status).toBe(400);
    const malformedFrame = await fetch(`${manager.serverUrl}/api/streams/%ZZ/frame`);
    expect(malformedFrame.status).toBe(400);
    const malformedViewer = await fetch(`${manager.serverUrl}/stream/%ZZ`);
    expect(malformedViewer.status).toBe(400);
    const malformedStop = await fetch(`${manager.serverUrl}/api/streams/%ZZ/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(malformedStop.status).toBe(400);

    // Inline script escapes <, >, & safely
    const rendered = renderStreamViewerHtml({
      ...meta,
      id: 'id</script><img src=x>&',
    });
    expect(rendered).not.toContain('id</script><img');
    expect(rendered).toContain('\\u003c/script\\u003e');
    expect(rendered).toContain('\\u0026');

    // Uppercase UDID filter works case-insensitively in `stream start`
    const dir = makeTempDir('openpeach-stream-udid-');
    const stateFile = path.join(dir, 'streams.json');
    const simctlJson = JSON.stringify({
      devices: {
        'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [
          {
            udid: 'AABBCCDD-1111-2222-3333-444455556666',
            name: 'iPhone 17 Pro',
            state: 'Booted',
            isAvailable: true,
          },
        ],
      },
    });
    const udidRunner: CommandRunner = (cmd) => {
      if (cmd === 'xcrun') return { exitCode: 0, stdout: simctlJson, stderr: '' };
      return { exitCode: 0, stdout: 'List of devices attached\n', stderr: '' };
    };
    const startOut: string[] = [];
    const startCode = await runStreamCommand(
      ['start', 'AABBCCDD-1111-2222-3333-444455556666', '--port', '0', '--json'],
      {
        platform: 'darwin',
        runner: udidRunner,
        stateFilePath: stateFile,
        detach: true,
        onManagerCreated: (m) => activeManagers.push(m),
        stdout: (l) => startOut.push(l),
      }
    );
    expect(startCode).toBe(0);
    const startParsed = JSON.parse(startOut.join('\n')) as { ok: boolean; streams: Array<{ id: string }> };
    expect(startParsed.ok).toBe(true);
    expect(startParsed.streams[0]?.id).toBe('ios-AABBCCDD-1111-2222-3333-444455556666');

    // stream stop rejects non-loopback serverUrl in state file
    const evilStateFile = path.join(dir, 'evil-streams.json');
    fs.writeFileSync(evilStateFile, JSON.stringify({ pid: process.pid, serverUrl: 'http://evil.example.com:4317' }));
    const errLines: string[] = [];
    const evilStopCode = await runStreamCommand(['stop', '--all'], {
      stateFilePath: evilStateFile,
      stderr: (l) => errLines.push(l),
    });
    expect(evilStopCode).toBe(1);
    expect(errLines.join('\n')).toContain('non-loopback');

    // Non-detached `stream start` exits cleanly when stopped via POST /api/streams/stop-all
    const stopAllStateFile = path.join(dir, 'stop-all-streams.json');
    let bgManager: LocalSimulatorStreamManager | undefined;
    const startPromise = runStreamCommand(['start', 'ios', '--port', '0', '--json'], {
      platform: 'darwin',
      runner: udidRunner,
      stateFilePath: stopAllStateFile,
      detach: false,
      onManagerCreated: (m) => {
        bgManager = m;
        activeManagers.push(m);
      },
      stdout: () => {},
    });
    // Wait until serverUrl is ready
    for (let i = 0; i < 40 && !bgManager?.serverUrl; i++) {
      await Bun.sleep(10);
    }
    expect(bgManager?.serverUrl).toBeTruthy();
    const stopAllCode = await runStreamCommand(['stop', '--all', '--json'], {
      stateFilePath: stopAllStateFile,
      stdout: () => {},
    });
    expect(stopAllCode).toBe(0);
    expect(await startPromise).toBe(0);
  });
});
