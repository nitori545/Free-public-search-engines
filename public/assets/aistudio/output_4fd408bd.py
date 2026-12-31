"""Terminal output. Compact by default; print_verbose keeps the long form."""
from __future__ import annotations

import html
import re
import urllib.parse

_TAGS = re.compile(r"</?(?:strong|em|b|i|br|mark)\s*/?>", re.I)


def clip(text, limit):
    text = re.sub(r"\s+", " ", text).strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def clean(text, limit):
    return clip(html.unescape(_TAGS.sub("", text)), limit)


def short_url(url):
    """Drop utm_* tracking parameters."""
    try:
        parts = urllib.parse.urlsplit(url)
    except ValueError:
        return url
    query = "&".join(q for q in parts.query.split("&") if not q.lower().startswith("utm_"))
    return urllib.parse.urlunsplit(parts._replace(query=query))


def items(payload):
    """The numbered list shown to the reader: merged if 2+ providers returned results."""
    manifests = payload.get("manifests") or []
    if sum(1 for m in manifests if m.get("results")) > 1:
        return payload["merged"]
    return [r for m in manifests for r in m.get("results") or []]


def answers(payload):
    """Synthesized answers: snippets a model-backed provider repeats across its results."""
    found = []
    for m in payload.get("manifests") or []:
        if m.get("provider") in ("xai", "openai", "anthropic"):
            texts = [r.get("snippet") for r in m.get("results") or []]
            found += [t for t in dict.fromkeys(texts) if t and texts.count(t) > 1 and t not in found]
    return found


def print_errors(errors, limit=None):
    if errors:
        print("=== ERRORS ===")
        for err in errors:
            print(f"[{err['provider']}] {clip(err['error'], limit) if limit else err['error']}")


def print_preview(payload, max_results, snippet=160):
    manifests = payload["manifests"]
    every = items(payload)
    single = len([m for m in manifests if m.get("results")]) <= 1
    rows = every if single else every[:max_results]
    if manifests:
        stats = "; ".join(f"{m['provider']} {len(m.get('results') or [])} {m['durationMs']}ms" for m in manifests)
        print(f"=== {stats} ===")
    repeated = answers(payload) if snippet else []
    for text in repeated:
        print(f"ANSWER: {clean(text, snippet * 4)}")
    for n, row in enumerate(rows, 1):
        tag = f" [{','.join(row['providers'])}]" if "providers" in row else ""
        print(f"{n}. {clean(row['title'], 100)}{tag}\n{short_url(row['url'])}")
        text = row.get("snippet")
        if snippet and text and text not in repeated:
            print(clean(text, snippet))
    if len(every) > len(rows):
        print(f"+{len(every) - len(rows)} more: scripts/results -f RESULT_FILE")
    print_errors(payload["errors"], 200)


def print_footer(payload, path):
    print(f"RESULT_FILE: {path}")
    if payload["execMode"] == "fallback":
        tried = ",".join(e["provider"] for e in payload["errors"])
        print("MODE: fallback" + (f" FALLBACK_TRIED: {tried}" if tried else ""))


def print_verbose(payload, path, max_results):
    manifests, errors = payload["manifests"], payload["errors"]
    for m in manifests:
        results = m.get("results") or []
        print(f"\n=== {m['provider']} ({len(results)} results, {m['durationMs']}ms) ===")
        for n, row in enumerate(results, 1):
            print(f"  [{n}] {row.get('title') or '(no title)'}\n      {row.get('url') or ''}")
            if row.get("snippet"):
                print(f"      {clip(row['snippet'], 200)}")
    if errors:
        print()
        print("=== ERRORS ===")
        for err in errors:
            print(f"  [{err['provider']}] {err['error']}")
    if sum(1 for m in manifests if m.get("results")) > 1:
        print("\n=== MERGED ===")
        for n, row in enumerate(payload["merged"][:max_results], 1):
            print(f"  [{n}] {row['title']} ({','.join(row['providers'])})\n      {row['url']}")
    verbose_footer(payload, path)


def verbose_footer(payload, path):
    manifests, errors = payload["manifests"], payload["errors"]
    print("\n--- WEBSEARCH ---")
    print(f"RESULT_FILE: {path}")
    print(f"RUN_DIR: {payload['runDir']}")
    print(f"MODE: {payload['execMode']}")
    print(f"PROVIDERS: {','.join(m['provider'] for m in manifests)}")
    print(f"TOTAL_RESULTS: {sum(len(m.get('results') or []) for m in manifests)}")
    if errors:
        print(f"FALLBACK_TRIED: {','.join(e['provider'] for e in errors)}")
