/**
 * OpenPeach 4-Context Architecture — Shell Worker (`shell-worker.js`)
 *
 * Owns OS chrome state (status bar, keyboard, alerts, sheets, home switcher),
 * native scroll momentum physics (rubber-band + exponential deceleration),
 * gesture arbitration, native-driver `Animated` graph stepping (`timing`,
 * `spring`, `decay`), direct `MessageChannel` forwarding to `compositor-worker.js`,
 * and fast numeric state publication into optional `SharedArrayBuffer` (`Float64Array`)
 * with graceful `postMessage` fallback when COOP/COEP is absent.
 */

(function initShellWorker(globalScope) {
  'use strict';

  const SHELL_SAB_SLOTS = {
    SEQLOCK: 0,
    FRAME_NUMBER: 1,
    SCROLL_OFFSET_Y: 2,
    SCROLL_VELOCITY_Y: 3,
    SCROLL_SETTLED: 4,
    KEYBOARD_VISIBLE: 5,
    KEYBOARD_HEIGHT: 6,
    GESTURE_STATE_CODE: 7,
    ACTIVE_ANIMATIONS: 8,
    LAST_COMMIT_ID: 9,
    TIMESTAMP_MS: 10,
    ANIM_VALUE_0: 11,
    ANIM_VALUE_1: 12,
    ANIM_VALUE_2: 13,
    ANIM_VALUE_3: 14,
    ANIM_VALUE_4: 15,
    ANIM_VALUE_5: 16,
    LENGTH: 17,
  };

  const GESTURE_CODE = {
    none: 0,
    tap: 1,
    pan: 2,
    scroll: 3,
    swipe: 4,
    edgeBack: 5,
    longPress: 6,
  };

  const SCROLL_DEFAULTS = {
    decelerationRate: 0.998,
    rubberBandFactor: 0.55,
    bounceStiffness: 220,
    bounceDamping: 30,
    bounceMass: 1,
    restVelocityThreshold: 5,
    restDisplacementThreshold: 0.25,
    maxVelocity: 12000,
    maxSubStepSec: 1 / 120,
  };

  function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }

  function finite(v, fallback) {
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  }

  function rubberBand(overscroll, dim, factor) {
    const d = dim > 0 ? dim : 100;
    const c = clamp(finite(factor, 0.55), 0.05, 1);
    return Math.sign(overscroll) * (1 - 1 / ((Math.abs(overscroll) * c) / d + 1)) * d;
  }

  function inverseRubberBand(banded, dim, factor) {
    const d = dim > 0 ? dim : 100;
    const c = clamp(finite(factor, 0.55), 0.05, 1);
    const abs = Math.min(Math.abs(banded), d * 0.85);
    return (Math.sign(banded) * (d / c) * abs) / Math.max(1e-6, d - abs);
  }

  function applyRubberBandDrag(offset, delta, minScroll, maxScroll, viewportSize, factor) {
    const min = finite(minScroll, 0);
    const max = Math.max(min, finite(maxScroll, min));
    const vp = viewportSize > 0 ? viewportSize : 100;
    const c = finite(factor, SCROLL_DEFAULTS.rubberBandFactor);
    const raw =
      offset < min
        ? min + inverseRubberBand(offset - min, vp, c)
        : offset > max
          ? max + inverseRubberBand(offset - max, vp, c)
          : offset;
    const nextRaw = raw + finite(delta, 0);
    if (nextRaw < min) return min + rubberBand(nextRaw - min, vp, c);
    if (nextRaw > max) return max + rubberBand(nextRaw - max, vp, c);
    return nextRaw;
  }

  function stepScrollState(state, dtSec) {
    if (state.dragging) return state;
    const totalDt = clamp(finite(dtSec, 1 / 60), 0, 0.1);
    if (totalDt <= 0) return state;

    const steps = Math.max(1, Math.ceil(totalDt / SCROLL_DEFAULTS.maxSubStepSec));
    const dt = totalDt / steps;
    let offset = state.offset;
    let velocity = clamp(state.velocity, -SCROLL_DEFAULTS.maxVelocity, SCROLL_DEFAULTS.maxVelocity);

    for (let i = 0; i < steps; i++) {
      if (offset < state.minScroll || offset > state.maxScroll) {
        const boundary = offset < state.minScroll ? state.minScroll : state.maxScroll;
        const disp = offset - boundary;
        const accel =
          (-SCROLL_DEFAULTS.bounceStiffness * disp - SCROLL_DEFAULTS.bounceDamping * velocity) /
          SCROLL_DEFAULTS.bounceMass;
        velocity += accel * dt;
        offset += velocity * dt;
      } else {
        const decay = Math.pow(SCROLL_DEFAULTS.decelerationRate, dt * 1000);
        velocity *= decay;
        offset += velocity * dt;
      }
    }

    let settled = false;
    if (offset < state.minScroll || offset > state.maxScroll) {
      const boundary = offset < state.minScroll ? state.minScroll : state.maxScroll;
      if (
        Math.abs(offset - boundary) <= SCROLL_DEFAULTS.restDisplacementThreshold &&
        Math.abs(velocity) <= SCROLL_DEFAULTS.restVelocityThreshold
      ) {
        offset = boundary;
        velocity = 0;
        settled = true;
      }
    } else if (Math.abs(velocity) <= SCROLL_DEFAULTS.restVelocityThreshold) {
      velocity = 0;
      settled = true;
    }

    state.offset = Math.round(offset * 1000) / 1000;
    state.velocity = Math.round(velocity * 1000) / 1000;
    state.settled = settled;
    return state;
  }

  function evalEasing(name, t) {
    const u = clamp(t, 0, 1);
    if (name === 'easeIn') return u * u * u;
    if (name === 'easeOut') return 1 - Math.pow(1 - u, 3);
    if (name === 'easeInOut') return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
    return u;
  }

  function stepNativeAnimation(anim, dtMs) {
    if (anim.settled) return anim;
    const dt = finite(dtMs, 16.67);
    if (dt <= 0) return anim;

    if (anim.kind === 'timing') {
      anim.elapsedMs += dt;
      const delay = finite(anim.delayMs, 0);
      if (anim.elapsedMs < delay) {
        anim.value = anim.fromValue;
        anim.progress = 0;
        return anim;
      }
      const duration = Math.max(1, finite(anim.durationMs, 300));
      const rawT = clamp((anim.elapsedMs - delay) / duration, 0, 1);
      const eased = evalEasing(anim.easing || 'easeInOut', rawT);
      anim.progress = rawT;
      anim.value = anim.fromValue + (anim.toValue - anim.fromValue) * eased;
      if (rawT >= 1) {
        anim.value = anim.toValue;
        anim.settled = true;
      }
      return anim;
    }

    if (anim.kind === 'spring') {
      const totalDtSec = clamp(dt / 1000, 0, 0.05);
      if (totalDtSec <= 0) return anim;
      const stiffness = Math.max(0, finite(anim.stiffness, 180));
      const damping = Math.max(0, finite(anim.damping, 22));
      const mass = Math.max(0.1, finite(anim.mass, 1));
      const precision = Math.max(1e-6, finite(anim.precision, 0.01));
      const omega = Math.sqrt(stiffness / mass);
      const stabilityMaxDt = omega > 1e-6 ? 0.25 / omega : SCROLL_DEFAULTS.maxSubStepSec;
      const maxStep = Math.min(SCROLL_DEFAULTS.maxSubStepSec, Math.max(1 / 2400, stabilityMaxDt));
      const steps = Math.max(1, Math.ceil(totalDtSec / maxStep));
      const subDt = totalDtSec / steps;

      for (let i = 0; i < steps; i++) {
        const accel = (-stiffness * (anim.value - anim.toValue) - damping * anim.velocity) / mass;
        anim.velocity += accel * subDt;
        anim.value += anim.velocity * subDt;
        if (!Number.isFinite(anim.value) || !Number.isFinite(anim.velocity)) {
          anim.value = anim.toValue;
          anim.velocity = 0;
          anim.progress = 1;
          anim.settled = true;
          return anim;
        }
      }

      if (Math.abs(anim.value - anim.toValue) <= precision && Math.abs(anim.velocity) <= precision) {
        anim.value = anim.toValue;
        anim.velocity = 0;
        anim.progress = 1;
        anim.settled = true;
      } else {
        const span = Math.abs(anim.toValue - anim.fromValue);
        anim.progress = span > 1e-6 ? clamp(1 - Math.abs(anim.toValue - anim.value) / span, 0, 0.99) : 0;
      }
      return anim;
    }

    if (anim.kind === 'decay') {
      const decel = clamp(finite(anim.deceleration, 0.998), 0.8, 0.9999);
      const dtSec = dt / 1000;
      anim.velocity *= Math.pow(decel, dt);
      anim.value += anim.velocity * dtSec;
      if (Math.abs(anim.velocity) <= finite(anim.restVelocityThreshold, 5)) {
        anim.velocity = 0;
        anim.progress = 1;
        anim.settled = true;
      }
      return anim;
    }

    anim.settled = true;
    return anim;
  }

  function createShellRuntime(postHost, nowFn) {
    let tenantPort = null;
    let compositorPort = null;
    let sharedView = null;
    let sharedSeqView = null;
    let disposed = false;

    let frameNumber = 0;
    let lastCommitId = 0;
    let nextAnimSeq = 0;
    let latestScene = null;
    let latestDamageRects = [];
    let primaryScrollId = null;

    const chrome = {
      statusBar: {
        time: '9:41',
        batteryLevel: 1,
        batteryCharging: false,
        wifiBars: 3,
        signalBars: 4,
        style: 'dark',
        hidden: false,
      },
      keyboard: {
        visible: false,
        height: 0,
        mode: 'default',
        focusedNodeId: null,
      },
      alerts: [],
      sheets: [],
      homeSwitcher: {
        open: false,
        activeAppId: null,
        recentApps: [],
      },
    };

    const scrolls = new Map();
    const animations = new Map();

    const gesture = {
      active: false,
      pointerId: null,
      startX: 0,
      startY: 0,
      currentX: 0,
      currentY: 0,
      startTimeMs: 0,
      lastTimeMs: 0,
      velocityX: 0,
      velocityY: 0,
      winner: 'none',
      slopPx: 8,
      edgeZonePx: 24,
    };

    const stats = {
      messagesFromTenant: 0,
      batchesUnwrapped: 0,
      commitsForwarded: 0,
      ticksProcessed: 0,
      sabWrites: 0,
      fallbackSyncs: 0,
    };

    function getOrCreateScroll(id, config) {
      let s = scrolls.get(id);
      if (!s) {
        s = {
          id: id,
          offset: finite(config && config.offset, 0),
          velocity: 0,
          minScroll: finite(config && config.minScroll, 0),
          maxScroll: finite(config && config.maxScroll, 1000),
          viewportSize: finite(config && config.viewportSize, 600),
          settled: true,
          dragging: false,
        };
        scrolls.set(id, s);
        if (primaryScrollId === null) primaryScrollId = id;
      } else if (config) {
        if (typeof config.minScroll === 'number') s.minScroll = config.minScroll;
        if (typeof config.maxScroll === 'number') s.maxScroll = Math.max(s.minScroll, config.maxScroll);
        if (typeof config.viewportSize === 'number' && config.viewportSize > 0) {
          s.viewportSize = config.viewportSize;
        }
      }
      return s;
    }

    function publishNumericState() {
      const primaryScroll = primaryScrollId ? scrolls.get(primaryScrollId) : null;
      let activeAnimCount = 0;
      const animValues = [];
      for (const a of animations.values()) {
        if (!a.settled) {
          activeAnimCount += 1;
          if (animValues.length < 6) animValues.push(a.value);
        }
      }
      const now = nowFn();

      if (sharedView && sharedSeqView) {
        const useAtomics = typeof Atomics !== 'undefined';
        const prevSeq = useAtomics ? Atomics.load(sharedSeqView, 0) : sharedSeqView[0];
        const writeSeq = ((prevSeq + 1) | 1) | 0;
        if (useAtomics) {
          Atomics.store(sharedSeqView, 0, writeSeq);
        } else {
          sharedSeqView[0] = writeSeq;
        }

        sharedView[SHELL_SAB_SLOTS.FRAME_NUMBER] = frameNumber;
        sharedView[SHELL_SAB_SLOTS.SCROLL_OFFSET_Y] = primaryScroll ? primaryScroll.offset : 0;
        sharedView[SHELL_SAB_SLOTS.SCROLL_VELOCITY_Y] = primaryScroll ? primaryScroll.velocity : 0;
        sharedView[SHELL_SAB_SLOTS.SCROLL_SETTLED] = primaryScroll ? (primaryScroll.settled ? 1 : 0) : 1;
        sharedView[SHELL_SAB_SLOTS.KEYBOARD_VISIBLE] = chrome.keyboard.visible ? 1 : 0;
        sharedView[SHELL_SAB_SLOTS.KEYBOARD_HEIGHT] = chrome.keyboard.height;
        sharedView[SHELL_SAB_SLOTS.GESTURE_STATE_CODE] = GESTURE_CODE[gesture.winner] || 0;
        sharedView[SHELL_SAB_SLOTS.ACTIVE_ANIMATIONS] = activeAnimCount;
        sharedView[SHELL_SAB_SLOTS.LAST_COMMIT_ID] = lastCommitId;
        sharedView[SHELL_SAB_SLOTS.TIMESTAMP_MS] = now;
        for (let i = 0; i < 6; i++) {
          sharedView[SHELL_SAB_SLOTS.ANIM_VALUE_0 + i] = i < animValues.length ? animValues[i] : 0;
        }

        const doneSeq = (writeSeq + 1) | 0;
        if (useAtomics) {
          Atomics.store(sharedSeqView, 0, doneSeq);
        } else {
          sharedSeqView[0] = doneSeq;
        }
        stats.sabWrites += 1;
        return;
      }

      stats.fallbackSyncs += 1;
      postHost({
        type: 'shell_state_sync',
        state: {
          frameNumber: frameNumber,
          scrollOffsetY: primaryScroll ? primaryScroll.offset : 0,
          scrollVelocityY: primaryScroll ? primaryScroll.velocity : 0,
          scrollSettled: primaryScroll ? primaryScroll.settled : true,
          keyboardVisible: chrome.keyboard.visible,
          keyboardHeight: chrome.keyboard.height,
          gestureWinner: gesture.winner,
          activeAnimations: activeAnimCount,
          lastCommitId: lastCommitId,
          timestampMs: now,
          animValues: animValues,
        },
      });
    }

    function forwardToCompositor(scene, damageRects) {
      if (!scene) return;
      frameNumber += 1;
      stats.commitsForwarded += 1;
      const animatedValues = {};
      for (const [id, a] of animations.entries()) {
        animatedValues[id] = {
          nodeId: a.nodeId || null,
          property: a.property || null,
          value: a.value,
          settled: a.settled,
        };
      }
      const payload = {
        type: 'render',
        scene: scene,
        damageRects: Array.isArray(damageRects) ? damageRects : [],
        frameNumber: frameNumber,
        commitId: lastCommitId,
        chromeState: {
          statusBar: { ...chrome.statusBar },
          keyboard: { ...chrome.keyboard },
          alertCount: chrome.alerts.length,
          sheetCount: chrome.sheets.length,
          homeSwitcherOpen: chrome.homeSwitcher.open,
        },
        animatedValues: animatedValues,
      };
      if (compositorPort && typeof compositorPort.postMessage === 'function') {
        compositorPort.postMessage(payload);
      } else {
        postHost({ type: 'shell_compositor_render', payload: payload });
      }
      publishNumericState();
    }

    function handleTenantSingleMessage(msg) {
      if (!msg || typeof msg !== 'object') return;
      stats.messagesFromTenant += 1;

      if (msg.type === 'scene_commit') {
        lastCommitId = finite(msg.commitId, lastCommitId + 1);
        latestScene = msg.scene;
        latestDamageRects = Array.isArray(msg.damageRects) ? msg.damageRects : [];
        forwardToCompositor(latestScene, latestDamageRects);
        return;
      }

      if (msg.type === 'start_animation') {
        startAnimation(msg.animation || msg);
        return;
      }

      if (msg.type === 'stop_animation' && msg.id) {
        animations.delete(msg.id);
        publishNumericState();
        return;
      }

      postHost({ type: 'shell_tenant_message', message: msg });
    }

    function handleTenantMessage(msg) {
      if (!msg || typeof msg !== 'object' || disposed) return;
      if (msg.type === 'tenant_batch' && Array.isArray(msg.messages)) {
        stats.batchesUnwrapped += 1;
        for (let i = 0; i < msg.messages.length; i++) {
          handleTenantSingleMessage(msg.messages[i]);
        }
        return;
      }
      handleTenantSingleMessage(msg);
    }

    function startAnimation(spec) {
      const id = String(spec.id || 'anim-' + (++nextAnimSeq));
      const fromValue = finite(spec.fromValue, finite(spec.value, 0));
      const anim = {
        id: id,
        nodeId: spec.nodeId || null,
        property: spec.property || 'opacity',
        kind: spec.kind || 'timing',
        fromValue: fromValue,
        toValue: finite(spec.toValue, 1),
        value: fromValue,
        velocity: finite(spec.velocity, 0),
        durationMs: finite(spec.durationMs, 300),
        delayMs: finite(spec.delayMs, 0),
        easing: spec.easing || 'easeInOut',
        stiffness: finite(spec.stiffness, 180),
        damping: finite(spec.damping, 22),
        mass: finite(spec.mass, 1),
        precision: finite(spec.precision, 0.01),
        deceleration: finite(spec.deceleration, 0.998),
        elapsedMs: 0,
        progress: 0,
        settled: false,
      };
      animations.set(id, anim);
      publishNumericState();
      return anim;
    }

    function arbitrateGesture(ev) {
      const now = finite(ev.timestampMs, nowFn());
      if (ev.phase === 'down') {
        gesture.active = true;
        gesture.pointerId = ev.pointerId ?? 1;
        gesture.startX = finite(ev.x, 0);
        gesture.startY = finite(ev.y, 0);
        gesture.currentX = gesture.startX;
        gesture.currentY = gesture.startY;
        gesture.startTimeMs = now;
        gesture.lastTimeMs = now;
        gesture.velocityX = 0;
        gesture.velocityY = 0;
        gesture.winner = 'none';
      } else if (ev.phase === 'move' && gesture.active) {
        const nextX = finite(ev.x, gesture.currentX);
        const nextY = finite(ev.y, gesture.currentY);
        const dtSec = Math.max(0.001, (now - gesture.lastTimeMs) / 1000);
        gesture.velocityX = (nextX - gesture.currentX) / dtSec;
        gesture.velocityY = (nextY - gesture.currentY) / dtSec;
        gesture.currentX = nextX;
        gesture.currentY = nextY;
        gesture.lastTimeMs = now;

        const dx = nextX - gesture.startX;
        const dy = nextY - gesture.startY;
        const dist = Math.hypot(dx, dy);

        if (gesture.winner === 'none' && dist >= gesture.slopPx) {
          if (gesture.startX <= gesture.edgeZonePx && dx > Math.abs(dy) * 1.2) {
            gesture.winner = 'edgeBack';
          } else if (Math.abs(dy) >= Math.abs(dx) * 1.15) {
            gesture.winner = 'scroll';
          } else {
            gesture.winner = 'pan';
          }
        }
      } else if (ev.phase === 'up' || ev.phase === 'cancel') {
        const duration = now - gesture.startTimeMs;
        const dx = gesture.currentX - gesture.startX;
        const dy = gesture.currentY - gesture.startY;
        const dist = Math.hypot(dx, dy);
        if (ev.phase === 'up' && gesture.winner === 'none') {
          if (dist < gesture.slopPx) {
            gesture.winner = duration >= 450 ? 'longPress' : 'tap';
          }
        } else if (
          ev.phase === 'up' &&
          gesture.winner === 'pan' &&
          Math.abs(gesture.velocityX) > 600
        ) {
          gesture.winner = 'swipe';
        }
        gesture.active = false;
      }

      const result = {
        winner: gesture.winner,
        active: gesture.active,
        x: gesture.currentX,
        y: gesture.currentY,
        velocityX: Math.round(gesture.velocityX * 100) / 100,
        velocityY: Math.round(gesture.velocityY * 100) / 100,
      };
      publishNumericState();
      if (tenantPort && typeof tenantPort.postMessage === 'function') {
        tenantPort.postMessage({ type: 'input_event', gesture: result, phase: ev.phase });
      }
      return result;
    }

    function tick(dtMs) {
      if (disposed) return;
      stats.ticksProcessed += 1;
      const effectiveDtMs = finite(dtMs, 16.67);
      if (effectiveDtMs <= 0) return;
      const dtSec = effectiveDtMs / 1000;
      let needsComposite = false;

      for (const s of scrolls.values()) {
        if (!s.settled && !s.dragging) {
          stepScrollState(s, dtSec);
          needsComposite = true;
        }
      }

      for (const anim of animations.values()) {
        if (!anim.settled) {
          stepNativeAnimation(anim, effectiveDtMs);
          needsComposite = true;
        }
      }

      if (needsComposite && latestScene) {
        forwardToCompositor(latestScene, latestDamageRects);
      } else {
        publishNumericState();
      }

      for (const [id, anim] of animations.entries()) {
        if (anim.settled) {
          animations.delete(id);
        }
      }
    }

    function bindTenantPort(port) {
      if (tenantPort && typeof tenantPort.close === 'function') {
        try {
          tenantPort.onmessage = null;
          tenantPort.close();
        } catch {
          // Ignore close errors
        }
      }
      tenantPort = port || null;
      if (tenantPort) {
        tenantPort.onmessage = function (ev) {
          handleTenantMessage(ev ? ev.data : null);
        };
        if (typeof tenantPort.start === 'function') tenantPort.start();
      }
    }

    function bindCompositorPort(port) {
      if (compositorPort && typeof compositorPort.close === 'function') {
        try {
          compositorPort.onmessage = null;
          compositorPort.close();
        } catch {
          // Ignore close errors
        }
      }
      compositorPort = port || null;
      if (compositorPort && typeof compositorPort.start === 'function') {
        compositorPort.start();
      }
    }

    function attachSharedBuffer(sab) {
      if (
        sab &&
        typeof Float64Array !== 'undefined' &&
        typeof Int32Array !== 'undefined' &&
        sab.byteLength >= SHELL_SAB_SLOTS.LENGTH * 8
      ) {
        sharedSeqView = new Int32Array(sab, 0, 2);
        sharedView = new Float64Array(sab);
        publishNumericState();
        return true;
      }
      sharedSeqView = null;
      sharedView = null;
      return false;
    }

    function updateChrome(patch) {
      if (!patch || typeof patch !== 'object') return;
      if (patch.statusBar) Object.assign(chrome.statusBar, patch.statusBar);
      if (patch.keyboard) Object.assign(chrome.keyboard, patch.keyboard);
      if (patch.pushAlert) chrome.alerts.push(patch.pushAlert);
      if (patch.dismissAlertId) {
        chrome.alerts = chrome.alerts.filter((a) => a.id !== patch.dismissAlertId);
      }
      if (patch.pushSheet) chrome.sheets.push(patch.pushSheet);
      if (patch.dismissSheetId) {
        chrome.sheets = chrome.sheets.filter((s) => s.id !== patch.dismissSheetId);
      }
      if (patch.homeSwitcher) Object.assign(chrome.homeSwitcher, patch.homeSwitcher);
      publishNumericState();
      if (tenantPort && typeof tenantPort.postMessage === 'function') {
        tenantPort.postMessage({ type: 'chrome_state', chrome: chrome });
      }
    }

    function handleHostMessage(msg, ports) {
      if (!msg || typeof msg !== 'object' || disposed) return;

      if (msg.type === 'init') {
        if (msg.sharedBuffer) attachSharedBuffer(msg.sharedBuffer);
        postHost({
          type: 'shell_ready',
          sharedBufferAttached: Boolean(sharedView),
        });
        return;
      }

      if (msg.type === 'bind_tenant_port') {
        bindTenantPort((ports && ports[0]) || msg.port || null);
        postHost({ type: 'shell_tenant_bound', ok: Boolean(tenantPort) });
        return;
      }

      if (msg.type === 'bind_compositor_port') {
        bindCompositorPort((ports && ports[0]) || msg.port || null);
        postHost({ type: 'shell_compositor_bound', ok: Boolean(compositorPort) });
        return;
      }

      if (msg.type === 'attach_shared_buffer') {
        const ok = attachSharedBuffer(msg.sharedBuffer);
        postHost({ type: 'shell_sab_attached', ok: ok });
        return;
      }

      if (msg.type === 'chrome_update') {
        updateChrome(msg.patch);
        return;
      }

      if (msg.type === 'scroll_drag') {
        const s = getOrCreateScroll(msg.scrollId || 'root', msg);
        s.dragging = true;
        s.settled = false;
        s.offset = applyRubberBandDrag(
          s.offset,
          finite(msg.deltaY, 0),
          s.minScroll,
          s.maxScroll,
          s.viewportSize,
          msg.rubberBandFactor
        );
        s.velocity = finite(msg.velocityY, s.velocity);
        publishNumericState();
        return;
      }

      if (msg.type === 'scroll_release') {
        const s = getOrCreateScroll(msg.scrollId || 'root', msg);
        s.dragging = false;
        s.velocity = finite(msg.velocityY, s.velocity);
        s.settled = false;
        publishNumericState();
        return;
      }

      if (msg.type === 'gesture') {
        arbitrateGesture(msg);
        return;
      }

      if (msg.type === 'start_animation') {
        startAnimation(msg.animation || msg);
        return;
      }

      if (msg.type === 'tick') {
        tick(msg.dtMs);
        return;
      }

      if (msg.type === 'get_state') {
        postHost({
          type: 'shell_state',
          requestId: msg.requestId || null,
          chrome: chrome,
          scrolls: Array.from(scrolls.values()),
          animations: Array.from(animations.values()),
          gesture: { ...gesture },
          stats: { ...stats, sharedBufferAttached: Boolean(sharedView) },
        });
        return;
      }

      if (msg.type === 'dispose') {
        dispose();
        postHost({ type: 'shell_disposed' });
      }
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      if (tenantPort && typeof tenantPort.close === 'function') {
        try {
          tenantPort.onmessage = null;
          tenantPort.close();
        } catch {
          // Ignore close errors
        }
      }
      if (compositorPort && typeof compositorPort.close === 'function') {
        try {
          compositorPort.onmessage = null;
          compositorPort.close();
        } catch {
          // Ignore close errors
        }
      }
      tenantPort = null;
      compositorPort = null;
      sharedSeqView = null;
      sharedView = null;
      scrolls.clear();
      animations.clear();
    }

    return {
      bindTenantPort: bindTenantPort,
      bindCompositorPort: bindCompositorPort,
      attachSharedBuffer: attachSharedBuffer,
      handleHostMessage: handleHostMessage,
      handleTenantMessage: handleTenantMessage,
      updateChrome: updateChrome,
      arbitrateGesture: arbitrateGesture,
      startAnimation: startAnimation,
      getOrCreateScroll: getOrCreateScroll,
      tick: tick,
      getSnapshot: function () {
        return {
          frameNumber: frameNumber,
          lastCommitId: lastCommitId,
          chrome: chrome,
          scrolls: Array.from(scrolls.values()),
          animations: Array.from(animations.values()),
          gesture: { ...gesture },
          stats: { ...stats, sharedBufferAttached: Boolean(sharedView) },
        };
      },
      dispose: dispose,
    };
  }

  const nowImpl =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? function () {
          return performance.now();
        }
      : function () {
          return Date.now();
        };

  const postHostImpl = function (msg, transfer) {
    if (typeof globalScope.postMessage === 'function') {
      if (transfer) {
        globalScope.postMessage(msg, transfer);
      } else {
        globalScope.postMessage(msg);
      }
    }
  };

  const runtime = createShellRuntime(postHostImpl, nowImpl);

  globalScope.onmessage = function onHostMessage(event) {
    runtime.handleHostMessage(event ? event.data : null, event ? event.ports : null);
  };

  globalScope.__OPENPEACH_SHELL_INTERNALS__ = {
    SHELL_SAB_SLOTS: SHELL_SAB_SLOTS,
    GESTURE_CODE: GESTURE_CODE,
    applyRubberBandDrag: applyRubberBandDrag,
    stepScrollState: stepScrollState,
    stepNativeAnimation: stepNativeAnimation,
    createShellRuntime: createShellRuntime,
    runtime: runtime,
  };
})(typeof self !== 'undefined' ? self : globalThis);
