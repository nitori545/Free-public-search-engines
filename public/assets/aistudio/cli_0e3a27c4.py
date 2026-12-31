from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .config import load_config
from .core import (DEFAULT_TMP_DIR, PROVIDERS, VERSION, ConfigError, _has_credentials,
                   _NO_AUTH_PROVIDERS, _truthy_str)
from .output import print_footer, print_preview, print_verbose, verbose_footer
from .providers.base import _resolve_endpoint
from .run import merge_results, search_many, search_with_fallback

def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="web-search",
        description="LLM-neutral web search across multiple providers (single CLI, "
        "multi-provider parallel, results saved to disk for piping through rg/jq).",
        epilog="Read saved results: scripts/results. Keys: <PROVIDER>_API_KEY or config file. Docs: SKILL.md.",
    )
    parser.add_argument("query", nargs="?", help="The search query string. Required unless --list-providers or --check.")
    parser.add_argument("--provider", help="Use a single provider (overrides default).")
    parser.add_argument("--providers", help="Comma-separated subset of providers to run in parallel.")
    parser.add_argument("--all", action="store_true", help="Run all configured providers in parallel.")
    parser.add_argument("--max-results", type=int, help="Cap results per provider (default 10).")
    parser.add_argument("--include", help="Comma-separated domain allow-list (overrides config).")
    parser.add_argument("--exclude", help="Comma-separated domain block-list (overrides config).")
    parser.add_argument("--config", help="Override config file path.")
    parser.add_argument("--tmp-dir", help="Override temp output directory (default /tmp/web-search).")
    parser.add_argument("--parallelism", type=int, default=8, help="Max concurrent provider calls (default 8).")
    parser.add_argument("--raw", action="store_true", help="Print raw response JSON instead of preview.")
    parser.add_argument("--json", dest="json_output", action="store_true", help="Print machine-readable JSON manifest to stdout.")
    parser.add_argument("--print-path-only", action="store_true", help="Print only the result file path. Useful inside $(...).")
    parser.add_argument("--no-preview", action="store_true", help="Skip the human-readable preview section.")
    parser.add_argument("--verbose", action="store_true", help="Long preview: every provider list and full footer.")
    parser.add_argument("--snippet", type=int, default=160, help="Snippet characters in preview (default 160, 0 hides).")
    parser.add_argument("--list-providers", action="store_true", help="List configured providers and exit.")
    parser.add_argument("--check", action="store_true", help="Validate config and credentials, then exit.")
    parser.add_argument("--version", "-V", action="version", version=f"web-search {VERSION}")
    return parser


def _split_csv(value: str | None) -> list[str] | None:
    if not value:
        return None
    items = [item.strip() for item in value.split(",")]
    items = [i for i in items if i]
    return items or None


def _resolve_provider_list(
    args: argparse.Namespace,
    config: dict[str, Any],
) -> tuple[list[str], str]:
    """Resolve which providers to call, and the execution mode.

    Returns (providers, mode) where mode is one of:
      - "single"   : one provider; run it directly
      - "parallel" : multiple providers; run concurrently, aggregate all
      - "fallback" : ordered chain; run sequentially, stop on first non-empty
    """
    if args.all:
        configured = [p for p in PROVIDERS if _has_credentials(p, config["providers"].get(p, {}))]
        if not configured:
            raise ConfigError("No provider has credentials. See references/setup.md.")
        return configured, "parallel"
    if args.providers:
        names = _split_csv(args.providers) or []
        for name in names:
            if name not in PROVIDERS:
                raise ConfigError(f"Unknown provider '{name}'. Supported: {', '.join(PROVIDERS)}")
        return names, "parallel" if len(names) > 1 else "single"
    if args.provider:
        if args.provider not in PROVIDERS:
            raise ConfigError(f"Unknown provider '{args.provider}'. Supported: {', '.join(PROVIDERS)}")
        return [args.provider], "single"

    default = config.get("default")
    raw_fallback = config.get("fallback")
    fallback_chain: list[str] = []
    if isinstance(raw_fallback, list):
        fallback_chain = [name for name in raw_fallback if isinstance(name, str)]
    elif isinstance(raw_fallback, str) and raw_fallback.strip():
        fallback_chain = [raw_fallback.strip()]

    chain: list[str] = []
    if isinstance(default, str) and default.strip():
        chain.append(default.strip())
    for name in fallback_chain:
        if name and name not in chain:
            chain.append(name)
    chain = [name for name in chain if name in PROVIDERS]

    if not chain:
        raise ConfigError(
            "No default provider configured. Pass --provider/--providers/--all, "
            "or set `default` (and optionally `fallback`) in your config file."
        )

    # Drop providers in the chain that have no credentials. Skipping is the
    # whole point of a fallback chain — it lets a user configure ['brave',
    # 'openai', 'duckduckgo'] today and start using openai automatically the
    # moment they paste a key in.
    runnable = [name for name in chain if _has_credentials(name, config["providers"].get(name, {}))]
    if not runnable:
        raise ConfigError(
            f"Default chain {chain} has no credentialed provider. Configure at least one, "
            "or use --provider duckduckgo / --provider mwmbl."
        )

    if len(runnable) == 1:
        return runnable, "single"
    return runnable, "fallback"


def _make_run_dir(tmp_dir: Path) -> Path:
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    tmp_dir.mkdir(parents=True, exist_ok=True)
    run_dir = tmp_dir / timestamp
    suffix = 0
    while True:
        try:
            run_dir.mkdir()  # atomic: only one process can claim a name
            return run_dir
        except FileExistsError:
            suffix += 1
            run_dir = tmp_dir / f"{timestamp}-{suffix}"


def cmd_list_providers(config: dict[str, Any]) -> int:
    print(f"# Configured providers (config source: {config.get('_source') or '<env vars only>'})\n")
    for provider in PROVIDERS:
        cfg = config["providers"].get(provider) or {}
        ok = _has_credentials(provider, cfg)
        marker = "[OK]" if ok else "[--]"
        endpoint = _resolve_endpoint(provider, cfg)
        notes: list[str] = []
        if cfg.get("model"):
            notes.append(f"model={cfg['model']}")
        if cfg.get("baseUrl"):
            notes.append("baseUrl-overridden")
        suffix = f"  ({', '.join(notes)})" if notes else ""
        print(f"{marker} {provider:<12}  {endpoint}{suffix}")

    print(f"\nDefault provider: {config.get('default') or '(none)'}")

    raw_fallback = config.get("fallback")
    fallback: list[str] = []
    if isinstance(raw_fallback, list):
        fallback = [name for name in raw_fallback if isinstance(name, str)]
    elif isinstance(raw_fallback, str) and raw_fallback.strip():
        fallback = [raw_fallback.strip()]

    if fallback:
        chain: list[str] = []
        default = config.get("default")
        if isinstance(default, str) and default.strip():
            chain.append(default.strip())
        for name in fallback:
            if name not in chain:
                chain.append(name)
        annotated: list[str] = []
        for name in chain:
            credentialed = _has_credentials(name, config["providers"].get(name, {}))
            annotated.append(name if credentialed else f"{name} (skipped: no credentials)")
        print(f"Fallback chain:   {' -> '.join(annotated)}")
    return 0


def cmd_check(config: dict[str, Any]) -> int:
    notes: list[str] = []
    issues: list[str] = []

    if not config.get("_source"):
        notes.append(
            "No config file found. Using env vars only — zero-config providers (duckduckgo, mwmbl) "
            "still work. To unlock more providers create one with "
            "`cp config/config.example.json ~/.config/web-search/config.json`."
        )

    found_keyed = False
    found_any = False
    for provider in PROVIDERS:
        cfg = config["providers"].get(provider) or {}
        if not _has_credentials(provider, cfg):
            continue
        found_any = True
        # "Keyed" means an actual API key was supplied. Exa is in the credentials
        # list because it accepts anonymous calls, but without `apiKey` it is not
        # meaningfully "configured" beyond the always-on zero-config tier.
        if provider in _NO_AUTH_PROVIDERS:
            continue
        if isinstance(cfg, dict) and _truthy_str(cfg.get("apiKey")):
            found_keyed = True
        elif provider == "google-cse" and isinstance(cfg, dict) and _truthy_str(cfg.get("searchEngineId")):
            found_keyed = True

    if not found_any:
        # Should never happen because duckduckgo/mwmbl are always available, but
        # guard for the case where someone disables the no-auth providers in a fork.
        issues.append("No provider has credentials. See references/setup.md.")

    if config.get("default") and not _has_credentials(
        config["default"], config["providers"].get(config["default"], {})
    ):
        issues.append(
            f"Default provider '{config['default']}' has no credentials. Pick another `default` "
            "or configure it."
        )

    for note in notes:
        print(f"NOTE: {note}", file=sys.stderr)
    if issues:
        for issue in issues:
            print(f"WARN: {issue}", file=sys.stderr)
        return 1

    if found_keyed:
        print("OK: at least one keyed provider configured. Run `web-search --list-providers` for details.")
    else:
        print("OK: zero-config providers ready (duckduckgo, mwmbl). Run `web-search --list-providers` for details.")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)

    try:
        config = load_config(args.config)
    except ConfigError as exc:
        print(f"config error: {exc}", file=sys.stderr)
        return 2

    if args.list_providers:
        return cmd_list_providers(config)
    if args.check:
        return cmd_check(config)

    if not args.query:
        parser.print_help(sys.stderr)
        return 2

    try:
        providers, exec_mode = _resolve_provider_list(args, config)
    except ConfigError as exc:
        print(f"config error: {exc}", file=sys.stderr)
        return 2

    max_results = args.max_results or int(config.get("maxResults") or 10)
    allowed = _split_csv(args.include) or config.get("allowedDomains") or None
    blocked = _split_csv(args.exclude) or config.get("blockedDomains") or None
    if allowed and blocked:
        print(
            "warning: both allowed and blocked domains supplied; using allowed list only "
            "(matches pi-websearch behavior).",
            file=sys.stderr,
        )
        blocked = None

    tmp_root = Path(args.tmp_dir or config.get("tmpDir") or DEFAULT_TMP_DIR).expanduser()
    run_dir = _make_run_dir(tmp_root)

    if exec_mode == "fallback":
        manifests, errors = search_with_fallback(
            providers,
            config,
            query=args.query,
            max_results=max_results,
            allowed_domains=allowed,
            blocked_domains=blocked,
            output_dir=run_dir,
        )
    else:
        manifests, errors = search_many(
            providers,
            config,
            query=args.query,
            max_results=max_results,
            allowed_domains=allowed,
            blocked_domains=blocked,
            output_dir=run_dir,
            parallelism=args.parallelism,
        )

    combined_payload = {
        "query": args.query,
        "ranAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "execMode": exec_mode,
        "chain": providers if exec_mode == "fallback" else None,
        "providers": [m["provider"] for m in manifests],
        "manifests": manifests,
        "errors": errors,
        "runDir": str(run_dir),
    }
    if exec_mode == "parallel":
        combined_payload["merged"] = merge_results(manifests)
    combined_path = run_dir / "combined.json"
    combined_path.write_text(
        json.dumps(combined_payload, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    if args.print_path_only:
        print(combined_path)
        return 0 if manifests else 1

    if args.json_output:
        print(json.dumps(combined_payload, separators=(",", ":"), ensure_ascii=False))
        return 0 if manifests else 1

    if args.raw:
        for manifest in manifests:
            sys.stdout.write(f"\n=== {manifest['provider']} (raw) ===\n")
            sys.stdout.write(Path(manifest["files"]["raw"]).read_text(encoding="utf-8"))
            sys.stdout.write("\n")
        verbose_footer(combined_payload, combined_path)
    elif args.verbose and not args.no_preview:
        print_verbose(combined_payload, combined_path, max_results)
    else:
        if not args.no_preview:
            print_preview(combined_payload, max_results, max(0, args.snippet))
        print_footer(combined_payload, combined_path)

    return 0 if manifests else 1

