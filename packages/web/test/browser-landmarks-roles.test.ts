import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildSwiftWasmProjectAsync,
  resolveDevicePreset,
} from '../../core/src/index.ts';
import { createBrowserLandmarksRuntime } from '../src/browser-runtime.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const LANDMARKS_DIR = path.join(REPO_ROOT, 'external-apps/SwiftUI-Landmarks');

interface RoleSceneNode {
  type?: string;
  text?: string;
  style?: { hidden?: boolean };
  modelRect?: { x: number; y: number; width: number; height: number };
  presentationRect?: { x: number; y: number; width: number; height: number };
  semantics?: {
    role: number;
    roleName: string;
    boolValue?: boolean;
    title?: string;
    imageName?: string;
    systemImage?: string;
    actionTarget?: string;
    disabled?: boolean;
  };
  children?: RoleSceneNode[];
}

function collectByRoleName(root: RoleSceneNode, roleName: string, out: RoleSceneNode[] = []): RoleSceneNode[] {
  if (!root || typeof root !== 'object') return out;
  if (root.style?.hidden === true) return out;
  if (root.semantics?.roleName === roleName) {
    out.push(root);
  }
  if (Array.isArray(root.children)) {
    for (const child of root.children) collectByRoleName(child, roleName, out);
  }
  return out;
}

describe('browser Landmarks runtime role-based interaction', () => {
  test('toggles the switch, opens a row, and goes back strictly through scene semantics roles', async () => {
    const compiled = await buildSwiftWasmProjectAsync(LANDMARKS_DIR);
    const wasmBytes = new Uint8Array(fs.readFileSync(compiled.wasmPath));
    const landmarkJsonPath = compiled.resourceFiles['landmarkData.json']!;
    const landmarkJson = fs.readFileSync(landmarkJsonPath, 'utf8');
    const assetsDir = compiled.scan.assetCatalogs[0] ?? path.join(LANDMARKS_DIR, 'Resources/Assets.xcassets');
    const originalFetch = globalThis.fetch;

    globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/openpeach_landmarks.wasm')) {
        return new Response(wasmBytes, {
          status: 200,
          headers: { 'content-type': 'application/wasm' },
        });
      }
      if (url.endsWith('/assets/landmarks/landmarkData.json')) {
        return new Response(landmarkJson, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/assets/landmarks/images/')) {
        const fileName = path.basename(url);
        const stem = fileName.replace(/\.jpg$/i, '');
        const imgPath = path.join(assetsDir, `${stem}.imageset`, `${stem}@2x.jpg`);
        if (fs.existsSync(imgPath)) {
          return new Response(fs.readFileSync(imgPath), {
            status: 200,
            headers: { 'content-type': 'image/jpeg' },
          });
        }
        return new Response(null, { status: 404 });
      }
      return originalFetch(input);
    }) as typeof fetch;

    try {
      const preset = resolveDevicePreset('iphone-17-pro');
      const rt = await createBrowserLandmarksRuntime({
        device: preset.id,
        cache: null,
        revalidateEtag: false,
      });

      const initial = rt.render();
      const initialScene = initial.scene as unknown as RoleSceneNode;

      // Must carry real semantic roles on the scene tree (fails before v1.3 semantics).
      const switches = collectByRoleName(initialScene, 'Switch');
      const toggles = collectByRoleName(initialScene, 'Toggle');
      const navLinks = collectByRoleName(initialScene, 'NavigationLink');
      expect(switches.length).toBeGreaterThanOrEqual(1);
      expect(toggles.length).toBeGreaterThanOrEqual(1);
      expect(navLinks.length).toBe(12);
      expect(switches[0]!.semantics?.boolValue).toBe(false);
      expect(toggles[0]!.semantics?.boolValue).toBe(false);

      // 1. Toggle favorites switch ON via its semantic role rect
      const rectsBefore = rt.getInteractiveRects();
      expect(rectsBefore['favorites-only-switch']).toBeDefined();
      const afterToggleOn = rt.toggleFavorites();
      expect(afterToggleOn.state.isFavoritesOnly).toBe(true);
      const visibleRowCountOn = afterToggleOn.state.visibleRowCount;
      if (typeof visibleRowCountOn !== 'number') {
        throw new Error(`Expected numeric visibleRowCount, got ${typeof visibleRowCountOn}`);
      }
      expect(visibleRowCountOn).toBeLessThan(12);
      expect(visibleRowCountOn).toBeGreaterThan(0);
      const switchesOn = collectByRoleName(afterToggleOn.scene as unknown as RoleSceneNode, 'Switch');
      expect(switchesOn[0]!.semantics?.boolValue).toBe(true);
      const navLinksOn = collectByRoleName(afterToggleOn.scene as unknown as RoleSceneNode, 'NavigationLink');
      expect(navLinksOn.length).toBe(visibleRowCountOn);

      // 2. Toggle favorites switch OFF again
      const afterToggleOff = rt.toggleFavorites();
      expect(afterToggleOff.state.isFavoritesOnly).toBe(false);
      expect(afterToggleOff.state.visibleRowCount).toBe(12);

      // 3. Open first row via role-derived NavigationLink rect
      const firstLink = collectByRoleName(afterToggleOff.scene as unknown as RoleSceneNode, 'NavigationLink')[0]!;
      expect(firstLink.semantics?.actionTarget).toBe('navigate');
      const firstRowRect = rt.getInteractiveRects()['landmark-row-0'];
      expect(firstRowRect).toBeDefined();
      const detailFrame = rt.handleTap(firstRowRect!.cx, firstRowRect!.cy);
      expect(detailFrame).not.toBeNull();
      if (!detailFrame) throw new Error('Expected detailFrame from handleTap on row');
      expect(detailFrame.screen.startsWith('detail')).toBe(true);

      // 4. Back button must be identified via BackButton semantic role
      const backButtons = collectByRoleName(detailFrame.scene as unknown as RoleSceneNode, 'BackButton');
      expect(backButtons.length).toBe(1);
      expect(backButtons[0]!.semantics?.actionTarget).toBe('back');
      const detailRects = rt.getInteractiveRects();
      expect(detailRects['detail-back-button']).toBeDefined();

      // 5. Go back via role-derived BackButton rect
      const backFrame = rt.handleTap(detailRects['detail-back-button']!.cx, detailRects['detail-back-button']!.cy);
      expect(backFrame).not.toBeNull();
      if (!backFrame) throw new Error('Expected backFrame from handleTap on back button');
      expect(backFrame.screen).toBe('list');
      expect(backFrame.state.visibleRowCount).toBe(12);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }, 120_000);
});
