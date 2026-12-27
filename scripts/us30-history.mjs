#!/usr/bin/env node
/* us30-history.mjs — test a US30 lesson on history before trusting it (2026-12-26).
 *
 * Why: on 2026-12-13 "New York often reverses a big London move" became a rule
 * from 4 of 6 days. On the 222 earlier trading days of 2026 it was right 42% of
 * the time. A handful of recent days, holiday days above all, is not evidence.
 *
 *   node scripts/us30-history.mjs facts
 *       base rates on normal days and on thin holiday days. Quote these; never
 *       count days by hand.
 *   node scripts/us30-history.mjs test <london|ny> "<when>" "<call>"
 *       how a rule would have scored, with the Worker's scoring. <when> picks the
 *       days, <call> is the direction: >0 up, <0 down, 0 sideways. Numbers are %
 *       of the day's ATR. Known before London: overnight, overnightRange,
 *       prevLondon, prevNy, weekday (1-5). Before New York also: london,
 *       londonRange, londonAt14. Functions: abs, sign.
 *         test ny     "abs(london)>=24"    "-sign(london)"
 *         test london "abs(overnight)<15"  "0"
 *   node scripts/us30-history.mjs add YYYY-MM-DD
 *       append a finished day from the Worker (the daily review runs this). */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'reviews');
const FILE = path.join(DIR, 'market-history.json');
const H = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const thin = JSON.parse(fs.readFileSync(path.join(DIR, 'calendar.json'), 'utf8')).thin;
const isThin = (d) => thin.some((t) => d >= t.from && d <= t.to);
const days = H.rows.map((r) => Object.fromEntries(H.columns.map((c, i) => [c, r[i]])));
days.forEach((d, i) => {
  d.thin = isThin(d.date);
  d.weekday = new Date(d.date + 'T12:00:00Z').getUTCDay();
  d.prevLondon = i ? days[i - 1].london : null;
  d.prevNy = i ? days[i - 1].ny : null;
});
const pct = (a, b) => (b ? Math.round((100 * a) / b) : null);
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

/* The Worker's rule: sideways is right inside 15% of ATR; a direction is right
 * from 10% its way, wrong from 10% against, flat (not counted) in between. */
function score(call, move) {
  if (call === 0) return Math.abs(move) < 15 ? 'right' : 'wrong';
  const m = move * Math.sign(call);
  return m >= 10 ? 'right' : m <= -10 ? 'wrong' : 'flat';
}
function tally(list) {
  const t = { right: 0, wrong: 0, flat: 0 };
  list.forEach((x) => t[x]++);
  const n = t.right + t.wrong;
  return { ...t, decided: n, rate: pct(t.right, n), margin: n ? Math.round(98 / Math.sqrt(n)) : null };
}

const [cmd, ...a] = process.argv.slice(2);
if (cmd === 'facts') {
  for (const [name, g] of [['NORMAL DAYS', days.filter((d) => !d.thin)], ['THIN HOLIDAY DAYS (keep apart)', days.filter((d) => d.thin)]]) {
    console.log(`${name}: ${g.length} days, ${g[0].date} to ${g[g.length - 1].date}`);
    for (const s of ['london', 'ny']) {
      const up = tally(g.map((d) => score(1, d[s]))), sw = tally(g.map((d) => score(0, d[s])));
      console.log(`  ${s.padEnd(6)} always sideways ${sw.rate}% right | always up ${up.rate}%, always down ${100 - up.rate}% | typical move ${med(g.map((d) => Math.abs(d[s])))}%, range ${med(g.map((d) => d[s + 'Range']))}% of ATR`);
    }
  }
} else if (cmd === 'test') {
  const [session, when, call] = a;
  if (!['london', 'ny'].includes(session) || !when || call == null) { console.error('usage: test <london|ny> "<when>" "<call>"'); process.exit(2); }
  const vars = ['overnight', 'overnightRange', 'prevLondon', 'prevNy', 'weekday'].concat(session === 'ny' ? ['london', 'londonRange', 'londonAt14'] : []);
  const fn = (e) => new Function('abs', 'sign', ...vars, `"use strict"; return (${e});`);   // only what was known at the call
  const W = fn(when), C = fn(call), args = (d) => [Math.abs, Math.sign, ...vars.map((v) => d[v])];
  const run = (g) => tally(g.filter((d) => W(...args(d))).map((d) => score(Math.sign(C(...args(d))), d[session])));
  const normal = days.filter((d) => !d.thin), half = Math.floor(normal.length / 2);
  const all = run(normal), h1 = run(normal.slice(0, half)), h2 = run(normal.slice(half));
  const line = (n, t) => console.log(`  ${n.padEnd(13)} ${t.right} right, ${t.wrong} wrong, ${t.flat} flat = ${t.rate}% of ${t.decided} decided (+/-${t.margin})`);
  console.log(`${session}: when ${when} call ${call}`);
  line('normal days', all); line('first half', h1); line('second half', h2);
  const v = all.decided < 30 ? 'TOO FEW DAYS to say'
    : all.rate - all.margin >= 50 && h1.rate >= 50 && h2.rate >= 50 ? 'SUPPORTED'
      : all.rate <= 45 ? 'CONTRADICTED - do not use this rule'
        : 'NOT PROVEN - no better than a coin toss within the margin';
  console.log('  verdict: ' + v);
} else if (cmd === 'add') {
  const date = a[0];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) { console.error('usage: add YYYY-MM-DD'); process.exit(2); }
  const D = JSON.parse(execFileSync('curl', ['-sS', '-m', '40', 'https://fx-macro-proxy.dariusboldu2014.workers.dev/us30/day?date=' + date], { encoding: 'utf8', maxBuffer: 8e6 }));
  const atr = D.record && D.record.atr, R = D.ranges;
  if (!atr || !R || !R.asia || !R.london || !R.ny || R.ny.c == null) { console.error(`ERROR: ${date} is not complete yet (${D.candleError || 'missing ranges'})`); process.exit(1); }
  const p = (x) => Math.round((100 * x) / atr), at14 = (D.hourly || []).find((h) => h.t === '13:00');   // candle 13:00-14:00 Bucharest
  const row = [date, Math.round(atr), p(R.asia.c - R.asia.o), p(R.asia.h - R.asia.l), p(R.london.c - R.london.o), p(R.london.h - R.london.l),
    at14 ? p(at14.c - R.london.o) : null, p(R.ny.c - R.ny.o), p(R.ny.h - R.ny.l)];
  const rows = H.rows.filter((r) => r[0] !== date).concat([row]).sort((x, y) => x[0].localeCompare(y[0]));
  fs.writeFileSync(FILE, `{\n "note": ${JSON.stringify(H.note)},\n "columns": ${JSON.stringify(H.columns)},\n "rows": [\n${rows.map((r) => '  ' + JSON.stringify(r)).join(',\n')}\n ]\n}\n`);
  // does the day pass Darius's rules (no USD red folder, no USD bank holiday)?
  const UF = path.join(DIR, 'usd-days.json'), U = JSON.parse(fs.readFileSync(UF, 'utf8'));
  if (D.usd) U.days[date] = { trade: D.usd.trade, why: D.usd.why.map((w) => w.title) };
  if (U.days[date]) {
    const keys = Object.keys(U.days).sort();
    fs.writeFileSync(UF, `{\n "note": ${JSON.stringify(U.note)},\n "days": {\n${keys.map((k) => `  "${k}": ${JSON.stringify(U.days[k])}`).join(',\n')}\n }\n}\n`);
    console.log(`Darius's rules: ${U.days[date].trade ? 'trading day' : 'no trade - ' + U.days[date].why.join(', ')}`);
  } else console.log("WARNING: ForexFactory did not cover this date - add it to reviews/usd-days.json by hand from the day's USD red folders");
  console.log(`${date} ${isThin(date) ? '(thin holiday day)' : ''} ${JSON.stringify(row)} - ${rows.length} days`);
} else { console.error('usage: facts | test <london|ny> "<when>" "<call>" | add YYYY-MM-DD'); process.exit(2); }
