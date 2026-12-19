'use strict';
/* R-044 (Plan, Section 2): "Admin compliance view per coach: weekly notes sent, monthly follow-ups, reports done, reply time."
   One line per coach, counted on the players they are the ASSIGNED coach of:
     · weekly notes written, for this week and the three before (weekNotes, R-040)
     · families reached this week (contacts, the weekly contact tracker of the Coach Portal)
     · report cards written and released this semester (reportCards, R-042)
     · monthly follow-ups logged this month (followUps, R-041)
     · replies waiting: chats where a family wrote last and the coach has not answered yet, and how long the oldest has waited
       (coachThreads: the last message each way per chat). It is what is OPEN now; an average reply time over past messages is
       not kept anywhere, and the answer says so.
   Read only. Names of coaches and counts; no player contact detail, nothing about money. */
const CAL = require('./calendar');
const CC = require('./coachcal');
const WN = require('./weeknote');
const RC = require('./reportcard');
const FU = require('./followup');

const first = (v) => String(v || '').trim().split(/\s+/)[0] || '';
async function rows(q) { try { return (await q.get()).docs.map((d) => d.data() || {}); } catch (e) { return []; } }

async function view(db, today, opts) {
  today = today || CAL.todayET(); const wk = WN.weekOf(today); const weeks = [0, 1, 2, 3].map((i) => CAL.addDays(wk, -7 * i)); const term = RC.termOf(today);
  const roster = await CC.roster(db); const coachOf = new Map(); const by = new Map(); let noCoach = 0;
  for (const p of roster) { const c = first(p.coach); if (!c) { noCoach++; continue; } coachOf.set(p.id, c); if (!by.has(c)) by.set(c, { coach: c, players: 0, notes: weeks.map(() => 0), reached: 0, cards: 0, released: 0, followUps: 0, waiting: 0, oldestWaitHours: 0 }); by.get(c).players++; }
  const [notes, contacts, cards] = await Promise.all([rows(db.collection('weekNotes').where('week', 'in', weeks)), rows(db.collection('contacts').where('week', '==', wk)), rows(db.collection('reportCards').where('term', '==', term.id))]);
  const seen = new Set();
  for (const n of notes) { const c = coachOf.get(n.player); const i = weeks.indexOf(n.week); const k = n.week + '|' + n.player; if (!c || i < 0 || seen.has(k)) continue; seen.add(k); by.get(c).notes[i]++; }
  const reached = new Set(); for (const x of contacts) { if (x.done && x.playerId && coachOf.has(x.playerId) && !reached.has(x.playerId)) { reached.add(x.playerId); by.get(coachOf.get(x.playerId)).reached++; } }
  for (const x of cards) { const c = coachOf.get(x.player); if (!c) continue; by.get(c).cards++; if (x.status === 'released') by.get(c).released++; }
  /* R-041: follow-ups logged this month, on the players each coach is assigned to */
  const month = FU.monthOf(today); const fu = await FU.doneIn(db, month); for (const pid of fu.keys()) { const c = coachOf.get(pid); if (c) by.get(c).followUps++; }
  /* replies waiting: a chat where the family's last message is newer than the coach's last one */
  const now = (opts && opts.now) || Date.now(); const threads = await rows(db.collection('coachThreads'));
  for (const t of threads) { const c = coachOf.get(t.playerId); if (!c) continue; const convs = t.convs || {};
    for (const k of Object.keys(convs)) { const v = convs[k] || {}; const inAt = Number(v.lastReplyAt) || 0; const outAt = Number(v.lastOutAt) || 0; if (!inAt || inAt <= outAt) continue;
      const row = by.get(c); row.waiting++; row.oldestWaitHours = Math.max(row.oldestWaitHours, Math.round((now - inAt) / 36e5)); } }
  const coaches = Array.from(by.values()).map((c) => Object.assign(c, { notesDue: c.players - c.notes[0], reachDue: c.players - c.reached, followUpsDue: c.players - c.followUps }))
    .sort((a, b) => (b.notesDue + b.reachDue) - (a.notesDue + a.reachDue) || a.coach.localeCompare(b.coach));
  const sum = (f) => coaches.reduce((n, c) => n + f(c), 0);
  return { today, weeks, term: term.id, termLabel: term.label, cardsOpen: RC.openOn(today), coaches, noCoach,
    month, monthLabel: FU.monthLabel(month),
    totals: { players: sum((c) => c.players), notes: sum((c) => c.notes[0]), reached: sum((c) => c.reached), cards: sum((c) => c.cards), released: sum((c) => c.released), followUps: sum((c) => c.followUps), waiting: sum((c) => c.waiting) },
    notCounted: ['An average reply time over past messages (only the last message each way is kept per chat; the list shows the replies waiting now)'] };
}
module.exports = { view };
