// Stand-ins for the Google services that webapp/Code.gs uses, so the server code runs in Node.
// Each call to load() gives a fresh "account": its own spreadsheet, properties, triggers and outbox.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..');

function a1(range) {
  // "Tab!A2:B" -> {tab, c0, r0, c1, r1}; open-ended rows/columns are Infinity
  const [tab, ref = 'A1:ZZ'] = range.split('!');
  const [from, to = ref] = ref.split(':');
  const parse = (x) => {
    const m = /^([A-Z]*)(\d*)$/.exec(x);
    const col = m[1] ? m[1].split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : 0;
    return { col, row: m[2] ? Number(m[2]) - 1 : null };
  };
  const f = parse(from), t = parse(to);
  return { tab, c0: f.col, r0: f.row ?? 0, c1: /^[A-Z]+/.test(to) ? t.col : Infinity, r1: t.row ?? Infinity };
}

// the real API refuses a cell over 50,000 characters
function checkCells(rows) {
  rows.forEach((r) => r.forEach((v) => { if (String(v).length > 50000) throw new Error('Your input contains more than the maximum of 50000 characters in a single cell.'); }));
}

function makeSheets(state) {
  const book = (id) => {
    if (!state.books[id]) { const e = new Error('Requested entity was not found.'); throw e; }
    return state.books[id];
  };
  const grid = (id, tab) => { const b = book(id); if (!b[tab]) throw new Error('Unable to parse range: ' + tab); return b[tab]; };
  // the real grid has a row count: a new tab has 1,000 rows, writes past the end add rows, and a clear past it is refused
  const rows = (id, tab) => (state.gridRows[id + '!' + tab] = state.gridRows[id + '!' + tab] || 1000);
  const grow = (id, tab, n) => { state.gridRows[id + '!' + tab] = Math.max(rows(id, tab), n); };
  return {
    Spreadsheets: {
      create(body) {
        const id = 'sheet' + (++state.created);
        state.books[id] = {};
        body.sheets.forEach((s) => { state.books[id][s.properties.title] = []; });
        return { spreadsheetId: id, sheets: body.sheets.map((s, i) => ({ properties: { title: s.properties.title, sheetId: 100 + i } })) };
      },
      batchUpdate(body, id) { book(id); state.batchUpdates.push(body); return {}; },
      Values: {
        get(id, range) {
          const r = a1(range), g = grid(id, r.tab), rows = [];
          for (let i = r.r0; i < g.length && i <= r.r1; i++) {
            const row = (g[i] || []).slice(r.c0, r.c1 === Infinity ? undefined : r.c1 + 1).map((v) => (v == null ? '' : String(v)));
            while (row.length && row[row.length - 1] === '') row.pop();
            rows.push(row);
          }
          while (rows.length && !rows[rows.length - 1].length) rows.pop();
          return rows.length ? { values: rows } : {};
        },
        update(body, id, range) {
          checkCells(body.values);
          const r = a1(range), g = grid(id, r.tab);
          body.values.forEach((vals, i) => {
            const row = (g[r.r0 + i] = g[r.r0 + i] || []);
            vals.forEach((v, j) => { row[r.c0 + j] = v; });
          });
          grow(id, r.tab, r.r0 + body.values.length);
        },
        append(body, id, range) {
          checkCells(body.values);
          const g = grid(id, a1(range).tab);
          body.values.forEach((vals) => g.push(vals.slice()));
          grow(id, a1(range).tab, g.length);
        },
        clear(body, id, range) {
          const r = a1(range), g = grid(id, r.tab);
          if (r.r0 >= rows(id, r.tab)) throw new Error('API call to sheets.spreadsheets.values.clear failed with error: Range (' + range + ') exceeds grid limits. Max rows: ' + rows(id, r.tab));
          for (let i = r.r0; i < g.length && i <= r.r1; i++) if (g[i]) g[i] = g[i].map((v, j) => (j >= r.c0 && j <= r.c1 ? '' : v));
        },
      },
    },
  };
}

function props(map) {
  return {
    getProperty: (k) => (k in map ? map[k] : null),
    setProperty: (k, v) => { map[k] = String(v); },
    deleteProperty: (k) => { delete map[k]; },
  };
}

function load({ feed, gemini, cohere, geminiMs = 4000, email = 'tenders@acme-learning.example' } = {}) {
  const state = { books: {}, created: 0, user: {}, script: {}, triggers: [], mail: [], fetches: [], reads: [], batchUpdates: [], sleeps: 0, locked: false, clock: 0, cache: {}, gridRows: {} };
  const Response = (code, text) => ({ getResponseCode: () => code, getContentText: () => text });
  class FakeDate extends Date {
    constructor(...a) { super(...(a.length ? a : [FakeDate.now()])); }
    static now() { return Date.UTC(2026, 11, 23, 2, 5) + state.clock; }   // 08:05 Dhaka, 23 Dec 2026
  }
  const ctx = {
    console, JSON, Date: FakeDate,
    Sheets: (() => { const sh = makeSheets(state); const get = sh.Spreadsheets.Values.get;
      sh.Spreadsheets.Values.get = (id, range) => { state.reads.push(range); return get(id, range); }; return sh; })(),
    PropertiesService: { getUserProperties: () => props(state.user), getScriptProperties: () => props(state.script) },
    Session: { getActiveUser: () => ({ getEmail: () => email }) },
    MailApp: { sendEmail: (m) => {
      // Gmail refuses a message body over about 200 KB
      if (Buffer.byteLength(m.htmlBody || '') > 200 * 1024) throw new Error('Argument too large: htmlBody');
      state.mail.push(m);
    } },
    Utilities: { sleep: (ms) => { state.sleeps++; state.clock += ms; }, newBlob: (t) => ({ getBytes: () => [...Buffer.from(String(t), 'utf8')] }) },
    CacheService: { getUserCache: () => ({ get: (k) => (k in state.cache ? state.cache[k] : null), put: (k, v) => { state.cache[k] = String(v); } }) },
    LockService: { getUserLock: () => ({ tryLock: () => (state.locked ? false : (state.locked = true)), releaseLock: () => { state.locked = false; } }) },
    UrlFetchApp: {
      fetch(url, opts) {
        state.fetches.push({ url, headers: (opts && opts.headers) || {} });
        if (state.offline) throw new Error('DNS error: ' + url);
        if (url.includes('notices.json')) return feed ? Response(200, JSON.stringify(feed)) : Response(404, '');
        if (url.includes('generativelanguage')) {
          state.clock += geminiMs;
          const prompt = JSON.parse(opts.payload).contents[0].parts[0].text;
          return gemini ? gemini(prompt) : Response(500, '');
        }
        if (url.includes('api.cohere.com')) {
          state.clock += geminiMs;
          const prompt = JSON.parse(opts.payload).messages[0].content;
          return cohere ? cohere(prompt) : Response(500, '');
        }
        throw new Error('unexpected fetch ' + url);
      },
    },
    ScriptApp: {
      getProjectTriggers: () => state.triggers.map((t) => ({ getHandlerFunction: () => t.fn, t })),
      deleteTrigger: (x) => { state.triggers = state.triggers.filter((t) => t !== x.t); },
      newTrigger: (fn) => {
        const t = { fn };
        const b = { timeBased: () => b, everyDays: (n) => ((t.days = n), b), atHour: (h) => ((t.hour = h), b), nearMinute: () => b,
                    inTimezone: (z) => ((t.tz = z), b), create: () => { state.triggers.push(t); return t; } };
        return b;
      },
    },
    HtmlService: { createHtmlOutputFromFile: (f) => { const o = { file: f, setTitle: () => o, addMetaTag: () => o }; return o; } },
  };
  vm.createContext(ctx);
  for (const f of ['webapp/Core.gs', 'webapp/Code.gs']) vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  ctx.state = state;
  ctx.Response = Response;
  return ctx;
}

module.exports = { load };
