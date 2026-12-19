/**
 * OpenPeach Deferred SDK Module Registry (Peach Section 03 Architecture)
 *
 * Separates the minimal startup runtime from heavy deferred framework modules
 * (e.g. MapKit, StoreKit, AVFoundation, CoreMotion). Supports:
 * - On-demand lazy resolution with dependency ordering & cycle detection
 * - Byte-range table slice loading from a packed SDK image
 * - Strict CI startup & total byte-budget enforcement
 */

export type SDKModuleTier = 'startup' | 'deferred';

export interface ByteRange {
  offset: number;
  length: number;
}

export interface DeferredModuleDescriptor<T = unknown> {
  id: string;
  tier: SDKModuleTier;
  byteSize: number;
  dependencies?: string[];
  tableRange?: ByteRange;
  loader: (slice?: Uint8Array) => T | Promise<T>;
}

export interface DeferredModuleSummary {
  id: string;
  tier: SDKModuleTier;
  byteSize: number;
  loaded: boolean;
  dependencies: string[];
  tableRange?: ByteRange;
}

export interface ByteBudgetReport {
  startupBytes: number;
  startupBudgetBytes: number;
  deferredBytes: number;
  totalBytes: number;
  totalBudgetBytes: number | null;
  loadedBytes: number;
  withinBudget: boolean;
  startupModules: string[];
  deferredModules: string[];
}

export class SDKByteBudgetError extends Error {
  readonly report: ByteBudgetReport;

  constructor(message: string, report: ByteBudgetReport) {
    super(message);
    this.name = 'SDKByteBudgetError';
    this.report = report;
  }
}

/**
 * Loads individual byte-range slices from a contiguous packed SDK module table
 * without reading or hydrating unrelated modules into memory.
 */
export class ByteRangeSliceLoader {
  private readonly buffer: Uint8Array;
  private _totalBytesLoaded = 0;
  private _sliceCount = 0;

  constructor(source: ArrayBuffer | Uint8Array) {
    this.buffer = source instanceof Uint8Array ? source : new Uint8Array(source);
  }

  get totalTableBytes(): number {
    return this.buffer.byteLength;
  }

  get totalBytesLoaded(): number {
    return this._totalBytesLoaded;
  }

  get sliceCount(): number {
    return this._sliceCount;
  }

  loadSlice(range: ByteRange): Uint8Array {
    if (range.offset < 0 || range.length < 0 || range.offset + range.length > this.buffer.byteLength) {
      throw new RangeError(
        `ByteRangeSliceLoader: slice [${range.offset}, ${range.offset + range.length}) out of bounds (table size ${this.buffer.byteLength})`
      );
    }
    const slice = this.buffer.slice(range.offset, range.offset + range.length);
    this._totalBytesLoaded += slice.byteLength;
    this._sliceCount += 1;
    return slice;
  }
}

export interface DeferredSDKRegistryOptions {
  startupBudgetBytes?: number;
  totalBudgetBytes?: number | null;
  sliceLoader?: ByteRangeSliceLoader;
}

export class DeferredSDKRegistry {
  readonly startupBudgetBytes: number;
  readonly totalBudgetBytes: number | null;
  private readonly sliceLoader?: ByteRangeSliceLoader;
  private readonly descriptors = new Map<string, DeferredModuleDescriptor>();
  private readonly resolved = new Map<string, unknown>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  /** In-flight module id -> the dependency its load is currently awaiting. */
  private readonly waitingOn = new Map<string, string>();
  private readonly loadOrder: string[] = [];

  constructor(options: DeferredSDKRegistryOptions = {}) {
    this.startupBudgetBytes = options.startupBudgetBytes ?? 256 * 1024;
    this.totalBudgetBytes = options.totalBudgetBytes ?? null;
    this.sliceLoader = options.sliceLoader;
  }

  register<T>(descriptor: DeferredModuleDescriptor<T>): this {
    if (!descriptor.id || descriptor.id.trim().length === 0) {
      throw new Error('DeferredSDKRegistry.register: module id must be non-empty');
    }
    if (!Number.isFinite(descriptor.byteSize) || descriptor.byteSize < 0) {
      throw new RangeError(
        `DeferredSDKRegistry.register: invalid byteSize (${descriptor.byteSize}) for "${descriptor.id}"`
      );
    }
    if (this.descriptors.has(descriptor.id)) {
      throw new Error(`DeferredSDKRegistry.register: duplicate module "${descriptor.id}"`);
    }
    this.descriptors.set(descriptor.id, {
      ...descriptor,
      dependencies: [...(descriptor.dependencies ?? [])],
    });
    return this;
  }

  isRegistered(id: string): boolean {
    return this.descriptors.has(id);
  }

  isLoaded(id: string): boolean {
    return this.resolved.has(id);
  }

  getLoadOrder(): string[] {
    return [...this.loadOrder];
  }

  /**
   * Computes current byte usage across startup, deferred, and loaded modules.
   */
  getBudgetReport(): ByteBudgetReport {
    let startupBytes = 0;
    let deferredBytes = 0;
    let loadedBytes = 0;
    const startupModules: string[] = [];
    const deferredModules: string[] = [];

    for (const mod of this.descriptors.values()) {
      if (mod.tier === 'startup') {
        startupBytes += mod.byteSize;
        startupModules.push(mod.id);
      } else {
        deferredBytes += mod.byteSize;
        deferredModules.push(mod.id);
      }
      if (this.resolved.has(mod.id)) {
        loadedBytes += mod.byteSize;
      }
    }

    const totalBytes = startupBytes + deferredBytes;
    const startupOk = startupBytes <= this.startupBudgetBytes;
    const totalOk = this.totalBudgetBytes === null || totalBytes <= this.totalBudgetBytes;

    return {
      startupBytes,
      startupBudgetBytes: this.startupBudgetBytes,
      deferredBytes,
      totalBytes,
      totalBudgetBytes: this.totalBudgetBytes,
      loadedBytes,
      withinBudget: startupOk && totalOk,
      startupModules,
      deferredModules,
    };
  }

  /**
   * CI byte-budget gate. Throws `SDKByteBudgetError` if startup or total bytes exceed budget.
   */
  enforceByteBudget(): ByteBudgetReport {
    const report = this.getBudgetReport();
    if (report.startupBytes > report.startupBudgetBytes) {
      throw new SDKByteBudgetError(
        `Startup SDK bundle exceeded byte budget: ${report.startupBytes} bytes > ${report.startupBudgetBytes} bytes (${report.startupModules.join(', ')})`,
        report
      );
    }
    if (report.totalBudgetBytes !== null && report.totalBytes > report.totalBudgetBytes) {
      throw new SDKByteBudgetError(
        `Total SDK bundle exceeded byte budget: ${report.totalBytes} bytes > ${report.totalBudgetBytes} bytes`,
        report
      );
    }
    return report;
  }

  /**
   * Eagerly resolves all `startup`-tier modules after enforcing the CI byte budget.
   */
  async bootStartupModules(): Promise<ByteBudgetReport> {
    const report = this.enforceByteBudget();
    for (const id of report.startupModules) {
      await this.resolve(id);
    }
    return this.getBudgetReport();
  }

  /**
   * Resolves a module (and its dependencies) on demand, memoizing its export.
   */
  async resolve<T = unknown>(id: string): Promise<T> {
    return (await this.load(id, null)) as T;
  }

  /**
   * Loads `id` for `requester` (the module whose dependency it is, or `null` for a caller).
   * Concurrent loads share one in-flight promise per module, so a dependency cycle shows up as
   * a cycle of modules awaiting each other. Joining an in-flight load first checks that the
   * join does not close such a cycle; that also covers cycles completed by a late register().
   */
  private async load(id: string, requester: string | null): Promise<unknown> {
    if (this.resolved.has(id)) {
      return this.resolved.get(id);
    }

    const descriptor = this.descriptors.get(id);
    if (!descriptor) {
      throw new Error(`DeferredSDKRegistry: unknown module "${id}"`);
    }

    const existingPromise = this.inFlight.get(id);
    if (existingPromise) {
      if (requester !== null) this.assertNoWaitCycle(id, requester);
      return await existingPromise;
    }

    // Publish the in-flight entry before the body runs, so a synchronous cycle back to `id` joins it.
    const pending = Promise.withResolvers<unknown>();
    this.inFlight.set(id, pending.promise);
    this.runLoad(id, descriptor).then(pending.resolve, pending.reject);
    return await pending.promise;
  }

  private async runLoad(id: string, descriptor: DeferredModuleDescriptor): Promise<unknown> {
    try {
      for (const depId of descriptor.dependencies ?? []) {
        this.waitingOn.set(id, depId);
        await this.load(depId, id);
      }
      this.waitingOn.delete(id);

      let slice: Uint8Array | undefined;
      if (descriptor.tableRange && this.sliceLoader) {
        slice = this.sliceLoader.loadSlice(descriptor.tableRange);
      }

      const modExports = await descriptor.loader(slice);
      this.resolved.set(id, modExports);
      this.loadOrder.push(id);
      return modExports;
    } finally {
      this.waitingOn.delete(id);
      this.inFlight.delete(id);
    }
  }

  /** Throws when `requester` awaiting in-flight `id` would close a cycle of awaiting loads. */
  private assertNoWaitCycle(id: string, requester: string): void {
    const cycle = [id];
    let current: string | undefined = id;
    while (current !== undefined && current !== requester) {
      current = this.waitingOn.get(current);
      if (current !== undefined) cycle.push(current);
    }
    if (current === requester) {
      throw new Error(`DeferredSDKRegistry: cyclic dependency detected (${[...cycle, id].join(' -> ')})`);
    }
  }

  listModules(): DeferredModuleSummary[] {
    return Array.from(this.descriptors.values()).map((d) => ({
      id: d.id,
      tier: d.tier,
      byteSize: d.byteSize,
      loaded: this.resolved.has(d.id),
      dependencies: [...(d.dependencies ?? [])],
      ...(d.tableRange ? { tableRange: { ...d.tableRange } } : {}),
    }));
  }
}
