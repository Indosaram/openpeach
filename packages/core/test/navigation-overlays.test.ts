import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeLayout,
  findByTestId,
  hitTest,
  installSkiaTextMeasurer,
  lowerSwiftUIScene,
  renderSceneWithSkia,
  type SceneNodeInput,
  type SwiftUIScenePayload,
} from '../src/index.ts';
import {
  NavigationStackController,
  OverlayStack,
  TabViewController,
  composeSceneWithOverlays,
  type NavigationRoute,
  type TabDefinition,
} from '../src/overlay-stack.ts';
import {
  buildIOSAlertDialog,
  buildIOSBackdrop,
  buildIOSSheetCard,
  buildIOSStatusBar,
  buildIOSTabBar,
} from '../src/ios-chrome.ts';
import {
  Alert,
  Modal,
  Pressable,
  Text,
  View,
} from '../../react-native/src/index.ts';

const PROJECT_ROOT = path.resolve(import.meta.dir, '../../..');
const EVIDENCE_DIR = path.join(PROJECT_ROOT, '.omo/evidence/openpeach-1-0-complete');

function ensureEvidenceDir(): void {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
}

describe('Todo 5 — Overlay Stack (Modal, Sheet, Alert) & Multi-Level NavigationStack / TabView', () => {
  test('NavigationStackController pushes 3 routes, back-pops step-by-step, and handles empty pop safely', () => {
    const rootRoute: NavigationRoute = { id: 'home', title: 'Discover' };
    const nav = new NavigationStackController(rootRoute);

    expect(nav.depth).toBe(0);
    expect(nav.canGoBack).toBe(false);
    expect(nav.current.id).toBe('home');
    expect(nav.path).toEqual(['home']);

    // Adversarial: pop on empty stack (at root) must be a safe no-op returning null
    expect(nav.pop()).toBeNull();
    expect(nav.depth).toBe(0);
    expect(nav.current.id).toBe('home');

    // Push 3 routes sequentially
    nav.push({ id: 'category', title: 'National Parks' });
    nav.push({ id: 'park', title: 'Yosemite Valley' });
    nav.push({ id: 'trail', title: 'Mist Trail' });

    expect(nav.depth).toBe(3);
    expect(nav.canGoBack).toBe(true);
    expect(nav.current.id).toBe('trail');
    expect(nav.current.title).toBe('Mist Trail');
    expect(nav.previous?.title).toBe('Yosemite Valley');
    expect(nav.path).toEqual(['home', 'category', 'park', 'trail']);

    // Pop step-by-step back to root
    const popped1 = nav.pop();
    expect(popped1?.id).toBe('trail');
    expect(nav.depth).toBe(2);
    expect(nav.current.id).toBe('park');

    const popped2 = nav.pop();
    expect(popped2?.id).toBe('park');
    expect(nav.depth).toBe(1);
    expect(nav.current.id).toBe('category');

    const popped3 = nav.pop();
    expect(popped3?.id).toBe('category');
    expect(nav.depth).toBe(0);
    expect(nav.canGoBack).toBe(false);
    expect(nav.current.id).toBe('home');

    // Another empty pop stays safe
    expect(nav.pop()).toBeNull();
    expect(nav.depth).toBe(0);
  });

  test('TabViewController switches tabs deterministically and lowers SwiftUI TabView + NavigationStack with iOS bottom tab bar', async () => {
    await installSkiaTextMeasurer();
    ensureEvidenceDir();

    const tabs: TabDefinition[] = [
      { id: 'explore', title: 'Explore', systemImage: 'house.fill' },
      { id: 'favorites', title: 'Favorites', systemImage: 'star.fill' },
      { id: 'profile', title: 'Profile', systemImage: 'person.fill' },
    ];
    const tabCtrl = new TabViewController(tabs, 'explore');
    expect(tabCtrl.activeTab.id).toBe('explore');
    expect(tabCtrl.selectedIndex).toBe(0);

    tabCtrl.selectTab('favorites');
    expect(tabCtrl.activeTab.id).toBe('favorites');
    expect(tabCtrl.selectedIndex).toBe(1);

    // Out-of-bounds / unknown tab selection is safely ignored
    tabCtrl.selectTab('nonexistent');
    expect(tabCtrl.activeTab.id).toBe('favorites');
    tabCtrl.selectTab(99);
    expect(tabCtrl.activeTab.id).toBe('favorites');

    // Build SwiftUI payload containing TabView + multi-level NavigationStack
    const swiftPayload: SwiftUIScenePayload = {
      sdk: 'OpenPeachSwiftUI',
      app: 'TravelGuideApp',
      screen: 'tab-nav',
      root: {
        type: 'WindowGroup',
        children: [
          {
            type: 'TabView',
            meta: { selectedIndex: 1 },
            children: [
              {
                type: 'VStack',
                meta: { tabId: 'explore', tabTitle: 'Explore', tabSystemImage: 'house.fill' },
                children: [{ type: 'Text', text: 'Explore Feed' }],
              },
              {
                type: 'NavigationStack',
                navigationTitle: 'Mist Trail',
                meta: {
                  tabId: 'favorites',
                  tabTitle: 'Favorites',
                  tabSystemImage: 'star.fill',
                  selected: true,
                  depth: 2,
                  path: ['Favorites', 'Yosemite Valley', 'Mist Trail'],
                  backTitle: 'Yosemite Valley',
                },
                children: [
                  {
                    type: 'VStack',
                    style: { paddingTop: 20, paddingLeft: 20, paddingRight: 20 },
                    children: [
                      {
                        type: 'Text',
                        text: 'Mist Trail Overview',
                        style: { fontSize: 24, fontWeight: '700', color: '#1C1C1E' },
                      },
                      {
                        type: 'Text',
                        text: '3.0 miles round trip to Vernal Fall footbridge and top of the waterfall with mist spray year-round.',
                        style: { fontSize: 16, fontWeight: '400', color: '#3C3C43' },
                      },
                    ],
                  },
                ],
              },
              {
                type: 'VStack',
                meta: { tabId: 'profile', tabTitle: 'Profile', tabSystemImage: 'person.fill' },
                children: [{ type: 'Text', text: 'Profile Settings' }],
              },
            ],
          },
        ],
      },
    };

    const lowered = lowerSwiftUIScene(swiftPayload, { width: 402, height: 874 });
    const laidOut = computeLayout(lowered, { x: 0, y: 0, width: 402, height: 874 });

    // Verify inline nav bar (from NavigationStack depth 2) and bottom tab bar both exist
    expect(findByTestId(laidOut, 'detail-nav-bar')).not.toBeNull();
    expect(findByTestId(laidOut, 'detail-back-button')).not.toBeNull();
    expect(findByTestId(laidOut, 'ios-tab-bar')).not.toBeNull();
    expect(findByTestId(laidOut, 'tab-item-explore')).not.toBeNull();
    expect(findByTestId(laidOut, 'tab-item-favorites')).not.toBeNull();
    expect(findByTestId(laidOut, 'tab-item-profile')).not.toBeNull();

    // Render PNG for agy visual QA
    const rendered = await renderSceneWithSkia(laidOut, {
      width: 402,
      height: 874,
      scale: 3,
      backgroundColor: '#FFFFFF',
    });
    expect(rendered.width).toBe(1206);
    expect(rendered.height).toBe(2622);
    fs.writeFileSync(path.join(EVIDENCE_DIR, 't5-tabview-navstack.png'), rendered.png);
  });

  test('RN Modal and SwiftUI .sheet trap hit-tests strictly (underlying pressCount === 0) and restore hit-testing on dismiss', async () => {
    await installSkiaTextMeasurer();
    ensureEvidenceDir();

    let underlyingPressCount = 0;
    let sheetActionCount = 0;

    // Base screen with a prominent interactive button at center
    const buildBaseScreen = (modalVisible: boolean) =>
      View(
        {
          testID: 'rn-root',
          style: {
            width: 402,
            height: 874,
            backgroundColor: '#F2F2F7',
            flexDirection: 'column',
          },
        },
        buildIOSStatusBar({ width: 402, style: 'dark' }) as any,
        View(
          {
            testID: 'rn-content',
            style: {
              paddingHorizontal: 20,
              paddingTop: 24,
              gap: 16,
            },
          },
          Text('Account Settings', {
            testID: 'screen-title',
            style: { fontSize: 32, fontWeight: '700', color: '#000000' },
          }),
          Pressable(
            {
              testID: 'underlying-danger-btn',
              onPress: () => {
                underlyingPressCount += 1;
              },
              style: {
                width: 362,
                height: 52,
                borderRadius: 14,
                backgroundColor: '#007AFF',
                alignItems: 'center',
                justifyContent: 'center',
              },
            },
            Text('Export Workspace Data', {
              style: { fontSize: 17, fontWeight: '600', color: '#FFFFFF' },
            })
          )
        ),
        Modal(
          {
            testID: 'export-sheet-modal',
            visible: modalVisible,
            transparent: true,
            presentationStyle: 'pageSheet',
            onRequestClose: () => {},
          },
          View(
            {
              style: {
                paddingHorizontal: 24,
                paddingTop: 12,
                paddingBottom: 28,
                gap: 14,
              },
            },
            Text('Share Export', {
              testID: 'sheet-title',
              style: { fontSize: 22, fontWeight: '700', color: '#1C1C1E' },
            }),
            Text(
              'Choose how you want to export your local workspace snapshot. All files remain encrypted on device.',
              {
                style: { fontSize: 15, color: '#636366', lineHeight: 21 },
              }
            ),
            Pressable(
              {
                testID: 'sheet-confirm-btn',
                onPress: () => {
                  sheetActionCount += 1;
                },
                style: {
                  width: 354,
                  height: 50,
                  borderRadius: 14,
                  backgroundColor: '#007AFF',
                  alignItems: 'center',
                  justifyContent: 'center',
                },
              },
              Text('Save to Files', {
                style: { fontSize: 17, fontWeight: '600', color: '#FFFFFF' },
              })
            )
          )
        )
      );

    // 1. With Modal visible, tapping the underlying button coordinates MUST be trapped
    const activeScene = computeLayout(buildBaseScreen(true) as unknown as SceneNodeInput, {
      x: 0,
      y: 0,
      width: 402,
      height: 874,
    });
    const underlyingBtn = findByTestId(activeScene, 'underlying-danger-btn');
    expect(underlyingBtn).not.toBeNull();
    const ux = underlyingBtn!.modelRect.x + underlyingBtn!.modelRect.width / 2;
    const uy = underlyingBtn!.modelRect.y + underlyingBtn!.modelRect.height / 2;

    const hitBehindModal = hitTest(activeScene, ux, uy, true);
    // Must NOT hit underlying-danger-btn!
    expect(hitBehindModal?.testID).not.toBe('underlying-danger-btn');
    if (hitBehindModal?.onPress) {
      hitBehindModal.onPress({ x: ux, y: uy, frameNumber: 1 });
    }
    expect(underlyingPressCount).toBe(0);

    // Tapping the sheet's own confirm button MUST work
    const sheetBtn = findByTestId(activeScene, 'sheet-confirm-btn');
    expect(sheetBtn).not.toBeNull();
    const sx = sheetBtn!.modelRect.x + sheetBtn!.modelRect.width / 2;
    const sy = sheetBtn!.modelRect.y + sheetBtn!.modelRect.height / 2;
    const hitSheet = hitTest(activeScene, sx, sy, true);
    expect(hitSheet?.testID).toBe('sheet-confirm-btn');
    hitSheet?.onPress?.({ x: sx, y: sy, frameNumber: 2 });
    expect(sheetActionCount).toBe(1);
    expect(underlyingPressCount).toBe(0);

    // Render PNG of Modal/Sheet for agy visual QA
    const renderedSheet = await renderSceneWithSkia(activeScene, {
      width: 402,
      height: 874,
      scale: 3,
      backgroundColor: '#F2F2F7',
    });
    expect(renderedSheet.width).toBe(1206);
    expect(renderedSheet.height).toBe(2622);
    fs.writeFileSync(path.join(EVIDENCE_DIR, 't5-modal-sheet.png'), renderedSheet.png);

    // 2. With Modal dismissed (visible: false), tapping underlying button now works cleanly (no stale trap)
    const dismissedScene = computeLayout(buildBaseScreen(false) as unknown as SceneNodeInput, {
      x: 0,
      y: 0,
      width: 402,
      height: 874,
    });
    const hitAfterDismiss = hitTest(dismissedScene, ux, uy, true);
    expect(hitAfterDismiss?.testID).toBe('underlying-danger-btn');
    hitAfterDismiss?.onPress?.({ x: ux, y: uy, frameNumber: 3 });
    expect(underlyingPressCount).toBe(1);

    // 3. SwiftUI .sheet modifier lowering also produces a hit-trapping sheet overlay
    const swiftSheetPayload: SwiftUIScenePayload = {
      sdk: 'OpenPeachSwiftUI',
      app: 'SheetDemoApp',
      root: {
        type: 'WindowGroup',
        children: [
          {
            type: 'VStack',
            meta: {
              sheet: {
                isPresented: true,
                title: 'Quick Note',
                content: {
                  type: 'VStack',
                  children: [{ type: 'Text', text: 'Drafting a SwiftUI sheet card.' }],
                },
              },
            },
            children: [{ type: 'Text', text: 'Main Content' }],
          },
        ],
      },
    };
    const loweredSheet = lowerSwiftUIScene(swiftSheetPayload, { width: 402, height: 874 });
    const laidOutSwiftSheet = computeLayout(loweredSheet, { x: 0, y: 0, width: 402, height: 874 });
    expect(findByTestId(laidOutSwiftSheet, 'ios-sheet-card')).not.toBeNull();
    expect(findByTestId(laidOutSwiftSheet, 'ios-overlay-backdrop')).not.toBeNull();
  });

  test('Alert.alert(title, message, buttons) renders iOS dialog, traps behind-alert taps, handles 0 buttons, and dismisses on confirm tap', async () => {
    await installSkiaTextMeasurer();
    ensureEvidenceDir();

    Alert.dismiss();

    // Adversarial: Alert with 0 buttons must still provide a safe default OK dismiss button
    Alert.alert('Empty Buttons Test', 'Should still have an OK button.', []);
    const zeroBtnAlert = Alert.getActiveAlert();
    expect(zeroBtnAlert).not.toBeNull();
    expect(zeroBtnAlert!.buttons.length).toBe(1);
    expect(zeroBtnAlert!.buttons[0]!.text).toBe('OK');
    Alert.dismiss();
    expect(Alert.getActiveAlert()).toBeNull();

    // Standard 2-button Alert
    let confirmed = false;
    let underlyingPressed = 0;

    Alert.alert(
      'Delete Snapshot?',
      'This will permanently remove the selected simulator snapshot from local storage.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            confirmed = true;
          },
        },
      ]
    );

    const baseScreen: SceneNodeInput = {
      type: 'View',
      testID: 'alert-base-root',
      style: {
        width: 402,
        height: 874,
        backgroundColor: '#F2F2F7',
        flexDirection: 'column',
      },
      children: [
        buildIOSStatusBar({ width: 402, style: 'dark' }),
        {
          type: 'View',
          style: { paddingTop: 28, paddingHorizontal: 20, gap: 16 },
          children: [
            {
              type: 'Text',
              text: 'Snapshots',
              style: { fontSize: 34, fontWeight: '700', color: '#000000' },
            },
            {
              type: 'Button',
              testID: 'underlying-list-btn',
              onPress: () => {
                underlyingPressed += 1;
              },
              style: {
                width: 362,
                height: 54,
                borderRadius: 12,
                backgroundColor: '#FFFFFF',
                paddingHorizontal: 16,
                justifyContent: 'center',
              },
              children: [
                {
                  type: 'Text',
                  text: 'iPhone 17 Pro — Baseline v1',
                  style: { fontSize: 17, color: '#1C1C1E' },
                },
              ],
            },
          ],
        },
      ],
    };

    const alertOverlay = Alert.buildAlertNode(402, 874);
    expect(alertOverlay).not.toBeNull();

    const stack = new OverlayStack();
    stack.push({
      id: 'active-alert',
      kind: 'alert',
      node: alertOverlay as unknown as SceneNodeInput,
      dismissible: false,
      trapsHitTest: true,
    });

    const composed = composeSceneWithOverlays(baseScreen, stack, { width: 402, height: 874 });
    const laidOut = computeLayout(composed, { x: 0, y: 0, width: 402, height: 874 });

    // Tapping coordinates of underlying-list-btn MUST be trapped by the Alert backdrop
    const underBtn = findByTestId(laidOut, 'underlying-list-btn');
    expect(underBtn).not.toBeNull();
    const hitBehindAlert = hitTest(
      laidOut,
      underBtn!.modelRect.x + 20,
      underBtn!.modelRect.y + 20,
      true
    );
    expect(hitBehindAlert?.testID).not.toBe('underlying-list-btn');
    hitBehindAlert?.onPress?.({ x: 40, y: 120, frameNumber: 1 });
    expect(underlyingPressed).toBe(0);

    // Render PNG of Alert dialog for agy visual QA
    const renderedAlert = await renderSceneWithSkia(laidOut, {
      width: 402,
      height: 874,
      scale: 3,
      backgroundColor: '#F2F2F7',
    });
    expect(renderedAlert.width).toBe(1206);
    expect(renderedAlert.height).toBe(2622);
    fs.writeFileSync(path.join(EVIDENCE_DIR, 't5-alert-dialog.png'), renderedAlert.png);

    // Tap the confirm ("Delete") button inside the Alert
    const deleteBtn = findByTestId(laidOut, 'ios-alert-btn-1');
    expect(deleteBtn).not.toBeNull();
    const dx = deleteBtn!.modelRect.x + deleteBtn!.modelRect.width / 2;
    const dy = deleteBtn!.modelRect.y + deleteBtn!.modelRect.height / 2;
    const hitDelete = hitTest(laidOut, dx, dy, true);
    expect(hitDelete?.testID).toBe('ios-alert-btn-1');
    hitDelete?.onPress?.({ x: dx, y: dy, frameNumber: 2 });

    expect(confirmed).toBe(true);
    expect(Alert.getActiveAlert()).toBeNull();
    expect(underlyingPressed).toBe(0);
  });
});
