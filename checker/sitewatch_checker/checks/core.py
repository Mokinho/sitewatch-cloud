"""Availability, content, performance and SEO-safety checks."""
from __future__ import annotations

import re
from urllib.parse import urljoin, urlsplit

from ..models import Outcome
from . import Context, check

ERROR_PAGES = [
    (re.compile(r"error establishing a database connection", re.I), "Database connection error"),
    (re.compile(r"(PHP )?Fatal error:|Parse error: syntax error", re.I), "PHP fatal error on the page"),
    (re.compile(r"There has been a critical error on this website", re.I), "WordPress critical error"),
    (re.compile(r"<title>\s*Index of /", re.I), "Directory listing instead of the site"),
    (re.compile(r"(Account|Website) (has been )?suspended|This account has been suspended", re.I), "Hosting account suspended"),
    (re.compile(r"Briefly unavailable for scheduled maintenance", re.I), "Stuck in WordPress maintenance mode"),
]
CHALLENGE = re.compile(r"Just a moment\.\.\.|Verifying you are human|cf-browser-verification|challenge-platform|Attention Required! \| Cloudflare", re.I)
SPAM = re.compile(
    r"\b(slot\s*gacor|judi\s*online|togel|situs\s*slot|casino\s*online|online\s*casino|sbobet|bandar\s*bola|"
    r"viagra|cialis|replica\s*watches|payday\s*loans?|porn|xxx|bokep)\b", re.I)


def is_challenge(p) -> bool:
    return firewall(p) is not None


def firewall(p) -> str | None:
    """Name of the bot firewall that challenged the checker, or None. A challenge means the site is reachable."""
    if p.status_code not in (403, 429, 503) and not CHALLENGE.search(p.body or ""):
        return None
    h, body = p.headers, p.body or ""
    if "challenge" in h.get("cf-mitigated", "") or ("cloudflare" in h.get("server", "").lower() and CHALLENGE.search(body)):
        return "Cloudflare"
    if "x-sucuri-id" in h or re.search(r"Sucuri WebSite Firewall|Access Denied - Sucuri", body, re.I):
        return "Sucuri"
    if "x-iinfo" in h or re.search(r"Incapsula incident ID|_Incapsula_Resource", body, re.I):
        return "Imperva"
    if "akamaighost" in h.get("server", "").lower() and p.status_code == 403:
        return "Akamai"
    if CHALLENGE.search(body):
        return "a bot firewall"
    return None


@check("http", "Uptime")
def http_check(ctx: Context) -> Outcome:
    p = ctx.page
    data = {"statusCode": p.status_code, "responseMs": p.response_ms, "finalUrl": p.final_url, "redirects": len(p.redirects)}
    if p.error:
        return Outcome("fail", p.error, data)
    if (fw := firewall(p)) is not None:
        return Outcome("warn", f"Reachable, but {fw} bot protection challenged the checker (HTTP {p.status_code})", {**data, "firewall": fw})
    if p.status_code is None or p.status_code >= 400:
        return Outcome("fail", f"HTTP {p.status_code}", data)
    notes = []
    if urlsplit(ctx.url).scheme == "http" and (p.final_url or "").startswith("https://"):
        notes.append("redirects to HTTPS")
    elif urlsplit(ctx.url).scheme == "http":
        return Outcome("warn", f"HTTP {p.status_code}, but served without HTTPS", data)
    if len(p.redirects) > 2:
        return Outcome("warn", f"HTTP {p.status_code} after {len(p.redirects)} redirects", data)
    return Outcome("pass", f"HTTP {p.status_code}" + (f", {', '.join(notes)}" if notes else ""), data)


@check("content", "Page content")
def content_check(ctx: Context) -> Outcome:
    p = ctx.page
    if p.error or not p.body:
        return Outcome("error", "No page to inspect")
    for rx, label in ERROR_PAGES:
        if rx.search(p.body):
            return Outcome("fail", label, {"match": label})
    if is_challenge(p):
        return Outcome("warn", "Bot challenge page shown instead of the site", {"challenge": True})
    spam = sorted({m.group(0).lower() for m in SPAM.finditer(p.body)})
    if spam:
        return Outcome("fail", f"Possible spam injection: {', '.join(spam[:5])}", {"spam": spam[:20]})
    if ctx.keyword and ctx.keyword.lower() not in p.body.lower():
        return Outcome("fail", f'Expected text "{ctx.keyword}" is missing', {"keyword": ctx.keyword})
    return Outcome("pass", "No errors, spam or challenge pages found", {"keyword": ctx.keyword})


@check("performance", "Speed")
def performance_check(ctx: Context) -> Outcome:
    p, t = ctx.page, ctx.page.timing
    data = {**t.to_json(), "pageKb": round(len(p.body.encode()) / 1024) if p.body else None}
    if p.error and t.total_ms is None:
        return Outcome("error", "No timing available")
    ttfb = t.ttfb_ms or 0
    total = t.total_ms or p.response_ms or 0
    slowest = max(("DNS", t.dns_ms or 0), ("connect", t.connect_ms or 0), ("TLS", t.tls_ms or 0), ("server", ttfb), key=lambda x: x[1])
    if ttfb > 1500 or total > 4000:
        return Outcome("warn", f"Slow: {total} ms, mostly {slowest[0]} ({slowest[1]} ms)", data)
    return Outcome("pass", f"{total} ms; server responds in {ttfb} ms", data)


@check("seo", "Search visibility")
def seo_check(ctx: Context) -> Outcome:
    p = ctx.page
    if p.error or not p.body:
        return Outcome("error", "No page to inspect")
    if is_challenge(p):
        return Outcome("error", "Can't see the real page (bot challenge shown)")
    if p.status_code is not None and p.status_code >= 400:
        return Outcome("error", f"Page returned HTTP {p.status_code}")
    problems = []
    meta = re.search(r"<meta[^>]+name=[\"']robots[\"'][^>]*>", p.body, re.I)
    if meta and re.search(r"noindex", meta.group(0), re.I):
        problems.append("page has meta noindex")
    if "noindex" in p.headers.get("x-robots-tag", "").lower():
        problems.append("X-Robots-Tag: noindex")
    robots_url = urljoin(p.final_url or ctx.url, "/robots.txt")
    blocked, sitemap = False, None
    try:
        r = ctx.client.get(robots_url, follow_redirects=True)
        if r.status_code == 200 and "text/html" not in r.headers.get("content-type", ""):
            blocked = robots_blocks_all(r.text)
            m = re.search(r"^\s*sitemap:\s*(\S+)", r.text, re.I | re.M)
            sitemap = m.group(1) if m else None
    except Exception:
        pass
    if blocked:
        problems.append("robots.txt blocks all crawlers")
    canonical = re.search(r"<link[^>]+rel=[\"']canonical[\"'][^>]*>", p.body, re.I)
    data = {"robotsBlocksAll": blocked, "sitemap": sitemap, "canonical": bool(canonical)}
    if problems:
        return Outcome("fail", "Hidden from Google: " + "; ".join(problems), data)
    return Outcome("pass", "Indexable" + ("" if sitemap else ", but no sitemap in robots.txt"), data)


def robots_blocks_all(text: str) -> bool:
    """True when the rules for all crawlers (User-agent: *) disallow the whole site."""
    group_agents: list[str] = []
    in_rules = False
    for raw in text.splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line or ":" not in line:
            continue
        field, value = (s.strip() for s in line.split(":", 1))
        field = field.lower()
        if field == "user-agent":
            if in_rules:
                group_agents, in_rules = [], False
            group_agents.append(value)
        elif field in ("disallow", "allow"):
            in_rules = True
            if "*" in group_agents and field == "disallow" and value == "/":
                return True
    return False
