/* CLIENTS WAITING: the families who wrote to the academy and have not heard from a person (owners' call of Dec 21, 2026, Antonio and
   Lorenzo with Gonzalo; project page claude/app-prompt-dec21.md, parts 1 and 2).

   The list is Olivia's, not ours: the concierge keeps it and answers `GET /api/waiting` with the roster key in a header (the same key
   the roster feed uses, settings/notify.rosterKey; never in a page address, never sent to a page). This file reads it, tidies it for
   the owners' Dashboard, and, when an owner has set the two numbers, tells the owners once per family per wait.

   The reminders to Gonzalo are Olivia's and Pipedrive's (30 minutes for a new lead, 4 hours for a current client on Dec 21); the two
   numbers come with every answer (`rules`) and are shown from there, never typed here.

   THE 5 PM LIST (owners, Dec 21 and 22, 2026): one notification a day to the owners, at 5:00 PM, with the families who wrote today and
   still wait for a person: the same families as Gonzalo's own 5 PM list. On unless an owner switches it off.

   THE ALERT PER FAMILY. An owner's switch, off until pressed. The numbers are never typed: they are the ones that come with the list
   (`rules`: 30 minutes for a new lead, 4 hours for a current client), and like Gonzalo's they count only between 7 AM and 8 PM, seven
   days, not on a major holiday. One notice per family per wait (waitingAlerts/<hash>). When more than five families cross the line in
   one look, one line with the count. Both are in the app only, once each: never a text, never an e-mail (Antonio, Dec 21, 11:37 AM).
   Nothing here writes to Pipedrive, to Olivia or to a family. */
'use strict';
const crypto = require('crypto');
const S = require('./stripe');
const NOTIFY = require('./notify');
const CAL = require('./calendar');

const URL_DEFAULT = 'https://proworld-concierge.vercel.app/api/waiting';
const KEEP_MS = 60 * 1000; const MAX = 200; const MANY = 5;
let fetchImpl = (...a) => fetch(...a); let cache = { at: 0, data: null };
const clip = (s, n) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const mins = (v) => { const n = Math.round(Number(v)); return n > 0 && n < 100000 ? n : 0; };
/* a link is shown only when it is a Pipedrive address */
const pipedrive = (u) => { try { const x = new URL(String(u || '')); return x.protocol === 'https:' && /(^|\.)pipedrive\.com$/i.test(x.hostname) ? x.href : ''; } catch (e) { return ''; } };
/* Gonzalo's window, counted as Olivia counts it (concierge lib/watch.js): 7 AM to 8 PM in Delray Beach, seven days, no major holidays */
const OPEN = 7, CLOSE = 20, DAYMS = 864e5;
const etDay = (ms) => CAL.todayET(new Date(ms));
function holiday(day) { const [, m, d] = day.split('-').map(Number); const w = CAL.dow(day); const md = day.slice(5);
  return ['01-01', '07-04', '12-25'].includes(md) || (m === 5 && w === 1 && d >= 25) || (m === 9 && w === 1 && d <= 7) || (m === 11 && w === 4 && d >= 22 && d <= 28); }
function wall(day, h) { const guess = Date.parse(`${day}T${String(h).padStart(2, '0')}:00:00Z`); const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: CAL.TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
  return guess + (guess - Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`)); }
function counted(from, to) { if (!(from > 0) || to <= from) return 0; from = Math.max(from, to - 30 * DAYMS); let ms = 0; const last = etDay(to);
  for (let d = etDay(from); d <= last; d = CAL.addDays(d, 1)) if (!holiday(d)) ms += Math.max(0, Math.min(to, wall(d, CLOSE)) - Math.max(from, wall(d, OPEN)));
  return Math.floor(ms / 60000); }
const inWindow = (ms) => { const d = etDay(ms); return !holiday(d) && ms >= wall(d, OPEN) && ms < wall(d, CLOSE); };
const kindOf = (k) => /current/i.test(String(k || '')) ? 'current client' : 'new lead';

function tidy(j, now) {
  const rules = { newLeadMinutes: mins(j && j.rules && j.rules.newLeadMinutes), currentClientMinutes: mins(j && j.rules && j.rules.currentClientMinutes) };
  const list = (Array.isArray(j && j.waiting) ? j.waiting : []).slice(0, MAX).map((w) => { const since = Date.parse(w.since) || Number(w.since) || 0; const kind = kindOf(w.kind);
    const waited = since ? Math.max(0, Math.round((now - since) / 60000)) : mins(w.minutesWaiting);
    return { name: clip(w.name, 80) || 'No name yet', channel: clip(w.channel, 20), contact: clip(w.contact, 80), since, minutes: waited, counted: since ? counted(since, now) : waited, asked: clip(w.asked, 300), why: clip(w.why, 160), kind,
      reminderAfter: mins(w.reminderAfterMinutes) || (kind === 'current client' ? rules.currentClientMinutes : rules.newLeadMinutes), overdue: w.overdue === true, url: pipedrive(w.url) }; })
    .sort((a, b) => b.minutes - a.minutes);
  const leaving = (Array.isArray(j && j.leaving) ? j.leaving : []).slice(0, 60).map((x) => ({ id: clip(x && x.id, 80), at: Date.parse(x && x.at) || Number(x && x.at) || 0, parent: clip(x && x.parent, 80), player: clip(x && x.player, 80), said: clip(x && x.said, 400) }));   // who wants to pause or leave: lib/leaving.js
  return { ok: true, at: now, readAt: Date.parse(j && j.at) || now, rules, count: list.length, waiting: list, leaving };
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

/* the owners' two switches */
async function settings(db) { let d = {}; try { const x = await db.doc('settings/waitingAlert').get(); d = x.exists ? (x.data() || {}) : {}; } catch (e) { d = {}; } return { list: d.list !== false, perFamily: d.perFamily === true, lastList: d.lastList || '', by: d.by || '', at: d.at || 0 }; }
async function save(db, who, body) {
  if (!who || !who.owner) throw S.err(403, 'owner', 'Owners only.');
  const p = {}; for (const k of ['list', 'perFamily']) if (body && typeof body[k] === 'boolean') p[k] = body[k];
  if (!Object.keys(p).length) throw S.err(400, 'what', 'Nothing to change.');
  await db.doc('settings/waitingAlert').set(Object.assign(p, { by: who.email || '', at: Date.now() }), { merge: true });
  return settings(db);
}

const waitKey = (w) => crypto.createHash('sha256').update(String(w.contact || w.name) + '|' + String(w.since)).digest('hex').slice(0, 24);
const long = (m) => m < 60 ? m + ' min' : m < 1440 ? Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '') : Math.floor(m / 1440) + ' day' + (m >= 2880 ? 's' : '') + (Math.floor((m % 1440) / 60) ? ' ' + Math.floor((m % 1440) / 60) + ' h' : '');

/* the look every few minutes: who crossed the owners' line and was not told about yet. deps: { now, tell(text, title) } */
async function alert(db, deps) {
  deps = deps || {}; const now = deps.now || Date.now(); const st = await settings(db); const out = { on: st.perFamily, waiting: 0, past: 0, told: 0 };
  if (!out.on || !inWindow(now)) return out;
  const list = (await read(db, { now, fresh: true })).waiting; out.waiting = list.length; const fresh = [];
  for (const w of list) { const line = w.reminderAfter; if (!line || w.counted < line) continue; out.past++;
    const ref = db.doc('waitingAlerts/' + waitKey(w)); const had = await ref.get(); if (had.exists) continue; fresh.push({ w, ref }); }
  if (!fresh.length) return out;
  for (const f of fresh) await f.ref.set({ at: now, kind: f.w.kind, since: f.w.since, minutes: f.w.minutes });       // marked first: a notice is never sent twice
  const one = (w) => `${w.name} (${w.kind}${w.channel ? ', ' + w.channel : ''}) has waited ${long(w.minutes)} for a person.${w.asked ? ' Asked: "' + clip(w.asked, 120) + '"' : ''}`;
  try {
    if (fresh.length > MANY) { if (deps.tell) await deps.tell(`Clients waiting: ${fresh.length} families have waited too long. The longest: ${one(fresh[0].w)} Open the Dashboard.`, 'Clients waiting'); out.told = 1; }
    else for (const f of fresh) { if (deps.tell) await deps.tell('Clients waiting: ' + one(f.w) + ' Open the Dashboard.', 'A family is waiting'); out.told++; }
  } catch (e) { console.error('waiting alert: owners not told', e.message); }
  return out;
}

/* 5:00 PM, once a day: the families who wrote today and still wait. Nobody waiting: nothing is sent. */
async function daily(db, deps) {
  deps = deps || {}; const now = deps.now || Date.now(); const today = etDay(now); const st = await settings(db);
  if (!st.list) return { on: false, sent: false }; if (st.lastList === today) return { on: true, sent: false, why: 'already today' };
  const all = (await read(db, { now, fresh: true })).waiting; const list = all.filter((w) => w.since && etDay(w.since) === today); const older = all.length - list.length;
  await db.doc('settings/waitingAlert').set({ lastList: today }, { merge: true });   // marked first: never twice
  if (!list.length) return { on: true, sent: false, count: 0, older };
  const lines = list.slice(0, 12).map((w) => `• ${w.name} (${w.kind}${w.channel ? ', ' + w.channel : ''}), ${long(w.minutes)}${w.asked ? ': "' + clip(w.asked, 90) + '"' : ''}`);
  const head = `5 PM list: ${list.length} famil${list.length === 1 ? 'y' : 'ies'} still waiting for an answer today.`;
  const text = [head].concat(lines, list.length > 12 ? [`And ${list.length - 12} more.`] : [], older ? [`${older} more from earlier days.`] : [], ['The whole list is on the Dashboard, Clients waiting. Gonzalo has the same list.']).join('\n');
  if (deps.tell) await deps.tell(text, '5 PM list');
  return { on: true, sent: true, count: list.length, older };
}

/* what the Dashboard card shows */
async function view(db, opts) { const st = await settings(db); const r = await read(db, opts); return Object.assign({}, r, { alert: st }); }

module.exports = { read, view, settings, save, alert, daily, tidy, long, counted, inWindow, pipedrive, _useFetch: (f) => { fetchImpl = f; }, _reset: () => { cache = { at: 0, data: null }; } };
