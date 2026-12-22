'use strict';
/* The coach's court sheet (F-167; mockup approved by Antonio, Dec 22, 2026: "build it"). The coaches kept each class in an Apple Note:
   which court, which coach, which players, a line of notes. This is that sheet inside Today's roster, and it feeds the rest:
     - a name put on a court while the class is on is marked Present (the same mark as the Present button; reminders, billing and the
       family's attendance all read that mark);
     - "Copy last week" brings back the courts, coaches, ball colors and names of the same class a week ago (only the players who are
       on today's list), so nobody rebuilds the courts;
     - "Post" says the sheet is final: the coaches named on its courts are the coaches who worked the session (lib/coachhours.js reads
       it for payroll, exactly like a posted sheet in Admin, Attendance).
     courtSheets/<date>_<session key>  { date, key, label, start, end, position, courts: { '8': { coach, ball, note, players: [ids] } },
                                         coaches: [names], posted: { by, byName, at } | null, by, at }
     players/<id>.utr                  the player's UTR, typed by a coach on the sheet (a number from 1 to 16.5)
   Courts 8 to 15 for now (16 and 17 are being painted, Antonio, Dec 22); settings/courtSheet { courts: [...] } changes the list. */
const S = require('./stripe');
const CAL = require('./calendar');
const CC = require('./coachcal');
const ATT = require('./attend');
const CH = require('./coachhours');
const { isDate } = CC;

let CLOCK = () => Date.now();
/* the hour of the day in Florida, as a number (16.5 = 4:30 PM) */
let HOUR = () => { const p = {}; new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(CLOCK())).forEach((x) => { p[x.type] = Number(x.value); }); return (p.hour || 0) + (p.minute || 0) / 60; };
const COURTS = [8, 9, 10, 11, 12, 13, 14, 15];
const BALLS = ['green', 'orange', 'red'];
const id = (date, key) => `${date}_${key}`;
async function courtList(db) { try { const s = await db.doc('settings/courtSheet').get(); const l = s.exists && (s.data() || {}).courts; if (Array.isArray(l) && l.length) return l.map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 100).slice(0, 30); } catch (e) { /* the usual courts */ } return COURTS; }
/* the session, as this person sees it on the roster (so the same reach rules apply) */
async function sessionOf(db, who, body) {
  const date = isDate(body && body.date) ? body.date : CAL.todayET(); const view = await ATT.roster(db, who, { date });
  const ses = (view.sessions || []).find((s) => s.key === String((body && body.key) || '')); if (!ses) throw S.err(404, 'session', 'That session is not on your roster.');
  return { date, ses, view };
}
function pub(x, list) { const courts = {}; list.forEach((n) => { const c = (x && x.courts && x.courts[String(n)]) || {}; courts[String(n)] = { coach: c.coach || '', ball: BALLS.includes(c.ball) ? c.ball : '', note: c.note || '', players: Array.isArray(c.players) ? c.players.slice() : [] }; });
  return { courts, posted: (x && x.posted) || null, at: (x && x.at) || 0, byName: (x && x.byName) || '' }; }
async function coachNames(db) { try { return (await CC.coaches(db)).map((c) => c.name).filter(Boolean).sort((a, b) => a.localeCompare(b)); } catch (e) { return []; } }

async function get(db, who, body) {
  const { date, ses } = await sessionOf(db, who, body); const list = await courtList(db); const s = await db.doc('courtSheets/' + id(date, ses.key)).get();
  const sheet = pub(s.exists ? s.data() : null, list); const here = new Set(ses.players.map((p) => p.id));
  list.forEach((n) => { sheet.courts[String(n)].players = sheet.courts[String(n)].players.filter((p) => here.has(p)); });   // somebody taken off today's list is off the court too
  let last = ''; for (const back of [7, 14, 21, 28]) { const d = CAL.addDays(date, -back); const o = await db.doc('courtSheets/' + id(d, ses.key)).get(); if (o.exists) { last = d; break; } }
  return { date, key: ses.key, list, sheet, coaches: await coachNames(db), lastWeek: last };
}
/* Save the courts. A name newly put on a court while the class is on (from 30 minutes before it starts) is marked Present, unless it has a mark already. */
async function save(db, who, body) {
  const { date, ses } = await sessionOf(db, who, body); const list = await courtList(db); const ref = db.doc('courtSheets/' + id(date, ses.key)); const old = await ref.get(); const was = pub(old.exists ? old.data() : null, list);
  const here = new Map(ses.players.map((p) => [p.id, p])); const names = await coachNames(db); const seen = new Set(); const courts = {}; const src = (body && body.courts) || {};
  list.forEach((n) => { const c = src[String(n)] || {}; const players = [];
    (Array.isArray(c.players) ? c.players : []).forEach((p) => { p = String(p); if (!here.has(p) || seen.has(p)) return; seen.add(p); players.push(p); });
    if (players.length > 12) throw S.err(400, 'court', `Court ${n} has more than 12 names.`);
    const coach = S.clean(c.coach, 60); courts[String(n)] = { coach: names.includes(coach) ? coach : '', ball: BALLS.includes(c.ball) ? c.ball : '', note: S.clean(c.note, 200), players }; });
  const before = new Set(); list.forEach((n) => was.courts[String(n)].players.forEach((p) => before.add(p)));
  const roster = await CC.roster(db); const byId = new Map(roster.map((p) => [p.id, p])); const tally = {}; ses.players.forEach((p) => { const g = CH.posOfGroup((byId.get(p.id) || {}).group); tally[g] = (tally[g] || 0) + 1; });
  const position = (Object.entries(tally).sort((a, b) => b[1] - a[1])[0] || ['fullday'])[0]; const end = Number(ses.start) + (Number(ses.hours) || 0);
  const coaches = [...new Set(list.map((n) => courts[String(n)]).filter((c) => c.coach && c.players.length).map((c) => c.coach))];
  await ref.set({ date, key: ses.key, label: ses.label, start: Number(ses.start), end, position, courts, coaches, posted: body.keepPosted === true && old.exists ? (old.data().posted || null) : null, by: who.email || '', byName: who.name || who.email || '', at: CLOCK() });
  /* placed during the class = here */
  const today = CAL.todayET(); let live = date === today && body.plan !== true; if (live) live = HOUR() >= Number(ses.start) - 0.5;
  const marked = [];
  if (live) for (const p of seen) { if (before.has(p)) continue; const row = here.get(p); if (!row || row.mark || row.away) continue; try { await ATT.mark(db, who, { date, key: ses.key, player: p, mark: 'present' }); marked.push(p); } catch (e) { /* the pill still marks it */ } }
  return { ok: true, sheet: pub({ courts, posted: null, at: CLOCK(), byName: who.name || '' }, list), marked };
}
/* The same class a week ago (or the last time within four weeks): its courts, with only the players on today's list. Nobody is marked by a copy. */
async function copy(db, who, body) {
  const { date, ses } = await sessionOf(db, who, body); const list = await courtList(db); let from = null, day = '';
  for (const back of [7, 14, 21, 28]) { const d = CAL.addDays(date, -back); const o = await db.doc('courtSheets/' + id(d, ses.key)).get(); if (o.exists) { from = o.data(); day = d; break; } }
  if (!from) throw S.err(404, 'none', 'There is no court sheet of this class in the last four weeks to copy.');
  const here = new Set(ses.players.filter((p) => !p.away).map((p) => p.id)); const courts = {}; let kept = 0, dropped = 0;
  list.forEach((n) => { const c = (from.courts && from.courts[String(n)]) || {}; const players = (Array.isArray(c.players) ? c.players : []).filter((p) => { const ok = here.has(p); if (ok) kept++; else dropped++; return ok; }); courts[String(n)] = { coach: c.coach || '', ball: c.ball || '', note: '', players }; });
  const out = await save(db, who, { date, key: ses.key, courts, plan: true }); return Object.assign(out, { from: day, kept, dropped, unplaced: ses.players.filter((p) => !p.away).length - kept });
}
/* Post: the sheet is final for the session. The coaches on its courts are the coaches who worked it. */
async function post(db, who, body) {
  const { date, ses } = await sessionOf(db, who, body); const ref = db.doc('courtSheets/' + id(date, ses.key)); const s = await ref.get(); if (!s.exists) throw S.err(400, 'empty', 'Put the players on their courts first.');
  const x = s.data() || {}; const placed = Object.values(x.courts || {}).reduce((n, c) => n + ((c.players || []).length), 0); if (!placed) throw S.err(400, 'empty', 'Put the players on their courts first.');
  if (!(x.coaches || []).length) throw S.err(400, 'coach', 'Pick the coach of each court first: the coaches on the sheet are the ones paid for the session.');
  const posted = { by: who.email || '', byName: who.name || who.email || '', at: CLOCK() }; await ref.set({ posted }, { merge: true });
  const unmarked = ses.players.filter((p) => !p.mark && !p.away && !p.bySession).length;
  return { ok: true, posted, coaches: x.coaches, placed, unmarked };
}
/* A player's UTR, typed on the sheet. */
async function utr(db, who, body) {
  const { ses } = await sessionOf(db, who, body); const pid = S.clean(body.player, 80); if (!ses.players.some((p) => p.id === pid)) throw S.err(404, 'player', 'That player is not on this session.');
  const raw = String(body.utr == null ? '' : body.utr).trim(); const n = raw === '' ? null : Math.round(Number(raw) * 100) / 100; if (n !== null && !(n >= 1 && n <= 16.5)) throw S.err(400, 'utr', 'A UTR is a number from 1 to 16.5.');
  await db.doc('players/' + pid).set({ utr: n, utrBy: who.email || '', utrAt: CLOCK() }, { merge: true }); try { CC._reset(); } catch (e) { /* read fresh next time */ }
  return { ok: true, player: pid, utr: n };
}

module.exports = { get, save, copy, post, utr, COURTS, BALLS, _clock: (f) => { CLOCK = f || (() => Date.now()); }, _hour: (f) => { if (f) HOUR = f; } };
