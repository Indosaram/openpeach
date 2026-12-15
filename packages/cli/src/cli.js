#!/usr/bin/env node
/**
 * OpenPeach CLI (`openpeach serve | test | inspect`)
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FrameLoop, QARunner, buildAccessibilityTree } from '../../core/src/index.js';
import { createCounterApp, runDefaultQAFlow } from '../../../examples/counter-app/app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_PUBLIC_DIR = path.resolve(__dirname, '../../web/public');

const [cmd = 'help', ...args] = process.argv.slice(2);

if (cmd === 'test') {
  runTest();
} else if (cmd === 'inspect') {
  runInspect();
} else if (cmd === 'serve') {
  const portIdx = args.indexOf('--port');
  const port = portIdx !== -1 ? Number(args[portIdx + 1]) : 4173;
  runServe(port);
} else {
  console.log(`OpenPeach CLI v0.1.0

Usage:
  openpeach serve [--port 4173]   Launch browser Canvas simulator + QA hub
  openpeach test                  Run deterministic headless QA replay
  openpeach inspect               Print accessibility tree of current app`);
}

function runTest() {
  const started = performance.now();
  const app = createCounterApp();
  const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
  const qa = new QARunner(loop);

  const trace = runDefaultQAFlow(qa);
  const elapsedMs = (performance.now() - started).toFixed(2);

  console.log(`PASS OpenPeach QA Flow (${trace.length} actions, ${loop.frameNumber} frames, ${elapsedMs}ms)`);
  for (const step of trace) {
    console.log(`  [frame ${String(step.frame).padStart(2, '0')}] ${step.action.padEnd(8)} ${step.target} -> hash=${step.hash}`);
  }
}

function runInspect() {
  const app = createCounterApp();
  const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
  const tree = buildAccessibilityTree(loop.scene);
  console.log(JSON.stringify(tree, null, 2));
}

function runServe(port) {
  let app = createCounterApp();
  let loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });

  const server = http.createServer(async (req, res) => {
    const pathname = (req.url || '/').split('?')[0];

    if (pathname === '/api/scene' && req.method === 'GET') {
      return sendJson(res, {
        profile: loop.profile,
        frameNumber: loop.frameNumber,
        displayTimestampMs: loop.displayTimestampMs,
        sceneHash: loop.computeSceneHash(),
        scene: loop.scene,
        accessibilityTree: buildAccessibilityTree(loop.scene),
      });
    }

    if (pathname === '/api/input' && req.method === 'POST') {
      const body = await readBody(req);
      loop.enqueueInput(body);
      const frame = loop.step();
      return sendJson(res, {
        profile: loop.profile,
        frameNumber: frame.frameNumber,
        displayTimestampMs: frame.displayTimestampMs,
        sceneHash: frame.sceneHash,
        scene: frame.scene,
        accessibilityTree: buildAccessibilityTree(frame.scene),
      });
    }

    if (pathname === '/api/qa/run' && req.method === 'POST') {
      app = createCounterApp();
      loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
      const qa = new QARunner(loop);
      const trace = runDefaultQAFlow(qa);
      return sendJson(res, {
        passed: true,
        trace,
        frameNumber: loop.frameNumber,
        sceneHash: loop.computeSceneHash(),
        scene: loop.scene,
        accessibilityTree: buildAccessibilityTree(loop.scene),
      });
    }

    if (pathname === '/api/reset' && req.method === 'POST') {
      app = createCounterApp();
      loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
      return sendJson(res, {
        frameNumber: loop.frameNumber,
        sceneHash: loop.computeSceneHash(),
        scene: loop.scene,
        accessibilityTree: buildAccessibilityTree(loop.scene),
      });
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
      res.writeHead(200, { 'Content-Type': mime });
      fs.createReadStream(absPath).pipe(res);
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  server.listen(port, '127.0.0.1', () => {
    console.log(`OpenPeach Simulator listening on 127.0.0.1:${port}`);
  });
}

function sendJson(res, data) {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}
