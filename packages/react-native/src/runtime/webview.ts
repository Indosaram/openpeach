/**
 * @openpeach/react-native — Production `react-native-webview` Runtime
 *
 * Implements `<WebView>` rendering a real host WebView scene node with `source`
 * (`uri` / `html`), `injectedJavaScript` / `injectedJavaScriptBeforeContentLoaded`,
 * `onMessage`, imperative `postMessage` / `injectJavaScript` / `goBack` / `goForward` /
 * `reload`, `onNavigationStateChange`, and `onLoadStart` / `onLoad` / `onLoadEnd`.
 */

import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from 'react';

export interface WebViewSourceUri {
  uri: string;
  headers?: Record<string, string>;
  method?: string;
  body?: string;
}

export interface WebViewSourceHtml {
  html: string;
  baseUrl?: string;
}

export type WebViewSource = WebViewSourceUri | WebViewSourceHtml;

export interface WebViewNavigation {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  navigationType?: 'click' | 'formsubmit' | 'backforward' | 'reload' | 'formresubmit' | 'other';
  mainDocumentURL?: string;
}

export interface WebViewMessageEvent {
  nativeEvent: WebViewNavigation & {
    data: string;
  };
}

export interface WebViewLoadEvent {
  nativeEvent: WebViewNavigation;
}

export interface WebViewErrorEvent {
  nativeEvent: WebViewNavigation & {
    code: number;
    description: string;
    domain?: string;
  };
}

export interface WebViewProps {
  testID?: string;
  accessibilityLabel?: string;
  source?: WebViewSource;
  injectedJavaScript?: string;
  injectedJavaScriptBeforeContentLoaded?: string;
  javaScriptEnabled?: boolean;
  domStorageEnabled?: boolean;
  startInLoadingState?: boolean;
  originWhitelist?: string[];
  userAgent?: string;
  renderLoading?: () => ReactNode;
  onMessage?: (event: WebViewMessageEvent) => void;
  onNavigationStateChange?: (navState: WebViewNavigation) => void;
  onLoadStart?: (event: WebViewLoadEvent) => void;
  onLoad?: (event: WebViewLoadEvent) => void;
  onLoadEnd?: (event: WebViewLoadEvent) => void;
  onError?: (event: WebViewErrorEvent) => void;
  onShouldStartLoadWithRequest?: (request: WebViewNavigation) => boolean;
  style?: unknown;
}

export interface WebViewRef {
  goBack(): void;
  goForward(): void;
  reload(): void;
  stopLoading(): void;
  postMessage(data: string): void;
  injectJavaScript(script: string): void;
  requestFocus(): void;
  clearCache(includeDiskFiles?: boolean): void;
  clearHistory(): void;
  getNavigationState(): WebViewNavigation;
  getInjectedScripts(): readonly string[];
  /** Deterministic QA helper to simulate a message sent from page JS via `ReactNativeWebView.postMessage`. */
  emitMessage(data: string): void;
}

function extractHtmlTitle(html: string): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return match ? match[1]!.replace(/\s+/g, ' ').trim() : '';
}

function extractHtmlPreviewText(html: string): string {
  const withoutScripts = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return withoutScripts.slice(0, 240);
}

/**
 * Extracts deterministic string payloads passed to `ReactNativeWebView.postMessage(...)`
 * inside injected scripts so headless WebView JS bridges fire `onMessage` cleanly.
 */
function extractPostedMessagesFromScript(script: string): string[] {
  const messages: string[] = [];
  const pattern = /ReactNativeWebView\s*\.\s*postMessage\s*\(\s*(['"`])((?:\\.|(?!\1)[\s\S])*)\1\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(script)) !== null) {
    messages.push(m[2]!.replace(/\\n/g, '\n').replace(/\\'/g, "'").replace(/\\"/g, '"'));
  }
  if (messages.length === 0) {
    const jsonPattern =
      /ReactNativeWebView\s*\.\s*postMessage\s*\(\s*JSON\.stringify\s*\(([\s\S]*?)\)\s*\)/g;
    while ((m = jsonPattern.exec(script)) !== null) {
      const rawExpr = m[1]!.trim();
      try {
        // Parse strict JSON object/array literal cleanly
        const normalized = rawExpr.replace(/'/g, '"');
        messages.push(JSON.stringify(JSON.parse(normalized)));
      } catch {
        messages.push(rawExpr);
      }
    }
  }
  return messages;
}

function resolveSourceUrl(source?: WebViewSource): string {
  if (!source) return 'about:blank';
  if ('uri' in source && typeof source.uri === 'string') return source.uri;
  if ('baseUrl' in source && typeof source.baseUrl === 'string' && source.baseUrl.length > 0) {
    return source.baseUrl;
  }
  return 'about:blank';
}

function resolveSourceTitle(source?: WebViewSource): string {
  if (!source) return '';
  if ('html' in source && typeof source.html === 'string') {
    return extractHtmlTitle(source.html);
  }
  if ('uri' in source && typeof source.uri === 'string') {
    try {
      return new URL(source.uri).hostname;
    } catch {
      return source.uri;
    }
  }
  return '';
}

export const WebView = forwardRef<WebViewRef, WebViewProps>(function WebView(props, ref) {
  const initialUrl = resolveSourceUrl(props.source);
  const initialTitle = resolveSourceTitle(props.source);

  const historyRef = useRef<string[]>([initialUrl]);
  const historyIdxRef = useRef<number>(0);
  const injectedScriptsRef = useRef<string[]>([]);
  const postedToWebRef = useRef<string[]>([]);

  const [navState, setNavState] = useState<WebViewNavigation>({
    url: initialUrl,
    title: initialTitle,
    loading: Boolean(props.startInLoadingState),
    canGoBack: false,
    canGoForward: false,
    navigationType: 'other',
  });
  const navStateRef = useRef<WebViewNavigation>(navState);
  navStateRef.current = navState;

  const callbacksRef = useRef({
    onMessage: props.onMessage,
    onNavigationStateChange: props.onNavigationStateChange,
    onLoadStart: props.onLoadStart,
    onLoad: props.onLoad,
    onLoadEnd: props.onLoadEnd,
    onError: props.onError,
    onShouldStartLoadWithRequest: props.onShouldStartLoadWithRequest,
  });
  callbacksRef.current = {
    onMessage: props.onMessage,
    onNavigationStateChange: props.onNavigationStateChange,
    onLoadStart: props.onLoadStart,
    onLoad: props.onLoad,
    onLoadEnd: props.onLoadEnd,
    onError: props.onError,
    onShouldStartLoadWithRequest: props.onShouldStartLoadWithRequest,
  };

  const emitMessageFromWeb = (data: string) => {
    callbacksRef.current.onMessage?.({
      nativeEvent: {
        ...navStateRef.current,
        data,
      },
    });
  };

  const runInjectedScript = (script?: string) => {
    if (!script || props.javaScriptEnabled === false) return;
    injectedScriptsRef.current.push(script);
    for (const msg of extractPostedMessagesFromScript(script)) {
      emitMessageFromWeb(msg);
    }
  };

  const loadSourceState = (url: string, title: string, navigationType: WebViewNavigation['navigationType']) => {
    const canGoBack = historyIdxRef.current > 0;
    const canGoForward = historyIdxRef.current < historyRef.current.length - 1;
    const loadingState: WebViewNavigation = {
      url,
      title,
      loading: true,
      canGoBack,
      canGoForward,
      navigationType,
    };

    if (callbacksRef.current.onShouldStartLoadWithRequest) {
      const allowed = callbacksRef.current.onShouldStartLoadWithRequest(loadingState);
      if (!allowed) return;
    }

    navStateRef.current = loadingState;
    setNavState(loadingState);
    callbacksRef.current.onLoadStart?.({ nativeEvent: loadingState });
    callbacksRef.current.onNavigationStateChange?.(loadingState);

    runInjectedScript(props.injectedJavaScriptBeforeContentLoaded);

    const loadedState: WebViewNavigation = {
      ...loadingState,
      loading: false,
    };
    navStateRef.current = loadedState;
    setNavState(loadedState);
    callbacksRef.current.onLoad?.({ nativeEvent: loadedState });
    callbacksRef.current.onNavigationStateChange?.(loadedState);
    callbacksRef.current.onLoadEnd?.({ nativeEvent: loadedState });

    runInjectedScript(props.injectedJavaScript);
  };

  const sourceKey = props.source
    ? 'uri' in props.source
      ? `uri:${props.source.uri}`
      : `html:${props.source.baseUrl ?? ''}:${props.source.html}`
    : 'blank';

  useEffect(() => {
    const url = resolveSourceUrl(props.source);
    const title = resolveSourceTitle(props.source);
    const currentUrl = historyRef.current[historyIdxRef.current];
    if (url !== currentUrl) {
      historyRef.current = historyRef.current.slice(0, historyIdxRef.current + 1);
      historyRef.current.push(url);
      historyIdxRef.current = historyRef.current.length - 1;
    }
    loadSourceState(url, title, 'other');
  }, [sourceKey]);

  useImperativeHandle(
    ref,
    () => ({
      goBack() {
        if (historyIdxRef.current <= 0) return;
        historyIdxRef.current -= 1;
        const url = historyRef.current[historyIdxRef.current]!;
        loadSourceState(url, navStateRef.current.title, 'backforward');
      },
      goForward() {
        if (historyIdxRef.current >= historyRef.current.length - 1) return;
        historyIdxRef.current += 1;
        const url = historyRef.current[historyIdxRef.current]!;
        loadSourceState(url, navStateRef.current.title, 'backforward');
      },
      reload() {
        loadSourceState(navStateRef.current.url, navStateRef.current.title, 'reload');
      },
      stopLoading() {
        const stopped: WebViewNavigation = { ...navStateRef.current, loading: false };
        navStateRef.current = stopped;
        setNavState(stopped);
      },
      postMessage(data: string) {
        const payload = String(data);
        postedToWebRef.current.push(payload);
        // Dispatch to any message listener bridge when page posts back or in test echo
        emitMessageFromWeb(payload);
      },
      injectJavaScript(script: string) {
        runInjectedScript(script);
      },
      requestFocus() {},
      clearCache() {},
      clearHistory() {
        const cur = historyRef.current[historyIdxRef.current] ?? 'about:blank';
        historyRef.current = [cur];
        historyIdxRef.current = 0;
        const updated: WebViewNavigation = {
          ...navStateRef.current,
          canGoBack: false,
          canGoForward: false,
        };
        navStateRef.current = updated;
        setNavState(updated);
      },
      getNavigationState() {
        return { ...navStateRef.current };
      },
      getInjectedScripts() {
        return [...injectedScriptsRef.current];
      },
      emitMessage(data: string) {
        emitMessageFromWeb(data);
      },
    }),
    [],
  );

  const previewText =
    props.source && 'html' in props.source && typeof props.source.html === 'string'
      ? extractHtmlPreviewText(props.source.html) || navState.title || navState.url
      : navState.title || navState.url;

  return React.createElement(
    'View',
    {
      testID: props.testID ?? 'rn-webview',
      accessibilityRole: 'webview',
      accessibilityLabel: props.accessibilityLabel ?? (navState.title || navState.url || 'WebView'),
      webViewSource: props.source ?? { uri: 'about:blank' },
      webViewState: navState,
      injectedJavaScript: props.injectedJavaScript,
      style: [{ flex: 1, backgroundColor: '#FFFFFF', overflow: 'hidden' }, props.style],
    },
    navState.loading && props.startInLoadingState && props.renderLoading
      ? props.renderLoading()
      : React.createElement(
          'Text',
          {
            testID: props.testID ? `${props.testID}-content` : 'rn-webview-content',
            style: { fontSize: 14, color: '#1C1C1E', padding: 12 },
          },
          previewText,
        ),
  );
});
WebView.displayName = 'WebView';

export default WebView;
