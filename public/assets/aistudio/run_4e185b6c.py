from __future__ import annotations

import json
import re
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .core import PROVIDERS, ProviderError, WebSearchError, _has_credentials
from .net import http_request
from .providers import PROVIDER_BUILDERS, PROVIDER_NORMALIZERS

def search_one(
    provider: str,
    cfg: dict[str, Any],
    *,
    query: str,
    max_results: int,
    allowed_domains: list[str] | None,
    blocked_domains: list[str] | None,
    output_dir: Path,
) -> dict[str, Any]:
    """Run a single provider, write raw + normalized JSON to disk, return manifest."""
    if provider not in PROVIDER_BUILDERS:
        raise ProviderError(provider, f"Unknown provider. Supported: {', '.join(PROVIDERS)}")
    if not _has_credentials(provider, cfg):
        raise ProviderError(provider, "Missing credentials. See references/setup.md")

    started = time.monotonic()
    started_at = datetime.now(timezone.utc).isoformat(timespec="seconds")

    method, url, headers, body = PROVIDER_BUILDERS[provider](
        cfg, query, max_results, allowed_domains, blocked_domains
    )

    try:
        status, payload = http_request(method, url, headers=headers, body=body)
    except WebSearchError as exc:
        raise ProviderError(provider, str(exc)) from exc

    duration_ms = int((time.monotonic() - started) * 1000)

    if status >= 400:
        # Surface API errors with provider context.
        message = _extract_error_message(payload) or f"HTTP {status}"
        # Still write the raw response to disk so the caller can inspect it.
        raw_path = output_dir / f"{provider}-raw.json"
        raw_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
        raise ProviderError(provider, message, status=status)

    raw_path = output_dir / f"{provider}-raw.json"
    raw_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")

    try:
        normalized = PROVIDER_NORMALIZERS[provider](payload)
    except Exception as exc:  # noqa: BLE001 — keep parse failures recoverable
        raise ProviderError(provider, f"Failed to parse response: {exc}") from exc

    truncated = len(normalized) > max_results
    if truncated:
        normalized = normalized[:max_results]

    result_path = output_dir / f"{provider}.json"
    manifest = {
        "provider": provider,
        "query": query,
        "endpoint": url,
        "method": method,
        "status": status,
        "startedAt": started_at,
        "durationMs": duration_ms,
        "maxResults": max_results,
        "truncated": truncated,
        "results": normalized,
        "files": {
            "raw": str(raw_path),
            "normalized": str(result_path),
        },
    }
    result_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    return manifest


def _extract_error_message(payload: dict[str, Any]) -> str | None:
    if not isinstance(payload, dict):
        return None
    err = payload.get("error")
    if isinstance(err, dict):
        message = err.get("message") or err.get("type")
        if isinstance(message, str):
            return message
    if isinstance(err, str):
        return err
    if isinstance(payload.get("message"), str):
        return payload["message"]
    if isinstance(payload.get("_raw"), str):
        return payload["_raw"][:500]
    return None


def search_with_fallback(
    chain: list[str],
    config: dict[str, Any],
    *,
    query: str,
    max_results: int,
    allowed_domains: list[str] | None,
    blocked_domains: list[str] | None,
    output_dir: Path,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Run providers sequentially in chain order, stopping at the first that
    returns a non-empty result list.

    Earlier failures are captured in `errors[]` so the caller can see what
    was tried. The successful manifest (if any) is the only entry in
    `manifests[]`.
    """
    output_dir.mkdir(parents=True, exist_ok=True)
    manifests: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []

    for provider in chain:
        outcome = _run_one_safely(
            provider,
            config,
            query,
            max_results,
            allowed_domains,
            blocked_domains,
            output_dir,
        )
        if isinstance(outcome, ProviderError):
            errors.append(
                {"provider": outcome.provider, "error": str(outcome), "status": outcome.status}
            )
            continue
        if outcome.get("results"):
            manifests.append(outcome)
            return manifests, errors
        # 200 OK but zero results — record as a soft fallthrough and try the
        # next provider. Keep the manifest available in `errors` so callers
        # can still inspect what came back.
        errors.append(
            {
                "provider": provider,
                "error": "0 results — falling through to next in chain",
                "status": outcome.get("status"),
            }
        )

    return manifests, errors


def search_many(
    providers: list[str],
    config: dict[str, Any],
    *,
    query: str,
    max_results: int,
    allowed_domains: list[str] | None,
    blocked_domains: list[str] | None,
    output_dir: Path,
    parallelism: int,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Run multiple providers concurrently using a thread pool.

    Threads are the right primitive here. Every provider call is a single
    HTTP request, so we are I/O-bound, the GIL is released while urllib
    waits on the socket, and thread startup is free relative to the 300 ms-
    30 s a real API call takes.
    """
    output_dir.mkdir(parents=True, exist_ok=True)
    manifests: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []

    workers = max(1, min(parallelism, len(providers)))
    if workers == 1:
        for provider in providers:
            manifest_or_error = _run_one_safely(
                provider, config, query, max_results, allowed_domains, blocked_domains, output_dir
            )
            if isinstance(manifest_or_error, ProviderError):
                errors.append({"provider": manifest_or_error.provider, "error": str(manifest_or_error), "status": manifest_or_error.status})
            else:
                manifests.append(manifest_or_error)
        return manifests, errors

    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {
            pool.submit(
                _run_one_safely,
                provider,
                config,
                query,
                max_results,
                allowed_domains,
                blocked_domains,
                output_dir,
            ): provider
            for provider in providers
        }
        for future in as_completed(futures):
            outcome = future.result()
            if isinstance(outcome, ProviderError):
                errors.append({"provider": outcome.provider, "error": str(outcome), "status": outcome.status})
            else:
                manifests.append(outcome)
    return manifests, errors


def _run_one_safely(
    provider: str,
    config: dict[str, Any],
    query: str,
    max_results: int,
    allowed: list[str] | None,
    blocked: list[str] | None,
    output_dir: Path,
) -> dict[str, Any] | ProviderError:
    try:
        return search_one(
            provider,
            (config["providers"].get(provider) or {}),
            query=query,
            max_results=max_results,
            allowed_domains=allowed,
            blocked_domains=blocked,
            output_dir=output_dir,
        )
    except ProviderError as exc:
        return exc
    except Exception as exc:  # noqa: BLE001 — bubble up as ProviderError
        return ProviderError(provider, f"Unexpected error: {exc}")

RRF_K = 60


def _url_key(url: str) -> str:
    """Comparison key for dedupe: ignores scheme, `www.`, default ports,
    fragment, trailing slash and `utm_*` tracking parameters."""
    try:
        parts = urllib.parse.urlsplit(url)
        host = re.sub(r":(80|443)$", "", parts.netloc.lower())
    except ValueError:
        return url
    host = re.sub(r"^www\.", "", host)
    query = "&".join(q for q in parts.query.split("&") if q and not q.lower().startswith("utm_"))
    return f"{host}{parts.path.rstrip('/')}?{query}"


def merge_results(manifests: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Reciprocal rank fusion: each provider adds 1/(RRF_K + rank) to a URL."""
    merged: dict[str, dict[str, Any]] = {}
    # Sort so ties and field choice do not depend on which thread finished first.
    for manifest in sorted(manifests, key=lambda m: PROVIDERS.index(m["provider"])):
        provider = manifest["provider"]
        for rank, item in enumerate(manifest.get("results") or [], 1):
            entry = merged.setdefault(
                _url_key(item["url"]),
                {"title": item["title"], "url": item["url"], "providers": [], "rrfScore": 0.0},
            )
            if provider in entry["providers"]:
                continue
            entry["providers"].append(provider)
            entry["rrfScore"] += 1.0 / (RRF_K + rank)
            for field in ("snippet", "publishedAt"):
                if item.get(field):
                    entry.setdefault(field, item[field])
    return sorted(merged.values(), key=lambda e: -e["rrfScore"])
