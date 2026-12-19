import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HmrWatcher, type HmrBroadcastMessage } from '../src/hmr-watcher.ts';

function createTempRnProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-hmr-stop-race-'));
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'hmr-stop-race-app',
      version: '1.0.0',
      main: 'App.tsx',
      dependencies: { react: '^19.0.0', 'react-native': '^0.79.0' },
    })
  );
  fs.writeFileSync(
    path.join(dir, 'App.tsx'),
    `import React from 'react';
import { View, Text } from 'react-native';
export default function App() {
  return <View testID="root"><Text>Hello v1</Text></View>;
}
`
  );
  return dir;
}

describe('HmrWatcher stop() during in-flight rebuild invariant', () => {
  test('stop() suppresses hmr_update/hmr_error emissions and leaves no mounted root from an in-flight rebuild', async () => {
    const projectDir = createTempRnProject();
    const emittedAfterStop: HmrBroadcastMessage[] = [];
    let stopped = false;

    const watcher = new HmrWatcher({
      projectDir,
      watch: false,
      onMessage: (msg) => {
        if (stopped) {
          emittedAfterStop.push(msg);
        }
      },
    });

    try {
      await watcher.start();

      // Trigger an async rebuild directly (same path as debounce callback) and immediately call stop()
      const internal = watcher as unknown as {
        handleChange: (changedFile: string, detectedAt: number) => Promise<void>;
        root: { isUnmounted: () => boolean } | null;
      };

      const rebuildPromise = internal.handleChange('App.tsx', performance.now());
      stopped = true;
      await watcher.stop();
      await rebuildPromise;

      expect(emittedAfterStop).toEqual([]);
      expect(internal.root).toBeNull();
    } finally {
      await watcher.stop();
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
  });
});
