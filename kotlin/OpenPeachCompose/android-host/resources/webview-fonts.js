// Gives a page the system fonts of the Android device it runs on, where Chromium takes them from the computer it runs on.
// Runs in OpenPeach's own world of every document. Fonts arrive as bytes, because one with an address would have to pass the
// page's Content Security Policy: the default font with this script, others when a page first names them or needs their letters.
// A mutation is seen before the next script of the page runs, so a page measures text in the right default font.
(({ families, generic, fallback, blank, mark, files }) => {
  const ask = self.__openpeachObserved;
  const bytes = new Map(Object.entries(files).map(([file, words]) => [file, decode(words)]));
  const waiting = new Map();
  function decode(words) {
    return Uint8Array.fromBase64?.(words) ?? Uint8Array.from(atob(words), (letter) => letter.charCodeAt(0));
  }
  const add = (name, file, about, words) => {
    if (bytes.has(file)) {
      document.fonts.add(new FontFace(name, bytes.get(file), about));
      return;
    }
    if (!waiting.has(file)) {
      waiting.set(file, []);
      ask(JSON.stringify({ font: file, words }));
    }
    waiting.get(file).push(() => add(name, file, about));
  };
  // OpenPeach calls it with a font that was asked for.
  self.__openpeachFont = (file, words) => {
    bytes.set(file, decode(words));
    for (const then of waiting.get(file)) then();
    waiting.delete(file);
  };
  // A font in the page's own style sheet comes back drawn as on Android. A later face of the same name wins over the page's, which stays for as long as this one is on its way.
  const ABOUT = { style: 'font-style', weight: 'font-weight', stretch: 'font-stretch', unicodeRange: 'unicode-range', display: 'font-display', featureSettings: 'font-feature-settings',
    variationSettings: 'font-variation-settings', ascentOverride: 'ascent-override', descentOverride: 'descent-override', lineGapOverride: 'line-gap-override', sizeAdjust: 'size-adjust' };
  const own = new WeakSet();
  let owns = 0;
  const owned = (rule) => {
    if (own.has(rule)) return;
    own.add(rule);
    const words = /^url\("data:[^,"]*;base64,([^"]+)"\)/i.exec(rule.style.getPropertyValue('src'))?.[1];
    const name = rule.style.getPropertyValue('font-family').replace(/^["']|["']$/g, '');
    if (!words || !name) return;
    const about = Object.entries(ABOUT).map(([key, property]) => [key, rule.style.getPropertyValue(property)]).filter(([, value]) => value);
    add(name, 'page ' + ++owns, Object.fromEntries(about), words);
  };
  const given = new Set();
  const give = (name) => {
    const key = name.toLowerCase();
    if (given.has(key)) return;
    given.add(key);
    const faces = families[key] ?? families[key.replace(mark.toLowerCase(), '')];
    for (const { file, ...about } of faces ?? []) add(name, file, about);
    // The device has no such font, though this computer may: a font without letters hides it. A font of the page still wins.
    if (!faces) add(name, blank, { unicodeRange: 'U+10FFFF' });
  };

  const lists = /"[^"]*"|'[^']*'|[^,"']+/g;
  const keywords = /^(inherit|initial|unset|revert|revert-layer|math|emoji|fangsong|ui-[\w-]+)$/i;
  const quoted = (name) => '"' + name + '"';
  const spelled = (words) => {
    if (words.includes(mark)) return words;
    const names = words.match(lists)?.map((name) => name.trim()).filter(Boolean) ?? [];
    if (names.length === 0 || names.some((name) => keywords.test(name) && !name.startsWith('ui-'))) return words;
    const wanted = [];
    for (const name of names) {
      const its = Object.hasOwn(generic, name.toLowerCase()) ? generic[name.toLowerCase()] : null;
      // Names of the Apple systems, which Android passes over.
      if (/^(-apple-system|BlinkMacSystemFont|ui-[\w-]+)$/i.test(name)) continue;
      if (its) give(its);
      else if (!name.includes('(')) give(name.replace(/^["']|["']$/g, ''));
      wanted.push(...(its ? [quoted(its), name] : [name]));
    }
    // The letters no named font has come from the default font, and then from those of the device's languages.
    const last = Object.hasOwn(generic, wanted.at(-1)?.toLowerCase()) ? wanted.splice(-1) : [];
    give(generic['sans-serif']);
    const rest = [generic['sans-serif'], ...fallback.map(({ name }) => name)].map(quoted).filter((name) => !wanted.includes(name));
    return [...wanted, ...rest, ...last].join(', ');
  };
  // A custom property is a list of fonts when it ends like one.
  const isList = (name, words) => name === 'font-family' || (name.startsWith('--') && Object.hasOwn(generic, words.split(',').at(-1).trim().toLowerCase()));
  const change = (style) => {
    for (const name of [...style]) {
      const now = style.getPropertyValue(name);
      if (!isList(name, now)) continue;
      const wanted = spelled(now);
      if (wanted !== now) style.setProperty(name, wanted, style.getPropertyPriority(name));
    }
  };

  // What text without a family gets, and no smoothing of macOS, which thickens letters. The layer is named before the page's own, so it is weaker than any rule of the page.
  const LAYER = 'openpeach-device-fonts';
  const FIXED = 'code, kbd, pre, samp, tt, listing, plaintext, xmp';
  let layered = false;
  const visit = (rules, sheet) => {
    for (const rule of [...rules]) {
      const layers = rule instanceof CSSLayerBlockRule || rule instanceof CSSLayerStatementRule || rule.layerName != null;
      if (layers && !layered && sheet) {
        layered = true;
        sheet.insertRule('@layer ' + LAYER + ';', 0);
      }
      if (rule instanceof CSSFontFaceRule) owned(rule);
      else if (rule.style) change(rule.style);
      if (rule.styleSheet) read(rule.styleSheet);
      if (rule.cssRules) visit(rule.cssRules);
    }
  };
  const read = (sheet) => {
    let rules = null;
    try {
      rules = sheet?.cssRules;
    } catch {
      // Another origin's style sheet is closed to scripts, so it keeps this computer's fonts.
    }
    if (rules) visit(rules, sheet);
  };
  let fixed = false;
  const look = (element) => {
    if (!fixed && element.matches(FIXED)) {
      fixed = true;
      defaults(true);
    }
    if (element.matches('style')) read(element.sheet);
    else if (element.matches('link[rel~="stylesheet" i]')) {
      if (element.sheet) read(element.sheet);
      element.addEventListener('load', () => read(element.sheet));
    }
    if (element.style?.length) change(element.style);
    const family = element.getAttribute('font-family');
    if (family && spelled(family) !== family) element.setAttribute('font-family', spelled(family));
  };
  const letters = fallback.map(({ name, letters }) => ({ name, letters: new RegExp(letters, 'v') }));
  const text = (words) => {
    if (!/[^\0-\x7f]/.test(words ?? '')) return;
    for (const { name, letters: its } of letters) if (!given.has(name.toLowerCase()) && its.test(words)) give(name);
  };
  new MutationObserver((records) => {
    for (const { type, target, addedNodes } of records) {
      if (type === 'attributes') look(target);
      if (type === 'characterData') text(target.data);
      const style = target.closest?.('style') ?? target.parentElement?.closest('style');
      if (style) read(style.sheet);
      for (const node of addedNodes) {
        text(node.textContent);
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        look(node);
        for (const inner of node.querySelectorAll('style, link, [style], [font-family], ' + FIXED)) look(inner);
      }
    }
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['style', 'font-family'] });
  addEventListener('input', ({ target }) => text(target?.value), true);

  const standard = new CSSStyleSheet();
  const defaults = (fixed) => standard.replaceSync('@layer ' + LAYER + ' { :root { -webkit-font-smoothing: antialiased } :root, input, textarea, select, button { font-family: ' + spelled('sans-serif')
    + ' }' + (fixed ? FIXED + ' { font-family: ' + spelled('monospace') + ' }' : '') + ' }');
  defaults(false);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, standard];
})
