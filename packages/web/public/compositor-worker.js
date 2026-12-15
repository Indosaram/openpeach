/**
 * OpenPeach Multi-Worker Compositor (OffscreenCanvas + WebGPU Detection / Canvas2D Fallback)
 *
 * Renders CPU-streamed scene trees off the main thread, including:
 * - Liquid Glass frosted backdrop blur, saturation, and specular border pass
 * - Damage rectangle visualization overlay
 * - Interactive hitbox / testID overlay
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

async function detectWebGPU() {
  try {
    if (typeof navigator !== 'undefined' && navigator.gpu && typeof navigator.gpu.requestAdapter === 'function') {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        webgpuAvailable = true;
        backendName = 'WebGPU-Ready + OffscreenCanvas2D';
        return;
      }
    }
  } catch {
    // Fall back cleanly to Canvas2D
  }
  webgpuAvailable = false;
  backendName = 'OffscreenCanvas2D (Fallback)';
}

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
  // Subtle iOS-style wallpaper gradient behind root so Liquid Glass refraction is visible
  const grad = c.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, '#DCE7F9');
  grad.addColorStop(0.5, '#ECE6F8');
  grad.addColorStop(1, '#F6E7E1');
  c.fillStyle = grad;
  c.fillRect(0, 0, w, h);

  // Soft ambient blobs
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

  // Snapshot existing canvas into offscreen backdrop buffer for frosted blur pass
  if (backdropCanvas && backdropCtx && canvas) {
    backdropCtx.clearRect(0, 0, backdropCanvas.width, backdropCanvas.height);
    backdropCtx.drawImage(canvas, 0, 0);

    c.save();
    roundRectPath(c, 0, 0, r.width, r.height, radius);
    c.clip();

    // Draw blurred backdrop aligned in local node coordinates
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

    // Translucent glass tint
    c.fillStyle = tintColor;
    c.fillRect(0, 0, r.width, r.height);

    // Top-down specular sheen gradient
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

  // Crisp refractive border highlight
  c.save();
  roundRectPath(c, 0.5, 0.5, Math.max(0, r.width - 1), Math.max(0, r.height - 1), radius);
  c.lineWidth = st.borderWidth || 1.25;
  c.strokeStyle = borderHighlight;
  c.stroke();
  c.restore();
}

function paintNode(node, isRoot = false) {
  if (!node || !ctx) return;
  const r = node.presentationRect || node.modelRect;
  if (!r) return;

  const tr = node.presentationTransform || { translateX: 0, translateY: 0, scale: 1, opacity: 1 };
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

  if (st.overflow === 'hidden') {
    ctx.save();
    roundRectPath(ctx, r.x, r.y, r.width, r.height, st.borderRadius || 0);
    ctx.clip();
    (node.children || []).forEach((ch) => paintNode(ch, false));
    ctx.restore();
  } else {
    (node.children || []).forEach((ch) => paintNode(ch, false));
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

function renderFrame(frameNumber = 0) {
  if (!ctx || !currentScene) return;
  const t0 = performance.now();
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, logicalWidth, logicalHeight);
  paintNode(currentScene, true);
  paintDamageOverlay();
  ctx.restore();

  const renderTimeMs = Math.round((performance.now() - t0) * 100) / 100;
  self.postMessage({
    type: 'frame_rendered',
    frameNumber,
    renderTimeMs,
    damageCount: currentDamageRects.length,
  });
}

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
    ctx = canvas.getContext('2d');

    if (typeof OffscreenCanvas !== 'undefined') {
      backdropCanvas = new OffscreenCanvas(canvas.width, canvas.height);
      backdropCtx = backdropCanvas.getContext('2d');
    }

    await detectWebGPU();
    self.postMessage({
      type: 'ready',
      backend: backendName,
      webgpuAvailable,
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
  }
};
