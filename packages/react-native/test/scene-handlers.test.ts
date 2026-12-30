import { describe, expect, test } from 'bun:test';
import React, { useState } from 'react';
import { renderFabricRoot } from '../src/fabric-renderer.ts';
import { Pressable, Text, TextInput, View } from '../src/index.ts';

type AnyComp = React.ComponentType<Record<string, unknown>>;

function collect(node: any, out: any[] = []): any[] {
  out.push(node);
  for (const child of node.children ?? []) collect(child, out);
  return out;
}

describe('Fabric scene tree handlers', () => {
  test('commit their state updates before returning and follow the latest render', () => {
    function App() {
      const [count, setCount] = useState(0);
      const [name, setName] = useState('');
      return React.createElement(
        View as unknown as AnyComp,
        null,
        React.createElement(Text as unknown as AnyComp, null, `${count} ${name}`),
        React.createElement(
          Pressable as unknown as AnyComp,
          // Reads `count` from the render it was created in, so a stale handler would stop at 1.
          { testID: 'inc', onPress: () => setCount(count + 1) },
          React.createElement(Text as unknown as AnyComp, null, 'Add'),
        ),
        React.createElement(TextInput as unknown as AnyComp, { testID: 'name', onChangeText: setName }),
      );
    }

    const root = renderFabricRoot(React.createElement(App));
    try {
      const find = (testID: string) => collect(root.getSceneTree()).find((n) => n.testID === testID);
      const texts = () => collect(root.getSceneTree()).map((n) => n.text);

      find('inc').onPress();
      expect(texts()).toContain('1 ');
      find('inc').onPress();
      expect(texts()).toContain('2 ');
      find('name').onChangeText('ab');
      expect(texts()).toContain('2 ab');
    } finally {
      root.unmount();
    }
  });
});
