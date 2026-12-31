/**
 * @openpeach/react-native — Nitro Modules (`react-native-nitro-modules` / `nitrogen`) Host Runtime
 *
 * Implements:
 *   1. `discoverNitrogenSources(packageDir)` — Detects `nitrogen.json`, `*.nitro.ts` specs,
 *      and `nitrogen/generated/{ios,shared,android}/**` Swift/C++/ObjC++ sources.
 *   2. `NitroHybridObjectRegistry` — HybridObject identity table, `equals()`, `name`,
 *      `memorySize`, Promise/callback marshalling, and explicit `dispose()` lifecycle.
 *   3. `NitroHybridViewRegistry` — Mounts `HybridView` native views as `SceneNode`s with
 *      live prop patching, ref forwarding, and unmount disposal.
 *   4. `installGlobalNitroProxy()` — Installs `globalThis.__NitroModulesProxy`.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { SceneNode } from './index.ts';

export interface DiscoveredNitrogenPackage {
  readonly packageDir: string;
  readonly hasNitrogenJson: boolean;
  readonly nitrogenConfig: Record<string, unknown> | null;
  readonly specFiles: string[];
  readonly iosSwiftFiles: string[];
  readonly iosCppFiles: string[];
  readonly sharedCppFiles: string[];
  readonly androidFiles: string[];
}

function walkFiles(dir: string, predicate: (file: string) => boolean, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.') || ent.name === 'node_modules') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkFiles(full, predicate, out);
    } else if (predicate(full)) {
      out.push(full);
    }
  }
  return out;
}

export function discoverNitrogenSources(packageDir: string): DiscoveredNitrogenPackage {
  const root = path.resolve(packageDir);
  const configPath = path.join(root, 'nitrogen.json');
  const hasNitrogenJson = fs.existsSync(configPath);
  let nitrogenConfig: Record<string, unknown> | null = null;
  if (hasNitrogenJson) {
    try {
      nitrogenConfig = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
    } catch {
      nitrogenConfig = null;
    }
  }

  const specFiles = walkFiles(root, (f) => /\.nitro\.tsx?$/.test(f)).map((f) =>
    path.relative(root, f)
  );
  const genRoot = path.join(root, 'nitrogen', 'generated');
  const iosSwiftFiles = walkFiles(path.join(genRoot, 'ios'), (f) => f.endsWith('.swift')).map((f) =>
    path.relative(root, f)
  );
  const iosCppFiles = walkFiles(path.join(genRoot, 'ios'), (f) => /\.(cpp|cc|mm|hpp|h)$/.test(f)).map(
    (f) => path.relative(root, f)
  );
  const sharedCppFiles = walkFiles(path.join(genRoot, 'shared'), (f) =>
    /\.(cpp|cc|c|hpp|h)$/.test(f)
  ).map((f) => path.relative(root, f));
  const androidFiles = walkFiles(path.join(genRoot, 'android'), (f) =>
    /\.(kt|java|cpp|hpp|h)$/.test(f)
  ).map((f) => path.relative(root, f));

  return {
    packageDir: root,
    hasNitrogenJson,
    nitrogenConfig,
    specFiles,
    iosSwiftFiles,
    iosCppFiles,
    sharedCppFiles,
    androidFiles,
  };
}

// ============================================================================
// HybridObject Identity Table, Promises, Callbacks & Disposal
// ============================================================================

export type NitroMethodImpl = (...args: any[]) => unknown | Promise<unknown>;

export interface NitroHybridObjectDefinition {
  readonly name: string;
  readonly memorySize?: number;
  readonly methods: Record<string, NitroMethodImpl>;
  readonly properties?: Record<string, unknown>;
  readonly onDispose?: () => void;
}

export interface NitroHybridObjectInstance {
  readonly __nitroId: number;
  readonly name: string;
  readonly memorySize: number;
  readonly isDisposed: () => boolean;
  equals(other: unknown): boolean;
  dispose(): void;
  [key: string]: unknown;
}

export class NitroDisposedError extends Error {
  constructor(name: string, id: number) {
    super(`HybridObject "${name}" (#${id}) has already been disposed.`);
    this.name = 'NitroDisposedError';
  }
}

export class NitroHybridObjectRegistry {
  private nextId = 1;
  private readonly factories = new Map<string, () => NitroHybridObjectDefinition>();
  private readonly instances = new Map<
    number,
    {
      name: string;
      disposed: boolean;
      onDispose?: () => void;
      instance: NitroHybridObjectInstance;
    }
  >();

  registerFactory(name: string, factory: () => NitroHybridObjectDefinition): void {
    this.factories.set(name, factory);
  }

  hasFactory(name: string): boolean {
    return this.factories.has(name);
  }

  listFactories(): string[] {
    return Array.from(this.factories.keys()).sort();
  }

  createHybridObject<T extends NitroHybridObjectInstance = NitroHybridObjectInstance>(name: string): T {
    const factory = this.factories.get(name);
    if (!factory) {
      throw new Error(`Nitro HybridObject factory "${name}" is not registered.`);
    }
    const def = factory();
    const id = this.nextId++;
    const record = {
      name: def.name || name,
      disposed: false,
      onDispose: def.onDispose,
      instance: null as unknown as NitroHybridObjectInstance,
    };

    const ensureAlive = () => {
      if (record.disposed) {
        throw new NitroDisposedError(record.name, id);
      }
    };

    const propStore = new Map<string, unknown>(Object.entries(def.properties ?? {}));
    const baseObj: Record<string, unknown> = {
      __nitroId: id,
      name: record.name,
      memorySize: def.memorySize ?? 64,
      isDisposed: () => record.disposed,
      equals(other: unknown): boolean {
        if (!other || typeof other !== 'object') return false;
        return (other as { __nitroId?: unknown }).__nitroId === id;
      },
      dispose(): void {
        if (record.disposed) return;
        record.disposed = true;
        try {
          record.onDispose?.();
        } finally {
          // Keep tombstone so subsequent calls throw NitroDisposedError cleanly
        }
      },
    };

    for (const [methodName, impl] of Object.entries(def.methods)) {
      baseObj[methodName] = (...args: any[]) => {
        ensureAlive();
        // Wrap callback arguments so callbacks invoked after dispose are cleanly guarded
        const wrappedArgs = args.map((arg) =>
          typeof arg === 'function'
            ? (...cbArgs: any[]) => {
                if (record.disposed) return undefined;
                return (arg as (...xs: any[]) => unknown)(...cbArgs);
              }
            : arg
        );
        const result = impl(...wrappedArgs);
        if (result && typeof (result as Promise<unknown>).then === 'function') {
          return (result as Promise<unknown>).then((val) => {
            ensureAlive();
            return val;
          });
        }
        return result;
      };
    }

    const proxy = new Proxy(baseObj as NitroHybridObjectInstance, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && propStore.has(prop)) {
          ensureAlive();
          return propStore.get(prop);
        }
        return Reflect.get(target, prop, receiver);
      },
      set(target, prop, value, receiver) {
        if (typeof prop === 'string' && propStore.has(prop)) {
          ensureAlive();
          propStore.set(prop, value);
          return true;
        }
        return Reflect.set(target, prop, value, receiver);
      },
    });

    record.instance = proxy;
    this.instances.set(id, record);
    return proxy as T;
  }

  getActiveCount(): number {
    let count = 0;
    for (const rec of this.instances.values()) {
      if (!rec.disposed) count += 1;
    }
    return count;
  }

  getById(id: number): NitroHybridObjectInstance | null {
    const rec = this.instances.get(id);
    if (!rec || rec.disposed) return null;
    return rec.instance;
  }

  disposeAll(): void {
    for (const rec of this.instances.values()) {
      if (!rec.disposed) rec.instance.dispose();
    }
  }
}

// ============================================================================
// HybridView Native View Mounting
// ============================================================================

export interface NitroHybridViewSpec {
  readonly viewName: string;
  readonly renderScene: (props: Record<string, unknown>, hybridRef: NitroHybridObjectInstance) => SceneNode;
  readonly createHybridRef: (props: Record<string, unknown>) => NitroHybridObjectDefinition;
}

export interface MountedNitroHybridView {
  readonly viewId: number;
  readonly viewName: string;
  readonly hybridRef: NitroHybridObjectInstance;
  updateProps(nextProps: Record<string, unknown>): SceneNode;
  getSceneNode(): SceneNode;
  unmount(): void;
}

export class NitroHybridViewRegistry {
  private nextViewId = 1;
  private readonly specs = new Map<string, NitroHybridViewSpec>();
  private readonly objectRegistry: NitroHybridObjectRegistry;
  private readonly mounted = new Map<number, MountedNitroHybridView>();

  constructor(objectRegistry: NitroHybridObjectRegistry) {
    this.objectRegistry = objectRegistry;
  }

  registerView(spec: NitroHybridViewSpec): void {
    this.specs.set(spec.viewName, spec);
  }

  mountView(viewName: string, initialProps: Record<string, unknown> = {}): MountedNitroHybridView {
    const spec = this.specs.get(viewName);
    if (!spec) {
      throw new Error(`Nitro HybridView "${viewName}" is not registered.`);
    }
    const viewId = this.nextViewId++;
    const factoryKey = `__view_${viewName}_${viewId}`;
    this.objectRegistry.registerFactory(factoryKey, () => spec.createHybridRef(initialProps));
    const hybridRef = this.objectRegistry.createHybridObject(factoryKey);

    let props = { ...initialProps };
    let currentNode = spec.renderScene(props, hybridRef);

    const handle: MountedNitroHybridView = {
      viewId,
      viewName,
      hybridRef,
      updateProps: (nextProps) => {
        if (hybridRef.isDisposed()) {
          throw new NitroDisposedError(viewName, hybridRef.__nitroId);
        }
        props = { ...props, ...nextProps };
        currentNode = spec.renderScene(props, hybridRef);
        return currentNode;
      },
      getSceneNode: () => currentNode,
      unmount: () => {
        hybridRef.dispose();
        this.mounted.delete(viewId);
      },
    };

    this.mounted.set(viewId, handle);
    return handle;
  }

  getMountedCount(): number {
    return this.mounted.size;
  }
}

export interface GlobalNitroRuntime {
  readonly objects: NitroHybridObjectRegistry;
  readonly views: NitroHybridViewRegistry;
  createHybridObject: <T extends NitroHybridObjectInstance = NitroHybridObjectInstance>(name: string) => T;
}

export function installGlobalNitroProxy(
  objects = new NitroHybridObjectRegistry()
): GlobalNitroRuntime {
  const views = new NitroHybridViewRegistry(objects);
  const runtime: GlobalNitroRuntime = {
    objects,
    views,
    createHybridObject: (name) => objects.createHybridObject(name),
  };
  (globalThis as Record<string, unknown>).__NitroModulesProxy = runtime;
  return runtime;
}
