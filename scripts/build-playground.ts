/**
 * OpenPeach — Static Interactive Zero-VM Playground Builder
 *
 * Generates lightweight, 100% static interactive browser previews into
 * `docs/playground/` sharing heavy immutable runtime assets (CanvasKit WASM,
 * browser runtime, compositor worker, engine WASM, fonts) in
 * `docs/_openpeach_shared/`.
 *
 * Usage:
 *   bun scripts/build-playground.ts
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildStaticPreview } from '../packages/cli/src/commands/build.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '..');
const DOCS_DIR = path.join(REPO_ROOT, 'docs');
const PLAYGROUND_DIR = path.join(DOCS_DIR, 'playground');
const SHARED_DIR = path.join(DOCS_DIR, '_openpeach_shared');
const SHARED_URL_PLACEHOLDER = '/__OPENPEACH_SHARED__/';
const SHARED_URL_RELATIVE = '../../_openpeach_shared/';

const TEXT_EXTENSIONS = new Set(['.html', '.json', '.js', '.css', '.webmanifest']);

function resetDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function rewriteSharedPlaceholder(dir: string): number {
  let touched = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      touched += rewriteSharedPlaceholder(abs);
      continue;
    }
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext)) continue;
    const raw = fs.readFileSync(abs, 'utf8');
    if (raw.includes(SHARED_URL_PLACEHOLDER)) {
      fs.writeFileSync(abs, raw.replaceAll(SHARED_URL_PLACEHOLDER, SHARED_URL_RELATIVE), 'utf8');
      touched += 1;
    }
  }
  return touched;
}

function dirSizeBytes(dir: string): number {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += dirSizeBytes(abs);
    } else if (entry.isFile()) {
      total += fs.statSync(abs).size;
    }
  }
  return total;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function createReactNativeDemoProject(baseTmp: string): string {
  const dir = path.join(baseTmp, 'rn-tasks');
  fs.mkdirSync(dir, { recursive: true });

  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify(
      {
        name: 'rn-tasks',
        version: '1.0.0',
        private: true,
        main: 'index.tsx',
        dependencies: {
          react: '^19.0.0',
          'react-native': '^0.78.0',
        },
      },
      null,
      2
    ) + '\n'
  );

  fs.writeFileSync(
    path.join(dir, 'index.tsx'),
    `import React, { useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

interface TaskItem {
  id: string;
  title: string;
  tag: 'Fabric' | 'WASM' | 'CI' | 'MCP';
  done: boolean;
}

const INITIAL_TASKS: TaskItem[] = [
  { id: '1', title: 'Render unmodified RN/Expo via CanvasKit', tag: 'Fabric', done: true },
  { id: '2', title: 'Stream zero-VM SceneTree diffs in <1s', tag: 'WASM', done: true },
  { id: '3', title: 'Post PR preview links with openpeach init-ci', tag: 'CI', done: false },
  { id: '4', title: 'Drive UI tests with openpeach mcp + describe', tag: 'MCP', done: false },
  { id: '5', title: 'Export zero-backend static builds to S3/R2', tag: 'CI', done: false },
];

export default function App() {
  const [tasks, setTasks] = useState<TaskItem[]>(INITIAL_TASKS);
  const [filter, setFilter] = useState<'All' | 'Open' | 'Done'>('All');
  const [draft, setDraft] = useState('');
  const [taps, setTaps] = useState(0);

  const visible = tasks.filter((t) => {
    if (filter === 'Open') return !t.done;
    if (filter === 'Done') return t.done;
    return true;
  });

  const completedCount = tasks.filter((t) => t.done).length;

  function addTask() {
    const trimmed = draft.trim();
    if (!trimmed) return;
    setTasks((prev) => [
      { id: String(Date.now()), title: trimmed, tag: 'Fabric', done: false },
      ...prev,
    ]);
    setDraft('');
    setTaps((n) => n + 1);
  }

  function toggleTask(id: string) {
    setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, done: !t.done } : t)));
    setTaps((n) => n + 1);
  }

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <View style={styles.headerCopy}>
          <Text style={styles.eyebrow}>REACT NATIVE · ZERO-VM</Text>
          <Text style={styles.title}>OpenPeach Tasks</Text>
        </View>
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{completedCount}/{tasks.length} Done</Text>
        </View>
      </View>

      <View style={styles.statsRow}>
        <View style={styles.statCard}>
          <Text style={styles.statValue}>34/35</Text>
          <Text style={styles.statLabel}>Apps Pass</Text>
        </View>
        <View style={styles.statCard}>
          <Text style={styles.statValue}>{taps}</Text>
          <Text style={styles.statLabel}>Live Taps</Text>
        </View>
        <View style={styles.statCard}>
          <Text style={styles.statValue}>4</Text>
          <Text style={styles.statLabel}>Frameworks</Text>
        </View>
      </View>

      <View style={styles.inputRow}>
        <TextInput
          style={styles.input}
          value={draft}
          onChangeText={setDraft}
          placeholder="Add a mobile task..."
          placeholderTextColor="#64748B"
          onSubmitEditing={addTask}
        />
        <Pressable style={styles.addBtn} onPress={addTask}>
          <Text style={styles.addBtnText}>Add</Text>
        </Pressable>
      </View>

      <View style={styles.filterRow}>
        {(['All', 'Open', 'Done'] as const).map((tab) => {
          const active = filter === tab;
          return (
            <Pressable
              key={tab}
              style={[styles.filterPill, active && styles.filterPillActive]}
              onPress={() => {
                setFilter(tab);
                setTaps((n) => n + 1);
              }}
            >
              <Text style={[styles.filterText, active && styles.filterTextActive]}>{tab}</Text>
            </Pressable>
          );
        })}
      </View>

      <ScrollView style={styles.list}>
        {visible.map((item) => (
          <Pressable
            key={item.id}
            style={[styles.card, item.done && styles.cardDone]}
            onPress={() => toggleTask(item.id)}
          >
            <View style={[styles.check, item.done && styles.checkDone]}>
              <Text style={styles.checkMark}>{item.done ? '✓' : ''}</Text>
            </View>
            <View style={styles.cardBody}>
              <Text style={[styles.cardTitle, item.done && styles.cardTitleDone]}>
                {item.title}
              </Text>
              <Text style={styles.cardTag}>{item.tag}</Text>
            </View>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#0F172A',
    paddingTop: 58,
    paddingHorizontal: 18,
    gap: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#1E293B',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 18,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  headerCopy: {
    gap: 2,
    flex: 1,
  },
  eyebrow: {
    fontSize: 10,
    fontWeight: '700',
    color: '#38BDF8',
    letterSpacing: 0.8,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    color: '#F8FAFC',
  },
  badge: {
    backgroundColor: '#0EA5E9',
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#082F49',
  },
  statsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  statCard: {
    flex: 1,
    backgroundColor: '#1E293B',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 10,
    alignItems: 'center',
    gap: 2,
  },
  statValue: {
    fontSize: 16,
    fontWeight: '700',
    color: '#F8FAFC',
  },
  statLabel: {
    fontSize: 11,
    color: '#94A3B8',
  },
  inputRow: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  input: {
    flex: 1,
    height: 42,
    backgroundColor: '#1E293B',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    color: '#F8FAFC',
    fontSize: 14,
  },
  addBtn: {
    height: 42,
    paddingHorizontal: 16,
    backgroundColor: '#FF9473',
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
  },
  filterRow: {
    flexDirection: 'row',
    gap: 8,
  },
  filterPill: {
    flex: 1,
    height: 32,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#334155',
    backgroundColor: '#1E293B',
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterPillActive: {
    backgroundColor: '#F8FAFC',
    borderColor: '#F8FAFC',
  },
  filterText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#CBD5E1',
  },
  filterTextActive: {
    color: '#0F172A',
  },
  list: {
    flex: 1,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#1E293B',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 8,
  },
  cardDone: {
    opacity: 0.72,
  },
  check: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: '#38BDF8',
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkDone: {
    backgroundColor: '#10B981',
    borderColor: '#10B981',
  },
  checkMark: {
    fontSize: 13,
    fontWeight: '700',
    color: '#052E16',
  },
  cardBody: {
    flex: 1,
    gap: 2,
  },
  cardTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#F8FAFC',
  },
  cardTitleDone: {
    color: '#94A3B8',
    textDecorationLine: 'line-through',
  },
  cardTag: {
    fontSize: 11,
    fontWeight: '600',
    color: '#38BDF8',
  },
});
`
  );

  return dir;
}

function createCapacitorDemoProject(baseTmp: string): string {
  const dir = path.join(baseTmp, 'capacitor-notes');
  const distDir = path.join(dir, 'dist');
  fs.mkdirSync(distDir, { recursive: true });

  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify(
      {
        name: 'capacitor-notes',
        version: '1.0.0',
        private: true,
        dependencies: {
          '@capacitor/core': '^7.0.0',
        },
      },
      null,
      2
    ) + '\n'
  );

  fs.writeFileSync(
    path.join(dir, 'capacitor.config.json'),
    JSON.stringify(
      {
        appId: 'dev.openpeach.notes',
        appName: 'PeachNotes',
        webDir: 'dist',
      },
      null,
      2
    ) + '\n'
  );

  fs.writeFileSync(
    path.join(distDir, 'index.html'),
    `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <title>PeachNotes — Capacitor Zero-VM</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; height: 100%; font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif; background: #F5F5F7; color: #111827; }
    .app { display: flex; flex-direction: column; height: 100%; padding: 54px 16px 18px; gap: 12px; }
    .bar { display: flex; align-items: center; justify-content: space-between; background: rgba(255,255,255,0.88); border: 1px solid rgba(17,24,39,0.08); border-radius: 16px; padding: 12px 14px; }
    .eyebrow { font-size: 10px; font-weight: 700; letter-spacing: 0.08em; color: #B5442D; text-transform: uppercase; }
    h1 { margin: 2px 0 0; font-size: 20px; font-weight: 700; }
    .pill { background: #E5F5EB; color: #006B2B; border-radius: 999px; font-size: 11px; font-weight: 700; padding: 4px 10px; }
    .compose { display: flex; gap: 8px; }
    input { flex: 1; height: 42px; border: 1px solid #D4D4D8; border-radius: 12px; padding: 0 12px; font-size: 14px; background: #FFFFFF; color: #111827; }
    button.add { height: 42px; padding: 0 16px; border: 0; border-radius: 12px; background: #111827; color: #FFFFFF; font-weight: 600; font-size: 14px; cursor: pointer; }
    .notes { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; }
    .note { background: #FFFFFF; border: 1px solid rgba(17,24,39,0.08); border-radius: 14px; padding: 12px 14px; display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; cursor: pointer; transition: transform 120ms ease; }
    .note:active { transform: scale(0.98); }
    .note.pinned { border-color: #E8795A; background: #FFF8F5; }
    .note-title { font-size: 14px; font-weight: 600; line-height: 1.35; }
    .note-meta { font-size: 11px; color: #6B7280; margin-top: 3px; }
    .pin { border: 0; background: #F3F4F6; color: #374151; border-radius: 8px; font-size: 11px; font-weight: 600; padding: 4px 8px; cursor: pointer; }
    .note.pinned .pin { background: #FFE4DC; color: #B5442D; }
    .foot { text-align: center; font-size: 11px; color: #6B7280; }
  </style>
</head>
<body>
  <div class="app">
    <div class="bar">
      <div>
        <div class="eyebrow">Capacitor · WebView Shim</div>
        <h1>PeachNotes</h1>
      </div>
      <span class="pill" id="count">3 notes</span>
    </div>
    <form class="compose" id="form">
      <input id="input" type="text" placeholder="Write a quick note..." />
      <button class="add" type="submit">Save</button>
    </form>
    <div class="notes" id="notes"></div>
    <div class="foot">Tap any note to pin · Zero mobile OS VM</div>
  </div>
  <script>
    const notes = [
      { id: 1, title: 'Zero-VM Capacitor preview ready', meta: 'Static bundle · 0 server calls', pinned: true },
      { id: 2, title: 'Test safe-area insets on iPhone 17 Pro', meta: 'Status bar + home indicator shimmed', pinned: false },
      { id: 3, title: 'Wire PR previews with openpeach init-ci', meta: 'Tier 1 Web + Tier 2 XenoCI M4', pinned: false },
    ];
    const list = document.getElementById('notes');
    const count = document.getElementById('count');
    const input = document.getElementById('input');
    const form = document.getElementById('form');

    function render() {
      const sorted = [...notes].sort((a, b) => Number(b.pinned) - Number(a.pinned));
      count.textContent = notes.length + (notes.length === 1 ? ' note' : ' notes');
      list.innerHTML = sorted.map((n) => (
        '<div class="note' + (n.pinned ? ' pinned' : '') + '" data-id="' + n.id + '">' +
          '<div><div class="note-title">' + n.title.replace(/</g, '&lt;') + '</div><div class="note-meta">' + n.meta + '</div></div>' +
          '<button class="pin" type="button">' + (n.pinned ? 'Pinned' : 'Pin') + '</button>' +
        '</div>'
      )).join('');
      list.querySelectorAll('.note').forEach((el) => {
        el.addEventListener('click', () => {
          const id = Number(el.dataset.id);
          const item = notes.find((n) => n.id === id);
          if (item) { item.pinned = !item.pinned; render(); }
        });
      });
    }
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = input.value.trim();
      if (!val) return;
      notes.unshift({ id: Date.now(), title: val, meta: 'Just now · local shim', pinned: false });
      input.value = '';
      render();
    });
    render();
  </script>
</body>
</html>
`
  );

  return dir;
}

interface PlaygroundTarget {
  slug: string;
  label: string;
  framework: string;
  projectDir: string;
  device: 'iphone-17-pro' | 'pixel-9-pro';
}

async function main() {
  resetDir(PLAYGROUND_DIR);
  resetDir(SHARED_DIR);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-playground-'));
  try {
    const rnDemoDir = createReactNativeDemoProject(tmpRoot);
    const capDemoDir = createCapacitorDemoProject(tmpRoot);

    const targets: PlaygroundTarget[] = [
      {
        slug: 'counter-app',
        label: 'Liquid Glass Counter',
        framework: 'Core / UIKit IR',
        projectDir: path.join(REPO_ROOT, 'examples/counter-app'),
        device: 'iphone-17-pro',
      },
      {
        slug: 'rn-tasks',
        label: 'React Native Tasks',
        framework: 'React Native',
        projectDir: rnDemoDir,
        device: 'iphone-17-pro',
      },
      {
        slug: 'capacitor-notes',
        label: 'PeachNotes WebView',
        framework: 'Capacitor',
        projectDir: capDemoDir,
        device: 'iphone-17-pro',
      },
    ];

    const summary: Array<{ slug: string; framework: string; bytes: number; ms: number }> = [];

    for (const target of targets) {
      const outDir = path.join(PLAYGROUND_DIR, target.slug);
      const res = await buildStaticPreview({
        projectDir: target.projectDir,
        outDir,
        baseUrl: './',
        previewId: target.slug,
        device: target.device,
        workspaceRoot: REPO_ROOT,
        sharedAssetsDir: SHARED_DIR,
        sharedAssetsUrl: SHARED_URL_PLACEHOLDER,
      });
      const rewritten = rewriteSharedPlaceholder(outDir);
      const bytes = dirSizeBytes(outDir);
      summary.push({
        slug: target.slug,
        framework: res.manifest.framework,
        bytes,
        ms: res.durationMs,
      });
      console.log(
        `Built playground/${target.slug} (${res.manifest.framework}) in ${res.durationMs}ms — ${formatBytes(bytes)} (${rewritten} files rewritten)`
      );
    }

    const sharedBytes = dirSizeBytes(SHARED_DIR);
    const playgroundBytes = dirSizeBytes(PLAYGROUND_DIR);
    const totalBytes = sharedBytes + playgroundBytes;

    fs.writeFileSync(
      path.join(PLAYGROUND_DIR, 'index.json'),
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          sharedAssetsUrl: '../_openpeach_shared/',
          sharedBytes,
          playgroundBytes,
          totalBytes,
          apps: targets.map((t, i) => ({
            slug: t.slug,
            label: t.label,
            framework: summary[i]?.framework ?? t.framework,
            entry: `./${t.slug}/index.html`,
            bytes: summary[i]?.bytes ?? 0,
          })),
        },
        null,
        2
      ) + '\n'
    );

    console.log('\nTotal playground summary:');
    console.log(`  docs/_openpeach_shared/: ${formatBytes(sharedBytes)}`);
    console.log(`  docs/playground/:        ${formatBytes(playgroundBytes)}`);
    console.log(`  Combined total:          ${formatBytes(totalBytes)}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
