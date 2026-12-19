/**
 * Runs an async rebuild without ever overlapping two builds: a request that arrives while a
 * build is in flight marks the scheduler dirty, and exactly one follow-up build runs after it
 * (with the latest request's reason), however many requests arrived meanwhile.
 */
export interface RebuildScheduler {
  /** Requests a rebuild; resolves when the build run that covers this request has finished. */
  request(reason: string): Promise<void>;
  isBuilding(): boolean;
}

export function createRebuildScheduler<T>(options: {
  build: () => Promise<T>;
  onBuilt: (result: T, reason: string) => void;
  onError: (err: unknown, reason: string) => void;
}): RebuildScheduler {
  let running: Promise<void> | null = null;
  let pendingReason: string | null = null;

  async function drain(firstReason: string): Promise<void> {
    let reason: string | null = firstReason;
    try {
      while (reason !== null) {
        try {
          options.onBuilt(await options.build(), reason);
        } catch (err) {
          options.onError(err, reason);
        }
        reason = pendingReason;
        pendingReason = null;
      }
    } finally {
      running = null;
    }
  }

  return {
    request(reason) {
      if (running) {
        pendingReason = reason;
        return running;
      }
      running = drain(reason);
      return running;
    },
    isBuilding() {
      return running !== null;
    },
  };
}
