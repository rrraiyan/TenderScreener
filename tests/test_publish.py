"""The public feed that the hosted dashboard reads (agent/publish.py), with fake portals."""
import json
from datetime import datetime, timedelta, timezone

from agent import publish
from agent.models import Notice

NOW = datetime(2026, 12, 23, 1, 30, tzinfo=timezone.utc)


def notice(source, id_, ref="", deadline_days=10, **kw):
    kw.setdefault("deadline", NOW + timedelta(days=deadline_days))
    return Notice(source=source, id=id_, title=f"Notice {id_}", url=f"https://{source}.example/{id_}",
                  reference=ref, published=NOW - timedelta(days=1), **kw)


class FakeSource:
    def __init__(self, name, rows=None, error=None, details=None):
        self.name, self.label, self.rows, self.error = name, name.upper(), rows or [], error
        self.scanned, self.details, self.detail_calls = 0, details or {}, []

    def fetch(self, since):
        if self.error:
            raise self.error
        self.scanned = len(self.rows) + 5
        return list(self.rows)

    def fetch_detail(self, n):
        self.detail_calls.append(n.key)
        if n.id in self.details and isinstance(self.details[n.id], Exception):
            raise self.details[n.id]
        return self.details.get(n.id, "x" * 3000)


def patch_registry(monkeypatch, *fakes):
    monkeypatch.setattr(publish, "REGISTRY", {f.name: (lambda f=f: f) for f in fakes})


def test_one_failed_portal_does_not_stop_the_feed(monkeypatch):
    ok = FakeSource("undp", [notice("undp", "1")])
    bad = FakeSource("smef", error=TimeoutError("smef.gov.bd did not answer"))
    patch_registry(monkeypatch, ok, bad)
    notices, portals, _ = publish.collect(NOW)
    assert [n.key for n in notices] == ["undp:1"]
    assert portals[0] == {"name": "undp", "label": "UNDP", "ok": True, "scanned": 6, "error": ""}
    assert portals[1]["ok"] is False and portals[1]["scanned"] == 0
    assert "did not answer" in portals[1]["error"]


def test_same_un_notice_on_two_portals_is_kept_once():
    a = notice("undp", "1", ref="UNDP-BGD-00123,1")
    b = notice("ungm", "9", ref="UNDP-BGD-00123")
    c = notice("egp", "5")
    live = publish.live_notices([a, b, c, notice("egp", "5")], NOW)
    assert [n.key for n in live] == ["undp:1", "egp:5"]
    assert live[0].also_on == ["https://ungm.example/9"]


def test_closed_notices_are_left_out():
    live = publish.live_notices([notice("egp", "1", deadline_days=-1), notice("egp", "2"),
                                 notice("egp", "3", deadline=None)], NOW)
    assert [n.id for n in live] == ["2", "3"]


def test_details_reused_from_last_feed_and_failures_tolerated():
    src = FakeSource("egp", details={"2": RuntimeError("page gone")})
    rows = [notice("egp", "1"), notice("egp", "2"), notice("egp", "3")]
    fetched = publish.add_details(rows, {"egp": src}, {"egp:1": "already known"})
    assert rows[0].detail_text == "already known"
    assert rows[1].detail_text == "" and rows[2].detail_text == "x" * 3000
    assert src.detail_calls == ["egp:2", "egp:3"] and fetched == 1


def test_detail_budget_stops_page_fetches():
    src = FakeSource("egp")
    rows = [notice("egp", "1"), notice("egp", "2")]
    publish.add_details(rows, {"egp": src}, {}, budget_s=-1)
    assert src.detail_calls == []


def test_feed_rows_hold_public_fields_only(monkeypatch, tmp_path):
    src = FakeSource("egp", [notice("egp", "1", org="LGED", country="Bangladesh", notice_type="Services",
                                    bd_only=True)])
    patch_registry(monkeypatch, src)
    monkeypatch.setattr(publish.dates, "now", lambda: NOW)
    out = tmp_path / "data" / "notices.json"
    assert publish.run(["--out", str(out)]) == 0
    feed = json.loads(out.read_text(encoding="utf-8"))
    assert feed["generated_at"] == NOW.isoformat()
    row = feed["notices"][0]
    assert set(row) == {"key", "source", "portal", "title", "url", "also_on", "ref", "org", "country", "type",
                        "reference", "published", "deadline", "bd_only", "detail"}
    assert row["key"] == "egp:1" and row["portal"] == "EGP" and row["bd_only"] is True
    assert len(row["detail"]) == publish.DETAIL_CHARS
    assert row["deadline"] == (NOW + timedelta(days=10)).isoformat()


def test_previous_feed_from_a_file(tmp_path):
    old = tmp_path / "old.json"
    old.write_text(json.dumps({"notices": [{"key": "egp:1", "detail": "d"}, {"key": "egp:2", "detail": ""}]}))
    assert publish.load_previous(str(old)) == {"egp:1": "d"}
    assert publish.load_previous(str(tmp_path / "missing.json")) == {}
    assert publish.load_previous(None) == {}


def test_every_portal_failing_is_an_error(monkeypatch, tmp_path):
    patch_registry(monkeypatch, FakeSource("undp", error=RuntimeError("down")))
    monkeypatch.setattr(publish.dates, "now", lambda: NOW)
    assert publish.run(["--out", str(tmp_path / "n.json")]) == 1


def test_only_plain_web_links_and_un_references_go_out():
    n = notice("smef", "1", ref="UNDP-BGD-00123,1")
    n.url, n.also_on = "javascript:alert(1)", ["https://ungm.example/9", "data:text/html,x"]
    row = publish.to_row(n, {})
    assert row["url"] == "" and row["also_on"] == ["https://ungm.example/9"]
    assert row["ref"] == "UNDP-BGD-00123"
    assert publish.to_row(notice("egp", "2", ref="e-GP 123"), {})["ref"] == ""


def test_backup_run_skips_when_todays_feed_is_out(monkeypatch, tmp_path):
    src = FakeSource("egp", [notice("egp", "1")])
    patch_registry(monkeypatch, src)
    monkeypatch.setattr(publish.dates, "now", lambda: NOW)
    old = tmp_path / "old.json"
    out = tmp_path / "data" / "notices.json"
    old.write_text(json.dumps({"generated_at": (NOW - timedelta(hours=1)).isoformat(), "notices": []}))
    assert publish.run(["--out", str(out), "--previous", str(old), "--skip-if-fresh", "12"]) == 0
    assert not out.exists() and src.scanned == 0, "nothing fetched or written"
    old.write_text(json.dumps({"generated_at": (NOW - timedelta(hours=20)).isoformat(),
                               "notices": [{"key": "egp:1", "detail": "kept"}]}))
    assert publish.run(["--out", str(out), "--previous", str(old), "--skip-if-fresh", "12"]) == 0
    assert json.loads(out.read_text(encoding="utf-8"))["notices"][0]["detail"] == "kept"
    assert publish.is_fresh({}, NOW, 12) is False


def test_previous_feed_that_is_not_an_object_is_ignored(tmp_path):
    bad = tmp_path / "bad.json"
    bad.write_text("[1, 2]")
    assert publish.read_feed(str(bad)) == {} and publish.load_previous(str(bad)) == {}
