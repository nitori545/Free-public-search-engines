from __future__ import annotations

import urllib.parse
from typing import Any

import re

from ..core import ANTHROPIC_API_VERSION, ANTHROPIC_TOOL_VERSION, DEFAULT_ENDPOINTS, DEFAULT_MODELS, _truthy_str
from .base import _bearer, _collect, _limit, _make_result, _post


def build_perplexity(cfg, query, max_results, allowed, blocked):
    headers = {"Content-Type": "application/json", **_bearer(cfg)}
    model = cfg.get("model")

    if _truthy_str(model):
        # User explicitly requested chat-completions/sonar mode.
        sonar_url = cfg.get("baseUrl") if _truthy_str(cfg.get("baseUrl")) else DEFAULT_ENDPOINTS[
            "perplexity-sonar"
        ]
        body: dict[str, Any] = {
            "model": model,
            "messages": [{"role": "user", "content": query}],
        }
        domain_filter: list[str] | None = None
        if allowed:
            domain_filter = list(allowed)
        elif blocked:
            domain_filter = [f"-{d}" for d in blocked]
        if domain_filter:
            body["search_domain_filter"] = domain_filter
        return ("POST", sonar_url, headers, body)

    # Pure /search endpoint — no model required.
    body = {"query": query, "max_results": _limit("perplexity", max_results)}
    if allowed:
        body["search_domain_filter"] = allowed
    elif blocked:
        body["search_domain_filter"] = [f"-{d}" for d in blocked]
    if cfg.get("country"):
        body["country"] = cfg["country"]
    if cfg.get("recency"):
        body["search_recency_filter"] = cfg["recency"]
    return _post("perplexity", cfg, headers, body)


def normalize_perplexity(payload):
    # /search returns `results`; sonar mode returns `search_results`, then bare `citations`.
    if isinstance(payload.get("results"), list):
        items = [{**r, "date": r.get("date") or r.get("last_updated")}
                 for r in payload["results"] if isinstance(r, dict)]
        out = _collect(items, date="date")
        if out:
            return out
    if isinstance(payload.get("search_results"), list):
        out = _collect(payload["search_results"], date="date", source="source")
        if out:
            return out
    cites = payload.get("citations")
    urls = [c for c in cites if isinstance(c, str)] if isinstance(cites, list) else []
    return [r for r in (_make_result(u, u) for u in urls) if r]


def build_xai(cfg, query, max_results, allowed, blocked):
    web_search_tool: dict[str, Any] = {"type": "web_search"}
    if allowed:
        web_search_tool["filters"] = {"allowed_domains": list(allowed[:5])}
    elif blocked:
        web_search_tool["filters"] = {"excluded_domains": list(blocked[:5])}
    body = {
        "model": cfg.get("model") or DEFAULT_MODELS["xai"],
        "input": query,
        "tools": [web_search_tool],
        "tool_choice": "required",
    }
    return _post("xai", cfg, _bearer(cfg), body)


def build_openai(cfg, query, max_results, allowed, blocked):
    web_search_tool: dict[str, Any] = {"type": "web_search"}
    mode = (cfg.get("mode") or "live").lower()
    web_search_tool["external_web_access"] = mode != "cached"
    if cfg.get("searchContextSize"):
        web_search_tool["search_context_size"] = cfg["searchContextSize"]
    if allowed:
        web_search_tool["filters"] = {"allowed_domains": list(allowed[:100])}
    elif blocked:
        web_search_tool["filters"] = {"blocked_domains": list(blocked[:100])}
    if isinstance(cfg.get("userLocation"), dict):
        web_search_tool["user_location"] = {"type": "approximate", **cfg["userLocation"]}
    body = {
        "model": cfg.get("model") or DEFAULT_MODELS["openai"],
        "input": query,
        "tools": [web_search_tool],
        "tool_choice": "required",
    }
    if cfg.get("maxToolCalls"):
        body["max_tool_calls"] = int(cfg["maxToolCalls"])
    return _post("openai", cfg, _bearer(cfg), body)


def normalize_responses_api(payload: dict[str, Any], *, fallback_provider: str | None = None) -> list[dict[str, Any]]:
    """Normalize OpenAI-style Responses API output (used by xai + openai).

    Walks `output[]` for two distinct sources of URLs:

      * `message.content[].annotations[]` — direct OpenAI / xAI shape, gives
        `title`, `url`, and `cited_text`.
      * `web_search_call.action` — present in three forms in the wild:
          - `action.type == "search"`     : has `queries[]`, no URL
          - `action.type == "open_page"`  : has `url`
          - `action.type == "find_in_page"`: has `url` and `pattern`
          - `action.sources[]`            : xAI legacy shape with title+url

    Some OpenAI-compatible proxies / gateways return empty annotations and
    expose URLs only through `action.url` (open_page / find_in_page
    actions). Direct OpenAI returns rich annotations. Both must work.

    Final fallback: top-level `citations[]` (xAI legacy bare-URL list).
    """
    out: list[dict[str, Any]] = []
    output = payload.get("output") if isinstance(payload.get("output"), list) else []

    text = ""
    annotations: list[Any] = []
    pages_visited: list[tuple[str, str | None]] = []  # (url, optional title)
    sources_from_call: list[Any] = []

    for item in output:
        if not isinstance(item, dict):
            continue
        item_type = item.get("type")
        if item_type == "web_search_call":
            action = item.get("action") if isinstance(item.get("action"), dict) else {}
            for src in action.get("sources") or []:
                if isinstance(src, dict):
                    sources_from_call.append(src)
            url = action.get("url") if isinstance(action.get("url"), str) else None
            if url:
                pages_visited.append((url, action.get("title") if isinstance(action.get("title"), str) else None))
        elif item_type == "message":
            for content in item.get("content") or []:
                if not isinstance(content, dict):
                    continue
                if content.get("type") in ("output_text", "text") and isinstance(content.get("text"), str):
                    text = content["text"]
                if isinstance(content.get("annotations"), list):
                    annotations.extend(content["annotations"])

    snippet_default = text or None

    # Prefer annotations because they include title + cited span.
    for ann in annotations:
        if not isinstance(ann, dict):
            continue
        if ann.get("type") in ("url_citation", "web_search_result_location"):
            cited = ann.get("cited_text") if isinstance(ann.get("cited_text"), str) else None
            result = _make_result(
                ann.get("title") or ann.get("url"),
                ann.get("url"),
                snippet=cited or snippet_default,
            )
            if result:
                out.append(result)

    if out:
        return out

    # Proxy/gateway path: use the URLs the model actually opened during the
    # search (open_page / find_in_page actions).
    seen_urls: set[str] = set()
    for url, title in pages_visited:
        if url in seen_urls:
            continue
        seen_urls.add(url)
        display_title = title or _title_from_url(url)
        result = _make_result(display_title, url, snippet=snippet_default)
        if result:
            out.append(result)
    if out:
        return out

    # xAI legacy: web_search_call.action.sources[]
    for src in sources_from_call:
        url = src.get("url")
        if not isinstance(url, str) or url in seen_urls:
            continue
        seen_urls.add(url)
        title = src.get("title") or url
        result = _make_result(title, url, snippet=snippet_default)
        if result:
            out.append(result)
    if out:
        return out

    # Fallback: top-level citations[] (xAI legacy bare-URL list).
    citations = payload.get("citations") if isinstance(payload.get("citations"), list) else []
    for raw in citations:
        url = raw if isinstance(raw, str) else (raw.get("url") if isinstance(raw, dict) else None)
        if not isinstance(url, str) or url in seen_urls:
            continue
        seen_urls.add(url)
        title = (raw.get("title") if isinstance(raw, dict) else None) or url
        result = _make_result(title, url, snippet=snippet_default)
        if result:
            out.append(result)
    if out:
        return out

    # Last-resort fallback: extract URLs the model cited inside its synthesis
    # text. Hits the case where the model used web_search internally but did
    # not emit explicit `open_page` actions or `url_citation` annotations
    # (observed with some proxy responses to conceptual queries). Prefer
    # markdown links `[label](url)` for clean titles, then bare URLs.
    if text:
        # `[label](https://...)` — capture label and URL.
        for label, url in re.findall(r"\[([^\]]+)\]\((https?://[^\s)]+)\)", text):
            url = url.rstrip(".,;:")
            if url in seen_urls:
                continue
            seen_urls.add(url)
            result = _make_result(label.strip() or _title_from_url(url), url, snippet=snippet_default)
            if result:
                out.append(result)
        # Bare URLs not already captured above.
        for url in re.findall(r"https?://[^\s)>\]]+", text):
            url = url.rstrip(".,;:)")
            if url in seen_urls:
                continue
            seen_urls.add(url)
            result = _make_result(_title_from_url(url), url, snippet=snippet_default)
            if result:
                out.append(result)
    return out


def _title_from_url(url: str) -> str:
    try:
        parsed = urllib.parse.urlsplit(url)
        host = parsed.netloc or url
        path = parsed.path.rstrip("/")
        if path:
            tail = path.rsplit("/", 1)[-1]
            return f"{host} — {tail}" if tail else host
        return host
    except Exception:  # noqa: BLE001
        return url


def build_anthropic(cfg, query, max_results, allowed, blocked):
    headers = {
        "x-api-key": cfg.get("apiKey", ""),
        "anthropic-version": ANTHROPIC_API_VERSION,
    }
    web_search_tool: dict[str, Any] = {
        "type": cfg.get("toolVersion") or ANTHROPIC_TOOL_VERSION,
        "name": "web_search",
    }
    max_uses = cfg.get("maxUses")
    if isinstance(max_uses, int) and max_uses > 0:
        web_search_tool["max_uses"] = max_uses
    if allowed:
        web_search_tool["allowed_domains"] = list(allowed)
    elif blocked:
        web_search_tool["blocked_domains"] = list(blocked)
    if isinstance(cfg.get("userLocation"), dict):
        web_search_tool["user_location"] = {"type": "approximate", **cfg["userLocation"]}

    body = {
        "model": cfg.get("model") or DEFAULT_MODELS["anthropic"],
        "max_tokens": int(cfg.get("maxTokens") or 2048),
        "messages": [{"role": "user", "content": query}],
        "tools": [web_search_tool],
    }
    return _post("anthropic", cfg, headers, body)


def normalize_anthropic(payload: dict[str, Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen_urls: set[str] = set()

    final_text_pieces: list[str] = []
    citations: list[dict[str, Any]] = []
    raw_results: list[dict[str, Any]] = []

    for block in payload.get("content") or []:
        if not isinstance(block, dict):
            continue
        block_type = block.get("type")
        if block_type == "text" and isinstance(block.get("text"), str):
            final_text_pieces.append(block["text"])
            for citation in block.get("citations") or []:
                if isinstance(citation, dict):
                    citations.append(citation)
        elif block_type == "web_search_tool_result":
            inner = block.get("content")
            if isinstance(inner, list):
                for raw in inner:
                    if isinstance(raw, dict) and raw.get("type") == "web_search_result":
                        raw_results.append(raw)

    text = "\n\n".join(final_text_pieces).strip() or None

    # Build canonical results from raw_results, enriched with cited_text from citations.
    citation_by_url: dict[str, str] = {}
    for citation in citations:
        url = citation.get("url")
        cited = citation.get("cited_text")
        if isinstance(url, str) and isinstance(cited, str) and url not in citation_by_url:
            citation_by_url[url] = cited

    for raw in raw_results:
        url = raw.get("url")
        if not isinstance(url, str) or url in seen_urls:
            continue
        seen_urls.add(url)
        result = _make_result(
            raw.get("title"),
            url,
            snippet=citation_by_url.get(url) or text,
            published_at=raw.get("page_age") if isinstance(raw.get("page_age"), str) else None,
        )
        if result:
            out.append(result)

    # If raw web_search_tool_result was empty (rare; tool refused) but citations
    # exist, build results from citations.
    if not out:
        for citation in citations:
            url = citation.get("url")
            if not isinstance(url, str) or url in seen_urls:
                continue
            seen_urls.add(url)
            result = _make_result(
                citation.get("title") or url,
                url,
                snippet=citation.get("cited_text") if isinstance(citation.get("cited_text"), str) else text,
            )
            if result:
                out.append(result)
    return out
