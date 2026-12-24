# TenderScreener web app (hosted edition)

A dashboard any organisation can use with its Google account: sign in, describe the company, paste a
free Gemini key, switch on daily scans. Nothing to install, no spreadsheet to edit, no server to pay for.

One Apps Script deployment serves everyone. It runs **as the person who opens it**, so each company's
data stays in its own account:

| What | Where it lives |
|---|---|
| Settings, every match, every email sent | a spreadsheet the app creates in the user's Drive (it can open only files it created) |
| Gemini key | the user's private script storage, never sent back to the page |
| Daily scan | a time trigger in the user's account, at the hour they pick |
| The email | sent from the user's own Gmail |
| Today's tender notices | the public feed that `.github/workflows/publish.yml` writes to GitHub Pages |

The app never scrapes a portal itself: the repository's daily job reads the five portals once and
publishes the public notices (`agent/publish.py`), and each dashboard filters and scores that feed
for its own company.

## Files

- `Code.gs`: server side (storage, the page's calls, the daily run, Gemini, email)
- `Core.gs`: matching, prompt and email logic with no Google services, tested in Node (`tests/webapp/`)
- `Index.html`: the dashboard, **built** from `ui/` by `python scripts/build_ui.py`; don't edit it by hand
- `appsscript.json`: manifest with the OAuth scopes and web app settings

## Deploy

1. Go to [script.google.com](https://script.google.com), create a new project and name it TenderScreener.
2. In Project Settings, tick **Show "appsscript.json" manifest file in editor**.
3. Replace the contents of `appsscript.json` and `Code.gs` with the files here, and add a script file
   `Core` and an HTML file `Index` with the contents of `Core.gs` and `Index.html`.
4. **Deploy → New deployment → Web app**: Execute as *User accessing the web app*, Who has access
   *Anyone with Google account*. Copy the web app URL.
5. Put that URL in `ui/config.json` (`"app_url"`) and run `python scripts/build_ui.py`, so the demo's
   setup page links to it.

Updating later: paste the changed files, then **Deploy → Manage deployments → Edit → New version**,
which keeps the same URL. A change that adds a permission scope needs each user to open the app and
allow it again.

The feed comes from `.github/workflows/publish.yml`: turn on GitHub Pages with *GitHub Actions* as
the source and set the repository variable `PUBLISH_ENABLED=true`. A Google time trigger
(`apps_script/feed_starter.gs`, setup steps at its top) starts the job each morning at about 06:30
Dhaka, because GitHub's own scheduler can start late or skip a day; GitHub's schedule stays as a
backup. If the feed is ever more than 36 hours old, each digest email and each Scan now says so.
GitHub turns off a public repository's scheduled workflows after 60 days with no activity, and a
turned-off workflow can't be started by the trigger either: Google then emails you the trigger's
error, and turning the workflow on again in the Actions tab fixes it. The GitHub token also has an
expiry date; note it, and replace the token in the script properties before then.

The feed URL defaults to this repository's GitHub Pages site. A fork sets the script property
`FEED_URL` to its own.

## What users see on first sign-in

Google shows *"Google hasn't verified this app"*, because the app is not submitted for Google's
verification. Users press **Advanced → Go to TenderScreener** and allow it once. Until an app is
verified, Google allows it 100 new users in total, and a Google Workspace admin can block
unverified apps for their organisation.

## Limits

These come from Google's free consumer quotas and apply per user account: a run may take at most
6 minutes (the app stops starting new AI calls after 4), triggers may run 90 minutes a day in total,
and email may reach 100 recipients a day. Up to 120 keyword matches per scan go to the AI, those with
the most keyword hits first; any beyond that, or beyond the time limit, are listed unscored, never dropped.
