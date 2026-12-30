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

export class WebViewStorage {
  private readonly known = new Map<string, Map<string, string>>();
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

  /** The items of an origin; `lasts` is false for those that end with the web view. */
  async items(area: StorageArea, origin: string, lasts: boolean): Promise<ReadonlyMap<string, string>> {
    const name = `${area} ${origin}`;
    let items = this.known.get(name);
    if (items) return items;
    const stored = new Map<string, string>();
    if (lasts) {
      const store = (await this.open()).transaction(STORE).objectStore(STORE);
      const range = IDBKeyRange.bound([this.place, area, origin], [this.place, area, origin, []]);
      const [keys, values] = await Promise.all([finished(store.getAllKeys(range)), finished(store.getAll(range) as IDBRequest<string[]>)]);
      keys.forEach((key, index) => stored.set((key as string[])[3]!, values[index]!));
    }
    items = this.known.get(name) ?? stored;
    this.known.set(name, items);
    return items;
  }

  /** Keeps `value`, or forgets the item for null. False when the origin has no room for it. */
  async set(area: StorageArea, origin: string, lasts: boolean, key: string, value: string | null): Promise<boolean> {
    const items = (await this.items(area, origin, lasts)) as Map<string, string>;
    if (value === null) items.delete(key);
    else {
      let size = sizeOf(key) + sizeOf(value);
      for (const [name, text] of items) if (name !== key) size += sizeOf(name) + sizeOf(text);
      if (size > STORAGE_LIMIT_BYTES) return false;
      items.set(key, value);
    }
    if (lasts) {
      const store = (await this.open()).transaction(STORE, 'readwrite').objectStore(STORE);
      const at = [this.place, area, origin, key];
      await (value === null ? finished(store.delete(at)) : finished(store.put(value, at)));
    }
    return true;
  }
}
