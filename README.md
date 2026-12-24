# TenderScreener

[![CI](https://github.com/rrraiyan/TenderScreener/actions/workflows/ci.yml/badge.svg)](https://github.com/rrraiyan/TenderScreener/actions/workflows/ci.yml)

**An autonomous agent that screens public procurement portals every day and emails only the tenders worth bidding on.**

Organisations that bid for consulting and training contracts lose hours scanning tender portals, and most of what they read is irrelevant (fuel, vehicles, construction…). TenderScreener reads every new notice from five international and national portals (UNDP, UNGM, Bangladesh e-GP, BRAC e-Tender, SME Foundation), narrows them to a shortlist with keyword filters, has an LLM judge each one against the organisation's service list, and delivers a short ranked digest by email. It was built for BuildNation, a Bangladeshi edtech company, to screen tenders for its training and consulting work, and any organisation can point it at its own services.

Non-technical staff control what it looks for (services, keywords, recipients, thresholds) from a dashboard or a **Google Sheet**, with no code changes. Their verdicts on past results (*Relevant*, *Not relevant*, *Applying*, *Applied*, with notes) are fed back to the model, so the screening adapts to the organisation over time.

**[Try the live demo](https://rrraiyan.github.io/TenderScreener/)**: a demo company with a selection of real digests from 15 to 23 December 2026. No sign-up needed.

## Two ways to run it

- **Hosted dashboard** (`webapp/`): any organisation signs in with Google, describes itself, pastes a free Gemini key (a Cohere key is an optional backup) and switches on daily scans. Settings, results and the schedule live in its own Google account, and the email comes from its own Gmail. A daily GitHub Actions job reads the portals once and publishes the public notices for every dashboard (`agent/publish.py`). Setup: [webapp/README.md](webapp/README.md).
- **Self-hosted** (`agent/`): the full pipeline runs in your own fork on GitHub Actions, controlled from a Google Sheet. This is the setup described below.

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
- **Tested offline:** 46 pytest tests run against recorded real portal responses and fake LLM and email endpoints, and 47 Node tests run the hosted edition's server code against stand-ins for Google's services. A parity test checks that both editions' keyword filters keep exactly the same notices from the recorded portal pages. They run before every scheduled run and in CI on Windows, macOS and Linux.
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

## Use it for your organisation

The settings in `config/profile.yaml` and the sheet's starter rows are BuildNation's setup, kept as a worked example. To screen tenders for another organisation:

1. **Describe the organisation:** a short intro, the services it offers or wants to grow into, and where it can deliver (for example "remotely anywhere, or in person in Nepal"). The AI scores each notice against this text and rejects work outside the delivery area.
2. **Write the keyword lists:** a notice reaches the AI only if its title contains an include keyword and no exclude keyword, so this list decides what is ever considered. Start broad and narrow it with the reviewers' verdicts.
3. **Set the name and recipients:** `name` is the heading and sender name of the digest.
4. **Run it daily (optional):** fork the repository (or copy it into a private one), turn on Actions in its Actions tab, follow the setup steps at the top of `apps_script/Code.gs` (Google Sheet control panel, web app, daily trigger), add `GEMINI_API_KEY`, `APPS_SCRIPT_URL` and `APPS_SCRIPT_TOKEN` as repository secrets, and set the repository variable `TENDER_WATCH_ENABLED=true`.

Steps 1 to 3 can be done in the sheet, with no code. Without the sheet, edit `config/profile.yaml` and send by SMTP: the settings are in `.env.example`, and on GitHub they go in the secrets `GMAIL_USER`, `GMAIL_APP_PASSWORD` and `EMAIL_TO`.

Dates in the digest and the 08:00 daily start use Dhaka time, since four of the five portals publish in it.

The five portals cover UN agencies worldwide and Bangladesh's national ones. Another portal is one adapter file in `agent/sources/` behind the common `Source` interface, plus its entry in `agent/sources/__init__.py`.

## Tests

```
python -m pytest -q
node --test "tests/webapp/*.test.js"
```

All tests are offline: portal adapters run against recorded responses in `tests/fixtures/`, the LLM and email endpoints are faked, and the hosted edition runs against stand-ins for Google's services. They take a few seconds.

After editing anything in `ui/`, rebuild the dashboard pages with `python scripts/build_ui.py`.

## Tech stack

Python 3.12 · requests · BeautifulSoup · Pydantic · Google Gemini & Cohere APIs · Google Apps Script · GitHub Actions and Pages · pytest · Node test runner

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
  publish.py         daily public notice feed for the hosted dashboard
webapp/              hosted edition: Apps Script server, shared logic, built dashboard page
ui/                  dashboard source (styles, script, demo data), built by scripts/build_ui.py
site/                GitHub Pages site: landing page and live demo (built)
apps_script/
  Code.gs            Google Sheet control panel, mailer and results log
  feed_starter.gs    daily Google trigger that starts the hosted edition's feed job
  appsscript.json    Apps Script manifest with the pinned OAuth scopes
config/profile.yaml  example settings (BuildNation's setup), overridden by the sheet
data/seen.json       memory of processed notices, committed by the daily run
tests/               offline tests with recorded portal fixtures; tests/webapp/ for the hosted edition
.github/workflows/   daily.yml (self-hosted run), publish.yml (feed and site), ci.yml (tests on 3 OSes)
```
