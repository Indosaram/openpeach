import { describe, expect, test } from 'bun:test';
import { FrameLoop, QARunner } from '../../core/src/index.ts';
import { createDetoxDriver } from '../src/index.ts';

describe('Detox driver targets the on-screen position', () => {
  test('tapping a testID-less element inside a scaled, translated parent hits it', async () => {
    let pressed = 0;
    const loop = new FrameLoop({
      renderRoot: () => ({
        type: 'View',
        style: { width: 400, height: 800 },
        children: [
          {
            type: 'View',
            style: { translateY: 300, scale: 0.5, width: 400, height: 400 },
            children: [{ type: 'Button', text: 'Go', onPress: () => pressed++, style: { width: 400, height: 100 } }],
          },
        ],
      }),
    });
    loop.step();
    const { by, element } = createDetoxDriver(new QARunner(loop));
    await element(by.text('Go')).tap();
    expect(pressed).toBe(1);
  });
});
