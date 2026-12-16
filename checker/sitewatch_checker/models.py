from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal

Status = Literal["pass", "warn", "fail", "error"]


@dataclass
class Outcome:
    """Result of one check. `error` means the check itself couldn't run, not that the site failed it."""

    status: Status
    summary: str
    data: dict[str, Any] = field(default_factory=dict)

    def to_json(self) -> dict[str, Any]:
        return {"status": self.status, "summary": self.summary, "data": self.data}


@dataclass
class Timing:
    dns_ms: int | None = None
    connect_ms: int | None = None
    tls_ms: int | None = None
    ttfb_ms: int | None = None
    total_ms: int | None = None

    def to_json(self) -> dict[str, int | None]:
        return {"dns": self.dns_ms, "connect": self.connect_ms, "tls": self.tls_ms, "ttfb": self.ttfb_ms, "total": self.total_ms}


@dataclass
class Certificate:
    not_after_days: int | None = None
    issuer: str | None = None
    subject: str | None = None
    tls_version: str | None = None
    valid: bool = True
    error: str | None = None


@dataclass
class Page:
    """Everything fetched once per site and shared by the checks."""

    url: str
    final_url: str | None = None
    status_code: int | None = None
    headers: dict[str, str] = field(default_factory=dict)  # lower-case keys
    body: str = ""
    redirects: list[str] = field(default_factory=list)
    error: str | None = None
    response_ms: int | None = None
    timing: Timing = field(default_factory=Timing)
    cert: Certificate | None = None
