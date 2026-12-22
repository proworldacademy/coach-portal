/* BOOKS, STEP 2 (F-163, Dec 22, 2026): the real Stripe fee and the payout of every payment, read from Stripe.
   Read only: nothing is created, changed, charged or refunded at Stripe from here.

   Stripe keeps one line per movement of money (a "balance transaction"): a payment, a refund, a dispute. Each line carries the
   real fee and the net. A payout (the deposit to the bank) is a batch of those lines. So the sheet for the accountant is:
   one row per movement, with the fee, the net, and the payout it left in (number and bank date), blank while it has not left yet.

   Privacy: the row carries the name on the payment and what was paid for. No e-mail, no phone, no card. */
'use strict';

const DAY = 86400000;
const MAX_DAYS = 120, MAX_PAYOUTS = 60, MAX_LINES = 5000;
const day = (sec) => (sec ? new Date(sec * 1000).toISOString().slice(0, 10) : '');
const KIND = { charge: 'Payment', payment: 'Payment', refund: 'Refund', payment_refund: 'Refund', payment_failure_refund: 'Refund', adjustment: 'Dispute or adjustment', stripe_fee: 'Stripe fee', application_fee: 'Stripe fee' };

async function all(iter, cap) { const out = []; for await (const x of iter) { out.push(x); if (out.length >= cap) break; } return out; }

/* Stripe refuses a restricted key that has no read access to a resource with a permission error. That is an owner's click in Stripe,
   so it is said in plain words and never retried here. */
function needsAccess(e) { const t = String((e && (e.code || e.type)) || '') + ' ' + String((e && e.message) || ''); return (e && e.statusCode === 403) || /permission|restricted|does not have access/i.test(t); }

/* the permission Stripe names in its refusal ("rak_payout_read"), and nothing else of the message: it can hold a part of the key */
function needed(e) { return Array.from(new Set(String((e && e.message) || '').match(/\brak_[a-z_]+/g) || [])).join(', '); }

/* put the payment or the refund back on each line, for the name and what was paid for. If Stripe does not answer, the money columns stand and the name stays blank */
async function fillSources(stripe, lines, since) {
  const by = {}; const q = { created: { gte: since }, limit: 100 };
  try { for (const c of await all(stripe.charges.list(q), MAX_LINES)) by[c.id] = c; } catch (e) { /* names stay blank */ }
  try { for (const x of await all(stripe.refunds.list(Object.assign({ expand: ['data.charge'] }, q)), MAX_LINES)) by[x.id] = x; } catch (e) { /* names stay blank */ }
  for (const bt of lines) if (typeof bt.source === 'string' && by[bt.source]) bt.source = by[bt.source];
}

/* one row of the sheet from one balance transaction; `payouts` maps a transaction id to its payout */
function row(bt, payouts) {
  const src = bt.source && typeof bt.source === 'object' ? bt.source : null;
  const charge = src && src.object === 'refund' && src.charge && typeof src.charge === 'object' ? src.charge : src;
  const bd = (charge && charge.billing_details) || {};
  const po = payouts[bt.id] || null;
  const id = (v) => (v && typeof v === 'object' ? v.id : v) || '';
  return {
    date: day(bt.created), kind: KIND[bt.type] || 'Other', name: String(bd.name || '').trim(),
    what: String((charge && charge.description) || bt.description || '').trim(),
    amountCents: bt.amount || 0, feeCents: bt.fee || 0, netCents: bt.net || 0,
    payout: po ? po.id : '', payoutDate: po ? po.date : '', available: day(bt.available_on),
    reference: src ? src.id || '' : id(bt.source), paymentIntent: charge ? id(charge.payment_intent) : '', id: bt.id,
  };
}

async function read(stripe, opts) {
  const now = (opts && opts.now) || Date.now();
  const days = Math.min(MAX_DAYS, Math.max(1, Math.round(Number(opts && opts.days) || 60)));
  const since = Math.floor((now - days * DAY) / 1000);
  let lines, pos, step = 'the fees (Balance)';
  /* Dec 22, 2026: the lines are asked for WITHOUT their payment inside (expand data.source). With Read on Balance and on Payouts saved
     on the key, Stripe still refused that request. The payments and refunds are read on their own below, which the key already may do. */
  try {
    lines = await all(stripe.balanceTransactions.list({ created: { gte: since }, limit: 100 }), MAX_LINES);
    step = 'the payouts (Payouts)';
    pos = await all(stripe.payouts.list({ created: { gte: since }, limit: 100 }), MAX_PAYOUTS);
  } catch (e) {
    if (needsAccess(e)) { const need = needed(e); return { ok: false, reason: 'access', step, need, message: `Stripe did not let the app read ${step}. An owner checks that the app's Stripe key has Read on Balance and on Payouts; nothing else changes.${need ? ' Stripe asks for: ' + need + '.' : ''}` }; }
    throw e;
  }
  await fillSources(stripe, lines, since);
  /* which movement left in which payout: Stripe answers that per payout */
  const payouts = {}; let unknown = 0;
  for (const po of pos) {
    if (po.status === 'failed' || po.status === 'canceled') continue;
    try { const inPo = await all(stripe.balanceTransactions.list({ payout: po.id, limit: 100 }), MAX_LINES); inPo.forEach((bt) => { if (bt.type !== 'payout') payouts[bt.id] = { id: po.id, date: day(po.arrival_date) }; }); }
    catch (e) { unknown += 1; }   // a manual payout has no list of its own
  }
  const rows = lines.filter((bt) => bt.type !== 'payout').map((bt) => row(bt, payouts)).sort((a, b) => b.date.localeCompare(a.date));
  const sum = (k) => rows.reduce((n, r) => n + r[k], 0);
  return {
    ok: true, days, since: day(since), count: rows.length, capped: lines.length >= MAX_LINES,
    grossCents: sum('amountCents'), feeCents: sum('feeCents'), netCents: sum('netCents'),
    payouts: pos.filter((p) => p.status !== 'failed' && p.status !== 'canceled').map((p) => ({ id: p.id, date: day(p.arrival_date), cents: p.amount, status: p.status })),
    payoutsUnread: unknown, waitingCents: rows.filter((r) => !r.payout).reduce((n, r) => n + r.netCents, 0), rows,
  };
}

/* the sheet; a cell that starts like a formula is made plain text */
function csv(out) {
  const q = (v) => { let t = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return '"' + t.replace(/"/g, '""') + '"'; };
  const m = (c) => ((Number(c) || 0) / 100).toFixed(2);
  const head = ['Date', 'Type', 'Name on the payment', 'What', 'Amount', 'Stripe fee', 'Net', 'Payout number', 'Payout bank date', 'Stripe reference', 'Payment number'];
  return [head.join(',')].concat(((out && out.rows) || []).map((r) => [q(r.date), q(r.kind), q(r.name), q(r.what), m(r.amountCents), m(r.feeCents), m(r.netCents), q(r.payout || 'not paid out yet'), q(r.payoutDate), q(r.reference), q(r.paymentIntent)].join(','))).join('\r\n');
}

module.exports = { read, row, csv, needsAccess, MAX_DAYS };
