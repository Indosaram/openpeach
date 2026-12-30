/** The type is kept because an activity asking for a float extra finds none when it was given an int. */
export type IntentExtra =
  | { type: 'string'; value: string }
  | { type: 'boolean'; value: boolean }
  | { type: 'int' | 'float'; value: number }
  /** Text, since a Java long holds more digits than a JavaScript number. */
  | { type: 'long'; value: string };
export type IntentExtras = Readonly<Record<string, IntentExtra>>;

const EXTRA_FLAGS = ['--es', '--ez', '--ei', '--el', '--ef'];

/**
 * Reads launch extras in `adb shell am start` syntax, so a project's own scripts can be copied as they are:
 * `--es NAME text`, `--ez NAME true`, `--ei NAME 1`, `--el NAME 1`, `--ef NAME 1.5`.
 */
export function parseIntentExtras(args: readonly string[]): IntentExtras {
  const extras = new Map<string, IntentExtra>();
  for (let at = 0; at < args.length; at += 3) {
    const [flag, name, value] = [args[at], args[at + 1], args[at + 2]];
    if (!EXTRA_FLAGS.includes(flag ?? '')) throw new Error(`${flag} is no intent extra. Use ${EXTRA_FLAGS.join(', ')}`);
    if (name === undefined || value === undefined) throw new Error(`${flag} takes a name and a value`);
    switch (flag) {
      case '--es':
        extras.set(name, { type: 'string', value });
        break;
      case '--ez':
        if (value !== 'true' && value !== 'false') throw new Error(`--ez ${name} is true or false, not ${value}`);
        extras.set(name, { type: 'boolean', value: value === 'true' });
        break;
      case '--ei':
        extras.set(name, { type: 'int', value: Number(wholeNumber(flag, name, value, 32)) });
        break;
      case '--el':
        extras.set(name, { type: 'long', value: String(wholeNumber(flag, name, value, 64)) });
        break;
      case '--ef':
        if (value.trim() === '' || !Number.isFinite(Number(value))) throw new Error(`--ef ${name} is a number, not ${value}`);
        extras.set(name, { type: 'float', value: Number(value) });
        break;
    }
  }
  return Object.fromEntries(extras);
}

/** Reads what a Java int or long holds, as `am` does with Integer.valueOf and Long.valueOf. */
function wholeNumber(flag: string, name: string, value: string, bits: 32 | 64): bigint {
  if (!/^[+-]?\d+$/.test(value)) throw new Error(`${flag} ${name} is a whole number, not ${value}`);
  const number = BigInt(value.replace(/^\+/, ''));
  if (BigInt.asIntN(bits, number) !== number) throw new Error(`${flag} ${name} has ${bits} bits, too few for ${value}`);
  return number;
}
