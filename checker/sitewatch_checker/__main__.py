"""Command line.

    python -m sitewatch_checker                      # fetch due sites from the API, check them, post results
    python -m sitewatch_checker --deep               # also run the slow checks (headers, exposed files, email, domain)
    python -m sitewatch_checker --url https://x.com  # check one URL and print the result (no API needed)

API settings come from SITEWATCH_API_URL (e.g. https://api.example.com/api) and SITEWATCH_CHECKER_KEY.
"""
from __future__ import annotations

import argparse
import json
import os
import sys

import httpx

from . import USER_AGENT
from .runner import check_many, check_site


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="sitewatch-checker")
    ap.add_argument("--url", help="check a single URL and print JSON")
    ap.add_argument("--deep", action="store_true", help="include the slower checks")
    ap.add_argument("--all", action="store_true", help="check every active site, not only those due")
    ap.add_argument("--keyword", help="text that must appear on the page (with --url)")
    ap.add_argument("--no-confirm", action="store_true", help="don't re-check before reporting a site down")
    args = ap.parse_args(argv)
    delay = 0.0 if args.no_confirm else 30.0

    if args.url:
        result = check_site(None, args.url, deep=args.deep, keyword=args.keyword, confirm_delay=delay)
        print(json.dumps(result, indent=2))
        _print_table(result)
        return 0

    base = os.environ.get("SITEWATCH_API_URL", "").rstrip("/")
    key = os.environ.get("SITEWATCH_CHECKER_KEY", "")
    if not base or not key:
        print("Set SITEWATCH_API_URL and SITEWATCH_CHECKER_KEY, or use --url.", file=sys.stderr)
        return 2

    headers = {"X-Checker-Key": key, "User-Agent": USER_AGENT}
    # Free hosts sleep when idle, so the first call can take a while.
    with httpx.Client(base_url=base, headers=headers, timeout=90) as api:
        targets = api.get("/checker/targets", params={"all": "true"} if args.all or args.deep else None)
        targets.raise_for_status()
        due = targets.json()
        print(f"{len(due)} site(s) to check{' (deep)' if args.deep else ''}")
        if not due:
            return 0
        results = check_many(due, deep=args.deep, confirm_delay=delay)
        for r in results:
            print(f"  {'UP  ' if r['isUp'] else 'DOWN'} {r['siteId']} {r['statusCode']} {r['responseMs']} ms {r['error'] or ''}")
        posted = api.post("/checker/results", json=results)
        posted.raise_for_status()
        print("API:", posted.json())
    return 0


def _print_table(result: dict) -> None:
    icons = {"pass": "✓", "warn": "!", "fail": "✗", "error": "?"}
    print(file=sys.stderr)
    for key, c in result["details"]["checks"].items():
        print(f"  {icons.get(c['status'], '?')} {c['title']:<18} {c['summary']}", file=sys.stderr)


if __name__ == "__main__":
    raise SystemExit(main())
