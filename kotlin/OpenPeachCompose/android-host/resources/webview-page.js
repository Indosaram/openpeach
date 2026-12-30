// Runs first in every document of a WebView, in the page's own world. OpenPeach calls it with what the app added:
// JavaScript interfaces, web message listeners and the settings only a page itself can follow.
(({ interfaces, listeners, storage, textZoom, secret }) => {
  const { stringify, parse } = JSON;
  const origin = self.origin;
  const post = self.__openpeachPost;
  delete self.__openpeachPost;

  // A Java method answers synchronously. Chromium stops at the debugger statement until the app's answer was written.
  let calls = 0;
  let calling = false;
  function __openpeachCall(request) {
    // Chromium runs a script of evaluateJavascript during a pause, where it can't pause again.
    if (calling) throw new Error('Java bridge method can\'t be invoked');
    const call = { id: ++calls, request, answer: null };
    calling = true;
    while (call.answer === null) debugger;
    calling = false;
    return call.answer;
  }
  const wrap = (object, methods) => {
    const made = {};
    for (const name of methods) {
      made[name] = function (...given) {
        const args = given.map((value) => (ArrayBuffer.isView(value) ? Array.from(value) : value));
        const { value, error, object: made, methods: its } = parse(__openpeachCall(stringify({ object, name, args })));
        if (error !== undefined) throw new Error(error);
        return made === undefined ? value : wrap(made, its);
      };
    }
    return made;
  };
  for (const { name, object, methods } of interfaces) self[name] = wrap(object, methods);

  const heard = new Map();
  for (const { name, origins } of listeners) {
    if (!origins.some((pattern) => new RegExp(pattern).test(origin))) continue;
    const target = new EventTarget();
    let handler = null;
    target.addEventListener('message', (event) => handler?.call(self[name], event));
    self[name] = {
      postMessage: (data) => post(stringify({ listener: name, origin, text: String(data) })),
      addEventListener: (...args) => target.addEventListener(...args),
      removeEventListener: (...args) => target.removeEventListener(...args),
      get onmessage() { return handler; },
      set onmessage(wanted) { handler = typeof wanted === 'function' ? wanted : null; },
    };
    heard.set(name, target);
  }

  const ports = new Map();
  // OpenPeach's own world shares the document's events, not its objects, so messages arrive as text.
  addEventListener(secret, (event) => {
    event.stopImmediatePropagation();
    // So the app knows that it arrived.
    event.preventDefault();
    const message = parse(event.detail);
    if (message.listener !== undefined) {
      heard.get(message.listener)?.dispatchEvent(new MessageEvent('message', { data: message.text }));
    } else if (message.port !== undefined) {
      const port = ports.get(message.port);
      if (message.closed) port?.close();
      else port?.postMessage(message.text);
    } else {
      const given = message.ports.map((id) => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = ({ data }) => post(stringify({ port: id, text: String(data) }));
        ports.set(id, port1);
        return port2;
      });
      dispatchEvent(new MessageEvent('message', { data: message.text, ports: given }));
    }
  }, true);

  if (textZoom !== 100) {
    // Android scales every text; this is the one style property that does the same.
    const zoom = new CSSStyleSheet();
    zoom.replaceSync(':root { -webkit-text-size-adjust: ' + textZoom + '% !important }');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, zoom];
  }
  if (!storage) {
    for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(self, name, { configurable: true, get: () => null });
  }
})
