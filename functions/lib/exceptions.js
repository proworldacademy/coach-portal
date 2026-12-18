'use strict';
/* R-029 (Plan, Section 1): the daily exceptions screen. "Replaces Gonzalo's list (6-13 rows a day)."
   One answer for one day with what a person has to look at:
   - notBooked: on court but not booked — the walk-ins the coaches added, with how each is paid;
   - noPlan: marked on court that day with no plan, no package and no approved free/guest/tryout flag;
   - unmarked: sessions of that day nobody marked (for today: only the ones that started more than 20 minutes ago);
   - unapproved: free, guest or tryout players and free walk-ins waiting for an owner;
   - duplicates: active players whose names look the same.
   The money rows (booked but unpaid, uncharged privates, failed charges) are added by the Admin page from the billing data it
   already holds; nothing here reads Stripe. Read only. Names and ids, no contact details, no amounts. */
const CAL = require('./calendar');
const CC = require('./coachcal');
const SCHED = require('./schedule');
const LEDGER = require('./ledger');
const ATTEND = require('./attend');
const COMP = require('./comp');

const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const get = async (q) => { try { return (await q.get()).docs.map((d) => Object.assign({ _id: d.id }, d.data() || {})); } catch (e) { return []; } };

/* pure: players whose folded names are the same, or the same first name with the same last initial where one last name is only an initial */
function duplicatesOf(players) {
  const act = (players || []).filter((p) => p && p.name && (!p.status || p.status === 'active'));
  const byName = new Map(); for (const p of act) { const k = fold(p.name); if (!k) continue; if (!byName.has(k)) byName.set(k, []); byName.get(k).push(p); }
  const out = []; const used = new Set();
  for (const [, l] of byName) if (l.length > 1) { out.push(l.map((p) => ({ id: p.id, name: p.name, group: p.group || '' }))); l.forEach((p) => used.add(p.id)); }
  const short = act.filter((p) => !used.has(p.id) && /^\S+ \S\.?$/.test(String(p.name).trim()));
  for (const s of short) { const [f, i] = fold(s.name).split(' '); const m = act.filter((p) => p.id !== s.id && !used.has(p.id) && fold(p.name).split(' ')[0] === f && (fold(p.name).split(' ').slice(-1)[0] || '')[0] === i[0] && fold(p.name).split(' ').length >= 2);
    if (m.length) { const grp = [s].concat(m); grp.forEach((p) => used.add(p.id)); out.push(grp.map((p) => ({ id: p.id, name: p.name, group: p.group || '' }))); } }
  return out;
}

async function day(db, date, now) {
  const t = CC.nowET(now); const d = isDate(date) ? date : t.date;
  const [players, marks, walk, sheets] = await Promise.all([
    get(db.collection('players')), get(db.collection('coachMarks').where('date', '==', d)), get(db.collection('coachWalkins').where('date', '==', d)), get(db.collection('sheets').where('date', '==', d))]);
  const byId = new Map(players.map((p) => [p._id, p])); players.forEach((p) => { p.id = p._id; });

  const notBooked = walk.map((w) => ({ id: w._id, player: w.pid || '', name: w.name || '', guest: w.guest === true, session: w.session || '', from: w.from || '', billing: w.billing || '', words: ATTEND.BILLING[w.billing] || '', status: w.status || '', by: w.byName || '' }))
    .sort((a, b) => String(a.from).localeCompare(String(b.from)) || a.name.localeCompare(b.name));

  /* on court that day: a posted list first, then the coach's mark */
  const walkIds = new Set(walk.map((w) => w.pid)); const here = new Set();
  for (const m of marks) if (m.player && (m.mark === 'present' || m.mark === 'late')) here.add(m.player);
  for (const p of players) { const mk = LEDGER.marksOf(sheets, p.id); if (mk[d] === 'present') here.add(p.id); else if (mk[d]) here.delete(p.id); }
  const noPlan = [...here].filter((id) => !walkIds.has(id)).map((id) => byId.get(id)).filter((p) => p && p.status !== 'tryout').filter((p) => {
    const en = p.enroll || {}; const hasPlan = !!(en.plan || en.kind || (Array.isArray(en.days) && en.days.length) || en.program);
    const hasPack = (Array.isArray(p.purchases) ? p.purchases : []).some((x) => x && x.kind === 'pack');
    const comp = p.comp && p.comp.status === 'approved';
    return !hasPlan && !hasPack && !comp; })
    .map((p) => ({ player: p.id, name: p.name || '', group: p.group || '', coach: p.coach || '' })).sort((a, b) => a.name.localeCompare(b.name));

  /* sessions nobody marked */
  let unmarked = [];
  if (CAL.isTrainingDay(d)) { try {
    const r = await SCHED.rainSessions(db, d); const days = await get(db.collection('familyDays').where('date', '==', d));
    const away = new Set(days.filter((x) => x.kind === 'away').map((x) => x.player));
    const posted = new Set(); for (const sh of sheets) { if (!sh || !sh.posted || !sh.courts) continue; for (const c of Object.keys(sh.courts)) for (const e of (sh.courts[c] || [])) if (e && e.pid) posted.add(e.pid); }
    const called = new Set(r.sessions.filter((x) => x.called).map((x) => x.key));
    for (const s of r._full) { if (d === t.date && t.h < s.start + ATTEND.ALERT_AFTER) continue; if (d > t.date) continue;
      const expected = s.players.filter((p) => !away.has(p.id));
      if (!expected.length || called.has(s.key) || marks.some((m) => m.key === s.key) || expected.some((p) => posted.has(p.id))) continue;
      unmarked.push({ key: s.key, session: s.label, from: s.from, to: s.to, expected: expected.length, coaches: [...new Set(expected.map((p) => String((byId.get(p.id) || {}).coach || '').trim()).filter(Boolean))].slice(0, 6) }); }
  } catch (e) { unmarked = []; } }

  const unapproved = players.filter((p) => p.comp && COMP.KINDS[p.comp.kind] && p.comp.status === 'needs_approval' && p.status !== 'finished')
    .map((p) => ({ kind: 'player', player: p.id, name: p.name || '', words: COMP.KINDS[p.comp.kind], by: p.comp.askedByName || '', note: p.comp.note || '' }))
    .concat(walk.filter((w) => w.status === 'needs_approval').map((w) => ({ kind: 'walkin', id: w._id, player: w.pid || '', name: w.name || '', words: 'Free walk-in', by: w.byName || '', note: (w.session || '') + ' ' + (w.from || '') })));

  const duplicates = duplicatesOf(players);
  /* R-024: the active players with no assigned coach, no group or no level */
  const unplaced = require('./placement').gaps(players);
  return { date: d, today: t.date, notBooked, noPlan, unmarked, unapproved, duplicates, unplaced,
    counts: { notBooked: notBooked.length, noPlan: noPlan.length, unmarked: unmarked.length, unapproved: unapproved.length, duplicates: duplicates.length, unplaced: unplaced.players.length } };
}

module.exports = { day, duplicatesOf };
