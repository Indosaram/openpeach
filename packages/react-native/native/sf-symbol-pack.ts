// Packs sf-symbol-extract.swift output into the lazily loaded glyph data under
// src/runtime/generated/sf-symbols/ (read by src/runtime/generated/sf-symbols.ts).
//
//   bun packages/react-native/native/sf-symbol-pack.ts <set> <extract.json> <aliases.json>
//
// <set> is a directory name (`symbol-view`, `tab-bar`). Glyphs are sharded by the first character
// of the symbol name and gzipped so a lookup decompresses only the shard holding that name.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

interface Extract {
  runtime: string;
  configuration: Record<string, string | number>;
  missing: string[];
  residual: Record<string, number>;
  glyphs: Record<string, { width: number; height: number; d: string }>;
}

const [set, extractPath, aliasesPath] = process.argv.slice(2);
if (!set || !extractPath || !aliasesPath) {
  throw new Error('usage: sf-symbol-pack.ts <set> <extract.json> <aliases.json>');
}
const root = join(import.meta.dir, '../src/runtime/generated/sf-symbols');
const extract = JSON.parse(readFileSync(extractPath, 'utf8')) as Extract;
const aliases = JSON.parse(readFileSync(aliasesPath, 'utf8')) as Record<string, string>;

const shards = new Map<string, Record<string, [number, number, string]>>();
for (const name of Object.keys(extract.glyphs).sort()) {
  const glyph = extract.glyphs[name]!;
  const key = name[0]!;
  const shard = shards.get(key) ?? {};
  shard[name] = [glyph.width, glyph.height, glyph.d];
  shards.set(key, shard);
}

const dir = join(root, set);
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
for (const [key, shard] of shards) {
  // gzip mtime is 0 in node's gzipSync, so identical input gives byte-identical files.
  writeFileSync(join(dir, `${key}.json.gz`), gzipSync(JSON.stringify(shard), { level: 9 }));
}
writeFileSync(
  join(dir, 'index.json'),
  JSON.stringify(
    {
      source: 'packages/react-native/native/sf-symbol-extract.swift',
      runtime: extract.runtime,
      device: 'iPhone 17 Pro Simulator (@3x)',
      configuration: extract.configuration,
      symbolCount: Object.keys(extract.glyphs).length,
      missing: extract.missing,
      residual: extract.residual,
      shards: [...shards.keys()].sort(),
    },
    null,
    2
  ) + '\n'
);
writeFileSync(join(root, 'aliases.json'), JSON.stringify(aliases, Object.keys(aliases).sort(), 2) + '\n');
console.log(`${set}: ${Object.keys(extract.glyphs).length} symbols in ${shards.size} shards, ${Object.keys(aliases).length} aliases`);
