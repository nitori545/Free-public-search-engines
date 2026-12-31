from __future__ import annotations

import json
import os
import platform
from pathlib import Path
from typing import Any

from .core import ENV_KEY_MAP, ConfigError, _has_credentials, _NO_AUTH_PROVIDERS, _truthy_str

def _platform_config_paths() -> tuple[str, ...]:
    """Return the standard config-file search order for the host OS.

    Layered so users on each OS can drop config in the natural place:
      * macOS / Linux  : XDG `~/.config/web-search/config.json`, then `~/.web-search.json`
      * Windows        : `%APPDATA%\\web-search\\config.json`, then `~/AppData/Roaming/web-search/config.json`
                         (the second form is what `Path.home()` resolves to when APPDATA is unset)
      * All platforms  : `./web-search.json` and `./.web-search.json` for project-local overrides
    """
    paths: list[str] = []
    home = Path.home()
    if platform.system() == "Windows":
        appdata = os.environ.get("APPDATA")
        if appdata:
            paths.append(str(Path(appdata) / "web-search" / "config.json"))
        paths.append(str(home / "AppData" / "Roaming" / "web-search" / "config.json"))
    paths.append(str(home / ".config" / "web-search" / "config.json"))
    paths.append(str(home / ".web-search.json"))
    paths.append("./web-search.json")
    paths.append("./.web-search.json")
    # Drop duplicates while preserving order.
    seen: set[str] = set()
    deduped: list[str] = []
    for path in paths:
        if path not in seen:
            seen.add(path)
            deduped.append(path)
    return tuple(deduped)


CONFIG_PATHS: tuple[str, ...] = _platform_config_paths()


def _read_json_file(path: str | Path) -> dict[str, Any] | None:
    p = Path(path).expanduser()
    if not p.is_file():
        return None
    try:
        text = p.read_text(encoding="utf-8")
    except OSError as exc:
        raise ConfigError(f"Cannot read config file {p}: {exc}") from exc
    try:
        loaded = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ConfigError(f"Invalid JSON in {p}: {exc}") from exc
    if not isinstance(loaded, dict):
        raise ConfigError(f"Config file {p} must contain a JSON object at the top level.")
    return _strip_doc_keys(loaded)


def _strip_doc_keys(obj: Any) -> Any:
    """Drop keys that start with `$` (treated as documentation/comments).

    This lets us ship a heavily commented config example while keeping the
    runtime dict clean.
    """
    if isinstance(obj, dict):
        return {k: _strip_doc_keys(v) for k, v in obj.items() if not k.startswith("$")}
    if isinstance(obj, list):
        return [_strip_doc_keys(v) for v in obj]
    return obj


def load_config(explicit_path: str | None) -> dict[str, Any]:
    """Locate and merge config from CLI -> $WEBSEARCH_CONFIG -> standard paths.

    Returns a dict shaped like config/config.example.json with `_source`
    annotated for the chosen file (or `None` if no file was found).

    Env-var API keys are merged as a fallback ONLY for providers not already
    configured via the file.
    """
    candidates: list[str] = []
    if explicit_path:
        candidates.append(explicit_path)
    env_path = os.environ.get("WEBSEARCH_CONFIG")
    if env_path:
        candidates.append(env_path)
    candidates.extend(CONFIG_PATHS)

    config: dict[str, Any] = {}
    source: str | None = None
    for path in candidates:
        loaded = _read_json_file(path)
        if loaded is not None:
            config = loaded
            source = str(Path(path).expanduser())
            break

    config.setdefault("providers", {})
    if not isinstance(config["providers"], dict):
        raise ConfigError("`providers` must be a JSON object.")

    # Env-var fallback merge: only applies if the provider is missing from the
    # config file. This means a config file with `"providers": {}` will still
    # pick up env vars, but a config file that explicitly maps a provider to
    # `null` or `false` is respected.
    for provider, env_names in ENV_KEY_MAP.items():
        if provider in config["providers"]:
            existing = config["providers"][provider]
            # If config has an entry but no apiKey, allow env to fill the gap.
            if isinstance(existing, dict) and not _truthy_str(existing.get("apiKey")):
                for env_name in env_names:
                    value = os.environ.get(env_name)
                    if value:
                        existing["apiKey"] = value
                        break
            continue
        for env_name in env_names:
            value = os.environ.get(env_name)
            if value:
                config["providers"][provider] = {"apiKey": value}
                break

    # Google CSE special case: needs both apiKey and searchEngineId.
    if "google-cse" in config["providers"]:
        gcse = config["providers"]["google-cse"]
        if isinstance(gcse, dict) and not _truthy_str(gcse.get("searchEngineId")):
            engine_id = os.environ.get("GOOGLE_CSE_ID") or os.environ.get(
                "GOOGLE_SEARCH_ENGINE_ID"
            )
            if engine_id:
                gcse["searchEngineId"] = engine_id

    config["_source"] = source
    config.setdefault("default", _pick_default_provider(config["providers"]))
    config.setdefault("maxResults", 10)
    return config


def _pick_default_provider(providers: dict[str, Any]) -> str | None:
    """Pick a sensible default if the config file did not specify one.

    Prefers native zero-config providers (DuckDuckGo, MWMBL) so the skill
    works out of the box without any API key. Falls back to paid raw-search
    providers (Brave, Serper, Tavily, Exa, Google CSE) and then to LLM-backed
    providers (Perplexity) if no native provider is available.
    """
    preference = (
        "duckduckgo",
        "mwmbl",
        "brave",
        "tavily",
        "serper",
        "exa",
        "google-cse",
        "perplexity",
    )
    for name in preference:
        if name in _NO_AUTH_PROVIDERS:
            return name
        if name in providers and _has_credentials(name, providers[name]):
            return name
    for name, cfg in providers.items():
        if _has_credentials(name, cfg):
            return name
    return None
