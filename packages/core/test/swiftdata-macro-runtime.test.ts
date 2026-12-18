import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';
import {
  buildSwiftDataDbName,
  createSwiftDataHostStore,
  SwiftDataHostStore,
} from '../src/swiftdata-host.ts';
import { buildSwiftWasmProject } from '../src/swiftwasm-builder.ts';
import {
  instantiateSwiftWasmLandmarks,
  type SwiftWasmAppHandle,
} from '../src/swiftwasm-runtime.ts';
import { OP_TOUCH_PHASE } from '../src/scene-commit-format.ts';

function findTextCenter(
  node: any,
  labelMatch: string,
  originX = 0,
  originY = 0
): { x: number; y: number } | null {
  if (!node || typeof node !== 'object') return null;
  const style = node.style ?? {};
  const left = typeof style.left === 'number' ? style.left : 0;
  const top = typeof style.top === 'number' ? style.top : 0;
  const width = typeof style.width === 'number' ? style.width : 0;
  const height = typeof style.height === 'number' ? style.height : 0;
  const absX = originX + left;
  const absY = originY + top;
  if (typeof node.text === 'string' && node.text.includes(labelMatch)) {
    return { x: absX + Math.max(width, 2) / 2, y: absY + Math.max(height, 2) / 2 };
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const hit = findTextCenter(child, labelMatch, absX, absY);
      if (hit) return hit;
    }
  }
  return null;
}

let swiftDataTapSeq = 1;
function tapButton(app: SwiftWasmAppHandle, label: string): { ok: true; scene: any } | { ok: false } {
  const scene = app.getCommitScene();
  const pt = findTextCenter(scene, label);
  if (!pt) return { ok: false };
  const t = swiftDataTapSeq++ * 0.1;
  app.dispatchTouch(OP_TOUCH_PHASE.BEGAN, pt.x, pt.y, t, 1);
  app.dispatchTouch(OP_TOUCH_PHASE.ENDED, pt.x, pt.y, t + 0.02, 1);
  app.runLoopTick({ timestamp: t + 0.04 });
  return { ok: true, scene: app.render(390, 844, 2) };
}

const WORKSPACE_ROOT = path.resolve(import.meta.dir, '../../..');
const createdTempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdTempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of createdTempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Collects all `text` strings from an OpenPeach SwiftUI SceneTree JSON payload.
 */
function collectAllTexts(node: any, out: string[] = []): string[] {
  if (!node || typeof node !== 'object') return out;
  if (typeof node.text === 'string' && node.text.length > 0) {
    out.push(node.text);
  }
  if (typeof node.label === 'string' && node.label.length > 0) {
    out.push(node.label);
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectAllTexts(child, out);
    }
  }
  return out;
}

/**
 * Minimal spec-faithful IndexedDB mock (`IDBFactory`) for testing browser
 * `openpeach-swiftdata-<previewId>` persistence and restart hydration under Bun.
 */
function createMockIndexedDB(): { factory: IDBFactory; databases: Map<string, Map<string, Map<string, any>>> } {
  const databases = new Map<string, Map<string, Map<string, any>>>();

  const makeReq = <T>(exec: () => T): IDBRequest<T> => {
    const req: any = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
    };
    queueMicrotask(() => {
      try {
        req.result = exec();
        req.onsuccess?.({ target: req });
      } catch (err) {
        req.error = err;
        req.onerror?.({ target: req });
      }
    });
    return req as IDBRequest<T>;
  };

  const factory: any = {
    open(name: string, _version?: number) {
      const openReq: any = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        const isNew = !databases.has(name);
        if (isNew) {
          databases.set(name, new Map());
        }
        const stores = databases.get(name)!;

        const db: any = {
          name,
          objectStoreNames: {
            contains: (storeName: string) => stores.has(storeName),
          },
          createObjectStore(storeName: string) {
            if (!stores.has(storeName)) {
              stores.set(storeName, new Map());
            }
            return {};
          },
          transaction(storeName: string, _mode: IDBTransactionMode) {
            const tx: any = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              error: null,
              objectStore(sName: string) {
                if (!stores.has(sName)) {
                  stores.set(sName, new Map());
                }
                const storeMap = stores.get(sName)!;
                return {
                  put(record: any) {
                    return makeReq(() => {
                      storeMap.set(record.rowKey, structuredClone(record));
                      return record.rowKey;
                    });
                  },
                  delete(key: string) {
                    return makeReq(() => {
                      storeMap.delete(key);
                      return undefined;
                    });
                  },
                  clear() {
                    return makeReq(() => {
                      storeMap.clear();
                      return undefined;
                    });
                  },
                  getAll() {
                    return makeReq(() => Array.from(storeMap.values()).map((v) => structuredClone(v)));
                  },
                };
              },
            };
            queueMicrotask(() => {
              queueMicrotask(() => {
                tx.oncomplete?.({ target: tx });
              });
            });
            return tx;
          },
          close() {},
        };

        openReq.result = db;
        if (isNew) {
          openReq.onupgradeneeded?.({ target: openReq });
        }
        openReq.onsuccess?.({ target: openReq });
      });
      return openReq;
    },
  };

  return { factory: factory as IDBFactory, databases };
}

const SWIFTDATA_BOOK_APP_SOURCE = `import SwiftUI
import SwiftData

@Model
final class Book {
    var title: String
    var rating: Int

    init(title: String, rating: Int = 5) {
        self.title = title
        self.rating = rating
    }
}

struct BookLibraryView: View {
    @Environment(\\.modelContext) private var modelContext
    @Query(sort: \\Book.title, order: .forward) private var books: [Book]
    @State private var lastStatus: String = "ready"

    var body: some View {
        VStack(spacing: 8) {
            Text("Count: \\(books.count)")
            Text("Status: \\(lastStatus)")
            ForEach(books) { book in
                Text("Book: \\(book.title) (\\(book.rating))")
            }
            VStack(spacing: 4) {
                Button("Add Dune") {
                    let b = Book(title: "Dune", rating: 5)
                    modelContext.insert(b)
                    try? modelContext.save()
                    lastStatus = "added-dune"
                }
                Button("Add Foundation") {
                    let b = Book(title: "Foundation", rating: 4)
                    modelContext.insert(b)
                    try? modelContext.save()
                    lastStatus = "added-foundation"
                }
                Button("Delete First") {
                    if let first = books.first {
                        modelContext.delete(first)
                        try? modelContext.save()
                        lastStatus = "deleted-first"
                    }
                }
            }
            VStack(spacing: 4) {
                Button("Check High Rated") {
                    let pred = #Predicate<Book> { $0.rating >= 5 }
                    let matches = (try? modelContext.fetch(FetchDescriptor<Book>(predicate: pred))) ?? []
                    lastStatus = "HighRated: \\(matches.count)"
                }
                Button("Delete Already Deleted") {
                    let ghostId = PersistentIdentifier(entityName: "Book", id: "non-existent-book-id")
                    modelContext.delete(id: ghostId)
                    modelContext.delete(id: ghostId)
                    lastStatus = "deleted-ghost-ok"
                }
                Button("Query Invalid Filter") {
                    do {
                        _ = try modelContext.fetch(FetchDescriptor<Book>(rawFilterJSON: "{corrupted"))
                        lastStatus = "FilterError: none"
                    } catch SwiftDataError.invalidFilter {
                        lastStatus = "FilterError: invalidFilter"
                    } catch {
                        lastStatus = "FilterError: other"
                    }
                }
            }
        }
    }
}

@main
struct BookLibraryApp: App {
    var body: some Scene {
        WindowGroup {
            BookLibraryView()
                .modelContainer(for: Book.self)
        }
    }
}
`;

let compiledWasmBytes: Uint8Array | null = null;

async function ensureCompiledBookAppWasm(): Promise<Uint8Array> {
  if (compiledWasmBytes) return compiledWasmBytes;
  const fixtureDir = makeTempDir('op-t14-swiftdata-app-');
  fs.writeFileSync(path.join(fixtureDir, 'BookLibraryApp.swift'), SWIFTDATA_BOOK_APP_SOURCE, 'utf8');

  const buildResult = await buildSwiftWasmProject(fixtureDir, {
    workspaceRoot: WORKSPACE_ROOT,
  });
  expect(fs.existsSync(buildResult.wasmPath)).toBe(true);
  expect(buildResult.wasmBytesSize).toBeGreaterThan(0);
  compiledWasmBytes = new Uint8Array(fs.readFileSync(buildResult.wasmPath));
  return compiledWasmBytes;
}

function detectSwiftWasmSdk(): boolean {
  try {
    const proc = Bun.spawnSync(['swift', 'sdk', 'list'], { stdout: 'pipe', stderr: 'pipe' });
    if (proc.exitCode !== 0) return false;
    return new TextDecoder().decode(proc.stdout).toLowerCase().includes('wasm');
  } catch {
    return false;
  }
}

const HAS_SWIFTWASM_SDK = detectSwiftWasmSdk();

describe('Todo 14: @Model Macro Plugin Expansion & SwiftData Runtime (bun:sqlite + IndexedDB)', () => {
  test.skipIf(!HAS_SWIFTWASM_SDK)(
    'Happy path + Failure path (bun:sqlite): @Model Book compiles to SwiftWasm, inserts 2 books, deletes 1, persists across Wasm restart, and handles corrupted filter / double-delete safely',
    async () => {
      const wasmBytes = await ensureCompiledBookAppWasm();
      const storageDir = makeTempDir('op-t14-sqlite-');
      const previewId = 't14-books-happy';

      // --- Session 1: Insert 2 books, test #Predicate, delete 1 book ---
      const store1 = await createSwiftDataHostStore({
        previewId,
        backend: 'sqlite',
        storageDir,
      });
      expect(store1.dbName).toBe(buildSwiftDataDbName(previewId));
      expect(store1.sqlitePath).toContain('openpeach-swiftdata-t14-books-happy.sqlite');

      const app1 = await instantiateSwiftWasmLandmarks({
        wasmBytes,
        swiftDataHost: store1,
      });

      const initialScene = app1.render(390, 844, 2);
      expect(collectAllTexts(initialScene.root)).toContain('Count: 0');

      const afterAdd1 = tapButton(app1, 'Add Dune');
      expect(afterAdd1.ok).toBe(true);
      if (afterAdd1.ok) {
        const texts = collectAllTexts(afterAdd1.scene.root);
        expect(texts).toContain('Count: 1');
        expect(texts).toContain('Book: Dune (5)');
      }

      const afterAdd2 = tapButton(app1, 'Add Foundation');
      expect(afterAdd2.ok).toBe(true);
      if (afterAdd2.ok) {
        const texts = collectAllTexts(afterAdd2.scene.root);
        expect(texts).toContain('Count: 2');
        expect(texts).toContain('Book: Dune (5)');
        expect(texts).toContain('Book: Foundation (4)');
      }

      // Verify #Predicate<Book> { $0.rating >= 5 } macro expansion works live
      const afterPred = tapButton(app1, 'Check High Rated');
      expect(afterPred.ok).toBe(true);
      if (afterPred.ok) {
        expect(collectAllTexts(afterPred.scene.root)).toContain('Status: HighRated: 1');
      }

      // Dispatch UI delete event on 1 book ("Dune", sorted first alphabetically)
      const afterDelete = tapButton(app1, 'Delete First');
      expect(afterDelete.ok).toBe(true);
      if (afterDelete.ok) {
        const texts = collectAllTexts(afterDelete.scene.root);
        expect(texts).toContain('Count: 1');
        expect(texts).toContain('Book: Foundation (4)');
        expect(texts).not.toContain('Book: Dune (5)');
      }

      // Close SQLite store #1 cleanly to simulate full Wasm + host restart
      store1.close();

      // --- Session 2: Restart Wasm runtime against the SAME previewId SQLite DB ---
      const store2 = await createSwiftDataHostStore({
        previewId,
        backend: 'sqlite',
        storageDir,
      });
      const app2 = await instantiateSwiftWasmLandmarks({
        wasmBytes,
        swiftDataHost: store2,
      });

      const restartedScene = app2.render(390, 844, 2);
      const restartedTexts = collectAllTexts(restartedScene.root);
      expect(restartedTexts).toContain('Count: 1');
      expect(restartedTexts).toContain('Book: Foundation (4)');
      expect(restartedTexts).not.toContain('Book: Dune (5)');

      // --- Failure path: Corrupted filter payload & double-delete on already-deleted ID ---
      const afterBadFilter = tapButton(app2, 'Query Invalid Filter');
      expect(afterBadFilter.ok).toBe(true);
      if (afterBadFilter.ok) {
        const texts = collectAllTexts(afterBadFilter.scene.root);
        expect(texts).toContain('Status: FilterError: invalidFilter');
        expect(texts).toContain('Count: 1');
      }

      const afterGhostDelete = tapButton(app2, 'Delete Already Deleted');
      expect(afterGhostDelete.ok).toBe(true);
      if (afterGhostDelete.ok) {
        const texts = collectAllTexts(afterGhostDelete.scene.root);
        expect(texts).toContain('Status: deleted-ghost-ok');
        expect(texts).toContain('Count: 1');
        expect(texts).toContain('Book: Foundation (4)');
      }

      store2.close();
    },
    120_000
  );

  test.skipIf(!HAS_SWIFTWASM_SDK)(
    'Browser IndexedDB backend: persists @Model Book rows across fresh ModelContainer & Wasm restarts and isolates previewIds',
    async () => {
      const wasmBytes = await ensureCompiledBookAppWasm();
      const { factory: mockIdb, databases } = createMockIndexedDB();

      // Session 1 on previewId = "idb-alpha"
      const store1 = await createSwiftDataHostStore({
        previewId: 'idb-alpha',
        backend: 'indexeddb',
        indexedDB: mockIdb,
      });
      expect(store1.dbName).toBe('openpeach-swiftdata-idb-alpha');

      const app1 = await instantiateSwiftWasmLandmarks({
        wasmBytes,
        swiftDataHost: store1,
      });
      app1.render(390, 844, 2);
      expect(tapButton(app1, 'Add Dune').ok).toBe(true);
      expect(tapButton(app1, 'Add Foundation').ok).toBe(true);
      expect(tapButton(app1, 'Delete First').ok).toBe(true);
      await store1.flush();
      store1.close();

      expect(databases.has('openpeach-swiftdata-idb-alpha')).toBe(true);

      // Session 2 on SAME previewId = "idb-alpha" -> hydrates from IndexedDB
      const store2 = await createSwiftDataHostStore({
        previewId: 'idb-alpha',
        backend: 'indexeddb',
        indexedDB: mockIdb,
      });
      const app2 = await instantiateSwiftWasmLandmarks({
        wasmBytes,
        swiftDataHost: store2,
      });
      const scene2 = app2.render(390, 844, 2);
      const texts2 = collectAllTexts(scene2.root);
      expect(texts2).toContain('Count: 1');
      expect(texts2).toContain('Book: Foundation (4)');
      store2.close();

      // Session 3 on DIFFERENT previewId = "idb-beta" -> completely isolated (0 books)
      const storeBeta = await createSwiftDataHostStore({
        previewId: 'idb-beta',
        backend: 'indexeddb',
        indexedDB: mockIdb,
      });
      const appBeta = await instantiateSwiftWasmLandmarks({
        wasmBytes,
        swiftDataHost: storeBeta,
      });
      const sceneBeta = appBeta.render(390, 844, 2);
      expect(collectAllTexts(sceneBeta.root)).toContain('Count: 0');
      storeBeta.close();
    },
    60_000
  );

  test('SwiftDataHostStore SQLite previewId isolation, CRUD/filter/sort, failure paths, and browser bundling', async () => {
    const storageDir = makeTempDir('op-t14-isolation-');
    const storeA = await createSwiftDataHostStore({
      previewId: 'preview-a',
      backend: 'sqlite',
      storageDir,
    });
    const storeB = await createSwiftDataHostStore({
      previewId: 'preview-b',
      backend: 'sqlite',
      storageDir,
    });

    expect(storeA.exec({ op: 'upsert', entity: 'Book', id: 'b1', properties: { title: 'Dune', rating: 5 } })).toEqual({
      ok: true,
      affected: 1,
    });
    expect(storeA.exec({ op: 'upsert', entity: 'Book', id: 'b2', properties: { title: 'Neuromancer', rating: 4 } })).toEqual({
      ok: true,
      affected: 1,
    });

    // preview-b must NOT see preview-a's rows
    const rowsB = storeB.query({ entity: 'Book' });
    expect(rowsB.ok).toBe(true);
    expect(rowsB.rows).toEqual([]);

    // Structured filter + sort
    const filtered = storeA.query({
      entity: 'Book',
      filter: { rating: { gte: 4 } },
      sort: [{ property: 'rating', order: 'desc' }],
    });
    expect(filtered.ok).toBe(true);
    expect(filtered.rows?.map((r) => r.properties.title)).toEqual(['Dune', 'Neuromancer']);

    // Failure path: corrupted rawFilterJSON and unsupported operator
    const badJson = storeA.query({ entity: 'Book', rawFilterJSON: '{not-valid-json' });
    expect(badJson.ok).toBe(false);
    expect(badJson.code).toBe('INVALID_FILTER');

    const badOp = storeA.query({
      entity: 'Book',
      filter: { field: 'rating', op: 'drop_table', value: 1 },
    });
    expect(badOp.ok).toBe(false);
    expect(badOp.code).toBe('INVALID_FILTER');

    // Failure path: deleting an already-deleted row returns affected: 0 with zero error
    expect(storeA.exec({ op: 'delete', entity: 'Book', id: 'b1' })).toEqual({ ok: true, affected: 1 });
    expect(storeA.exec({ op: 'delete', entity: 'Book', id: 'b1' })).toEqual({ ok: true, affected: 0 });

    storeA.close();
    storeB.close();

    // Verify browser-safe bundling of swiftdata-host.ts (zero bun:sqlite/node:* static imports)
    const buildRes = await Bun.build({
      entrypoints: [path.join(WORKSPACE_ROOT, 'packages/core/src/swiftdata-host.ts')],
      target: 'browser',
    });
    expect(buildRes.success).toBe(true);
    expect(buildRes.outputs.length).toBeGreaterThan(0);
  });
});
