// webapp/Code.gs end to end, against stand-ins for Google's services (fake-google.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./fake-google');

// values made inside the sandbox have their own Array and Object, so compare plain copies
const plain = (x) => JSON.parse(JSON.stringify(x));

const feed = (over = {}) => Object.assign({
  generated_at: '2026-12-23T01:40:00Z',
  portals: [{ name: 'undp', label: 'UNDP', ok: true, scanned: 40, error: '' },
            { name: 'egp', label: 'Bangladesh e-GP', ok: true, scanned: 900, error: '' },
            { name: 'smef', label: 'SME Foundation', ok: false, scanned: 0, error: 'ConnectTimeout' }],
  notices: [
    { key: 'undp:1', source: 'undp', portal: 'UNDP', title: 'Training of trainers on digital skills', url: 'https://undp.example/1', org: 'UNDP', country: 'Bangladesh', type: 'RFP', deadline: '2026-12-30T10:00:00Z', bd_only: false, detail: 'Five-day course.' },
    { key: 'egp:2', source: 'egp', portal: 'Bangladesh e-GP', title: 'Supply of office furniture', url: 'https://egp.example/2', org: 'LGED', country: 'Bangladesh', type: 'Goods', bd_only: true },
    { key: 'egp:3', source: 'egp', portal: 'Bangladesh e-GP', title: 'LMS development and training', url: 'https://egp.example/3', org: 'BTEB', country: 'Bangladesh', type: 'Services', deadline: '2027-01-05T05:00:00Z', bd_only: true },
    { key: 'egp:4', source: 'egp', portal: 'Bangladesh e-GP', title: 'Training centre building', url: 'https://egp.example/4', org: 'PWD', country: 'Bangladesh', type: 'Works', bd_only: true },
    { key: 'undp:5', source: 'undp', portal: 'UNDP', title: 'Field training in Kenya', url: 'https://undp.example/5', org: 'UNDP', country: 'Kenya', type: 'RFP', deadline: '2026-12-29T10:00:00Z' },
  ],
}, over);

const ok = (verdicts) => (prompt) => {
  const keys = [...prompt.matchAll(/^key: (.+)$/gm)].map((m) => m[1]);
  return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ verdicts: keys.map((k) => verdicts[k]).filter(Boolean) }) }] } }] }) };
};
// a Gemini stand-in that scores every notice it is sent
const okAll = (score) => (prompt) => {
  const keys = [...prompt.matchAll(/^key: (.+)$/gm)].map((m) => m[1]);
  return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ verdicts: keys.map((k) => ({ key: k, score, deliverable: true, reason: 'r' })) }) }] } }] }) };
};
const VERDICTS = {
  'undp:1': { key: 'undp:1', score: 8, fit_category: 'Training', deliverable: true, reason: 'Core training work.' },
  'egp:3': { key: 'egp:3', score: 9, fit_category: 'LMS', deliverable: true, reason: 'An LMS with training.' },
  'undp:5': { key: 'undp:5', score: 7, fit_category: 'Training', deliverable: false, reason: 'Needs people in Kenya.' },
};

const SETTINGS = { company: 'Acme Learning', about: 'We design training and build LMS platforms.', delivery: 'Online anywhere, in person in Bangladesh',
  services: [{ name: 'LMS', description: '' }], include_keywords: ['training', 'LMS'], exclude_keywords: ['furniture'],
  recipients: ['tenders@acme-learning.example', 'ceo@acme-learning.example'], min_score: 6, hour: 9,
  sources: { undp: true, ungm: true, egp: true, brac: true, smef: true } };

function setUp(opts) {
  const g = load(Object.assign({ feed: feed(), gemini: ok(VERDICTS) }, opts));
  g.apiSaveSettings(SETTINGS);
  assert.equal(g.apiSaveKey('AIza-test').ok, true);
  return g;
}

test('a new account gets its own sheet and starts with nothing set', () => {
  const g = load({ feed: feed() });
  const s = g.apiGetState();
  assert.equal(s.email, 'tenders@acme-learning.example');
  assert.equal(s.setupDone, false);
  assert.equal(s.keySaved, false);
  assert.deepEqual(plain(s.digests), []);
  assert.match(s.sheetUrl, /spreadsheets\/d\/sheet1\/edit$/);
  assert.equal(g.state.created, 1);
  g.apiGetState();
  assert.equal(g.state.created, 1, 'the same sheet is reused');
  assert.deepEqual(plain(Object.keys(g.state.books.sheet1)), ['Settings', 'Opportunities', 'Digests', 'Seen']);
});

test('settings are cleaned, saved to the sheet and read back', () => {
  const g = load({ feed: feed() });
  const r = g.apiSaveSettings(Object.assign({}, SETTINGS, { min_score: 99, hour: -4, about: 'x'.repeat(5000), sources: { egp: false }, extra: 'ignored' }));
  assert.deepEqual(plain(r.problems), []);
  const s = r.state.settings;
  assert.equal(s.min_score, 10);
  assert.equal(s.hour, 0, 'midnight is a valid hour');
  assert.equal(g.apiSaveSettings({ min_score: 'abc' }).state.settings.min_score, 6);
  assert.equal(s.about.length, 2000);
  assert.equal(s.sources.egp, false);
  assert.equal(s.sources.undp, true);
  assert.equal(s.name, 'Acme Learning Tender Watch');
  assert.equal('extra' in s, false);
  const rows = g.state.books.sheet1.Settings;
  assert.deepEqual(plain(rows.find((x) => x[0] === 'include_keywords')), ['include_keywords', 'training, LMS']);
  // renaming the company renames the digest too, since no name was set by hand
  assert.equal(g.apiSaveSettings({ company: 'Acme Skills' }).state.settings.name, 'Acme Skills Tender Watch');
});

test('the AI key is tested before it is kept, and never sent back to the page', () => {
  const bad = load({ feed: feed(), gemini: () => ({ getResponseCode: () => 400, getContentText: () => '' }) });
  const r = bad.apiSaveKey('wrong');
  assert.equal(r.ok, false);
  assert.match(r.message, /refused this key/);
  assert.equal(bad.state.user.GEMINI_KEY, undefined);
  const g = setUp();
  assert.equal(g.state.user.GEMINI_KEY, 'AIza-test');
  assert.doesNotMatch(JSON.stringify(g.apiGetState()), /AIza-test/);
  assert.equal(g.apiTestKey().ok, true);
});

test('daily scans need complete settings and a key, and follow the chosen hour', () => {
  const g = load({ feed: feed(), gemini: ok(VERDICTS) });
  const r = g.apiSetSchedule(true);
  assert.equal(r.ok, false);
  assert.ok(r.problems.includes('Save your AI key first.'));
  g.apiSaveSettings(SETTINGS); g.apiSaveKey('k');
  assert.equal(g.apiSetSchedule(true).state.scheduled, true);
  assert.deepEqual(plain(g.state.triggers), [{ fn: 'dailyRun', days: 1, hour: 9, tz: 'Asia/Dhaka' }]);
  g.apiSaveSettings({ hour: 7 });
  assert.deepEqual(plain(g.state.triggers.map((t) => t.hour)), [7], 'one trigger, moved to the new hour');
  assert.equal(g.apiSetSchedule(false).state.scheduled, false);
  assert.equal(g.state.triggers.length, 0);
});

test('a scan emails the ranked matches from the company\'s own account', () => {
  const g = setUp();
  const r = g.apiRunNow();
  assert.deepEqual(plain(r.result), { ok: true, matches: 2, read: 5, sent: true });
  assert.equal(g.state.mail.length, 1);
  const m = g.state.mail[0];
  assert.equal(m.to, 'tenders@acme-learning.example,ceo@acme-learning.example');
  assert.equal(m.name, 'Acme Learning Tender Watch');
  assert.equal(m.subject, '[Tender Watch] 2 new matches · 23 Dec 2026 · 1 portal failed');
  assert.ok(m.htmlBody.indexOf('LMS development') < m.htmlBody.indexOf('Training of trainers'), 'best score first');
  assert.doesNotMatch(m.htmlBody, /furniture|Kenya|centre building/);
  const d = r.state.digests[0];
  assert.equal(d.read, 5);
  assert.equal(d.fresh, 5);
  assert.equal(d.candidates, 3);
  assert.deepEqual(plain(d.matches.map((x) => x.key)), ['egp:3', 'undp:1']);
  assert.equal(r.state.digests.length, 1);
  assert.equal(g.state.books.sheet1.Opportunities.length, 3, 'header and two matches');
});

test('the next scan skips what was already seen', () => {
  const g = setUp();
  g.apiRunNow();
  const again = g.apiRunNow();
  assert.equal(again.result.nothingNew, true, 'a second manual scan with nothing new sends nothing');
  assert.equal(g.state.mail.length, 1);
  assert.equal(again.state.digests.length, 1, 'and keeps the morning digest on Today');
  g.dailyRun();
  assert.equal(g.state.mail.length, 2, 'the daily run still sends its "nothing today" email');
  assert.match(g.state.mail[1].subject, /0 new matches/);
  const seen = g.state.books.sheet1.Seen.slice(1).filter((x) => x[0]);
  assert.equal(seen.length, 5, 'each notice remembered once');
});

test('notices still in the feed stay seen; old ones are forgotten', () => {
  const g = setUp();
  g.apiRunNow();   // an account with digests already
  g.state.mail = [];
  g.state.books.sheet1.Seen = [['Key', 'Last listed in the feed'], ['undp:1', '2026-11-01'], ['gone:9', '2026-11-01'], ['gone:8', '2026-12-20']];
  g.dailyRun();
  const seen = Object.fromEntries(g.state.books.sheet1.Seen.slice(1).filter((x) => x[0]));
  assert.equal(seen['undp:1'], '2026-12-23', 'refreshed because the feed still lists it');
  assert.equal(seen['gone:9'], undefined);
  assert.equal(seen['gone:8'], '2026-12-20');
  assert.doesNotMatch(g.state.mail[0].htmlBody, /Training of trainers/, 'an old notice is not new again');
});

test('a UN notice that moves to another portal on a later day is not sent twice', () => {
  const f = feed();
  f.notices[0].ref = 'UNDP-BGD-00123';
  const g = setUp({ feed: f });
  g.dailyRun();
  f.notices = [Object.assign({}, f.notices[0], { key: 'ungm:77', source: 'ungm', portal: 'UNGM' })];
  g.dailyRun();
  assert.match(g.state.mail[1].subject, /0 new matches/);
});

test('past the AI cap, the rest are listed unscored, most keyword hits first', () => {
  const many = Array.from({ length: 130 }, (_, i) => ({ key: 'egp:' + i, source: 'egp', portal: 'e-GP', url: 'https://egp.example/' + i, org: 'O', country: 'Bangladesh',
    title: i >= 125 ? 'LMS training ' + i : 'Training ' + i }));
  let sent = [];
  const g = setUp({ feed: feed({ notices: many }), gemini: (prompt) => { const keys = [...prompt.matchAll(/^key: (.+)$/gm)].map((m) => m[1]); sent = sent.concat(keys); return okAll(2)(prompt); } });
  sent = [];
  const r = g.apiRunNow();
  assert.equal(sent.length, 120);
  assert.deepEqual(plain(sent.slice(0, 5)), ['egp:125', 'egp:126', 'egp:127', 'egp:128', 'egp:129'], 'two keyword hits go first');
  assert.equal(r.state.digests[0].candidates, 130);
  assert.match(g.state.mail[0].subject, /\+ 10 to review/, 'the 10 past the cap are listed, not dropped');
  assert.match(r.state.digests[0].note, /Only the first 120/);
});

test('the AI key never goes in a URL, and a network error leaves the run going', () => {
  const g = setUp();
  const call = g.state.fetches.find((f) => f.url.includes('generativelanguage'));
  assert.doesNotMatch(call.url, /AIza|key=/);
  assert.equal(call.headers['x-goog-api-key'], 'AIza-test');
  const orig = g.UrlFetchApp.fetch;
  g.UrlFetchApp.fetch = (url, opts) => { if (url.includes('generativelanguage')) throw new Error('Address unavailable: ' + url + '?key=AIza-test'); return orig(url, opts); };
  const r = g.apiRunNow();
  assert.equal(r.result.ok, true);
  assert.equal(g.state.mail.length, 1);
  assert.doesNotMatch(JSON.stringify(r) + g.state.mail[0].htmlBody, /AIza|Address unavailable/);
  assert.equal(g.apiTestKey().ok, false);
});

test('only plain web links reach the email', () => {
  const f = feed();
  f.notices[0].url = 'javascript:alert(1)';
  const g = setUp({ feed: f });
  g.apiRunNow();
  assert.doesNotMatch(g.state.mail[0].htmlBody, /javascript:/);
  assert.match(g.state.mail[0].htmlBody, /href="#"/);
});

test('FALSE typed in the sheet turns off the empty-day email', () => {
  const g = setUp({ feed: feed({ notices: [], portals: [{ name: 'undp', label: 'UNDP', ok: true, scanned: 40, error: '' }] }) });
  const rows = g.state.books.sheet1.Settings;
  rows.find((x) => x[0] === 'send_when_empty')[1] = 'FALSE';
  g.dailyRun();
  assert.equal(g.state.mail.length, 0);
  rows.find((x) => x[0] === 'send_when_empty')[1] = 'TRUE';
  g.dailyRun();
  assert.equal(g.state.mail.length, 1);
});

test('the dashboard reads only the last 30 digests', () => {
  const g = setUp();
  for (let i = 0; i < 40; i++) g.state.books.sheet1.Digests.push(['t', 's', 0, 0, JSON.stringify({ sent: 'd' + i })]);
  g.state.reads = [];
  const s = g.apiGetState();
  assert.equal(s.digests.length, 30);
  assert.equal(s.digests[0].sent, 'd39');
  assert.ok(g.state.reads.includes('Digests!E12:E41'), JSON.stringify(g.state.reads));
});

test('verdicts are saved on the log row and steer the next prompt', () => {
  const g = setUp();
  g.apiRunNow();
  assert.equal(g.apiSetVerdict('undp:1', 'Not relevant', 'too small').ok, true);
  assert.equal(g.apiGetState().verdicts['undp:1'], 'Not relevant');
  assert.equal(g.apiSetVerdict('nope', 'Relevant').ok, false);
  assert.throws(() => g.apiSetVerdict('undp:1', '=HYPERLINK("x")'));
  let prompt = '';
  g.UrlFetchApp.fetch = ((orig) => (url, opts) => { if (url.includes('generativelanguage')) prompt = JSON.parse(opts.payload).contents[0].parts[0].text; return orig(url, opts); })(g.UrlFetchApp.fetch);
  g.state.books.sheet1.Seen = [['Key', 'First seen']];
  g.apiRunNow();
  assert.match(prompt, /NOT RELEVANT: Training of trainers on digital skills \(note: too small\)/);
});

test('without a working AI the keyword matches still go out, marked unscored', () => {
  const g = setUp({ gemini: ok(VERDICTS) });
  g.UrlFetchApp.fetch = ((orig) => (url, opts) => (url.includes('generativelanguage') ? { getResponseCode: () => 503, getContentText: () => '' } : orig(url, opts)))(g.UrlFetchApp.fetch);
  const r = g.apiRunNow();
  assert.equal(r.result.matches, 0);
  assert.match(g.state.mail[0].subject, /0 new matches \+ 3 to review/);
  assert.match(r.state.digests[0].note, /AI scoring failed/);
  assert.match(r.state.digests[0].note, /Gemini answered 503/);
});

test('a long day stops scoring before Google\'s six-minute limit', () => {
  const many = Array.from({ length: 120 }, (_, i) => ({ key: 'egp:' + (100 + i), source: 'egp', portal: 'e-GP', title: 'Training ' + i, url: 'https://egp.example/' + i, org: 'O', country: 'Bangladesh' }));
  const g = setUp({ feed: feed({ notices: many }), geminiMs: 20000, gemini: okAll(3) });
  const start = g.state.clock;
  const r = g.apiRunNow();
  assert.ok(g.state.clock - start < 300000, 'finished well inside six minutes');
  const d = r.state.digests[0];
  assert.ok(d.unscored.length > 0);
  assert.match(d.note, /too many notices/);
});

test('a big digest still fits in one sheet cell', () => {
  const many = Array.from({ length: 120 }, (_, i) => ({ key: 'egp:' + i, source: 'egp', portal: 'e-GP', title: 'Training ' + 'long title '.repeat(30) + i,
    url: 'https://egp.example/' + i, org: 'O'.repeat(200), country: 'Bangladesh' }));
  const g = load({ feed: feed({ notices: many }) });
  g.apiSaveSettings(SETTINGS);
  g.apiRunNow();
  const cell = g.state.books.sheet1.Digests[1][4];
  assert.ok(cell.length <= 49000, 'cell is ' + cell.length);
  assert.equal(g.apiGetState().digests.length, 1);
  // even when every one of them is a scored match
  const m = load({ feed: feed({ notices: many }), gemini: ok(Object.fromEntries(many.map((n) => [n.key, { key: n.key, score: 9, deliverable: true, reason: 'r'.repeat(290) }]))) });
  m.apiSaveSettings(SETTINGS); m.apiSaveKey('k');
  assert.equal(m.apiRunNow().result.ok, true);
  const d = m.apiGetState().digests[0];
  assert.equal(d.truncated, true);
  assert.ok(d.matches.length > 0);
});

test('an old feed is flagged in the email', () => {
  const g = setUp({ feed: feed({ generated_at: '2026-12-21T01:40:00Z' }) });
  g.apiRunNow();
  assert.match(g.state.mail[0].htmlBody, /last updated 48 hours ago/);
});

test('incomplete settings stop a scan before anything is sent', () => {
  const g = load({ feed: feed() });
  const r = g.apiRunNow();
  assert.equal(r.result.ok, false);
  assert.ok(r.result.problems.length >= 3);
  assert.equal(g.state.mail.length, 0);
});

test('two scans at once never send two emails', () => {
  const g = setUp();
  g.state.locked = true;
  const r = g.apiRunNow();
  assert.equal(r.result.ok, false);
  assert.match(r.result.problems[0], /already running/);
  assert.equal(g.state.mail.length, 0);
});

test('a deleted sheet is replaced with a new one', () => {
  const g = setUp();
  delete g.state.books.sheet1;
  const fresh = load({ feed: feed() });   // a new execution starts with no cached sheet id
  Object.assign(fresh.state, { books: g.state.books, user: g.state.user, created: g.state.created });
  const s = fresh.apiGetState();
  assert.match(s.sheetUrl, /sheet2/);
  assert.equal(fresh.state.user.SHEET_ID, 'sheet2');
});

test('the page is served from Index.html', () => {
  assert.equal(load().doGet().file, 'Index');
});

test('a day with hundreds of unscored matches still sends a normal-size email', () => {
  const many = Array.from({ length: 400 }, (_, i) => ({ key: 'egp:' + i, source: 'egp', portal: 'e-GP', title: 'Training programme for district officers ' + i,
    url: 'https://egp.example/notice/' + i, org: 'Local Government Engineering Department', country: 'Bangladesh', deadline: '2027-01-10T05:00:00Z' }));
  const g = load({ feed: feed({ notices: many }) });   // no AI key: everything is unscored
  g.apiSaveSettings(SETTINGS);
  const r = g.apiRunNow();
  assert.equal(r.result.ok, true);
  assert.match(g.state.mail[0].htmlBody, /And 300 more/);
  assert.doesNotMatch(r.state.digests[0].note, /Only the first 120/, 'no cap note without a key');
  assert.equal(g.state.books.sheet1.Opportunities.length, 401, 'every one is in the sheet');
});

test('after a settings change, Scan now looks at today\'s notices again', () => {
  const g = setUp();
  g.apiSaveSettings({ include_keywords: ['furniture-free'] });
  g.apiRunNow();                                     // nothing matches these words
  assert.equal(g.apiRunNow().result.nothingNew, true, 'same settings: nothing new');
  g.apiSaveSettings({ include_keywords: ['training', 'LMS'] });
  const r = g.apiRunNow();
  assert.equal(r.result.matches, 2, 'the new words find today\'s matches');
  assert.equal(g.apiRunNow().result.nothingNew, true);
  g.apiSaveSettings({ about: 'We now also do research.' });
  assert.equal(g.apiRunNow().result.matches, 0, 'already reported matches are not sent again');
});

test('an old feed is reported even on a quiet day with empty-day emails off', () => {
  const g = setUp({ feed: feed({ generated_at: '2026-12-21T01:40:00Z', notices: [], portals: [{ name: 'undp', label: 'UNDP', ok: true, scanned: 4, error: '' }] }) });
  g.apiSaveSettings({ include_keywords: ['training'] });
  g.state.books.sheet1.Settings.find((x) => x[0] === 'send_when_empty')[1] = 'false';
  g.dailyRun();
  assert.equal(g.state.mail.length, 1);
  assert.match(g.apiRunNow().result.note, /48 hours ago/);
});

test('the seen list is never left empty between writes', () => {
  const g = setUp();
  g.apiRunNow();
  g.state.books.sheet1.Seen.push(['old:1', '2020-01-01']);   // an expired key, so the list gets shorter
  const calls = [];
  const sh = g.Sheets.Spreadsheets.Values;
  const [u, c] = [sh.update, sh.clear];
  sh.update = (b, id, range) => { calls.push('update ' + range); return u(b, id, range); };
  sh.clear = (b, id, range) => { calls.push('clear ' + range); return c(b, id, range); };
  g.dailyRun();
  const i = calls.findIndex((x) => x.startsWith('update Seen'));
  assert.ok(i !== -1 && calls[i + 1] === 'clear Seen!A7:B7', JSON.stringify(calls));
});

test('odd values typed in the sheet are kept in range', () => {
  const g = setUp();
  const rows = g.state.books.sheet1.Settings;
  rows.find((x) => x[0] === 'hour')[1] = '25.5';
  rows.find((x) => x[0] === 'min_score')[1] = '6.4';
  const s = g.apiGetState().settings;
  assert.equal(s.hour, 23);
  assert.equal(s.min_score, 6);
  assert.equal(g.apiSetSchedule(true).ok, true);
});

const cohereOk = (verdicts) => (prompt) => {
  const keys = [...prompt.matchAll(/^key: (.+)$/gm)].map((m) => m[1]);
  return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ message: { content: [{ type: 'text', text: JSON.stringify({ verdicts: keys.map((k) => verdicts[k]).filter(Boolean) }) }] } }) };
};

test('the optional Cohere key scores what Gemini could not', () => {
  const g = load({ feed: feed(), gemini: () => ({ getResponseCode: () => 429, getContentText: () => '' }), cohere: cohereOk(VERDICTS) });
  g.apiSaveSettings(SETTINGS);
  assert.equal(g.apiSaveKey('wrong', 'gemini').ok, false, 'Gemini is over its limit, so its key is not saved');
  const saved = g.apiSaveKey('co-key', 'cohere');
  assert.equal(saved.ok, true);
  assert.match(saved.message, /Backup key works/);
  assert.equal(g.state.user.COHERE_KEY, 'co-key');
  g.state.user.GEMINI_KEY = 'AIza-over-limit';
  const r = g.apiRunNow();
  assert.equal(r.result.matches, 2, 'the backup scored the batch');
  assert.match(r.state.digests[0].note, /backup scored it/);
  const s = g.apiGetState();
  assert.equal(s.backupKeySaved, true);
  assert.doesNotMatch(JSON.stringify(s), /co-key/);
  const call = g.state.fetches.find((f) => f.url.includes('api.cohere.com'));
  assert.equal(call.headers.Authorization, 'Bearer co-key');
});

test('with both AIs failing, the matches still go out unscored', () => {
  const down = () => ({ getResponseCode: () => 503, getContentText: () => '' });
  const g = setUp({ gemini: ok(VERDICTS), cohere: down });
  g.state.user.COHERE_KEY = 'co-key';
  g.UrlFetchApp.fetch = ((orig) => (url, opts) => (url.includes('generativelanguage') ? down() : orig(url, opts)))(g.UrlFetchApp.fetch);
  const r = g.apiRunNow();
  assert.match(g.state.mail[0].subject, /\+ 3 to review/);
  assert.match(r.state.digests[0].note, /Gemini answered 503; Cohere answered 503/);
});

test('the new sheet gets a verdict drop-down like the self-hosted control panel', () => {
  const g = load({ feed: feed() });
  g.apiGetState();
  const rule = g.state.batchUpdates[0].requests[0].setDataValidation;
  assert.equal(rule.range.sheetId, 101, 'the Opportunities tab');
  assert.equal(rule.range.startColumnIndex, 9, 'column J, Your verdict');
  assert.deepEqual(plain(rule.rule.condition.values.map((v) => v.userEnteredValue)), ['Relevant', 'Not relevant', 'Applying', 'Applied']);
});

test('the empty-day email can be turned off from the dashboard', () => {
  const g = setUp({ feed: feed({ notices: [], portals: [{ name: 'undp', label: 'UNDP', ok: true, scanned: 4, error: '' }] }) });
  assert.equal(g.apiSaveSettings({ send_when_empty: false }).state.settings.send_when_empty, false);
  g.dailyRun();
  assert.equal(g.state.mail.length, 0);
  assert.equal(g.apiGetState().digests[0].emailed, false, 'the dashboard can say no email went out');
  g.apiSaveSettings({ send_when_empty: true });
  g.dailyRun();
  assert.equal(g.state.mail.length, 1);
  assert.equal(g.apiGetState().digests[0].emailed, true);
});

test('a morning run that cannot start fails loudly, so Google emails the owner', () => {
  const g = setUp();
  g.apiSaveSettings({ recipients: [] });
  assert.throws(() => g.dailyRun(), /could not scan/);
  assert.equal(g.state.mail.length, 0);
});

test('portal counts from the feed are drawn as numbers only', () => {
  const g = setUp({ feed: feed({ portals: [{ name: 'undp', label: 'UNDP', ok: true, scanned: '<img src=x onerror=alert(1)>', error: '' }] }) });
  g.apiRunNow();
  assert.doesNotMatch(g.state.mail[0].htmlBody, /<img src=x/);
});

test('Applied is a verdict too', () => {
  const g = setUp();
  g.apiRunNow();
  assert.equal(g.apiSetVerdict('undp:1', 'Applied').ok, true);
  assert.equal(g.apiGetState().verdicts['undp:1'], 'Applied');
});

test('pressing a verdict in the dashboard keeps a note typed in the sheet', () => {
  const g = setUp();
  g.apiRunNow();
  const log = g.state.books.sheet1.Opportunities;
  const row = log.findIndex((r) => r[11] === 'undp:1');
  log[row][10] = 'Partner with a local firm';
  assert.equal(g.apiSetVerdict('undp:1', 'Applying').ok, true);
  assert.equal(log[row][9], 'Applying');
  assert.equal(log[row][10], 'Partner with a local firm');
});

test('an empty answer counts as a failure, so the backup gets the batch', () => {
  const empty = () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"verdicts": []}' }] } }] }) });
  const g = setUp({ gemini: ok(VERDICTS), cohere: cohereOk(VERDICTS) });
  g.state.user.COHERE_KEY = 'co-key';
  g.UrlFetchApp.fetch = ((orig) => (url, opts) => (url.includes('generativelanguage') ? empty() : orig(url, opts)))(g.UrlFetchApp.fetch);
  const r = g.apiRunNow();
  assert.equal(r.result.matches, 2);
  assert.match(r.state.digests[0].note, /Gemini returned no scores/);
});

test('a slow day never starts a backup call past the run budget', () => {
  const many = Array.from({ length: 120 }, (_, i) => ({ key: 'egp:' + (300 + i), source: 'egp', portal: 'e-GP', title: 'Training ' + i, url: 'https://egp.example/' + i, org: 'O', country: 'Bangladesh' }));
  const g = setUp({ feed: feed({ notices: many }), geminiMs: 60000, cohere: cohereOk({}) });
  g.state.user.COHERE_KEY = 'co-key';
  g.UrlFetchApp.fetch = ((orig) => (url, opts) => { if (url.includes('generativelanguage')) { g.state.clock += 60000; return { getResponseCode: () => 504, getContentText: () => '' }; } return orig(url, opts); })(g.UrlFetchApp.fetch);
  const start = g.state.clock;
  g.apiRunNow();
  assert.ok(g.state.clock - start < 330000, 'ended at ' + (g.state.clock - start) / 1000 + ' s');
});

test('a failed drop-down never blocks the first sign-in', () => {
  const g = load({ feed: feed() });
  g.Sheets.Spreadsheets.batchUpdate = () => { throw new Error('Quota exceeded'); };
  assert.match(g.apiGetState().sheetUrl, /sheet1/);
  assert.equal(g.state.user.SHEET_ID, 'sheet1');
});

test('a first scan of a big feed fills the seen list to the last row and still finishes', () => {
  // the seen list ends exactly at the bottom of the grid, as on a real first run with 1,800+ notices
  const many = Array.from({ length: 1831 }, (_, i) => ({ key: 'egp:' + (5000 + i), source: 'egp', portal: 'e-GP', title: 'Office supplies ' + i, url: 'https://egp.example/' + i, org: 'O', country: 'Bangladesh' }));
  const g = setUp({ feed: feed({ notices: many }) });
  const r = g.apiRunNow();
  assert.equal(r.result.ok, true, JSON.stringify(r.result));
  assert.equal(g.state.books.sheet1.Seen.filter((x) => x && x[0]).length, 1832, 'header and every notice');
  const again = g.apiRunNow();
  assert.equal(again.result.ok, true, JSON.stringify(again.result));
});

test('a shorter seen list clears the rows left below it', () => {
  const g = setUp();
  const seen = g.state.books.sheet1.Seen;
  for (let i = 0; i < 50; i++) seen.push(['old:' + i, '2020-01-01']);
  g.apiRunNow();
  assert.ok(!seen.some((x) => x && String(x[0]).startsWith('old:')), 'expired keys are cleared');
});

test('a seen list left by a scan that never finished does not hide the first digest', () => {
  const g = setUp();
  const seen = g.state.books.sheet1.Seen;
  ['undp:1', 'egp:3', 'undp:5'].forEach((k) => seen.push([k, '2026-12-24']));
  const r = g.apiRunNow();
  assert.equal(r.result.ok, true);
  assert.equal(r.result.matches, 2, 'the first digest still has its matches');
});

test('a scan that stops says why, in the result, the scan log and the last-run record', () => {
  const g = setUp({ feed: null });
  const r = g.apiRunNow();
  assert.equal(r.result.ok, false);
  assert.match(r.result.problems.join(' '), /tender feed did not answer \(404\)/);
  const log = g.apiScanLog().lines.map((l) => l.text);
  assert.equal(log[0], 'Reading your settings.');
  assert.match(log[log.length - 1], /^Stopped: The tender feed did not answer/);
  assert.equal(r.state.lastRun.ok, false, 'the dashboard can show it later');
  assert.throws(() => g.dailyRun(), /could not scan: The tender feed did not answer/, 'a morning run still fails loudly');
});

test('the scan log reports each step and which AI scored', () => {
  const g = setUp();
  g.apiRunNow();
  const log = g.apiScanLog().lines.map((l) => l.text).join('\n');
  assert.match(log, /The feed has \d+ notices from \d+ portals/);
  assert.match(log, /match your keywords/);
  assert.match(log, /with Gemini\./);
  assert.match(log, /Sending the email to 2 recipients\./);
  assert.match(log, /Done\.$/);
  assert.equal(g.apiGetState().lastRun.ok, true);
});

test('a broken scan log never stops a scan', () => {
  const g = setUp();
  g.CacheService.getUserCache = () => { throw new Error('Cache unavailable'); };
  const r = g.apiRunNow();
  assert.equal(r.result.ok, true);
  assert.equal(g.state.mail.length, 1);
});

test('a first scan that emails and then stops does not email the same notices again', () => {
  const g = setUp();
  const clear = g.Sheets.Spreadsheets.Values.append;
  g.Sheets.Spreadsheets.Values.append = () => { throw new Error('Sheets is down'); };   // the digest is never saved
  assert.equal(g.apiRunNow().result.ok, false);
  assert.equal(g.state.mail.length, 1);
  g.Sheets.Spreadsheets.Values.append = clear;
  g.dailyRun();
  assert.equal(g.state.mail.length, 2, 'the quiet-day note still goes out');
  assert.doesNotMatch(g.state.mail[1].htmlBody, /Training of trainers/, 'without the matches already sent: ' + g.state.mail[1].subject);
});

test('the last-run record stays under the property size limit, even in Bengali', () => {
  const g = setUp();
  for (let i = 0; i < 40; i++) g.log_('প্রশিক্ষণ '.repeat(40));
  g.saveLastRun_({ ok: false, problems: ['প্রশিক্ষণ '.repeat(3000)] });
  assert.ok(Buffer.byteLength(g.state.user.LAST_RUN, 'utf8') <= 9000, String(Buffer.byteLength(g.state.user.LAST_RUN, 'utf8')));
});
