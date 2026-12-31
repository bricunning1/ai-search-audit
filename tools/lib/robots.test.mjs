import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAllowed, parseRobots, rulesFor } from './robots.mjs';

/** @param {string[]} lines */
const robots = (...lines) => parseRobots(lines.join('\n'));

test('a group that names the crawler beats the wildcard group', () => {
  const r = robots('User-agent: *', 'Disallow: /', '', 'User-agent: GPTBot', 'Allow: /');
  assert.equal(isAllowed(r, 'GPTBot', '/').allowed, true);
  assert.equal(isAllowed(r, 'GPTBot', '/').source, 'named');
  assert.equal(isAllowed(r, 'ClaudeBot', '/').allowed, false);
  assert.equal(isAllowed(r, 'ClaudeBot', '/').source, 'wildcard');
});

test('consecutive User-agent lines share one group', () => {
  const r = robots('User-agent: GPTBot', 'User-agent: ClaudeBot', 'Disallow: /');
  assert.equal(isAllowed(r, 'GPTBot', '/').allowed, false);
  assert.equal(isAllowed(r, 'ClaudeBot', '/').allowed, false);
  // No wildcard group at all: an unnamed crawler is allowed everywhere.
  assert.deepEqual(isAllowed(r, 'PerplexityBot', '/'), { allowed: true, source: 'none', rule: null });
});

test('a Sitemap or unknown line between User-agent lines does not split the group', () => {
  const r = robots('User-agent: OAI-SearchBot', 'Sitemap: https://example.com/sitemap.xml', 'Crawl-delay: 5', 'User-agent: PerplexityBot', 'Disallow: /');
  assert.equal(r.groups.length, 1);
  assert.equal(isAllowed(r, 'OAI-SearchBot', '/').allowed, false);
  assert.equal(isAllowed(r, 'PerplexityBot', '/').allowed, false);
  assert.deepEqual(r.sitemaps, ['https://example.com/sitemap.xml']);
});

test('a rule line closes the agent list, so the next User-agent starts a new group', () => {
  const r = robots('User-agent: GPTBot', 'Disallow: /', 'User-agent: ClaudeBot', 'Allow: /');
  assert.equal(r.groups.length, 2);
  assert.equal(isAllowed(r, 'GPTBot', '/').allowed, false);
  assert.equal(isAllowed(r, 'ClaudeBot', '/').allowed, true);
});

test('the longest matching path wins', () => {
  const r = robots('User-agent: *', 'Disallow: /private', 'Allow: /private/public');
  assert.equal(isAllowed(r, 'GPTBot', '/private/x').allowed, false);
  assert.equal(isAllowed(r, 'GPTBot', '/private/public/x').allowed, true);
  assert.equal(isAllowed(r, 'GPTBot', '/elsewhere').allowed, true);
});

test('Allow wins a tie in length', () => {
  const r = robots('User-agent: *', 'Disallow: /page', 'Allow: /page');
  assert.equal(isAllowed(r, 'GPTBot', '/page').allowed, true);
});

test('wildcards and the end anchor', () => {
  const r = robots('User-agent: *', 'Disallow: /*.pdf$', 'Disallow: /search*sort=');
  assert.equal(isAllowed(r, 'GPTBot', '/files/menu.pdf').allowed, false);
  assert.equal(isAllowed(r, 'GPTBot', '/files/menu.pdf?download=1').allowed, true);
  assert.equal(isAllowed(r, 'GPTBot', '/search?q=x&sort=price').allowed, false);
  assert.equal(isAllowed(r, 'GPTBot', '/search?q=x').allowed, true);
});

test('regex characters in a path are literal', () => {
  const r = robots('User-agent: *', 'Disallow: /a.b(c)+');
  assert.equal(isAllowed(r, 'GPTBot', '/a.b(c)+/x').allowed, false);
  assert.equal(isAllowed(r, 'GPTBot', '/aXb(c)+/x').allowed, true);
});

test('an empty Disallow allows everything', () => {
  const r = robots('User-agent: *', 'Disallow:');
  assert.deepEqual(isAllowed(r, 'GPTBot', '/anything'), { allowed: true, source: 'wildcard', rule: null });
});

test('agent names match without regard to case', () => {
  const r = robots('User-agent: gptbot', 'Disallow: /');
  assert.equal(isAllowed(r, 'GPTBot', '/').allowed, false);
});

test('several groups naming the same crawler are merged', () => {
  const r = robots('User-agent: GPTBot', 'Disallow: /a', '', 'User-agent: *', 'Disallow: /', '', 'User-agent: GPTBot', 'Disallow: /b');
  assert.equal(rulesFor(r, 'GPTBot').rules.length, 2);
  assert.equal(isAllowed(r, 'GPTBot', '/a').allowed, false);
  assert.equal(isAllowed(r, 'GPTBot', '/b').allowed, false);
  assert.equal(isAllowed(r, 'GPTBot', '/c').allowed, true);
});

test('a managed robots.txt: training crawlers refused, search allowed, content signals kept', () => {
  const r = robots(
    // A byte-order mark in front of the first directive must not hide it.
    `${String.fromCharCode(0xfeff)}User-agent: *`,
    'Content-Signal: search=yes,ai-train=no',
    'Allow: /',
    '',
    'User-agent: GPTBot',
    'User-agent: ClaudeBot',
    'User-agent: CCBot',
    'Disallow: /',
    '',
    'Sitemap: https://example.com/sitemap.xml',
  );
  assert.equal(isAllowed(r, 'GPTBot', '/').allowed, false);
  assert.equal(isAllowed(r, 'CCBot', '/').allowed, false);
  assert.equal(isAllowed(r, 'OAI-SearchBot', '/').allowed, true);
  assert.deepEqual(r.other.map((o) => [o.key, o.value, o.agents]), [['content-signal', 'search=yes,ai-train=no', ['*']]]);
  assert.deepEqual(r.sitemaps, ['https://example.com/sitemap.xml']);
});

test('CRLF line endings, comments and stray spacing', () => {
  const r = parseRobots('User-agent:   *   # everyone\r\nDisallow:   /api/   # private\r\nAllow : /api/public\r\n\r\nSitemap:https://example.com/s.xml\r\n');
  assert.equal(isAllowed(r, 'GPTBot', '/api/x').allowed, false);
  assert.equal(isAllowed(r, 'GPTBot', '/api/public').allowed, true, 'a space before the colon is tolerated');
  assert.equal(isAllowed(r, 'GPTBot', '/').allowed, true);
  assert.deepEqual(r.sitemaps, ['https://example.com/s.xml']);
});

test('the deciding rule and its line number are reported', () => {
  const r = robots('User-agent: *', 'Allow: /', 'Disallow: /admin');
  const verdict = isAllowed(r, 'GPTBot', '/admin/users');
  assert.deepEqual(verdict.rule, { type: 'disallow', path: '/admin', line: 3 });
});

test('no robots.txt at all allows everything', () => {
  assert.deepEqual(isAllowed(parseRobots(''), 'GPTBot', '/'), { allowed: true, source: 'none', rule: null });
});

test('a rule before any User-agent line is ignored', () => {
  const r = robots('Disallow: /', 'User-agent: *', 'Allow: /');
  assert.equal(isAllowed(r, 'GPTBot', '/').allowed, true);
});
