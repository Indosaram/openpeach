// Runs in every document of a WebView in OpenPeach's own world, which the page can't see. It tells the app's view
// what Android's WebView would know about the page: how tall it is, how far it scrolled, its title and its focus.
(() => {
  const tell = self.__openpeachObserved;
  if (self !== top) return;
  let last = '';
  const say = () => {
    const root = document.documentElement;
    if (!root) return;
    const page = document.scrollingElement ?? root;
    const focused = document.activeElement;
    const now = JSON.stringify({
      x: scrollX, y: scrollY, width: page.scrollWidth, height: page.scrollHeight, natural: Math.ceil(root.getBoundingClientRect().height),
      title: document.title,
      editable: Boolean(focused && (focused.isContentEditable || (focused.matches('input,textarea') && !focused.readOnly && !focused.disabled))),
    });
    if (now !== last) tell((last = now));
  };
  const sizes = new ResizeObserver(say);
  const parts = new MutationObserver(() => {
    if (document.body) sizes.observe(document.body);
    say();
  });
  const begin = () => {
    sizes.observe(document.documentElement);
    parts.observe(document.documentElement, { childList: true });
    if (document.head) parts.observe(document.head, { childList: true, subtree: true, characterData: true });
    if (document.body) sizes.observe(document.body);
    say();
  };
  for (const name of ['scroll', 'focusin', 'focusout', 'resize']) addEventListener(name, () => queueMicrotask(say), { capture: true, passive: true });
  addEventListener('load', say);
  // The boxes scrolled inside the page, each with its number among the document's elements.
  const moved = new Set();
  addEventListener('scroll', ({ target }) => target instanceof Element && moved.add(target), { capture: true, passive: true });
  self.__openpeachScrolled = () => {
    for (const box of moved) if (!box.isConnected) moved.delete(box);
    if (moved.size === 0) return [];
    const all = [...document.querySelectorAll('*')];
    return [...moved].map((box) => [all.indexOf(box), box.scrollLeft, box.scrollTop]).filter(([at, left, top]) => at >= 0 && (left !== 0 || top !== 0));
  };
  // How far one finger moved, and how far what it holds scrolled with it, once that is at its end: the rest pulls on the view.
  let hold = null;
  const AXES = [
    { name: 'x', at: 'clientX', scrolled: 'scrollLeft', all: 'scrollWidth', seen: 'clientWidth' },
    { name: 'y', at: 'clientY', scrolled: 'scrollTop', all: 'scrollHeight', seen: 'clientHeight' },
  ];
  const room = (box, { scrolled, all, seen }, way) => (way > 0 ? box[scrolled] : box[all] - box[seen] - box[scrolled]) >= 1;
  // Chromium scrolls the innermost box that has room when the finger sets off, and stays with it.
  const held = (path, axis, way) => {
    const root = document.scrollingElement ?? document.documentElement;
    for (const box of path) {
      if (!(box instanceof Element) || box === root || box === document.body || box === document.documentElement) continue;
      const style = getComputedStyle(box);
      if (/^(none|pan-[a-z]+)$/.test(style.touchAction) && style.touchAction !== 'pan-' + axis.name) return null;
      if (!/^(auto|scroll)$/.test(style['overflow-' + axis.name])) continue;
      if (room(box, axis, way)) return box;
      if (style['overscroll-behavior-' + axis.name] !== 'auto') return null;
    }
    return getComputedStyle(document.documentElement)['overscroll-behavior-' + axis.name] === 'none' ? null : root;
  };
  const measure = () => {
    if (!hold || hold.move.defaultPrevented) return;
    const { from, path, move, boxes } = hold;
    const pull = {};
    AXES.forEach((axis, at) => {
      const way = move.touches[0][axis.at] - from[at];
      if (way === 0) return;
      if (boxes[at] === undefined) {
        const box = held(path, axis, way);
        boxes[at] = box && { box, start: hold.starts.get(box)?.[at] ?? box[axis.scrolled] };
      }
      if (!boxes[at] || room(boxes[at].box, axis, way)) return;
      pull[axis.name] = [way, boxes[at].box[axis.scrolled] - boxes[at].start];
    });
    const now = JSON.stringify({ pull });
    if (now !== hold.last) tell((hold.last = now));
  };
  addEventListener('touchstart', (event) => {
    const [finger] = event.touches;
    const path = event.composedPath();
    const starts = new Map([...path, document.scrollingElement].filter((box) => box instanceof Element).map((box) => [box, AXES.map(({ scrolled }) => box[scrolled])]));
    hold = event.touches.length === 1 ? { from: AXES.map(({ at }) => finger[at]), path, starts, boxes: [], last: '{"pull":{}}' } : null;
  }, { capture: true, passive: true });
  addEventListener('touchmove', (event) => {
    if (!hold) return;
    hold.move = event;
    // The compositor scrolls first, and the page hears of that with the frame after.
    requestAnimationFrame(() => requestAnimationFrame(measure));
  }, { capture: true, passive: true });
  for (const name of ['touchend', 'touchcancel']) addEventListener(name, () => (hold = null), { capture: true, passive: true });
  // The density is Chromium's page zoom here, and the lengths in a viewport tag don't grow with that (blink::ViewportDescription),
  // so they are said again in pixels. The last tag that came counts, also when it is gone.
  const lengths = /\b(width|height)(\s*=\s*)([\d.]+)/gi;
  const tags = new MutationObserver((records) => {
    const changed = records.flatMap(({ type, target, addedNodes }) => (type === 'attributes' ? [target] : [...addedNodes]));
    const tag = changed.filter((node) => node.localName === 'meta' && node.name.toLowerCase() === 'viewport').at(-1);
    if (!tag || tag.content.search(lengths) < 0) return;
    const again = tag.cloneNode();
    again.content = tag.content.replace(lengths, (_, side, is, dp) => side + is + dp * devicePixelRatio);
    tag.after(again);
    again.remove();
    tags.takeRecords();
  });
  tags.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['content', 'name'] });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', begin);
  else begin();
})();
