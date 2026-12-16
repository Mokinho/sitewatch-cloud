"""Runs every check for a site and builds the result the API expects."""
from __future__ import annotations

import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any, Callable
from urllib.parse import urlsplit

import httpx

from . import USER_AGENT
from .checks import Context, run_checks
from .fetch import TIMEOUT, BlockedAddress, fetch, resolve_public


def _guard(request: httpx.Request) -> None:
    """Every request the checks make (robots.txt, probes, redirects) must go to a public address."""
    host = request.url.host
    if host and host != "rdap.org":
        resolve_public(host, request.url.port or (443 if request.url.scheme == "https" else 80))


def make_client() -> httpx.Client:
    return httpx.Client(timeout=TIMEOUT, headers={"User-Agent": USER_AGENT}, follow_redirects=False,
                        event_hooks={"request": [_guard]})


def check_site(site_id: str | None, url: str, *, deep: bool = False, keyword: str | None = None,
               confirm_delay: float = 30.0, sleep: Callable[[float], None] = time.sleep) -> dict[str, Any]:
    with make_client() as client:
        page = fetch(url, client)
        confirmed = False
        # Confirm before alerting: one blip shouldn't wake anyone up.
        if _is_down(page) and confirm_delay > 0 and not (page.error or "").startswith("Private"):
            sleep(confirm_delay)
            second = fetch(url, client)
            confirmed = True
            if not _is_down(second):
                page = second
        checked_at = datetime.now(timezone.utc)
        ctx = Context(url=url, host=urlsplit(url).hostname or "", page=page, client=client, keyword=keyword)
        checks = run_checks(ctx, deep=deep)

    content = checks.get("content", {})
    is_up = not _is_down(page) and (content.get("status") != "fail" or _spam_only(content))
    error = page.error or (f"HTTP {page.status_code}" if _is_down(page) and page.status_code else None)
    if not error and content.get("status") == "fail" and not _spam_only(content):
        error = content.get("summary")
    return {
        "siteId": site_id,
        "checkedAt": checked_at.isoformat(),
        "isUp": bool(is_up),
        "statusCode": page.status_code,
        "responseMs": page.response_ms,
        "sslDaysLeft": page.cert.not_after_days if page.cert else None,
        "error": error,
        "details": {
            "tier": "deep" if deep else "fast",
            "confirmed": confirmed,
            "timing": page.timing.to_json(),
            "checks": checks,
        },
    }


def _is_down(page) -> bool:
    if page.error or page.status_code is None:
        return True
    if page.status_code >= 400:
        from .checks.core import firewall
        return firewall(page) is None  # a firewall challenge means the site answered
    return False


def _spam_only(content: dict) -> bool:
    """Spam on the page is a security problem, but the site is still up."""
    return bool(content.get("data", {}).get("spam"))


def check_many(targets: list[dict], *, deep: bool, workers: int = 8, confirm_delay: float = 30.0) -> list[dict]:
    def one(t: dict) -> dict:
        return check_site(t["siteId"], t["url"], deep=deep, keyword=t.get("keyword"), confirm_delay=confirm_delay)

    with ThreadPoolExecutor(max_workers=workers) as pool:
        return list(pool.map(one, targets))


__all__ = ["check_site", "check_many", "BlockedAddress"]
