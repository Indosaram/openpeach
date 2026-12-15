/**
 * OpenPeach Deterministic Frame Loop
 *
 * Mirrors Peach's frame-loop contract:
 * 1. One shared frameNumber & displayTimestamp per tick
 * 2. Drain input queue up to timestamp
 * 3. Step compositor-owned spring animations (independent of app JS stalls)
 * 4. Compute model layout & synchronize presentation layer
 * 5. Emit deterministic frame snapshot & hash for QA verification
 */

import { computeLayout, hitTest, stepSpring } from './scene.js';

export const DEVICE_PROFILES = {
  'iphone-17-pro': { name: 'iPhone 17 Pro', width: 393, height: 852, scale: 3, fps: 60 },
  'iphone-se': { name: 'iPhone SE', width: 375, height: 667, scale: 2, fps: 60 },
};

export class FrameLoop {
  constructor({ renderRoot, profile = 'iphone-17-pro', deterministic = true }) {
    this.renderRoot = renderRoot;
    this.profile = DEVICE_PROFILES[profile] ?? DEVICE_PROFILES['iphone-17-pro'];
    this.deterministic = deterministic;
    this.frameNumber = 0;
    this.displayTimestampMs = 0;
    this.missedFrames = 0;
    this.inputQueue = [];
    this.springs = new Map(); // key: `${nodeKey}:${prop}` -> { value, velocity }
    this.scene = null;
    this.focusedTestId = null;

    // Initial mount commit
    this.step(0);
  }

  enqueueInput(event) {
    this.inputQueue.push({
      ...event,
      timestampMs: event.timestampMs ?? this.displayTimestampMs,
    });
  }

  /**
   * Advances the simulator by one frame (default 16.6667ms for 60fps).
   */
  step(dtMs = 1000 / this.profile.fps) {
    this.frameNumber += 1;
    this.displayTimestampMs = Math.round((this.displayTimestampMs + dtMs) * 1000) / 1000;

    // 1. Drain input queue up to displayTimestampMs
    const pending = this.inputQueue.filter((e) => e.timestampMs <= this.displayTimestampMs);
    this.inputQueue = this.inputQueue.filter((e) => e.timestampMs > this.displayTimestampMs);

    for (const evt of pending) {
      this._dispatchInput(evt);
    }

    // 2. Render app tree & compute model layout
    const rawTree = this.renderRoot();
    const laidOut = computeLayout(rawTree, {
      x: 0,
      y: 0,
      width: this.profile.width,
      height: this.profile.height,
    });

    // 3. Step spring animations on presentation layer
    const dtSec = dtMs > 0 ? dtMs / 1000 : 1 / this.profile.fps;
    this._applyPresentationSprings(laidOut, dtSec, 'root');

    this.scene = laidOut;
    return {
      frameNumber: this.frameNumber,
      displayTimestampMs: this.displayTimestampMs,
      scene: this.scene,
      sceneHash: this.computeSceneHash(),
    };
  }

  _dispatchInput(evt) {
    if (!this.scene) return;

    if (evt.type === 'tap') {
      const target = hitTest(this.scene, evt.x, evt.y, true);
      if (target) {
        if (target.type === 'TextInput') {
          this.focusedTestId = target.testID ?? null;
        }
        if (typeof target.onPress === 'function') {
          target.onPress({ x: evt.x, y: evt.y, frameNumber: this.frameNumber });
        }
      }
    } else if (evt.type === 'text') {
      const target = this._findNode(this.scene, (n) => n.testID === (evt.testID ?? this.focusedTestId));
      if (target && typeof target.onChangeText === 'function') {
        target.onChangeText(evt.value);
      }
    } else if (evt.type === 'scroll') {
      const target = evt.testID
        ? this._findNode(this.scene, (n) => n.testID === evt.testID)
        : hitTest(this.scene, evt.x ?? this.profile.width / 2, evt.y ?? this.profile.height / 2, true);
      if (target && typeof target.onScroll === 'function') {
        target.onScroll(evt.deltaY);
      }
    }
  }

  _findNode(node, predicate) {
    if (!node) return null;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) {
      const found = this._findNode(child, predicate);
      if (found) return found;
    }
    return null;
  }

  _applyPresentationSprings(node, dtSec, path) {
    const keyBase = node.testID ?? path;
    const animProps = ['translateX', 'translateY', 'scale', 'opacity'];

    for (const prop of animProps) {
      const target = node.presentationTransform[prop];
      const springKey = `${keyBase}:${prop}`;
      if (!node.spring) {
        this.springs.set(springKey, { value: target, velocity: 0 });
        continue;
      }

      const prev = this.springs.get(springKey) ?? { value: target, velocity: 0 };
      const next = stepSpring(prev, target, dtSec, node.spring === true ? undefined : node.spring);
      this.springs.set(springKey, next);
      node.presentationTransform[prop] = Math.round(next.value * 1000) / 1000;
    }

    (node.children ?? []).forEach((child, idx) => {
      this._applyPresentationSprings(child, dtSec, `${path}.${idx}`);
    });
  }

  /**
   * Produces a fast deterministic hash of the current presentation scene
   * so CI can verify frame-for-frame reproducibility.
   */
  computeSceneHash() {
    const snapshot = JSON.stringify(this._serializeForHash(this.scene));
    let h = 2166136261;
    for (let i = 0; i < snapshot.length; i++) {
      h ^= snapshot.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  _serializeForHash(node) {
    if (!node) return null;
    return {
      t: node.type,
      id: node.testID ?? null,
      txt: node.text ?? null,
      r: node.presentationRect,
      tr: node.presentationTransform,
      c: (node.children ?? []).map((ch) => this._serializeForHash(ch)),
    };
  }
}
