// Generates src/runtime/generated/vector-icons/<package>@<version>/ from the icon fonts and
// glyphmaps a published icon package ships, for apps whose node_modules are not installed.
//
//   bun packages/react-native/native/vector-icon-extract.ts <package> <version> [<package> <version> ...]
//   bun packages/react-native/native/vector-icon-extract.ts --expo-sdk <major> [<major> ...]
//
// The tarball is the registry's `dist.tarball` for <package>@<version>, checked against its
// `dist.integrity`; every family module the package ships is
// read with vectorIconFamilySources and every glyph of its glyphmap with readVectorIconFont
// (outlines identical to fontTools' SVGPathPen). One gzipped VectorIconFont per family font, plus
// index.json with the tarball integrity and, for FontAwesome 5/6, the style metadata.
// `--expo-sdk` records the @expo/vector-icons and expo-router ranges each Expo SDK pins
// (expo/bundledNativeModules.json).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { readVectorIconFont, vectorIconFamilySources } from '../src/runtime/vector-icon-glyphs.ts';

const GENERATED = join(import.meta.dir, '../src/runtime/generated/vector-icons');

async function run(cmd: string[], cwd: string): Promise<string> {
  const proc = Bun.spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`${cmd.join(' ')} failed (${code}): ${err}`);
  return out;
}

async function extractPackage(pkg: string, version: string): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), 'vector-icon-extract-'));
  try {
    const meta = (await (await fetch(`https://registry.npmjs.org/${pkg.replace('/', '%2f')}/${version}`)).json()) as {
      dist: { tarball: string; integrity: string };
    };
    const tarball = new Uint8Array(await (await fetch(meta.dist.tarball)).arrayBuffer());
    const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
    if (integrity !== meta.dist.integrity) throw new Error(`${pkg}@${version}: tarball integrity mismatch`);
    writeFileSync(join(work, 'package.tgz'), tarball);
    await run(['tar', '-xzf', 'package.tgz'], work);
    const packageDir = join(work, 'package');
    const families = vectorIconFamilySources(packageDir);
    const outDir = join(GENERATED, `${pkg.replace('/', '+')}@${version}`);
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    const index: Record<string, { fonts: Record<string, string>; meta?: Record<string, string[]> }> = {};
    let glyphCount = 0;
    for (const [family, source] of Object.entries(families)) {
      const fonts: Record<string, string> = {};
      for (const [style, ttf] of Object.entries(source.fonts)) {
        const file = style === 'default' ? `${family}.json.gz` : `${family}.${style}.json.gz`;
        const font = readVectorIconFont(ttf, source.glyphmap, `${pkg}@${version} ${basename(ttf)}`);
        glyphCount += Object.keys(font.glyphs).length;
        // gzipSync writes mtime 0, so the same tarball gives byte-identical files.
        writeFileSync(join(outDir, file), gzipSync(JSON.stringify(font), { level: 9 }));
        fonts[style] = file;
      }
      index[family] = source.meta
        ? { fonts, meta: JSON.parse(readFileSync(source.meta, 'utf8')) as Record<string, string[]> }
        : { fonts };
    }
    writeFileSync(
      join(outDir, 'index.json'),
      JSON.stringify(
        {
          source: 'packages/react-native/native/vector-icon-extract.ts',
          package: pkg,
          version,
          integrity,
          families: index,
        },
        null,
        2
      ) + '\n'
    );
    console.log(`${pkg}@${version}: ${Object.keys(index).length} families, ${glyphCount} glyphs`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function recordExpoSdks(majors: string[]): Promise<void> {
  const out: Record<string, { expo: string; range: string; expoRouter?: string }> = {};
  for (const major of majors) {
    const pkg = (await (await fetch(`https://unpkg.com/expo@${major}/package.json`)).json()) as { version: string };
    const bundled = (await (
      await fetch(`https://unpkg.com/expo@${pkg.version}/bundledNativeModules.json`)
    ).json()) as Record<string, string>;
    const range = bundled['@expo/vector-icons'];
    if (!range) throw new Error(`expo@${pkg.version} bundledNativeModules.json has no @expo/vector-icons`);
    const expoRouter = bundled['expo-router'];
    out[major] = expoRouter ? { expo: pkg.version, range, expoRouter } : { expo: pkg.version, range };
  }
  writeFileSync(
    join(GENERATED, 'expo-sdk.json'),
    JSON.stringify({ source: 'expo/bundledNativeModules.json (unpkg.com)', sdks: out }, null, 2) + '\n'
  );
  console.log(`expo-sdk.json: ${Object.keys(out).length} SDKs`);
}

const args = process.argv.slice(2);
if (args[0] === '--expo-sdk') {
  await recordExpoSdks(args.slice(1));
} else {
  if (args.length === 0 || args.length % 2 !== 0) {
    throw new Error('usage: vector-icon-extract.ts <package> <version> [...] | --expo-sdk <major> [...]');
  }
  for (let i = 0; i < args.length; i += 2) await extractPackage(args[i]!, args[i + 1]!);
}
