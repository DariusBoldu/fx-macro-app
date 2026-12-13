#!/usr/bin/env node
/* us30-calls.mjs — every published version of one day's US30 call, for the
 * daily review (Darius, 2026-12-13).
 *
 *   node scripts/us30-calls.mjs 2026-12-14
 *
 * Walks the git history of data.json and prints, oldest first, each distinct
 * us30 block published for that date: when it went out, its stage (08:00 call,
 * London update, midday, NY update, NY check), the day and session calls with
 * their notes and checks, and the drivers. A shallow clone is deepened first so
 * the whole day is visible. Output is JSON. */
import { execFileSync } from 'node:child_process';

const date = process.argv[2];
if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
  console.error('usage: node scripts/us30-calls.mjs YYYY-MM-DD');
  process.exit(2);
}
const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

try {
  if (git('rev-parse', '--is-shallow-repository').trim() === 'true') {
    const since = new Date(Date.parse(date + 'T00:00:00Z') - 3 * 86400000).toISOString().slice(0, 10);
    git('fetch', '-q', '--shallow-since=' + since, 'origin', 'main');
  }
} catch (e) { /* work with whatever history there is */ }

const since = new Date(Date.parse(date + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
const until = new Date(Date.parse(date + 'T00:00:00Z') + 2 * 86400000).toISOString().slice(0, 10);
const log = git('log', '--reverse', '--format=%H|%cI|%s', '--since=' + since, '--until=' + until, '--', 'data.json')
  .trim().split('\n').filter(Boolean);

const versions = [];
for (const line of log) {
  const [hash, when, ...msg] = line.split('|');
  let D;
  try { D = JSON.parse(git('show', hash + ':data.json')); } catch (e) { continue; }
  const u = D.us30;
  if (!u || u.date !== date) continue;
  if (versions.length && versions[versions.length - 1].updatedAt === u.updatedAt) continue;   // same block
  const S = u.sessions || {};
  const sess = (x) => (x ? { lean: x.lean, conviction: x.conviction, note: x.note || x.plan || null, check: x.check || null } : null);
  versions.push({
    commit: hash.slice(0, 7), publishedAt: when, message: msg.join('|'), stage: u.stage, updatedAt: u.updatedAt,
    day: { bias: u.bias, conviction: u.conviction, headline: u.headline },
    london: sess(S.london), ny: sess(S.ny), drivers: u.drivers || [], applied: u.applied || [],
  });
}
console.log(JSON.stringify({ date, versions }, null, 1));
if (!versions.length) console.error(`No published us30 block for ${date} in the history.`);
