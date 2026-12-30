import { afterEach, describe, expect as bunExpect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { FrameLoop, QARunner, type SceneNodeInput } from '../../core/src/index.ts';
import {
  buildRemappedJestConfig,
  createDetoxDriver,
  discoverDetoxSuite,
  generateDetoxShimModule,
  matchDetoxValue,
  runDetoxJestSuite,
  scaffoldDetoxStarter,
  type DetoxLaunchAppOptions,
  type DetoxOrientation,
} from '../src/index.ts';

const require = createRequire(import.meta.url);
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createKitchenSinkApp() {
  const state = {
    taps: 0,
    lastTapPoint: null as { x: number; y: number } | null,
    longPressCount: 0,
    panEvents: [] as string[],
    swipeDirections: [] as string[],
    pinchScale: 1,
    rotationRad: 0,
    inputValue: '',
    scrollOffset: 0,
    horizontalScroll: 0,
    toggleOn: false,
    sliderPos: 0.4,
    showDelayedBanner: false,
    bannerFramesRemaining: 0,
    items: Array.from({ length: 18 }, (_, i) => `Row ${i}`),
  };

  const render = (): SceneNodeInput => ({
    type: 'View',
    testID: 'root-screen',
    style: { width: 400, height: 800, flexDirection: 'column', padding: 12, gap: 8 },
    children: [
      {
        type: 'View',
        testID: 'header-section',
        style: { width: 376, height: 64, flexDirection: 'row', gap: 8 },
        children: [
          {
            type: 'Text',
            testID: 'header-title',
            text: 'Welcome OpenPeach',
            accessibilityLabel: 'Main Heading',
            accessibilityRole: 'header',
            style: { width: 200, height: 32, fontSize: 20 },
          },
          {
            type: 'Button',
            testID: 'action-btn',
            text: 'Submit Form',
            accessibilityLabel: 'Submit Action',
            accessibilityTraits: ['button', 'prominent'],
            style: { width: 120, height: 44 },
            onPress: (evt) => {
              state.taps += 1;
              if (evt) state.lastTapPoint = { x: evt.x, y: evt.y };
            },
            onLongPress: () => {
              state.longPressCount += 1;
            },
            onPanStart: () => state.panEvents.push('start'),
            onPanMove: () => state.panEvents.push('move'),
            onPanEnd: () => state.panEvents.push('end'),
            onSwipe: (evt: { direction: string }) => state.swipeDirections.push(evt.direction),
            onPinch: (evt: { scale: number }) => {
              state.pinchScale = evt.scale;
            },
            onRotate: (evt: { radians: number }) => {
              state.rotationRad = evt.radians;
            },
          } as SceneNodeInput,
        ],
      },
      {
        type: 'View',
        testID: 'secondary-section',
        style: { width: 376, height: 48, flexDirection: 'row', gap: 8 },
        children: [
          {
            type: 'Button',
            testID: 'dup-item',
            text: 'Shared Label',
            style: { width: 100, height: 40 },
            onPress: () => {
              state.taps += 10;
            },
          },
          {
            type: 'Button',
            testID: 'dup-item',
            text: 'Shared Label',
            style: { width: 100, height: 40 },
            onPress: () => {
              state.taps += 100;
            },
          },
          {
            type: 'Button',
            testID: 'disabled-btn',
            text: 'Disabled',
            disabled: true,
            style: { width: 100, height: 40 },
          } as SceneNodeInput,
        ],
      },
      {
        type: 'TextInput',
        testID: 'email-input',
        text: state.inputValue,
        placeholder: 'Enter email',
        style: { width: 376, height: 44 },
        onChangeText: (val: string) => {
          state.inputValue = val;
        },
      },
      {
        type: 'Switch',
        testID: 'notif-toggle',
        accessibilityLabel: 'Notifications',
        isOn: state.toggleOn,
        style: { width: 51, height: 31 },
        onPress: () => {
          state.toggleOn = !state.toggleOn;
        },
      } as SceneNodeInput,
      {
        type: 'Slider',
        testID: 'volume-slider',
        accessibilityLabel: 'Volume',
        sliderPosition: state.sliderPos,
        style: { width: 300, height: 30 },
      } as SceneNodeInput,
      {
        type: 'View',
        testID: 'drop-zone',
        style: { width: 376, height: 40 },
      },
      {
        type: 'Text',
        testID: 'hidden-note',
        text: 'Secret',
        style: { width: 100, height: 20, opacity: 0 },
      },
      ...(state.showDelayedBanner
        ? [
            {
              type: 'Text',
              testID: 'delayed-banner',
              text: 'Loaded Ready',
              style: { width: 200, height: 24 },
            } satisfies SceneNodeInput,
          ]
        : []),
      {
        type: 'ScrollView',
        testID: 'item-list',
        scrollOffset: state.scrollOffset,
        style: { width: 376, height: 200, flexDirection: 'column' },
        onScroll: (deltaY: number, deltaX?: number) => {
          state.scrollOffset = Math.max(0, Math.min(800, state.scrollOffset + deltaY));
          if (typeof deltaX === 'number') {
            state.horizontalScroll += deltaX;
          }
        },
        children: state.items.map((label, idx) => ({
          type: 'View',
          testID: `list-row-${idx}`,
          style: { width: 376, height: 50 },
          children: [
            {
              type: 'Text',
              testID: `list-row-text-${idx}`,
              text: label,
              style: { width: 200, height: 30 },
            },
          ],
        })),
      } as SceneNodeInput,
    ],
  });

  return { state, render };
}

describe('Detox 20.x Matchers & Combinators', () => {
  test('matchDetoxValue enforces exact string and full-value RegExp semantics without stateful g/y', () => {
    bunExpect(matchDetoxValue('Submit Form', 'Submit Form')).toBe(true);
    bunExpect(matchDetoxValue('Submit Form', 'Submit')).toBe(false);

    // Full-value regex: must match entire string
    bunExpect(matchDetoxValue('Submit Form', /submit.*/i)).toBe(true);
    bunExpect(matchDetoxValue('Submit Form', /submit/i)).toBe(false);

    // Stateful /g and /y flags must be ignored so repeated calls are deterministic
    const globalRegex = /welcome\s+openpeach/gi;
    bunExpect(matchDetoxValue('Welcome OpenPeach', globalRegex)).toBe(true);
    bunExpect(matchDetoxValue('Welcome OpenPeach', globalRegex)).toBe(true);
    bunExpect(matchDetoxValue('Welcome OpenPeach', globalRegex)).toBe(true);

    // Dotall /s and multiline /m preserved
    bunExpect(matchDetoxValue('line1\nline2', /line1.line2/s)).toBe(true);
  });

  test('supports by.id, by.text, by.label, by.role, by.type, by.traits, and combinators', async () => {
    const app = createKitchenSinkApp();
    const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
    const qa = new QARunner(loop);
    const { by, element, expect } = createDetoxDriver(qa);

    await expect(element(by.id(/^header-t.*$/))).toBeVisible();
    await expect(element(by.text(/welcome openpeach/i))).toHaveId('header-title');
    await expect(element(by.label('Main Heading'))).toHaveId('header-title');
    await expect(element(by.role('header'))).toHaveText('Welcome OpenPeach');
    await expect(element(by.type('Slider'))).toHaveId('volume-slider');
    await expect(element(by.type('UISlider'))).toHaveId('volume-slider');
    await expect(element(by.traits(['button', 'prominent']))).toHaveId('action-btn');

    // .and()
    await expect(
      element(by.type('Button').and(by.label('Submit Action')))
    ).toHaveId('action-btn');

    // .withAncestor()
    await expect(
      element(by.text('Row 0').withAncestor(by.id('list-row-0')))
    ).toBeVisible();
    await expect(
      element(by.text('Row 0').withAncestor(by.id('header-section')))
    ).toNotExist();

    // .withDescendant()
    await expect(
      element(by.id('header-section').withDescendant(by.id('action-btn')))
    ).toBeVisible();
    await expect(
      element(by.id('secondary-section').withDescendant(by.id('action-btn')))
    ).toNotExist();

    // .atIndex()
    await element(by.id('dup-item').and(by.text('Shared Label'))).atIndex(0).tap();
    bunExpect(app.state.taps).toBe(10);
    await element(by.id('dup-item').and(by.text('Shared Label'))).atIndex(1).tap();
    bunExpect(app.state.taps).toBe(110);
    await expect(element(by.id('dup-item')).atIndex(2)).toNotExist();
  });
});

describe('Detox 20.x Element Actions & Assertions', () => {
  test('supports tap(point), multiTap, longPress, longPressAndDrag, type/replace/clearText, scroll, scrollTo, swipe, pinch, rotate, takeScreenshot, getAttributes', async () => {
    const app = createKitchenSinkApp();
    const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
    const qa = new QARunner(loop);
    const screenshots: string[] = [];
    const { by, element, expect } = createDetoxDriver(qa, {
      onScreenshot: ({ name, rect }) => {
        screenshots.push(name);
        return {
          name,
          path: `/tmp/${name}.png`,
          width: rect?.width ?? 400,
          height: rect?.height ?? 800,
          buffer: new Uint8Array([137, 80, 78, 71]),
        };
      },
    });

    // tap with relative point
    const attrs = await element(by.id('action-btn')).getAttributes();
    bunExpect(attrs.identifier).toBe('action-btn');
    bunExpect(attrs.text).toBe('Submit Form');
    bunExpect(attrs.label).toBe('Submit Action');
    bunExpect(attrs.enabled).toBe(true);
    bunExpect(attrs.visible).toBe(true);
    bunExpect(attrs.activationPoint.x).toBeCloseTo(attrs.frame.x + attrs.frame.width / 2, 1);

    await element(by.id('action-btn')).tap({ x: 10, y: 12 });
    bunExpect(app.state.taps).toBe(1);
    bunExpect(app.state.lastTapPoint?.x).toBeCloseTo(attrs.frame.x + 10, 1);
    bunExpect(app.state.lastTapPoint?.y).toBeCloseTo(attrs.frame.y + 12, 1);

    // multiTap
    await element(by.id('action-btn')).multiTap(3);
    bunExpect(app.state.taps).toBe(4);

    // longPress
    await element(by.id('action-btn')).longPress(650);
    bunExpect(app.state.longPressCount).toBe(1);

    // longPressAndDrag
    await element(by.id('action-btn')).longPressAndDrag(
      550,
      0.5,
      0.5,
      element(by.id('drop-zone')),
      0.5,
      0.5
    );
    bunExpect(app.state.panEvents).toContain('start');
    bunExpect(app.state.panEvents).toContain('end');

    // swipe
    await element(by.id('action-btn')).swipe('left', 'fast', 0.8);
    bunExpect(app.state.swipeDirections).toContain('left');

    // pinch & rotate
    await element(by.id('action-btn')).pinch(1.75, 'fast', 0.25);
    bunExpect(app.state.pinchScale).toBe(1.75);
    await element(by.id('action-btn')).rotate(1.57, 'slow');
    bunExpect(app.state.rotationRad).toBe(1.57);

    // typeText appends, replaceText replaces, clearText clears
    await element(by.id('email-input')).typeText('hello');
    await expect(element(by.id('email-input'))).toHaveValue('hello');
    await element(by.id('email-input')).typeText('@peach.dev');
    await expect(element(by.id('email-input'))).toHaveValue('hello@peach.dev');
    await element(by.id('email-input')).replaceText('replaced@peach.dev');
    await expect(element(by.id('email-input'))).toHaveValue('replaced@peach.dev');
    await element(by.id('email-input')).clearText();
    await expect(element(by.id('email-input'))).toHaveValue('');

    // scroll directions + scrollTo
    await element(by.id('item-list')).scroll(120, 'down');
    bunExpect(app.state.scrollOffset).toBe(120);
    await element(by.id('item-list')).scroll(40, 'up');
    bunExpect(app.state.scrollOffset).toBe(80);
    await element(by.id('item-list')).scroll(50, 'right');
    bunExpect(app.state.horizontalScroll).toBe(50);
    await element(by.id('item-list')).scrollTo('bottom');
    bunExpect(app.state.scrollOffset).toBeGreaterThan(200);
    await element(by.id('item-list')).scrollTo('top');
    bunExpect(app.state.scrollOffset).toBe(0);

    // takeScreenshot
    const shot = await element(by.id('action-btn')).takeScreenshot('submit-btn');
    bunExpect(shot.path).toBe('/tmp/submit-btn.png');
    bunExpect(shot.buffer?.byteLength).toBe(4);
    bunExpect(screenshots).toEqual(['submit-btn']);
  });

  test('supports full assertion matrix, .not prefix, and clean double .not.not', async () => {
    const app = createKitchenSinkApp();
    const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
    const qa = new QARunner(loop);
    const { by, element, expect } = createDetoxDriver(qa);

    await expect(element(by.id('header-title'))).toExist();
    await expect(element(by.id('nonexistent'))).toNotExist();
    await expect(element(by.id('header-title'))).toBeVisible(100);
    await expect(element(by.id('hidden-note'))).toExist();
    await expect(element(by.id('hidden-note'))).toBeNotVisible();

    await expect(element(by.id('header-title'))).toHaveText('Welcome OpenPeach');
    await expect(element(by.id('header-title'))).toHaveText(/welcome.*/i);
    await expect(element(by.id('header-title'))).toNotHaveText('Other');
    await expect(element(by.id('header-title'))).toHaveId('header-title');
    await expect(element(by.id('header-title'))).toNotHaveId('wrong-id');
    await expect(element(by.id('header-title'))).toHaveLabel('Main Heading');
    await expect(element(by.id('header-title'))).toNotHaveLabel('Wrong Label');
    await expect(element(by.id('header-title'))).toHaveAccessibilityRole('header');

    await expect(element(by.id('action-btn'))).toBeEnabled();
    await expect(element(by.id('disabled-btn'))).not.toBeEnabled();

    await expect(element(by.id('email-input'))).toBeNotFocused();
    await element(by.id('email-input')).tap();
    await expect(element(by.id('email-input'))).toBeFocused();
    await expect(element(by.id('email-input'))).not.toBeNotFocused();

    await expect(element(by.id('volume-slider'))).toHaveSliderPosition(0.4);
    await expect(element(by.id('volume-slider'))).toHaveSliderPosition(0.42, 0.05);
    await expect(element(by.id('volume-slider'))).not.toHaveSliderPosition(0.9, 0.05);

    await expect(element(by.id('notif-toggle'))).toHaveToggleValue(false);
    await element(by.id('notif-toggle')).tap();
    await expect(element(by.id('notif-toggle'))).toHaveToggleValue(true);

    // Double negation behaves cleanly without infinite recursion
    await expect(element(by.id('header-title'))).not.not.toBeVisible();
    await expect(element(by.id('header-title'))).not.not.toHaveText('Welcome OpenPeach');

    // Value assertions
    await element(by.id('email-input')).replaceText('abc');
    await expect(element(by.id('email-input'))).toHaveValue('abc');
    await expect(element(by.id('email-input'))).toNotHaveValue('xyz');
  });
});

describe('Detox 20.x waitFor & device', () => {
  test('waitFor.withTimeout(0) evaluates immediately and polls until condition holds', async () => {
    const app = createKitchenSinkApp();
    const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
    const qa = new QARunner(loop);
    const { by, element, waitFor } = createDetoxDriver(qa);

    // Immediate ms === 0
    await waitFor(element(by.id('header-title'))).toBeVisible().withTimeout(0);
    await bunExpect(
      waitFor(element(by.id('delayed-banner'))).toExist().withTimeout(0)
    ).rejects.toThrow(/Detox assertion failed/);

    // Frame-driven appearance after 4 ticks
    let ticks = 0;
    const unsub = loop.subscribeFrameTick(() => {
      ticks += 1;
      if (ticks >= 4) {
        app.state.showDelayedBanner = true;
      }
    });
    await waitFor(element(by.id('delayed-banner'))).toHaveText('Loaded Ready').withTimeout(500);
    unsub();

    // .not waitFor when element disappears asynchronously
    setTimeout(() => {
      app.state.showDelayedBanner = false;
    }, 25);
    await waitFor(element(by.id('delayed-banner'))).not.toExist().withTimeout(500);
  });

  test('waitFor.whileElement().scroll() finds offscreen rows and stops cleanly if absent', async () => {
    const app = createKitchenSinkApp();
    const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
    const qa = new QARunner(loop);
    const { by, element, expect, waitFor } = createDetoxDriver(qa);

    // Row 12 is far below the 200px ScrollView viewport initially
    await expect(element(by.text('Row 12'))).toBeNotVisible();

    await waitFor(element(by.text('Row 12')))
      .toBeVisible()
      .whileElement(by.id('item-list'))
      .scroll(120, 'down');

    await expect(element(by.text('Row 12'))).toBeVisible();

    // Missing row should exhaust cleanly rather than looping forever
    await bunExpect(
      waitFor(element(by.text('Nonexistent Row')))
        .toBeVisible()
        .whileElement(by.id('item-list'))
        .scroll(120, 'down')
    ).rejects.toThrow(/exhausted/);
  });

  test('device lifecycle, URL, location, orientation, screenshot, and source-compat no-ops', async () => {
    const app = createKitchenSinkApp();
    const loop = new FrameLoop({ renderRoot: app.render, profile: 'iphone-17-pro' });
    const qa = new QARunner(loop);

    const events: string[] = [];
    const { device } = createDetoxDriver(qa, {
      onLaunchApp: (opts?: DetoxLaunchAppOptions) => {
        events.push(`launch:${opts?.url ?? 'default'}`);
      },
      onTerminateApp: () => {
        events.push('terminate');
      },
      onReloadReactNative: () => {
        events.push('reload');
      },
      onOpenURL: (url) => {
        events.push(`url:${url}`);
      },
      onPressBack: () => {
        events.push('back');
      },
      onSetLocation: (lat, lon) => {
        events.push(`loc:${lat},${lon}`);
      },
      onSendToHome: () => {
        events.push('home');
      },
      onSetOrientation: (o: DetoxOrientation) => {
        events.push(`orient:${o}`);
      },
    });

    bunExpect(device.getPlatform()).toBe('ios');
    await device.launchApp({ newInstance: true, url: 'myapp://start' });
    await device.relaunchApp({ delete: true });
    await device.reloadReactNative();
    await device.openURL({ url: 'myapp://profile/42' });
    await device.pressBack();
    await device.setLocation(37.7749, -122.4194);
    await device.sendToHome();

    const origW = loop.profile.width;
    const origH = loop.profile.height;
    await device.setOrientation('landscape');
    bunExpect(loop.profile.width).toBe(origH);
    bunExpect(loop.profile.height).toBe(origW);
    await device.setOrientation('portrait');
    bunExpect(loop.profile.width).toBe(origW);
    bunExpect(loop.profile.height).toBe(origH);

    const shot = await device.takeScreenshot('home');
    bunExpect(shot.name).toBe('home');
    bunExpect(shot.fast).toBe(false);
    const fastShot = await device.takeScreenshotFast('home-fast');
    bunExpect(fastShot.fast).toBe(true);

    // Source-compat no-ops
    await device.installApp();
    await device.uninstallApp();
    await device.shake();
    await device.setURLBlacklist(['.*analytics.*']);

    bunExpect(device.state.urlBlacklist).toEqual(['.*analytics.*']);
    bunExpect(device.state.shakeCount).toBe(1);
    bunExpect(device.state.location).toEqual({ lat: 37.7749, lon: -122.4194 });
    bunExpect(device.state.lastUrl).toBe('myapp://profile/42');
    bunExpect(events).toEqual([
      'launch:myapp://start',
      'terminate',
      'launch:default',
      'reload',
      'url:myapp://profile/42',
      'back',
      'loc:37.7749,-122.4194',
      'home',
      'orient:landscape',
      'orient:portrait',
    ]);
  });
});

describe('Detox Jest Remapper & Scaffolding', () => {
  test('discoverDetoxSuite resolves e2e/, env overrides, and config precedence', () => {
    const project = makeTempDir('openpeach-detox-disc-');
    fs.mkdirSync(path.join(project, 'e2e'), { recursive: true });
    fs.writeFileSync(path.join(project, 'e2e', 'login.e2e.ts'), 'test("a", () => {});');
    fs.writeFileSync(
      path.join(project, 'e2e', 'jest.config.cjs'),
      'module.exports = { testTimeout: 12000 };'
    );

    const disc1 = discoverDetoxSuite(project);
    bunExpect(disc1.found).toBe(true);
    bunExpect(disc1.configSource).toBe('suite-jest');
    bunExpect(disc1.testFiles.length).toBe(1);

    // openpeach-detox.config.cjs takes highest precedence
    fs.writeFileSync(
      path.join(project, 'openpeach-detox.config.cjs'),
      'module.exports = { testTimeout: 20000 };'
    );
    const disc2 = discoverDetoxSuite(project);
    bunExpect(disc2.configSource).toBe('openpeach-detox');

    // Env OPENPEACH_TEST_DIR override
    fs.mkdirSync(path.join(project, 'custom-qa'), { recursive: true });
    fs.writeFileSync(path.join(project, 'custom-qa', 'flow.test.ts'), '');
    const disc3 = discoverDetoxSuite(project, undefined, { OPENPEACH_TEST_DIR: 'custom-qa' });
    bunExpect(disc3.targetDir).toBe(path.join(project, 'custom-qa'));
    bunExpect(disc3.testFiles.length).toBe(1);
  });

  test('generateDetoxShimModule + buildRemappedJestConfig merges user config & strips native Detox hooks', async () => {
    const work = makeTempDir('openpeach-detox-remap-');
    const baseCfgPath = path.join(work, 'jest.config.cjs');
    fs.writeFileSync(
      baseCfgPath,
      `module.exports = {
        rootDir: '.',
        testMatch: ['<rootDir>/e2e/**/*.e2e.ts'],
        setupFiles: ['<rootDir>/e2e/setup.js'],
        transform: { '^.+\\\\.tsx?$': 'ts-jest' },
        moduleNameMapper: { '^@app/(.*)$': '<rootDir>/src/$1' },
        testEnvironment: 'detox/runners/jest/testEnvironment',
        globalSetup: 'detox/runners/jest/globalSetup',
        globalTeardown: 'detox/runners/jest/globalTeardown',
        reporters: ['default', 'detox/runners/jest/reporter'],
      };`
    );

    const shim = generateDetoxShimModule(path.join(work, 'shim'), {
      appUrl: 'http://127.0.0.1:8081',
    });
    bunExpect(fs.existsSync(shim.cjsPath)).toBe(true);
    bunExpect(fs.existsSync(shim.mjsPath)).toBe(true);
    bunExpect(fs.existsSync(shim.envPath)).toBe(true);

    // Shim exports full Detox surface and delegates to attached driver
    const loadedShim = require(shim.cjsPath);
    bunExpect(typeof loadedShim.by.id).toBe('function');
    bunExpect(typeof loadedShim.element).toBe('function');
    bunExpect(typeof loadedShim.expect).toBe('function');
    bunExpect(typeof loadedShim.waitFor).toBe('function');
    bunExpect(typeof loadedShim.device.launchApp).toBe('function');

    const remappedOut = path.join(work, 'remapped.jest.config.cjs');
    buildRemappedJestConfig(baseCfgPath, shim.cjsPath, remappedOut, {
      testEnvironmentPath: shim.envPath,
    });

    const cfgFactory = require(remappedOut);
    bunExpect(typeof cfgFactory).toBe('function');
    const merged = await cfgFactory();
    bunExpect(merged.transform).toEqual({ '^.+\\.tsx?$': 'ts-jest' });
    bunExpect(merged.setupFiles).toEqual(['<rootDir>/e2e/setup.js']);
    bunExpect(merged.testMatch).toEqual(['<rootDir>/e2e/**/*.e2e.ts']);
    bunExpect(merged.moduleNameMapper['^@app/(.*)$']).toBe('<rootDir>/src/$1');
    bunExpect(merged.moduleNameMapper['^detox$']).toBe(shim.cjsPath);
    bunExpect(merged.moduleNameMapper['^detox/(.*)$']).toBe(shim.cjsPath);
    // ^detox$ and ^detox/(.*)$ must come BEFORE user moduleNameMapper entries
    const mapperKeys = Object.keys(merged.moduleNameMapper);
    bunExpect(mapperKeys[0]).toBe('^detox$');
    bunExpect(mapperKeys[1]).toBe('^detox/(.*)$');
    bunExpect(merged.testEnvironment).toBe(shim.envPath);
    bunExpect(merged.globalSetup).toBeUndefined();
    bunExpect(merged.globalTeardown).toBeUndefined();
    bunExpect(merged.reporters).toEqual(['default']);
  });

  test('scaffoldDetoxStarter creates starter files and runDetoxJestSuite orchestrates Jest args & results', async () => {
    const project = makeTempDir('openpeach-detox-scaffold-');
    const first = scaffoldDetoxStarter(project);
    bunExpect(first.created.length).toBe(2);
    bunExpect(fs.existsSync(first.configPath)).toBe(true);
    bunExpect(fs.existsSync(first.exampleTestPath)).toBe(true);

    // Second call skips without force
    const second = scaffoldDetoxStarter(project);
    bunExpect(second.created.length).toBe(0);
    bunExpect(second.skipped.length).toBe(2);

    let capturedCmd: string[] = [];
    let capturedEnv: Record<string, string | undefined> = {};
    const suiteRes = await runDetoxJestSuite({
      cwd: project,
      target: 'e2e/',
      app: 8081,
      testNamePattern: 'launches',
      runner: 'jest',
      spawn: async (cmd, opts) => {
        capturedCmd = cmd;
        capturedEnv = opts.env;
        const outputArg = cmd.find((c) => c.startsWith('--outputFile='));
        if (outputArg) {
          const outFile = outputArg.slice('--outputFile='.length);
          fs.writeFileSync(
            outFile,
            JSON.stringify({
              numTotalTests: 1,
              numPassedTests: 1,
              numFailedTests: 0,
              numPendingTests: 0,
              testResults: [
                {
                  assertionResults: [
                    { fullName: 'launches and verifies primary UI elements', status: 'passed', duration: 12 },
                  ],
                },
              ],
            })
          );
        }
        return { exitCode: 0, stdout: 'PASS', stderr: '' };
      },
    });

    bunExpect(suiteRes.passed).toBe(true);
    bunExpect(suiteRes.passedTests).toBe(1);
    bunExpect(suiteRes.failedTests).toBe(0);
    bunExpect(capturedEnv.OPENPEACH_APP_URL).toBe('http://127.0.0.1:8081');
    bunExpect(capturedCmd).toContain('--config');
    bunExpect(capturedCmd).toContain('-t');
    bunExpect(capturedCmd).toContain('launches');
  });

  test('P1-10 & P1-11: horizontal scroll single onScroll, scrollTo edge no-op, NaN-safe drag, strict multiline regex, fallback matcher base key, Jest expect delegation, and async .mjs config', async () => {
    // 1. P1-10d: matchDetoxValue drops /m so multi-line strings cannot partially match one line
    bunExpect(matchDetoxValue('line1\nline2', /line1/m)).toBe(false);
    bunExpect(matchDetoxValue('line1\nline2', /line1\nline2/m)).toBe(true);

    // 2. P1-10a & P1-10b: horizontal scroll invokes onScroll once & scrollTo at edge is a no-op
    let scrollCalls = 0;
    let lastDeltaY = 0;
    let lastDeltaX = 0;
    let offsetY = 0;
    const renderScroll = (): SceneNodeInput => ({
      type: 'View',
      testID: 'root',
      style: { width: 400, height: 800 },
      children: [
        {
          type: 'ScrollView',
          testID: 'sv',
          scrollOffset: offsetY,
          style: { width: 300, height: 200, flexDirection: 'column' },
          onScroll: (dy: number, dx?: number) => {
            scrollCalls += 1;
            lastDeltaY = dy;
            lastDeltaX = dx ?? 0;
            offsetY = Math.max(0, Math.min(300, offsetY + dy));
          },
          children: Array.from({ length: 10 }, (_, i) => ({
            type: 'View',
            testID: `r-${i}`,
            style: { width: 300, height: 50 },
          })),
        } as SceneNodeInput,
        {
          type: 'View',
          testID: 'zero-target',
          style: { width: 0, height: 0 },
        },
      ],
    });
    const loop = new FrameLoop({ renderRoot: renderScroll, profile: 'iphone-17-pro' });
    const qa = new QARunner(loop);
    const driver = createDetoxDriver(qa);

    await driver.element(driver.by.id('sv')).scroll(45, 'right');
    bunExpect(scrollCalls).toBe(1);
    bunExpect(lastDeltaX).toBe(45);

    // Already at top (offsetY === 0): scrollTo('top') returns immediately without scrolling 10,000px
    const callsBeforeTop = scrollCalls;
    await driver.element(driver.by.id('sv')).scrollTo('top');
    bunExpect(scrollCalls).toBe(callsBeforeTop);

    // Scroll to bottom once, then calling scrollTo('bottom') again is a no-op
    await driver.element(driver.by.id('sv')).scrollTo('bottom');
    bunExpect(offsetY).toBe(300);
    const callsAtBottom = scrollCalls;
    await driver.element(driver.by.id('sv')).scrollTo('bottom');
    bunExpect(scrollCalls).toBe(callsAtBottom);
    bunExpect(lastDeltaY).not.toBe(10_000);

    // 3. P1-10c: longPressAndDrag against zero-sized target produces finite (non-NaN) coords
    const recordedMoves: Array<{ x?: number; y?: number }> = [];
    const origEnqueue = loop.enqueueInput.bind(loop);
    loop.enqueueInput = (ev) => {
      if (ev.type === 'pointerDown' || ev.type === 'pointerMove' || ev.type === 'pointerUp') {
        recordedMoves.push({ x: ev.x, y: ev.y });
      }
      return origEnqueue(ev);
    };
    await driver
      .element(driver.by.id('sv'))
      .longPressAndDrag(100, 0.5, 0.5, driver.element(driver.by.id('zero-target')), 0.5, 0.5);
    bunExpect(recordedMoves.length).toBeGreaterThan(0);
    for (const pt of recordedMoves) {
      bunExpect(Number.isFinite(pt.x)).toBe(true);
      bunExpect(Number.isFinite(pt.y)).toBe(true);
    }

    // 4. P1-11a: makeFallbackMatcher uses `base` (not `matcher`) for withAncestor / withDescendant
    const work = makeTempDir('openpeach-detox-p11-');
    const shim = generateDetoxShimModule(path.join(work, 'shim'), {
      appUrl: 'http://127.0.0.1:8081',
    });
    const loadedShim = require(shim.cjsPath);
    loadedShim.__setDriver(null);
    delete (globalThis as Record<string, unknown>).__OPENPEACH_DETOX_DRIVER__;

    const ancMatcher = loadedShim.by.text('Child').withAncestor(loadedShim.by.id('Parent'));
    bunExpect(ancMatcher.kind).toBe('withAncestor');
    bunExpect(ancMatcher.base).toEqual({ kind: 'text', value: 'Child' });
    bunExpect(ancMatcher.matcher).toBeUndefined();

    const descMatcher = loadedShim.by.id('Parent').withDescendant(loadedShim.by.text('Child'));
    bunExpect(descMatcher.kind).toBe('withDescendant');
    bunExpect(descMatcher.base).toEqual({ kind: 'id', value: 'Parent' });
    bunExpect(descMatcher.matcher).toBeUndefined();

    // 5. P1-11b: OpenPeachDetoxEnvironment preserves Jest expect for non-Detox values
    const EnvClass = require(shim.envPath);
    const jestExpectCalls: unknown[] = [];
    const mockJestExpect = Object.assign(
      (val: unknown) => {
        jestExpectCalls.push(val);
        return { toBe: (expected: unknown) => val === expected };
      },
      { customStaticHelper: () => 'kept' }
    );
    const envInstance = new EnvClass({});
    envInstance.global = { expect: mockJestExpect };
    await envInstance.setup();

    bunExpect(envInstance.global.expect.customStaticHelper()).toBe('kept');
    bunExpect(envInstance.global.expect(42).toBe(42)).toBe(true);
    bunExpect(jestExpectCalls).toEqual([42]);

    // Detox element routes to Detox shim expect (exposes toBeVisible, not Jest's toBe)
    const detoxAssertion = envInstance.global.expect(loadedShim.element(loadedShim.by.id('hero')));
    bunExpect(typeof detoxAssertion.toBeVisible).toBe('function');

    // 6. P1-11c: async .mjs base config factory loads cleanly via dynamic import() fallback
    const mjsBasePath = path.join(work, 'jest.base.mjs');
    fs.writeFileSync(
      mjsBasePath,
      `export default async () => ({
        testTimeout: 45000,
        moduleNameMapper: { '^(.*)$': '<rootDir>/catchall/$1' },
      });\n`
    );
    const remappedMjsOut = path.join(work, 'jest.openpeach.config.cjs');
    buildRemappedJestConfig(mjsBasePath, shim.cjsPath, remappedMjsOut, {
      testEnvironmentPath: shim.envPath,
    });
    const mjsMerged = await require(remappedMjsOut)();
    bunExpect(mjsMerged.testTimeout).toBe(45000);
    bunExpect(Object.keys(mjsMerged.moduleNameMapper).slice(0, 2)).toEqual([
      '^detox$',
      '^detox/(.*)$',
    ]);
    bunExpect(mjsMerged.moduleNameMapper['^(.*)$']).toBe('<rootDir>/catchall/$1');
  });
});
