/* ONE ANSWER TO "WHAT PROGRAM, WHICH DAYS" (F-124, Dec 22, 2026). The enrollment on the player's record (players/<id>.enroll) decides:
     program   enroll.program, else the program whose Play by Point name is on the record ("10 & Under Advanced | Fall 2026" is U10)
     label     the name families read on the website (U10, U8, U4, Full Time), so coaches, Admin and parents say the same word
     days      enroll.days. A child who books by the session has no fixed days: `bySession`
     hasPlan   false when no enrollment is on file. The coaches' group is then shown as a group and is never proof of a program.
   The group (as, ft, u10) stays the coaches' own: where a child is placed on the board. `setDays` is the one place Admin
   changes the days of a child whose days are not part of a plan charged in the app. */
'use strict';
const CAT = require('./catalog');
const nm = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();
const DAY = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
function idOf(p) {
  const en = (p && p.enroll) || {}; if (en.program) return String(en.program);
  const n = nm(en.programName); if (!n) return '';
  const x = CAT.PROGRAMS.find((k) => nm(k.name) === n || (Array.isArray(k.aka) && k.aka.some((a) => nm(a) === n))); return x ? x.id : '';
}
function labelOf(p) {
  const en = (p && p.enroll) || {}; const id = idOf(p); const x = id ? CAT.program(id) : null;
  if (x) return CAT.display(x.short);
  return CAT.display(String(en.programName || en.programShort || '').replace(/\s*\|\s*(Fall|Spring|Summer|Winter)\s+20\d\d\s*$/i, ''));
}
const daysOf = (p) => { const en = (p && p.enroll) || {}; return [...new Set((Array.isArray(en.days) ? en.days : []).map((d) => DAY[String(d).slice(0, 3).toLowerCase()]).filter(Boolean))]; };
const bySession = (p) => { const en = (p && p.enroll) || {}; return (!!(en.pbp && en.pbp.bySession) || en.kind === 'pack') && !daysOf(p).length; };   // days written on the record win
function of(p) { const id = idOf(p), label = labelOf(p); return { id, label, days: daysOf(p), bySession: bySession(p), hasPlan: !!(id || label) }; }
const ORDER = Object.values(DAY);
/* Admin, a player's card, Training days (before Dec 22, 2026 the change stayed on the Admin page and no other screen saw it). */
async function setDays(db, who, body) {
  const S = require('./stripe');
  if (!(who.owner || who.admin || who.director || who.role === 'desk')) throw S.err(403, 'admin', 'Admin only.');
  const id = S.clean(body && body.player, 80); const ref = db.doc('players/' + (id || '-')); const s = await ref.get(); if (!id || !s.exists) throw S.err(404, 'player', 'That player is not on the roster.');
  const p = s.data() || {}; if (!Array.isArray(body.days)) throw S.err(400, 'days', 'Pick the training days.');
  const days = ORDER.filter((d) => daysOf({ enroll: { days: body.days } }).includes(d));
  const en = p.enroll || {};
  if (en.subscription && en.kind === 'monthly' && require('./daychange').table(CAT.program(en.program)).some((x) => x.id === en.plan)) throw S.err(409, 'plan', 'This plan is charged in the app and its price follows the days. The family changes the days in the app, under the plan.');
  if (!days.length && !(en.pbp && en.pbp.bySession) && en.kind !== 'pack') throw S.err(400, 'days', 'Keep at least one training day.');
  await ref.set({ enroll: { days, daysBy: who.email || '', daysAt: Date.now() }, updatedAt: Date.now() }, { merge: true });
  try { require('./coachcal')._reset(); } catch (e) { /* read again in five minutes */ }
  return { ok: true, player: id, days, was: daysOf(p) };
}
module.exports = { setDays, of, idOf, labelOf, daysOf, bySession };
