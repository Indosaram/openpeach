/**
 * A page of an app's web view runs in a frame whose own address is `about:srcdoc`, and a page cannot
 * replace `location`, `top` or `parent`. So its scripts are read once and those names, where they mean
 * the window's, are pointed at stand-ins the frame defines (web-view-agent.ts).
 */

type Scope = 'object' | 'class' | 'import' | 'export' | 'block' | 'template' | 'group' | 'condition' | 'eval';

export interface ScriptOptions {
  /** For a module: turns a specifier into an absolute address, or returns it unchanged. */
  resolve?: (specifier: string) => string;
  /** For a module: its address, which `import.meta.url` reads. */
  url?: string;
}

/**
 * Points the window's `location`, `top` and `parent` at the stand-ins, and a module's imports at absolute addresses.
 * It goes into the page as its source text as well, for the code a page makes while it runs: nothing outside
 * the function exists there.
 */
export function rewriteScript(source: string, options: ScriptOptions = {}): string {
  const STAND_INS: Readonly<Record<string, string>> = {
    location: '__openPeachLocation',
    top: '__openPeachTop',
    parent: '__openPeachParent',
  };
  const WINDOW_NAMES = new Set(['window', 'self', 'globalThis', 'defaultView']);

  /** Whitespace, comments, strings, names, numbers and punctuation of ECMA-262; templates and regular expressions apart. */
  const TOKEN =
    /(?<space>\s+|\/\/[^\n]*|\/\*[^]*?\*\/)|(?<string>'(?:[^'\\\n]|\\[^])*'|"(?:[^"\\\n]|\\[^])*")|(?<name>#?[\w$\u0080-\uffff]+)|(?<punctuation>\.\.\.|\?\.(?!\d)|=>|\+\+|--|[^])/y;
  const REGEX = /\/(?:[^\\/[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/y;
  /** The text of a template up to its end or its next substitution. */
  const TEMPLATE = /(?:[^\\`$]|\\[^]|\$(?!\{))*(`|\$\{)/y;
  /** Names after which an expression starts, so that a slash starts a regular expression and a brace an object. */
  const BEFORE_EXPRESSION = new Set(
    'return typeof case in of delete void throw new else do instanceof yield await default const let var extends'.split(' ')
  );

  const { resolve, url } = options;
  if (!resolve && !/\b(?:location|top|parent|eval)\b/.test(source)) return source;
  const out: string[] = [];
  const scopes: Scope[] = [];
  // The last three tokens that are not space, latest first.
  let last = '';
  let second = '';
  let third = '';
  let isClassAhead = false;
  let isEvalAhead = false;
  let bound: Set<string> | null = null;
  let at = 0;

  const push = (token: string) => {
    third = second;
    second = last;
    last = token;
  };
  /** Copies the text of a template from `at`; what is left of a broken one is copied by the caller. */
  const template = () => {
    TEMPLATE.lastIndex = at;
    const text = TEMPLATE.exec(source);
    out.push(text?.[0] ?? source.slice(at));
    at = text ? TEMPLATE.lastIndex : source.length;
    if (text?.[1] === '${') {
      scopes.push('template');
      push('(');
    } else {
      push('`');
    }
  };
  const endsOperand = () => /[\w$\u0080-\uffff)\]`'"]$|^(?:\+\+|--)$/.test(last) && !BEFORE_EXPRESSION.has(last);
  const nextToken = (): string => {
    TOKEN.lastIndex = at;
    for (let token = TOKEN.exec(source); token; token = TOKEN.exec(source)) if (token.groups!['space'] === undefined) return token[0];
    return '';
  };
  const openBrace = (): Scope => {
    if (isClassAhead) {
      isClassAhead = false;
      return 'class';
    }
    if (last === 'import' || last === 'export') return last;
    // `import a, { b } from`
    if (last === ',' && third === 'import') return 'import';
    if (last === '=>' || last === ')' || last === '' || last === 'else' || last === 'do' || /^[;{}]$/.test(last)) return 'block';
    return endsOperand() ? 'block' : 'object';
  };
  /** True for a name the script makes a variable of its own somewhere, or may; `top` and `parent` are common ones. */
  const isBound = (name: string): boolean => {
    if (!bound) {
      bound = new Set();
      const own = /(?<![.\w$])(?:(?:var|let|const|function|class)\s+|[(,[{]\s*)(top|parent)\s*(?=[,)\]};:]|=(?!=)|of\b|in\b)|(?<![.\w$])(top|parent)\s*=(?!=)/g;
      for (const [, first, other] of source.matchAll(own)) bound.add((first ?? other)!);
      for (const [, first] of source.matchAll(/\b(?:var|let|const|function|class)\s+(top|parent)\b/g)) bound.add(first!);
    }
    return bound.has(name);
  };
  const peek = (pattern: RegExp): boolean => {
    pattern.lastIndex = at;
    return pattern.test(source);
  };
  const standIn = (name: string): string => {
    const replacement = Object.hasOwn(STAND_INS, name) ? STAND_INS[name] : undefined;
    if (replacement === undefined) return name;
    if (last === '.' || last === '?.') {
      const isMember = third === '.' || third === '?.';
      if (second === 'defaultView' || (!isMember && (WINDOW_NAMES.has(second) || (name === 'location' && second === 'document')))) return replacement;
      // Any variable may hold the window; what else has a `location` gets its own back from the stand-in.
      const isVariable = !isMember && /^[\w$\u0080-\uffff]+$/.test(second) && second !== 'this' && second !== 'super';
      return name === 'location' && isVariable && peek(/\s*(?:\??\.|\[|=(?![=>]))/y) ? replacement : name;
    }
    if (name !== 'location') {
      const isCompared = last === '=' && /^[=!]$/.test(second);
      const isAsked = isCompared || peek(/\s*(?:[=!]==?|\??\.\s*(?:location|postMessage|frames|document|frameElement)\b)/y);
      return isAsked && !isBound(name) ? replacement : name;
    }
    const next = nextToken();
    if (next === '(') return name;
    const scope = scopes.at(-1);
    if (scope === 'class' && /^(?:[;{}]|static|get|set|async|\*)$/.test(last)) return name;
    if (last === '{' || last === ',') {
      if (scope === 'object') {
        if (next === ':') return name;
        if (next === ',' || next === '}' || next === '=') return `${name}:${replacement}`;
      }
      if (scope === 'import') return next === 'as' ? name : `${name} as ${replacement}`;
      if (scope === 'export') return next === 'as' ? replacement : `${replacement} as ${name}`;
    }
    return replacement;
  };

  while (at < source.length) {
    if (source[at] === '`') {
      out.push('`');
      at += 1;
      template();
      continue;
    }
    if (source[at] === '/' && source[at + 1] !== '/' && source[at + 1] !== '*' && !endsOperand()) {
      REGEX.lastIndex = at;
      const regex = REGEX.exec(source);
      if (regex) {
        out.push(regex[0]);
        at = REGEX.lastIndex;
        push(')');
        continue;
      }
    }
    TOKEN.lastIndex = at;
    const token = TOKEN.exec(source)!;
    const text = token[0];
    const { space, string, name } = token.groups!;
    at = TOKEN.lastIndex;
    if (space !== undefined) {
      out.push(text);
    } else if (string !== undefined) {
      const isSpecifier = last === 'from' || last === 'import' || (last === '(' && second === 'import');
      const key = last === '[' && (WINDOW_NAMES.has(second) || second === 'document') && peek(/\s*\]/y) ? text.slice(1, -1) : '';
      if (Object.hasOwn(STAND_INS, key)) out.push(JSON.stringify(STAND_INS[key]));
      else out.push(isSpecifier && resolve ? JSON.stringify(resolve(text.slice(1, -1))) : text);
      push(text);
    } else if (name !== undefined) {
      if (url !== undefined && name === 'url' && last === '.' && second === 'meta' && third === '.') {
        while (out.pop() !== 'import');
        out.push(JSON.stringify(url));
        push(')');
        continue;
      }
      const isEval = name === 'eval' && ((last !== '.' && last !== '?.') || WINDOW_NAMES.has(second));
      const next = isEval ? nextToken() : '';
      // Called by its name, eval sees the variables around it, so only what it is given can change.
      if (isEval && next === '(') isEvalAhead = true;
      out.push(isEval && next !== '(' && next !== ':' && next !== '=' ? '__openPeachEval' : standIn(name));
      if (name === 'class' && last !== '.' && last !== '?.') isClassAhead = true;
      push(name);
    } else {
      out.push(text);
      if (text === '{') scopes.push(openBrace());
      else if (text === '(' && isEvalAhead) {
        isEvalAhead = false;
        out.push('__openPeachScript(');
        scopes.push('eval');
      } else if (text === '(' && /^(?:if|while|for|with)$/.test(last) && second !== '.') scopes.push('condition');
      else if (text === '(' || text === '[') scopes.push('group');
      else if (text === ')' || text === ']' || text === '}') {
        const scope = scopes.pop();
        if (scope === 'template') {
          template();
          continue;
        }
        if (scope === 'eval') out.push(')');
        if (scope === 'condition') {
          // A statement follows, so a slash starts a regular expression.
          push('do');
          continue;
        }
      }
      push(text);
    }
  }
  return out.join('');
}
