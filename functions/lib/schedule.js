'use strict';
/* One schedule, the rest of it (Nov 20, 2026). Everything here sits on the two records stage 1 made the truth:
     familyPrivates/<coach>_<date>_<start>   a private, whoever booked it (a family, the coach, a director, an owner)
     courtHolds/<date>_<court>_<hhmm>        one half hour of one court, taken by a private, a rental or the academy plan
   and adds:
     who may touch whose calendar            owners and admins anyone; a director the coaches of their groups; a coach only their own
     timeOff/<coach>_<from>_<to>             a full day or more off: asked for by the coach, decided by an owner
     rentals/<id>                            a court a family reserved in the app
     settings/rain                           the rain notice: who was told, so "the courts are ready" reaches the same people
   Order of who gets a court: the academy plan never moves a private, a rental, a tournament or maintenance; it works around them. */
const S = require('./stripe');
const CAL = require('./calendar');
const CC = require('./coachcal');
const COURTS = require('./courts');
const { fold, first, isDate, fmtT, DOW3 } = CC;

let CLOCK = () => Date.now();
const DOWN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dayText = (date) => new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const each = (from, to) => { const out = []; for (let d = from; d <= to && out.length < 400; d = CAL.addDays(d, 1)) out.push(d); return out; };

/* ── who may touch whose calendar ── */
async function everyCoach(db) {
  const all = await CC.coaches(db, 'tennis'); const cfg = await CC.config(db);
  (cfg.fitness || []).forEach((n) => { const k = fold(n); if (!all.some((c) => c.key === k)) all.push({ key: k, name: n, kind: 'fitness' }); });
  (cfg.mental || []).forEach((n) => { const k = fold(n); if (!all.some((c) => c.key === k)) all.push({ key: k, name: n, kind: 'mental' }); });
  const fit = (cfg.fitness || []).map(fold), men = (cfg.mental || []).map(fold);
  return all.map((c) => Object.assign({ kind: fit.includes(c.key) ? 'fitness' : men.includes(c.key) ? 'mental' : 'tennis' }, c));
}
async function scope(db, who) {
  const all = await everyCoach(db); const keys = (who.keys || []).map(fold);
  const own = (all.find((c) => keys.some((k) => c.key === k || CC.sameCoach(c.key, k))) || {}).key || keys[0] || '';
  if (who.owner || who.admin) return { level: who.owner ? 'owner' : 'admin', own, all, keys: all.map((c) => c.key) };
  const mine = new Set(own ? [own] : []);
  if (who.director) {
    try { const snap = await db.collection('groups').get(); const me = String(who.email || '').toLowerCase();
      snap.docs.forEach((d) => { const g = d.data() || {}; if (!(Array.isArray(g.directors) ? g.directors : []).some((e) => String(e).toLowerCase() === me)) return;
        (Array.isArray(g.coaches) ? g.coaches : []).forEach((n) => { const c = all.find((x) => CC.sameCoach(x.key, n)); if (c) mine.add(c.key); }); }); } catch (e) { /* no groups yet: their own calendar only */ }
  }
  return { level: who.director && mine.size > 1 ? 'director' : 'coach', own, all, keys: Array.from(mine) };
}
/* The coach a request is about: the one asked for when it is in reach, otherwise the person's own. */
function pick(sc, asked) { const k = fold(asked); if (k && sc.keys.includes(k)) return k; if (k && k !== sc.own) throw S.err(403, 'coach', 'That calendar is not yours to change.'); if (!sc.own) throw S.err(404, 'coach', 'No players are on your name yet, so there is no calendar.'); return sc.own; }
const nameOf = (sc, key) => (sc.all.find((c) => c.key === key) || {}).name || key;

/* ── the week, as this person may see it ── */
async function week(db, who, body) {
  const sc = await scope(db, who); const asked = fold(body && body.coach); const real = (k) => sc.all.some((c) => c.key === k);
  const key = asked && sc.keys.includes(asked) ? asked : (real(sc.own) ? sc.own : (sc.keys.find(real) || sc.own || ''));   // someone who coaches nobody (an owner, a director) opens on the first coach in reach
  const out = await CC.week(db, Object.assign({}, who, { director: true }), Object.assign({}, body, { coach: key }));
  out.coaches = sc.keys.length > 1 ? sc.all.filter((c) => sc.keys.includes(c.key)).map((c) => ({ key: c.key, name: c.name })) : [];
  out.canEdit = sc.keys.includes(out.coach); out.level = sc.level; out.kind = (sc.all.find((c) => c.key === out.coach) || {}).kind || 'tennis';
  try { out.marks = await require('./payroll2').marksOf(db, out.coach, out.from, out.to); } catch (e) { out.marks = {}; }   // a private marked taught or rained out (payroll, step 2)
  const cal = await CC.calDoc(db, out.coach); const h = cal.hours || {};
  out.hours = { from: Number.isFinite(Number(h.from)) ? Number(h.from) : 7, to: Number.isFinite(Number(h.to)) ? Number(h.to) : 19, closed: Array.isArray(h.closed) ? h.closed : [] };
  // time off that is waiting for an owner, and (for an owner) every request that is waiting
  out.pending = []; out.requests = [];
  try { const snap = await db.collection('timeOff').where('status', '==', 'pending').get();
    snap.docs.forEach((d) => { const x = d.data() || {}; const r = { id: d.id, coach: x.coach, key: x.key, from: x.from, to: x.to, note: x.note || '', short: !!x.short, by: x.by || '', privates: 0 };
      if (x.key === out.coach) out.pending.push(r); if (who.owner) out.requests.push(r); }); } catch (e) { /* none */ }
  for (const r of out.requests) { try { r.privates = (await CC.privatesOf(db, r.key, r.from, r.to)).length; } catch (e) { /* shown as 0 */ } }
  // the courts the academy plan gave each session, so a coach reads the court next to the hours
  for (const d of out.days) { d.plan = []; try { const hs = (await COURTS.dayHolds(db, d.date)).holds.filter((x) => x.what === 'academy'); const by = new Map();
    hs.forEach((x) => { const k = x.ref; if (!by.has(k)) by.set(k, { label: x.label, start: x.start, end: x.end, courts: [] }); by.get(k).courts.push(x.court); });
    d.plan = Array.from(by.values()).sort((a, b) => a.start - b.start).map((x) => ({ label: x.label, time: fmtT(x.start) + ' – ' + fmtT(x.end), courts: courtList(x.courts) })); } catch (e) { /* no plan that day */ } }
  return out;
}
function courtList(ids) { const cs = ids.map((i) => COURTS.byId(i)).filter(Boolean).sort((a, b) => COURTS.COURTS.indexOf(a) - COURTS.COURTS.indexOf(b)); return cs.map((c) => c.name).join(', '); }

/* ── hours and time off ── */
async function setHours(db, who, body) {
  const sc = await scope(db, who); const key = pick(sc, body.coach); const from = Number(body.from), to = Number(body.to);
  if (!(to > from) || from < 5 || to > 22 || (from * 2) % 1 || (to * 2) % 1) throw S.err(400, 'hours', 'Pick a start and an end, on the hour or the half hour.');
  const closed = (Array.isArray(body.closed) ? body.closed : []).map((d) => String(d).slice(0, 3).toLowerCase()).filter((d) => DOW3.includes(d));
  await db.doc('coachCal/' + key).set({ hours: { from, to, closed }, updatedAt: CLOCK(), updatedBy: who.email }, { merge: true });
  return { ok: true, hours: { from, to, closed } };
}
/* A few hours off: free to set. Eight hours or more in one day is a day off, and a day off goes through an owner. */
async function setOff(db, who, body) {
  const sc = await scope(db, who); const key = pick(sc, body.coach);
  if (!body.remove && !who.owner && Number(body.end) - Number(body.start) >= 8) throw S.err(400, 'fullday', 'A full day off needs approval from management. Use "Ask for days off".');
  return CC.setOff(db, Object.assign({}, who, { director: true }), Object.assign({}, body, { coach: key }));
}
async function writeOff(db, key, from, to, tag) {
  const ref = db.doc('coachCal/' + key); const cal = await CC.calDoc(db, key); const days = each(from, to);
  const off = (Array.isArray(cal.off) ? cal.off : []).filter((o) => o && !(days.includes(o.date) && Number(o.start) <= 0 && Number(o.end) >= 24));
  days.forEach((date) => off.push(Object.assign({ date, start: 0, end: 24, at: CLOCK() }, tag)));
  await ref.set({ off, updatedAt: CLOCK() }, { merge: true });
}
async function askOff(db, who, body, deps) {
  const sc = await scope(db, who); const key = pick(sc, body.coach); const today = CAL.todayET(); const from = String(body.from || ''), to = String(body.to || body.from || '');
  if (!isDate(from) || !isDate(to) || from < today || to < from) throw S.err(400, 'dates', 'Pick the first and the last day off, from today on.');
  if (each(from, to).length > 60) throw S.err(400, 'dates', 'That is more than 60 days. Talk to management first.');
  const coach = nameOf(sc, key); const note = S.clean(body.note, 300); const id = `${key}_${from}_${to}`; const short = from < CAL.addDays(today, 14);
  if (who.owner) { await writeOff(db, key, from, to, { req: id, by: who.email }); await db.doc('timeOff/' + id).set({ key, coach, from, to, note, status: 'approved', by: who.email, at: CLOCK(), decidedBy: who.email, decidedAt: CLOCK() }); return { ok: true, status: 'approved', id }; }
  await db.doc('timeOff/' + id).set({ key, coach, from, to, note, status: 'pending', short, by: who.email, at: CLOCK() });
  const span = from === to ? dayText(from) : `${dayText(from)} to ${dayText(to)}`;
  try { if (deps && deps.tellOwners) await deps.tellOwners(`Time off request: ${coach}, ${span}.${short ? ' Less than two weeks of notice.' : ''}${note ? ' Note: ' + note : ''} Open the Calendar in the Coach Portal to approve or decline.`); } catch (e) { /* the request is on the calendar either way */ }
  return { ok: true, status: 'pending', id, short };
}
async function decideOff(db, who, body, deps) {
  if (!who.owner) throw S.err(403, 'owner', 'Time off is approved by an owner.');
  const id = S.clean(body.id, 80); const ref = db.doc('timeOff/' + id); const s = await ref.get(); const x = s.exists ? (s.data() || {}) : null;
  if (!x || x.status !== 'pending') throw S.err(404, 'request', 'That request is not waiting any more.');
  const ok = body.ok === true; if (ok) await writeOff(db, x.key, x.from, x.to, { req: id, by: who.email });
  await ref.set({ status: ok ? 'approved' : 'declined', decidedBy: who.email, decidedAt: CLOCK(), reply: S.clean(body.note, 300) }, { merge: true });
  const span = x.from === x.to ? dayText(x.from) : `${dayText(x.from)} to ${dayText(x.to)}`;
  try { if (deps && deps.tellCoach) await deps.tellCoach(x.coach, ok ? `Your time off is approved: ${span}. It is on your calendar and families cannot book you on those days.` : `Your time off request for ${span} was not approved.${body.note ? ' ' + S.clean(body.note, 300) : ''} Please talk to management.`); } catch (e) { /* nicety */ }
  return { ok: true, status: ok ? 'approved' : 'declined' };
}
async function withdrawOff(db, who, body) {
  const id = S.clean(body.id, 80); const ref = db.doc('timeOff/' + id); const s = await ref.get(); const x = s.exists ? (s.data() || {}) : null;
  if (!x || x.status !== 'pending') throw S.err(404, 'request', 'That request is not waiting any more.');
  const sc = await scope(db, who); if (!sc.keys.includes(x.key)) throw S.err(403, 'coach', 'That request is not yours.');
  await ref.set({ status: 'withdrawn', decidedAt: CLOCK() }, { merge: true }); return { ok: true };
}

/* ── a private put on the calendar by the coach, a director or an owner ── */
async function coachPlayers(db, who, body) {
  const sc = await scope(db, who); const key = pick(sc, body.coach); const players = await CC.roster(db); const q = fold(body.q);
  const mine = players.filter((p) => [p.coach, p.coach2, p.coach3].some((c) => c && CC.sameCoach(key, c)));
  const more = q.length >= 2 && sc.level !== 'coach' ? players.filter((p) => fold(p.name).includes(q) && !mine.includes(p)).slice(0, 20) : [];
  const row = (p) => ({ id: p.id, name: p.name || '' });
  return { coach: key, players: mine.map(row).sort((a, b) => a.name.localeCompare(b.name)), more: more.map(row) };
}
async function dayFor(db, key, date, dur) {
  const [players, cal, pv] = await Promise.all([CC.roster(db), CC.calDoc(db, key), CC.privatesOf(db, key, date, date)]);
  // staff may book up to the minute and outside the hours families are offered: only what is already on the calendar is in the way
  const now = CC.nowET(); return CC.dayOf({ date, academy: CC.academyHours(players, key), privates: pv, cal: { off: cal.off, hours: { from: COURTS.OPEN_H, to: COURTS.END_H } }, durMin: dur, now: { date: now.date, h: now.h, lead: 0 } });
}
const durOf = (v) => ([30, 60, 90, 120].includes(Number(v)) ? Number(v) : 60);
async function coachSlots(db, who, body) {
  const sc = await scope(db, who); const key = pick(sc, body.coach); const date = String(body.date || ''); if (!isDate(date) || date < CAL.todayET()) throw S.err(400, 'date', 'Pick a day from today on.');
  const dur = durOf(body.dur); const kind = (sc.all.find((c) => c.key === key) || {}).kind || 'tennis'; const day = await dayFor(db, key, date, dur);
  const start = Number(body.start); const courts = kind === 'tennis' && Number.isFinite(start) && body.start !== '' && body.start != null ? await COURTS.free(db, date, start, dur, 'tennis') : [];
  return { coach: key, kind, date, dur, slots: day.slots, courts, needsCourt: kind === 'tennis' };
}
async function coachBook(db, who, body, deps) {
  const sc = await scope(db, who); const key = pick(sc, body.coach); const c = sc.all.find((x) => x.key === key) || { key, name: key, kind: 'tennis' };
  const date = String(body.date || ''); const start = Number(body.start); const dur = durOf(body.dur); const kind = c.kind || 'tennis';
  if (!isDate(date) || !Number.isFinite(start)) throw S.err(400, 'slot', 'Pick a day and a time.');
  const players = await CC.roster(db); const p = players.find((x) => x.id === S.clean(body.player, 60)); if (!p) throw S.err(404, 'player', 'Pick a player.');
  if (sc.level === 'coach' && ![p.coach, p.coach2, p.coach3].some((n) => n && CC.sameCoach(key, n))) throw S.err(403, 'player', 'That player is not on your name. Ask your director to add the private.');
  const day = await dayFor(db, key, date, dur);
  if (!day.slots.some((s) => Math.abs(s.start - start) < 1e-9)) throw S.err(409, 'taken', 'That time is not free on the calendar. Pick another one.');
  const needsCourt = kind === 'tennis'; const court = needsCourt ? S.clean(body.court, 4) : ''; if (needsCourt && !COURTS.byId(court)) throw S.err(400, 'court', 'Pick a court.');
  let email = ''; try { const feed = await require('./feed').roster(db); const f = (feed.players || []).find((x) => x.id === p.id); email = String((f && f.parent && f.parent.email) || '').trim().toLowerCase(); } catch (e) { /* the family is told by the coach */ }
  const id = `${key}_${date}_${String(Math.round(start * 100)).padStart(4, '0')}`; const ref = db.doc('familyPrivates/' + id);
  const rec = { player: p.id, playerName: p.name || '', coach: c.name, key, kind, date, start, dur, email, by: who.name || who.email, origin: 'coach', status: 'confirmed', court, at: CLOCK(), ackAt: CLOCK(), ackBy: who.email, nudges: 0 };
  let held = null;
  await db.runTransaction(async (t) => {
    const was = await t.get(ref); if (was.exists && (was.data() || {}).status !== 'canceled') throw S.err(409, 'taken', 'That time is already taken. Pick another one.');
    held = needsCourt ? await COURTS.holdIn(t, db, { date, court, start, durMin: dur, ref: id, what: 'private', label: first(c.name) + ' · ' + (p.name || ''), coach: c.name, player: p.name || '', by: who.email }) : null;
    t.set(ref, rec);
  });
  const when = CC.whenText(date, start); const where = held ? held.courtName : '';
  const mine = (who.keys || []).map(fold).some((k) => k === key || CC.sameCoach(key, k));
  try { if (!mine && deps && deps.tellCoach) await deps.tellCoach(c.name, `New private on your calendar: ${p.name}, ${when} (${dur} min)${where ? ', ' + where : ''}. Added by ${sc.level === 'director' ? 'your director' : 'management'}.`); } catch (e) { /* nicety */ }
  try { if (deps && deps.tellDesk) await deps.tellDesk(`${CC.KINDS[kind]} added by staff: ${p.name} with ${c.name}, ${when} (${dur} min)${where ? ', ' + where : ''}.`); } catch (e) { /* same */ }
  try { if (email && deps && deps.tellFamily) await deps.tellFamily(email, { subject: `Private lesson confirmed: ${p.name}, ${when}`, text: ['Hello,', '', `${p.name}'s ${CC.KINDS[kind].toLowerCase()} is on the calendar.`, '', `Coach: ${c.name}`, `When: ${when} (${dur} minutes)`].concat(where ? [`Where: ${where}`] : []).concat(['', 'If this time does not work, write to Admin in Messages.', '', 'ProWorld Academy']).join('\n'), push: { title: 'Private confirmed', body: `${p.name} with ${first(c.name)}, ${when}${where ? ', ' + where : ''}.`, url: '/family', tag: 'private-' + id } }); } catch (e) { /* same */ }
  return { ok: true, id, time: fmtT(start), courtName: where, toldFamily: !!email };
}
async function coachCancel(db, who, body, deps) {
  const id = S.clean(body.id, 80); const ref = db.doc('familyPrivates/' + id); const s = await ref.get(); const x = s.exists ? (s.data() || {}) : null;
  if (!x || x.status === 'canceled') throw S.err(404, 'private', 'That private is not on the calendar any more.');
  const sc = await scope(db, who); if (!sc.keys.includes(x.key)) throw S.err(403, 'private', 'That private is on another coach.');
  if (sc.level === 'coach' && x.origin !== 'coach') throw S.err(403, 'private', 'A private the family booked is changed with your director or the admin team.');
  await ref.set({ status: 'canceled', canceledAt: CLOCK(), canceledBy: who.email }, { merge: true });
  try { await COURTS.release(db, id); } catch (e) { /* next sweep */ }
  const when = CC.whenText(x.date, Number(x.start));
  try { if (deps && deps.tellDesk) await deps.tellDesk(`Private canceled by staff: ${x.playerName} with ${x.coach}, ${when}.`); } catch (e) { /* nicety */ }
  try { if (x.email && deps && deps.tellFamily) await deps.tellFamily(x.email, { subject: `Private lesson canceled: ${x.playerName}, ${when}`, text: ['Hello,', '', `${x.playerName}'s private with ${x.coach} on ${when} was canceled by the academy.`, '', 'To book another time, open the app or write to Admin in Messages.', '', 'ProWorld Academy'].join('\n'), push: { title: 'Private canceled', body: `${x.playerName} with ${first(x.coach)}, ${when}.`, url: '/family', tag: 'private-' + id } }); } catch (e) { /* same */ }
  return { ok: true };
}

/* ── a court a family reserves ── */
const RENT = { aheadDays: 3, maxMin: 120, perDay: 1, hourCents: 2000, holdMin: 30, enrolledFree: false };          // $20 an hour for someone who is not an academy family (Antonio, Nov 21, 2026); a court waits 30 minutes for the card, as long as the payment page stays open          // settings/rental overrides these
/* Dec 15, 2026 (owner): a court is $20 an hour for everybody, enrolled families too. Free courts are a membership setting, off by default:
   settings/rental.enrolledFree for every enrolled family, or freeCourts on one client's profile. */
/* Owners, Dec 20, 2026: a court is bookable 3 days ahead, one booking per person per day, and everybody pays the $20: an enrolled family
   too. The three are fixed here; what settings/rental says for them is not read any more. (One client an owner marked 'free courts' by name stays free.) */
/* Owners, Dec 20, 2026 (8:23 PM): nobody is free. A 'free courts' mark on a client's profile no longer does anything. */
async function rentFree(db, enrolled, client) { return false; }
async function rentRules(db) { const fixed = { aheadDays: RENT.aheadDays, perDay: RENT.perDay, enrolledFree: false }; try { const s = await db.doc('settings/rental').get(); return Object.assign({}, RENT, s.exists ? (s.data() || {}) : {}, fixed, RENT.owner ? { hourCents: RENT.hourCents } : {}); } catch (e) { return RENT; } }   // an owner's price from Programs & prices wins over settings/rental
const rentDur = (v, r) => { const n = Number(v); return [30, 60, 90, 120].includes(n) && n <= r.maxMin ? n : 60; };
/* The times with at least one court free. A court can be taken up to the minute it starts. */
/* A court that waited for a card and never got one goes back on the schedule. */
async function rentSweep(db) {
  let n = 0; try { const snap = await db.collection('rentals').where('status', '==', 'pending').get();
    for (const d of snap.docs) { const x = d.data() || {}; if (Number(x.expires || 0) >= CLOCK()) continue; await d.ref.set({ status: 'canceled', canceledAt: CLOCK(), canceledBy: 'unpaid' }, { merge: true }); try { await COURTS.release(db, d.id); } catch (e) { /* next sweep */ } n++; } } catch (e) { /* next time */ }
  return n;
}
async function rentSlots(db, who, body) {
  await rentSweep(db); const r = await rentRules(db); const today = CAL.todayET(); const date = String(body.date || ''); const dur = rentDur(body.dur, r);
  if (!isDate(date) || date < today || date > CAL.addDays(today, r.aheadDays)) throw S.err(400, 'date', `A court is reserved up to ${r.aheadDays} days ahead.`);
  const now = CC.nowET(); const start = Number(body.start);
  if (Number.isFinite(start) && body.start !== '' && body.start != null) return { date, dur, start, courts: await COURTS.free(db, date, start, dur, 'tennis') };
  /* F-147 (Dec 21, 2026): a court is not rented on a day the academy is closed, and on a half day only until the hour the day ends
     (both from the rules file, the same as private lessons). */
  const dk = CC.dayKind(date); if (dk.closed) return { date, dur, slots: [], note: 'The academy is closed that day.', rules: { aheadDays: r.aheadDays, maxMin: r.maxMin } };
  const state = (await db.doc('backend/state').get()); const st = state.exists ? (state.data() || {}) : {}; const slots = [];
  if (Array.isArray(st.blocks)) { const held = new Set((await COURTS.holdsOn(db, date)).map((x) => x.court + '|' + x.h));
    for (let h = COURTS.OPEN_H; h + dur / 60 <= COURTS.END_H + 1e-9; h += 0.5) { if (date === now.date && h < now.h - 1e-9) continue; if (dk.until != null && h + dur / 60 > dk.until + 1e-9) continue; const n = COURTS.freeCourts(st, held, date, h, dur / 60, 'tennis').length; if (n) slots.push({ start: h, label: fmtT(h), free: n }); } }
  return Object.assign({ date, dur, slots, rules: { aheadDays: r.aheadDays, maxMin: r.maxMin } }, dk.until != null ? { note: 'Half day: courts until ' + fmtT(dk.until) + '.' } : {});
}
async function rentMine(db, email, today) {
  const out = []; try { const snap = await db.collection('rentals').where('email', '==', email).get();
    snap.docs.forEach((d) => { const x = d.data() || {}; if (x.status === 'canceled' || x.date < today) return; if (x.status === 'pending' && Number(x.expires || 0) < CLOCK()) return; out.push({ id: d.id, ref: CC.refOf(d.id, 'CT'), date: x.date, start: Number(x.start), dur: x.dur, time: fmtT(Number(x.start)), court: COURTS.nameOf(x.court), pending: x.status === 'pending', pay: x.status === 'pending' ? x.payUrl || '' : '', until: x.status === 'pending' ? Number(x.expires || 0) : 0, paid: Number(x.price || 0) }); }); } catch (e) { /* none */ }
  return out.sort((a, b) => (a.date + String(a.start).padStart(5, '0')).localeCompare(b.date + String(b.start).padStart(5, '0')));
}
/* The card on file (Antonio, Dec 15, 2026): a client who saved a card pays with it, without the payment page. Only the brand and the last four digits ever leave the engine. */
async function rentCard(who, deps) { if (who.member || !(deps && deps.card && deps.charge)) return null; try { const c = await deps.card(String(who.email || '').toLowerCase()); return c && c.last4 ? c : null; } catch (e) { return null; } }
const cardOut = (c) => (c ? { brand: String(c.brand || 'Card'), last4: String(c.last4) } : null);
async function rentList(db, who, deps) { const out = { list: await rentMine(db, String(who.email || '').toLowerCase(), CAL.todayET()) }; const c = await rentCard(who, deps); if (c) out.card = cardOut(c); return out; }
/* Paid: confirmed, and the family and the admin team are told once. */
/* F-12 (App Testing): the court e-mail carries the way back to the app and an add-to-calendar link. The link opens Google Calendar
   with the court filled in (Eastern time); nothing personal is in it, only the time and the court. */
const APP_URL = 'https://proworld-coach-portal.web.app/family';
function calLink(date, start, durMin, where) {
  const pad = (n) => String(n).padStart(2, '0'); const st = Math.round(Number(start) * 60); const en = st + Number(durMin || 60);
  const stamp = (m) => String(date).replace(/-/g, '') + 'T' + pad(Math.floor(m / 60) % 24) + pad(m % 60) + '00';
  return 'https://calendar.google.com/calendar/render?action=TEMPLATE&text=' + encodeURIComponent('Court at ProWorld Academy') + '&dates=' + stamp(st) + '/' + stamp(en) + '&ctz=America/New_York&location=' + encodeURIComponent((where ? where + ', ' : '') + 'ProWorld Academy, 651 Egret Cir, Delray Beach, FL 33444');
}
async function rentPaid(ref, id, x, email, intent, deps, how) {
  await ref.set(Object.assign({ status: 'confirmed', paidAt: CLOCK(), intent: intent || '', payUrl: '' }, how ? { paidWith: how } : {}), { merge: true });
  const when = CC.whenText(x.date, Number(x.start)); const where = COURTS.nameOf(x.court);
  try { if (deps.tellDesk) await deps.tellDesk(`Court rented in the app: ${x.name}, ${when} (${x.dur} min), ${where}. Paid ${usd(x.price)} by card${how ? ' (the card on file)' : ''}.`); } catch (e) { /* nicety */ }
  try { if (deps.tellFamily) await deps.tellFamily(email, { subject: `Court reserved: ${when}`, text: ['Hello,', '', 'Your court is reserved and paid.', '', `When: ${when} (${x.dur} minutes)`, `Where: ${where}`, `Paid: ${usd(x.price)}${how ? ' with ' + how : ''}`, `Booking ref: ${CC.refOf(id, 'CT')}`, '', 'To cancel, open the app and tap Cancel beside the court. Canceled 24 hours or more before it starts, the card is refunded in full. Later than that it is not refunded.', `Your courts: ${APP_URL}`, `Add to your calendar: ${calLink(x.date, x.start, x.dur, where)}`, '', 'ProWorld Academy · 651 Egret Cir, Delray Beach', '(561) 403-0008'].join('\n'), push: { title: 'Court reserved', body: `${when}, ${where}.`, url: '/family', tag: id } }); } catch (e) { /* same */ }
  return { when, where };
}
/* F-101 (Dec 16, 2026): Stripe remembers a request key for 24 hours and refuses the same key with other details. The keys were built from the
   court, day and hour alone, so reserving the same court and time twice in a day failed ("The payment page could not be opened"), and a second
   payment with the card on file would have been answered with the first, already refunded, payment. Every hold now has its own keys. */
const rentKey = {
  page: (o) => `court_${o.id}_${o.cents}_${o.at}`,
  card: (o) => `court_card_${o.id}_${o.cents}_${o.at}`,
  refund: (o) => `court_refund_${o.id}_${o.intent}`
};
async function rentBook(db, who, body, deps) {
  await rentSweep(db); const r = await rentRules(db); const today = CAL.todayET(); const now = CC.nowET(); const date = String(body.date || ''); const start = Number(body.start); const dur = rentDur(body.dur, r);
  if (!isDate(date) || date < today || date > CAL.addDays(today, r.aheadDays) || !Number.isFinite(start)) throw S.err(400, 'slot', 'Pick a day and a time.');
  if (date === now.date && start < now.h - 1e-9) throw S.err(400, 'past', 'That time has already started. Pick the next one.');
  { const dk = CC.dayKind(date); if (dk.closed) throw S.err(400, 'closed', 'The academy is closed that day.'); if (dk.until != null && start + dur / 60 > dk.until + 1e-9) throw S.err(400, 'halfday', 'That is a half day: courts until ' + fmtT(dk.until) + '. Pick an earlier time.'); }
  const court = S.clean(body.court, 4); const c = COURTS.byId(court); if (!c || c.kind !== 'tennis') throw S.err(400, 'court', 'Pick a court.');
  const email = String(who.email || '').toLowerCase(); const mine = (await rentMine(db, email, today)).filter((x) => x.date === date);
  if (mine.length >= r.perDay) throw S.err(400, 'limit', r.perDay === 1 ? 'You already have a court that day. Cancel it first to pick another time.' : `That is the limit of ${r.perDay} courts in one day.`);
  const id = 'rent_' + date.replace(/-/g, '') + '_' + court + '_' + String(Math.round(start * 100)).padStart(4, '0'); const ref = db.doc('rentals/' + id);
  const name = who.name || email; let held = null; const paid = !who.member; const cents = paid ? Math.round(r.hourCents * dur / 60) : 0;
  if (paid && !(deps && deps.checkout)) throw S.err(503, 'pay', 'Card payments are not available right now. Please try again in a moment.');
  const at = CLOCK();   // when this hold was made: it tells two holds of the same court and hour apart (F-101)
  await db.runTransaction(async (t) => {
    held = await COURTS.holdIn(t, db, { date, court, start, durMin: dur, ref: id, what: 'rental', label: 'Rental · ' + name, player: name, by: email });
    t.set(ref, { email, name, date, start, dur, court, price: cents, status: paid ? 'pending' : 'confirmed', expires: paid ? CLOCK() + r.holdMin * 60000 : 0, at });
  });
  const when = CC.whenText(date, start);
  /* Not an academy family: the court is held while they pay by card. It is theirs once the payment is through. */
  if (paid && body.card) {
    /* they chose the card on file: charged now, no payment page. If the bank says no or wants a check, the payment page opens instead. */
    const card = await rentCard(who, deps); let done = null;
    if (card) { try { done = await deps.charge({ id, at, email, name, cents, card, qb: require('./qb').forCourt({ court: held.courtName, when: date, child: name }), label: `Court rental · ${held.courtName} · ${when} (${dur} min)` }); } catch (e) { done = null; } }
    if (done && done.ok) { const how = cardOut(card).brand + ' ending ' + card.last4; await rentPaid(ref, id, { name, date, start, dur, court, price: cents }, email, done.intent, deps, how); return { ok: true, id, charged: true, cents, card: cardOut(card), time: fmtT(start), courtName: held.courtName }; }
  }
  if (paid) {
    try { const pay = await deps.checkout({ id, at, email, name, cents, minutes: r.holdMin, qb: require('./qb').forCourt({ court: held.courtName, when: date, child: name }), label: `Court rental · ${held.courtName} · ${when} (${dur} min)` }); await ref.set({ payUrl: pay.url, session: pay.id }, { merge: true }); return Object.assign({ ok: true, id, pay: pay.url, cents, time: fmtT(start), courtName: held.courtName, holdMin: r.holdMin }, body.card ? { cardFailed: true } : {}); }
    catch (e) { await ref.set({ status: 'canceled', canceledAt: CLOCK(), canceledBy: 'checkout failed', payError: String((e && (e.code || e.type || e.message)) || '').slice(0, 120) }, { merge: true }); try { await COURTS.release(db, id); } catch (x) { /* next sweep */ } throw S.err(502, 'pay', 'The payment page could not be opened. The court was not reserved. Please try again.'); }
  }
  try { if (deps && deps.tellDesk) await deps.tellDesk(`Court reserved in the app: ${name}, ${when} (${dur} min), ${held.courtName}.`); } catch (e) { /* nicety */ }
  try { if (deps && deps.tellFamily) await deps.tellFamily(email, { subject: `Court reserved: ${when}`, text: [`Hello${who.name ? ' ' + first(who.name) : ''},`, '', 'Your court is reserved.', '', `When: ${when} (${dur} minutes)`, `Where: ${held.courtName}`, `Booking ref: ${CC.refOf(id, 'CT')}`, '', 'You can cancel it in the app any time before it starts.', `Your courts: ${APP_URL}`, `Add to your calendar: ${calLink(date, start, dur, held.courtName)}`, '', 'ProWorld Academy'].join('\n'), push: { title: 'Court reserved', body: `${when}, ${held.courtName}.`, url: '/family', tag: id } }); } catch (e) { /* same */ }
  return { ok: true, id, time: fmtT(start), courtName: held.courtName };
}
/* Back from the payment page: paid means confirmed, and the family and the admin team are told once. */
async function rentConfirm(db, who, body, deps) {
  const id = S.clean(body.id, 80); const ref = db.doc('rentals/' + id); const s = await ref.get(); const x = s.exists ? (s.data() || {}) : null; const email = String(who.email || '').toLowerCase();
  if (!x || x.email !== email) throw S.err(404, 'rental', 'That court is not on this account.');
  if (x.status === 'confirmed') return { ok: true, status: 'confirmed', time: fmtT(Number(x.start)), courtName: COURTS.nameOf(x.court) };
  if (x.status !== 'pending' || !x.session || !(deps && deps.paid)) return { ok: false, status: x.status };
  const pay = await deps.paid(x.session); if (!pay.paid) return { ok: false, status: 'pending', pay: x.payUrl || '' };
  /* the card went through after the 15 minutes: the court may have gone to someone else meanwhile */
  let held = true; if (Number(x.expires || 0) < CLOCK()) { const hs = await COURTS.holdsOn(db, x.date); if (!hs.some((h) => h.ref === id)) { try { await db.runTransaction(async (t) => { await COURTS.holdIn(t, db, { date: x.date, court: x.court, start: Number(x.start), durMin: x.dur, ref: id, what: 'rental', label: 'Rental · ' + x.name, player: x.name, by: email }); }); } catch (e) { held = false; } } }
  const when = CC.whenText(x.date, Number(x.start)); const where = COURTS.nameOf(x.court);
  if (!held) { await ref.set({ status: 'canceled', canceledAt: CLOCK(), canceledBy: 'paid late', paidAt: CLOCK(), intent: pay.intent || '' }, { merge: true }); try { if (deps.tellDesk) await deps.tellDesk(`REFUND NEEDED: ${x.name} paid ${usd(x.price)} for ${where}, ${when}, after the hold ended and the court was taken. Refund it in Stripe.`); } catch (e) { /* logged by the caller */ } return { ok: false, status: 'late' }; }
  await rentPaid(ref, id, x, email, pay.intent, deps, '');
  return { ok: true, status: 'confirmed', time: fmtT(Number(x.start)), courtName: where };
}
const usd = (c) => '$' + (Number(c || 0) / 100).toFixed(2);
const REFUND_HOURS = 24;
async function rentCancel(db, who, body, deps) {
  const id = S.clean(body.id, 80); const ref = db.doc('rentals/' + id); const s = await ref.get(); const x = s.exists ? (s.data() || {}) : null; const email = String(who.email || '').toLowerCase();
  if (!x || x.status === 'canceled' || (x.email !== email && !who.admin && !who.owner)) throw S.err(404, 'rental', 'That court is not on this account.');
  await ref.set({ status: 'canceled', canceledAt: CLOCK(), canceledBy: email }, { merge: true });
  try { await COURTS.release(db, id); } catch (e) { /* next sweep */ }
  const wasPaid = x.status === 'confirmed' && Number(x.price || 0) > 0;
  /* Refunds (Antonio, Nov 21, 2026): canceled 24 hours or more before it starts, the card is refunded in full, automatically.
     Later than that there is no refund; the client can write to the admin team, who decide. */
  const n = CC.nowET(CLOCK()); const hoursTo = (Date.parse(x.date + 'T00:00:00Z') - Date.parse(n.date + 'T00:00:00Z')) / 3600000 + Number(x.start) - n.h;
  let refunded = false, failed = false;
  if (wasPaid && hoursTo >= REFUND_HOURS && x.intent && deps && deps.refund) { try { const r = await deps.refund({ id, intent: x.intent, cents: Number(x.price) }); refunded = true; await ref.set({ refundedAt: CLOCK(), refund: (r && r.id) || '', refundCents: Number(x.price) }, { merge: true }); } catch (e) { failed = true; try { await ref.set({ refundError: String((e && (e.code || e.type || e.message)) || 'error').slice(0, 120), refundTriedAt: CLOCK() }, { merge: true }); } catch (x) { /* the note to the admin team still goes */ } } }
  const when = CC.whenText(x.date, Number(x.start)); const where = COURTS.nameOf(x.court); const late = wasPaid && hoursTo < REFUND_HOURS;
  try { if (deps && deps.tellDesk && x.status !== 'pending') await deps.tellDesk(`Court canceled in the app: ${x.name}, ${when}, ${where}.${refunded ? ` ${usd(x.price)} was refunded to the card automatically (24 hours or more ahead).` : failed || (wasPaid && !late) ? ` REFUND NEEDED: ${usd(x.price)} should go back to the card (24 hours or more ahead) and the automatic refund did not go through. Refund it in Stripe.` : late ? ` It was paid (${usd(x.price)}) and canceled less than 24 hours before: no refund, unless you decide otherwise.` : ''}`); } catch (e) { /* nicety */ }
  /* F-62 (Dec 16, 2026): every reserved court that is canceled gets the e-mail, a free one too; a hold that was never paid gets none */
  try { if (x.status === 'confirmed' && deps && deps.tellFamily) await deps.tellFamily(email, { subject: `Court canceled: ${when}`, text: ['Hello,', '', `Your court on ${when} (${where}) is canceled.`, '', !wasPaid ? 'Nothing was charged for it, so there is nothing to refund.' : refunded ? `${usd(x.price)} is on its way back to your card. It can take 5 to 10 business days to show.` : late ? 'It was canceled less than 24 hours before the start, so it is not refunded. If something came up, reply to this e-mail and the admin team will look at it.' : `Your refund of ${usd(x.price)} is being handled by the admin team.`, '', 'ProWorld Academy', '(561) 403-0008'].join('\n'), push: { title: 'Court canceled', body: refunded ? `${usd(x.price)} is going back to your card.` : `${when}, ${where}.`, url: '/family', tag: id } }); } catch (e) { /* same */ }
  if (wasPaid) return { ok: true, paid: true, refunded, late };
  return { ok: true };
}

/* ── rain ── */
const RAIN_TEXT = {
  rain: { subject: 'Rain delay at ProWorld Academy', push: 'It is raining at the academy. The courts are closed for now. We will let you know as soon as they are ready.',
    text: ['Hello,', '', 'It is raining at the academy right now and the courts are closed for the moment.', '', 'We will write to you as soon as the rain stops and the courts are ready to play. You do not need to do anything until then.', '', 'Thank you for your patience.', '', 'ProWorld Academy', '(561) 403-0008'] },
  ready: { subject: 'The courts are ready at ProWorld Academy', push: 'The rain has stopped and the courts are ready to play.',
    text: ['Hello,', '', 'The rain has stopped and the courts are ready to play.', '', 'If your time has already passed, write to Admin in the app or call the front desk and we will help you move it.', '', 'Thank you for your patience. We look forward to seeing you on court.', '', 'ProWorld Academy', '(561) 403-0008'] }
};
/* Who is on a court between now and `hours` from now: rentals, privates, and the academy players of the sessions in that window. */
async function rainWho(db, hours, now) {
  const n = CC.nowET(now); const a = n.h, b = n.h + (Number(hours) || 3); const date = n.date; const hit = (s, e) => s < b && e > a;
  const rentals = new Map(), privates = new Map(), academy = new Map();
  const st = await db.doc('backend/state').get(); const state = st.exists ? (st.data() || {}) : {};
  (state.bookings || []).forEach((x) => { if (x.date === date && hit(Number(x.start), Number(x.start) + Number(x.dur || 1)) && x.email) rentals.set(String(x.email).toLowerCase(), x.name || ''); });
  try { (await db.collection('rentals').where('date', '==', date).get()).docs.forEach((d) => { const x = d.data() || {}; if (x.status !== 'canceled' && hit(Number(x.start), Number(x.start) + Number(x.dur || 60) / 60) && x.email) rentals.set(x.email, x.name || ''); }); } catch (e) { /* none */ }
  let feed = { players: [] }; try { feed = await require('./feed').roster(db); } catch (e) { /* no contacts: the list is shorter */ }
  const mail = new Map((feed.players || []).map((p) => [p.id, String((p.parent && p.parent.email) || '').trim().toLowerCase()]));
  try { (await db.collection('familyPrivates').where('date', '==', date).get()).docs.forEach((d) => { const x = d.data() || {}; if (x.status === 'canceled' || !hit(Number(x.start), Number(x.start) + Number(x.dur || 60) / 60)) return; const e = x.email || mail.get(x.player) || ''; if (e) privates.set(e, x.playerName || ''); }); } catch (e) { /* none */ }
  (state.privates || []).forEach((x) => { if (x.date === date && hit(Number(x.start), Number(x.start) + Number(x.dur || 1))) { const e = mail.get(x.pid) || ''; if (e) privates.set(e, ''); } });
  sessionsOn(await CC.roster(db), date).forEach((s) => { if (hit(s.start, s.end)) s.players.forEach((p) => { const e = mail.get(p.id) || ''; if (e) academy.set(e, p.name || ''); }); });
  return { date, from: fmtT(a), to: fmtT(b), rentals: Array.from(rentals.keys()), privates: Array.from(privates.keys()), academy: Array.from(academy.keys()) };
}
async function rain(db, who, body, deps) {
  if (!who.owner && !who.admin && who.role !== 'desk') throw S.err(403, 'owner', 'The rain notice is sent by management or the front desk.');
  const ref = db.doc('settings/rain'); const cur = await ref.get(); const was = cur.exists ? (cur.data() || {}) : {}; const today = CAL.todayET();
  const on = !!(was.on && was.date === today);
  if (body.send !== 'rain' && body.send !== 'ready') { const w = await rainWho(db, body.hours); return { on, since: on ? was.at : 0, sent: on ? (was.emails || []).length : 0, rentals: w.rentals.length, privates: w.privates.length, academy: w.academy.length, from: w.from, to: w.to, texts: { rain: RAIN_TEXT.rain.text.join('\n'), ready: RAIN_TEXT.ready.text.join('\n') } }; }
  let emails = [];
  if (body.send === 'rain') { const w = await rainWho(db, body.hours); emails = Array.from(new Set(w.rentals.concat(w.privates).concat(body.academy === true ? w.academy : [])));
    await ref.set({ on: true, date: today, at: CLOCK(), by: who.email, emails: Array.from(new Set((on ? was.emails || [] : []).concat(emails))), academy: w.academy.length });
    try { if (deps && deps.tellStaff) await deps.tellStaff(`Rain: the courts are closed for now. ${emails.length} famil${emails.length === 1 ? 'y was' : 'ies were'} told (rentals and privates${body.academy === true ? ' and academy sessions' : ''}).${body.academy === true ? '' : ` Directors: ${w.academy.length} academy famil${w.academy.length === 1 ? 'y is' : 'ies are'} on the schedule in the next hours. Please get in touch with your groups.`}`); } catch (e) { /* nicety */ }
  } else { if (!on) throw S.err(400, 'rain', 'No rain notice is out today.'); emails = was.emails || []; await ref.set({ on: false, readyAt: CLOCK(), readyBy: who.email }, { merge: true });
    try { if (deps && deps.tellStaff) await deps.tellStaff('The rain has stopped and the courts are ready. The families who got the rain notice were told.'); } catch (e) { /* nicety */ } }
  const m = RAIN_TEXT[body.send]; let sent = 0;
  for (const e of emails) { try { await deps.tellFamily(e, { subject: m.subject, text: m.text.join('\n'), push: { title: m.subject, body: m.push, url: '/family', tag: 'rain' } }); sent++; } catch (err) { /* the next one */ } }
  return { ok: true, on: body.send === 'rain', sent, total: emails.length };
}

/* The rain call on one session (Dec 17, 2026, brief 2D): the coach of the block, a director or the desk says what happened: canceled
   before the start, under half played, or half or more played. The first two give every player booked on that session one make-up
   credit, present or not (a player marked away was not booked), every-day players too (Q35); the last gives nothing. The families are
   told by push and e-mail; the call is kept in rainCalls/<date>_<start> for Admin, with who made it and every credit it created. */
const RAIN_OUT = { before: 'Canceled before start', under: 'Under half played', over: 'Half or more played' };
async function rainSessions(db, date) {
  date = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : CAL.todayET();
  /* a plan with no hours of its own takes its program's (the staff test: 4:00 to 5:00 PM), so its session can get a rain call too */
  const CAT = require('./catalog'); const norm = (t) => { const m = /^(\d{1,2}:\d{2})\s*(AM|PM)?\s*[–-]\s*(\d{1,2}:\d{2})\s*(AM|PM)$/i.exec(String(t || '').trim()); return m ? `${m[1]} ${(m[2] || m[4]).toUpperCase()}-${m[3]} ${m[4].toUpperCase()}` : String(t || ''); };
  const roster = (await CC.roster(db)).map((p) => { const en = p.enroll || {}; if ((en.pbp && en.pbp.time) || en.time || !en.program) return p; const pr = CAT.program(en.program); return pr && pr.time ? Object.assign({}, p, { enroll: Object.assign({}, en, { time: norm(pr.time), programName: en.programName || pr.short }) }) : p; });
  const list = sessionsOn(roster, date).map((x) => ({ key: `${x.start}-${x.end}-${x.raw || x.label}`.replace(/[^A-Za-z0-9.-]/g, '_'), label: x.label, from: fmtT(x.start), to: fmtT(x.end), start: x.start, end: x.end, n: x.n, players: x.players }));
  let calls = []; try { calls = (await db.collection('rainCalls').where('date', '==', date).get()).docs.map((d) => d.data() || {}); } catch (e) { calls = []; }
  return { date, sessions: list.map((x) => { const c = calls.find((k) => k.key === x.key); return { key: x.key, label: x.label, from: x.from, to: x.to, n: x.n, called: c ? { outcome: c.outcome, words: RAIN_OUT[c.outcome] || '', by: c.byName || '', at: c.at, credits: c.credits || 0, everyDay: c.everyDay || 0, coach: c.coach || null } : null, hours: x.end - x.start }; }), _full: list };
}
async function rainCall(db, who, body, deps) {
  const FAMILY = require('./family'); const out = RAIN_OUT[body.outcome] ? body.outcome : ''; if (!out) throw S.err(400, 'outcome', 'Say what happened: canceled before start, under half played, or half or more played.');
  const r = await rainSessions(db, body.date); const ses = r._full.find((x) => x.key === String(body.key || '')); if (!ses) throw S.err(404, 'session', 'That session is not on today\'s schedule.');
  if (r.date > CAL.todayET()) throw S.err(400, 'date', 'A rain call is made on the day.');
  /* R-020, step 2 (Dec 22, 2026): the same call says what the coaches worked, so their pay follows the call: the full shift, part of it, or nothing. */
  const cm = body.coach && ['full', 'partial', 'zero'].includes(body.coach.mode) ? body.coach.mode : ''; const len = Number(ses.end) - Number(ses.start); const ch = cm === 'partial' ? Math.round(Number(body.coach.hours) * 4) / 4 : 0;
  if (cm === 'partial' && !(ch > 0 && ch < len)) throw S.err(400, 'hours', `Part of the shift is more than 0 and less than ${len} hours. Pick the full shift or a rain out with no hours.`);
  const ref = db.doc(`rainCalls/${r.date}_${ses.key}`); const had = await ref.get(); if (had.exists) throw S.err(409, 'called', `This session already has a rain call: ${RAIN_OUT[(had.data() || {}).outcome] || ''}.`);
  let marks = []; try { marks = (await db.collection('familyDays').where('date', '==', r.date).get()).docs.map((d) => d.data() || {}); } catch (e) { marks = []; }
  const away = new Set(marks.filter((m) => m.kind === 'away').map((m) => m.player)); const booked = ses.players.filter((p) => !away.has(p.id));
  let feed = { players: [] }; try { feed = await require('./feed').roster(db); } catch (e) { feed = { players: [] }; }
  const mail = new Map((feed.players || []).map((p) => [p.id, String((p.parent && p.parent.email) || '').trim().toLowerCase()]));
  const given = []; let told = 0; let everyDay = 0;
  /* RAIN OUT (owners, Antonio and Lorenzo, Dec 20, 2026): less than half the class played and every player gets a MAKE-UP session.
     Always "make-up", never "credit" and never money. Only for plans of 1 to 4 days a week: a family that trains 5 days has no free
     day to make it up on, so it gets none (a parent who still wants one asks Admin). This replaces the Dec 17 rule that gave it to an every-day player too. */
  let full = new Map(); try { full = new Map((await CC.roster(db)).map((q) => [q.id, q])); } catch (e) { full = new Map(); }
  const daysA = (p) => { const en = ((full.get(p.id) || p).enroll) || {}; const d = (Array.isArray(en.days) ? en.days : []).map((x) => String(x).slice(0, 3).toLowerCase()).filter((x) => DOW3.includes(x)); return d.length ? new Set(d).size : 5; };
  if (out !== 'over') for (const p of booked) {
    if (daysA(p) >= 5) { everyDay++; continue; }
    const g = await FAMILY.grantCredit(db, p, { date: r.date, source: 'rain', reason: `${RAIN_OUT[out]} · ${ses.label} ${ses.from}`, by: who.email }); if (!g.fresh) continue; given.push(p.id);
    const short = String(p.name || '').split(' ')[0] || 'Your player'; const until = new Date(g.until + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const said = `Rain: today's ${ses.from} session was ${out === 'before' ? 'canceled' : 'cut short'}. ${short} got 1 make-up session, use by ${until}.`;
    const e = mail.get(p.id) || ''; if (e && deps && deps.tellFamily) { try { await deps.tellFamily(e, { subject: `ProWorld: rain, ${short} got a make-up session`, text: `${said}\n\nOpen the app and tap Book now to pick the session.\n\nProWorld Academy`, push: { title: 'Rain: 1 make-up session', body: said, url: '/family', tag: 'rain-' + p.id } }); told++; } catch (err) { /* the next one */ } }
  }
  await ref.set({ date: r.date, key: ses.key, label: ses.label, from: ses.from, to: ses.to, outcome: out, by: who.email, byName: who.name || who.email, at: CLOCK(), booked: booked.length, credits: given.length, everyDay, players: given, start: Number(ses.start), end: Number(ses.end), coach: cm ? { mode: cm, hours: cm === 'partial' ? ch : cm === 'zero' ? 0 : len } : null });
  try { if (deps && deps.tellDesk) await deps.tellDesk(`Rain out by ${who.name || who.email}: ${ses.label} ${ses.from}, ${RAIN_OUT[out].toLowerCase()}. ${given.length} make-up session${given.length === 1 ? '' : 's'} given, ${told} famil${told === 1 ? 'y' : 'ies'} told.${everyDay ? ` ${everyDay} player${everyDay === 1 ? ' trains' : 's train'} 5 days a week: no make-up.` : ''}`); } catch (e) { /* nicety */ }
  return { ok: true, outcome: out, words: RAIN_OUT[out], booked: booked.length, credits: given.length, makeups: given.length, everyDay, told, coach: cm ? { mode: cm, hours: cm === 'partial' ? ch : cm === 'zero' ? 0 : len } : null };
}

/* ── the academy's courts, worked out from who is enrolled ── */
/* The sessions of a day: the players who train that weekday, grouped by their hours. Mornings and the 2 pm session play two to a
   court; after school starts at two and may go up to four when courts are short; 10 and under play four to a court. */
/* F-138 (Dec 21, 2026): a program's name carries the term it was first sold in ("Full Time Program | Fall 2026"). On a roster that reads as
   the wrong term from January on, so the session is named without it. The session's key keeps the full name, so marks already saved stay attached. */
function plainName(n) { return String(n || '').replace(/\s*\|\s*(Fall|Spring|Summer|Winter)\s+20\d\d\s*$/i, '').trim() || String(n || ''); }
/* Players per court (Antonio, Dec 21, 2026): "always 2 players per court"; "the directors of each group can decide how many players per
   court". The number a director sets on a group (groups/<id>.perCourt, 1 to 8) is used for the sessions that are mostly that group's players;
   with no number set it is 2, and 4 for 10 and under, as before. Ten players at 2 a court is 5 courts. */
const perOf = (v) => { const n = Math.round(Number(v)); return n >= 1 && n <= 8 ? n : 0; };
async function perCourtRules(db) { const out = {}; try { const s = await db.collection('groups').get(); s.docs.forEach((d) => { const n = perOf((d.data() || {}).perCourt); if (n) out[d.id] = n; }); } catch (e) { /* the usual numbers */ } return out; }
/* A day with no program sessions (F-165, Dec 22, 2026: the coach's roster listed the Full Time players on Dec 21, inside the winter
   break, while Admin, Attendance said 0 expected). Inside a break, or on a day the academy is shut, the weekly program hours do not
   run; a plan whose name says camp stays, as on the Courts page. The dates are the ones in billing-rules.json. */
function dayOff(date) {
  const R = CAL.RULES || {}; if (!isDate(date)) return null;
  if (((R.academy_closed && R.academy_closed.dates) || []).includes(date) || (R.closed_days || []).includes(date)) return { closed: true, label: 'The academy is closed', note: 'The academy is closed today.' };
  const b = (R.breaks || []).find((x) => date >= x.from && date <= x.to);
  return b ? { closed: false, label: b.label, note: `${b.label}: no program sessions today. Camps and privates only.` } : null;
}
function sessionsOn(players, date, rules) {
  const w = DOW3[CAL.dow(date)]; const by = new Map(); const off = dayOff(date);
  for (const p of players) {
    if (off && (off.closed || !/camp/i.test(String(((p.enroll || {}).programName) || ((p.enroll || {}).programShort) || ((p.enroll || {}).program) || '')))) continue;
    const en = p.enroll || {}; let rs = CC.ranges((en.pbp && en.pbp.time) || en.time || ''); if (!rs.length) continue;
    let days = (Array.isArray(en.days) ? en.days : []).map((d) => String(d).slice(0, 3).toLowerCase()).filter((d) => DOW3.includes(d)); if (!days.length) days = ['mon', 'tue', 'wed', 'thu', 'fri'];
    if (!days.includes(w)) continue;
    rs = CC.rangesOn(en, w);   // Nov 21, 2026: 10 & Under trains in the afternoon on weekdays and in the morning on Saturday
    const prog = String(en.programName || en.programShort || en.program || ''); const u10 = /10\s*(&|and)?\s*u|under\s*10|u\s*10|red ball|orange ball|green ball/i.test(prog);
    if (/soccer|fitness|mental/i.test(prog)) continue;
    rs.forEach((r) => { const k = (u10 ? 'u10' : 'reg') + '|' + r[0] + '|' + r[1]; if (!by.has(k)) by.set(k, { u10, start: r[0], end: r[1], players: [], progs: new Map(), groups: new Map() }); const s = by.get(k); s.players.push({ id: p.id, name: p.name || '' }); if (p.group) s.groups.set(String(p.group), (s.groups.get(String(p.group)) || 0) + 1); if (prog) s.progs.set(prog, (s.progs.get(prog) || 0) + 1); });
  }
  return Array.from(by.values()).map((s) => { const top = Array.from(s.progs.entries()).sort((a, b) => b[1] - a[1])[0]; const gid = (Array.from(s.groups.entries()).sort((a, b) => b[1] - a[1])[0] || [''])[0]; const set = perOf(rules && rules[gid]); const per = set || (s.u10 ? 4 : 2); const max = Math.max(per, s.u10 || s.start >= 15 ? 4 : 2);
    return { label: s.u10 ? '10 and under' : (top ? plainName(top[0]) : s.start < 12 ? 'Morning session' : s.start < 15 ? 'Afternoon session' : 'After school'), start: s.start, end: s.end, n: s.players.length, players: s.players, per, max, want: Math.ceil(s.players.length / per), least: Math.ceil(s.players.length / max), group: gid, perSet: set, raw: s.u10 ? '' : (top ? top[0] : '') }; })
    .sort((a, b) => a.start - b.start || b.n - a.n);
}
/* the half hours a session touches: 7:45 to 9:45 takes 7:30 to 10:00 */
const span = (s) => { const a = Math.floor(s.start * 2) / 2, b = Math.ceil(s.end * 2) / 2; return COURTS.halves(a, b - a); };
const isAcademyBlock = (b) => !(b.tag ? b.tag !== 'academy' : (b.private || b.event));
/* The plan for one day. Nothing is written. A court counts as taken when a tournament, maintenance, a rental or a private has it;
   the academy's own fixed blocks do not count, the plan replaces them. A group stays inside one bank when a bank can take it. */
async function plan(db, date) {
  if (!isDate(date)) throw S.err(400, 'date', 'Pick a day.');
  const st = await db.doc('backend/state').get(); const state = st.exists ? (st.data() || {}) : {};
  if (!Array.isArray(state.blocks)) throw S.err(503, 'schedule', 'The court schedule is not available right now.');
  const hard = Object.assign({}, state, { blocks: state.blocks.filter((b) => !isAcademyBlock(b)) });
  const holds = (await COURTS.holdsOn(db, date)).filter((x) => x.what !== 'academy'); const held = new Set(holds.map((x) => x.court + '|' + x.h));
  const courts = COURTS.COURTS.filter((c) => c.kind === 'tennis' && !c.soon); const banks = []; courts.forEach((c) => { let b = banks.find((x) => x.id === c.bank); if (!b) { b = { id: c.bank, courts: [] }; banks.push(b); } b.courts.push(c); });
  const used = []; void banks; const sessions = sessionsOn(await CC.roster(db), date, await perCourtRules(db));
  const out = sessions.map((s, i) => {
    const hs = span(s);
    const open = (c) => hs.every((h) => h >= COURTS.OPEN_H && h < COURTS.END_H && !COURTS.blockAt(hard, c.id, date, h) && !COURTS.bookingAt(hard, c.id, date, h) && !held.has(c.id + '|' + h)) && !used.some((u) => u.court === c.id && hs.includes(u.h));
    // every run of `want` free courts, in the order they stand on the campus: the one inside a single bank wins (the smallest bank
    // that can take the group, so the big banks stay whole); when no bank can, the run that spans the fewest banks and the least ground
    const free = courts.filter(open); const idx = (c) => COURTS.COURTS.indexOf(c); const size = Math.min(s.want, free.length); let got = [];
    if (size) { const inBank = (id) => free.filter((c) => c.bank === id).length; let best = null;
      for (let i = 0; i + size <= free.length; i++) { const part = free.slice(i, i + size); const nb = new Set(part.map((c) => c.bank)).size; const score = [nb, idx(part[size - 1]) - idx(part[0]), nb === 1 ? inBank(part[0].bank) : 0, i];
        if (!best || score.some((v, k) => v !== best.score[k]) && score.find((v, k) => v !== best.score[k]) < best.score[score.findIndex((v, k) => v !== best.score[k])]) best = { part, score }; }
      got = best.part; }
    got.forEach((c) => hs.forEach((h) => used.push({ court: c.id, h })));
    const per = got.length ? Math.ceil(s.n / got.length) : 0;
    return { ref: 'plan_' + date + '_' + i, label: s.label, start: s.start, end: s.end, time: fmtT(s.start) + ' – ' + fmtT(s.end), players: s.n, want: s.want, courts: got.map((c) => c.id), courtNames: got.map((c) => c.name).join(', '), perCourt: per,
      note: !got.length ? 'No court is free at this time.' : got.length < s.least ? `Short of courts: ${per} players a court.` : got.length < s.want ? `Courts are tight: ${per} players a court.` : new Set(got.map((c) => c.bank)).size > 1 ? 'Split over two banks.' : '' };
  });
  return { date, day: dayText(date), sessions: out, fixed: state.blocks.filter(isAcademyBlock).length };
}
/* Put the plan on the courts: last plan of that day out, this one in. Privates and rentals booked meanwhile win. */
async function applyPlan(db, who, body) {
  if (!who.owner && !who.admin && !who.director) throw S.err(403, 'director', 'The court plan is set by a director or management.');
  const from = String(body.date || ''); const days = Math.min(Math.max(Number(body.days) || 1, 1), 14); const out = [];
  for (const date of each(from, CAL.addDays(from, days - 1))) {
    const p = await plan(db, date);
    const old = (await db.collection('courtHolds').where('date', '==', date).get()).docs.filter((d) => (d.data() || {}).what === 'academy'); for (const d of old) await d.ref.delete();
    let n = 0;
    for (const s of p.sessions) for (const court of s.courts) for (const h of span(s)) {
      const ref = db.doc('courtHolds/' + COURTS.holdId(date, court, h));
      try { await db.runTransaction(async (t) => { const was = await t.get(ref); if (was.exists) return; t.set(ref, { date, court, h, ref: s.ref, what: 'academy', label: `${s.label} · ${s.players} players`, coach: '', player: '', by: who.email || 'plan', at: CLOCK() }); n++; }); } catch (e) { /* that half hour stays as it is */ }
    }
    out.push({ date, sessions: p.sessions.length, halfHours: n });
  }
  return { ok: true, days: out };
}
async function clearPlan(db, who, body) {
  if (!who.owner && !who.admin && !who.director) throw S.err(403, 'director', 'The court plan is set by a director or management.');
  const date = String(body.date || ''); if (!isDate(date)) throw S.err(400, 'date', 'Pick a day.');
  const old = (await db.collection('courtHolds').where('date', '==', date).get()).docs.filter((d) => (d.data() || {}).what === 'academy'); for (const d of old) await d.ref.delete();
  return { ok: true, removed: old.length };
}
/* Every night, when settings/courtPlan.auto is on: the next seven days. */
async function nightly(db, log) {
  let cfg = {}; try { const s = await db.doc('settings/courtPlan').get(); cfg = s.exists ? (s.data() || {}) : {}; } catch (e) { return { ran: false }; }
  if (cfg.auto !== true) return { ran: false };
  const out = await applyPlan(db, { owner: true, email: 'plan' }, { date: CAL.todayET(), days: 7 }); if (log) log('court plan: ' + JSON.stringify(out.days)); return { ran: true, days: out.days };
}
async function planAuto(db, who, body) { if (!who.owner) throw S.err(403, 'owner', 'Only an owner switches the nightly plan.'); await db.doc('settings/courtPlan').set({ auto: body.on === true, by: who.email, at: CLOCK() }, { merge: true }); return { ok: true, auto: body.on === true }; }
async function planState(db) { try { const s = await db.doc('settings/courtPlan').get(); return { auto: !!(s.exists && (s.data() || {}).auto === true) }; } catch (e) { return { auto: false }; } }

module.exports = { RENT, sessionsOn, dayOff, perCourtRules, calLink, rainSessions, rainCall, RAIN_OUT, scope, week, setHours, setOff, askOff, decideOff, withdrawOff, coachPlayers, coachSlots, coachBook, coachCancel, rentSlots, rentBook, rentKey, rentConfirm, rentSweep, rentCancel, rentList, rentMine, rentFree, RENT, rain, rainWho, RAIN_TEXT, sessionsOn, plan, applyPlan, clearPlan, nightly, planAuto, planState, DOWN,
  _clock: (f) => { CLOCK = f || (() => Date.now()); } };
