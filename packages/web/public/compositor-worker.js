/**
 * OpenPeach Multi-Worker Compositor
 * - Loads real wasm32-unknown-unknown engine (`./openpeach_engine.wasm`) for spring physics
 * - Initializes a real WebGPU WGSL instanced rounded-rect + Liquid Glass shader pipeline
 *   when `navigator.gpu` + `OffscreenCanvas.getContext('webgpu')` are available
 * - Automatically falls back to OffscreenCanvas 2D rendering with full Liquid Glass & overlays
 */

let canvas = null;
let ctx = null;
let backdropCanvas = null;
let backdropCtx = null;
let logicalWidth = 393;
let logicalHeight = 852;
let dpr = 1;

let currentScene = null;
let currentDamageRects = [];
let showHitboxes = false;
let showDamage = false;
let backendName = 'OffscreenCanvas2D';
let webgpuAvailable = false;

// ---------------------------------------------------------------------------
// 1. WebAssembly Engine Loader (`./openpeach_engine.wasm`)
// ---------------------------------------------------------------------------
let wasmExports = null;
let wasmLoaded = false;

async function loadWasmEngine() {
  const wasmUrl = './openpeach_engine.wasm';
  try {
    if (typeof WebAssembly === 'undefined' || typeof fetch !== 'function') {
      return false;
    }

    let result = null;
    if (typeof WebAssembly.instantiateStreaming === 'function') {
      try {
        result = await WebAssembly.instantiateStreaming(fetch(wasmUrl), {});
      } catch {
        // Fallback when server MIME type is not application/wasm
        const resp = await fetch(wasmUrl);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const bytes = await resp.arrayBuffer();
        result = await WebAssembly.instantiate(bytes, {});
      }
    } else {
      const resp = await fetch(wasmUrl);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const bytes = await resp.arrayBuffer();
      result = await WebAssembly.instantiate(bytes, {});
    }

    const exports = result && result.instance ? result.instance.exports : null;
    if (
      exports &&
      typeof exports.op_wasm_spring_step === 'function' &&
      typeof exports.op_wasm_spring_velocity === 'function'
    ) {
      wasmExports = exports;
      wasmLoaded = true;
      return true;
    }
  } catch {
    // Graceful JS fallback when WASM cannot be fetched/instantiated
  }
  wasmExports = null;
  wasmLoaded = false;
  return false;
}

const DEFAULT_SPRING = { stiffness: 180, damping: 22, mass: 1, precision: 0.01 };
const nodeSpringStates = new Map();

function stepSpringValue(value, velocity, target, dt, cfg = DEFAULT_SPRING) {
  const stiffness = cfg.stiffness ?? DEFAULT_SPRING.stiffness;
  const damping = cfg.damping ?? DEFAULT_SPRING.damping;
  const mass = cfg.mass ?? DEFAULT_SPRING.mass;
  const precision = cfg.precision ?? DEFAULT_SPRING.precision;

  let nextValue;
  let nextVelocity;

  if (wasmLoaded && wasmExports) {
    nextValue = wasmExports.op_wasm_spring_step(value, velocity, target, dt, stiffness, damping, mass);
    nextVelocity = wasmExports.op_wasm_spring_velocity(value, velocity, target, dt, stiffness, damping, mass);
  } else {
    const clampedDt = Math.min(0.05, Math.max(0.001, Number.isFinite(dt) ? dt : 1 / 60));
    const safeMass = Number.isFinite(mass) && mass > 0 ? mass : 1;
    const accel = (-stiffness * (value - target) - damping * velocity) / safeMass;
    nextVelocity = velocity + accel * clampedDt;
    nextValue = value + nextVelocity * clampedDt;
  }

  const settled = Math.abs(nextValue - target) <= precision && Math.abs(nextVelocity) <= precision;
  return {
    value: settled ? target : nextValue,
    velocity: settled ? 0 : nextVelocity,
    settled,
  };
}

function resolveNodeTransform(node, nodeKey, dt) {
  const target = node.presentationTransform || { translateX: 0, translateY: 0, scale: 1, opacity: 1 };
  if (!node.spring) {
    return target;
  }

  const cfg = typeof node.spring === 'object' ? node.spring : DEFAULT_SPRING;
  let state = nodeSpringStates.get(nodeKey);
  if (!state) {
    state = {
      tx: { value: target.translateX || 0, velocity: 0 },
      ty: { value: target.translateY || 0, velocity: 0 },
      scale: { value: target.scale ?? 1, velocity: 0 },
      opacity: { value: target.opacity ?? 1, velocity: 0 },
    };
    nodeSpringStates.set(nodeKey, state);
    return target;
  }

  state.tx = stepSpringValue(state.tx.value, state.tx.velocity, target.translateX || 0, dt, cfg);
  state.ty = stepSpringValue(state.ty.value, state.ty.velocity, target.translateY || 0, dt, cfg);
  state.scale = stepSpringValue(state.scale.value, state.scale.velocity, target.scale ?? 1, dt, cfg);
  state.opacity = stepSpringValue(state.opacity.value, state.opacity.velocity, target.opacity ?? 1, dt, cfg);

  return {
    translateX: state.tx.value,
    translateY: state.ty.value,
    scale: state.scale.value,
    opacity: state.opacity.value,
  };
}

// ---------------------------------------------------------------------------
// 2. WebGPU WGSL Rounded-Rectangle + Liquid Glass Shader Pipeline
// ---------------------------------------------------------------------------
const WGSL_LIQUID_GLASS_SHADER = /* wgsl */ `
struct Quad {
  viewport_and_radius: vec4<f32>, // (viewportW, viewportH, borderRadius, borderWidth)
  rect: vec4<f32>,                // (x, y, width, height)
  fill_color: vec4<f32>,          // (r, g, b, a)
  border_color: vec4<f32>,        // (r, g, b, a)
  glass_params: vec4<f32>,        // (isGlass, specularOpacity, opacity, saturation)
};

@group(0) @binding(0) var<storage, read> quads: array<Quad>;

struct VsOut {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) quad_index: u32,
};

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) inst: u32
) -> VsOut {
  let q = quads[inst];

  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(1.0, 1.0)
  );

  let uv = corners[vid];
  let px = q.rect.x + uv.x * q.rect.z;
  let py = q.rect.y + uv.y * q.rect.w;

  let ndc_x = (px / max(1.0, q.viewport_and_radius.x)) * 2.0 - 1.0;
  let ndc_y = 1.0 - (py / max(1.0, q.viewport_and_radius.y)) * 2.0;

  var out: VsOut;
  out.position = vec4<f32>(ndc_x, ndc_y, 0.0, 1.0);
  out.uv = uv;
  out.quad_index = inst;
  return out;
}

fn sd_rounded_box(p: vec2<f32>, b: vec2<f32>, r: f32) -> f32 {
  let clamped_r = clamp(r, 0.0, min(b.x, b.y));
  let q = abs(p) - (b - vec2<f32>(clamped_r, clamped_r));
  return length(max(q, vec2<f32>(0.0, 0.0))) + min(max(q.x, q.y), 0.0) - clamped_r;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let q = quads[in.quad_index];
  let size = q.rect.zw;
  let half_size = size * 0.5;
  let local_p = (in.uv - vec2<f32>(0.5, 0.5)) * size;

  let radius = q.viewport_and_radius.z;
  let border_width = q.viewport_and_radius.w;
  let dist = sd_rounded_box(local_p, half_size, radius);

  // Anti-aliased outer rounded-rect mask
  let edge_alpha = 1.0 - smoothstep(-0.75, 0.75, dist);
  if (edge_alpha <= 0.001) {
    discard;
  }

  let is_glass = q.glass_params.x;
  let specular_opacity = q.glass_params.y;
  let node_opacity = q.glass_params.z;
  let saturation = q.glass_params.w;

  var color = q.fill_color;

  if (is_glass > 0.5) {
    // Liquid Glass tint + top-down specular sheen + inner refractive bevel
    let top_sheen = mix(specular_opacity, 0.06, smoothstep(0.0, 0.38, in.uv.y));
    let bottom_rim = smoothstep(0.72, 1.0, in.uv.y) * 0.14;
    let fresnel_bevel = smoothstep(-7.0, -0.5, dist) * 0.22;
    let sheen = clamp(top_sheen + bottom_rim + fresnel_bevel, 0.0, 1.0);

    // Subtle cool-warm refraction tint shift along diagonal
    let refract_tint = mix(
      vec3<f32>(0.86, 0.92, 1.0),
      vec3<f32>(1.0, 0.94, 0.96),
      clamp((in.uv.x + in.uv.y) * 0.5, 0.0, 1.0)
    );
    let glass_rgb = mix(color.rgb * clamp(saturation * 0.72, 0.85, 1.3), refract_tint, 0.25);
    let lit_rgb = clamp(glass_rgb + vec3<f32>(sheen), vec3<f32>(0.0), vec3<f32>(1.0));
    let lit_alpha = clamp(color.a + sheen * 0.32, 0.0, 1.0);
    color = vec4<f32>(lit_rgb, lit_alpha);
  }

  // Crisp border / Liquid Glass specular rim stroke
  if (border_width > 0.0 && q.border_color.a > 0.001) {
    let inner_mask = smoothstep(-border_width - 0.5, -border_width + 0.5, dist);
    let border_mix = clamp(inner_mask * q.border_color.a, 0.0, 1.0);
    color = vec4<f32>(
      mix(color.rgb, q.border_color.rgb, border_mix),
      max(color.a, border_mix)
    );
  }

  return vec4<f32>(color.rgb, color.a * edge_alpha * node_opacity);
}
`;

const FLOATS_PER_QUAD = 20; // 5 x vec4<f32> = 80 bytes
let gpuDevice = null;
let gpuContext = null;
let gpuPipeline = null;
let gpuQuadBuffer = null;
let gpuQuadCapacity = 0;
let gpuBindGroup = null;
let gpuBindGroupLayout = null;
let gpuFormat = 'bgra8unorm';

function parseColorToRGBA(colorStr, fallback = [0, 0, 0, 0]) {
  if (!colorStr || typeof colorStr !== 'string') return fallback;
  const s = colorStr.trim().toLowerCase();
  if (s === 'transparent') return [0, 0, 0, 0];

  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      return [
        parseInt(hex[0] + hex[0], 16) / 255,
        parseInt(hex[1] + hex[1], 16) / 255,
        parseInt(hex[2] + hex[2], 16) / 255,
        1,
      ];
    }
    if (hex.length === 6 || hex.length === 8) {
      return [
        parseInt(hex.slice(0, 2), 16) / 255,
        parseInt(hex.slice(2, 4), 16) / 255,
        parseInt(hex.slice(4, 6), 16) / 255,
        hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
      ];
    }
  }

  const m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/);
  if (m) {
    return [
      Math.min(255, Math.max(0, Number(m[1]))) / 255,
      Math.min(255, Math.max(0, Number(m[2]))) / 255,
      Math.min(255, Math.max(0, Number(m[3]))) / 255,
      m[4] !== undefined ? Math.min(1, Math.max(0, Number(m[4]))) : 1,
    ];
  }
  return fallback;
}

function ensureGpuQuadBuffer(quadCount) {
  const needed = Math.max(16, quadCount);
  if (gpuQuadBuffer && gpuQuadCapacity >= needed) return;

  if (gpuQuadBuffer) {
    try {
      gpuQuadBuffer.destroy();
    } catch {
      // Ignore destroy errors
    }
  }
  gpuQuadCapacity = Math.max(needed, gpuQuadCapacity * 2);
  gpuQuadBuffer = gpuDevice.createBuffer({
    size: gpuQuadCapacity * FLOATS_PER_QUAD * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  gpuBindGroup = gpuDevice.createBindGroup({
    layout: gpuBindGroupLayout,
    entries: [{ binding: 0, resource: { buffer: gpuQuadBuffer } }],
  });
}

async function initWebGPU(targetCanvas) {
  try {
    if (
      typeof navigator === 'undefined' ||
      !navigator.gpu ||
      typeof navigator.gpu.requestAdapter !== 'function'
    ) {
      return false;
    }

    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return false;

    const device = await adapter.requestDevice();
    if (!device) return false;

    const webgpuCtx = targetCanvas.getContext('webgpu');
    if (!webgpuCtx) return false;

    const format =
      typeof navigator.gpu.getPreferredCanvasFormat === 'function'
        ? navigator.gpu.getPreferredCanvasFormat()
        : 'bgra8unorm';

    webgpuCtx.configure({
      device,
      format,
      alphaMode: 'premultiplied',
    });

    const shaderModule = device.createShaderModule({
      label: 'openpeach-liquid-glass-wgsl',
      code: WGSL_LIQUID_GLASS_SHADER,
    });

    const bindGroupLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'read-only-storage' },
        },
      ],
    });

    const pipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: [bindGroupLayout],
    });

    const pipeline = device.createRenderPipeline({
      label: 'openpeach-liquid-glass-pipeline',
      layout: pipelineLayout,
      vertex: {
        module: shaderModule,
        entryPoint: 'vs_main',
      },
      fragment: {
        module: shaderModule,
        entryPoint: 'fs_main',
        targets: [
          {
            format,
            blend: {
              color: {
                srcFactor: 'src-alpha',
                dstFactor: 'one-minus-src-alpha',
                operation: 'add',
              },
              alpha: {
                srcFactor: 'one',
                dstFactor: 'one-minus-src-alpha',
                operation: 'add',
              },
            },
          },
        ],
      },
      primitive: {
        topology: 'triangle-list',
      },
    });

    gpuDevice = device;
    gpuContext = webgpuCtx;
    gpuPipeline = pipeline;
    gpuBindGroupLayout = bindGroupLayout;
    gpuFormat = format;
    ensureGpuQuadBuffer(64);

    webgpuAvailable = true;
    backendName = wasmLoaded ? 'WebGPU WGSL + WASM' : 'WebGPU WGSL';
    return true;
  } catch {
    gpuDevice = null;
    gpuContext = null;
    gpuPipeline = null;
    webgpuAvailable = false;
    return false;
  }
}

function collectWebGPUQuads(node, isRoot, path, dt, outQuads) {
  if (!node) return;
  const r = node.presentationRect || node.modelRect;
  if (!r) return;

  const tr = resolveNodeTransform(node, node.testID || path, dt);
  const st = node.style || {};
  const scale = tr.scale || 1;
  const w = r.width * scale;
  const h = r.height * scale;
  const x = r.x + (r.width - w) / 2 + (tr.translateX || 0);
  const y = r.y + (r.height - h) / 2 + (tr.translateY || 0);
  const opacity = tr.opacity ?? 1;

  if (isRoot) {
    // Ambient wallpaper backdrop quad
    outQuads.push({
      x,
      y,
      w,
      h,
      radius: 0,
      borderWidth: 0,
      fill: [0.89, 0.91, 0.97, 1.0],
      border: [0, 0, 0, 0],
      isGlass: 0,
      specularOpacity: 0,
      opacity,
      saturation: 1,
    });
  } else if (node.glass) {
    const cfg = typeof node.glass === 'object' ? node.glass : {};
    const tint = parseColorToRGBA(
      cfg.tintColor ?? st.backgroundColor ?? 'rgba(255, 255, 255, 0.58)',
      [1, 1, 1, 0.58]
    );
    const borderCol = parseColorToRGBA(
      cfg.borderHighlight ?? 'rgba(255, 255, 255, 0.85)',
      [1, 1, 1, 0.85]
    );
    outQuads.push({
      x,
      y,
      w,
      h,
      radius: st.borderRadius || 16,
      borderWidth: st.borderWidth || 1.25,
      fill: tint,
      border: borderCol,
      isGlass: 1,
      specularOpacity: cfg.specularOpacity ?? 0.42,
      opacity,
      saturation: cfg.saturation ?? 1.6,
    });
  } else if (st.backgroundColor || (st.borderWidth && st.borderColor)) {
    outQuads.push({
      x,
      y,
      w,
      h,
      radius: st.borderRadius || 0,
      borderWidth: st.borderWidth || 0,
      fill: parseColorToRGBA(st.backgroundColor, [0, 0, 0, 0]),
      border: parseColorToRGBA(st.borderColor, [0, 0, 0, 0]),
      isGlass: 0,
      specularOpacity: 0,
      opacity,
      saturation: 1,
    });
  }

  if (showHitboxes && node.testID) {
    outQuads.push({
      x,
      y,
      w,
      h,
      radius: 2,
      borderWidth: 1.5,
      fill: [0, 0, 0, 0],
      border: [1.0, 0.32, 0.32, 0.9],
      isGlass: 0,
      specularOpacity: 0,
      opacity: 1,
      saturation: 1,
    });
  }

  const children = node.children || [];
  for (let i = 0; i < children.length; i++) {
    collectWebGPUQuads(children[i], false, `${path}.${i}`, dt, outQuads);
  }
}

function renderFrameWebGPU(frameNumber, dt) {
  const t0 = performance.now();
  const quads = [];
  collectWebGPUQuads(currentScene, true, '0', dt, quads);

  if (showDamage && currentDamageRects.length > 0) {
    for (const rect of currentDamageRects) {
      quads.push({
        x: rect.x,
        y: rect.y,
        w: rect.width,
        h: rect.height,
        radius: 2,
        borderWidth: 1.5,
        fill: [0.96, 0.62, 0.04, 0.16],
        border: [0.96, 0.62, 0.04, 0.95],
        isGlass: 0,
        specularOpacity: 0,
        opacity: 1,
        saturation: 1,
      });
    }
  }

  if (quads.length > 0) {
    ensureGpuQuadBuffer(quads.length);
    const data = new Float32Array(quads.length * FLOATS_PER_QUAD);
    for (let i = 0; i < quads.length; i++) {
      const q = quads[i];
      const off = i * FLOATS_PER_QUAD;
      data[off + 0] = logicalWidth;
      data[off + 1] = logicalHeight;
      data[off + 2] = q.radius;
      data[off + 3] = q.borderWidth;
      data[off + 4] = q.x;
      data[off + 5] = q.y;
      data[off + 6] = q.w;
      data[off + 7] = q.h;
      data[off + 8] = q.fill[0];
      data[off + 9] = q.fill[1];
      data[off + 10] = q.fill[2];
      data[off + 11] = q.fill[3];
      data[off + 12] = q.border[0];
      data[off + 13] = q.border[1];
      data[off + 14] = q.border[2];
      data[off + 15] = q.border[3];
      data[off + 16] = q.isGlass;
      data[off + 17] = q.specularOpacity;
      data[off + 18] = q.opacity;
      data[off + 19] = q.saturation;
    }
    gpuDevice.queue.writeBuffer(gpuQuadBuffer, 0, data);
  }

  const encoder = gpuDevice.createCommandEncoder();
  const textureView = gpuContext.getCurrentTexture().createView();
  const pass = encoder.beginRenderPass({
    colorAttachments: [
      {
        view: textureView,
        clearValue: { r: 0.86, g: 0.91, b: 0.98, a: 1.0 },
        loadOp: 'clear',
        storeOp: 'store',
      },
    ],
  });

  if (quads.length > 0) {
    pass.setPipeline(gpuPipeline);
    pass.setBindGroup(0, gpuBindGroup);
    pass.draw(6, quads.length, 0, 0);
  }
  pass.end();
  gpuDevice.queue.submit([encoder.finish()]);

  const renderTimeMs = Math.round((performance.now() - t0) * 100) / 100;
  self.postMessage({
    type: 'frame_rendered',
    frameNumber,
    renderTimeMs,
    damageCount: currentDamageRects.length,
    backend: backendName,
    wasmLoaded,
    quadCount: quads.length,
  });
}

// ---------------------------------------------------------------------------
// 3. Canvas2D Fallback Renderer (Full Liquid Glass + Text + Overlays)
// ---------------------------------------------------------------------------
function roundRectPath(c, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r || 0, w / 2, h / 2));
  c.beginPath();
  c.moveTo(x + radius, y);
  c.arcTo(x + w, y, x + w, y + h, radius);
  c.arcTo(x + w, y + h, x, y + h, radius);
  c.arcTo(x, y + h, x, y, radius);
  c.arcTo(x, y, x + w, y, radius);
  c.closePath();
}

function paintAmbientWallpaper(c, w, h) {
  const grad = c.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, '#DCE7F9');
  grad.addColorStop(0.5, '#ECE6F8');
  grad.addColorStop(1, '#F6E7E1');
  c.fillStyle = grad;
  c.fillRect(0, 0, w, h);

  const blobs = [
    { x: w * 0.2, y: h * 0.16, r: 120, color: 'rgba(96, 165, 250, 0.32)' },
    { x: w * 0.82, y: h * 0.34, r: 140, color: 'rgba(244, 114, 182, 0.24)' },
    { x: w * 0.32, y: h * 0.72, r: 150, color: 'rgba(52, 211, 153, 0.20)' },
  ];
  for (const b of blobs) {
    const rad = c.createRadialGradient(b.x, b.y, 10, b.x, b.y, b.r);
    rad.addColorStop(0, b.color);
    rad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    c.fillStyle = rad;
    c.beginPath();
    c.arc(b.x, b.y, b.r, 0, Math.PI * 2);
    c.fill();
  }
}

function paintLiquidGlassPass(c, r, tr, st, glassCfg) {
  const cfg = typeof glassCfg === 'object' ? glassCfg : {};
  const blurRadius = cfg.blurRadius ?? 18;
  const saturation = cfg.saturation ?? 1.6;
  const tintColor = cfg.tintColor ?? st.backgroundColor ?? 'rgba(255, 255, 255, 0.58)';
  const borderHighlight = cfg.borderHighlight ?? 'rgba(255, 255, 255, 0.85)';
  const specularOpacity = cfg.specularOpacity ?? 0.42;
  const radius = st.borderRadius || 16;

  if (backdropCanvas && backdropCtx && canvas) {
    backdropCtx.clearRect(0, 0, backdropCanvas.width, backdropCanvas.height);
    backdropCtx.drawImage(canvas, 0, 0);

    c.save();
    roundRectPath(c, 0, 0, r.width, r.height, radius);
    c.clip();

    const absX = r.x + (tr.translateX || 0);
    const absY = r.y + (tr.translateY || 0);
    c.filter = `blur(${Math.min(28, blurRadius)}px) saturate(${saturation})`;
    c.drawImage(
      backdropCanvas,
      0,
      0,
      backdropCanvas.width,
      backdropCanvas.height,
      -absX,
      -absY,
      logicalWidth,
      logicalHeight
    );
    c.filter = 'none';

    c.fillStyle = tintColor;
    c.fillRect(0, 0, r.width, r.height);

    const sheen = c.createLinearGradient(0, 0, 0, r.height);
    sheen.addColorStop(0, `rgba(255, 255, 255, ${specularOpacity})`);
    sheen.addColorStop(0.35, 'rgba(255, 255, 255, 0.08)');
    sheen.addColorStop(1, 'rgba(255, 255, 255, 0.14)');
    c.fillStyle = sheen;
    c.fillRect(0, 0, r.width, r.height);
    c.restore();
  } else {
    roundRectPath(c, 0, 0, r.width, r.height, radius);
    c.fillStyle = tintColor;
    c.fill();
  }

  c.save();
  roundRectPath(c, 0.5, 0.5, Math.max(0, r.width - 1), Math.max(0, r.height - 1), radius);
  c.lineWidth = st.borderWidth || 1.25;
  c.strokeStyle = borderHighlight;
  c.stroke();
  c.restore();
}

function paintNode2D(node, isRoot = false, path = '0', dt = 1 / 60) {
  if (!node || !ctx) return;
  const r = node.presentationRect || node.modelRect;
  if (!r) return;

  const tr = resolveNodeTransform(node, node.testID || path, dt);
  const st = node.style || {};

  ctx.save();
  ctx.globalAlpha *= tr.opacity ?? 1;
  const cx = r.x + r.width / 2 + (tr.translateX || 0);
  const cy = r.y + r.height / 2 + (tr.translateY || 0);
  ctx.translate(cx, cy);
  ctx.scale(tr.scale || 1, tr.scale || 1);
  ctx.translate(-r.width / 2, -r.height / 2);

  if (isRoot) {
    paintAmbientWallpaper(ctx, r.width, r.height);
  } else if (node.glass) {
    paintLiquidGlassPass(ctx, r, tr, st, node.glass);
  } else {
    if (st.backgroundColor) {
      roundRectPath(ctx, 0, 0, r.width, r.height, st.borderRadius || 0);
      ctx.fillStyle = st.backgroundColor;
      ctx.fill();
    }
    if (st.borderWidth && st.borderColor) {
      roundRectPath(ctx, 0, 0, r.width, r.height, st.borderRadius || 0);
      ctx.lineWidth = st.borderWidth;
      ctx.strokeStyle = st.borderColor;
      ctx.stroke();
    }
  }

  if (node.type === 'Text' || node.type === 'TextInput') {
    const display = node.text && node.text.length > 0 ? node.text : node.placeholder || '';
    const isPlaceholder = node.type === 'TextInput' && (!node.text || node.text.length === 0);
    const fontSize = st.fontSize || 16;
    const weight = st.fontWeight || '400';
    ctx.font = `${weight} ${fontSize}px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif`;
    ctx.fillStyle = isPlaceholder ? '#8E8E93' : st.color || '#1C1C1E';
    ctx.textBaseline = 'middle';
    const padL = st.paddingLeft ?? st.paddingHorizontal ?? st.padding ?? 0;
    ctx.fillText(display, padL, r.height / 2);
  }

  if (showHitboxes && node.testID) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 82, 82, 0.85)';
    ctx.lineWidth = 1.25;
    ctx.strokeRect(0.5, 0.5, Math.max(0, r.width - 1), Math.max(0, r.height - 1));
    ctx.font = '600 9px ui-monospace, SFMono-Regular, monospace';
    const label = node.testID;
    const tw = ctx.measureText(label).width + 6;
    ctx.fillStyle = 'rgba(255, 82, 82, 0.88)';
    ctx.fillRect(0, 0, Math.min(r.width, tw), 13);
    ctx.fillStyle = '#FFFFFF';
    ctx.textBaseline = 'top';
    ctx.fillText(label, 3, 2);
    ctx.restore();
  }

  ctx.restore();

  const children = node.children || [];
  if (st.overflow === 'hidden') {
    ctx.save();
    roundRectPath(ctx, r.x, r.y, r.width, r.height, st.borderRadius || 0);
    ctx.clip();
    for (let i = 0; i < children.length; i++) {
      paintNode2D(children[i], false, `${path}.${i}`, dt);
    }
    ctx.restore();
  } else {
    for (let i = 0; i < children.length; i++) {
      paintNode2D(children[i], false, `${path}.${i}`, dt);
    }
  }
}

function paintDamageOverlay() {
  if (!showDamage || !ctx || !currentDamageRects || currentDamageRects.length === 0) return;
  ctx.save();
  for (const rect of currentDamageRects) {
    ctx.fillStyle = 'rgba(245, 158, 11, 0.16)';
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.95)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, Math.max(0, rect.width - 1), Math.max(0, rect.height - 1));
  }
  ctx.setLineDash([]);
  ctx.restore();
}

let lastFrameTimestamp = 0;

function renderFrame(frameNumber = 0) {
  if (!currentScene) return;
  const now = performance.now();
  const dt = lastFrameTimestamp > 0 ? Math.min(0.05, Math.max(0.001, (now - lastFrameTimestamp) / 1000)) : 1 / 60;
  lastFrameTimestamp = now;

  if (webgpuAvailable && gpuDevice && gpuContext && gpuPipeline) {
    renderFrameWebGPU(frameNumber, dt);
    return;
  }

  if (!ctx) return;
  const t0 = performance.now();
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, logicalWidth, logicalHeight);
  paintNode2D(currentScene, true, '0', dt);
  paintDamageOverlay();
  ctx.restore();

  const renderTimeMs = Math.round((performance.now() - t0) * 100) / 100;
  self.postMessage({
    type: 'frame_rendered',
    frameNumber,
    renderTimeMs,
    damageCount: currentDamageRects.length,
    backend: backendName,
    wasmLoaded,
  });
}

// ---------------------------------------------------------------------------
// 4. Worker Message Bus
// ---------------------------------------------------------------------------
self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'init') {
    canvas = msg.canvas;
    logicalWidth = msg.width || 393;
    logicalHeight = msg.height || 852;
    dpr = msg.dpr || 1;
    canvas.width = Math.round(logicalWidth * dpr);
    canvas.height = Math.round(logicalHeight * dpr);

    // Load WASM engine first so spring math is ready before first render
    await loadWasmEngine();

    // Try WebGPU WGSL pipeline first (OffscreenCanvas locks context type on first getContext)
    const gpuReady = await initWebGPU(canvas);
    if (!gpuReady) {
      ctx = canvas.getContext('2d');
      if (typeof OffscreenCanvas !== 'undefined') {
        backdropCanvas = new OffscreenCanvas(canvas.width, canvas.height);
        backdropCtx = backdropCanvas.getContext('2d');
      }
      backendName = wasmLoaded
        ? 'OffscreenCanvas2D + WASM (Fallback)'
        : 'OffscreenCanvas2D (Fallback)';
    }

    self.postMessage({
      type: 'ready',
      backend: backendName,
      webgpuAvailable,
      wasmLoaded,
    });
    if (currentScene) renderFrame(0);
    return;
  }

  if (msg.type === 'render') {
    currentScene = msg.scene;
    currentDamageRects = Array.isArray(msg.damageRects) ? msg.damageRects : [];
    renderFrame(msg.frameNumber || 0);
    return;
  }

  if (msg.type === 'set_overlays') {
    if (typeof msg.showHitboxes === 'boolean') showHitboxes = msg.showHitboxes;
    if (typeof msg.showDamage === 'boolean') showDamage = msg.showDamage;
    renderFrame(msg.frameNumber || 0);
    return;
  }

  if (msg.type === 'step_spring') {
    const next = stepSpringValue(
      msg.value ?? 0,
      msg.velocity ?? 0,
      msg.target ?? 0,
      msg.dt ?? 1 / 60,
      msg.config || DEFAULT_SPRING
    );
    self.postMessage({
      type: 'spring_stepped',
      id: msg.id,
      wasmLoaded,
      ...next,
    });
  }
};
