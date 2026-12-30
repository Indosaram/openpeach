/**
 * Reads what a frame of a web view says. The part of OpenPeach in the frame shares it with the page's own
 * scripts, so nothing here is taken on trust: what is not exactly a known message is dropped.
 */

import type { FrameBox, FrameMessage, FrameText } from './web-view-agent.ts';

type Loose = Record<string, unknown>;

const isText = (value: unknown): value is string => typeof value === 'string';
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isLoose = (value: unknown): value is Loose => typeof value === 'object' && value !== null;
const oneOf = <Value extends string>(value: unknown, ...all: Value[]): value is Value => all.some((one) => one === value);
const isAddress = (value: unknown): value is string => isText(value) && URL.canParse(value);
const isMissing = (value: unknown): value is null | undefined => value === undefined || value === null;

/** A value as JSON has it, which is all the app can be told; undefined for one it has no form for. */
function plain(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value ?? null)) as unknown;
  } catch {
    return undefined;
  }
}

function headersOf(value: unknown): Record<string, string> | null {
  if (!isLoose(value)) return null;
  const headers = Object.entries(value);
  return headers.every((header): header is [string, string] => isText(header[1])) ? Object.fromEntries(headers) : null;
}

function requestOf({ url, method, headers: all, body }: Loose) {
  const headers = headersOf(all);
  if (!isAddress(url) || !isText(method) || !/^[A-Za-z]+$/.test(method) || !headers) return null;
  if (body !== undefined && !(body instanceof ArrayBuffer)) return null;
  return { url, method, headers, ...(body ? { body } : {}) };
}

function boxOf({ x, y, width, height }: Loose): FrameBox | null {
  return isNumber(x) && isNumber(y) && isNumber(width) && isNumber(height) ? { x, y, width, height } : null;
}

function textsOf(value: unknown): FrameText[] | null {
  if (!Array.isArray(value)) return null;
  const texts = value.map((item: unknown) => {
    const box = isLoose(item) && boxOf(item);
    return box && isLoose(item) && isText(item['text']) && isText(item['role']) ? { ...box, text: item['text'], role: item['role'] } : null;
  });
  return texts.every((text) => text !== null) ? texts : null;
}

/** What a page may ask of the app, with the values that go along. */
function questionOf(event: unknown, values: unknown): { event: string; values: Loose } | null {
  if (!isLoose(values)) return null;
  const { message, multiple, link } = values;
  if (event === 'alert' && isText(message)) return { event, values: { message } };
  if (event === 'files' && typeof multiple === 'boolean') return { event, values: { multiple } };
  if (event === 'menu' && isAddress(link)) return { event, values: { link } };
  return event === 'motion' ? { event, values: {} } : null;
}

export function readFrameMessage(data: unknown): FrameMessage | null {
  if (!isLoose(data)) return null;
  const { op, id, key, url } = data;
  switch (op) {
    case 'message': {
      const body = plain(data['body']);
      return isText(data['name']) && body !== undefined ? { op, name: data['name'], body } : null;
    }
    case 'title':
      return isText(data['title']) ? { op, title: data['title'] } : null;
    case 'loaded':
    case 'closed':
    case 'left':
      return { op };
    case 'address':
      return isAddress(url) && typeof data['replace'] === 'boolean' ? { op, url, state: data['state'], replace: data['replace'] } : null;
    case 'go':
      return Number.isInteger(data['delta']) ? { op, delta: data['delta'] as number } : null;
    case 'navigate': {
      const { type, target, download, replace } = data;
      const request = requestOf(data);
      if (!request || (type !== -1 && type !== 0 && type !== 1) || typeof download !== 'boolean' || typeof replace !== 'boolean') return null;
      return oneOf(target, 'self', 'blank', 'top', 'parent') ? { op, ...request, type, target, download, replace } : null;
    }
    case 'fetch': {
      const request = requestOf(data);
      return request && isNumber(id) ? { op, id, ...request } : null;
    }
    case 'abort':
      return isNumber(id) ? { op, id } : null;
    case 'resource': {
      const { kind } = data;
      return isNumber(id) && isAddress(url) && oneOf(kind, 'image', 'media', 'script', 'module', 'style') ? { op, id, url, kind } : null;
    }
    case 'open': {
      const { html, sandbox } = data;
      if (!isNumber(id) || !(sandbox === null || isText(sandbox))) return null;
      if (isAddress(url)) return { op, id, url, sandbox };
      return isText(html) ? { op, id, html, sandbox } : null;
    }
    case 'ask': {
      const question = questionOf(data['event'], data['values']);
      return isNumber(id) && question ? { op, id, ...question } : null;
    }
    case 'evaluated': {
      const { call, error } = data;
      const value = plain(data['value']);
      if (!isNumber(call) || value === undefined) return null;
      return isText(error) ? { op, call, error } : { op, call, value };
    }
    case 'touch': {
      const { phase, pointer, type, x, y } = data;
      if (!oneOf(phase, 'down', 'move', 'up', 'cancel') || !oneOf(type, 'mouse', 'pen', 'touch')) return null;
      return Number.isInteger(pointer) && isNumber(x) && isNumber(y) ? { op, phase, pointer: pointer as number, type, x, y } : null;
    }
    case 'texts': {
      const texts = textsOf(data['texts']);
      return texts && { op, texts };
    }
    case 'picture': {
      const { picture, error } = data;
      if (!isNumber(id)) return null;
      if (!isLoose(picture)) return { op, id, error: isText(error) ? error : 'no picture' };
      const { svg, width, height } = picture;
      return isText(svg) && isNumber(width) && isNumber(height) ? { op, id, picture: { svg, width, height } } : null;
    }
    case 'childPicture':
      return isNumber(id) && isText(key) ? { op, id, key } : null;
    case 'store': {
      const { area, value } = data;
      if (!oneOf(area, 'local', 'session', 'cookie') || !isText(key) || !(value === null || isText(value))) return null;
      return { op, area, key, value };
    }
    case 'viewport': {
      const { width, scale } = data;
      const isWidth = width === 'device' || width === null || (isNumber(width) && width > 0);
      return isWidth && (isMissing(scale) || (isNumber(scale) && scale > 0)) ? { op, width, scale: scale ?? null } : null;
    }
    default:
      return null;
  }
}
