# AI search audit

Can ChatGPT, Google's AI answers, Perplexity, Copilot and Claude actually read a website? This tool
checks from the outside and says what to fix first.

It runs as a command, or as a [Claude Code skill](.claude/skills/ai-search-audit/SKILL.md) that runs
the audit and explains it in plain words. Nothing to install and no API keys: it needs only Node 22
or later.

## Run it

```bash
node tools/ai-audit.mjs https://example.com --out ./report
```

Or open this folder in Claude Code and type:

```text
/ai-search-audit https://example.com
```

It sends about 40 requests, one second apart, and writes `report.md` for people and `data.json` for
programs. Run it on sites you own or have permission to check: part of the audit asks for the
homepage under each AI crawler's name, to see whether the firewall turns it away.

[See a full report](examples/sample-report.md), for the made-up broken site the tests use.

## What it checks

| Layer | The question |
| --- | --- |
| Firewall | Does each AI crawler's name get the same page a browser gets, or a block? |
| robots.txt | Which of the AI crawlers may read the site, and which line decided it? |
| Pages | Is the text in the raw HTML, or drawn later by JavaScript that many crawlers never run? |
| Markup | Does the structured data parse, and does it name the business and its key facts? |
| Sitemap | Does it list the pages, with dates, and do they answer? |
| Abuse | Does any page carry hidden instructions aimed at AI assistants? |
| Common Crawl | Is the site in the open crawl that many language models learn from? |

## What it will not tell you

The score covers only what a script can read from outside. It does not say whether an assistant
mentions or recommends the business, and a blocked probe is a reason to read the firewall's logs, not
proof that the real crawler is blocked.

## Design choices

- **It separates search crawlers from training crawlers.** Refusing to train AI models is a business
  choice, so it is reported and never scored. Refusing a search crawler is scored, because it takes
  the site out of that assistant's answers.
- **It is paced.** One request a second. If Common Crawl answers "too many requests", the lookup stops
  and is never retried.
- **It is tested on broken sites.** The tests build healthy and broken stand-in websites on your own
  computer, so they send nothing to anyone's real site.

```bash
npm test
```

## How it was made

Planned and reviewed by Brian Cunningham at [Offsides Digital](https://offsidesdigital.com), and
written with Claude Code. It is one part of a larger private kit the studio uses for AI search work.
