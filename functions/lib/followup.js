'use strict';
/* R-041 (Plan, Section 2): the monthly quick follow-up per child. Once a month the assigned coach has one short exchange with the
   family (a call, a word at pick-up, a message) and logs it here in one line. It is a record for the coach and for Admin; nothing is
   sent to anybody by this file.

     followUps/<YYYY-MM>_<playerId> { player, name, month, how, note, coach, by, byName, at, editedAt? }   engine only

   · who writes: the assigned coach, a second coach of the player, a director for the coaches of their group, an owner or an
     administrator (the same people as the weekly note). One per player per month; saving again in the month replaces it.
   · who reads: the coach's own list (mine) and Admin, per coach, in Coaches' work (counts). The family side does not show it.
   Nothing about money. No phone number, no e-mail address is returned by anything here. */
const CAL = require('./calendar');
const CC = require('./coachcal');
const SCHED = require('./schedule');
const S = require('./stripe');

const MAX = 300;
const HOW = { call: 'Call', person: 'In person', message: 'Message' };
const line = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, MAX);
const monthOf = (today) => String(today || '').slice(0, 7);
const monthLabel = (m) => { try { return new Date(m + '-15T12:00:00Z').toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }); } catch (e) { return m; } };
const idOf = (month, pid) => `${month}_${pid}`;
const first = (v) => String(v || '').trim().split(/\s+/)[0] || '';
const shape = (x) => ({ player: x.player || '', name: x.name || '', month: x.month || '', how: x.how || '', howWords: HOW[x.how] || '', note: x.note || '', coach: x.coach || '', byName: x.byName || '', at: x.at || 0, editedAt: x.editedAt || 0 });

async function ofMonth(db, month) { const out = new Map(); try { (await db.collection('followUps').where('month', '==', month).get()).docs.forEach((d) => { const x = d.data() || {}; if (x.player) out.set(x.player, shape(x)); }); } catch (e) { /* none yet */ } return out; }
async function reach(db, who) { if (who.owner || who.admin) return { all: true, keys: [] }; const sc = await SCHED.scope(db, who); return { all: false, keys: sc.keys || [] }; }
const helps = (p, keys) => keys.some((k) => CC.sameCoach(k, p.coach) || CC.sameCoach(k, p.coach2) || CC.sameCoach(k, p.coach3));
const owns = (p, keys) => keys.some((k) => CC.sameCoach(k, p.coach));   // key first, the record's name second (see lib/myplayers.js)

/* the coach's list for this month: the players they are the ASSIGNED coach of, each with the follow-up if it is logged */
async function mine(db, who, today) {
  today = today || CAL.todayET(); const month = monthOf(today); const sc = await SCHED.scope(db, who);
  const keys = (who.owner || who.admin) ? (sc.own ? [sc.own] : []) : (sc.keys || []);
  const list = keys.length ? (await CC.roster(db)).filter((p) => helps(p, keys))   /* owner, Dec 20, 2026: the second and the third coach of a player write it too, not only the first */.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))).slice(0, 120) : [];
  const got = await ofMonth(db, month);
  const players = list.map((p) => ({ id: p.id, name: p.name || '', followUp: got.get(p.id) || null }));
  return { month, monthLabel: monthLabel(month), today, max: MAX, how: Object.keys(HOW).map((id) => ({ id, label: HOW[id] })), players, done: players.filter((p) => p.followUp).length, due: players.filter((p) => !p.followUp).length };
}

async function save(db, who, b, today, deps) {
  today = today || CAL.todayET(); const month = monthOf(today); b = b || {};
  const pid = S.clean(b.player, 80); if (!pid) throw S.err(400, 'player', 'Which player?');
  const snap = await db.doc('players/' + pid).get(); if (!snap.exists) throw S.err(404, 'player', 'That player is not on the roster.');
  const p = Object.assign({ id: pid }, snap.data() || {});
  const r = await reach(db, who); if (!r.all && !helps(p, r.keys)) throw S.err(403, 'coach', 'The monthly follow-up is logged by the player\'s coach.');
  const how = HOW[b.how] ? b.how : ''; if (!how) throw S.err(400, 'how', 'A call, in person or a message?');
  const note = line(b.note); if (note.length < 3) throw S.err(400, 'note', 'Write one line: what you and the family talked about.');
  const ref = db.doc('followUps/' + idOf(month, pid)); const before = await ref.get(); const was = before.exists ? (before.data() || {}) : null; const now = (deps && deps.now) || Date.now();
  const doc = { player: pid, name: p.name || '', month, how, note, coach: first(p.coach), by: who.email || '', byName: who.name || '', at: was ? was.at || now : now };
  if (was) doc.editedAt = now;
  await ref.set(doc);
  return { ok: true, month, followUp: shape(doc) };
}

/* for Admin (Coaches' work, R-044): the players with a follow-up logged this month */
async function doneIn(db, month) { return ofMonth(db, month); }

module.exports = { mine, save, doneIn, monthOf, monthLabel, HOW, MAX };
