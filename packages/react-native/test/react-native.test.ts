import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { DEVICE_PRESETS } from '../../core/src/device-presets.ts';
import { computeLayout, findByTestId, hitTest } from '../../core/src/scene.ts';
import {
  Animated,
  createManualFrameDriver,
  FlatList,
  NativeModules,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  getCallbackIdentity,
  getNativeCallbackRecord,
  setAnimationFrameDriver,
  getNativeModuleRecord,
  invokeNativeCallback,
  listNativeModules,
  registerNativeCallback,
  registerNativeModule,
  resetNativeModules,
} from '../src/index.ts';

describe('@openpeach/react-native', () => {
  beforeEach(() => {
    resetNativeModules();
  });

  afterAll(() => {
    resetNativeModules();
  });

  test('StyleSheet.create and StyleSheet.flatten produce frozen compatible styles', () => {
    const styles = StyleSheet.create({
      card: {
        padding: 16,
        backgroundColor: '#FFFFFF',
        borderRadius: 12,
      },
      highlighted: {
        backgroundColor: '#FFF5EB',
        borderWidth: 1,
      },
    });

    expect(Object.isFrozen(styles)).toBe(true);
    expect(Object.isFrozen(styles.card)).toBe(true);
    expect(StyleSheet.hairlineWidth).toBe(1 / DEVICE_PRESETS['iphone-17-pro'].scale);

    const merged = StyleSheet.flatten([styles.card, false, [styles.highlighted]]);
    expect(merged).toEqual({
      padding: 16,
      backgroundColor: '#FFF5EB',
      borderRadius: 12,
      borderWidth: 1,
    });
  });

  test('FlatList renders items, header, footer, separator, and integrates with @openpeach/core layout', () => {
    const items = [
      { id: 'p1', label: 'White Peach' },
      { id: 'p2', label: 'Yellow Peach' },
      { id: 'p3', label: 'Donut Peach' },
    ];

    const listNode = FlatList({
      testID: 'peach-list',
      data: items,
      keyExtractor: (item) => item.id,
      ListHeaderComponent: Text({ testID: 'list-header' }, 'Seasonal Peaches'),
      ListFooterComponent: Text({ testID: 'list-footer' }, 'End of list'),
      ItemSeparatorComponent: () =>
        View({ style: { height: 1, backgroundColor: '#E5E5EA' } }),
      renderItem: ({ item }) =>
        View(
          { testID: `row-${item.id}`, style: { padding: 8 } },
          Text(item.label, { testID: `label-${item.id}` })
        ),
    });

    expect(listNode.type).toBe('ScrollView');
    expect(listNode.accessibilityRole).toBe('list');
    // header + 3 items + 2 separators + footer = 7 children
    expect(listNode.children.length).toBe(7);
    expect(listNode.children[1].key).toBe('p1');
    expect(listNode.children[3].key).toBe('p2');

    const laidOut = computeLayout(listNode, { x: 0, y: 0, width: 393, height: 852 });
    const found = findByTestId(laidOut, 'label-p2');
    expect(found).not.toBeNull();
    if (!found) throw new Error('found not found');
    expect(found.text).toBe('Yellow Peach');
    expect(found.modelRect.height).toBeGreaterThan(0);
  });

  test('Pressable supports pressed style callback, disabled state, and @openpeach/core hitTest', () => {
    let presses = 0;
    const onPress = () => {
      presses += 1;
    };

    const idleNode = Pressable(
      {
        testID: 'cta-btn',
        onPress,
        style: ({ pressed }) => ({
          padding: 14,
          backgroundColor: pressed ? '#0051A8' : '#007AFF',
          borderRadius: 12,
        }),
      },
      Text('Submit', { style: { color: '#FFFFFF' } })
    );

    const pressedNode = Pressable(
      {
        testID: 'cta-btn',
        pressed: true,
        onPress,
        style: ({ pressed }) => ({
          padding: 14,
          backgroundColor: pressed ? '#0051A8' : '#007AFF',
        }),
      },
      Text('Submit')
    );

    expect(idleNode.style.backgroundColor).toBe('#007AFF');
    expect(pressedNode.style.backgroundColor).toBe('#0051A8');

    const laidOut = computeLayout(idleNode, { x: 0, y: 0, width: 200, height: 60 });
    const hit = hitTest(laidOut, 50, 20);
    expect(hit).not.toBeNull();
    if (!hit) throw new Error('hit not found');
    expect(hit.testID).toBe('cta-btn');
    hit.onPress?.();
    expect(presses).toBe(1);

    const disabledNode = Pressable({ testID: 'disabled-btn', disabled: true, onPress });
    expect(disabledNode.onPress).toBeUndefined();
  });

  test('TouchableOpacity, TextInput, and ScrollView emit valid Scene IR nodes', () => {
    let latest = '';
    const screen = ScrollView(
      { testID: 'form-scroll', scrollOffset: 10 },
      TextInput({
        testID: 'email-input',
        value: 'dev@openpeach.local',
        placeholder: 'Email',
        onChangeText: (val) => {
          latest = val;
        },
      }),
      TouchableOpacity(
        { testID: 'save-btn', pressed: true, activeOpacity: 0.5 },
        Text('Save')
      )
    );

    expect(screen.type).toBe('ScrollView');
    expect(screen.scrollOffset).toBe(10);
    expect(screen.children[0].type).toBe('TextInput');
    expect(screen.children[0].text).toBe('dev@openpeach.local');
    screen.children[0].onChangeText?.('updated@openpeach.local');
    expect(latest).toBe('updated@openpeach.local');
    expect(screen.children[1].type).toBe('Button');
    expect(screen.children[1].style.opacity).toBe(0.5);
  });

  test('Animated.Value and Animated.spring step deterministically and settle at target', () => {
    // RN springs advance on animation frames and read Date.now(); a manual driver steps both.
    const driver = createManualFrameDriver();
    const previousDriver = setAnimationFrameDriver(driver);
    try {
      const translateY = new Animated.Value(100);
      const observed: number[] = [];
      const listenerId = translateY.addListener(({ value }) => observed.push(value));

      let finished: boolean | undefined;
      Animated.spring(translateY, {
        toValue: 0,
        stiffness: 260,
        damping: 26,
        mass: 1,
        useNativeDriver: false,
      }).start((res) => {
        finished = res.finished;
      });

      driver.advanceFrame();
      const firstFrame = translateY.__getValue();
      expect(firstFrame).toBeLessThan(100);
      expect(finished).toBeUndefined();

      // Animated.View resolves Animated.Value into numeric Scene IR style
      const midNode = Animated.View({
        testID: 'sheet',
        style: { translateY },
      });
      expect(midNode.style.translateY).toBe(firstFrame);

      expect(driver.runUntilIdle({ maxFrames: 600 }).idle).toBe(true);
      expect(finished).toBe(true);
      expect(translateY.__getValue()).toBe(0);
      expect(observed.length).toBeGreaterThan(5);
      translateY.removeListener(listenerId);
    } finally {
      setAnimationFrameDriver(previousDriver);
    }
  });

  test('NativeModules supports Expo/TurboModule/Nitro registration with instance and callback identity', () => {
    const hapticsImpl = {
      impactAsync: (style: string) => `impact:${style}`,
    };
    const nitroCryptoImpl = {
      sha256: (input: string) => `hash:${input}`,
    };

    const hapticsRec = registerNativeModule('ExpoHaptics', hapticsImpl, {
      architecture: 'expo',
      version: '14.0.0',
    });
    const nitroRec = registerNativeModule('NitroCrypto', () => nitroCryptoImpl, {
      architecture: 'nitro',
      version: '2.1.0',
    });

    // Instance identity is preserved across NativeModules proxy lookups
    expect(NativeModules.ExpoHaptics).toBe(hapticsImpl);
    expect(NativeModules.ExpoHaptics).toBe(NativeModules.ExpoHaptics);
    expect(NativeModules.NitroCrypto).toBe(nitroCryptoImpl);
    expect(hapticsRec.instanceId).not.toBe(nitroRec.instanceId);
    expect(getNativeModuleRecord('ExpoHaptics')?.architecture).toBe('expo');
    expect(getNativeModuleRecord('NitroCrypto')?.architecture).toBe('nitro');
    expect(listNativeModules().length).toBe(2);

    // Callback identity tracking: same fn gets same callbackId; distinct fn gets new id
    const received: string[] = [];
    const onHapticDone = (tag: string) => {
      received.push(tag);
      return `ack:${tag}`;
    };
    const otherCallback = (tag: string) => tag;

    const id1 = registerNativeCallback('ExpoHaptics', onHapticDone);
    const id1Again = registerNativeCallback('ExpoHaptics', onHapticDone);
    const id2 = registerNativeCallback('ExpoHaptics', otherCallback);

    expect(id1).toBe(id1Again);
    expect(id1).not.toBe(id2);
    expect(getCallbackIdentity(onHapticDone)).toBe(id1);

    const ret = invokeNativeCallback(id1, 'heavy');
    expect(ret).toBe('ack:heavy');
    expect(received).toEqual(['heavy']);
    expect(getNativeCallbackRecord(id1)?.invocations).toBe(1);
  });
});
