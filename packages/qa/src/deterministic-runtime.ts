/**
 * OpenPeach QA — Deterministic Runtime Sandbox
 *
 * Isolates non-deterministic host entropy (`Date`, `Math.random`,
 * `crypto.getRandomValues`, `Intl` default locale/timezone, and optional
 * virtual timers) behind a clean, reversible `restore()` handle so QA runs
 * produce bit-for-bit reproducible results across machines and timezones.
 */

export interface Mulberry32Prng {
  /** Next deterministic float in `[0, 1)`. */
  next(): number;
  /** Next deterministic unsigned 32-bit integer in `[0, 2^32 - 1]`. */
  nextUint32(): number;
  /** Current internal 32-bit state (useful for diagnostics). */
  getState(): number;
}

/**
 * Pure Mulberry32 seeded PRNG (fast, 32-bit state, zero external dependencies).
 */
export function createMulberry32(seed: number): Mulberry32Prng {
  let state = (Number.isFinite(seed) ? Math.trunc(seed) : 0) >>> 0;

  const nextUint32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };

  return {
    nextUint32,
    next: () => nextUint32() / 0x100000000,
    getState: () => state,
  };
}

export interface DeterministicRuntimeOptions {
  /**
   * Freeze `Date` to an ISO-8601 string, epoch milliseconds, or `Date` instance.
   * When omitted and `virtualTimers` is true, anchors the clock at install time.
   */
  freezeTimeIso?: string | number | Date;
  /** Default BCP-47 locale propagated to `Intl.*` constructors when omitted. */
  locale?: string;
  /** Default IANA time zone (e.g. `'UTC'`, `'America/Los_Angeles'`) for `Intl.DateTimeFormat` and `process.env.TZ`. */
  timeZone?: string;
  /** Seed for deterministic `Math.random()` and `crypto.getRandomValues()`. */
  seed?: number;
  /** Replace `setTimeout`/`setInterval`/`requestAnimationFrame` with a virtual clock queue. */
  virtualTimers?: boolean;
  /** Frame step interval in ms used by virtual `requestAnimationFrame` (default `16`). */
  rafIntervalMs?: number;
}

export interface DeterministicRuntimeHandle {
  readonly seed: number | null;
  readonly locale: string | null;
  readonly timeZone: string | null;
  readonly virtualTimers: boolean;
  /** Current deterministic epoch timestamp in ms (or `Date.now()` if unfrozen). */
  now(): number;
  /**
   * Advances the frozen/virtual clock by `ms` milliseconds. When `virtualTimers`
   * is enabled, fires all due timers/intervals/rAF callbacks in exact chronological order.
   * Returns the new epoch timestamp in ms.
   */
  advanceClockMs(ms: number): number;
  /**
   * Executes due and queued finite timers/rAF callbacks up to `maxSteps` iterations
   * (stopping early if only recurring intervals remain after `maxSteps`).
   * Returns the number of timer callbacks executed.
   */
  flushTimers(maxSteps?: number): number;
  /** Returns the count of currently scheduled virtual timers/intervals/rAF callbacks. */
  pendingTimerCount(): number;
  /** Idempotently restores all patched globals to their pre-install values. */
  restore(): void;
}

interface VirtualTimerTask {
  id: number;
  kind: 'timeout' | 'interval' | 'raf';
  fireAt: number;
  intervalMs: number;
  callback: (...args: unknown[]) => unknown;
  args: unknown[];
  cancelled: boolean;
}

function parseInitialTimeMs(input: string | number | Date): number {
  if (input instanceof Date) {
    const ms = input.getTime();
    if (!Number.isFinite(ms)) {
      throw new RangeError('installDeterministicRuntime: invalid freezeTimeIso Date');
    }
    return ms;
  }
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      throw new RangeError(`installDeterministicRuntime: invalid freezeTimeIso timestamp ${input}`);
    }
    return Math.trunc(input);
  }
  const parsed = Date.parse(input);
  if (!Number.isFinite(parsed)) {
    throw new RangeError(`installDeterministicRuntime: invalid freezeTimeIso "${input}"`);
  }
  return parsed;
}

function wrapIntlConstructor<T extends Function>(
  OriginalCtor: T,
  defaultLocale: string | null,
  defaultTimeZone: string | null,
  injectTimeZone: boolean
): T {
  const resolveArgs = (args: unknown[]): unknown[] => {
    const nextArgs = [...args];
    if (nextArgs[0] === undefined && defaultLocale) {
      nextArgs[0] = defaultLocale;
    }
    if (injectTimeZone && defaultTimeZone) {
      const opts = nextArgs[1];
      if (opts === undefined) {
        nextArgs[1] = { timeZone: defaultTimeZone };
      } else if (opts && typeof opts === 'object' && (opts as { timeZone?: unknown }).timeZone === undefined) {
        nextArgs[1] = { ...(opts as Record<string, unknown>), timeZone: defaultTimeZone };
      }
    }
    return nextArgs;
  };

  const proxy: T = new Proxy(OriginalCtor, {
    construct(target, args, newTarget) {
      return Reflect.construct(
        target,
        resolveArgs(args),
        newTarget === proxy ? target : newTarget
      );
    },
    apply(target, thisArg, args) {
      return Reflect.apply(target, thisArg, resolveArgs(args));
    },
  });
  return proxy;
}

/**
 * Installs deterministic overrides on `Date`, `Math.random`, `crypto.getRandomValues`,
 * `Intl.*` defaults, and optionally virtual timers (`setTimeout`/`setInterval`/`requestAnimationFrame`).
 * Always invoke `handle.restore()` in a `finally` block.
 */
export function installDeterministicRuntime(
  options: DeterministicRuntimeOptions = {}
): DeterministicRuntimeHandle {
  const g = globalThis as Record<string, unknown>;
  const restorers: Array<() => void> = [];

  const hasFreezeTime = options.freezeTimeIso !== undefined;
  const virtualTimers = Boolean(options.virtualTimers);
  const rafIntervalMs =
    typeof options.rafIntervalMs === 'number' && Number.isFinite(options.rafIntervalMs) && options.rafIntervalMs > 0
      ? options.rafIntervalMs
      : 16;
  const seed = options.seed !== undefined ? (Math.trunc(options.seed) >>> 0) : null;
  const locale = options.locale?.trim() || null;
  const timeZone = options.timeZone?.trim() || null;

  const OriginalDate = globalThis.Date;
  let currentTimeMs = hasFreezeTime
    ? parseInitialTimeMs(options.freezeTimeIso!)
    : OriginalDate.now();
  const freezeClock = hasFreezeTime || virtualTimers;

  const VIRTUAL_TIMER_ID_BASE = 0x4000_0000;
  let nextTimerId = VIRTUAL_TIMER_ID_BASE;
  const tasks = new Map<number, VirtualTimerTask>();

  const scheduleTask = (
    kind: VirtualTimerTask['kind'],
    delayMs: number,
    callback: (...args: unknown[]) => unknown,
    args: unknown[]
  ): number => {
    const safeDelay = Number.isFinite(delayMs) ? Math.max(0, delayMs) : 0;
    const id = nextTimerId++;
    tasks.set(id, {
      id,
      kind,
      fireAt: currentTimeMs + safeDelay,
      intervalMs: kind === 'interval' ? Math.max(1, safeDelay) : 0,
      callback,
      args,
      cancelled: false,
    });
    return id;
  };

  const cancelTask = (id: unknown): boolean => {
    if (typeof id !== 'number') return false;
    if (id >= VIRTUAL_TIMER_ID_BASE && id < nextTimerId) {
      const task = tasks.get(id);
      if (task) {
        task.cancelled = true;
        tasks.delete(id);
      }
      return true;
    }
    return false;
  };

  try {
    // 1. Frozen / virtual Date
    if (freezeClock) {
      const MockDate: DateConstructor = new Proxy(OriginalDate, {
        construct(target, args, newTarget) {
          const effectiveNewTarget = newTarget === MockDate ? target : newTarget;
          if (args.length === 0) {
            return Reflect.construct(target, [currentTimeMs], effectiveNewTarget);
          }
          return Reflect.construct(target, args, effectiveNewTarget);
        },
        apply(target) {
          return new target(currentTimeMs).toString();
        },
        get(target, prop, receiver) {
          if (prop === 'now') {
            return () => currentTimeMs;
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      globalThis.Date = MockDate;
      restorers.push(() => {
        if (globalThis.Date === MockDate) {
          globalThis.Date = OriginalDate;
        }
      });
    }

    // 2. Seeded Math.random & crypto.getRandomValues (Mulberry32)
    if (seed !== null) {
      const mathPrng = createMulberry32(seed);
      const cryptoPrng = createMulberry32((seed ^ 0x9e3779b9) >>> 0);

      const origRandom = Math.random;
      const seededRandom = () => mathPrng.next();
      Math.random = seededRandom;
      restorers.push(() => {
        if (Math.random === seededRandom) {
          Math.random = origRandom;
        }
      });

      const cryptoObj = globalThis.crypto;
      if (cryptoObj) {
        const ownDesc = Object.getOwnPropertyDescriptor(cryptoObj, 'getRandomValues');
        const origGetRandomValues = cryptoObj.getRandomValues?.bind(cryptoObj);
        const seededGetRandomValues = <T extends ArrayBufferView | null>(array: T): T => {
          if (array === null) return array;
          const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
          let i = 0;
          while (i < bytes.length) {
            const word = cryptoPrng.nextUint32();
            bytes[i++] = word & 0xff;
            if (i < bytes.length) bytes[i++] = (word >>> 8) & 0xff;
            if (i < bytes.length) bytes[i++] = (word >>> 16) & 0xff;
            if (i < bytes.length) bytes[i++] = (word >>> 24) & 0xff;
          }
          return array;
        };

        try {
          Object.defineProperty(cryptoObj, 'getRandomValues', {
            configurable: true,
            writable: true,
            value: seededGetRandomValues,
          });
          restorers.push(() => {
            if (cryptoObj.getRandomValues === seededGetRandomValues) {
              if (ownDesc) {
                Object.defineProperty(cryptoObj, 'getRandomValues', ownDesc);
              } else {
                try {
                  delete (cryptoObj as unknown as Record<string, unknown>).getRandomValues;
                } catch {
                  if (origGetRandomValues) {
                    Object.defineProperty(cryptoObj, 'getRandomValues', {
                      configurable: true,
                      writable: true,
                      value: origGetRandomValues,
                    });
                  }
                }
              }
            }
          });
        } catch {
          // Fallback if host Crypto object is frozen: replace globalThis.crypto descriptor
          const cryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
          const proxyCrypto = new Proxy(cryptoObj, {
            get(target, prop, receiver) {
              if (prop === 'getRandomValues') return seededGetRandomValues;
              const val = Reflect.get(target, prop, receiver);
              return typeof val === 'function' ? val.bind(target) : val;
            },
          });
          Object.defineProperty(globalThis, 'crypto', {
            configurable: true,
            writable: true,
            value: proxyCrypto,
          });
          restorers.push(() => {
            if (globalThis.crypto === proxyCrypto) {
              if (cryptoDesc) {
                Object.defineProperty(globalThis, 'crypto', cryptoDesc);
              } else {
                delete (globalThis as unknown as Record<string, unknown>).crypto;
              }
            }
          });
        }
      }
    }

    // 3. Intl default locale / timeZone propagation + process.env.TZ
    if (locale || timeZone) {
      if (timeZone && typeof process !== 'undefined' && process.env) {
        const hadTz = Object.prototype.hasOwnProperty.call(process.env, 'TZ');
        const prevTz = process.env.TZ;
        process.env.TZ = timeZone;
        restorers.push(() => {
          if (process.env.TZ === timeZone) {
            if (hadTz && prevTz !== undefined) {
              process.env.TZ = prevTz;
            } else {
              delete process.env.TZ;
            }
          }
        });
      }

      const OrigDateTimeFormat = Intl.DateTimeFormat;
      const WrappedDateTimeFormat = wrapIntlConstructor(
        OrigDateTimeFormat,
        locale,
        timeZone,
        true
      );
      Intl.DateTimeFormat = WrappedDateTimeFormat;
      restorers.push(() => {
        if (Intl.DateTimeFormat === WrappedDateTimeFormat) {
          Intl.DateTimeFormat = OrigDateTimeFormat;
        }
      });

      if (locale) {
        const OrigNumberFormat = Intl.NumberFormat;
        const WrappedNumberFormat = wrapIntlConstructor(OrigNumberFormat, locale, null, false);
        Intl.NumberFormat = WrappedNumberFormat;
        restorers.push(() => {
          if (Intl.NumberFormat === WrappedNumberFormat) {
            Intl.NumberFormat = OrigNumberFormat;
          }
        });

        const OrigCollator = Intl.Collator;
        const WrappedCollator = wrapIntlConstructor(OrigCollator, locale, null, false);
        Intl.Collator = WrappedCollator;
        restorers.push(() => {
          if (Intl.Collator === WrappedCollator) {
            Intl.Collator = OrigCollator;
          }
        });

        if (typeof Intl.RelativeTimeFormat === 'function') {
          const intlMutable = Intl as unknown as Record<string, unknown>;
          const OrigRtf = Intl.RelativeTimeFormat;
          const WrappedRtf = wrapIntlConstructor(OrigRtf, locale, null, false);
          intlMutable.RelativeTimeFormat = WrappedRtf;
          restorers.push(() => {
            if (intlMutable.RelativeTimeFormat === WrappedRtf) {
              intlMutable.RelativeTimeFormat = OrigRtf;
            }
          });
        }
      }
    }

    // 4. Optional Virtual Timer Queue
    if (virtualTimers) {
      const origSetTimeout = globalThis.setTimeout;
      const origClearTimeout = globalThis.clearTimeout;
      const origSetInterval = globalThis.setInterval;
      const origClearInterval = globalThis.clearInterval;
      const hadRaf = Object.prototype.hasOwnProperty.call(globalThis, 'requestAnimationFrame');
      const origRaf = g.requestAnimationFrame;
      const hadCancelRaf = Object.prototype.hasOwnProperty.call(globalThis, 'cancelAnimationFrame');
      const origCancelRaf = g.cancelAnimationFrame;

      const virtualSetTimeout = ((
        cb: (...args: unknown[]) => unknown,
        delay = 0,
        ...args: unknown[]
      ): number => {
        const fn = typeof cb === 'function' ? cb : () => {};
        return scheduleTask('timeout', Number(delay), fn, args);
      }) as unknown as typeof setTimeout;

      const virtualClearTimeout = ((id?: unknown): void => {
        if (!cancelTask(id)) {
          origClearTimeout(id as Parameters<typeof clearTimeout>[0]);
        }
      }) as typeof clearTimeout;

      const virtualSetInterval = ((
        cb: (...args: unknown[]) => unknown,
        delay = 0,
        ...args: unknown[]
      ): number => {
        const fn = typeof cb === 'function' ? cb : () => {};
        return scheduleTask('interval', Math.max(1, Number(delay)), fn, args);
      }) as unknown as typeof setInterval;

      const virtualClearInterval = ((id?: unknown): void => {
        if (!cancelTask(id)) {
          origClearInterval(id as Parameters<typeof clearInterval>[0]);
        }
      }) as typeof clearInterval;

      const virtualRaf = (cb: (timestamp: number) => void): number => {
        return scheduleTask('raf', rafIntervalMs, (ts) => cb(Number(ts)), []);
      };

      const virtualCancelRaf = (id: number): void => {
        if (!cancelTask(id) && hadCancelRaf && typeof origCancelRaf === 'function') {
          (origCancelRaf as (handle: number) => void)(id);
        }
      };

      globalThis.setTimeout = virtualSetTimeout;
      globalThis.clearTimeout = virtualClearTimeout;
      globalThis.setInterval = virtualSetInterval;
      globalThis.clearInterval = virtualClearInterval;
      g.requestAnimationFrame = virtualRaf;
      g.cancelAnimationFrame = virtualCancelRaf;

      restorers.push(() => {
        if (globalThis.setTimeout === virtualSetTimeout) globalThis.setTimeout = origSetTimeout;
        if (globalThis.clearTimeout === virtualClearTimeout) globalThis.clearTimeout = origClearTimeout;
        if (globalThis.setInterval === virtualSetInterval) globalThis.setInterval = origSetInterval;
        if (globalThis.clearInterval === virtualClearInterval) globalThis.clearInterval = origClearInterval;
        if (g.requestAnimationFrame === virtualRaf) {
          if (hadRaf) g.requestAnimationFrame = origRaf;
          else delete g.requestAnimationFrame;
        }
        if (g.cancelAnimationFrame === virtualCancelRaf) {
          if (hadCancelRaf) g.cancelAnimationFrame = origCancelRaf;
          else delete g.cancelAnimationFrame;
        }
        tasks.clear();
      });
    }
  } catch (err) {
    for (let i = restorers.length - 1; i >= 0; i--) {
      restorers[i]!();
    }
    throw err;
  }

  const pickNextDueTask = (targetTimeMs: number): VirtualTimerTask | null => {
    let best: VirtualTimerTask | null = null;
    for (const task of tasks.values()) {
      if (task.cancelled || task.fireAt > targetTimeMs) continue;
      if (!best || task.fireAt < best.fireAt || (task.fireAt === best.fireAt && task.id < best.id)) {
        best = task;
      }
    }
    return best;
  };

  const runTask = (task: VirtualTimerTask): void => {
    if (task.cancelled) return;
    currentTimeMs = Math.max(currentTimeMs, task.fireAt);
    if (task.kind === 'interval') {
      task.fireAt = currentTimeMs + task.intervalMs;
    } else {
      tasks.delete(task.id);
    }
    if (task.kind === 'raf') {
      task.callback(currentTimeMs);
    } else {
      task.callback(...task.args);
    }
  };

  let restored = false;

  return {
    seed,
    locale,
    timeZone,
    virtualTimers,

    now(): number {
      return freezeClock ? currentTimeMs : OriginalDate.now();
    },

    advanceClockMs(ms: number): number {
      if (!Number.isFinite(ms) || ms < 0) {
        throw new RangeError(`advanceClockMs: ms (${ms}) must be a finite number >= 0`);
      }
      const targetTimeMs = currentTimeMs + ms;
      if (virtualTimers) {
        let safety = 0;
        const maxExec = 100_000;
        while (safety < maxExec) {
          const next = pickNextDueTask(targetTimeMs);
          if (!next) break;
          runTask(next);
          safety++;
        }
      }
      currentTimeMs = targetTimeMs;
      return currentTimeMs;
    },

    flushTimers(maxSteps = 1000): number {
      if (!virtualTimers) return 0;
      let executed = 0;
      while (executed < maxSteps) {
        let next: VirtualTimerTask | null = null;
        for (const task of tasks.values()) {
          if (task.cancelled) continue;
          if (task.kind === 'interval' && task.fireAt > currentTimeMs) continue;
          if (!next || task.fireAt < next.fireAt || (task.fireAt === next.fireAt && task.id < next.id)) {
            next = task;
          }
        }
        if (!next) break;
        runTask(next);
        executed++;
      }
      return executed;
    },

    pendingTimerCount(): number {
      return tasks.size;
    },

    restore(): void {
      if (restored) return;
      restored = true;
      for (let i = restorers.length - 1; i >= 0; i--) {
        restorers[i]!();
      }
    },
  };
}

/**
 * Runs `fn` inside a deterministic runtime sandbox and always calls `restore()` in `finally`.
 */
export async function withDeterministicRuntime<T>(
  options: DeterministicRuntimeOptions,
  fn: (handle: DeterministicRuntimeHandle) => Promise<T> | T
): Promise<T> {
  const handle = installDeterministicRuntime(options);
  try {
    return await fn(handle);
  } finally {
    handle.restore();
  }
}
