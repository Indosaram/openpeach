/** WebKit content rule lists (the JSON `WKContentRuleListStore` compiles), for what the host loads for a page. */

interface Rule {
  trigger: {
    'url-filter': string;
    'url-filter-is-case-sensitive'?: boolean;
    'if-domain'?: string[];
    'unless-domain'?: string[];
    'resource-type'?: string[];
    'load-type'?: string[];
  };
  action: { type: string; selector?: string };
}

type RuleList = { rule: Rule; filter: RegExp }[];

export interface RuledLoad {
  url: string;
  /** Address of the main page. */
  page: string;
  /** A WebKit resource type, such as `document`, `image` or `fetch`. */
  type: string;
}

/** An address of the network that no rule has a reason to name. */
const ANY_ADDRESS = 'https://any-host.example/';

export class ContentRules {
  private readonly lists: RuleList[];

  /** `lists` are rule lists as the app wrote them; the app's `WKContentRuleListStore` has checked them. */
  constructor(lists: readonly string[]) {
    this.lists = lists.map((list) =>
      (JSON.parse(list) as Rule[]).map((rule) => ({
        rule,
        filter: new RegExp(rule.trigger['url-filter'], rule.trigger['url-filter-is-case-sensitive'] ? '' : 'i'),
      }))
    );
  }

  blocks(load: RuledLoad): boolean {
    return this.lists.some((list) => heldActions(list, load).some(({ type }) => type === 'block'));
  }

  /** False when the lists close the network as a whole, which a policy can then do for the frame. */
  get opensNetwork(): boolean {
    return !this.blocks({ url: ANY_ADDRESS, page: ANY_ADDRESS, type: 'image' });
  }

  /** Selectors of what the page must not show. */
  hidden(page: string): string[] {
    return this.lists
      .flatMap((list) => heldActions(list, { url: page, page, type: 'document' }))
      .flatMap(({ type, selector }) => (type === 'css-display-none' && selector ? [selector] : []));
  }
}

/** The actions that hold after the whole list; `ignore-previous-rules` drops those before it. */
function heldActions(list: RuleList, load: RuledLoad): Rule['action'][] {
  let held: Rule['action'][] = [];
  for (const { rule, filter } of list) {
    if (!filter.test(load.url) || !applies(rule, load)) continue;
    if (rule.action.type === 'ignore-previous-rules') held = [];
    else held.push(rule.action);
  }
  return held;
}

function applies({ trigger }: Rule, load: RuledLoad): boolean {
  const page = new URL(load.page);
  const isOn = (domain: string) =>
    domain.startsWith('*') ? `.${page.hostname}`.endsWith(`.${domain.slice(1)}`) : page.hostname === domain;
  if (trigger['resource-type'] && !trigger['resource-type'].includes(load.type)) return false;
  if (trigger['if-domain'] && !trigger['if-domain'].some(isOn)) return false;
  if (trigger['unless-domain']?.some(isOn)) return false;
  if (!trigger['load-type']) return true;
  const url = new URL(load.url);
  return trigger['load-type'].includes(url.protocol === page.protocol && url.host === page.host ? 'first-party' : 'third-party');
}
