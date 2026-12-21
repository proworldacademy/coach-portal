/* CLIENTS WAITING: the families who wrote to the academy and have not heard from a person (owners' call of Dec 21, 2026, Antonio and
   Lorenzo with Gonzalo; project page claude/app-prompt-dec21.md, parts 1 and 2).

   The list is Olivia's, not ours: the concierge keeps it and answers `GET /api/waiting` with the roster key in a header (the same key
   the roster feed uses, settings/notify.rosterKey; never in a page address, never sent to a page). This file reads it, tidies it for
   the owners' Dashboard, and, when an owner has set the two numbers, tells the owners once per family per wait.

   The reminders to Gonzalo are Olivia's and Pipedrive's (30 minutes for a new lead, 4 hours for a current client on Dec 21); the two
   numbers come with every answer (`rules`) and are shown from there, never typed here.

   THE OWNERS' ALERT (part 2). settings/waitingAlert { newLeadMinutes, currentClientMinutes }, set by an owner on the card; 0 or empty
   is off, and both are off until Antonio gives the numbers. A number must be later than Gonzalo's reminder for that kind. One
   notification in the app (a Locker Room direct message and the phone's push) per family per wait: the wait is the family and the
   moment it started, kept in waitingAlerts/<hash>. Never a text, never an e-mail (Antonio, Dec 21, 11:37 AM). When more than five
   families cross the line in one look (the first evening it is switched on), the owners get one line with the count, not one each.
   Nothing here writes to Pipedrive, to Olivia or to a family. */
'use strict';
const crypto = require('crypto');
const S = require('./stripe');
const NOTIFY = require('./notify');

const URL_DEFAULT = 'https://proworld-concierge.vercel.app/api/waiting';
const KEEP_MS = 60 * 1000; const MAX = 200; const MANY = 5;
let fetchImpl = (...a) => fetch(...a); let cache = { at: 0, data: null };
const clip = (s, n) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const mins = (v) => { const n = Math.round(Number(v)); return n > 0 && n < 100000 ? n : 0; };
/* a link is shown only when it is a Pipedrive address */
const pipedrive = (u) => { try { const x = new URL(String(u || '')); return x.protocol === 'https:' && /(^|\.)pipedrive\.com$/i.test(x.hostname) ? x.href : ''; } catch (e) { return ''; } };
const kindOf = (k) => /current/i.test(String(k || '')) ? 'current client' : 'new lead';

function tidy(j, now) {
  const rules = { newLeadMinutes: mins(j && j.rules && j.rules.newLeadMinutes), currentClientMinutes: mins(j && j.rules && j.rules.currentClientMinutes) };
  const list = (Array.isArray(j && j.waiting) ? j.waiting : []).slice(0, MAX).map((w) => { const since = Date.parse(w.since) || Number(w.since) || 0; const kind = kindOf(w.kind);
    const waited = since ? Math.max(0, Math.round((now - since) / 60000)) : mins(w.minutesWaiting);
    return { name: clip(w.name, 80) || 'No name yet', channel: clip(w.channel, 20), contact: clip(w.contact, 80), since, minutes: waited, asked: clip(w.asked, 300), why: clip(w.why, 160), kind,
      reminderAfter: mins(w.reminderAfterMinutes) || (kind === 'current client' ? rules.currentClientMinutes : rules.newLeadMinutes), overdue: w.overdue === true, url: pipedrive(w.url) }; })
    .sort((a, b) => b.minutes - a.minutes);
  return { ok: true, at: now, readAt: Date.parse(j && j.at) || now, rules, count: list.length, waiting: list };
}

/* the list as Olivia has it now; kept a minute */
async function read(db, opts) {
  opts = opts || {}; const now = opts.now || Date.now();
  if (!opts.fresh && cache.data && now - cache.at < KEEP_MS) return cache.data;
  const s = await NOTIFY.settings(db, true); const key = String(s.rosterKey || '');
  if (key.length < 16) throw S.err(503, 'feed_off', 'The roster key is not on file yet (Admin, Players and billing, Notifications), so the list cannot be read.');
  let r; try { r = await fetchImpl(process.env.WAITING_URL || URL_DEFAULT, { method: 'GET', headers: { 'X-Roster-Key': key, accept: 'application/json' }, signal: AbortSignal.timeout ? AbortSignal.timeout(12000) : undefined }); }
  catch (e) { throw S.err(502, 'olivia', 'Olivia did not answer in time. Try again in a minute.'); }
  let j = null; try { j = await r.json(); } catch (e) { j = null; }
  if (!r.ok || !j || j.ok === false) throw S.err(502, 'olivia', r.status === 401 || r.status === 403 ? 'Olivia did not accept the roster key.' : 'Olivia\'s list could not be read (' + r.status + ').');
  const out = tidy(j, now); cache = { at: now, data: out }; return out;
}

/* the owners' two numbers */
async function settings(db) { let d = {}; try { const x = await db.doc('settings/waitingAlert').get(); d = x.exists ? (x.data() || {}) : {}; } catch (e) { d = {}; } return { newLeadMinutes: mins(d.newLeadMinutes), currentClientMinutes: mins(d.currentClientMinutes), by: d.by || '', at: d.at || 0 }; }
async function save(db, who, body) {
  if (!who || !who.owner) throw S.err(403, 'owner', 'Owners only.');
  const n = mins(body && body.newLeadMinutes), c = mins(body && body.currentClientMinutes);
  let rules = { newLeadMinutes: 0, currentClientMinutes: 0 }; try { rules = (await read(db)).rules; } catch (e) { /* checked against what we know */ }
  if (n && rules.newLeadMinutes && n <= rules.newLeadMinutes) throw S.err(400, 'early', `For a new lead the owners' alert has to come after Gonzalo's reminder (${rules.newLeadMinutes} minutes).`);
  if (c && rules.currentClientMinutes && c <= rules.currentClientMinutes) throw S.err(400, 'early', `For a current client the owners' alert has to come after Gonzalo's reminder (${rules.currentClientMinutes} minutes).`);
  await db.doc('settings/waitingAlert').set({ newLeadMinutes: n, currentClientMinutes: c, by: who.email || '', at: Date.now() }, { merge: true });
  return settings(db);
}

const waitKey = (w) => crypto.createHash('sha256').update(String(w.contact || w.name) + '|' + String(w.since)).digest('hex').slice(0, 24);
const long = (m) => m < 60 ? m + ' min' : m < 1440 ? Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '') : Math.floor(m / 1440) + ' day' + (m >= 2880 ? 's' : '') + (Math.floor((m % 1440) / 60) ? ' ' + Math.floor((m % 1440) / 60) + ' h' : '');

/* the look every few minutes: who crossed the owners' line and was not told about yet. deps: { now, tell(text, title) } */
async function alert(db, deps) {
  deps = deps || {}; const now = deps.now || Date.now(); const st = await settings(db); const out = { on: !!(st.newLeadMinutes || st.currentClientMinutes), waiting: 0, past: 0, told: 0 };
  if (!out.on) return out;
  const list = (await read(db, { now, fresh: true })).waiting; out.waiting = list.length; const fresh = [];
  for (const w of list) { const line = w.kind === 'current client' ? st.currentClientMinutes : st.newLeadMinutes; if (!line || w.minutes < line) continue; out.past++;
    const ref = db.doc('waitingAlerts/' + waitKey(w)); const had = await ref.get(); if (had.exists) continue; fresh.push({ w, ref }); }
  if (!fresh.length) return out;
  for (const f of fresh) await f.ref.set({ at: now, kind: f.w.kind, since: f.w.since, minutes: f.w.minutes });       // marked first: a notice is never sent twice
  const one = (w) => `${w.name} (${w.kind}${w.channel ? ', ' + w.channel : ''}) has waited ${long(w.minutes)} for a person.${w.asked ? ' Asked: "' + clip(w.asked, 120) + '"' : ''}`;
  try {
    if (fresh.length > MANY) { if (deps.tell) await deps.tell(`Clients waiting: ${fresh.length} families have waited past your line. The longest: ${one(fresh[0].w)} Open the Dashboard.`, 'Clients waiting'); out.told = 1; }
    else for (const f of fresh) { if (deps.tell) await deps.tell('Clients waiting: ' + one(f.w) + ' Open the Dashboard.', 'A family is waiting'); out.told++; }
  } catch (e) { console.error('waiting alert: owners not told', e.message); }
  return out;
}

/* what the Dashboard card shows */
async function view(db, opts) { const st = await settings(db); const r = await read(db, opts); return Object.assign({}, r, { alert: st }); }

module.exports = { read, view, settings, save, alert, tidy, long, pipedrive, _useFetch: (f) => { fetchImpl = f; }, _reset: () => { cache = { at: 0, data: null }; } };
