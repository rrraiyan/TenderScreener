/**
 * TenderScreener web app: screening logic with no Google services, so it runs the same way in
 * Apps Script and in the Node tests (tests/webapp). Mirrors agent/filters.py, agent/scorer.py
 * and agent/notify.py.
 */

var CORE = (function () {
  var BATCH_SIZE = 8;
  var MAX_UNSCORED_CARDS = 100;   // keeps the email well under the size Gmail will send
  var DETAIL_CHARS = 1500;

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** Portal links are untrusted: only plain web links are kept, anything else (javascript:, data:) becomes '#'. */
  function safeUrl(u) {
    u = String(u == null ? '' : u).trim();
    return /^https?:\/\//i.test(u) ? u : '#';
  }

  function isAscii(s) { return /^[\x00-\x7F]*$/.test(s); }

  function escapeRegex(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  /** Whole word with optional plural "s"; short ALL-CAPS acronyms match case-sensitively; Bangla: substring. */
  function compileWords(words) {
    var out = [];
    (words || []).forEach(function (w) {
      w = String(w || '').trim();
      if (!w) return;
      if (!isAscii(w)) { out.push({ word: w, test: function (t) { return t.indexOf(w) !== -1; } }); return; }
      var caseSensitive = w === w.toUpperCase() && /[A-Z]/.test(w) && w.length <= 5;
      var re = new RegExp('(^|[^A-Za-z])' + escapeRegex(w) + 's?(?![A-Za-z])', caseSensitive ? '' : 'i');
      out.push({ word: w, test: function (t) { return re.test(t); } });
    });
    return out;
  }

  /** Keep notices whose title has an include word and no exclude word; drop excluded notice types. */
  function keywordFilter(notices, settings) {
    var include = compileWords(settings.include_keywords);
    var exclude = compileWords(settings.exclude_keywords);
    var types = compileWords(settings.exclude_notice_types);
    var kept = [];
    (notices || []).forEach(function (n) {
      var title = String(n.title || '');
      if (exclude.some(function (p) { return p.test(title); })) return;
      if (types.some(function (p) { return p.test(String(n.type || '')); })) return;
      var hits = include.filter(function (p) { return p.test(title); }).map(function (p) { return p.word; });
      if (hits.length) kept.push(Object.assign({}, n, { keyword_hits: hits }));
    });
    return kept;
  }

  function companyProfile(settings) {
    var services = (settings.services || []).filter(function (s) { return s && s.active !== false && s.name; })
      .map(function (s) { return '- ' + s.name + (s.description ? ': ' + s.description : ''); });
    return [String(settings.about || '').trim(),
            services.length ? 'Services offered or wanted:\n' + services.join('\n') : '',
            settings.delivery ? 'Where it can deliver: ' + String(settings.delivery).trim() : '']
      .filter(Boolean).join('\n');
  }

  function feedbackBlock(feedback) {
    if (!feedback || !feedback.length) return '';
    var lines = ['', "Past notices the company's reviewers judged (follow this taste):"];
    feedback.slice(0, 30).forEach(function (f) {
      lines.push('- ' + (f.relevant ? 'RELEVANT' : 'NOT RELEVANT') + ': ' + String(f.title || '').slice(0, 140) +
                 (f.note ? ' (note: ' + f.note + ')' : ''));
    });
    return lines.join('\n') + '\n';
  }

  function describe(n) {
    var parts = ['key: ' + n.key, 'title: ' + n.title, 'organization: ' + (n.org || ''),
                 'country: ' + (n.country || '') + (n.bd_only ? ' [BANGLADESH]' : ''), 'type: ' + (n.type || '')];
    if (n.detail) parts.push('details: ' + String(n.detail).slice(0, DETAIL_CHARS));
    return parts.join('\n');
  }

  function buildPrompt(settings, feedback, batch) {
    return 'You screen public tenders for this company:\n\n' + companyProfile(settings) + '\n\n' +
      'Rules:\n' +
      '- Score 0-10 for how well the company could bid as the lead or a partner. Nearby scope it could grow into counts (score 5-7).\n' +
      '- deliverable is true only if the work can be done where the company says it can deliver (see the description above;\n' +
      '  if it names no place, any place counts). Work that needs presence outside that area is false.\n' +
      '  Notices marked [BANGLADESH] take place in Bangladesh.\n' +
      '- Goods-only supply, construction, travel, hotels, logistics and medical items score 0-2.\n' +
      '- Be strict and concise. Return one verdict per notice, using its key.\n' +
      feedbackBlock(feedback) +
      'Notices:\n' + batch.map(describe).join('\n\n---\n\n') + '\n' +
      '\nReply with JSON only, exactly this shape:\n' +
      '{"verdicts": [{"key": "...", "score": 0, "fit_category": "...", "deliverable": true, "reason": "..."}]}\n';
  }

  /** Parse {"verdicts": [...]} or a bare list, tolerating ```json fences; skip invalid items. */
  function parseVerdicts(text) {
    var t = String(text || '').trim().replace(/^```(?:json)?/m, '').replace(/```\s*$/m, '').trim();
    var data = JSON.parse(t);
    var items = Array.isArray(data) ? data : (data && data.verdicts) || [];
    return items.filter(function (v) {
      return v && typeof v.key === 'string' && typeof v.score === 'number' && v.score >= 0 && v.score <= 10 &&
             typeof v.deliverable === 'boolean' && typeof v.reason === 'string';
    }).map(function (v) {
      return { key: v.key, score: Math.round(v.score), fit_category: String(v.fit_category || ''),
               deliverable: v.deliverable, reason: v.reason.slice(0, 300) };
    });
  }

  function batches(list) {
    var out = [];
    for (var i = 0; i < list.length; i += BATCH_SIZE) out.push(list.slice(i, i + BATCH_SIZE));
    return out;
  }

  /** Merge verdicts into candidates; returns {matches, unscored} the same way agent/main.py does. */
  function applyVerdicts(candidates, verdicts, minScore) {
    var byKey = {};
    verdicts.forEach(function (v) { byKey[v.key] = v; });
    var matches = [], unscored = [];
    candidates.forEach(function (n) {
      var v = byKey[n.key];
      if (!v) { unscored.push(n); return; }
      var m = Object.assign({}, n, { score: v.score, fit_category: v.fit_category, deliverable: v.deliverable, reason: v.reason });
      if (m.score >= minScore && m.deliverable !== false) matches.push(m);
    });
    matches.sort(function (a, b) { return b.score - a.score || String(a.deadline || '').localeCompare(String(b.deadline || '')); });
    return { matches: matches, unscored: unscored };
  }

  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];

  /** "2026-12-24" style day in a time zone, with a fixed offset in hours (Dhaka is +6). */
  function localDay(iso, offsetHours) {
    if (!iso) return '';
    var d = new Date(new Date(iso).getTime() + (offsetHours || 0) * 3600000);
    return d.toISOString().slice(0, 10);
  }

  function prettyDate(iso, offsetHours) {
    if (!iso) return '';
    var d = new Date(new Date(iso).getTime() + (offsetHours || 0) * 3600000);
    return d.getUTCDate() + ' ' + SHORT[d.getUTCMonth()] + ' ' + d.getUTCFullYear();
  }

  function daysLeft(iso, nowIso) {
    if (!iso) return null;
    // whole days left, rounded down, the same as agent/notify.py; 0 reads as "closes today"
    return Math.max(0, Math.floor((new Date(iso).getTime() - new Date(nowIso).getTime()) / 86400000));
  }

  /** The headline and one line under it for the Today screen and the email. */
  function briefing(matches, nowIso, offsetHours) {
    var n = matches.length;
    if (!n) return { headline: 'Nothing worth bidding on today.', line: 'Every portal was read. You will hear from us again tomorrow morning.' };
    var head = n + ' tender' + (n === 1 ? '' : 's') + ' worth your time today.';
    var soonest = matches.filter(function (m) { return m.deadline; })
      .sort(function (a, b) { return String(a.deadline).localeCompare(String(b.deadline)); });
    var parts = [];
    if (soonest.length) {
      var day = localDay(soonest[0].deadline, offsetHours);
      var same = soonest.filter(function (m) { return localDay(m.deadline, offsetHours) === day; }).length;
      var d = new Date(day + 'T00:00:00Z');
      var when = d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()];
      parts.push(same > 1 ? (WORDS[same] || same) + ' close on ' + when + '.' : 'The first closes on ' + when + '.');
    }
    var org = String(matches[0].org || '').split(' / ')[0];
    var title = String(matches[0].title || '');
    if (title.length > 90) title = title.slice(0, 87).replace(/\s+\S*$/, '') + '…';
    parts.push('The strongest fit is ' + (org ? org + ': ' : '') + title + (title.slice(-1) === '…' ? '' : '.'));
    return { headline: head, line: parts.join(' ') };
  }

  function digestSubject(matches, unscored, failed, runIso, offsetHours) {
    var s = '[Tender Watch] ' + matches.length + ' new match' + (matches.length === 1 ? '' : 'es');
    if (unscored.length) s += ' + ' + unscored.length + ' to review';
    s += ' · ' + prettyDate(runIso, offsetHours);
    if (failed) s += ' · ' + failed + ' portal' + (failed > 1 ? 's' : '') + ' failed';
    return s;
  }

  function card(n, nowIso, offsetHours) {
    var score = n.score != null
      ? '<span style="background:#0b6b3a;color:#fff;border-radius:4px;padding:1px 6px;font-weight:600">' + n.score + '/10</span>'
      : '<span style="background:#666;color:#fff;border-radius:4px;padding:1px 6px">unscored</span>';
    var left = daysLeft(n.deadline, nowIso);
    return '<tr><td style="padding:10px 0;border-bottom:1px solid #eee">' +
      '<div>' + score + (n.fit_category ? ' · ' + escapeHtml(n.fit_category) : '') + '</div>' +
      '<div style="margin-top:4px;font-size:15px"><a href="' + escapeHtml(safeUrl(n.url)) + '" style="color:#0645ad;text-decoration:none"><b>' + escapeHtml(n.title) + '</b></a></div>' +
      '<div style="color:#555;font-size:13px">' + escapeHtml(n.org) + ' · ' + escapeHtml(n.country) + '</div>' +
      '<div style="color:#555;font-size:13px">Deadline: <b>' + escapeHtml(prettyDate(n.deadline, offsetHours) || '—') + '</b>' +
      (left != null ? ' (' + (left === 0 ? 'closes today' : left + ' day' + (left === 1 ? '' : 's') + ' left') + ')' : '') + '</div>' +
      (n.reason ? '<div style="margin-top:4px;color:#333">' + escapeHtml(n.reason) + '</div>' : '') +
      '</td></tr>';
  }

  /** The digest email, built the same way as agent/notify.py. */
  function digestHtml(name, matches, unscored, portals, runIso, offsetHours, note) {
    var brief = briefing(matches, runIso, offsetHours);
    var rows = (portals || []).map(function (p) {
      var status = p.ok ? '<span style="color:#0b6b3a">✔</span> ' + (Number(p.scanned) || 0) + ' read'
                        : '<span style="color:#b00020">✖ didn\'t answer</span> ' + escapeHtml(String(p.error || '').slice(0, 160));
      return '<tr><td style="padding:2px 12px 2px 0">' + escapeHtml(p.label) + '</td><td>' + status + '</td></tr>';
    }).join('');
    var body = matches.length
      ? '<table width="100%">' + matches.map(function (m) { return card(m, runIso, offsetHours); }).join('') + '</table>'
      : '<p>' + escapeHtml(brief.line) + '</p>';
    if (unscored.length) {
      var shown = unscored.slice(0, MAX_UNSCORED_CARDS), more = unscored.length - shown.length;
      body += '<h3 style="margin:22px 0 4px">Keyword matches not scored by AI</h3><p style="color:#777;font-size:12px;margin:0">Review manually.</p>' +
              '<table width="100%">' + shown.map(function (m) { return card(m, runIso, offsetHours); }).join('') + '</table>' +
              (more ? '<p style="color:#555">And ' + more + ' more, listed in your dashboard\'s sheet (Opportunities tab).</p>' : '');
    }
    return '<!doctype html><html><body style="font-family:Segoe UI,Arial,sans-serif;max-width:760px;margin:auto;color:#111">' +
      '<h2 style="margin-bottom:0">' + escapeHtml(name) + '</h2>' +
      '<div style="color:#777">' + escapeHtml(prettyDate(runIso, offsetHours)) + '</div>' +
      '<h3 style="margin:18px 0 4px">' + escapeHtml(brief.headline) + '</h3>' + body +
      '<h4 style="margin:28px 0 4px;color:#555">Portal health</h4><table style="font-size:13px;color:#333">' + rows + '</table>' +
      (note ? '<p style="color:#c77700;font-size:12px">' + escapeHtml(note) + '</p>' : '') +
      '<p style="color:#aaa;font-size:11px;margin-top:24px">Automated digest. To change what is searched for, open your TenderScreener dashboard.</p>' +
      '</body></html>';
  }

  /** Check settings before a run; returns a list of plain problems (empty when fine). */
  function validateSettings(s) {
    var problems = [];
    if (!String(s.company || '').trim()) problems.push('Add your company name.');
    if (!String(s.about || '').trim()) problems.push('Describe what your company does, so the AI can judge fit.');
    if (!(s.include_keywords || []).filter(function (w) { return String(w).trim(); }).length) problems.push('Add at least one word to look for.');
    if (!(s.recipients || []).length) problems.push('Add at least one email address to send the digest to.');
    var bad = (s.recipients || []).filter(function (r) { return !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(r); });
    if (bad.length) problems.push('Check these email addresses: ' + bad.join(', '));
    return problems;
  }

  function splitList(text) {
    return String(text || '').split(/[,;\n]+/).map(function (w) { return w.trim(); }).filter(Boolean);
  }

  return {
    escapeHtml: escapeHtml, safeUrl: safeUrl, compileWords: compileWords, keywordFilter: keywordFilter, companyProfile: companyProfile,
    buildPrompt: buildPrompt, parseVerdicts: parseVerdicts, batches: batches, applyVerdicts: applyVerdicts,
    briefing: briefing, digestSubject: digestSubject, digestHtml: digestHtml, validateSettings: validateSettings,
    splitList: splitList, daysLeft: daysLeft, prettyDate: prettyDate, localDay: localDay, BATCH_SIZE: BATCH_SIZE
  };
})();

if (typeof module !== 'undefined') module.exports = CORE;
