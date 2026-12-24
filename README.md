# TenderScreener

[![CI](https://github.com/rrraiyan/TenderScreener/actions/workflows/ci.yml/badge.svg)](https://github.com/rrraiyan/TenderScreener/actions/workflows/ci.yml)

**An autonomous agent that screens public procurement portals every day and emails only the tenders worth bidding on.**

Organisations that bid for consulting and training contracts lose hours scanning tender portals, and most of what they read is irrelevant (fuel, vehicles, construction…). TenderScreener reads every new notice from five international and national portals (UNDP, UNGM, Bangladesh e-GP, BRAC e-Tender, SME Foundation), narrows them to a shortlist with keyword filters, has an LLM judge each one against the organisation's service list, and delivers a short ranked digest by email. It runs daily for BuildNation, the organisation it was built for.

Non-technical staff control what it looks for (services, keywords, recipients, thresholds) from a **Google Sheet**, with no code changes. Their *Relevant / Not relevant* verdicts on past results are fed back to the model, so the screening adapts to the organisation over time.

![Daily digest email with two AI-scored tenders and the status of all five portals](docs/sample-digest.png)

*Digest from 23 December 2026: 1,202 notices scanned across all five portals, 363 of them new, narrowed to two matches. The LLM scores each match for fit and gives a one-line reason.*

## How it works

```
GitHub Actions (started daily by the Google Sheet's Apps Script trigger; cron slots as backup)
  │
  ├─ Settings    pull services, keywords, recipients from the Google Sheet control panel
  │              (falls back to the last saved copy if the sheet is unreachable)
  ├─ Fetch       one adapter per portal: HTML scraping, JSON APIs, token-protected search endpoints
  ├─ Dedupe      persistent memory of processed notices + cross-portal merge of the same tender
  ├─ Filter      keyword pre-filter on titles (English and Bangla)
  ├─ Enrich      fetch detail pages for the shortlist only
  ├─ Score       LLM rates fit 0-10, checks deliverability, writes a one-line reason
  │              provider chain: Gemini → Cohere → "unscored" (fail-open: nothing is lost)
  ├─ Deliver     HTML digest sent by Google Apps Script; matches logged to the sheet
  └─ Remember    commit state back to the repo for the next run
```

## Engineering highlights

- **Fault isolation:** each portal is independent. One broken or slow site never stops the run, and per-portal health with failure streaks is reported in every email.
- **Resilient LLM layer:** batched structured-JSON prompts, per-call timeouts, a circuit breaker that drops a failing provider for the rest of the run, and automatic fallback between free-tier providers. Built after observing real overload behaviour: 503/504 errors and five-minute responses.
- **No-code control and a feedback loop:** a Google Sheet plus Apps Script web app serves settings, sends email from an organisational account (no stored mailbox passwords) and logs results. Reviewers' verdicts become few-shot examples in the scoring prompt. The script is marked `@OnlyCurrentDoc`, so it can reach only its own spreadsheet, and `apps_script/appsscript.json` pins its OAuth scopes.
- **Exactly-once reporting:** a 2-day overlapping lookback plus persistent dedup means a missed run never loses notices and nothing is reported twice. State is saved only after a successful send.
- **Real-world scraping quirks handled:** anti-forgery tokens, fixed page-size APIs, User-Agent filtering, a server with an incomplete TLS chain (fixed by bundling the missing public intermediate certificate, keeping verification on), Bangla-numeral dates and mixed time zones.
- **Tested offline:** 30 pytest tests run against recorded real portal responses and fake LLM and email endpoints. They run before every scheduled run and in CI on Windows, macOS and Linux.
- **Zero cost:** GitHub Actions, free LLM tiers and Google Workspace. Secrets live only in GitHub Actions secrets, and the schedule is disabled unless explicitly enabled per repository.

## Quickstart

Needs Python 3.12 and an internet connection (the dry run reads the live portals). No API keys or accounts are needed.

**Windows (PowerShell)**

```powershell
git clone https://github.com/rrraiyan/TenderScreener.git
cd TenderScreener
py -3.12 -m venv .venv; .venv\Scripts\Activate.ps1
pip install -r requirements.txt
python -m pytest -q
copy .env.example .env
python -m agent.main --dry-run
```

`py` is the Python launcher that comes with the [python.org installer](https://www.python.org/downloads/windows/). If PowerShell says `py` is not recognized, install Python 3.12 from there, or replace `py -3.12` with the full path to your Python 3.12 `python.exe`.

If PowerShell blocks `Activate.ps1`, run `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass` first.

**macOS / Linux**

```bash
git clone https://github.com/rrraiyan/TenderScreener.git
cd TenderScreener
python3.12 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python -m pytest -q
cp .env.example .env
python -m agent.main --dry-run
```

`--dry-run` reads all five portals, prints the digest to the console and writes it to `dist/digest.html`. It sends no email and does not change `data/seen.json`. It looks back 2 days (`lookback_days` in `config/profile.yaml`) and skips notices already recorded in `data/seen.json`, so it lists only notices that are new since the last production run.

API keys are optional. Without `GEMINI_API_KEY` or `COHERE_API_KEY` in `.env`, keyword matches are listed as `[unscored]` for manual review. With a key, each candidate gets a 0-10 score and a one-line reason. Sending email needs the Google Sheet control panel (`APPS_SCRIPT_URL`, `APPS_SCRIPT_TOKEN`; setup steps are in the comment at the top of `apps_script/Code.gs`) or the SMTP settings in `.env.example`.

Other options: `--source egp` runs a single portal, `--since 3` looks back 3 days.

## Tests

```
python -m pytest -q
```

The 30 tests are offline: portal adapters run against recorded responses in `tests/fixtures/`, and the LLM and email endpoints are faked. They take a few seconds.

## Tech stack

Python 3.12 · requests · BeautifulSoup · Pydantic · Google Gemini & Cohere APIs · Google Apps Script · GitHub Actions · pytest

## Project structure

```
agent/
  main.py            pipeline orchestration and CLI (--dry-run, --source, --since)
  sources/           one adapter per portal behind a common Source interface
  scorer.py          LLM provider chain, prompts, JSON validation, feedback examples
  control_panel.py   Google Sheet settings + delivery client, with cache fallback
  filters.py         keyword pre-filter
  state.py           dedup memory and portal health
  notify.py          HTML/text digest rendering
apps_script/
  Code.gs            Google Sheet control panel, mailer and results log
  appsscript.json    Apps Script manifest with the pinned OAuth scopes
config/profile.yaml  default settings (overridden by the sheet)
data/seen.json       memory of processed notices, committed by the daily run
tests/               offline tests with recorded portal fixtures
.github/workflows/   daily.yml (production run), ci.yml (tests on 3 OSes)
```
