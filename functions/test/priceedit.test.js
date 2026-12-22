/* Programs & prices, step 2 (owner, Dec 22, 2026): an owner changes a one-time price; the monthly plans cannot be changed here. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeDb } = require('./fake-db');
const { fakeStripe } = require('./fake-stripe');
const CAT = require('../lib/catalog');
const S = require('../lib/stripe');
const PE = require('../lib/priceedit');

const price = (lookup, cents) => ({ id: 'price_' + lookup, object: 'price', lookup_key: lookup, unit_amount: cents, type: 'one_time', active: true, currency: 'usd', product: 'prod_VSweKxrlHVGGqf', metadata: {} });
const pack = () => CAT.program('afterschool').packs.find((k) => k.lookup === 'afterschool_2027_flex10');

test('the list holds only one-time prices: packs, weeks, single sessions, the semester, camp options, lesson packages; no monthly plan', () => {
  PE.reset();
  const items = PE.list('2026-12-22'); const keys = new Set(items.map((x) => x.lookup));
  assert.ok(keys.has('afterschool_2027_flex10')); assert.ok(keys.has('afterschool_2027_dropin'));
  for (const p of CAT.PROGRAMS) for (const pl of p.plans) assert.ok(!keys.has(pl.lookup), pl.lookup + ' is a monthly plan');
  assert.ok(!keys.has('sparring_1p_60m')); assert.ok(!keys.has('court_clay_nonmember'));
  assert.equal(items.find((x) => x.lookup === 'afterschool_2027_flex10').price, 1095);
});

test('an owner changes a pack price: a new Stripe price takes the lookup key, the catalog follows on every instance, the sale uses it, and it is logged', async () => {
  PE.reset();
  const stripe = fakeStripe({ prices: [price('afterschool_2027_flex10', 109500)], products: {} }); const db = fakeDb({});
  const out = await PE.change(stripe, db, { email: 'owner@proworldacademy.com' }, { lookup: 'afterschool_2027_flex10', price: '1150' });
  assert.deepEqual([out.ok, out.was, out.price], [true, 1095, 1150]);
  const made = stripe._calls.find((c) => c.name === 'prices.create').args;
  assert.deepEqual([made.unit_amount, made.lookup_key, made.transfer_lookup_key, made.product, made.recurring], [115000, 'afterschool_2027_flex10', true, 'prod_VSweKxrlHVGGqf', undefined]);
  assert.equal(pack().price, 1150);
  assert.equal(CAT.publicCatalog('2026-12-22').programs.find((p) => p.id === 'afterschool').packs[0].price, 1150);
  assert.equal(CAT.oneTimeLines().afterschool_2027_flex10.price, 1150);
  const saved = (await db.doc('settings/prices').get()).data();
  assert.equal(saved.afterschool_2027_flex10.price, 1150); assert.equal(saved.afterschool_2027_flex10.was, 1095); assert.equal(saved.afterschool_2027_flex10.by, 'owner@proworldacademy.com');
  assert.equal((await db.collection('priceChanges').get()).docs.length, 1);
  assert.equal(PE.list('2026-12-22').find((x) => x.lookup === 'afterschool_2027_flex10').changed.was, 1095);
  // another engine instance: nothing applied yet, then the load lays the change over the catalog
  PE.reset(); assert.equal(pack().price, 1095); await PE.load(db); assert.equal(pack().price, 1150);
  // the same price again changes nothing
  const again = await PE.change(stripe, db, { email: 'owner@proworldacademy.com' }, { lookup: 'afterschool_2027_flex10', price: 1150 });
  assert.equal(again.same, true); assert.equal(stripe._calls.filter((c) => c.name === 'prices.create').length, 1);
  PE.reset();
});

test('refused: a monthly plan, a price of zero, a price Stripe holds as recurring; nothing is written', async () => {
  PE.reset();
  const stripe = fakeStripe({ prices: [Object.assign(price('afterschool_2027_dropin', 12500), { type: 'recurring', recurring: { interval: 'month' } })], products: {} }); const db = fakeDb({});
  const plan = CAT.program('afterschool').plans[0].lookup;
  await assert.rejects(PE.change(stripe, db, { email: 'o@x' }, { lookup: plan, price: 500 }), /cannot be changed from here/);
  await assert.rejects(PE.change(stripe, db, { email: 'o@x' }, { lookup: 'afterschool_2027_flex10', price: 0 }), /from 1 to 50,000/);
  await assert.rejects(PE.change(stripe, db, { email: 'o@x' }, { lookup: 'afterschool_2027_dropin', price: 130 }), /not a one-time price/);
  assert.equal(stripe._calls.filter((c) => c.name === 'prices.create').length, 0);
  assert.equal((await db.doc('settings/prices').get()).exists, false);
  assert.equal(CAT.program('afterschool').dropin.price, 125);
  PE.reset();
});

test('Stripe took the new price but the app could not save it: the second Save makes no second Stripe price', async () => {
  PE.reset();
  const stripe = fakeStripe({ prices: [price('afterschool_2027_flex10', 120000)], products: {} }); const db = fakeDb({});
  S.forget(stripe);
  const out = await PE.change(stripe, db, { email: 'o@x' }, { lookup: 'afterschool_2027_flex10', price: 1200 });
  assert.equal(out.price, 1200); assert.equal(stripe._calls.filter((c) => c.name === 'prices.create').length, 0); assert.equal(pack().price, 1200);
  PE.reset();
});

test('court rental and a coach hour: the numbers are the app own, no Stripe price is made; a court then costs the new amount and a private the new rate', async () => {
  PE.reset();
  const CC = require('../lib/coachcal'); const SCHED = require('../lib/schedule');
  const stripe = fakeStripe({ prices: [], products: {} }); const db = fakeDb({});
  const items = PE.list('2026-12-22');
  assert.equal(items.find((x) => x.lookup === 'court:hour').price, 20);
  assert.equal(items.find((x) => x.lookup === 'coach:robby-talle').price, 100); assert.ok(!items.some((x) => /test/i.test(x.label) && x.lookup.startsWith('coach:')));
  const c = await PE.change(stripe, db, { email: 'owner@proworldacademy.com' }, { lookup: 'court:hour', price: 25 });
  assert.deepEqual([c.was, c.price], [20, 25]); assert.equal(SCHED.RENT.hourCents, 2500); assert.equal(CAT.COURTS.hard.price, 25); assert.equal(CAT.COURTS.clay.price, 25);
  assert.equal(CC.centsOf(60, 'Robby Talle'), 10000);
  const r = await PE.change(stripe, db, { email: 'owner@proworldacademy.com' }, { lookup: 'coach:robby-talle', price: 110 });
  assert.deepEqual([r.was, r.price], [100, 110]); assert.equal(CC.centsOf(60, 'Robby Talle'), 11000); assert.equal(CC.centsOf(30, 'Robby T.'), 5500); assert.equal(CC.centsOf(60, 'Florian Riglet'), 15000);
  const d = await PE.change(stripe, db, { email: 'owner@proworldacademy.com' }, { lookup: 'coach:default', price: 140 });
  assert.equal(d.price, 140); assert.equal(CC.centsOf(60, 'Somebody New'), 14000);
  assert.equal(stripe._calls.filter((x) => x.name === 'prices.create').length, 0);
  assert.equal((await db.collection('priceChanges').get()).docs.length, 3);
  await assert.rejects(PE.change(stripe, db, { email: 'o@x' }, { lookup: 'coach:nobody-here', price: 90 }), /cannot be changed from here/);
  await assert.rejects(PE.change(stripe, db, { email: 'o@x' }, { lookup: 'court:hour', price: 5000 }), /at most/);
  // another instance: the file's own numbers, then the saved ones
  PE.reset(); assert.equal(SCHED.RENT.hourCents, 2000); assert.equal(CC.centsOf(60, 'Robby Talle'), 10000); await PE.load(db); assert.equal(SCHED.RENT.hourCents, 2500); assert.equal(CC.centsOf(60, 'Robby Talle'), 11000);
  PE.reset();
});
