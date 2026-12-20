export interface FlutterHostShimOptions {
  appName: string;
  platform?: 'ios' | 'android';
  safeArea?: { top: number; bottom: number; left: number; right: number };
  colorScheme?: 'light' | 'dark';
}

function escapeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function buildFlutterHostShimScript(opts: FlutterHostShimOptions): string {
  const initial = {
    appName: opts.appName,
    platform: opts.platform ?? 'ios',
    safeArea: opts.safeArea ?? { top: 59, bottom: 34, left: 0, right: 0 },
    colorScheme: opts.colorScheme ?? 'light',
  };

  return `(function () {
  if (window.__OPENPEACH_FLUTTER_SHIM__) return;
  window.__OPENPEACH_FLUTTER_SHIM__ = true;
  var state = ${escapeInlineJson(initial)};

  function applyState() {
    var root = document.documentElement;
    if (!root) return;
    var sa = state.safeArea || { top: 0, bottom: 0, left: 0, right: 0 };
    root.style.setProperty('--openpeach-safe-top', sa.top + 'px');
    root.style.setProperty('--openpeach-safe-bottom', sa.bottom + 'px');
    root.style.setProperty('--openpeach-safe-left', sa.left + 'px');
    root.style.setProperty('--openpeach-safe-right', sa.right + 'px');
    root.setAttribute('data-openpeach-platform', state.platform || 'ios');
    root.setAttribute('data-openpeach-theme', state.colorScheme || 'light');
  }

  window.addEventListener('message', function (ev) {
    var msg = ev && ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'openpeach:host-state') {
      if (msg.platform === 'ios' || msg.platform === 'android') state.platform = msg.platform;
      if (msg.safeArea) state.safeArea = msg.safeArea;
      if (msg.colorScheme === 'light' || msg.colorScheme === 'dark') state.colorScheme = msg.colorScheme;
      applyState();
    }
  });

  applyState();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', applyState, { once: true });
  }
})();`;
}

export function buildFlutterHostShimTag(opts: FlutterHostShimOptions): string {
  return `<script data-openpeach-flutter-shim="1">${buildFlutterHostShimScript(opts)}</script>`;
}

/**
 * Rewrites Flutter's `<base href="...">` to `./` so the web bundle loads cleanly
 * under any subpath (such as `/previews/<id>/app/` or `/__flutter_app__/`) and
 * injects the OpenPeach Flutter host bridge shim.
 */
export function injectFlutterShimIntoHtml(html: string, opts: FlutterHostShimOptions): string {
  let out = html.replace(/<base\s+href=["'][^"']*["']\s*\/?>/i, '<base href="./" />');
  if (!/<base\s+href=/i.test(out) && /<head(\s[^>]*)?>/i.test(out)) {
    out = out.replace(/<head(\s[^>]*)?>/i, (m) => `${m}\n  <base href="./" />`);
  }
  const tag = buildFlutterHostShimTag(opts);
  if (/<head(\s[^>]*)?>/i.test(out)) {
    return out.replace(/<head(\s[^>]*)?>/i, (m) => `${m}\n  ${tag}`);
  }
  return `${tag}\n${out}`;
}
