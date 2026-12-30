# OpenPeach Design System (`DESIGN.md`)

> **Authoritative visual & interaction contract** for the **OpenPeach Simulator Dashboard** (`packages/web/public/index.html`) and **OpenPeach Editorial Landing Page** (`docs/index.html`).  
> Synthesized from runtime `getComputedStyle` token extraction on `peachsim.com/why` and `peachsim.com/` (recorded in `.omo/ulw-loop/peachsim-dashboard-landing-20261216-2316/evidence/peachsim-runtime-tokens.json`), adapted to OpenPeach's 100% clean-room MIT-licensed identity.

---

## 1. Atmosphere & Identity

OpenPeach pairs **precision systems engineering** with **quiet editorial warmth**. The interface feels like a calibrated hardware-and-compiler bench rather than a generic SaaS admin dashboard:

- **Obsidian-First Studio, Crisp Daylight Counterpart**: Dark mode anchors on near-black warm-neutral obsidian (`#0E0E10`, never purple/indigo SaaS dark), stepped through matte graphite surfaces (`#131313` → `#1B1B1B` → `#232326`). Light mode mirrors the same tonal restraint on studio alabaster (`#F5F5F7` canvas, `#FFFFFF` elevated cards, `#0E0E10` crisp ink).
- **Surgical Warm Peach Accent**: Warm peach (`#FF9473` in Dark, `#C35039` in Light) is reserved strictly for primary actions, live focus rings, and key architectural signal lines—never smeared across card backgrounds or decorative gradients.
- **Zero-Noise Visual Grammar**: No emojis in product UI (strictly inline `16px`/`18px` crisp stroke SVGs), no neon glows, no heavy multi-layer drop shadows, and no decorative coloured left-borders (`border-l-2`) on active tabs or list rows.
- **Clean-Room Brand Boundary**: OpenPeach is an independent open-source project. All copy, diagrams, icons, wordmarks, and simulator chrome belong strictly to OpenPeach—never reusing third-party trademarks, logos, or proprietary assets.
- **Brand Mark & Share Assets**: The peach mark (rounded `--accent-peach` tile, `--ink-on-accent` peach, accent crease) is the favicon on every surface. `bun scripts/build-brand-assets.ts` regenerates the landing favicons, app icons, web manifest, the 1200x630 Open Graph card (`docs/assets/og-image.png`) and the 1280x640 GitHub social preview (`docs/assets/social-preview.png`) from these tokens; the dashboard inlines the same `favicon.svg` as a data URI so served, static-export and packaged builds need no extra files.

---

## 2. Color

### Provenance
Extracted directly from `peachsim.com/why` runtime computed styles: `#0E0E10` (`rgb(14, 14, 16)`) ground, `#131313` (`rgb(19, 19, 19)`) recessed surface, `#1B1B1B` (`rgb(27, 27, 27)`) elevated surface, `#232326` hairline border, `#575757` control border, `#FFFFFF` / `#AAAAAA` ink ramp, `#FF9473` (`--brand-4`) / `#C35039` (`--brand-7`) peach accent ramp, and `#F5F5F7` / `#FFFFFF` light canvas ground.

### Semantic Token Table (Dark & Light)

| Semantic Token | Dark Theme (`[data-theme="dark"]`, default) | Light Theme (`[data-theme="light"]`) | Usage |
| :--- | :--- | :--- | :--- |
| `--surface-canvas` | `#0E0E10` | `#F5F5F7` | Page / studio viewport background |
| `--surface-panel` | `#131313` | `#FAFAFC` | Recessed sidebars, inspector rails, code blocks |
| `--surface-elevated` | `#1B1B1B` | `#FFFFFF` | Cards, popovers, device chrome bar, modals |
| `--surface-glass` | `rgba(14, 14, 16, 0.92)` | `rgba(245, 245, 247, 0.90)` | Sticky top studio command bar (`backdrop-filter: blur(12px)`) |
| `--ink-primary` | `#FFFFFF` | `#0E0E10` | Headings, active labels, primary metrics |
| `--ink-secondary` | `#AAAAAA` | `#52525B` | Descriptions, secondary controls, table cells |
| `--ink-tertiary` | `#8E8E96` | `#71717A` | Placeholders, timestamps, subtle metadata |
| `--ink-on-accent` | `#0E0E10` | `#FFFFFF` | High-contrast label text on `--accent-peach` fills |
| `--border-subtle` | `rgba(255, 255, 255, 0.08)` | `rgba(14, 14, 16, 0.08)` | Structural hairlines, section dividers, table rules |
| `--border-default` | `#232326` | `#E4E4E7` | Cards, inputs, drawers, segmented control tracks |
| `--border-strong` | `#575757` | `#A1A1AA` | Hover/active control borders |
| `--accent-peach` | `#FF9473` | `#C35039` | Primary CTA, active highlight glyph, focus ring |
| `--accent-peach-hover` | `#FFA88C` | `#A8422E` | Primary CTA hover fill |
| `--accent-peach-soft` | `rgba(255, 148, 115, 0.14)` | `rgba(195, 80, 57, 0.10)` | Subtle accent pill surface, active range fill |
| `--wash-hover` | `rgba(255, 255, 255, 0.06)` | `rgba(14, 14, 16, 0.05)` | Hover wash on ghost buttons & list rows |
| `--wash-active` | `rgba(255, 255, 255, 0.11)` | `rgba(14, 14, 16, 0.09)` | Selected / pressed state tonal wash |
| `--status-ok` | `#34D399` | `#008236` | Connected WebSocket, 60 FPS, parity PASS |
| `--status-warn` | `#FBBF24` | `#BB4D00` | Spectator mode, warm warning, throttling |
| `--status-error` | `#F87171` | `#C10007` | HMR compile error, denied permission, diff FAIL |

### Dashboard Accent (`packages/web/public/index.html`)
The dashboard is monochrome and opens in the light theme; dark stays available from the theme button. Peach appears only in the brand mark. The `--accent-peach` rows above apply to the landing page only.

| Dashboard Token | Dark | Light | Usage |
| :--- | :--- | :--- | :--- |
| `--accent` | `#FFFFFF` | `#0E0E10` | Primary button fill, focus ring, active switch |
| `--accent-hover` | `#E4E4E7` | `#2C2C31` | Primary button hover |
| `--accent-soft` | `rgba(255, 255, 255, 0.11)` | `rgba(14, 14, 16, 0.08)` | Quiet tonal fill |
| `--overlay-ink` | `#2563C9` | `#2563C9` | Safe-area guides and inspector highlight drawn over the running app |

### Strict State & Selection Rule
> **Zero coloured accent borders (`border-left: 2px solid ...`) for selected, active, or hovered states.**  
> Selection and active state are communicated exclusively through **tonal surface layering** (`--wash-active` / `--surface-elevated`), **crisp ink weight/contrast**, and **check/dot glyphs**. The **only** coloured outer edge permitted is the keyboard `:focus-visible` ring (`2px solid var(--accent-peach)`, `outline-offset: 2px`).

---

## 3. Typography

### Font Stacks
- **Display & UI Sans (`--font-sans`)**: `"Inter Variable", "Inter", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif` (bundled locally via `packages/core/assets/fonts/Inter-Variable.ttf`).
- **Monospace & Telemetry (`--font-mono`)**: `"JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace` (bundled locally via `packages/core/assets/fonts/JetBrainsMono-Variable.ttf`).

### Type Scale

| Role | Size | Weight | Line Height | Letter Spacing | Usage |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Display (Hero H1)** | `clamp(40px, 5vw, 64px)` | `600` | `1.04` (`66px` @64px) | `-0.03em` (`-1.92px`) | Editorial landing page hero headline |
| **Section H2** | `clamp(28px, 3.2vw, 44px)` | `600` | `1.10` (`48px` @44px) | `-0.022em` (`-0.97px`) | Major editorial sections |
| **Subsection H3** | `22px`–`26px` | `600` | `1.24` (`32px`) | `-0.015em` | Feature groups, architecture blocks |
| **Editorial Lead** | `20px`–`24px` | `400` | `1.42` (`34px`) | `-0.012em` | Hero subtitle & whitepaper lead paragraphs |
| **Body** | `15px`–`16px` | `400` | `1.50` (`24px`) | `0` | Prose, card copy, drawer descriptions |
| **UI Control / Label** | `13px` | `500`–`600` | `1.35` (`18px`) | `0` | Buttons, tabs, segmented controls, inputs |
| **Mono / Telemetry** | `12px`–`14px` | `500` | `1.45` | `0` | CLI commands, FPS/p95 HUD, node props, coordinates |
| **Caption** | `12px` | `400` | `1.40` | `0` | Helper hints, timestamps, subtle counts |
| **Overline** | `11px` | `600` | `1.20` | `+0.08em` (uppercase) | Section eyebrows, panel group headers |

All live telemetry counters (`FPS`, `ms`, coordinates, frame counters, pixel diff %) MUST set `font-variant-numeric: tabular-nums;` so digits never jitter during live updates.

---

## 4. Spacing & Layout

### Base Scale (`4px` unit)
`--space-1: 4px`, `--space-2: 8px`, `--space-3: 12px`, `--space-4: 16px`, `--space-5: 20px`, `--space-6: 24px`, `--space-8: 32px`, `--space-10: 40px`, `--space-12: 48px`, `--space-16: 64px`, `--space-24: 96px`.

### Radii Scale
- `--radius-sm: 6px` (compact buttons, inputs, code chips)
- `--radius-md: 10px` (segmented tracks, toolbar groups, small cards)
- `--radius-lg: 14px` (inspector cards, popovers, drawers)
- `--radius-xl: 20px` (editorial showcase containers, architecture diagrams)
- `--radius-pill: 9999px` (status badges, telemetry pills)

### Layout 1 — Editorial Landing Page (`docs/index.html`)
- **Reading Column**: `max-width: 680px` for editorial prose and narrative paragraphs (matching `peachsim.com/why` `680px` column).
- **Diagram & Comparison Band**: `max-width: 820px` for architecture diagrams, code blocks, and benchmark tables.
- **Wide Showcase Grid**: `max-width: 1152px` (`padding-inline: clamp(20px, 4vw, 40px)`) for hero split, 3-column showcase, and feature grid.
- **Vertical Rhythm**: `padding-block: clamp(64px, 8vw, 112px)` between major sections separated by `1px solid var(--border-subtle)`.

### Layout 2 — Simulator Dashboard (`packages/web/public/index.html`)
A full-viewport studio shell (`height: 100dvh; overflow: hidden;` at `>= 1024px`, vertical stack below that).

Layout: topbar 52px / app rail 208px | stage (flexible) over timeline bar 64px | panel 340px; the rail and the panel body own their scroll.

1. **Top bar (`52px`)**: brand, device toolbar (`#collab-toolbar`), connection status, theme, daemon, Full screen, Studio.
2. **App rail (`#target-switcher`)**: every target, grouped as Apps and Frameworks. Wraps into a row on the stacked layout.
3. **Stage**: a flat `--surface-canvas` holding only the device, its HUDs and target errors.
4. **Timeline bar (`.timeline-bar`)**: Run QA Replay (the one filled button), scrubber, Sync, Go Live, Export.
5. **Panel (`.panel`)**: one tab row (App, Inspect, Mocks, Build, Previews) over one visible body. Renderer, font, target and device status live under Diagnostics.

### Layout 3 — Studio (`body.studio-mode-active`)
`openpeach studio` shows only the running app and the Studio panel, in the theme the person chose.

- **`>= 1024px`**: panel on the left (`clamp(360px, 34vw, 480px)`), device centred in the rest.
- **`< 1024px`**: the panel is a sheet at the bottom (rest heights 22 / 46 / 88dvh) and the device shrinks to fit above it. On the dashboard the same sheet opens over the page.
- **Under the device (`#studio-control-bar`)**: Switch to iPad / iPhone and Full screen. While an agent drives the app, a line above them says so and offers Take control; its text wraps and it is absent otherwise.
- **Full screen (`body.take-over-mode`)**: the app on black, with Exit full screen, Undo and Restart app in a `56px` bar of their own below it. Nothing may cover the app's controls.
- **Play only** (public link): the app and the bar under the device, no panel.

---

## 5. Components

All interactive controls enforce `min-height: 32px` (desktop studio) / `40px` (landing/mobile) and strictly use **inline SVG icons (`16×16` or `18×18`, `stroke="currentColor"`, `stroke-width="1.75"`) — ZERO emojis**.

| Component | Anatomy & Tokens | States (`default` / `hover` / `active` / `focus-visible` / `disabled`) |
| :--- | :--- | :--- |
| **Studio Topbar** | `52px` height, `--surface-glass`, `1px solid var(--border-subtle)` bottom border, 3 flex clusters (`gap: 12px`) | Sticky top; subtle backdrop blur; never wraps onto 2 lines on `>= 1280px` |
| **Segmented Control** | `--surface-panel` track (`padding: 3px`, `radius: 10px`, `border: 1px solid var(--border-default)`); items `height: 28px`, `radius: 7px` | Default: `--ink-secondary`; Hover: `--ink-primary` + `--wash-hover`; Active: `--surface-elevated` fill + `--ink-primary` + `0 1px 2px rgba(0,0,0,0.2)` (no coloured left border); Focus: `2px solid var(--accent-peach)` |
| **Icon Button** | `32×32px` (or labeled `height: 32px`, `padding: 0 10px`), `radius: 8px`, inline SVG `16px` | Default: transparent / `--ink-secondary`; Hover: `--wash-hover` / `--ink-primary`; Active (`aria-pressed="true"`): `--wash-active` + `--ink-primary` + small `--accent-peach` status dot; Disabled: `opacity: 0.42; pointer-events: none` |
| **Primary Button** | `height: 36px` (studio) / `44px` (landing), `padding: 0 16px`, `radius: 8px`, `--accent-peach` fill, `--ink-on-accent` text, weight `600` | Hover: `--accent-peach-hover`; Active: `transform: scale(0.985)`; Focus: `2px solid var(--accent-peach)` + `2px` offset |
| **Hardware Device Frame** | `#device-bezel`: matte machined chassis (`#1F2024`→`#121316` dark titanium, `1px` specular inner rim `rgba(255,255,255,0.10)`), Dynamic Island / punch-hole cutout, soft ambient studio floor shadow | Smoothly adapts `border-radius` & aspect ratio across `iphone-17-pro`, `ipad-pro-11`, `pixel-9`, and landscape rotation |
| **Collapsible Drawer** | `360px` width, `--surface-panel`, `1px solid var(--border-subtle)` left border, sticky `44px` drawer header + scrollable body (`min-block-size: 0; overflow-y: auto`) | Collapsed: `display: none` or `width: 0` cleanly without shrinking canvas below preset aspect; open sections separated by `1px solid var(--border-subtle)` |
| **Telemetry HUD Badge** | `height: 24px`, `padding: 0 10px`, `radius: 9999px`, `--surface-elevated`, `1px solid var(--border-default)`, `11.5px` tabular mono | Status dot (`6px` circle) in `--status-ok` / `--status-warn` / `--status-error` |
| **Editorial Feature Card** | `--surface-elevated`, `1px solid var(--border-default)`, `radius: 14px`, `padding: 24px`, `18px` inline SVG icon + H3 + 2–3 line body + mono metric footer | Hover: `--border-strong` border transition (`150ms`) — no bouncy lift or neon shadow |
| **Architecture Comparison Diagram** | `max-width: 820px`, `--surface-panel` container, `radius: 16px`, `1px solid var(--border-default)`, clean SVG pipeline comparing OS VM vs. Framework-Boundary SceneTree IR | Crisp high-contrast strokes in both themes; zero text clipping at `390px` mobile |
| **CLI Copy Command Bar** | `--surface-elevated`, `1px solid var(--border-default)`, `radius: 10px`, `padding: 10px 14px`, `$ bunx openpeach ...` mono command + copy icon button | Copy click swaps icon to inline SVG check + `--status-ok` feedback for `1.8s` |
| **Studio Panel** | `#ios-studio-panel`: header (app name, one status text with a `6px` dot, Undo with the name of the change, share, More), Segmented Control with Activity / Code / Games, one visible pane | Status: Live, Building with the elapsed time, Build failed, App stopped, Offline. Without a Studio server the tabs give way to one message with a command to copy. Tabs move with the arrow keys; Escape closes More, a confirmation, sharing, then full screen |
| **Studio Activity List** | One row per change, newest first, separated by `1px solid var(--border-subtle)`: `16px` state icon, label, age; below it source, files with `+` / `−` line counts, duration | Building: turning ring in `--status-warn`; done: check in `--status-ok`; failed: `--status-error` with every compiler error as a button that opens the file at that line. Undo appears on the latest change only |
| **Agent Setup** | Copyable snippets (Claude Code, Codex, MCP JSON, a prompt, the shell) with this Studio's address and project | Shown open until the first agent request, then folded. The page says "Waiting for an agent" or when the last request came; it never claims a connection |
| **Preview Note** | `#preview-note` on the device screen: `--surface-elevated`, `radius: 14px`, title, error in mono, Restart app | Covers the screen only while the first build starts; after a crash or a failed build the last frame stays visible |
| **QR Share Popover** | Floating `--surface-elevated` card (`radius: 14px`, `padding: 16px`, `border: 1px solid var(--border-default)`), crisp white QR quiet-zone + URL input + Copy button | Dismisses cleanly on Escape or outside click; stays inside viewport bounds |

---

## 6. Motion & Interaction

- **GPU-Composited Properties Only**: Animate exclusively `transform`, `opacity`, and `filter` (never `width`, `height`, `top`, `left`, or `margin` during interactive transitions).
- **Duration & Easing Tokens** (grounded in `peachsim.com/why` `--motion-quickest` / `--motion-quicker` / `--ease-out`):
  - `--motion-micro: 140ms cubic-bezier(0.2, 0.8, 0.2, 1)` — button hover/press, pill state, toggle switch.
  - `--motion-standard: 220ms cubic-bezier(0.2, 0.8, 0.2, 1)` — drawer reveal, popover entrance, theme transition, HUD fade.
  - `--motion-emphasis: 340ms cubic-bezier(0.2, 0.8, 0.2, 1)` — device rotation / bezel preset change.
- **Reduced Motion Mandate**:
  ```css
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after {
      animation-duration: 0.01ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.01ms !important;
      scroll-behavior: auto !important;
    }
  }
  ```

---

## 7. Depth & Surface

OpenPeach uses **tonal layering + hairline strokes** instead of heavy drop shadows:

- **Level 0 (Canvas)**: `--surface-canvas` (`#0E0E10` dark / `#F5F5F7` light) with optional 4% opacity architectural dot grid on the simulator stage.
- **Level 1 (Recessed Chrome / Rails)**: `--surface-panel` (`#131313` dark / `#FAFAFC` light) bounded by `1px solid var(--border-subtle)`.
- **Level 2 (Cards & Controls)**: `--surface-elevated` (`#1B1B1B` dark / `#FFFFFF` light) bounded by `1px solid var(--border-default)`; light mode adds subtle `0 1px 2px rgba(14, 14, 16, 0.05)`.
- **Level 3 (Floating Popovers & Hardware Bezel)**: `--surface-elevated` + `1px solid var(--border-strong)` + soft ambient shadow (`0 16px 48px rgba(0, 0, 0, 0.48)` dark / `0 16px 40px rgba(14, 14, 16, 0.12)` light).
- **Sticky Glass Header**: `--surface-glass` with `backdrop-filter: saturate(160%) blur(12px)`.

---

## 8. Accessibility Constraints & Accepted Debt

- **Contrast (WCAG 2.1 AA)**: All body text and UI labels meet `>= 4.5:1` (`#FFFFFF` on `#0E0E10` = `19.2:1`; `#AAAAAA` on `#131313` = `8.1:1`; `#8E8E96` (dark `--ink-tertiary`) on `#1B1B1B` = `5.2:1`; `#0E0E10` on `#FF9473` = `9.1:1`; `#FFFFFF` on `#C35039` = `4.6:1`; `#52525B` on `#FFFFFF` = `7.5:1`).
- **Keyboard & Focus**: Every interactive button, segmented option, slider, and drawer close trigger is reachable via `Tab`, supports `Enter`/`Space`, closes popovers on `Escape`, and displays a clear `:focus-visible` ring (`2px solid var(--accent-peach)`).
- **ARIA & Landmarks**: Use semantic `<header>`, `<nav>`, `<main>`, `<aside>`, `<footer>`, `aria-pressed` on toggle buttons, `aria-expanded` on drawer triggers, `role="alert"` on HMR/validation banners, and `aria-label` on all icon-only buttons.
- **Preserved Simulator DOM Contract**: All existing runtime element IDs in `packages/web/public/index.html` (e.g., `#sim-canvas`, `#device-bezel`, `#device-selector`, `#target-switcher`, `#collab-toolbar`, `#inspector-drawer`, `#mock-control-panel`, `#perf-hud`, `#hmr-hud`, `#qr-share-popover`, `#scrubber`, `#a11y-tree`, and all `#btn-*` / `#mock-*` / `#insp-*` / `#pill-*` hooks) MUST remain intact so `browser-runtime.ts` and all 368 Bun tests continue passing with zero regressions.
- **Accepted Debt**: Bundled `Inter-Variable.ttf` and `JetBrainsMono-Variable.ttf` live in `packages/core/assets/fonts/` for the local simulator; the standalone static landing page (`docs/index.html`) uses the exact system + `Inter` / `JetBrains Mono` stack with graceful zero-FOIT local fallbacks so it renders offline with zero external CDN dependencies.
