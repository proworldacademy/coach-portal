const test = require('node:test'); const assert = require('node:assert/strict');
const REFUNDS = require('../lib/refunds'); const { fakeDb } = require('./fake-db');

function fakeStripe(o) {
  const made = [];
  return { made,
    invoices: { retrieve: async (id) => ({ id, customer: 'cus_1', description: 'Afterschool, January tuition', payments: { data: [{ payment: { payment_intent: 'pi_1' } }] } }) },
    checkout: { sessions: { retrieve: async (id) => ({ id, customer: 'cus_1', payment_intent: 'pi_1', line_items: { data: [{ description: 'Court rental' }] } }) } },
    charges: { retrieve: async (id) => ({ id, customer: 'cus_1', payment_intent: 'pi_1', description: 'First month' }) },
    paymentIntents: { retrieve: async () => ({ id: 'pi_1', customer: 'cus_1', latest_charge: { status: o.status || 'succeeded', amount: o.paid, amount_refunded: o.refunded || 0 } }) },
    customers: { retrieve: async () => ({ id: 'cus_1', email: 'Parent@Example.com' }) },
    refunds: { create: async (a, b) => { made.push({ a, b }); return { id: 're_1' }; } } };
}
const owner = { email: 'owner@example.com', name: 'Owner', owner: true };

test('R-031: a refund needs a reason, the right family and an amount that is left', async () => {
  const db = fakeDb({}); const st = fakeStripe({ paid: 2000, refunded: 500 });
  await assert.rejects(() => REFUNDS.refund(st, db, owner, { email: 'parent@example.com', id: 'in_1', reason: '' }), /reason/);
  await assert.rejects(() => REFUNDS.refund(st, db, owner, { email: 'other@example.com', id: 'in_1', reason: 'Rained out' }), /not this family/);
  await assert.rejects(() => REFUNDS.refund(st, db, owner, { email: 'parent@example.com', id: 'in_1', reason: 'Rained out', cents: 1600 }), /Only \$15/);
  await assert.rejects(() => REFUNDS.refund(st, db, owner, { email: 'parent@example.com', id: 'xx_1', reason: 'Rained out' }), /Pick the charge/);
  assert.equal(st.made.length, 0);
  const ask = await REFUNDS.refund(st, db, owner, { email: 'parent@example.com', id: 'in_1', reason: 'Rained out', ask: true });
  assert.equal(ask.left, 1500); assert.equal(ask.cents, 1500); assert.equal(st.made.length, 0, 'asking moves no money');
});

test('R-031: the refund goes back, is written down with who and why, and the family is told', async () => {
  const db = fakeDb({}); const st = fakeStripe({ paid: 2000 }); const mails = [];
  const out = await REFUNDS.refund(st, db, owner, { email: 'Parent@example.com', id: 'cs_9', reason: 'Court was closed', cents: 1000 }, { tellFamily: async (to, m) => mails.push({ to, m }), now: () => 111 });
  assert.equal(out.ok, true); assert.equal(out.cents, 1000); assert.equal(out.left, 1000); assert.equal(out.told, true);
  assert.equal(st.made.length, 1); assert.equal(st.made[0].a.amount, 1000); assert.equal(st.made[0].a.payment_intent, 'pi_1'); assert.equal(st.made[0].a.metadata.why, 'Court was closed');
  assert.match(mails[0].m.subject, /\$10/); assert.match(mails[0].m.text, /Court was closed/); assert.equal(mails[0].to, 'parent@example.com');
  const why = await REFUNDS.reasons(db, 'parent@example.com'); assert.equal(why.cs_9[0].reason, 'Court was closed'); assert.equal(why.cs_9[0].cents, 1000);
  const log = await REFUNDS.log(db); assert.equal(log.length, 1); assert.equal(log[0].by, 'Owner'); assert.equal(log[0].cents, 1000);
});

test('R-031: nothing to refund on a payment that failed or is already refunded', async () => {
  await assert.rejects(() => REFUNDS.refund(fakeStripe({ paid: 2000, refunded: 2000 }), fakeDb({}), owner, { email: 'parent@example.com', id: 'ch_1', reason: 'Twice' }), /already refunded/);
  await assert.rejects(() => REFUNDS.refund(fakeStripe({ paid: 2000, status: 'failed' }), fakeDb({}), owner, { email: 'parent@example.com', id: 'ch_1', reason: 'Twice' }), /did not go through/);
});

test('A refunded walk-in says so on its own record: found by the id on the charge, or by the payment the record kept', async () => {
  const db = fakeDb({ 'coachWalkins/w1': { name: 'Leo Marlowe', status: 'billed', pay: { state: 'paid', intent: 'pi_1', paidCents: 100 } } });
  const st = fakeStripe({ paid: 100 }); const base = st.paymentIntents.retrieve;
  st.paymentIntents.retrieve = async () => Object.assign(await base(), { metadata: { kind: 'dropin', walkin: 'w1' } });
  const out = await REFUNDS.refund(st, db, owner, { email: 'parent@example.com', id: 'ch_1', reason: 'Added by mistake' }, { now: () => 777 });
  assert.equal(out.ok, true); const w = (await db.doc('coachWalkins/w1').get()).data();
  assert.equal(w.pay.refundedCents, 100); assert.equal(w.pay.refundedAt, 777); assert.equal(w.pay.paidCents, 100); assert.equal(w.pay.state, 'paid'); assert.equal(w.status, 'billed');
  /* no id on the charge and no such record: the refund still goes through */
  const db2 = fakeDb({}); const out2 = await REFUNDS.refund(fakeStripe({ paid: 500 }), db2, owner, { email: 'parent@example.com', id: 'ch_1', reason: 'Rained out' });
  assert.equal(out2.ok, true);
});
