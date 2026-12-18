'use strict';
/* R-013 (Plan, Section 1), step 1: the register of named discounts.
   "Named discounts only: name, amount, end date, approved, shown on the invoice. Start with a register of the 2026 custom
   prices to keep or end."
   One line per custom price: the player, the name of the discount, what it is (a percent off, an amount off each month, or a
   set monthly price), the last day it counts, and who approved it. A line without a name, a value or an end date is refused.
   The front desk, administrators and whoever holds Billing can write a line down; it waits for an owner. An owner who writes
   it approves it in the same step. Only an owner approves, declines or ends a line. Nothing is ever deleted: an ended line
   stays in the register with who ended it and why.
   THIS STEP IS A RECORD ONLY. Nothing here reads or writes Stripe, and no charge changes because a line exists. Putting an
   approved line on the invoice as a named line is the next step. */
const S = require('./stripe');

const KINDS = { percent: 'percent off', amount: 'off each month', price: 'a month, set price' };
const SOON_DAYS = 30;
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !isNaN(Date.parse(d + 'T12:00:00Z')) && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;
const canAsk = (who) => !!(who && (who.owner || who.admin || who.billing || who.role === 'desk'));
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000);
const money = (n) => '$' + (Number.isInteger(n) ? String(n) : n.toFixed(2));

/* pure: the words a person reads for one line, for example "Sibling of a coach: 50% off" */
function wordsOf(d) {
  if (!d || !KINDS[d.kind]) return '';
  const v = Number(d.value) || 0;
  const what = d.kind === 'percent' ? v + '% off' : d.kind === 'amount' ? money(v) + ' off each month' : money(v) + ' a month';
  return (d.name ? d.name + ': ' : '') + what;
}

/* pure: where a line stands on a given day */
function stateOf(d, today) {
  if (!d) return '';
  if (d.status === 'ended') return 'ended';
  if (d.status === 'declined') return 'declined';
  if (d.status === 'needs_approval') return 'waiting';
  if (d.ends && today && d.ends < today) return 'expired';
  if (d.ends && today && daysBetween(today, d.ends) <= SOON_DAYS) return 'ending_soon';
  return 'running';
}

/* pure: reads what was typed; throws the reason in plain words */
function readBody(body, today) {
  const b = body || {};
  const name = S.clean(b.name, 60); if (!name) throw S.err(400, 'name', 'Give the discount a name.');
  const kind = String(b.kind || '').toLowerCase(); if (!KINDS[kind]) throw S.err(400, 'kind', 'Choose a percent off, an amount off each month, or a set monthly price.');
  const value = Math.round(Number(b.value) * 100) / 100;
  if (!isFinite(value) || value <= 0) throw S.err(400, 'value', 'Write the amount as a number above zero.');
  if (kind === 'percent' && value > 100) throw S.err(400, 'value', 'A percent is between 1 and 100.');
  if (kind !== 'percent' && value > 20000) throw S.err(400, 'value', 'That amount is too large.');
  const ends = String(b.ends || ''); if (!isDate(ends)) throw S.err(400, 'ends', 'Every discount has an end date.');
  if (today && ends < today) throw S.err(400, 'ends', 'The end date is already past.');
  return { name, kind, value, ends, note: S.clean(b.note, 300) };
}

async function add(db, who, body, today, now) {
  if (!canAsk(who)) throw S.err(403, 'staff', 'The front desk, administrators and owners write a discount down.');
  const line = readBody(body, today);
  const pid = S.clean(body && body.player, 60); const snap = pid ? await db.doc('players/' + pid).get() : null;
  if (!snap || !snap.exists) throw S.err(404, 'player', 'That player is not on the roster.');
  const p = snap.data() || {}; const at = now || Date.now(); const owner = who.owner === true;
  const doc = Object.assign({ player: pid, playerName: p.name || '' }, line, { status: owner ? 'approved' : 'needs_approval', askedBy: who.email || '', askedByName: who.name || who.email || '', askedAt: at, updatedAt: at });
  if (owner) { doc.decidedBy = who.email || ''; doc.decidedByName = who.name || who.email || ''; doc.decidedAt = at; }
  const ref = await db.collection('discounts').add(doc);
  return { ok: true, id: ref.id, player: pid, name: p.name || '', words: wordsOf(doc), ends: doc.ends, status: doc.status };
}

async function readLine(db, id) {
  const key = S.clean(id, 60); const ref = db.doc('discounts/' + key); const snap = key ? await ref.get() : null;
  if (!snap || !snap.exists) throw S.err(404, 'discount', 'That line is not in the register.');
  return { ref, d: snap.data() || {}, id: key };
}

async function decide(db, who, body, now) {
  if (!who || who.owner !== true) throw S.err(403, 'owner', 'Only an owner approves a discount.');
  const { ref, d, id } = await readLine(db, body && body.id);
  if (d.status === 'ended') throw S.err(400, 'ended', 'This discount was ended. Write a new line instead.');
  const ok = !(body && body.ok === false); const at = now || Date.now();
  await ref.set({ status: ok ? 'approved' : 'declined', decidedBy: who.email || '', decidedByName: who.name || who.email || '', decidedAt: at, updatedAt: at }, { merge: true });
  return { ok: true, id, player: d.player || '', name: d.playerName || '', status: ok ? 'approved' : 'declined' };
}

/* an owner ends a line: it stays in the register, with who ended it and why */
async function end(db, who, body, now) {
  if (!who || who.owner !== true) throw S.err(403, 'owner', 'Only an owner ends a discount.');
  const { ref, d, id } = await readLine(db, body && body.id);
  if (d.status === 'ended') return { ok: true, id, player: d.player || '', name: d.playerName || '', status: 'ended' };
  const at = now || Date.now();
  await ref.set({ status: 'ended', endedBy: who.email || '', endedByName: who.name || who.email || '', endedAt: at, endedNote: S.clean(body && body.note, 300), updatedAt: at }, { merge: true });
  return { ok: true, id, player: d.player || '', name: d.playerName || '', status: 'ended' };
}

/* the register: the lines waiting for an owner first, then the ones that end soonest. player narrows it to one player. */
async function list(db, today, player) {
  let rows = []; try { rows = (await db.collection('discounts').get()).docs.map((x) => Object.assign({ id: x.id }, x.data() || {})); } catch (e) { rows = []; }
  const pid = S.clean(player, 60); if (pid) rows = rows.filter((d) => d.player === pid);
  const out = rows.filter((d) => KINDS[d.kind]).map((d) => ({ id: d.id, player: d.player || '', name: d.playerName || '', discount: d.name || '', kind: d.kind, value: Number(d.value) || 0, words: wordsOf(d), ends: d.ends || '', note: d.note || '',
    state: stateOf(d, today), daysLeft: d.ends && today ? daysBetween(today, d.ends) : null, askedBy: d.askedByName || '', approvedBy: d.status === 'approved' || d.status === 'ended' ? (d.decidedByName || '') : '', endedBy: d.endedByName || '', endedNote: d.endedNote || '' }));
  const rank = { waiting: 0, expired: 1, ending_soon: 2, running: 3, declined: 4, ended: 5 };
  out.sort((a, b) => (rank[a.state] - rank[b.state]) || String(a.ends).localeCompare(String(b.ends)) || a.name.localeCompare(b.name));
  const counts = { waiting: 0, expired: 0, ending_soon: 0, running: 0, declined: 0, ended: 0 }; out.forEach((x) => { counts[x.state] = (counts[x.state] || 0) + 1; });
  return { today: today || '', lines: out, counts };
}

module.exports = { add, decide, end, list, wordsOf, stateOf, readBody, KINDS, SOON_DAYS };
