/** Content security policies of the pages in an app's web views. */

const DIRECTIVES_WITH_DEFAULT = ['img-src', 'media-src', 'font-src', 'connect-src', 'object-src'];
/** What a `<meta>` may not carry (CSP Level 3, section 3.3); a `sandbox` becomes the frame's attribute. */
const NOT_IN_META = new Set(['sandbox', 'frame-ancestors', 'report-uri', 'report-to']);
const SCRIPT_AND_STYLE = /^(?:default-src|(?:script|style|worker)-src(?:-elem|-attr)?|require-trusted-types-for|trusted-types)$/;

export interface PagePolicyOptions {
  /** Address of the page the policy is for. */
  url: string;
  /** Schemes the app answers. */
  schemes: readonly string[];
  /** Hashes of the page's inline scripts whose text was changed: old source expression to new one. */
  hashes?: ReadonlyMap<string, string>;
}

function parse(policy: string): Map<string, string[]> {
  const directives = new Map<string, string[]>();
  for (const part of policy.split(';')) {
    const [name = '', ...values] = part.trim().split(/\s+/);
    // The first of two directives with one name counts.
    if (name && !directives.has(name.toLowerCase())) directives.set(name.toLowerCase(), values);
  }
  return directives;
}

/** The `sandbox` tokens of a policy, or null when it has no such directive. */
export function policySandbox(policy: string): string[] | null {
  for (const one of policy.split(',')) {
    const tokens = parse(one).get('sandbox');
    if (tokens) return tokens;
  }
  return null;
}

/**
 * A page's policy as its frame has to have it. What the app serves reaches the frame as `data:` and
 * `blob:` addresses, so these go where the policy admits the app. Scripts may use `eval`, because the
 * app's own `evaluateJavaScript` needs it; WebKit runs that past the policy.
 *
 * A frame inside the page inherits the page's policy, since its address is `about:srcdoc` too. A page
 * that may hold frames of the app therefore keeps only the parts that say what is loaded: its rules for
 * scripts and styles would stop the frames' own.
 */
export function pagePolicy(policy: string, options: PagePolicyOptions): string {
  const page = new URL(options.url);
  const isOfApp = options.schemes.includes(page.protocol.slice(0, -1));
  const admitsApp = (values: readonly string[]) =>
    values.some((value) =>
      value === "'self'" ? isOfApp : options.schemes.some((scheme) => value.toLowerCase().startsWith(`${scheme}:`))
    );
  const adapt = (values: readonly string[]): string[] => {
    const adapted = values
      .filter((value) => value !== "'self'" || page.origin !== 'null')
      .map((value) => (value === "'self'" ? page.origin : (options.hashes?.get(value) ?? value)));
    if (admitsApp(values)) return [...adapted, 'data:', 'blob:'];
    return adapted.length > 0 ? adapted : ["'none'"];
  };

  return policy
    .split(',')
    .map((one) => {
      const directives = parse(one);
      const fallback = directives.get('default-src');
      const frames = directives.get('frame-src') ?? directives.get('child-src') ?? fallback;
      const holdsFrames = frames !== undefined && admitsApp(frames);
      if (fallback) for (const name of DIRECTIVES_WITH_DEFAULT) if (!directives.has(name)) directives.set(name, fallback);
      const scripts = directives.get('script-src') ?? fallback;
      if (scripts) directives.set('script-src', [...scripts.filter((value) => value !== "'none'"), "'unsafe-eval'"]);
      return [...directives]
        .filter(([name]) => !NOT_IN_META.has(name) && !(holdsFrames && SCRIPT_AND_STYLE.test(name)))
        .map(([name, values]) => [name, ...(/-src(?:-|$)/.test(name) ? adapt(values) : values)].join(' '))
        .join('; ');
    })
    .filter((one) => one !== '')
    .join(', ');
}

/**
 * What any page of a web view may load, its own policy aside. `network` is false for a web view whose
 * traffic the app sends through a proxy, which a frame cannot do. Plain `http:` stays out, as App
 * Transport Security has it (`NSAllowsArbitraryLoads` defaults to NO), and with it the server OpenPeach
 * itself runs on.
 */
export function framePolicy(network: boolean): string {
  return `default-src 'unsafe-inline' 'unsafe-eval' data: blob:${network ? ' https: wss:' : ''}; form-action 'none'`;
}

/**
 * What the frame around a page may be navigated to. A page can always send its own frame elsewhere, past
 * the navigation the host decides about; the frame around it is where the browser lets that be held in.
 * `site` is a page the browser loads itself, whose redirects this holds in too.
 */
export function guardPolicy(network: boolean, site?: string): string {
  return `frame-src data: blob:${network ? ' https:' : ''}${site ? ` ${new URL(site).origin}` : ''}`;
}
