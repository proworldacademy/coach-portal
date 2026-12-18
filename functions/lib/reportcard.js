'use strict';
/* R-042 (Plan, Section 2; Lorenzo, Dec 16, 2026): the end-of-semester report card, by the assigned coach.
   Technique, tactics, fitness and attitude from 1 to 5, one comment, one goal. ADMIN RELEASES IT TO THE PARENT: until then the
   family sees nothing.

     reportCards/<term>_<playerId> { player, name, term, termLabel, scores: { technique, tactics, fitness, attitude }, comment, goal,
                                     coach, by, byName, at, editedAt?, status: 'written' | 'released', releasedAt?, releasedBy? }

   · who writes: the player's coaches, a director for their group's coaches, an owner or an administrator (as for the weekly note).
     A released card is closed to the coach; Admin takes it back first.
   · who releases: owners, administrators and the front desk. Releasing tells the family once, with the card in the notice.
   · the family side reads `forPlayer(db, playerId)`: RELEASED cards only (APP – Parents & Payments shows them).
   The term is the academy's semester: Fall is August to December, Spring is January to May, Summer is June and July. */
const CAL = require('./calendar');
const CC = require('./coachcal');
const SCHED = require('./schedule');
const S = require('./stripe');

const AREAS = ['technique', 'tactics', 'fitness', 'attitude'];
const AREA_W = { technique: 'Technique', tactics: 'Tactics', fitness: 'Fitness', attitude: 'Attitude' };
const MAX_COMMENT = 600, MAX_GOAL = 300;
const line = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const first = (v) => String(v || '').trim().split(/\s+/)[0] || '';
function termOf(today) { const y = Number(String(today).slice(0, 4)), m = Number(String(today).slice(5, 7)); const k = m >= 8 ? 'fall' : m <= 5 ? 'spring' : 'summer'; return { id: `${y}-${k}`, label: `${k[0].toUpperCase()}${k.slice(1)} ${y}` }; }
/* the cards are asked for in the last six weeks of a semester (from Nov 15, from Apr 15, and in July) */
function openOn(today) { const m = Number(String(today).slice(5, 7)), d = Number(String(today).slice(8, 10)); return m === 12 || m === 5 || m === 7 || ((m === 11 || m === 4) && d >= 15); }
const validTerm = (t) => /^\d{4}-(fall|spring|summer)$/.test(String(t || ''));
const labelOf = (id) => { const [y, k] = String(id).split('-'); return `${k[0].toUpperCase()}${k.slice(1)} ${y}`; };
const idOf = (term, pid) => `${term}_${pid}`;
const shape = (x) => ({ player: x.player || '', name: x.name || '', term: x.term || '', termLabel: x.termLabel || '', scores: Object.fromEntries(AREAS.map((a) => [a, Number((x.scores || {})[a]) || 0])), comment: x.comment || '', goal: x.goal || '', coach: x.coach || '', byName: x.byName || '', at: x.at || 0, editedAt: x.editedAt || 0, status: x.status === 'released' ? 'released' : 'written', releasedAt: x.releasedAt || 0 });

async function cardsOf(db, term) { const out = new Map(); try { (await db.collection('reportCards').where('term', '==', term).get()).docs.forEach((d) => { const x = d.data() || {}; if (x.player) out.set(x.player, shape(x)); }); } catch (e) { /* none yet */ } return out; }
async function reach(db, who) { if (who.owner || who.admin) return { all: true, keys: [] }; const sc = await SCHED.scope(db, who); return { all: false, keys: sc.keys || [] }; }
const helps = (p, keys) => keys.some((k) => CC.sameCoach(p.coach, k) || CC.sameCoach(p.coach2, k) || CC.sameCoach(p.coach3, k));
const owns = (p, keys) => keys.some((k) => CC.sameCoach(p.coach, k));

/* the coach's list for this term: the players they are the assigned coach of, each with the card if it is written */
async function mine(db, who, today) {
  today = today || CAL.todayET(); const term = termOf(today); const sc = await SCHED.scope(db, who);
  const keys = (who.owner || who.admin) ? (sc.own ? [sc.own] : []) : (sc.keys || []);
  const list = keys.length ? (await CC.roster(db)).filter((p) => owns(p, keys)).sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))).slice(0, 120) : [];
  const cards = await cardsOf(db, term.id);
  const players = list.map((p) => ({ id: p.id, name: p.name || '', card: cards.get(p.id) || null }));
  return { term: term.id, termLabel: term.label, open: openOn(today), areas: AREAS.map((a) => ({ id: a, label: AREA_W[a] })), maxComment: MAX_COMMENT, maxGoal: MAX_GOAL, players, done: players.filter((p) => p.card).length, due: players.filter((p) => !p.card).length };
}

async function save(db, who, b, today, now) {
  today = today || CAL.todayET(); const term = termOf(today); b = b || {};
  const pid = S.clean(b.player, 80); if (!pid) throw S.err(400, 'player', 'Which player?');
  const snap = await db.doc('players/' + pid).get(); if (!snap.exists) throw S.err(404, 'player', 'That player is not on the roster.');
  const p = Object.assign({ id: pid }, snap.data() || {});
  const r = await reach(db, who); if (!r.all && !helps(p, r.keys)) throw S.err(403, 'coach', 'The report card is written by the player\'s coach.');
  const scores = {}; for (const a of AREAS) { const n = Math.round(Number((b.scores || {})[a])); if (!(n >= 1 && n <= 5)) throw S.err(400, 'score', `Give ${AREA_W[a].toLowerCase()} a number from 1 to 5.`); scores[a] = n; }
  const comment = line(b.comment, MAX_COMMENT), goal = line(b.goal, MAX_GOAL);
  if (!comment) throw S.err(400, 'comment', 'Write one comment for the family.'); if (!goal) throw S.err(400, 'goal', 'Write one goal for next semester.');
  const ref = db.doc('reportCards/' + idOf(term.id, pid)); const before = await ref.get(); const was = before.exists ? (before.data() || {}) : null; now = now || Date.now();
  if (was && was.status === 'released' && !r.all) throw S.err(409, 'released', 'This report card is already with the family. Ask Admin to take it back before changing it.');
  const doc = { player: pid, name: p.name || '', term: term.id, termLabel: term.label, scores, comment, goal, coach: first(p.coach), by: who.email || '', byName: who.name || '', at: was ? was.at || now : now, status: was && was.status === 'released' ? 'released' : 'written' };
  if (was) doc.editedAt = now; if (was && was.releasedAt) { doc.releasedAt = was.releasedAt; doc.releasedBy = was.releasedBy || ''; }
  if (was && was.toldAt) doc.toldAt = was.toldAt;   // the family was told once; a card taken back and released again does not write to them twice
  await ref.set(doc);
  return { ok: true, card: shape(doc) };
}

/* Admin releases a card to the parent, or takes it back. body: { player, term?, back?: true } */
async function release(db, who, b, today, deps) {
  if (!(who && (who.owner || who.admin || who.role === 'desk'))) throw S.err(403, 'admin', 'A report card is released by Admin.');
  today = today || CAL.todayET(); b = b || {}; const term = validTerm(b.term) ? b.term : termOf(today).id; const pid = S.clean(b.player, 80);
  const ref = db.doc('reportCards/' + idOf(term, pid)); const snap = await ref.get(); if (!pid || !snap.exists) throw S.err(404, 'card', 'That report card is not written yet.');
  const x = snap.data() || {}; const now = (deps && deps.now) || Date.now();
  if (b.back === true) { if (x.status !== 'released') return { ok: true, card: shape(x), told: false }; const doc = Object.assign({}, x, { status: 'written', takenBackAt: now, takenBackBy: who.email || '' }); await ref.set(doc); return { ok: true, card: shape(doc), told: false }; }
  if (x.status === 'released') return { ok: true, card: shape(x), told: false, already: true };
  const doc = Object.assign({}, x, { status: 'released', releasedAt: now, releasedBy: who.email || '' }); let told = false;
  if (!x.toldAt && deps && deps.tellFamily) {
    let email = ''; try { const c = await db.doc(`players/${pid}/private/contact`).get(); email = String((c.exists && (c.data() || {}).email) || '').trim().toLowerCase(); } catch (e) { email = ''; }
    if (email) { const kid = first(x.name) || 'your player'; const by = x.coach ? 'Coach ' + x.coach : 'the coach';
      const text = [`${kid}'s report card for ${x.termLabel || labelOf(term)}, from ${by}.`, AREAS.map((a) => `${AREA_W[a]} ${(x.scores || {})[a]} of 5`).join(' · '), `Comment: ${x.comment}`, `Goal: ${x.goal}`].join('\n');
      try { await deps.tellFamily(email, { title: `${kid}'s report card is ready`, text }); doc.toldAt = now; told = true; } catch (e) { /* released either way; the app shows it */ } }
  }
  await ref.set(doc);
  return { ok: true, card: shape(doc), told };
}

/* the family side: the RELEASED cards of one player, newest term first */
async function forPlayer(db, pid) {
  const out = []; try { (await db.collection('reportCards').where('player', '==', String(pid || '')).get()).docs.forEach((d) => { const x = d.data() || {}; if (x.status === 'released') out.push(shape(x)); }); } catch (e) { /* none */ }
  return out.sort((a, b) => b.releasedAt - a.releasedAt);
}

/* Admin: the term at a glance. Who has written, what waits to be released, what is with the families. */
async function overview(db, today, term) {
  today = today || CAL.todayET(); const t = validTerm(term) ? { id: term, label: labelOf(term) } : termOf(today);
  const roster = await CC.roster(db); const cards = await cardsOf(db, t.id); const by = new Map(); let none = 0;
  for (const p of roster) { const c = first(p.coach); if (!c) { none++; continue; } if (!by.has(c)) by.set(c, { coach: c, players: 0, done: 0, due: [] }); const o = by.get(c); o.players++; if (cards.has(p.id)) o.done++; else if (o.due.length < 40) o.due.push(p.name || ''); }
  const all = Array.from(cards.values()).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return { term: t.id, termLabel: t.label, areas: AREAS.map((a) => ({ id: a, label: AREA_W[a] })), coaches: Array.from(by.values()).sort((a, b) => (b.players - b.done) - (a.players - a.done) || a.coach.localeCompare(b.coach)),
    players: Array.from(by.values()).reduce((n, c) => n + c.players, 0), written: all.length, noCoach: none, waiting: all.filter((c) => c.status !== 'released'), released: all.filter((c) => c.status === 'released') };
}

module.exports = { mine, save, release, forPlayer, overview, termOf, openOn, AREAS, AREA_W };
