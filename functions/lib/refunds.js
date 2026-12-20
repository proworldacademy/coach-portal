/* Refunds by Admin, with a reason (R-031, Dec 18, 2026).
   One paid line of a family (an invoice, a payment page, or a card-on-file charge: the ids the billing history shows) is refunded
   in full or in part. A reason is required. Every refund is written down (who, when, how much, why), the family is e-mailed, and
   the billing history shows it because it reads Stripe. Nothing here charges anything.
   deps: { tellFamily(email, { subject, text, push }), now? } */
const S = require('./stripe');
const usd = (c) => '$' + (Number.isInteger(c / 100) ? c / 100 : (c / 100).toFixed(2));
const lower = (s) => String(s || '').trim().toLowerCase();
const idOf = (v) => (typeof v === 'string' ? v : (v && v.id) || '');

/* the payment behind a line of the billing history, and whose it is */
async function find(stripe, id) {
  id = String(id || '').trim(); let pi = '', customer = '', label = '';
  if (/^in_/.test(id)) {
    const inv = await stripe.invoices.retrieve(id, { expand: ['payments'] }); customer = idOf(inv.customer);
    const p = inv.payments && inv.payments.data && inv.payments.data.find((x) => x.payment && x.payment.payment_intent);
    pi = p ? idOf(p.payment.payment_intent) : idOf(inv.payment_intent); label = String(inv.description || (inv.lines && inv.lines.data && inv.lines.data[0] && inv.lines.data[0].description) || 'Payment');
  } else if (/^cs_/.test(id)) {
    const s = await stripe.checkout.sessions.retrieve(id, { expand: ['line_items'] }); customer = idOf(s.customer); pi = idOf(s.payment_intent);
    label = String((s.line_items && s.line_items.data && s.line_items.data[0] && s.line_items.data[0].description) || 'Payment');
  } else if (/^ch_/.test(id)) {
    const ch = await stripe.charges.retrieve(id); customer = idOf(ch.customer); pi = idOf(ch.payment_intent); label = String(ch.description || 'Payment');
  } else throw S.err(400, 'item', 'Pick the charge to refund from the family\'s billing list.');
  if (!pi) throw S.err(400, 'item', 'That line has no card payment to refund.');
  const intent = await stripe.paymentIntents.retrieve(pi, { expand: ['latest_charge'] }); const ch = intent.latest_charge && typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
  if (!ch || ch.status !== 'succeeded') throw S.err(400, 'item', 'That payment did not go through, so there is nothing to refund.');
  if (!customer) customer = idOf(intent.customer);
  let email = ''; try { const c = customer ? await stripe.customers.retrieve(customer) : null; email = lower(c && !c.deleted && c.email); } catch (e) { email = ''; }
  /* a walk-in drop-in carries the id of its walk-in record (lib/walkpay.js) */
  const walkin = S.clean((intent.metadata && intent.metadata.walkin) || (ch.metadata && ch.metadata.walkin) || '', 80);
  return { pi, customer, email, walkin, label: S.clean(label.split('\n')[0], 120), paid: ch.amount, refunded: ch.amount_refunded || 0 };
}

async function refund(stripe, db, who, body, deps) {
  if (!stripe) throw S.err(503, 'stripe', 'Payments are not connected.');
  const email = lower(body && body.email); const reason = S.clean(body && body.reason, 400);
  if (reason.length < 3) throw S.err(400, 'reason', 'Write the reason for the refund. The family sees it.');
  const f = await find(stripe, body && body.id);
  if (!email || f.email !== email) throw S.err(400, 'family', 'That charge is not this family\'s.');
  const left = f.paid - f.refunded; if (left <= 0) throw S.err(409, 'refunded', 'That charge is already refunded in full.');
  const all = body.cents === undefined || body.cents === null || body.cents === ''; const cents = all ? left : Math.round(Number(body.cents));
  if (!Number.isFinite(cents) || cents <= 0) throw S.err(400, 'amount', 'How much to refund?');
  if (cents > left) throw S.err(400, 'amount', `Only ${usd(left)} of that charge is left to refund.`);
  if (body.ask === true) return { ok: true, ask: true, label: f.label, paid: f.paid, refunded: f.refunded, left, cents };
  const r = await stripe.refunds.create({ payment_intent: f.pi, amount: cents, reason: 'requested_by_customer', metadata: { kind: 'admin-refund', by: S.clean(who.email, 120), why: reason } },
    { idempotencyKey: ['admin-refund', f.pi, f.refunded, cents].join(':') });
  const at = deps && deps.now ? deps.now() : Date.now();
  try { await db.collection('refundLog').add({ at, by: who.email || '', byName: who.name || '', email, item: String(body.id), pi: f.pi, refund: r.id || '', cents, reason, label: f.label, paid: f.paid, before: f.refunded }); } catch (e) { /* the money is back; the note is a record */ }
  /* A refunded walk-in says so on its own record (Dec 20, 2026, asked by Coaches and Admin): the Admin player card reads pay.refundedCents
     and shows "charged, then refunded". The record is found by the id the charge carries, or by the payment the record kept. */
  try {
    let wid = f.walkin;
    if (!wid) { const q = await db.collection('coachWalkins').where('pay.intent', '==', f.pi).get(); wid = q.docs && q.docs[0] ? q.docs[0].id : ''; }
    if (wid && /^[A-Za-z0-9_.:-]+$/.test(wid)) { const ref = db.collection('coachWalkins').doc(wid); const snap = await ref.get(); if (snap.exists) await ref.set({ pay: { refundedCents: f.refunded + cents, refundedAt: at } }, { merge: true }); }
  } catch (e) { /* the money is back; the walk-in record misses one line */ }
  let told = false;
  try {
    if (deps && deps.tellFamily) {
      await deps.tellFamily(email, { subject: `Refund from ProWorld Academy: ${usd(cents)}`, push: { title: 'Refund on its way', body: `${usd(cents)} is going back to your card.`, url: '/family#billing' },
        text: ['Hello,', '', `We refunded ${usd(cents)} to the card you paid with.`, `For: ${f.label}.`, `Reason: ${reason}`, '', 'It shows on your card in 5 to 10 business days, depending on your bank. You can see it under Billing in the app.', '', 'ProWorld Academy'].join('\n') });
      told = true;
    }
  } catch (e) { told = false; }
  return { ok: true, cents, left: left - cents, label: f.label, told };
}

/* what was refunded to one family and why: the family's billing list shows the reason on the line */
async function reasons(db, email) {
  const out = {}; try { (await db.collection('refundLog').where('email', '==', lower(email)).get()).docs.forEach((d) => { const x = d.data() || {}; if (!x.item) return; (out[x.item] = out[x.item] || []).push({ cents: x.cents || 0, reason: String(x.reason || ''), at: x.at || 0 }); }); } catch (e) { /* none */ }
  return out;
}
/* the record, newest first (Admin and the owners) */
async function log(db, n) {
  let rows = []; try { rows = (await db.collection('refundLog').get()).docs.map((d) => Object.assign({ id: d.id }, d.data() || {})); } catch (e) { rows = []; }
  return rows.sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, n || 200).map((x) => ({ at: x.at, by: x.byName || x.by, email: x.email, label: x.label, cents: x.cents, reason: x.reason }));
}
module.exports = { find, refund, reasons, log, usd };
