from __future__ import annotations

import json
import ssl
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Any

from .core import HTTP_TIMEOUT_SECONDS, VERSION, WebSearchError

_SSL_CONTEXT = ssl.create_default_context()


RETRY_STATUSES = frozenset({429, 500, 502, 503, 504})
RETRY_DEFAULT_SECONDS = 1.0
RETRY_MAX_SECONDS = 10.0


def _retry_delay(headers: Any) -> float | None:
    """Seconds to wait before the single retry, from `Retry-After`.

    Returns None when the server asks for longer than RETRY_MAX_SECONDS,
    because retrying earlier would only be rejected again.
    """
    value = headers.get("Retry-After") if headers else None
    if not value:
        return RETRY_DEFAULT_SECONDS
    try:
        seconds = float(value)
    except ValueError:
        try:
            seconds = (parsedate_to_datetime(value) - datetime.now(timezone.utc)).total_seconds()
        except (TypeError, ValueError):
            return RETRY_DEFAULT_SECONDS
    if not 0 <= seconds:
        return 0.0
    return seconds if seconds <= RETRY_MAX_SECONDS else None


def http_request(
    method: str,
    url: str,
    *,
    headers: dict[str, str] | None = None,
    body: dict[str, Any] | None = None,
    timeout: float = HTTP_TIMEOUT_SECONDS,
) -> tuple[int, dict[str, Any]]:
    """Send a JSON request and parse the JSON response.

    Returns (status_code, parsed_body). Raises ProviderError on transport or
    parse failures so that the caller can attribute the failure to a specific
    provider when running multiple in parallel.
    """
    request_headers = {"User-Agent": f"web-search-skill/{VERSION}", "Accept": "application/json"}
    if headers:
        request_headers.update(headers)

    data: bytes | None = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        request_headers.setdefault("Content-Type", "application/json")

    request = urllib.request.Request(url, data=data, headers=request_headers, method=method.upper())

    for attempt in (1, 2):
        try:
            with urllib.request.urlopen(request, timeout=timeout, context=_SSL_CONTEXT) as response:
                payload_bytes = response.read()
                status = response.getcode()
            break
        except urllib.error.HTTPError as exc:
            if attempt == 1 and exc.code in RETRY_STATUSES:
                delay = _retry_delay(exc.headers)
                if delay is not None:
                    time.sleep(delay)
                    continue
            # Body still useful: many providers return JSON error details.
            body_bytes = exc.read() if hasattr(exc, "read") else b""
            try:
                parsed = json.loads(body_bytes.decode("utf-8")) if body_bytes else {}
            except (json.JSONDecodeError, UnicodeDecodeError):
                parsed = {"_raw": body_bytes.decode("utf-8", errors="replace")}
            return exc.code, parsed
        except urllib.error.URLError as exc:
            raise WebSearchError(f"Network error contacting {url}: {exc}") from exc
        except TimeoutError as exc:
            raise WebSearchError(f"Timeout contacting {url} after {timeout}s") from exc

    if not payload_bytes:
        return status, {}
    try:
        parsed = json.loads(payload_bytes.decode("utf-8"))
    except json.JSONDecodeError as exc:
        raise WebSearchError(f"Non-JSON response from {url}: {exc}") from exc
    if not isinstance(parsed, dict):
        # Wrap arrays so downstream code can rely on dict access uniformly.
        parsed = {"_array": parsed}
    return status, parsed
