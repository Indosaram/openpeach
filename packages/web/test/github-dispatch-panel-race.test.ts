import { describe, expect, test } from 'bun:test';
import {
  GitHubDispatchClient,
  mountGitHubDispatchPanel,
} from '../src/github-dispatch-client.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

class FakeElement {
  tagName: string;
  className = '';
  type = '';
  placeholder = '';
  value = '';
  checked = false;
  hidden = false;
  textContent = '';
  href = '';
  target = '';
  rel = '';
  children: FakeElement[] = [];
  attrs = new Map<string, string>();
  listeners = new Map<string, Set<() => void | Promise<void>>>();

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  appendChild(child: FakeElement): FakeElement {
    this.children.push(child);
    return child;
  }

  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    return child;
  }

  setAttribute(name: string, val: string): void {
    this.attrs.set(name, val);
  }

  addEventListener(type: string, fn: () => void | Promise<void>): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: () => void | Promise<void>): void {
    this.listeners.get(type)?.delete(fn);
  }

  async click(): Promise<void> {
    const fns = [...(this.listeners.get('click') ?? [])];
    for (const fn of fns) {
      await fn();
    }
  }
}

describe('mountGitHubDispatchPanel stale connect/disconnect invariants', () => {
  test('disconnecting while validateToken() is in flight must not let stale response mark UI connected', async () => {
    const gate = deferred<Response>();
    const client = new GitHubDispatchClient({
      storage: null,
      fetchImpl: () => gate.promise,
    });

    const doc = {
      createElement: (tag: string) => new FakeElement(tag),
    } as unknown as Document;
    const root = new FakeElement('div');

    const mounted = mountGitHubDispatchPanel({
      client,
      root: root as unknown as HTMLElement,
      doc,
    });

    const tokenInput = mounted.elements.tokenInput as unknown as FakeElement;
    const connectBtn = mounted.elements.connectButton as unknown as FakeElement;
    const disconnectBtn = mounted.elements.disconnectButton as unknown as FakeElement;
    const statusText = mounted.elements.statusText as unknown as FakeElement;

    tokenInput.value = 'github_pat_test_secret_12345';
    const connectPromise = connectBtn.click();

    // User clicks Disconnect before GET /user completes
    await disconnectBtn.click();
    expect(client.hasToken()).toBe(false);
    expect(disconnectBtn.hidden).toBe(true);
    expect(statusText.textContent).toBe('Disconnected from GitHub.');

    // Stale /user response resolves after disconnect
    gate.resolve(
      new Response(JSON.stringify({ login: 'octocat', name: 'Octocat', avatar_url: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await connectPromise;

    expect(client.hasToken()).toBe(false);
    expect(disconnectBtn.hidden).toBe(true);
    expect(statusText.textContent).toBe('Disconnected from GitHub.');

    mounted.unmount();
  });
});
