/**
 * robots.txt parsing and matching, following RFC 9309 the way Google's open-source parser applies
 * it:
 *
 * - Consecutive `User-agent` lines form one group. Only an `Allow` or `Disallow` line closes the
 *   list of agents; `Sitemap`, `Crawl-delay`, `Content-Signal` and unknown lines do not.
 * - A crawler obeys every group that names its product token (their rules are merged). If no
 *   group names it, it obeys the `*` groups. If there are none, everything is allowed.
 * - Among the rules that match a path, the longest pattern wins, and `Allow` wins a tie.
 * - `*` matches any run of characters and a trailing `$` anchors the end of the path.
 *
 * No dependencies. Used by ai-audit.mjs and covered by robots.test.mjs.
 */

/**
 * @typedef {{ type: 'allow' | 'disallow', path: string, line: number }} Rule
 * @typedef {{ agents: string[], rules: Rule[] }} Group
 * @typedef {{ key: string, value: string, agents: string[], line: number }} OtherDirective
 * @typedef {{ groups: Group[], sitemaps: string[], other: OtherDirective[] }} Robots
 */

/**
 * Parse robots.txt text into groups, sitemap URLs and every other directive (kept for reporting,
 * for example Cloudflare's `Content-Signal`).
 * @param {string} text
 * @returns {Robots}
 */
export function parseRobots(text) {
  /** @type {Group[]} */
  const groups = [];
  /** @type {string[]} */
  const sitemaps = [];
  /** @type {OtherDirective[]} */
  const other = [];
  /** @type {Group | null} */
  let current = null;
  let collectingAgents = false;

  const lines = text.split(/\r\n|\r|\n/);
  lines.forEach((raw, index) => {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) return;
    const colon = line.indexOf(':');
    if (colon < 0) return;
    // trim() treats a byte-order mark as white space, so a BOM before the first directive is harmless.
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === 'user-agent') {
      if (!current || !collectingAgents) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      collectingAgents = true;
      return;
    }
    if (key === 'allow' || key === 'disallow') {
      if (current) current.rules.push({ type: key, path: value, line: index + 1 });
      collectingAgents = false;
      return;
    }
    if (key === 'sitemap') {
      if (value) sitemaps.push(value);
      return;
    }
    other.push({ key, value, agents: current ? [...current.agents] : [], line: index + 1 });
  });

  return { groups, sitemaps, other };
}

/**
 * The rules a crawler with this product token must obey.
 * @param {Robots} robots
 * @param {string} token Product token, for example "GPTBot".
 * @returns {{ source: 'named' | 'wildcard' | 'none', rules: Rule[] }}
 */
export function rulesFor(robots, token) {
  const wanted = token.toLowerCase();
  const named = robots.groups.filter((g) => g.agents.includes(wanted));
  if (named.length > 0) return { source: 'named', rules: named.flatMap((g) => g.rules) };
  const wildcard = robots.groups.filter((g) => g.agents.includes('*'));
  if (wildcard.length > 0) return { source: 'wildcard', rules: wildcard.flatMap((g) => g.rules) };
  return { source: 'none', rules: [] };
}

/** @param {string} pattern */
function patternToRegex(pattern) {
  let body = pattern;
  let anchored = false;
  if (body.endsWith('$')) {
    anchored = true;
    body = body.slice(0, -1);
  }
  const escaped = body
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${escaped}${anchored ? '$' : ''}`);
}

/**
 * Whether a crawler may fetch a path.
 * @param {Robots} robots
 * @param {string} token Product token, for example "OAI-SearchBot".
 * @param {string} [path] Path with any query string; defaults to the root.
 * @returns {{ allowed: boolean, source: 'named' | 'wildcard' | 'none', rule: Rule | null }}
 */
export function isAllowed(robots, token, path = '/') {
  const { source, rules } = rulesFor(robots, token);
  /** @type {Rule | null} */
  let best = null;
  for (const rule of rules) {
    if (rule.path === '') continue; // "Disallow:" with no path allows everything
    if (!patternToRegex(rule.path).test(path)) continue;
    if (
      best === null ||
      rule.path.length > best.path.length ||
      (rule.path.length === best.path.length && rule.type === 'allow' && best.type === 'disallow')
    ) {
      best = rule;
    }
  }
  return { allowed: best === null || best.type === 'allow', source, rule: best };
}
