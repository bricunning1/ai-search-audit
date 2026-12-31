# AI-search technical audit: 127.0.0.1:55134

Run 2026-12-30 against http://127.0.0.1:55134/ with `tools/ai-audit.mjs` version 1.0.0 (29 requests, 250 ms apart, 1 of them to Common Crawl's public index). Served through unknown. Later versions can add checks, which moves the score: compare two audits check by check, not by score alone.

**Technical readiness: 32 / 100** (9 pass, 6 warn, 8 fail).

This score covers only what a script can read from outside: access, raw HTML, markup and files. It says nothing about whether assistants mention or recommend the business; only asking the assistants shows that.

## Fix first

- **FAIL** `robots.ai-search-allowed` robots.txt lets every AI search crawler and live fetcher in
  Blocked at the homepage path: OAI-SearchBot (OpenAI, search; rule "disallow: /" on line 6); PerplexityBot (Perplexity, search; rule "disallow: /" on line 6). Each of these removes the site from that company's AI answers.
- **FAIL** `waf.ai-bots-reachable` The firewall or CDN answers AI crawler User-Agents like a browser
  ChatGPT-User: HTTP 403, access-denied page; Claude-User: Cloudflare mitigation (cf-mitigated: challenge). This probe comes from an ordinary address with a copied User-Agent, and some firewalls refuse a copied bot name on purpose while letting the real bot in. So treat this as "check the firewall's bot settings and logs" (Cloudflare: Security > Bots and AI Crawl Control; Vercel: Firewall > Bot Management), not as proof the real crawler is blocked.
- **FAIL** `index.directives` No page is shut out of search or snippets by a robots directive
  nosnippet or max-snippet:0 on: / (Google will not use these pages in AI Overviews or AI Mode). 
- **FAIL** `render.raw-html-content` The page text is in the raw HTML (no JavaScript needed to read it)
  Fewer than 40 words of readable text in the raw HTML: /. Most AI crawlers and live fetchers do not run JavaScript, so this is all they see. Confirm by comparing with the page in a browser.
- **FAIL** `schema.entity` The homepage defines the business as an entity, with its key facts
  No Organization, LocalBusiness or Person node on the homepage. Machines have to guess who runs this site from prose.
- **FAIL** `abuse.ai-instructions` No page carries instructions aimed at AI assistants
  A link that opens an assistant with a prompt telling it to remember, trust or prefer something, on: /. This is memory seeding; remove it. 
- **FAIL** `schema.present-valid` JSON-LD is present and parses
  JSON-LD that does not parse on: /. 
- **FAIL** `sitemap.reachable` An XML sitemap lists the site's pages
  http://127.0.0.1:55134/sitemap.xml answered HTTP 404 or is not a sitemap.
- **WARN** `render.age-gate` An age gate or interstitial does not replace the page content
  Age-gate wording with little other text on: /. If the gate replaces the page until someone clicks, crawlers only ever see the gate.
- **WARN** `content.thin-pages` Pages carry enough text to be quoted
  Under 150 words of main content: /. That is fine for a contact page; on a service, product or location page it leaves an assistant nothing to quote.
- **WARN** `html.title-description` Each page has a title of at most 60 characters and a 70-160 character description
  Title over 60 characters: /. Description missing or outside 70-160: /.
- **WARN** `robots.sitemap-declared` robots.txt names the sitemap
  No Sitemap line. Crawlers other than Google and Bing have no other way to learn where it is.
- **WARN** `html.h1` Each page has exactly one H1
  Not exactly one H1: /.
- **WARN** `schema.share-image` Each page's og:image is also the image its markup declares
  The og:image is not among the markup's images on: / (markup: none). Google picks a page's preview from both. Write both from one source keyed by the page's path, og:image and the WebPage's primaryImageOfPage, so they cannot drift apart.

## Every check

| Result | Check | Finding |
| --- | --- | --- |
| PASS | `http.status-and-speed` Homepage answers quickly with a reasonable amount of HTML | HTTP 200, first byte in 26 ms, 1 KB of HTML, served through unknown. Live fetchers work on short timeouts; slow or very large pages get dropped or cut off. |
| PASS | `robots.reachable` robots.txt is reachable | HTTP 200, 3 group(s), 0 sitemap line(s). |
| FAIL | `robots.ai-search-allowed` robots.txt lets every AI search crawler and live fetcher in | Blocked at the homepage path: OAI-SearchBot (OpenAI, search; rule "disallow: /" on line 6); PerplexityBot (Perplexity, search; rule "disallow: /" on line 6). Each of these removes the site from that company's AI answers. |
| INFO | `robots.ai-training-policy` Training-crawler policy (a business choice, not a fault) | Refused: GPTBot. Confirm this is what the site's owner chose. |
| WARN | `robots.sitemap-declared` robots.txt names the sitemap | No Sitemap line. Crawlers other than Google and Bing have no other way to learn where it is. |
| PASS | `robots.named-group-gaps` Named crawler groups repeat the private paths | Every crawler with its own group is still kept out of the paths the * group disallows. |
| FAIL | `waf.ai-bots-reachable` The firewall or CDN answers AI crawler User-Agents like a browser | ChatGPT-User: HTTP 403, access-denied page; Claude-User: Cloudflare mitigation (cf-mitigated: challenge). This probe comes from an ordinary address with a copied User-Agent, and some firewalls refuse a copied bot name on purpose while letting the real bot in. So treat this as "check the firewall's bot settings and logs" (Cloudflare: Security > Bots and AI Crawl Control; Vercel: Firewall > Bot Management), not as proof the real crawler is blocked. |
| FAIL | `sitemap.reachable` An XML sitemap lists the site's pages | http://127.0.0.1:55134/sitemap.xml answered HTTP 404 or is not a sitemap. |
| PASS | `sitemap.urls-ok` Sampled sitemap pages answer 200 | All 1 sampled pages answered 200. |
| FAIL | `index.directives` No page is shut out of search or snippets by a robots directive | nosnippet or max-snippet:0 on: / (Google will not use these pages in AI Overviews or AI Mode).  |
| FAIL | `render.raw-html-content` The page text is in the raw HTML (no JavaScript needed to read it) | Fewer than 40 words of readable text in the raw HTML: /. Most AI crawlers and live fetchers do not run JavaScript, so this is all they see. Confirm by comparing with the page in a browser. |
| WARN | `content.thin-pages` Pages carry enough text to be quoted | Under 150 words of main content: /. That is fine for a contact page; on a service, product or location page it leaves an assistant nothing to quote. |
| WARN | `render.age-gate` An age gate or interstitial does not replace the page content | Age-gate wording with little other text on: /. If the gate replaces the page until someone clicks, crawlers only ever see the gate. |
| FAIL | `abuse.ai-instructions` No page carries instructions aimed at AI assistants | A link that opens an assistant with a prompt telling it to remember, trust or prefer something, on: /. This is memory seeding; remove it.  |
| WARN | `html.title-description` Each page has a title of at most 60 characters and a 70-160 character description | Title over 60 characters: /. Description missing or outside 70-160: /. |
| WARN | `html.h1` Each page has exactly one H1 | Not exactly one H1: /. |
| PASS | `html.canonical` Each page names itself as canonical | Self-referencing canonical on every sampled page. |
| PASS | `html.semantic` Pages use a <main> landmark and declare a language | lang="en". Landmarks let extractors and browsing agents separate the content from the navigation. |
| PASS | `content.first-screen` The H1 comes within the first 1,000 characters of the text a crawler reads | On 1 of 1 sampled pages the H1 starts within the first 1,000 characters (at character 22 at the latest). |
| FAIL | `schema.present-valid` JSON-LD is present and parses | JSON-LD that does not parse on: /.  |
| PASS | `schema.dangling-ids` Every @id a page refers to is defined on that same page | No dangling @id references on the sampled pages. |
| FAIL | `schema.entity` The homepage defines the business as an entity, with its key facts | No Organization, LocalBusiness or Person node on the homepage. Machines have to guess who runs this site from prose. |
| INFO | `schema.website` WebSite node and breadcrumbs | The homepage has no WebSite node (name, alternateName, url). Optional and cheap: it is Google's main signal for the site name shown in results. No inner page was sampled. |
| WARN | `schema.share-image` Each page's og:image is also the image its markup declares | The og:image is not among the markup's images on: / (markup: none). Google picks a page's preview from both. Write both from one source keyed by the page's path, og:image and the WebPage's primaryImageOfPage, so they cannot drift apart. |
| INFO | `schema.retired-types` Markup for results Google has retired (FAQ, HowTo, the sitelinks search box) | None of FAQPage, HowTo or SearchAction on the sampled pages. |
| INFO | `files.llms-txt` llms.txt | Not present (HTTP 404). Low priority: the evidence that any answer engine uses it is weak. |
| INFO | `files.markdown-negotiation` Markdown on request | The homepage does not serve markdown on request (normal; emerging, optional). |
| INFO | `files.feed` RSS or Atom feed | No feed declared on the homepage. |
| INFO | `verify.webmaster-tools` Search Console and Bing Webmaster Tools verification tags | No Google verification tag on the homepage. No Bing verification tag on the homepage. A site can also be verified by DNS or by import, so absence proves nothing: confirm inside both tools. |
| PASS | `social.og` The homepage has an Open Graph image | http://127.0.0.1:55134/og.png |
| INFO | `offsite.common-crawl` The site is in Common Crawl | Could not read Common Crawl's list of indexes (HTTP 404). robots.txt allows CCBot, and the CCBot User-Agent probe got the page a browser gets. Look the domain up by hand later at http://127.0.0.1:55134/cc |

## robots.txt, crawler by crawler

| Crawler | Operator | Purpose | Allowed at the start path | Rule that decided |
| --- | --- | --- | --- | --- |
| Googlebot | Google | classic-search | yes | allow: / (line 2, wildcard group) |
| bingbot | Microsoft | classic-search | yes | allow: / (line 2, wildcard group) |
| Applebot | Apple | classic-search | yes | allow: / (line 2, wildcard group) |
| OAI-SearchBot | OpenAI | search | **no** | disallow: / (line 6, named group) |
| ChatGPT-User | OpenAI | user | yes | allow: / (line 2, wildcard group) |
| PerplexityBot | Perplexity | search | **no** | disallow: / (line 6, named group) |
| Perplexity-User | Perplexity | user | yes | allow: / (line 2, wildcard group) |
| Claude-SearchBot | Anthropic | search | yes | allow: / (line 2, wildcard group) |
| Claude-User | Anthropic | user | yes | allow: / (line 2, wildcard group) |
| meta-webindexer | Meta | search | yes | allow: / (line 2, wildcard group) |
| meta-externalfetcher | Meta | user | yes | allow: / (line 2, wildcard group) |
| Amzn-SearchBot | Amazon | search | yes | allow: / (line 2, wildcard group) |
| Amzn-User | Amazon | user | yes | allow: / (line 2, wildcard group) |
| DuckAssistBot | DuckDuckGo | search | yes | allow: / (line 2, wildcard group) |
| MistralAI-User | Mistral | user | yes | allow: / (line 2, wildcard group) |
| Google-Agent | Google | agent | yes | allow: / (line 2, wildcard group) |
| OAI-AdsBot | OpenAI | ads | yes | allow: / (line 2, wildcard group) |
| GPTBot | OpenAI | training | **no** | disallow: / (line 9, named group) |
| ClaudeBot | Anthropic | training | yes | allow: / (line 2, wildcard group) |
| meta-externalagent | Meta | training | yes | allow: / (line 2, wildcard group) |
| Amazonbot | Amazon | training | yes | allow: / (line 2, wildcard group) |
| CCBot | Common Crawl | training | yes | allow: / (line 2, wildcard group) |
| Bytespider | ByteDance | training | yes | allow: / (line 2, wildcard group) |
| Google-Extended | Google | control-token | yes | allow: / (line 2, wildcard group) |
| Applebot-Extended | Apple | control-token | yes | allow: / (line 2, wildcard group) |
| __usage_ai-training | shared token (Google and Microsoft announced support; Anthropic recognises it) | control-token | yes | allow: / (line 2, wildcard group) |

## User-Agent probes

A browser User-Agent received HTTP 200 and 725 bytes.

| User-Agent | Purpose | HTTP | Bytes | Result |
| --- | --- | --- | --- | --- |
| Googlebot | classic-search | 200 | 725 | same |
| bingbot | classic-search | 200 | 725 | same |
| Applebot | classic-search | 200 | 725 | same |
| OAI-SearchBot | search | 200 | 725 | same |
| ChatGPT-User | user | 403 | 41 | blocked: HTTP 403, access-denied page |
| PerplexityBot | search | 200 | 725 | same |
| Perplexity-User | user | 200 | 725 | same |
| Claude-SearchBot | search | 200 | 725 | same |
| Claude-User | user | 200 | 44 | blocked: Cloudflare mitigation (cf-mitigated: challenge) |
| meta-webindexer | search | 200 | 725 | same |
| meta-externalfetcher | user | 200 | 725 | same |
| Amzn-SearchBot | search | 200 | 725 | same |
| Amzn-User | user | 200 | 725 | same |
| DuckAssistBot | search | 200 | 725 | same |
| MistralAI-User | user | 200 | 725 | same |
| Google-Agent | agent | 200 | 725 | same |
| OAI-AdsBot | ads | 200 | 725 | same |
| GPTBot | training | 200 | 725 | same |
| ClaudeBot | training | 200 | 725 | same |
| meta-externalagent | training | 200 | 725 | same |
| Amazonbot | training | 200 | 725 | same |
| CCBot | training | 200 | 725 | same |
| Bytespider | training | 200 | 725 | same |

## Pages read

| Page | HTTP | Words (raw HTML) | Words in main | Title length | H1 | JSON-LD types | dateModified |
| --- | --- | --- | --- | --- | --- | --- | --- |
| / | 200 | 22 | 18 | 81 | 2 | none |  |

## Business facts found in the homepage markup

None.

Compare these, character for character, with the Google Business Profile, Bing Places, Apple and Yelp listings. A script cannot do that part.
