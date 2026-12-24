/* TenderScreener dashboard: one UI for the public demo (GitHub Pages) and the real app (Apps Script).
   Data comes through an adapter with the same calls in both places; every text from a portal is escaped. */
(function () {
  var esc = CORE.escapeHtml;
  var TZ = 6;
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MODE = window.TS_MODE || 'demo';
  var api = MODE === 'app' ? appAdapter() : demoAdapter();

  var ui = { view: MODE === 'app' ? 'app' : 'login', tab: 'today', data: null, digest: 0, notes: {}, scan: 0, saving: false };
  var root = document.getElementById('app');

  function now() { return window.TS_NOW ? new Date(window.TS_NOW) : new Date(); }
  function local(iso) { return new Date(new Date(iso).getTime() + TZ * 3600000); }
  function longDate(iso) { var d = local(iso); return DAYS[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + ['January','February','March','April','May','June','July','August','September','October','November','December'][d.getUTCMonth()]; }
  function shortDay(iso) { var d = local(iso); return DAYS[d.getUTCDay()].slice(0, 3) + ' ' + d.getUTCDate() + ' ' + ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getUTCMonth()]; }
  function hhmmss(iso) { var d = local(iso); return [d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()].map(function (n) { return ('0' + n).slice(-2); }).join(':'); }
  function hhmm(iso) { var d = local(iso); return ('0' + d.getUTCHours()).slice(-2) + ':' + ('0' + d.getUTCMinutes()).slice(-2); }
  function fmt(n) { return n == null ? '—' : Number(n).toLocaleString('en-US'); }

  // ------------------------------------------------------------------ adapters

  function appAdapter() {
    function call(fn) {
      var args = Array.prototype.slice.call(arguments, 1);
      return new Promise(function (resolve, reject) {
        var r = google.script.run.withSuccessHandler(resolve).withFailureHandler(function (e) { reject(e && e.message ? e : new Error(String(e))); });
        r[fn].apply(r, args);
      });
    }
    return {
      getState: function () { return call('apiGetState'); },
      saveSettings: function (s) { return call('apiSaveSettings', s); },
      saveKey: function (k, provider) { return call('apiSaveKey', k, provider); },
      testKey: function (provider) { return call('apiTestKey', provider); },
      setSchedule: function (on) { return call('apiSetSchedule', on); },
      setVerdict: function (key, v) { return call('apiSetVerdict', key, v); },
      runNow: function () { return call('apiRunNow'); },
      scanLog: function () { return call('apiScanLog'); }
    };
  }

  var demoScan = 0;
  var DEMO_LOG = [[0, 'Reading your settings.'], [300, 'Reading the tender feed.'],
    [900, 'The feed has 1,202 notices from 5 portals, published 23 Dec 2026 at 06:41. 363 are new to you.'],
    [1300, '12 match your keywords. Scoring 12 with the AI, in groups of 8.'], [1700, 'Scoring 1 to 8 of 12 with Gemini.'],
    [3000, 'Scoring 9 to 12 of 12 with Gemini.'], [4100, '2 scored 6 or more.'], [4400, 'Sending the email to 1 recipient.'],
    [4800, 'Saving the results to your sheet.'], [5100, 'Done.']];

  function demoAdapter() {
    var d = JSON.parse(JSON.stringify(window.TS_DEMO));
    var delay = function (v, ms) { return new Promise(function (r) { setTimeout(function () { r(v); }, ms || 250); }); };
    return {
      getState: function () { return delay(JSON.parse(JSON.stringify(d)), 50); },
      saveSettings: function (s) { Object.assign(d.settings, s); return delay({ ok: true, problems: CORE.validateSettings(d.settings), state: JSON.parse(JSON.stringify(d)), demo: true }); },
      saveKey: function () { return delay({ ok: true, keySaved: true, message: 'Key works. In the demo nothing is saved.' }, 600); },
      testKey: function (provider) { return delay({ ok: true, message: provider === 'cohere' ? 'Backup key works. Cohere answered in 2.4 s (demo).' : 'Key works. Gemini answered in 1.2 s (demo).' }, 700); },
      setSchedule: function (on) { d.scheduled = !!on; return delay({ ok: true, state: JSON.parse(JSON.stringify(d)) }); },
      setVerdict: function (key, v) { d.verdicts[key] = v; return delay({ ok: true }, 120); },
      runNow: function () { demoScan = Date.now(); return delay({ ok: true, result: { demo: true }, state: JSON.parse(JSON.stringify(d)) }, 5200); },
      scanLog: function () {   // what a real scan reports, step by step, so the demo shows the same log
        var t = Date.now() - demoScan, lines = DEMO_LOG.filter(function (l) { return l[0] <= t; });
        return delay({ started: new Date(demoScan).toISOString(), lines: lines.map(function (l) { return { at: new Date(now().getTime() + l[0]).toISOString(), text: l[1] }; }) }, 80);
      }
    };
  }

  // ------------------------------------------------------------------ derived data

  function latest() { return (ui.data.digests || [])[0] || null; }

  function openMatches() {
    var t = now().getTime(), seen = {}, out = [];
    (ui.data.digests || []).forEach(function (dg) {
      (dg.matches || []).forEach(function (m) {
        if (seen[m.key]) return;
        seen[m.key] = 1;
        if (m.deadline && new Date(m.deadline).getTime() < t) return;
        out.push(m);
      });
    });
    return out.sort(function (a, b) { return b.score - a.score || String(a.deadline || '').localeCompare(String(b.deadline || '')); });
  }

  function trend() {
    var today = CORE.localDay(now().toISOString(), TZ), counts = {};
    (ui.data.digests || []).forEach(function (dg) {
      var day = CORE.localDay(dg.sent, TZ);
      counts[day] = Math.max(counts[day] || 0, (dg.matches || []).length);
    });
    var out = [];
    for (var i = 13; i >= 0; i--) {
      var day = new Date(new Date(today + 'T00:00:00Z').getTime() - i * 86400000).toISOString().slice(0, 10);
      out.push({ day: day, n: counts[day] || 0, today: i === 0 });
    }
    return out;
  }

  // ------------------------------------------------------------------ pieces

  function scoreBox(m) {
    return m.score == null ? '<div class="score none"><b>new</b></div>'
      : '<div class="score"><b>' + esc(m.score) + '</b><span>/10</span></div>';
  }

  function deadlineBar(m) {
    var left = CORE.daysLeft(m.deadline, now().toISOString());
    if (left == null) return '<div class="deadline small">No deadline given</div>';
    var w = Math.max(3, Math.min(100, Math.round(left / 30 * 100)));
    return '<div class="deadline"><div class="bar" aria-hidden="true"><i style="width:' + w + '%"></i></div><span class="small mono">' +
      (left === 0 ? 'closes today' : left + ' day' + (left === 1 ? '' : 's') + ' left') + ' · ' + esc(CORE.prettyDate(m.deadline, TZ)) + '</span></div>';
  }

  function matchRow(m, withReason, compact) {
    var v = ui.data.verdicts[m.key] || '';
    var chips = compact ? '' : '<div class="verdicts" role="group" aria-label="Your verdict">' +
      ['Relevant', 'Not relevant', 'Applying', 'Applied'].map(function (x) {
        return '<button type="button" class="chip" data-act="verdict" data-key="' + esc(m.key) + '" data-v="' + esc(x) + '" aria-pressed="' + (v === x) + '">' + x + '</button>';
      }).join('') + '</div>';
    return '<article class="item rise">' + scoreBox(m) + '<div class="item-body">' +
      '<div class="meta">' + (m.fit_category ? '<span class="cat">' + esc(m.fit_category) + '</span>' : '') + '<span>' + esc(m.portal || '') + '</span></div>' +
      '<h3 class="item-title"><a href="' + esc(CORE.safeUrl(m.url)) + '" target="_blank" rel="noopener">' + esc(m.title) + '</a></h3>' +
      '<div class="small">' + esc(m.org) + (m.country ? ' · ' + esc(m.country) : '') + '</div>' +
      (withReason && m.reason ? '<p class="reason">' + esc(m.reason) + '</p>' : '') +
      deadlineBar(m) + chips + '</div></article>';
  }

  function portalsBlock(dg) {
    var ps = (dg && dg.portals) || [];
    var max = Math.max.apply(null, ps.map(function (p) { return p.scanned || 0; }).concat([1]));
    ps = ps.slice().sort(function (a, b) { return (b.ok - a.ok) || (b.scanned || 0) - (a.scanned || 0); });   // busiest first
    var busiest = ps.filter(function (p) { return p.ok; })[0];
    var rows = ps.map(function (p, i) {
      var status, cls = 'portal';
      if (p.ok) status = fmt(p.scanned) + ' notices';
      else { status = "Didn't answer"; cls += ' failed'; }
      var w = p.ok ? Math.max(2, Math.round((p.scanned || 0) / max * 100)) : 0;
      return '<div class="' + cls + '"><div class="portal-top"><span>' + esc(p.label) + '</span><span class="mono small">' + esc(status) + '</span></div>' +
        '<div class="bar thick" aria-hidden="true"><i style="width:' + w + '%"></i></div>' +
        (!p.ok ? '<div class="small" style="color:var(--bad)">' + esc(String(p.error || '').slice(0, 120)) + '</div>' : '') + '</div>';
    }).join('');
    return '<section class="section"><div class="section-head"><div><h2>Notices read today, by portal</h2><p class="small">' +
      (busiest ? 'Each bar is compared with the busiest portal, ' + esc(busiest.label) + ' (' + fmt(busiest.scanned) + ').' : '') + '</p></div></div>' +
      '<div class="portals-list">' + rows + '</div><p class="small">If a portal doesn\'t answer, its row says so and the email warns you.</p></section>';
  }

  // ------------------------------------------------------------------ screens

  function masthead() {
    var tabs = [['today', 'Today'], ['matches', 'Matches'], ['digests', 'Digests'], ['settings', 'Settings']];
    return '<header class="masthead"><div class="masthead-top"><span class="brand">TenderScreener<span>.</span></span>' +
      '<span class="small mono" style="font-size:12px">Daily edition · ' + esc(longDate(now().toISOString())) + ' · Dhaka</span></div>' +
      '<nav class="tabs" aria-label="Sections">' + tabs.map(function (t) {
        return '<button type="button" class="tab" data-act="tab" data-tab="' + t[0] + '"' + (ui.tab === t[0] ? ' aria-current="page"' : '') + '>' + t[1] + '</button>';
      }).join('') + '</nav></header>';
  }

  function contextRow(title) {
    var who = MODE === 'demo' ? esc(ui.data.settings.company) + ' · demo company' : esc(ui.data.settings.company || 'Your company') + ' · ' + esc(ui.data.email || '');
    return '<div class="context"><span class="label">' + who + '</span>' +
      (MODE === 'demo' ? '<button type="button" class="btn link" data-act="logout">Sign out</button>' : '') +
      '<h1 class="sr">' + title + '</h1></div>';
  }

  /** The scan's own log while it runs, then the outcome; a stopped morning scan shows its log too. */
  function scanBox() {
    var lr = ui.data && ui.data.lastRun, lines = ui.log || [];
    var showLast = !ui.scan && !lines.length && lr && !lr.ok;
    if (showLast) lines = lr.lines || [];
    if (!ui.scan && !lines.length) return ui.notes.scan ? '<p class="note ' + (ui.notes.scanBad ? 'bad' : 'good') + '" role="status">' + esc(ui.notes.scan) + '</p>' : '';
    var list = '<ol class="scanlog-lines">' + lines.map(function (l) {
      return '<li><span class="mono">' + esc(hhmmss(l.at)) + '</span>' + esc(l.text) + '</li>'; }).join('') +
      (ui.scan ? '<li class="wait"><span class="mono">…</span>Working</li>' : '') + '</ol>';
    var head = ui.scan ? 'Scan in progress' : showLast ? 'The last scan, at ' + esc(hhmm(lr.at)) + ', stopped' : 'Scan log';
    return '<div class="scanlog" role="log" aria-live="polite"><div class="label">' + head + '</div>' + list +
      (ui.scan ? '<p class="small">A scan usually takes 1 to 4 minutes. You can leave this page: the scan carries on and the email still arrives.</p>' : '') +
      (showLast ? '<p class="note bad">' + esc((lr.problems || []).join(' ')) + '</p>'
        : ui.notes.scan ? '<p class="note ' + (ui.notes.scanBad ? 'bad' : 'good') + '" role="status">' + esc(ui.notes.scan) + '</p>' : '') + '</div>';
  }

  function today() {
    var dg = latest();
    if (!dg) return '<section class="lead"><h2 class="headline">No digest yet.</h2><p class="lede">Finish the settings, then press Scan now to run the first one. It usually takes 1 to 4 minutes, and its progress shows here.</p>' +
      '<div class="row"><button class="btn" data-act="tab" data-tab="settings">Open settings</button>' + scanButton() + '</div>' + scanBox() + '</section>';
    var b = CORE.briefing(dg.matches || [], dg.sent, TZ);
    var top = (dg.matches || []).slice(0, 3);
    var tr = trend(), max = Math.max.apply(null, tr.map(function (x) { return x.n; }).concat([1]));
    var hour = ui.data.scheduled ? ('0' + (ui.data.settings.hour == null ? 8 : ui.data.settings.hour)).slice(-2) + ':00' : 'Off';
    var stat = function (value, label, hot) { return '<div class="stat"><b' + (hot ? ' class="hot"' : '') + '>' + value + '</b><span>' + label + '</span></div>'; };
    return '<section class="lead rise"><div class="label">' + esc(longDate(dg.sent)) + ' · read at ' + esc(hhmm(dg.sent)) + '</div>' +
      '<h2 class="headline">' + esc(b.headline) + '</h2><p class="lede">' + esc(b.line) + '</p>' +
      '<div class="row">' + ((dg.matches || []).length ? '<button class="btn" data-act="tab" data-tab="matches">Review matches</button>' : '') +
      '<button class="btn ghost" data-act="tab" data-tab="digests">Open the email</button>' + scanButton() + '</div>' +
      scanBox() + '</section>' +
      '<div class="stats">' + stat((dg.matches || []).length, 'matches', true) + stat(fmt(dg.read), 'notices read') +
      stat(fmt(dg.fresh), 'new since the last scan') + stat(hour, ui.data.scheduled ? 'next scan, Dhaka' : 'daily scans') + '</div>' +
      '<section class="section"><div class="section-head"><h2>Best matches today</h2>' +
      (top.length ? '<button class="btn link" data-act="tab" data-tab="matches">All open matches</button>' : '') + '</div>' +
      (top.length ? top.map(function (m) { return matchRow(m, true, true); }).join('') : '<div class="empty"><b>Nothing worth bidding on today.</b><p class="small">' + (dg.emailed === false ? 'Every portal was read. No email was sent, because emailing on days with no matches is off in Settings.' : 'Every portal was read, and the email still went out so you know the check ran.') + '</p></div>') +
      '</section><div class="pair"><section class="section"><div class="section-head"><div><h2>Matches, last 14 days</h2><p class="small">Tenders that scored ' + esc(ui.data.settings.min_score) + ' or more, per day</p></div></div>' +
      '<div class="chart" role="img" aria-label="Daily matches over the last 14 days">' + tr.map(function (x) {
        return '<div><b class="count">' + (x.n || '') + '</b><i class="' + (x.today ? 'today' : '') + '" style="height:' + Math.max(3, Math.round(x.n / max * 100)) + 'px"></i><span>' + Number(x.day.slice(8)) + '</span></div>';
      }).join('') + '</div></section>' + portalsBlock(dg) + '</div>';
  }

  function scanButton() {
    return ui.scan ? '<button class="btn ghost" disabled>Scanning…</button>'
      : '<button class="btn ghost" data-act="scan">Scan now</button>';
  }

  function matchesView() {
    var list = openMatches();
    return '<section class="lead"><h2 class="headline">' + list.length + ' open match' + (list.length === 1 ? '' : 'es') + ' from the last two weeks.</h2>' +
      '<p class="lede">Mark each one. Your marks teach the AI what you want' + (MODE === 'app' ? ', and they are saved in your Google Sheet.' : '.') + '</p></section>' +
      (ui.notes.verdict ? '<p class="note bad" role="status">' + esc(ui.notes.verdict) + '</p>' : '') +
      '<section class="section">' + (list.length ? list.map(function (m) { return matchRow(m, true, false); }).join('')
        : '<div class="empty"><b>No open matches.</b><p class="small">New ones appear here after each morning scan.</p></div>') + '</section>';
  }

  function digestsView() {
    var ds = ui.data.digests || [];
    if (!ds.length) return '<div class="empty"><b>No emails yet.</b><p class="small">Your first digest appears here after the first scan.</p></div>';
    var dg = ds[Math.min(ui.digest, ds.length - 1)], s = ui.data.settings;
    ui.mail = CORE.digestHtml(s.name, dg.matches || [], dg.unscored || [], dg.portals || [], dg.sent, TZ, dg.note);
    return '<div class="mailroom"><nav class="digest-list" aria-label="Daily scans"><div class="label">Daily scans</div>' + ds.map(function (x, i) {
      var failed = (x.portals || []).filter(function (p) { return !p.ok; }).length;
      var sum = (x.matches || []).length ? (x.matches.length + ' match' + (x.matches.length === 1 ? '' : 'es') + ' · ' + fmt(x.read) + ' read') : 'Nothing worth bidding on';
      if (failed) sum += ' · ' + failed + ' portal' + (failed === 1 ? '' : 's') + " didn't answer";
      if (x.emailed === false) sum += ' · not emailed';
      return '<button type="button" class="digest-btn" data-act="digest" data-i="' + i + '" aria-current="' + (i === ui.digest) + '"><span><b>' + esc(shortDay(x.sent)) + '</b>' + (MODE === 'demo' ? '' : ' · ' + esc(hhmm(x.sent))) + '</span>' +
        '<span class="small">' + esc(sum) + '</span></button>';
    }).join('') + '</nav><article class="mail rise"><div class="mail-head"><div><b>From</b> ' + esc(s.name) + (ui.data.email ? ' &lt;' + esc(ui.data.email) + '&gt;' : '') + '</div>' +
      '<div><b>To</b> ' + esc((s.recipients || []).join(', ')) + '</div>' +
      '<div class="mail-subject">' + esc(dg.subject) + '</div>' +
      '<div class="small">' + (dg.emailed === false ? 'Not emailed: nothing matched, and emailing on days with no matches is off' : 'Sent from ' + (MODE === 'demo' ? 'the company\'s own Google account' : 'your own Google account')) + '</div></div>' +
      (dg.truncated ? '<p class="small mail-note">This preview is shortened. The email and your sheet have every notice.</p>' : '') +
      '<div class="mail-body" aria-label="The digest email"></div></article></div>';
  }

  /** Draws the email inside a shadow root, so its own inline styles don't touch the page. */
  function mountMail() {
    var host = root.querySelector('.mail-body');
    if (!host || !ui.mail) return;
    var inner = ui.mail.replace(/^[\s\S]*?<body([^>]*)>/, '<div$1>').replace(/<\/body>[\s\S]*$/, '</div>');
    var shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<style>:host{display:block;padding:28px clamp(18px,5vw,40px) 36px;overflow-wrap:anywhere}' +
      'h2{font-size:22px}table{border-collapse:collapse}</style>' + inner;
    Array.prototype.forEach.call(shadow.querySelectorAll('a'), function (a) { a.target = '_blank'; a.rel = 'noopener'; });
  }

  function field(id, label, value, opts) {
    opts = opts || {};
    var hint = opts.placeholder ? ' placeholder="' + esc(opts.placeholder) + '"' : '';
    var input = opts.area ? '<textarea id="' + id + '" rows="' + (opts.rows || 3) + '"' + hint + '>' + esc(value) + '</textarea>'
      : '<input id="' + id + '" type="' + (opts.type || 'text') + '" value="' + esc(value) + '"' + hint + (opts.type === 'password' ? ' autocomplete="off"' : '') + '>';
    return '<div class="field"><label for="' + id + '">' + label + '</label>' + input + (opts.help ? '<span class="small">' + opts.help + '</span>' : '') + '</div>';
  }

  function keyBlock(provider, label, saved, help) {
    var n = ui.notes[provider] || {};
    return '<div class="key-block">' + field('f-key-' + provider, label, '', { type: 'password', placeholder: saved ? 'Saved. Paste a new one to replace it' : '' }) +
      (help ? '<p class="small">' + help + '</p>' : '') +
      '<div class="row"><button type="button" class="btn ghost" data-act="savekey" data-p="' + provider + '">Save and test</button>' +
      (saved ? '<button type="button" class="btn link" data-act="testkey" data-p="' + provider + '">Test the saved key</button>' : '') + '</div>' +
      '<p class="note ' + (n.bad ? 'bad' : 'good') + '" role="status">' + esc(n.text || '') + '</p></div>';
  }

  function settingsView() {
    var d = ui.data, s = ui.draft ? Object.assign({}, d.settings, ui.draft) : d.settings;   // keep unsaved edits across redraws
    var checks = [
      ['Company name and what you do', !!(s.company && s.about)], ['Words to look for', (s.include_keywords || []).length > 0],
      ['Who gets the email', (s.recipients || []).length > 0], ['Your AI key', !!(d.keySaved || d.backupKeySaved)], ['Daily scans on', !!d.scheduled]];
    var done = checks.filter(function (c) { return c[1]; }).length;
    var portals = [['undp', 'UNDP'], ['ungm', 'UNGM'], ['egp', 'Bangladesh e-GP'], ['brac', 'BRAC e-Tender'], ['smef', 'SME Foundation']];
    // the day's feed is published at about 06:30 Dhaka (07:20 backup), so scans start from 08:00
    var hours = [8, 9, 10, 11, 12], scores = [5, 6, 7, 8];
    if (hours.indexOf(Number(s.hour)) === -1) hours.unshift(Number(s.hour));   // keep a value set in the sheet
    if (scores.indexOf(Number(s.min_score)) === -1) scores.unshift(Number(s.min_score));
    var rows = function (text) { return Math.min(10, Math.max(3, Math.ceil(String(text || '').length / 95) + 1)); };
    var services = (s.services || []).map(function (x) { return x.name + (x.description ? ': ' + x.description : ''); }).join('\n');
    var part = function (n, title, help, body) {
      return '<section class="section form-part"><div class="part-head"><h2><span class="part-n">' + n + '</span>' + title + '</h2>' +
        (help ? '<p class="small">' + help + '</p>' : '') + '</div>' + body + '</section>';
    };
    return '<div class="settings">' + (done < checks.length ? '<section class="setup-box"><h2>Set up in ' + (checks.length - done) + ' step' + (checks.length - done === 1 ? '' : 's') + '</h2><ul class="checklist">' +
      checks.map(function (c) { return '<li class="' + (c[1] ? 'done' : '') + '">' + c[0] + '</li>'; }).join('') + '</ul></section>' : '') +
      '<form data-form="settings" class="form">' +
      part('1', 'About your company', 'The AI reads this to judge each tender. Plain words work best.',
        field('f-company', 'Company name', s.company) +
        field('f-about', 'What you do', s.about, { area: true, rows: rows(s.about), help: 'A few plain sentences, for example: We design training programmes and build e-learning platforms for NGOs.' }) +
        field('f-services', 'Services (optional, one per line)', services, { area: true, rows: Math.max(3, services.split('\n').length + 1), help: 'For example: E-learning courses: design and build for NGOs' }) +
        field('f-delivery', 'Where you can deliver', s.delivery, { help: 'For example: online anywhere, or in person in Bangladesh.' })) +
      part('2', 'What to look for', 'A tender reaches the AI only if its title has one of the words to look for and none of the words to skip.',
        field('f-include', 'Look for these words', (s.include_keywords || []).join(', '), { area: true, rows: rows((s.include_keywords || []).join(', ')), help: 'Separate words with commas, for example: training, e-learning, LMS.' }) +
        field('f-exclude', 'Skip tenders about', (s.exclude_keywords || []).join(', '), { area: true, rows: rows((s.exclude_keywords || []).join(', ')), help: 'Optional, for example: hotel, catering, vehicle.' }) +
        '<fieldset class="portals"><legend>Portals to read</legend><div class="portal-picks">' +
        portals.map(function (p) { return '<label class="pick"><input type="checkbox" id="f-src-' + p[0] + '"' + (s.sources[p[0]] !== false ? ' checked' : '') + '>' + p[1] + '</label>'; }).join('') + '</div></fieldset>') +
      part('3', 'The daily email', '',
        field('f-recipients', 'Send it to', (s.recipients || []).join(', '), { help: 'Separate addresses with commas.' }) +
        '<div class="grid2"><div class="field"><label for="f-min">Lowest score to email</label><select id="f-min">' + scores.map(function (n) {
          return '<option value="' + n + '"' + (Number(s.min_score) === n ? ' selected' : '') + '>' + n + ' of 10' + (n === 6 ? ' (suggested)' : '') + '</option>'; }).join('') + '</select></div>' +
        '<div class="field"><label for="f-hour">Scan time (Dhaka)</label><select id="f-hour">' + hours.map(function (n) {
          return '<option value="' + n + '"' + (Number(s.hour) === n ? ' selected' : '') + '>' + ('0' + n).slice(-2) + ':00</option>'; }).join('') + '</select></div></div>' +
        '<label class="pick wide"><input type="checkbox" id="f-empty"' + (s.send_when_empty !== false ? ' checked' : '') + '>Also email on days with no matches, so you know the scan ran</label>') +
      '<div class="row save-row"><button class="btn" type="submit"' + (ui.saving ? ' disabled' : '') + '>' + (ui.saving ? 'Saving…' : 'Save sections 1 to 3') + '</button><span class="note ' + (ui.notes.saveBad ? 'bad' : 'good') + '" role="status">' + esc(ui.notes.save || '') + '</span></div></form>' +
      part('4', 'Your AI key', 'Your own free Gemini key, from <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noopener">Google AI Studio</a>. Keys are kept private and never shown again.',
        keyBlock('gemini', 'Gemini API key', d.keySaved) +
        keyBlock('cohere', 'Backup key from Cohere (optional)', d.backupKeySaved,
          'Used only when Gemini fails or hits its free limit. A free trial key is at <a href="https://dashboard.cohere.com/api-keys" target="_blank" rel="noopener">Cohere</a>.')) +
      part('5', 'Daily scans', 'Runs every morning from your own Google account and emails the list.',
        '<button type="button" class="switch" data-act="schedule" aria-pressed="' + !!d.scheduled + '"><i></i>' + (d.scheduled ? 'On, every morning' : 'Off') + '</button>' +
        '<p class="note ' + (ui.notes.schedBad ? 'bad' : '') + '" role="status">' + esc(ui.notes.sched || '') + '</p>') +
      '<section class="section sheet-note"><h2>Prefer a spreadsheet?</h2><p class="small">Your settings, every match and every email sent also live in a Google Sheet in your Drive.</p>' +
      (d.sheetUrl ? '<div class="row"><a class="btn ghost" href="' + esc(d.sheetUrl) + '" target="_blank" rel="noopener">Open in Google Sheets</a></div>'
        : MODE === 'demo' ? '<div class="row"><button type="button" class="btn ghost" data-act="sheet" aria-expanded="' + !!ui.sheet + '">' + (ui.sheet ? 'Close the demo sheet' : 'Open the demo sheet') + '</button></div>' +
          '<p class="small">In your own setup this button opens your real Google Sheet.</p>' + (ui.sheet ? sheetPreview(d) : '')
        : '') +
      '</section></div>';
  }

  /* The demo has no real spreadsheet, so it draws a short version of the Opportunities tab. */
  function sheetPreview(d) {
    var seen = {}, rows = [];
    (d.digests || []).slice().reverse().forEach(function (g) {   // the real sheet adds rows at the bottom
      (g.matches || []).forEach(function (m) {
        if (seen[m.key]) return; seen[m.key] = 1;
        rows.push([CORE.localDay(g.sent, TZ), m.score, m.title, m.org, CORE.localDay(m.deadline, TZ), m.portal || '', d.verdicts[m.key] || '', '']);
      });
    });
    var head = ['Date found', 'Score', 'Title', 'Organisation', 'Deadline', 'Portal', 'Your verdict', 'Notes'];
    return '<div class="sheet" role="region" aria-label="Demo spreadsheet, Opportunities tab" tabindex="0"><table><colgroup><col class="rn"><col class="c-date"><col class="c-score"><col class="c-title"><col class="c-org"><col class="c-dead"><col class="c-portal"><col class="c-v"><col class="c-notes"></colgroup><thead><tr><th class="rn"></th>' +
      head.map(function (h) { return '<th>' + h + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rows.map(function (r, i) { return '<tr><td class="rn">' + (i + 2) + '</td>' + r.map(function (c, j) { return (j === 6 ? '<td class="pickcell">' + esc(c) + '<i aria-hidden="true">▾</i></td>' : '<td' + (j === 2 || j === 3 ? ' title="' + esc(c) + '"' : '') + '>' + esc(c) + '</td>'); }).join('') + '</tr>'; }).join('') +
      '</tbody></table></div><div class="sheet-tabs" aria-hidden="true"><span>Settings</span><span class="on">Opportunities</span><span>Digests</span><span>Seen</span></div>' +
      '<p class="small">' + rows.length + ' matches from the demo digests, in a few of the Opportunities tab\'s columns. Verdicts you press on Matches show up under Your verdict. In your own sheet you can also pick them from a drop-down and add notes.</p>';
  }

  function loginView() {
    var read = window.TS_LIVE ? fmt(window.TS_LIVE.read) : '1,202';
    return '<div class="login"><div class="head rise"><div class="masthead-top" style="border-bottom:1px solid var(--ink);padding-bottom:12px"><span class="brand">TenderScreener<span>.</span></span><span class="label">Daily edition</span></div>' +
      '<h1>Every morning, the tenders worth bidding on.<br>Nothing else.</h1></div>' +
      '<form class="card rise" data-form="login" style="animation-delay:.06s"><div><h2 style="margin:0;font:800 22px var(--body)">Open the demo company</h2><p class="small" style="margin-top:6px">The demo login is filled in. Just press the button.</p></div>' +
      field('l-email', 'Company email', 'tenders@acme-learning.example', { type: 'email' }) + field('l-pass', 'Password', 'demo-password-2026', { type: 'password' }) +
      '<button class="btn" type="submit" style="width:100%">Sign in to the demo</button>' +
      '<button type="button" class="btn ghost" data-act="setup" style="width:100%">Set up your company with Google</button></form>' +
      '<div class="story rise" style="animation-delay:.1s"><p class="lede">It reads five tender portals, has an AI judge each notice against what your company does, and emails you a short ranked list.</p>' +
      '<div class="stats"><div class="stat"><b>' + esc(read) + '</b><span>' + (window.TS_LIVE ? 'notices read this morning' : 'notices read on 23 Dec') + '</span></div>' +
      '<div class="stat"><b class="hot">5</b><span>portals, every day</span></div><div class="stat"><b>Free</b><span>runs on free Google and AI plans</span></div></div>' +
      '<p class="small">Built for a Dhaka training company. The demo shows a selection of its real digests from December 2026, under a made-up company name. Code on <a href="https://github.com/rrraiyan/TenderScreener" target="_blank" rel="noopener">GitHub</a>.</p></div></div>';
  }

  function setupView() {
    var url = window.TS_APP_URL || '';
    return '<div class="wrap"><header class="masthead"><div class="masthead-top" style="padding-bottom:12px"><span class="brand">TenderScreener<span>.</span></span><button class="btn link" data-act="back">Back to the demo</button></div></header>' +
      '<main class="page"><section class="lead"><h1 class="headline">Set up for your company</h1><p class="lede">About five minutes, free, and everything stays in your own Google account.</p></section>' +
      '<section class="section"><ol class="steps"><li><div><b>Open the app and sign in with Google.</b><p class="small">Use the account that should send the daily email, for example your tenders inbox. Everyone at the company can share it.</p></div></li>' +
      '<li><div><b>Allow it once.</b><p class="small">Google shows "Google hasn\'t verified this app" because this is a portfolio project. Press Advanced, then Go to TenderScreener. In your Drive it can open only the sheet it creates. It also sends the digest from your Google account and connects to the tender feed and Gemini (and Cohere, if you add a backup key).</p></div></li>' +
      '<li><div><b>Describe your company and what to look for.</b><p class="small">A few sentences and some keywords, in the dashboard. No spreadsheet needed.</p></div></li>' +
      '<li><div><b>Paste a free Gemini key and switch on daily scans.</b><p class="small">Get the key at Google AI Studio. A free Cohere key can be added as a backup. Press Scan now to see your first digest right away.</p></div></li></ol>' +
      '<div class="row">' + (url ? '<a class="btn" href="' + esc(url) + '" target="_blank" rel="noopener">Open TenderScreener</a>' : '<a class="btn" href="https://github.com/rrraiyan/TenderScreener/tree/main/webapp" target="_blank" rel="noopener">Read the setup guide on GitHub</a>') + '</div>' +
      '<p class="small">Prefer to run your own copy on GitHub? The repository README explains the self-hosted setup with GitHub Actions and Google Sheets.</p></section></main></div>';
  }

  function render() {
    if (ui.view === 'login') { root.innerHTML = loginView(); return; }
    if (ui.view === 'setup') { root.innerHTML = setupView(); return; }
    if (!ui.data) { root.innerHTML = '<div class="wrap"><div class="bar thick skeleton" style="max-width:none;height:120px"></div><div class="bar thick skeleton" style="max-width:none;height:320px"></div></div>'; return; }
    var titles = { today: 'Today', matches: 'Matches', digests: 'Sent digests', settings: 'Settings' };
    var body = ui.tab === 'today' ? today() : ui.tab === 'matches' ? matchesView() : ui.tab === 'digests' ? digestsView() : settingsView();
    root.innerHTML = '<div class="wrap">' + masthead() + contextRow(titles[ui.tab]) +
      (MODE === 'demo' && ui.tab === 'today' ? '<p class="banner">A demo company with a selection of real digests from December 2026. Changes here are not saved.</p>' : '') +
      '<main class="page">' + body + '</main></div>';
    if (ui.tab === 'digests') mountMail();
  }

  // ------------------------------------------------------------------ actions

  function load() {
    return api.getState().then(function (d) {
      ui.data = d;
      if (MODE === 'app' && !d.setupDone && !ui.started) ui.tab = 'settings';
      ui.started = true;
      render();
    }).catch(function (e) { root.innerHTML = '<div class="wrap"><section class="section"><h2>Something went wrong</h2><p class="lede">' + esc(e.message) + '</p></section></div>'; });
  }

  function readSettingsForm() {
    var v = function (id) { var el = document.getElementById(id); return el ? el.value : ''; };
    var sources = {};
    ['undp', 'ungm', 'egp', 'brac', 'smef'].forEach(function (k) { var el = document.getElementById('f-src-' + k); sources[k] = el ? el.checked : true; });
    return {
      company: v('f-company').trim(), delivery: v('f-delivery').trim(), about: v('f-about').trim(),
      services: v('f-services').split('\n').map(function (l) { var i = l.indexOf(':'); return l.trim() ? { name: (i > -1 ? l.slice(0, i) : l).trim(), description: i > -1 ? l.slice(i + 1).trim() : '' } : null; }).filter(Boolean),
      include_keywords: CORE.splitList(v('f-include')), exclude_keywords: CORE.splitList(v('f-exclude')), recipients: CORE.splitList(v('f-recipients')),
      min_score: Number(v('f-min')), hour: Number(v('f-hour')), sources: sources,
      send_when_empty: document.getElementById('f-empty') ? document.getElementById('f-empty').checked : true
    };
  }

  root.addEventListener('submit', function (e) {
    var form = e.target.getAttribute('data-form');
    if (!form) return;
    e.preventDefault();
    if (form === 'login') { ui.view = 'app'; render(); load(); window.scrollTo(0, 0); return; }
    if (form === 'settings') {
      var s = readSettingsForm();
      ui.saving = true; ui.notes.save = ''; render();
      api.saveSettings(s).then(function (r) {
        ui.saving = false; ui.data = r.state || ui.data;
        if (!(r.problems && r.problems.length)) { ui.draft = null; if (ui.notes.schedBad) ui.notes.sched = ''; }
        if (r.problems && r.problems.length) { ui.notes.save = r.problems.join(' '); ui.notes.saveBad = true; }
        else { ui.notes.save = MODE === 'demo' ? 'Saved for this visit (demo).' : 'Saved. The next scan uses these settings.'; ui.notes.saveBad = false; }
        render();
      }).catch(function (err) { ui.saving = false; ui.notes.save = err.message; ui.notes.saveBad = true; render(); });
    }
  });

  function keepDraft(e) {
    if (e.target.closest && e.target.closest('form[data-form="settings"]')) ui.draft = readSettingsForm();
  }
  root.addEventListener('input', keepDraft);
  root.addEventListener('change', keepDraft);

  root.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]');
    if (!el) return;
    var act = el.getAttribute('data-act');
    if (act === 'tab') { ui.tab = el.getAttribute('data-tab'); ui.notes = {}; render(); window.scrollTo(0, 0); }
    else if (act === 'setup') { ui.view = 'setup'; render(); window.scrollTo(0, 0); }
    else if (act === 'back') { ui.view = 'login'; render(); }
    else if (act === 'logout') { ui.view = 'login'; ui.tab = 'today'; ui.draft = null; render(); }
    else if (act === 'sheet') { ui.sheet = !ui.sheet; render(); }
    else if (act === 'digest') { ui.digest = Number(el.getAttribute('data-i')); render(); }
    else if (act === 'verdict') {
      var key = el.getAttribute('data-key'), v = el.getAttribute('data-v');
      if (ui.data.verdicts[key] === v) v = '';
      var before = ui.data.verdicts[key] || '';
      ui.data.verdicts[key] = v; ui.notes.verdict = ''; render();
      var undo = function (msg) {
        if (ui.data.verdicts[key] !== v) return;   // a later click already changed this mark
        ui.data.verdicts[key] = before; ui.notes.verdict = msg || 'That mark was not saved. Try again.'; render();
      };
      api.setVerdict(key, v).then(function (r) { if (r && r.ok === false) undo(r.message); }).catch(function (err) { undo(err.message); });
    }
    else if (act === 'scan') {
      ui.notes.scan = ''; ui.log = []; ui.scan = 1; render();
      var clicked = Date.now() - 60000;   // a log older than this click belongs to an earlier scan
      var fresh = function (l) { return l && l.started && new Date(l.started).getTime() >= clicked ? l.lines || [] : null; };
      var p = api.runNow();
      var poll = function () {
        if (!ui.scan) return;
        api.scanLog().then(function (l) { if (!ui.scan) return; var lines = fresh(l); if (lines) ui.log = lines; if (ui.tab === 'today' && ui.view === 'app') render(); setTimeout(poll, 2500); })
          .catch(function () { setTimeout(poll, 5000); });
      };
      setTimeout(poll, 1200);
      var finish = function () { return api.scanLog().then(function (l) { ui.log = fresh(l) || ui.log; }).catch(function () {}); };
      p.then(function (r) { return finish().then(function () { return r; }); }).then(function (r) {
        ui.scan = 0; ui.data = r.state || ui.data; ui.notes.scanBad = false;
        var res = r.result || {};
        if (res.demo) ui.notes.scan = 'Demo: in your own setup, this scan reads the morning\'s feed and emails you the result.';
        else if (res.ok === false) { ui.notes.scan = (res.problems || []).join(' '); ui.notes.scanBad = true; }
        else if (res.nothingNew) ui.notes.scan = 'Nothing new since the last scan, so no email was sent.' + (res.note ? ' ' + res.note : '');
        else ui.notes.scan = 'Done. ' + res.matches + ' match' + (res.matches === 1 ? '' : 'es') + ' from ' + fmt(res.read) + ' notices' + (res.sent ? ', and the email is on its way.' : '.');
        render();
      }).catch(function (err) {
        finish().then(function () { ui.scan = 0; ui.notes.scan = 'The scan could not finish: ' + err.message; ui.notes.scanBad = true; render(); });
      });
    }
    else if (act === 'schedule') {
      api.setSchedule(!ui.data.scheduled).then(function (r) {
        if (r.ok) { ui.data = r.state; ui.notes.sched = ui.data.scheduled ? 'On. The next scan runs at ' + ('0' + ui.data.settings.hour).slice(-2) + ':00 Dhaka time.' : 'Off. No emails until you switch it on.'; ui.notes.schedBad = false; }
        else { ui.notes.sched = (r.problems || []).join(' '); ui.notes.schedBad = true; }
        render();
      }).catch(function (err) { ui.notes.sched = err.message; ui.notes.schedBad = true; render(); });
    }
    else if (act === 'savekey' || act === 'testkey') {
      var prov = el.getAttribute('data-p') === 'cohere' ? 'cohere' : 'gemini';
      var input = document.getElementById('f-key-' + prov);
      var k = input ? input.value : '';
      var say = function (text, bad) { ui.notes[prov] = { text: text, bad: bad }; render(); };
      if (act === 'savekey' && !k.trim()) { say('Paste a key first.', true); return; }
      say('Checking with ' + (prov === 'cohere' ? 'Cohere' : 'Gemini') + '…', false);
      (act === 'savekey' ? api.saveKey(k, prov) : api.testKey(prov)).then(function (r) {
        if (r.ok && act === 'savekey') ui.data[prov === 'cohere' ? 'backupKeySaved' : 'keySaved'] = true;
        say(r.message || (r.ok ? 'Saved.' : 'That did not work.'), !r.ok);
      }).catch(function (err) { say(err.message, true); });
    }
  });

  render();
  if (MODE === 'app') load();
  if (MODE === 'demo') {
    load();
    if (window.fetch && location.protocol.indexOf('http') === 0) {
      fetch('data/notices.json', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (f) {
        var fresh = f && f.portals && Date.now() - new Date(f.generated_at).getTime() < 36 * 3600000;   // an old feed keeps the demo's number
        if (fresh) { window.TS_LIVE = { read: f.portals.reduce(function (a, p) { return a + (p.scanned || 0); }, 0) }; if (ui.view === 'login') render(); }
      }).catch(function () {});
    }
  }
})();
