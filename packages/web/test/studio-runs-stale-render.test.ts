import { describe, expect, test } from 'bun:test';
import {
  GitHubDispatchClient,
  type GitHubListRecentRunsParams,
  type GitHubWorkflowRunSummary,
} from '../src/github-dispatch-client.ts';
import { mountStudioRemoteConsole } from '../src/browser-runtime.ts';

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function drainMicrotasks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

class FakeElement {
  tagName: string;
  id = '';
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
    this.tagName = tagName.toUpperCase();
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
    for (const fn of [...(this.listeners.get('click') ?? [])]) {
      await fn();
    }
  }
}

function createConsoleDocument() {
  const ghRoot = new FakeElement('div');
  ghRoot.id = 'native-gh-dispatch-root';
  const doc = {
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: (id: string) => (id === ghRoot.id ? ghRoot : null),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  return doc as unknown as Document;
}

function runsResponse(names: string[]): Response {
  const body = JSON.stringify({
    workflow_runs: names.map((name, i) => ({
      id: 100 + i,
      name,
      status: 'queued',
      conclusion: null,
      html_url: `https://github.com/o/r/actions/runs/${100 + i}`,
    })),
  });
  return new Response(body, { status: 200 });
}

class RecordingGitHubClient extends GitHubDispatchClient {
  readonly listCalls: Promise<GitHubWorkflowRunSummary[]>[] = [];
  override listRecentRuns(params: GitHubListRecentRunsParams): Promise<GitHubWorkflowRunSummary[]> {
    const pending = super.listRecentRuns(params);
    this.listCalls.push(pending);
    return pending;
  }
}

function mountConsoleWithGatedRuns() {
  const runGates: Array<ReturnType<typeof deferred<Response>>> = [];
  const client = new RecordingGitHubClient({
    storage: null,
    fetchImpl: async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/dispatches')) {
        return new Response(null, { status: 204 });
      }
      if (url.includes('/runs?per_page=')) {
        const gate = deferred<Response>();
        runGates.push(gate);
        return gate.promise;
      }
      throw new Error(`unexpected request ${url}`);
    },
  });
  client.setToken('ghp_test_token');
  const studio = mountStudioRemoteConsole({
    doc: createConsoleDocument(),
    autoConnect: false,
    previewHubAutoLoad: false,
    githubClient: client,
  });
  const panel = studio.githubDispatch;
  if (!panel) throw new Error('GitHub dispatch panel did not mount');
  panel.elements.repoInput.value = 'o/r';

  const settleList = async (index: number, names: string[]) => {
    const gate = runGates[index];
    const call = client.listCalls[index];
    if (!gate || !call) throw new Error(`listRecentRuns call ${index} was not issued`);
    gate.resolve(runsResponse(names));
    await call;
    await drainMicrotasks();
  };

  return {
    studio,
    runGates,
    settleList,
    dispatchButton: panel.elements.dispatchButton as unknown as FakeElement,
    disconnectButton: panel.elements.disconnectButton as unknown as FakeElement,
    runsList: panel.elements.runsList as unknown as FakeElement,
  };
}

describe('mountStudioRemoteConsole onDispatched -> listRecentRuns staleness', () => {
  test('Disconnect while listRecentRuns() is in flight must leave the runs list empty', async () => {
    const h = mountConsoleWithGatedRuns();
    await h.dispatchButton.click();
    expect(h.runGates.length).toBe(1);

    await h.disconnectButton.click();
    expect(h.runsList.children.length).toBe(0);

    await h.settleList(0, ['private-run']);

    expect(h.runsList.children.length).toBe(0);
    h.studio.dispose();
  });

  test('dispose while listRecentRuns() is in flight must not render runs', async () => {
    const h = mountConsoleWithGatedRuns();
    await h.dispatchButton.click();
    expect(h.runGates.length).toBe(1);

    h.studio.dispose();
    await h.settleList(0, ['after-dispose']);

    expect(h.runsList.children.length).toBe(0);
  });

  test('an older listRecentRuns() response must not overwrite a newer dispatch run list', async () => {
    const h = mountConsoleWithGatedRuns();
    await h.dispatchButton.click();
    await h.dispatchButton.click();
    expect(h.runGates.length).toBe(2);

    await h.settleList(1, ['newer-a', 'newer-b']);
    expect(h.runsList.children.length).toBe(2);

    await h.settleList(0, ['older']);

    const names = h.runsList.children.map((li) => li.children[0]?.textContent);
    expect(names).toEqual(['newer-a', 'newer-b']);
    h.studio.dispose();
  });
});
