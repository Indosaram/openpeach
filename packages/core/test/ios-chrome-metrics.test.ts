import { describe, expect, test } from 'bun:test';
import {
  DEVICE_PRESETS,
  ELEMENTS_HEADER_BAR_HEIGHT_PT,
  ELEMENTS_HEADER_LANDSCAPE_BAR_HEIGHT_PT,
  ELEMENTS_HEADER_MODAL_BAR_HEIGHT_PT,
  ELEMENTS_HEADER_PAD_BAR_HEIGHT_PT,
  IOS_NAVIGATION_BAR_MEASUREMENTS,
  IPHONE_12_PRO_STATUS_BAR_MEASUREMENT,
  REFERENCE_DEVICE_METRICS,
  UnknownDevicePresetError,
  buildDeviceStatusBar,
  buildIOSStatusBar,
  resolveNavigationHeaderMetrics,
} from '../src/index.ts';
import { createFabricBridge } from '../../react-native/src/fabric-bridge.ts';

describe('iOS 27.2 UINavigationBar vs. JS ElementsHeader chrome metrics (GAP-6 / Task 17)', () => {
  test('IOS_NAVIGATION_BAR_MEASUREMENTS grounds iPhone 17 Pro, iPhone SE, and iPad Pro 11 presets', () => {
    const iphone17 = IOS_NAVIGATION_BAR_MEASUREMENTS['iphone-17-pro']!;
    expect(iphone17.barHeightPt).toBe(54);
    expect(iphone17.landscapeBarHeightPt).toBe(32);
    expect(iphone17.largeTitleBarHeightPt).toBe(96);
    expect(iphone17.largeTitleExtraHeightPt).toBe(42);
    expect(iphone17.modalSheetBarHeightPt).toBe(56);
    expect(iphone17.shadowHeightPt).toBeCloseTo(1 / 3, 3);
    expect(DEVICE_PRESETS['iphone-17-pro'].safeArea.top + iphone17.barHeightPt).toBe(116);

    const iphoneSE = IOS_NAVIGATION_BAR_MEASUREMENTS['iphone-se-3']!;
    expect(iphoneSE.barHeightPt).toBe(44);
    expect(iphoneSE.landscapeBarHeightPt).toBe(32);
    expect(iphoneSE.largeTitleBarHeightPt).toBe(96);
    expect(iphoneSE.largeTitleExtraHeightPt).toBe(52);
    expect(iphoneSE.modalSheetBarHeightPt).toBe(56);
    expect(iphoneSE.shadowHeightPt).toBe(0.5);
    expect(REFERENCE_DEVICE_METRICS['iphone-se-3'].safeArea.top + iphoneSE.barHeightPt).toBe(64);

    const ipadPro = IOS_NAVIGATION_BAR_MEASUREMENTS['ipad-pro-11']!;
    expect(ipadPro.barHeightPt).toBe(50);
    expect(ipadPro.landscapeBarHeightPt).toBe(50);
    expect(ipadPro.largeTitleBarHeightPt).toBe(96);
    expect(ipadPro.largeTitleExtraHeightPt).toBe(46);
    expect(ipadPro.modalSheetBarHeightPt).toBe(56);
    expect(ipadPro.shadowHeightPt).toBe(0.5);
    expect(DEVICE_PRESETS['ipad-pro-11'].safeArea.top + ipadPro.barHeightPt).toBe(82);
  });

  test('keeps native UINavigationBar (54pt + 62pt = 116pt) explicitly distinct from JS ElementsHeader (44pt + 62pt = 106pt)', () => {
    const nativeCompact = resolveNavigationHeaderMetrics({
      deviceId: 'iphone-17-pro',
      headerKind: 'native-uikit',
    });
    const elementsCompact = resolveNavigationHeaderMetrics({
      deviceId: 'iphone-17-pro',
      headerKind: 'elements-js',
    });

    expect(ELEMENTS_HEADER_BAR_HEIGHT_PT).toBe(44);
    expect(ELEMENTS_HEADER_LANDSCAPE_BAR_HEIGHT_PT).toBe(32);
    expect(ELEMENTS_HEADER_PAD_BAR_HEIGHT_PT).toBe(50);
    expect(ELEMENTS_HEADER_MODAL_BAR_HEIGHT_PT).toBe(56);

    // Native iOS 27.2 UINavigationBar / RNSScreenStackHeaderConfig
    expect(nativeCompact.deviceSafeAreaTopPt).toBe(62);
    expect(nativeCompact.headerSafeAreaTopPt).toBe(62);
    expect(nativeCompact.barHeightPt).toBe(54);
    expect(nativeCompact.totalHeightPt).toBe(116);
    expect(nativeCompact.contentTopOffsetPt).toBe(116);
    expect(nativeCompact.contentSafeAreaTopPt).toBe(0);

    // JS @react-navigation/elements ElementsHeader
    expect(elementsCompact.deviceSafeAreaTopPt).toBe(62);
    expect(elementsCompact.headerSafeAreaTopPt).toBe(62);
    expect(elementsCompact.barHeightPt).toBe(44);
    expect(elementsCompact.totalHeightPt).toBe(106);
    expect(elementsCompact.contentTopOffsetPt).toBe(106);
    expect(elementsCompact.contentSafeAreaTopPt).toBe(0);

    // Exact separation: 116pt native vs 106pt JS ElementsHeader (never conflated to 100.67pt)
    expect(nativeCompact.totalHeightPt - elementsCompact.totalHeightPt).toBe(10);
    expect(Math.abs(nativeCompact.totalHeightPt - 116)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(elementsCompact.totalHeightPt - 106)).toBeLessThanOrEqual(0.5);
  });

  test('resolves portrait & landscape compact + large-title heights across iPhone 17 Pro, iPhone SE, and iPad Pro 11', () => {
    // iPhone 17 Pro
    const ip17Large = resolveNavigationHeaderMetrics({
      deviceId: 'iphone-17-pro',
      headerKind: 'native-uikit',
      largeTitle: true,
    });
    expect(ip17Large.barHeightPt).toBe(96);
    expect(ip17Large.totalHeightPt).toBe(158); // 62 + 96

    const ip17Landscape = resolveNavigationHeaderMetrics({
      deviceId: 'iphone-17-pro',
      orientation: 'landscape',
      headerKind: 'native-uikit',
      largeTitle: true, // iPhone collapses large titles in compact-height landscape
    });
    expect(ip17Landscape.deviceSafeAreaTopPt).toBe(0);
    expect(ip17Landscape.barHeightPt).toBe(32);
    expect(ip17Landscape.totalHeightPt).toBe(32);

    const ip17ElementsLandscape = resolveNavigationHeaderMetrics({
      deviceId: 'iphone-17-pro',
      orientation: 'landscape',
      headerKind: 'elements-js',
    });
    expect(ip17ElementsLandscape.barHeightPt).toBe(32);
    expect(ip17ElementsLandscape.totalHeightPt).toBe(32);

    // iPhone SE (3rd gen)
    const seCompact = resolveNavigationHeaderMetrics({
      deviceId: 'iphone-se-3',
      headerKind: 'native-uikit',
    });
    expect(seCompact.deviceSafeAreaTopPt).toBe(20);
    expect(seCompact.barHeightPt).toBe(44);
    expect(seCompact.totalHeightPt).toBe(64);

    const seLarge = resolveNavigationHeaderMetrics({
      deviceId: 'iphone-se-3',
      headerKind: 'native-uikit',
      largeTitle: true,
    });
    expect(seLarge.barHeightPt).toBe(96);
    expect(seLarge.totalHeightPt).toBe(116); // 20 + 96

    const seLandscape = resolveNavigationHeaderMetrics({
      deviceId: 'iphone-se-3',
      orientation: 'landscape',
      headerKind: 'native-uikit',
    });
    expect(seLandscape.deviceSafeAreaTopPt).toBe(0);
    expect(seLandscape.barHeightPt).toBe(32);
    expect(seLandscape.totalHeightPt).toBe(32);

    // iPad Pro 11"
    const ipadCompact = resolveNavigationHeaderMetrics({
      deviceId: 'ipad-pro-11',
      headerKind: 'native-uikit',
    });
    expect(ipadCompact.deviceSafeAreaTopPt).toBe(32);
    expect(ipadCompact.barHeightPt).toBe(50);
    expect(ipadCompact.totalHeightPt).toBe(82);

    const ipadLarge = resolveNavigationHeaderMetrics({
      deviceId: 'ipad-pro-11',
      headerKind: 'native-uikit',
      largeTitle: true,
    });
    expect(ipadLarge.barHeightPt).toBe(96);
    expect(ipadLarge.totalHeightPt).toBe(128); // 32 + 96

    const ipadLandscapeLarge = resolveNavigationHeaderMetrics({
      deviceId: 'ipad-pro-11',
      orientation: 'landscape',
      headerKind: 'native-uikit',
      largeTitle: true, // iPad keeps regular vertical size class in landscape
    });
    expect(ipadLandscapeLarge.deviceSafeAreaTopPt).toBe(32);
    expect(ipadLandscapeLarge.barHeightPt).toBe(96);
    expect(ipadLandscapeLarge.totalHeightPt).toBe(128);

    // Viewport-based inference (e.g. iPhone 16 Pro 393x852, iPhone SE 375x667, iPad 834x1210)
    const inferred16 = resolveNavigationHeaderMetrics({ viewport: { width: 393, height: 852 } });
    expect(inferred16.deviceId).toBe('iphone-17-pro');
    expect(inferred16.barHeightPt).toBe(54);
    expect(inferred16.totalHeightPt).toBe(116);

    const inferredSE = resolveNavigationHeaderMetrics({ viewport: { width: 375, height: 667 } });
    expect(inferredSE.deviceId).toBe('iphone-se-3');
    expect(inferredSE.barHeightPt).toBe(44);
    expect(inferredSE.totalHeightPt).toBe(64);

    const inferredPad = resolveNavigationHeaderMetrics({ viewport: { width: 1210, height: 834 } });
    expect(inferredPad.deviceId).toBe('ipad-pro-11');
    expect(inferredPad.orientation).toBe('landscape');
    expect(inferredPad.barHeightPt).toBe(50);
    expect(inferredPad.totalHeightPt).toBe(82);
  });

  test('RNSScreenStackHeaderConfig in Fabric bridge renders 116pt compact / 158pt large-title on iPhone 17 Pro without double-counting safeArea.top', () => {
    const bridge = createFabricBridge({
      deviceId: 'iphone-17-pro',
      viewport: { width: 402, height: 874, scale: 3 },
      safeAreaInsets: { top: 62, right: 0, bottom: 34, left: 0 },
    });
    const ui = bridge.nativeFabricUIManager;

    const root = ui.createNode(1, 'RCTRootComponentView', 1, {});
    const stack = ui.createNode(2, 'RNSScreenStack', 1, { style: { flex: 1 } });
    const screen = ui.createNode(3, 'RNSScreen', 1, { style: { flex: 1 } });
    const header = ui.createNode(4, 'RNSScreenStackHeaderConfig', 1, {
      title: 'Telemetry',
    });
    const safeChild = ui.createNode(5, 'RNCSafeAreaView', 1, {
      style: { flex: 1 },
    });
    const body = ui.createNode(6, 'RCTViewComponentView', 1, {
      style: { height: 100 },
    });

    ui.appendChild(safeChild, body);
    ui.appendChild(screen, header);
    ui.appendChild(screen, safeChild);
    ui.appendChild(stack, screen);
    ui.appendChild(root, stack);

    const childSet = ui.createChildSet(1);
    ui.appendChildToSet(childSet, root);
    ui.completeRoot(1, childSet);

    const headerMetrics = bridge.getLayoutMetricsForTag(4)!;
    const safeChildMetrics = bridge.getLayoutMetricsForTag(5)!;
    const bodyMetrics = bridge.getLayoutMetricsForTag(6)!;

    // Native UINavigationBar compact height = 62 (safeArea.top) + 54 = 116pt
    expect(headerMetrics.height).toBe(116);
    expect(headerMetrics.width).toBe(402);
    expect(safeChildMetrics.pageY).toBe(116);
    // Child RNCSafeAreaView inside screen MUST NOT double-count 62pt top inset!
    expect(bodyMetrics.pageY).toBe(116);

    // Toggle largeTitle: true -> 62 + 96 = 158pt
    const largeHeader = ui.cloneNodeWithNewProps(header, { title: 'Telemetry', largeTitle: true });
    const screen2 = ui.cloneNodeWithNewChildren(screen);
    ui.appendChild(screen2, largeHeader);
    ui.appendChild(screen2, safeChild);
    const stack2 = ui.cloneNodeWithNewChildren(stack);
    ui.appendChild(stack2, screen2);
    const root2 = ui.cloneNodeWithNewChildren(root);
    ui.appendChild(root2, stack2);
    const childSet2 = ui.createChildSet(1);
    ui.appendChildToSet(childSet2, root2);
    ui.completeRoot(1, childSet2);

    expect(bridge.getLayoutMetricsForTag(4)!.height).toBe(158);
    expect(bridge.getLayoutMetricsForTag(6)!.pageY).toBe(158);
  });

  test('edge cases: headerShown: false, headerTransparent: true, and formSheet/pageSheet modals never double-count status bar height', () => {
    // 1. Pure metrics edge cases
    const hidden = resolveNavigationHeaderMetrics({
      deviceId: 'iphone-17-pro',
      headerShown: false,
    });
    expect(hidden.barHeightPt).toBe(0);
    expect(hidden.totalHeightPt).toBe(0);
    expect(hidden.contentTopOffsetPt).toBe(0);
    expect(hidden.contentSafeAreaTopPt).toBe(62);
    expect(hidden.contentTopOffsetPt + hidden.contentSafeAreaTopPt).toBe(62);

    const transparent = resolveNavigationHeaderMetrics({
      deviceId: 'iphone-17-pro',
      headerTransparent: true,
    });
    expect(transparent.barHeightPt).toBe(54);
    expect(transparent.totalHeightPt).toBe(116);
    expect(transparent.contentTopOffsetPt).toBe(0);
    expect(transparent.contentSafeAreaTopPt).toBe(62);
    // Sum is 62pt (1x status bar), never 124pt (2x)
    expect(transparent.contentTopOffsetPt + transparent.contentSafeAreaTopPt).toBe(62);

    for (const presentation of ['formSheet', 'pageSheet'] as const) {
      const sheet = resolveNavigationHeaderMetrics({
        deviceId: 'iphone-17-pro',
        presentation,
      });
      expect(sheet.headerSafeAreaTopPt).toBe(0);
      expect(sheet.barHeightPt).toBe(56);
      expect(sheet.totalHeightPt).toBe(56);
      expect(sheet.contentTopOffsetPt).toBe(56);
      expect(sheet.contentSafeAreaTopPt).toBe(0);
    }

    // 2. Fabric bridge end-to-end edge cases
    const runEdge = (
      screenProps: Record<string, unknown>,
      headerProps: Record<string, unknown>,
    ) => {
      const bridge = createFabricBridge({
        deviceId: 'iphone-17-pro',
        viewport: { width: 402, height: 874, scale: 3 },
        safeAreaInsets: { top: 62, right: 0, bottom: 34, left: 0 },
      });
      const ui = bridge.nativeFabricUIManager;
      const root = ui.createNode(1, 'RCTRootComponentView', 1, {});
      const screen = ui.createNode(2, 'RNSScreen', 1, { style: { flex: 1 }, ...screenProps });
      const header = ui.createNode(3, 'RNSScreenStackHeaderConfig', 1, {
        title: 'Edge',
        ...headerProps,
      });
      const safeChild = ui.createNode(4, 'RNCSafeAreaView', 1, { style: { flex: 1 } });
      const body = ui.createNode(5, 'RCTViewComponentView', 1, { style: { height: 80 } });
      ui.appendChild(safeChild, body);
      ui.appendChild(screen, header);
      ui.appendChild(screen, safeChild);
      ui.appendChild(root, screen);
      const cs = ui.createChildSet(1);
      ui.appendChildToSet(cs, root);
      ui.completeRoot(1, cs);
      return {
        header: bridge.getLayoutMetricsForTag(3)!,
        safeChild: bridge.getLayoutMetricsForTag(4)!,
        body: bridge.getLayoutMetricsForTag(5)!,
      };
    };

    // headerShown: false -> header height 0, content starts at y=0, SafeAreaView pads body to y=62 (1x)
    const hiddenLayout = runEdge({}, { headerShown: false });
    expect(hiddenLayout.header.height).toBe(0);
    expect(hiddenLayout.safeChild.pageY).toBe(0);
    expect(hiddenLayout.body.pageY).toBe(62);

    // headerTransparent: true -> header overlays 0..116, SafeAreaView starts at y=0 and pads body to y=62 (1x, never 124/178)
    const transparentLayout = runEdge({}, { headerTransparent: true });
    expect(transparentLayout.header.pageY).toBe(0);
    expect(transparentLayout.header.height).toBe(116);
    expect(transparentLayout.safeChild.pageY).toBe(0);
    expect(transparentLayout.body.pageY).toBe(62);

    // formSheet modal -> header height 56, SafeAreaView starts at y=56 and does NOT add 62pt status bar
    const formSheetLayout = runEdge({ stackPresentation: 'formSheet' }, {});
    expect(formSheetLayout.header.height).toBe(56);
    expect(formSheetLayout.safeChild.pageY).toBe(56);
    expect(formSheetLayout.body.pageY).toBe(56);

    // pageSheet modal -> header height 56, SafeAreaView starts at y=56 and does NOT add 62pt status bar
    const pageSheetLayout = runEdge({ stackPresentation: 'pageSheet' }, {});
    expect(pageSheetLayout.header.height).toBe(56);
    expect(pageSheetLayout.safeChild.pageY).toBe(56);
    expect(pageSheetLayout.body.pageY).toBe(56);
  });

  test('failure/edge cases: invalid deviceId throws UnknownDevicePresetError and negative/NaN safeAreaTopOverride clamps safely', () => {
    expect(() =>
      resolveNavigationHeaderMetrics({
        deviceId: 'iphone-nonexistent' as unknown as 'iphone-17-pro',
      }),
    ).toThrow(UnknownDevicePresetError);

    const negSafe = resolveNavigationHeaderMetrics({
      deviceId: 'iphone-17-pro',
      safeAreaTopOverride: -25,
    });
    expect(negSafe.deviceSafeAreaTopPt).toBe(0);
    expect(negSafe.headerSafeAreaTopPt).toBe(0);
    expect(negSafe.barHeightPt).toBe(54);
    expect(negSafe.totalHeightPt).toBe(54);

    const nanSafe = resolveNavigationHeaderMetrics({
      deviceId: 'iphone-17-pro',
      safeAreaTopOverride: Number.NaN,
    });
    expect(nanSafe.deviceSafeAreaTopPt).toBe(62);
    expect(nanSafe.totalHeightPt).toBe(116);
  });

  test('buildDeviceStatusBar uses measured iPhone 12 Pro geometry, 3-level pointed-wedge Wi-Fi, and dimmed cellular bars', () => {
    const preset = DEVICE_PRESETS['iphone-12-pro'];
    const m = IPHONE_12_PRO_STATUS_BAR_MEASUREMENT;
    expect(m.presetId).toBe('iphone-12-pro');
    expect(m.modelIdentifier).toBe('iPhone13,3');
    expect(m.source).toContain('iphone12pro/{first,second,third}.png');

    const bar = buildDeviceStatusBar({
      device: preset,
      style: 'light',
      time: '23:28',
      batteryLevel: 60,
      charging: true,
      wifiBars: 2,
      cellularBars: 3,
    });
    expect(bar.style?.width).toBe(preset.width);
    expect(bar.style?.height).toBe(preset.statusBarHeight);
    const children = bar.children ?? [];
    const timeNode = children.find((c) => c.testID === 'ios-status-time');
    const wifiNode = children.find((c) => c.testID === 'ios-status-wifi');
    const batteryNode = children.find((c) => c.testID === 'ios-status-battery');
    const capNode = children.find((c) => c.testID === 'ios-status-battery-cap');
    const cell2 = children.find((c) => c.testID === 'ios-status-cell-2');
    const cell3 = children.find((c) => c.testID === 'ios-status-cell-3');

    expect(timeNode?.text).toBe('23:28');
    expect(Number(timeNode?.style?.left)).toBeLessThan(preset.cutout.left);
    expect(Number(wifiNode?.style?.left)).toBeGreaterThan(preset.cutout.left + preset.cutout.width);
    expect(Number(batteryNode?.style?.left)).toBeGreaterThan(Number(wifiNode?.style?.left));

    // Measured battery body (~68px = 22.67pt) and cap ending at x=1115px (371.67pt)
    expect(Number(batteryNode?.style?.width)).toBeCloseTo(68 / 3, 4);
    expect(Number(capNode?.style?.left) + Number(capNode?.style?.width)).toBeCloseTo(1115 / 3, 4);

    // Cellular: 3 of 4 bars lit, 4th dimmed
    expect(cell2?.style?.backgroundColor).toBe('#FFFFFF');
    expect(cell3?.style?.backgroundColor).toBe('rgba(255, 255, 255, 0.2)');

    // Wi-Fi: 3 bands (pointed wedge + 2 arcs), 2 lit and outer band dimmed
    const wifiBands = wifiNode?.children ?? [];
    expect(wifiBands.length).toBe(3);
    expect(wifiBands[0]?.svgPath).toContain('L 5.70 9.53');
    expect(wifiBands[0]?.style?.color).toBe('#FFFFFF');
    expect(wifiBands[1]?.style?.color).toBe('#FFFFFF');
    expect(wifiBands[2]?.style?.color).toBe('rgba(255, 255, 255, 0.2)');

    const levelNode = (batteryNode?.children ?? []).find((c) => c.testID === 'ios-status-battery-level');
    const boltNode = (batteryNode?.children ?? []).find((c) => c.testID === 'ios-status-battery-bolt');
    expect(levelNode?.text).toBe('60');
    expect(Number(levelNode?.style?.fontSize)).toBeGreaterThan(10.5);
    expect(boltNode).toBeDefined();
    expect(Number(boltNode?.style?.height)).toBeCloseTo(24 / 3, 4);

    // Default iPhone 17 Pro (no battery/Wi-Fi options) must NOT receive iPhone 12 Pro measurements
    const defaultBar = buildIOSStatusBar({ style: 'light' });
    const defaultWifi = (defaultBar.children ?? []).find((c) => c.testID === 'ios-status-wifi');
    const defaultBat = (defaultBar.children ?? []).find((c) => c.testID === 'ios-status-battery-fill');
    expect(defaultWifi?.children).toBeUndefined();
    expect(defaultWifi?.svgPath).toBeDefined();
    expect(Number(defaultBat?.style?.width)).toBe(25);
  });
});
