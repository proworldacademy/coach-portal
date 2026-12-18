'use strict';
/* What the Admin page shows about a month, counted by the engine so Admin, the Sessions view and the family's Home agree
   (App Testing, Dec 17, 2026: "Attended this month" stayed at 0 while Sessions said Attended; a package-only player read
   "8 left" on Admin and "2 of 8" on Home).
   - attended: for each player, the days of the month they were on court: a posted list of the Admin page first, and the
     coach's phone mark (Present or Late) on a day no posted list speaks for that player. The same rule the session ledger uses.
   - packs: for the players asked for, the package sessions left, from the very function the family's Home uses.
   Read only. Names of nobody, no contact details. */
const CAL = require('./calendar');
const LEDGER = require('./ledger');

const isMonth = (v) => /^\d{4}-\d{2}$/.test(String(v || ''));

/* pure: the posted lists and the coaches' marks of a month → { playerId: days on court } */
function attendedOf(sheets, coach, month) {
  const inM = (d) => String(d || '').slice(0, 7) === month;
  const ids = new Set();
  for (const s of (sheets || [])) { if (!s || !s.posted || !s.courts || !inM(s.date)) continue; for (const c of Object.keys(s.courts)) for (const e of (s.courts[c] || [])) if (e && e.pid) ids.add(e.pid); if (s.recon && Array.isArray(s.recon.noshow)) s.recon.noshow.forEach((id) => ids.add(id)); }
  for (const m of (coach || [])) if (m && m.player && inM(m.date)) ids.add(m.player);
  const out = {};
  for (const pid of ids) {
    const marks = LEDGER.marksOf((sheets || []).filter((s) => s && inM(s.date)), pid);
    for (const m of (coach || [])) { if (!m || m.player !== pid || !inM(m.date) || marks[m.date]) continue; if (m.mark === 'present' || m.mark === 'late') marks[m.date] = 'present'; else if (m.mark === 'absent' && m.away !== true) marks[m.date] = 'noshow'; }
    const n = Object.keys(marks).filter((d) => marks[d] === 'present').length;
    if (n) out[pid] = n;
  }
  return out;
}

async function month(db, mon, packIds, today) {
  const t = today || CAL.todayET(); const m = isMonth(mon) ? mon : t.slice(0, 7);
  const from = `${m}-01`, to = `${m}-31`;
  const get = async (q) => { try { return (await q.get()).docs.map((d) => d.data() || {}); } catch (e) { return []; } };
  const [sheets, coach] = await Promise.all([
    get(db.collection('sheets').where('date', '>=', from).where('date', '<=', to)),
    get(db.collection('coachMarks').where('date', '>=', from).where('date', '<=', to))
  ]);
  const packs = {}; const ids = [...new Set((packIds || []).map((x) => String(x || '').slice(0, 60)).filter(Boolean))].slice(0, 80);
  const FAMILY = require('./family');
  await Promise.all(ids.map(async (id) => { try { const snap = await db.doc('players/' + id).get(); if (!snap.exists) return;
    const pk = await FAMILY.packOf(db, Object.assign({ id }, snap.data()), t); if (pk) packs[id] = { left: pk.left, of: pk.of, expires: pk.expires || '', addOn: pk.addOn === true }; } catch (e) { /* one player's package not read: the page keeps its own line */ } }));
  return { month: m, today: t, attended: attendedOf(sheets, coach, m), packs };
}

module.exports = { month, attendedOf };
