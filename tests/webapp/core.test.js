// Tests for webapp/Core.gs, the screening logic of the hosted edition. Run: node --test tests/webapp
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const CORE = require(path.join(__dirname, '..', '..', 'webapp', 'Core.gs'));

const NOW = '2026-12-23T02:10:00Z';
const settings = {
  company: 'Acme Learning', name: 'Acme Learning Tender Watch', about: 'We build training programmes.',
  delivery: 'Online anywhere, in person in Bangladesh', services: [{ name: 'LMS', description: 'platforms' }, { name: 'Old', active: false }],
  include_keywords: ['training', 'AI', 'e-learning', 'প্রশিক্ষণ'], exclude_keywords: ['vehicle'],
  exclude_notice_types: ['Works'], recipients: ['tenders@acme-learning.example'], min_score: 6,
};

test('keywords: whole words, plurals, case-sensitive acronyms, Bangla substrings', () => {
  const notices = [
    { key: 'a', title: 'Trainings for teachers' },
    { key: 'b', title: 'Pretraining of models' },
    { key: 'c', title: 'Said it was fair' },
    { key: 'd', title: 'AI tools for schools' },
    { key: 'e', title: 'Training on vehicle repair' },
    { key: 'f', title: 'Training centre building', type: 'Works · Open' },
    { key: 'g', title: 'শিক্ষক প্রশিক্ষণ কর্মসূচি' },
    { key: 'h', title: 'E-Learning platform' },
  ];
  const kept = CORE.keywordFilter(notices, settings);
  assert.deepEqual(kept.map(n => n.key), ['a', 'd', 'g', 'h']);
  assert.deepEqual(kept[0].keyword_hits, ['training']);
  assert.equal(notices[0].keyword_hits, undefined, 'input notices are not changed');
});

test('prompt carries the profile, active services, delivery area, feedback and every notice', () => {
  const batch = [{ key: 'egp:1', title: 'ICT training', org: 'LGED', country: 'Bangladesh', bd_only: true, type: 'Services', detail: 'x'.repeat(5000) }];
  const p = CORE.buildPrompt(settings, [{ title: 'Old notice', relevant: false, note: 'goods only' }], batch);
  assert.match(p, /We build training programmes/);
  assert.match(p, /- LMS: platforms/);
  assert.doesNotMatch(p, /- Old/);
  assert.match(p, /Where it can deliver: Online anywhere/);
  assert.match(p, /NOT RELEVANT: Old notice \(note: goods only\)/);
  assert.match(p, /country: Bangladesh \[BANGLADESH\]/);
  assert.equal((p.match(/x+/g) || []).sort((a, b) => b.length - a.length)[0].length, 1500);
});

test('verdicts: fenced JSON, bare lists and invalid items', () => {
  const text = '```json\n{"verdicts":[{"key":"a","score":7.6,"fit_category":"Training","deliverable":true,"reason":"fits"},' +
    '{"key":"b","score":11,"deliverable":true,"reason":"bad score"},{"key":"c","score":5,"deliverable":"yes","reason":"bad flag"}]}\n```';
  assert.deepEqual(CORE.parseVerdicts(text), [{ key: 'a', score: 8, fit_category: 'Training', deliverable: true, reason: 'fits' }]);
  assert.equal(CORE.parseVerdicts('[{"key":"z","score":3,"deliverable":false,"reason":"r"}]').length, 1);
  assert.throws(() => CORE.parseVerdicts('not json'));
});

test('matches need the minimum score and deliverable work; missing verdicts stay unscored', () => {
  const cands = [{ key: 'a', deadline: '2026-12-30T00:00:00Z' }, { key: 'b', deadline: '2026-12-26T00:00:00Z' },
                 { key: 'c' }, { key: 'd' }, { key: 'e' }];
  const verdicts = [{ key: 'a', score: 8, deliverable: true, reason: '' }, { key: 'b', score: 8, deliverable: true, reason: '' },
                    { key: 'c', score: 9, deliverable: false, reason: '' }, { key: 'd', score: 5, deliverable: true, reason: '' }];
  const r = CORE.applyVerdicts(cands, verdicts, 6);
  assert.deepEqual(r.matches.map(m => m.key), ['b', 'a'], 'equal scores: the sooner deadline first');
  assert.deepEqual(r.unscored.map(m => m.key), ['e']);
});

test('batches of eight', () => {
  assert.deepEqual(CORE.batches(Array.from({ length: 17 }, (_, i) => i)).map(b => b.length), [8, 8, 1]);
  assert.deepEqual(CORE.batches([]), []);
});

test('briefing headline and line, in Dhaka time', () => {
  assert.equal(CORE.briefing([], NOW, 6).headline, 'Nothing worth bidding on today.');
  const m = [{ title: 'Training of trainers', org: 'UNDP / Bangladesh', deadline: '2026-12-29T18:30:00Z' },
             { title: 'LMS', org: 'BRAC', deadline: '2026-12-30T05:00:00Z' }];
  const b = CORE.briefing(m, NOW, 6);
  assert.equal(b.headline, '2 tenders worth your time today.');
  assert.equal(b.line, 'Two close on 30 December. The strongest fit is UNDP: Training of trainers.');
  const long = CORE.briefing([{ title: 'A '.repeat(80), org: '' }], NOW, 6).line;
  assert.ok(long.endsWith('…') && long.length < 120);
});

test('subject line and email escape what portals send', () => {
  assert.equal(CORE.digestSubject([{}], [{}, {}], 1, NOW, 6), '[Tender Watch] 1 new match + 2 to review · 23 Dec 2026 · 1 portal failed');
  const html = CORE.digestHtml('Acme <Watch>', [{ title: '<script>x</script>', url: 'https://a.example/?a=1&b="2"', org: 'O', country: 'C',
    score: 7, deadline: '2026-12-25T00:00:00Z', reason: 'r' }], [], [{ label: 'UNDP', ok: true, scanned: 12 },
    { label: 'SME Foundation', ok: false, error: 'ConnectTimeout' }], NOW, 6, 'note');
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /Acme &lt;Watch&gt;/);
  assert.match(html, /href="https:\/\/a.example\/\?a=1&amp;b=&quot;2&quot;"/);
  assert.match(html, /12 read/);
  assert.match(html, /didn't answer<\/span> ConnectTimeout/);
  assert.match(html, /\(1 day left\)/);
});

test('settings check names each missing piece', () => {
  assert.deepEqual(CORE.validateSettings(settings), []);
  const p = CORE.validateSettings({ recipients: ['ok@a.example', 'not an email'] });
  assert.equal(p.length, 4);
  assert.match(p[3], /not an email/);
  assert.deepEqual(CORE.splitList('a, b;c\n\n d '), ['a', 'b', 'c', 'd']);
});

test('dates', () => {
  assert.equal(CORE.localDay('2026-12-23T19:00:00Z', 6), '2026-12-24');
  assert.equal(CORE.prettyDate('2026-12-23T19:00:00Z', 6), '24 Dec 2026');
  assert.equal(CORE.daysLeft('2026-12-24T02:10:01Z', NOW), 1);
  assert.equal(CORE.daysLeft('2027-01-05T07:00:00Z', NOW), 13, 'as in the real 23 Dec email');
  assert.equal(CORE.daysLeft('2026-12-23T10:00:00Z', NOW), 0);
  assert.equal(CORE.daysLeft('2026-12-01T00:00:00Z', NOW), 0);
  assert.equal(CORE.daysLeft(null, NOW), null);
});
