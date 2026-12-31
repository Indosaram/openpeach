/**
 * @openpeach/web — Embeddable `<openpeach-simulator>` Custom Element (`embed.js`)
 *
 * Supports both zero-server static browser embeds (`mode="browser"`) and
 * self-hosted Control Plane embeds (`mode="remote"`, `sim-id`, `token`, `build-id`,
 * `device`, `hub-url`). Emits standard `ready` and `error` CustomEvents.
 *
 * Pure browser-safe TypeScript, zero external dependencies.
 */

export type OpenPeachEmbedMode = 'browser' | 'remote';

export interface OpenPeachEmbedConfig {
  mode: OpenPeachEmbedMode;
  simId: string | null;
  token: string | null;
  buildId: string | null;
  device: string;
  hubUrl: string;
  bundleUrl: string | null;
}

export const OPENPEACH_SIMULATOR_TAG = 'openpeach-simulator';

export const OPENPEACH_SIMULATOR_OBSERVED_ATTRS = [
  'mode',
  'sim-id',
  'token',
  'build-id',
  'device',
  'hub-url',
  'bundle-url',
] as const;

export function buildEmbedIframeSrc(config: OpenPeachEmbedConfig): string {
  const base = (config.hubUrl || '').replace(/\/+$/, '');
  const params = new URLSearchParams();
  params.set('embed', '1');
  params.set('mode', config.mode);
  if (config.device) params.set('device', config.device);
  if (config.simId) params.set('sim', config.simId);
  if (config.buildId) params.set('build', config.buildId);
  if (config.token) params.set('token', config.token);
  if (config.bundleUrl) params.set('bundle', config.bundleUrl);
  return `${base}/?${params.toString()}`;
}

export function validateEmbedConfig(config: OpenPeachEmbedConfig): string | null {
  if (config.mode !== 'browser' && config.mode !== 'remote') {
    return `Invalid mode "${String(config.mode)}". Expected "browser" or "remote".`;
  }
  if (config.mode === 'remote' && !config.simId && !config.buildId) {
    return 'Remote mode requires either "sim-id" or "build-id".';
  }
  if (
    config.hubUrl &&
    !/^https?:\/\//i.test(config.hubUrl) &&
    !(config.hubUrl.startsWith('/') && !config.hubUrl.startsWith('//'))
  ) {
    return `Invalid hub-url "${config.hubUrl}". Expected http(s):// or relative path.`;
  }
  return null;
}

export function createOpenPeachSimulatorClass(
  BaseHTMLElement: typeof HTMLElement = typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement)
) {
  return class OpenPeachSimulatorElement extends BaseHTMLElement {
    static get observedAttributes(): readonly string[] {
      return OPENPEACH_SIMULATOR_OBSERVED_ATTRS;
    }

    private iframeEl: HTMLIFrameElement | null = null;
    private statusReady = false;

    getConfig(): OpenPeachEmbedConfig {
      const modeAttr = this.getAttribute('mode');
      return {
        mode: modeAttr === 'remote' ? 'remote' : 'browser',
        simId: this.getAttribute('sim-id'),
        token: this.getAttribute('token'),
        buildId: this.getAttribute('build-id'),
        device: this.getAttribute('device') || 'iphone-17-pro',
        hubUrl: this.getAttribute('hub-url') || '',
        bundleUrl: this.getAttribute('bundle-url'),
      };
    }

    isReady(): boolean {
      return this.statusReady;
    }

    connectedCallback(): void {
      this.renderEmbed();
    }

    attributeChangedCallback(): void {
      if (this.isConnected) {
        this.renderEmbed();
      }
    }

    disconnectedCallback(): void {
      this.iframeEl = null;
      this.statusReady = false;
    }

    renderEmbed(): void {
      const config = this.getConfig();
      const validationError = validateEmbedConfig(config);
      if (validationError) {
        this.statusReady = false;
        this.dispatchEvent(
          new CustomEvent('error', {
            detail: { code: 'INVALID_CONFIG', message: validationError, config },
            bubbles: true,
            composed: true,
          })
        );
        return;
      }

      const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
      const src = buildEmbedIframeSrc(config);

      if (!this.iframeEl) {
        root.innerHTML = '';
        const style = document.createElement('style');
        style.textContent =
          ':host{display:block;width:100%;height:100%;min-height:640px;background:#0b0b0d;border-radius:16px;overflow:hidden;}iframe{width:100%;height:100%;border:0;display:block;}';
        const iframe = document.createElement('iframe');
        iframe.title = 'OpenPeach Simulator';
        iframe.setAttribute('allow', 'clipboard-read; clipboard-write');
        iframe.addEventListener('load', () => {
          this.statusReady = true;
          const currentConfig = this.getConfig();
          const currentSrc = this.iframeEl?.getAttribute('src') ?? buildEmbedIframeSrc(currentConfig);
          this.dispatchEvent(
            new CustomEvent('ready', {
              detail: { config: currentConfig, src: currentSrc },
              bubbles: true,
              composed: true,
            })
          );
        });
        iframe.addEventListener('error', () => {
          this.statusReady = false;
          const currentConfig = this.getConfig();
          const currentSrc = this.iframeEl?.getAttribute('src') ?? buildEmbedIframeSrc(currentConfig);
          this.dispatchEvent(
            new CustomEvent('error', {
              detail: { code: 'IFRAME_LOAD_FAILED', message: `Failed to load ${currentSrc}`, config: currentConfig },
              bubbles: true,
              composed: true,
            })
          );
        });
        root.appendChild(style);
        root.appendChild(iframe);
        this.iframeEl = iframe;
      }

      if (this.iframeEl.getAttribute('src') !== src) {
        this.statusReady = false;
        this.iframeEl.setAttribute('src', src);
      }
    }
  };
}

export function defineOpenPeachSimulatorElement(
  registry: Pick<CustomElementRegistry, 'get' | 'define'> | undefined =
    typeof customElements !== 'undefined' ? customElements : undefined
): boolean {
  if (!registry) return false;
  if (registry.get(OPENPEACH_SIMULATOR_TAG)) return false;
  registry.define(OPENPEACH_SIMULATOR_TAG, createOpenPeachSimulatorClass());
  return true;
}
