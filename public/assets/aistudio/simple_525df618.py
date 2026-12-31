from __future__ import annotations

import urllib.parse
from typing import Any

from .base import (_collect, _domain_query_filter, _get, _limit, _make_result, _post,
                   _bearer)


def build_duckduckgo(cfg, query, max_results, allowed, blocked):
    """DuckDuckGo Instant Answer API — free, no auth, official public API.

    Returns abstract + related topics, not full ranked web results. Best for
    factual lookups ("what is X", definitions, calculations).
    """
    return _get("duckduckgo", cfg, [
        ("q", _domain_query_filter(query, allowed, blocked)), ("format", "json"),
        ("no_html", "1"), ("skip_disambig", "1"), ("no_redirect", "1"),
    ])


def normalize_duckduckgo(payload):
    out: list[dict[str, Any]] = []
    seen_urls: set[str] = set()

    def _push(title: str | None, url: str | None, snippet: str | None) -> None:
        if not title or not url or url in seen_urls:
            return
        result = _make_result(title, url, snippet=snippet)
        if result:
            out.append(result)
            seen_urls.add(url)

    abstract_url = payload.get("AbstractURL")
    if isinstance(abstract_url, str) and abstract_url:
        _push(
            payload.get("Heading") or abstract_url,
            abstract_url,
            payload.get("AbstractText") or payload.get("Abstract"),
        )

    definition_url = payload.get("DefinitionURL")
    if isinstance(definition_url, str) and definition_url:
        _push(
            payload.get("DefinitionSource") or definition_url,
            definition_url,
            payload.get("Definition"),
        )

    answer = payload.get("Answer")
    if isinstance(answer, str) and answer.strip() and not out:
        out.append(
            {
                "title": payload.get("AnswerType") or "instant_answer",
                "url": payload.get("AbstractURL") or "https://duckduckgo.com/?q=" + urllib.parse.quote(payload.get("Heading") or ""),
                "snippet": answer,
            }
        )

    def _walk_topics(items: Any) -> None:
        if not isinstance(items, list):
            return
        for raw in items:
            if not isinstance(raw, dict):
                continue
            if "Topics" in raw and isinstance(raw["Topics"], list):
                _walk_topics(raw["Topics"])
                continue
            url = raw.get("FirstURL")
            text = raw.get("Text")
            if isinstance(url, str) and isinstance(text, str):
                title = text.split(" - ", 1)[0] if " - " in text else text
                _push(title, url, text)

    _walk_topics(payload.get("RelatedTopics"))
    _walk_topics(payload.get("Results"))

    return out


def build_mwmbl(cfg, query, max_results, allowed, blocked):
    """Free, no auth, small independent index."""
    return _get("mwmbl", cfg, [("s", _domain_query_filter(query, allowed, blocked))])


def normalize_mwmbl(payload):
    """MWMBL returns a top-level array (handled by http_request: wrapped as
    `{"_array": [...]}`). Each item has `url`, `title` (segments), `extract`
    (segments), `source`."""
    items = payload.get("_array") if "_array" in payload else None
    if items is None:
        # Some MWMBL deployments wrap results in {"results": [...]}.
        items = payload.get("results") or []
    out: list[dict[str, Any]] = []
    if not isinstance(items, list):
        return out
    for raw in items:
        if not isinstance(raw, dict):
            continue
        url = raw.get("url")
        title = _join_segments(raw.get("title"))
        extract = _join_segments(raw.get("extract"))
        source = raw.get("source") if isinstance(raw.get("source"), str) else None
        result = _make_result(title, url, snippet=extract or None, source=source)
        if result:
            out.append(result)
    return out


def _join_segments(raw: Any) -> str:
    """MWMBL `title` and `extract` are arrays of {value, is_bold} segments."""
    if isinstance(raw, str):
        return raw
    if not isinstance(raw, list):
        return ""
    parts: list[str] = []
    for seg in raw:
        if isinstance(seg, dict) and isinstance(seg.get("value"), str):
            parts.append(seg["value"])
        elif isinstance(seg, str):
            parts.append(seg)
    return "".join(parts).strip()


def build_exa(cfg, query, max_results, allowed, blocked):
    body: dict[str, Any] = {"query": query, "numResults": _limit("exa", max_results)}
    if allowed:
        body["includeDomains"] = allowed
    if blocked:
        body["excludeDomains"] = blocked
    return _post("exa", cfg, {"x-api-key": cfg.get("apiKey", "")}, body)


def normalize_exa(payload):
    items = [{**r, "snippet": r.get("text") or r.get("snippet")}
             for r in payload.get("results") or [] if isinstance(r, dict)]
    return _collect(items, score="score", date="publishedDate")


def build_tavily(cfg, query, max_results, allowed, blocked):
    body: dict[str, Any] = {"query": query, "max_results": _limit("tavily", max_results)}
    if allowed:
        body["include_domains"] = allowed
    if blocked:
        body["exclude_domains"] = blocked
    return _post("tavily", cfg, _bearer(cfg), body)


def normalize_tavily(payload):
    return _collect(payload.get("results"), snippet="content", score="score", date="published_date")


def build_brave(cfg, query, max_results, allowed, blocked):
    return _get("brave", cfg, [
        ("q", _domain_query_filter(query, allowed, blocked)),
        ("count", str(_limit("brave", max_results))),
    ], {"Accept": "application/json", "X-Subscription-Token": cfg.get("apiKey", "")})


def normalize_brave(payload):
    web = payload.get("web") if isinstance(payload.get("web"), dict) else {}
    return _collect(web.get("results"), snippet="description", date="page_age")


def build_serper(cfg, query, max_results, allowed, blocked):
    body = {"q": _domain_query_filter(query, allowed, blocked), "num": _limit("serper", max_results)}
    return _post("serper", cfg, {"X-API-KEY": cfg.get("apiKey", "")}, body)


def normalize_serper(payload):
    return _collect(payload.get("organic"), url="link", date="date")


def build_google_cse(cfg, query, max_results, allowed, blocked):
    return _get("google-cse", cfg, [
        ("q", _domain_query_filter(query, allowed, blocked)),
        ("key", cfg.get("apiKey", "")), ("cx", cfg.get("searchEngineId", "")),
        ("num", str(_limit("google-cse", max_results))),
    ])


def normalize_google_cse(payload):
    return _collect(payload.get("items"), url="link")


def build_z_ai(cfg, query, max_results, allowed, blocked):
    body: dict[str, Any] = {
        "search_engine": cfg.get("searchEngine") or "search-prime",
        "search_query": query,
        "count": _limit("z-ai", max_results),
    }
    if allowed:
        body["search_domain_filter"] = allowed[0]  # z-ai accepts one domain only
    return _post("z-ai", cfg, _bearer(cfg), body)


def normalize_z_ai(payload):
    return _collect(payload.get("search_result"), url="link", snippet="content",
                    source="media", date="publish_date")
