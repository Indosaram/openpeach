import fs from 'node:fs';
import path from 'node:path';
import { IGNORED_WATCH_DIRS } from './hmr-watcher.ts';

const DEBOUNCE_MS = 150;
/** Files outside a source set that change what a Gradle or CMake build makes. */
const BUILD_FILE = /(^CMakeLists\.txt|\.(gradle|kts|toml|properties|pro|cmake|mk))$/;
/** Source sets of the project's own tests, which a running app has nothing of. */
const TEST_SET = /^(test|androidTest)/;
/** What the Android and Kotlin plugins write beside a project's sources. */
const PLUGIN_DIRS = new Set(['.cxx', '.kotlin', 'captures']);

/** Whether a file of a Gradle project, named from its root, is part of the running app: any source, resource, asset, manifest or build file. */
export function isGradleSource(name: string): boolean {
  const parts = name.replaceAll('\\', '/').split('/');
  const file = parts.at(-1) ?? '';
  if (file === '' || file.startsWith('.') || /(~|\.tmp|\.swp)$/.test(file)) return false;
  if (parts.some((part) => IGNORED_WATCH_DIRS.has(part) || PLUGIN_DIRS.has(part))) return false;
  const src = parts.indexOf('src');
  if (src >= 0 && src < parts.length - 1) return !TEST_SET.test(parts[src + 1] ?? '');
  return BUILD_FILE.test(file);
}

/** Watches the files a Gradle build reads, in its project and in the folders outside it that a build named. */
export class SourceWatcher {
  private readonly projectDir: string;
  private readonly onChange: (files: string[]) => void;
  private readonly project: fs.FSWatcher;
  private readonly outside = new Map<string, fs.FSWatcher>();
  /** What each file held last. A build may write its own sources again with the same content. */
  private readonly contents = new Map<string, string>();
  private readonly waiting = new Set<string>();
  private debounce: ReturnType<typeof setTimeout> | null = null;

  constructor(projectDir: string, onChange: (files: string[]) => void) {
    this.projectDir = projectDir;
    this.onChange = onChange;
    this.project = fs.watch(projectDir, { recursive: true }, (_event, name) => {
      if (name && isGradleSource(String(name))) this.changed(path.join(projectDir, String(name)));
    });
  }

  /** Also watches these folders, each without the ones in it, in place of the last ones. */
  follow(dirs: readonly string[]): void {
    const wanted = new Set(dirs.filter((dir) => fs.existsSync(dir)));
    for (const [dir, watcher] of this.outside) {
      if (wanted.has(dir)) continue;
      watcher.close();
      this.outside.delete(dir);
    }
    for (const dir of wanted) {
      if (this.outside.has(dir)) continue;
      this.outside.set(dir, fs.watch(dir, (_event, name) => {
        if (name && !/^\.|(~|\.tmp|\.swp)$/.test(String(name))) this.changed(path.join(dir, String(name)));
      }));
    }
  }

  close(): void {
    if (this.debounce) clearTimeout(this.debounce);
    this.project.close();
    for (const watcher of this.outside.values()) watcher.close();
    this.outside.clear();
  }

  private changed(file: string): void {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) return;
    const content = stat ? Bun.hash(fs.readFileSync(file)).toString() : 'gone';
    if (this.contents.get(file) === content) return;
    this.contents.set(file, content);
    this.waiting.add(path.relative(this.projectDir, file));
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      const files = [...this.waiting];
      this.waiting.clear();
      this.onChange(files);
    }, DEBOUNCE_MS);
  }
}
