"""Certificate, security header and exposed file checks."""
from __future__ import annotations

import re
from urllib.parse import urljoin

from ..models import Outcome
from . import Context, check


@check("ssl", "SSL certificate")
def ssl_check(ctx: Context) -> Outcome:
    if not ctx.url.startswith("https://") and not (ctx.page.final_url or "").startswith("https://"):
        return Outcome("warn", "Site is not served over HTTPS")
    c = ctx.page.cert
    if c is None:
        return Outcome("error", "Could not read the certificate")
    data = {"daysLeft": c.not_after_days, "issuer": c.issuer, "tlsVersion": c.tls_version, "valid": c.valid}
    if not c.valid:
        return Outcome("fail", f"Invalid certificate: {c.error}", data)
    days = c.not_after_days
    if days is not None and days <= 7:
        return Outcome("fail", f"Expires in {days} days", data)
    if c.tls_version in ("TLSv1", "TLSv1.1"):
        return Outcome("warn", f"Old protocol {c.tls_version}", data)
    if days is not None and days <= 14:
        return Outcome("warn", f"Expires in {days} days", data)
    return Outcome("pass", f"Valid for {days} days" + (f", {c.issuer}" if c.issuer else ""), data)


HEADER_RULES = [
    ("strict-transport-security", "HSTS", 25),
    ("content-security-policy", "Content-Security-Policy", 25),
    ("x-content-type-options", "X-Content-Type-Options", 15),
    ("x-frame-options", "X-Frame-Options", 15),
    ("referrer-policy", "Referrer-Policy", 10),
    ("permissions-policy", "Permissions-Policy", 10),
]
VERSION_LEAK = re.compile(r"\d+\.\d+")


def grade_headers(headers: dict[str, str]) -> tuple[str, int, list[str], list[str]]:
    """Score the security headers out of 100 and turn it into a grade."""
    h = {k.lower(): v for k, v in headers.items()}
    score, missing = 0, []
    for key, label, points in HEADER_RULES:
        present = key in h
        if key == "x-frame-options" and not present:
            present = "frame-ancestors" in h.get("content-security-policy", "")
        if present:
            score += points
        else:
            missing.append(label)
    leaks = [f"{k}: {h[k]}" for k in ("server", "x-powered-by") if k in h and VERSION_LEAK.search(h[k])]
    score = max(0, score - 10 * len(leaks))
    grade = "A" if score >= 90 else "B" if score >= 75 else "C" if score >= 60 else "D" if score >= 40 else "E" if score >= 20 else "F"
    return grade, score, missing, leaks


@check("headers", "Security headers", tier="deep")
def headers_check(ctx: Context) -> Outcome:
    if ctx.page.error or not ctx.page.headers:
        return Outcome("error", "No response headers to inspect")
    grade, score, missing, leaks = grade_headers(ctx.page.headers)
    data = {"grade": grade, "score": score, "missing": missing, "versionLeaks": leaks}
    parts = []
    if missing:
        parts.append("missing " + ", ".join(missing[:3]) + ("…" if len(missing) > 3 else ""))
    if leaks:
        parts.append("shows server versions")
    status = "pass" if grade in ("A", "B") else "warn" if grade in ("C", "D") else "fail"
    return Outcome(status, f"Grade {grade}" + (f": {'; '.join(parts)}" if parts else ""), data)


# path, how bad, a pattern the real file would contain (so "soft 404" pages don't count)
EXPOSURE_PROBES = [
    ("/.env", "fail", re.compile(r"^(APP_KEY|DB_PASSWORD|DB_HOST|AWS_SECRET|SECRET_KEY|MAIL_PASSWORD)\s*=", re.M)),
    ("/.git/config", "fail", re.compile(r"\[core\]")),
    ("/wp-config.php.bak", "fail", re.compile(r"DB_PASSWORD")),
    ("/backup.sql", "fail", re.compile(r"(CREATE TABLE|INSERT INTO)", re.I)),
    ("/phpinfo.php", "fail", re.compile(r"phpinfo\(\)|PHP Version", re.I)),
    ("/wp-json/wp/v2/users", "warn", re.compile(r'"slug"\s*:')),
    ("/xmlrpc.php", "warn", re.compile(r"XML-RPC server accepts POST requests only", re.I)),
    ("/readme.html", "warn", re.compile(r"<title>WordPress", re.I)),
]


@check("exposure", "Exposed files", tier="deep")
def exposure_check(ctx: Context) -> Outcome:
    base = ctx.page.final_url or ctx.url
    found: list[dict] = []
    for path, severity, signature in EXPOSURE_PROBES:
        try:
            r = ctx.client.get(urljoin(base, path), follow_redirects=False)
        except Exception:
            continue
        if r.status_code == 200 and signature.search(r.text[:20000]):
            found.append({"path": path, "severity": severity})
    data = {"found": found, "probed": len(EXPOSURE_PROBES)}
    if any(f["severity"] == "fail" for f in found):
        return Outcome("fail", "Sensitive file exposed: " + ", ".join(f["path"] for f in found if f["severity"] == "fail"), data)
    if found:
        return Outcome("warn", "Public info leak: " + ", ".join(f["path"] for f in found), data)
    return Outcome("pass", f"None of {len(EXPOSURE_PROBES)} risky paths are open", data)
