/**
 * Clean-room Android Activity & Jetpack Compose Lifecycle Engine:
 * - Cold start (`Application.onCreate` -> `Activity.onCreate` -> `onStart` -> `onResume`)
 * - Foreground / background transitions (`onPause` -> `onStop` -> `onSaveInstanceState`,
 *   `onRestart` -> `onStart` -> `onResume`)
 * - Configuration changes (dark theme / orientation / screenSize / fontScale / locale):
 *   dispatches `onConfigurationChanged` if handled by `android:configChanges`, otherwise
 *   recreates the Activity while preserving `savedInstanceState`, `ViewModelStore`, and
 *   Compose `rememberSaveable` registry!
 * - Edge-to-Edge & WindowInsets calculator (SDK >= 35 default, status bar, nav bar,
 *   display cutout, animated IME inset)
 * - Predictive Back dispatcher (priority + LIFO registration order; unhandled Back sends
 *   task to background/home).
 */

// ---------------------------------------------------------------------------
// 1. Edge-to-Edge & WindowInsets Calculator
// ---------------------------------------------------------------------------

export interface WindowInsetsRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface WindowInsetsOptions {
  /** Target/running Android SDK level. SDK >= 35 enforces edge-to-edge by default. */
  sdkInt?: number;
  /** Explicit `enableEdgeToEdge()` opt-in for SDK < 35. */
  edgeToEdgeRequested?: boolean;
  orientation?: 'portrait' | 'landscape';
  navigationMode?: 'gesture' | 'threeButton';
  statusBarHeightDp?: number;
  navBarHeightDp?: number;
  displayCutout?: Partial<WindowInsetsRect>;
  /** Full IME (software keyboard) height in dp when open. */
  imeTargetHeightDp?: number;
  /** Animated IME visibility progress in `[0, 1]`. */
  imeAnimationProgress?: number;
}

export interface AndroidWindowInsets {
  sdkInt: number;
  edgeToEdgeEnabled: boolean;
  statusBars: WindowInsetsRect;
  navigationBars: WindowInsetsRect;
  displayCutout: WindowInsetsRect;
  ime: WindowInsetsRect & { visible: boolean; animationFraction: number };
  systemBars: WindowInsetsRect;
  safeDrawing: WindowInsetsRect;
  /** Insets reported to the Compose window root (full safeDrawing when edge-to-edge, else IME-only). */
  windowContentInsets: WindowInsetsRect;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function maxInsets(...rects: WindowInsetsRect[]): WindowInsetsRect {
  let top = 0;
  let bottom = 0;
  let left = 0;
  let right = 0;
  for (const r of rects) {
    if (r.top > top) top = r.top;
    if (r.bottom > bottom) bottom = r.bottom;
    if (r.left > left) left = r.left;
    if (r.right > right) right = r.right;
  }
  return { top, bottom, left, right };
}

/**
 * Computes Android system bar, display cutout, animated IME, and safe-drawing WindowInsets
 * honoring Android 15 (SDK 35+) default edge-to-edge enforcement.
 */
export function computeAndroidWindowInsets(options: WindowInsetsOptions = {}): AndroidWindowInsets {
  const sdkInt = options.sdkInt ?? 35;
  const edgeToEdgeEnabled = sdkInt >= 35 || Boolean(options.edgeToEdgeRequested);
  const orientation = options.orientation ?? 'portrait';
  const navMode = options.navigationMode ?? 'gesture';

  const statusBarHeight = options.statusBarHeightDp ?? 24;
  const defaultNavHeight = navMode === 'gesture' ? 24 : 48;
  const navBarSize = options.navBarHeightDp ?? defaultNavHeight;

  const statusBars: WindowInsetsRect = {
    top: statusBarHeight,
    bottom: 0,
    left: 0,
    right: 0,
  };

  // In landscape 3-button mode, navigation bar sits on the right edge; gesture pill stays at bottom.
  const navigationBars: WindowInsetsRect =
    orientation === 'landscape' && navMode === 'threeButton'
      ? { top: 0, bottom: 0, left: 0, right: navBarSize }
      : { top: 0, bottom: navBarSize, left: 0, right: 0 };

  const displayCutout: WindowInsetsRect = {
    top: options.displayCutout?.top ?? (orientation === 'portrait' ? statusBarHeight : 0),
    bottom: options.displayCutout?.bottom ?? 0,
    left: options.displayCutout?.left ?? (orientation === 'landscape' ? 32 : 0),
    right: options.displayCutout?.right ?? 0,
  };

  const imeFraction = clamp01(options.imeAnimationProgress ?? (options.imeTargetHeightDp ? 1 : 0));
  const imeHeight = Math.round((options.imeTargetHeightDp ?? 0) * imeFraction);
  const ime = {
    top: 0,
    bottom: imeHeight,
    left: 0,
    right: 0,
    visible: imeHeight > 0,
    animationFraction: imeFraction,
  };

  const systemBars = maxInsets(statusBars, navigationBars);
  const safeDrawing = maxInsets(systemBars, displayCutout, ime);
  const windowContentInsets: WindowInsetsRect = edgeToEdgeEnabled
    ? safeDrawing
    : { top: 0, bottom: ime.bottom, left: 0, right: 0 };

  return {
    sdkInt,
    edgeToEdgeEnabled,
    statusBars,
    navigationBars,
    displayCutout,
    ime,
    systemBars,
    safeDrawing,
    windowContentInsets,
  };
}

// ---------------------------------------------------------------------------
// 2. Predictive Back Dispatcher
// ---------------------------------------------------------------------------

export interface PredictiveBackEvent {
  touchX: number;
  touchY: number;
  /** Back gesture progress in `[0, 1]`. */
  progress: number;
  swipeEdge: 'left' | 'right';
}

export interface PredictiveBackCallback {
  id: string;
  /** Higher priority runs first (default: `0`). Ties break by LIFO registration order. */
  priority?: number;
  enabled?: boolean;
  onBackStarted?: (event: PredictiveBackEvent) => void;
  onBackProgressed?: (event: PredictiveBackEvent) => void;
  onBackCancelled?: () => void;
  /** Return `false` to explicitly decline handling and let the next callback or OS handle it. */
  onBackInvoked: () => boolean | void;
}

export interface PredictiveBackDispatchResult {
  handledByApp: boolean;
  handledById: string | null;
  sentToBackground: boolean;
}

interface RegisteredBackEntry {
  callback: PredictiveBackCallback;
  priority: number;
  registrationOrder: number;
}

/**
 * Android Predictive Back dispatcher honoring callback priority and LIFO registration
 * order. When no enabled callback handles the Back invocation, delegates to the
 * unhandled fallback (sending the task to background/home).
 */
export class PredictiveBackDispatcher {
  private readonly entries: RegisteredBackEntry[] = [];
  private nextOrder = 0;
  private activeGestureEntry: RegisteredBackEntry | null = null;
  private onUnhandledBack: (() => void) | null;

  constructor(onUnhandledBack?: () => void) {
    this.onUnhandledBack = onUnhandledBack ?? null;
  }

  setUnhandledBackHandler(handler: (() => void) | null): void {
    this.onUnhandledBack = handler;
  }

  register(callback: PredictiveBackCallback): () => void {
    const entry: RegisteredBackEntry = {
      callback: {
        ...callback,
        enabled: callback.enabled ?? true,
      },
      priority: callback.priority ?? 0,
      registrationOrder: this.nextOrder++,
    };
    this.entries.push(entry);
    return () => {
      const idx = this.entries.indexOf(entry);
      if (idx === -1) return;
      if (this.activeGestureEntry === entry) {
        this.activeGestureEntry = null;
      }
      this.entries.splice(idx, 1);
    };
  }

  unregister(id: string): boolean {
    const idx = this.entries.findIndex((e) => e.callback.id === id);
    if (idx === -1) return false;
    if (this.activeGestureEntry === this.entries[idx]) {
      this.activeGestureEntry = null;
    }
    this.entries.splice(idx, 1);
    return true;
  }

  setEnabled(id: string, enabled: boolean): boolean {
    const entry = this.entries.find((e) => e.callback.id === id);
    if (!entry) return false;
    entry.callback.enabled = enabled;
    return true;
  }

  private getOrderedEnabledEntries(): RegisteredBackEntry[] {
    return this.entries
      .filter((e) => e.callback.enabled !== false)
      .sort((a, b) => {
        if (b.priority !== a.priority) return b.priority - a.priority;
        return b.registrationOrder - a.registrationOrder;
      });
  }

  startBackGesture(event: PredictiveBackEvent): string | null {
    const ordered = this.getOrderedEnabledEntries();
    const top = ordered[0] ?? null;
    this.activeGestureEntry = top;
    if (top) {
      top.callback.onBackStarted?.(event);
      return top.callback.id;
    }
    return null;
  }

  progressBackGesture(event: PredictiveBackEvent): void {
    this.activeGestureEntry?.callback.onBackProgressed?.(event);
  }

  cancelBackGesture(): void {
    const active = this.activeGestureEntry;
    this.activeGestureEntry = null;
    active?.callback.onBackCancelled?.();
  }

  /**
   * Commits an in-progress predictive back gesture or dispatches an immediate back press.
   * If unhandled by any enabled app callback, sends the task to background/home.
   */
  dispatchBack(): PredictiveBackDispatchResult {
    const active = this.activeGestureEntry;
    this.activeGestureEntry = null;

    if (active && active.callback.enabled !== false) {
      const outcome = active.callback.onBackInvoked();
      if (outcome !== false) {
        return {
          handledByApp: true,
          handledById: active.callback.id,
          sentToBackground: false,
        };
      }
    }

    const ordered = this.getOrderedEnabledEntries();
    for (const entry of ordered) {
      if (entry === active) continue;
      const outcome = entry.callback.onBackInvoked();
      if (outcome !== false) {
        return {
          handledByApp: true,
          handledById: entry.callback.id,
          sentToBackground: false,
        };
      }
    }

    this.onUnhandledBack?.();
    return {
      handledByApp: false,
      handledById: null,
      sentToBackground: true,
    };
  }
}

// ---------------------------------------------------------------------------
// 3. ViewModelStore & Compose `rememberSaveable` Registry
// ---------------------------------------------------------------------------

export interface AndroidViewModel {
  onCleared?: () => void;
  [key: string]: unknown;
}

export class AndroidViewModelStore {
  private readonly models = new Map<string, AndroidViewModel>();
  private readonly clearedKeys: string[] = [];

  getOrCreate<T extends AndroidViewModel>(key: string, factory: () => T): T {
    const existing = this.models.get(key);
    if (existing) return existing as T;
    const created = factory();
    this.models.set(key, created);
    return created;
  }

  get<T extends AndroidViewModel>(key: string): T | null {
    return (this.models.get(key) as T | undefined) ?? null;
  }

  has(key: string): boolean {
    return this.models.has(key);
  }

  keys(): string[] {
    return Array.from(this.models.keys());
  }

  getClearedKeys(): string[] {
    return [...this.clearedKeys];
  }

  clear(): void {
    for (const [key, vm] of this.models.entries()) {
      vm.onCleared?.();
      this.clearedKeys.push(key);
    }
    this.models.clear();
  }
}

export class AndroidSaveableStateRegistry {
  private readonly providers = new Map<string, () => unknown>();
  private restoredValues: Record<string, unknown> = {};

  registerProvider(key: string, valueProvider: () => unknown): () => void {
    this.providers.set(key, valueProvider);
    return () => {
      if (this.providers.get(key) === valueProvider) {
        this.providers.delete(key);
      }
    };
  }

  consumeRestored<T = unknown>(key: string): T | undefined {
    if (!(key in this.restoredValues)) return undefined;
    const value = this.restoredValues[key] as T;
    delete this.restoredValues[key];
    return value;
  }

  peekRestored<T = unknown>(key: string): T | undefined {
    return this.restoredValues[key] as T | undefined;
  }

  performSave(): Record<string, unknown> {
    const saved: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(this.restoredValues)) {
      saved[key] = JSON.parse(JSON.stringify(val));
    }
    for (const [key, provider] of this.providers.entries()) {
      const value = provider();
      if (value !== undefined) {
        saved[key] = JSON.parse(JSON.stringify(value));
      }
    }
    return saved;
  }

  restoreFrom(bundle: Record<string, unknown>): void {
    this.restoredValues = JSON.parse(JSON.stringify(bundle)) as Record<string, unknown>;
    this.providers.clear();
  }
}

// ---------------------------------------------------------------------------
// 4. AndroidActivityLifecycle State Machine
// ---------------------------------------------------------------------------

export type AndroidLifecycleState =
  | 'INITIALIZED'
  | 'CREATED'
  | 'STARTED'
  | 'RESUMED'
  | 'PAUSED'
  | 'STOPPED'
  | 'DESTROYED';

export type AndroidConfigChangeFlag =
  | 'uiMode'
  | 'orientation'
  | 'screenSize'
  | 'screenLayout'
  | 'fontScale'
  | 'locale'
  | 'keyboardHidden'
  | 'smallestScreenSize';

export interface AndroidConfiguration {
  uiMode: 'light' | 'dark';
  orientation: 'portrait' | 'landscape';
  fontScale: number;
  locale: string;
  screenWidthDp: number;
  screenHeightDp: number;
  sdkInt: number;
}

export interface AndroidLifecycleEvent {
  target: 'Application' | 'Activity';
  callback:
    | 'onCreate'
    | 'onStart'
    | 'onResume'
    | 'onPause'
    | 'onStop'
    | 'onSaveInstanceState'
    | 'onRestart'
    | 'onDestroy'
    | 'onConfigurationChanged';
  instanceId: number;
  detail?: Record<string, unknown>;
}

export interface AndroidActivityLifecycleOptions {
  activityName: string;
  configChanges?: readonly string[];
  initialConfiguration?: Partial<AndroidConfiguration>;
  edgeToEdgeRequested?: boolean;
  onSaveInstanceState?: (bundle: Record<string, unknown>) => void;
  onRestoreInstanceState?: (bundle: Record<string, unknown>, instanceId: number) => void;
}

export interface ConfigurationChangeResult {
  recreated: boolean;
  changedFlags: AndroidConfigChangeFlag[];
  instanceId: number;
  configuration: AndroidConfiguration;
  restoredBundle: Record<string, unknown> | null;
}

const SAVEABLE_BUNDLE_KEY = '__openpeach_rememberSaveable__';

export class AndroidActivityLifecycle {
  readonly activityName: string;
  readonly viewModelStore = new AndroidViewModelStore();
  readonly rememberSaveable = new AndroidSaveableStateRegistry();
  readonly predictiveBack: PredictiveBackDispatcher;

  private readonly configChangesHandled: Set<string>;
  private readonly onSaveHook?: (bundle: Record<string, unknown>) => void;
  private readonly onRestoreHook?: (bundle: Record<string, unknown>, instanceId: number) => void;
  private readonly edgeToEdgeRequested: boolean;

  private applicationCreated = false;
  private instanceId = 0;
  private state: AndroidLifecycleState = 'INITIALIZED';
  private taskInBackground = false;
  private configuration: AndroidConfiguration;
  private savedInstanceState: Record<string, unknown> | null = null;
  private readonly events: AndroidLifecycleEvent[] = [];

  constructor(options: AndroidActivityLifecycleOptions) {
    this.activityName = options.activityName;
    this.configChangesHandled = new Set(options.configChanges ?? []);
    this.onSaveHook = options.onSaveInstanceState;
    this.onRestoreHook = options.onRestoreInstanceState;
    this.edgeToEdgeRequested = Boolean(options.edgeToEdgeRequested);
    this.configuration = {
      uiMode: options.initialConfiguration?.uiMode ?? 'light',
      orientation: options.initialConfiguration?.orientation ?? 'portrait',
      fontScale: options.initialConfiguration?.fontScale ?? 1.0,
      locale: options.initialConfiguration?.locale ?? 'en-US',
      screenWidthDp: options.initialConfiguration?.screenWidthDp ?? 412,
      screenHeightDp: options.initialConfiguration?.screenHeightDp ?? 915,
      sdkInt: options.initialConfiguration?.sdkInt ?? 35,
    };

    this.predictiveBack = new PredictiveBackDispatcher(() => {
      if (this.state === 'RESUMED' || this.state === 'STARTED') {
        this.moveToBackground();
      }
      this.taskInBackground = true;
    });
  }

  private emit(
    target: 'Application' | 'Activity',
    callback: AndroidLifecycleEvent['callback'],
    detail?: Record<string, unknown>,
  ): void {
    this.events.push({
      target,
      callback,
      instanceId: target === 'Application' ? 0 : this.instanceId,
      ...(detail ? { detail } : {}),
    });
  }

  getState(): AndroidLifecycleState {
    return this.state;
  }

  getInstanceId(): number {
    return this.instanceId;
  }

  isApplicationCreated(): boolean {
    return this.applicationCreated;
  }

  isTaskInBackground(): boolean {
    return this.taskInBackground;
  }

  getConfiguration(): AndroidConfiguration {
    return { ...this.configuration };
  }

  getSavedInstanceState(): Record<string, unknown> | null {
    return this.savedInstanceState
      ? (JSON.parse(JSON.stringify(this.savedInstanceState)) as Record<string, unknown>)
      : null;
  }

  getEvents(): AndroidLifecycleEvent[] {
    return [...this.events];
  }

  clearEvents(): void {
    this.events.length = 0;
  }

  getWindowInsets(overrides: Partial<WindowInsetsOptions> = {}): AndroidWindowInsets {
    return computeAndroidWindowInsets({
      sdkInt: this.configuration.sdkInt,
      edgeToEdgeRequested: this.edgeToEdgeRequested,
      orientation: this.configuration.orientation,
      ...overrides,
    });
  }

  /**
   * Cold start: `Application.onCreate` (once) -> `Activity.onCreate(null)` -> `onStart` -> `onResume`.
   */
  coldStart(): void {
    if (!this.applicationCreated) {
      this.applicationCreated = true;
      this.emit('Application', 'onCreate');
    }
    this.instanceId += 1;
    this.taskInBackground = false;
    this.savedInstanceState = null;

    this.state = 'CREATED';
    this.emit('Activity', 'onCreate', { hasSavedInstanceState: false });
    this.state = 'STARTED';
    this.emit('Activity', 'onStart');
    this.state = 'RESUMED';
    this.emit('Activity', 'onResume');
  }

  private performSaveInstanceState(): Record<string, unknown> {
    const bundle: Record<string, unknown> = {};
    this.onSaveHook?.(bundle);
    const saveableSnapshot = this.rememberSaveable.performSave();
    if (Object.keys(saveableSnapshot).length > 0) {
      bundle[SAVEABLE_BUNDLE_KEY] = saveableSnapshot;
    }
    this.savedInstanceState = JSON.parse(JSON.stringify(bundle)) as Record<string, unknown>;
    this.emit('Activity', 'onSaveInstanceState', {
      keys: Object.keys(bundle).sort((a, b) => a.localeCompare(b)),
    });
    return this.savedInstanceState;
  }

  /**
   * Leaves foreground: `onPause` -> `onStop` -> `onSaveInstanceState`.
   */
  moveToBackground(): Record<string, unknown> {
    if (this.state === 'RESUMED') {
      this.state = 'PAUSED';
      this.emit('Activity', 'onPause');
    }
    if (this.state === 'PAUSED' || this.state === 'STARTED') {
      this.state = 'STOPPED';
      this.emit('Activity', 'onStop');
    }
    this.taskInBackground = true;
    return this.performSaveInstanceState();
  }

  /**
   * Returns from stopped background state: `onRestart` -> `onStart` -> `onResume`.
   */
  returnToForeground(): void {
    if (this.state === 'STOPPED') {
      this.emit('Activity', 'onRestart');
      this.state = 'STARTED';
      this.emit('Activity', 'onStart');
      this.state = 'RESUMED';
      this.emit('Activity', 'onResume');
      this.taskInBackground = false;
    } else if (this.state === 'PAUSED' || this.state === 'STARTED') {
      this.state = 'RESUMED';
      this.emit('Activity', 'onResume');
      this.taskInBackground = false;
    } else if (this.state === 'INITIALIZED' || this.state === 'DESTROYED') {
      this.coldStart();
    }
  }

  /**
   * Applies a runtime configuration change (dark theme `uiMode`, `orientation`,
   * `screenSize`, `fontScale`, `locale`).
   * - If all changed flags are listed in manifest `android:configChanges`, dispatches
   *   `onConfigurationChanged` while preserving the Activity instance.
   * - Otherwise destroys and recreates the Activity while preserving `savedInstanceState`,
   *   `ViewModelStore`, and Compose `rememberSaveable` state!
   */
  applyConfigurationChange(patch: Partial<AndroidConfiguration>): ConfigurationChangeResult {
    const changedFlags: AndroidConfigChangeFlag[] = [];
    if (patch.uiMode !== undefined && patch.uiMode !== this.configuration.uiMode) {
      changedFlags.push('uiMode');
    }
    if (patch.orientation !== undefined && patch.orientation !== this.configuration.orientation) {
      changedFlags.push('orientation');
    }
    if (
      (patch.screenWidthDp !== undefined && patch.screenWidthDp !== this.configuration.screenWidthDp) ||
      (patch.screenHeightDp !== undefined && patch.screenHeightDp !== this.configuration.screenHeightDp)
    ) {
      changedFlags.push('screenSize');
    }
    if (patch.fontScale !== undefined && patch.fontScale !== this.configuration.fontScale) {
      changedFlags.push('fontScale');
    }
    if (patch.locale !== undefined && patch.locale !== this.configuration.locale) {
      changedFlags.push('locale');
    }

    if (changedFlags.length === 0) {
      return {
        recreated: false,
        changedFlags: [],
        instanceId: this.instanceId,
        configuration: this.getConfiguration(),
        restoredBundle: null,
      };
    }

    const nextConfig: AndroidConfiguration = {
      ...this.configuration,
      ...patch,
    };

    if (this.state === 'INITIALIZED' || this.state === 'DESTROYED') {
      this.configuration = nextConfig;
      return {
        recreated: false,
        changedFlags,
        instanceId: this.instanceId,
        configuration: this.getConfiguration(),
        restoredBundle: null,
      };
    }

    const allHandled = changedFlags.every((flag) => this.configChangesHandled.has(flag));
    if (allHandled) {
      this.configuration = nextConfig;
      this.emit('Activity', 'onConfigurationChanged', { changedFlags });
      return {
        recreated: false,
        changedFlags,
        instanceId: this.instanceId,
        configuration: this.getConfiguration(),
        restoredBundle: null,
      };
    }

    // Unhandled configuration change -> recreate Activity preserving ViewModelStore, savedInstanceState, rememberSaveable
    const wasResumed = this.state === 'RESUMED';
    const wasBackgrounded = this.state === 'STOPPED' || this.taskInBackground;
    if (this.state === 'RESUMED') {
      this.state = 'PAUSED';
      this.emit('Activity', 'onPause');
    }
    if (this.state === 'PAUSED' || this.state === 'STARTED') {
      this.state = 'STOPPED';
      this.emit('Activity', 'onStop');
    }

    const savedBundle = this.performSaveInstanceState();
    this.state = 'DESTROYED';
    this.emit('Activity', 'onDestroy', { isChangingConfigurations: true });

    // Swap configuration and create new Activity instance (ViewModelStore survives!)
    this.configuration = nextConfig;
    this.instanceId += 1;

    const restoredSaveable = (savedBundle[SAVEABLE_BUNDLE_KEY] ?? {}) as Record<string, unknown>;
    this.rememberSaveable.restoreFrom(restoredSaveable);

    this.state = 'CREATED';
    this.emit('Activity', 'onCreate', {
      hasSavedInstanceState: true,
      changedFlags,
    });
    this.onRestoreHook?.(savedBundle, this.instanceId);

    this.state = 'STARTED';
    this.emit('Activity', 'onStart');
    if (wasBackgrounded) {
      this.state = 'STOPPED';
      this.emit('Activity', 'onStop');
    } else if (wasResumed) {
      this.state = 'RESUMED';
      this.emit('Activity', 'onResume');
    }

    return {
      recreated: true,
      changedFlags,
      instanceId: this.instanceId,
      configuration: this.getConfiguration(),
      restoredBundle: JSON.parse(JSON.stringify(savedBundle)) as Record<string, unknown>,
    };
  }

  /**
   * Dispatches a Back press/gesture commit through `PredictiveBackDispatcher`.
   */
  dispatchBack(): PredictiveBackDispatchResult {
    return this.predictiveBack.dispatchBack();
  }

  /**
   * Permanently finishes the Activity (`onPause` -> `onStop` -> `onDestroy`) and clears `ViewModelStore`.
   */
  finish(): void {
    if (this.state === 'RESUMED') {
      this.state = 'PAUSED';
      this.emit('Activity', 'onPause');
    }
    if (this.state === 'PAUSED' || this.state === 'STARTED') {
      this.state = 'STOPPED';
      this.emit('Activity', 'onStop');
    }
    if (this.state !== 'DESTROYED') {
      this.state = 'DESTROYED';
      this.emit('Activity', 'onDestroy', { isChangingConfigurations: false });
      this.viewModelStore.clear();
    }
  }
}
