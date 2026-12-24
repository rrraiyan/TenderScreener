/**
 * TenderScreener web app (Google Apps Script).
 *
 * One deployment serves every company. It runs as the person who opens it, so each company's
 * settings, results, schedule and emails live in that company's own Google account:
 *   - settings, results and sent digests: a spreadsheet the app creates in their Drive
 *     (the app can open only files it created: drive.file scope);
 *   - the AI key: their private script storage (UserProperties), never sent back to the page;
 *   - the daily run: a time trigger in their account; the email goes from their own Gmail.
 * The day's public tender notices come from the feed that the repository's daily job publishes
 * on GitHub Pages (agent/publish.py), so the app itself never scrapes a portal.
 *
 * Deploy: Deploy → New deployment → Web app, Execute as "User accessing the web app",
 * Who has access "Anyone with a Google account". Setup steps: webapp/README.md.
 */

var FEED_URL_DEFAULT = 'https://rrraiyan.github.io/TenderScreener/data/notices.json';
var TZ_OFFSET_HOURS = 6;   // digest dates in Dhaka time, like the portals
var TABS = { settings: 'Settings', log: 'Opportunities', digests: 'Digests', seen: 'Seen' };
var VERDICTS = ['', 'Relevant', 'Not relevant', 'Applying', 'Applied'];
var LOG_HEADERS = ['Date found', 'Score', 'Title', 'Organisation', 'Country', 'Deadline', 'Link', 'Why (AI)', 'Portal', 'Your verdict', 'Notes', 'Key'];
var SEEN_DAYS = 21;
var MAX_AI_ITEMS = 120;
var RUN_BUDGET_MS = 240000;   // Apps Script stops a run at 6 minutes; no new AI call starts after 4
var CELL_LIMIT = 49000;       // a Sheets cell holds 50,000 characters

var DEFAULTS = {
  company: '', name: '', about: '', delivery: '', services: [],
  include_keywords: [], exclude_keywords: [],
  exclude_notice_types: ['Works'], recipients: [], min_score: 6, send_when_empty: true, hour: 8,
  sources: { undp: true, ungm: true, egp: true, brac: true, smef: true }
};

// ------------------------------------------------------------------ page

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('TenderScreener')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// ------------------------------------------------------------------ storage (a spreadsheet in the user's Drive)

function props_() { return PropertiesService.getUserProperties(); }

var storeId_ = null;

function store_() {
  if (storeId_) return storeId_;
  var id = props_().getProperty('SHEET_ID');
  if (id) {
    try {
      read_(id, TABS.settings + '!A1');
      return (storeId_ = id);
    } catch (e) {
      if (!/not found/i.test(String(e && e.message))) throw e;
      props_().deleteProperty('SHEET_ID');   // the sheet was deleted for good: start a new one
    }
  }
  var created = Sheets.Spreadsheets.create({
    properties: { title: 'TenderScreener: your settings and results' },
    sheets: [TABS.settings, TABS.log, TABS.digests, TABS.seen].map(function (t) { return { properties: { title: t } }; })
  });
  id = created.spreadsheetId;
  // a drop-down for "Your verdict" in the sheet, as in the self-hosted control panel
  var logSheet = (created.sheets || []).filter(function (x) { return x.properties.title === TABS.log; })[0];
  try {
    if (logSheet) Sheets.Spreadsheets.batchUpdate({ requests: [{ setDataValidation: {
      range: { sheetId: logSheet.properties.sheetId, startRowIndex: 1, startColumnIndex: 9, endColumnIndex: 10 },
      rule: { condition: { type: 'ONE_OF_LIST', values: VERDICTS.slice(1).map(function (v) { return { userEnteredValue: v }; }) },
              showCustomUi: true, strict: false } } }] }, id);
  } catch (e) { /* only a convenience: the dashboard sets verdicts either way */ }
  write_(id, TABS.settings + '!A1:C1', [['Setting', 'Value', 'Edit here or in the dashboard']]);
  write_(id, TABS.log + '!A1:L1', [LOG_HEADERS]);
  write_(id, TABS.digests + '!A1:E1', [['Sent', 'Subject', 'Matches', 'Notices read', 'Data']]);
  write_(id, TABS.seen + '!A1:B1', [['Key', 'Last listed in the feed']]);
  props_().setProperty('SHEET_ID', id);
  return (storeId_ = id);
}

function read_(id, range) {
  var r = Sheets.Spreadsheets.Values.get(id, range);
  return r.values || [];
}

function write_(id, range, rows) {
  Sheets.Spreadsheets.Values.update({ values: rows }, id, range, { valueInputOption: 'RAW' });
}

function append_(id, range, rows) {
  if (!rows.length) return;
  Sheets.Spreadsheets.Values.append({ values: rows }, id, range, { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' });
}

var LIST_KEYS = ['include_keywords', 'exclude_keywords', 'exclude_notice_types', 'recipients'];

function readSettings_(id) {
  var s = JSON.parse(JSON.stringify(DEFAULTS));
  read_(id, TABS.settings + '!A2:B').forEach(function (r) {
    var k = String(r[0] || '').trim(), v = r[1] == null ? '' : String(r[1]);
    if (!k || !Object.prototype.hasOwnProperty.call(DEFAULTS, k)) return;
    if (LIST_KEYS.indexOf(k) !== -1) s[k] = CORE.splitList(v);
    else if (k === 'services') s[k] = v.split('\n').map(function (line) {
      var i = line.indexOf(':');
      return line.trim() ? { name: (i > -1 ? line.slice(0, i) : line).trim(), description: i > -1 ? line.slice(i + 1).trim() : '' } : null;
    }).filter(Boolean);
    else if (k === 'sources') { try { s[k] = Object.assign({}, DEFAULTS.sources, JSON.parse(v)); } catch (e) { /* keep defaults */ } }
    else if (k === 'min_score' || k === 'hour') {
      var num = v.trim() !== '' && isFinite(Number(v)) ? Math.round(Number(v)) : DEFAULTS[k];
      s[k] = Math.min(k === 'hour' ? 23 : 10, Math.max(0, num));   // the sheet can hold anything
    }
    else if (k === 'send_when_empty') s[k] = v.trim().toLowerCase() !== 'false';   // a typed FALSE reads back as "FALSE"
    else s[k] = v;
  });
  return s;
}

/** The digest's heading and sender name: the saved one, or the company's name. */
function digestName_(s) {
  return s.name || (s.company ? s.company + ' Tender Watch' : 'Tender Watch');
}

function writeSettings_(id, s) {
  var rows = Object.keys(DEFAULTS).map(function (k) {
    var v = s[k];
    if (LIST_KEYS.indexOf(k) !== -1) v = (v || []).join(', ');
    else if (k === 'services') v = (v || []).map(function (x) { return x.name + (x.description ? ': ' + x.description : ''); }).join('\n');
    else if (k === 'sources') v = JSON.stringify(v || DEFAULTS.sources);
    return [k, v == null ? '' : String(v)];
  });
  write_(id, TABS.settings + '!A2:B' + (rows.length + 1), rows);
}

/** The last `n` digests, newest first, reading only those rows of the large Data column. */
function recentDigests_(id, n) {
  var rows = read_(id, TABS.digests + '!A2:A').length;
  if (!rows) return [];
  var first = Math.max(2, rows + 2 - n);
  return read_(id, TABS.digests + '!E' + first + ':E' + (rows + 1)).reverse().map(function (r) {
    try { return JSON.parse(r[0]); } catch (e) { return null; }
  }).filter(Boolean);
}

// ------------------------------------------------------------------ the page's calls (google.script.run)

function apiGetState() {
  var id = store_();
  var s = readSettings_(id);
  var digests = recentDigests_(id, 30);
  var verdicts = {};
  read_(id, TABS.log + '!J2:L').forEach(function (r) { if (r[2] && r[0]) verdicts[r[2]] = r[0]; });
  return {
    mode: 'app', email: Session.getActiveUser().getEmail(), settings: Object.assign({}, s, { name: digestName_(s) }),
    setupDone: CORE.validateSettings(s).length === 0 && !!(props_().getProperty('GEMINI_KEY') || props_().getProperty('COHERE_KEY')),
    keySaved: !!props_().getProperty('GEMINI_KEY'), backupKeySaved: !!props_().getProperty('COHERE_KEY'), scheduled: hasTrigger_(),
    sheetUrl: 'https://docs.google.com/spreadsheets/d/' + id + '/edit', digests: digests, verdicts: verdicts,
    lastRun: lastRun_()
  };
}

function apiSaveSettings(input) {
  var id = store_();
  var s = Object.assign(readSettings_(id), sanitize_(input));
  writeSettings_(id, s);
  if (hasTrigger_()) installTrigger_(s.hour);
  return { ok: true, problems: CORE.validateSettings(s), state: apiGetState() };
}

function sanitize_(input) {
  var out = {};
  ['company', 'name', 'about', 'delivery'].forEach(function (k) { if (k in input) out[k] = String(input[k] || '').slice(0, 2000); });
  LIST_KEYS.forEach(function (k) { if (k in input) out[k] = CORE.splitList(Array.isArray(input[k]) ? input[k].join(',') : input[k]).slice(0, 200); });
  if ('services' in input) out.services = (input.services || []).slice(0, 40).map(function (x) {
    return { name: String(x.name || '').slice(0, 120), description: String(x.description || '').slice(0, 300) };
  }).filter(function (x) { return x.name; });
  if ('min_score' in input) out.min_score = Math.min(10, Math.max(0, isFinite(Number(input.min_score)) ? Math.round(Number(input.min_score)) : 6));
  if ('hour' in input) out.hour = Math.min(23, Math.max(0, isFinite(Number(input.hour)) ? Math.round(Number(input.hour)) : 8));
  if ('send_when_empty' in input) out.send_when_empty = input.send_when_empty !== false && input.send_when_empty !== 'false';
  if ('sources' in input) { out.sources = {}; Object.keys(DEFAULTS.sources).forEach(function (k) { out.sources[k] = input.sources[k] !== false; }); }
  return out;
}

/** Saves an AI key after testing it. provider is 'gemini' (main) or 'cohere' (optional backup). */
function apiSaveKey(key, provider) {
  var p = provider === 'cohere' ? 'COHERE_KEY' : 'GEMINI_KEY', test = provider === 'cohere' ? testCohere_ : testGemini_;
  key = String(key || '').trim();
  if (!key) { props_().deleteProperty(p); return { ok: true, keySaved: false }; }
  var result = test(key);
  if (!result.ok) return { ok: false, message: result.message };
  props_().setProperty(p, key);
  return { ok: true, keySaved: true, message: result.message };
}

function apiTestKey(provider) {
  var key = props_().getProperty(provider === 'cohere' ? 'COHERE_KEY' : 'GEMINI_KEY');
  if (!key) return { ok: false, message: 'No key saved yet.' };
  return provider === 'cohere' ? testCohere_(key) : testGemini_(key);
}

function apiSetSchedule(on) {
  var id = store_(), s = readSettings_(id);
  if (on) {
    var problems = CORE.validateSettings(s);
    if (!props_().getProperty('GEMINI_KEY') && !props_().getProperty('COHERE_KEY')) problems.push('Save your AI key first.');
    if (problems.length) return { ok: false, problems: problems };
    installTrigger_(s.hour);
  } else {
    removeTriggers_();
  }
  return { ok: true, state: apiGetState() };
}

function apiSetVerdict(key, verdict, note) {
  if (VERDICTS.indexOf(verdict) === -1) throw new Error('Unknown verdict');
  var id = store_();
  var keys = read_(id, TABS.log + '!L2:L');
  for (var i = 0; i < keys.length; i++) {
    if (keys[i][0] === key) {
      if (note) write_(id, TABS.log + '!J' + (i + 2) + ':K' + (i + 2), [[verdict, String(note).slice(0, 300)]]);
      else write_(id, TABS.log + '!J' + (i + 2), [[verdict]]);   // keeps any note typed in the sheet
      return { ok: true };
    }
  }
  return { ok: false, message: 'That tender is not in your log yet.' };
}

/** "Scan now" on the page: the same run as the daily one, so a new company sees a digest at once. */
function apiRunNow() {
  var result = run_({ manual: true });
  return { ok: true, result: result, state: apiGetState() };
}

// ------------------------------------------------------------------ schedule

function hasTrigger_() {
  return ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'dailyRun'; });
}

function removeTriggers_() {
  ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'dailyRun'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
}

function installTrigger_(hour) {
  removeTriggers_();
  ScriptApp.newTrigger('dailyRun').timeBased().everyDays(1).atHour(hour).nearMinute(5).inTimezone('Asia/Dhaka').create();
}

/** The morning trigger. A run that can't start throws, so Google emails the account owner about it. */
function dailyRun() {
  var r = run_({ manual: false });
  if (r && r.ok === false && !r.busy) throw new Error('TenderScreener could not scan: ' + (r.problems || []).join(' '));
}

/** One run at a time per account, so a manual scan and the morning run never email twice. */
function run_(opts) {
  var lock = LockService.getUserLock();
  if (!lock.tryLock(1000)) return { ok: false, busy: true, problems: ['A scan is already running. Its progress shows on Today; try again once it ends.'] };
  var result;
  try {
    logStart_();
    try {
      result = scan_(opts);
    } catch (e) {
      result = { ok: false, problems: [plainError_(e)] };
    }
    log_(result.ok === false ? 'Stopped: ' + (result.problems || []).join(' ') : 'Done.');
    saveLastRun_(result);
  } finally {
    lock.releaseLock();
  }
  return result;
}

// ------------------------------------------------------------------ scan log (what the dashboard shows while a scan runs)

var LOG_KEY = 'scan_log';

// The log is a convenience: none of these may ever stop a scan, so each one swallows its own errors.
function logStart_() {
  try { CacheService.getUserCache().put(LOG_KEY, JSON.stringify({ started: new Date().toISOString(), lines: [] }), 3600); } catch (e) { /* no log this run */ }
}

/** One line of progress. The page reads these every few seconds while Scan now runs. */
function log_(text) {
  try {
    var cache = CacheService.getUserCache(), cur = null;
    try { cur = JSON.parse(cache.get(LOG_KEY) || 'null'); } catch (e) { cur = null; }
    if (!cur) cur = { started: new Date().toISOString(), lines: [] };
    cur.lines.push({ at: new Date().toISOString(), text: String(text).slice(0, 300) });
    cur.lines = cur.lines.slice(-40);
    cache.put(LOG_KEY, JSON.stringify(cur), 3600);
  } catch (e) { /* the scan goes on without this line */ }
}

function readLog_() {
  try { return JSON.parse(CacheService.getUserCache().get(LOG_KEY) || 'null'); } catch (e) { return null; }
}

function apiScanLog() { return readLog_() || { started: null, lines: [] }; }

/** The last run's outcome stays after the page closes, so a morning scan that stopped is visible later. */
function saveLastRun_(result) {
  try {
    var cur = readLog_() || { lines: [] };
    var problems = (result.problems || []).join(' ').slice(0, 1000);
    var last = { at: new Date().toISOString(), ok: result.ok !== false, problems: problems ? [problems] : [], lines: (cur.lines || []).slice(-25) };
    var text = JSON.stringify(last);
    // a property holds 9 KB; Bengali text takes up to 3 bytes a character, so count bytes, not characters
    while (Utilities.newBlob(text).getBytes().length > 8500 && last.lines.length) { last.lines.shift(); text = JSON.stringify(last); }
    props_().setProperty('LAST_RUN', text);
  } catch (e) { /* the dashboard just won't show this run's record */ }
}

function lastRun_() {
  try { return JSON.parse(props_().getProperty('LAST_RUN') || 'null'); } catch (e) { return null; }
}

/** An error in words a user can act on. Our own errors are already plain; others lose any address they carry. */
function plainError_(e) {
  var m = String((e && e.message) || e || 'Unknown error').replace(/https?:\/\/\S+/g, '').trim();
  if (/Service invoked too many times|quota/i.test(m)) return 'A daily Google limit was reached. Try again tomorrow.';
  if (/Address unavailable|DNS|timed? ?out|Timeout/i.test(m)) return 'A service did not answer in time. Try again in a few minutes.';
  if (/Sheets|spreadsheet|Requested entity/i.test(m)) return 'Your sheet could not be opened or written to: ' + m.slice(0, 160);
  return m.slice(0, 200);
}

// ------------------------------------------------------------------ the run

function scan_(opts) {
  var started = Date.now();
  log_('Reading your settings.');
  var id = store_(), s = readSettings_(id), name = digestName_(s);
  var problems = CORE.validateSettings(s);
  if (problems.length) return { ok: false, problems: problems };
  var runIso = new Date().toISOString();

  log_('Reading the tender feed.');
  var feed = fetchFeed_();
  var portals = (feed.portals || []).filter(function (p) { return s.sources[p.name] !== false; });
  var notices = (feed.notices || []).filter(function (n) { return s.sources[n.source] !== false; });

  var seenRows = read_(id, TABS.seen + '!A2:B');
  var seen = {};
  seenRows.forEach(function (r) { if (r[0]) seen[r[0]] = r[1]; });
  // a UN notice can reappear on another portal on a later day under the same reference
  var isSeen = function (n) { return seen[n.key] || (n.ref && seen['ref:' + n.ref]); };
  var fp = fingerprint_(s), last = recentDigests_(id, 1)[0];
  // before the first email, any seen list is left from a scan that never finished, so every notice is new
  var firstDone = last || props_().getProperty('FIRST_SCAN_SENT');
  var fresh = firstDone ? notices.filter(function (n) { return !isSeen(n); }) : notices.slice();
  log_('The feed has ' + fmtN_(notices.length) + ' notices from ' + portals.filter(function (p) { return p.ok; }).length + ' portals' +
       (feed.generated_at ? ', published ' + CORE.prettyDate(feed.generated_at, TZ_OFFSET_HOURS) + ' at ' + hhmm_(feed.generated_at) : '') +
       '. ' + fmtN_(fresh.length) + ' are new to you.' + (feed.note ? ' ' + feed.note : ''));
  if (opts.manual && !fresh.length && last) {
    if (last.fp === fp) { log_('Nothing new since your last scan, so no email this time.'); return { ok: true, matches: 0, read: notices.length, sent: false, nothingNew: true, note: feed.note || '' }; }
    // the settings changed since the last scan: look at today's notices again, except those already reported
    var reported = {};
    read_(id, TABS.log + '!L2:L').forEach(function (r) { if (r[0]) reported[r[0]] = 1; });
    fresh = notices.filter(function (n) { return !reported[n.key]; });
  }
  // the most keyword hits first; past the cap, notices are listed unscored rather than dropped
  var candidates = CORE.keywordFilter(fresh, s).map(function (n, i) { return { n: n, i: i }; })
    .sort(function (a, b) { return b.n.keyword_hits.length - a.n.keyword_hits.length || a.i - b.i; })
    .map(function (x) { return x.n; });
  log_(fmtN_(candidates.length) + ' match your keywords' + (candidates.length ? '. Scoring ' + Math.min(candidates.length, MAX_AI_ITEMS) + ' with the AI, in groups of ' + CORE.BATCH_SIZE + '.' : ', so there is nothing for the AI to score.'));

  var scored = scoreAll_(s, candidates.slice(0, MAX_AI_ITEMS), feedback_(id), started + RUN_BUDGET_MS);
  var picked = CORE.applyVerdicts(candidates, scored.verdicts, s.min_score);
  var capped = candidates.length > MAX_AI_ITEMS && (props_().getProperty('GEMINI_KEY') || props_().getProperty('COHERE_KEY'));
  var note = [feed.note, scored.note, capped ? 'Only the first ' + MAX_AI_ITEMS + ' keyword matches were sent to the AI; the rest are listed unscored.' : '']
    .filter(Boolean).join(' ');
  var failed = portals.filter(function (p) { return !p.ok; }).length;

  var subject = CORE.digestSubject(picked.matches, picked.unscored, failed, runIso, TZ_OFFSET_HOURS);
  var html = CORE.digestHtml(name, picked.matches, picked.unscored, portals, runIso, TZ_OFFSET_HOURS, note);
  // an old feed or a failed portal is always worth an email, so silence never hides a problem
  var send = picked.matches.length || picked.unscored.length || failed || feed.note || s.send_when_empty;
  log_(picked.matches.length + ' scored ' + s.min_score + ' or more' + (picked.unscored.length ? ', and ' + picked.unscored.length + ' are listed unscored' : '') + '.');
  if (send) {
    log_('Sending the email to ' + s.recipients.length + ' recipient' + (s.recipients.length === 1 ? '' : 's') + '.');
    MailApp.sendEmail({ to: s.recipients.join(','), subject: subject, htmlBody: html,
                        body: CORE.briefing(picked.matches, runIso, TZ_OFFSET_HOURS).headline, name: name });
    props_().setProperty('FIRST_SCAN_SENT', '1');   // from now on the seen list counts, even if this run stops later
  } else {
    log_('No email: nothing matched, and emailing on days with no matches is off.');
  }

  // mark notices as seen straight after the send, so a later failure can never send them twice.
  // Notices still listed in the feed keep a fresh date, so a long-open tender is not new again later.
  var today = CORE.localDay(runIso, TZ_OFFSET_HOURS);
  notices.forEach(function (n) { seen[n.key] = today; if (n.ref) seen['ref:' + n.ref] = today; });
  var keep = Object.keys(seen).filter(function (k) { return (new Date(today) - new Date(seen[k])) / 86400000 <= SEEN_DAYS; })
    .map(function (k) { return [k, seen[k]]; });
  // write the new list over the old one, then clear what is left below it (never an empty list in between)
  if (keep.length) write_(id, TABS.seen + '!A2:B' + (keep.length + 1), keep);
  // clear only rows that held the old list: a range past the sheet's last row is refused
  if (seenRows.length > keep.length) {
    Sheets.Spreadsheets.Values.clear({}, id, TABS.seen + '!A' + (keep.length + 2) + ':B' + (seenRows.length + 1));
  }

  // then remember what was sent, for the dashboard and the sheet
  var slim = function (m) { return { key: m.key, title: m.title, org: m.org, country: m.country, portal: m.portal, url: m.url,
    deadline: m.deadline, score: m.score == null ? null : m.score, fit_category: m.fit_category || '', reason: m.reason || '' }; };
  var digest = { sent: runIso, subject: subject, matches: picked.matches.map(slim), unscored: picked.unscored.map(slim),
                 portals: portals, read: notices.length, fresh: fresh.length, candidates: candidates.length, note: note, manual: !!opts.manual, fp: fp, emailed: !!send };
  append_(id, TABS.digests + '!A:E', [[runIso, subject, picked.matches.length, notices.length, fitCell_(digest)]]);
  log_('Saving the results to your sheet.');
  append_(id, TABS.log + '!A:L', picked.matches.concat(picked.unscored).map(function (m) {
    return [runIso, m.score == null ? 'unscored' : m.score, m.title, m.org, m.country, m.deadline || '', m.url, m.reason || '', m.portal || m.source, '', '', m.key];
  }));
  return { ok: true, matches: picked.matches.length, read: notices.length, sent: !!send };
}

function fmtN_(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
function hhmm_(iso) { var d = new Date(new Date(iso).getTime() + TZ_OFFSET_HOURS * 3600000); return ('0' + d.getUTCHours()).slice(-2) + ':' + ('0' + d.getUTCMinutes()).slice(-2); }

/** A short summary of the settings that decide what matches, to tell whether they changed between scans. */
function fingerprint_(s) {
  var text = JSON.stringify([s.about, s.delivery, s.services, s.include_keywords, s.exclude_keywords, s.exclude_notice_types, s.sources, s.min_score]);
  var h = 0;
  for (var i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return String(h);
}

/** The digest as JSON that fits one cell: unscored notices are cut first, then reasons, then matches. */
function fitCell_(digest) {
  var text = JSON.stringify(digest);
  var cut = function (list) { digest.truncated = true; return list.slice(0, Math.floor(list.length / 2)); };
  while (text.length > CELL_LIMIT && digest.unscored.length) { digest.unscored = cut(digest.unscored); text = JSON.stringify(digest); }
  if (text.length > CELL_LIMIT) {
    digest.matches.forEach(function (m) { m.reason = m.reason.slice(0, 80); });
    text = JSON.stringify(digest);
  }
  while (text.length > CELL_LIMIT && digest.matches.length) { digest.matches = cut(digest.matches); text = JSON.stringify(digest); }
  return text;
}

function fetchFeed_() {
  var url = PropertiesService.getScriptProperties().getProperty('FEED_URL') || FEED_URL_DEFAULT;
  var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
  if (res.getResponseCode() !== 200) throw new Error('The tender feed did not answer (' + res.getResponseCode() + ').');
  var feed = JSON.parse(res.getContentText());
  var ageHours = (Date.now() - new Date(feed.generated_at).getTime()) / 3600000;
  if (!isFinite(ageHours)) feed.note = 'The tender feed gives no date, so it may be out of date.';
  else if (ageHours > 36) feed.note = 'The tender feed was last updated ' + Math.round(ageHours) + ' hours ago, so today\'s notices may be missing.';
  return feed;
}

function feedback_(id) {
  return read_(id, TABS.log + '!C2:K').filter(function (r) { return r[7]; }).slice(-30).map(function (r) {
    return { title: r[0], relevant: r[7] !== 'Not relevant', note: r[8] || '' };
  });
}

// ------------------------------------------------------------------ AI scoring (the company's own Gemini key)

var GEMINI_MODEL = 'gemini-flash-latest';
var GEMINI_GAP_MS = 7000;    // stays under the free tier's per-minute limit for Flash models

var GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models/' + GEMINI_MODEL + ':generateContent';

/** One Gemini call. The key goes in a header, never the URL, so it cannot show up in an error or a log. */
function gemini_(key, body) {
  return UrlFetchApp.fetch(GEMINI_URL, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-goog-api-key': key }, payload: JSON.stringify(body) });
}

function testGemini_(key) {
  var t = Date.now(), code;
  try {
    code = gemini_(key, { contents: [{ parts: [{ text: 'Reply with the word ok.' }] }] }).getResponseCode();
  } catch (e) {
    return { ok: false, message: 'Could not reach Gemini just now. Try again in a minute.' };
  }
  if (code === 200) return { ok: true, message: 'Key works. Gemini answered in ' + ((Date.now() - t) / 1000).toFixed(1) + ' s.' };
  if (code === 400 || code === 403) return { ok: false, message: 'Gemini refused this key. Check that you copied all of it.' };
  if (code === 429) return { ok: false, message: 'The key works but has hit its free limit for now. Try again later.' };
  return { ok: false, message: 'Gemini did not answer (' + code + '). Try again in a few minutes.' };
}

// ------------------------------------------------------------------ Cohere (optional backup, the company's own key)

var COHERE_URL = 'https://api.cohere.com/v2/chat';
var COHERE_MODEL = 'command-a-03-2025';

function cohere_(key, prompt) {
  return UrlFetchApp.fetch(COHERE_URL, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + key },
    payload: JSON.stringify({ model: COHERE_MODEL, messages: [{ role: 'user', content: prompt }],
                              response_format: { type: 'json_object' }, temperature: 0.1 }) });
}

function testCohere_(key) {
  var t = Date.now(), code;
  try { code = cohere_(key, 'Reply with {"ok": true}').getResponseCode(); }
  catch (e) { return { ok: false, message: 'Could not reach Cohere just now. Try again in a minute.' }; }
  if (code === 200) return { ok: true, message: 'Backup key works. Cohere answered in ' + ((Date.now() - t) / 1000).toFixed(1) + ' s.' };
  if (code === 401 || code === 403) return { ok: false, message: 'Cohere refused this key. Check that you copied all of it.' };
  if (code === 429) return { ok: false, message: 'The key works but has hit its trial limit for now. Try again later.' };
  return { ok: false, message: 'Cohere did not answer (' + code + '). Try again in a few minutes.' };
}

/** The AI services this company has keys for, main first. Each answers with the text of its reply. */
/** An error whose message is ours and safe to show (never a raw fetch error, which can hold a URL). */
function safeError_(message) { var e = new Error(message); e.safe = true; return e; }

function providers_() {
  var g = props_().getProperty('GEMINI_KEY'), c = props_().getProperty('COHERE_KEY'), out = [];
  if (g) out.push({ name: 'Gemini', failures: 0, ask: function (prompt) {
    var res = gemini_(g, { contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.1, responseMimeType: 'application/json' } });
    var code = res.getResponseCode();
    if (code !== 200) throw safeError_(code === 429 ? 'Gemini\'s free limit was reached' : 'Gemini answered ' + code);
    return JSON.parse(res.getContentText()).candidates[0].content.parts[0].text;
  } });
  if (c) out.push({ name: 'Cohere', failures: 0, ask: function (prompt) {
    var res = cohere_(c, prompt), code = res.getResponseCode();
    if (code !== 200) throw safeError_(code === 429 ? 'Cohere\'s trial limit was reached' : 'Cohere answered ' + code);
    return (JSON.parse(res.getContentText()).message.content || []).map(function (p) { return p.text || ''; }).join('');
  } });
  return out;
}

/** Scores in batches: the main AI first, the backup when it fails; a service that fails twice is dropped for the run. */
function scoreAll_(s, candidates, feedback, deadline) {
  var providers = providers_();
  if (!providers.length) return { verdicts: [], note: 'No AI key saved, so matches are listed unscored.' };
  var verdicts = [], notes = [], all = CORE.batches(candidates), done = 0, unscoredBatches = 0, stopped = false;
  all.forEach(function (batch, i) {
    var live = providers.filter(function (p) { return p.failures < 2; });
    if (!live.length) { unscoredBatches++; return; }
    if (Date.now() + GEMINI_GAP_MS > deadline) { if (!stopped) log_('Out of time for this run, so the rest are listed unscored.'); stopped = true; return; }   // the rest stay unscored
    if (i > 0) Utilities.sleep(GEMINI_GAP_MS);
    done++;
    log_('Scoring ' + (i * CORE.BATCH_SIZE + 1) + ' to ' + (i * CORE.BATCH_SIZE + batch.length) + ' of ' + candidates.length + ' with ' + live[0].name + '.');
    var prompt = CORE.buildPrompt(s, feedback, batch);
    var scored = live.some(function (p) {
      if (Date.now() > deadline) return false;   // a fallback call can take a minute; the run must end well inside six
      try {
        var text = p.ask(prompt), got;
        try { got = CORE.parseVerdicts(text); } catch (e) { throw safeError_(p.name + '\'s answer could not be read'); }
        if (!got.length) throw safeError_(p.name + ' returned no scores');
        verdicts = verdicts.concat(got);
        return true;
      } catch (e) {
        p.failures++;
        var why = e && e.safe ? e.message : p.name + ' did not answer';
        log_(why + (live.indexOf(p) < live.length - 1 ? '. Trying ' + live[live.indexOf(p) + 1].name + '.' : '.'));
        if (notes.indexOf(why) === -1) notes.push(why);   // never the raw error: it can hold a URL
        return false;
      }
    });
    if (!scored) unscoredBatches++;
  });
  var note = unscoredBatches ? 'AI scoring failed for part of the list (' + notes.join('; ') + '); those notices are listed unscored.'
    : (notes.length && providers.length > 1 ? 'The main AI failed for part of the list (' + notes.join('; ') + '), so the backup scored it.' : '');
  if (done + unscoredBatches < all.length) note = [note, 'There were too many notices to score in one run; the rest are listed unscored.'].filter(Boolean).join(' ');
  return { verdicts: verdicts, note: note };
}

