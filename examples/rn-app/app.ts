/**
 * OpenPeach React Native Live App
 *
 * Interactive React Native application built with `@openpeach/react-native`:
 * View, Text, FlatList, Pressable, TextInput, StyleSheet, Animated.spring, NativeModules.
 *
 * Emits UIKit-equivalent OpenPeach Scene IR nodes consumed directly by FrameLoop,
 * headless QA, accessibility tree inspection, and the browser WebGPU/Canvas2D simulator.
 */

import {
  Animated,
  FlatList,
  NativeModules,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  registerNativeModule,
  type SceneNode,
} from '../../packages/react-native/src/index.ts';
import { renderEnvironmentForDevice, type RenderEnvironment } from '../../packages/core/src/frameloop.ts';

export interface FeedItem {
  id: string;
  title: string;
  category: 'TurboModule' | 'Fabric' | 'Animated' | 'Bridge';
  likes: number;
  done: boolean;
}

export interface ReactNativeAppState {
  taps: number;
  selectedFilter: 'All' | 'Active';
  draftTitle: string;
  scrollOffset: number;
  hapticCount: number;
  cardScale: number;
  items: FeedItem[];
}

export interface ReactNativeAppInstance {
  state: ReactNativeAppState;
  render: (environment?: RenderEnvironment) => SceneNode;
}

interface DeviceBridgeModule extends Record<string, unknown> {
  getPlatformInfo: () => { runtime: string; arch: string; renderer: string };
  triggerHaptic: (style: 'light' | 'medium') => number;
  getHapticCount: () => number;
}

function ensureDeviceBridgeModule(): DeviceBridgeModule {
  let haptics = 0;
  registerNativeModule<DeviceBridgeModule>(
    'OpenPeachDeviceBridge',
    {
      getPlatformInfo: () => ({
        runtime: 'React Native 0.78',
        arch: 'Fabric + TurboModules',
        renderer: 'OpenPeach Shared Scene IR',
      }),
      triggerHaptic: () => {
        haptics += 1;
        return haptics;
      },
      getHapticCount: () => haptics,
    },
    { architecture: 'turbomodule', version: '0.3.0' }
  );

  return NativeModules.OpenPeachDeviceBridge as DeviceBridgeModule;
}

const styles = StyleSheet.create({
  root: {
    backgroundColor: '#0F172A',
    paddingHorizontal: 18,
    gap: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#1E293B',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 18,
    paddingHorizontal: 16,
    height: 54,
    gap: 10,
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: '#F8FAFC',
    flex: 1,
  },
  rnBadge: {
    width: 116,
    height: 26,
    backgroundColor: '#0EA5E9',
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 5,
    alignItems: 'center',
  },
  rnBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#082F49',
  },
  heroCard: {
    backgroundColor: '#1E293B',
    borderColor: '#38BDF8',
    borderWidth: 1.5,
    borderRadius: 20,
    padding: 16,
    gap: 10,
  },
  heroKicker: {
    fontSize: 11,
    fontWeight: '700',
    color: '#38BDF8',
  },
  heroMetric: {
    fontSize: 30,
    fontWeight: '700',
    color: '#F8FAFC',
  },
  heroSubtext: {
    fontSize: 12,
    color: '#94A3B8',
  },
  buttonRow: {
    flexDirection: 'row',
    gap: 8,
  },
  primaryBtn: {
    flex: 1,
    backgroundColor: '#0284C7',
    borderRadius: 12,
    paddingVertical: 11,
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  secondaryBtn: {
    width: 96,
    backgroundColor: '#334155',
    borderRadius: 12,
    paddingVertical: 11,
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  btnLabel: {
    fontSize: 14,
    fontWeight: '600',
    color: '#FFFFFF',
  },
  inputRow: {
    flexDirection: 'row',
    gap: 8,
  },
  input: {
    flex: 1,
    backgroundColor: '#1E293B',
    borderColor: '#475569',
    borderWidth: 1,
    borderRadius: 12,
    color: '#F8FAFC',
    fontSize: 14,
  },
  addBtn: {
    width: 74,
    backgroundColor: '#22C55E',
    borderRadius: 12,
    paddingVertical: 10,
    alignItems: 'center',
  },
  addBtnLabel: {
    fontSize: 14,
    fontWeight: '700',
    color: '#052E16',
  },
  listHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  listHeaderText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: '#CBD5E1',
  },
  filterBtn: {
    width: 96,
    backgroundColor: '#1E293B',
    borderColor: '#475569',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
    alignItems: 'center',
  },
  filterBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#38BDF8',
  },
  list: {
    flex: 1,
    gap: 8,
    paddingBottom: 20,
  },
  itemCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1E293B',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    gap: 10,
  },
  itemCardDone: {
    backgroundColor: '#172554',
    borderColor: '#38BDF8',
  },
  itemBody: {
    flex: 1,
    gap: 3,
  },
  itemTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#F1F5F9',
  },
  itemMeta: {
    fontSize: 11,
    color: '#94A3B8',
  },
  separator: {
    height: 4,
  },
});

export function createReactNativeApp(): ReactNativeAppInstance {
  const bridge = ensureDeviceBridgeModule();
  const initialCardScale = 1;
  const scaleAnim = new Animated.Value(initialCardScale);
  scaleAnim.addListener(({ value }) => {
    state.cardScale = Math.round(value * 1000) / 1000;
  });

  const state: ReactNativeAppState = {
    taps: 0,
    selectedFilter: 'All',
    draftTitle: '',
    scrollOffset: 0,
    hapticCount: bridge.getHapticCount(),
    cardScale: initialCardScale,
    items: [
      { id: 'rn-1', title: 'Fabric Layout -> Scene IR', category: 'Fabric', likes: 4, done: true },
      { id: 'rn-2', title: 'TurboModule Haptics Bridge', category: 'TurboModule', likes: 3, done: false },
      { id: 'rn-3', title: 'Animated.spring Physics', category: 'Animated', likes: 5, done: false },
      { id: 'rn-4', title: 'FlatList Virtualized Feed', category: 'Bridge', likes: 2, done: false },
    ],
  };

  function pulseSpring(expanded: boolean) {
    Animated.spring(scaleAnim, {
      toValue: expanded ? 1.03 : 1,
      stiffness: 290,
      damping: 22,
    }).start();
  }

  function render(environment: RenderEnvironment = renderEnvironmentForDevice()): SceneNode {
    const info = bridge.getPlatformInfo();
    const visibleItems =
      state.selectedFilter === 'Active'
        ? state.items.filter((item) => !item.done)
        : state.items;

    return View(
      {
        testID: 'rn-app-root',
        style: [
          styles.root,
          { width: environment.width, height: environment.height, paddingTop: environment.safeArea.top },
        ],
      },

      // Navigation Header
      View(
        { testID: 'rn-header', style: styles.header },
        Text('React Native Live', {
          testID: 'rn-header-title',
          style: styles.headerTitle,
        }),
        View(
          { testID: 'rn-badge', style: styles.rnBadge },
          Text(`RN • ${state.hapticCount} haptics`, {
            testID: 'rn-badge-text',
            style: styles.rnBadgeText,
          })
        )
      ),

      // Animated.spring + NativeModules Hero Card
      Animated.View(
        {
          testID: 'rn-hero-card',
          style: [
            styles.heroCard,
            {
              scale: scaleAnim,
              translateY: state.taps % 2 === 1 ? 3 : 0,
            },
          ],
        },
        Text(`${info.runtime} • ${info.arch}`, {
          testID: 'rn-platform-meta',
          style: styles.heroKicker,
        }),
        Text(`Bridge Taps: ${state.taps}`, {
          testID: 'rn-tap-counter',
          style: styles.heroMetric,
        }),
        Text(`Renderer: ${info.renderer} (scale ${state.cardScale})`, {
          testID: 'rn-renderer-label',
          style: styles.heroSubtext,
        }),
        View(
          { testID: 'rn-action-row', style: styles.buttonRow },
          Pressable(
            {
              testID: 'rn-btn-pulse',
              accessibilityLabel: 'Pulse Spring',
              style: ({ pressed }) => [
                styles.primaryBtn,
                pressed ? { opacity: 0.75 } : null,
              ],
              onPress: () => {
                state.taps += 1;
                state.hapticCount = bridge.triggerHaptic('medium');
                pulseSpring(state.taps % 2 === 1);
              },
            },
            Text('+1 Pulse Spring', {
              testID: 'rn-btn-pulse-text',
              style: styles.btnLabel,
            })
          ),
          Pressable(
            {
              testID: 'rn-btn-reset',
              accessibilityLabel: 'Reset RN State',
              style: styles.secondaryBtn,
              onPress: () => {
                state.taps = 0;
                pulseSpring(false);
              },
            },
            Text('Reset', {
              testID: 'rn-btn-reset-text',
              style: styles.btnLabel,
            })
          )
        )
      ),

      // Shared TextInput (testID="task-input" matches browser quick-send bar)
      View(
        { testID: 'rn-input-row', style: styles.inputRow },
        TextInput({
          testID: 'task-input',
          value: state.draftTitle,
          placeholder: 'Add React Native module check...',
          style: styles.input,
          onChangeText: (val: string) => {
            state.draftTitle = val;
          },
        }),
        Pressable(
          {
            testID: 'rn-btn-add',
            accessibilityLabel: 'Add Feed Item',
            style: styles.addBtn,
            onPress: () => {
              const trimmed = state.draftTitle.trim();
              if (!trimmed) return;
              state.items = [
                {
                  id: `rn-${Date.now()}`,
                  title: trimmed,
                  category: 'Bridge',
                  likes: 1,
                  done: false,
                },
                ...state.items,
              ];
              state.draftTitle = '';
              state.hapticCount = bridge.triggerHaptic('light');
            },
          },
          Text('Add', {
            testID: 'rn-btn-add-text',
            style: styles.addBtnLabel,
          })
        )
      ),

      // Interactive FlatList
      FlatList<FeedItem>({
        testID: 'rn-feed-list',
        data: visibleItems,
        keyExtractor: (item) => item.id,
        scrollOffset: state.scrollOffset,
        style: styles.list,
        ListHeaderComponent: () =>
          View(
            { testID: 'rn-list-header', style: styles.listHeader },
            Text(`Modules Feed (${visibleItems.length})`, {
              testID: 'rn-list-count',
              style: styles.listHeaderText,
            }),
            Pressable(
              {
                testID: 'rn-btn-filter',
                accessibilityLabel: 'Toggle Active Filter',
                style: styles.filterBtn,
                onPress: () => {
                  state.selectedFilter = state.selectedFilter === 'All' ? 'Active' : 'All';
                },
              },
              Text(`Filter: ${state.selectedFilter}`, {
                testID: 'rn-btn-filter-text',
                style: styles.filterBtnText,
              })
            )
          ),
        ItemSeparatorComponent: () => View({ style: styles.separator }),
        renderItem: ({ item, index }) =>
          Pressable(
            {
              testID: `rn-feed-item-${index}`,
              accessibilityLabel: `${item.title} (${item.category})`,
              style: [styles.itemCard, item.done ? styles.itemCardDone : null],
              onPress: () => {
                item.done = !item.done;
                item.likes += 1;
                state.hapticCount = bridge.triggerHaptic('light');
              },
            },
            View(
              { style: styles.itemBody },
              Text(`${item.done ? '✓ ' : '○ '}${item.title}`, {
                testID: `rn-feed-title-${index}`,
                style: styles.itemTitle,
              }),
              Text(`${item.category} • ${item.likes} likes`, {
                testID: `rn-feed-meta-${index}`,
                style: styles.itemMeta,
              })
            )
          ),
      })
    );
  }

  return { state, render };
}
