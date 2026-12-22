'use strict';
/* Timesheets (payroll plan, step 3 of 3; approved Dec 21, 2026). Coaches, fitness and maintenance staff log their shifts; a manager
   approves them; approved shifts are what the payroll engine pays an hourly worker from.

     shifts/<id>   { key, name, email, date, position, start, end, breakMin, hours, source: 'typed' | 'calendar' | 'desk',
                     status: 'submitted' | 'approved' | 'rejected', note, by, at, decidedBy, decidedAt, reason,
                     carry: true (logged after its pay period was marked paid: it is paid in the next open period),
                     paidIn: '<from>_<to>' (set when the period that paid it is marked paid) }

   Who does what (the owners' answers, Dec 21):
     - A worker logs their own shifts, for the positions on their pay profile, for a day that has come. Court sessions on their calendar
       are offered ready to confirm, so a coach does not type them twice.
     - A director approves the shifts of their own group; the owners approve everybody else's (and can approve anything).
     - An owner or an administrator enters the shifts of a worker who has no login.
     - A shift logged after its period was marked paid is flagged and carried into the next period.
   Until somebody logs a shift in a period, the payroll engine keeps reading that coach's hours from the calendar, as before. */
const S = require('./stripe');
const CAL = require('./calendar');
const CC = require('./coachcal');
const PP = require('./payprofile');
const { fold, isDate, DOW3 } = CC;

let CLOCK = () => Date.now();
let TODAY = () => CAL.todayET();
const r2 = (n) => Math.round(n * 100) / 100;
const GROUP_POS = { ft: 'fullday', as: 'afterschool', u10: 'u10', tour: 'tour', camp: 'camps', campers: 'camps' };
const posOfGroup = (g) => GROUP_POS[String(g || '').toLowerCase()] || 'fullday';
const BACK_DAYS = 62;
const fmtH = (h) => CC.fmtT(h);

/* Who this person is on the payroll: their pay profile (by e-mail, then by name), else the coach of that name, else their name. */
async function meOf(db, who) {
  const email = String(who.email || '').toLowerCase(); const profiles = []; (await db.collection('payProfiles').get()).docs.forEach((d) => profiles.push(Object.assign({}, d.data() || {}, { key: d.id })));
  let coaches = []; try { coaches = await CC.coaches(db); } catch (e) { coaches = []; }
  let p = profiles.find((x) => x.email && x.email === email); const coach = coaches.find((c) => CC.sameCoach(c.key, who.name || ''));
  if (!p && coach) p = profiles.find((x) => x.key === coach.key); if (!p) p = profiles.find((x) => x.key === fold(who.name || ''));
  const key = p ? p.key : coach ? coach.key : fold(who.name || email.split('@')[0]);
  return { key, name: (p && p.name) || who.name || email, profile: p || null, coach: !!coach || coaches.some((c) => c.key === key), profiles, coaches };
}
/* the groups this person directs (the Coach Board), as positions */
async function directs(db, who) {
  const out = new Set(); if (String(who.role || '') !== 'director' && !who.director) return out; const me = String(who.email || '').toLowerCase();
  try { (await db.collection('groups').get()).docs.forEach((d) => { const g = d.data() || {}; if ((Array.isArray(g.directors) ? g.directors : []).some((e) => String(e).toLowerCase() === me)) out.add(posOfGroup(d.id)); }); } catch (e) { /* none */ }
  return out;
}
const isAdmin = (who) => who.owner || String(who.role || '') === 'admin' || who.admin === true;
function range(body) {
  let from = String((body && body.from) || ''), to = String((body && body.to) || ''); const t = TODAY();
  if (!isDate(from) || !isDate(to) || to < from) { const d = Number(t.slice(8)); from = t.slice(0, 8) + (d <= 15 ? '01' : '16'); to = d <= 15 ? t.slice(0, 8) + '15' : lastDay(t); }
  return { from, to };
}
const lastDay = (date) => { const [y, m] = date.split('-').map(Number); return `${date.slice(0, 8)}${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`; };
async function lockedOn(db, date) { try { return (await db.collection('payPeriods').where('to', '>=', date).get()).docs.some((d) => (d.data() || {}).from <= date); } catch (e) { return false; } }
const pub = (id, x) => ({ id, key: x.key, name: x.name, date: x.date, position: x.position, start: x.start, end: x.end, time: `${fmtH(x.start)} – ${fmtH(x.end)}`, breakMin: x.breakMin || 0, hours: x.hours, source: x.source || 'typed', status: x.status, note: x.note || '', reason: x.reason || '', carry: x.carry === true, paid: !!x.paidIn, by: x.by || '' });

/* The court sessions on a coach's calendar that are not on the timesheet yet, by position: ready to confirm. */
async function suggest(db, key, from, to, have) {
  const t = TODAY(); const end = to < t ? to : t; if (end < from) return [];
  const players = (await CC.roster(db)).filter((p) => [p.coach, p.coach2, p.coach3].some((c) => c && CC.sameCoach(key, c))); if (!players.length) return [];
  const cal = await CC.calDoc(db, key); const out = []; const groups = [...new Set(players.map((p) => posOfGroup(p.group)))];
  for (let d = from; d <= end; d = CAL.addDays(d, 1)) { const dk = CC.dayKind(d); if (!dk.sessions) continue; const off = ((cal && cal.off) || []).filter((o) => o && o.date === d);
    groups.forEach((g) => { const rs = (CC.academyHours(players.filter((p) => posOfGroup(p.group) === g), key)[DOW3[CAL.dow(d)]] || []).map(([a, b]) => [a, dk.until != null ? Math.min(b, dk.until) : b]).filter((x) => x[1] > x[0]);
      rs.forEach(([a, b]) => { if (off.some((o) => Number(o.start) < b && Number(o.end) > a)) return; if (have.some((s) => s.date === d && s.status !== 'rejected' && s.start < b && s.end > a)) return; out.push({ date: d, position: g, start: a, end: b, time: `${fmtH(a)} – ${fmtH(b)}`, hours: r2(b - a) }); }); }); }
  return out;
}

/* What a person sees: their shifts of the period, what is ready to confirm, and what they may do. */
async function view(db, who, body) {
  const { from, to } = range(body); const me = await meOf(db, who); const pos = await PP.positions(db); const admin = isAdmin(who);
  const forKey = admin && body && body.worker ? fold(body.worker) : me.key; const prof = me.profiles.find((p) => p.key === forKey) || null;
  const allowed = prof && prof.positions && prof.positions.length ? pos.filter((p) => prof.positions.includes(p.id)) : pos;
  const mine = []; (await db.collection('shifts').where('key', '==', forKey).get()).docs.forEach((d) => { const x = d.data() || {}; if ((x.date >= from && x.date <= to) || (x.carry && !x.paidIn && x.date < from)) mine.push(pub(d.id, x)); });
  mine.sort((a, b) => (b.date + String(b.start).padStart(5, '0')).localeCompare(a.date + String(a.start).padStart(5, '0')));
  const sug = await suggest(db, forKey, from, to, mine); const dir = await directs(db, who);
  const workers = admin ? me.profiles.filter((p) => p.active !== false && p.payType !== 'excluded').map((p) => ({ key: p.key, name: p.name })).concat(me.coaches.filter((c) => !me.profiles.some((p) => p.key === c.key)).map((c) => ({ key: c.key, name: c.name }))).sort((a, b) => a.name.localeCompare(b.name)) : [];
  return { me: { key: me.key, name: me.name }, worker: { key: forKey, name: (prof && prof.name) || (me.coaches.find((c) => c.key === forKey) || {}).name || me.name }, from, to, today: TODAY(), positions: allowed.map((p) => ({ id: p.id, label: p.label })),
    shifts: mine, suggest: sug, totals: { approved: r2(mine.filter((s) => s.status === 'approved').reduce((n, s) => n + s.hours, 0)), waiting: r2(mine.filter((s) => s.status === 'submitted').reduce((n, s) => n + s.hours, 0)) },
    canApprove: !!who.owner || dir.size > 0, canEnterFor: admin, workers };
}

function shape(body, allowed) {
  const date = String(body.date || ''); if (!isDate(date)) throw S.err(400, 'date', 'Pick the day.'); const t = TODAY();
  if (date > t) throw S.err(400, 'date', 'Log a shift once the day has come.'); if (date < CAL.addDays(t, -BACK_DAYS)) throw S.err(400, 'date', 'That day is too far back. Ask an owner.');
  const start = Number(body.start), end = Number(body.end); if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > 24 || !(end > start)) throw S.err(400, 'time', 'The end is before the start.');
  const breakMin = Math.round(Number(body.breakMin) || 0); if (breakMin < 0 || breakMin >= (end - start) * 60) throw S.err(400, 'break', 'The break is longer than the shift.');
  const position = String(body.position || ''); if (!allowed.some((p) => p.id === position)) throw S.err(400, 'position', 'Pick what you worked as.');
  return { date, start: r2(start), end: r2(end), breakMin, position, hours: r2((end - start) - breakMin / 60), note: S.clean(body.note, 200) };
}
/* Log one shift (or correct one that is not approved yet). An owner or an administrator may log it for somebody else. */
async function save(db, who, body) {
  const me = await meOf(db, who); const admin = isAdmin(who); const pos = await PP.positions(db);
  const forKey = admin && body.worker ? fold(body.worker) : me.key; const other = forKey !== me.key;
  const prof = me.profiles.find((p) => p.key === forKey) || null; const coach = me.coaches.find((c) => c.key === forKey);
  if (other && !prof && !coach) throw S.err(404, 'worker', 'Who is the shift for? Set up their pay profile first.');
  const allowed = prof && prof.positions && prof.positions.length ? pos.filter((p) => prof.positions.includes(p.id)) : pos; const s = shape(body, allowed);
  const all = (await db.collection('shifts').where('key', '==', forKey).get()).docs; const id = S.clean(body.id, 80); let ref = db.collection('shifts').doc();
  if (id) { const old = all.find((d) => d.id === id); if (!old) throw S.err(404, 'shift', 'Not found.'); const x = old.data() || {}; if (x.status === 'approved' || x.paidIn) throw S.err(409, 'approved', 'That shift is approved already. Ask your manager to change it.'); ref = db.doc('shifts/' + id); }
  if (all.some((d) => { const x = d.data() || {}; return d.id !== id && x.date === s.date && x.status !== 'rejected' && x.start < s.end && x.end > s.start; })) throw S.err(409, 'overlap', 'There is already a shift at that time on that day.');
  const carry = await lockedOn(db, s.date); const byOwner = !!who.owner && other;
  const rec = Object.assign({ key: forKey, name: (prof && prof.name) || (coach && coach.name) || me.name, email: other ? ((prof && prof.email) || '') : String(who.email || '').toLowerCase(), source: other ? 'desk' : (body.source === 'calendar' ? 'calendar' : 'typed'), status: byOwner ? 'approved' : 'submitted', by: who.email || '', at: CLOCK(), carry }, s, byOwner ? { decidedBy: who.email || '', decidedAt: CLOCK() } : {});
  await ref.set(rec); return { ok: true, shift: pub(ref.id, rec), carry };
}
/* Confirm the sessions offered from the calendar, all at once. */
async function confirm(db, who, body) {
  const items = Array.isArray(body && body.items) ? body.items.slice(0, 60) : []; let saved = 0; const skipped = [];
  for (const it of items) { try { await save(db, who, Object.assign({}, it, { source: 'calendar', id: '', worker: body.worker })); saved++; } catch (e) { skipped.push(`${it.date}: ${e.message}`); } }
  return { ok: true, saved, skipped };
}
async function remove(db, who, body) {
  const me = await meOf(db, who); const ref = db.doc('shifts/' + S.clean(body && body.id, 80)); const s = await ref.get(); if (!s.exists) throw S.err(404, 'shift', 'Not found.'); const x = s.data() || {};
  if (x.paidIn) throw S.err(409, 'paid', 'That shift is in a period already marked paid.'); if (!who.owner) { if (x.key !== me.key && !(isAdmin(who) && x.source === 'desk')) throw S.err(403, 'shift', 'That is not your shift.'); if (x.status === 'approved') throw S.err(409, 'approved', 'That shift is approved already. Ask your manager.'); }
  await ref.delete(); return { ok: true };
}
/* What waits for this manager: a director sees their own group's shifts (never their own); an owner sees all of them. */
async function queue(db, who) {
  const dir = await directs(db, who); if (!who.owner && !dir.size) throw S.err(403, 'manager', 'Approving shifts is for the directors and the owners.');
  const me = await meOf(db, who); const pos = await PP.positions(db); const label = (id) => (pos.find((p) => p.id === id) || { label: id }).label; const waiting = [], done = []; const since = CAL.addDays(TODAY(), -10);
  (await db.collection('shifts').where('date', '>=', CAL.addDays(TODAY(), -BACK_DAYS)).get()).docs.forEach((d) => { const x = d.data() || {}; const mineToDecide = who.owner || (dir.has(x.position) && x.key !== me.key); if (!mineToDecide) return;
    const row = Object.assign(pub(d.id, x), { positionLabel: label(x.position) }); if (x.status === 'submitted') waiting.push(row); else if (x.date >= since) done.push(row); });
  const order = (a, b) => (a.name + a.date).localeCompare(b.name + b.date); return { waiting: waiting.sort(order), done: done.sort(order).slice(0, 80), level: who.owner ? 'owner' : 'director' };
}
async function decide(db, who, body) {
  const ref = db.doc('shifts/' + S.clean(body && body.id, 80)); const s = await ref.get(); if (!s.exists) throw S.err(404, 'shift', 'Not found.'); const x = s.data() || {};
  if (x.paidIn) throw S.err(409, 'paid', 'That shift is in a period already marked paid.');
  if (!who.owner) { const dir = await directs(db, who); const me = await meOf(db, who); if (!dir.has(x.position)) throw S.err(403, 'manager', 'A director approves the shifts of their own group. The owners approve the rest.'); if (x.key === me.key) throw S.err(403, 'own', 'Somebody else approves your own shifts.'); }
  const ok = body.ok === true; const reason = S.clean(body.reason, 200); if (!ok && !reason) throw S.err(400, 'reason', 'Say why, in a few words, so they can fix it.');
  const carry = x.carry === true || await lockedOn(db, x.date);
  await ref.set({ status: ok ? 'approved' : 'rejected', reason: ok ? '' : reason, decidedBy: who.email || '', decidedAt: CLOCK(), carry }, { merge: true }); return { ok: true, status: ok ? 'approved' : 'rejected', carry };
}
/* My Pay: one person's own row of the period, read only. */
async function myPay(db, who, body) {
  const { from, to } = range(body); const me = await meOf(db, who); const P2 = require('./payroll2'); const d = await P2.sheet(db, from, to);
  const r = d.rows.find((x) => x.key === me.key) || null;
  return { from, to, name: me.name, locked: d.locked === true, open: d.open === true, row: r ? { status: r.status, via: r.via, hours: r.hours, privates: r.privates, privateHours: r.privateHours, pendingShifts: r.pendingShifts || 0, total: r.total, toPay: r.toPay, owedBack: r.owedBack, source: r.hoursFrom || '', lines: r.lines.filter((l) => !l.pass), lessons: r.lessons.filter((l) => l.state !== 'booked').map((l) => ({ date: l.date, start: l.start, minutes: l.minutes, player: l.player, state: l.state, pay: l.pay, why: l.why })) } : null, hasProfile: !!me.profile };
}

module.exports = { view, save, confirm, remove, queue, decide, myPay, meOf, directs, suggest, posOfGroup, _clock: (f) => { CLOCK = f || (() => Date.now()); }, _today: (f) => { TODAY = f || (() => CAL.todayET()); } };
