/**
 * OpenPeach CPU-Only Scene Streaming Protocol
 *
 * Streams compact scene graph diffs, native spring animation descriptors,
 * and damage rectangles instead of video frames. Enforces single-controller
 * input locking with unlimited spectator viewers.
 */

export type ClientRole = 'controller' | 'spectator';

export interface TapInputEvent {
  type: 'tap';
  x: number;
  y: number;
  timestampMs?: number;
  clientId?: string;
}

export interface TextInputEvent {
  type: 'text';
  testID?: string;
  value: string;
  timestampMs?: number;
  clientId?: string;
}

export interface ScrollInputEvent {
  type: 'scroll';
  testID?: string;
  x?: number;
  y?: number;
  deltaY: number;
  timestampMs?: number;
  clientId?: string;
}

export interface KeyInputEvent {
  type: 'key';
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  timestampMs?: number;
  clientId?: string;
}

export interface CompositionUpdateInputEvent {
  type: 'compositionupdate';
  value: string;
  timestampMs?: number;
  clientId?: string;
}

export interface CompositionEndInputEvent {
  type: 'compositionend';
  value: string;
  timestampMs?: number;
  clientId?: string;
}

export interface SelectionInputEvent {
  type: 'selection';
  selectionStart: number;
  selectionEnd?: number;
  timestampMs?: number;
  clientId?: string;
}

export interface BlurInputEvent {
  type: 'blur';
  timestampMs?: number;
  clientId?: string;
}

export type InputEvent =
  | TapInputEvent
  | TextInputEvent
  | KeyInputEvent
  | CompositionUpdateInputEvent
  | CompositionEndInputEvent
  | SelectionInputEvent
  | BlurInputEvent
  | ScrollInputEvent;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PresentationTransform {
  translateX: number;
  translateY: number;
  scale: number;
  opacity: number;
}

export interface SpringConfig {
  stiffness?: number;
  damping?: number;
  mass?: number;
  precision?: number;
}

export interface GlassMaterial {
  blurRadius?: number;
  tintColor?: string;
  borderHighlight?: string;
  saturation?: number;
  specularOpacity?: number;
}

export interface SerializableSceneNode {
  type: string;
  testID?: string;
  text?: string;
  placeholder?: string;
  accessibilityLabel?: string;
  accessibilityRole?: string;
  scrollOffset?: number;
  style?: Record<string, unknown>;
  spring?: boolean | SpringConfig;
  glass?: boolean | GlassMaterial;
  modelRect?: Rect;
  presentationRect?: Rect;
  presentationTransform?: PresentationTransform;
  children: SerializableSceneNode[];
}

export interface SpringDescriptor {
  nodeKey: string;
  property: 'translateX' | 'translateY' | 'scale' | 'opacity';
  from: number;
  to: number;
  velocity: number;
  stiffness: number;
  damping: number;
  mass: number;
  precision: number;
}

export interface SceneNodePatch {
  op: 'upsert' | 'remove';
  path: string;
  /** Shallow node payload without children array (children are addressed by path). */
  node?: Omit<SerializableSceneNode, 'children'> & { childCount: number };
}

export interface SceneDiffPacket {
  type: 'scene_diff';
  seq: number;
  frameNumber: number;
  displayTimestampMs: number;
  sentAtMs: number;
  sceneHash: string;
  isKeyframe: boolean;
  inMotion: boolean;
  patches: SceneNodePatch[];
  springs: SpringDescriptor[];
  damageRects: Rect[];
  fullScene?: SerializableSceneNode | null;
  accessibilityTree?: unknown;
}

export interface RoleAssignedMessage {
  type: 'role_assigned';
  clientId: string;
  role: ClientRole;
  controllerId: string | null;
  spectatorCount: number;
}

export interface ControllerUpdateMessage {
  type: 'controller_update';
  controllerId: string | null;
  spectatorCount: number;
}

export type HmrErrorPhase = 'resolve' | 'bundle' | 'evaluate' | 'render';

export interface HmrUpdateMessage {
  type: 'hmr_update';
  version: number;
  changedFile: string;
  rebuildMs: number;
  bundleMs: number;
  timestampMs: number;
  statePreserved: boolean;
  diff: SceneDiffPacket;
}

export interface HmrErrorMessage {
  type: 'hmr_error';
  version: number;
  changedFile: string;
  phase: HmrErrorPhase;
  error: string;
  rebuildMs: number;
  timestampMs: number;
}

export type ServerStreamMessage =
  | SceneDiffPacket
  | RoleAssignedMessage
  | ControllerUpdateMessage
  | HmrUpdateMessage
  | HmrErrorMessage
  | { type: 'input_rejected'; reason: string; controllerId: string | null }
  | { type: 'error'; message: string };

export type ClientStreamMessage =
  | { type: 'input'; event: InputEvent }
  | { type: 'claim_control'; force?: boolean }
  | { type: 'release_control' }
  | { type: 'request_keyframe' }
  | { type: 'qa_run' }
  | { type: 'reset' }
  | { type: 'go_live'; timestampMs?: number; frameNumber?: number };

const DEFAULT_SPRING_VALUES = {
  stiffness: 260,
  damping: 26,
  mass: 1,
  precision: 0.01,
};

const ANIM_PROPS: Array<keyof PresentationTransform> = [
  'translateX',
  'translateY',
  'scale',
  'opacity',
];

/**
 * Strips non-serializable callbacks (onPress, onChangeText, onScroll)
 * from a scene node tree so it can be diffed, streamed, or recorded.
 */
export function stripSceneCallbacks(node: any): SerializableSceneNode | null {
  if (!node || typeof node !== 'object') return null;
  const out: SerializableSceneNode = {
    type: String(node.type ?? 'View'),
    children: Array.isArray(node.children)
      ? node.children
          .map((child: any) => stripSceneCallbacks(child))
          .filter((c: SerializableSceneNode | null): c is SerializableSceneNode => c !== null)
      : [],
  };

  if (node.testID !== undefined) out.testID = node.testID;
  if (node.text !== undefined) out.text = node.text;
  if (node.placeholder !== undefined) out.placeholder = node.placeholder;
  if (node.accessibilityLabel !== undefined) out.accessibilityLabel = node.accessibilityLabel;
  if (node.accessibilityRole !== undefined) out.accessibilityRole = node.accessibilityRole;
  if (node.scrollOffset !== undefined) out.scrollOffset = node.scrollOffset;
  if (node.style !== undefined) out.style = { ...node.style };
  if (node.spring !== undefined) {
    out.spring = typeof node.spring === 'object' ? { ...node.spring } : Boolean(node.spring);
  }
  if (node.glass !== undefined) {
    out.glass = typeof node.glass === 'object' ? { ...node.glass } : Boolean(node.glass);
  }
  if (node.modelRect) out.modelRect = { ...node.modelRect };
  if (node.presentationRect) out.presentationRect = { ...node.presentationRect };
  if (node.presentationTransform) {
    out.presentationTransform = { ...node.presentationTransform };
  }

  return out;
}

type FlatNode = Omit<SerializableSceneNode, 'children'> & { childCount: number };

function flattenScene(
  node: SerializableSceneNode | null,
  path = '0',
  out = new Map<string, FlatNode>()
): Map<string, FlatNode> {
  if (!node) return out;
  const { children, ...rest } = node;
  out.set(path, { ...rest, childCount: children.length });
  for (let i = 0; i < children.length; i++) {
    flattenScene(children[i], `${path}.${i}`, out);
  }
  return out;
}

function getVisualRect(node: FlatNode): Rect | null {
  const base = node.presentationRect ?? node.modelRect;
  if (!base) return null;
  const tx = node.presentationTransform?.translateX ?? 0;
  const ty = node.presentationTransform?.translateY ?? 0;
  return {
    x: Math.round((base.x + tx) * 100) / 100,
    y: Math.round((base.y + ty) * 100) / 100,
    width: Math.round(base.width * 100) / 100,
    height: Math.round(base.height * 100) / 100,
  };
}

function mergeDamageRects(rects: Rect[]): Rect[] {
  if (rects.length <= 1) return rects;
  // Deduplicate identical rects
  const seen = new Set<string>();
  const unique: Rect[] = [];
  for (const r of rects) {
    if (r.width <= 0 || r.height <= 0) continue;
    const key = `${r.x},${r.y},${r.width},${r.height}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(r);
    }
  }
  return unique;
}

export interface EncodeDiffOptions {
  seq: number;
  frameNumber: number;
  displayTimestampMs: number;
  sceneHash: string;
  sentAtMs?: number;
  forceKeyframe?: boolean;
  accessibilityTree?: unknown;
  springStates?: Map<string, { value: number; velocity: number; settled?: boolean }>;
}

/**
 * Encodes a CPU-only SceneDiffPacket between prevScene and nextScene.
 * Emits changed node patches, native spring descriptors, and damage rects.
 */
export function encodeSceneDiff(
  prevRaw: any,
  nextRaw: any,
  options: EncodeDiffOptions
): SceneDiffPacket {
  const prevScene = stripSceneCallbacks(prevRaw);
  const nextScene = stripSceneCallbacks(nextRaw);
  const isKeyframe = Boolean(options.forceKeyframe || !prevScene);

  const prevFlat = flattenScene(prevScene);
  const nextFlat = flattenScene(nextScene);

  const patches: SceneNodePatch[] = [];
  const springs: SpringDescriptor[] = [];
  const rawDamage: Rect[] = [];
  let inMotion = false;

  for (const [path, nextNode] of nextFlat.entries()) {
    const prevNode = prevFlat.get(path);
    const changed = !prevNode || JSON.stringify(prevNode) !== JSON.stringify(nextNode);

    if (changed) {
      if (!isKeyframe) {
        patches.push({ op: 'upsert', path, node: nextNode });
      }
      const nextRect = getVisualRect(nextNode);
      if (nextRect) rawDamage.push(nextRect);
      if (prevNode) {
        const prevRect = getVisualRect(prevNode);
        if (prevRect) rawDamage.push(prevRect);
        if (prevNode.scrollOffset !== nextNode.scrollOffset) {
          inMotion = true;
        }
      }
    }

    // Extract native spring animation descriptors for spring-driven nodes
    if (nextNode.spring) {
      const cfg =
        typeof nextNode.spring === 'object'
          ? { ...DEFAULT_SPRING_VALUES, ...nextNode.spring }
          : DEFAULT_SPRING_VALUES;
      const keyBase = nextNode.testID ?? path;

      for (const prop of ANIM_PROPS) {
        const prevVal = prevNode?.presentationTransform?.[prop];
        const nextVal = nextNode.presentationTransform?.[prop];
        const targetStyleVal =
          (nextNode.style?.[prop] as number | undefined) ??
          (prop === 'scale' || prop === 'opacity' ? 1 : 0);

        const springState = options.springStates?.get(`${keyBase}:${prop}`);
        const velocity = springState?.velocity ?? 0;
        const moving =
          (prevVal !== undefined && nextVal !== undefined && Math.abs(nextVal - prevVal) > 0.0005) ||
          (nextVal !== undefined && Math.abs(nextVal - targetStyleVal) > cfg.precision) ||
          Math.abs(velocity) > cfg.precision;

        if (moving) {
          inMotion = true;
          springs.push({
            nodeKey: keyBase,
            property: prop,
            from: prevVal ?? nextVal ?? targetStyleVal,
            to: targetStyleVal,
            velocity: Math.round(velocity * 1000) / 1000,
            stiffness: cfg.stiffness,
            damping: cfg.damping,
            mass: cfg.mass,
            precision: cfg.precision,
          });
        }
      }
    }
  }

  for (const [path, prevNode] of prevFlat.entries()) {
    if (!nextFlat.has(path)) {
      if (!isKeyframe) {
        patches.push({ op: 'remove', path });
      }
      const prevRect = getVisualRect(prevNode);
      if (prevRect) rawDamage.push(prevRect);
    }
  }

  return {
    type: 'scene_diff',
    seq: options.seq,
    frameNumber: options.frameNumber,
    displayTimestampMs: options.displayTimestampMs,
    sentAtMs: options.sentAtMs ?? Date.now(),
    sceneHash: options.sceneHash,
    isKeyframe,
    inMotion,
    patches,
    springs,
    damageRects: mergeDamageRects(rawDamage),
    ...(isKeyframe ? { fullScene: nextScene } : {}),
    ...(options.accessibilityTree !== undefined
      ? { accessibilityTree: options.accessibilityTree }
      : {}),
  };
}

/**
 * Reconstructs a full SerializableSceneNode tree by applying a SceneDiffPacket
 * onto the previous scene snapshot.
 */
export function applySceneDiff(
  prevScene: SerializableSceneNode | null,
  packet: SceneDiffPacket
): SerializableSceneNode | null {
  if (packet.isKeyframe) {
    return packet.fullScene ? structuredClone(packet.fullScene) : null;
  }

  const flat = flattenScene(prevScene);

  for (const patch of packet.patches) {
    if (patch.op === 'remove') {
      flat.delete(patch.path);
    } else if (patch.op === 'upsert' && patch.node) {
      flat.set(patch.path, structuredClone(patch.node));
    }
  }

  function rebuild(path: string): SerializableSceneNode | null {
    const entry = flat.get(path);
    if (!entry) return null;
    const { childCount, ...rest } = entry;
    const children: SerializableSceneNode[] = [];
    for (let i = 0; i < childCount; i++) {
      const child = rebuild(`${path}.${i}`);
      if (child) children.push(child);
    }
    return {
      ...rest,
      children,
    };
  }

  return rebuild('0');
}

/**
 * Manages controller lock vs. spectator viewers for a streaming session.
 * Exactly one client holds the active controller lock at a time; all others
 * receive live scene diffs as spectators until control is released or transferred.
 */
export class SessionRoleManager {
  private controllerId: string | null = null;
  private clients = new Set<string>();

  connect(clientId: string): RoleAssignedMessage {
    this.clients.add(clientId);
    if (this.controllerId === null) {
      this.controllerId = clientId;
    }
    return {
      type: 'role_assigned',
      clientId,
      role: this.controllerId === clientId ? 'controller' : 'spectator',
      controllerId: this.controllerId,
      spectatorCount: this.getSpectatorCount(),
    };
  }

  disconnect(clientId: string): {
    controllerId: string | null;
    promotedClientId: string | null;
    spectatorCount: number;
  } {
    this.clients.delete(clientId);
    let promotedClientId: string | null = null;

    if (this.controllerId === clientId) {
      const next = this.clients.values().next().value ?? null;
      this.controllerId = next;
      promotedClientId = next;
    }

    return {
      controllerId: this.controllerId,
      promotedClientId,
      spectatorCount: this.getSpectatorCount(),
    };
  }

  claimControl(
    clientId: string,
    force = false
  ): { granted: boolean; controllerId: string | null; previousControllerId: string | null } {
    if (!this.clients.has(clientId)) {
      return { granted: false, controllerId: this.controllerId, previousControllerId: this.controllerId };
    }
    const previousControllerId = this.controllerId;
    if (this.controllerId === null || this.controllerId === clientId || force) {
      this.controllerId = clientId;
      return { granted: true, controllerId: this.controllerId, previousControllerId };
    }
    return { granted: false, controllerId: this.controllerId, previousControllerId };
  }

  releaseControl(clientId: string): boolean {
    if (this.controllerId !== clientId) return false;
    this.controllerId = null;
    return true;
  }

  canSendInput(clientId: string): boolean {
    return this.controllerId === clientId;
  }

  getRole(clientId: string): ClientRole | null {
    if (!this.clients.has(clientId)) return null;
    return this.controllerId === clientId ? 'controller' : 'spectator';
  }

  getSpectatorCount(): number {
    if (this.clients.size === 0) return 0;
    return this.controllerId ? Math.max(0, this.clients.size - 1) : this.clients.size;
  }

  getSnapshot(): {
    controllerId: string | null;
    spectators: string[];
    totalClients: number;
  } {
    const spectators: string[] = [];
    for (const id of this.clients) {
      if (id !== this.controllerId) spectators.push(id);
    }
    return {
      controllerId: this.controllerId,
      spectators,
      totalClients: this.clients.size,
    };
  }
}
