from __future__ import annotations

import os
import platform
import tempfile
from pathlib import Path
from typing import Any

VERSION = "0.1.0"

PROVIDERS: tuple[str, ...] = (
    "duckduckgo",  # Free, no API key required. Instant Answer API.
    "mwmbl",       # Free, no API key required. Independent open-source index.
    "exa",
    "tavily",
    "brave",
    "serper",
    "google-cse",
    "z-ai",
    "perplexity",
    "xai",
    "openai",
    "anthropic",
)

# Default endpoints. Each can be overridden per-provider via `baseUrl` in
# config.json (see config/config.example.json).
DEFAULT_ENDPOINTS: dict[str, str] = {
    "duckduckgo": "https://api.duckduckgo.com/",
    "mwmbl": "https://api.mwmbl.org/api/v1/search/",
    "exa": "https://api.exa.ai/search",
    "tavily": "https://api.tavily.com/search",
    "brave": "https://api.search.brave.com/res/v1/web/search",
    "serper": "https://google.serper.dev/search",
    "google-cse": "https://customsearch.googleapis.com/customsearch/v1",
    "z-ai": "https://api.z.ai/api/paas/v4/web_search",
    "perplexity": "https://api.perplexity.ai/search",
    "perplexity-sonar": "https://api.perplexity.ai/chat/completions",
    "xai": "https://api.x.ai/v1/responses",
    "openai": "https://api.openai.com/v1/responses",
    "anthropic": "https://api.anthropic.com/v1/messages",
}

# Sensible model defaults for providers that require a model. Overridable per
# config or per CLI flag. Picked to optimize cost-per-search:
#  - openai: gpt-5.4-mini — cheap, supports web_search tool, fast
#  - anthropic: claude-sonnet-4-6 — current GA Sonnet supporting web_search_20260209
#  - xai: grok-4.3 — xAI's general-recommendation model for tool calling
#  - perplexity: sonar-pro — only used in sonar mode (model explicitly set)
DEFAULT_MODELS: dict[str, str] = {
    "xai": "grok-4.3",
    "openai": "gpt-5.4-mini",
    "anthropic": "claude-sonnet-4-6",
    "perplexity": "sonar-pro",
}

ANTHROPIC_TOOL_VERSION = "web_search_20260209"
ANTHROPIC_API_VERSION = "2023-06-01"

# Per-provider server-side max_results cap. We clamp client-side so callers do
# not get surprised by silent truncation downstream.
MAX_RESULTS_CAPS: dict[str, int] = {
    "duckduckgo": 30,  # Instant Answer + RelatedTopics — server returns variable count
    "mwmbl": 20,       # Small index — usually returns <20 anyway
    "exa": 20,
    "tavily": 20,
    "brave": 20,
    "serper": 20,
    "google-cse": 10,
    "z-ai": 50,
    "perplexity": 20,
    "xai": 20,  # the model decides; cap is informational
    "openai": 20,
    "anthropic": 20,
}

# Standard env var fallbacks. Each tuple is checked in order; first non-empty
# wins. Config file values take priority over env vars.
ENV_KEY_MAP: dict[str, tuple[str, ...]] = {
    # duckduckgo and mwmbl have no env keys — they require no auth.
    "exa": ("EXA_API_KEY",),
    "tavily": ("TAVILY_API_KEY",),
    "brave": ("BRAVE_API_KEY", "BRAVE_SEARCH_API_KEY"),
    "serper": ("SERPER_API_KEY",),
    "google-cse": ("GOOGLE_CSE_API_KEY", "GOOGLE_API_KEY"),
    "z-ai": ("Z_AI_API_KEY", "ZAI_API_KEY", "ZHIPU_API_KEY"),
    "perplexity": ("PERPLEXITY_API_KEY", "PPLX_API_KEY"),
    "xai": ("XAI_API_KEY",),
    "openai": ("OPENAI_API_KEY",),
    "anthropic": ("ANTHROPIC_API_KEY",),
}


def _platform_tmp_root() -> Path:
    """Return the host-appropriate root directory for run output.

    Resolution order:
      1. `$WEBSEARCH_TMP_DIR` if explicitly set (any OS)
      2. macOS / Linux: `/tmp/web-search`
      3. Windows / others: `<tempfile.gettempdir()>/web-search`

    `tempfile.gettempdir()` honors `$TMPDIR`, `$TEMP`, `$TMP`, and falls back
    to platform-appropriate defaults (`C:\\Users\\<user>\\AppData\\Local\\Temp`
    on Windows, `/tmp` on POSIX, `/var/folders/.../T` on macOS sandboxes).
    """
    explicit = os.environ.get("WEBSEARCH_TMP_DIR")
    if explicit:
        return Path(explicit).expanduser()
    if platform.system() in ("Darwin", "Linux"):
        return Path("/tmp/web-search")
    return Path(tempfile.gettempdir()) / "web-search"


DEFAULT_TMP_DIR = _platform_tmp_root()

# HTTP timeouts (connect + read combined into a single value because urllib
# does not split them). Generous defaults — model-backed providers can take
# 30 s for a single search call.
HTTP_TIMEOUT_SECONDS = float(os.environ.get("WEBSEARCH_HTTP_TIMEOUT", "60"))


class WebSearchError(Exception):
    """Base error for the skill."""


class ConfigError(WebSearchError):
    """Configuration is missing, invalid, or contradictory."""


class ProviderError(WebSearchError):
    """A specific provider call failed. Carries the provider name and HTTP status if any."""

    def __init__(self, provider: str, message: str, *, status: int | None = None) -> None:
        super().__init__(f"[{provider}] {message}")
        self.provider = provider
        self.status = status


def _truthy_str(value: Any) -> bool:
    return isinstance(value, str) and value.strip() not in ("", "null", "None")


_NO_AUTH_PROVIDERS: frozenset[str] = frozenset({"duckduckgo", "mwmbl"})


def _has_credentials(provider: str, cfg: Any) -> bool:
    if provider in _NO_AUTH_PROVIDERS:
        # Always available — no key required. Treated as "configured" so they
        # show up in --list-providers and --all.
        return True
    if not isinstance(cfg, dict):
        return False
    if provider == "google-cse":
        return _truthy_str(cfg.get("apiKey")) and _truthy_str(cfg.get("searchEngineId"))
    # Exa formerly accepted anonymous calls but as of 2026 returns 402 Payment
    # Required without a key. Treat it like every other paid provider.
    return _truthy_str(cfg.get("apiKey"))


# --------------------------------------------------------------------------- #
# HTTP client
