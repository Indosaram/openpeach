// OpenPeach Zero-VM UIKit Shim — AppKit / WKWebView Compatibility & Readiness Capture

#import "OpenPeachUIKitInternal.h"
#import <objc/runtime.h>
#import <objc/message.h>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <unistd.h>

NS_ASSUME_NONNULL_BEGIN

// ---------------------------------------------------------------------------
// AppKit Categories for WKWebView / NSView iOS API Compatibility
// ---------------------------------------------------------------------------
static char kOpenPeachScrollViewKey;
static char kOpenPeachBgColorKey;
static char kOpenPeachOpaqueKey;
static char kOpenPeachScaleKey;
static char kOpenPeachInlineMediaKey;
static char kOpenPeachSafeAreaScriptInstalledKey;
static char kOpenPeachFrameObserverKey;

// ---------------------------------------------------------------------------
// CSS env(safe-area-inset-*) Polyfill Script for macOS WKWebView
//
// Proven on macOS 27.2 WebKit/WebCore:
//   - WebCore's EnvironmentVariables::updateSafeAreaInsetVariables() reads
//     exclusively from Page::unobscuredSafeAreaInsets().
//   - Every caller of Page::setUnobscuredSafeAreaInsets() and the
//     SetUnobscuredSafeAreaInsets IPC message are compiled under
//     #if PLATFORM(IOS_FAMILY). macOS WebKit.framework does not import
//     Page::setUnobscuredSafeAreaInsets and exposes no selector or NSView
//     inset path that populates it.
//
// Closest CSS-semantics-preserving route:
//   Inject an at-document-start WKUserScript in every frame (forMainFrameOnly:NO)
//   that exposes the active DevicePreset safe-area insets (portrait & landscape,
//   gated on viewport-fit=cover matching iOS WebKit) via :root custom properties
//   (--op-safe-area-inset-{top,right,bottom,left}) and rewrites CSS
//   env(safe-area-inset-*) / constant(safe-area-inset-*) references in <style>,
//   <link rel="stylesheet"> CSSOM rules, inline style attributes, constructable
//   stylesheets, and Shadow DOM roots to var(--op-safe-area-inset-*, 0px).
//   Updated automatically on load and on WKWebView frame resize / rotation.
// ---------------------------------------------------------------------------
static NSString *op_buildSafeAreaUserScriptSource(const OpenPeachDeviceConfig *cfg) {
    NSString *header = [NSString stringWithFormat:
        @"(function() {\n"
        @"  if (window.__openpeachSafeAreaInstalled) return;\n"
        @"  window.__openpeachSafeAreaInstalled = true;\n"
        @"  const PORTRAIT = { top: %.6g, right: %.6g, bottom: %.6g, left: %.6g };\n"
        @"  const LANDSCAPE = { top: %.6g, right: %.6g, bottom: %.6g, left: %.6g };\n"
        @"  const PRESET_IS_PORTRAIT = %s;\n",
        (double)cfg->safeAreaTop,
        (double)cfg->safeAreaRight,
        (double)cfg->safeAreaBottom,
        (double)cfg->safeAreaLeft,
        (double)cfg->safeAreaLandscapeTop,
        (double)cfg->safeAreaLandscapeRight,
        (double)cfg->safeAreaLandscapeBottom,
        (double)cfg->safeAreaLandscapeLeft,
        (cfg->height >= cfg->width) ? "true" : "false"
    ];

    NSString *body = @""
        "  const ZERO = { top: 0, right: 0, bottom: 0, left: 0 };\n"
        "  const VALID_EDGES = {\n"
        "    'safe-area-inset-top': 'top',\n"
        "    'safe-area-inset-right': 'right',\n"
        "    'safe-area-inset-bottom': 'bottom',\n"
        "    'safe-area-inset-left': 'left'\n"
        "  };\n"
        "  const QUICK_RE = /(?:env|constant)\\s*\\(/i;\n"
        "  let nativeInsetsOverride = null;\n"
        "  let parentFrameState = null;\n"
        "\n"
        "  function isIdentChar(ch) {\n"
        "    return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch === '-' || ch === '_';\n"
        "  }\n"
        "\n"
        "  function rewriteEnvSafeArea(css) {\n"
        "    if (typeof css !== 'string' || !QUICK_RE.test(css)) return css;\n"
        "    let out = '';\n"
        "    let i = 0;\n"
        "    const n = css.length;\n"
        "    let changed = false;\n"
        "    while (i < n) {\n"
        "      const ch = css[i];\n"
        "      if (ch === '\"' || ch === \"'\") {\n"
        "        const q = ch;\n"
        "        let j = i + 1;\n"
        "        while (j < n) {\n"
        "          if (css[j] === '\\\\') { j += 2; continue; }\n"
        "          if (css[j] === q) { j++; break; }\n"
        "          j++;\n"
        "        }\n"
        "        out += css.slice(i, j);\n"
        "        i = j;\n"
        "        continue;\n"
        "      }\n"
        "      if (ch === '/' && i + 1 < n && css[i + 1] === '*') {\n"
        "        const end = css.indexOf('*/', i + 2);\n"
        "        const j = end === -1 ? n : end + 2;\n"
        "        out += css.slice(i, j);\n"
        "        i = j;\n"
        "        continue;\n"
        "      }\n"
        "      const prevOk = i === 0 || !isIdentChar(css[i - 1]);\n"
        "      let fnLen = 0;\n"
        "      if (prevOk) {\n"
        "        const sub3 = css.slice(i, i + 3).toLowerCase();\n"
        "        const sub8 = css.slice(i, i + 8).toLowerCase();\n"
        "        if (sub3 === 'env' && (i + 3 < n) && !isIdentChar(css[i + 3])) fnLen = 3;\n"
        "        else if (sub8 === 'constant' && (i + 8 < n) && !isIdentChar(css[i + 8])) fnLen = 8;\n"
        "      }\n"
        "      if (fnLen > 0) {\n"
        "        let p = i + fnLen;\n"
        "        while (p < n && /\\s/.test(css[p])) p++;\n"
        "        if (p < n && css[p] === '(') {\n"
        "          let depth = 1;\n"
        "          let j = p + 1;\n"
        "          let commaIdx = -1;\n"
        "          while (j < n && depth > 0) {\n"
        "            const c = css[j];\n"
        "            if (c === '\"' || c === \"'\") {\n"
        "              const q = c; j++;\n"
        "              while (j < n) { if (css[j] === '\\\\') { j += 2; continue; } if (css[j] === q) { j++; break; } j++; }\n"
        "              continue;\n"
        "            }\n"
        "            if (c === '(') depth++;\n"
        "            else if (c === ')') { depth--; if (depth === 0) break; }\n"
        "            else if (c === ',' && depth === 1 && commaIdx === -1) commaIdx = j;\n"
        "            j++;\n"
        "          }\n"
        "          if (depth === 0) {\n"
        "            const nameSlice = css.slice(p + 1, commaIdx === -1 ? j : commaIdx).trim();\n"
        "            const edge = VALID_EDGES[nameSlice];\n"
        "            if (edge) {\n"
        "              out += 'var(--op-safe-area-inset-' + edge + ', 0px)';\n"
        "              i = j + 1;\n"
        "              changed = true;\n"
        "              continue;\n"
        "            }\n"
        "          }\n"
        "        }\n"
        "      }\n"
        "      out += ch;\n"
        "      i++;\n"
        "    }\n"
        "    return changed ? out : css;\n"
        "  }\n"
        "\n"
        "  function docHasViewportFitCover(doc) {\n"
        "    if (!doc) return false;\n"
        "    const metas = doc.querySelectorAll('meta[name=\"viewport\" i]');\n"
        "    for (let i = metas.length - 1; i >= 0; i--) {\n"
        "      const content = metas[i].getAttribute('content') || '';\n"
        "      if (/(?:^|[,\\s;])viewport-fit\\s*=\\s*cover(?:$|[,\\s;])/i.test(content)) return true;\n"
        "      if (/(?:^|[,\\s;])viewport-fit\\s*=/i.test(content)) return false;\n"
        "    }\n"
        "    return false;\n"
        "  }\n"
        "\n"
        "  function isViewportFitCoverActive() {\n"
        "    if (docHasViewportFitCover(document)) return true;\n"
        "    if (window !== window.top) {\n"
        "      try {\n"
        "        if (window.top && window.top.document && docHasViewportFitCover(window.top.document)) return true;\n"
        "      } catch (_) {}\n"
        "      if (parentFrameState && parentFrameState.cover) return true;\n"
        "    }\n"
        "    return false;\n"
        "  }\n"
        "\n"
        "  function computeActiveInsets() {\n"
        "    if (!isViewportFitCoverActive()) return ZERO;\n"
        "    if (nativeInsetsOverride) return nativeInsetsOverride;\n"
        "    if (window !== window.top && parentFrameState && parentFrameState.insets) {\n"
        "      return parentFrameState.insets;\n"
        "    }\n"
        "    let w = window.innerWidth;\n"
        "    let h = window.innerHeight;\n"
        "    if (window !== window.top) {\n"
        "      try { w = window.top.innerWidth; h = window.top.innerHeight; } catch (_) {}\n"
        "    }\n"
        "    const isLandscape = (w > 0 && h > 0 && w > h);\n"
        "    return (PRESET_IS_PORTRAIT && isLandscape) ? LANDSCAPE : PORTRAIT;\n"
        "  }\n"
        "\n"
        "  function broadcastToFrames(insets, cover) {\n"
        "    const iframes = document.querySelectorAll('iframe');\n"
        "    for (let i = 0; i < iframes.length; i++) {\n"
        "      try {\n"
        "        if (iframes[i].contentWindow) {\n"
        "          iframes[i].contentWindow.postMessage({ __openpeachSafeArea: { insets, cover } }, '*');\n"
        "        }\n"
        "      } catch (_) {}\n"
        "    }\n"
        "  }\n"
        "\n"
        "  function applyRootVars() {\n"
        "    const root = document.documentElement;\n"
        "    if (!root) return;\n"
        "    const cover = isViewportFitCoverActive();\n"
        "    const ins = computeActiveInsets();\n"
        "    const s = root.style;\n"
        "    s.setProperty('--op-safe-area-inset-top', ins.top + 'px');\n"
        "    s.setProperty('--op-safe-area-inset-right', ins.right + 'px');\n"
        "    s.setProperty('--op-safe-area-inset-bottom', ins.bottom + 'px');\n"
        "    s.setProperty('--op-safe-area-inset-left', ins.left + 'px');\n"
        "    broadcastToFrames(ins, cover);\n"
        "  }\n"
        "\n"
        "  window.__openpeachApplyNativeSafeArea = function(top, right, bottom, left) {\n"
        "    nativeInsetsOverride = { top: Number(top) || 0, right: Number(right) || 0, bottom: Number(bottom) || 0, left: Number(left) || 0 };\n"
        "    applyRootVars();\n"
        "  };\n"
        "\n"
        "  window.addEventListener('message', function(ev) {\n"
        "    const d = ev && ev.data;\n"
        "    if (d && d.__openpeachSafeArea) {\n"
        "      parentFrameState = d.__openpeachSafeArea;\n"
        "      applyRootVars();\n"
        "    }\n"
        "  });\n"
        "\n"
        "  function rewriteRuleList(rules) {\n"
        "    if (!rules) return;\n"
        "    for (let i = 0; i < rules.length; i++) {\n"
        "      const rule = rules[i];\n"
        "      if (rule.style) {\n"
        "        const raw = rule.style.cssText;\n"
        "        if (raw && QUICK_RE.test(raw)) {\n"
        "          const next = rewriteEnvSafeArea(raw);\n"
        "          if (next !== raw) {\n"
        "            try { rule.style.cssText = next; } catch (_) {}\n"
        "          }\n"
        "        }\n"
        "      }\n"
        "      if (rule.cssRules && rule.cssRules.length > 0) {\n"
        "        rewriteRuleList(rule.cssRules);\n"
        "      }\n"
        "    }\n"
        "  }\n"
        "\n"
        "  function resolveRelativeCssUrls(cssText, baseHref) {\n"
        "    if (!baseHref || cssText.indexOf('url(') === -1) return cssText;\n"
        "    return cssText.replace(/url\\(\\s*(['\"]?)([^'\")]+)\\1\\s*\\)/gi, function(match, q, rawUrl) {\n"
        "      const u = rawUrl.trim();\n"
        "      if (!u || /^(?:data:|blob:|https?:|tauri:|file:|\\/|#)/i.test(u)) return match;\n"
        "      try {\n"
        "        const resolved = new URL(u, baseHref).href;\n"
        "        return 'url(' + (q || '\"') + resolved + (q || '\"') + ')';\n"
        "      } catch (_) {\n"
        "        return match;\n"
        "      }\n"
        "    });\n"
        "  }\n"
        "\n"
        "  function applyRewrittenLinkCss(link, text) {\n"
        "    if (!text || !QUICK_RE.test(text)) return;\n"
        "    const rewritten = rewriteEnvSafeArea(resolveRelativeCssUrls(text, link.href));\n"
        "    if (rewritten === text) return;\n"
        "    const styleEl = document.createElement('style');\n"
        "    styleEl.setAttribute('data-openpeach-sa-mirror', link.href);\n"
        "    if (link.media) styleEl.media = link.media;\n"
        "    styleEl.textContent = rewritten;\n"
        "    if (link.parentNode) {\n"
        "      link.parentNode.insertBefore(styleEl, link.nextSibling);\n"
        "      link.disabled = true;\n"
        "    }\n"
        "  }\n"
        "\n"
        "  function rewriteInaccessibleLinkViaXHR(link) {\n"
        "    if (!link || !link.href || link.__opSaXhrTried) return;\n"
        "    link.__opSaXhrTried = true;\n"
        "    if (/^file:\\/\\//i.test(link.href) && window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.__openpeachReadFileCss) {\n"
        "      try {\n"
        "        window.webkit.messageHandlers.__openpeachReadFileCss.postMessage(link.href).then(function(text) {\n"
        "          if (typeof text === 'string' && text.length > 0) applyRewrittenLinkCss(link, text);\n"
        "        }, function() {});\n"
        "        return;\n"
        "      } catch (_) {}\n"
        "    }\n"
        "    try {\n"
        "      const xhr = new XMLHttpRequest();\n"
        "      xhr.open('GET', link.href, true);\n"
        "      xhr.onload = function() {\n"
        "        applyRewrittenLinkCss(link, xhr.responseText || '');\n"
        "      };\n"
        "      xhr.send();\n"
        "    } catch (_) {}\n"
        "  }\n"
        "\n"
        "  function rewriteStyleSheet(sheet, ownerLink) {\n"
        "    if (!sheet) return;\n"
        "    try {\n"
        "      if (sheet.cssRules) {\n"
        "        rewriteRuleList(sheet.cssRules);\n"
        "        return;\n"
        "      }\n"
        "    } catch (_) {\n"
        "      const link = ownerLink || sheet.ownerNode;\n"
        "      if (link && link.tagName === 'LINK') {\n"
        "        rewriteInaccessibleLinkViaXHR(link);\n"
        "      }\n"
        "    }\n"
        "  }\n"
        "\n"
        "  function rewriteStyleElement(el) {\n"
        "    if (!el || el.tagName !== 'STYLE') return;\n"
        "    const raw = el.textContent;\n"
        "    if (raw && QUICK_RE.test(raw)) {\n"
        "      const next = rewriteEnvSafeArea(raw);\n"
        "      if (next !== raw) el.textContent = next;\n"
        "    }\n"
        "  }\n"
        "\n"
        "  function rewriteInlineStyle(el) {\n"
        "    if (!el || !el.getAttribute) return;\n"
        "    const raw = el.getAttribute('style');\n"
        "    if (raw && QUICK_RE.test(raw)) {\n"
        "      const next = rewriteEnvSafeArea(raw);\n"
        "      if (next !== raw) el.setAttribute('style', next);\n"
        "    }\n"
        "  }\n"
        "\n"
        "  function hookLinkElement(link) {\n"
        "    if (!link || link.__opSaHooked) return;\n"
        "    link.__opSaHooked = true;\n"
        "    if (link.sheet) rewriteStyleSheet(link.sheet, link);\n"
        "    link.addEventListener('load', function() {\n"
        "      if (link.sheet) rewriteStyleSheet(link.sheet, link);\n"
        "    });\n"
        "  }\n"
        "\n"
        "  function hookIframeElement(frame) {\n"
        "    if (!frame || frame.__opSaHooked) return;\n"
        "    frame.__opSaHooked = true;\n"
        "    frame.addEventListener('load', function() {\n"
        "      applyRootVars();\n"
        "    });\n"
        "  }\n"
        "\n"
        "  function sweepRoot(root) {\n"
        "    if (!root || !root.querySelectorAll) return;\n"
        "    const styles = root.querySelectorAll('style');\n"
        "    for (let i = 0; i < styles.length; i++) rewriteStyleElement(styles[i]);\n"
        "    const links = root.querySelectorAll('link[rel=\"stylesheet\" i]');\n"
        "    for (let i = 0; i < links.length; i++) hookLinkElement(links[i]);\n"
        "    const styled = root.querySelectorAll('[style]');\n"
        "    for (let i = 0; i < styled.length; i++) rewriteInlineStyle(styled[i]);\n"
        "    const iframes = root.querySelectorAll('iframe');\n"
        "    for (let i = 0; i < iframes.length; i++) hookIframeElement(iframes[i]);\n"
        "    if (root.styleSheets) {\n"
        "      for (let i = 0; i < root.styleSheets.length; i++) rewriteStyleSheet(root.styleSheets[i]);\n"
        "    }\n"
        "    if (root.adoptedStyleSheets) {\n"
        "      for (let i = 0; i < root.adoptedStyleSheets.length; i++) rewriteStyleSheet(root.adoptedStyleSheets[i]);\n"
        "    }\n"
        "  }\n"
        "\n"
        "  function observeRoot(root) {\n"
        "    if (!root || root.__opSaObserved) return;\n"
        "    root.__opSaObserved = true;\n"
        "    const obs = new MutationObserver(function(mutations) {\n"
        "      let viewportMaybeChanged = false;\n"
        "      for (let m = 0; m < mutations.length; m++) {\n"
        "        const mut = mutations[m];\n"
        "        if (mut.type === 'attributes') {\n"
        "          if (mut.attributeName === 'style') rewriteInlineStyle(mut.target);\n"
        "          else if (mut.target && mut.target.tagName === 'META') viewportMaybeChanged = true;\n"
        "          else if (mut.target && mut.target.tagName === 'LINK') hookLinkElement(mut.target);\n"
        "        } else if (mut.type === 'characterData') {\n"
        "          const p = mut.target && mut.target.parentNode;\n"
        "          if (p && p.tagName === 'STYLE') rewriteStyleElement(p);\n"
        "        } else if (mut.type === 'childList') {\n"
        "          if (mut.target && mut.target.tagName === 'STYLE') rewriteStyleElement(mut.target);\n"
        "          for (let k = 0; k < mut.addedNodes.length; k++) {\n"
        "            const node = mut.addedNodes[k];\n"
        "            if (node.nodeType !== 1) continue;\n"
        "            const tag = node.tagName;\n"
        "            if (tag === 'META') viewportMaybeChanged = true;\n"
        "            else if (tag === 'STYLE') rewriteStyleElement(node);\n"
        "            else if (tag === 'LINK') hookLinkElement(node);\n"
        "            else if (tag === 'IFRAME') { hookIframeElement(node); viewportMaybeChanged = true; }\n"
        "            rewriteInlineStyle(node);\n"
        "            if (node.querySelectorAll) sweepRoot(node);\n"
        "          }\n"
        "        }\n"
        "      }\n"
        "      if (viewportMaybeChanged) applyRootVars();\n"
        "    });\n"
        "    obs.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style', 'content', 'href'] });\n"
        "  }\n"
        "\n"
        "  // Patch CSSOM / DOM style setters so JS-inserted rules & inline styles are rewritten before parse\n"
        "  try {\n"
        "    const origInsertRule = CSSStyleSheet.prototype.insertRule;\n"
        "    CSSStyleSheet.prototype.insertRule = function(rule, index) {\n"
        "      return origInsertRule.call(this, rewriteEnvSafeArea(rule), index);\n"
        "    };\n"
        "  } catch (_) {}\n"
        "  try {\n"
        "    if (CSSStyleSheet.prototype.replaceSync) {\n"
        "      const origReplaceSync = CSSStyleSheet.prototype.replaceSync;\n"
        "      CSSStyleSheet.prototype.replaceSync = function(text) {\n"
        "        return origReplaceSync.call(this, rewriteEnvSafeArea(text));\n"
        "      };\n"
        "    }\n"
        "    if (CSSStyleSheet.prototype.replace) {\n"
        "      const origReplace = CSSStyleSheet.prototype.replace;\n"
        "      CSSStyleSheet.prototype.replace = function(text) {\n"
        "        return origReplace.call(this, rewriteEnvSafeArea(text));\n"
        "      };\n"
        "    }\n"
        "  } catch (_) {}\n"
        "  try {\n"
        "    const origSetProp = CSSStyleDeclaration.prototype.setProperty;\n"
        "    CSSStyleDeclaration.prototype.setProperty = function(prop, val, priority) {\n"
        "      return origSetProp.call(this, prop, typeof val === 'string' ? rewriteEnvSafeArea(val) : val, priority);\n"
        "    };\n"
        "  } catch (_) {}\n"
        "  try {\n"
        "    const desc = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'cssText');\n"
        "    if (desc && desc.set) {\n"
        "      Object.defineProperty(CSSStyleDeclaration.prototype, 'cssText', {\n"
        "        configurable: true,\n"
        "        enumerable: desc.enumerable,\n"
        "        get: desc.get,\n"
        "        set: function(v) { return desc.set.call(this, typeof v === 'string' ? rewriteEnvSafeArea(v) : v); }\n"
        "      });\n"
        "    }\n"
        "  } catch (_) {}\n"
        "  try {\n"
        "    const origSetAttr = Element.prototype.setAttribute;\n"
        "    Element.prototype.setAttribute = function(name, value) {\n"
        "      if (typeof name === 'string' && name.toLowerCase() === 'style' && typeof value === 'string') {\n"
        "        value = rewriteEnvSafeArea(value);\n"
        "      }\n"
        "      return origSetAttr.call(this, name, value);\n"
        "    };\n"
        "  } catch (_) {}\n"
        "  try {\n"
        "    const origAttachShadow = Element.prototype.attachShadow;\n"
        "    if (origAttachShadow) {\n"
        "      Element.prototype.attachShadow = function(init) {\n"
        "        const sr = origAttachShadow.call(this, init);\n"
        "        observeRoot(sr);\n"
        "        sweepRoot(sr);\n"
        "        return sr;\n"
        "      };\n"
        "    }\n"
        "  } catch (_) {}\n"
        "\n"
        "  observeRoot(document);\n"
        "  applyRootVars();\n"
        "  document.addEventListener('DOMContentLoaded', function() {\n"
        "    applyRootVars();\n"
        "    sweepRoot(document);\n"
        "  });\n"
        "  window.addEventListener('load', function() {\n"
        "    applyRootVars();\n"
        "    sweepRoot(document);\n"
        "  });\n"
        "  window.addEventListener('resize', function() {\n"
        "    nativeInsetsOverride = null;\n"
        "    applyRootVars();\n"
        "  });\n"
        "})();\n";

    return [header stringByAppendingString:body];
}

@interface OpenPeachSafeAreaFileCssHandler : NSObject <WKScriptMessageHandlerWithReply>
@end

@implementation OpenPeachSafeAreaFileCssHandler
- (void)userContentController:(WKUserContentController *)userContentController
      didReceiveScriptMessage:(WKScriptMessage *)message
                 replyHandler:(void (^)(id _Nullable reply, NSString * _Nullable errorMessage))replyHandler {
    (void)userContentController;
    if (![message.body isKindOfClass:[NSString class]]) {
        replyHandler(nil, @"invalid href");
        return;
    }
    NSURL *url = [NSURL URLWithString:(NSString *)message.body];
    if (!url || !url.isFileURL) {
        replyHandler(nil, @"non-file URL");
        return;
    }
    NSError *err = nil;
    NSString *css = [NSString stringWithContentsOfURL:url encoding:NSUTF8StringEncoding error:&err];
    if (err || !css) {
        replyHandler(nil, err ? err.localizedDescription : @"read failed");
        return;
    }
    replyHandler(css, nil);
}
@end

static void op_installSafeAreaUserScriptOnConfiguration(WKWebViewConfiguration *cfg) {
    if (!cfg) return;
    WKUserContentController *ucc = cfg.userContentController;
    if (!ucc) {
        ucc = [[WKUserContentController alloc] init];
        cfg.userContentController = ucc;
    }
    if (objc_getAssociatedObject(ucc, &kOpenPeachSafeAreaScriptInstalledKey)) {
        return;
    }
    const OpenPeachDeviceConfig *devCfg = op_getDeviceConfig();
    NSString *src = op_buildSafeAreaUserScriptSource(devCfg);
    WKUserScript *script = [[WKUserScript alloc] initWithSource:src
                                                  injectionTime:WKUserScriptInjectionTimeAtDocumentStart
                                               forMainFrameOnly:NO];
    [ucc addUserScript:script];
    OpenPeachSafeAreaFileCssHandler *cssHandler = [[OpenPeachSafeAreaFileCssHandler alloc] init];
    [ucc addScriptMessageHandlerWithReply:cssHandler
                             contentWorld:[WKContentWorld pageWorld]
                                     name:@"__openpeachReadFileCss"];
    objc_setAssociatedObject(ucc, &kOpenPeachSafeAreaScriptInstalledKey, cssHandler, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

static void op_syncWebViewSafeAreaInsets(WKWebView *wv) {
    if (!wv) return;
    OpenPeachSafeAreaInsets sa = op_activeSafeAreaInsetsForSize(wv.bounds.size);
    if ([wv respondsToSelector:@selector(setAdditionalSafeAreaInsets:)]) {
        wv.additionalSafeAreaInsets = NSEdgeInsetsMake(sa.top, sa.left, sa.bottom, sa.right);
    }
    NSString *js = [NSString stringWithFormat:
        @"if (window.__openpeachApplyNativeSafeArea) { window.__openpeachApplyNativeSafeArea(%.6g, %.6g, %.6g, %.6g); }",
        (double)sa.top, (double)sa.right, (double)sa.bottom, (double)sa.left];
    [wv evaluateJavaScript:js completionHandler:nil];
}

@interface WKWebViewConfiguration (OpenPeachUIKit)
@property (nonatomic) BOOL allowsInlineMediaPlayback;
@property (nonatomic) BOOL allowsPictureInPictureMediaPlayback;
@end

@implementation WKWebViewConfiguration (OpenPeachUIKit)
- (BOOL)allowsInlineMediaPlayback {
    NSNumber *v = objc_getAssociatedObject(self, &kOpenPeachInlineMediaKey);
    return v ? [v boolValue] : YES;
}
- (void)setAllowsInlineMediaPlayback:(BOOL)allows {
    objc_setAssociatedObject(self, &kOpenPeachInlineMediaKey, @(allows), OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}
- (BOOL)allowsPictureInPictureMediaPlayback { return YES; }
- (void)setAllowsPictureInPictureMediaPlayback:(BOOL)allows { (void)allows; }
@end

@interface NSView (OpenPeachUIKit)
- (NSMutableDictionary *)op_serializeNodeWithId:(NSString *)nodeId;
@end

@implementation NSView (OpenPeachUIKit)
- (NSMutableDictionary *)op_serializeNodeWithId:(NSString *)nodeId {
    NSMutableDictionary *dict = [NSMutableDictionary dictionary];
    dict[@"id"] = nodeId;
    dict[@"className"] = NSStringFromClass([self class]);
    dict[@"type"] = @"view";
    NSRect f = self.frame;
    dict[@"frame"] = @{
        @"x": @(f.origin.x),
        @"y": @(f.origin.y),
        @"width": @(f.size.width),
        @"height": @(f.size.height),
    };
    dict[@"alpha"] = @(self.alphaValue);
    dict[@"hidden"] = @(self.isHidden);
    return dict;
}
@end

@interface WKWebView (OpenPeachUIKit)
- (UIScrollView *)scrollView;
- (void)setOpaque:(BOOL)opaque;
- (BOOL)isOpaque;
- (void)setBackgroundColor:(nullable UIColor *)color;
- (nullable UIColor *)backgroundColor;
- (void)setContentScaleFactor:(CGFloat)scale;
- (CGFloat)contentScaleFactor;
- (void)setMultipleTouchEnabled:(BOOL)enabled;
@end

@implementation WKWebView (OpenPeachUIKit)
+ (void)load {
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        Method orig = class_getInstanceMethod(self, @selector(initWithFrame:configuration:));
        Method swiz = class_getInstanceMethod(self, @selector(op_initWithFrame:configuration:));
        if (orig && swiz) {
            method_exchangeImplementations(orig, swiz);
        }
    });
}
- (instancetype)op_initWithFrame:(CGRect)frame configuration:(WKWebViewConfiguration *)configuration {
    WKWebViewConfiguration *cfg = configuration ?: [[WKWebViewConfiguration alloc] init];
    op_installSafeAreaUserScriptOnConfiguration(cfg);
    WKWebView *wv = [self op_initWithFrame:frame configuration:cfg];
    if (wv) {
        op_configureWebViewForDevice(wv);
    }
    return wv;
}
- (UIScrollView *)scrollView {
    UIScrollView *sv = objc_getAssociatedObject(self, &kOpenPeachScrollViewKey);
    if (!sv) {
        sv = [[UIScrollView alloc] initWithFrame:self.bounds];
        objc_setAssociatedObject(self, &kOpenPeachScrollViewKey, sv, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    return sv;
}
- (void)setOpaque:(BOOL)opaque {
    objc_setAssociatedObject(self, &kOpenPeachOpaqueKey, @(opaque), OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    @try {
        [self setValue:@(opaque) forKey:@"drawsBackground"];
    } @catch (NSException *ignored) {
        (void)ignored;
    }
}
- (BOOL)isOpaque {
    NSNumber *v = objc_getAssociatedObject(self, &kOpenPeachOpaqueKey);
    return v ? [v boolValue] : YES;
}
- (void)setBackgroundColor:(nullable UIColor *)color {
    objc_setAssociatedObject(self, &kOpenPeachBgColorKey, color, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    if (color) {
        self.wantsLayer = YES;
        self.layer.backgroundColor = color.CGColor;
    }
}
- (nullable UIColor *)backgroundColor {
    return objc_getAssociatedObject(self, &kOpenPeachBgColorKey);
}
- (void)setContentScaleFactor:(CGFloat)scale {
    objc_setAssociatedObject(self, &kOpenPeachScaleKey, @(scale), OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}
- (CGFloat)contentScaleFactor {
    NSNumber *v = objc_getAssociatedObject(self, &kOpenPeachScaleKey);
    return v ? [v doubleValue] : [UIScreen mainScreen].scale;
}
- (void)setMultipleTouchEnabled:(BOOL)enabled {
    (void)enabled;
}
@end

// ---------------------------------------------------------------------------
// Device-Preset Configuration on WKWebView
// ---------------------------------------------------------------------------
void op_configureWebViewForDevice(WKWebView *wv) {
    if (!wv) return;
    const OpenPeachDeviceConfig *cfg = op_getDeviceConfig();

    // Ensure the at-document-start safe-area user script is installed on the
    // configuration's userContentController (covers any WKWebView subclass).
    op_installSafeAreaUserScriptOnConfiguration(wv.configuration);

    // Override WebKit's device scale factor so window.devicePixelRatio and
    // WKWebView snapshots render at the exact preset scale (e.g. @3x on a @2x Mac).
    SEL setScaleSel = NSSelectorFromString(@"_setOverrideDeviceScaleFactor:");
    if ([wv respondsToSelector:setScaleSel]) {
        ((void (*)(id, SEL, double))objc_msgSend)(wv, setScaleSel, (double)cfg->scale);
    }

    // Apply active-orientation AppKit safe-area insets and push into web content.
    OpenPeachSafeAreaInsets sa = op_activeSafeAreaInsetsForSize(wv.bounds.size);
    if ([wv respondsToSelector:@selector(setAdditionalSafeAreaInsets:)]) {
        wv.additionalSafeAreaInsets = NSEdgeInsetsMake(sa.top, sa.left, sa.bottom, sa.right);
    }

    // Observe WKWebView frame changes so rotation updates both UIKit/AppKit and
    // CSS safe-area insets across all frames.
    if (!objc_getAssociatedObject(wv, &kOpenPeachFrameObserverKey)) {
        wv.postsFrameChangedNotifications = YES;
        __weak WKWebView *weakWv = wv;
        id token = [[NSNotificationCenter defaultCenter]
            addObserverForName:NSViewFrameDidChangeNotification
                        object:wv
                         queue:[NSOperationQueue mainQueue]
                    usingBlock:^(NSNotification *note) {
                        (void)note;
                        WKWebView *strongWv = weakWv;
                        if (strongWv) {
                            op_syncWebViewSafeAreaInsets(strongWv);
                        }
                    }];
        objc_setAssociatedObject(wv, &kOpenPeachFrameObserverKey, token, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
}

// ---------------------------------------------------------------------------
// Non-Empty Paint & Exact Pixel Size Verification
// ---------------------------------------------------------------------------
static BOOL op_bitmapHasNonEmptyPaint(NSBitmapImageRep *rep) {
    NSInteger w = rep.pixelsWide;
    NSInteger h = rep.pixelsHigh;
    if (w <= 0 || h <= 0) return NO;

    const NSInteger grid = 24;
    NSInteger stepX = MAX(1, w / grid);
    NSInteger stepY = MAX(1, h / grid);

    BOOL sawOpaque = NO;
    BOOL hasRef = NO;
    NSInteger refR = 0, refG = 0, refB = 0;

    for (NSInteger y = stepY / 2; y < h; y += stepY) {
        for (NSInteger x = stepX / 2; x < w; x += stepX) {
            NSColor *c = [[rep colorAtX:x y:y] colorUsingColorSpace:[NSColorSpace sRGBColorSpace]];
            if (!c) continue;
            if (c.alphaComponent > 0.05) {
                sawOpaque = YES;
                NSInteger r = (NSInteger)llround(c.redComponent * 255.0);
                NSInteger g = (NSInteger)llround(c.greenComponent * 255.0);
                NSInteger b = (NSInteger)llround(c.blueComponent * 255.0);
                if (!hasRef) {
                    refR = r; refG = g; refB = b;
                    hasRef = YES;
                } else {
                    if (labs(r - refR) >= 6 || labs(g - refG) >= 6 || labs(b - refB) >= 6) {
                        return YES;
                    }
                }
            }
        }
    }
    return NO && sawOpaque;
}

static NSBitmapImageRep * _Nullable op_bitmapRepFromNSImage(NSImage *image) {
    if (!image) return nil;
    CGImageRef cgImg = [image CGImageForProposedRect:NULL context:nil hints:nil];
    if (cgImg) {
        return [[NSBitmapImageRep alloc] initWithCGImage:cgImg];
    }
    NSData *tiff = [image TIFFRepresentation];
    return tiff ? [NSBitmapImageRep imageRepWithData:tiff] : nil;
}

static WKWebView * _Nullable op_findWKWebViewInApp(UIApplication *app) {
    for (UIWindow *win in app.windows) {
        NSWindow *nsWin = win.op_nsWindow;
        if (!nsWin || !nsWin.contentView) continue;
        NSMutableArray<NSView *> *queue = [NSMutableArray arrayWithObject:nsWin.contentView];
        while (queue.count > 0) {
            NSView *v = queue.firstObject;
            [queue removeObjectAtIndex:0];
            if ([v isKindOfClass:[WKWebView class]]) {
                return (WKWebView *)v;
            }
            for (NSView *sub in v.subviews) {
                [queue addObject:sub];
            }
        }
    }
    return nil;
}

// ---------------------------------------------------------------------------
// Readiness-Driven Capture Controller (zero fixed delay, bounded timeout)
// ---------------------------------------------------------------------------
@interface OpenPeachCaptureController : NSObject {
    UIApplication *_app;
    NSString *_delegateClassName;
    NSString *_capturePath;
    BOOL _autoExit;
    double _timeoutMs;
    BOOL _completed;
    BOOL _checkInFlight;
    BOOL _observingWebView;
    __weak WKWebView *_observedWebView;
    NSString *_lastStatus;
    dispatch_source_t _deadlineTimer;
    dispatch_source_t _retryTimer;
}
- (instancetype)initWithApp:(UIApplication *)app
          delegateClassName:(nullable NSString *)delegateClassName
                capturePath:(NSString *)capturePath
                  timeoutMs:(double)timeoutMs
                   autoExit:(BOOL)autoExit;
- (void)start;
- (void)handleWebViewAttached:(WKWebView *)wv;
@end

static OpenPeachCaptureController * _Nullable gCaptureController = nil;

@implementation OpenPeachCaptureController

- (instancetype)initWithApp:(UIApplication *)app
          delegateClassName:(nullable NSString *)delegateClassName
                capturePath:(NSString *)capturePath
                  timeoutMs:(double)timeoutMs
                   autoExit:(BOOL)autoExit {
    self = [super init];
    if (self) {
        _app = app;
        _delegateClassName = [delegateClassName copy] ?: @"";
        _capturePath = [capturePath copy];
        _timeoutMs = timeoutMs > 0 ? timeoutMs : 12000.0;
        _autoExit = autoExit;
        _lastStatus = @"waiting for WKWebView attachment";
    }
    return self;
}

- (void)cancelTimersAndObserver {
    if (_deadlineTimer) {
        dispatch_source_cancel(_deadlineTimer);
        _deadlineTimer = nil;
    }
    if (_retryTimer) {
        dispatch_source_cancel(_retryTimer);
        _retryTimer = nil;
    }
    if (_observingWebView && _observedWebView) {
        @try {
            [_observedWebView removeObserver:self forKeyPath:@"loading"];
            [_observedWebView removeObserver:self forKeyPath:@"URL"];
        } @catch (NSException *ignored) {
            (void)ignored;
        }
        _observingWebView = NO;
    }
}

- (void)failWithReason:(NSString *)reason {
    if (_completed) return;
    _completed = YES;
    [self cancelTimersAndObserver];
    [[NSFileManager defaultManager] removeItemAtPath:_capturePath error:nil];
    const char *errOut = getenv("OPENPEACH_CAPTURE_ERROR_OUT");
    if (errOut && errOut[0] != '\0') {
        NSString *nsErrOut = [NSString stringWithUTF8String:errOut];
        [reason writeToFile:nsErrOut atomically:YES encoding:NSUTF8StringEncoding error:nil];
    }
    fprintf(stderr, "[OpenPeachUIKit] CAPTURE_FAILED: %s\n", [reason UTF8String]);
    fflush(stderr);
    _exit(3);
}

- (void)start {
    __weak OpenPeachCaptureController *weakSelf = self;
    _deadlineTimer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
    uint64_t ns = (uint64_t)(_timeoutMs * (double)NSEC_PER_MSEC);
    dispatch_source_set_timer(_deadlineTimer, dispatch_time(DISPATCH_TIME_NOW, (int64_t)ns), DISPATCH_TIME_FOREVER, 10 * NSEC_PER_MSEC);
    dispatch_source_set_event_handler(_deadlineTimer, ^{
        OpenPeachCaptureController *strongSelf = weakSelf;
        if (!strongSelf || strongSelf->_completed) return;
        NSString *msg = [NSString stringWithFormat:@"Timed out after %.0f ms (%@)",
                         strongSelf->_timeoutMs, strongSelf->_lastStatus];
        [strongSelf failWithReason:msg];
    });
    dispatch_resume(_deadlineTimer);

    WKWebView *existing = op_findWKWebViewInApp(_app);
    if (existing) {
        [self handleWebViewAttached:existing];
        return;
    }

    // If no WKWebView is attached yet, check again on the next runloop turn.
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self->_completed) return;
        WKWebView *wv = op_findWKWebViewInApp(self->_app);
        if (wv) {
            [self handleWebViewAttached:wv];
        } else {
            // Check whether this is a non-WKWebView native AppKit window.
            UIWindow *targetWindow = self->_app.keyWindow ?: [self->_app.windows firstObject];
            NSWindow *nsWin = targetWindow.op_nsWindow;
            if (nsWin && nsWin.contentView && !targetWindow.op_hasNativeHostView) {
                [self captureNonWebViewWindow:nsWin];
            } else {
                self->_lastStatus = @"waiting for WKWebView to mount in NSWindow";
            }
        }
    });
}

- (void)handleWebViewAttached:(WKWebView *)wv {
    if (_completed || !wv) return;
    if (_observedWebView == wv && _observingWebView) {
        if (!wv.isLoading) {
            [self evaluateReadinessOnWebView:wv];
        }
        return;
    }
    if (_observingWebView && _observedWebView) {
        @try {
            [_observedWebView removeObserver:self forKeyPath:@"loading"];
            [_observedWebView removeObserver:self forKeyPath:@"URL"];
        } @catch (NSException *ignored) {
            (void)ignored;
        }
        _observingWebView = NO;
    }
    _observedWebView = wv;
    [wv addObserver:self forKeyPath:@"loading" options:NSKeyValueObservingOptionNew context:NULL];
    [wv addObserver:self forKeyPath:@"URL" options:NSKeyValueObservingOptionNew context:NULL];
    _observingWebView = YES;
    _lastStatus = @"WKWebView attached; waiting for navigation to finish";

    if (!wv.isLoading) {
        [self evaluateReadinessOnWebView:wv];
    }
}

- (void)observeValueForKeyPath:(nullable NSString *)keyPath
                      ofObject:(nullable id)object
                        change:(nullable NSDictionary<NSKeyValueChangeKey, id> *)change
                       context:(nullable void *)context {
    (void)change; (void)context;
    if (_completed) return;
    if ([object isKindOfClass:[WKWebView class]] &&
        ([keyPath isEqualToString:@"loading"] || [keyPath isEqualToString:@"URL"])) {
        WKWebView *wv = (WKWebView *)object;
        if (!wv.isLoading) {
            [self evaluateReadinessOnWebView:wv];
        } else {
            _lastStatus = [NSString stringWithFormat:@"WKWebView loading %@", wv.URL.absoluteString ?: @"(no URL)"];
        }
    }
}

- (void)scheduleRetryForWebView:(WKWebView *)wv delayMs:(uint64_t)delayMs {
    if (_completed) return;
    if (_retryTimer) {
        dispatch_source_cancel(_retryTimer);
        _retryTimer = nil;
    }
    __weak OpenPeachCaptureController *weakSelf = self;
    __weak WKWebView *weakWv = wv;
    _retryTimer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
    dispatch_source_set_timer(_retryTimer, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delayMs * NSEC_PER_MSEC)), DISPATCH_TIME_FOREVER, 10 * NSEC_PER_MSEC);
    dispatch_source_set_event_handler(_retryTimer, ^{
        OpenPeachCaptureController *strongSelf = weakSelf;
        WKWebView *strongWv = weakWv;
        if (!strongSelf || !strongWv || strongSelf->_completed) return;
        [strongSelf evaluateReadinessOnWebView:strongWv];
    });
    dispatch_resume(_retryTimer);
}

- (void)evaluateReadinessOnWebView:(WKWebView *)wv {
    if (_completed || _checkInFlight) return;
    if (wv.isLoading) {
        _lastStatus = [NSString stringWithFormat:@"WKWebView still loading %@", wv.URL.absoluteString ?: @"(no URL)"];
        return;
    }

    _checkInFlight = YES;
    _lastStatus = @"checking DOM readiness";

    NSString *js =
        @"(() => {"
        @"  const ready = document.readyState === 'complete';"
        @"  const body = document.body;"
        @"  const textLen = body ? (body.innerText || '').trim().length : 0;"
        @"  const childCount = body ? body.querySelectorAll('*').length : 0;"
        @"  const href = location ? String(location.href) : '';"
        @"  return { ready, textLen, childCount, href };"
        @"})()";

    [wv evaluateJavaScript:js completionHandler:^(id _Nullable result, NSError * _Nullable error) {
        if (self->_completed) return;
        if (error || ![result isKindOfClass:[NSDictionary class]]) {
            self->_checkInFlight = NO;
            self->_lastStatus = [NSString stringWithFormat:@"DOM readiness probe pending (%@)",
                                 error ? error.localizedDescription : @"no result"];
            [self scheduleRetryForWebView:wv delayMs:120];
            return;
        }
        NSDictionary *info = (NSDictionary *)result;
        BOOL ready = [info[@"ready"] boolValue];
        NSInteger textLen = [info[@"textLen"] integerValue];
        NSInteger childCount = [info[@"childCount"] integerValue];
        NSString *href = [info[@"href"] isKindOfClass:[NSString class]] ? info[@"href"] : @"";

        if (!ready || (textLen == 0 && childCount == 0)) {
            self->_checkInFlight = NO;
            self->_lastStatus = [NSString stringWithFormat:@"navigation not ready (ready=%d, textLen=%ld, children=%ld, href=%@)",
                                 ready ? 1 : 0, (long)textLen, (long)childCount, href];
            [self scheduleRetryForWebView:wv delayMs:120];
            return;
        }

        [self attemptSnapshotOnWebView:wv];
    }];
}

- (void)attemptSnapshotOnWebView:(WKWebView *)wv {
    if (_completed) return;
    const OpenPeachDeviceConfig *cfg = op_getDeviceConfig();
    NSInteger targetPxW = (NSInteger)llround(cfg->width * cfg->scale);
    NSInteger targetPxH = (NSInteger)llround(cfg->height * cfg->scale);

    WKSnapshotConfiguration *snapCfg = [[WKSnapshotConfiguration alloc] init];
    snapCfg.rect = CGRectMake(0, 0, cfg->width, cfg->height);
    snapCfg.afterScreenUpdates = YES;

    [wv takeSnapshotWithConfiguration:snapCfg completionHandler:^(NSImage * _Nullable snapshotImage, NSError * _Nullable error) {
        if (self->_completed) return;
        self->_checkInFlight = NO;
        if (error || !snapshotImage) {
            self->_lastStatus = [NSString stringWithFormat:@"WKWebView snapshot error: %@",
                                 error ? error.localizedDescription : @"nil image"];
            [self scheduleRetryForWebView:wv delayMs:150];
            return;
        }

        NSBitmapImageRep *rep = op_bitmapRepFromNSImage(snapshotImage);
        if (!rep) {
            self->_lastStatus = @"failed to decode WKWebView snapshot bitmap";
            [self scheduleRetryForWebView:wv delayMs:150];
            return;
        }

        if (!op_bitmapHasNonEmptyPaint(rep)) {
            self->_lastStatus = @"WKWebView snapshot is blank/uniform; waiting for first non-empty paint";
            [self scheduleRetryForWebView:wv delayMs:150];
            return;
        }

        if (rep.pixelsWide != targetPxW || rep.pixelsHigh != targetPxH) {
            NSString *msg = [NSString stringWithFormat:@"Snapshot pixel size %ldx%ld does not match preset %ldx%ld (%.1fx%.1f @%.2fx)",
                             (long)rep.pixelsWide, (long)rep.pixelsHigh,
                             (long)targetPxW, (long)targetPxH,
                             cfg->width, cfg->height, cfg->scale];
            [self failWithReason:msg];
            return;
        }

        NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        if (!png || png.length == 0) {
            [self failWithReason:@"PNG encoding returned empty data"];
            return;
        }

        self->_completed = YES;
        [self cancelTimersAndObserver];
        op_emitScenePayload(self->_app, self->_delegateClassName);

        NSError *writeErr = nil;
        if (![png writeToFile:self->_capturePath options:NSDataWritingAtomic error:&writeErr]) {
            fprintf(stderr, "[OpenPeachUIKit] CAPTURE_FAILED: failed to write PNG: %s\n",
                    [[writeErr localizedDescription] UTF8String]);
            fflush(stderr);
            _exit(3);
        }

        fprintf(stderr, "[OpenPeachUIKit] Captured WKWebView PNG %ldx%ld (%lu bytes) -> %s\n",
                (long)rep.pixelsWide, (long)rep.pixelsHigh,
                (unsigned long)png.length, [self->_capturePath UTF8String]);
        fflush(stderr);

        if (self->_autoExit) {
            [[NSApplication sharedApplication] terminate:nil];
        }
    }];
}

- (void)captureNonWebViewWindow:(NSWindow *)nsWin {
    if (_completed) return;
    const OpenPeachDeviceConfig *cfg = op_getDeviceConfig();
    NSInteger targetPxW = (NSInteger)llround(cfg->width * cfg->scale);
    NSInteger targetPxH = (NSInteger)llround(cfg->height * cfg->scale);

    NSView *cv = nsWin.contentView;
    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc]
        initWithBitmapDataPlanes:NULL
                      pixelsWide:targetPxW
                      pixelsHigh:targetPxH
                   bitsPerSample:8
                 samplesPerPixel:4
                        hasAlpha:YES
                        isPlanar:NO
                  colorSpaceName:NSCalibratedRGBColorSpace
                     bytesPerRow:0
                    bitsPerPixel:0];
    rep.size = NSMakeSize(cfg->width, cfg->height);
    [cv cacheDisplayInRect:cv.bounds toBitmapImageRep:rep];

    NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    if (!png || png.length == 0) {
        [self failWithReason:@"Failed to capture NSWindow contentView PNG"];
        return;
    }

    _completed = YES;
    [self cancelTimersAndObserver];
    op_emitScenePayload(_app, _delegateClassName);
    [png writeToFile:_capturePath atomically:YES];
    fprintf(stderr, "[OpenPeachUIKit] Captured NSWindow PNG %ldx%ld (%lu bytes) -> %s\n",
            (long)rep.pixelsWide, (long)rep.pixelsHigh,
            (unsigned long)png.length, [_capturePath UTF8String]);
    fflush(stderr);

    if (_autoExit) {
        [[NSApplication sharedApplication] terminate:nil];
    }
}

@end

void op_notifyCaptureHostWebViewAttached(WKWebView *wv) {
    if (gCaptureController && wv) {
        [gCaptureController handleWebViewAttached:wv];
    }
}

void op_startCaptureIfRequested(UIApplication *app, NSString * _Nullable delegateClassName) {
    const char *capPathEnv = getenv("OPENPEACH_CAPTURE_PNG");
    if (!capPathEnv || capPathEnv[0] == '\0') {
        return;
    }
    double timeoutMs = 12000.0;
    const char *timeoutEnv = getenv("OPENPEACH_CAPTURE_TIMEOUT_MS");
    if (timeoutEnv && timeoutEnv[0] != '\0') {
        double parsed = atof(timeoutEnv);
        if (parsed > 0) timeoutMs = parsed;
    }
    const char *autoExitEnv = getenv("OPENPEACH_AUTO_EXIT");
    BOOL autoExit = (autoExitEnv && autoExitEnv[0] != '\0' && strcmp(autoExitEnv, "0") != 0);

    NSString *capturePath = [NSString stringWithUTF8String:capPathEnv];
    gCaptureController = [[OpenPeachCaptureController alloc] initWithApp:app
                                                       delegateClassName:delegateClassName
                                                             capturePath:capturePath
                                                               timeoutMs:timeoutMs
                                                                autoExit:autoExit];
    [gCaptureController start];
}

NS_ASSUME_NONNULL_END
