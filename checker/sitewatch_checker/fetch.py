"""Fetches a page once and measures where the time goes (DNS, connect, TLS, first byte)."""
from __future__ import annotations

import ipaddress
import socket
import ssl
import time
from datetime import datetime, timezone
from urllib.parse import urljoin, urlsplit

import httpx

from . import USER_AGENT
from .models import Certificate, Page, Timing

MAX_BODY = 1_000_000
MAX_REDIRECTS = 5
TIMEOUT = 15.0


class BlockedAddress(Exception):
    pass


def is_public(ip: str) -> bool:
    addr = ipaddress.ip_address(ip)
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped:
        addr = addr.ipv4_mapped
    return addr.is_global and not addr.is_multicast


def resolve_public(host: str, port: int) -> tuple[list[str], int]:
    """Resolve a host and refuse private addresses (the checker must never probe its own network)."""
    started = time.perf_counter()
    infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    ms = int((time.perf_counter() - started) * 1000)
    ips = list(dict.fromkeys(i[4][0] for i in infos))
    if not ips:
        raise socket.gaierror("no addresses")
    if not any(is_public(ip) for ip in ips):
        raise BlockedAddress("Private or internal address")
    return [ip for ip in ips if is_public(ip)], ms


def measure(url: str) -> tuple[Timing, Certificate | None]:
    """Open one raw connection to time each phase and read the certificate."""
    parts = urlsplit(url)
    host = parts.hostname or ""
    port = parts.port or (443 if parts.scheme == "https" else 80)
    timing = Timing()
    cert: Certificate | None = None
    t0 = time.perf_counter()
    ips, timing.dns_ms = resolve_public(host, port)
    sock = socket.create_connection((ips[0], port), timeout=TIMEOUT)
    try:
        t1 = time.perf_counter()
        timing.connect_ms = int((t1 - t0) * 1000) - (timing.dns_ms or 0)
        stream: socket.socket | ssl.SSLSocket = sock
        if parts.scheme == "https":
            cert, stream = _tls(sock, host)
            timing.tls_ms = int((time.perf_counter() - t1) * 1000)
        path = parts.path or "/"
        if parts.query:
            path += "?" + parts.query
        t2 = time.perf_counter()
        stream.sendall(f"GET {path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: {USER_AGENT}\r\nAccept: */*\r\nConnection: close\r\n\r\n".encode())
        stream.recv(1)
        timing.ttfb_ms = int((time.perf_counter() - t2) * 1000)
        timing.total_ms = int((time.perf_counter() - t0) * 1000)
    finally:
        sock.close()
    return timing, cert


def _tls(sock: socket.socket, host: str) -> tuple[Certificate, ssl.SSLSocket]:
    ctx = ssl.create_default_context()
    try:
        tls = ctx.wrap_socket(sock, server_hostname=host)
        valid, error = True, None
    except ssl.SSLCertVerificationError as e:
        # Reconnect without verification only to read the certificate details we report.
        valid, error = False, e.verify_message or "Certificate could not be verified"
        raw = socket.create_connection(sock.getpeername()[:2], timeout=TIMEOUT)
        loose = ssl.create_default_context()
        loose.check_hostname = False
        loose.verify_mode = ssl.CERT_NONE
        tls = loose.wrap_socket(raw, server_hostname=host)
    info = tls.getpeercert() or {}
    cert = Certificate(valid=valid, error=error, tls_version=tls.version())
    if info:
        cert.issuer = _name(info.get("issuer"))
        cert.subject = _name(info.get("subject"))
        if "notAfter" in info:
            expires = datetime.fromtimestamp(ssl.cert_time_to_seconds(info["notAfter"]), tz=timezone.utc)
            cert.not_after_days = (expires - datetime.now(timezone.utc)).days
    elif not valid:
        der = tls.getpeercert(binary_form=True)
        if der:
            cert.not_after_days = _days_from_der(der)
    return cert, tls


def _name(rdns) -> str | None:
    if not rdns:
        return None
    flat = {k: v for rdn in rdns for (k, v) in rdn}
    return flat.get("organizationName") or flat.get("commonName")


def _days_from_der(der: bytes) -> int | None:
    try:  # optional: cryptography gives expiry even for untrusted certificates
        from cryptography import x509

        exp = x509.load_der_x509_certificate(der).not_valid_after_utc
        return (exp - datetime.now(timezone.utc)).days
    except Exception:
        return None


def fetch(url: str, client: httpx.Client | None = None) -> Page:
    """GET the page, following redirects by hand so the chain is recorded and every hop is checked."""
    page = Page(url=url)
    own = client is None
    client = client or httpx.Client(timeout=TIMEOUT, headers={"User-Agent": USER_AGENT}, follow_redirects=False)
    try:
        try:
            page.timing, page.cert = measure(url)
        except BlockedAddress as e:
            page.error = str(e)
            return page
        except (OSError, ssl.SSLError):
            pass  # the full request below reports the real error

        started = time.perf_counter()
        current = url
        for _ in range(MAX_REDIRECTS + 1):
            parts = urlsplit(current)
            resolve_public(parts.hostname or "", parts.port or (443 if parts.scheme == "https" else 80))
            with client.stream("GET", current) as res:
                if res.is_redirect and "location" in res.headers:
                    page.redirects.append(current)
                    current = urljoin(current, res.headers["location"])
                    continue
                page.status_code = res.status_code
                page.headers = {k.lower(): v for k, v in res.headers.items()}
                chunks, size = [], 0
                for chunk in res.iter_bytes():
                    chunks.append(chunk)
                    size += len(chunk)
                    if size >= MAX_BODY:
                        break
                page.body = b"".join(chunks)[:MAX_BODY].decode(res.encoding or "utf-8", errors="replace")
                break
        else:
            page.error = "Too many redirects"
        page.final_url = current
        page.response_ms = int((time.perf_counter() - started) * 1000)
    except BlockedAddress as e:
        page.error = str(e)
    except httpx.TimeoutException:
        page.error = "Timed out"
    except httpx.ConnectError as e:
        msg = str(e).lower()
        page.error = ("SSL certificate is invalid" if "certificate" in msg or "ssl" in msg
                      else "Domain does not resolve" if "name or service" in msg or "nodename" in msg or "getaddrinfo" in msg
                      else "Connection refused")
    except socket.gaierror:
        page.error = "Domain does not resolve"
    except httpx.HTTPError as e:
        page.error = f"Request failed: {type(e).__name__}"
    finally:
        if own:
            client.close()
    return page
