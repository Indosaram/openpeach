/**
 * @openpeach/platform — Browser-Facing Frontend (BFF) Console HTML
 *
 * Lets end users preview Zero-VM builds immediately in the browser and trigger
 * metered XenoCI real-iPhone builds (Simulator / Device Build / TestFlight)
 * with live NDJSON streaming, cancellation, and artifact download — using
 * sessionStorage-only tenant API key handling (never localStorage).
 */

export function renderPlatformConsoleHtml(mode: 'self-hosted' | 'managed'): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OpenPeach Platform (${mode})</title>
  <style>
    :root { color-scheme: dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    body { margin: 0; background: #0f1115; color: #e6e8ee; display: grid; grid-template-columns: 360px 1fr; height: 100vh; }
    aside { border-right: 1px solid #222631; padding: 16px; overflow-y: auto; display: flex; flex-direction: column; gap: 14px; }
    main { display: flex; flex-direction: column; height: 100vh; }
    h1 { font-size: 16px; margin: 0; display: flex; align-items: center; gap: 8px; }
    .badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #1f2937; color: #93c5fd; }
    .card { background: #151922; border: 1px solid #242a38; border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
    .card h2 { font-size: 13px; margin: 0; color: #9ca3af; text-transform: uppercase; letter-spacing: 0.04em; }
    input, select, textarea, button { font: inherit; font-size: 13px; border-radius: 6px; border: 1px solid #2d3548; background: #0d1017; color: #e6e8ee; padding: 7px 9px; }
    button { background: #2563eb; border-color: #2563eb; color: #fff; cursor: pointer; font-weight: 600; }
    button.secondary { background: #1f2430; border-color: #323a4d; }
    button.danger { background: #b91c1c; border-color: #b91c1c; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .row { display: flex; gap: 8px; align-items: center; }
    .preview-item { padding: 8px; border-radius: 6px; border: 1px solid #242a38; cursor: pointer; display: flex; justify-content: space-between; font-size: 12px; }
    .preview-item.active { border-color: #3b82f6; background: #172033; }
    iframe { flex: 1; width: 100%; border: 0; background: #000; }
    #logs { height: 180px; overflow-y: auto; background: #0a0c10; border-top: 1px solid #222631; padding: 10px 14px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; white-space: pre-wrap; }
    .meta { font-size: 12px; color: #9ca3af; }
    a { color: #60a5fa; }
  </style>
</head>
<body>
  <aside>
    <h1>OpenPeach Platform <span class="badge">${mode}</span></h1>

    <div class="card">
      <h2>Session & Credits</h2>
      <input id="apiKey" type="password" placeholder="Bearer API Key (op_live_...)" />
      <div class="row">
        <button id="connectBtn">Connect</button>
        <button id="clearBtn" class="secondary">Clear</button>
      </div>
      <div id="meInfo" class="meta">Not connected</div>
    </div>

    <div class="card">
      <h2>Previews (Zero-VM)</h2>
      <div id="previewList" class="meta">Connect to load previews</div>
    </div>

    <div class="card">
      <h2>Test on Real iPhone (XenoCI)</h2>
      <select id="buildMode">
        <option value="simulator">iOS Simulator Verify (screenshot.png)</option>
        <option value="device-build">Real iPhone Device Build (device-build.zip)</option>
        <option value="testflight">TestFlight Signed Upload (box ship)</option>
      </select>
      <div class="row">
        <button id="runNativeBtn" disabled>Build on iOS</button>
        <button id="cancelBtn" class="danger" disabled>Cancel</button>
      </div>
      <div id="artifactLinks" class="meta"></div>
    </div>

    <div class="card">
      <h2>Apple Signing Key (TestFlight)</h2>
      <input id="ascIssuer" placeholder="App Store Connect Issuer ID" />
      <input id="ascKeyId" placeholder="Key ID" />
      <textarea id="ascPem" rows="3" placeholder="-----BEGIN PRIVATE KEY-----"></textarea>
      <button id="saveAppleBtn" class="secondary" disabled>Save Encrypted Key</button>
      <div id="appleStatus" class="meta"></div>
    </div>
  </aside>

  <main>
    <iframe id="previewFrame" title="OpenPeach Browser Preview"></iframe>
    <div id="logs">Ready. Select a preview to inspect it in the browser or run a native iOS build.</div>
  </main>

  <script>
    const KEY_STORAGE = 'openpeach_platform_api_key';
    const $ = (id) => document.getElementById(id);
    let selectedPreviewId = null;
    let activeJobId = null;

    function log(line) {
      const el = $('logs');
      el.textContent += '\\n' + line;
      el.scrollTop = el.scrollHeight;
    }

    function authHeaders() {
      const k = sessionStorage.getItem(KEY_STORAGE) || '';
      return k ? { Authorization: 'Bearer ' + k } : {};
    }

    async function refreshAll() {
      const meRes = await fetch('/api/v1/me', { headers: authHeaders() });
      if (!meRes.ok) {
        $('meInfo').textContent = 'Invalid or missing API key';
        $('saveAppleBtn').disabled = true;
        return;
      }
      const me = await meRes.json();
      $('meInfo').textContent =
        me.tenant.name + ' (' + me.tenant.plan + ') · Credits: ' + me.tenant.macSecondsBalance + 's · Apple Key: ' + (me.appleSigningConfigured ? 'Ready' : 'Not set');
      $('saveAppleBtn').disabled = false;

      const listRes = await fetch('/api/v1/previews', { headers: authHeaders() });
      const { previews } = await listRes.json();
      const container = $('previewList');
      container.innerHTML = '';
      if (!previews.length) {
        container.textContent = 'No previews yet (POST /api/v1/previews)';
        return;
      }
      for (const p of previews) {
        const div = document.createElement('div');
        div.className = 'preview-item' + (p.id === selectedPreviewId ? ' active' : '');
        div.innerHTML = '<span>' + p.name + ' (' + p.framework + ')</span><span>' + p.buildMs + 'ms</span>';
        div.onclick = () => selectPreview(p);
        container.appendChild(div);
      }
      if (!selectedPreviewId && previews[0]) selectPreview(previews[0]);
    }

    function selectPreview(p) {
      selectedPreviewId = p.id;
      $('previewFrame').src = p.previewUrl;
      $('runNativeBtn').disabled = false;
      log('[preview] Loaded ' + p.name + ' -> ' + p.previewUrl);
      refreshAll();
    }

    $('connectBtn').onclick = () => {
      sessionStorage.setItem(KEY_STORAGE, $('apiKey').value.trim());
      refreshAll();
    };
    $('clearBtn').onclick = () => {
      sessionStorage.removeItem(KEY_STORAGE);
      $('apiKey').value = '';
      $('meInfo').textContent = 'Cleared';
    };

    $('saveAppleBtn').onclick = async () => {
      const res = await fetch('/api/v1/apple-credentials', {
        method: 'PUT',
        headers: { ...authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({
          issuerId: $('ascIssuer').value.trim(),
          keyId: $('ascKeyId').value.trim(),
          privateKeyPem: $('ascPem').value.trim(),
        }),
      });
      const data = await res.json();
      $('appleStatus').textContent = res.ok ? 'Encrypted & saved' : (data.error || 'Failed');
      if (res.ok) { $('ascPem').value = ''; refreshAll(); }
    };

    $('runNativeBtn').onclick = async () => {
      if (!selectedPreviewId) return;
      $('artifactLinks').innerHTML = '';
      const mode = $('buildMode').value;
      const res = await fetch('/api/v1/previews/' + selectedPreviewId + '/native-build', {
        method: 'POST',
        headers: { ...authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      const data = await res.json();
      if (!res.ok) {
        log('[error] ' + (data.error || res.status));
        return;
      }
      activeJobId = data.job.id;
      $('cancelBtn').disabled = false;
      log('[job] Queued ' + activeJobId + ' (' + mode + ')');
      const streamRes = await fetch(data.streamUrl, { headers: authHeaders() });
      const reader = streamRes.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\\n')) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          try {
            const evt = JSON.parse(line);
            log('[' + (evt.phase || evt.type) + '] ' + evt.message);
            if (evt.type === 'artifact' && evt.artifactName) {
              const a = document.createElement('a');
              a.href = '/api/v1/native-jobs/' + activeJobId + '/artifacts/' + encodeURIComponent(evt.artifactName);
              a.textContent = 'Download ' + evt.artifactName;
              a.target = '_blank';
              $('artifactLinks').appendChild(a);
            }
          } catch { log(line); }
        }
      }
      $('cancelBtn').disabled = true;
      activeJobId = null;
      refreshAll();
    };

    $('cancelBtn').onclick = async () => {
      if (!activeJobId) return;
      await fetch('/api/v1/native-jobs/' + activeJobId, { method: 'DELETE', headers: authHeaders() });
      log('[job] Cancel requested for ' + activeJobId);
    };

    const saved = sessionStorage.getItem(KEY_STORAGE);
    if (saved) { $('apiKey').value = saved; refreshAll(); }
  </script>
</body>
</html>`;
}
