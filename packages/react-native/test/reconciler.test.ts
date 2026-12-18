import { describe, expect, test } from 'bun:test';
import React, {
  Component,
  createContext,
  useContext,
  useEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import { computeLayout, findByTestId, hitTest } from '../../core/src/scene.ts';
import type { SceneNode } from '../src/index.ts';
import {
  createFabricRoot as createOpenPeachRoot,
  flushFabricSync as flushSync,
  renderToFabricSceneTree as renderToSceneTree,
  type ReactFabricHostComponent,
} from '../src/fabric-renderer.ts';

// Helper to create intrinsic OpenPeach host elements via React.createElement
const h = React.createElement;

function firstChild(root: ReturnType<typeof createOpenPeachRoot>): SceneNode {
  const child = root.getChildren()[0];
  if (!child) throw new Error('Expected rendered root child');
  return child;
}

describe('@openpeach/react-native Fabric reconciler (React Fiber -> Scene IR)', () => {
  test('useState supports batched re-renders and produces exact SceneNode trees', () => {
    let renderCount = 0;
    let triggerBatch: (() => void) | null = null;
    let triggerDirect: ((val: number) => void) | null = null;

    function Counter() {
      renderCount += 1;
      const [count, setCount] = useState(0);
      const [label, setLabel] = useState('initial');

      triggerBatch = () => {
        setCount((c) => c + 1);
        setCount((c) => c + 2);
        setLabel('batched');
      };
      triggerDirect = (val: number) => {
        setCount(val);
      };

      return h(
        'View',
        { testID: 'counter-root', style: { padding: 12, gap: 8 } },
        h('Text', { testID: 'counter-value' }, `Count: ${count}`),
        h('Text', { testID: 'counter-label' }, label)
      );
    }

    const commits: Array<SceneNode | null> = [];
    const root = createOpenPeachRoot({
      onCommit: (scene) => commits.push(scene),
    });

    const surface = root.render(h(Counter));
    expect(renderCount).toBe(1);
    expect(commits.length).toBe(1);
    expect(surface).not.toBeNull();
    const initial = firstChild(root);
    expect(initial.type).toBe('View');
    expect(initial.testID).toBe('counter-root');
    expect(initial.children.length).toBe(2);
    expect(initial.children[0].type).toBe('Text');
    expect(initial.children[0].text).toBe('Count: 0');
    expect(initial.children[1].text).toBe('initial');

    // Batched updates inside flushSync should trigger exactly 1 re-render and 1 commit
    flushSync(() => {
      triggerBatch!();
    });

    expect(renderCount).toBe(2);
    expect(commits.length).toBe(2);
    const updated = firstChild(root);
    expect(updated.children[0].text).toBe('Count: 3');
    expect(updated.children[1].text).toBe('batched');

    // Second update
    flushSync(() => {
      triggerDirect!(42);
    });
    expect(renderCount).toBe(3);
    expect(firstChild(root).children[0].text).toBe('Count: 42');

    root.unmount();
  });

  test('useEffect runs on mount, cleans up and re-runs on dep change, and cleans up on unmount', () => {
    const log: string[] = [];
    let setDep: ((v: string) => void) | null = null;

    function EffectProbe() {
      const [dep, _setDep] = useState('v1');
      setDep = _setDep;

      useEffect(() => {
        log.push(`mount:${dep}`);
        return () => {
          log.push(`cleanup:${dep}`);
        };
      }, [dep]);

      return h('Text', { testID: 'probe' }, dep);
    }

    const root = createOpenPeachRoot();
    root.render(h(EffectProbe));
    expect(log).toEqual(['mount:v1']);
    expect(firstChild(root).text).toBe('v1');

    flushSync(() => {
      setDep!('v2');
    });
    expect(log).toEqual(['mount:v1', 'cleanup:v1', 'mount:v2']);
    expect(firstChild(root).text).toBe('v2');

    // Same dep should not re-run effect
    flushSync(() => {
      setDep!('v2');
    });
    expect(log).toEqual(['mount:v1', 'cleanup:v1', 'mount:v2']);

    root.unmount();
    expect(log).toEqual(['mount:v1', 'cleanup:v1', 'mount:v2', 'cleanup:v2']);
    expect(root.getSceneTree()).toBeNull();
  });

  test('useContext propagates through nested custom components and updates dynamically', () => {
    const ThemeContext = createContext({ mode: 'light', accent: '#FF8A65' });
    let switchTheme: ((mode: string, accent: string) => void) | null = null;

    function DeepLeaf() {
      const theme = useContext(ThemeContext);
      return h(
        'Text',
        { testID: 'theme-leaf', style: { color: theme.accent } },
        `mode=${theme.mode}`
      );
    }

    function MiddleWrapper({ children }: { children?: ReactNode }) {
      return h('View', { testID: 'middle-wrapper' }, children);
    }

    function App() {
      const [theme, setTheme] = useState({ mode: 'light', accent: '#FF8A65' });
      switchTheme = (mode, accent) => setTheme({ mode, accent });

      return h(
        ThemeContext.Provider,
        { value: theme },
        h(MiddleWrapper, null, h(DeepLeaf))
      );
    }

    const root = createOpenPeachRoot();
    root.render(h(App));

    const tree1 = firstChild(root);
    expect(tree1.testID).toBe('middle-wrapper');
    expect(tree1.children[0].testID).toBe('theme-leaf');
    expect(tree1.children[0].text).toBe('mode=light');
    expect(['#FF8A65', 'rgba(255, 138, 101, 1)']).toContain(tree1.children[0].style.color ?? '');

    flushSync(() => {
      switchTheme!('dark', '#4FC3F7');
    });

    const tree2 = firstChild(root);
    expect(tree2.children[0].text).toBe('mode=dark');
    expect(['#4FC3F7', 'rgba(79, 195, 247, 1)']).toContain(tree2.children[0].style.color ?? '');

    root.unmount();
  });

  test('useReducer, useRef (mutable + host Fabric ref), and useSyncExternalStore work end-to-end', () => {
    // External store
    let storeValue = 10;
    const listeners = new Set<() => void>();
    const externalStore = {
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      getSnapshot() {
        return storeValue;
      },
      setValue(next: number) {
        storeValue = next;
        for (const l of listeners) l();
      },
    };

    type Action = { type: 'inc'; by: number } | { type: 'reset' };
    function reducer(state: number, action: Action): number {
      switch (action.type) {
        case 'inc':
          return state + action.by;
        case 'reset':
          return 0;
      }
    }

    let dispatchFn: React.Dispatch<Action> | null = null;
    let hostNodeRefValue: ReactFabricHostComponent | null = null;
    let renderCountRefValue = 0;

    function HooksShowcase() {
      const [total, dispatch] = useReducer(reducer, 5);
      dispatchFn = dispatch;

      const renders = useRef(0);
      renders.current += 1;
      renderCountRefValue = renders.current;

      const hostRef = useRef<ReactFabricHostComponent | null>(null);
      const external = useSyncExternalStore(
        externalStore.subscribe,
        externalStore.getSnapshot
      );

      useEffect(() => {
        hostNodeRefValue = hostRef.current;
      });

      return h(
        'View',
        { ref: hostRef, testID: 'hooks-root' },
        h('Text', { testID: 'reducer-val' }, `total:${total}`),
        h('Text', { testID: 'external-val' }, `ext:${external}`)
      );
    }

    const root = createOpenPeachRoot();
    root.render(h(HooksShowcase));

    expect(listeners.size).toBe(1);
    expect(renderCountRefValue).toBe(1);
    expect(hostNodeRefValue).not.toBeNull();
    expect(typeof hostNodeRefValue!._nativeTag).toBe('number');
    expect(firstChild(root).testID).toBe('hooks-root');
    expect(firstChild(root).children[0].text).toBe('total:5');
    expect(firstChild(root).children[1].text).toBe('ext:10');

    flushSync(() => {
      dispatchFn!({ type: 'inc', by: 7 });
    });
    expect(firstChild(root).children[0].text).toBe('total:12');
    expect(renderCountRefValue).toBe(2);

    flushSync(() => {
      externalStore.setValue(99);
    });
    expect(firstChild(root).children[1].text).toBe('ext:99');
    expect(renderCountRefValue).toBe(3);

    flushSync(() => {
      dispatchFn!({ type: 'reset' });
    });
    expect(firstChild(root).children[0].text).toBe('total:0');

    root.unmount();
    // useSyncExternalStore must unsubscribe on unmount
    expect(listeners.size).toBe(0);
  });

  test('keyed list reconciliation handles insert, reorder (preserving layer identity), and remove', () => {
    let setItems: ((items: Array<{ id: string; label: string }>) => void) | null = null;

    function ListApp() {
      const [items, _setItems] = useState([
        { id: 'a', label: 'Alpha' },
        { id: 'b', label: 'Beta' },
        { id: 'c', label: 'Gamma' },
      ]);
      setItems = _setItems;

      return h(
        'View',
        { testID: 'list-container' },
        items.map((item) =>
          h('Text', { key: item.id, testID: `item-${item.id}` }, item.label)
        )
      );
    }

    const root = createOpenPeachRoot();
    root.render(h(ListApp));

    let container = firstChild(root);
    expect(container.children.map((c) => c.testID)).toEqual([
      'item-a',
      'item-b',
      'item-c',
    ]);
    const keyA = container.children[0].key;
    const keyB = container.children[1].key;
    const keyC = container.children[2].key;

    // Insert at start and middle
    flushSync(() => {
      setItems!([
        { id: 'z', label: 'Zero' },
        { id: 'a', label: 'Alpha' },
        { id: 'm', label: 'Middle' },
        { id: 'b', label: 'Beta' },
        { id: 'c', label: 'Gamma' },
      ]);
    });
    container = firstChild(root);
    expect(container.children.map((c) => c.testID)).toEqual([
      'item-z',
      'item-a',
      'item-m',
      'item-b',
      'item-c',
    ]);
    expect(container.children[1].key).toBe(keyA);
    expect(container.children[3].key).toBe(keyB);
    expect(container.children[4].key).toBe(keyC);

    // Reorder (reverse subset) — must not duplicate nodes and must preserve layer identity
    flushSync(() => {
      setItems!([
        { id: 'c', label: 'Gamma-2' },
        { id: 'b', label: 'Beta' },
        { id: 'a', label: 'Alpha' },
      ]);
    });
    container = firstChild(root);
    expect(container.children.length).toBe(3);
    expect(container.children.map((c) => c.testID)).toEqual([
      'item-c',
      'item-b',
      'item-a',
    ]);
    expect(container.children[0].key).toBe(keyC);
    expect(container.children[0].text).toBe('Gamma-2');
    expect(container.children[1].key).toBe(keyB);
    expect(container.children[2].key).toBe(keyA);

    // Remove all except middle
    flushSync(() => {
      setItems!([{ id: 'b', label: 'OnlyBeta' }]);
    });
    container = firstChild(root);
    expect(container.children.length).toBe(1);
    expect(container.children[0].key).toBe(keyB);
    expect(container.children[0].text).toBe('OnlyBeta');

    root.unmount();
  });

  test('ErrorBoundary catches child render throw without corrupting root container state', () => {
    const caughtErrors: string[] = [];
    let triggerCrash: ((crash: boolean) => void) | null = null;
    let resetBoundary: (() => void) | null = null;

    class Boundary extends Component<
      { children?: ReactNode },
      { hasError: boolean; message: string }
    > {
      constructor(props: { children?: ReactNode }) {
        super(props);
        this.state = { hasError: false, message: '' };
        resetBoundary = () => this.setState({ hasError: false, message: '' });
      }
      static getDerivedStateFromError(error: Error) {
        return { hasError: true, message: error.message };
      }
      componentDidCatch(error: Error, _info: ErrorInfo) {
        caughtErrors.push(error.message);
      }
      render() {
        if (this.state.hasError) {
          return h('Text', { testID: 'error-fallback' }, `Caught: ${this.state.message}`);
        }
        return this.props.children;
      }
    }

    function RiskyChild({ shouldThrow }: { shouldThrow: boolean }) {
      if (shouldThrow) {
        throw new Error('boom-from-child');
      }
      return h('Text', { testID: 'healthy-child' }, 'All good');
    }

    function App() {
      const [crash, setCrash] = useState(false);
      triggerCrash = setCrash;
      return h(
        'View',
        { testID: 'app-shell' },
        h('Text', { testID: 'sibling-header' }, 'Header'),
        h(Boundary, null, h(RiskyChild, { shouldThrow: crash }))
      );
    }

    const root = createOpenPeachRoot({
      onCaughtError: () => {
        // Silence expected caught error in test
      },
    });
    root.render(h(App));

    const tree1 = firstChild(root);
    expect(tree1.testID).toBe('app-shell');
    expect(tree1.children.map((c) => c.testID)).toEqual([
      'sibling-header',
      'healthy-child',
    ]);

    // Trigger throw inside RiskyChild
    flushSync(() => {
      triggerCrash!(true);
    });

    const tree2 = firstChild(root);
    expect(tree2.testID).toBe('app-shell');
    expect(tree2.children.length).toBe(2);
    expect(tree2.children[0].testID).toBe('sibling-header');
    expect(tree2.children[0].text).toBe('Header');
    expect(tree2.children[1].testID).toBe('error-fallback');
    expect(tree2.children[1].text).toBe('Caught: boom-from-child');
    expect(caughtErrors).toEqual(['boom-from-child']);

    // Recover cleanly
    flushSync(() => {
      triggerCrash!(false);
      resetBoundary!();
    });
    const tree3 = firstChild(root);
    expect(tree3.children.map((c) => c.testID)).toEqual([
      'sibling-header',
      'healthy-child',
    ]);

    root.unmount();
  });

  test('multi-part Text updates, prop removal, and @openpeach/core layout + hitTest integration', () => {
    let setStateFn: ((s: { n: number; active: boolean }) => void) | null = null;
    let presses = 0;

    function InteractiveCard() {
      const [state, setState] = useState({ n: 1, active: true });
      setStateFn = setState;

      return h(
        'View',
        { testID: 'card', style: { padding: 16, width: 200, height: 100 } },
        h('Text', { testID: 'multi-text' }, 'Items: ', state.n, ' pcs'),
        h(
          'Button',
          {
            testID: state.active ? 'action-btn' : undefined,
            onPress: state.active ? () => { presses += 1; } : undefined,
            style: state.active
              ? { backgroundColor: '#007AFF', height: 40 }
              : { height: 40 },
          },
          h('Text', null, 'Tap')
        )
      );
    }

    const root = createOpenPeachRoot();
    const surface = root.render(h(InteractiveCard))!;
    const card = firstChild(root);

    expect(card.children[0].type).toBe('Text');
    expect(card.children[0].text).toBe('Items: 1 pcs');
    expect(card.children[1].testID).toBe('action-btn');
    expect(['#007AFF', 'rgba(0, 122, 255, 1)']).toContain(card.children[1].style.backgroundColor ?? '');

    // Integrate directly with @openpeach/core layout + findByTestId + hitTest
    const laidOut = computeLayout(surface, { x: 0, y: 0, width: 393, height: 852 });
    const foundText = findByTestId(laidOut, 'multi-text');
    expect(foundText).not.toBeNull();
    if (!foundText) throw new Error('foundText not found');
    expect(foundText.text).toBe('Items: 1 pcs');
    const foundBtn = findByTestId(laidOut, 'action-btn');
    expect(foundBtn).not.toBeNull();
    if (!foundBtn) throw new Error('foundBtn not found');
    const hit = hitTest(
      laidOut,
      foundBtn.modelRect.x + 5,
      foundBtn.modelRect.y + 5
    );
    expect(hit?.testID).toBe('action-btn');
    hit?.onPress?.();
    expect(presses).toBe(1);

    // Update multi-part text and remove stale props
    flushSync(() => {
      setStateFn!({ n: 9, active: false });
    });
    const updatedCard = firstChild(root);
    expect(updatedCard.children[0].text).toBe('Items: 9 pcs');
    expect(updatedCard.children[1].testID).toBeUndefined();
    expect(updatedCard.children[1].onPress).toBeUndefined();
    expect(updatedCard.children[1].style.backgroundColor).toBeUndefined();

    root.unmount();
  });

  test('adversarial: malformed_input (null/boolean/text roots, unmounted render guard, idempotent unmount)', () => {
    expect(renderToSceneTree(null)).toBeNull();
    expect(renderToSceneTree(false)).toBeNull();
    expect(renderToSceneTree(undefined)).toBeNull();

    const textRoot = renderToSceneTree('bare-text');
    expect(textRoot).not.toBeNull();
    const textLeaf = textRoot!.type === 'Text' ? textRoot! : textRoot!.children[0];
    expect(textLeaf?.type).toBe('Text');
    expect(textLeaf?.text).toBe('bare-text');

    const root = createOpenPeachRoot();
    root.render(h('View', { testID: 'v' }, null, false, undefined, 'ok'));
    const tree = firstChild(root);
    expect(tree.children.length).toBe(1);
    expect(tree.children[0].type).toBe('Text');
    expect(tree.children[0].text).toBe('ok');

    root.unmount();
    expect(root.isUnmounted()).toBe(true);
    // Double unmount is safe & idempotent
    expect(() => root.unmount()).not.toThrow();
    // Rendering into an unmounted root throws explicitly
    expect(() => root.render(h('View'))).toThrow(/unmounted/i);
  });

  test('adversarial: stale_state (stale setState after unmount does not mutate detached root or fire onCommit)', () => {
    let staleSetCount: ((n: number) => void) | null = null;
    let cleanedUp = false;
    let commitCount = 0;

    function StaleProbe() {
      const [count, setCount] = useState(0);
      staleSetCount = setCount;
      useEffect(() => {
        return () => {
          cleanedUp = true;
        };
      }, []);
      return h('Text', { testID: 'stale-text' }, String(count));
    }

    const root = createOpenPeachRoot({
      onCommit: () => {
        commitCount += 1;
      },
    });
    root.render(h(StaleProbe));
    expect(commitCount).toBe(1);
    expect(cleanedUp).toBe(false);

    root.unmount();
    expect(cleanedUp).toBe(true);
    expect(root.getSceneTree()).toBeNull();
    const commitsAfterUnmount = commitCount;

    // Invoking stale setState after unmount must NOT resurrect tree or trigger onCommit
    flushSync(() => {
      staleSetCount!(123);
    });
    expect(root.getSceneTree()).toBeNull();
    expect(root.getChildren().length).toBe(0);
    expect(commitCount).toBe(commitsAfterUnmount);
  });

  test('container-level insertInContainerBefore, text content transitions, and cascading useEffect setState', () => {
    let setOrder: ((ids: string[]) => void) | null = null;

    function FragmentList() {
      const [ids, _setIds] = useState(['k1', 'k2']);
      setOrder = _setIds;
      return h(
        React.Fragment,
        null,
        ids.map((id) => h('Text', { key: id, testID: `root-${id}` }, id))
      );
    }

    const root = createOpenPeachRoot();
    root.render(h(FragmentList));
    expect(root.getChildren().map((c) => c.testID)).toEqual(['root-k1', 'root-k2']);
    const firstK1Key = root.getChildren()[0].key;
    const firstK2Key = root.getChildren()[1].key;

    // Insert before existing container child + reorder at root container level
    flushSync(() => {
      setOrder!(['k0', 'k2', 'k1']);
    });
    const children = root.getChildren();
    expect(children.map((c) => c.testID)).toEqual(['root-k0', 'root-k2', 'root-k1']);
    expect(children[1].key).toBe(firstK2Key);
    expect(children[2].key).toBe(firstK1Key);
    // Multi-child root wraps cleanly in a Fabric surface View SceneNode
    const wrapped = root.getSceneTree()!;
    expect(wrapped.type).toBe('View');
    expect(wrapped.children.length).toBe(3);
    root.unmount();

    // Text content transition: single string -> multi-child -> empty
    let setMode: ((m: 'single' | 'multi' | 'empty') => void) | null = null;
    function TextTransition() {
      const [mode, _setMode] = useState<'single' | 'multi' | 'empty'>('single');
      setMode = _setMode;
      if (mode === 'single') return h('Text', { testID: 't' }, 'solo');
      if (mode === 'multi') return h('Text', { testID: 't' }, 'part-', 2);
      return h('Text', { testID: 't' });
    }

    const tRoot = createOpenPeachRoot();
    tRoot.render(h(TextTransition));
    expect(firstChild(tRoot).text).toBe('solo');
    expect(firstChild(tRoot).children.length).toBe(0);

    flushSync(() => setMode!('multi'));
    expect(firstChild(tRoot).text).toBe('part-2');

    flushSync(() => setMode!('empty'));
    expect(firstChild(tRoot).text ?? '').toBe('');
    tRoot.unmount();

    // Cascading useEffect -> setState drained synchronously on initial render
    function CascadingEffect() {
      const [status, setStatus] = useState('pending');
      useEffect(() => {
        setStatus('ready');
      }, []);
      return h('Text', { testID: 'cascade' }, status);
    }

    const cRoot = createOpenPeachRoot();
    cRoot.render(h(CascadingEffect));
    expect(firstChild(cRoot).text).toBe('ready');
    cRoot.unmount();
  });

  test('borderRadius preserves CALayer cornerCurve semantics (RCTView)', () => {
    const tree = renderToSceneTree(
      h(
        'View',
        { testID: 'root' },
        h('View', { testID: 'default', style: { width: 80, height: 40, borderRadius: 12 } }),
        h('View', { testID: 'continuous', style: { width: 80, height: 40, borderRadius: 12, borderCurve: 'continuous' } }),
        h('View', { testID: 'square', style: { width: 80, height: 40, borderCurve: 'continuous' } })
      )
    );
    if (!tree) throw new Error('empty tree');
    const styleOf = (id: string) => (findByTestId(computeLayout(tree, { x: 0, y: 0, width: 200, height: 200 }), id)?.style ?? {}) as Record<string, unknown>;
    expect(['circular', 'continuous']).toContain(String(styleOf('default').cornerCurve ?? ''));
    expect(styleOf('continuous').cornerCurve).toBe('continuous');
    expect(styleOf('continuous').borderCurve).toBeUndefined();
    expect(styleOf('square').borderRadius).toBeUndefined();
  });
});
