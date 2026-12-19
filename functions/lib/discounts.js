'use strict';
/* R-013 (Plan, Section 1), step 1: the register of named discounts.
   "Named discounts only: name, amount, end date, approved, shown on the invoice. Start with a register of the 2026 custom
   prices to keep or end."
   One line per custom price: the player, the name of the discount, what it is (a percent off, an amount off each month, or a
   set monthly price), the last day it counts, and who approved it. A line without a name, a value or an end date is refused.
   The front desk, administrators and whoever holds Billing can write a line down; it waits for an owner. An owner who writes
   it approves it in the same step. Only an owner approves, declines or ends a line. Nothing is ever deleted: an ended line
   stays in the register with who ended it and why.
   THIS FILE IS A RECORD ONLY. Nothing here reads or writes the payment account, and no charge changes because a line exists.
   Step 3 of 3 lives in lib/discountplan.js: an owner puts an approved line on the player's plan; this file only shows that it is there.
   Step 2 of 3 (invoiceLine): for a line that is waiting or running, the register also says what it WOULD read on the invoice:
   the named line, the amount off, what the family pays each month and how many charges on the 1st it covers, worked out from
   the monthly price on the player's own plan. It is a preview for the owners; putting it on the plan in Stripe is the last step. */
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

/* pure: how many charges on the 1st fall after today and on or before the last day the discount counts */
function chargesLeft(today, ends) {
  if (!isDate(today) || !isDate(ends) || ends <= today) return { n: 0, first: '', last: '' };
  let y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7)); let n = 0, first = '', last = '';
  for (let i = 0; i < 240; i++) { m++; if (m > 12) { m = 1; y++; } const f = `${y}-${String(m).padStart(2, '0')}-01`; if (f > ends) break; n++; if (!first) first = f; last = f; }
  return { n, first, last };
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day1 = (d) => MON[Number(d.slice(5, 7)) - 1] + ' ' + Number(d.slice(8, 10));

/* pure: what a line would read on the invoice of a plan that costs `monthly` dollars a month. A preview: nothing is charged by it.
   { ok: true, label, off, pays, charges, first, last, text } or { ok: false, text } with the reason in plain words. */
function invoiceLine(d, monthly, today) {
  if (!d || !KINDS[d.kind]) return { ok: false, text: '' };
  const price = Math.round(Number(monthly) * 100); const v = Math.round(Number(d.value) * 100);
  if (!(price > 0)) return { ok: false, text: 'No monthly plan in the app yet, so there is no invoice to put it on.' };
  const off = d.kind === 'percent' ? Math.round(price * Number(d.value) / 100) : d.kind === 'amount' ? v : price - v;
  if (d.kind === 'price' && v >= price) return { ok: false, text: `The set price ${money(v / 100)} is not below the plan's ${money(price / 100)} a month.` };
  if (off >= price) return { ok: false, text: `That takes off the whole ${money(price / 100)} plan. A player who pays nothing is set as Free, guest or tryout instead.` };
  if (!(off > 0)) return { ok: false, text: '' };
  const c = chargesLeft(today, d.ends); if (!c.n) return { ok: false, text: 'No charge on the 1st is left before its end date.' };
  const label = wordsOf(d); const pays = (price - off) / 100;
  const when = c.n === 1 ? `1 charge (${day1(c.first)})` : `${c.n} charges (${day1(c.first)} to ${day1(c.last)})`;
  return { ok: true, label, off: off / 100, pays, charges: c.n, first: c.first, last: c.last,
    text: `${d.name || 'Discount'}, ${money(off / 100)} off. Pays ${money(pays)} a month instead of ${money(price / 100)}, for ${when}.` };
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
  /* the monthly price on each player's own plan, for the invoice preview of the lines that are waiting or running */
  const plans = {}; for (const id of Array.from(new Set(rows.filter((d) => KINDS[d.kind] && ['waiting', 'running', 'ending_soon'].includes(stateOf(d, today))).map((d) => d.player).filter(Boolean)))) {
    try { const s = await db.doc('players/' + id).get(); const en = (s.exists && (s.data() || {}).enroll) || {}; plans[id] = en.subscription ? Number(en.monthly) || 0 : 0; } catch (e) { plans[id] = null; }
  }
  const onPlan = (d) => (d.applied && d.applied.coupon && !d.applied.removedAt ? d.applied : null);
  const preview = (d) => { const st = stateOf(d, today); const a = onPlan(d); if (a) return ['running', 'ending_soon'].includes(st) ? { ok: true, on: true, off: a.off, pays: a.pays, charges: a.charges, first: a.first, last: a.last, text: `${d.name || 'Discount'}, ${money(a.off)} off. Pays ${money(a.pays)} a month, for ${a.charges === 1 ? '1 charge (' + day1(a.first) + ')' : a.charges + ' charges (' + day1(a.first) + ' to ' + day1(a.last) + ')'}. Put on the plan by ${a.byName || 'an owner'}.` } : null; if (!['waiting', 'running', 'ending_soon'].includes(st) || plans[d.player] == null) return null; const x = invoiceLine(d, plans[d.player], today); return x.text ? x : null; };
  const out = rows.filter((d) => KINDS[d.kind]).map((d) => ({ invoice: preview(d), id: d.id, player: d.player || '', name: d.playerName || '', discount: d.name || '', kind: d.kind, value: Number(d.value) || 0, words: wordsOf(d), ends: d.ends || '', note: d.note || '',
    state: stateOf(d, today), daysLeft: d.ends && today ? daysBetween(today, d.ends) : null, askedBy: d.askedByName || '', approvedBy: d.status === 'approved' || d.status === 'ended' ? (d.decidedByName || '') : '', endedBy: d.endedByName || '', endedNote: d.endedNote || '' }));
  const rank = { waiting: 0, expired: 1, ending_soon: 2, running: 3, declined: 4, ended: 5 };
  out.sort((a, b) => (rank[a.state] - rank[b.state]) || String(a.ends).localeCompare(String(b.ends)) || a.name.localeCompare(b.name));
  const counts = { waiting: 0, expired: 0, ending_soon: 0, running: 0, declined: 0, ended: 0 }; out.forEach((x) => { counts[x.state] = (counts[x.state] || 0) + 1; });
  return { today: today || '', lines: out, counts };
}

module.exports = { add, decide, end, list, wordsOf, stateOf, readBody, invoiceLine, chargesLeft, KINDS, SOON_DAYS };
