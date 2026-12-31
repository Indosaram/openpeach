/**
 * @openpeach/react-native — Navigation, Bottom Sheets, PagerView, DateTimePicker,
 * Keyboard Controller & Video Player Runtime
 *
 * Production runtime modules for:
 *   - `@gorhom/bottom-sheet` (`BottomSheet`, `BottomSheetModal`, `BottomSheetModalProvider`,
 *     `BottomSheetView`, `BottomSheetScrollView`, `BottomSheetFlatList`, `BottomSheetSectionList`,
 *     `BottomSheetTextInput`, `BottomSheetBackdrop`, snapPoints + imperative `expand`/`collapse`/`close`/`snapToIndex`)
 *   - `react-native-pager-view` (`PagerView` with `initialPage`, `onPageSelected`, `setPage`/`setPageWithoutAnimation`)
 *   - `@react-navigation/drawer` (`createDrawerNavigator`, `DrawerContentScrollView`, `DrawerItemList`, `DrawerItem`)
 *   - `@react-navigation/material-top-tabs` (`createMaterialTopTabNavigator`)
 *   - `@react-native-community/datetimepicker` (`DateTimePicker` accessible picker control + `onChange`)
 *   - `react-native-keyboard-controller` (`KeyboardProvider`, `KeyboardAvoidingView`, `KeyboardAwareScrollView`,
 *     `useKeyboardHandler`, `useReanimatedKeyboardAnimation`, `KeyboardController`, `KeyboardEvents`)
 *   - `react-native-video` (`<Video>` deterministic timeline player with `onLoad`/`onProgress`/`onEnd`, `seek`, `paused`, `muted`)
 */

import React, {
  Children,
  createContext,
  forwardRef,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  globalVirtualKeyboardController,
  type KeyboardEventName,
  type KeyboardEventPayload,
} from '../../../core/src/virtual-keyboard.ts';
import { makeMutable, type SharedValue } from './reanimated.ts';
import {
  Dimensions,
  FlatList,
  KeyboardAvoidingView as RNKeyboardAvoidingView,
  ScrollView,
  SectionList,
  TextInput,
} from '../index.ts';

// ============================================================================
// 1. @gorhom/bottom-sheet
// ============================================================================

export type BottomSheetSnapPoint = string | number;

export interface BottomSheetMethods {
  snapToIndex(index: number): void;
  snapToPosition(position: BottomSheetSnapPoint): void;
  expand(): void;
  collapse(): void;
  close(): void;
  forceClose(): void;
  getCurrentIndex(): number;
  getResolvedHeight(): number;
}

export interface BottomSheetModalMethods extends BottomSheetMethods {
  present(data?: unknown): void;
  dismiss(): void;
}

export interface BottomSheetBackdropProps {
  animatedIndex?: { value: number };
  animatedPosition?: { value: number };
  opacity?: number;
  appearsOnIndex?: number;
  disappearsOnIndex?: number;
  pressBehavior?: 'none' | 'close' | 'collapse' | number;
  onPress?: () => void;
  style?: unknown;
}

export interface BottomSheetProps {
  testID?: string;
  index?: number;
  snapPoints?: readonly BottomSheetSnapPoint[];
  enablePanDownToClose?: boolean;
  enableDynamicSizing?: boolean;
  onChange?: (index: number) => void;
  onAnimate?: (fromIndex: number, toIndex: number) => void;
  onClose?: () => void;
  backdropComponent?: ComponentType<BottomSheetBackdropProps> | null;
  handleComponent?: ComponentType<Record<string, unknown>> | null;
  footerComponent?: ComponentType<Record<string, unknown>> | null;
  backgroundStyle?: unknown;
  handleIndicatorStyle?: unknown;
  style?: unknown;
  children?: ReactNode;
}

interface BottomSheetContextValue {
  currentIndex: number;
  snapToIndex: (index: number) => void;
  expand: () => void;
  collapse: () => void;
  close: () => void;
}

const BottomSheetContext = createContext<BottomSheetContextValue | null>(null);

interface BottomSheetModalRegistryContextValue {
  registerModal: (id: string, dismiss: () => void) => () => void;
  dismiss: (id?: string) => boolean;
  dismissAll: () => void;
}

const BottomSheetModalRegistryContext = createContext<BottomSheetModalRegistryContextValue | null>(null);

function resolveSnapPointHeight(point: BottomSheetSnapPoint | undefined, viewportHeight: number): number {
  if (point === undefined) return Math.round(viewportHeight * 0.5);
  if (typeof point === 'number' && Number.isFinite(point)) {
    return Math.max(0, Math.min(viewportHeight, point));
  }
  const str = String(point).trim();
  if (str.endsWith('%')) {
    const pct = Number(str.slice(0, -1));
    if (Number.isFinite(pct)) {
      return Math.round(Math.max(0, Math.min(100, pct)) * 0.01 * viewportHeight);
    }
  }
  const parsed = Number(str);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(viewportHeight, parsed)) : Math.round(viewportHeight * 0.5);
}

export function BottomSheetModalProvider(props: { children?: ReactNode }): ReactElement {
  const modalsRef = useRef<Map<string, () => void>>(new Map());
  const ctx = useMemo<BottomSheetModalRegistryContextValue>(
    () => ({
      registerModal(id: string, dismissFn: () => void) {
        modalsRef.current.set(id, dismissFn);
        return () => {
          modalsRef.current.delete(id);
        };
      },
      dismiss(id?: string) {
        if (id) {
          const fn = modalsRef.current.get(id);
          if (fn) {
            fn();
            return true;
          }
          return false;
        }
        const entries = Array.from(modalsRef.current.values());
        if (entries.length === 0) return false;
        entries[entries.length - 1]!();
        return true;
      },
      dismissAll() {
        for (const fn of Array.from(modalsRef.current.values())) {
          fn();
        }
      },
    }),
    [],
  );
  return React.createElement(BottomSheetModalRegistryContext.Provider, { value: ctx }, props.children);
}

export function useBottomSheet(): BottomSheetContextValue {
  const ctx = useContext(BottomSheetContext);
  if (!ctx) {
    return {
      currentIndex: -1,
      snapToIndex: () => {},
      expand: () => {},
      collapse: () => {},
      close: () => {},
    };
  }
  return ctx;
}

export function useBottomSheetModal() {
  const ctx = useContext(BottomSheetModalRegistryContext);
  return {
    dismiss: (key?: string) => ctx?.dismiss(key) ?? false,
    dismissAll: () => ctx?.dismissAll(),
  };
}

export function useBottomSheetDynamicSnapPoints(initialSnapPoints: readonly BottomSheetSnapPoint[]) {
  const [contentHeight, setContentHeight] = useState(0);
  return {
    animatedHandleHeight: { value: 24 },
    animatedSnapPoints: { value: initialSnapPoints },
    animatedContentHeight: { value: contentHeight },
    handleContentLayout: (event: { nativeEvent?: { layout?: { height?: number } } }) => {
      const h = event?.nativeEvent?.layout?.height;
      if (typeof h === 'number' && h > 0) setContentHeight(h);
    },
  };
}

export const BottomSheetBackdrop: React.FC<BottomSheetBackdropProps> = (props) => {
  const sheet = useBottomSheet();
  const opacity = props.opacity ?? 0.5;
  const handlePress = () => {
    props.onPress?.();
    if (props.pressBehavior === 'none') return;
    if (props.pressBehavior === 'collapse') sheet.collapse();
    else if (typeof props.pressBehavior === 'number') sheet.snapToIndex(props.pressBehavior);
    else sheet.close();
  };
  return React.createElement('Pressable', {
    testID: 'bottom-sheet-backdrop',
    onPress: handlePress,
    style: [
      {
        position: 'absolute',
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        backgroundColor: `rgba(0, 0, 0, ${opacity})`,
      },
      props.style,
    ],
  });
};

export const BottomSheetHandle: React.FC<{ style?: unknown; indicatorStyle?: unknown }> = (props) =>
  React.createElement(
    'View',
    {
      testID: 'bottom-sheet-handle',
      style: [{ alignItems: 'center', paddingVertical: 10 }, props.style],
    },
    React.createElement('View', {
      style: [
        { width: 36, height: 4, borderRadius: 2, backgroundColor: '#C7C7CC' },
        props.indicatorStyle,
      ],
    }),
  );

export const BottomSheet = forwardRef<BottomSheetMethods, BottomSheetProps>(function BottomSheet(props, ref) {
  const snapPoints = props.snapPoints && props.snapPoints.length > 0 ? props.snapPoints : ['50%'];
  const initialIndex = typeof props.index === 'number' ? props.index : 0;
  const [currentIndex, setCurrentIndex] = useState<number>(initialIndex);
  const [explicitHeight, setExplicitHeight] = useState<number | null>(null);
  const indexRef = useRef<number>(currentIndex);
  indexRef.current = currentIndex;

  const lastPropIndexRef = useRef<number>(initialIndex);
  if (props.index !== undefined && props.index !== lastPropIndexRef.current) {
    lastPropIndexRef.current = props.index;
    indexRef.current = props.index;
    setCurrentIndex(props.index);
  }

  const callbacksRef = useRef({
    onChange: props.onChange,
    onAnimate: props.onAnimate,
    onClose: props.onClose,
  });
  callbacksRef.current = {
    onChange: props.onChange,
    onAnimate: props.onAnimate,
    onClose: props.onClose,
  };

  const win = Dimensions.get('window');
  const resolvedHeight =
    currentIndex < 0
      ? 0
      : explicitHeight !== null
        ? explicitHeight
        : resolveSnapPointHeight(
            snapPoints[Math.max(0, Math.min(snapPoints.length - 1, currentIndex))],
            win.height,
          );

  const transitionToIndex = useCallback(
    (targetIdx: number) => {
      const clamped =
        targetIdx < 0 ? -1 : Math.max(0, Math.min(snapPoints.length - 1, Math.floor(targetIdx)));
      const prev = indexRef.current;
      setExplicitHeight(null);
      if (clamped !== prev) {
        callbacksRef.current.onAnimate?.(prev, clamped);
      }
      indexRef.current = clamped;
      setCurrentIndex(clamped);
      callbacksRef.current.onChange?.(clamped);
      if (clamped === -1) {
        callbacksRef.current.onClose?.();
      }
    },
    [snapPoints.length],
  );

  const snapToPosition = useCallback(
    (pos: BottomSheetSnapPoint) => {
      const h = resolveSnapPointHeight(pos, Dimensions.get('window').height);
      setExplicitHeight(h);
      if (indexRef.current < 0) {
        indexRef.current = 0;
        setCurrentIndex(0);
        callbacksRef.current.onChange?.(0);
      }
    },
    [],
  );

  const expand = useCallback(() => transitionToIndex(snapPoints.length - 1), [snapPoints.length, transitionToIndex]);
  const collapse = useCallback(() => transitionToIndex(0), [transitionToIndex]);
  const close = useCallback(() => transitionToIndex(-1), [transitionToIndex]);

  useImperativeHandle(
    ref,
    () => ({
      snapToIndex: transitionToIndex,
      snapToPosition,
      expand,
      collapse,
      close,
      forceClose: close,
      getCurrentIndex: () => indexRef.current,
      getResolvedHeight: () =>
        indexRef.current < 0
          ? 0
          : explicitHeight !== null
            ? explicitHeight
            : resolveSnapPointHeight(
                snapPoints[Math.max(0, Math.min(snapPoints.length - 1, indexRef.current))],
                Dimensions.get('window').height,
              ),
    }),
    [transitionToIndex, snapToPosition, expand, collapse, close, explicitHeight, snapPoints],
  );

  const ctxValue = useMemo<BottomSheetContextValue>(
    () => ({
      currentIndex,
      snapToIndex: transitionToIndex,
      expand,
      collapse,
      close,
    }),
    [currentIndex, transitionToIndex, expand, collapse, close],
  );

  if (currentIndex < 0) {
    return null;
  }

  const BackdropComp = props.backdropComponent;
  const HandleComp = props.handleComponent === undefined ? BottomSheetHandle : props.handleComponent;
  const FooterComp = props.footerComponent;

  return React.createElement(
    BottomSheetContext.Provider,
    { value: ctxValue },
    React.createElement(
      'View',
      {
        testID: props.testID ?? 'gorhom-bottom-sheet',
        overlayRole: 'sheet',
        trapsHitTest: true,
        sheetIndex: currentIndex,
        sheetHeight: resolvedHeight,
        style: {
          position: 'absolute',
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          justifyContent: 'flex-end',
          zIndex: 900,
        },
      },
      BackdropComp
        ? React.createElement(BackdropComp, {
            animatedIndex: { value: currentIndex },
            animatedPosition: { value: win.height - resolvedHeight },
          })
        : null,
      React.createElement(
        'View',
        {
          testID: props.testID ? `${props.testID}-container` : 'gorhom-bottom-sheet-container',
          style: [
            {
              width: win.width,
              height: resolvedHeight,
              backgroundColor: '#FFFFFF',
              borderTopLeftRadius: 16,
              borderTopRightRadius: 16,
              overflow: 'hidden',
            },
            props.backgroundStyle,
            props.style,
          ],
        },
        HandleComp ? React.createElement(HandleComp, { indicatorStyle: props.handleIndicatorStyle }) : null,
        props.children,
        FooterComp ? React.createElement(FooterComp, {}) : null,
      ),
    ),
  );
});
BottomSheet.displayName = 'BottomSheet';

export interface BottomSheetModalProps extends BottomSheetProps {
  name?: string;
  onDismiss?: () => void;
}

export const BottomSheetModal = forwardRef<BottomSheetModalMethods, BottomSheetModalProps>(
  function BottomSheetModal(props, ref) {
    const innerRef = useRef<BottomSheetMethods | null>(null);
    const [presented, setPresented] = useState(false);
    const presentedRef = useRef(false);
    const [presentedData, setPresentedData] = useState<unknown>(undefined);
    const modalRegistry = useContext(BottomSheetModalRegistryContext);
    const idRef = useRef(props.name ?? `bsm_${Math.random().toString(36).slice(2, 8)}`);
    const onDismissRef = useRef(props.onDismiss);
    onDismissRef.current = props.onDismiss;

    const dismiss = useCallback(() => {
      if (!presentedRef.current) return;
      presentedRef.current = false;
      setPresented(false);
      onDismissRef.current?.();
    }, []);

    useEffect(() => {
      if (!modalRegistry) return;
      return modalRegistry.registerModal(idRef.current, dismiss);
    }, [modalRegistry, dismiss]);

    useImperativeHandle(
      ref,
      () => ({
        present(data?: unknown) {
          presentedRef.current = true;
          setPresentedData(data);
          setPresented(true);
        },
        dismiss,
        snapToIndex: (i: number) => innerRef.current?.snapToIndex(i),
        snapToPosition: (p: BottomSheetSnapPoint) => innerRef.current?.snapToPosition(p),
        expand: () => innerRef.current?.expand(),
        collapse: () => innerRef.current?.collapse(),
        close: dismiss,
        forceClose: dismiss,
        getCurrentIndex: () => (presented ? (innerRef.current?.getCurrentIndex() ?? 0) : -1),
        getResolvedHeight: () => (presented ? (innerRef.current?.getResolvedHeight() ?? 0) : 0),
      }),
      [dismiss, presented],
    );

    if (!presented) return null;

    const renderedChildren =
      typeof props.children === 'function'
        ? (props.children as (args: { data: unknown }) => ReactNode)({ data: presentedData })
        : props.children;

    return React.createElement(
      BottomSheet,
      {
        ...props,
        ref: innerRef,
        index: typeof props.index === 'number' && props.index >= 0 ? props.index : 0,
        onClose: dismiss,
      },
      renderedChildren,
    );
  },
);
BottomSheetModal.displayName = 'BottomSheetModal';

export const BottomSheetView = forwardRef<unknown, Record<string, unknown>>(
  function BottomSheetView(props, ref) {
    return React.createElement('View', { ...props, ref }, props.children as ReactNode);
  },
);

export const BottomSheetScrollView = forwardRef<unknown, Record<string, unknown>>(
  function BottomSheetScrollView(props, ref) {
    return React.createElement(ScrollView as unknown as ComponentType<any>, { ...props, ref });
  },
);

export const BottomSheetFlatList = forwardRef<unknown, Record<string, unknown>>(
  function BottomSheetFlatList(props, ref) {
    return React.createElement(FlatList as unknown as ComponentType<any>, { ...props, ref });
  },
);

export const BottomSheetSectionList = forwardRef<unknown, Record<string, unknown>>(
  function BottomSheetSectionList(props, ref) {
    return React.createElement(SectionList as unknown as ComponentType<any>, { ...props, ref });
  },
);

export const BottomSheetTextInput = forwardRef<unknown, Record<string, unknown>>(
  function BottomSheetTextInput(props, ref) {
    return React.createElement(TextInput as unknown as ComponentType<any>, { ...props, ref });
  },
);

export const BottomSheetFooter: React.FC<{ children?: ReactNode; style?: unknown }> = (props) =>
  React.createElement('View', { testID: 'bottom-sheet-footer', style: props.style }, props.children);

export const GorhomBottomSheet = {
  BottomSheet,
  BottomSheetModal,
  BottomSheetModalProvider,
  BottomSheetView,
  BottomSheetScrollView,
  BottomSheetFlatList,
  BottomSheetSectionList,
  BottomSheetTextInput,
  BottomSheetBackdrop,
  BottomSheetHandle,
  BottomSheetFooter,
  useBottomSheet,
  useBottomSheetModal,
  useBottomSheetDynamicSnapPoints,
};

// ============================================================================
// 2. react-native-pager-view
// ============================================================================

export interface PagerViewProps {
  testID?: string;
  initialPage?: number;
  orientation?: 'horizontal' | 'vertical';
  scrollEnabled?: boolean;
  offscreenPageLimit?: number;
  pageMargin?: number;
  onPageSelected?: (event: { nativeEvent: { position: number } }) => void;
  onPageScroll?: (event: { nativeEvent: { position: number; offset: number } }) => void;
  onPageScrollStateChanged?: (event: { nativeEvent: { pageScrollState: 'idle' | 'dragging' | 'settling' } }) => void;
  style?: unknown;
  children?: ReactNode;
}

export interface PagerViewRef {
  setPage(selectedPage: number): void;
  setPageWithoutAnimation(selectedPage: number): void;
  setScrollEnabled(scrollEnabled: boolean): void;
  getCurrentPage(): number;
}

export const PagerView = forwardRef<PagerViewRef, PagerViewProps>(function PagerView(props, ref) {
  const pages = Children.toArray(props.children).filter((c) => c !== null && c !== undefined && typeof c !== 'boolean');
  const maxPage = Math.max(0, pages.length - 1);
  const clampedInitial = Math.max(0, Math.min(maxPage, props.initialPage ?? 0));
  const [page, setPageState] = useState<number>(clampedInitial);
  const [scrollEnabled, setScrollEnabledState] = useState<boolean>(props.scrollEnabled !== false);
  const pageRef = useRef<number>(page);
  pageRef.current = page;

  const callbacksRef = useRef({
    onPageSelected: props.onPageSelected,
    onPageScroll: props.onPageScroll,
    onPageScrollStateChanged: props.onPageScrollStateChanged,
  });
  callbacksRef.current = {
    onPageSelected: props.onPageSelected,
    onPageScroll: props.onPageScroll,
    onPageScrollStateChanged: props.onPageScrollStateChanged,
  };

  const selectPage = useCallback(
    (next: number, animated: boolean) => {
      const clamped = Math.max(0, Math.min(maxPage, Math.floor(next)));
      if (animated) {
        callbacksRef.current.onPageScrollStateChanged?.({ nativeEvent: { pageScrollState: 'settling' } });
      }
      pageRef.current = clamped;
      setPageState(clamped);
      callbacksRef.current.onPageScroll?.({ nativeEvent: { position: clamped, offset: 0 } });
      callbacksRef.current.onPageSelected?.({ nativeEvent: { position: clamped } });
      callbacksRef.current.onPageScrollStateChanged?.({ nativeEvent: { pageScrollState: 'idle' } });
    },
    [maxPage],
  );

  useImperativeHandle(
    ref,
    () => ({
      setPage: (idx: number) => selectPage(idx, true),
      setPageWithoutAnimation: (idx: number) => selectPage(idx, false),
      setScrollEnabled: (enabled: boolean) => setScrollEnabledState(Boolean(enabled)),
      getCurrentPage: () => pageRef.current,
    }),
    [selectPage],
  );

  const activeChild = pages[Math.min(page, maxPage)] ?? null;

  return React.createElement(
    'View',
    {
      testID: props.testID ?? 'rn-pager-view',
      pagerPage: page,
      pagerCount: pages.length,
      scrollEnabled,
      orientation: props.orientation ?? 'horizontal',
      style: [{ flex: 1, overflow: 'hidden' }, props.style],
    },
    activeChild,
  );
});
PagerView.displayName = 'PagerView';

// ============================================================================
// 3. @react-navigation/drawer & @react-navigation/material-top-tabs
// ============================================================================

export type DrawerStatus = 'open' | 'closed';

const DrawerStatusContext = createContext<DrawerStatus>('closed');

export function useDrawerStatus(): DrawerStatus {
  return useContext(DrawerStatusContext);
}

export function useDrawerProgress(): SharedValue<number> {
  const status = useDrawerStatus();
  const svRef = useRef<SharedValue<number> | null>(null);
  if (!svRef.current) {
    svRef.current = makeMutable(status === 'open' ? 1 : 0);
  }
  svRef.current.value = status === 'open' ? 1 : 0;
  return svRef.current;
}

interface NavScreenConfig {
  name: string;
  component?: ComponentType<any>;
  children?: (props: any) => ReactNode;
  options?: Record<string, unknown> | ((args: { route: any; navigation: any }) => Record<string, unknown>);
  initialParams?: Record<string, unknown>;
}

function collectScreens(children: ReactNode): NavScreenConfig[] {
  const screens: NavScreenConfig[] = [];
  const walk = (nodes: ReactNode) => {
    Children.forEach(nodes, (child) => {
      if (!isValidElement(child)) return;
      const p = (child.props ?? {}) as Record<string, unknown>;
      if (typeof p.name === 'string' && (p.component || typeof p.children === 'function')) {
        screens.push({
          name: p.name,
          component: p.component as ComponentType<any> | undefined,
          children: typeof p.children === 'function' ? (p.children as (props: any) => ReactNode) : undefined,
          options: p.options as NavScreenConfig['options'],
          initialParams: p.initialParams as Record<string, unknown> | undefined,
        });
      } else if (p.children) {
        walk(p.children as ReactNode);
      }
    });
  };
  walk(children);
  return screens;
}

export function DrawerContentScrollView(props: { children?: ReactNode; style?: unknown; contentContainerStyle?: unknown }) {
  return React.createElement(
    ScrollView as unknown as ComponentType<any>,
    { testID: 'drawer-content-scroll-view', style: props.style, contentContainerStyle: props.contentContainerStyle },
    props.children,
  );
}

export function DrawerItem(props: {
  label: string | ((args: { focused: boolean; color: string }) => ReactNode);
  focused?: boolean;
  onPress?: () => void;
  activeTintColor?: string;
  inactiveTintColor?: string;
  testID?: string;
  style?: unknown;
}) {
  const color = props.focused ? (props.activeTintColor ?? '#007AFF') : (props.inactiveTintColor ?? '#1C1C1E');
  const content =
    typeof props.label === 'function'
      ? props.label({ focused: Boolean(props.focused), color })
      : React.createElement('Text', { style: { fontSize: 15, color, fontWeight: props.focused ? '600' : '400' } }, props.label);
  return React.createElement(
    'Pressable',
    {
      testID: props.testID,
      accessibilityRole: 'button',
      accessibilityLabel: typeof props.label === 'string' ? props.label : undefined,
      onPress: props.onPress,
      style: [{ paddingVertical: 12, paddingHorizontal: 16, borderRadius: 8 }, props.style],
    },
    content,
  );
}

export function DrawerItemList(props: {
  state: { index: number; routes: Array<{ key: string; name: string }> };
  navigation: { navigate: (name: string) => void; closeDrawer?: () => void };
  descriptors?: Record<string, { options?: { drawerLabel?: string; title?: string } }>;
}) {
  return React.createElement(
    'View',
    { testID: 'drawer-item-list' },
    props.state.routes.map((route, idx) => {
      const opts = props.descriptors?.[route.key]?.options ?? {};
      const label = opts.drawerLabel ?? opts.title ?? route.name;
      return React.createElement(DrawerItem, {
        key: route.key,
        testID: `drawer-item-${route.name}`,
        label,
        focused: idx === props.state.index,
        onPress: () => {
          props.navigation.navigate(route.name);
          props.navigation.closeDrawer?.();
        },
      });
    }),
  );
}

export function createDrawerNavigator() {
  const Screen: React.FC<NavScreenConfig> = () => null;
  const Group: React.FC<{ screenOptions?: Record<string, unknown>; children?: ReactNode }> = () => null;

  const Navigator: React.FC<{
    initialRouteName?: string;
    defaultStatus?: DrawerStatus;
    screenOptions?: Record<string, unknown>;
    drawerContent?: ComponentType<any>;
    children?: ReactNode;
  }> = (props) => {
    const screens = collectScreens(props.children);
    const initialIdx = Math.max(
      0,
      props.initialRouteName ? screens.findIndex((s) => s.name === props.initialRouteName) : 0,
    );
    const [activeIndex, setActiveIndex] = useState(initialIdx);
    const [drawerStatus, setDrawerStatus] = useState<DrawerStatus>(props.defaultStatus ?? 'closed');
    const [paramsMap, setParamsMap] = useState<Record<string, Record<string, unknown>>>({});
    const historyRef = useRef<number[]>([initialIdx]);

    const routes = screens.map((s, idx) => ({
      key: `${s.name}-${idx}`,
      name: s.name,
      params: { ...(s.initialParams ?? {}), ...(paramsMap[s.name] ?? {}) },
    }));
    const state = { index: activeIndex, routeNames: screens.map((s) => s.name), routes };

    const navigation = useMemo(
      () => ({
        navigate(name: string, params?: Record<string, unknown>) {
          const targetIdx = screens.findIndex((s) => s.name === name);
          if (targetIdx >= 0) {
            if (params) setParamsMap((prev) => ({ ...prev, [name]: { ...(prev[name] ?? {}), ...params } }));
            historyRef.current.push(targetIdx);
            setActiveIndex(targetIdx);
          }
        },
        jumpTo(name: string, params?: Record<string, unknown>) {
          this.navigate(name, params);
        },
        goBack() {
          if (historyRef.current.length > 1) {
            historyRef.current.pop();
            setActiveIndex(historyRef.current[historyRef.current.length - 1] ?? 0);
          }
        },
        openDrawer: () => setDrawerStatus('open'),
        closeDrawer: () => setDrawerStatus('closed'),
        toggleDrawer: () => setDrawerStatus((s) => (s === 'open' ? 'closed' : 'open')),
        setOptions: () => {},
        getState: () => state,
        canGoBack: () => historyRef.current.length > 1,
        addListener: () => () => {},
      }),
      [screens.map((s) => s.name).join('|'), activeIndex],
    );

    const descriptors: Record<string, { options: Record<string, unknown> }> = {};
    for (let i = 0; i < screens.length; i++) {
      const s = screens[i]!;
      const route = routes[i]!;
      const resolvedOpts =
        typeof s.options === 'function' ? s.options({ route, navigation }) : (s.options ?? {});
      descriptors[route.key] = { options: { ...(props.screenOptions ?? {}), ...resolvedOpts } };
    }

    const activeScreen = screens[activeIndex];
    const activeRoute = routes[activeIndex];
    const DrawerContent = props.drawerContent ?? ((p: any) =>
      React.createElement(DrawerContentScrollView, {}, React.createElement(DrawerItemList, p)));

    return React.createElement(
      DrawerStatusContext.Provider,
      { value: drawerStatus },
      React.createElement(
        'View',
        { testID: 'drawer-navigator', drawerStatus, style: { flex: 1, flexDirection: 'row' } },
        drawerStatus === 'open'
          ? React.createElement(
              'View',
              {
                testID: 'drawer-panel',
                style: { width: 260, backgroundColor: '#FFFFFF', borderRightWidth: 1, borderColor: '#E5E5EA' },
              },
              React.createElement(DrawerContent, { state, navigation, descriptors }),
            )
          : null,
        React.createElement(
          'View',
          { testID: 'drawer-content', style: { flex: 1 } },
          activeScreen && activeRoute
            ? activeScreen.component
              ? React.createElement(activeScreen.component, { navigation, route: activeRoute })
              : activeScreen.children?.({ navigation, route: activeRoute })
            : null,
        ),
      ),
    );
  };

  return { Navigator, Screen, Group };
}

export function createMaterialTopTabNavigator() {
  const Screen: React.FC<NavScreenConfig> = () => null;
  const Group: React.FC<{ screenOptions?: Record<string, unknown>; children?: ReactNode }> = () => null;

  const Navigator: React.FC<{
    initialRouteName?: string;
    screenOptions?: Record<string, unknown>;
    tabBar?: ComponentType<any>;
    children?: ReactNode;
  }> = (props) => {
    const screens = collectScreens(props.children);
    const initialIdx = Math.max(
      0,
      props.initialRouteName ? screens.findIndex((s) => s.name === props.initialRouteName) : 0,
    );
    const [activeIndex, setActiveIndex] = useState(initialIdx);
    const [paramsMap, setParamsMap] = useState<Record<string, Record<string, unknown>>>({});

    const routes = screens.map((s, idx) => ({
      key: `${s.name}-${idx}`,
      name: s.name,
      params: { ...(s.initialParams ?? {}), ...(paramsMap[s.name] ?? {}) },
    }));
    const state = { index: activeIndex, routeNames: screens.map((s) => s.name), routes };

    const navigation = useMemo(
      () => ({
        navigate(name: string, params?: Record<string, unknown>) {
          const targetIdx = screens.findIndex((s) => s.name === name);
          if (targetIdx >= 0) {
            if (params) setParamsMap((prev) => ({ ...prev, [name]: { ...(prev[name] ?? {}), ...params } }));
            setActiveIndex(targetIdx);
          }
        },
        jumpTo(name: string, params?: Record<string, unknown>) {
          this.navigate(name, params);
        },
        goBack() {
          setActiveIndex((idx) => Math.max(0, idx - 1));
        },
        setOptions: () => {},
        getState: () => state,
        addListener: () => () => {},
      }),
      [screens.map((s) => s.name).join('|'), activeIndex],
    );

    const activeScreen = screens[activeIndex];
    const activeRoute = routes[activeIndex];

    return React.createElement(
      'View',
      { testID: 'material-top-tab-navigator', style: { flex: 1, flexDirection: 'column' } },
      React.createElement(
        'View',
        {
          testID: 'material-top-tab-bar',
          style: {
            flexDirection: 'row',
            height: 48,
            backgroundColor: '#FFFFFF',
            borderBottomWidth: 1,
            borderColor: '#E5E5EA',
          },
        },
        screens.map((s, idx) => {
          const focused = idx === activeIndex;
          const opts = typeof s.options === 'function' ? s.options({ route: routes[idx], navigation }) : (s.options ?? {});
          const label = String((opts as { tabBarLabel?: string; title?: string }).tabBarLabel ?? (opts as { title?: string }).title ?? s.name);
          return React.createElement(
            'Pressable',
            {
              key: routes[idx]!.key,
              testID: `top-tab-${s.name}`,
              accessibilityRole: 'tab',
              accessibilityLabel: label,
              onPress: () => setActiveIndex(idx),
              style: {
                flex: 1,
                alignItems: 'center',
                justifyContent: 'center',
                borderBottomWidth: focused ? 2 : 0,
                borderColor: '#007AFF',
              },
            },
            React.createElement(
              'Text',
              { style: { fontSize: 14, fontWeight: focused ? '600' : '400', color: focused ? '#007AFF' : '#666666' } },
              label,
            ),
          );
        }),
      ),
      React.createElement(
        'View',
        { testID: 'material-top-tab-content', style: { flex: 1 } },
        activeScreen && activeRoute
          ? activeScreen.component
            ? React.createElement(activeScreen.component, { navigation, route: activeRoute })
            : activeScreen.children?.({ navigation, route: activeRoute })
          : null,
      ),
    );
  };

  return { Navigator, Screen, Group };
}

export const ReactNavigationDrawer = {
  createDrawerNavigator,
  DrawerContentScrollView,
  DrawerItemList,
  DrawerItem,
  useDrawerStatus,
  useDrawerProgress,
  DrawerStatusContext,
};

export const ReactNavigationMaterialTopTabs = {
  createMaterialTopTabNavigator,
};

// ============================================================================
// 4. @react-native-community/datetimepicker
// ============================================================================

export interface DateTimePickerEvent {
  type: 'set' | 'dismissed' | 'neutralButtonPressed';
  nativeEvent: {
    timestamp: number;
    utcOffset: number;
  };
}

export interface DateTimePickerProps {
  testID?: string;
  accessibilityLabel?: string;
  value: Date;
  mode?: 'date' | 'time' | 'datetime' | 'countdown';
  display?: 'default' | 'spinner' | 'compact' | 'inline' | 'calendar' | 'clock';
  minimumDate?: Date;
  maximumDate?: Date;
  minuteInterval?: number;
  is24Hour?: boolean;
  disabled?: boolean;
  onChange?: (event: DateTimePickerEvent, date?: Date) => void;
  style?: unknown;
}

function clampDate(date: Date, min?: Date, max?: Date): Date {
  let ts = date instanceof Date && Number.isFinite(date.getTime()) ? date.getTime() : Date.now();
  if (min instanceof Date && Number.isFinite(min.getTime()) && ts < min.getTime()) ts = min.getTime();
  if (max instanceof Date && Number.isFinite(max.getTime()) && ts > max.getTime()) ts = max.getTime();
  return new Date(ts);
}

function formatPickerDate(date: Date, mode: DateTimePickerProps['mode']): string {
  const iso = date.toISOString();
  if (mode === 'time') return iso.slice(11, 16);
  if (mode === 'datetime') return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
  return iso.slice(0, 10);
}

export const DateTimePicker: React.FC<DateTimePickerProps> = (props) => {
  const clamped = clampDate(props.value, props.minimumDate, props.maximumDate);
  const mode = props.mode ?? 'date';
  const formatted = formatPickerDate(clamped, mode);

  const handleSelectNext = () => {
    if (props.disabled) return;
    const stepMs = mode === 'time' ? (props.minuteInterval ?? 1) * 60_000 : 86_400_000;
    const next = clampDate(new Date(clamped.getTime() + stepMs), props.minimumDate, props.maximumDate);
    props.onChange?.(
      {
        type: 'set',
        nativeEvent: {
          timestamp: next.getTime(),
          utcOffset: -next.getTimezoneOffset(),
        },
      },
      next,
    );
  };

  return React.createElement(
    'Pressable',
    {
      testID: props.testID ?? 'rnc-datetimepicker',
      accessibilityRole: 'adjustable',
      accessibilityLabel: props.accessibilityLabel ?? `${mode} picker ${formatted}`,
      disabled: props.disabled,
      pickerMode: mode,
      pickerDisplay: props.display ?? 'default',
      pickerValue: clamped.getTime(),
      onPress: handleSelectNext,
      style: [
        {
          paddingVertical: 8,
          paddingHorizontal: 12,
          borderRadius: 8,
          backgroundColor: '#F2F2F7',
          alignSelf: 'flex-start',
        },
        props.style,
      ],
    },
    React.createElement('Text', { style: { fontSize: 16, color: '#007AFF', fontWeight: '500' } }, formatted),
  );
};
DateTimePicker.displayName = 'DateTimePicker';

export const DateTimePickerAndroid = {
  open(params: DateTimePickerProps): void {
    const clamped = clampDate(params.value, params.minimumDate, params.maximumDate);
    params.onChange?.(
      {
        type: 'set',
        nativeEvent: { timestamp: clamped.getTime(), utcOffset: -clamped.getTimezoneOffset() },
      },
      clamped,
    );
  },
  dismiss(_mode?: string): Promise<boolean> {
    return Promise.resolve(true);
  },
};

export const RNDateTimePickerModule = {
  DateTimePicker,
  DateTimePickerAndroid,
};

// ============================================================================
// 5. react-native-keyboard-controller
// ============================================================================

export interface KeyboardHandlerEvent {
  height: number;
  progress: number;
  duration: number;
  target: number;
}

export interface KeyboardHandlerCallbacks {
  onStart?: (e: KeyboardHandlerEvent) => void;
  onMove?: (e: KeyboardHandlerEvent) => void;
  onInteractive?: (e: KeyboardHandlerEvent) => void;
  onEnd?: (e: KeyboardHandlerEvent) => void;
}

const KeyboardControllerContext = createContext<{ enabled: boolean }>({ enabled: false });

export const KeyboardProvider: React.FC<{
  enabled?: boolean;
  statusBarTranslucent?: boolean;
  navigationBarTranslucent?: boolean;
  children?: ReactNode;
}> = (props) =>
  React.createElement(
    KeyboardControllerContext.Provider,
    { value: { enabled: props.enabled !== false } },
    props.children,
  );

export function useKeyboardHandler(
  handlers: KeyboardHandlerCallbacks,
  deps: readonly unknown[] = [],
): void {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    return globalVirtualKeyboardController.subscribe(
      (event: KeyboardEventName, payload: KeyboardEventPayload) => {
        const isShowing = event === 'keyboardWillShow' || event === 'keyboardDidShow';
        const height = isShowing ? payload.endCoordinates.height : 0;
        const progress = isShowing ? 1 : 0;
        const evt: KeyboardHandlerEvent = {
          height,
          progress,
          duration: payload.duration,
          target: 0,
        };
        if (event === 'keyboardWillShow' || event === 'keyboardWillHide') {
          handlersRef.current.onStart?.(evt);
          handlersRef.current.onMove?.(evt);
        } else {
          handlersRef.current.onEnd?.(evt);
        }
      },
    );
  }, deps);
}

export function useReanimatedKeyboardAnimation(): {
  height: SharedValue<number>;
  progress: SharedValue<number>;
} {
  const initialState = globalVirtualKeyboardController.getState();
  const heightRef = useRef<SharedValue<number> | null>(null);
  const progressRef = useRef<SharedValue<number> | null>(null);
  if (!heightRef.current) heightRef.current = makeMutable(initialState.visible ? -initialState.height : 0);
  if (!progressRef.current) progressRef.current = makeMutable(initialState.visible ? 1 : 0);

  useEffect(() => {
    return globalVirtualKeyboardController.subscribe((event, payload) => {
      const showing = event === 'keyboardWillShow' || event === 'keyboardDidShow';
      if (heightRef.current) heightRef.current.value = showing ? -payload.endCoordinates.height : 0;
      if (progressRef.current) progressRef.current.value = showing ? 1 : 0;
    });
  }, []);

  return { height: heightRef.current, progress: progressRef.current };
}

export const KeyboardAvoidingView = RNKeyboardAvoidingView;

export const KeyboardAwareScrollView = forwardRef<unknown, Record<string, unknown>>(
  function KeyboardAwareScrollView(props, ref) {
    const { bottomOffset = 0, enabled = true, ...rest } = props;
    return React.createElement(ScrollView as unknown as ComponentType<any>, {
      ...rest,
      ref,
      keyboardAvoiding: {
        behavior: 'padding',
        enabled: enabled !== false,
        keyboardVerticalOffset: Number(bottomOffset) || 0,
      },
    });
  },
);

export const KeyboardStickyView: React.FC<{ offset?: { closed?: number; opened?: number }; style?: unknown; children?: ReactNode }> = (props) =>
  React.createElement('View', { testID: 'keyboard-sticky-view', style: props.style }, props.children);

export const KeyboardToolbar: React.FC<{ children?: ReactNode }> = (props) =>
  React.createElement('View', { testID: 'keyboard-toolbar' }, props.children);

export const AndroidSoftInputModes = {
  SOFT_INPUT_ADJUST_NOTHING: 48,
  SOFT_INPUT_ADJUST_PAN: 32,
  SOFT_INPUT_ADJUST_RESIZE: 16,
  SOFT_INPUT_ADJUST_UNSPECIFIED: 0,
} as const;

export const KeyboardController = {
  dismiss: async (_options?: { keepFocus?: boolean; animated?: boolean }) => {
    globalVirtualKeyboardController.dismiss();
  },
  setFocusTo: (_direction: 'prev' | 'next' | 'current') => {},
  setInputMode: (_mode: number) => {},
  setDefaultMode: () => {},
  preload: () => {},
  isVisible: () => globalVirtualKeyboardController.isVisible(),
  state: () => globalVirtualKeyboardController.getState(),
};

export const KeyboardEvents = {
  addListener(event: KeyboardEventName, cb: (e: { height: number; duration: number; timestamp: number }) => void) {
    const unsub = globalVirtualKeyboardController.subscribe((ev, payload) => {
      if (ev === event) {
        cb({
          height: payload.endCoordinates.height,
          duration: payload.duration,
          timestamp: Date.now(),
        });
      }
    });
    return { remove: unsub };
  },
};

export const RNKeyboardControllerModule = {
  KeyboardProvider,
  KeyboardAvoidingView,
  KeyboardAwareScrollView,
  KeyboardStickyView,
  KeyboardToolbar,
  useKeyboardHandler,
  useReanimatedKeyboardAnimation,
  KeyboardController,
  KeyboardEvents,
  AndroidSoftInputModes,
};

// ============================================================================
// 6. react-native-video (Deterministic Timeline Video Player)
// ============================================================================

export interface RNVideoSource {
  uri?: string;
  type?: string;
  headers?: Record<string, string>;
  startPosition?: number;
  duration?: number;
}

export interface RNVideoLoadData {
  duration: number;
  currentTime: number;
  naturalSize: { width: number; height: number; orientation: 'landscape' | 'portrait' };
  canPlayFastForward: boolean;
  canPlayReverse: boolean;
  canPlaySlowForward: boolean;
  canPlaySlowReverse: boolean;
  canStepBackward: boolean;
  canStepForward: boolean;
}

export interface RNVideoProgressData {
  currentTime: number;
  playableDuration: number;
  seekableDuration: number;
}

export interface RNVideoProps {
  testID?: string;
  accessibilityLabel?: string;
  source?: RNVideoSource | number;
  paused?: boolean;
  muted?: boolean;
  volume?: number;
  rate?: number;
  repeat?: boolean;
  resizeMode?: 'none' | 'contain' | 'cover' | 'stretch';
  poster?: string;
  durationHint?: number;
  progressUpdateInterval?: number;
  onLoadStart?: () => void;
  onLoad?: (data: RNVideoLoadData) => void;
  onProgress?: (data: RNVideoProgressData) => void;
  onEnd?: () => void;
  onError?: (err: { error: { errorString: string } }) => void;
  onBuffer?: (data: { isBuffering: boolean }) => void;
  onSeek?: (data: { currentTime: number; seekTime: number }) => void;
  onPlaybackStateChanged?: (data: { isPlaying: boolean; isSeeking: boolean }) => void;
  style?: unknown;
}

export interface RNVideoRef {
  seek(time: number, tolerance?: number): void;
  pause(): void;
  resume(): void;
  setVolume(volume: number): void;
  setFullScreen(fullScreen: boolean): void;
  presentFullscreenPlayer(): void;
  dismissFullscreenPlayer(): void;
  /** Deterministic timeline advance for headless testing & QA playback verification. */
  advanceTime(deltaSeconds: number): RNVideoProgressData;
  getPlaybackState(): {
    currentTime: number;
    duration: number;
    paused: boolean;
    muted: boolean;
    volume: number;
    rate: number;
    ended: boolean;
    loaded: boolean;
  };
}

export const Video = forwardRef<RNVideoRef, RNVideoProps>(function Video(props, ref) {
  const srcObj = props.source && typeof props.source === 'object' ? props.source : undefined;
  const duration =
    typeof props.durationHint === 'number' && props.durationHint > 0
      ? props.durationHint
      : typeof srcObj?.duration === 'number' && srcObj.duration > 0
        ? srcObj.duration
        : 60;
  const startTime = typeof srcObj?.startPosition === 'number' ? srcObj.startPosition / 1000 : 0;

  const [pausedState, setPausedState] = useState<boolean>(Boolean(props.paused));
  const [volumeState, setVolumeState] = useState<number>(props.volume ?? 1);
  const [currentTime, setCurrentTime] = useState<number>(startTime);
  const [ended, setEnded] = useState<boolean>(false);
  const [loaded, setLoaded] = useState<boolean>(false);

  const effectivePaused = props.paused !== undefined ? Boolean(props.paused) : pausedState;
  const effectiveMuted = Boolean(props.muted);
  const effectiveRate = typeof props.rate === 'number' ? props.rate : 1;

  const stateRef = useRef({
    currentTime,
    duration,
    paused: effectivePaused,
    muted: effectiveMuted,
    volume: volumeState,
    rate: effectiveRate,
    ended,
    loaded,
  });
  stateRef.current = {
    currentTime,
    duration,
    paused: effectivePaused,
    muted: effectiveMuted,
    volume: volumeState,
    rate: effectiveRate,
    ended,
    loaded,
  };

  const cbRef = useRef(props);
  cbRef.current = props;

  const srcKey = typeof props.source === 'number' ? String(props.source) : (srcObj?.uri ?? 'empty');

  useEffect(() => {
    cbRef.current.onLoadStart?.();
    setLoaded(true);
    setEnded(false);
    setCurrentTime(startTime);
    stateRef.current.loaded = true;
    stateRef.current.currentTime = startTime;
    cbRef.current.onLoad?.({
      duration,
      currentTime: startTime,
      naturalSize: { width: 1920, height: 1080, orientation: 'landscape' },
      canPlayFastForward: true,
      canPlayReverse: true,
      canPlaySlowForward: true,
      canPlaySlowReverse: true,
      canStepBackward: true,
      canStepForward: true,
    });
    cbRef.current.onPlaybackStateChanged?.({ isPlaying: !effectivePaused, isSeeking: false });
  }, [srcKey, duration]);

  useImperativeHandle(
    ref,
    () => ({
      seek(time: number) {
        const clamped = Math.max(0, Math.min(stateRef.current.duration, Number(time) || 0));
        const prev = stateRef.current.currentTime;
        stateRef.current.currentTime = clamped;
        stateRef.current.ended = false;
        setCurrentTime(clamped);
        setEnded(false);
        cbRef.current.onSeek?.({ currentTime: prev, seekTime: clamped });
        cbRef.current.onProgress?.({
          currentTime: clamped,
          playableDuration: stateRef.current.duration,
          seekableDuration: stateRef.current.duration,
        });
      },
      pause() {
        stateRef.current.paused = true;
        setPausedState(true);
        cbRef.current.onPlaybackStateChanged?.({ isPlaying: false, isSeeking: false });
      },
      resume() {
        stateRef.current.paused = false;
        setPausedState(false);
        cbRef.current.onPlaybackStateChanged?.({ isPlaying: true, isSeeking: false });
      },
      setVolume(v: number) {
        const clamped = Math.max(0, Math.min(1, Number(v) || 0));
        stateRef.current.volume = clamped;
        setVolumeState(clamped);
      },
      setFullScreen(_full: boolean) {},
      presentFullscreenPlayer() {},
      dismissFullscreenPlayer() {},
      advanceTime(deltaSeconds: number) {
        const dur = stateRef.current.duration;
        if (!stateRef.current.paused && deltaSeconds > 0) {
          let next = stateRef.current.currentTime + deltaSeconds * stateRef.current.rate;
          if (next >= dur) {
            if (cbRef.current.repeat) {
              next = next % Math.max(0.001, dur);
              stateRef.current.currentTime = next;
              stateRef.current.ended = false;
              setCurrentTime(next);
              setEnded(false);
              cbRef.current.onEnd?.();
            } else {
              next = dur;
              stateRef.current.currentTime = dur;
              stateRef.current.ended = true;
              setCurrentTime(dur);
              setEnded(true);
              const progressData: RNVideoProgressData = {
                currentTime: dur,
                playableDuration: dur,
                seekableDuration: dur,
              };
              cbRef.current.onProgress?.(progressData);
              cbRef.current.onEnd?.();
              return progressData;
            }
          } else {
            stateRef.current.currentTime = Math.max(0, next);
            setCurrentTime(stateRef.current.currentTime);
          }
        }
        const progressData: RNVideoProgressData = {
          currentTime: stateRef.current.currentTime,
          playableDuration: dur,
          seekableDuration: dur,
        };
        cbRef.current.onProgress?.(progressData);
        return progressData;
      },
      getPlaybackState() {
        return { ...stateRef.current };
      },
    }),
    [],
  );

  return React.createElement(
    'View',
    {
      testID: props.testID ?? 'rn-video',
      accessibilityRole: 'image',
      accessibilityLabel: props.accessibilityLabel ?? 'Video player',
      videoSource: props.source,
      videoState: stateRef.current,
      style: [{ backgroundColor: '#000000', overflow: 'hidden' }, props.style],
    },
    props.poster
      ? React.createElement('Image', {
          source: { uri: props.poster },
          resizeMode: props.resizeMode === 'none' ? 'contain' : (props.resizeMode ?? 'contain'),
          style: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
        })
      : null,
  );
});
Video.displayName = 'Video';

export const ResizeMode = {
  CONTAIN: 'contain',
  COVER: 'cover',
  STRETCH: 'stretch',
  NONE: 'none',
} as const;

export const RNVideoModule = {
  Video,
  ResizeMode,
};

export default {
  GorhomBottomSheet,
  PagerView,
  ReactNavigationDrawer,
  ReactNavigationMaterialTopTabs,
  RNDateTimePickerModule,
  RNKeyboardControllerModule,
  RNVideoModule,
};
