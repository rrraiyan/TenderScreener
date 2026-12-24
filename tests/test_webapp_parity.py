"""The hosted edition's keyword filter (webapp/Core.gs) must keep exactly what agent/filters.py keeps.

Runs both on the real portal pages in tests/fixtures/ with the example settings. Skipped where Node is
not installed; GitHub's runners have it.
"""
import json
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

from agent.filters import KeywordFilter
from tests.test_sources import read
from agent.sources import brac, egp, smef, undp, ungm

ROOT = Path(__file__).resolve().parent.parent
NODE = shutil.which("node")


def fixture_notices():
    return (ungm.parse_search(read("ungm_search.html")) + undp.parse_list(read("undp_list.html"))
            + egp.parse_page(read("egp_page.html")) + brac.parse_list(json.loads(read("brac_live.json")))
            + smef.parse_list(read("smef_notices.html")))


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_webapp_keyword_filter_matches_python():
    cfg = yaml.safe_load((ROOT / "config" / "profile.yaml").read_text(encoding="utf-8"))
    notices = fixture_notices()
    expected = [n.key for n in KeywordFilter(cfg["include_keywords"], cfg["exclude_keywords"],
                                             cfg.get("exclude_notice_types")).apply(notices)]
    payload = {"settings": {k: cfg.get(k) or [] for k in ("include_keywords", "exclude_keywords", "exclude_notice_types")},
               "notices": [{"key": n.key, "title": n.title, "type": n.notice_type} for n in notices]}
    script = ("const CORE = require(process.argv[1]); let d = '';"
              "process.stdin.on('data', c => d += c).on('end', () => { const p = JSON.parse(d);"
              "process.stdout.write(JSON.stringify(CORE.keywordFilter(p.notices, p.settings).map(n => n.key))); });")
    out = subprocess.run([NODE, "-e", script, str(ROOT / "webapp" / "Core.gs")], input=json.dumps(payload),
                         capture_output=True, text=True, encoding="utf-8", check=True).stdout
    assert len(expected) > 20  # the fixtures hold enough matches for this to mean something
    assert json.loads(out) == expected
