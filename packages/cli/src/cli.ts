#!/usr/bin/env bun
/**
 * OpenPeach Bun-Native CLI
 *
 * Commands:
 *   openpeach serve [--port 4173]           HTTP + WebSocket pub/sub scene streaming hub
 *   openpeach test                          Deterministic headless QA replay
 *   openpeach record [--out /tmp/s.oprec]   Record QA flow into compact .oprec JSONL
 *   openpeach replay <file.oprec>           Verify .oprec playback & Go-Live Resume
 *   openpeach inspect                       Print accessibility tree JSON
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ServerWebSocket } from 'bun';
import { FrameLoop, QARunner, buildAccessibilityTree } from '../../core/src/index.js';
import {
  GoLiveResumer,
  SceneRecorder,
  SessionRoleManager,
  encodeSceneDiff,
  type ClientStreamMessage,
  type InputEvent,
  type SceneDiffPacket,
} from '../../streaming/src/index.ts';
import { createCounterApp, runDefaultQAFlow } from '../../../examples/counter-app/app.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_PUBLIC_DIR = path.resolve(__dirname, '../../web/public');
const SCENE_TOPIC = 'scene';

interface WsClientData {
  clientId: string;
}

const [cmd = 'help', ...args] = process.argv.slice(2);

if (cmd === 'test') {
  runTest();
} else if (cmd === 'inspect') {
  runInspect();
} else if (cmd === 'record') {
  const outIdx = args.indexOf('--out');
  const outPath = outIdx !== -1 && args[outIdx + 1] ? args[outIdx + 1] : '/tmp/session.oprec';
  runRecord(outPath);
} else if (cmd === 'replay') {
  const filePath = args[0];
  if (!filePath) {
    console.error('Usage: openpeach replay <file.oprec>');
    process.exit(1);
  }
  runReplay(filePath);
} else if (cmd === 'serve') {
  const portIdx = args.indexOf('--port');
  const port = portIdx !== -1 && args[portIdx + 1] ? Number(args[portIdx + 1]) : 4173;
  runServe(Number.isFinite(port) ? port : 4173);
} else {
  console.log(`OpenPeach CLI v0.2.0 (Bun Native)

Usage:
  openpeach serve [--port 4173]           Launch WebSocket scene streaming & WebGPU/Canvas2D host
  openpeach test                          Run deterministic headless QA replay
  openpeach record [--out /tmp/s.oprec]   Record session into compact .oprec JSONL
  openpeach replay <file.oprec>           Replay .oprec and verify Go-Live Resume
  openpeach inspect                       Print accessibility tree of current app`);
}

function attachRecorderToLoop(loop: any, recorder: SceneRecorder) {
  let pendingInputs: InputEvent[] = [];
  const origEnqueue = loop.enqueueInput.bind(loop);
  const origStep = loop.step.bind(loop);

  // Record initial mount commit
  recorder.recordCommit({
    frameNumber: loop.frameNumber,
    displayTimestampMs: loop.displayTimestampMs,
    sceneHash: loop.computeSceneHash(),
    scene: loop.scene,
    springStates: loop.springs,
  });

  loop.enqueueInput = (event: InputEvent) => {
    pendingInputs.push({ ...event });
    return origEnqueue(event);
  };

  loop.step = (dtMs?: number) => {
    const inputsForFrame = pendingInputs;
    pendingInputs = [];
    const frame = origStep(dtMs);
    for (const evt of inputsForFrame) {
      recorder.recordInput(evt, frame.frameNumber, frame.displayTimestampMs);
    }
    recorder.recordCommit({
      frameNumber: frame.frameNumber,
      displayTimestampMs: frame.displayTimestampMs,
      sceneHash: frame.sceneHash,
      scene: frame.scene,
      springStates: loop.springs,
    });
    return frame;
  };
}

function runTest() {
  const started = performance.now();
  const app = createCounterApp();
  const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
  const qa = new QARunner(loop);

  const trace = runDefaultQAFlow(qa);
  const elapsedMs = (performance.now() - started).toFixed(2);

  console.log(
    `PASS OpenPeach QA Flow (${trace.length} actions, ${loop.frameNumber} frames, ${elapsedMs}ms)`
  );
  for (const step of trace) {
    console.log(
      `  [frame ${String(step.frame).padStart(2, '0')}] ${step.action.padEnd(8)} ${step.target} -> hash=${step.hash}`
    );
  }
}

function runInspect() {
  const app = createCounterApp();
  const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
  const tree = buildAccessibilityTree(loop.scene);
  console.log(JSON.stringify(tree, null, 2));
}

function runRecord(outPath: string) {
  const started = performance.now();
  const app = createCounterApp();
  const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
  const recorder = new SceneRecorder({ appName: 'counter-app', profile: 'iphone-17-pro' });

  attachRecorderToLoop(loop, recorder);
  recorder.recordNetworkResponse({
    url: '/api/scene',
    method: 'GET',
    status: 200,
    body: { profile: loop.profile.name, initialTasks: app.state.tasks.length },
    timestampMs: loop.displayTimestampMs,
  });

  const qa = new QARunner(loop);
  const trace = runDefaultQAFlow(qa);

  const jsonl = recorder.toJSONL();
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, jsonl, 'utf8');

  const stats = recorder.getStats();
  const elapsedMs = (performance.now() - started).toFixed(2);
  console.log(
    `RECORDED ${outPath} (${stats.commitCount} commits, ${stats.inputCount} inputs, ${stats.networkCount} network, ${(stats.byteSize / 1024).toFixed(2)} KB, ${trace.length} QA steps, ${elapsedMs}ms)`
  );
}

function runReplay(filePath: string) {
  const started = performance.now();
  if (!fs.existsSync(filePath)) {
    console.error(`Recording not found: ${filePath}`);
    process.exit(1);
  }

  const jsonl = fs.readFileSync(filePath, 'utf8');
  const resumer = GoLiveResumer.fromJSONL(jsonl);
  const timeline = resumer.getTimeline();

  if (timeline.length === 0) {
    console.error('Recording contains 0 commits.');
    process.exit(1);
  }

  // Verify scrub reconstruction across all timeline commits
  for (let i = 0; i < timeline.length; i++) {
    const scrubbed = resumer.scrubToIndex(i);
    if (!scrubbed.scene) {
      console.error(`Scrub reconstruction failed at commit ${i}`);
      process.exit(1);
    }
  }

  // Verify Go-Live Resume at midpoint and final commit
  const midIdx = Math.floor(timeline.length / 2);
  const checkpoints = [timeline[midIdx], timeline[timeline.length - 1]];

  for (const pt of checkpoints) {
    const live = resumer.goLiveAt({
      frameNumber: pt.frameNumber,
      createSession: () => {
        const freshApp = createCounterApp();
        const freshLoop = new FrameLoop({
          renderRoot: freshApp.render,
          profile: 'iphone-17-pro',
        });
        return { app: freshApp, loop: freshLoop };
      },
    });

    if (live.sceneHash !== pt.sceneHash) {
      console.error(
        `Go-Live Resume hash mismatch at frame ${pt.frameNumber}: expected ${pt.sceneHash}, got ${live.sceneHash}`
      );
      process.exit(1);
    }
  }

  const elapsedMs = (performance.now() - started).toFixed(2);
  console.log(
    `PASS .oprec Replay & Go-Live Resume (${timeline.length} commits verified, final frame=${timeline[timeline.length - 1].frameNumber}, hash=${timeline[timeline.length - 1].sceneHash}, ${elapsedMs}ms)`
  );
}

function parsePathnameAndSearch(reqUrl: string): { pathname: string; searchParams: URLSearchParams } {
  const withoutOrigin = reqUrl.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]+/, '');
  const [rawPath, rawQuery = ''] = withoutOrigin.split('?');
  return {
    pathname: rawPath || '/',
    searchParams: new URLSearchParams(rawQuery),
  };
}

function runServe(port: number) {
  let app = createCounterApp();
  let loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
  let recorder = new SceneRecorder({ appName: 'counter-app', profile: 'iphone-17-pro' });
  attachRecorderToLoop(loop, recorder);

  let prevBroadcastScene: any = loop.scene;
  let streamSeq = 0;
  let nextClientNum = 1;
  const roles = new SessionRoleManager();
  const sockets = new Map<string, ServerWebSocket<WsClientData>>();

  function buildScenePayload() {
    const roleSnap = roles.getSnapshot();
    return {
      profile: loop.profile,
      frameNumber: loop.frameNumber,
      displayTimestampMs: loop.displayTimestampMs,
      sceneHash: loop.computeSceneHash(),
      scene: loop.scene,
      accessibilityTree: buildAccessibilityTree(loop.scene),
      streaming: {
        controllerId: roleSnap.controllerId,
        spectatorCount: roleSnap.spectators.length,
        recordingCommits: recorder.getStats().commitCount,
      },
    };
  }

  function makePacket(forceKeyframe = false): SceneDiffPacket {
    const packet = encodeSceneDiff(forceKeyframe ? null : prevBroadcastScene, loop.scene, {
      seq: ++streamSeq,
      frameNumber: loop.frameNumber,
      displayTimestampMs: loop.displayTimestampMs,
      sceneHash: loop.computeSceneHash(),
      sentAtMs: Date.now(),
      forceKeyframe,
      accessibilityTree: buildAccessibilityTree(loop.scene),
      springStates: loop.springs,
    });
    prevBroadcastScene = loop.scene;
    return packet;
  }

  function resetSession() {
    app = createCounterApp();
    loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
    recorder = new SceneRecorder({ appName: 'counter-app', profile: 'iphone-17-pro' });
    attachRecorderToLoop(loop, recorder);
    prevBroadcastScene = null;
  }

  function goLiveAtTarget(target: { frameNumber?: number; timestampMs?: number }) {
    const resumer = new GoLiveResumer(recorder.toRecording());
    const live = resumer.goLiveAt({
      frameNumber: target.frameNumber,
      timestampMs: target.timestampMs,
      createSession: () => {
        const freshApp = createCounterApp();
        const freshLoop = new FrameLoop({
          renderRoot: freshApp.render,
          profile: 'iphone-17-pro',
        });
        return { app: freshApp, loop: freshLoop };
      },
    });
    app = live.app;
    loop = live.loop;
    prevBroadcastScene = null;
    return live;
  }

  const server = Bun.serve<WsClientData>({
    hostname: '127.0.0.1',
    port,
    async fetch(req, srv) {
      const { pathname, searchParams } = parsePathnameAndSearch(req.url);

      if (pathname === '/ws') {
        const clientId = `client-${nextClientNum++}`;
        const upgraded = srv.upgrade(req, { data: { clientId } });
        if (upgraded) return undefined;
        return new Response('WebSocket upgrade failed', { status: 400 });
      }

      if (pathname === '/api/scene' && req.method === 'GET') {
        return Response.json(buildScenePayload());
      }

      if (pathname === '/api/input' && req.method === 'POST') {
        const body = (await req.json()) as InputEvent;
        loop.enqueueInput(body);
        loop.step();
        const packet = makePacket(false);
        srv.publish(SCENE_TOPIC, JSON.stringify(packet));
        return Response.json(buildScenePayload());
      }

      if (pathname === '/api/qa/run' && req.method === 'POST') {
        resetSession();
        const qa = new QARunner(loop);
        const trace = runDefaultQAFlow(qa);
        const packet = makePacket(true);
        srv.publish(SCENE_TOPIC, JSON.stringify(packet));
        return Response.json({
          passed: true,
          trace,
          ...buildScenePayload(),
        });
      }

      if (pathname === '/api/reset' && req.method === 'POST') {
        resetSession();
        const packet = makePacket(true);
        srv.publish(SCENE_TOPIC, JSON.stringify(packet));
        return Response.json(buildScenePayload());
      }

      if (pathname === '/api/recording' && req.method === 'GET') {
        const resumer = new GoLiveResumer(recorder.toRecording());
        return Response.json({
          stats: recorder.getStats(),
          timeline: resumer.getTimeline(),
          jsonl: recorder.toJSONL(),
        });
      }

      if (pathname === '/api/recording/scrub' && req.method === 'GET') {
        const resumer = new GoLiveResumer(recorder.toRecording());
        const frameParam = searchParams.get('frame');
        const tsParam = searchParams.get('ts');
        const result =
          frameParam !== null
            ? resumer.scrubToFrame(Number(frameParam))
            : resumer.scrubToTimestamp(Number(tsParam ?? 0));
        return Response.json({
          ...result,
          accessibilityTree: result.scene ? buildAccessibilityTree(result.scene) : null,
        });
      }

      if (pathname === '/api/go-live' && req.method === 'POST') {
        const body = (await req.json()) as { frameNumber?: number; timestampMs?: number };
        goLiveAtTarget(body);
        const packet = makePacket(true);
        srv.publish(SCENE_TOPIC, JSON.stringify(packet));
        return Response.json(buildScenePayload());
      }

      const targetFile = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const absPath = path.join(WEB_PUBLIC_DIR, targetFile);
      if (absPath.startsWith(WEB_PUBLIC_DIR) && fs.existsSync(absPath)) {
        const ext = path.extname(absPath);
        const mime =
          ext === '.html'
            ? 'text/html; charset=utf-8'
            : ext === '.js'
              ? 'application/javascript; charset=utf-8'
              : 'text/plain; charset=utf-8';
        return new Response(Bun.file(absPath), {
          headers: { 'Content-Type': mime },
        });
      }

      return new Response('Not Found', { status: 404 });
    },
    websocket: {
      open(ws) {
        const { clientId } = ws.data;
        sockets.set(clientId, ws);
        ws.subscribe(SCENE_TOPIC);

        const roleMsg = roles.connect(clientId);
        ws.send(JSON.stringify(roleMsg));

        // Send full keyframe to newly joined client
        const keyframe = encodeSceneDiff(null, loop.scene, {
          seq: streamSeq,
          frameNumber: loop.frameNumber,
          displayTimestampMs: loop.displayTimestampMs,
          sceneHash: loop.computeSceneHash(),
          sentAtMs: Date.now(),
          forceKeyframe: true,
          accessibilityTree: buildAccessibilityTree(loop.scene),
          springStates: loop.springs,
        });
        ws.send(JSON.stringify(keyframe));

        server.publish(
          SCENE_TOPIC,
          JSON.stringify({
            type: 'controller_update',
            controllerId: roleMsg.controllerId,
            spectatorCount: roleMsg.spectatorCount,
          })
        );
      },
      message(ws, raw) {
        const { clientId } = ws.data;
        let msg: ClientStreamMessage;
        try {
          msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
        } catch {
          ws.send(JSON.stringify({ type: 'error', message: 'Invalid JSON message' }));
          return;
        }

        if (msg.type === 'input') {
          if (!roles.canSendInput(clientId)) {
            ws.send(
              JSON.stringify({
                type: 'input_rejected',
                reason: 'Spectator cannot send input while another controller holds the lock',
                controllerId: roles.getSnapshot().controllerId,
              })
            );
            return;
          }
          loop.enqueueInput({ ...msg.event, clientId });
          loop.step();
          const packet = makePacket(false);
          server.publish(SCENE_TOPIC, JSON.stringify(packet));
          return;
        }

        if (msg.type === 'claim_control') {
          const res = roles.claimControl(clientId, Boolean(msg.force));
          const snap = roles.getSnapshot();
          for (const [id, sock] of sockets.entries()) {
            sock.send(
              JSON.stringify({
                type: 'role_assigned',
                clientId: id,
                role: roles.getRole(id) ?? 'spectator',
                controllerId: res.controllerId,
                spectatorCount: snap.spectators.length,
              })
            );
          }
          return;
        }

        if (msg.type === 'release_control') {
          roles.releaseControl(clientId);
          const snap = roles.getSnapshot();
          ws.send(
            JSON.stringify({
              type: 'role_assigned',
              clientId,
              role: 'spectator',
              controllerId: snap.controllerId,
              spectatorCount: snap.spectators.length,
            })
          );
          server.publish(
            SCENE_TOPIC,
            JSON.stringify({
              type: 'controller_update',
              controllerId: snap.controllerId,
              spectatorCount: snap.spectators.length,
            })
          );
          return;
        }

        if (msg.type === 'request_keyframe') {
          ws.send(JSON.stringify(makePacket(true)));
          return;
        }

        if (msg.type === 'qa_run') {
          resetSession();
          const qa = new QARunner(loop);
          runDefaultQAFlow(qa);
          server.publish(SCENE_TOPIC, JSON.stringify(makePacket(true)));
          return;
        }

        if (msg.type === 'reset') {
          resetSession();
          server.publish(SCENE_TOPIC, JSON.stringify(makePacket(true)));
          return;
        }

        if (msg.type === 'go_live') {
          goLiveAtTarget({ frameNumber: msg.frameNumber, timestampMs: msg.timestampMs });
          server.publish(SCENE_TOPIC, JSON.stringify(makePacket(true)));
        }
      },
      close(ws) {
        const { clientId } = ws.data;
        sockets.delete(clientId);
        ws.unsubscribe(SCENE_TOPIC);
        const res = roles.disconnect(clientId);

        if (res.promotedClientId) {
          const promotedSock = sockets.get(res.promotedClientId);
          if (promotedSock) {
            promotedSock.send(
              JSON.stringify({
                type: 'role_assigned',
                clientId: res.promotedClientId,
                role: 'controller',
                controllerId: res.controllerId,
                spectatorCount: res.spectatorCount,
              })
            );
          }
        }

        server.publish(
          SCENE_TOPIC,
          JSON.stringify({
            type: 'controller_update',
            controllerId: res.controllerId,
            spectatorCount: res.spectatorCount,
          })
        );
      },
    },
  });

  console.log(`OpenPeach Streaming Host listening on 127.0.0.1:${server.port}`);
}
