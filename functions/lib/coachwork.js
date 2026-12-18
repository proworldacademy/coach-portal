'use strict';
/* R-044 (Plan, Section 2): "Admin compliance view per coach: weekly notes sent, monthly follow-ups, reports done, reply time."
   One line per coach, counted on the players they are the ASSIGNED coach of:
     · weekly notes written, for this week and the three before (weekNotes, R-040)
     · families reached this week (contacts, the weekly contact tracker of the Coach Portal)
     · report cards written and released this semester (reportCards, R-042)
   NOT COUNTED YET, and said so in the answer: the monthly follow-up (R-041 is not built) and the reply time to a parent's message.
   Read only. Names of coaches and counts; no player contact detail, nothing about money. */
const CAL = require('./calendar');
const CC = require('./coachcal');
const WN = require('./weeknote');
const RC = require('./reportcard');

const first = (v) => String(v || '').trim().split(/\s+/)[0] || '';
async function rows(q) { try { return (await q.get()).docs.map((d) => d.data() || {}); } catch (e) { return []; } }

async function view(db, today) {
  today = today || CAL.todayET(); const wk = WN.weekOf(today); const weeks = [0, 1, 2, 3].map((i) => CAL.addDays(wk, -7 * i)); const term = RC.termOf(today);
  const roster = await CC.roster(db); const coachOf = new Map(); const by = new Map(); let noCoach = 0;
  for (const p of roster) { const c = first(p.coach); if (!c) { noCoach++; continue; } coachOf.set(p.id, c); if (!by.has(c)) by.set(c, { coach: c, players: 0, notes: weeks.map(() => 0), reached: 0, cards: 0, released: 0 }); by.get(c).players++; }
  const [notes, contacts, cards] = await Promise.all([rows(db.collection('weekNotes').where('week', 'in', weeks)), rows(db.collection('contacts').where('week', '==', wk)), rows(db.collection('reportCards').where('term', '==', term.id))]);
  const seen = new Set();
  for (const n of notes) { const c = coachOf.get(n.player); const i = weeks.indexOf(n.week); const k = n.week + '|' + n.player; if (!c || i < 0 || seen.has(k)) continue; seen.add(k); by.get(c).notes[i]++; }
  const reached = new Set(); for (const x of contacts) { if (x.done && x.playerId && coachOf.has(x.playerId) && !reached.has(x.playerId)) { reached.add(x.playerId); by.get(coachOf.get(x.playerId)).reached++; } }
  for (const x of cards) { const c = coachOf.get(x.player); if (!c) continue; by.get(c).cards++; if (x.status === 'released') by.get(c).released++; }
  const coaches = Array.from(by.values()).map((c) => Object.assign(c, { notesDue: c.players - c.notes[0], reachDue: c.players - c.reached }))
    .sort((a, b) => (b.notesDue + b.reachDue) - (a.notesDue + a.reachDue) || a.coach.localeCompare(b.coach));
  const sum = (f) => coaches.reduce((n, c) => n + f(c), 0);
  return { today, weeks, term: term.id, termLabel: term.label, cardsOpen: RC.openOn(today), coaches, noCoach,
    totals: { players: sum((c) => c.players), notes: sum((c) => c.notes[0]), reached: sum((c) => c.reached), cards: sum((c) => c.cards), released: sum((c) => c.released) },
    notCounted: ['The monthly follow-up per child (not built yet)', 'The reply time to a parent\'s message'] };
}
module.exports = { view };
