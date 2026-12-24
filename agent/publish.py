"""Publish today's public tender notices as one JSON feed for the hosted dashboard.

The hosted edition (webapp/) reads this feed instead of scraping portals itself, so every company that
signs in gets the same notices and only the matching and scoring are theirs. The feed holds public
notice text only: no keys, settings or email addresses.

    python -m agent.publish                          # writes site/data/notices.json
    python -m agent.publish --previous URL_OR_PATH   # reuse notice details already fetched last time
"""
from __future__ import annotations

import argparse
import json
import logging
import re
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

import requests

from agent import dates
from agent.models import Notice
from agent.scorer import DETAIL_CHARS
from agent.sources import REGISTRY

ROOT = Path(__file__).resolve().parent.parent
log = logging.getLogger("tenderwatch.publish")
DETAIL_BUDGET_S = 20 * 60   # stop fetching notice pages after this long; the rest go out without details


def iso(dt) -> str | None:
    return dt.isoformat() if dt else None


def collect(since, only: list[str] | None = None) -> tuple[list[Notice], list[dict], dict]:
    notices, portals, sources = [], [], {}
    for name, cls in REGISTRY.items():
        if only and name not in only:
            continue
        src = cls()
        sources[name] = src
        try:
            got = src.fetch(since)
            portals.append({"name": name, "label": src.label, "ok": True, "scanned": src.scanned, "error": ""})
            notices += got
            log.info("%s: %d scanned, %d in window", name, src.scanned, len(got))
        except Exception as e:  # one broken portal must never stop the others
            portals.append({"name": name, "label": src.label, "ok": False, "scanned": 0,
                            "error": f"{type(e).__name__}: {e}"[:300]})
            log.error("%s failed: %s", name, e)
    return notices, portals, sources


def merge_duplicates(notices: list[Notice]) -> list[Notice]:
    """Keep one copy of a UN notice listed on two portals (the first portal in REGISTRY order wins)."""
    out, by_ref, keys = [], {}, set()
    for n in notices:
        if n.key in keys:
            continue
        ref = n.norm_ref
        if ref and ref in by_ref:
            by_ref[ref].also_on.append(n.url)
            continue
        if ref:
            by_ref[ref] = n
        keys.add(n.key)
        out.append(n)
    return out


def read_feed(where: str | None) -> dict:
    """The last published feed, from a URL or a file; empty on the first run or if it can't be read."""
    if not where:
        return {}
    try:
        if where.startswith("https://"):
            data = requests.get(where, timeout=30).json()
        else:
            data = json.loads(Path(where).read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception as e:
        log.warning("previous feed not used: %s", e)
        return {}


def load_previous(where: str | None) -> dict[str, str]:
    """Details from the last published feed, by notice key, so unchanged notices are not fetched again."""
    return details_of(read_feed(where))


def details_of(feed: dict) -> dict[str, str]:
    return {n["key"]: n["detail"] for n in feed.get("notices", []) if n.get("key") and n.get("detail")}


def is_fresh(feed: dict, run_at, hours: float) -> bool:
    """True if the feed was published less than `hours` ago."""
    try:
        return run_at - datetime.fromisoformat(feed["generated_at"]) < timedelta(hours=hours)
    except (KeyError, TypeError, ValueError):
        return False


def add_details(notices: list[Notice], sources: dict, previous: dict[str, str], budget_s: float = DETAIL_BUDGET_S) -> int:
    started, fetched = time.monotonic(), 0
    for n in notices:
        if n.key in previous:
            n.detail_text = previous[n.key]
            continue
        if time.monotonic() - started > budget_s:
            continue
        try:
            n.detail_text = sources[n.source].fetch_detail(n)
            fetched += 1
        except Exception as e:
            log.warning("detail fetch failed for %s: %s", n.key, e)
    return fetched


def web_link(url: str) -> str:
    """Portal links are untrusted: only plain web links go into the feed."""
    return url if re.match(r"https?://", url or "", re.I) else ""


def to_row(n: Notice, labels: dict) -> dict:
    return {"key": n.key, "source": n.source, "portal": labels.get(n.source, n.source), "title": n.title,
            "url": web_link(n.url), "also_on": [u for u in map(web_link, n.also_on) if u], "ref": n.norm_ref or "", "org": n.org, "country": n.country, "type": n.notice_type,
            "reference": n.reference, "published": iso(n.published), "deadline": iso(n.deadline),
            "bd_only": n.bd_only, "detail": (n.detail_text or "")[:DETAIL_CHARS]}


def live_notices(notices: list[Notice], run_at) -> list[Notice]:
    """One copy of each notice, without those whose deadline has already passed."""
    return [n for n in merge_duplicates(notices) if not n.deadline or n.deadline > run_at]


def build_feed(notices: list[Notice], portals: list[dict], run_at) -> dict:
    labels = {p["name"]: p["label"] for p in portals}
    return {"generated_at": run_at.isoformat(), "portals": portals,
            "notices": [to_row(n, labels) for n in notices]}


def run(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(ROOT / "site" / "data" / "notices.json"))
    ap.add_argument("--previous", help="URL or path of the last published feed")
    ap.add_argument("--since", type=int, default=3, help="look back N days")
    ap.add_argument("--source", action="append", choices=sorted(REGISTRY), help="only these portals")
    ap.add_argument("--skip-if-fresh", type=float, metavar="HOURS",
                    help="write nothing if the previous feed is newer than this (backup runs)")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    run_at = dates.now()
    previous = read_feed(args.previous)
    if args.skip_if_fresh and is_fresh(previous, run_at, args.skip_if_fresh):
        log.info("today's feed is already published (%s); nothing to do", previous["generated_at"])
        return 0
    notices, portals, sources = collect(run_at - timedelta(days=args.since), args.source)
    live = live_notices(notices, run_at)
    fetched = add_details(live, sources, details_of(previous))
    feed = build_feed(live, portals, run_at)

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(feed, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    log.info("%d notices from %d portals written to %s (%d detail pages fetched)",
             len(feed["notices"]), sum(p["ok"] for p in portals), out, fetched)
    if portals and not any(p["ok"] for p in portals):
        log.error("every portal failed")
        return 1
    return 0


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(run())
