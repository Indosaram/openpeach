/**
 * OpenPeach Core — Overlay Stack, Multi-Level NavigationStack & TabView State Engine
 *
 * Pure TypeScript (zero Node/Bun-specific imports) so it runs identically in
 * Bun host rendering and browser CanvasKit/Skia rendering.
 */

import type { SceneNodeInput } from './scene.ts';
import { buildIOSBackdrop } from './ios-chrome.ts';
import { resolveDevicePreset } from './device-presets.ts';

// ============================================================================
// 1. Overlay Z-Order Stack & Hit-Test Trapping Composition
// ============================================================================

export type OverlayKind = 'modal' | 'sheet' | 'alert';

export interface OverlayEntry {
  id: string;
  kind: OverlayKind;
  node: SceneNodeInput;
  zIndex?: number;
  dismissible?: boolean;
  trapsHitTest?: boolean;
  onDismiss?: () => void;
}

const DEFAULT_BASE_Z_INDEX: Record<OverlayKind, number> = {
  modal: 1000,
  sheet: 1050,
  alert: 1100,
};

export class OverlayStack {
  private readonly stack: OverlayEntry[] = [];

  get size(): number {
    return this.stack.length;
  }

  get hasActiveOverlay(): boolean {
    return this.stack.length > 0;
  }

  get top(): OverlayEntry | null {
    return this.stack.length > 0 ? this.stack[this.stack.length - 1]! : null;
  }

  /**
   * Returns entries sorted in ascending paint order (lowest zIndex first).
   */
  getEntries(): readonly OverlayEntry[] {
    return this.stack
      .map((entry, idx) => ({
        entry,
        idx,
        z: entry.zIndex ?? DEFAULT_BASE_Z_INDEX[entry.kind] + idx * 10,
      }))
      .sort((a, b) => (a.z !== b.z ? a.z - b.z : a.idx - b.idx))
      .map((item) => item.entry);
  }

  push(entry: OverlayEntry): void {
    const existingIdx = this.stack.findIndex((e) => e.id === entry.id);
    if (existingIdx >= 0) {
      this.stack.splice(existingIdx, 1);
    }
    this.stack.push({
      ...entry,
      trapsHitTest: entry.trapsHitTest ?? true,
      dismissible: entry.dismissible ?? entry.kind !== 'alert',
    });
  }

  dismiss(id: string): OverlayEntry | null {
    const idx = this.stack.findIndex((e) => e.id === id);
    if (idx < 0) return null;
    const [removed] = this.stack.splice(idx, 1);
    removed?.onDismiss?.();
    return removed ?? null;
  }

  dismissTop(): OverlayEntry | null {
    if (this.stack.length === 0) return null;
    const removed = this.stack.pop()!;
    removed.onDismiss?.();
    return removed;
  }

  clear(): void {
    while (this.stack.length > 0) {
      this.stack.pop();
    }
  }
}

export interface ComposeOverlaysOptions {
  width?: number;
  height?: number;
}

/**
 * Composes a base SceneNodeInput with an OverlayStack (or array of OverlayEntry)
 * in strict ascending z-order, ensuring active overlays trap hit-tests cleanly.
 */
export function composeSceneWithOverlays(
  baseScene: SceneNodeInput,
  overlays: OverlayStack | readonly OverlayEntry[],
  options: ComposeOverlaysOptions = {}
): SceneNodeInput {
  const entries = overlays instanceof OverlayStack ? overlays.getEntries() : overlays;
  if (entries.length === 0) {
    return baseScene;
  }

  const width =
    options.width ??
    (typeof baseScene.style?.width === 'number' ? baseScene.style.width : resolveDevicePreset().width);
  const height =
    options.height ??
    (typeof baseScene.style?.height === 'number' ? baseScene.style.height : resolveDevicePreset().height);

  const overlayNodes: SceneNodeInput[] = entries.map((entry, idx) => {
    const zIndex = entry.zIndex ?? DEFAULT_BASE_Z_INDEX[entry.kind] + idx * 10;
    const traps = entry.trapsHitTest !== false;

    // If the overlay node is already a full-viewport positioned overlay, preserve it
    // while enforcing zIndex and hit-test trap flags.
    if (
      entry.node.style?.position === 'absolute' &&
      entry.node.trapsHitTest !== undefined
    ) {
      return {
        ...entry.node,
        trapsHitTest: traps,
        overlayRole: entry.node.overlayRole ?? entry.kind,
        style: {
          ...entry.node.style,
          zIndex,
        },
      };
    }

    // Wrap non-positioned overlay content with a full-viewport hit-trapping container + backdrop
    return {
      type: 'View',
      testID: `overlay-layer-${entry.id}`,
      trapsHitTest: traps,
      overlayRole: entry.kind,
      style: {
        position: 'absolute',
        left: 0,
        top: 0,
        width,
        height,
        zIndex,
      },
      children: [
        buildIOSBackdrop({
          width,
          height,
          zIndex,
          testID: `overlay-backdrop-${entry.id}`,
          onPress: entry.dismissible ? entry.onDismiss : undefined,
        }),
        {
          ...entry.node,
          style: {
            ...entry.node.style,
            zIndex: zIndex + 1,
          },
        },
      ],
    };
  });

  return {
    ...baseScene,
    children: [...(baseScene.children ?? []), ...overlayNodes],
  };
}

// ============================================================================
// 2. Multi-Level NavigationStack Controller
// ============================================================================

export interface NavigationRoute {
  id: string;
  title: string;
  params?: Record<string, unknown>;
}

export class NavigationStackController {
  private readonly routes: NavigationRoute[];

  constructor(rootRoute: NavigationRoute) {
    this.routes = [{ ...rootRoute }];
  }

  /** Number of pushed routes above root (0 when at root). */
  get depth(): number {
    return this.routes.length - 1;
  }

  get canGoBack(): boolean {
    return this.routes.length > 1;
  }

  get current(): NavigationRoute {
    return this.routes[this.routes.length - 1]!;
  }

  get previous(): NavigationRoute | null {
    return this.routes.length > 1 ? this.routes[this.routes.length - 2]! : null;
  }

  get path(): string[] {
    return this.routes.map((r) => r.id);
  }

  get stack(): readonly NavigationRoute[] {
    return this.routes;
  }

  push(route: NavigationRoute): void {
    this.routes.push({ ...route });
  }

  /**
   * Pops the top route. Safe no-op returning `null` when already at root.
   */
  pop(): NavigationRoute | null {
    if (this.routes.length <= 1) {
      return null;
    }
    return this.routes.pop() ?? null;
  }

  popToRoot(): NavigationRoute[] {
    if (this.routes.length <= 1) {
      return [];
    }
    return this.routes.splice(1);
  }
}

// ============================================================================
// 3. TabView Controller
// ============================================================================

export interface TabDefinition {
  id: string;
  title: string;
  systemImage?: string;
}

export class TabViewController {
  private readonly tabList: TabDefinition[];
  private activeIdx: number;

  constructor(tabs: TabDefinition[], initialTabIdOrIndex?: string | number) {
    if (tabs.length === 0) {
      throw new Error('TabViewController requires at least one tab');
    }
    this.tabList = tabs.map((t) => ({ ...t }));
    this.activeIdx = 0;
    if (initialTabIdOrIndex !== undefined) {
      this.selectTab(initialTabIdOrIndex);
    }
  }

  get tabs(): readonly TabDefinition[] {
    return this.tabList;
  }

  get selectedIndex(): number {
    return this.activeIdx;
  }

  get activeTab(): TabDefinition {
    return this.tabList[this.activeIdx]!;
  }

  selectTab(idOrIndex: string | number): boolean {
    if (typeof idOrIndex === 'number') {
      if (!Number.isInteger(idOrIndex) || idOrIndex < 0 || idOrIndex >= this.tabList.length) {
        return false;
      }
      this.activeIdx = idOrIndex;
      return true;
    }
    const idx = this.tabList.findIndex((t) => t.id === idOrIndex);
    if (idx < 0) return false;
    this.activeIdx = idx;
    return true;
  }
}
