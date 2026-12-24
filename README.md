# TenderScreener

[![CI](https://github.com/rrraiyan/TenderScreener/actions/workflows/ci.yml/badge.svg)](https://github.com/rrraiyan/TenderScreener/actions/workflows/ci.yml)

**Every morning, TenderScreener reads five public tender portals, has an AI judge the likely ones against what your organisation does, and emails a short ranked list of the tenders worth bidding on.**

On 23 December 2026 it read 1,202 notices across UNDP, UNGM, Bangladesh e-GP, BRAC e-Tender and the SME Foundation. 363 of them were new. Two were worth a bid, and those two were the whole list.

It started at BuildNation, a Bangladeshi edtech company, where I built it during my internship so the team could stop scrolling portals full of fuel, vehicle and construction notices. Any organisation can point it at its own services.

[![The TenderScreener dashboard on a laptop and a phone, showing the 23 December briefing: 2 matches from 1,202 notices read](docs/dashboard-preview.png)](https://rrraiyan.github.io/TenderScreener/)

**[Open the live demo](https://rrraiyan.github.io/TenderScreener/)** to see it at work for a made-up company, Acme Learning, with real digests from 15 to 23 December 2026. No sign-up, nothing to install. Inside it you can review the matches, mark verdicts, read the emails it sent and open the sheet it keeps.

## What it does for a team

- **Reads the portals so nobody has to.** One run covers UN agencies worldwide and Bangladesh's national systems, in English and Bangla.
- **Scores fit with AI.** A keyword filter shortlists titles, then Gemini scores each one against the organisation's own description, services and delivery area, and says why in one line. If Gemini fails or reaches its free limit, an optional Cohere key takes over. If both fail, matches arrive marked unscored instead of being dropped.
- **Learns from the team.** Staff mark results *Relevant*, *Not relevant*, *Applying* or *Applied*, with notes. The last 30 verdicts go into every scoring prompt, so the ranking adapts to what the team actually bids on.
- **Needs no developer to run.** Services, keywords, recipients and the minimum score are set in a dashboard or a Google Sheet, with no code changes.
- **Costs nothing to run.** It uses a free Google account and the free tiers of GitHub Actions and Pages, Gemini and Cohere.

## Three ways in

| You want to | Start here |
|---|---|
| See it working | [The live demo](https://rrraiyan.github.io/TenderScreener/), then the [Quickstart](#quickstart): the tests and a dry run against the live portals, with no keys or accounts |
| Give a team a dashboard | Deploy the **hosted dashboard** (`webapp/`) from a Google account by following [webapp/README.md](webapp/README.md). Each user then signs in with Google, describes the company, pastes a free Gemini key and switches on daily scans. Settings, results and the schedule stay in their own Google account, and the email comes from their own Gmail. |
| Run the whole pipeline yourself | The **self-hosted** agent (`agent/`), in your own fork on GitHub Actions, controlled from a Google Sheet: [Use it for your organisation](#use-it-for-your-organisation) |

## How it works

The self-hosted agent runs this pipeline once a day:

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

The hosted dashboard splits the same work in two, so the portals are read once a day for everyone:

```
~06:30 Dhaka  a Google time trigger (apps_script/feed_starter.gs) starts publish.yml on GitHub Actions
              → reads the five portals once and publishes the public notices to GitHub Pages (agent/publish.py)
08:00-12:00   each user's own trigger, at the hour they pick, runs the web app as that user
              → keyword filter → Gemini (Cohere as backup) → email from their Gmail → rows in their own sheet
```

## Engineering highlights

- **Fault isolation:** each portal is independent. One broken or slow site never stops the run, and per-portal health with failure streaks is reported in every email.
- **Resilient LLM layer:** batched structured-JSON prompts, per-call timeouts, a circuit breaker that drops a failing provider for the rest of the run, and automatic fallback between free-tier providers. Built after observing real overload behaviour: 503/504 errors and five-minute responses.
- **No-code control and a feedback loop:** a Google Sheet plus Apps Script web app serves settings, sends email from an organisational account (no stored mailbox passwords) and logs results. Reviewers' verdicts become few-shot examples in the scoring prompt. The script is marked `@OnlyCurrentDoc`, so it can reach only its own spreadsheet, and `apps_script/appsscript.json` pins its OAuth scopes.
- **Exactly-once reporting:** a 2-day overlapping lookback plus persistent dedup means a missed day never loses notices and nothing is reported twice. State is saved only after a successful send.
- **Real-world scraping quirks handled:** anti-forgery tokens, fixed page-size APIs, User-Agent filtering, a server with an incomplete TLS chain (fixed by bundling the missing public intermediate certificate, keeping verification on), Bangla-numeral dates and mixed time zones.
- **Tested offline:** 46 pytest tests run against recorded real portal responses and fake LLM and email endpoints, and 55 Node tests run the hosted edition's server code against stand-ins for Google's services. A parity test checks that both editions' keyword filters keep exactly the same notices from the recorded portal pages. They run before every scheduled run and in CI on Windows, macOS and Linux.
- **Zero cost:** free tiers of GitHub Actions, Gemini and Cohere, and a free Google account. Secrets live only in GitHub Actions secrets, and the schedule is disabled unless explicitly enabled per repository.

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
