/**
 * The page inside OpenPeach's device frame for an app whose windows are drawn by the Android framework: it shows
 * each frame, sends touches, wheel, keys, pasted text and an input method's words back, and lays the app's accessibility nodes over the picture so
 * browser tests and screen readers can read the screen.
 */
export function renderStagePage(prefix: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Android app</title>
<style>
  html, body { margin: 0; height: 100%; overflow: hidden; background: #000; }
  #screen { position: relative; width: 100%; height: 100%; touch-action: none; outline: none; }
  canvas { display: block; width: 100%; height: 100%; }
  #nodes { position: absolute; inset: 0; pointer-events: none; color: transparent; overflow: hidden; }
  #nodes > * { position: absolute; overflow: hidden; font-size: 1px; }
  #keyboard { position: absolute; width: 1px; height: 1px; padding: 0; border: 0; opacity: 0; resize: none; pointer-events: none; }
  #failure { position: absolute; inset: 0; margin: 0; padding: 64px 16px; overflow: auto; white-space: pre-wrap;
    font: 12px/1.5 ui-monospace, monospace; color: #fff; background: #300; }
  #failure[hidden], #failure button[hidden] { display: none; }
  #failure button { display: block; margin-top: 16px; font: inherit; }
</style>
</head>
<body>
<div id="screen"><textarea id="keyboard" aria-label="Keyboard for the app" autocapitalize="off" spellcheck="false"></textarea>
<canvas></canvas><div id="nodes"></div>
<div id="failure" role="alert" hidden><span></span><button type="button">Open the app again</button></div></div>
<script>
const prefix = ${JSON.stringify(prefix)};
const screen = document.getElementById('screen');
const canvas = document.querySelector('canvas');
const pen = canvas.getContext('2d');
const nodes = document.getElementById('nodes');
const keyboard = document.getElementById('keyboard');
const failure = document.getElementById('failure');
const reopen = failure.querySelector('button');
let shown = 0;
let size = { width: 1, height: 1 };

async function draw(frame) {
  const answer = await fetch(prefix + '/frame.png?' + frame.sequence);
  if (!answer.ok) return;
  const picture = await createImageBitmap(await answer.blob());
  if (frame.sequence < shown) return;
  shown = frame.sequence;
  size = frame;
  if (canvas.width !== picture.width || canvas.height !== picture.height) {
    canvas.width = picture.width;
    canvas.height = picture.height;
  }
  pen.drawImage(picture, 0, 0);
  failure.hidden = true;
  nodes.replaceChildren(...frame.nodes.map((node) => {
    const drawn = document.createElement('div');
    drawn.setAttribute('role', node.role);
    if (node.label) drawn.setAttribute('aria-label', node.label);
    if (node.id) drawn.dataset.testid = node.id;
    drawn.textContent = node.text || '';
    drawn.style.left = 100 * node.x / frame.width + '%';
    drawn.style.top = 100 * node.y / frame.height + '%';
    drawn.style.width = 100 * node.width / frame.width + '%';
    drawn.style.height = 100 * node.height / frame.height + '%';
    return drawn;
  }));
  document.documentElement.dataset.sequence = frame.sequence;
}

const RETRY_MS = 1000;
function listen() {
  const events = new EventSource(prefix + '/events');
  // A server that started again counts its frames from the beginning.
  events.addEventListener('open', () => { shown = 0; });
  events.addEventListener('frame', (event) => draw(JSON.parse(event.data)));
  events.addEventListener('failure', (event) => {
    const { error, canOpen } = JSON.parse(event.data);
    failure.querySelector('span').textContent = error;
    reopen.hidden = !canOpen;
    failure.hidden = false;
  });
  // The browser connects again by itself, except after an answer that isn't a stream, as from a server still starting.
  events.addEventListener('error', () => { if (events.readyState === EventSource.CLOSED) setTimeout(listen, RETRY_MS); });
}
listen();
reopen.addEventListener('click', () => fetch(prefix + '/open', { method: 'POST' }));

const waiting = [];
let sending = false;
async function send(input) {
  const last = waiting[waiting.length - 1];
  if (last && input.action === 'move' && last.action === 'move') waiting.pop();
  waiting.push(input);
  if (sending) return;
  sending = true;
  while (waiting.length) {
    await fetch(prefix + '/input', { method: 'POST', body: JSON.stringify(waiting.shift()) }).catch(() => {});
  }
  sending = false;
}
function at(event) {
  const box = screen.getBoundingClientRect();
  return { x: (event.clientX - box.left) * size.width / box.width, y: (event.clientY - box.top) * size.height / box.height };
}
let touching = false;
screen.addEventListener('pointerdown', (event) => {
  if (failure.contains(event.target)) return;
  // The keyboard keeps its focus, which a press on the picture would take.
  event.preventDefault();
  touching = true;
  screen.setPointerCapture(event.pointerId);
  keyboard.focus({ preventScroll: true });
  send({ cmd: 'touch', action: 'down', ...at(event) });
});
screen.addEventListener('pointermove', (event) => { if (touching) send({ cmd: 'touch', action: 'move', ...at(event) }); });
for (const [name, action] of [['pointerup', 'up'], ['pointercancel', 'cancel']]) {
  screen.addEventListener(name, (event) => {
    if (touching) send({ cmd: 'touch', action, ...at(event) });
    touching = false;
  });
}
screen.addEventListener('wheel', (event) => {
  event.preventDefault();
  send({ cmd: 'scroll', deltaY: event.deltaY, ...at(event) });
}, { passive: false });
screen.addEventListener('mousedown', (event) => { if (!failure.contains(event.target)) event.preventDefault(); });
// An input method, as for Korean, reports a word while it is put together and once it is done.
const type = (text) => {
  keyboard.value = '';
  send({ cmd: 'type', text });
};
keyboard.addEventListener('compositionupdate', (event) => send({ cmd: 'compose', text: event.data }));
keyboard.addEventListener('compositionend', (event) => type(event.data));
keyboard.addEventListener('input', (event) => { if (event.inputType === 'insertText' && !event.isComposing) type(event.data); });
keyboard.addEventListener('paste', (event) => {
  event.preventDefault();
  type(event.clipboardData.getData('text/plain'));
});
const INPUT_METHOD_KEYS = ['Process', 'Unidentified', 'Dead'];
screen.addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.isComposing || INPUT_METHOD_KEYS.includes(event.key) || failure.contains(event.target)) return;
  event.preventDefault();
  send(event.key.length === 1 ? { cmd: 'type', text: event.key } : { cmd: 'key', key: event.key });
});
</script>
</body>
</html>
`;
}
