/**
 * @openpeach/sdk/react — `<OpenPeachSimulator>` React Embed Wrapper
 *
 * Thin, zero-dependency React wrapper around the `<openpeach-simulator>` Custom Element
 * (`packages/web/src/embed-element.ts`), supporting both `mode="browser"` and
 * `mode="remote"` with typed `onReady` / `onError` callbacks.
 */

import React, { useEffect, useRef, type CSSProperties } from 'react';
import {
  OPENPEACH_SIMULATOR_TAG,
  defineOpenPeachSimulatorElement,
  type OpenPeachEmbedConfig,
  type OpenPeachEmbedMode,
} from '../web/src/embed-element.ts';

export interface OpenPeachSimulatorProps {
  mode?: OpenPeachEmbedMode;
  simId?: string;
  token?: string;
  buildId?: string;
  device?: string;
  hubUrl?: string;
  bundleUrl?: string;
  className?: string;
  style?: CSSProperties;
  onReady?: (detail: { config: OpenPeachEmbedConfig; src: string }) => void;
  onError?: (detail: { code: string; message: string; config: OpenPeachEmbedConfig }) => void;
}

export function buildOpenPeachSimulatorElementProps(
  props: OpenPeachSimulatorProps
): Record<string, unknown> {
  return {
    mode: props.mode ?? 'browser',
    'sim-id': props.simId,
    token: props.token,
    'build-id': props.buildId,
    device: props.device ?? 'iphone-17-pro',
    'hub-url': props.hubUrl,
    'bundle-url': props.bundleUrl,
    className: props.className,
    style: props.style,
  };
}

export function OpenPeachSimulator(props: OpenPeachSimulatorProps): React.ReactElement {
  const ref = useRef<HTMLElement | null>(null);
  const { onReady, onError } = props;

  useEffect(() => {
    defineOpenPeachSimulatorElement();
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handleReady = (ev: Event) => {
      const ce = ev as CustomEvent<{ config: OpenPeachEmbedConfig; src: string }>;
      onReady?.(ce.detail);
    };
    const handleError = (ev: Event) => {
      const ce = ev as CustomEvent<{ code: string; message: string; config: OpenPeachEmbedConfig }>;
      onError?.(ce.detail);
    };
    el.addEventListener('ready', handleReady);
    el.addEventListener('error', handleError);
    return () => {
      el.removeEventListener('ready', handleReady);
      el.removeEventListener('error', handleError);
    };
  }, [onReady, onError]);

  return React.createElement(OPENPEACH_SIMULATOR_TAG, {
    ref,
    ...buildOpenPeachSimulatorElementProps(props),
  });
}

export default OpenPeachSimulator;
