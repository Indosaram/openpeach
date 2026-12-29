import { describe, expect, test } from 'bun:test';
import { selectSimulator } from '../ipa-runner.ts';

const RUNTIME = 'com.apple.CoreSimulator.SimRuntime.iOS-18-2';

function device(name: string, udid: string, state: string = 'Booted', runtime: string = RUNTIME) {
  return { name, udid, state, runtime };
}

describe('ipa-runner: choosing the iOS Simulator', () => {
  const phone = device('iPhone 16', 'AAAA');
  const tablet = device('iPad Pro', 'BBBB');

  test('leaves the choice to discovery when at most one iOS simulator is booted', () => {
    expect(selectSimulator([])).toBeUndefined();
    expect(selectSimulator([device('iPhone 16', 'AAAA', 'Shutdown')])).toBeUndefined();
    expect(selectSimulator([phone, device('iPhone 15', 'CCCC', 'Shutdown')])).toBeUndefined();
    expect(
      selectSimulator([phone, device('Apple Watch', 'DDDD', 'Booted', 'com.apple.CoreSimulator.SimRuntime.watchOS-11-2')])
    ).toBeUndefined();
  });

  test('refuses to pick between several booted simulators and lists them', () => {
    expect(() => selectSimulator([phone, tablet])).toThrow(
      'More than one booted iOS Simulator found: iPhone 16 (AAAA), iPad Pro (BBBB). Choose one with --simulator <name|udid>.'
    );
  });

  test('uses the simulator named by the user', () => {
    expect(selectSimulator([phone, tablet], 'BBBB')).toBe('BBBB');
    expect(selectSimulator([phone, tablet], 'iPhone 16')).toBe('iPhone 16');
    expect(selectSimulator([phone, tablet], 'iPhone 15')).toBe('iPhone 15');
  });

  test('asks for a UDID when several booted simulators share the wanted name', () => {
    expect(() => selectSimulator([phone, device('iPhone 16', 'CCCC')], 'iPhone 16')).toThrow(
      'More than one booted iOS Simulator is named "iPhone 16": iPhone 16 (AAAA), iPhone 16 (CCCC). Choose one with --simulator <udid>.'
    );
  });
});
