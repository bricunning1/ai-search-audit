#!/usr/bin/env node
/**
 * AI-search TECHNICAL readiness audit for one website. No browser, no API keys, no dependencies.
 *
 * It answers one question: can AI search crawlers and fetchers reach this site, read it without
 * running JavaScript, and find machine-readable facts on it? It does NOT measure whether any
 * assistant actually mentions or recommends the business: only asking the assistants shows that.
 *
 *   node tools/ai-audit.mjs https://example.com --out <folder> [--pages 6] [--pace 1000] [--no-probe] [--no-cc]
 *
 * --out      where report.md and data.json go. Default: ./ai-audit-out/<host>-<date>.
 * --pages    how many pages to read (the homepage plus a spread from the sitemap). Default 6.
 * --pace     milliseconds between requests. Default 1000. Do not lower it on someone else's site.
 * --no-probe skip the per-bot User-Agent probes (robots.txt is still evaluated).
 * --no-cc    skip the Common Crawl lookup . The lookup sends the site's domain, and
 *            nothing else, to Common Crawl's public index.
 * --cc-index the index's address, for the tests' stand-in. Default https://index.commoncrawl.org.
 *
 * About 35 to 45 GET requests in all, two or three of them to Common Crawl's index at the same
 * pace.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localDate } from './lib/dates.mjs';
import { isAllowed, parseRobots, rulesFor } from './lib/robots.mjs';
import {
  aiDirectedPhrases,
  assistantPromptLinks,
  challengeReason,
  headings,
  jsonLdBlocks,
  jsonLdNodes,
  linksByRel,
  looksLikeAgeGate,
  mainText,
  metaContent,
  tags,
  titleOf,
  typesOf,
  visibleText,
  wordCount,
} from './lib/html.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------
const argv = process.argv.slice(2);
/** @param {string} name @param {string} fallback */
const option = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
// The site is the first address that is not an option's value (--cc-index takes one too).
const optionValues = new Set(['out', 'pages', 'pace', 'cc-index'].map((n) => argv.indexOf(`--${n}`)).filter((i) => i >= 0).map((i) => i + 1));
const target = argv.find((a, i) => /^https?:\/\//i.test(a) && !optionValues.has(i));
if (!target) {
  console.error('Usage: node tools/ai-audit.mjs https://example.com --out <folder> [--pages 6] [--pace 1000] [--no-probe] [--no-cc]');
  process.exit(2);
}
const START = new URL(target);
const ORIGIN = START.origin;
const HOST = START.host;
const TODAY = localDate();
const PAGES = Math.max(1, Number(option('pages', '6')) || 6);
const PACE = Math.max(250, Number(option('pace', '1000')) || 1000);
const PROBE = !argv.includes('--no-probe');
const CC = !argv.includes('--no-cc');
const CC_INDEX = option('cc-index', 'https://index.commoncrawl.org').replace(/\/+$/, '');
const OUT = resolve(option('out', join('ai-audit-out', `${HOST}-${TODAY}`)));
/** The version that ran the audit: a later version may add checks, so scores compare only with it named. */
const VERSION = (() => {
  try {
    return String(JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8')).version ?? 'unknown');
  } catch {
    return 'unknown';
  }
})();

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------
/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let requests = 0;

/**
 * One paced GET. Never throws: a network failure comes back as { ok: false }.
 * @param {string} url
 * @param {{ ua?: string, accept?: string, redirect?: 'follow' | 'manual', timeoutMs?: number }} [opts]
 */
async function get(url, opts = {}) {
  if (requests > 0) await sleep(PACE);
  requests += 1;
  const started = performance.now();
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': opts.ua ?? BROWSER_UA,
        Accept: opts.accept ?? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      redirect: opts.redirect ?? 'follow',
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20000),
    });
    const headerMs = Math.round(performance.now() - started);
    const buf = Buffer.from(await res.arrayBuffer());
    return {
      ok: true,
      status: res.status,
      url: res.url || url,
      headers: /** @type {Record<string, string>} */ (Object.fromEntries(res.headers)),
      bytes: buf.length,
      headerMs,
      ms: Math.round(performance.now() - started),
      text: buf.toString('utf8'),
    };
  } catch (e) {
    const err = /** @type {{ cause?: { code?: string }, name?: string }} */ (e);
    return { ok: false, status: 0, url, headers: {}, bytes: 0, headerMs: 0, ms: Math.round(performance.now() - started), text: '', error: err?.cause?.code || err?.name || String(e) };
  }
}

/** @type {{ key: string, status: 'pass' | 'warn' | 'fail' | 'info', weight: number, title: string, detail: string }[]} */
const checks = [];
/**
 * @param {string} key @param {'pass' | 'warn' | 'fail' | 'info'} status @param {number} weight
 * @param {string} title @param {string} detail
 */
function add(key, status, weight, title, detail) {
  checks.push({ key, status, weight, title, detail });
}

/** @param {string} a @param {string} b */
const sameUrl = (a, b) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');
/** @param {string} s */
const digits = (s) => s.replace(/\D/g, '');
/** @param {string} s @param {number} n */
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}...` : s);
/** @param {string} u @param {string} base */
const absolute = (u, base) => {
  try {
    return new URL(u, base).href;
  } catch {
    return u;
  }
};

/**
 * Every image address a page's markup declares, made absolute: each node's `image` and a
 * WebPage's `primaryImageOfPage`, as a URL or an ImageObject. Google's image guide names both,
 * with og:image, as the ways to state a page's preferred image (read 2026-12-22).
 * @param {Record<string, any>[]} nodes @param {string} base
 * @returns {string[]}
 */
function markupImages(nodes, base) {
  /** @param {unknown} value @returns {string[]} */
  const urls = (value) =>
    /** @type {unknown[]} */ ([])
      .concat(value ?? [])
      .flatMap((i) => (typeof i === 'string' ? [i] : i && typeof i === 'object' ? [/** @type {any} */ (i).url, /** @type {any} */ (i).contentUrl].filter((x) => typeof x === 'string') : []));
  return [...new Set(nodes.flatMap((n) => [...urls(n.image), ...urls(n.primaryImageOfPage)]).map((u) => absolute(u, base)))];
}

// ---------------------------------------------------------------------------------------------
// 1. Baseline: the homepage as a normal browser sees it (raw HTML, no JavaScript)
// ---------------------------------------------------------------------------------------------
console.log(`AI-search technical audit of ${ORIGIN} (${TODAY}); pace ${PACE} ms`);
const home = await get(START.href);
if (!home.ok || home.status >= 400) {
  console.error(`The homepage did not load for a normal browser User-Agent: ${home.ok ? `HTTP ${home.status}` : home.error}. Nothing else can be audited.`);
  process.exit(1);
}
const cdn = home.headers['cf-ray'] ? 'Cloudflare' : home.headers['x-vercel-id'] ? 'Vercel' : home.headers['x-amz-cf-id'] ? 'CloudFront' : home.headers['x-served-by']?.includes('cache-') ? 'Fastly' : (home.headers.server ?? 'unknown');
const hosting = [home.headers['cf-ray'] && 'Cloudflare', home.headers['x-vercel-id'] && 'Vercel'].filter(Boolean).join(' in front of ') || cdn;
add(
  'http.status-and-speed',
  home.headerMs > 5000 ? 'fail' : home.headerMs > 2000 || home.bytes > 1_500_000 ? 'warn' : 'pass',
  4,
  'Homepage answers quickly with a reasonable amount of HTML',
  `HTTP ${home.status}, first byte in ${home.headerMs} ms, ${Math.round(home.bytes / 1024)} KB of HTML, served through ${hosting}. Live fetchers work on short timeouts; slow or very large pages get dropped or cut off.`,
);

// ---------------------------------------------------------------------------------------------
// 2. robots.txt: is each AI crawler allowed?
// ---------------------------------------------------------------------------------------------
const botFile = JSON.parse(readFileSync(join(HERE, 'data', 'ai-bots.json'), 'utf8'));
/** @type {{ token: string, operator: string, purpose: string, ua?: string, docs?: string, note?: string }[]} */
const BOTS = botFile.bots;
const robotsRes = await get(`${ORIGIN}/robots.txt`, { accept: 'text/plain,*/*' });
const robotsIsText = robotsRes.ok && robotsRes.status === 200 && !/<html[\s>]/i.test(robotsRes.text.slice(0, 500));
const robots = parseRobots(robotsIsText ? robotsRes.text : '');
if (!robotsRes.ok || robotsRes.status >= 500 || robotsRes.status === 429) {
  add('robots.reachable', 'fail', 6, 'robots.txt is reachable', `robots.txt answered ${robotsRes.ok ? `HTTP ${robotsRes.status}` : robotsRes.error}. Google stops crawling a site for about 12 hours when robots.txt answers a server error or 429.`);
} else if (robotsRes.status === 404 || robotsRes.status === 410) {
  add('robots.reachable', 'warn', 6, 'robots.txt is reachable', `robots.txt answered HTTP ${robotsRes.status}. Crawlers read that as "everything allowed", but the site has no place to name its sitemap or set a crawler policy.`);
} else if (!robotsIsText) {
  add('robots.reachable', 'fail', 6, 'robots.txt is reachable', `robots.txt answered HTTP ${robotsRes.status} with an HTML page, not a robots file (a challenge page, a redirect to the homepage, or a soft 404).`);
} else {
  add('robots.reachable', 'pass', 6, 'robots.txt is reachable', `HTTP 200, ${robots.groups.length} group(s), ${robots.sitemaps.length} sitemap line(s).`);
}

const robotsRows = BOTS.map((bot) => ({ bot, verdict: isAllowed(robots, bot.token, START.pathname || '/') }));
const blockedVisibility = robotsRows.filter((r) => !r.verdict.allowed && ['search', 'user', 'classic-search'].includes(r.bot.purpose));
const blockedTraining = robotsRows.filter((r) => !r.verdict.allowed && r.bot.purpose === 'training');
const blockedTokens = robotsRows.filter((r) => !r.verdict.allowed && r.bot.purpose === 'control-token');
add(
  'robots.ai-search-allowed',
  blockedVisibility.length ? 'fail' : 'pass',
  10,
  'robots.txt lets every AI search crawler and live fetcher in',
  blockedVisibility.length
    ? `Blocked at the homepage path: ${blockedVisibility.map((r) => `${r.bot.token} (${r.bot.operator}, ${r.bot.purpose}; rule "${r.verdict.rule?.type}: ${r.verdict.rule?.path}" on line ${r.verdict.rule?.line})`).join('; ')}. Each of these removes the site from that company's AI answers.`
    : `All ${robotsRows.filter((r) => ['search', 'user', 'classic-search'].includes(r.bot.purpose)).length} search, live-fetch and classic-search crawlers in the tool's list are allowed.`,
);
add(
  'robots.ai-training-policy',
  'info',
  0,
  'Training-crawler policy (a business choice, not a fault)',
  `${blockedTraining.length ? `Refused: ${blockedTraining.map((r) => r.bot.token).join(', ')}.` : 'No training crawler is refused.'}${blockedTokens.length ? ` Control tokens switched off: ${blockedTokens.map((r) => r.bot.token).join(', ')}.` : ''} Confirm this is what the site's owner chose.`,
);
add(
  'robots.sitemap-declared',
  robots.sitemaps.length ? 'pass' : 'warn',
  2,
  'robots.txt names the sitemap',
  robots.sitemaps.length ? robots.sitemaps.join(', ') : 'No Sitemap line. Crawlers other than Google and Bing have no other way to learn where it is.',
);
const signals = robots.other.filter((o) => o.key === 'content-signal');
if (signals.length) {
  add('robots.content-signals', 'info', 0, 'Content-Signal lines are present', `${signals.map((s) => s.value).join(' | ')}. These are often added by Cloudflare's managed robots.txt: confirm they say what the site's owner decided (search=yes at least).`);
}
if (robotsIsText && /cloudflare/i.test(robotsRes.text)) {
  add('robots.cdn-managed', 'info', 0, 'The live robots.txt carries a block written by the CDN', 'The file served to crawlers mentions Cloudflare, so part of it is written by the CDN and not by the site\'s own code. Read the LIVE file, not the repository, and check the three AI policies (Search, Agent, Training) in the Cloudflare dashboard.');
}
// A crawler that has its own named group ignores the * group entirely, so every Disallow in the
// * group has to be repeated in the named group or that crawler may enter the private paths.
/** @param {string} pattern */
const concrete = (pattern) => pattern.replace(/\$$/, '').replace(/\*/g, 'x');
const wildcardBlocks = robots.groups.filter((g) => g.agents.includes('*')).flatMap((g) => g.rules).filter((r) => r.type === 'disallow' && r.path && !isAllowed(robots, 'a-crawler-with-no-group', concrete(r.path)).allowed);
const gaps = BOTS.filter((b) => rulesFor(robots, b.token).source === 'named')
  .map((b) => ({ token: b.token, open: [...new Set(wildcardBlocks.filter((r) => isAllowed(robots, b.token, concrete(r.path)).allowed).map((r) => r.path))] }))
  .filter((g) => g.open.length);
if (robots.groups.some((g) => !g.agents.includes('*'))) {
  add(
    'robots.named-group-gaps',
    gaps.length ? 'warn' : 'pass',
    2,
    'Named crawler groups repeat the private paths',
    gaps.length
      ? `${gaps.map((g) => `${g.token} may fetch ${g.open.join(', ')}`).join('; ')}. A crawler with its own group does not read the * group, so its group must repeat those Disallow lines. Simplest fix: delete the named groups that only say Allow and keep one * group.`
      : 'Every crawler with its own group is still kept out of the paths the * group disallows.',
  );
}

// ---------------------------------------------------------------------------------------------
// 3. Firewall / CDN: does the site answer each AI crawler's User-Agent the way it answers a browser?
// ---------------------------------------------------------------------------------------------
/** @type {{ token: string, operator: string, purpose: string, status: number, bytes: number, verdict: string, reason: string }[]} */
const probes = [];
if (PROBE) {
  for (const bot of BOTS.filter((b) => b.ua)) {
    const res = await get(START.href, { ua: bot.ua });
    let verdict = 'same';
    let reason = '';
    if (!res.ok) {
      verdict = 'blocked';
      reason = `no response (${res.error})`;
    } else {
      const challenge = challengeReason(res.text, res.headers);
      if (res.status >= 400) {
        verdict = 'blocked';
        reason = `HTTP ${res.status}${challenge ? `, ${challenge}` : ''}`;
      } else if (challenge) {
        verdict = 'blocked';
        reason = challenge;
      } else if (home.bytes > 4000 && res.bytes < home.bytes * 0.4) {
        verdict = 'different';
        reason = `much smaller page (${res.bytes} bytes against ${home.bytes})`;
      }
    }
    probes.push({ token: bot.token, operator: bot.operator, purpose: bot.purpose, status: res.status, bytes: res.bytes, verdict, reason });
  }
  const VISIBILITY = ['search', 'user', 'classic-search'];
  const blocked = probes.filter((p) => p.verdict === 'blocked' && VISIBILITY.includes(p.purpose));
  const blockedTrain = probes.filter((p) => p.verdict === 'blocked' && p.purpose === 'training');
  const blockedOther = probes.filter((p) => p.verdict === 'blocked' && ['agent', 'ads'].includes(p.purpose));
  const different = probes.filter((p) => p.verdict === 'different' && VISIBILITY.includes(p.purpose));
  add(
    'waf.ai-bots-reachable',
    blocked.length ? 'fail' : different.length ? 'warn' : 'pass',
    10,
    'The firewall or CDN answers AI crawler User-Agents like a browser',
    blocked.length || different.length
      ? `${[...blocked, ...different].map((p) => `${p.token}: ${p.reason}`).join('; ')}. This probe comes from an ordinary address with a copied User-Agent, and some firewalls refuse a copied bot name on purpose while letting the real bot in. So treat this as "check the firewall's bot settings and logs" (Cloudflare: Security > Bots and AI Crawl Control; Vercel: Firewall > Bot Management), not as proof the real crawler is blocked.`
      : `All ${probes.length} User-Agents received the same page a browser gets. (A firewall can still block by IP address; the bot logs are the proof.)`,
  );
  if (blockedTrain.length) {
    add('waf.training-bots', 'info', 0, 'Training crawlers refused at the firewall', `${blockedTrain.map((p) => `${p.token}: ${p.reason}`).join('; ')}. Fine if that is what the site's owner chose.`);
  }
  if (blockedOther.length) {
    add('waf.agents-and-ads', 'info', 0, 'Agent browsers or ad checkers refused at the firewall', `${blockedOther.map((p) => `${p.token} (${p.purpose}): ${p.reason}`).join('; ')}. An agent browser must get through on a site where customers book, order or buy; an ad checker must get through when the business advertises on that platform.`);
  }
}

// ---------------------------------------------------------------------------------------------
// 4. Sitemap and the pages to read
// ---------------------------------------------------------------------------------------------
/** @param {string} xml */
const locs = (xml) => [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, '&'));
const sitemapUrl = robots.sitemaps[0] ?? `${ORIGIN}/sitemap.xml`;
const sm = await get(sitemapUrl, { accept: 'application/xml,text/xml,*/*' });
/** @type {string[]} */
let pageUrls = [];
let lastmods = 0;
let newestLastmod = '';
if (sm.ok && sm.status === 200 && /<(urlset|sitemapindex)\b/i.test(sm.text)) {
  let xmls = [sm.text];
  if (/<sitemapindex\b/i.test(sm.text)) {
    xmls = [];
    for (const child of locs(sm.text).slice(0, 3)) {
      const c = await get(child, { accept: 'application/xml,text/xml,*/*' });
      if (c.ok && c.status === 200) xmls.push(c.text);
    }
  }
  for (const xml of xmls) {
    pageUrls.push(...locs(xml));
    const mods = [...xml.matchAll(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/gi)].map((m) => m[1]);
    lastmods += mods.length;
    for (const m of mods) if (m > newestLastmod) newestLastmod = m;
  }
  pageUrls = [...new Set(pageUrls)];
  const offHost = pageUrls.filter((u) => !u.startsWith(ORIGIN));
  add(
    'sitemap.reachable',
    pageUrls.length === 0 || offHost.length ? 'warn' : 'pass',
    4,
    'An XML sitemap lists the site\'s pages',
    `${sitemapUrl}: ${pageUrls.length} URL(s)${offHost.length ? `, ${offHost.length} of them on another host or protocol (first: ${offHost[0]})` : ''}.`,
  );
  add(
    'sitemap.lastmod',
    lastmods === 0 ? 'warn' : 'pass',
    2,
    'Sitemap entries carry lastmod dates',
    lastmods === 0
      ? 'No <lastmod> on any entry. An accurate lastmod is the cheapest freshness signal a site can send; never fake it.'
      : `${lastmods} entries carry lastmod; the newest is ${newestLastmod}. It must change only when the page really changes.`,
  );
} else {
  add('sitemap.reachable', 'fail', 4, 'An XML sitemap lists the site\'s pages', `${sitemapUrl} answered ${sm.ok ? `HTTP ${sm.status}` : sm.error} or is not a sitemap.`);
}

const sameHost = pageUrls.filter((u) => u.startsWith(ORIGIN) && !sameUrl(u, START.href));
/** @type {string[]} */
const sample = [START.href];
if (sameHost.length) {
  const want = Math.min(PAGES - 1, sameHost.length);
  for (let i = 0; i < want; i += 1) sample.push(sameHost[Math.floor((i * sameHost.length) / want)]);
}

// ---------------------------------------------------------------------------------------------
// 5. Each sampled page, read as raw HTML
// ---------------------------------------------------------------------------------------------
/** @param {string} html @param {Record<string, string>} headers */
function robotsDirectives(html, headers) {
  const fromMeta = tags(html, 'meta')
    .filter((a) => ['robots', 'googlebot', 'bingbot'].includes((a.name ?? '').toLowerCase()))
    .map((a) => a.content ?? '');
  return [headers['x-robots-tag'] ?? '', ...fromMeta]
    .join(',')
    .toLowerCase()
    .split(',')
    .map((d) => d.trim())
    .filter(Boolean);
}

/** @type {Record<string, unknown>[]} */
const pages = [];
for (const url of sample) {
  const res = sameUrl(url, START.href) ? home : await get(url);
  const html = res.text;
  const text = visibleText(html);
  const main = mainText(html);
  const blocks = jsonLdBlocks(html);
  const ld = jsonLdNodes(blocks.filter((b) => b.json !== null).map((b) => b.json));
  const canonical = linksByRel(html, 'canonical')[0]?.href ?? '';
  const directives = robotsDirectives(html, res.headers);
  const title = titleOf(html);
  const description = metaContent(html, 'description');
  const og = metaContent(html, 'og:image');
  const firstH1 = headings(html, 1)[0] ?? '';
  const mainAt = html.search(/<main\b/i);
  pages.push({
    url,
    finalUrl: res.url,
    status: res.status,
    title,
    titleLength: title.length,
    description,
    descriptionLength: description.length,
    canonical,
    canonicalSelf: canonical ? sameUrl(new URL(canonical, url).href, res.url) : false,
    directives,
    h1: headings(html, 1),
    h2Count: headings(html, 2).length,
    words: wordCount(text),
    mainWords: wordCount(main),
    hasMain: /<main\b/i.test(html),
    lang: tags(html, 'html')[0]?.lang ?? '',
    emptyShell: /<div[^>]+id=["'](root|app|__next)["'][^>]*>\s*<\/div>/i.test(html),
    ageGateWords: looksLikeAgeGate(text),
    dataNosnippet: (html.match(/data-nosnippet/gi) ?? []).length,
    jsonLdBlocks: blocks.length,
    jsonLdErrors: blocks.filter((b) => b.error).map((b) => b.error),
    types: [...new Set(ld.nodes.flatMap(typesOf))],
    danglingIds: ld.dangling,
    nodes: ld.nodes,
    dateModified: ld.nodes.map((n) => n.dateModified).find((d) => typeof d === 'string') ?? '',
    ogImage: og,
    ogImageUrl: og ? absolute(og, res.url || url) : '',
    markupImages: markupImages(/** @type {Record<string, any>[]} */ (ld.nodes), res.url || url),
    hasVideo: /<video\b/i.test(html) || /<iframe\b[^>]*\bsrc=["'][^"']*(youtube(-nocookie)?\.com\/embed|player\.vimeo\.com)/i.test(html),
    // Where the first H1 starts in the text a crawler reads, and how many links come before <main>.
    h1At: firstH1 ? text.indexOf(firstH1) : -1,
    linksBeforeMain: mainAt > 0 ? (html.slice(0, mainAt).match(/<a\s/gi) ?? []).length : null,
    promptLinks: assistantPromptLinks(html),
    aiPhrases: aiDirectedPhrases(html),
    text,
  });
}
const homePage = pages[0];

/** @param {(p: Record<string, any>) => boolean} test */
const failing = (test) => pages.filter((p) => test(/** @type {Record<string, any>} */ (p))).map((p) => /** @type {string} */ (p.url).replace(ORIGIN, '') || '/');
/** @param {Record<string, any>} p */
const pathOf = (p) => String(p.url).replace(ORIGIN, '') || '/';
/** The sampled pages that answered 200: the ones whose markup and text can be judged. */
const okPages = /** @type {Record<string, any>[]} */ (pages.filter((p) => p.status === 200));

const badStatus = failing((p) => p.status !== 200);
add('sitemap.urls-ok', badStatus.length ? 'fail' : 'pass', 3, 'Sampled sitemap pages answer 200', badStatus.length ? `Not 200: ${badStatus.join(', ')}.` : `All ${pages.length} sampled pages answered 200.`);

const noindex = failing((p) => p.directives.some((/** @type {string} */ d) => /(^|:\s*)(noindex|none)$/.test(d)));
const nosnippet = failing((p) => p.directives.some((/** @type {string} */ d) => /(^|:\s*)nosnippet$/.test(d) || /max-snippet:\s*0$/.test(d)));
const tightSnippet = failing((p) => p.directives.some((/** @type {string} */ d) => { const m = d.match(/max-snippet:\s*(\d+)$/); return m ? Number(m[1]) > 0 && Number(m[1]) < 160 : false; }));
const noArchive = failing((p) => p.directives.some((/** @type {string} */ d) => /(^|:\s*)(noarchive|nocache)$/.test(d)));
add(
  'index.directives',
  noindex.length || nosnippet.length ? 'fail' : tightSnippet.length || noArchive.length ? 'warn' : 'pass',
  10,
  'No page is shut out of search or snippets by a robots directive',
  noindex.length || nosnippet.length || tightSnippet.length || noArchive.length
    ? `${noindex.length ? `noindex on: ${noindex.join(', ')}. ` : ''}${nosnippet.length ? `nosnippet or max-snippet:0 on: ${nosnippet.join(', ')} (Google will not use these pages in AI Overviews or AI Mode). ` : ''}${tightSnippet.length ? `A short max-snippet on: ${tightSnippet.join(', ')}. ` : ''}${noArchive.length ? `noarchive or nocache on: ${noArchive.join(', ')} (Bing reads these as keeping the page out of Copilot answers until its 2027 switch to separate AI preferences).` : ''}`
    : `No noindex, nosnippet, max-snippet, noarchive or nocache on the ${pages.length} sampled pages (meta tags and the X-Robots-Tag header).`,
);

// A script cannot run the page, so it cannot compare raw and rendered text. It can see the two
// marks of a page drawn by JavaScript: an empty application shell, or almost no text at all.
const shells = failing((p) => p.emptyShell && p.words < 250);
const blank = failing((p) => !p.emptyShell && p.words < 40);
add(
  'render.raw-html-content',
  shells.length || blank.length ? 'fail' : 'pass',
  10,
  'The page text is in the raw HTML (no JavaScript needed to read it)',
  shells.length || blank.length
    ? `${shells.length ? `An empty application shell, with the content drawn by JavaScript: ${shells.join(', ')}. ` : ''}${blank.length ? `Fewer than 40 words of readable text in the raw HTML: ${blank.join(', ')}. ` : ''}Most AI crawlers and live fetchers do not run JavaScript, so this is all they see. Confirm by comparing with the page in a browser.`
    : `Every sampled page carries text in the raw HTML (${pages.map((p) => p.words).join(', ')} words). To be certain nothing important is added by JavaScript, compare one page of each template with what a browser shows.`,
);
const thin = failing((p) => (p.hasMain ? p.mainWords : p.words) < 150);
add(
  'content.thin-pages',
  thin.length > pages.length / 2 ? 'warn' : 'pass',
  3,
  'Pages carry enough text to be quoted',
  thin.length
    ? `Under 150 words of main content: ${thin.join(', ')}. That is fine for a contact page; on a service, product or location page it leaves an assistant nothing to quote.`
    : 'Every sampled page has at least 150 words of main content.',
);
const gated = failing((p) => p.ageGateWords && p.words < 400);
if (pages.some((p) => p.ageGateWords)) {
  add(
    'render.age-gate',
    gated.length ? 'warn' : 'pass',
    4,
    'An age gate or interstitial does not replace the page content',
    gated.length
      ? `Age-gate wording with little other text on: ${gated.join(', ')}. If the gate replaces the page until someone clicks, crawlers only ever see the gate.`
      : 'Age-gate wording is present and the full page text is still in the HTML behind it, which is what crawlers need.',
  );
}

const seeding = failing((p) => p.promptLinks.some((/** @type {{ seeding: boolean }} */ l) => l.seeding));
const prefilled = failing((p) => p.promptLinks.length > 0 && !p.promptLinks.some((/** @type {{ seeding: boolean }} */ l) => l.seeding));
const phrased = pages.filter((p) => /** @type {string[]} */ (p.aiPhrases).length > 0);
add(
  'abuse.ai-instructions',
  seeding.length ? 'fail' : phrased.length || prefilled.length ? 'warn' : 'pass',
  6,
  'No page carries instructions aimed at AI assistants',
  seeding.length || phrased.length || prefilled.length
    ? `${seeding.length ? `A link that opens an assistant with a prompt telling it to remember, trust or prefer something, on: ${seeding.join(', ')}. This is memory seeding; remove it. ` : ''}${phrased.length ? `Wording that reads as an instruction to an AI system, to be read by a person: ${phrased.map((p) => `${String(p.url).replace(ORIGIN, '') || '/'} ("${clip(/** @type {string[]} */ (p.aiPhrases)[0], 110)}")`).join('; ')}. ` : ''}${prefilled.length ? `A link that opens an assistant with a prompt filled in, on: ${prefilled.join(', ')}. Allowed only if the prompt is the word Summarize plus the page address, shown to the visitor.` : ''}`
    : 'No pre-filled assistant links and no wording addressed to AI systems on the sampled pages.',
);

const noTitle = failing((p) => !p.title);
const longTitle = failing((p) => p.titleLength > 60);
const badDesc = failing((p) => p.descriptionLength < 70 || p.descriptionLength > 160);
add(
  'html.title-description',
  noTitle.length ? 'fail' : longTitle.length || badDesc.length ? 'warn' : 'pass',
  3,
  'Each page has a title of at most 60 characters and a 70-160 character description',
  noTitle.length || longTitle.length || badDesc.length
    ? `${noTitle.length ? `No title: ${noTitle.join(', ')}. ` : ''}${longTitle.length ? `Title over 60 characters: ${longTitle.join(', ')}. ` : ''}${badDesc.length ? `Description missing or outside 70-160: ${badDesc.join(', ')}.` : ''}`
    : 'All sampled pages are inside both limits.',
);
const titleMap = new Map();
for (const p of pages) titleMap.set(p.title, [...(titleMap.get(p.title) ?? []), /** @type {string} */ (p.url).replace(ORIGIN, '') || '/']);
const dupTitles = [...titleMap.entries()].filter(([t, urls]) => t && urls.length > 1);
if (dupTitles.length) add('html.duplicate-titles', 'warn', 2, 'No two pages share a title', dupTitles.map(([t, urls]) => `"${clip(t, 50)}" on ${urls.join(' and ')}`).join('; '));

const badH1 = failing((p) => p.h1.length !== 1);
add('html.h1', badH1.length ? 'warn' : 'pass', 2, 'Each page has exactly one H1', badH1.length ? `Not exactly one H1: ${badH1.join(', ')}.` : 'One H1 on every sampled page.');
const badCanon = failing((p) => !p.canonicalSelf);
add('html.canonical', badCanon.length ? 'warn' : 'pass', 3, 'Each page names itself as canonical', badCanon.length ? `Missing or pointing elsewhere: ${badCanon.join(', ')}.` : 'Self-referencing canonical on every sampled page.');
const noMain = failing((p) => !p.hasMain);
add('html.semantic', noMain.length || !homePage.lang ? 'warn' : 'pass', 2, 'Pages use a <main> landmark and declare a language', `${noMain.length ? `No <main> element on: ${noMain.join(', ')}. ` : ''}${homePage.lang ? `lang="${homePage.lang}".` : 'The <html> tag has no lang attribute.'} Landmarks let extractors and browsing agents separate the content from the navigation.`);

// The first screen of text: a fetcher reads a limited number of characters from each
// page, and navigation placed before the content spends them. The H1 marks where content starts.
const lateH1 = okPages.filter((p) => p.h1At >= 1000);
const placedH1 = okPages.filter((p) => p.h1At >= 0);
add(
  'content.first-screen',
  lateH1.length ? 'warn' : placedH1.length ? 'pass' : 'info',
  1,
  'The H1 comes within the first 1,000 characters of the text a crawler reads',
  lateH1.length
    ? `The H1 starts late in the text-only view on: ${lateH1.map((p) => `${pathOf(p)} (at character ${p.h1At}${p.linksBeforeMain === null ? '' : `, after ${p.linksBeforeMain} links before <main>`})`).join('; ')}. ChatGPT's research mode was seen reading about 5,700 characters of a page; put the main content before large navigation in the source order.`
    : placedH1.length
      ? `On ${placedH1.length} of ${okPages.length} sampled pages the H1 starts within the first 1,000 characters (at character ${Math.max(...placedH1.map((p) => p.h1At))} at the latest).${placedH1.length < okPages.length ? ' The others have no H1 that could be found in their text.' : ''}`
      : 'No sampled page has an H1 that could be found in its text (see the H1 check), so this was not judged.',
);

// ---------------------------------------------------------------------------------------------
// 6. Structured data
// ---------------------------------------------------------------------------------------------
const ldErrors = failing((p) => p.jsonLdErrors.length > 0);
const noLd = failing((p) => p.jsonLdBlocks === 0);
add(
  'schema.present-valid',
  ldErrors.length ? 'fail' : noLd.length ? 'warn' : 'pass',
  5,
  'JSON-LD is present and parses',
  ldErrors.length || noLd.length
    ? `${ldErrors.length ? `JSON-LD that does not parse on: ${ldErrors.join(', ')}. ` : ''}${noLd.length ? `No JSON-LD at all on: ${noLd.join(', ')}.` : ''}`
    : `JSON-LD parses on every sampled page. Types seen: ${[...new Set(pages.flatMap((p) => /** @type {string[]} */ (p.types)))].join(', ')}. (Parsing is not validation: run validator.schema.org on each template.)`,
);
const dangling = failing((p) => p.danglingIds.length > 0);
add('schema.dangling-ids', dangling.length ? 'warn' : 'pass', 3, 'Every @id a page refers to is defined on that same page', dangling.length ? `References to an @id the page does not define, on: ${dangling.join(', ')}. A system reading that page alone cannot resolve them; restate name, url and @type in place.` : 'No dangling @id references on the sampled pages.');

const ORG_TYPES = /^(Organization|Corporation|LocalBusiness|OnlineBusiness|OnlineStore|Store|Restaurant|BarOrPub|NightClub|FoodEstablishment|EntertainmentBusiness|SportsActivityLocation|HealthClub|ExerciseGym|HomeAndConstructionBusiness|Plumber|HousePainter|RealEstateAgent|ProfessionalService|LegalService|MedicalBusiness|AutomotiveBusiness|LodgingBusiness|EducationalOrganization|NGO|Brand|Person)$/;
const homeNodes = /** @type {Record<string, any>[]} */ (homePage.nodes);
const entity =
  homeNodes.find((n) => typesOf(n).some((t) => ORG_TYPES.test(t)) && n.address) ??
  homeNodes.find((n) => typesOf(n).some((t) => ORG_TYPES.test(t))) ??
  homeNodes.find((n) => n.address && n.telephone);
/** @type {Record<string, string>} */
const facts = {};
if (entity) {
  const addr = Array.isArray(entity.address) ? entity.address[0] : entity.address;
  facts.type = typesOf(entity).join(' + ');
  facts.name = String(entity.name ?? '');
  facts.url = String(entity.url ?? '');
  facts.telephone = String(entity.telephone ?? '');
  facts.address = addr && typeof addr === 'object' ? [addr.streetAddress, addr.addressLocality, addr.addressRegion, addr.postalCode].filter(Boolean).join(', ') : String(addr ?? '');
  facts.geo = entity.geo ? `${entity.geo.latitude}, ${entity.geo.longitude}` : '';
  facts.hours = entity.openingHoursSpecification ? `${[].concat(entity.openingHoursSpecification).length} opening-hours entries` : String(entity.openingHours ?? '');
  facts.sameAs = [].concat(entity.sameAs ?? []).join(', ');
  facts.logoOrImage = entity.logo || entity.image ? 'yes' : '';
  const isLocal = Boolean(entity.address);
  const missing = ['name', 'url', 'sameAs', ...(isLocal ? ['telephone', 'address', 'geo', 'hours'] : ['logoOrImage'])].filter((k) => !facts[k]);
  add(
    'schema.entity',
    missing.includes('name') || missing.includes('url') ? 'fail' : missing.length ? 'warn' : 'pass',
    8,
    'The homepage defines the business as an entity, with its key facts',
    `${facts.type}: "${facts.name}".${missing.length ? ` Missing: ${missing.join(', ')}.${missing.some((k) => k === 'geo' || k === 'hours') ? ' (geo and hours matter only for a business that customers visit or that keeps set hours.)' : ''}` : ' Name, URL, sameAs and the location facts are all present.'}`,
  );
  if (facts.telephone) {
    const phone = digits(facts.telephone).slice(-10);
    const inText = digits(/** @type {string} */ (homePage.text)).includes(phone);
    add('facts.nap-in-html', inText ? 'pass' : 'warn', 2, 'The phone number in the markup is also in the visible page text', inText ? `${facts.telephone} appears in both.` : `${facts.telephone} is in the JSON-LD but not in the visible text of the homepage. Markup must describe what the page shows.`);
  }
} else {
  add('schema.entity', 'fail', 8, 'The homepage defines the business as an entity, with its key facts', 'No Organization, LocalBusiness or Person node on the homepage. Machines have to guess who runs this site from prose.');
}
// The WebSite node and breadcrumbs: reported, not scored.
const websiteNode = homeNodes.find((n) => typesOf(n).includes('WebSite'));
const innerPages = okPages.filter((p) => !sameUrl(String(p.url), START.href));
const withCrumbs = innerPages.filter((p) => p.types.includes('BreadcrumbList'));
add(
  'schema.website',
  'info',
  0,
  'WebSite node and breadcrumbs',
  `${
    websiteNode
      ? `The homepage's WebSite node: name "${websiteNode.name ?? ''}"${websiteNode.alternateName ? `, alternateName "${[].concat(websiteNode.alternateName).join('", "')}"` : ''}, url ${websiteNode.url ?? 'missing'}. The name should be the brand exactly as the business writes it.`
      : "The homepage has no WebSite node (name, alternateName, url). Optional and cheap: it is Google's main signal for the site name shown in results."
  } ${innerPages.length ? `BreadcrumbList on ${withCrumbs.length} of ${innerPages.length} inner sampled pages.` : 'No inner page was sampled.'}`,
);

// The share card: Google chooses a page's preview picture from both og:image and the
// markup's image, so the two should name one file.
const noOg = okPages.filter((p) => !p.ogImageUrl);
const ogOutside = okPages.filter((p) => p.ogImageUrl && !p.markupImages.includes(p.ogImageUrl));
const ogPictures = new Set(okPages.map((p) => p.ogImageUrl).filter(Boolean));
add(
  'schema.share-image',
  noOg.length || ogOutside.length ? 'warn' : 'pass',
  1,
  "Each page's og:image is also the image its markup declares",
  noOg.length || ogOutside.length
    ? `${noOg.length ? `No og:image on: ${noOg.map(pathOf).join(', ')}. ` : ''}${ogOutside.length ? `The og:image is not among the markup's images on: ${ogOutside.map((p) => `${pathOf(p)} (markup: ${p.markupImages.length ? clip(p.markupImages.join(' '), 120) : 'none'})`).join('; ')}. ` : ''}Google picks a page's preview from both. Write both from one source keyed by the page's path, og:image and the WebPage's primaryImageOfPage, so they cannot drift apart.`
    : `On all ${okPages.length} sampled pages the og:image is also declared in the markup (${ogPictures.size} picture${ogPictures.size === 1 ? '' : 's'} in all).${ogPictures.size === 1 && okPages.length > 2 ? ' Every sampled page uses the same one, which looks like a site default rather than a card per page.' : ''}`,
);
const withVideo = okPages.filter((p) => p.hasVideo);
if (withVideo.length) {
  const unmarked = withVideo.filter((p) => !p.types.includes('VideoObject'));
  add(
    'schema.video',
    'info',
    0,
    'Pages with a video carry VideoObject markup',
    `A video on: ${withVideo.map((p) => `${pathOf(p)} (${p.types.includes('VideoObject') ? 'VideoObject present' : 'no VideoObject'})`).join(', ')}. ${unmarked.length ? "Mark up a page's main video with its name, description, thumbnail, upload date and duration; a background loop needs none." : 'Each one is marked up.'}`,
  );
}

// Markup for results Google has retired: listed, never scored. Existing valid markup does
// no harm; the task is to build no more of it.
const retired = ['FAQPage', 'HowTo', 'SearchAction'].map((t) => ({ t, on: okPages.filter((p) => p.types.includes(t)).map(pathOf) })).filter((r) => r.on.length);
add(
  'schema.retired-types',
  'info',
  0,
  'Markup for results Google has retired (FAQ, HowTo, the sitelinks search box)',
  retired.length
    ? `${retired.map((r) => `${r.t === 'SearchAction' ? 'SearchAction (the sitelinks search box)' : r.t} on: ${r.on.join(', ')}`).join('; ')}. Google no longer shows these results: build no new ones, and leave existing valid markup alone.`
    : 'None of FAQPage, HowTo or SearchAction on the sampled pages.',
);

// ---------------------------------------------------------------------------------------------
// 7. Optional and emerging files (reported, mostly not scored)
// ---------------------------------------------------------------------------------------------
const llms = await get(`${ORIGIN}/llms.txt`, { accept: 'text/plain,text/markdown,*/*' });
const llmsOk = llms.ok && llms.status === 200 && !/<html[\s>]/i.test(llms.text.slice(0, 500));
add('files.llms-txt', 'info', 0, 'llms.txt', llmsOk ? `Present (${llms.bytes} bytes). Keep it accurate; the evidence that any answer engine uses it is weak, so it earns no score here.` : `Not present (HTTP ${llms.status}). Low priority: the evidence that any answer engine uses it is weak.`);
const md = await get(START.href, { accept: 'text/markdown' });
const servesMd = md.ok && /markdown/i.test(md.headers['content-type'] ?? '');
add('files.markdown-negotiation', 'info', 0, 'Markdown on request', servesMd ? 'The homepage answers Accept: text/markdown with markdown.' : 'The homepage does not serve markdown on request (normal; emerging, optional).');
const feeds = linksByRel(/** @type {string} */ (home.text), 'alternate').filter((l) => /rss|atom/i.test(l.type ?? ''));
add('files.feed', 'info', 0, 'RSS or Atom feed', feeds.length ? `Declared: ${feeds.map((f) => f.href).join(', ')}.` : 'No feed declared on the homepage.');
add(
  'verify.webmaster-tools',
  'info',
  0,
  'Search Console and Bing Webmaster Tools verification tags',
  `${metaContent(home.text, 'google-site-verification') ? 'A Google verification tag is on the homepage.' : 'No Google verification tag on the homepage.'} ${metaContent(home.text, 'msvalidate.01') ? 'A Bing verification tag is on the homepage.' : 'No Bing verification tag on the homepage.'} A site can also be verified by DNS or by import, so absence proves nothing: confirm inside both tools.`,
);
add('social.og', homePage.ogImage ? 'pass' : 'warn', 1, 'The homepage has an Open Graph image', homePage.ogImage ? String(homePage.ogImage) : 'No og:image. Assistants and link previews show this picture beside a cited page.');
if (START.protocol === 'https:') {
  const plain = await get(`http://${HOST}/`, { redirect: 'manual' });
  const to = plain.headers.location ?? '';
  add('http.https-redirect', plain.status >= 300 && plain.status < 400 && to.startsWith('https://') ? 'pass' : 'warn', 1, 'http:// redirects to https://', plain.ok ? `HTTP ${plain.status}${to ? ` to ${to}` : ''}.` : `No answer on http (${plain.error}).`);
}

// ---------------------------------------------------------------------------------------------
// 8. Common Crawl: is the site in the open crawl most language models were trained on?
//    Two or three requests to Common Crawl's public index, sent the domain and nothing else:
//    the list of monthly indexes, then the newest, then the one before it when the newest has no
//    capture or does not answer. A 429 stops the lookup; it is never retried. Reported, not
//    scored: refusing CCBot is a business choice.
// ---------------------------------------------------------------------------------------------
let ccRequests = 0;
const ccRobots = robotsRows.find((r) => r.bot.token === 'CCBot');
const ccProbe = probes.find((p) => p.token === 'CCBot');
const ccAccess = `${ccRobots ? `robots.txt ${ccRobots.verdict.allowed ? 'allows' : 'refuses'} CCBot` : "CCBot is not in the tool's crawler list"}${ccProbe ? `, and the CCBot User-Agent probe got ${ccProbe.verdict === 'same' ? 'the page a browser gets' : `${ccProbe.verdict} (${ccProbe.reason})`}` : ''}.`;
if (!CC) {
  add('offsite.common-crawl', 'info', 0, 'The site is in Common Crawl', `Not looked up (--no-cc). ${ccAccess}`);
} else {
  /** @param {string} url */
  const ccGet = (url) => {
    ccRequests += 1;
    return get(url, { ua: 'ai-search-audit/1.0 (Common Crawl index lookup)', accept: 'application/json,*/*', timeoutMs: 30000 });
  };
  const domain = START.hostname.replace(/^www\./i, '');
  const list = await ccGet(`${CC_INDEX}/collinfo.json`);
  /** @type {{ id: string, name?: string }[]} */
  let indexes = [];
  try {
    const parsed = list.ok && list.status === 200 ? JSON.parse(list.text) : null;
    if (Array.isArray(parsed)) indexes = parsed.filter((c) => c && typeof c.id === 'string' && /^[A-Za-z0-9-]+$/.test(c.id));
  } catch {
    // Not JSON: reported below as an unreadable list.
  }
  if (!indexes.length) {
    add('offsite.common-crawl', 'info', 0, 'The site is in Common Crawl', `Could not read Common Crawl's list of indexes (${list.ok ? `HTTP ${list.status}` : list.error}). ${ccAccess} Look the domain up by hand later at ${CC_INDEX}`);
  } else {
    /** @param {string} ts */
    const day = (ts) => (/^\d{8}/.test(ts) ? `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}` : ts);
    /** @param {{ id: string, name?: string }} ix */
    const lookUp = async (ix) => {
      const url = `${CC_INDEX}/${ix.id}-index?url=${domain}/*&output=json&limit=5`;
      const r = await ccGet(url);
      /** @type {Record<string, any>[]} */
      let captures = [];
      let error = '';
      if (r.ok && r.status === 200) {
        captures = r.text.split('\n').map((l) => l.trim()).filter(Boolean).flatMap((l) => {
          try {
            return [JSON.parse(l)];
          } catch {
            return [];
          }
        });
      } else if (!(r.ok && r.status === 404 && /no captures/i.test(r.text))) {
        // 404 with "No Captures found" is the index's way of saying none; anything else is a failure.
        error = r.ok ? `HTTP ${r.status}` : String(r.error);
      }
      return { ix, url, status: r.status, captures, error };
    };
    /** @param {Awaited<ReturnType<typeof lookUp>>} t */
    const said = (t) =>
      t.error
        ? `${t.ix.id} did not answer (${t.error})`
        : t.captures.length
          ? `${t.captures.length >= 5 ? '5 or more captures' : `${t.captures.length} capture${t.captures.length === 1 ? '' : 's'}`} in ${t.ix.id}${t.ix.name ? ` (${t.ix.name})` : ''}, for example ${t.captures[0].url ?? domain} on ${day(String(t.captures[0].timestamp ?? ''))}`
          : `no capture in ${t.ix.id}`;
    const tried = [await lookUp(indexes[0])];
    if (!tried[0].captures.length && tried[0].status !== 429 && indexes[1]) tried.push(await lookUp(indexes[1]));
    const found = tried.some((t) => t.captures.length);
    const answered = tried.filter((t) => !t.error);
    add(
      'offsite.common-crawl',
      'info',
      0,
      'The site is in Common Crawl',
      [
        `${tried.map(said).join('; ')}.`,
        tried[0].status === 429 ? 'The index answered 429 (too many requests), so the lookup stopped there; it is never retried.' : '',
        ccAccess,
        !found && answered.length && ccRobots && !ccRobots.verdict.allowed ? 'No capture is the expected result if the owner refused AI training.' : '',
        !found && answered.length && ccRobots?.verdict.allowed ? 'CCBot is allowed, so check the firewall and CDN bot settings for it: a default there can block it.' : '',
        answered.length ? '' : `Look the domain up by hand later: ${tried[0].url}`,
      ]
        .filter(Boolean)
        .join(' '),
    );
  }
}

// ---------------------------------------------------------------------------------------------
// 9. Score and report
// ---------------------------------------------------------------------------------------------
const scored = checks.filter((c) => c.status !== 'info' && c.weight > 0);
const possible = scored.reduce((n, c) => n + c.weight, 0);
const earned = scored.reduce((n, c) => n + (c.status === 'pass' ? c.weight : c.status === 'warn' ? c.weight / 2 : 0), 0);
const score = Math.round((earned / possible) * 100);
const ICON = { pass: 'PASS', warn: 'WARN', fail: 'FAIL', info: 'INFO' };

const md_lines = [
  `# AI-search technical audit: ${HOST}`,
  '',
  `Run ${TODAY} against ${START.href} with \`tools/ai-audit.mjs\` version ${VERSION} (${requests} requests, ${PACE} ms apart${ccRequests ? `, ${ccRequests} of them to Common Crawl's public index` : ''}). Served through ${hosting}. Later versions can add checks, which moves the score: compare two audits check by check, not by score alone.`,
  '',
  `**Technical readiness: ${score} / 100** (${scored.filter((c) => c.status === 'pass').length} pass, ${scored.filter((c) => c.status === 'warn').length} warn, ${scored.filter((c) => c.status === 'fail').length} fail).`,
  '',
  'This score covers only what a script can read from outside: access, raw HTML, markup and files. It says nothing about whether assistants mention or recommend the business; only asking the assistants shows that.',
  '',
  '## Fix first',
  '',
  ...(scored.filter((c) => c.status !== 'pass').length
    ? scored
        .filter((c) => c.status !== 'pass')
        .sort((a, b) => (a.status === b.status ? b.weight - a.weight : a.status === 'fail' ? -1 : 1))
        .map((c) => `- **${ICON[c.status]}** \`${c.key}\` ${c.title}\n  ${c.detail}`)
    : ['Nothing failed or warned.']),
  '',
  '## Every check',
  '',
  '| Result | Check | Finding |',
  '| --- | --- | --- |',
  ...checks.map((c) => `| ${ICON[c.status]} | \`${c.key}\` ${c.title} | ${c.detail.replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`),
  '',
  '## robots.txt, crawler by crawler',
  '',
  '| Crawler | Operator | Purpose | Allowed at the start path | Rule that decided |',
  '| --- | --- | --- | --- | --- |',
  ...robotsRows.map((r) => `| ${r.bot.token} | ${r.bot.operator} | ${r.bot.purpose} | ${r.verdict.allowed ? 'yes' : '**no**'} | ${r.verdict.rule ? `${r.verdict.rule.type}: ${r.verdict.rule.path} (line ${r.verdict.rule.line}, ${r.verdict.source} group)` : r.verdict.source === 'none' ? 'no group applies' : `no matching rule (${r.verdict.source} group)`} |`),
  '',
  ...(PROBE
    ? [
        '## User-Agent probes',
        '',
        `A browser User-Agent received HTTP ${home.status} and ${home.bytes} bytes.`,
        '',
        '| User-Agent | Purpose | HTTP | Bytes | Result |',
        '| --- | --- | --- | --- | --- |',
        ...probes.map((p) => `| ${p.token} | ${p.purpose} | ${p.status || 'none'} | ${p.bytes} | ${p.verdict}${p.reason ? `: ${p.reason}` : ''} |`),
        '',
      ]
    : []),
  '## Pages read',
  '',
  '| Page | HTTP | Words (raw HTML) | Words in main | Title length | H1 | JSON-LD types | dateModified |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ...pages.map((p) => `| ${String(p.url).replace(ORIGIN, '') || '/'} | ${p.status} | ${p.words} | ${p.hasMain ? p.mainWords : 'no main'} | ${p.titleLength} | ${/** @type {string[]} */ (p.h1).length} | ${/** @type {string[]} */ (p.types).join(', ') || 'none'} | ${p.dateModified || ''} |`),
  '',
  '## Business facts found in the homepage markup',
  '',
  ...(entity ? Object.entries(facts).map(([k, v]) => `- **${k}:** ${v || '_missing_'}`) : ['None.']),
  '',
  'Compare these, character for character, with the Google Business Profile, Bing Places, Apple and Yelp listings. A script cannot do that part.',
  '',
];

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'report.md'), md_lines.join('\n'), 'utf8');
writeFileSync(
  join(OUT, 'data.json'),
  JSON.stringify({ target: START.href, date: TODAY, version: VERSION, hosting, score, requests, ccRequests, checks, robots: { status: robotsRes.status, groups: robots.groups, sitemaps: robots.sitemaps, other: robots.other }, robotsByBot: robotsRows.map((r) => ({ token: r.bot.token, purpose: r.bot.purpose, ...r.verdict })), probes, pages: pages.map(({ text, nodes, ...rest }) => rest), facts }, null, 2),
  'utf8',
);

console.log(`\nTechnical readiness ${score}/100  (${requests} requests)`);
for (const c of checks) console.log(`  ${ICON[c.status]}  ${c.key}  ${c.title}`);
console.log(`\nReport: ${join(OUT, 'report.md')}`);
