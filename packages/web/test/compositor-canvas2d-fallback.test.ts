import { expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const WORKER_PATH = path.join(import.meta.dir, '../public/compositor-worker.js');

/** A canvas as the platform has it: the first context it gives decides the only kind it will ever give. */
function canvasRecordingFills() {
  const fills: string[] = [];
  let kind: string | null = null;
  const context2d = {
    fillStyle: '',
    globalAlpha: 1,
    save() {}, restore() {}, setTransform() {}, transform() {}, translate() {}, clearRect() {},
    fillRect() { fills.push(this.fillStyle); },
  };
  const getContext = (asked: string) => {
    if (asked === 'webgl2' || asked === 'webgl') return null;
    kind ??= asked;
    if (kind !== asked) return null;
    return asked === '2d' ? context2d : { configure() {} };
  };
  return { fills, canvas: { width: 0, height: 0, getContext, addEventListener() {}, removeEventListener() {} } };
}

const gpuDevice = {
  createShaderModule: () => ({}),
  createBindGroupLayout: () => ({}),
  createPipelineLayout: () => ({}),
  createRenderPipeline: () => ({}),
};

test('without CanvasKit a browser that has WebGPU still shows the scene', async () => {
  const messages: { type: string; backend?: string }[] = [];
  const scope: { onmessage?: (event: { data: object }) => Promise<void>; location: object; postMessage(message: { type: string }): void } = {
    location: { href: 'http://localhost/compositor-worker.js' },
    postMessage: (message) => void messages.push(message),
  };
  const navigator = { gpu: { requestAdapter: async () => ({ requestDevice: async () => gpuDevice }) } };
  const noNetwork = async () => { throw new Error('offline'); };
  const noScripts = () => { throw new Error('CanvasKit is not available'); };
  new Function('self', 'navigator', 'fetch', 'importScripts', 'GPUShaderStage', fs.readFileSync(WORKER_PATH, 'utf8'))(
    scope, navigator, noNetwork, noScripts, { VERTEX: 1, FRAGMENT: 2 }
  );
  const { canvas, fills } = canvasRecordingFills();
  const rect = { x: 0, y: 0, width: 20, height: 20 };
  const scene = { type: 'View', modelRect: rect, presentationRect: rect, style: { backgroundColor: '#ff0000' }, children: [] };

  await scope.onmessage!({ data: { type: 'init', canvas, width: 20, height: 20, dpr: 1 } });
  await scope.onmessage!({ data: { type: 'render', scene, frameNumber: 1 } });

  expect(messages.find(({ type }) => type === 'ready')?.backend).toContain('Canvas2D');
  expect(fills).toContain('#ff0000');
});
