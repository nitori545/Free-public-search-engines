#!/usr/bin/env python3
"""
SafeLens Research Studio CLI (research_studio.py)
-------------------------------------------------
Privacy-hardened research toolkit:
- Website to Markdown extraction
- Anti-tracking URL cleaner & scraper
- Prompt injection & invisible Unicode sanitization
- Playwright full-page screenshot archiving & human-visible OCR
"""

from __future__ import annotations

import argparse
import os
import re
import sys
from pathlib import Path
from typing import List, Tuple

import requests
from bs4 import BeautifulSoup
from PIL import Image

# Prompt injection signatures
INJECTION_PATTERNS = [
    re.compile(r'(?i)\b(ignore\s+(all\s+)?previous\s+instructions?)\b'),
    re.compile(r'(?i)\b(disregard\s+(all\s+)?prior\s+prompts?)\b'),
    re.compile(r'(?i)\b(system\s+prompt\s*:)\b'),
    re.compile(r'(?i)\b(you\s+are\s+now\s+(a|an)?\s*jailbreak(ed)?)\b'),
    re.compile(r'(?i)<\s*script[^>]*>.*?<\s*/\s*script\s*>', re.DOTALL),
]

SUSPICIOUS_UNICODE = re.compile(
    r'[\u200B\u200C\u200D\uFEFF\u202A\u202B\u202C\u202D\u202E\u2060\u0000-\u0008\u000B\u000C\u000E-\u001F]'
)

TRACKER_PARAMS = {'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid', 'msclkid'}


def strip_tracking_params(url: str) -> str:
    """Removes marketing and tracking query parameters from URL."""
    from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse
    parsed = urlparse(url)
    if not parsed.query:
        return url
    qsl = parse_qsl(parsed.query, keep_blank_values=True)
    filtered = [(k, v) for k, v in qsl if k.lower() not in TRACKER_PARAMS]
    new_query = urlencode(filtered)
    return urlunparse((parsed.scheme, parsed.netloc, parsed.path, parsed.params, new_query, parsed.fragment))


def sanitize_text(text: str, mode: str = 'redact') -> Tuple[str, List[str]]:
    """Sanitizes text against prompt injections and hidden zero-width characters."""
    warnings: List[str] = []
    cleaned, n_hidden = SUSPICIOUS_UNICODE.subn('', text)
    if n_hidden > 0:
        warnings.append(f"Removed {n_hidden} invisible zero-width / bidi trap characters")

    injections = 0
    for pat in INJECTION_PATTERNS:
        matches = pat.findall(cleaned)
        if matches:
            injections += len(matches)
            if mode == 'block':
                raise ValueError(f"Quarantine BLOCK: Detected prompt injection pattern '{pat.pattern}'")
            else:
                cleaned = pat.sub('[REDACTED_PROMPT_INJECTION]', cleaned)

    if injections > 0:
        warnings.append(f"Neutralized {injections} prompt injection attempt(s)")

    return cleaned, warnings


def convert_url_to_markdown(url: str) -> Tuple[str, str]:
    """Fetches URL with privacy headers and converts HTML to clean Markdown."""
    clean_url = strip_tracking_params(url)
    print(f"[*] Fetching URL securely: {clean_url}")
    headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
    }
    resp = requests.get(clean_url, headers=headers, timeout=15)
    resp.raise_for_status()

    soup = BeautifulSoup(resp.text, 'html.parser')
    title = soup.title.string.strip() if soup.title and soup.title.string else 'archived_page'

    # Remove clutter tags
    for tag in soup(['script', 'style', 'nav', 'footer', 'header', 'aside', 'iframe', 'noscript']):
        tag.decompose()

    body = soup.body or soup
    text = body.get_text(separator='\n', strip=True)

    # Format into markdown
    lines = [f"# {title}\n"]
    for paragraph in text.splitlines():
        p = paragraph.strip()
        if p:
            if len(p) < 80 and p.isupper():
                lines.append(f"## {p}\n")
            else:
                lines.append(f"{p}\n")

    return title, "\n".join(lines)


def run_playwright_screenshot(url: str, output_dir: Path) -> None:
    """Runs headless Playwright to capture full-page screenshot & OCR Markdown."""
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        sys.exit("Error: Playwright is required for page screenshots. Run: pip install playwright && playwright install chromium")

    try:
        import pytesseract
    except ImportError:
        print("[!] Warning: pytesseract not installed. Skipping OCR text extraction.", file=sys.stderr)
        pytesseract = None

    output_dir.mkdir(parents=True, exist_ok=True)
    clean_url = strip_tracking_params(url)

    print(f"[*] Launching headless Chromium for: {clean_url}")
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_context(viewport={"width": 1280, "height": 800}).new_page()

        # Block ads and tracking domains
        ad_domains = ["doubleclick.net", "google-analytics.com", "googlesyndication.com", "facebook.net", "hotjar.com"]
        page.route("**/*", lambda route: route.abort() if any(d in route.request.url for d in ad_domains) else route.continue_())

        page.goto(clean_url, timeout=30000, wait_until="domcontentloaded")
        page.wait_for_timeout(2000)

        # Dismiss common cookie banners
        for sel in ["button:has-text('Accept')", "button:has-text('Agree')", "[id*='cookie'] button"]:
            try:
                btn = page.locator(sel).first
                if btn.is_visible():
                    btn.click(timeout=1000)
                    break
            except Exception:
                pass

        title = page.title() or "archived_page"
        safe_title = "".join(c if c.isalnum() else "_" for c in title)[:50]

        png_path = output_dir / f"{safe_title}.png"
        page.screenshot(path=str(png_path), full_page=True)
        print(f"[✓] Saved zero-metadata PNG screenshot: {png_path}")

        # OCR extraction if available
        if pytesseract:
            img = Image.open(png_path)
            raw_ocr = pytesseract.image_to_string(img)
            md_content = f"# {title}\n\n" + "\n\n".join([line.strip() for line in raw_ocr.splitlines() if line.strip()])
            md_path = output_dir / f"{safe_title}.md"
            md_path.write_text(md_content, encoding='utf-8')
            print(f"[✓] Saved zero-metadata OCR Markdown: {md_path}")

        browser.close()


def main() -> None:
    parser = argparse.ArgumentParser(
        description="SafeLens Research Studio CLI: Website extraction, sanitization & screenshot archiving"
    )
    subparsers = parser.add_subparsers(dest="command", help="Research operation")

    # website
    p_web = subparsers.add_parser("website", help="Convert URL to clean structured Markdown")
    p_web.add_argument("url", help="Target URL")
    p_web.add_argument("--output", "-o", default=None, help="Output .md filepath")

    # sanitize
    p_san = subparsers.add_parser("sanitize", help="Sanitize text file against prompt injections & tracking")
    p_san.add_argument("input_file", help="Path to text file")
    p_san.add_argument("--mode", choices=["redact", "block"], default="redact")
    p_san.add_argument("--output", "-o", default=None, help="Output clean file path")

    # screenshot
    p_scr = subparsers.add_parser("screenshot", help="Capture full-page Playwright screenshot & OCR archive")
    p_scr.add_argument("url", help="Target URL to archive")
    p_scr.add_argument("--output", "-o", default="./archives", help="Output directory")

    if len(sys.argv) == 1:
        parser.print_help()
        print("\nTip: Run 'python research_studio.py website https://example.com --output article.md'")
        return

    args = parser.parse_args()

    if args.command == "website":
        title, md = convert_url_to_markdown(args.url)
        out_path = Path(args.output) if args.output else Path(f"{title[:30]}.md")
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(md, encoding='utf-8')
        print(f"[✓] Saved website Markdown: {out_path} ({len(md.split())} words)")

    elif args.command == "sanitize":
        in_p = Path(args.input_file)
        if not in_p.is_file():
            sys.exit(f"Error: file '{in_p}' does not exist.")
        raw = in_p.read_text(encoding='utf-8')
        clean, warnings = sanitize_text(raw, mode=args.mode)
        for w in warnings:
            print(f"[SECURITY] {w}")
        out_path = Path(args.output) if args.output else in_p.with_suffix('.clean.md')
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(clean, encoding='utf-8')
        print(f"[✓] Sanitized text saved to: {out_path}")

    elif args.command == "screenshot":
        run_playwright_screenshot(args.url, Path(args.output))


if __name__ == "__main__":
    main()
