import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildSwiftWasmProject,
  instantiateSwiftWasmLandmarks,
  createMockBusMediaBridge,
  lowerSwiftUIScene,
  computeLayout,
  renderSceneWithSkia,
  encodeRgbaToPng,
  type SwiftUISceneNode,
} from '../src/index.ts';
import { MockBridgeBus } from '../../react-native/src/bridges/mock-bus.ts';
import { syncVideoSurfaceOverlays } from '../../web/src/browser-runtime.ts';

const WORKSPACE_ROOT = path.resolve(import.meta.dir, '../../..');

async function makeSolidTestPng(
  width: number,
  height: number,
  rgba: [number, number, number, number]
): Promise<Uint8Array> {
  const buf = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    buf[i * 4 + 0] = rgba[0];
    buf[i * 4 + 1] = rgba[1];
    buf[i * 4 + 2] = rgba[2];
    buf[i * 4 + 3] = rgba[3];
  }
  return await encodeRgbaToPng(buf, width, height);
}

function findNodeByType(node: any, type: string): any {
  if (!node || typeof node !== 'object') return null;
  if (node.type === type) return node;
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const hit = findNodeByType(child, type);
      if (hit) return hit;
    }
  }
  return null;
}

function findNodeByTestID(node: any, testID: string): any {
  if (!node || typeof node !== 'object') return null;
  if (node.testID === testID) return node;
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const hit = findNodeByTestID(child, testID);
      if (hit) return hit;
    }
  }
  return null;
}

function findButtonActionId(node: any, labelMatch: string): string | null {
  if (!node || typeof node !== 'object') return null;
  if (
    (node.type === 'Button' || node.type === 'PhotosPicker') &&
    typeof node.text === 'string' &&
    node.text.includes(labelMatch) &&
    typeof node.meta?.actionId === 'string'
  ) {
    return node.meta.actionId;
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const hit = findButtonActionId(child, labelMatch);
      if (hit) return hit;
    }
  }
  return null;
}

const PHOTOS_AVKIT_FIXTURE_SWIFT = `import Foundation
import SwiftUI
import PhotosUI
import AVKit

@main
struct PhotosAVKitDemoApp: App {
    var body: some Scene {
        WindowGroup {
            PhotosAVKitContentView()
        }
    }
}

struct PhotosAVKitContentView: View {
    @State private var selectedItem: PhotosPickerItem? = nil
    @State private var selectedImage: UIImage? = nil
    @State private var pngByteCount: Int = 0
    @State private var pngMagicValid: Bool = false
    @State private var player: AVPlayer = AVPlayer(url: URL(string: "https://cdn.openpeach.dev/demo/sample.mp4")!)
    @State private var brokenPlayer: AVPlayer = AVPlayer(urlString: "not-a-valid-url")
    @State private var showBrokenPlayer: Bool = false

    var body: some View {
        VStack(spacing: 12) {
            Text("Photos & AVKit Demo")

            PhotosPicker(
                selection: Binding(
                    get: { selectedItem },
                    set: { next in
                        selectedItem = next
                        if let item = next, let data = item.loadTransferableDataSync() {
                            pngByteCount = data.count
                            let b = [UInt8](data.prefix(4))
                            pngMagicValid = b.count == 4 && b[0] == 0x89 && b[1] == 0x50 && b[2] == 0x4E && b[3] == 0x47
                            selectedImage = UIImage(data: data)
                        } else {
                            pngByteCount = 0
                            pngMagicValid = false
                            selectedImage = nil
                        }
                    }
                ),
                matching: .images
            ) {
                Text("Pick Mock Photo")
            }

            if let img = selectedImage {
                Image(uiImage: img)
                    .resizable()
                    .frame(width: 120, height: 80)
                Text("PNG:\\(pngByteCount):\\(pngMagicValid)")
            } else {
                Text("No Photo Selected")
            }

            if showBrokenPlayer {
                VideoPlayer(player: brokenPlayer)
                    .frame(width: 320, height: 180)
            } else {
                VideoPlayer(player: player)
                    .frame(width: 320, height: 180)
            }

            HStack(spacing: 8) {
                Button("Play Video") {
                    player.play()
                }
                Button("Pause Video") {
                    player.pause()
                }
                Button("Seek 30s") {
                    player.seek(to: CMTime(seconds: 30.0, preferredTimescale: 600))
                }
                Button("Test Broken URL") {
                    brokenPlayer.play()
                    showBrokenPlayer = true
                }
            }
        }
        .padding(16)
    }
}
`;

describe('Todo 16 [C3] — PhotosUI (PhotosPicker) & AVKit (VideoPlayer) Bridges', () => {
  test('happy & failure paths: compiles SwiftWasm app with PhotosUI + AVKit, round-trips MockBridgeBus photo PNG & cancel, transitions AVPlayer play/seek/pause & invalid URL error chrome, and renders via Skia', async () => {
    const tmpAppDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-photos-avkit-'));
    try {
      fs.writeFileSync(path.join(tmpAppDir, 'PhotosAVKitDemoApp.swift'), PHOTOS_AVKIT_FIXTURE_SWIFT, 'utf8');

      // 1. Compile SwiftUI app importing PhotosUI + AVKit via Task 5 auto-discovery (zero edits to swiftwasm-builder.ts)
      const built = buildSwiftWasmProject(tmpAppDir, { workspaceRoot: WORKSPACE_ROOT });
      expect(fs.existsSync(built.wasmPath)).toBe(true);
      const wasmBytes = fs.readFileSync(built.wasmPath);

      // 2. Wire MockBridgeBus into SwiftWasm runtime via createMockBusMediaBridge
      const bus = new MockBridgeBus();
      const testPng = await makeSolidTestPng(32, 32, [255, 64, 128, 255]);
      const testPngBase64 = Buffer.from(testPng).toString('base64');

      bus.setImagePickerAssets([
        {
          uri: `data:image/png;base64,${testPngBase64}`,
          width: 32,
          height: 32,
          fileName: 'mock-sunset.png',
          mimeType: 'image/png',
          base64: testPngBase64,
          bytes: testPng,
        },
      ]);

      const handle = await instantiateSwiftWasmLandmarks({
        wasmBytes,
        mediaBridge: createMockBusMediaBridge(bus),
      });

      // Initial render: no photo selected, video paused at 00:00 / 02:00
      const initialPayload = handle.render(390, 844, 1);
      const initialPickerId = findButtonActionId(initialPayload.root, 'Pick Mock Photo');
      expect(initialPickerId).toBeTruthy();

      const initialVideoNode = findNodeByType(initialPayload.root, 'VideoPlayer');
      expect(initialVideoNode).not.toBeNull();
      expect(initialVideoNode.meta.status).toBe('ready');
      expect(initialVideoNode.meta.isPlaying).toBe(false);
      expect(initialVideoNode.meta.currentTime).toBe(0);

      // 3. Happy path (PhotosUI): trigger PhotosPicker -> MockBridgeBus returns PNG bytes -> Image(uiImage:) renders
      const pickRes = handle.dispatchEvent({ type: 'tap', actionId: initialPickerId! });
      expect(pickRes.ok).toBe(true);
      const afterPickPayload = handle.render(390, 844, 1);
      const pickedImageNode = findNodeByType(afterPickPayload.root, 'Image');
      expect(pickedImageNode).not.toBeNull();
      expect(pickedImageNode.meta.imageBase64).toBe(testPngBase64);
      expect(JSON.stringify(afterPickPayload.root)).toContain(`PNG:${testPng.byteLength}:true`);

      // 4. Happy path (AVKit): Play -> Seek 30s -> Pause + verify MockBridgeBus & Skia transport chrome
      const playId = findButtonActionId(afterPickPayload.root, 'Play Video');
      const seekId = findButtonActionId(afterPickPayload.root, 'Seek 30s');
      const pauseId = findButtonActionId(afterPickPayload.root, 'Pause Video');
      expect(playId).toBeTruthy();
      expect(seekId).toBeTruthy();
      expect(pauseId).toBeTruthy();

      expect(handle.dispatchEvent({ type: 'tap', actionId: playId! }).ok).toBe(true);
      expect(bus.getMediaPlaybackState('video').isPlaying).toBe(true);

      expect(handle.dispatchEvent({ type: 'tap', actionId: seekId! }).ok).toBe(true);
      const afterPlaySeekPayload = handle.render(390, 844, 1);
      const playingVideo = findNodeByType(afterPlaySeekPayload.root, 'VideoPlayer');
      expect(playingVideo.meta.isPlaying).toBe(true);
      expect(playingVideo.meta.currentTime).toBe(30);
      expect(bus.getMediaPlaybackState('video').positionMs).toBe(30_000);

      // Lower to SceneTree & render via CanvasKit/Skia
      const renderViewport = { x: 0, y: 0, width: 390, height: 480 };
      const loweredPlaying = lowerSwiftUIScene(afterPlaySeekPayload, {
        width: 390,
      });
      const timestampNode = findNodeByTestID(loweredPlaying, 'swiftui-video-timestamp');
      const playPauseIcon = findNodeByTestID(loweredPlaying, 'swiftui-video-play-pause-icon');
      const uiImageLowered = findNodeByTestID(loweredPlaying, 'swiftui-uiimage');
      expect(timestampNode?.text).toBe('00:30 / 02:00');
      expect(playPauseIcon?.text).toBe('||');
      expect(uiImageLowered?.imageBytes?.byteLength).toBe(testPng.byteLength);

      const renderedPlaying = await renderSceneWithSkia(computeLayout(loweredPlaying, renderViewport), {
        width: 390,
        height: 480,
        scale: 1,
      });
      expect(renderedPlaying.png.byteLength).toBeGreaterThan(500);

      // Headless browser `<video>` hookup must be a clean no-op when `document` is absent
      const headlessSync = syncVideoSurfaceOverlays(loweredPlaying as any, null);
      expect(headlessSync.headless).toBe(true);
      expect(headlessSync.mountedCount).toBe(0);

      // Pause video and verify transport button switches back to '>'
      expect(handle.dispatchEvent({ type: 'tap', actionId: pauseId! }).ok).toBe(true);
      const afterPausePayload = handle.render(390, 844, 1);
      const pausedVideo = findNodeByType(afterPausePayload.root, 'VideoPlayer');
      expect(pausedVideo.meta.isPlaying).toBe(false);
      expect(bus.getMediaPlaybackState('video').isPlaying).toBe(false);

      const loweredPaused = lowerSwiftUIScene(afterPausePayload, {
        width: 390,
      });
      expect(findNodeByTestID(loweredPaused, 'swiftui-video-play-pause-icon')?.text).toBe('>');

      // 5. Failure path: cancel mock photo picker (nil) & invalid AVPlayer URL -> error-state chrome without crash
      bus.setImagePickerAssets(null);
      const cancelPickerId = findButtonActionId(afterPausePayload.root, 'Pick Mock Photo');
      expect(handle.dispatchEvent({ type: 'tap', actionId: cancelPickerId! }).ok).toBe(true);
      const afterCancelPayload = handle.render(390, 844, 1);
      expect(JSON.stringify(afterCancelPayload.root)).toContain('No Photo Selected');
      expect(findNodeByType(afterCancelPayload.root, 'Image')).toBeNull();

      const brokenUrlId = findButtonActionId(afterCancelPayload.root, 'Test Broken URL');
      expect(brokenUrlId).toBeTruthy();
      expect(handle.dispatchEvent({ type: 'tap', actionId: brokenUrlId! }).ok).toBe(true);
      const afterBrokenPayload = handle.render(390, 844, 1);
      const brokenVideo = findNodeByType(afterBrokenPayload.root, 'VideoPlayer');
      expect(brokenVideo).not.toBeNull();
      expect(brokenVideo.meta.status).toBe('failed');
      expect(brokenVideo.meta.isPlaying).toBe(false);
      expect(String(brokenVideo.meta.errorMessage)).toContain('Invalid media URL');

      const loweredError = lowerSwiftUIScene(afterBrokenPayload, {
        width: 390,
      });
      expect(findNodeByTestID(loweredError, 'swiftui-video-error-title')?.text).toBe('Unable to Load Video');
      const renderedError = await renderSceneWithSkia(computeLayout(loweredError, renderViewport), {
        width: 390,
        height: 480,
        scale: 1,
      });
      expect(renderedError.png.byteLength).toBeGreaterThan(500);
    } finally {
      fs.rmSync(tmpAppDir, { recursive: true, force: true });
    }
  }, 60_000);
});
