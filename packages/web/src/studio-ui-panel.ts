/**
 * @openpeach/web — DOM of the Studio panel.
 *
 * Everything is built with `createElement` and `textContent`: labels, file names and compiler
 * output come from outside.
 */

import {
  StudioUiController,
  currentProblem,
  dirtyFiles,
  isAgentSource,
  isBusy,
  isDirty,
  type StudioActivity,
  type StudioDiagnostic,
  type StudioFetchLike,
  type StudioProblem,
  type StudioTab,
  type StudioUiState,
} from './studio-ui-controller.ts';

export interface StudioClipboardLike {
  writeText(text: string): Promise<void>;
}

export interface StudioAudioControlLike {
  isMuted(): boolean;
  setMuted(muted: boolean): void;
  unlock(): boolean;
}

export interface MountIosStudioPanelOptions {
  controller?: StudioUiController;
  fetchImpl?: StudioFetchLike;
  document?: Document;
  clipboard?: StudioClipboardLike | null;
  audioControl?: () => StudioAudioControlLike | null;
  now?: () => number;
  /** Runs `tick` once a second until the returned function is called. */
  everySecond?: (tick: () => void) => () => void;
  onOpenChange?: (open: boolean) => void;
  onTakeOverChange?: (active: boolean) => void;
  onSwitchDevice?: (deviceId: string) => void;
  onRestartApp?: () => void;
  onToggleTheme?: () => void;
}

export interface MountedIosStudioPanel {
  controller: StudioUiController;
  unmount: () => void;
}

const TABS: ReadonlyArray<{ id: StudioTab; label: string }> = [
  { id: 'activity', label: 'Activity' },
  { id: 'code', label: 'Code' },
  { id: 'games', label: 'Games' },
];

const SOURCE_LABELS: Record<StudioActivity['source'], string> = {
  mcp: 'Agent',
  cli: 'Command line',
  studio: 'Studio',
  external: 'Outside edit',
};

const ACTIVITY_STATUS_LABELS: Record<StudioActivity['status'], string> = {
  building: 'Building',
  done: 'Done',
  failed: 'Failed',
};

const ICONS = {
  check: ['M20 6 9 17l-5-5'],
  close: ['M18 6 6 18', 'm6 6 12 12'],
  copy: ['M8 8h12v12H8z', 'M16 8V4H4v12h4'],
  failed: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M12 8v5', 'M12 16v.01'],
  more: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
  building: ['M21 12a9 9 0 1 1-6.2-8.6'],
  share: ['M12 15V3', 'm8 7 4-4 4 4', 'M5 12v8h14v-8'],
  sound: ['M11 5 6 9H3v6h3l5 4z', 'M15.5 8.5a5 5 0 0 1 0 7', 'M18.5 5.5a9 9 0 0 1 0 13'],
  muted: ['M11 5 6 9H3v6h3l5 4z', 'm16 9 5 6', 'm21 9-5 6'],
  undo: ['M9 14 4 9l5-5', 'M4 9h10a6 6 0 0 1 0 12h-3'],
} as const;
type IconName = keyof typeof ICONS;

const SVG_NS = 'http://www.w3.org/2000/svg';
const COPIED_FEEDBACK_MS = 1800;

interface ElementOptions {
  id?: string;
  className?: string;
  text?: string;
  attrs?: Record<string, string>;
  children?: readonly Node[];
  onClick?: () => void;
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h` : `${Math.floor(hours / 24)} d`;
}

/** Text a shell reads as one argument. */
export function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

export function studioCommand(cli: string[], projectDir: string | null, ...options: string[]): string {
  return [...cli.map(shellQuote), 'studio', projectDir ? shellQuote(projectDir) : '<project folder>', ...options].join(' ');
}

/** Keeps the port of this Studio, because agents were given its address. */
function portOption(url: string | null): string[] {
  const port = url ? new URL(url).port : '';
  return port ? [`--port ${port}`] : [];
}

export interface StudioBadge {
  tone: 'ok' | 'busy' | 'error';
  label: string;
}

/** One line about the state of the app; null while nothing is known. */
export function describeStudioState(state: StudioUiState, now: number): StudioBadge | null {
  const { build, preview } = state;
  if (state.connection === 'offline') return { tone: 'error', label: 'Offline' };
  if (build?.status === 'building') {
    const elapsed = build.startedAt === undefined ? '' : ` ${formatElapsed(now - build.startedAt)}`;
    return { tone: 'busy', label: `Building${elapsed}` };
  }
  if (preview?.status === 'crashed') return { tone: 'error', label: 'App stopped' };
  if (build?.status === 'failed') return { tone: 'error', label: 'Build failed' };
  if (preview?.status === 'failed') return { tone: 'error', label: 'App did not start' };
  if (state.busy) return { tone: 'busy', label: 'Working' };
  if (preview?.status === 'starting') return { tone: 'busy', label: 'Starting app' };
  if (preview?.status === 'reloading') return { tone: 'busy', label: 'Loading build' };
  if (preview?.status === 'running') return { tone: 'ok', label: 'Live' };
  return null;
}

/** The ways to connect a coding agent, with the address of this Studio filled in. */
export function connectSnippets(
  cli: string[],
  url: string,
  projectDir: string
): Array<{ id: string; label: string; text: string }> {
  const [command, ...args] = [...cli, 'mcp', '--studio', url];
  const shellCli = cli.map(shellQuote).join(' ');
  const mcp = `${shellCli} mcp --studio ${url}`;
  return [
    { id: 'claude', label: 'Claude Code', text: `claude mcp add openpeach -- ${mcp}` },
    { id: 'codex', label: 'Codex', text: `codex mcp add openpeach -- ${mcp}` },
    {
      id: 'json',
      label: 'Other MCP clients',
      text: [
        '{ "mcpServers": { "openpeach": {',
        `  "command": ${JSON.stringify(command)},`,
        `  "args": ${JSON.stringify(args).replaceAll('","', '", "')}`,
        '} } }',
      ].join('\n'),
    },
    {
      id: 'prompt',
      label: 'Then ask your agent',
      text: `The SwiftUI app in ${projectDir} is running in OpenPeach Studio at ${url}. Read its source with the openpeach_studio tools, take a screenshot, make the main title larger, and take another screenshot to check it.`,
    },
    {
      id: 'cli',
      label: 'Without MCP, from a shell',
      text: ['status', 'read <file>', 'edit <file> --old <text> --new <text>', 'screenshot']
        .map((action) => `${shellCli} studio ${action} --studio ${url}`)
        .join('\n'),
    },
  ];
}

/** Resting heights of the phone sheet, as fractions of the viewport. */
const SHEET_DETENTS = [0.22, 0.46, 0.88] as const;

/** Lets the phone sheet follow the finger and settle where it was thrown. */
function bindSheetDrag(
  doc: Document,
  panel: HTMLElement,
  handles: readonly HTMLElement[],
  listen: (target: EventTarget | null, event: string, handler: (ev: Event) => void) => void
): void {
  const setHeight = (value: string) => doc.body.style.setProperty('--studio-sheet-h', value);
  let drag: { startY: number; startH: number; lastY: number; lastT: number; velocity: number } | null = null;

  for (const handle of handles) {
    listen(handle, 'pointerdown', (ev) => {
      const e = ev as PointerEvent;
      if ((e.target as Element).closest('button, summary, details')) return;
      drag = {
        startY: e.clientY,
        startH: panel.getBoundingClientRect().height,
        lastY: e.clientY,
        lastT: e.timeStamp,
        velocity: 0,
      };
      handle.setPointerCapture(e.pointerId);
      doc.body.classList.add('studio-sheet-dragging');
    });
    listen(handle, 'pointermove', (ev) => {
      if (!drag) return;
      const e = ev as PointerEvent;
      const dt = e.timeStamp - drag.lastT;
      if (dt > 0) drag.velocity = (drag.lastY - e.clientY) / dt;
      drag.lastY = e.clientY;
      drag.lastT = e.timeStamp;
      setHeight(`${drag.startH + drag.startY - e.clientY}px`);
    });
    const settle = () => {
      if (!drag) return;
      const viewport = doc.documentElement.clientHeight;
      // Project the throw 200ms ahead so a quick flick reaches the next detent.
      const projected = (drag.startH + drag.startY - drag.lastY + drag.velocity * 200) / viewport;
      const target = SHEET_DETENTS.reduce((a, b) => (Math.abs(b - projected) < Math.abs(a - projected) ? b : a));
      drag = null;
      doc.body.classList.remove('studio-sheet-dragging');
      setHeight(`${target * 100}dvh`);
    };
    listen(handle, 'pointerup', settle);
    listen(handle, 'pointercancel', settle);
  }
}

function runEverySecond(tick: () => void): () => void {
  const timer = setInterval(tick, 1000);
  return () => clearInterval(timer);
}

export function mountIosStudioPanel(options: MountIosStudioPanelOptions = {}): MountedIosStudioPanel {
  const doc = options.document ?? document;
  const now = options.now ?? (() => Date.now());
  const controller = options.controller ?? new StudioUiController({ fetchImpl: options.fetchImpl, now });
  const clipboard = options.clipboard !== undefined ? options.clipboard : (navigator.clipboard ?? null);
  const audio = options.audioControl ?? (() => null);
  const cleanups: Array<() => void> = [];

  const listen = (target: EventTarget | null, event: string, handler: (ev: Event) => void) => {
    if (!target) return;
    target.addEventListener(event, handler);
    cleanups.push(() => target.removeEventListener(event, handler));
  };

  const byId = (id: string) => doc.getElementById(id);
  const panelEl = byId('ios-studio-panel');
  if (!panelEl) throw new Error('The page has no #ios-studio-panel element');

  // --- Building blocks -----------------------------------------------------------

  // Handlers go on the element itself: lists are rebuilt often and their elements thrown away.
  function el<K extends keyof HTMLElementTagNameMap>(tag: K, opts: ElementOptions = {}): HTMLElementTagNameMap[K] {
    const node = doc.createElement(tag);
    if (opts.id) node.id = opts.id;
    if (opts.className) node.className = opts.className;
    if (opts.text !== undefined) node.textContent = opts.text;
    for (const [name, value] of Object.entries(opts.attrs ?? {})) node.setAttribute(name, value);
    for (const child of opts.children ?? []) node.appendChild(child);
    if (opts.onClick) node.addEventListener('click', opts.onClick);
    return node;
  }

  function icon(name: IconName): SVGSVGElement {
    const svg = doc.createElementNS(SVG_NS, 'svg');
    const attrs = {
      class: `studio-icon studio-icon-${name}`,
      width: '16',
      height: '16',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.75',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    };
    for (const [key, value] of Object.entries(attrs)) svg.setAttribute(key, value);
    for (const d of ICONS[name]) {
      const path = doc.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    }
    return svg;
  }

  function button(opts: ElementOptions & { icon?: IconName; label?: string }): HTMLButtonElement {
    const node = el('button', { ...opts, text: undefined });
    node.type = 'button';
    if (opts.icon) node.appendChild(icon(opts.icon));
    if (opts.text !== undefined) node.appendChild(el('span', { text: opts.text }));
    if (opts.label) {
      node.setAttribute('aria-label', opts.label);
      node.setAttribute('title', opts.label);
    }
    return node;
  }

  function replaceChildren(parent: Element, children: readonly Node[]): void {
    while (parent.firstChild) parent.removeChild(parent.firstChild);
    for (const child of children) parent.appendChild(child);
  }

  function setText(node: Element | null, text: string): void {
    if (node && node.textContent !== text) node.textContent = text;
  }

  /** Rebuilds part of the panel only when what it shows changed, and keeps the focus in it. */
  function region(container: HTMLElement, build: (state: StudioUiState) => Node[], key: (state: StudioUiState) => unknown) {
    let shown: string | null = null;
    return (state: StudioUiState) => {
      const next = JSON.stringify(key(state));
      if (next === shown) return;
      shown = next;
      const active = doc.activeElement;
      const focusedId = active && container.contains(active) ? active.id : '';
      replaceChildren(container, build(state));
      if (focusedId) byId(focusedId)?.focus();
    };
  }

  function copyButton(id: string, label: string, source: HTMLElement): HTMLButtonElement {
    const copy = button({ id, className: 'studio-icon-btn studio-copy-btn', icon: 'copy', label });
    copy.addEventListener('click', () => {
      const show = (name: IconName, feedback: string) => {
        replaceChildren(copy, [icon(name), el('span', { className: 'studio-copy-feedback', text: feedback })]);
        setTimeout(() => replaceChildren(copy, [icon('copy')]), COPIED_FEEDBACK_MS);
      };
      // Browsers only offer the clipboard on https and localhost, so a phone gets the text selected.
      const select = () => {
        doc.getSelection()?.selectAllChildren(source);
        show('check', 'Selected');
      };
      if (!clipboard) {
        select();
        return;
      }
      clipboard.writeText(source.textContent ?? '').then(() => show('check', 'Copied'), select);
    });
    return copy;
  }

  function snippet(id: string, label: string, text: string): HTMLElement {
    // Whole words, because a browser may otherwise break a line inside an option like `--studio`.
    const words = text.split(/(\s+)/).map((word) => el('span', { text: word, className: word.startsWith('-') ? 'studio-option' : '' }));
    const code = el('code', { id: `${id}-text`, children: words });
    return el('div', {
      className: 'studio-snippet',
      children: [
        el('div', {
          className: 'studio-snippet-head',
          children: [el('span', { text: label }), copyButton(`${id}-copy`, `Copy: ${label}`, code)],
        }),
        el('pre', { className: 'studio-snippet-body', children: [code] }),
      ],
    });
  }

  function diagnosticsList(problem: StudioProblem, idPrefix: string): HTMLElement {
    if (problem.diagnostics.length === 0) return el('pre', { className: 'studio-problem-text', text: problem.message });
    const row = (diagnostic: StudioDiagnostic, index: number) =>
      el('li', {
        children: [
          el('button', {
            id: `${idPrefix}-${index}`,
            className: 'studio-diagnostic',
            attrs: { type: 'button' },
            onClick: () => void controller.openDiagnostic(diagnostic),
            children: [
              el('span', {
                className: 'studio-diagnostic-place',
                text: `${diagnostic.file}:${diagnostic.line}:${diagnostic.column}`,
              }),
              el('span', { text: diagnostic.message }),
            ],
          }),
        ],
      });
    return el('ul', { className: 'studio-diagnostics', children: problem.diagnostics.map(row) });
  }

  // --- Header --------------------------------------------------------------------

  const appNameEl = el('span', { className: 'studio-panel-app-name' });
  const badgeEl = el('span', { id: 'studio-build-status', className: 'studio-build-badge' });
  const undoLabelEl = el('span', { className: 'studio-undo-label' });
  const undoBtn = button({ id: 'studio-btn-undo', className: 'studio-icon-btn', icon: 'undo' });
  undoBtn.appendChild(undoLabelEl);
  undoBtn.addEventListener('click', () => void controller.undo());
  const shareBtn = button({
    id: 'studio-btn-qr',
    className: 'studio-icon-btn',
    icon: 'share',
    label: 'Open on a phone or share',
    attrs: { 'aria-expanded': 'false', 'aria-controls': 'studio-qr-popover' },
    onClick: () => controller.setQrOpen(!controller.getState().qrOpen),
  });
  const closeBtn = button({
    id: 'studio-btn-close',
    className: 'studio-icon-btn',
    icon: 'close',
    label: 'Close Studio',
    onClick: () => closePanel(),
  });

  const soundBtn = button({ id: 'studio-btn-audio', className: 'studio-menu-item' });
  const syncSound = () => {
    const muted = audio()?.isMuted() ?? false;
    replaceChildren(soundBtn, [icon(muted ? 'muted' : 'sound'), el('span', { text: muted ? 'Turn sound on' : 'Turn sound off' })]);
  };
  soundBtn.addEventListener('click', () => {
    const control = audio();
    if (!control) return;
    control.setMuted(!control.isMuted());
    if (!control.isMuted()) control.unlock();
    syncSound();
  });
  const themeBtn = button({ id: 'studio-btn-theme', className: 'studio-menu-item', onClick: () => options.onToggleTheme?.() });
  const syncTheme = () => {
    const dark = doc.documentElement.getAttribute('data-theme') === 'dark';
    replaceChildren(themeBtn, [el('span', { text: dark ? 'Use the light theme' : 'Use the dark theme' })]);
  };
  const restartBtn = button({
    id: 'studio-btn-restart',
    className: 'studio-menu-item',
    text: 'Restart app',
    onClick: () => options.onRestartApp?.(),
  });
  const moreSummary = el('summary', {
    id: 'studio-btn-more',
    className: 'studio-icon-btn studio-more-btn',
    attrs: { 'aria-label': 'More', title: 'More' },
    children: [icon('more')],
  });
  const moreMenu = el('details', {
    className: 'studio-more',
    children: [moreSummary, el('div', { className: 'studio-more-list', children: [restartBtn, soundBtn, themeBtn] })],
  });
  listen(moreMenu, 'toggle', () => {
    syncSound();
    syncTheme();
  });
  listen(doc, 'click', (ev) => {
    if (moreMenu.open && !moreSummary.contains(ev.target as Node)) moreMenu.open = false;
  });

  const tabButtons = TABS.map(({ id, label }) =>
    button({
      id: `studio-tab-${id}`,
      className: 'studio-seg-btn',
      text: label,
      attrs: { role: 'tab', 'aria-controls': `studio-pane-${id}` },
      onClick: () => controller.setActiveTab(id),
    })
  );
  const tabsEl = el('div', {
    className: 'studio-segmented-tabs',
    attrs: { role: 'tablist', 'aria-label': 'Studio views' },
    children: tabButtons,
  });
  listen(tabsEl, 'keydown', (ev) => {
    const { key } = ev as KeyboardEvent;
    const current = TABS.findIndex(({ id }) => id === controller.getState().activeTab);
    const targets: Record<string, number> = {
      ArrowRight: (current + 1) % TABS.length,
      ArrowLeft: (current + TABS.length - 1) % TABS.length,
      Home: 0,
      End: TABS.length - 1,
    };
    const target = targets[key];
    const tab = target === undefined ? undefined : TABS[target];
    if (target === undefined || !tab) return;
    ev.preventDefault();
    // The page also sends arrow keys to the running app.
    ev.stopPropagation();
    controller.setActiveTab(tab.id);
    tabButtons[target]?.focus();
  });

  const grabber = el('div', { className: 'studio-sheet-grabber', attrs: { 'aria-hidden': 'true' } });
  const header = el('div', {
    className: 'studio-panel-header',
    children: [
      el('div', { className: 'studio-panel-title', children: [appNameEl, badgeEl] }),
      el('div', { className: 'studio-header-actions', children: [undoBtn, shareBtn, moreMenu, closeBtn] }),
    ],
  });
  bindSheetDrag(doc, panelEl, [grabber, header], listen);

  // --- Notices and sharing -----------------------------------------------------------

  const noticeText = el('span');
  const noticeEl = el('div', {
    id: 'studio-notice',
    className: 'studio-notice',
    attrs: { role: 'alert' },
    children: [
      noticeText,
      button({ className: 'studio-icon-btn', icon: 'close', label: 'Dismiss', onClick: () => controller.dismissNotice() }),
    ],
  });
  const offlineEl = el('section', { id: 'studio-offline', className: 'studio-offline' });
  const renderOffline = region(
    offlineEl,
    (state) => [
      el('h2', { text: 'Studio is not running' }),
      el('p', { text: 'Start it for a SwiftUI project, then open the address it prints:' }),
      snippet('studio-offline-command', 'Terminal', studioCommand(state.cliCommand, state.projectDir, ...portOption(state.url))),
    ],
    (state) => state.projectDir
  );

  const shareEl = el('section', {
    id: 'studio-qr-popover',
    className: 'studio-qr-popover',
    attrs: { 'aria-label': 'Open on a phone or share' },
  });
  const renderShare = region(
    shareEl,
    (state) => {
      const { tunnel, tunnelBusy, lanUrl } = state;
      const publicUrl = tunnel.active ? tunnel.publicUrl : null;
      const target = publicUrl ? 'tunnel' : 'lan';
      const address = publicUrl ?? state.lanUrlWithKey ?? lanUrl;
      const parts: Node[] = [
        el('div', {
          className: 'studio-qr-header',
          children: [
            el('h2', { text: publicUrl ? 'Public link' : 'Open on your phone' }),
            button({ className: 'studio-icon-btn', icon: 'close', label: 'Close sharing', onClick: () => closeShare() }),
          ],
        }),
      ];
      if (address) {
        const image = el('img', { id: 'studio-qr-img', className: 'studio-qr-img', attrs: { alt: `QR code for ${target === 'lan' ? 'this network' : 'the public link'}` } });
        void controller.loadQrCode(target).then((src) => {
          if (src) image.setAttribute('src', src);
          else image.hidden = true;
        });
        parts.push(
          image,
          snippet('studio-qr-url', publicUrl ? 'Address' : 'Address on this network', address),
          el('p', {
            className: 'studio-hint',
            text: publicUrl
              ? 'Anyone on the internet with this link can play the app until you stop it. They cannot see or change the source.'
              : 'For a phone on the same network. This address contains a key: whoever has it can change the project.',
          })
        );
      } else {
        parts.push(
          el('p', { text: 'This Studio only answers on this computer. To open it from a phone on the same network, restart it with:' }),
          snippet('studio-lan-command', 'Terminal', studioCommand(state.cliCommand, state.projectDir, '--host 0.0.0.0', ...portOption(state.url)))
        );
      }
      if (tunnel.error) {
        parts.push(el('p', { className: 'studio-error-text', text: tunnel.error }));
        if (tunnel.installHint) parts.push(snippet('studio-tunnel-install', 'Install', tunnel.installHint));
      }
      if (!publicUrl) {
        parts.push(
          el('p', { className: 'studio-hint', text: 'A public link lets anyone on the internet who has it play the app.' })
        );
      }
      const action = publicUrl ? 'Stop public link' : 'Create public link';
      const toggle = button({
        id: 'studio-btn-tunnel-toggle',
        className: 'studio-btn-ghost',
        text: tunnelBusy ? 'Working' : action,
        onClick: () => void controller.toggleTunnel(),
      });
      toggle.disabled = tunnelBusy;
      parts.push(toggle);
      return parts;
    },
    (state) => [state.qrOpen, state.tunnel, state.tunnelBusy, state.lanUrl, state.lanUrlWithKey, state.projectDir]
  );

  // --- Activity --------------------------------------------------------------------

  const agentStatusEl = el('p', { id: 'studio-agent-status', className: 'studio-agent-status' });
  const connectEl = el('div', { className: 'studio-connect' });
  const renderConnect = region(
    connectEl,
    ({ cliCommand, url, projectDir, lastAgentRequestAt }) => {
      if (!url || !projectDir) return [];
      const body = [
        el('p', { text: 'Your own coding agent edits this app. Add OpenPeach to it once:' }),
        ...connectSnippets(cliCommand, url, projectDir).map(({ id, label, text }) => snippet(`studio-connect-${id}`, label, text)),
      ];
      if (lastAgentRequestAt === null) return [el('h2', { text: 'Connect a coding agent' }), ...body];
      return [el('details', { children: [el('summary', { text: 'Connect another agent' }), ...body] })];
    },
    ({ url, projectDir, lastAgentRequestAt }) => [url, projectDir, lastAgentRequestAt === null]
  );

  const activityListEl = el('ol', { id: 'studio-activity-list', className: 'studio-activity-list' });
  /** Time texts that change while nothing else does. */
  let clocks: Array<{ node: HTMLElement; text: () => string }> = [];

  function activityRow(activity: StudioActivity, canUndoThis: boolean, busy: boolean): HTMLElement {
    const { status, files, editStats = [] } = activity;
    const statusIcon: IconName = status === 'building' ? 'building' : status === 'done' ? 'check' : 'failed';
    const time = el('time');
    clocks.push({
      node: time,
      text: () => {
        const age = now() - activity.startedAt;
        return status === 'building' ? formatElapsed(age) : `${formatElapsed(age)} ago`;
      },
    });
    const meta: Node[] = [el('span', { text: SOURCE_LABELS[activity.source] })];
    if (files.length > 0) {
      const stats = new Map(editStats.map((stat) => [stat.path, stat]));
      for (const file of files) {
        const stat = stats.get(file);
        const counts = stat
          ? [
              el('span', { className: 'studio-lines-added', text: `+${stat.added}` }),
              el('span', { className: 'studio-lines-removed', text: `\u2212${stat.removed}` }),
            ]
          : [];
        meta.push(
          el('span', { className: 'studio-activity-file', children: [el('span', { text: file }), ...counts] })
        );
      }
    }
    if (activity.durationMs !== undefined) {
      meta.push(el('span', { text: `${(activity.durationMs / 1000).toFixed(1)} s` }));
    }
    const children: Node[] = [
      el('div', {
        className: 'studio-activity-head',
        children: [
          el('span', { className: 'studio-activity-state', attrs: { role: 'img', 'aria-label': ACTIVITY_STATUS_LABELS[status] }, children: [icon(statusIcon)] }),
          el('span', { className: 'studio-activity-label', text: activity.label }),
          time,
        ],
      }),
      el('div', { className: 'studio-activity-meta', children: meta }),
    ];
    if (status === 'failed') {
      children.push(
        diagnosticsList(
          { message: activity.error ?? 'The change failed.', diagnostics: activity.diagnostics ?? [] },
          `studio-activity-${activity.id}`
        )
      );
    }
    if (canUndoThis) {
      const undo = button({
        id: 'studio-activity-undo',
        className: 'studio-btn-ghost',
        icon: 'undo',
        text: 'Undo',
        attrs: { 'aria-label': `Undo ${activity.label}` },
        onClick: () => void controller.undo(),
      });
      undo.disabled = busy;
      children.push(undo);
    }
    return el('li', { className: 'studio-activity', attrs: { 'data-status': status }, children });
  }

  const renderActivities = region(
    activityListEl,
    (state) => {
      clocks = [];
      const undoable = state.canUndo
        ? state.activities.find((activity) => activity.id === state.undoActivityId)
        : undefined;
      return state.activities.map((activity) => activityRow(activity, activity === undoable, isBusy(state)));
    },
    (state) => [state.activities, state.canUndo, state.undoActivityId, isBusy(state)]
  );

  const quickModsEl = el('div', { id: 'studio-quick-mods', className: 'studio-quick-mods' });
  const quickModsWrap = el('section', {
    className: 'studio-quick-mods-wrap',
    attrs: { 'aria-label': 'Quick mods' },
    children: [el('h2', { text: 'Quick mods' }), quickModsEl],
  });
  const renderQuickMods = region(
    quickModsEl,
    (state) =>
      state.quickMods.map((mod) => {
        const chip = button({
          id: `studio-mod-${mod.id}`,
          className: 'studio-quick-mod-chip',
          text: mod.label,
          attrs: { title: mod.description },
          onClick: () => void controller.applyQuickMod(mod.id),
        });
        chip.disabled = isBusy(state);
        return chip;
      }),
    (state) => [state.quickMods, isBusy(state)]
  );

  const activityPane = el('div', {
    className: 'studio-pane',
    children: [
      el('div', { className: 'studio-activity-scroll', children: [agentStatusEl, connectEl, activityListEl] }),
      quickModsWrap,
    ],
  });

  // --- Code --------------------------------------------------------------------------

  const fileSelect = el('select', {
    id: 'studio-code-file-select',
    className: 'studio-code-select',
    attrs: { 'aria-label': 'File' },
  });
  fileSelect.addEventListener('change', () => void controller.selectFile(fileSelect.value));
  const renderFiles = region(
    fileSelect,
    (state) => {
      const drafts = dirtyFiles(state);
      const paths = [...state.files, ...drafts.filter((path) => !state.files.includes(path))];
      if (paths.length === 0) return [el('option', { text: 'No source files' })];
      return paths.map((path) => {
        const option = el('option', { text: drafts.includes(path) ? `${path} (unsaved)` : path });
        option.value = path;
        option.selected = path === state.selectedFile;
        return option;
      });
    },
    (state) => [state.files, state.selectedFile, dirtyFiles(state)]
  );
  const outsideEl = el('div', {
    id: 'studio-code-outside',
    className: 'studio-code-outside',
    attrs: { role: 'alert' },
    children: [
      el('span', { text: 'This file changed outside the editor. Your unsaved text is still here.' }),
      button({
        id: 'studio-code-reload',
        className: 'studio-btn-ghost',
        text: 'Reload',
        attrs: { title: 'Discard your text and show the new version' },
        onClick: () => controller.resolveOutsideChange('reload'),
      }),
      button({
        id: 'studio-code-keep',
        className: 'studio-btn-ghost',
        text: 'Keep mine',
        attrs: { title: 'Keep your text; saving it replaces the new version' },
        onClick: () => controller.resolveOutsideChange('keep'),
      }),
    ],
  });
  const editorEl = el('textarea', {
    id: 'studio-code-editor',
    className: 'studio-code-editor',
    attrs: { 'aria-label': 'Source', spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off', wrap: 'off' },
  });
  editorEl.addEventListener('input', () => controller.setFileText(editorEl.value));
  const problemEl = el('div', { id: 'studio-code-error', className: 'studio-code-error', attrs: { role: 'alert' } });
  const renderProblem = region(
    problemEl,
    (state) => {
      const problem = currentProblem(state);
      if (!problem) return [];
      const heading = state.problem ? 'The build failed, so this change was not applied.' : 'The project does not build.';
      return [el('p', { text: heading }), diagnosticsList(problem, 'studio-code-problem')];
    },
    (state) => [currentProblem(state), state.problem !== null]
  );
  const saveBtn = button({ id: 'studio-code-save', className: 'studio-btn-primary', text: 'Save and rebuild' });
  saveBtn.addEventListener('click', () => void controller.saveFile());
  const codePane = el('div', {
    className: 'studio-pane',
    children: [
      el('div', { className: 'studio-code-toolbar', children: [fileSelect, saveBtn] }),
      outsideEl,
      editorEl,
      problemEl,
    ],
  });

  let editorFile: string | null = null;
  let jumped: StudioUiState['jump'] = null;
  const renderEditor = (state: StudioUiState) => {
    const path = state.selectedFile;
    const file = path ? state.documents[path] : undefined;
    const text = file?.text ?? '';
    editorEl.disabled = !file;
    if (editorEl.value !== text) editorEl.value = text;
    if (editorFile !== path) {
      editorFile = path;
      editorEl.scrollTop = 0;
    }
    outsideEl.hidden = !file?.outside;
    saveBtn.disabled = isBusy(state) || !isDirty(file) || Boolean(file?.outside);
    problemEl.hidden = currentProblem(state) === null;
    if (!state.jump || state.jump === jumped || state.jump.path !== path) return;
    jumped = state.jump;
    const lines = text.split('\n');
    const lineStart = lines.slice(0, jumped.line - 1).reduce((offset, line) => offset + line.length + 1, 0);
    const lineLength = lines[jumped.line - 1]?.length ?? 0;
    editorEl.focus();
    editorEl.setSelectionRange(lineStart + Math.min(jumped.column - 1, lineLength), lineStart + lineLength);
    const lineHeight = editorEl.scrollHeight / Math.max(1, lines.length);
    editorEl.scrollTop = Math.max(0, lineHeight * jumped.line - editorEl.clientHeight / 2);
  };

  // --- Games -------------------------------------------------------------------------

  const gamesListEl = el('div', { id: 'studio-games-list', className: 'studio-games-list' });
  const renderGames = region(
    gamesListEl,
    (state) =>
      state.templates.map((template) => {
        const load = button({
          id: `studio-game-load-${template.id}`,
          className: 'studio-btn-ghost',
          text: 'Load game',
          onClick: () => {
            controller.requestGame(template.id);
            byId('studio-game-cancel')?.focus();
          },
        });
        load.disabled = isBusy(state);
        const children: Node[] = [
          el('div', {
            className: 'studio-game-info',
            children: [
              el('div', { className: 'studio-game-name', text: template.name }),
              el('div', { className: 'studio-game-tagline', text: template.tagline }),
            ],
          }),
        ];
        if (state.confirmTemplateId !== template.id) children.push(load);
        else children.push(gameConfirmation(state, template.id));
        return el('article', { className: 'studio-game-card', children });
      }),
    (state) => [state.templates, state.confirmTemplateId, isBusy(state), state.files, state.appName, dirtyFiles(state)]
  );

  function gameConfirmation(state: StudioUiState, templateId: string): HTMLElement {
    const swiftFiles = state.files.filter((file) => file.endsWith('.swift'));
    const drafts = dirtyFiles(state);
    const lines = [
      el('p', { text: `This replaces the Swift files of ${state.appName}: ${swiftFiles.join(', ')}. You can undo it.` }),
    ];
    if (drafts.length > 0) {
      lines.push(el('p', { className: 'studio-error-text', text: `Your unsaved text in ${drafts.join(', ')} will be lost.` }));
    }
    return el('div', {
      className: 'studio-game-confirm',
      attrs: { role: 'group', 'aria-label': 'Replace the project' },
      children: [
        ...lines,
        el('div', {
          className: 'studio-game-confirm-actions',
          children: [
            button({ id: 'studio-game-cancel', className: 'studio-btn-ghost', text: 'Cancel', onClick: () => cancelGame(templateId) }),
            button({
              id: 'studio-game-confirm',
              className: 'studio-btn-primary',
              text: 'Replace project',
              onClick: () => void controller.loadGame(),
            }),
          ],
        }),
      ],
    });
  }

  function cancelGame(templateId: string): void {
    controller.requestGame(null);
    byId(`studio-game-load-${templateId}`)?.focus();
  }

  const gamesPane = el('div', {
    className: 'studio-pane',
    children: [
      el('p', { className: 'studio-games-intro', text: 'Start from a finished game. Loading one replaces this project.' }),
      gamesListEl,
    ],
  });

  // --- Assembly ------------------------------------------------------------------------

  const panes: Record<StudioTab, HTMLElement> = { activity: activityPane, code: codePane, games: gamesPane };
  for (const { id } of TABS) {
    panes[id].id = `studio-pane-${id}`;
    panes[id].setAttribute('role', 'tabpanel');
    panes[id].setAttribute('aria-labelledby', `studio-tab-${id}`);
  }
  replaceChildren(panelEl, [
    grabber,
    header,
    tabsEl,
    noticeEl,
    offlineEl,
    shareEl,
    activityPane,
    codePane,
    gamesPane,
  ]);

  // --- Controls outside the panel ----------------------------------------------------------

  const toggleBtn = byId('btn-toggle-studio');
  const fullScreenBtns = [byId('btn-take-over'), byId('studio-btn-full-screen')];
  const fullScreenUndoBtn = byId('btn-take-over-undo');
  const deviceBtn = byId('studio-btn-device');
  const controlBar = byId('studio-control-bar');
  const agentControl = byId('studio-agent-control');
  const exitBtn = byId('btn-exit-take-over');

  function closePanel(): void {
    controller.setOpen(false);
    toggleBtn?.focus();
  }
  function closeShare(): void {
    controller.setQrOpen(false);
    shareBtn.focus();
  }
  let fullScreenOpener: HTMLElement | null = null;
  function exitFullScreen(): void {
    controller.setTakeOverMode(false);
    fullScreenOpener?.focus();
    fullScreenOpener = null;
  }

  listen(toggleBtn, 'click', () => controller.setOpen(!controller.getState().open));
  for (const node of fullScreenBtns) {
    listen(node, 'click', () => {
      fullScreenOpener = node;
      controller.setTakeOverMode(true);
      exitBtn?.focus();
    });
  }
  listen(exitBtn, 'click', exitFullScreen);
  listen(fullScreenUndoBtn, 'click', () => void controller.undo());
  listen(byId('btn-take-over-reset'), 'click', () => options.onRestartApp?.());
  listen(byId('studio-btn-take-control'), 'click', () => void controller.takeControl());
  listen(deviceBtn, 'click', () => options.onSwitchDevice?.(controller.otherDevice()));

  listen(doc, 'keydown', (ev) => {
    if ((ev as KeyboardEvent).key !== 'Escape') return;
    const { confirmTemplateId, qrOpen, takeOverMode } = controller.getState();
    if (moreMenu.open) {
      moreMenu.open = false;
      moreSummary.focus();
    } else if (confirmTemplateId !== null) {
      cancelGame(confirmTemplateId);
    } else if (qrOpen) {
      closeShare();
    } else if (takeOverMode) {
      exitFullScreen();
    }
  });

  // --- Rendering -----------------------------------------------------------------------------

  const tick = () => {
    const state = controller.getState();
    const badge = describeStudioState(state, now());
    badgeEl.hidden = badge === null;
    badgeEl.setAttribute('data-status', badge?.tone ?? 'ok');
    setText(badgeEl, badge?.label ?? '');
    setText(
      agentStatusEl,
      state.lastAgentRequestAt === null
        ? 'Waiting for an agent'
        : `Last agent request ${formatElapsed(now() - state.lastAgentRequestAt)} ago`
    );
    for (const clock of clocks) setText(clock.node, clock.text());
  };

  let wasOpen: boolean | null = null;
  let wasFullScreen: boolean | null = null;
  const render = (state: StudioUiState) => {
    const { body } = doc;
    body.classList.toggle('studio-mode-open', state.open);
    body.classList.toggle('studio-mode-active', state.studioMode);
    if (wasFullScreen !== state.takeOverMode) {
      const apply = () => {
        body.classList.toggle('take-over-mode', state.takeOverMode);
      };
      // The device morphs between its framed and full-screen shape where the browser can do it.
      if (wasFullScreen !== null && typeof doc.startViewTransition === 'function') doc.startViewTransition(apply);
      else apply();
      wasFullScreen = state.takeOverMode;
      options.onTakeOverChange?.(state.takeOverMode);
    }
    panelEl.classList.toggle('open', state.open);
    panelEl.setAttribute('aria-hidden', String(!state.open));
    toggleBtn?.classList.toggle('active', state.open);
    toggleBtn?.setAttribute('aria-expanded', String(state.open));

    setText(appNameEl, state.appName);
    const undoName = state.undoLabel ?? 'the last change';
    setText(undoLabelEl, state.undoLabel ? `Undo ${state.undoLabel}` : 'Undo');
    for (const node of [undoBtn, fullScreenUndoBtn]) {
      if (!node) continue;
      node.toggleAttribute('disabled', !state.canUndo || isBusy(state));
      node.setAttribute('aria-label', `Undo ${undoName}`);
      node.setAttribute('title', `Undo ${undoName}`);
    }
    if (deviceBtn) setText(deviceBtn, controller.otherDevice().includes('ipad') ? 'Switch to iPad' : 'Switch to iPhone');
    const agentHasControl = state.controlOwner === 'ai';
    if (controlBar) controlBar.hidden = !state.studioMode && !agentHasControl;
    if (agentControl) agentControl.hidden = !agentHasControl;
    setText(byId('studio-control-action'), state.controlAction ?? '');

    // While Studio is down, an editor that was already open stays usable so no text is lost.
    const known = state.projectDir !== null;
    undoBtn.hidden = !state.canUndo || !known;
    offlineEl.hidden = state.connection !== 'offline';
    renderOffline(state);
    noticeEl.hidden = state.notice === null;
    setText(noticeText, state.notice ?? '');
    shareBtn.hidden = !known;
    shareBtn.setAttribute('aria-expanded', String(state.qrOpen));
    shareEl.hidden = !state.qrOpen;
    if (state.qrOpen) renderShare(state);

    tabsEl.hidden = !known;
    TABS.forEach(({ id }, index) => {
      const active = id === state.activeTab;
      const tab = tabButtons[index];
      tab?.classList.toggle('active', active);
      tab?.setAttribute('aria-selected', String(active));
      tab?.setAttribute('tabindex', active ? '0' : '-1');
      panes[id].hidden = !active || !known;
    });
    renderConnect(state);
    renderActivities(state);
    quickModsWrap.hidden = state.quickMods.length === 0;
    renderQuickMods(state);
    renderFiles(state);
    renderProblem(state);
    renderEditor(state);
    renderGames(state);
    tick();

    if (wasOpen !== state.open) {
      wasOpen = state.open;
      options.onOpenChange?.(state.open);
    }
  };

  syncSound();
  syncTheme();
  cleanups.push(controller.subscribe(render), (options.everySecond ?? runEverySecond)(tick));

  return {
    controller,
    unmount: () => {
      for (const cleanup of cleanups) cleanup();
    },
  };
}
