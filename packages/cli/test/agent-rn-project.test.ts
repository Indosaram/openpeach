import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentSession, executeAgentAction } from '../src/commands/agent.ts';
import { findUpstreamReactNativeDir, resolveNativeWasmToolchain } from '../../core/src/native-package-builder.ts';

// A project directory is run through the Fabric wasm reactor, which needs a WASI toolchain.
function canBuildFabricWasm(): boolean {
  try {
    resolveNativeWasmToolchain();
    return findUpstreamReactNativeDir() !== null;
  } catch {
    return false;
  }
}

const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-agent-rn-'));
fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'press-app', main: 'App.js' }));
fs.writeFileSync(
  path.join(projectDir, 'App.js'),
  `import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

export default function App() {
  const [label, setLabel] = useState('Before');
  return (
    <View style={{ flex: 1, justifyContent: 'center' }}>
      <Text>{label}</Text>
      <Pressable testID="change" onPress={() => setLabel('After')}>
        <Text>Change</Text>
      </Pressable>
    </View>
  );
}
`
);

afterAll(() => {
  fs.rmSync(projectDir, { recursive: true, force: true });
});

describe('agent actions on a React Native project', () => {
  test.skipIf(!canBuildFabricWasm())('tap runs the handler and reports the changed text', async () => {
    const session = await createAgentSession({ projectDir });
    const result = await executeAgentAction(session, { action: 'tap', target: 'change' });

    expect(result.stateChanged).toBe(true);
    expect(JSON.stringify(result.description.tree)).toContain('After');
  }, 120_000);
});
