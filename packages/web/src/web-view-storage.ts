/**
 * The storage of the pages in web views, which have none of their own at an opaque origin. It lies in a
 * database apart from the `localStorage` OpenPeach's page keeps its settings in, and each origin has a limit.
 */

export type StorageArea = 'local' | 'session' | 'cookie';

/** WebKit's limit for one origin's local storage (NetworkStorageManager, defaultLocalStorageQuota). */
export const STORAGE_LIMIT_BYTES = 5 * 1024 * 1024;

const STORE = 'items';

/** The bytes WebKit counts for a string: one per character, or two when any lies past Latin-1. */
const sizeOf = (text: string): number => (/[^\0-\xff]/.test(text) ? 2 : 1) * text.length;

function finished<Value>(request: IDBRequest<Value>): Promise<Value> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

interface OriginStorageState {
  map: Map<string, string>;
  entrySizes: Map<string, number>;
  totalBytes: number;
}

export class WebViewStorage {
  private readonly known = new Map<string, OriginStorageState>();
  private database: Promise<IDBDatabase> | null = null;

  /** `place` names the app, whose pages' storage is kept apart from other apps'. */
  constructor(private readonly place: string) {}

  private open(): Promise<IDBDatabase> {
    if (!this.database) {
      const request = indexedDB.open('openpeach-web-views', 1);
      request.onupgradeneeded = () => void request.result.createObjectStore(STORE);
      this.database = finished(request);
    }
    return this.database;
  }

  private async state(area: StorageArea, origin: string, lasts: boolean): Promise<OriginStorageState> {
    const name = `${area} ${origin}`;
    let current = this.known.get(name);
    if (current) return current;
    const map = new Map<string, string>();
    const entrySizes = new Map<string, number>();
    let totalBytes = 0;
    if (lasts) {
      const store = (await this.open()).transaction(STORE).objectStore(STORE);
      const range = IDBKeyRange.bound([this.place, area, origin], [this.place, area, origin, []]);
      const [keys, values] = await Promise.all([finished(store.getAllKeys(range)), finished(store.getAll(range) as IDBRequest<string[]>)]);
      keys.forEach((key, index) => {
        const entryKey = (key as string[])[3]!;
        const entryValue = values[index]!;
        const entryBytes = sizeOf(entryKey) + sizeOf(entryValue);
        const previousBytes = entrySizes.get(entryKey) ?? 0;
        map.set(entryKey, entryValue);
        entrySizes.set(entryKey, entryBytes);
        totalBytes += entryBytes - previousBytes;
      });
    }
    current = this.known.get(name) ?? { map, entrySizes, totalBytes };
    this.known.set(name, current);
    return current;
  }

  /** The items of an origin; `lasts` is false for those that end with the web view. */
  async items(area: StorageArea, origin: string, lasts: boolean): Promise<ReadonlyMap<string, string>> {
    return (await this.state(area, origin, lasts)).map;
  }

  /** Keeps `value`, or forgets the item for null. False when the origin has no room for it. */
  async set(area: StorageArea, origin: string, lasts: boolean, key: string, value: string | null): Promise<boolean> {
    const current = await this.state(area, origin, lasts);
    if (value === null) {
      const previousBytes = current.entrySizes.get(key);
      if (previousBytes !== undefined) {
        current.map.delete(key);
        current.entrySizes.delete(key);
        current.totalBytes -= previousBytes;
      }
    } else {
      const previousBytes = current.entrySizes.get(key) ?? 0;
      const nextBytes = sizeOf(key) + sizeOf(value);
      const nextTotal = current.totalBytes - previousBytes + nextBytes;
      if (nextTotal > STORAGE_LIMIT_BYTES) return false;
      current.map.set(key, value);
      current.entrySizes.set(key, nextBytes);
      current.totalBytes = nextTotal;
    }
    if (lasts) {
      const store = (await this.open()).transaction(STORE, 'readwrite').objectStore(STORE);
      const at = [this.place, area, origin, key];
      await (value === null ? finished(store.delete(at)) : finished(store.put(value, at)));
    }
    return true;
  }
}
