/**
 * @openpeach/web — Zoomable Multi-Sim Canvas Board UI (`/canvas`)
 *
 * Mounts `CanvasBoardController` as a full interactive infinite board supporting:
 *   - Multi-simulator live tiles, preview build tiles, and `.oprec` recording tiles
 *   - Wheel/pinch zoom & space/drag pan with dynamic LOD resolution/FPS scaling
 *   - Single-click tile inspector, double-click live interaction (`Escape` to exit)
 *   - Project / author / kind filtering and tile groups
 *   - `Option+Drag` / `Cmd+D` Clone-as-Symbol + inline design inspector + Outline mode
 *   - `S` Cupertino / Material (Mountain View) / Team live symbol library picker
 *   - `D` Replace-With symbol dispatch to sim agent (or clipboard fallback with code snippet)
 *   - `C` Pin element comments (click or drag-circle region crop) + thread + `.oprec` export
 *
 * Pure browser-safe TypeScript, zero external dependencies.
 */

import {
  CanvasBoardController,
  renderCanvasBoardSvg,
  type AgentCommentMessagePayload,
  type CanvasRect,
  type CanvasTile,
  type CanvasTileFilter,
  type ElementComment,
  type ReplaceWithSymbolPayload,
  type SymbolLibraryKind,
  type SymbolLook,
} from './canvas-controller.ts';
import {
  SymbolLibraryRegistry,
  generateSymbolReplacementSnippet,
  type ReplacementCodeTarget,
} from './symbol-library.ts';

export type CanvasToolMode = 'select' | 'comment' | 'replace' | 'symbols';

export interface CanvasBoardUiState {
  tool: CanvasToolMode;
  selectedTileId: string | null;
  focusedTileId: string | null;
  selectedNodeTestId: string | null;
  filter: CanvasTileFilter;
  symbolLibraryFilter: SymbolLibraryKind | 'all';
  symbolQuery: string;
  symbolDrawerOpen: boolean;
  lastReplaceSnippet: string | null;
}

export interface CanvasBoardAgentDispatcher {
  sendComment?: (payload: AgentCommentMessagePayload) => Promise<void> | void;
  sendReplaceWithSymbol?: (
    payload: ReplaceWithSymbolPayload & { codeSnippet: string }
  ) => Promise<boolean> | boolean;
  copyToClipboard?: (text: string) => void;
}

export interface MountedCanvasBoard {
  readonly controller: CanvasBoardController;
  readonly symbols: SymbolLibraryRegistry;
  getUiState(): CanvasBoardUiState;
  setTool(tool: CanvasToolMode): void;
  setFilter(filter: CanvasTileFilter): void;
  selectTile(tileId: string | null): void;
  cloneSelectedAsSymbol(look?: SymbolLook): CanvasTile | null;
  toggleSelectedSymbolOutline(): CanvasTile | null;
  dropLibrarySymbol(symbolId: string, x?: number, y?: number): CanvasTile | null;
  replaceElementWithSymbol(
    tileId: string,
    targetNodeTestId: string | null,
    symbolId: string,
    opts?: { note?: string; codeTarget?: ReplacementCodeTarget }
  ): Promise<{ deliveredToAgent: boolean; codeSnippet: string; payload: ReplaceWithSymbolPayload } | null>;
  pinCommentRegion(input: {
    tileId: string;
    rect: CanvasRect;
    body: string;
    author?: string;
    nodeTestId?: string | null;
    nodePath?: string[];
  }): Promise<{ comment: ElementComment; payload: AgentCommentMessagePayload | null }>;
  exportOprecComments(tileId?: string): {
    format: 'openpeach-oprec-comments/v1';
    exportedAt: number;
    comments: ElementComment[];
  };
  syncTilesFromSources(sources: {
    sims?: Array<{ id: string; appName?: string; device?: string; project?: string; author?: string; sceneSnapshot?: Record<string, any> }>;
    previews?: Array<{ id: string; title: string; project?: string; author?: string; url?: string }>;
    recordings?: Array<{ id: string; title: string; path?: string; project?: string; author?: string }>;
  }): CanvasTile[];
  dispose(): void;
}

function escapeHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function computeDynamicTileFps(renderQuality: CanvasTile['renderQuality']): number {
  if (renderQuality === 'full') return 60;
  if (renderQuality === 'medium') return 30;
  return 10;
}

export function mountCanvasBoard(options: {
  root?: HTMLElement | null;
  controller?: CanvasBoardController;
  symbols?: SymbolLibraryRegistry;
  dispatcher?: CanvasBoardAgentDispatcher;
  doc?: Document;
} = {}): MountedCanvasBoard {
  const controller = options.controller ?? new CanvasBoardController();
  const symbols = options.symbols ?? new SymbolLibraryRegistry();
  const dispatcher = options.dispatcher ?? {};
  const root = options.root ?? null;
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : null);
  const cleanups: Array<() => void> = [];

  const ui: CanvasBoardUiState = {
    tool: 'select',
    selectedTileId: null,
    focusedTileId: null,
    selectedNodeTestId: null,
    filter: {},
    symbolLibraryFilter: 'all',
    symbolQuery: '',
    symbolDrawerOpen: false,
    lastReplaceSnippet: null,
  };

  const renderDom = () => {
    if (!root) return;
    const cam = controller.getCamera();
    const tiles = controller.listTiles(ui.filter);
    const selected = ui.selectedTileId ? controller.getTile(ui.selectedTileId) : null;
    const comments = ui.selectedTileId
      ? controller.listComments({ tileId: ui.selectedTileId })
      : controller.listComments();
    const libList = symbols.list({
      library: ui.symbolLibraryFilter,
      query: ui.symbolQuery,
    });
    const svg = renderCanvasBoardSvg(controller, { width: 960, height: 600 });

    const tileCardsHtml = tiles
      .map((t) => {
        const fps = computeDynamicTileFps(t.renderQuality);
        const isSel = t.id === ui.selectedTileId;
        const isFocused = t.id === controller.getFocusedTileId();
        return `<div class="canvas-tile-item ${isSel ? 'selected' : ''} ${isFocused ? 'focused' : ''}" data-canvas-tile="${escapeHtml(t.id)}" data-lod="${escapeHtml(t.renderQuality)}" data-fps="${fps}"><strong>${escapeHtml(t.title)}</strong><span>${escapeHtml(t.kind)} · ${escapeHtml(t.renderQuality)} (${fps}fps)</span></div>`;
      })
      .join('');

    const inspectorHtml = selected
      ? `<div class="canvas-inspector-card">
          <h4>${escapeHtml(selected.title)}</h4>
          <div class="canvas-inspector-meta">${escapeHtml(selected.kind)} · ${selected.width}×${selected.height} · ${escapeHtml(selected.renderQuality)}</div>
          <div class="canvas-inspector-actions">
            <button type="button" data-canvas-action="clone-symbol">Clone Symbol (⌘D)</button>
            ${selected.kind === 'symbol' ? `<button type="button" data-canvas-action="toggle-outline">Outline (${selected.symbolData?.look === 'outline' ? 'On' : 'Off'})</button>` : ''}
            <button type="button" data-canvas-action="focus-tile">${controller.getFocusedTileId() === selected.id ? 'Exit Live (Esc)' : 'Live Interact'}</button>
          </div>
          <div class="canvas-comments-list">${comments
            .map(
              (c) =>
                `<div class="canvas-comment-item" data-comment-id="${escapeHtml(c.id)}"><strong>${escapeHtml(c.author)}</strong>: ${escapeHtml(c.body)} (${c.replies.length} replies)</div>`
            )
            .join('')}</div>
        </div>`
      : '<div class="canvas-empty">Select a tile to inspect, double-click for live interaction, or press S for Symbols / C for Comments.</div>';

    const symbolPickerHtml = ui.symbolDrawerOpen
      ? `<div class="canvas-symbol-drawer" data-symbol-drawer="true">
          <div class="canvas-symbol-tabs">
            <button type="button" data-sym-lib="all">All</button>
            <button type="button" data-sym-lib="cupertino">Cupertino</button>
            <button type="button" data-sym-lib="material">Material</button>
            <button type="button" data-sym-lib="team">Team</button>
          </div>
          <div class="canvas-symbol-list">${libList
            .map(
              (s) =>
                `<button type="button" class="canvas-symbol-item" data-drop-symbol="${escapeHtml(s.id)}"><strong>${escapeHtml(s.name)}</strong><span>${escapeHtml(s.library)} · ${escapeHtml(s.category)}</span></button>`
            )
            .join('')}</div>
        </div>`
      : '';

    root.innerHTML = `
      <div class="canvas-board-shell" data-tool="${escapeHtml(ui.tool)}" data-zoom="${cam.zoom}">
        <div class="canvas-board-toolbar">
          <button type="button" data-canvas-tool="select" aria-pressed="${ui.tool === 'select'}">Select</button>
          <button type="button" data-canvas-tool="symbols" aria-pressed="${ui.symbolDrawerOpen}">Symbols (S)</button>
          <button type="button" data-canvas-tool="replace" aria-pressed="${ui.tool === 'replace'}">Replace With (D)</button>
          <button type="button" data-canvas-tool="comment" aria-pressed="${ui.tool === 'comment'}">Comment (C)</button>
          <button type="button" data-canvas-action="fit-all">Fit All</button>
          <span class="canvas-zoom-readout">${Math.round(cam.zoom * 100)}%</span>
        </div>
        <div class="canvas-board-body">
          <div class="canvas-board-stage" data-canvas-stage="true">${svg}<div class="canvas-tile-strip">${tileCardsHtml}</div></div>
          <aside class="canvas-board-sidebar">${symbolPickerHtml}${inspectorHtml}</aside>
        </div>
      </div>
    `;
  };

  const setTool = (tool: CanvasToolMode) => {
    ui.tool = tool;
    ui.symbolDrawerOpen = tool === 'symbols' || tool === 'replace';
    renderDom();
  };

  const setFilter = (filter: CanvasTileFilter) => {
    ui.filter = { ...filter };
    renderDom();
  };

  const selectTile = (tileId: string | null) => {
    ui.selectedTileId = tileId;
    renderDom();
  };

  const cloneSelectedAsSymbol = (look: SymbolLook = 'normal'): CanvasTile | null => {
    if (!ui.selectedTileId) return null;
    const cloned = controller.cloneTileAsSymbol(ui.selectedTileId, { look });
    if (cloned) {
      ui.selectedTileId = cloned.id;
      renderDom();
    }
    return cloned;
  };

  const toggleSelectedSymbolOutline = (): CanvasTile | null => {
    if (!ui.selectedTileId) return null;
    const current = controller.getTile(ui.selectedTileId);
    if (!current || current.kind !== 'symbol' || !current.symbolData) return null;
    const nextLook: SymbolLook = current.symbolData.look === 'outline' ? 'normal' : 'outline';
    const updated = controller.setSymbolLook(current.id, nextLook);
    renderDom();
    return updated;
  };

  const ensureSymbolInController = (symbolId: string) => {
    const sym = symbols.get(symbolId);
    if (sym && !controller.getSymbol(symbolId)) {
      controller.registerTeamSymbol(sym);
    }
    return sym;
  };

  const dropLibrarySymbol = (symbolId: string, x = 80, y = 80): CanvasTile | null => {
    ensureSymbolInController(symbolId);
    const tile = controller.dropSymbolOnCanvas(symbolId, x, y);
    if (tile) {
      ui.selectedTileId = tile.id;
      renderDom();
    }
    return tile;
  };

  const replaceElementWithSymbol = async (
    tileId: string,
    targetNodeTestId: string | null,
    symbolId: string,
    opts: { note?: string; codeTarget?: ReplacementCodeTarget } = {}
  ) => {
    const sym = ensureSymbolInController(symbolId);
    const payload = controller.buildReplaceWithSymbolPayload(
      tileId,
      targetNodeTestId,
      symbolId,
      opts.note ?? null
    );
    if (!payload || !sym) return null;
    const codeSnippet = generateSymbolReplacementSnippet(sym, {
      target: opts.codeTarget,
      targetNodeTestId,
    });
    ui.lastReplaceSnippet = codeSnippet;

    let deliveredToAgent = false;
    if (dispatcher.sendReplaceWithSymbol) {
      deliveredToAgent = Boolean(
        await dispatcher.sendReplaceWithSymbol({ ...payload, codeSnippet })
      );
    }
    if (!deliveredToAgent) {
      if (dispatcher.copyToClipboard) {
        dispatcher.copyToClipboard(codeSnippet);
      } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(codeSnippet).catch(() => {});
      }
    }
    renderDom();
    return { deliveredToAgent, codeSnippet, payload };
  };

  const pinCommentRegion = async (input: {
    tileId: string;
    rect: CanvasRect;
    body: string;
    author?: string;
    nodeTestId?: string | null;
    nodePath?: string[];
  }) => {
    const comment = controller.addComment({
      tileId: input.tileId,
      rect: input.rect,
      body: input.body,
      author: input.author ?? 'studio-user',
      nodeTestId: input.nodeTestId ?? null,
      nodePath: input.nodePath ?? [],
    });
    const payload = controller.formatAgentCommentPayload(comment.id);
    if (payload && dispatcher.sendComment) {
      await dispatcher.sendComment(payload);
    }
    renderDom();
    return { comment, payload };
  };

  const exportOprecComments = (tileId?: string) => ({
    format: 'openpeach-oprec-comments/v1' as const,
    exportedAt: Date.now(),
    comments: controller.listComments(tileId ? { tileId } : undefined),
  });

  const syncTilesFromSources: MountedCanvasBoard['syncTilesFromSources'] = (sources) => {
    const created: CanvasTile[] = [];
    let col = controller.listTiles().length;
    const spacingX = 440;

    for (const sim of sources.sims ?? []) {
      const id = `sim-${sim.id}`;
      if (controller.getTile(id)) continue;
      created.push(
        controller.addTile({
          id,
          kind: 'simulator',
          title: sim.appName ? `${sim.appName} (${sim.id})` : `Sim ${sim.id}`,
          x: col * spacingX,
          y: 40,
          width: 393,
          height: 852,
          project: sim.project,
          author: sim.author,
          labels: sim.device ? [sim.device, 'live'] : ['live'],
          sceneSnapshot: sim.sceneSnapshot ?? null,
        })
      );
      col += 1;
    }

    for (const prev of sources.previews ?? []) {
      const id = `preview-${prev.id}`;
      if (controller.getTile(id)) continue;
      created.push(
        controller.addTile({
          id,
          kind: 'stream',
          title: prev.title,
          x: col * spacingX,
          y: 40,
          width: 393,
          height: 852,
          project: prev.project,
          author: prev.author,
          labels: ['preview'],
          metadata: prev.url ? { url: prev.url } : undefined,
        })
      );
      col += 1;
    }

    for (const rec of sources.recordings ?? []) {
      const id = `rec-${rec.id}`;
      if (controller.getTile(id)) continue;
      created.push(
        controller.addTile({
          id,
          kind: 'recording',
          title: rec.title,
          x: col * spacingX,
          y: 40,
          width: 393,
          height: 852,
          project: rec.project,
          author: rec.author,
          labels: ['recording', 'oprec'],
          metadata: rec.path ? { path: rec.path } : undefined,
        })
      );
      col += 1;
    }

    renderDom();
    return created;
  };

  if (root) {
    const onClick = (ev: Event) => {
      const target = ev.target as HTMLElement | null;
      if (!target) return;

      const toolBtn = target.closest?.('[data-canvas-tool]') as HTMLElement | null;
      if (toolBtn) {
        const t = toolBtn.getAttribute('data-canvas-tool') as CanvasToolMode | null;
        if (t) setTool(t);
        return;
      }

      const libBtn = target.closest?.('[data-sym-lib]') as HTMLElement | null;
      if (libBtn) {
        ui.symbolLibraryFilter = (libBtn.getAttribute('data-sym-lib') as SymbolLibraryKind | 'all') || 'all';
        renderDom();
        return;
      }

      const dropBtn = target.closest?.('[data-drop-symbol]') as HTMLElement | null;
      if (dropBtn) {
        const symId = dropBtn.getAttribute('data-drop-symbol');
        if (symId) {
          if (ui.tool === 'replace' && ui.selectedTileId) {
            void replaceElementWithSymbol(ui.selectedTileId, ui.selectedNodeTestId, symId);
          } else {
            dropLibrarySymbol(symId);
          }
        }
        return;
      }

      const actionBtn = target.closest?.('[data-canvas-action]') as HTMLElement | null;
      if (actionBtn) {
        const act = actionBtn.getAttribute('data-canvas-action');
        if (act === 'fit-all') controller.fitAll(960, 600);
        else if (act === 'clone-symbol') cloneSelectedAsSymbol();
        else if (act === 'toggle-outline') toggleSelectedSymbolOutline();
        else if (act === 'focus-tile' && ui.selectedTileId) {
          if (controller.getFocusedTileId() === ui.selectedTileId) {
            controller.exitFocus();
            ui.focusedTileId = null;
          } else {
            controller.focusTile(ui.selectedTileId);
            ui.focusedTileId = ui.selectedTileId;
          }
          renderDom();
        }
        return;
      }

      const tileItem = target.closest?.('[data-canvas-tile]') as HTMLElement | null;
      if (tileItem) {
        const tid = tileItem.getAttribute('data-canvas-tile');
        if (tid) selectTile(tid);
      }
    };

    const onDblClick = (ev: Event) => {
      const target = ev.target as HTMLElement | null;
      const tileItem = target?.closest?.('[data-canvas-tile]') as HTMLElement | null;
      const tid = tileItem?.getAttribute('data-canvas-tile');
      if (tid) {
        controller.focusTile(tid);
        ui.focusedTileId = tid;
        ui.selectedTileId = tid;
        renderDom();
      }
    };

    const onWheel = (ev: Event) => {
      const we = ev as WheelEvent;
      if (we.ctrlKey || we.metaKey) {
        we.preventDefault();
        const factor = we.deltaY < 0 ? 1.12 : 0.89;
        controller.zoomAt(controller.getCamera().zoom * factor, we.clientX, we.clientY);
      } else {
        controller.panBy(-we.deltaX, -we.deltaY);
      }
    };

    root.addEventListener('click', onClick);
    root.addEventListener('dblclick', onDblClick);
    root.addEventListener('wheel', onWheel, { passive: false });
    cleanups.push(() => {
      root.removeEventListener('click', onClick);
      root.removeEventListener('dblclick', onDblClick);
      root.removeEventListener('wheel', onWheel);
    });
  }

  if (doc) {
    const onKeyDown = (ev: Event) => {
      const ke = ev as KeyboardEvent;
      const tag = (ke.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (ke.key === 'Escape') {
        if (controller.getFocusedTileId()) {
          controller.exitFocus();
          ui.focusedTileId = null;
          renderDom();
        } else if (ui.symbolDrawerOpen || ui.tool !== 'select') {
          setTool('select');
        }
        return;
      }
      if ((ke.metaKey || ke.ctrlKey) && ke.key.toLowerCase() === 'd') {
        if (ui.selectedTileId) {
          ke.preventDefault();
          cloneSelectedAsSymbol();
        }
        return;
      }
      if (!ke.metaKey && !ke.ctrlKey && !ke.altKey) {
        const lower = ke.key.toLowerCase();
        if (lower === 's') setTool(ui.symbolDrawerOpen ? 'select' : 'symbols');
        else if (lower === 'd') setTool('replace');
        else if (lower === 'c') setTool('comment');
      }
    };
    doc.addEventListener('keydown', onKeyDown);
    cleanups.push(() => doc.removeEventListener('keydown', onKeyDown));
  }

  cleanups.push(controller.subscribe(renderDom));
  renderDom();

  return {
    controller,
    symbols,
    getUiState: () => structuredClone(ui),
    setTool,
    setFilter,
    selectTile,
    cloneSelectedAsSymbol,
    toggleSelectedSymbolOutline,
    dropLibrarySymbol,
    replaceElementWithSymbol,
    pinCommentRegion,
    exportOprecComments,
    syncTilesFromSources,
    dispose: () => {
      for (const fn of cleanups) fn();
    },
  };
}
