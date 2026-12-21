/**
 * @openpeach/platform — Browser-Facing Frontend (BFF) Studio Console
 *
 * Strictly adheres to `DESIGN.md`:
 *  - Obsidian-first dark theme (`#0E0E10` -> `#131313` -> `#1B1B1B`) + crisp daylight
 *    counterpart (`#F5F5F7` -> `#FAFAFC` -> `#FFFFFF`), warm peach accent
 *    (`#FF9473` dark / `#C35039` light).
 *  - Zero emojis (inline 16px/18px stroke SVGs only), zero coloured accent borders
 *    on selected/active items (tonal `--wash-active` layering + check/dot glyphs),
 *    `tabular-nums` for telemetry, `prefers-reduced-motion`, `sessionStorage`-only
 *    auth token storage, and authenticated Blob downloads (zero 401 on artifacts).
 */

export function renderPlatformConsoleHtml(mode: 'self-hosted' | 'managed'): string {
  const modeLabel = mode === 'self-hosted' ? 'Self-Hosted' : 'Managed Cloud';
  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OpenPeach Platform — ${modeLabel}</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect width='24' height='24' rx='6' fill='%23FF9473'/%3E%3Cpath d='M12 4.5C7.8 4.5 5 7.7 5 11.7C5 16.5 9.2 19.8 12 21C14.8 19.8 19 16.5 19 11.7C19 7.7 16.2 4.5 12 4.5Z' fill='%230E0E10'/%3E%3C/svg%3E" />
  <style>
    :root, [data-theme="dark"] {
      --surface-canvas: #0E0E10;
      --surface-panel: #131313;
      --surface-elevated: #1B1B1B;
      --surface-glass: rgba(14, 14, 16, 0.92);
      --ink-primary: #FFFFFF;
      --ink-secondary: #AAAAAA;
      --ink-tertiary: #8E8E96;
      --ink-on-accent: #0E0E10;
      --border-subtle: rgba(255, 255, 255, 0.08);
      --border-default: #232326;
      --border-strong: #575757;
      --accent-peach: #FF9473;
      --accent-peach-hover: #FFA88C;
      --accent-peach-soft: rgba(255, 148, 115, 0.14);
      --wash-hover: rgba(255, 255, 255, 0.06);
      --wash-active: rgba(255, 255, 255, 0.11);
      --status-ok: #34D399;
      --status-warn: #FBBF24;
      --status-error: #F87171;
      --shadow-card: none;
      --shadow-stage: 0 16px 48px rgba(0, 0, 0, 0.48);
      --font-sans: "Inter Variable", "Inter", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --font-mono: "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace;
      --motion-micro: 140ms cubic-bezier(0.2, 0.8, 0.2, 1);
      --motion-standard: 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
    }

    [data-theme="light"] {
      --surface-canvas: #F5F5F7;
      --surface-panel: #FAFAFC;
      --surface-elevated: #FFFFFF;
      --surface-glass: rgba(245, 245, 247, 0.90);
      --ink-primary: #0E0E10;
      --ink-secondary: #52525B;
      --ink-tertiary: #71717A;
      --ink-on-accent: #FFFFFF;
      --border-subtle: rgba(14, 14, 16, 0.08);
      --border-default: #E4E4E7;
      --border-strong: #A1A1AA;
      --accent-peach: #C35039;
      --accent-peach-hover: #A8422E;
      --accent-peach-soft: rgba(195, 80, 57, 0.10);
      --wash-hover: rgba(14, 14, 16, 0.05);
      --wash-active: rgba(14, 14, 16, 0.09);
      --status-ok: #008236;
      --status-warn: #BB4D00;
      --status-error: #C10007;
      --shadow-card: 0 1px 2px rgba(14, 14, 16, 0.05);
      --shadow-stage: 0 16px 40px rgba(14, 14, 16, 0.12);
    }

    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: var(--surface-canvas); color: var(--ink-primary); font-family: var(--font-sans); font-size: 14px; line-height: 1.45; }
    body { min-height: 100dvh; display: flex; flex-direction: column; overflow-x: hidden; }

    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        animation-duration: 0.01ms !important;
        animation-iteration-count: 1 !important;
        transition-duration: 0.01ms !important;
        scroll-behavior: auto !important;
      }
    }

    :focus-visible {
      outline: 2px solid var(--accent-peach);
      outline-offset: 2px;
    }

    /* Top 52px Studio Command Bar */
    header.topbar {
      position: sticky;
      top: 0;
      z-index: 30;
      height: 52px;
      padding: 0 16px;
      background: var(--surface-glass);
      backdrop-filter: saturate(160%) blur(12px);
      border-bottom: 1px solid var(--border-subtle);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .brand-cluster { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .brand-mark {
      width: 26px; height: 26px; border-radius: 7px; background: var(--accent-peach);
      display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
    }
    .brand-title { font-size: 14px; font-weight: 600; letter-spacing: -0.01em; white-space: nowrap; }
    .mode-pill {
      font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 9999px;
      background: var(--accent-peach-soft); color: var(--accent-peach); white-space: nowrap;
    }

    nav.segmented {
      display: inline-flex; align-items: center; gap: 2px; padding: 3px;
      background: var(--surface-panel); border: 1px solid var(--border-default); border-radius: 10px;
    }
    nav.segmented button {
      height: 28px; padding: 0 12px; border: 0; border-radius: 7px; background: transparent;
      color: var(--ink-secondary); font: inherit; font-size: 13px; font-weight: 500;
      display: inline-flex; align-items: center; gap: 6px; cursor: pointer;
      transition: background var(--motion-micro), color var(--motion-micro);
      white-space: nowrap;
    }
    nav.segmented button:hover { background: var(--wash-hover); color: var(--ink-primary); }
    nav.segmented button[aria-pressed="true"] {
      background: var(--surface-elevated); color: var(--ink-primary); font-weight: 600;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
    }

    .status-cluster { display: flex; align-items: center; gap: 8px; }
    .hud-pill {
      height: 26px; padding: 0 10px; border-radius: 9999px;
      background: var(--surface-elevated); border: 1px solid var(--border-default);
      color: var(--ink-secondary); font-family: var(--font-mono); font-size: 11.5px; font-weight: 500;
      font-variant-numeric: tabular-nums;
      display: inline-flex; align-items: center; gap: 6px; white-space: nowrap;
    }
    .dot { width: 6px; height: 6px; border-radius: 9999px; background: var(--ink-tertiary); flex-shrink: 0; }
    .dot.ok { background: var(--status-ok); }
    .dot.warn { background: var(--status-warn); }
    .dot.err { background: var(--status-error); }

    .icon-btn {
      height: 32px; min-width: 32px; padding: 0 8px; border-radius: 8px;
      border: 1px solid transparent; background: transparent; color: var(--ink-secondary);
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      cursor: pointer; font: inherit; font-size: 12.5px; font-weight: 500;
      transition: background var(--motion-micro), color var(--motion-micro);
    }
    .icon-btn:hover { background: var(--wash-hover); color: var(--ink-primary); }

    /* Buttons & Inputs */
    .btn {
      height: 36px; padding: 0 14px; border-radius: 8px; font: inherit; font-size: 13px; font-weight: 600;
      border: 1px solid var(--border-default); background: var(--surface-elevated); color: var(--ink-primary);
      display: inline-flex; align-items: center; justify-content: center; gap: 7px; cursor: pointer;
      transition: background var(--motion-micro), border-color var(--motion-micro), transform var(--motion-micro);
      white-space: nowrap;
    }
    .btn:hover:not(:disabled) { border-color: var(--border-strong); background: var(--wash-hover); }
    .btn:active:not(:disabled) { transform: scale(0.985); }
    .btn:disabled { opacity: 0.42; pointer-events: none; }
    .btn.primary { background: var(--accent-peach); border-color: var(--accent-peach); color: var(--ink-on-accent); }
    .btn.primary:hover:not(:disabled) { background: var(--accent-peach-hover); border-color: var(--accent-peach-hover); }
    .btn.danger { background: transparent; border-color: var(--border-default); color: var(--status-error); }
    .btn.danger:hover:not(:disabled) { background: rgba(248, 113, 113, 0.12); border-color: var(--status-error); }
    .btn.sm { height: 30px; padding: 0 10px; font-size: 12px; }

    label.field { display: flex; flex-direction: column; gap: 5px; font-size: 12px; font-weight: 500; color: var(--ink-secondary); }
    input[type="text"], input[type="password"], input[type="file"], select, textarea {
      width: 100%; min-height: 36px; padding: 7px 10px; border-radius: 8px;
      border: 1px solid var(--border-default); background: var(--surface-panel); color: var(--ink-primary);
      font: inherit; font-size: 13px;
      transition: border-color var(--motion-micro);
    }
    input:hover, select:hover, textarea:hover { border-color: var(--border-strong); }
    textarea { font-family: var(--font-mono); font-size: 12px; resize: vertical; }

    .overline { font-size: 11px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ink-tertiary); margin: 0; }
    .caption { font-size: 12px; color: var(--ink-tertiary); margin: 0; }
    .mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }

    .banner {
      padding: 10px 14px; border-radius: 10px; font-size: 13px;
      border: 1px solid var(--border-default); background: var(--surface-elevated);
      display: none; align-items: center; justify-content: space-between; gap: 10px;
    }
    .banner.show { display: flex; }
    .banner.error { color: var(--status-error); border-color: rgba(248, 113, 113, 0.35); background: rgba(248, 113, 113, 0.08); }
    .banner.ok { color: var(--status-ok); border-color: rgba(52, 211, 153, 0.35); background: rgba(52, 211, 153, 0.08); }

    /* Auth Gate (Screen 1) */
    main.auth-gate {
      flex: 1; display: flex; align-items: center; justify-content: center; padding: 32px 20px;
      background-image: radial-gradient(rgba(255,255,255,0.04) 1px, transparent 1px);
      background-size: 20px 20px;
    }
    [data-theme="light"] main.auth-gate {
      background-image: radial-gradient(rgba(14,14,16,0.05) 1px, transparent 1px);
    }
    .auth-card {
      width: 100%; max-width: 440px; padding: 28px; border-radius: 16px;
      background: var(--surface-elevated); border: 1px solid var(--border-default);
      box-shadow: var(--shadow-stage); display: flex; flex-direction: column; gap: 16px;
    }
    .auth-card h1 { font-size: 22px; font-weight: 600; letter-spacing: -0.02em; margin: 0; }
    .auth-card p { font-size: 14px; color: var(--ink-secondary); margin: 0; }

    /* Connected Workspace Shell */
    .workspace { flex: 1; display: none; min-height: 0; }
    .workspace.active { display: flex; flex-direction: column; }

    .view { display: none; flex: 1; min-height: 0; }
    .view.active { display: flex; }

    /* Screen 2: Previews Split View */
    .previews-layout { width: 100%; display: grid; grid-template-columns: 340px 1fr; min-height: calc(100dvh - 52px); }
    aside.rail {
      background: var(--surface-panel); border-right: 1px solid var(--border-subtle);
      padding: 16px; display: flex; flex-direction: column; gap: 16px;
      overflow-y: auto; min-height: 0;
    }
    .card {
      background: var(--surface-elevated); border: 1px solid var(--border-default);
      border-radius: 12px; padding: 14px; display: flex; flex-direction: column; gap: 10px;
      box-shadow: var(--shadow-card);
    }
    .preview-list { display: flex; flex-direction: column; gap: 4px; }
    .preview-row {
      width: 100%; text-align: left; padding: 10px 12px; border-radius: 9px;
      border: 1px solid transparent; background: transparent; color: var(--ink-primary);
      cursor: pointer; display: flex; align-items: center; justify-content: space-between; gap: 8px;
      font: inherit; transition: background var(--motion-micro);
    }
    .preview-row:hover { background: var(--wash-hover); }
    .preview-row[aria-current="true"] { background: var(--wash-active); }
    .preview-row-title { font-size: 13px; font-weight: 600; display: flex; align-items: center; gap: 7px; min-width: 0; }
    .preview-row-meta { font-size: 11.5px; color: var(--ink-tertiary); font-family: var(--font-mono); font-variant-numeric: tabular-nums; white-space: nowrap; }

    .stage-col {
      display: flex; flex-direction: column; min-width: 0; min-height: 0;
      background: var(--surface-canvas);
      background-image: radial-gradient(rgba(255,255,255,0.035) 1px, transparent 1px);
      background-size: 20px 20px;
    }
    [data-theme="light"] .stage-col {
      background-image: radial-gradient(rgba(14,14,16,0.045) 1px, transparent 1px);
    }
    .stage-bar {
      height: 48px; padding: 0 16px; border-bottom: 1px solid var(--border-subtle);
      background: var(--surface-panel); display: flex; align-items: center; justify-content: space-between; gap: 12px;
      flex-wrap: wrap;
    }
    .stage-frame-wrap {
      flex: 1; padding: 16px; display: flex; align-items: center; justify-content: center; min-height: 520px;
    }
    .stage-frame-wrap iframe {
      width: 100%; height: 100%; min-height: 540px; border: 1px solid var(--border-default);
      border-radius: 14px; background: #000; box-shadow: var(--shadow-stage);
    }
    .empty-stage {
      text-align: center; max-width: 360px; display: flex; flex-direction: column; align-items: center; gap: 10px;
      color: var(--ink-secondary);
    }

    /* Screen 3: Real iPhone & Job Queue */
    .page-container {
      width: 100%; max-width: 1120px; margin: 0 auto; padding: 24px 20px 40px;
      display: flex; flex-direction: column; gap: 20px;
    }
    .grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
    .grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
    .mode-card {
      text-align: left; padding: 14px; border-radius: 12px;
      border: 1px solid var(--border-default); background: var(--surface-elevated); color: var(--ink-primary);
      cursor: pointer; display: flex; flex-direction: column; gap: 6px; font: inherit;
      transition: background var(--motion-micro), border-color var(--motion-micro);
    }
    .mode-card:hover { background: var(--wash-hover); border-color: var(--border-strong); }
    .mode-card[aria-pressed="true"] { background: var(--wash-active); border-color: var(--border-strong); }
    .mode-card-head { display: flex; align-items: center; justify-content: space-between; font-weight: 600; font-size: 13.5px; }
    .mode-card-desc { font-size: 12px; color: var(--ink-secondary); }

    .log-console {
      height: 220px; overflow-y: auto; padding: 12px 14px; border-radius: 10px;
      background: var(--surface-panel); border: 1px solid var(--border-default);
      font-family: var(--font-mono); font-size: 12px; line-height: 1.5; white-space: pre-wrap;
      color: var(--ink-secondary);
    }

    table.jobs-table { width: 100%; border-collapse: collapse; font-size: 13px; }
    table.jobs-table th {
      text-align: left; padding: 8px 10px; font-size: 11px; font-weight: 600;
      text-transform: uppercase; letter-spacing: 0.06em; color: var(--ink-tertiary);
      border-bottom: 1px solid var(--border-subtle);
    }
    table.jobs-table td {
      padding: 10px; border-bottom: 1px solid var(--border-subtle); vertical-align: middle;
    }
    .table-wrap { width: 100%; overflow-x: auto; }
    .status-chip {
      display: inline-flex; align-items: center; gap: 6px; padding: 2px 9px; border-radius: 9999px;
      font-size: 11.5px; font-weight: 600; background: var(--surface-panel); border: 1px solid var(--border-default);
    }
    .artifact-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }

    /* Screen 4: Signing & Account */
    .cli-bar {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 10px 12px; border-radius: 10px; min-width: 0; max-width: 100%;
      background: var(--surface-panel); border: 1px solid var(--border-default);
      font-family: var(--font-mono); font-size: 12px;
    }
    .cli-bar code { min-width: 0; flex: 1; overflow-x: auto; white-space: nowrap; }
    .card, .page-container, .grid-2, .grid-3, .table-wrap, .stage-col, aside.rail { min-width: 0; max-width: 100%; }
    .meter-track { height: 8px; border-radius: 9999px; background: var(--surface-panel); overflow: hidden; border: 1px solid var(--border-subtle); }
    .meter-fill { height: 100%; background: var(--accent-peach); border-radius: 9999px; transition: width var(--motion-standard); }

    .row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
    .space-between { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; min-width: 0; }
    .hidden { display: none !important; }

    @media (max-width: 1024px) {
      header.topbar { height: auto; padding: 10px 12px; flex-wrap: wrap; gap: 8px; }
      .previews-layout { grid-template-columns: 1fr; min-height: auto; }
      aside.rail { border-right: 0; border-bottom: 1px solid var(--border-subtle); }
      .grid-3, .grid-2 { grid-template-columns: 1fr; }
      .stage-frame-wrap { min-height: 440px; }
      .stage-frame-wrap iframe { min-height: 420px; }
    }
    @media (max-width: 640px) {
      nav.segmented { width: 100%; max-width: 100%; }
      nav.segmented button { flex: 1; justify-content: center; padding: 0 6px; font-size: 12px; min-width: 0; }
      .page-container { padding: 16px 12px 32px; }
      .stage-bar { height: auto; padding: 10px 12px; }
      .stage-frame-wrap { padding: 10px; }
    }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="brand-cluster">
      <span class="brand-mark" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
          <path d="M12 4.5C7.8 4.5 5 7.7 5 11.7C5 16.5 9.2 19.8 12 21C14.8 19.8 19 16.5 19 11.7C19 7.7 16.2 4.5 12 4.5Z" fill="var(--ink-on-accent)"/>
          <path d="M12 7.5V16.5" stroke="var(--accent-peach)" stroke-width="1.8" stroke-linecap="round"/>
        </svg>
      </span>
      <span class="brand-title">OpenPeach Platform</span>
      <span class="mode-pill">${modeLabel}</span>
    </div>

    <nav class="segmented hidden" id="mainNav" aria-label="Platform Views">
      <button type="button" data-view="previews" aria-pressed="true">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>
        Previews
      </button>
      <button type="button" data-view="queue" aria-pressed="false">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
        iOS Queue
      </button>
      <button type="button" data-view="account" aria-pressed="false">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
        Signing &amp; Account
      </button>
    </nav>

    <div class="status-cluster">
      <span class="hud-pill" id="pillCredits" title="Remaining Mac build credits">
        <span class="dot" id="dotAuth"></span>
        <span id="txtCredits">Disconnected</span>
      </span>
      <button type="button" class="icon-btn" id="btnTheme" aria-label="Toggle light or dark theme" aria-pressed="false">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>
      </button>
      <button type="button" class="icon-btn hidden" id="btnSignOut" aria-label="Sign out">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
      </button>
    </div>
  </header>

  <!-- Screen 1: Unauthenticated Sign-In Gate -->
  <main class="auth-gate" id="authGate">
    <div class="auth-card">
      <p class="overline">Control Plane Access</p>
      <h1>Connect to OpenPeach</h1>
      <p>Build instant Zero-VM browser previews and run metered real-iPhone XenoCI builds. Tokens stay in <span class="mono">sessionStorage</span> only.</p>
      <div class="banner error" id="authError" role="alert"></div>
      <nav class="segmented" id="authTabs" aria-label="Authentication Method" style="width:100%;">
        <button type="button" data-auth-tab="apikey" aria-pressed="true" style="flex:1;justify-content:center;">API Key</button>
        <button type="button" data-auth-tab="login" aria-pressed="false" style="flex:1;justify-content:center;">Email Sign In</button>
        <button type="button" data-auth-tab="register" aria-pressed="false" style="flex:1;justify-content:center;">Create Account</button>
      </nav>

      <form id="authForm" style="display:flex;flex-direction:column;gap:12px;">
        <label class="field">
          Tenant API Key
          <input id="apiKeyInput" type="password" autocomplete="off" placeholder="op_live_..." required />
        </label>
        <button type="submit" class="btn primary" id="connectBtn">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/></svg>
          Connect Workspace
        </button>
      </form>

      <form id="loginForm" class="hidden" style="display:flex;flex-direction:column;gap:12px;">
        <label class="field">
          Email
          <input id="loginEmail" type="email" autocomplete="email" placeholder="you@company.com" required />
        </label>
        <label class="field">
          Password
          <input id="loginPassword" type="password" autocomplete="current-password" placeholder="••••••••" required />
        </label>
        <button type="submit" class="btn primary" id="loginBtn">Sign In</button>
      </form>

      <form id="registerForm" class="hidden" style="display:flex;flex-direction:column;gap:12px;">
        <label class="field">
          Workspace / Name
          <input id="regName" type="text" autocomplete="organization" placeholder="Acme Mobile Studio" required />
        </label>
        <label class="field">
          Email
          <input id="regEmail" type="email" autocomplete="email" placeholder="you@company.com" required />
        </label>
        <label class="field">
          Password (min 8 chars)
          <input id="regPassword" type="password" autocomplete="new-password" minlength="8" placeholder="••••••••" required />
        </label>
        <button type="submit" class="btn primary" id="registerBtn">Create Free Workspace</button>
      </form>

      <div id="oauthRow" class="row hidden" style="padding-top:6px;border-top:1px solid var(--border-subtle);">
        <a id="oauthGithubBtn" class="btn hidden" href="/api/v1/auth/oauth/github/start" style="flex:1;text-decoration:none;">Continue with GitHub</a>
        <a id="oauthGoogleBtn" class="btn hidden" href="/api/v1/auth/oauth/google/start" style="flex:1;text-decoration:none;">Continue with Google</a>
      </div>
    </div>
  </main>

  <!-- Connected Workspace -->
  <div class="workspace" id="workspace">
    <!-- Screen 2: Previews -->
    <section class="view active" id="view-previews" aria-label="Zero-VM Previews">
      <div class="previews-layout">
        <aside class="rail">
          <div class="card">
            <p class="overline">Deploy Zero-VM Preview</p>
            <div class="banner" id="uploadBanner" role="alert"></div>
            <form id="uploadForm" style="display:flex;flex-direction:column;gap:8px;">
              <label class="field">
                App Name
                <input id="uploadName" type="text" placeholder="my-mobile-app" required />
              </label>
              <label class="field">
                Workspace Archive (.tar.gz)
                <input id="uploadFile" type="file" accept=".tar.gz,.tgz,application/gzip" required />
              </label>
              <button type="submit" class="btn primary" id="uploadBtn">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
                Build Browser Preview
              </button>
            </form>
          </div>

          <div style="display:flex;flex-direction:column;gap:8px;min-height:0;flex:1;">
            <div class="space-between">
              <p class="overline">Hosted Previews</p>
              <span class="caption mono" id="previewCount">0</span>
            </div>
            <div class="preview-list" id="previewList"></div>
          </div>
        </aside>

        <main class="stage-col">
          <div class="stage-bar">
            <div class="row">
              <strong id="activePreviewTitle" style="font-size:13.5px;">No preview selected</strong>
              <span class="hud-pill hidden" id="activePreviewMeta"></span>
            </div>
            <div class="row">
              <a class="btn sm hidden" id="openFullscreenLink" target="_blank" rel="noopener noreferrer">Open Tab</a>
              <button type="button" class="btn sm primary" id="goToIosBtn" disabled>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>
                Test on Real iPhone
              </button>
            </div>
          </div>
          <div class="stage-frame-wrap" id="stageWrap">
            <div class="empty-stage" id="emptyStage">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>
              <strong>Select or upload a preview</strong>
              <span class="caption">Builds run with shared immutable CanvasKit &amp; runtime assets (Zero Mac cost).</span>
            </div>
            <iframe id="previewFrame" title="OpenPeach Hosted Browser Preview" sandbox="allow-scripts allow-forms allow-pointer-lock" class="hidden"></iframe>
          </div>
        </main>
      </div>
    </section>

    <!-- Screen 3: Real iPhone & Job Queue -->
    <section class="view" id="view-queue" aria-label="Real iPhone Build Queue">
      <div class="page-container">
        <div class="space-between">
          <div>
            <p class="overline">XenoCI Mac mini M4 Pipeline</p>
            <h2 style="margin:4px 0 0;font-size:20px;letter-spacing:-0.015em;">Real iPhone &amp; Native iOS Queue</h2>
          </div>
          <span class="caption mono" id="queueTargetLabel">Target preview: none</span>
        </div>

        <div class="banner" id="queueBanner" role="alert"></div>

        <div class="grid-3" id="modeSelector">
          <button type="button" class="mode-card" data-mode="simulator" aria-pressed="false">
            <span class="mode-card-head">iOS Simulator Verify <span class="dot ok"></span></span>
            <span class="mode-card-desc">Compiles with Xcode on Mac mini M4 and captures native <span class="mono">screenshot.png</span>.</span>
          </button>
          <button type="button" class="mode-card" data-mode="device-build" aria-pressed="true">
            <span class="mode-card-head">Real iPhone Device Build <span class="dot warn"></span></span>
            <span class="mode-card-desc">Produces Release <span class="mono">device-build.zip</span> archive for real-device sideloading or signing.</span>
          </button>
          <button type="button" class="mode-card" data-mode="testflight" aria-pressed="false">
            <span class="mode-card-head">TestFlight Signed Upload <span class="dot"></span></span>
            <span class="mode-card-desc">Signs with your encrypted Apple key and ships to App Store Connect via <span class="mono">box ship</span>.</span>
          </button>
        </div>

        <div class="card">
          <div class="grid-2">
            <label class="field">
              Xcode Scheme (optional)
              <input id="schemeInput" type="text" placeholder="Auto-detected" />
            </label>
            <label class="field">
              Target Device (optional)
              <input id="deviceInput" type="text" placeholder="iPhone 17 Pro" />
            </label>
          </div>
          <div class="space-between">
            <div class="row">
              <button type="button" class="btn primary" id="triggerNativeBtn" disabled>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                Enqueue iOS Build
              </button>
              <button type="button" class="btn danger" id="cancelJobBtn" disabled>Cancel Active Job</button>
            </div>
            <div class="artifact-row" id="liveArtifacts" aria-live="polite"></div>
          </div>
          <div class="log-console" id="logConsole" role="log" aria-live="polite">Select a preview and click "Enqueue iOS Build" to stream live XenoCI NDJSON output.</div>
        </div>

        <div class="card">
          <div class="space-between">
            <p class="overline">Job History &amp; Artifacts</p>
            <button type="button" class="btn sm" id="refreshJobsBtn">Refresh</button>
          </div>
          <div class="table-wrap">
            <table class="jobs-table">
              <thead>
                <tr>
                  <th>Job ID</th>
                  <th>Mode</th>
                  <th>Status</th>
                  <th>Attempts</th>
                  <th>Mac Usage</th>
                  <th>Artifacts</th>
                </tr>
              </thead>
              <tbody id="jobsTableBody">
                <tr><td colspan="6" class="caption">No native jobs yet.</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <!-- Screen 4: Apple Signing & Account -->
    <section class="view" id="view-account" aria-label="Apple Signing and Account Settings">
      <div class="page-container">
        <div>
          <p class="overline">Tenant Security &amp; Metering</p>
          <h2 style="margin:4px 0 0;font-size:20px;letter-spacing:-0.015em;">Apple Signing &amp; Account</h2>
        </div>

        <div class="grid-2">
          <div class="card">
            <p class="overline">Mac Build Credits &amp; Quota</p>
            <div class="space-between">
              <strong id="acctTenantName">—</strong>
              <span class="hud-pill" id="acctPlanPill">—</span>
            </div>
            <div class="space-between">
              <span class="caption">Remaining Mac Seconds</span>
              <span class="mono" style="font-size:18px;font-weight:600;" id="acctCreditsBig">0s</span>
            </div>
            <div class="meter-track"><div class="meter-fill" id="acctMeterFill" style="width:0%;"></div></div>
            <p class="caption" id="acctRateLimit">Rate limit: —</p>
            <p class="overline" style="margin-top:8px;">CLI Quickstart &amp; API Key</p>
            <div class="cli-bar">
              <code id="cliSnippet">curl -H "Authorization: Bearer $OPENPEACH_API_KEY" ${mode === 'self-hosted' ? 'http://127.0.0.1:4800' : 'https://platform.openpeach.dev'}/api/v1/previews</code>
              <button type="button" class="btn sm" id="copyCliBtn">Copy</button>
            </div>
            <div class="row" style="margin-top:4px;">
              <button type="button" class="btn sm" id="rotateKeyBtn">Rotate API Key</button>
            </div>
            <div class="banner" id="keyBanner" role="alert"></div>
          </div>

          <div class="card">
            <div class="space-between">
              <p class="overline">App Store Connect Key (AES-256-GCM)</p>
              <span class="hud-pill" id="appleMetaPill"><span class="dot" id="dotApple"></span><span id="txtAppleStatus">Not configured</span></span>
            </div>
            <p class="caption">Required only for TestFlight signed uploads (<span class="mono">box ship</span>). Encrypted at rest; decrypted in memory only during build and wiped immediately.</p>
            <div class="banner" id="appleBanner" role="alert"></div>
            <form id="appleForm" style="display:flex;flex-direction:column;gap:10px;">
              <div class="grid-2">
                <label class="field">
                  Issuer ID
                  <input id="ascIssuer" type="text" placeholder="69a6de..." required />
                </label>
                <label class="field">
                  Key ID
                  <input id="ascKeyId" type="text" placeholder="ABC1234567" required />
                </label>
              </div>
              <label class="field">
                Apple Team ID (optional)
                <input id="ascTeamId" type="text" placeholder="TEAM12345" />
              </label>
              <label class="field">
                Private Key (.p8 PEM)
                <textarea id="ascPem" rows="4" placeholder="-----BEGIN PRIVATE KEY-----" required></textarea>
              </label>
              <button type="submit" class="btn primary" id="saveAppleBtn">Save Encrypted Credentials</button>
            </form>
          </div>
        </div>

        <div class="card">
          <div class="space-between">
            <p class="overline">Plans &amp; Real-iPhone Build Packs (Creem / Stripe Billing)</p>
            <span class="caption" id="billingStatusLabel">Outcome-based plans &amp; one-time build top-ups</span>
          </div>
          <div class="banner" id="billingBanner" role="alert"></div>
          <div class="grid-3" id="billingPacks"></div>
        </div>
      </div>
    </section>
  </div>

  <script>
    const KEY_STORAGE = 'openpeach_platform_api_key';
    const THEME_STORAGE = 'openpeach_platform_theme';
    const $ = (id) => document.getElementById(id);

    const state = {
      tenant: null,
      appleSigningConfigured: false,
      previews: [],
      jobs: [],
      selectedPreviewId: null,
      buildMode: 'device-build',
      activeJobId: null,
      activeView: 'previews',
    };

    function authHeaders() {
      const k = sessionStorage.getItem(KEY_STORAGE) || '';
      return k ? { Authorization: 'Bearer ' + k } : {};
    }

    function showBanner(elId, kind, msg) {
      const el = $(elId);
      if (!msg) { el.className = 'banner'; el.textContent = ''; return; }
      el.className = 'banner show ' + kind;
      el.textContent = msg;
    }

    function setTheme(theme) {
      document.documentElement.setAttribute('data-theme', theme);
      sessionStorage.setItem(THEME_STORAGE, theme);
      $('btnTheme').setAttribute('aria-pressed', theme === 'light' ? 'true' : 'false');
    }

    function switchView(viewName) {
      state.activeView = viewName;
      for (const btn of document.querySelectorAll('#mainNav button')) {
        btn.setAttribute('aria-pressed', btn.dataset.view === viewName ? 'true' : 'false');
      }
      for (const sec of document.querySelectorAll('.workspace .view')) {
        sec.classList.toggle('active', sec.id === 'view-' + viewName);
      }
      if (viewName === 'queue') loadJobs();
    }

    async function downloadArtifact(jobId, artifactName) {
      const res = await fetch('/api/v1/native-jobs/' + encodeURIComponent(jobId) + '/artifacts/' + encodeURIComponent(artifactName), {
        headers: authHeaders(),
      });
      if (!res.ok) {
        showBanner('queueBanner', 'error', 'Artifact download failed (' + res.status + ')');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = artifactName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }

    function makeArtifactButton(jobId, name) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn sm';
      btn.textContent = 'Download ' + name;
      btn.dataset.artifactDownload = name;
      btn.onclick = () => downloadArtifact(jobId, name);
      return btn;
    }

    function renderPreviews() {
      $('previewCount').textContent = String(state.previews.length);
      const list = $('previewList');
      list.replaceChildren();
      if (!state.previews.length) {
        const p = document.createElement('p');
        p.className = 'caption';
        p.textContent = 'No previews deployed yet.';
        list.appendChild(p);
        return;
      }
      for (const p of state.previews) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'preview-row';
        btn.setAttribute('aria-current', p.id === state.selectedPreviewId ? 'true' : 'false');
        const dotClass = p.status === 'ready' ? 'ok' : p.status === 'failed' ? 'err' : 'warn';

        const titleWrap = document.createElement('span');
        titleWrap.className = 'preview-row-title';
        const dot = document.createElement('span');
        dot.className = 'dot ' + dotClass;
        const nameSpan = document.createElement('span');
        nameSpan.textContent = String(p.name || 'Untitled');
        titleWrap.append(dot, nameSpan);

        const metaSpan = document.createElement('span');
        metaSpan.className = 'preview-row-meta';
        metaSpan.textContent = String(p.framework || 'unknown') + ' · ' + String(p.buildMs ?? 0) + 'ms';

        btn.append(titleWrap, metaSpan);
        btn.onclick = () => selectPreview(p.id);
        list.appendChild(btn);
      }
    }

    function selectPreview(previewId) {
      state.selectedPreviewId = previewId;
      const p = state.previews.find((x) => x.id === previewId);
      renderPreviews();
      if (!p) return;
      $('activePreviewTitle').textContent = p.name;
      $('activePreviewMeta').textContent = p.framework + ' · ' + Math.round((p.bundleBytes || 0) / 1024) + ' KB · ' + p.buildMs + 'ms';
      $('activePreviewMeta').classList.remove('hidden');
      $('openFullscreenLink').href = p.previewUrl;
      $('openFullscreenLink').classList.remove('hidden');
      $('goToIosBtn').disabled = false;
      $('triggerNativeBtn').disabled = false;
      $('queueTargetLabel').textContent = 'Target preview: ' + p.name + ' (' + p.id + ')';
      $('emptyStage').classList.add('hidden');
      $('previewFrame').classList.remove('hidden');
      $('previewFrame').src = p.previewUrl;
    }

    function renderJobs() {
      const tbody = $('jobsTableBody');
      tbody.replaceChildren();
      if (!state.jobs.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 6;
        td.className = 'caption';
        td.textContent = 'No native jobs yet.';
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
      }
      for (const j of state.jobs) {
        const tr = document.createElement('tr');
        const dotCls = j.status === 'completed' ? 'ok' : (j.status === 'failed' || j.status === 'cancelled') ? 'err' : 'warn';

        const tdId = document.createElement('td');
        tdId.className = 'mono';
        tdId.textContent = String(j.id || '');

        const tdMode = document.createElement('td');
        tdMode.className = 'mono';
        tdMode.textContent = String(j.mode || '');

        const tdStatus = document.createElement('td');
        const chip = document.createElement('span');
        chip.className = 'status-chip';
        const dot = document.createElement('span');
        dot.className = 'dot ' + dotCls;
        chip.append(dot, document.createTextNode(String(j.status || '')));
        tdStatus.appendChild(chip);

        const tdAttempts = document.createElement('td');
        tdAttempts.className = 'mono';
        tdAttempts.textContent = String(j.attempts ?? 0) + '/' + String(j.maxAttempts ?? 1);

        const tdMac = document.createElement('td');
        tdMac.className = 'mono';
        tdMac.textContent = String(j.macSecondsUsed ?? 0) + 's';

        const artCell = document.createElement('td');
        if (j.artifacts && j.artifacts.length) {
          const wrap = document.createElement('div');
          wrap.className = 'artifact-row';
          for (const a of j.artifacts) wrap.appendChild(makeArtifactButton(j.id, a));
          artCell.appendChild(wrap);
        } else {
          const cap = document.createElement('span');
          cap.className = 'caption';
          cap.textContent = j.error ? String(j.error).slice(0, 60) : '—';
          artCell.appendChild(cap);
        }

        tr.append(tdId, tdMode, tdStatus, tdAttempts, tdMac, artCell);
        tbody.appendChild(tr);
      }
    }

    async function loadJobs() {
      const res = await fetch('/api/v1/native-jobs', { headers: authHeaders() });
      if (!res.ok) return;
      const data = await res.json();
      state.jobs = data.jobs || [];
      renderJobs();
    }

    function showSignedOutState() {
      $('authGate').classList.remove('hidden');
      $('workspace').classList.remove('active');
      $('mainNav').classList.add('hidden');
      $('btnSignOut').classList.add('hidden');
      $('dotAuth').className = 'dot';
      $('txtCredits').textContent = 'Disconnected';
    }

    async function refreshSession() {
      const meRes = await fetch('/api/v1/me', { headers: authHeaders() });
      if (!meRes.ok) {
        showSignedOutState();
        return false;
      }
      const me = await meRes.json();
      state.tenant = me.tenant;
      $('authGate').classList.add('hidden');
      $('workspace').classList.add('active');
      $('mainNav').classList.remove('hidden');
      $('btnSignOut').classList.remove('hidden');
      $('dotAuth').className = 'dot ok';
      $('txtCredits').textContent = me.tenant.plan === 'self-hosted' ? 'Unlimited' : me.tenant.macSecondsBalance + 's credits';

      // Account screen bindings
      state.appleSigningConfigured = Boolean(me.appleSigningConfigured);
      $('acctTenantName').textContent = me.tenant.name;
      $('acctPlanPill').textContent = me.tenant.plan;
      $('acctCreditsBig').textContent = me.tenant.plan === 'self-hosted' ? 'Unlimited' : me.tenant.macSecondsBalance + 's';
      const quota = typeof me.quotaSeconds === 'number' && me.quotaSeconds > 0 ? me.quotaSeconds : 3600;
      const rawPct = me.tenant.plan === 'self-hosted' ? 100 : Math.round((me.tenant.macSecondsBalance / quota) * 100);
      const pct = Math.min(100, Math.max(0, rawPct));
      $('acctMeterFill').style.width = pct + '%';
      $('acctRateLimit').textContent = 'Rate limit: ' + me.tenant.rateLimitPerHour + ' native builds / hour';
      $('cliSnippet').textContent = 'curl -H "Authorization: Bearer $OPENPEACH_API_KEY" ' + window.location.origin + '/api/v1/previews';

      if (me.appleSigningConfigured && me.appleCredentials) {
        $('dotApple').className = 'dot ok';
        $('txtAppleStatus').textContent = 'Key ' + me.appleCredentials.keyId + ' (encrypted)';
      } else {
        $('dotApple').className = 'dot warn';
        $('txtAppleStatus').textContent = 'Not configured';
      }
      updateTestFlightWarning();

      const prevRes = await fetch('/api/v1/previews', { headers: authHeaders() });
      if (prevRes.ok) {
        const { previews } = await prevRes.json();
        state.previews = previews || [];
        renderPreviews();
        if (!state.selectedPreviewId && state.previews[0]) {
          selectPreview(state.previews[0].id);
        }
      }
      await loadJobs();
      return true;
    }

    // Event bindings
    $('btnTheme').onclick = () => {
      const cur = document.documentElement.getAttribute('data-theme') || 'dark';
      setTheme(cur === 'dark' ? 'light' : 'dark');
    };
    $('btnSignOut').onclick = () => {
      const tok = sessionStorage.getItem(KEY_STORAGE);
      if (tok && tok.startsWith('op_sess_')) {
        fetch('/api/v1/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + tok } }).catch(() => {});
      }
      sessionStorage.removeItem(KEY_STORAGE);
      state.tenant = null;
      state.selectedPreviewId = null;
      $('apiKeyInput').value = '';
      showSignedOutState();
    };

    for (const tabBtn of document.querySelectorAll('#authTabs button')) {
      tabBtn.onclick = () => {
        const mode = tabBtn.dataset.authTab;
        showBanner('authError', '', '');
        for (const b of document.querySelectorAll('#authTabs button')) {
          b.setAttribute('aria-pressed', b.dataset.authTab === mode ? 'true' : 'false');
        }
        $('authForm').classList.toggle('hidden', mode !== 'apikey');
        $('loginForm').classList.toggle('hidden', mode !== 'login');
        $('registerForm').classList.toggle('hidden', mode !== 'register');
      };
    }

    $('loginForm').onsubmit = async (e) => {
      e.preventDefault();
      showBanner('authError', '', '');
      const res = await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: $('loginEmail').value.trim(), password: $('loginPassword').value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.sessionToken) {
        showBanner('authError', 'error', data.error || 'Invalid email or password.');
        return;
      }
      $('loginPassword').value = '';
      sessionStorage.setItem(KEY_STORAGE, data.sessionToken);
      await refreshSession();
    };

    $('registerForm').onsubmit = async (e) => {
      e.preventDefault();
      showBanner('authError', '', '');
      const res = await fetch('/api/v1/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: $('regName').value.trim(),
          email: $('regEmail').value.trim(),
          password: $('regPassword').value,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.sessionToken) {
        showBanner('authError', 'error', data.error || 'Registration failed.');
        return;
      }
      $('regPassword').value = '';
      sessionStorage.setItem(KEY_STORAGE, data.sessionToken);
      await refreshSession();
      if (data.apiKey) {
        showBanner('keyBanner', 'ok', 'Workspace created. Save your initial CLI API key now: ' + data.apiKey);
      }
    };

    $('rotateKeyBtn').onclick = async () => {
      $('rotateKeyBtn').disabled = true;
      showBanner('keyBanner', '', '');
      try {
        const res = await fetch('/api/v1/auth/rotate-key', { method: 'POST', headers: authHeaders() });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.apiKey) {
          showBanner('keyBanner', 'error', data.error || 'Failed to rotate API key');
          return;
        }
        const cur = sessionStorage.getItem(KEY_STORAGE) || '';
        if (cur.startsWith('op_live_')) {
          sessionStorage.setItem(KEY_STORAGE, data.apiKey);
        }
        showBanner('keyBanner', 'ok', 'New API key (shown once): ' + data.apiKey);
      } finally {
        $('rotateKeyBtn').disabled = false;
      }
    };

    async function loadBillingPacks() {
      const res = await fetch('/api/v1/billing/packs');
      if (!res.ok) return;
      const data = await res.json();
      const wrap = $('billingPacks');
      wrap.replaceChildren();
      $('billingStatusLabel').textContent = data.creemConfigured
        ? 'Creem Checkout active (MoR · Global tax included)'
        : data.stripeConfigured
          ? 'Stripe Checkout active'
          : 'Configure CREEM_API_KEY (or STRIPE_SECRET_KEY) to enable live checkout';
      for (const pack of data.packs || []) {
        const card = document.createElement('div');
        card.className = 'card';
        const head = document.createElement('div');
        head.className = 'space-between';
        const title = document.createElement('strong');
        title.textContent = pack.label;
        const price = document.createElement('span');
        price.className = 'mono';
        price.textContent = '$' + (pack.amountCents / 100).toFixed(0) + (pack.billingCycle === 'monthly' ? '/mo' : '');
        head.append(title, price);
        const meta = document.createElement('div');
        meta.className = 'row';
        if (typeof pack.includedBuilds === 'number') {
          const buildsPill = document.createElement('span');
          buildsPill.className = 'status-chip mono';
          buildsPill.textContent = pack.includedBuilds + ' M4 builds';
          meta.appendChild(buildsPill);
        }
        const cyclePill = document.createElement('span');
        cyclePill.className = 'status-chip';
        cyclePill.textContent = pack.billingCycle === 'monthly' ? 'Monthly plan' : 'One-time top-up';
        meta.appendChild(cyclePill);
        const desc = document.createElement('p');
        desc.className = 'caption';
        desc.textContent = pack.description;
        card.append(head, meta, desc);
        if (Array.isArray(pack.features) && pack.features.length) {
          const list = document.createElement('ul');
          list.className = 'caption';
          list.style.margin = '0';
          list.style.paddingLeft = '18px';
          list.style.display = 'flex';
          list.style.flexDirection = 'column';
          list.style.gap = '3px';
          for (const feat of pack.features) {
            const li = document.createElement('li');
            li.textContent = feat;
            list.appendChild(li);
          }
          card.appendChild(list);
        }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn sm primary';
        btn.style.marginTop = 'auto';
        btn.textContent = pack.billingCycle === 'monthly' ? 'Select Plan' : 'Buy Top-Up';
        btn.onclick = async () => {
          btn.disabled = true;
          showBanner('billingBanner', '', '');
          try {
            const cRes = await fetch('/api/v1/billing/checkout', {
              method: 'POST',
              headers: { ...authHeaders(), 'content-type': 'application/json' },
              body: JSON.stringify({ packId: pack.id }),
            });
            const cData = await cRes.json().catch(() => ({}));
            if (!cRes.ok || !cData.checkoutUrl) {
              showBanner('billingBanner', 'error', cData.error || 'Checkout unavailable');
              return;
            }
            window.location.assign(cData.checkoutUrl);
          } finally {
            btn.disabled = false;
          }
        };
        card.appendChild(btn);
        wrap.appendChild(card);
      }
    }

    async function initAuthProviders() {
      const res = await fetch('/api/v1/auth/providers').catch(() => null);
      if (!res || !res.ok) return;
      const p = await res.json();
      if (p.github) $('oauthGithubBtn').classList.remove('hidden');
      if (p.google) $('oauthGoogleBtn').classList.remove('hidden');
      if (p.github || p.google) $('oauthRow').classList.remove('hidden');
    }
    for (const btn of document.querySelectorAll('#mainNav button')) {
      btn.onclick = () => switchView(btn.dataset.view);
    }
    $('goToIosBtn').onclick = () => switchView('queue');
    function updateTestFlightWarning() {
      if (state.buildMode === 'testflight' && !state.appleSigningConfigured) {
        showBanner('queueBanner', 'error', 'TestFlight requires an encrypted Apple App Store Connect key. Configure one in Signing & Account first.');
      } else if ($('queueBanner').textContent.startsWith('TestFlight requires')) {
        showBanner('queueBanner', '', '');
      }
    }

    for (const card of document.querySelectorAll('#modeSelector .mode-card')) {
      card.onclick = () => {
        state.buildMode = card.dataset.mode;
        for (const c of document.querySelectorAll('#modeSelector .mode-card')) {
          c.setAttribute('aria-pressed', c.dataset.mode === state.buildMode ? 'true' : 'false');
        }
        updateTestFlightWarning();
      };
    }

    $('authForm').onsubmit = async (e) => {
      e.preventDefault();
      showBanner('authError', '', '');
      const key = $('apiKeyInput').value.trim();
      if (!key) return;
      sessionStorage.setItem(KEY_STORAGE, key);
      const ok = await refreshSession();
      if (!ok) {
        sessionStorage.removeItem(KEY_STORAGE);
        showBanner('authError', 'error', 'Authentication failed: invalid API key.');
      }
    };

    $('uploadForm').onsubmit = async (e) => {
      e.preventDefault();
      showBanner('uploadBanner', '', '');
      const file = $('uploadFile').files[0];
      if (!file) return;
      $('uploadBtn').disabled = true;
      try {
        const fd = new FormData();
        fd.set('name', $('uploadName').value.trim() || 'app-preview');
        fd.set('archive', file, file.name);
        const res = await fetch('/api/v1/previews', { method: 'POST', headers: authHeaders(), body: fd });
        const data = await res.json();
        if (!res.ok) {
          showBanner('uploadBanner', 'error', data.error || 'Build failed');
          return;
        }
        showBanner('uploadBanner', 'ok', 'Built in ' + data.preview.buildMs + 'ms (' + data.preview.framework + ')');
        $('uploadName').value = '';
        $('uploadFile').value = '';
        await refreshSession();
        selectPreview(data.preview.id);
      } finally {
        $('uploadBtn').disabled = false;
      }
    };

    $('triggerNativeBtn').onclick = async () => {
      if (!state.selectedPreviewId) return;
      if (state.buildMode === 'testflight' && !state.appleSigningConfigured) {
        updateTestFlightWarning();
        return;
      }
      showBanner('queueBanner', '', '');
      $('liveArtifacts').innerHTML = '';
      $('logConsole').textContent = '';
      $('triggerNativeBtn').disabled = true;
      try {
        const res = await fetch('/api/v1/previews/' + state.selectedPreviewId + '/native-build', {
          method: 'POST',
          headers: { ...authHeaders(), 'content-type': 'application/json' },
          body: JSON.stringify({
            mode: state.buildMode,
            scheme: $('schemeInput').value.trim() || undefined,
            device: $('deviceInput').value.trim() || undefined,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          showBanner('queueBanner', 'error', data.error || 'Failed to enqueue job (' + res.status + ')');
          return;
        }
        state.activeJobId = data.job.id;
        $('cancelJobBtn').disabled = false;
        const streamRes = await fetch(data.streamUrl, { headers: authHeaders() });
        const reader = streamRes.body.getReader();
        const dec = new TextDecoder();
        const seenArtifacts = new Set();
        const addArtifactOnce = (name) => {
          if (!name || seenArtifacts.has(name)) return;
          seenArtifacts.add(name);
          $('liveArtifacts').appendChild(makeArtifactButton(state.activeJobId, name));
        };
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
              const msg = evt.message || (evt.type === 'complete'
                ? (evt.report && evt.report.passed === false ? 'Build failed' : 'Build completed')
                : '');
              $('logConsole').textContent += '[' + (evt.phase || evt.type || 'log') + '] ' + msg + '\\n';
              $('logConsole').scrollTop = $('logConsole').scrollHeight;
              if (evt.type === 'artifact' && evt.artifactName) {
                addArtifactOnce(evt.artifactName);
              }
              if (evt.type === 'complete' && evt.report && evt.report.artifacts) {
                for (const name of Object.keys(evt.report.artifacts)) addArtifactOnce(name);
              }
              if (evt.type === 'error' || (evt.type === 'complete' && evt.report && evt.report.passed === false)) {
                showBanner('queueBanner', 'error', msg || 'Native build failed');
              }
            } catch {
              $('logConsole').textContent += line + '\\n';
            }
          }
        }
      } finally {
        state.activeJobId = null;
        $('cancelJobBtn').disabled = true;
        $('triggerNativeBtn').disabled = !state.selectedPreviewId;
        await refreshSession();
      }
    };

    $('cancelJobBtn').onclick = async () => {
      if (!state.activeJobId) return;
      const targetId = state.activeJobId;
      $('cancelJobBtn').disabled = true;
      try {
        const res = await fetch('/api/v1/native-jobs/' + encodeURIComponent(targetId), {
          method: 'DELETE',
          headers: authHeaders(),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          showBanner('queueBanner', 'error', errData.error || 'Failed to cancel job (' + res.status + ')');
          if (state.activeJobId === targetId) $('cancelJobBtn').disabled = false;
          return;
        }
        showBanner('queueBanner', 'ok', 'Cancellation requested for ' + targetId + '.');
        await loadJobs();
      } catch (err) {
        showBanner('queueBanner', 'error', 'Network error cancelling job: ' + (err && err.message ? err.message : String(err)));
        if (state.activeJobId === targetId) $('cancelJobBtn').disabled = false;
      }
    };
    $('refreshJobsBtn').onclick = () => loadJobs();

    $('appleForm').onsubmit = async (e) => {
      e.preventDefault();
      showBanner('appleBanner', '', '');
      const res = await fetch('/api/v1/apple-credentials', {
        method: 'PUT',
        headers: { ...authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({
          issuerId: $('ascIssuer').value.trim(),
          keyId: $('ascKeyId').value.trim(),
          teamId: $('ascTeamId').value.trim() || undefined,
          privateKeyPem: $('ascPem').value.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showBanner('appleBanner', 'error', data.error || 'Failed to save key');
        return;
      }
      $('ascPem').value = '';
      showBanner('appleBanner', 'ok', 'Encrypted with AES-256-GCM and stored.');
      await refreshSession();
    };

    $('copyCliBtn').onclick = async () => {
      try {
        await navigator.clipboard.writeText($('cliSnippet').textContent || '');
        $('copyCliBtn').textContent = 'Copied';
        setTimeout(() => { $('copyCliBtn').textContent = 'Copy'; }, 1600);
      } catch {}
    };

    const savedTheme = sessionStorage.getItem(THEME_STORAGE);
    if (savedTheme === 'light' || savedTheme === 'dark') setTheme(savedTheme);
    if (window.location.hash.startsWith('#session=')) {
      const tok = decodeURIComponent(window.location.hash.slice('#session='.length));
      if (tok) sessionStorage.setItem(KEY_STORAGE, tok);
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    const urlParams = new URLSearchParams(window.location.search);
    const billingParam = urlParams.get('billing');
    const requestedPlan = urlParams.get('plan');
    if (requestedPlan) {
      sessionStorage.setItem('openpeach_pending_plan', requestedPlan);
    }
    initAuthProviders();
    loadBillingPacks();
    if (sessionStorage.getItem(KEY_STORAGE)) {
      refreshSession().then(() => {
        const wantAccount =
          window.location.hash === '#account' ||
          billingParam === 'success' ||
          billingParam === 'cancelled' ||
          Boolean(sessionStorage.getItem('openpeach_pending_plan'));
        if (wantAccount) {
          switchView('account');
        }
        if (billingParam === 'success') {
          showBanner('billingBanner', 'ok', 'Payment completed! Your build credits and plan have been updated.');
          history.replaceState(null, '', window.location.pathname + '#account');
        } else if (billingParam === 'cancelled') {
          showBanner('billingBanner', 'error', 'Checkout was cancelled. No charge was made.');
          history.replaceState(null, '', window.location.pathname + '#account');
        } else {
          const pendingPlan = sessionStorage.getItem('openpeach_pending_plan');
          if (pendingPlan) {
            sessionStorage.removeItem('openpeach_pending_plan');
            showBanner('billingBanner', 'ok', 'Signed in — select your chosen plan below to continue to checkout.');
          }
        }
      });
    }
  </script>
</body>
</html>`;
}
