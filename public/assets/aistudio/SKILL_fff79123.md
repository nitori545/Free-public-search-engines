---
name: "web-search"
description: "MUST USE for current or web-derived information not reliably in training data: latest news and releases, recent changes, vendor docs, security advisories, real-world examples. CLI over single or parallel search providers, zero-config, Python 3.8+. Triggers: 'search the web', 'look up online', 'google this', 'find current information', 'latest news', 'recent docs', 'check the internet', 'web search', 'browser search', 'research this', 'what is the latest', 'who is X', 'find examples of', 'is there documentation for', 'how do people solve', 'web-search', 'web_search'."
---

# Web Search

Skip for well-known syntax or concepts (unless citations wanted) and codebase lookups (grep).

```bash
python3 scripts/web-search "<query>"          # default provider, or config fallback chain
  --provider NAME | --providers a,b | --all   # one | parallel subset | every configured
  --max-results N                             # per provider, default 10
  --include d1,d2 | --exclude d1,d2           # domains, not both
  --snippet N                                 # preview chars, default 160, 0 = titles+URLs
python3 scripts/results 2 5                   # fuller snippets for results 2, 5
python3 scripts/results -g REGEX              # matching rows; -u URLs only
```

Start with one provider, `--max-results 5`. Add providers if results are thin, the topic is novel, or the user wants several sources. Pass `-f <RESULT_FILE>` to `results` when other runs may be concurrent or `--tmp-dir` was used. Avoid `--json`, `--raw`, `--verbose` and `cat` on result files unless the preview and `results` lack what you need.

Other flags: `--print-path-only`, `--no-preview`, `--config PATH`, `--tmp-dir PATH`, `--parallelism N`, `--list-providers`, `--check`, `--version`. Windows: `python scripts\web-search` or `py`.

## Providers

No key: `duckduckgo` (facts, default), `mwmbl` (web links).
Key: `exa` (semantic, technical), `tavily` (clean snippets), `brave` (independent index), `serper` (cheap Google), `google-cse` (also needs CSE id), `z-ai` (Chinese), `perplexity` (recency).
Model-backed, billed per call and token: `xai` (also X posts), `openai`, `anthropic`. Use for synthesis, not broad sweeps; cap with `maxUses` (anthropic) or `maxToolCalls` (openai).

Keys: `<NAME>_API_KEY` env var or config (`~/.config/web-search/config.json`, `%APPDATA%\web-search\config.json`, `./web-search.json`, `$WEBSEARCH_CONFIG`). Every provider accepts `baseUrl`, which replaces the whole endpoint.

## Failures

- HTTP 401: bad key, run `--check`. HTTP 429/500/502/503/504 are retried once (`Retry-After` over 10s: not retried); on repeated 429 switch provider or lower `--parallelism`.
- 0 results: other provider or `--all`. Parse error: read `<run-dir>/<provider>-raw.json`.

## References (load only the one needed)

- `references/providers/<name>.md`: provider quirks, limits, curl (use when Python is unavailable); `index.md` compares all
- `references/setup.md` getting keys; `base-urls.md` proxies; `platform-notes.md` OS issues
- `references/pipelines.md` jq/rg recipes; `result-schema.md` JSON fields; `multi-provider.md` fan-out, `fallback` chain
- `references/curl-recipes.md`: all providers' curl in one file
- Editing code: `scripts/websearch/`: `providers/{simple,llm,base}.py`, `config.py`, `net.py`, `run.py`, `output.py`, `cli.py`
