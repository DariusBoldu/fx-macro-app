#!/usr/bin/env node
/* build-reviews.js — the US30 daily reviews (Darius, 2026-12-13).
 *
 *   node scripts/build-reviews.js
 *
 * Source of truth: one file per US trading day, reviews/YYYY-MM-DD.json, written
 * by the cloud analyst after the New York close (or by the one-off look-back),
 * plus reviews/lessons.json (the standing lessons every call must read) and
 * reviews/lookback.json (the look-back summary, 19 Nov - 11 Dec 2026).
 *
 * Writes reviews/index.json, the one file the app reads: the score card (from
 * the Worker's official scores carried in each review - never re-scored here),
 * the lessons, the look-back and every day newest first, plus `push`, which the
 * review-notify workflow turns into the "review ready" notification.
 * Problems print as WARNING lines (the analyst fixes them and rebuilds); a file
 * that is not valid JSON is an error and nothing is written. */
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'reviews');
const OUT = path.join(DIR, 'index.json');
const LEAN = ['BULLISH', 'BEARISH', 'RANGE'];
const CONV = ['high', 'medium', 'low'];
const RESULT = ['right', 'wrong', 'flat'];
const ERRORS = ['followed-london', 'sideways-on-move-day', 'europe-signal', 'counter-trend', 'event-risk',
  'missed-news', 'late-flip', 'ignored-check', 'noise', 'other'];
// an index level in the text (the US30 trades in the 40,000s-50,000s); moves in points are fine
const LEVEL = /\b[3-6]\d,\d{3}\b|\b[3-6]\d{4}\b/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/;
const DAY = { BULLISH: 'Up', BEARISH: 'Down', RANGE: 'Sideways' };

const CAL = path.join(DIR, 'calendar.json');
const thin = fs.existsSync(CAL) ? JSON.parse(fs.readFileSync(CAL, 'utf8')).thin : [];
const isThin = (d) => thin.some((t) => d >= t.from && d <= t.to);   // thin holiday trading
const UD = path.join(DIR, 'usd-days.json');
const usdDays = fs.existsSync(UD) ? JSON.parse(fs.readFileSync(UD, 'utf8')).days : {};   // days that pass Darius's rules
const warn = (m) => console.warn('WARNING: ' + m);
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const len = (v) => String(v == null ? '' : v).length;

function checkText(where, v, max, p) {
  if (!v || typeof v !== 'string') { p.push(where + ' is missing'); return; }
  if (v.length > max) p.push(`${where} is ${v.length} chars (max ${max})`);
  if (LEVEL.test(v)) p.push(`${where} quotes an index level - plain words only (moves in points are fine)`);
}

function validateDay(r, file) {
  const p = [];
  if (r.date + '.json' !== path.basename(file)) p.push('date does not match the file name');
  if (!['daily', 'lookback'].includes(r.kind)) p.push("kind must be 'daily' or 'lookback'");
  if (!ISO.test(String(r.writtenAt || ''))) p.push('writtenAt must be ISO 8601 UTC');
  checkText('summary', r.summary, 160, p);
  if (!r.day || !LEAN.includes(r.day.call)) p.push('day.call must be BULLISH|BEARISH|RANGE');
  checkText('day.what', r.day && r.day.what, 200, p);
  for (const k of ['london', 'ny']) {
    const s = r.sessions && r.sessions[k];
    if (!s) { p.push(`sessions.${k} is missing`); continue; }
    if (!LEAN.includes(s.call)) p.push(`sessions.${k}.call must be BULLISH|BEARISH|RANGE`);
    if (s.conviction != null && !CONV.includes(s.conviction)) p.push(`sessions.${k}.conviction must be high|medium|low`);
    if (!RESULT.includes(s.result)) p.push(`sessions.${k}.result must be right|wrong|flat (the Worker's score)`);
    if (typeof s.movePct !== 'number') p.push(`sessions.${k}.movePct must be the session move in % of the daily ATR`);
    checkText(`sessions.${k}.what`, s.what, 200, p);
    checkText(`sessions.${k}.why`, s.why, 420, p);
    if (s.result === 'wrong' && !ERRORS.includes(s.error)) p.push(`sessions.${k}.error must be one of ${ERRORS.join(', ')}`);
    if (s.result !== 'wrong' && s.error != null) p.push(`sessions.${k}.error must be null unless the call was wrong`);
  }
  if (!Array.isArray(r.drivers) || r.drivers.length < 2 || r.drivers.length > 5) p.push('drivers must be 2-5 plain sentences');
  (r.drivers || []).forEach((d, i) => checkText(`drivers[${i}]`, d, 140, p));
  checkText('learned', r.learned, 260, p);
  checkText('tomorrow', r.tomorrow, 220, p);
  if (r.lessons != null && !Array.isArray(r.lessons)) p.push('lessons must be a list of lesson ids');
  if (p.length) warn(`reviews/${path.basename(file)}: ${p.join('; ')}.`);
}

function validateLessons(L) {
  const p = [], ids = new Set();
  for (const l of L.lessons || []) {
    if (!/^L\d+$/.test(String(l.id)) || ids.has(l.id)) p.push(`bad or repeated id ${l.id}`);
    ids.add(l.id);
    if (!['active', 'watch', 'retired'].includes(l.status)) p.push(`${l.id}.status must be active|watch|retired`);
    checkText(`${l.id}.rule`, l.rule, 220, p);
    checkText(`${l.id}.why`, l.why, 300, p);
    if (!Array.isArray(l.cases) || !l.cases.length) p.push(`${l.id}.cases must list the sessions behind it`);
    // evidence rules (2026-12-26): holiday days teach nothing about normal days, and an
    // active rule was either tested on history or has at least 4 normal days behind it
    if (!['normal', 'holiday'].includes(l.scope)) p.push(`${l.id}.scope must be normal|holiday`);
    const t = l.test || {};
    if (!['supported', 'contradicted', 'not proven', 'not testable'].includes(t.result) || len(t.text) < 5 || len(t.text) > 140) p.push(`${l.id}.test must be { result: supported|contradicted|not proven|not testable, text (<= 140 chars) }`);
    if (l.status === 'active') {
      const thinCases = (l.cases || []).filter((c) => isThin(String(c).slice(0, 10)));
      if (l.scope === 'normal' && thinCases.length) p.push(`${l.id} is a normal-day lesson but counts holiday days: remove ${thinCases.join(', ')}`);
      if (['contradicted', 'not proven'].includes(t.result)) p.push(`${l.id} is active but its test says ${t.result}: retire it or move it to watch`);
      if (t.result === 'not testable' && (l.cases || []).length < 4) p.push(`${l.id} cannot be tested on history and has under 4 normal days behind it: keep it on watch`);
    }
  }
  const active = (L.lessons || []).filter((l) => l.status === 'active').length;
  const watch = (L.lessons || []).filter((l) => l.status === 'watch').length;
  if (active > 8) p.push(`${active} active lessons - keep at most 8, retire or merge the weakest`);
  if (watch > 8) p.push(`${watch} watch lessons - keep at most 8`);
  if (p.length) warn('reviews/lessons.json: ' + p.join('; ') + '.');
}

function tally(list) {
  const t = { right: 0, wrong: 0, flat: 0 };
  for (const x of list) t[x.result]++;
  t.calls = list.length;
  t.rate = t.right + t.wrong ? Math.round((100 * t.right) / (t.right + t.wrong)) : null;
  return t;
}

function main() {
  const files = fs.readdirSync(DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  const days = files.map((f) => {
    const r = readJson(path.join(DIR, f));
    validateDay(r, f);
    return r;
  });
  const unknown = days.filter((r) => !usdDays[r.date]).map((r) => r.date);
  if (unknown.length) warn(`reviews/usd-days.json: missing ${unknown.join(', ')} - run node scripts/us30-history.mjs add DATE`);
  const lessons = fs.existsSync(path.join(DIR, 'lessons.json')) ? readJson(path.join(DIR, 'lessons.json')) : { lessons: [] };
  validateLessons(lessons);
  const lookback = fs.existsSync(path.join(DIR, 'lookback.json')) ? readJson(path.join(DIR, 'lookback.json')) : null;

  // every session call, oldest first
  const calls = [];
  for (const r of days) {
    for (const k of ['london', 'ny']) {
      const s = r.sessions && r.sessions[k];
      if (s && RESULT.includes(s.result)) calls.push({ date: r.date, s: k, call: s.call, conviction: s.conviction || null, result: s.result, error: s.error || null });
    }
  }
  const by = (key) => {
    const o = {};
    for (const c of calls) (o[c[key] || 'none'] = o[c[key] || 'none'] || []).push(c);
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, tally(v)]));
  };
  const errors = {};
  for (const c of calls) if (c.error) errors[c.error] = (errors[c.error] || 0) + 1;
  const cut = lookback ? lookback.to : null;      // calls after the look-back are made with the lessons
  const normal = calls.filter((c) => !isThin(c.date)), holiday = calls.filter((c) => isThin(c.date));
  const stats = {
    all: tally(calls),
    london: tally(calls.filter((c) => c.s === 'london')),
    ny: tally(calls.filter((c) => c.s === 'ny')),
    last20: tally(normal.filter((c) => c.result !== 'flat').slice(-20)),      // the headline: normal days only
    byCall: by('call'),
    byConviction: by('conviction'),
    errors,
    beforeLessons: cut ? tally(calls.filter((c) => c.date <= cut)) : null,
    withLessons: cut ? tally(calls.filter((c) => c.date > cut)) : null,
    normal: { before: cut ? tally(normal.filter((c) => c.date <= cut)) : null, with: cut ? tally(normal.filter((c) => c.date > cut)) : null },
    holiday: tally(holiday),
    // Darius's days (no USD red folder, no USD bank holiday), normal days only
    mine: { all: tally(normal.filter((c) => (usdDays[c.date] || {}).trade === true)), with: cut ? tally(normal.filter((c) => c.date > cut && (usdDays[c.date] || {}).trade === true)) : null,
      other: tally(normal.filter((c) => (usdDays[c.date] || {}).trade === false)) },
    recent: calls.slice(-20).map((c) => ({ date: c.date, s: c.s, result: c.result, thin: isThin(c.date) || undefined })),
  };

  // the notification for whatever was written last (the workflow sends it once)
  const newest = days.slice().sort((a, b) => String(b.writtenAt).localeCompare(String(a.writtenAt)))[0];
  let push = null;
  if (newest && newest.kind === 'daily' && (!lookback || newest.writtenAt >= lookback.writtenAt)) {
    const mark = (s) => (s.result === 'right' ? '✓ right' : s.result === 'wrong' ? '✗ wrong' : '– flat');
    const dn = new Date(newest.date + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
    push = {
      id: 'day:' + newest.date + ':' + newest.writtenAt, at: newest.writtenAt,
      title: '📝 US30 day review · ' + dn,
      body: (`London ${mark(newest.sessions.london)} · New York ${mark(newest.sessions.ny)}. ${newest.learned}`).slice(0, 220),
    };
  } else if (lookback) {
    const t = stats.beforeLessons || stats.all;
    push = {
      id: 'lookback:' + lookback.writtenAt, at: lookback.writtenAt,
      title: '📝 US30 look-back is ready',
      body: (`${t.calls} calls reviewed, ${t.rate}% right so far. ${(lessons.lessons || []).filter((l) => l.status === 'active').length} lessons now guide every call.`).slice(0, 220),
    };
  }

  const out = {
    updatedAt: new Date().toISOString(),
    stats,
    lessons: lessons.lessons || [],
    lookback,
    days: days.slice().reverse().map((r) => ({ ...r, thin: isThin(r.date) || undefined, usd: usdDays[r.date] })),
    thin,
    push,
  };
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1) + '\n');
  const a = stats.all;
  console.log(`Wrote ${path.relative(process.cwd(), OUT)}`);
  console.log(`  days        : ${days.length} (${days.length ? days[0].date + ' to ' + days[days.length - 1].date : '-'})`);
  console.log(`  calls       : ${a.calls} - ${a.right} right, ${a.wrong} wrong, ${a.flat} flat (${a.rate}%)`);
  const nw = stats.normal.with;
  console.log(`  normal days : last 20 ${stats.last20.rate}%   with lessons: ${nw && nw.calls ? nw.rate + '% of ' + (nw.right + nw.wrong) + ' decided' : 'no calls yet'}`);
  console.log(`  his days    : ${stats.mine.all.rate}% of ${stats.mine.all.right + stats.mine.all.wrong} decided, USD red-folder days ${stats.mine.other.rate}% of ${stats.mine.other.right + stats.mine.other.wrong}`);
  console.log(`  holiday days: ${stats.holiday.rate}% of ${stats.holiday.right + stats.holiday.wrong} decided (kept apart)`);
  console.log(`  push        : ${push ? push.title : 'none'}`);
}

try { main(); } catch (e) { console.error('ERROR: ' + (e && e.message || e)); process.exit(1); }
