"""DNS records, email authentication and domain expiry checks."""
from __future__ import annotations

import re
import socket
from datetime import datetime, timezone

import dns.exception
import dns.resolver

from ..models import Outcome
from . import Context, check

# Second-level public suffixes common in the region; enough to find the registrable domain.
TWO_LEVEL = {
    "com.my", "net.my", "org.my", "edu.my", "gov.my", "name.my", "biz.my",
    "com.sg", "edu.sg", "gov.sg", "co.id", "or.id", "ac.id", "co.uk", "org.uk", "ac.uk",
    "com.au", "net.au", "org.au", "co.nz", "co.jp", "com.hk", "com.ph", "co.th", "com.vn", "com.cn", "co.in",
}


def registrable_domain(host: str) -> str:
    parts = host.lower().rstrip(".").split(".")
    if len(parts) >= 3 and ".".join(parts[-2:]) in TWO_LEVEL:
        return ".".join(parts[-3:])
    return ".".join(parts[-2:])


def _resolver() -> dns.resolver.Resolver:
    r = dns.resolver.Resolver()
    r.lifetime = 6.0
    return r


def lookup(name: str, rtype: str) -> list[str]:
    try:
        ans = _resolver().resolve(name, rtype)
    except (dns.resolver.NXDOMAIN, dns.resolver.NoAnswer, dns.resolver.NoNameservers, dns.exception.Timeout):
        return []
    if rtype == "MX":
        return sorted(f"{r.preference} {str(r.exchange).rstrip('.')}" for r in ans)
    if rtype == "TXT":
        return [b"".join(r.strings).decode(errors="replace") for r in ans]
    return sorted(str(r).rstrip(".") for r in ans)


@check("dns", "DNS & IP")
def dns_check(ctx: Context) -> Outcome:
    domain = registrable_domain(ctx.host)
    records = {
        "A": lookup(ctx.host, "A"),
        "AAAA": lookup(ctx.host, "AAAA"),
        "CNAME": lookup(ctx.host, "CNAME"),
        "NS": lookup(domain, "NS"),
        "MX": lookup(domain, "MX"),
    }
    ctx.cache["dns"] = records
    if not records["A"] and not records["AAAA"]:
        return Outcome("fail", "Domain has no A/AAAA record", {"records": records, "domain": domain})
    # The API compares these with the last run and flags any change (possible hijack or host move).
    ips = records["A"] + records["AAAA"]
    return Outcome("pass", f"{len(ips)} address{'es' if len(ips) != 1 else ''}, {len(records['NS'])} nameservers",
                   {"records": records, "domain": domain})


DKIM_SELECTORS = ["default", "google", "selector1", "selector2", "k1", "s1", "mail"]


@check("email", "Email security", tier="deep")
def email_check(ctx: Context) -> Outcome:
    domain = registrable_domain(ctx.host)
    mx = ctx.cache.get("dns", {}).get("MX") or lookup(domain, "MX")
    spf = next((t for t in lookup(domain, "TXT") if t.lower().startswith("v=spf1")), None)
    dmarc = next((t for t in lookup(f"_dmarc.{domain}", "TXT") if t.lower().startswith("v=dmarc1")), None)
    dkim = next((s for s in DKIM_SELECTORS if lookup(f"{s}._domainkey.{domain}", "TXT")), None)
    policy = re.search(r"\bp=(\w+)", dmarc or "", re.I)
    data = {"mx": bool(mx), "spf": spf, "dmarc": dmarc, "dmarcPolicy": policy.group(1).lower() if policy else None, "dkimSelector": dkim}
    if not mx:
        if spf and "-all" in spf:
            return Outcome("pass", "No email on this domain, and SPF says so", data)
        return Outcome("warn", "No email here, but no SPF '-all' to stop spoofing", data)
    missing = [n for n, v in (("SPF", spf), ("DMARC", dmarc)) if not v]
    if missing:
        return Outcome("fail" if len(missing) == 2 else "warn", f"Missing {' and '.join(missing)}: mail may land in spam or be spoofed", data)
    if data["dmarcPolicy"] == "none":
        return Outcome("warn", "SPF and DMARC set, but DMARC policy is 'none'", data)
    return Outcome("pass", f"SPF and DMARC ({data['dmarcPolicy']})" + (f", DKIM ({dkim})" if dkim else ""), data)


@check("domain", "Domain expiry", tier="deep")
def domain_check(ctx: Context) -> Outcome:
    domain = registrable_domain(ctx.host)
    expires, registrar, source = rdap_expiry(ctx, domain)
    if expires is None:
        expires, registrar = whois_expiry(domain)
        source = "whois"
    if expires is None:
        return Outcome("error", f"Registry did not publish an expiry date for {domain}", {"domain": domain})
    days = (expires - datetime.now(timezone.utc)).days
    data = {"domain": domain, "expires": expires.date().isoformat(), "daysLeft": days, "registrar": registrar, "source": source}
    if days <= 7:
        return Outcome("fail", f"{domain} expires in {days} days", data)
    if days <= 30:
        return Outcome("warn", f"{domain} expires in {days} days", data)
    return Outcome("pass", f"{domain} renews in {days} days", data)


def rdap_expiry(ctx: Context, domain: str) -> tuple[datetime | None, str | None, str]:
    try:
        r = ctx.client.get(f"https://rdap.org/domain/{domain}", follow_redirects=True, headers={"Accept": "application/rdap+json"})
        if r.status_code != 200:
            return None, None, "rdap"
        j = r.json()
    except Exception:
        return None, None, "rdap"
    expires = next((parse_date(e.get("eventDate", "")) for e in j.get("events", []) if e.get("eventAction") == "expiration"), None)
    registrar = None
    for ent in j.get("entities", []):
        if "registrar" in ent.get("roles", []):
            for item in (ent.get("vcardArray") or [None, []])[1]:
                if item and item[0] == "fn":
                    registrar = item[3]
    return expires, registrar, "rdap"


EXPIRY_PATTERNS = [
    r"Registry Expiry Date:\s*(\S+)", r"Registrar Registration Expiration Date:\s*(\S+)", r"Expir\w* Date\s*:\s*(.+)",
    r"\[Record Expired on\]\s*(.+)", r"expires?:\s*(.+)", r"paid-till:\s*(\S+)",
]


def whois_expiry(domain: str) -> tuple[datetime | None, str | None]:
    tld = domain.rsplit(".", 1)[-1]
    try:
        server = _whois_query("whois.iana.org", tld)
        m = re.search(r"^whois:\s*(\S+)", server, re.M | re.I)
        if not m:
            return None, None
        text = _whois_query(m.group(1), domain)
    except OSError:
        return None, None
    return parse_whois(text)


def parse_whois(text: str) -> tuple[datetime | None, str | None]:
    expires = None
    for pat in EXPIRY_PATTERNS:
        m = re.search(pat, text, re.I)
        if m and (expires := parse_date(m.group(1).strip())):
            break
    reg = re.search(r"^\s*(?:Registrar|\[Registrar\]|Registrar Name)\s*:?\s*(.+)$", text, re.I | re.M)
    return expires, reg.group(1).strip() if reg else None


def _whois_query(server: str, query: str) -> str:
    with socket.create_connection((server, 43), timeout=8) as s:
        s.sendall((query + "\r\n").encode())
        chunks = []
        while chunk := s.recv(4096):
            chunks.append(chunk)
    return b"".join(chunks).decode(errors="replace")


def parse_date(value: str) -> datetime | None:
    value = value.strip().rstrip(".")
    for fmt in ("%Y-%m-%dT%H:%M:%SZ", "%Y-%m-%dT%H:%M:%S.%fZ", "%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d",
                "%d-%b-%Y", "%d-%b-%Y %H:%M:%S", "%Y.%m.%d", "%d/%m/%Y", "%Y/%m/%d"):
        try:
            d = datetime.strptime(value[: len(value)], fmt)
            return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
        except ValueError:
            continue
    try:
        d = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except ValueError:
        return None
