import threading
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from sitewatch_checker import fetch as fetch_mod
from sitewatch_checker.checks import core, dns_checks
from sitewatch_checker.checks.core import robots_blocks_all
from sitewatch_checker.checks.dns_checks import parse_date, parse_whois, registrable_domain
from sitewatch_checker.checks.security import grade_headers
from sitewatch_checker.fetch import is_public
from sitewatch_checker.runner import check_site

# ---------- pure functions ----------


@pytest.mark.parametrize("ip,expected", [
    ("8.8.8.8", True), ("10.0.0.1", False), ("127.0.0.1", False), ("169.254.169.254", False),
    ("192.168.0.10", False), ("172.16.5.4", False), ("::1", False), ("2606:4700:4700::1111", True),
])
def test_is_public(ip, expected):
    assert is_public(ip) is expected


@pytest.mark.parametrize("host,domain", [
    ("www.sterrific.com.my", "sterrific.com.my"), ("shop.example.com", "example.com"),
    ("mokinho.github.io", "github.io"), ("a.b.example.co.uk", "example.co.uk"), ("isn.gov.my", "isn.gov.my"),
])
def test_registrable_domain(host, domain):
    assert registrable_domain(host) == domain


def test_robots_blocks_all():
    assert robots_blocks_all("User-agent: *\nDisallow: /\n")
    assert not robots_blocks_all("User-agent: *\nDisallow: /wp-admin/\nAllow: /wp-admin/admin-ajax.php\n")
    assert not robots_blocks_all("User-agent: BadBot\nDisallow: /\n\nUser-agent: *\nDisallow:\n")
    assert robots_blocks_all("User-agent: Googlebot\nUser-agent: *\nDisallow: / # staging\n")


def test_header_grades():
    strong = {
        "Strict-Transport-Security": "max-age=31536000", "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'",
        "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin", "Permissions-Policy": "camera=()",
    }
    grade, score, missing, leaks = grade_headers(strong)
    assert (grade, score, missing, leaks) == ("A", 100, [], [])

    grade, _, missing, leaks = grade_headers({"Server": "Apache/2.4.41 (Ubuntu)", "X-Powered-By": "PHP/7.4.3"})
    assert grade == "F" and "HSTS" in missing and len(leaks) == 2


def test_whois_and_dates():
    exp, reg = parse_whois("Domain Name: EXAMPLE.COM\nRegistrar: Example Registrar, Inc.\nRegistry Expiry Date: 2027-08-13T04:00:00Z\n")
    assert exp == datetime(2027, 8, 13, 4, tzinfo=timezone.utc) and reg == "Example Registrar, Inc."
    exp, _ = parse_whois("[Record Expired on]          2027-03-01\n")
    assert exp and exp.year == 2027
    assert parse_date("13-Aug-2027").month == 8
    assert parse_date("nonsense") is None


# ---------- end to end against a local server ----------

PAGES = {
    "/": (200, {"Content-Type": "text/html", "X-Content-Type-Options": "nosniff"},
          '<html><head><meta name="robots" content="index,follow"><link rel="canonical" href="/"></head><body>Welcome to Acme</body></html>'),
    "/robots.txt": (200, {"Content-Type": "text/plain"}, "User-agent: *\nDisallow: /admin/\nSitemap: /sitemap.xml\n"),
    "/broken": (200, {"Content-Type": "text/html"}, "<h1>Error establishing a database connection</h1>"),
    "/spam": (200, {"Content-Type": "text/html"}, "<p>Welcome</p><div style='display:none'>slot gacor togel</div>"),
    "/hidden": (200, {"Content-Type": "text/html"}, '<meta name="robots" content="noindex, nofollow"><p>Staging</p>'),
    "/challenge": (403, {"Content-Type": "text/html", "cf-mitigated": "challenge"}, "<title>Just a moment...</title>"),
    "/.env": (200, {"Content-Type": "text/plain"}, "APP_NAME=Acme\nAPP_KEY=base64:secret\nDB_PASSWORD=hunter2\n"),
    "/old": (301, {"Location": "/"}, ""),
    "/forbidden": (403, {"Content-Type": "text/html", "Server": "nginx"}, "<h1>Forbidden</h1>"),
}
FLAKY = {"count": 0}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/flaky":
            FLAKY["count"] += 1
            status, headers, body = (503, {}, "down") if FLAKY["count"] <= 2 else (200, {"Content-Type": "text/html"}, "ok")
        else:
            status, headers, body = PAGES.get(self.path, (404, {"Content-Type": "text/html"}, "<h1>Not found</h1>"))
        data = body.encode()
        self.send_response(status)
        for k, v in headers.items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *a):
        pass


@pytest.fixture(scope="module")
def server():
    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    # Tests talk to 127.0.0.1, which the real checker refuses; allow it here, and stub DNS and WHOIS.
    monkeypatch.setattr(fetch_mod, "is_public", lambda ip: True)
    monkeypatch.setattr(dns_checks, "lookup", lambda name, rtype: {"A": ["93.184.216.34"], "NS": ["ns1.example.net"]}.get(rtype, []))
    monkeypatch.setattr(dns_checks, "rdap_expiry", lambda ctx, d: (datetime.now(timezone.utc) + timedelta(days=20), "Example Registrar", "rdap"))


def statuses(result):
    return {k: v["status"] for k, v in result["details"]["checks"].items()}


def test_healthy_page(server):
    r = check_site("s1", server + "/", deep=True, confirm_delay=0)
    s = statuses(r)
    assert r["isUp"] and r["statusCode"] == 200 and r["error"] is None
    assert s["http"] == "warn"  # served over plain HTTP
    assert s["content"] == "pass" and s["seo"] == "pass" and s["dns"] == "pass"
    assert s["exposure"] == "fail"  # the test server exposes /.env
    assert s["domain"] == "warn"  # 20 days left
    assert s["email"] == "warn"  # no MX, no SPF -all
    assert r["details"]["checks"]["seo"]["data"]["sitemap"] == "/sitemap.xml"
    assert r["details"]["timing"]["ttfb"] is not None


def test_error_page_counts_as_down(server):
    r = check_site("s2", server + "/broken", confirm_delay=0)
    assert not r["isUp"] and r["error"] == "Database connection error"


def test_spam_is_flagged_but_site_stays_up(server):
    r = check_site("s3", server + "/spam", confirm_delay=0)
    assert r["isUp"]
    assert statuses(r)["content"] == "fail"
    assert "slot gacor" in r["details"]["checks"]["content"]["data"]["spam"]


def test_noindex_is_caught(server):
    r = check_site("s4", server + "/hidden", confirm_delay=0)
    assert statuses(r)["seo"] == "fail"


def test_keyword_missing_is_down(server):
    r = check_site("s5", server + "/", keyword="Checkout", confirm_delay=0)
    assert not r["isUp"] and "Checkout" in r["error"]


def test_redirect_is_followed(server):
    r = check_site("s6", server + "/old", confirm_delay=0)
    assert r["isUp"] and r["details"]["checks"]["http"]["data"]["redirects"] == 1


def test_confirm_before_alert(server):
    FLAKY["count"] = 0
    waits = []
    r = check_site("s7", server + "/flaky", confirm_delay=30, sleep=waits.append)
    assert r["isUp"] and r["details"]["confirmed"] and waits == [30]


def test_firewall_challenge_counts_as_up_with_a_warning(server):
    r = check_site("s8", server + "/challenge", confirm_delay=0)
    assert r["isUp"] and r["statusCode"] == 403 and r["error"] is None
    assert statuses(r)["http"] == "warn" and "Cloudflare" in r["details"]["checks"]["http"]["summary"]
    assert statuses(r)["content"] == "warn"


def test_plain_403_is_still_down(server):
    r = check_site("s11", server + "/forbidden", confirm_delay=0)
    assert not r["isUp"] and r["error"] == "HTTP 403"


def test_private_address_is_refused(monkeypatch, server):
    monkeypatch.setattr(fetch_mod, "is_public", lambda ip: False)
    r = check_site("s9", server + "/", confirm_delay=0)
    assert not r["isUp"] and r["error"] == "Private or internal address"


def test_registry_has_ten_checks():
    from sitewatch_checker.checks import REGISTRY
    assert set(REGISTRY) == {"http", "content", "performance", "seo", "ssl", "headers", "exposure", "dns", "email", "domain"}


def test_challenge_page_is_not_judged_for_seo(server):
    r = check_site("s10", server + "/challenge", confirm_delay=0)
    assert statuses(r)["seo"] == "error"
