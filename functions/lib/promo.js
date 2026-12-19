'use strict';
/* Promo codes the owners make (Fix Log, Changelog row 332, Dec 19, 2026; Lorenzo, for touring and pro players):
   a code, a percent or an amount off, a last day, and optionally how many times it can be used.
   Only an owner makes or ends a code. The front desk and administrators can read the list.
   THIS FILE IS A RECORD AND A CHECK. It never reads or writes the payment account and no charge changes because a code exists.
   The enrollment checkout (APP - Parents and Payments' lane) is what takes the amount off: it calls check() when a family types
   a code, and redeem() once the payment went through. Nothing is deleted: an ended code stays in the list. */
const S = require('./stripe');

const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !isNaN(Date.parse(d + 'T12:00:00Z')) && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;
const money = (n) => '$' + (Number.isInteger(n) ? String(n) : n.toFixed(2));
const norm = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20);
const canRead = (who) => !!(who && (who.owner || who.admin || who.billing || who.role === 'desk'));

/* Owner, Dec 19, 2026: a code is made on the go for one time, or as an ongoing discount for a player. `lasts`: 'once' (the default:
   one purchase, or the first payment of a monthly plan) or 'always' (every charge of the monthly plan it is used on). */
const lastsOf = (d) => (d && d.lasts === 'always' ? 'always' : 'once');
function wordsOf(d) { const v = Number(d && d.value) || 0; return d && d.kind === 'percent' ? v + '% off' : money(v) + ' off'; }
/* pure: where a code stands on a day */
function stateOf(d, today) {
  if (!d) return 'unknown';
  if (d.endedAt) return 'ended';
  if (d.expires && d.expires < today) return 'expired';
  if (d.maxUses && (Number(d.uses) || 0) >= d.maxUses) return 'used_up';
  return 'running';
}
const view = (d, today) => ({ code: d.code, kind: d.kind, value: d.value, words: wordsOf(d), lasts: lastsOf(d), lastsWords: lastsOf(d) === 'always' ? 'every month' : 'one time', expires: d.expires, maxUses: d.maxUses || null, uses: Number(d.uses) || 0, note: d.note || '', state: stateOf(d, today),
  madeBy: d.madeByName || d.madeBy || '', madeAt: d.madeAt || 0, endedBy: d.endedByName || d.endedBy || '', endedAt: d.endedAt || 0 });

async function list(db, today) {
  const rows = (await db.collection('promoCodes').get()).docs.map((x) => view(x.data() || {}, today)).filter((x) => x.code);
  const rank = { running: 0, used_up: 1, expired: 2, ended: 3 };
  rows.sort((a, b) => (rank[a.state] - rank[b.state]) || (b.madeAt - a.madeAt));
  return { today, codes: rows, counts: { running: rows.filter((x) => x.state === 'running').length, used: rows.reduce((n, x) => n + x.uses, 0) } };
}

async function add(db, who, body, today) {
  if (!who || !who.owner) throw S.err(403, 'owner', 'Only an owner makes a promo code.');
  body = body || {}; const code = norm(body.code);
  if (code.length < 4) throw S.err(400, 'code', 'The code needs at least 4 letters or numbers.');
  const kind = body.kind === 'amount' ? 'amount' : body.kind === 'percent' ? 'percent' : ''; if (!kind) throw S.err(400, 'kind', 'Percent off or dollars off?');
  const value = Math.round(Number(body.value) * 100) / 100;
  if (!(value > 0)) throw S.err(400, 'value', 'How much off?');
  if (kind === 'percent' && value > 100) throw S.err(400, 'value', 'A percent is 100 at most.');
  const expires = String(body.expires || ''); if (!isDate(expires)) throw S.err(400, 'expires', 'The last day it works is needed.');
  if (expires < today) throw S.err(400, 'expires', 'That last day is already past.');
  let maxUses = null; if (body.maxUses !== '' && body.maxUses != null) { maxUses = Math.floor(Number(body.maxUses)); if (!(maxUses >= 1)) throw S.err(400, 'maxUses', 'The number of uses is 1 or more, or left empty for no limit.'); }
  const ref = db.doc('promoCodes/' + code); const had = await ref.get();
  if (had.exists) throw S.err(409, 'code', 'That code exists already. Pick another, or end the old one and use a new name.');
  const doc = { code, kind, value, lasts: body.lasts === 'always' ? 'always' : 'once', expires, maxUses, uses: 0, note: S.clean(body.note, 200), madeBy: who.email, madeByName: who.name || who.email, madeAt: Date.now() };
  await ref.set(doc);
  return { ok: true, code: view(doc, today) };
}

async function end(db, who, body, today) {
  if (!who || !who.owner) throw S.err(403, 'owner', 'Only an owner ends a promo code.');
  const code = norm(body && body.code); const ref = db.doc('promoCodes/' + code); const s = await ref.get();
  if (!code || !s.exists) throw S.err(404, 'code', 'No such code.');
  const d = s.data() || {}; if (d.endedAt) return { ok: true, code: view(d, today) };
  const set = { endedAt: Date.now(), endedBy: who.email, endedByName: who.name || who.email };
  await ref.set(set, { merge: true });
  return { ok: true, code: view(Object.assign({}, d, set), today) };
}

/* For the checkout: does this code work today, and what does it take off `cents`? Never throws for a bad code. */
async function check(db, raw, today, cents) {
  const code = norm(raw); if (!code) return { ok: false, why: 'empty', message: 'Type a code.' };
  const s = await db.doc('promoCodes/' + code).get(); if (!s.exists) return { ok: false, why: 'unknown', message: 'That code is not known.' };
  const d = s.data() || {}; const st = stateOf(d, today);
  if (st !== 'running') return { ok: false, why: st, message: st === 'expired' ? 'That code is past its last day.' : st === 'used_up' ? 'That code has been used the number of times it allows.' : 'That code is no longer in use.' };
  const out = { ok: true, code, kind: d.kind, value: d.value, words: wordsOf(d), lasts: lastsOf(d), expires: d.expires };
  if (cents != null) { const c = Math.max(0, Math.round(Number(cents) || 0)); const off = d.kind === 'percent' ? Math.round(c * d.value / 100) : Math.min(c, Math.round(d.value * 100)); out.offCents = off; out.payCents = c - off; }
  return out;
}

/* For the checkout, once the payment went through: count one use. Refused if the code stopped working in between. */
async function redeem(db, raw, today, info) {
  const code = norm(raw); const ref = db.doc('promoCodes/' + code);
  return db.runTransaction(async (t) => {
    const s = await t.get(ref); if (!s.exists) throw S.err(404, 'code', 'That code is not known.');
    const d = s.data() || {}; if (stateOf(d, today) !== 'running') throw S.err(409, 'code', 'That code is no longer in use.');
    const uses = (Number(d.uses) || 0) + 1; const last = { at: Date.now(), player: S.clean(info && info.player, 80), email: S.clean(info && info.email, 120) };
    t.set(ref, { uses, lastUse: last }, { merge: true });
    return { ok: true, code, uses };
  });
}

module.exports = { list, add, end, check, redeem, stateOf, wordsOf, norm, canRead };
