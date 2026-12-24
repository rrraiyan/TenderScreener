"""Build the dashboard pages from ui/ and webapp/Core.gs.

Writes webapp/Index.html (the Apps Script app) and site/index.html (the public demo on GitHub Pages).
Both are single self-contained files. Run after editing anything in ui/:

    python scripts/build_ui.py          # write
    python scripts/build_ui.py --check  # fail if the built files are out of date (CI)
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FONTS = ('<link rel="preconnect" href="https://fonts.googleapis.com">'
         '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@400;500;600;700;800'
         '&family=IBM+Plex+Mono:wght@400;500;600&display=swap">')


def script(js: str) -> str:
    # keep "</script>" inside strings from closing the tag early
    return "<script>\n" + js.replace("</script", "<\\/script") + "\n</script>"


def page(title: str, description: str, head_extra: str, boot: str) -> str:
    css = (ROOT / "ui" / "styles.css").read_text(encoding="utf-8")
    core = (ROOT / "webapp" / "Core.gs").read_text(encoding="utf-8")
    app = (ROOT / "ui" / "app.js").read_text(encoding="utf-8")
    return (
        "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n"
        "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n"
        f"<title>{title}</title>\n<meta name=\"description\" content=\"{description}\">\n{head_extra}{FONTS}\n"
        f"<style>\n{css}</style>\n</head>\n<body>\n<div id=\"app\"></div>\n"
        f"{script(boot)}\n{script(core)}\n{script(app)}\n</body>\n</html>\n"
    )


def build() -> dict[Path, str]:
    demo = json.loads((ROOT / "ui" / "demo.json").read_text(encoding="utf-8"))
    config = json.loads((ROOT / "ui" / "config.json").read_text(encoding="utf-8"))
    desc = "Every morning, the tenders worth bidding on: an AI agent that reads five tender portals and emails a ranked shortlist."
    demo_boot = ("window.TS_MODE = 'demo';\n"
                 f"window.TS_NOW = {json.dumps(demo['now'])};\n"
                 f"window.TS_APP_URL = {json.dumps(config.get('app_url', ''))};\n"
                 f"window.TS_DEMO = {json.dumps(demo['state'], ensure_ascii=False)};")
    return {
        ROOT / "webapp" / "Index.html": page("TenderScreener", desc, '<base target="_top">\n', "window.TS_MODE = 'app';"),
        ROOT / "site" / "index.html": page("TenderScreener: tenders worth bidding on, every morning", desc, "", demo_boot),
    }


def main(argv: list[str]) -> int:
    outputs = build()
    if "--check" in argv:
        stale = [str(p.relative_to(ROOT)) for p, text in outputs.items()
                 if not p.exists() or p.read_text(encoding="utf-8") != text]
        if stale:
            print("Out of date, run: python scripts/build_ui.py\n  " + "\n  ".join(stale))
            return 1
        print("Built pages are up to date.")
        return 0
    for p, text in outputs.items():
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8", newline="\n")
        print(f"wrote {p.relative_to(ROOT)} ({len(text):,} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
