"""Check plug-ins. Each check is a function (Context) -> Outcome, registered with @check.

"fast" checks run on every pass (every few minutes); "deep" checks are heavier or change slowly
and run a few times a day. Adding a check = adding one decorated function.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Literal

import httpx

from ..models import Outcome, Page

Tier = Literal["fast", "deep"]


@dataclass
class Context:
    url: str
    host: str
    page: Page
    client: httpx.Client
    keyword: str | None = None
    cache: dict = field(default_factory=dict)


@dataclass
class CheckDef:
    key: str
    title: str
    tier: Tier
    fn: Callable[[Context], Outcome]


REGISTRY: dict[str, CheckDef] = {}


def check(key: str, title: str, tier: Tier = "fast"):
    def wrap(fn: Callable[[Context], Outcome]):
        REGISTRY[key] = CheckDef(key, title, tier, fn)
        return fn
    return wrap


def run_checks(ctx: Context, deep: bool) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for d in REGISTRY.values():
        if d.tier == "deep" and not deep:
            continue
        try:
            res = d.fn(ctx)
        except Exception as e:  # a broken check must never stop the others
            res = Outcome("error", f"Check could not run ({type(e).__name__})")
        out[d.key] = {"title": d.title, **res.to_json()}
    return out


# Import the plug-ins so they register themselves.
from . import core, security, dns_checks  # noqa: E402,F401
