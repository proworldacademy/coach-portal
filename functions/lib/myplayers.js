'use strict';
/* R-028 "My players" (Antonio, Dec 18, 2026: "each coach sees the parents' phone for their players. Unpaid flag: no, that's just
   for admin, not for coaches."). For the coach who asks, their own players only: the plan, the training days, the sessions left
   and the parent to call. Nothing about money: no price, no balance, no unpaid flag — by decision, and held by a test.
   A director sees the players of the coaches in their group as well; an owner or administrator sees the players on their own
   name (the whole roster is the Coach Board's job). Read only. */
const CAL = require('./calendar');
const CC = require('./coachcal');
const SCHED = require('./schedule');
const LEDGER = require('./ledger');

const DAY = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const digits = (v) => String(v || '').replace(/[^\d+]/g, '');

async function list(db, who, opts) {
  const today = (opts && opts.today) || CAL.todayET(); const month = today.slice(0, 7);
  const sc = await SCHED.scope(db, who);
  const keys = (who.owner || who.admin) ? (sc.own ? [sc.own] : []) : sc.keys;
  if (!keys.length) return { today, players: [], note: 'No players are on your name yet.' };
  /* the key first, the name on the record second: sameCoach compares the key with the FIRST NAME of the record's coach. The other way
     round (until Dec 20, 2026) a player whose record says "Lee Coach" in full was nobody's, so that coach saw no players at all. */
  const mineIs = (p) => keys.some((k) => CC.sameCoach(k, p.coach) || CC.sameCoach(k, p.coach2));
  const mine = (await CC.roster(db)).filter(mineIs).sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))).slice(0, 80);
  const players = await Promise.all(mine.map(async (p) => {
    const en = p.enroll || {};
    let parent = '', phone = '', more = [];
    try { const c = await db.doc(`players/${p.id}/private/contact`).get(); const d = c.exists ? (c.data() || {}) : {};
      parent = String(d.guardian || '').slice(0, 80); phone = digits(d.phone).slice(0, 20);
      more = (Array.isArray(d.extra) ? d.extra : []).map((e) => ({ name: String((e && e.name) || '').slice(0, 60), phone: digits(e && e.phone).slice(0, 20) })).filter((e) => e.phone).slice(0, 4); } catch (e) { /* no card */ }
    let left = null, pack = null;
    try { const l = await LEDGER.forPlayer(db, p.id, month, today); left = l && l.totals ? l.totals.left : null; pack = l && l.pack ? { left: l.pack.left, of: l.pack.of, expires: l.pack.expires || '' } : null; } catch (e) { /* no ledger for this player */ }
    return { id: p.id, name: p.name || '', program: en.programName || en.programShort || en.program || p.group || '', plan: en.planLabel || (en.kind === 'pack' ? 'Package' : ''),
      days: (Array.isArray(en.days) ? en.days : []).map((x) => DAY[String(x).toLowerCase().slice(0, 3)] || '').filter(Boolean), time: en.time || '',
      coach: p.coach || '', coach2: p.coach2 || '', left, pack, parent, phone, more };
  }));
  return { today, month, players };
}

module.exports = { list };
