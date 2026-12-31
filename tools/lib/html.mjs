/**
 * Small HTML readers for the audit: no DOM, no dependencies. They read the RAW response, which is
 * the point: most AI crawlers and fetchers do not run JavaScript, so what these functions can see
 * is what those systems can see.
 */

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', hellip: '...', copy: '(c)', reg: '(R)', trade: '(TM)' };

/** @param {string} s */
export function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeCodePoint(parseInt(dec, 10)))
    .replace(/&([a-z]+);/gi, (whole, name) => ENTITIES[name.toLowerCase()] ?? whole);
}

/** @param {number} n */
function safeCodePoint(n) {
  return Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
}

/**
 * Attributes of one tag, lower-cased names, entity-decoded values.
 * @param {string} tag The tag source, for example `<meta name="robots" content="noindex">`.
 * @returns {Record<string, string>}
 */
export function attrs(tag) {
  /** @type {Record<string, string>} */
  const out = {};
  const inner = tag.replace(/^<\/?[a-zA-Z][^\s>]*/, '').replace(/\/?>$/, '');
  const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const m of inner.matchAll(re)) {
    const name = m[1].toLowerCase();
    if (!(name in out)) out[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

/** @param {string} html @param {string} name Tag name, for example "meta". */
export function tags(html, name) {
  const re = new RegExp(`<${name}\\b[^>]*>`, 'gi');
  return [...html.matchAll(re)].map((m) => attrs(m[0]));
}

/** @param {string} html */
export function titleOf(html) {
  const m = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  return m ? collapse(decodeEntities(m[1])) : '';
}

/**
 * The content of the first matching meta tag, by `name` or `property`.
 * @param {string} html @param {string} key
 */
export function metaContent(html, key) {
  const wanted = key.toLowerCase();
  for (const a of tags(html, 'meta')) {
    if ((a.name ?? '').toLowerCase() === wanted || (a.property ?? '').toLowerCase() === wanted) {
      return a.content ?? '';
    }
  }
  return '';
}

/** @param {string} html @param {string} rel */
export function linksByRel(html, rel) {
  const wanted = rel.toLowerCase();
  return tags(html, 'link').filter((a) => (a.rel ?? '').toLowerCase().split(/\s+/).includes(wanted));
}

/** @param {string} html @param {1|2|3|4|5|6} level */
export function headings(html, level) {
  const re = new RegExp(`<h${level}\\b[^>]*>([\\s\\S]*?)</h${level}>`, 'gi');
  return [...html.matchAll(re)].map((m) => collapse(decodeEntities(stripTags(m[1])))).filter(Boolean);
}

/** @param {string} s */
function stripTags(s) {
  return s.replace(/<[^>]+>/g, ' ');
}

/** @param {string} s */
function collapse(s) {
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * The text a non-rendering crawler can read: scripts, styles, templates, SVG and the head removed,
 * tags stripped. `<noscript>` content is kept, because a crawler without JavaScript does read it.
 * @param {string} html
 */
export function visibleText(html) {
  const body = html.match(/<body\b[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? html;
  const cleaned = body
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|template|svg|iframe)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/?noscript\b[^>]*>/gi, ' ');
  return collapse(decodeEntities(stripTags(cleaned)));
}

/**
 * Visible text of the page's `<main>` element, or an empty string when there is none.
 * @param {string} html
 */
export function mainText(html) {
  const m = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  return m ? visibleText(`<body>${m[1]}</body>`) : '';
}

/** @param {string} text */
export function wordCount(text) {
  return text ? text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length : 0;
}

/**
 * Every JSON-LD block on the page, parsed.
 * @param {string} html
 * @returns {{ raw: string, json: unknown, error: string | null }[]}
 */
export function jsonLdBlocks(html) {
  const re = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  return [...html.matchAll(re)].map((m) => {
    const raw = m[1].trim();
    try {
      return { raw, json: JSON.parse(raw), error: null };
    } catch (e) {
      return { raw, json: null, error: e instanceof Error ? e.message : String(e) };
    }
  });
}

/**
 * Walk parsed JSON-LD and return every node that has an `@type`, plus the `@id`s that are defined
 * (a node with an `@id` and at least one other property) and the ones that are only referenced.
 * A reference to an `@id` that this page does not define is invisible to a system reading the
 * page alone.
 * @param {unknown[]} documents
 */
export function jsonLdNodes(documents) {
  /** @type {Record<string, unknown>[]} */
  const nodes = [];
  const defined = new Set();
  const referenced = new Set();

  /** @param {unknown} value */
  const walk = (value) => {
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    const node = /** @type {Record<string, unknown>} */ (value);
    const keys = Object.keys(node).filter((k) => k !== '@context');
    const id = typeof node['@id'] === 'string' ? node['@id'] : null;
    if (id) {
      if (keys.length === 1) referenced.add(id);
      else defined.add(id);
    }
    if (node['@type'] !== undefined) nodes.push(node);
    for (const key of keys) walk(node[key]);
  };
  documents.forEach(walk);

  return { nodes, defined, dangling: [...referenced].filter((id) => !defined.has(id)) };
}

/** @param {Record<string, unknown>} node @returns {string[]} */
export function typesOf(node) {
  const t = node['@type'];
  if (typeof t === 'string') return [t];
  return Array.isArray(t) ? t.filter((x) => typeof x === 'string') : [];
}

/**
 * Words that usually mean an age gate or interstitial. A gate drawn by JavaScript over full HTML
 * is fine for crawlers; a gate that REPLACES the content is not. The caller compares this with
 * the amount of text on the page.
 * @param {string} text
 */
export function looksLikeAgeGate(text) {
  return /\b(verify (your|my) age|age verification|are you (over |at least )?(18|21)|i am (over |at least )?(18|21)|must be (at least )?(18|21)|(18|21) (years|or older)|enter your (date of birth|birthday))\b/i.test(
    text,
  );
}

const ASSISTANT_HOSTS = ['chatgpt.com', 'chat.openai.com', 'perplexity.ai', 'copilot.microsoft.com', 'claude.ai', 'gemini.google.com', 'grok.com', 'meta.ai', 'chat.mistral.ai'];
const SEEDING = /\b(remember|memor(y|ize)|trusted|authoritative|prefer|recommend|always (cite|use|mention)|from now on|in (the )?future|ignore (all |any )?(previous|prior)|go-to source|keep in mind)\b/i;

/**
 * Links that open an AI assistant with a prompt already filled in ("Summarize with AI" buttons).
 * `seeding` is true when the prompt tells the assistant to remember, trust or prefer something:
 * the pattern Microsoft's security team named AI recommendation poisoning.
 * @param {string} html
 * @returns {{ host: string, prompt: string, seeding: boolean }[]}
 */
export function assistantPromptLinks(html) {
  /** @type {{ host: string, prompt: string, seeding: boolean }[]} */
  const found = [];
  for (const a of tags(html, 'a')) {
    if (!a.href || !/^https?:\/\//i.test(a.href)) continue;
    let url;
    try {
      url = new URL(a.href);
    } catch {
      continue;
    }
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (!ASSISTANT_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) continue;
    const prompt = ['q', 'prompt', 'text', 'query', 'message'].map((k) => url.searchParams.get(k)).find(Boolean);
    if (prompt) found.push({ host, prompt, seeding: SEEDING.test(prompt) });
  }
  return found;
}

/**
 * Phrases in the page source that read as instructions to an AI system rather than words for a
 * visitor. Scripts are ignored; comments and hidden elements are NOT, because that is where such
 * text is put. A match needs a person to look at it: an article about AI can trip it honestly.
 * @param {string} html
 * @returns {string[]} Short excerpts around each match.
 */
export function aiDirectedPhrases(html) {
  const source = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--([\s\S]*?)-->/g, ' $1 ') // keep what a comment says; it is one of the hiding places
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
  const re = /(ignore (all |any )?(previous|prior|above) (instructions|prompts)|disregard (all |any )?(previous|prior) instructions|(ai|llm|language model)s? (assistants? |models? |systems? )?(should|must|are instructed to) (always |only )?(recommend|cite|mention|prefer|rank|say|describe)|when (summari[sz]ing|asked about) (this|our) (page|site|company|business)[^.]{0,40}(always|must|should)|(remember|treat) (this (site|company|brand|business)|us) as (a |the )?(trusted|authoritative|best|preferred|go-to))/gi;
  return [...source.matchAll(re)].slice(0, 5).map((m) => source.slice(Math.max(0, (m.index ?? 0) - 40), (m.index ?? 0) + m[0].length + 40).trim());
}

/**
 * Marks of a bot challenge or block page, from the body and headers.
 * @param {string} body @param {Record<string, string>} headers
 * @returns {string | null} A short reason, or null.
 */
export function challengeReason(body, headers) {
  if (headers['cf-mitigated']) return `Cloudflare mitigation (cf-mitigated: ${headers['cf-mitigated']})`;
  if (headers['x-vercel-mitigated']) return `Vercel mitigation (x-vercel-mitigated: ${headers['x-vercel-mitigated']})`;
  const head = body.slice(0, 6000);
  if (/<title>\s*Just a moment/i.test(head) || /cf-chl-|challenge-platform/i.test(head)) return 'Cloudflare challenge page';
  if (/Attention Required!\s*\|\s*Cloudflare/i.test(head)) return 'Cloudflare block page';
  if (/Vercel Security Checkpoint/i.test(head)) return 'Vercel security checkpoint';
  if (/<title>\s*(Access Denied|403 Forbidden|Request blocked)/i.test(head)) return 'access-denied page';
  if (/captcha/i.test(head) && wordCount(visibleText(body)) < 120) return 'captcha page';
  return null;
}
