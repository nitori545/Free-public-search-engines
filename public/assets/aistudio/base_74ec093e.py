"""Shared helpers for provider request builders and normalizers."""
from __future__ import annotations

import urllib.parse
from typing import Any

from ..core import DEFAULT_ENDPOINTS, MAX_RESULTS_CAPS


def _make_result(title, url, *, snippet=None, score=None, source=None, published_at=None):
    """Canonical result item; None when title or url is missing."""
    if not title or not url:
        return None
    item: dict[str, Any] = {"title": title.strip(), "url": url.strip()}
    if snippet:
        item["snippet"] = snippet.strip()
    if score is not None:
        item["score"] = float(score)
    if source:
        item["source"] = source.strip()
    if published_at:
        item["publishedAt"] = published_at.strip()
    return item


def _str(value):
    return value if isinstance(value, str) else None


def _num(value):
    return value if isinstance(value, (int, float)) else None


def _dicts(items):
    return [x for x in items or [] if isinstance(x, dict)]


def _collect(items, *, url="url", snippet="snippet", date=None, source=None, score=None):
    """Map a provider's result list to canonical items. Arguments are field names."""
    out = []
    for raw in _dicts(items):
        result = _make_result(
            raw.get("title"),
            raw.get(url),
            snippet=raw.get(snippet),
            score=_num(raw.get(score)) if score else None,
            source=_str(raw.get(source)) if source else None,
            published_at=_str(raw.get(date)) if date else None,
        )
        if result:
            out.append(result)
    return out


def _resolve_endpoint(provider, cfg, *, key="baseUrl"):
    explicit = cfg.get(key)
    if isinstance(explicit, str) and explicit.strip():
        return explicit.strip()
    return DEFAULT_ENDPOINTS[provider]


def _domain_query_filter(query, allowed, blocked):
    """`site:` / `-site:` operators for providers without domain filter fields."""
    return " ".join([query] + [f"site:{d}" for d in allowed or []] + [f"-site:{d}" for d in blocked or []])


def _limit(provider, value):
    return max(1, min(MAX_RESULTS_CAPS[provider], int(value)))


def _get(provider, cfg, params, headers=None):
    parsed = urllib.parse.urlsplit(_resolve_endpoint(provider, cfg))
    qs = urllib.parse.parse_qsl(parsed.query) + list(params)
    url = urllib.parse.urlunsplit(parsed._replace(query=urllib.parse.urlencode(qs)))
    return ("GET", url, headers or {"Accept": "application/json"}, None)


def _post(provider, cfg, headers, body):
    return ("POST", _resolve_endpoint(provider, cfg), {"Content-Type": "application/json", **headers}, body)


def _bearer(cfg):
    return {"Authorization": f"Bearer {cfg.get('apiKey', '')}"}
