import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { afterAll, describe, expect, test } from 'bun:test';
import { bundleReactNativeApp, hasFlowPragma, stripFlowTypes } from '../src/bundler.ts';
import {
  bundleResolvedReactNativeProject,
  resolveReactNativeProject,
} from '../src/project-resolver.ts';
import { createOpenPeachRoot, type SceneNode } from '../src/index.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function collectAllText(root: SceneNode | null, acc: string[] = []): string[] {
  if (!root) return acc;
  if (typeof root.text === 'string' && root.text.length > 0) acc.push(root.text);
  for (const child of root.children ?? []) collectAllText(child, acc);
  return acc;
}

describe('Metro-compatible Flow type stripping in RN/Expo bundler', () => {
  test('hasFlowPragma detects @flow pragmas in leading comments only', () => {
    expect(hasFlowPragma('// @flow\nconst x = 1;')).toBe(true);
    expect(hasFlowPragma('/*\n * Copyright\n * @flow strict-local\n */\nexport const a = 1;')).toBe(true);
    expect(hasFlowPragma('#!/usr/bin/env node\n// @flow\nconst x = 1;')).toBe(true);
    expect(hasFlowPragma('const s = "@flow";\nexport default s;')).toBe(false);
    expect(hasFlowPragma('export const x = 1;')).toBe(false);
  });

  test('stripFlowTypes strips imports, exports, aliases, opaques, interfaces, declares, classes, casts, generics, and preserves JSX & line count', () => {
    const src = [
      '// @flow strict-local',
      "import React from 'react';",
      "import type { Node } from 'react';",
      "import typeof SomeDefault from './other';",
      "import { type OnlyType, typeof TypeOfVal, realHelper, type as valueNamedType } from './helpers';",
      "import DefaultOnly, { type Dropped } from './default-only';",
      '',
      'export type Config = $ReadOnly<{|',
      '  endpoint: string,',
      '  +headers?: { [string]: string },',
      '  timeoutMs?: ?number,',
      '  onEvent?: (string, ?number) => void,',
      '  ...',
      '|}>;',
      '',
      'export opaque type SpanId: string = string;',
      'export interface Tracer { start(name: string): SpanId; }',
      'declare export function nativeTrace(id: SpanId): void;',
      '',
      'export class SimpleTracer<+T: Config> implements Tracer {',
      '  +_config: T;',
      '  +enabled: boolean = true;',
      '  static defaultTimeout: number = 5000;',
      '  [string]: any;',
      '',
      '  constructor(config: T) {',
      '    this._config = config;',
      '  }',
      '',
      '  start<U>(name: string, extra?: ?U): SpanId {',
      '    const tagged: string = `${(name: any)}:${this.enabled ? 1 : 0}`;',
      '    return ((tagged: any): SpanId);',
      '  }',
      '}',
      '',
      'export const identity = <T>(x: T): T => x;',
      'export function format({ label: renamed = "ok" }: { label?: string } = {}): string {',
      '  const type = typeof renamed === "string" ? renamed : "fallback";',
      '  const re = /a:b/g;',
      '  const map = new Map<string, Array<number>>();',
      '  map.set(type, [1]);',
      '  return re.test("a:b") ? `${type}:${map.size}` : "";',
      '}',
      'export function Badge({ title, count }: { title: string, count?: ?number }): Node {',
      '  return (',
      '    <View>',
      '      <Text>{(title: any)}: {count ?? 0}</Text>',
      '    </View>',
      '  );',
      '}',
    ].join('\n');

    const stripped = stripFlowTypes(src);
    expect(stripped.split('\n').length).toBe(src.split('\n').length);

    // Must parse cleanly as plain JSX with Bun's JSX transpiler
    const transpiler = new Bun.Transpiler({ loader: 'jsx' });
    expect(() => transpiler.transformSync(stripped)).not.toThrow();

    // Runtime constructs preserved
    expect(stripped).toContain('realHelper');
    expect(stripped).toContain('type as valueNamedType');
    expect(stripped).toContain('import DefaultOnly');
    expect(stripped).not.toContain('OnlyType');
    expect(stripped).not.toContain('TypeOfVal');
    expect(stripped).not.toContain('Dropped');
    expect(stripped).not.toContain('opaque');
    expect(stripped).not.toContain('implements');
    expect(stripped).toContain('enabled');
    expect(stripped).toContain('const type = typeof renamed === "string" ? renamed : "fallback"');
    expect(stripped).toContain('{ title, count }');
    expect(stripped).toContain('{(title     )}: {count ?? 0}');
  });

  test('bundles plain .js dependencies in node_modules containing Flow types (with and without @flow pragma)', async () => {
    const projectDir = makeTempDir('openpeach-flow-dep-');
    const depWithPragmaDir = path.join(projectDir, 'node_modules', 'flow-telemetry-lib');
    const depWithoutPragmaDir = path.join(projectDir, 'node_modules', 'unmarked-flow-util');
    fs.mkdirSync(depWithPragmaDir, { recursive: true });
    fs.mkdirSync(depWithoutPragmaDir, { recursive: true });

    fs.writeFileSync(
      path.join(projectDir, 'package.json'),
      JSON.stringify({
        name: 'flow-dep-app',
        main: 'App.js',
        dependencies: {
          react: '19.0.0',
          'react-native': '0.76.0',
          'flow-telemetry-lib': '1.0.0',
          'unmarked-flow-util': '1.0.0',
        },
      })
    );

    // Dependency 1: plain .js with @flow strict-local, exact types, maybe types, casts, class fields, generics
    fs.writeFileSync(
      path.join(depWithPragmaDir, 'package.json'),
      JSON.stringify({ name: 'flow-telemetry-lib', version: '1.0.0', main: 'index.js' })
    );
    fs.writeFileSync(
      path.join(depWithPragmaDir, 'index.js'),
      `// @flow strict-local
import type { Span } from './types';

export type SpanOptions = $ReadOnly<{|
  serviceName: string,
  +sampleRate?: ?number,
|}>;

export opaque type TraceId: string = string;

export class DemoTracer<+T: SpanOptions> {
  +_opts: T;
  +active: boolean = true;

  constructor(opts: T) {
    this._opts = opts;
  }

  describe(label: ?string): string {
    const svc = (this._opts.serviceName: any);
    const rate = this._opts.sampleRate ?? 1;
    const bag = new Map<string, number>();
    bag.set(svc, rate);
    return \`\${svc}:\${label ?? 'default'}:\${bag.get(svc) ?? 0}:\${this.active ? 'on' : 'off'}\`;
  }
}

export const wrapTag = <T>(val: T): T => val;
`
    );

    // Dependency 2: plain .js WITHOUT @flow pragma that still uses Flow type annotations
    fs.writeFileSync(
      path.join(depWithoutPragmaDir, 'package.json'),
      JSON.stringify({ name: 'unmarked-flow-util', version: '1.0.0', main: 'index.js' })
    );
    fs.writeFileSync(
      path.join(depWithoutPragmaDir, 'index.js'),
      `export type LabelFormat = {| prefix: string |};
export function formatLabel(text: ?string, fmt: LabelFormat): string {
  const safe = (text: any) || 'empty';
  return fmt.prefix + ':' + safe;
}
`
    );

    // App.js importing both Flow-typed .js dependencies
    fs.writeFileSync(
      path.join(projectDir, 'App.js'),
      `import React from 'react';
import { View, Text } from 'react-native';
import { DemoTracer, wrapTag } from 'flow-telemetry-lib';
import { formatLabel } from 'unmarked-flow-util';

export default function App() {
  const tracer = new DemoTracer({ serviceName: 'otel-mobile', sampleRate: 0.5 });
  const summary = wrapTag(tracer.describe('home'));
  const badge = formatLabel(summary, { prefix: 'trace' });
  return (
    <View testID="flow-root">
      <Text testID="flow-output">{badge}</Text>
    </View>
  );
}
`
    );

    const resolved = resolveReactNativeProject(projectDir);
    const bundled = await bundleResolvedReactNativeProject(resolved);
    const mod = await bundled.loadModule<{ default: React.ComponentType }>();
    expect(typeof mod.default).toBe('function');

    const root = createOpenPeachRoot();
    root.render(React.createElement(mod.default));
    const texts = collectAllText(root.getSceneTree());
    expect(texts).toContain('trace:otel-mobile:home:0.5:on');
    root.unmount();

    // Also verify standalone bundleReactNativeApp with Flow .js entry file
    const directFlowEntry = path.join(projectDir, 'DirectFlow.js');
    fs.writeFileSync(
      directFlowEntry,
      `// @flow
import React from 'react';
import { Text } from 'react-native';
type Props = {| msg: ?string |};
export default function DirectFlow(props: Props): React.Node {
  return <Text>{(props.msg: any) ?? 'direct-ok'}</Text>;
}
`
    );
    const directBundle = await bundleReactNativeApp({ entryPath: directFlowEntry });
    const directMod = await directBundle.loadModule<{ default: React.ComponentType<{ msg?: string }> }>();
    const root2 = createOpenPeachRoot();
    root2.render(React.createElement(directMod.default, { msg: 'hello-flow' }));
    expect(collectAllText(root2.getSceneTree())).toContain('hello-flow');
    root2.unmount();
  });

  test('strips Flow maybe/arrow function return types on functions, class methods, and object methods (RN getNativeComponentAttributes.js:166)', () => {
    const src = [
      '// @flow',
      'function getDifferForType(',
      '  typeName: string,',
      '): ?(prevProp: any, nextProp: any) => boolean {',
      "  if (typeName === 'CGPoint') return (a, b) => a === b;",
      '  return null;',
      '}',
      '',
      'function getProcessorForType(typeName: string): ?(nextProp: any) => any {',
      "  if (typeName === 'UIColor') return (v) => v;",
      '  return null;',
      '}',
      '',
      'class AttributeResolver {',
      '  resolve(name: string): (input: number) => string {',
      '    return (input) => `${name}:${input}`;',
      '  }',
      '}',
      '',
      'const helpers = {',
      '  makeChecker(flag: boolean): ?(x: string) => boolean {',
      '    return flag ? (x) => x.length > 0 : null;',
      '  },',
      '};',
      '',
      'export { getDifferForType, getProcessorForType, AttributeResolver, helpers };',
    ].join('\n');

    const stripped = stripFlowTypes(src);
    expect(stripped.split('\n').length).toBe(src.split('\n').length);

    const transpiler = new Bun.Transpiler({ loader: 'jsx' });
    expect(() => transpiler.transformSync(stripped)).not.toThrow();

    expect(stripped).toContain('function getDifferForType(');
    expect(stripped).toContain('function getProcessorForType(typeName        )');
    expect(stripped).not.toContain('prevProp: any');
    expect(stripped).not.toContain('=> boolean {');
    expect(stripped).not.toContain('=> any {');
  });

  test('strips Flow component(...Props), renders, and hook type syntax (RN AppContainer.js:27)', () => {
    const src = [
      '// @flow strict-local',
      'import * as React from "react";',
      '',
      'export type Props = Readonly<{',
      '  children?: React.Node,',
      '  rootTag: number,',
      '}>;',
      '',
      'declare component NativeRoot(...Props);',
      'declare hook useRootTag(): number;',
      '',
      'const AppContainer: component(...Props) = __DEV__',
      '  ? require("./AppContainer-dev").default',
      '  : require("./AppContainer-prod").default;',
      '',
      'const WithRenders: component(id: string, ...Props) renders React.Node = AppContainer;',
      'const GenericComp: component<T>(value: T) renders? React.Node = AppContainer;',
      'const UseHook: hook<T>(val: T) => T = (v) => v;',
      'function renderSlot(): renders* React.Node {',
      '  return null;',
      '}',
      '',
      'export { AppContainer, WithRenders, GenericComp, UseHook, renderSlot };',
    ].join('\n');

    const stripped = stripFlowTypes(src);
    expect(stripped.split('\n').length).toBe(src.split('\n').length);

    const transpiler = new Bun.Transpiler({ loader: 'jsx' });
    expect(() => transpiler.transformSync(stripped)).not.toThrow();

    expect(stripped).toContain('const AppContainer');
    expect(stripped).toContain('= __DEV__');
    expect(stripped).not.toContain('component(...Props)');
    expect(stripped).not.toContain('renders React.Node');
    expect(stripped).not.toContain('NativeRoot');
    expect(stripped).not.toContain('useRootTag');
  });
});
