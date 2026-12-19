/* R-013 step 3: an approved named discount goes on the player's monthly plan, by an owner, and only when the result is exactly
   what the register's preview says. Ending a line takes it off the plan first. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { fakeDb } = require('./fake-db');
const CAL = require('../lib/calendar');
const D = require('../lib/discounts');
const P = require('../lib/discountplan');

const desk = { email: 'd@x.test', name: 'Dee Desk', role: 'desk' };
const o1 = { email: 'o1@x.test', name: 'Owner One', owner: true, admin: true };
const TODAY = '2026-12-18';
const mkSub = (o) => Object.assign({ id: 'sub_1', status: 'active', cancel_at_period_end: false, discounts: [], metadata: {},
  items: { data: [{ price: { unit_amount: 120000, recurring: { interval: 'month', interval_count: 1 } }, current_period_end: CAL.unixET('2027-01-01', 5, 0) }] } }, o || {});
function fakeStripe(sub, opts) {
  const calls = []; let n = 0; const o = opts || {};
  return { calls,
    coupons: { create: async (p) => { calls.push(['coupon', p]); if (o.noCoupon) throw new Error('permission'); return Object.assign({ id: 'cp_' + (++n) }, p); } },
    subscriptions: {
      retrieve: async (id, q) => { calls.push(['retrieve', id, q]); if (!sub || sub.id !== id) throw new Error('no such subscription'); return q && q.expand ? Object.assign({}, sub, { discounts: sub.discounts.map((x) => (typeof x === 'string' ? { id: x, source: { coupon: sub.__coupons[x] } } : x)) }) : sub; },
      update: async (id, p) => { calls.push(['update', id, p]); if (o.noUpdate) throw new Error('refused'); sub.__coupons = sub.__coupons || {};
        if (p.discounts === '') sub.discounts = []; else if (Array.isArray(p.discounts)) sub.discounts = p.discounts.map((x) => { if (x.discount) return x.discount; const di = 'di_' + (++n); sub.__coupons[di] = x.coupon; return di; });
        return sub; } } };
}
const seed = (enroll) => fakeDb({ 'players/a': { name: 'Ana A', status: 'active', enroll: enroll === undefined ? { subscription: 'sub_1', monthly: 1200 } : enroll } });
const line = { player: 'a', name: 'Staff family', kind: 'percent', value: 50, ends: '2027-05-28' };

test('an owner puts an approved line on the plan: one coupon for the exact amount and number of charges, nothing charged today', async () => {
  const db = seed(); const sub = mkSub(); const st = fakeStripe(sub);
  const { id } = await D.add(db, o1, line, TODAY, 1);
  const r = await P.apply(db, st, o1, { id }, TODAY, 2);
  assert.equal(r.off, 600); assert.equal(r.pays, 600); assert.equal(r.charges, 5); assert.equal(r.first, '2027-01-01'); assert.equal(r.last, '2027-05-01');
  const c = st.calls.find((x) => x[0] === 'coupon')[1];
  assert.equal(c.amount_off, 60000); assert.equal(c.currency, 'usd'); assert.equal(c.duration, 'repeating'); assert.equal(c.duration_in_months, 5); assert.equal(c.max_redemptions, 1);
  assert.equal(c.name, 'Staff family', 'the invoice shows the discount under its own name'); assert.equal(c.metadata.discount, id);
  const u = st.calls.find((x) => x[0] === 'update'); assert.deepEqual(u[2].discounts, [{ coupon: 'cp_1' }]); assert.equal(u[2].proration_behavior, 'none');
  assert.ok(!st.calls.some((x) => /invoice|charge|refund|payment/i.test(x[0])), 'no charge, invoice or refund is made');
  const saved = (await db.doc('discounts/' + id).get()).data().applied;
  assert.equal(saved.coupon, 'cp_1'); assert.equal(saved.subscription, 'sub_1'); assert.equal(saved.byName, 'Owner One'); assert.equal(saved.discount, sub.discounts[0]);
  const row = (await D.list(db, TODAY)).lines[0];
  assert.equal(row.invoice.on, true); assert.match(row.invoice.text, /^Staff family, \$600 off\. Pays \$600 a month, for 5 charges \(Jan 1 to May 1\)\. Put on the plan by Owner One\.$/);
  await assert.rejects(P.apply(db, st, o1, { id }, TODAY, 3), (e) => e.code === 'applied', 'never twice');
  assert.equal(st.calls.filter((x) => x[0] === 'coupon').length, 1);
});

test('only an owner; only an approved, running line', async () => {
  const db = seed(); const st = fakeStripe(mkSub());
  const w = await D.add(db, desk, line, TODAY, 1);
  await assert.rejects(P.apply(db, st, desk, { id: w.id }, TODAY), (e) => e.status === 403);
  await assert.rejects(P.apply(db, st, o1, { id: w.id }, TODAY), (e) => e.code === 'approved', 'a waiting line does not go on a plan');
  await D.decide(db, o1, { id: w.id }, 2);
  await assert.rejects(P.apply(db, st, o1, { id: w.id }, '2027-06-02'), (e) => e.code === 'ended', 'past its end date');
  await assert.rejects(P.apply(db, st, o1, { id: 'nope' }, TODAY), (e) => e.status === 404);
  await D.end(db, o1, { id: w.id }, 3);
  await assert.rejects(P.apply(db, st, o1, { id: w.id }, TODAY), (e) => e.code === 'approved', 'an ended line does not go on a plan');
  assert.equal(st.calls.filter((x) => x[0] === 'coupon' || x[0] === 'update').length, 0, 'nothing was changed');
});

test('it refuses whenever the plan is not exactly what the preview assumed', async () => {
  const tryIt = async (enroll, sub, today, code) => { const db = seed(enroll); const st = fakeStripe(sub); const { id } = await D.add(db, o1, line, TODAY, 1);
    await assert.rejects(P.apply(db, st, o1, { id }, today || TODAY), (e) => e.code === code, code + ': ' + JSON.stringify(enroll));
    assert.equal(st.calls.filter((x) => x[0] === 'coupon' || x[0] === 'update').length, 0, 'nothing was changed: ' + code); };
  await tryIt({ monthly: 1200 }, null, null, 'plan');                                                                     // no plan in the app
  await tryIt(undefined, mkSub({ status: 'past_due' }), null, 'plan');
  await tryIt(undefined, mkSub({ cancel_at_period_end: true }), null, 'plan');                                            // the plan is ending
  await tryIt(undefined, mkSub({ items: { data: [{ price: { unit_amount: 120000, recurring: { interval: 'day', interval_count: 3 } }, current_period_end: CAL.unixET('2027-01-01', 5, 0) }] } }), null, 'plan');   // the staff test plan, every 3 days
  await tryIt(undefined, mkSub({ items: { data: [{ price: { unit_amount: 120000, recurring: { interval: 'month', interval_count: 1 } }, current_period_end: CAL.unixET('2027-01-12', 5, 0) }] } }), null, 'plan');  // not charged on the 1st
  await tryIt({ subscription: 'sub_1', monthly: 995 }, mkSub(), null, 'price');                                           // the roster and the plan disagree on the price
  await tryIt(undefined, mkSub({ discounts: ['di_sibling'] }), null, 'two');                                              // the sibling discount is already on it
  await tryIt(undefined, mkSub(), '2027-01-01', 'first');                                                                 // the 1st: today's charge may be out already
});

test('when the payment account refuses, the line is not marked as on the plan', async () => {
  for (const o of [{ noCoupon: true }, { noUpdate: true }]) {
    const db = seed(); const st = fakeStripe(mkSub(), o); const { id } = await D.add(db, o1, line, TODAY, 1);
    await assert.rejects(P.apply(db, st, o1, { id }, TODAY), (e) => e.status === 502 && /Nothing was changed/.test(e.message));
    assert.equal((await db.doc('discounts/' + id).get()).data().applied, undefined);
    assert.equal((await D.list(db, TODAY)).lines[0].invoice.on, undefined);
  }
});

test('ending a line that is on a plan takes it off the plan first; if that fails the line is not ended', async () => {
  const db = seed(); const sub = mkSub(); const st = fakeStripe(sub); const { id } = await D.add(db, o1, line, TODAY, 1);
  await P.apply(db, st, o1, { id }, TODAY, 2); assert.equal(sub.discounts.length, 1);
  await assert.rejects(P.guardDecline(db, { id, ok: false }), (e) => e.code === 'applied', 'a line on a plan is ended, not declined');
  await P.guardDecline(db, { id, ok: true });
  await assert.rejects(P.takeOff(db, st, desk, { id }), (e) => e.status === 403);
  const bad = fakeStripe(sub, { noUpdate: true });
  await assert.rejects(P.takeOff(db, bad, o1, { id }), (e) => e.status === 502 && /Nothing was ended/.test(e.message));
  assert.equal((await db.doc('discounts/' + id).get()).data().status, 'approved');
  const r = await P.takeOff(db, st, o1, { id }, 5); assert.equal(r.taken, true); assert.deepEqual(sub.discounts, []);
  await D.end(db, o1, { id }, 6);
  const row = (await D.list(db, TODAY)).lines[0]; assert.equal(row.state, 'ended'); assert.equal(row.invoice, null);
  assert.equal((await P.takeOff(db, st, o1, { id }, 7)).taken, false, 'once is enough');
});

test('ending leaves another discount on the plan alone, and a line that never went on a plan touches nothing', async () => {
  const db = seed(); const sub = mkSub(); const st = fakeStripe(sub); const { id } = await D.add(db, o1, line, TODAY, 1);
  await P.apply(db, st, o1, { id }, TODAY, 2);
  sub.discounts.push('di_other'); sub.__coupons.di_other = 'sibling_10';
  await P.takeOff(db, st, o1, { id }, 3); assert.deepEqual(sub.discounts, ['di_other']);
  const plain = await D.add(db, o1, Object.assign({}, line, { name: 'Other' }), TODAY, 4); const before = st.calls.length;
  assert.equal((await P.takeOff(db, st, o1, { id: plain.id }, 5)).taken, false); assert.equal(st.calls.length, before);
});

test('the routes: apply is for owners inside the engine, end takes it off first, and the register file itself stays a record', () => {
  const idx = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  assert.ok(idx.includes("if (route === 'POST /admin/discounts/apply') return send(res, 200, await DPLAN.apply(ctx.db, stripe, who, b, CAL.todayET()));"));
  assert.ok(idx.includes("if (route === 'POST /admin/discounts/decide') await DPLAN.guardDecline(ctx.db, b);"));
  assert.ok(idx.includes("const off = await DPLAN.takeOff(ctx.db, stripe, who, b); const out = await DISC.end(ctx.db, who, b);"));
  const lib = fs.readFileSync(path.join(__dirname, '..', 'lib', 'discounts.js'), 'utf8'); const code = lib.slice(lib.indexOf('*/'));
  for (const s of ['stripe.', 'coupons', 'subscriptions']) assert.ok(!code.includes(s), s);
  assert.ok(fs.readFileSync(path.join(__dirname, '..', 'lib', 'audit.js'), 'utf8').includes("'discounts/apply': 'Put a named discount on a plan'"));
});

test('the answer an owner reads says the amount, the months and the first charge in plain words', async () => {
  const db = seed(); const st = fakeStripe(mkSub()); const { id } = await D.add(db, o1, line, TODAY, 1);
  assert.equal((await P.apply(db, st, o1, { id }, TODAY, 2)).text, 'On the plan. Staff family, $600 off: $600 a month for 5 charges, from Jan 1.');
});
