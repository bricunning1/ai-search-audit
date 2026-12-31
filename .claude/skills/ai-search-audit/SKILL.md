---
name: ai-search-audit
description: Check whether AI search crawlers can reach and read a website, then explain in plain words what to fix first. Use when asked why a site is missing from ChatGPT, Perplexity, Copilot or Google's AI answers, or to audit a site for AI search.
argument-hint: <site URL> [output folder]
---

Audit this site for AI search access: $ARGUMENTS

1. Run `node tools/ai-audit.mjs <site URL> --out "<output folder>"` from this repository. Keep the
   default pace of one request a second: it is somebody's live site.
2. Read `report.md`. For each FAIL and WARN, say in plain words what is wrong and what a customer
   or an assistant experiences because of it. Fix in this order: firewall, robots.txt, status
   codes, raw HTML, then markup.
3. A blocked User-Agent probe is a reason to look at the firewall's own bot settings and logs. It is
   not proof that the real crawler is blocked. Say so.
4. List what the script cannot see and a person must check: the firewall's bot settings, Google
   Search Console, Bing Webmaster Tools, and the business listings.
5. Never promise a ranking or a mention. The score covers access, not whether an assistant
   recommends the business.
6. Change nothing on the site unless the user asks for the fixes.
