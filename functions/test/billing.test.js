'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const CAL = require('../lib/calendar');
const CAT = require('../lib/catalog');
const S = require('../lib/stripe');
const CHECKOUT = require('../lib/checkout');
CHECKOUT._setClock(() => Date.UTC(2026, 9, 13, 14, 0, 0));   // the fixtures live on Oct 13, 2026 — the tests must not age with the real calendar
const JOBS = require('../lib/jobs');
const { fakeStripe } = require('./fake-stripe');
const { frozen } = require('./frozen');

/* The published examples in backend/BILLING-RULES.md (Afterschool · 3 days · $980) */
test('months are charged whole, except November (Thanksgiving week) and December (Christmas break), by the share of weekdays (owner, Dec 20, 2026); January and spring break take nothing off; the summer is not charged', () => {
  const t = (y, m) => CAL.monthFactor(y, m);
  for (const [y, m] of [[2026, 9], [2027, 0], [2027, 1], [2027, 2], [2027, 3]]) assert.equal(t(y, m).trainingDays, t(y, m).weekdays);
  assert.deepEqual([t(2026, 10).trainingDays, t(2026, 10).weekdays], [16, 21]);   // November: Thanksgiving week (Nov 23 to 27) is taken off
  assert.deepEqual([t(2026, 11).trainingDays, t(2026, 11).weekdays], [14, 23]);   // December: the break from Dec 21 is taken off
  assert.deepEqual([t(2027, 4).trainingDays, t(2027, 4).weekdays], [21, 21]);   // May is a full month (owners, Dec 20, 2026: January to May); the summer takes days off the price from June 1
  assert.equal(t(2027, 5).trainingDays, 0); assert.equal(t(2027, 6).trainingDays, 0);
  const P = 98000;
  for (const [y, m] of [[2027, 0], [2027, 2]]) assert.equal(CAL.monthChargeCents(P, y, m, 1), 98000);   // Jan (the break runs to Jan 1) and Mar: the whole month
  assert.equal(CAL.monthChargeCents(P, 2026, 10, 1), 74700);   // November $747: 16 of 21 weekdays
  assert.equal(CAL.monthChargeCents(P, 2026, 11, 1), 59700);   // December $597: 14 of 23 weekdays
  /* the dates are the rules file's, not the code's: another year's calendar gives another share */
  const R = require('../billing-rules.json'); const tk = R.breaks.find((b) => /Thanksgiving/.test(b.label)); const was = [tk.from, tk.to];
  try { tk.from = '2026-11-25'; tk.to = '2026-11-27'; assert.deepEqual([t(2026, 10).trainingDays, t(2026, 10).weekdays], [18, 21]); } finally { tk.from = was[0]; tk.to = was[1]; }
  assert.equal(CAL.monthChargeCents(P, 2027, 4, 1), 98000);    // May: the whole month
  assert.equal(CAL.monthChargeCents(P, 2027, 5, 1), 0);        // June: no tuition
  assert.equal(CAL.monthCreditCents(P, 2026, 10), 23300);
  assert.equal(CAL.isTrainingDay('2027-03-24'), true);         // spring break week is a normal training week
  assert.equal(CAL.isTrainingDay('2026-11-25'), false);        // the academy is still closed Thanksgiving week
});

test('a late start pays the calendar days left in the month, the start day counted, to the cent (Q39); then the whole month on the 1st', () => {
  const q = CAL.firstMonthQuote(98000, '2026-10-13');
  assert.equal(q.cents, 60065);                                   // Oct 13 start: 19 of 31 days of $980 = $600.65
  assert.match(q.label, /October tuition \(prorated: 19 of 31 days, from Oct 13\)/);
  assert.equal(q.anchor, '2026-11-01');
  assert.equal(new Date(q.anchorUnix * 1000).toISOString(), '2026-11-01T11:00:00.000Z');   // 06:00 Delray Beach = 11:00 UTC (EDT ends Nov 1 at 2 AM → EST)
  assert.equal(q.next.cents, 74700);                              // the next 1st is November: Thanksgiving week off, 16 of 21 weekdays
  assert.equal(CAL.firstMonthQuote(52500, '2027-01-18').cents, 23710);   // the brief's example: 14 of 31 days = $237.10
  const w = CAL.firstMonthQuote(98000, '2026-12-19');             // a start in a break rolls to the first training day, and that month is paid whole
  assert.equal(w.start, '2027-01-04'); assert.equal(w.cents, 98000); assert.equal(w.anchor, '2027-02-01');
  const s = CAL.firstMonthQuote(98000, '2026-11-01');             // the 1st itself: the month, less the Thanksgiving week (16 of 21 weekdays)
  assert.equal(s.cents, 74700); assert.equal(s.anchor, '2026-12-01');
  const may = CAL.firstMonthQuote(98000, '2027-05-10');           // May is a whole month: a late start pays the calendar days left (22 of 31)
  assert.equal(may.cents, 69548); assert.equal(may.next.cents, 0);
});

test('time zone helpers are DST-safe', () => {
  assert.equal(new Date(CAL.unixET('2027-03-01', 6, 0) * 1000).toISOString(), '2027-03-01T11:00:00.000Z');   // EST
  assert.equal(new Date(CAL.unixET('2027-07-01', 6, 0) * 1000).toISOString(), '2027-07-01T10:00:00.000Z');   // EDT
  assert.equal(CAL.dateOfUnixET(CAL.unixET('2026-11-01', 6, 0)), '2026-11-01');
  assert.equal(CAL.dateOfUnixET(CAL.unixET('2026-11-01', 0, 30)), '2026-11-01');
});

test('functions/billing-rules.json is the same file as backend/billing-rules.json', () => {
  const a = fs.readFileSync(path.join(__dirname, '..', 'billing-rules.json'), 'utf8');
  const b = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'billing-rules.json'), 'utf8');
  assert.equal(a, b, 'copy backend/billing-rules.json into functions/ (the deploy only ships the functions folder)');
});

test('functions/index.js parses (it is never required by the tests, so a stray comment or brace would only show at deploy)', () => {
  require('child_process').execFileSync(process.execPath, ['--check', path.join(__dirname, '..', 'index.js')], { stdio: 'pipe' });
});

test('every catalog line has a lookup key and the lines are unique', () => {
  const lines = CAT.oneTimeLines();
  assert.equal(Object.keys(lines).length, 144);   // + the 14 day and week prices of the four summer 2027 camps                                              // + the U10 $85 single and the Afterschool $125 drop-in (F-104, F-108)
  assert.equal(lines.u10_2027_dropin.price, 85); assert.equal(lines.afterschool_2027_dropin.price, 125); assert.equal(lines.afterschool_fall26_dropin.price, 115); assert.equal(lines.u10adv_fall26_dropin.price, 75);
  //                                              // 94 Play by Point lines + the $1 test private + 18 winter camp lines + 3 Full Time 2027 lines
  for (const p of CAT.PROGRAMS) for (const pl of p.plans) if (!pl.every) assert.match(pl.lookup, /_monthly$/);
  assert.equal(lines['lesson_tester_1p_60m'].price, 1); assert.equal(lines['lesson_tester_1p_60m'].qbo, 'Test');
  assert.ok(lines['tg26_u10_saturday_dropin'] && lines['tg26_u10_saturday_dropin'].price === 60);
  assert.ok(lines['sparring_1p_60m'].byProduct);
});

/* ── checkout ── */
const PRICES = [];
for (const p of CAT.PROGRAMS) for (const pl of p.plans) { if (PRICES.some((x) => x.lookup_key === pl.lookup)) continue;   // ITF Pro sells Full Time's Fall 2026 prices: one price in Stripe
  const c = CAT.cycleOf(pl); PRICES.push({ id: 'price_' + pl.lookup, object: 'price', active: true, lookup_key: pl.lookup, type: 'recurring', recurring: { interval: c.interval, interval_count: c.count }, unit_amount: pl.monthly * 100, product: p.product }); }
for (const [k, l] of Object.entries(CAT.oneTimeLines())) if (!l.byProduct) PRICES.push({ id: 'price_' + k, object: 'price', active: true, lookup_key: k, type: 'one_time', unit_amount: Math.round(l.price * 100), product: l.product });
const PRODUCTS = { prod_VSwrEVcItQBJ4t: { id: 'prod_VSwrEVcItQBJ4t', default_price: { id: 'price_sparring', type: 'one_time', unit_amount: 5000 } } };
const family = { player: { first: 'Ava', last: 'Torres', dob: '2014-05-02' }, parent: { name: 'Jane Torres', email: 'Jane.Torres@example.com', phone: '(561) 555-0101' }, agree: true, authorize: true };

const NOW_OCT13 = Date.UTC(2026, 9, 13, 14, 0, 0) / 1000;                                   // Oct 13, 2026 10:00 Delray Beach

test('monthly enrollment: the start month is a plain payment that saves the card; the plan is created on the next 1st with no proration', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const out = await CHECKOUT.createMonthlySession(stripe, Object.assign({ kind: 'monthly', program: 'afterschool', plan: '3', days: ['Mon', 'Wed', 'Fri'], start: '2026-10-13', _today: '2026-10-13', _now: NOW_OCT13, idempotency: 'abc' }, family));
  assert.match(out.url, /^https:\/\/checkout\.stripe\.com\//);
  const call = stripe._calls.find((c) => c.name === 'checkout.sessions.create');
  const p = call.args.params;
  assert.equal(p.mode, 'payment');                                                          // no subscription at checkout → no "trial" anywhere
  assert.equal(p.line_items.length, 1);
  assert.deepEqual(p.line_items[0].price_data, { currency: 'usd', product: 'pw_firstmonth_afterschool', unit_amount: 60065 });
  assert.equal(p.payment_intent_data.setup_future_usage, 'off_session');
  assert.equal(p.invoice_creation.enabled, true);
  assert.equal(p.metadata.kind, 'program'); assert.equal(p.metadata.days, 'Mon,Wed,Fri'); assert.equal(p.metadata.player, 'Ava Torres');
  /* F-162: the QuickBooks fields, the same on the session, the payment and the invoice */
  for (const m of [p.metadata, p.payment_intent_data.metadata, p.invoice_creation.invoice_data.metadata]) assert.deepEqual([m.qb_class, m.qb_item, m.revenue_type, m.service_month, m.child_name, m.coach_id], ['Afterschool', 'Afterschool · 3 Days per week', 'tuition_monthly', '2026-10', 'Ava Torres', undefined]);
  assert.equal(new Date(parseInt(p.metadata.anchor, 10) * 1000).toISOString(), '2026-11-01T11:00:00.000Z');
  assert.equal(p.metadata.price, 'price_afterschool_fall26_3d_monthly');
  assert.equal(p.customer, stripe._db.customers[0].id);
  assert.equal(stripe._db.customers[0].email, 'jane.torres@example.com');
  assert.ok(p.custom_text.submit.message.startsWith('Due today: October tuition (prorated: 19 of 31 days, from Oct 13). Then $747 on Nov 1'));
  assert.ok(!/late fee/i.test(p.custom_text.submit.message), 'no late fee since Dec 18, 2026'); assert.ok(p.custom_text.submit.message.includes('If a payment does not go through, we contact you.'));
  assert.ok(p.custom_text.submit.message.length <= 1200);
  assert.equal(call.args.opts.idempotencyKey, 'enroll_abc');
  assert.equal(out.quote.mode, 'charge'); assert.equal(out.quote.dueCents, 60065);
  assert.match(out.quote.then, /^Then \$747 on Nov 1 \(16 of 21 weekdays · thanksgiving break off\), and \$980 on the 1st of every month after/);

  // Stripe confirms the payment (the family lands on the thank-you page): the plan is created on the saved card.
  const session = stripe._db.sessions[0];
  Object.assign(session, { status: 'complete', payment_status: 'paid', customer: stripe._db.customers[0], payment_intent: { id: 'pi_1', payment_method: 'pm_card_1' }, line_items: { data: [{ description: 'Afterschool | Fall 2026 — start month (prorated by training days)', amount_total: 62400 }] }, customer_details: { email: 'jane.torres@example.com' } });
  const st = await frozen(NOW_OCT13 * 1000, () => CHECKOUT.sessionStatus(stripe, session.id));   // the plan is created "today" (Oct 13 in this story): the anchor stays Nov 1
  assert.equal(st.status, 'complete'); assert.equal(st.paid, 60065);
  const created = stripe._calls.filter((c) => c.name === 'subscriptions.create');
  assert.equal(created.length, 1);
  const sp = created[0].args.params;
  assert.equal(sp.customer, stripe._db.customers[0].id);
  assert.equal(sp.items[0].price, 'price_afterschool_fall26_3d_monthly');
  assert.equal(sp.default_payment_method, 'pm_card_1');
  assert.equal(sp.proration_behavior, 'none');
  assert.equal(new Date(sp.billing_cycle_anchor * 1000).toISOString(), '2026-11-01T11:00:00.000Z');
  assert.equal(sp.metadata.session, session.id); assert.equal(sp.metadata.player, 'Ava Torres'); assert.equal(sp.metadata.price, undefined);
  assert.equal(created[0].args.opts.idempotencyKey, 'plan_' + session.id);
  assert.equal(stripe._db.customers[0].invoice_settings.default_payment_method, 'pm_card_1');   // the same card pays one-off charges on file
  assert.equal(st.enrollment.subscription, stripe._db.subscriptions[0].id);
  assert.deepEqual(st.enrollment.next, { date: '2026-11-01', cents: 74700 });
  assert.deepEqual(st.enrollment.days, ['Mon', 'Wed', 'Fri']);
  assert.equal(st.portalUrl, undefined); assert.equal(st.email, undefined);   // Oct 24 audit: nothing private on the thank-you answer
  // Opening the thank-you page again (or the sweep running later) never creates a second plan.
  await CHECKOUT.sessionStatus(stripe, session.id);
  const sweep = await JOBS.convertPaidEnrollments(stripe, '2026-10-14');
  assert.equal(stripe._calls.filter((c) => c.name === 'subscriptions.create').length, 1);
  assert.equal(sweep.checked, 1); assert.equal(sweep.already, 1); assert.equal(sweep.created.length, 0);
});

test('a paid start month whose thank-you page was never opened gets its plan from the nightly sweep', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  await CHECKOUT.createMonthlySession(stripe, Object.assign({ kind: 'monthly', program: 'u10path', plan: '2', days: ['Tue', 'Thu'], start: '2026-10-13', _today: '2026-10-13', _now: NOW_OCT13, idempotency: 'swp' }, family));
  const session = stripe._db.sessions[0];
  Object.assign(session, { status: 'complete', payment_status: 'paid', customer: stripe._db.customers[0].id, payment_intent: { id: 'pi_2', payment_method: 'pm_card_2' } });
  const report = await JOBS.convertPaidEnrollments(stripe, '2026-10-14');
  assert.equal(report.created.length, 1); assert.equal(report.errors.length, 0);
  const sub = stripe._db.subscriptions[0];
  assert.equal(sub.metadata.session, session.id); assert.equal(sub.default_payment_method, 'pm_card_2');
  assert.equal(sub.items.data[0].price.lookup_key, 'u10path_fall26_2d_monthly');
  // An unpaid (abandoned) session is never converted.
  await CHECKOUT.createMonthlySession(stripe, Object.assign({ kind: 'monthly', program: 'u10path', plan: '2', days: ['Tue', 'Thu'], start: '2026-10-13', _today: '2026-10-13', _now: NOW_OCT13, idempotency: 'abandoned' }, family));
  const again = await JOBS.convertPaidEnrollments(stripe, '2026-10-14');
  assert.equal(again.created.length, 0); assert.equal(again.already, 1);
  assert.equal(stripe._db.subscriptions.length, 1);
});

test('monthly enrollment edge cases: a start on the 1st and a start within two days of the 1st let Checkout anchor the plan with nothing due today', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  // Asking for Nov 1 (a Sunday) on Oct 13: the start rolls to Mon Nov 2, November's own first training day — nothing today; November
  // (16 of 21 training days of the $1,500 plan = $1,143) is billed on Nov 1 like every month, the Thanksgiving credit applied by the job
  const nov = await CHECKOUT.createMonthlySession(stripe, Object.assign({ kind: 'monthly', program: 'afterschool', plan: '5', start: '2026-11-01', _today: '2026-10-13', _now: NOW_OCT13, idempotency: 'nov' }, family));
  const pn = stripe._calls.filter((c) => c.name === 'checkout.sessions.create')[0].args.params;
  assert.equal(nov.quote.mode, 'anchor'); assert.equal(nov.quote.dueCents, 0); assert.equal(nov.quote.anchor, '2026-11-01');
  assert.deepEqual(nov.quote.lines, [{ label: 'Nothing due today — November tuition (prorated: 16 of 21 weekdays, thanksgiving break off) is charged on Nov 1', cents: 0 }]);
  assert.ok(nov.quote.then.startsWith('First charge: $1,143 on Nov 1, and $1,500 on the 1st of every month after'), nov.quote.then);
  assert.equal(pn.mode, 'subscription'); assert.equal(pn.subscription_data.proration_behavior, 'none');
  assert.equal(new Date(pn.subscription_data.billing_cycle_anchor * 1000).toISOString(), '2026-11-01T11:00:00.000Z');
  assert.equal(pn.subscription_data.metadata.start, '2026-11-02');
  // A start in the middle of a month still ahead (Nov 10): nothing today either; Nov 1 bills the training days from Nov 10 (the job credits the rest)
  const mid = await CHECKOUT.createMonthlySession(stripe, Object.assign({ kind: 'monthly', program: 'afterschool', plan: '3', days: ['Mon', 'Wed', 'Fri'], start: '2026-11-10', _today: '2026-10-13', _now: NOW_OCT13, idempotency: 'mid' }, family));
  assert.equal(mid.quote.mode, 'anchor'); assert.equal(mid.quote.anchor, '2026-11-01');
  assert.equal(mid.quote.lines[0].label, 'Nothing due today — November tuition (prorated: 10 of 21 weekdays, from Nov 10, thanksgiving break off) is charged on Nov 1');
  assert.equal(CAL.firstChargeCents(98000, '2026-11-01', '2026-11-10'), 46700); assert.ok(mid.quote.then.startsWith('First charge: $467 on Nov 1,'));
  // Starting on Dec 1 (a Tuesday, a training day): December is billed on Dec 1 like any month; nothing today; the plan is anchored to Dec 1
  const dec = await CHECKOUT.createMonthlySession(stripe, Object.assign({ kind: 'monthly', program: 'afterschool', plan: '5', start: '2026-12-01', _today: '2026-10-13', _now: NOW_OCT13, idempotency: 'dec' }, family));
  const pd = stripe._calls.filter((c) => c.name === 'checkout.sessions.create')[2].args.params;
  assert.equal(dec.quote.mode, 'anchor'); assert.equal(dec.quote.dueCents, 0);
  assert.equal(pd.line_items.length, 1);
  assert.equal(pd.subscription_data.proration_behavior, 'none');
  assert.equal(pd.mode, 'subscription');
  assert.equal(new Date(pd.subscription_data.billing_cycle_anchor * 1000).toISOString(), '2026-12-01T11:00:00.000Z');
  assert.match(dec.quote.then, /^First charge: \$/);
  assert.ok(pd.custom_text.submit.message.startsWith('Nothing due today — December tuition (prorated: 14 of 23 weekdays, winter break off) is charged on Dec 1. First charge: $'));
  // Enrolling on Oct 30 at 10:00 for Oct 30: the 1st is under 48 hours away → Oct 30–31 on the house, plan anchored to Nov 1
  const late = await CHECKOUT.createMonthlySession(stripe, Object.assign({ kind: 'monthly', program: 'afterschool', plan: '5', start: '2026-10-30', _today: '2026-10-30', _now: Date.UTC(2026, 9, 30, 14, 0, 0) / 1000, idempotency: 'late' }, family));
  const pl = stripe._calls.filter((c) => c.name === 'checkout.sessions.create')[3].args.params;
  assert.equal(late.quote.mode, 'anchor'); assert.equal(late.quote.dueCents, 0);
  assert.equal(pl.line_items.length, 1);
  assert.equal(new Date(pl.subscription_data.billing_cycle_anchor * 1000).toISOString(), '2026-11-01T11:00:00.000Z');
  assert.equal(late.quote.lines[0].label, 'Oct 30–31: on us — nothing due today');
  // Enrolling on Oct 29 at 10:00: the 1st is 68 hours away → the regular path (Oct 29–30 paid now, plan created for Nov 1)
  const ok = await CHECKOUT.createMonthlySession(stripe, Object.assign({ kind: 'monthly', program: 'afterschool', plan: '5', start: '2026-10-29', _today: '2026-10-29', _now: Date.UTC(2026, 9, 29, 14, 0, 0) / 1000, idempotency: 'ok' }, family));
  assert.equal(ok.quote.mode, 'charge'); assert.ok(ok.quote.dueCents > 0);
});

test('monthly enrollment refuses the wrong day count, a bad email, a missing authorization, and a price that disagrees with Stripe', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  await assert.rejects(CHECKOUT.createMonthlySession(stripe, Object.assign({ kind: 'monthly', program: 'afterschool', plan: '3', days: ['Mon'] }, family)), /Pick 3 training days/);
  await assert.rejects(CHECKOUT.createMonthlySession(stripe, Object.assign({}, family, { kind: 'monthly', program: 'afterschool', plan: '5', parent: { name: 'J', email: 'nope', phone: '5615550101' } })), /valid email/);
  await assert.rejects(CHECKOUT.createMonthlySession(stripe, Object.assign({}, family, { kind: 'monthly', program: 'afterschool', plan: '5', authorize: false })), /authorized/);
  const wrong = fakeStripe({ prices: PRICES.map((p) => p.lookup_key === 'afterschool_fall26_5d_monthly' ? Object.assign({}, p, { unit_amount: 160000 }) : p), products: PRODUCTS });
  await assert.rejects(CHECKOUT.createMonthlySession(wrong, Object.assign({ kind: 'monthly', program: 'afterschool', plan: '5' }, family)), /catalog says \$1500, Stripe says \$1600/);
});

test('a family that already exists is reused, never duplicated', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS, customers: [{ id: 'cus_existing', email: 'jane.torres@example.com', name: '', phone: null }] });
  await CHECKOUT.createMonthlySession(stripe, Object.assign({ kind: 'monthly', program: 'u10path', plan: '2', days: ['Tue', 'Thu'] }, family));
  assert.equal(stripe._db.customers.length, 1);
  assert.equal(stripe._db.customers[0].name, 'Jane Torres');
  assert.equal(stripe._calls.find((c) => c.name === 'checkout.sessions.create').args.params.customer, 'cus_existing');
});

test('F-155: a session pack is sold under its own product once the sync has made it ("… 10 FLEX Sessions" on the payment page), at the catalog price; before that, the program price line as before', async () => {
  const base = PRICES.concat(PRICES.some((x) => x.lookup_key === 'afterschool_2027_flex10') ? [] : [{ id: 'price_as27_flex10', lookup_key: 'afterschool_2027_flex10', unit_amount: 109500, type: 'one_time', active: true, currency: 'usd', product: 'prod_VSweKxrlHVGGqf' }]);
  const s1 = fakeStripe({ prices: base, products: PRODUCTS });
  await CHECKOUT.createOneTimeSession(s1, Object.assign({ kind: 'items', items: [{ lookup: 'afterschool_2027_flex10' }] }, family));
  const l1 = s1._calls.find((c) => c.name === 'checkout.sessions.create').args.params.line_items[0];
  assert.ok(l1.price && !l1.price_data);
  const s2 = fakeStripe({ prices: base, products: Object.assign({}, PRODUCTS, { pw_pack_afterschool_2027_flex10: { id: 'pw_pack_afterschool_2027_flex10', name: 'Afterschool · 10 FLEX Sessions | Tennis Only', active: true } }) });
  const out = await CHECKOUT.createOneTimeSession(s2, Object.assign({ kind: 'items', items: [{ lookup: 'afterschool_2027_flex10' }] }, family));
  const l2 = s2._calls.find((c) => c.name === 'checkout.sessions.create').args.params.line_items[0];
  assert.deepEqual(l2, { price_data: { currency: 'usd', product: 'pw_pack_afterschool_2027_flex10', unit_amount: 109500 }, quantity: 1 });
  const m2 = s2._calls.find((c) => c.name === 'checkout.sessions.create').args.params.payment_intent_data.metadata;
  assert.deepEqual([m2.qb_class, m2.qb_item, m2.revenue_type, m2.child_name], ['Afterschool', 'Afterschool · 10 FLEX Sessions | Tennis Only', 'session_pack', 'Ava Torres']); assert.match(m2.service_month, /^\d{4}-\d{2}$/);
  assert.equal(out.quote.dueCents, 109500);
});

test('one-time purchase: camps and packs in payment mode, card saved for the file, invoice kept for the books', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const out = await CHECKOUT.createOneTimeSession(stripe, Object.assign({ kind: 'items', items: [{ lookup: 'tg26_u10_full3' }, { lookup: 'fulltime_fall26_core_weekly', qty: 2 }, { lookup: 'sparring_1p_60m' }] }, family));
  const p = stripe._calls.find((c) => c.name === 'checkout.sessions.create').args.params;
  assert.equal(p.mode, 'payment');
  assert.deepEqual(p.line_items.map((l) => [l.price, l.quantity]), [['price_tg26_u10_full3', 1], ['price_fulltime_fall26_core_weekly', 2], ['price_sparring', 1]]);
  assert.equal(p.payment_intent_data.setup_future_usage, 'off_session');
  assert.equal(p.invoice_creation.enabled, true);
  assert.equal(out.quote.dueCents, 45000 + 145000 + 5000);
  await assert.rejects(CHECKOUT.createOneTimeSession(stripe, Object.assign({ items: [{ lookup: 'pickleball_anything' }] }, family)), /Unknown item/);
});

test('thank-you page status for a completed enrollment', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const sub = { id: 'sub_1', status: 'active', metadata: { program: 'afterschool', plan: '3', days: 'Mon,Wed,Fri', start: '2026-10-13', player: 'Ava Torres' }, items: { data: [{ current_period_end: CAL.unixET('2026-11-01', 6, 0) }] } };
  stripe._db.sessions.push({ id: 'cs_done', status: 'complete', payment_status: 'paid', mode: 'subscription', amount_total: 62400, metadata: { player: 'Ava Torres' }, customer: { id: 'cus_1' }, customer_details: { email: 'jane.torres@example.com' }, subscription: sub, line_items: { data: [{ description: 'Afterschool | Fall 2026', amount_total: 0 }, { description: 'October tuition', amount_total: 62400 }] } });
  const st = await CHECKOUT.sessionStatus(stripe, 'cs_done');
  assert.equal(st.paid, 62400);
  assert.deepEqual(st.enrollment.next, { date: '2026-11-01', cents: 74700 });
  assert.equal(st.enrollment.plan, '3 Days per week');
  assert.equal(st.portalUrl, undefined);
  const portal = await S.portalUrl(stripe, 'cus_1', 'https://proworld-coach-portal.web.app/family');   // the signed-in family gets the card portal from /api/family/portal
  assert.match(portal, /^https:\/\/billing\.stripe\.com\//);
  assert.equal(stripe._db.portalConfigs.length, 1);
  assert.equal(stripe._db.portalConfigs[0].features.subscription_cancel.mode, 'at_period_end');
});

test('a subscription Checkout (a 1st-of-month start, the staff test) puts the plan\'s card on the family\'s file, once — so a private or a camp can be charged to it', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS, customers: [{ id: 'cus_sub', object: 'customer', email: 'jane.torres@example.com', invoice_settings: { default_payment_method: null } }] });
  const sub = { id: 'sub_c', status: 'active', default_payment_method: 'pm_on_plan', metadata: { program: 'tester', plan: '3d', days: 'Mon,Tue,Wed,Thu,Fri', start: '2026-10-22', player: 'Roger Tester' }, items: { data: [{ current_period_end: CAL.unixET('2026-10-25', 16, 0) }] } };
  stripe._db.sessions.push({ id: 'cs_sub', status: 'complete', payment_status: 'paid', mode: 'subscription', amount_total: 300, metadata: { player: 'Roger Tester' }, customer: stripe._db.customers[0], customer_details: { email: 'jane.torres@example.com' }, subscription: sub, line_items: { data: [] } });
  const st = await CHECKOUT.sessionStatus(stripe, 'cs_sub');
  assert.equal(st.enrollment.cycle, 'every 3 days');
  assert.equal(stripe._db.customers[0].invoice_settings.default_payment_method, 'pm_on_plan');
  // opening the page again changes nothing; a family that already has a card on file keeps it
  const n = stripe._calls.filter((c) => c.name === 'customers.update').length;
  await CHECKOUT.sessionStatus(stripe, 'cs_sub');
  assert.equal(stripe._calls.filter((c) => c.name === 'customers.update').length, n);
  stripe._db.customers[0].invoice_settings.default_payment_method = 'pm_older';
  await CHECKOUT.ensureCardOnFile(stripe, stripe._db.sessions[stripe._db.sessions.length - 1], sub);
  assert.equal(stripe._db.customers[0].invoice_settings.default_payment_method, 'pm_older');
  // the nightly sweep does the same when the family never reached the thank-you page (the customer comes as an id there)
  const stripe2 = fakeStripe({ prices: PRICES, products: PRODUCTS, customers: [{ id: 'cus_sub2', object: 'customer', email: 'x@example.com', invoice_settings: {} }], subscriptions: [Object.assign({}, sub, { id: 'sub_d', customer: 'cus_sub2' })] });
  stripe2._db.sessions.push({ id: 'cs_sub2', status: 'complete', payment_status: 'paid', mode: 'subscription', created: Math.floor(Date.now() / 1000) - 3600, amount_total: 300, metadata: { player: 'Roger Tester' }, customer: 'cus_sub2', subscription: Object.assign({}, sub, { id: 'sub_d', customer: 'cus_sub2' }) });
  await JOBS.convertPaidEnrollments(stripe2, '2026-10-23');
  assert.equal(stripe2._db.customers[0].invoice_settings.default_payment_method, 'pm_on_plan');
});

/* ── the timed rules ── */
function sub(id, lookup, periodEnd, extra) { const price = PRICES.find((p) => p.lookup_key === lookup); return Object.assign({ id, object: 'subscription', status: 'active', customer: 'cus_' + id, metadata: { player: 'P ' + id }, items: { data: [{ id: 'si_' + id, price, current_period_end: periodEnd }] } }, extra || {}); }

test('credits before the 1st: November is credited the Thanksgiving week (owner, Dec 20); a late start is credited the days before it; a month the summer cuts is credited; June pauses collection', async () => {
  const nov1 = CAL.unixET('2026-11-01', 6, 0);
  const stripe = fakeStripe({ subscriptions: [sub('a', 'afterschool_fall26_3d_monthly', nov1), sub('b', 'fulltime_fall26_core_monthly', nov1)] });
  const r2 = await JOBS.applyBreakCredits(stripe, '2026-10-25');
  assert.equal(r2.credited.length, 2); assert.deepEqual(r2.credited.find((c) => c.subscription === 'a').credit, 23300);   // $980 − $747: 16 of 21 weekdays
  assert.equal(stripe._db.invoiceItems.find((i) => i.subscription === 'si_a' || i.metadata.subscription === 'a').description, 'Thanksgiving break credit — November: 16 of 21 weekdays');
  // A plan enrolled ahead for a mid-month start (Nov 10) is credited the days before its start
  const mid = fakeStripe({ subscriptions: [sub('s', 'afterschool_fall26_3d_monthly', nov1, { metadata: { start: '2026-11-10', player: 'Ava Torres' } }), sub('f', 'afterschool_fall26_3d_monthly', nov1, { metadata: { start: '2026-11-02' } })] });
  const r5 = await JOBS.applyBreakCredits(mid, '2026-11-01');                                   // the 1st itself at 05:05, an hour before the invoices
  assert.deepEqual(r5.credited.map((c) => [c.subscription, c.credit]), [['s', 51300], ['f', 23300]]);   // from Nov 10: 10 of 21 weekdays = $467; a start on Nov 2, November's first training day: the month, less the Thanksgiving week
  assert.equal(mid._db.invoiceItems[0].description, 'Start credit — November: 10 of 21 weekdays from Nov 10 (thanksgiving break off)');
  assert.equal(mid._db.subscriptions[0].metadata.credit_2026_11, mid._db.invoiceItems[0].id);
  const r6 = await JOBS.applyBreakCredits(mid, '2026-11-01'); assert.equal(r6.credited.length, 0, 'runs again safely');
  // May: a full month since Dec 20, 2026 (January to May are whole), so no credit
  const may = fakeStripe({ subscriptions: [sub('y', 'afterschool_fall26_3d_monthly', CAL.unixET('2027-05-01', 6, 0))] });
  const r7 = await JOBS.applyBreakCredits(may, '2027-04-26');
  assert.deepEqual(r7.credited, []); assert.equal(may._db.invoiceItems.length, 0);
  // June: nothing is charged → collection paused for that month (resumes an hour before the next 1st; July is judged on its own)
  const jun = fakeStripe({ subscriptions: [sub('j', 'afterschool_fall26_3d_monthly', CAL.unixET('2027-06-01', 6, 0))] });
  const r4 = await JOBS.applyBreakCredits(jun, '2027-05-26');
  assert.equal(r4.paused.length, 1);
  assert.equal(jun._db.subscriptions[0].pause_collection.behavior, 'void');
  assert.equal(CAL.dateOfUnixET(jun._db.subscriptions[0].pause_collection.resumes_at), '2027-07-01');
});

test('late policy on Tester Monthly: the real dates (fee on the 6th, hold on the 10th), with a $1 fee', async (t) => {
  /* the fee, the automatic pause and the automatic release are off since Dec 18, 2026; this test keeps their rules working for the day an owner turns it back on */
  JOBS.LATE.late_fee_usd = 50; JOBS.LATE.auto_hold = true; JOBS.LATE.auto_release = true; t.after(() => { JOBS.LATE.late_fee_usd = 0; JOBS.LATE.auto_hold = false; JOBS.LATE.auto_release = false; });
  const inv = { id: 'in_m', object: 'invoice', status: 'open', customer: 'cus_m', amount_due: 100, billing_reason: 'subscription_cycle', created: CAL.unixET('2027-01-01', 6, 0), parent: { subscription_details: { subscription: 'sub_m', metadata: { program: 'tester', plan: 'mo', player: 'Mia Example' } } }, metadata: { player: 'Mia Example' }, lines: { data: [] } };
  const stripe = fakeStripe({ invoices: [inv], subscriptions: [{ id: 'sub_m', status: 'past_due', customer: 'cus_m', metadata: { program: 'tester', plan: 'mo' }, items: { data: [] } }] });
  assert.equal((await JOBS.applyLatePolicy(stripe, '2027-01-03')).lateFees.length, 0, 'day 2 is the short clock of the 3-day plan, not this one');
  assert.equal((await JOBS.applyLatePolicy(stripe, '2027-01-05')).lateFees.length, 0);
  assert.equal((await JOBS.applyLatePolicy(stripe, '2027-01-06')).lateFees.length, 1, 'the fee on the 6th, like a real plan');
  const fee = stripe._db.invoices.find((i) => i.metadata && i.metadata.kind === 'late_fee'); assert.equal(fee.amount_due, 100, 'one dollar, not fifty');
  assert.equal((await JOBS.applyLatePolicy(stripe, '2027-01-09')).holds.length, 0);
  assert.equal((await JOBS.applyLatePolicy(stripe, '2027-01-10')).holds.length, 1, 'on hold on the 10th');
});

test('late policy on the staff test plan: $1 fee on day 2, hold on day 3, cancelled on day 5, never $50', async (t) => {
  /* the fee, the automatic pause and the automatic release are off since Dec 18, 2026; this test keeps their rules working for the day an owner turns it back on */
  JOBS.LATE.late_fee_usd = 50; JOBS.LATE.auto_hold = true; JOBS.LATE.auto_release = true; t.after(() => { JOBS.LATE.late_fee_usd = 0; JOBS.LATE.auto_hold = false; JOBS.LATE.auto_release = false; });
  const inv = { id: 'in_t', object: 'invoice', status: 'open', customer: 'cus_t', amount_due: 300, billing_reason: 'subscription_cycle', created: CAL.unixET('2026-12-01', 6, 0), parent: { subscription_details: { subscription: 'sub_t', metadata: { program: 'tester', player: 'Mia Example' } } }, metadata: { player: 'Mia Example' }, lines: { data: [] } };
  const stripe = fakeStripe({ invoices: [inv], subscriptions: [{ id: 'sub_t', status: 'past_due', customer: 'cus_t', metadata: { program: 'tester' }, items: { data: [] } }] });
  assert.equal((await JOBS.applyLatePolicy(stripe, '2026-12-02')).lateFees.length, 0, 'day 1: only the notice');
  assert.equal((await JOBS.applyLatePolicy(stripe, '2026-12-03')).lateFees.length, 1);
  const fee = stripe._db.invoices.find((i) => i.metadata && i.metadata.kind === 'late_fee'); assert.equal(fee.amount_due, 100, 'one dollar, not fifty');
  assert.equal((await JOBS.applyLatePolicy(stripe, '2026-12-04')).holds.length, 1);
  assert.equal((await JOBS.applyLatePolicy(stripe, '2026-12-05')).cancelled.length, 0);
  assert.equal((await JOBS.applyLatePolicy(stripe, '2026-12-06')).cancelled.length, 1); assert.equal(stripe._db.subscriptions[0].status, 'canceled');
  const again = await JOBS.applyLatePolicy(stripe, '2026-12-07'); assert.deepEqual([again.lateFees.length, again.holds.length, again.cancelled.length], [0, 0, 0]);
});

test('late policy: $50 fee on the 6th, hold on the 10th, cancelled on the 15th — each once', async (t) => {
  /* the fee, the automatic pause and the automatic release are off since Dec 18, 2026; this test keeps their rules working for the day an owner turns it back on */
  JOBS.LATE.late_fee_usd = 50; JOBS.LATE.auto_hold = true; JOBS.LATE.auto_release = true; t.after(() => { JOBS.LATE.late_fee_usd = 0; JOBS.LATE.auto_hold = false; JOBS.LATE.auto_release = false; });
  const mk = (id, created, extra) => Object.assign({ id, object: 'invoice', status: 'open', customer: 'cus_x', amount_due: 98000, billing_reason: 'subscription_cycle', created: CAL.unixET(created, 6, 0), parent: { subscription_details: { subscription: 'sub_x' } }, metadata: { player: 'Ava Torres' }, lines: { data: [] } }, extra || {});
  const stripe = fakeStripe({ invoices: [mk('in_nov', '2026-11-01')], subscriptions: [{ id: 'sub_x', status: 'past_due', customer: 'cus_x', metadata: {}, items: { data: [] } }] });
  const r5 = await JOBS.applyLatePolicy(stripe, '2026-11-05');
  assert.equal(r5.lateFees.length, 0, 'the 5th is still inside the grace period');
  const r6 = await JOBS.applyLatePolicy(stripe, '2026-11-06');
  assert.equal(r6.lateFees.length, 1);
  const fee = stripe._db.invoices.find((i) => i.metadata && i.metadata.kind === 'late_fee');
  assert.equal(fee.status, 'paid'); assert.equal(fee.amount_due, 5000);
  assert.equal(stripe._db.invoiceItems[0].invoice, fee.id, 'the fee line is attached to its own invoice, never to the next tuition invoice');
  assert.equal(stripe._db.invoices[0].metadata.late_fee, fee.id);
  const r6b = await JOBS.applyLatePolicy(stripe, '2026-11-07');
  assert.equal(r6b.lateFees.length, 0, 'no second fee');
  const r10 = await JOBS.applyLatePolicy(stripe, '2026-11-10');
  assert.equal(r10.holds.length, 1); assert.equal(stripe._db.subscriptions[0].metadata.hold, 'true');
  const r15 = await JOBS.applyLatePolicy(stripe, '2026-11-15');
  assert.equal(r15.cancelled.length, 1); assert.equal(stripe._db.subscriptions[0].status, 'canceled');
  const again = await JOBS.applyLatePolicy(stripe, '2026-11-16');
  assert.deepEqual([again.lateFees.length, again.holds.length, again.cancelled.length], [0, 0, 0]);
  // a declined card on the fee leaves it open and still marks the tuition invoice
  const dec = fakeStripe({ cardFails: true, invoices: [mk('in_dec', '2026-12-01')], subscriptions: [{ id: 'sub_x', status: 'past_due', customer: 'cus_x', metadata: {}, items: { data: [] } }] });
  const rd = await JOBS.applyLatePolicy(dec, '2026-12-06');
  assert.equal(rd.lateFees.length, 1); assert.equal(dec._db.invoices[1].status, 'open'); assert.equal(dec._db.invoices[0].metadata.late_fee, dec._db.invoices[1].id);
  // one-off invoices (a drop-in, a late fee) are never escalated
  const oneoff = fakeStripe({ invoices: [Object.assign(mk('in_drop', '2026-11-01'), { parent: null, billing_reason: 'manual' })] });
  const ro = await JOBS.applyLatePolicy(oneoff, '2026-11-20');
  assert.deepEqual([ro.lateFees.length, ro.holds.length, ro.cancelled.length], [0, 0, 0]);
});

test('the family notice before a month a break is taken off reads right and offers the camp (November, December, May); January and a month with spring break have none', () => {
  assert.equal(JOBS.breakMonthNotice('Afterschool', 98000, 2026, 10), 'Heads-up for November: Thanksgiving break (11/23–11/27) is not part of the Afterschool program, so the Nov 1 charge is prorated: 16 of 21 weekdays = $747 instead of $980. The credit shows on the invoice. Want to train during the break? Sign up for the Thanksgiving camps in the app.');
  assert.match(JOBS.breakMonthNotice('Afterschool', 98000, 2026, 11), /^Heads-up for December: Winter break \(12\/21–01\/01\) is not part of the Afterschool program, so the Dec 1 charge is prorated: 14 of 23 weekdays = \$597 instead of \$980\..* Sign up for the Winter break camp in the app\.$/);
  assert.equal(JOBS.breakMonthNotice('Afterschool', 98000, 2027, 0), null);
  assert.equal(JOBS.breakMonthNotice('Afterschool', 98000, 2027, 2), null);
  assert.equal(JOBS.breakMonthNotice('Afterschool', 98000, 2027, 4), null);   // May is a full month
  assert.match(JOBS.breakMonthNotice('Afterschool', 98000, 2027, 5), /no tuition charge on Jun 1/);
});

/* ── the Stripe catalog check and sync (what "Sync catalog" in the backend does) ── */
const SYNC = require('../lib/catalog-sync');
for (const m of CAT.MEMBERSHIP) PRICES.push({ id: 'price_' + m.lookup, object: 'price', active: true, lookup_key: m.lookup, type: 'recurring', recurring: { interval: 'month', interval_count: 1 }, unit_amount: m.price * 100, product: 'prod_VSwuLdnecvHOo2' });
function liveLikeProducts() {
  // A Stripe account as the live one stood before the first sync: the 20 Play by Point products with their internal descriptions, no start-month products.
  const out = {};
  for (const e of SYNC.expectedProducts()) if (!e.create) out[e.id] = { id: e.id, object: 'product', active: true, name: e.name, description: e.description + ' Mirrors the Play by Point program line for line.', default_price: e.id === 'prod_VSwrEVcItQBJ4t' ? PRODUCTS.prod_VSwrEVcItQBJ4t.default_price : null };
  return out;
}
test('catalog check: 31 products and 141 prices are expected (26 + 112 Play by Point, the staff test with its monthly plan, the three winter camps, the six Full Time 2027 prices); the sync creates the start-month products and rewrites descriptions, never prices', async () => {
  assert.equal(SYNC.expectedProducts().length, 40);   // + the four summer 2027 camps   // + the five session packs on sale, each a product of its own (F-155)
  assert.equal(SYNC.expectedPrices().length, 170);   // + 14 summer 2027 camp prices   // + the two Tester plans by number of days (Dec 18, 2026)   // + F-104 U10 single $85, F-106 U14 three sessions $1,650, F-108 Afterschool drop-in $125, F-107 nine Spring semester prices
  const wi = SYNC.expectedPrices().filter((x) => /^wi26_/.test(x.lookup));
  assert.equal(wi.length, 18); assert.ok(wi.every((x) => !x.recurring && /^prod_VUk/.test(x.product)));
  assert.equal(wi.find((x) => x.lookup === 'wi26_u10_week').cents, 51500);
  const stripe = fakeStripe({ prices: PRICES, products: liveLikeProducts() });
  const before = await SYNC.checkCatalog(stripe);
  assert.equal(before.products.missing.length, 15); assert.ok(before.products.missing.every((m) => m.create && /^pw_(firstmonth|pack|camp)_/.test(m.id)));
  assert.equal(before.products.stale.length, 25); assert.equal(before.products.ok, 0);
  assert.deepEqual([before.prices.expected, before.prices.ok, before.prices.missing.length, before.prices.mismatched.length], [170, 170, 0, 0]);
  assert.equal(before.fixable, 40); assert.equal(before.blocking, 0); assert.equal(before.ready, false);
  const lines = [];
  const out = await SYNC.syncCatalog(stripe, (l) => lines.push(l));
  assert.equal(out.done.created.length, 15); assert.equal(stripe._db.products.pw_pack_afterschool_2027_flex10.name, 'Afterschool · 10 FLEX Sessions | Tennis Only'); assert.equal(out.done.updated.length, 25); assert.ok(out.done.portal);
  const made = stripe._db.products.pw_firstmonth_afterschool;
  assert.equal(made.name, 'Afterschool — start month (prorated by training days)');   // F-149: no past season on the payment page
  assert.equal(made.statement_descriptor, 'PROWORLD AFTERSCHOOL'); assert.equal(made.metadata.kind, 'first_month');
  assert.equal(stripe._db.products.prod_VSweKxrlHVGGqf.description, 'Afterschool program · tennis and fitness.');
  assert.equal(stripe._db.products.prod_VSweKxrlHVGGqf.name, 'Afterschool'); assert.equal(stripe._db.products.prod_VSwfrBU79qetLs.name, 'U8');   // F-149: the program products are renamed by the sync, nothing else
  assert.ok(!stripe._calls.some((c) => /^prices\.(create|update)/.test(c.name)), 'prices are never written');
  assert.equal(out.after.ready, true); assert.equal(out.after.products.ok, 40); assert.equal(out.after.prices.ok, 170);
  // a second sync changes nothing
  const again = await SYNC.syncCatalog(stripe);
  assert.deepEqual([again.done.created.length, again.done.updated.length], [0, 0]);
  // a price that drifted from the catalog, a missing lookup key and an archived product all block go-live and are named
  const drift = PRICES.map((p) => p.lookup_key === 'afterschool_fall26_3d_monthly' ? Object.assign({}, p, { unit_amount: 99000 }) : p).filter((p) => p.lookup_key !== 'tg26_u10_saturday_dropin');
  const prods = liveLikeProducts(); prods.prod_VSwtDH5VO3FYSZ.active = false;
  const bad = await SYNC.checkCatalog(fakeStripe({ prices: drift, products: prods }));
  assert.equal(bad.prices.mismatched.length, 1); assert.match(bad.prices.mismatched[0].problem, /\$990 in Stripe, catalog says \$980/);
  assert.deepEqual(bad.prices.missing.map((m) => m.lookup), ['tg26_u10_saturday_dropin']);
  assert.deepEqual(bad.products.archived.map((a) => a.id), ['prod_VSwtDH5VO3FYSZ']);
  assert.equal(bad.blocking, 3); assert.equal(bad.ready, false);
  // the staff test's price must carry its own cycle in Stripe (every 3 days), not a month
  const wrongCycle = PRICES.map((p) => p.lookup_key === 'tester_3day' ? Object.assign({}, p, { recurring: { interval: 'month', interval_count: 1 } }) : p);
  const wc = await SYNC.checkCatalog(fakeStripe({ prices: wrongCycle, products: liveLikeProducts() }));
  assert.deepEqual(wc.prices.mismatched.map((m) => m.lookup + ': ' + m.problem), ['tester_3day: not an every-3-day price in Stripe']);
});

/* ── the staff test: a plan on its own cycle (every 3 days), a real card, no 1st, no proration, no break credits ── */
test('the tester plan: charged today through a subscription Checkout with no anchor, renews every 3 days, hidden from the public list, no break credit', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const pub = CAT.publicCatalog();
  const t = pub.programs.find((p) => p.id === 'tester');
  assert.equal(t.hidden, true); assert.deepEqual(t.plans[0].every, { interval: 'day', count: 3 });
  assert.deepEqual(pub.programs.filter((p) => p.hidden).map((p) => p.id).sort(), ['tester'], 'only the staff tester is hidden; ITF Pro is public at the Full Time prices (Antonio, Dec 17)');
  assert.equal(CAT.cycleWord(CAT.plan('tester', '3d')), 'every 3 days'); assert.equal(CAT.cycleWord(CAT.plan('afterschool', '3')), 'a month');
  const q = CHECKOUT.monthlyQuote('tester', '3d', '2026-10-22', '2026-10-22', Date.UTC(2026, 9, 22, 14, 0, 0) / 1000);
  assert.equal(q.mode, 'cycle'); assert.equal(q.dueCents, 300); assert.equal(q.start, '2026-10-22');
  assert.deepEqual(q.lines, [{ label: 'First 3 days — charged today', cents: 300 }]);
  assert.deepEqual(q.next, { date: '2026-10-25', cents: 300, note: '', label: 'Oct 25' });
  assert.match(q.then, /^Then \$3 every 3 days on the same card/);
  const out = await CHECKOUT.createMonthlySession(stripe, Object.assign({ kind: 'monthly', program: 'tester', plan: '3d', days: [], start: '2026-10-22', _today: '2026-10-22', idempotency: 'tst' }, family, { player: { first: 'Roger', last: 'Tester', dob: '2015-01-01' } }));
  const p = stripe._calls.find((c) => c.name === 'checkout.sessions.create').args.params;
  assert.equal(p.mode, 'subscription');
  assert.equal(p.line_items[0].price, 'price_tester_3day');
  assert.equal(p.subscription_data.billing_cycle_anchor, undefined); assert.equal(p.subscription_data.proration_behavior, undefined);
  assert.equal(p.metadata.anchor, ''); assert.equal(p.metadata.days, 'Mon,Tue,Wed,Thu,Fri'); assert.equal(p.metadata.qbo_class, 'Test');
  assert.ok(p.custom_text.submit.message.startsWith('Due today: First 3 days — charged today. Then $3 every 3 days'));
  assert.ok(!p.custom_text.submit.message.includes('late fee'), 'the late-fee timeline is a monthly rule');
  assert.equal(out.quote.mode, 'cycle'); assert.equal(out.quote.dueCents, 300);
  // the wrong cycle in Stripe refuses the sale
  const monthlyInStripe = PRICES.map((x) => x.lookup_key === 'tester_3day' ? Object.assign({}, x, { recurring: { interval: 'month', interval_count: 1 } }) : x);
  await assert.rejects(S.monthlyPlanPrice(fakeStripe({ prices: monthlyInStripe }), 'tester', '3d'), /not an every-3-day price in Stripe/);
  // the credit job leaves it alone even in the week before a break month
  const sub = { id: 'sub_t', object: 'subscription', status: 'active', customer: 'cus_t', items: { data: [{ price: PRICES.find((x) => x.lookup_key === 'tester_3day'), current_period_end: CAL.unixET('2026-11-01', 6, 0) }] }, metadata: { player: 'Roger Tester', start: '2026-10-29' } };
  const credits = await JOBS.applyBreakCredits(fakeStripe({ prices: PRICES, subscriptions: [sub] }), '2026-10-29');
  assert.equal(credits.credited.length, 0); assert.equal(credits.paused.length, 0); assert.equal(credits.skipped, 1);
  // what the thank-you page and the Admin say about the next charge: the same $3, not a prorated month
  const en = CHECKOUT.enrollmentOf(sub, { program: 'tester', plan: '3d', days: 'Mon,Tue,Wed,Thu,Fri', start: '2026-10-29' });
  assert.deepEqual(en.next, { date: '2026-11-01', cents: 300 }); assert.equal(en.cycle, 'every 3 days');
});

/* ── moving the families over (the pure parts; the roster itself lives in Firestore) ── */
const SWITCH = require('../lib/switch');
test('switch links: program and plan when set, the family details, billing from the next 1st, the date locked', () => {
  assert.equal(SWITCH.groupOf('Full Time'), 'ft'); assert.equal(SWITCH.groupOf('Afterschool 4Pm'), 'as'); assert.equal(SWITCH.groupOf('10 & Under'), 'u10');
  assert.deepEqual(SWITCH.splitName('Bradley I'), { first: 'Bradley', last: '' });
  assert.deepEqual(SWITCH.splitName('Ava Torres'), { first: 'Ava', last: 'Torres' });
  assert.equal(SWITCH.slug('Toño Fernández'), 'tono-fernandez');
  const link = SWITCH.linkFor({ program: 'afterschool', plan: '3', first: 'Bradley', guardian: 'Jane Doe', email: 'jane@example.com', phone: '5615550101' }, '2026-11-01');
  const u = new URL(link);
  assert.equal(u.origin + u.pathname, 'https://proworld-coach-portal.web.app/enroll');
  assert.deepEqual(Object.fromEntries(u.searchParams), { switch: '1', p: 'afterschool', plan: '3', start: '2026-11-01', first: 'Bradley', parent: 'Jane Doe', email: 'jane@example.com', phone: '5615550101', by: 'switch' });
  const bare = new URL(SWITCH.linkFor({ program: '', plan: 'x', first: 'Ava', last: 'Torres' }, '2026-11-01'));
  assert.equal(bare.searchParams.get('p'), null); assert.equal(bare.searchParams.get('last'), 'Torres');
});

/* ── the sibling discount (R-094) ── */
test('sibling discount: the first child pays the full price; the second child on the same account gets 10% off the start month and the plan', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const base = { kind: 'monthly', program: 'afterschool', plan: '3', days: ['Mon', 'Wed', 'Fri'], start: '2026-10-13', _today: '2026-10-13', _now: NOW_OCT13 };
  const first = await CHECKOUT.createMonthlySession(stripe, Object.assign({}, base, family, { idempotency: 'sib1' }));
  assert.equal(first.quote.discount, undefined);
  const s1 = stripe._db.sessions[0]; const full = s1.line_items ? null : null;
  const p1 = stripe._calls.filter((c) => c.name === 'checkout.sessions.create')[0].args.params;
  assert.equal(p1.metadata.sibling, undefined);
  // the first child's plan is running
  Object.assign(s1, { status: 'complete', payment_status: 'paid', customer: stripe._db.customers[0].id, payment_intent: { id: 'pi_s1', payment_method: 'pm_card_s1' } });
  await CHECKOUT.ensureEnrollment(stripe, s1);
  assert.equal(stripe._calls.filter((c) => c.name === 'subscriptions.create')[0].args.params.discounts, undefined);
  // the same child again is not a sibling
  const again = await CHECKOUT.createMonthlySession(stripe, Object.assign({}, base, family, { idempotency: 'sib1b' }));
  assert.equal(again.quote.discount, undefined);
  // the second child
  const second = await CHECKOUT.createMonthlySession(stripe, Object.assign({}, base, family, { player: { first: 'Ben', last: 'Torres', dob: '2016-03-01' }, idempotency: 'sib2' }));
  assert.equal(second.quote.discount.percent, 10);
  assert.equal(second.quote.dueCents, Math.round(first.quote.dueCents * 0.9));
  const calls = stripe._calls.filter((c) => c.name === 'checkout.sessions.create'); const p2 = calls[calls.length - 1].args.params;
  assert.equal(p2.line_items[0].price_data.unit_amount, Math.round(first.quote.dueCents * 0.9));
  assert.equal(p2.metadata.sibling, '10'); assert.equal(p2.metadata.coupon, 'sibling_10');
  assert.equal(stripe._db.coupons.length, 1); assert.equal(stripe._db.coupons[0].percent_off, 10); assert.equal(stripe._db.coupons[0].duration, 'forever');
  // the plan made from the paid start month carries the coupon
  const s2 = stripe._db.sessions[stripe._db.sessions.length - 1];
  Object.assign(s2, { status: 'complete', payment_status: 'paid', customer: stripe._db.customers[0].id, payment_intent: { id: 'pi_s2', payment_method: 'pm_card_s2' } });
  await CHECKOUT.ensureEnrollment(stripe, s2);
  const subs = stripe._calls.filter((c) => c.name === 'subscriptions.create');
  assert.deepEqual(subs[subs.length - 1].args.params.discounts, [{ coupon: 'sibling_10' }]);
});

test('sibling discount: an owner can change the percentage or turn it off, and the coupon is made once', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS, subscriptions: [] });
  const base = { kind: 'monthly', program: 'afterschool', plan: '3', days: ['Mon', 'Wed', 'Fri'], start: '2026-10-13', _today: '2026-10-13', _now: NOW_OCT13 };
  await CHECKOUT.createMonthlySession(stripe, Object.assign({}, base, family, { idempotency: 'o1' }));
  const cust = stripe._db.customers[0].id;
  stripe._db.subscriptions.push({ id: 'sub_x', customer: cust, status: 'active', metadata: { kind: 'program', player: 'Ava Torres' }, items: { data: [] } });
  const ben = { player: { first: 'Ben', last: 'Torres', dob: '2016-03-01' } };
  const off = await CHECKOUT.createMonthlySession(stripe, Object.assign({}, base, family, ben, { idempotency: 'o2' }), { siblingPercent: 0 });
  assert.equal(off.quote.discount, undefined);
  const fifteen = await CHECKOUT.createMonthlySession(stripe, Object.assign({}, base, family, ben, { idempotency: 'o3' }), { siblingPercent: 15 });
  assert.equal(fifteen.quote.discount.percent, 15);
  await CHECKOUT.createMonthlySession(stripe, Object.assign({}, base, family, ben, { idempotency: 'o4' }), { siblingPercent: 15 });
  assert.equal(stripe._calls.filter((c) => c.name === 'coupons.create').length, 1);
  // a canceled plan of another child does not count
  stripe._db.subscriptions[stripe._db.subscriptions.length - 1].status = 'canceled';
  const none = await CHECKOUT.createMonthlySession(stripe, Object.assign({}, base, family, ben, { idempotency: 'o5' }));
  assert.equal(none.quote.discount, undefined);
});

/* ── Full Time 2027 and ITF Pro ── */
test('Full Time and ITF Pro sell the same 2027 plans from the same Stripe product; the Fall 2026 prices are still read', async () => {
  const pub = CAT.publicCatalog('2026-12-16'); const by = Object.fromEntries(pub.programs.map((p) => [p.id, p]));
  assert.deepEqual(by.fulltime.plans.map((x) => [x.id, x.monthly]), [['halfday', 2450], ['fullday', 3650], ['fulldayprivates', 4600], ['three', 1650]]);   // F-106: U14, 3 sessions a week
  assert.deepEqual(by.fulltime.weekly.map((x) => x.price), [725, 1095, 1345]); assert.equal(by.fulltime.dropin.price, 150); assert.equal(by.fulltime.packs[0].price, 1350); assert.deepEqual(by.afterschool.packs.map((x) => x.price), [1095]);
  assert.equal(by.itf.name, 'ITF Pro'); assert.equal(by.itf.hidden, false);   // public at the Full Time prices (Antonio, Dec 17)
  assert.deepEqual(by.itf.plans.map((x) => [x.id, x.monthly]), [['halfday', 2450], ['fullday', 3650], ['fulldayprivates', 4600]]);
  assert.deepEqual(by.itf.weekly.map((x) => x.price), [725, 1095, 1345]); assert.deepEqual(by.itf.packs.map((x) => x.price), [1350]); assert.equal(by.itf.dropin.price, 150);
  assert.equal(CAT.plan('itf', 'intensive').legacy, true, 'an ITF Pro plan already on $3,950 is still recognised');
  const lines = CAT.oneTimeLines(); assert.equal(lines.fulltime_fall26_core_weekly.program, 'fulltime'); assert.equal(lines.fulltime_fall26_flex10.program, 'itf'); assert.equal(lines.fulltime_2027_flex10.price, 1350); assert.equal(lines.afterschool_2027_flex10.price, 1095); assert.equal(lines.afterschool_fall26_flex10.price, 995); assert.equal(lines.fulltime_fall26_dropin.program, 'itf');
  assert.equal(CAT.plan('fulltime', 'core').legacy, true, 'a plan already on CORE is still recognised');
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const out = await CHECKOUT.createMonthlySession(stripe, Object.assign({ kind: 'monthly', program: 'itf', plan: 'fullday', start: '2026-10-13', _today: '2026-10-13', _now: NOW_OCT13, idempotency: 'itf1' }, family));
  const p = stripe._calls.find((c) => c.name === 'checkout.sessions.create').args.params;
  assert.equal(p.metadata.program, 'itf'); assert.equal(p.metadata.price, 'price_fulltime_2027_fullday_monthly'); assert.ok(out.quote.dueCents > 0);
  const ft = await CHECKOUT.createMonthlySession(fakeStripe({ prices: PRICES, products: PRODUCTS }), Object.assign({ kind: 'monthly', program: 'fulltime', plan: 'halfday', start: '2026-10-13', _today: '2026-10-13', _now: NOW_OCT13, idempotency: 'ft1' }, family));
  assert.ok(ft.quote.dueCents > 0 && ft.quote.dueCents < 245000);
  assert.ok(!SYNC.expectedProducts().some((x) => /ITF Pro/.test(x.name)), 'the sync does not rename the Full Time product');
});

/* ── the customized plan (ITF Pro) ── */
test('customized plan: an owner sets a monthly price for one ITF Pro player; the family gets a subscription Checkout with its own price', async () => {
  const stripe = fakeStripe({ prices: PRICES.slice(), products: PRODUCTS });
  const who = { email: 'owner@example.com', owner: true };
  const out = await CHECKOUT.createCustomSession(stripe, Object.assign({ monthly: 1800, days: ['Wed', 'Mon'], label: 'Tournament schedule', note: 'Top-200 junior, travels half the month.', _today: '2026-12-16', idempotency: 'c1' }, family), who);
  assert.match(out.url, /^https:\/\/checkout\.stripe\.com\//);
  const made = stripe._calls.find((c) => c.name === 'prices.create').args;
  assert.equal(made.unit_amount, 180000); assert.deepEqual(made.recurring, { interval: 'month' }); assert.equal(made.product, 'prod_VSwdkFe4BriwDa'); assert.equal(made.lookup_key, undefined); assert.equal(made.metadata.kind, 'custom');
  const p = stripe._calls.find((c) => c.name === 'checkout.sessions.create').args.params;
  assert.equal(p.mode, 'subscription'); assert.equal(p.line_items[0].price, out.price);
  assert.equal(p.subscription_data.proration_behavior, 'create_prorations'); assert.equal(CAL.dateOfUnixET(p.subscription_data.billing_cycle_anchor), '2027-01-01');
  const m = p.subscription_data.metadata;
  assert.deepEqual([m.program, m.plan, m.custom, m.monthly_usd, m.days, m.by, m.plan_label], ['itf', 'custom', 'yes', '1800', 'Mon,Wed', 'staff:owner@example.com', 'Tournament schedule']);
  assert.match(m.custom_note, /Top-200/); assert.match(p.custom_text.submit.message, /\$1,800 a month/);
  assert.deepEqual([out.record.monthly, out.record.program, out.record.player], [1800, 'itf', 'Ava Torres']);
  await assert.rejects(() => CHECKOUT.createCustomSession(stripe, Object.assign({ monthly: 0, note: 'x' }, family), who), /monthly price/);
  await assert.rejects(() => CHECKOUT.createCustomSession(stripe, Object.assign({ monthly: 1800 }, family), who), /why this price/);
});

test('sibling discount: when Stripe refuses the coupon the family still enrolls, at the full price, and the plan is flagged', async () => {
  const stripe = fakeStripe({ prices: PRICES.slice(), products: PRODUCTS, subscriptions: [] });
  const base = { kind: 'monthly', program: 'afterschool', plan: '3', days: ['Mon', 'Wed', 'Fri'], start: '2026-10-13', _today: '2026-10-13', _now: NOW_OCT13 };
  const first = await CHECKOUT.createMonthlySession(stripe, Object.assign({}, base, family, { idempotency: 'r1' }));
  stripe._db.subscriptions.push({ id: 'sub_r', customer: stripe._db.customers[0].id, status: 'active', metadata: { kind: 'program', player: 'Ava Torres' }, items: { data: [] } });
  stripe.coupons.create = async () => { throw Object.assign(new Error('The provided key does not have the required permissions.'), { type: 'StripePermissionError' }); };
  const out = await CHECKOUT.createMonthlySession(stripe, Object.assign({}, base, family, { player: { first: 'Ben', last: 'Torres', dob: '2016-03-01' }, idempotency: 'r2' }));
  assert.equal(out.quote.discount, undefined); assert.equal(out.quote.dueCents, first.quote.dueCents);
  const calls = stripe._calls.filter((c) => c.name === 'checkout.sessions.create'); const p = calls[calls.length - 1].args.params;
  assert.match(p.metadata.needs_review, /sibling discount 10% was not applied/); assert.equal(p.metadata.sibling, undefined);
});

/* ── the staff test's money comes back ── */
test('test refunds: only the test family is refunded, only what is paid and not refunded yet, and a dry run refunds nothing', async () => {
  const made = [];
  const charges = { cus_test: [
    { id: 'ch_1', status: 'succeeded', amount: 2000, amount_refunded: 0, refunded: false, description: 'Court rental', created: 1797440000 },
    { id: 'ch_2', status: 'succeeded', amount: 300, amount_refunded: 300, refunded: true, created: 1797440000 },
    { id: 'ch_3', status: 'failed', amount: 100, amount_refunded: 0, refunded: false, created: 1797440000 },
    { id: 'ch_4', status: 'succeeded', amount: 500, amount_refunded: 200, refunded: false, created: 1797440000 }], cus_real: [{ id: 'ch_9', status: 'succeeded', amount: 98000, amount_refunded: 0, refunded: false, created: 1797440000 }] };
  const stripe = {
    customers: { list: async (p) => ({ data: [{ id: 'cus_test', email: 'testfamily@proworldacademy.com' }, { id: 'cus_real', email: 'someone@example.com' }].filter((c) => c.email === p.email || c.id === 'cus_real') }) },
    charges: { list: async (p) => ({ data: charges[p.customer] || [] }) },
    refunds: { create: async (p, o) => { made.push({ p, o }); return { id: 're_' + made.length }; } } };
  const dry = await JOBS.refundTestCharges(stripe, { dry: true });
  assert.equal(made.length, 0); assert.equal(dry.cents, 2300); assert.deepEqual(dry.found.map((x) => x.id), ['ch_1', 'ch_4']);
  const out = await JOBS.refundTestCharges(stripe, { by: 'owner@example.com' });
  assert.deepEqual(made.map((m) => [m.p.charge, m.p.amount]), [['ch_1', 2000], ['ch_4', 300]]);
  assert.equal(out.cents, 2300); assert.equal(out.customers, 1, 'a customer with another e-mail is never touched, even if Stripe lists it');
  assert.equal(made[0].p.metadata.kind, 'test_refund'); assert.match(made[0].o.idempotencyKey, /^testrefund_ch_1_2000$/);
  assert.deepEqual(JOBS.TEST_EMAILS, ['testfamily@proworldacademy.com']);
});

/* F-100 step 2 (Dec 16, 2026): the payment page is asked to show the family's saved cards; if Stripe refuses the option, it opens as before. */
test('enrollment asks the payment page to offer the card on file, monthly and one-time', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  await CHECKOUT.createMonthlySession(stripe, Object.assign({ kind: 'monthly', program: 'afterschool', plan: '3', days: ['Mon', 'Wed', 'Fri'], start: '2026-10-13', _today: '2026-10-13', _now: NOW_OCT13, idempotency: 'saved1' }, family));
  const p = stripe._calls.find((c) => c.name === 'checkout.sessions.create').args.params;
  assert.deepEqual(p.saved_payment_method_options, { allow_redisplay_filters: ['always', 'limited', 'unspecified'] });
  assert.equal(p.payment_intent_data.setup_future_usage, 'off_session', 'a new card is still saved');
});
test('if Stripe refuses the saved-card option the payment page still opens, without it; any other refusal is passed on', async () => {
  const seen = [];
  const refusing = { checkout: { sessions: { create: async (params, opts) => { seen.push({ params, opts });
    if (params.saved_payment_method_options) { const e = new Error('Received unknown parameter: saved_payment_method_options'); e.param = 'saved_payment_method_options'; throw e; }
    return { id: 'cs_1', url: 'https://checkout.stripe.com/c/pay/x' }; } } } };
  const s = await CHECKOUT.openCheckout(refusing, { mode: 'payment', customer: 'cus_1' }, { idempotencyKey: 'k' });
  assert.equal(s.id, 'cs_1'); assert.equal(seen.length, 2);
  assert.equal(seen[1].params.saved_payment_method_options, undefined); assert.deepEqual(seen[1].params, { mode: 'payment', customer: 'cus_1' });
  const broken = { checkout: { sessions: { create: async () => { const e = new Error('No such customer'); e.param = 'customer'; throw e; } } } };
  await assert.rejects(() => CHECKOUT.openCheckout(broken, { mode: 'payment' }, {}), /No such customer/);
});

test('Tester Monthly, any day of the month (Dec 17, Lorenzo: see billing work today): the full $1 is charged at enrollment, the plan follows on the next 1st; the second child pays 90 cents', async () => {
  const now = Date.UTC(2026, 11, 16, 14, 0, 0) / 1000;
  const q = CHECKOUT.monthlyQuote('tester', 'mo', '2026-12-16', '2026-12-16', now);
  assert.equal(q.mode, 'charge'); assert.equal(q.dueCents, 100); assert.equal(q.anchor, '2027-01-01');
  assert.match(q.lines[0].label, /First charge today \(staff test\): \$1/);
  assert.match(q.then, /^Then /);
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const out = await CHECKOUT.createMonthlySession(stripe, Object.assign({ kind: 'monthly', program: 'tester', plan: 'mo', days: [], start: '2026-12-16', _today: '2026-12-16', _now: now, idempotency: 'tm1' }, family));
  assert.ok(out.url);
  const p = stripe._calls.find((c) => c.name === 'checkout.sessions.create').args.params;
  assert.equal(p.mode, 'payment'); assert.equal(p.line_items[0].price_data.unit_amount, 100); assert.equal(p.line_items[0].price_data.product, 'pw_tester_program');
  // with the card on file: $1 now, the plan anchored to Jan 1
  const st2 = fakeStripe({ prices: PRICES, products: PRODUCTS }); const cus = await S.findOrCreateCustomer(st2, family.parent);
  const paid = await CHECKOUT.payMonthlyOnFile(st2, Object.assign({ kind: 'monthly', program: 'tester', plan: 'mo', days: [], start: '2026-12-16', _today: '2026-12-16', _now: now, idempotency: 'tm2' }, family), {}, { customer: cus.id, pm: 'pm_amex', brand: 'Amex', last4: '7007' });
  assert.equal(paid.paid, 100); assert.equal(st2._calls.find((c) => c.name === 'subscriptions.create').args.params.billing_cycle_anchor, CAL.unixET('2027-01-01', 6, 0));
  // a real program on the same day keeps its own start-month maths
  const real = CHECKOUT.monthlyQuote('afterschool', '3', '2026-12-16', '2026-12-16', now); assert.notEqual(real.dueCents, 62400 * 0 + 100);
});

test('Tester Monthly early in the month: the start month is charged on the test product itself, no start-month product needed; a real plan keeps its own', async () => {
  const now = Date.UTC(2026, 11, 2, 14, 0, 0) / 1000;
  const q = CHECKOUT.monthlyQuote('tester', 'mo', '2026-12-02', '2026-12-02', now);
  assert.equal(q.mode, 'charge'); assert.equal(q.dueCents, 100);   // start months are rounded to whole dollars: $1 or nothing
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  await CHECKOUT.createMonthlySession(stripe, Object.assign({ kind: 'monthly', program: 'tester', plan: 'mo', days: [], start: '2026-12-02', _today: '2026-12-02', _now: now, idempotency: 'tm2' }, family));
  const p = stripe._calls.find((c) => c.name === 'checkout.sessions.create').args.params;
  assert.equal(p.mode, 'payment'); assert.equal(p.line_items[0].price_data.product, 'pw_tester_program'); assert.equal(p.line_items[0].price_data.unit_amount, q.dueCents);
  const real = CHECKOUT.monthlyQuote('afterschool', '3', '2026-12-16', '2026-12-16', Date.UTC(2026, 11, 16, 14, 0, 0) / 1000);
  assert.equal(real.mode, 'charge', 'a real plan still charges its prorated start month');
});

test('enrolling with the card on file (brief c-1, Dec 17): one charge and the plan, no payment page; a declined card creates nothing; another account\'s card is refused', async () => {
  const body = Object.assign({ kind: 'monthly', program: 'afterschool', plan: '3', days: ['Mon', 'Wed', 'Fri'], start: '2026-10-13', _today: '2026-10-13', _now: NOW_OCT13, idempotency: 'onfile' }, family);
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const cus = await S.findOrCreateCustomer(stripe, family.parent); const card = { customer: cus.id, pm: 'pm_amex', brand: 'Amex', last4: '7007' };
  const out = await CHECKOUT.payMonthlyOnFile(stripe, body, {}, card);
  assert.equal(stripe._calls.some((c) => c.name === 'checkout.sessions.create'), false);                       // no Stripe page
  const pi = stripe._calls.find((c) => c.name === 'paymentIntents.create').args.params;
  assert.equal(pi.amount, 60065); assert.equal(pi.payment_method, 'pm_amex'); assert.equal(pi.confirm, true); assert.equal(pi.metadata.paid_with, 'card-on-file');
  const sub = stripe._calls.find((c) => c.name === 'subscriptions.create').args.params;
  assert.equal(sub.default_payment_method, 'pm_amex'); assert.equal(sub.proration_behavior, 'none'); assert.ok(sub.billing_cycle_anchor > NOW_OCT13);
  assert.equal(out.paid, 60065); assert.deepEqual(out.card, { brand: 'Amex', last4: '7007' }); assert.equal(out.session.status, 'complete'); assert.equal(out.session.metadata.player, 'Ava Torres');
  assert.match(out.id, /^app_pi_/); assert.equal(sub.metadata.session, out.id); assert.ok(out.enrollment && out.enrollment.subscription);
  // declined: plain words, and no plan
  const no = fakeStripe({ prices: PRICES, products: PRODUCTS, declineCard: true }); const c2 = await S.findOrCreateCustomer(no, family.parent);
  await assert.rejects(() => CHECKOUT.payMonthlyOnFile(no, body, {}, { customer: c2.id, pm: 'pm_x', brand: 'Visa', last4: '0002' }), /Your card was declined\. Try another card\./);
  assert.equal(no._calls.some((c) => c.name === 'subscriptions.create'), false);
  // the bank wants a check: the charge is let go, no plan, the parent is sent to the payment page
  const chk = fakeStripe({ prices: PRICES, products: PRODUCTS, cardNeedsCheck: true }); const c3 = await S.findOrCreateCustomer(chk, family.parent);
  await assert.rejects(() => CHECKOUT.payMonthlyOnFile(chk, body, {}, { customer: c3.id, pm: 'pm_x', brand: 'Visa', last4: '0002' }), /secure payment page/);
  assert.equal(chk._calls.some((c) => c.name === 'paymentIntents.cancel'), true); assert.equal(chk._calls.some((c) => c.name === 'subscriptions.create'), false);
  // a card of another customer, or none
  await assert.rejects(() => CHECKOUT.payMonthlyOnFile(stripe, body, {}, { customer: 'cus_other', pm: 'pm_x' }), /another account/);
  await assert.rejects(() => CHECKOUT.payMonthlyOnFile(stripe, body, {}, null), /no card on file/i);
});

test('add-ons with the card on file (brief c-4, Dec 17): a single session and a pack are one charge, filed like a payment page purchase; a semester, a declined card and another account are refused', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const cus = await S.findOrCreateCustomer(stripe, family.parent); const card = { customer: cus.id, pm: 'pm_amex', brand: 'Amex', last4: '7007' };
  const body = Object.assign({ kind: 'items', items: [{ lookup: 'afterschool_2027_dropin' }, { lookup: 'tester_pack4' }], idempotency: 'add1' }, family);
  const out = await CHECKOUT.payOneTimeOnFile(stripe, body, card);
  assert.equal(stripe._calls.some((c) => c.name === 'checkout.sessions.create'), false);
  const pi = stripe._calls.find((c) => c.name === 'paymentIntents.create').args.params;
  assert.equal(pi.amount, 12600); assert.equal(pi.payment_method, 'pm_amex'); assert.equal(pi.metadata.paid_with, 'card-on-file'); assert.equal(pi.metadata.items, 'afterschool_2027_dropin,tester_pack4'); assert.equal(pi.metadata.player, 'Ava Torres');
  assert.equal(out.paid, 12600); assert.match(out.id, /^app_pi_/); assert.equal(out.session.status, 'complete'); assert.equal(out.session.payment_status, 'paid'); assert.equal(out.quote.lines.length, 2);
  await assert.rejects(() => CHECKOUT.payOneTimeOnFile(stripe, Object.assign({}, body, { items: [{ lookup: 'u8_spring27_2d' }] }), card), /secure payment page/);
  const no = fakeStripe({ prices: PRICES, products: PRODUCTS, declineCard: true }); const c2 = await S.findOrCreateCustomer(no, family.parent);
  await assert.rejects(() => CHECKOUT.payOneTimeOnFile(no, body, { customer: c2.id, pm: 'pm_x', brand: 'Visa', last4: '0002' }), /Your card was declined\. Try another card\./);
  await assert.rejects(() => CHECKOUT.payOneTimeOnFile(stripe, body, { customer: 'cus_other', pm: 'pm_x' }), /another account/);
  await assert.rejects(() => CHECKOUT.payOneTimeOnFile(stripe, body, null), /no card on file/i);
});

test('card on file: a child who already has a running plan in the program is not charged or enrolled a second time; another child and a canceled plan still go through', async () => {
  const body = Object.assign({ kind: 'monthly', program: 'afterschool', plan: '3', days: ['Mon', 'Wed', 'Fri'], start: '2026-10-13', _today: '2026-10-13', _now: NOW_OCT13 }, family);
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const cus = await S.findOrCreateCustomer(stripe, family.parent); const card = { customer: cus.id, pm: 'pm_amex', brand: 'Amex', last4: '7007' };
  await CHECKOUT.payMonthlyOnFile(stripe, Object.assign({}, body, { idempotency: 'one' }), {}, card);
  const count = (n) => stripe._calls.filter((c) => c.name === n).length;
  assert.equal(count('paymentIntents.create'), 1); assert.equal(count('subscriptions.create'), 1);
  // the same child again (a second tap, the page opened again): refused in plain words before any charge
  await assert.rejects(() => CHECKOUT.payMonthlyOnFile(stripe, Object.assign({}, body, { idempotency: 'two' }), {}, card), (e) => e.status === 409 && /Ava already has a running .* plan\. .* Nothing was charged\./.test(e.message));
  assert.equal(count('paymentIntents.create'), 1); assert.equal(count('subscriptions.create'), 1);
  // a brother is a new plan
  await CHECKOUT.payMonthlyOnFile(stripe, Object.assign({}, body, { idempotency: 'three', player: { first: 'Ben', last: 'Torres', dob: '2016-03-01' } }), {}, card);
  assert.equal(count('subscriptions.create'), 2);
  // a plan that was canceled does not block coming back
  stripe._db.subscriptions.filter((x) => x.metadata.player === 'Ava Torres').forEach((x) => { x.status = 'canceled'; });
  await CHECKOUT.payMonthlyOnFile(stripe, Object.assign({}, body, { idempotency: 'four' }), {}, card);
  assert.equal(count('subscriptions.create'), 3);
});

test('late fee once a month for a family (brief c-3, Dec 17): two children unpaid, one $50 fee; the second invoice is tied to the same fee; next month it is charged again', async (t) => {
  /* the fee, the automatic pause and the automatic release are off since Dec 18, 2026; this test keeps their rules working for the day an owner turns it back on */
  JOBS.LATE.late_fee_usd = 50; JOBS.LATE.auto_hold = true; JOBS.LATE.auto_release = true; t.after(() => { JOBS.LATE.late_fee_usd = 0; JOBS.LATE.auto_hold = false; JOBS.LATE.auto_release = false; });
  const mk = (id, sub, player, created) => ({ id, object: 'invoice', status: 'open', customer: 'cus_fam', amount_due: 98000, billing_reason: 'subscription_cycle', created: CAL.unixET(created, 6, 0), parent: { subscription_details: { subscription: sub } }, metadata: { player }, lines: { data: [] } });
  const stripe = fakeStripe({ customers: [{ id: 'cus_fam', email: 'fam@example.com', metadata: {} }], invoices: [mk('in_a', 'sub_a', 'Ava Torres', '2027-02-01'), mk('in_b', 'sub_b', 'Leo Torres', '2027-02-01')],
    subscriptions: [{ id: 'sub_a', status: 'past_due', customer: 'cus_fam', metadata: {}, items: { data: [] } }, { id: 'sub_b', status: 'past_due', customer: 'cus_fam', metadata: {}, items: { data: [] } }] });
  const r = await JOBS.applyLatePolicy(stripe, '2027-02-06');
  assert.equal(r.lateFees.length, 1);
  const fees = stripe._db.invoiceItems.filter((i) => i.metadata && i.metadata.kind === 'late_fee');
  assert.equal(fees.length, 1); assert.equal(fees[0].amount, 5000);
  const a = stripe._db.invoices.find((i) => i.id === 'in_a'), b = stripe._db.invoices.find((i) => i.id === 'in_b');
  assert.equal(b.metadata.late_fee, a.metadata.late_fee); assert.equal(b.metadata.late_fee_shared, 'true');
  assert.equal((await JOBS.applyLatePolicy(stripe, '2027-02-07')).lateFees.length, 0);
  stripe._db.invoices.push(mk('in_c', 'sub_a', 'Ava Torres', '2027-03-01'));
  assert.equal((await JOBS.applyLatePolicy(stripe, '2027-03-06')).lateFees.length, 1, 'a new month, a new fee');
});

test('R-009 duplicate-charge guard: the same child, the same day, the same amount on the card on file is refused once and goes through with again:true; another amount, a refunded charge and another child are not stopped', async () => {
  const body = Object.assign({ kind: 'monthly', program: 'afterschool', plan: '3', days: ['Mon', 'Wed', 'Fri'], start: '2026-10-13', _today: '2026-10-13', _now: NOW_OCT13, idempotency: 'dup1' }, family);
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const cus = await S.findOrCreateCustomer(stripe, family.parent); const card = { customer: cus.id, pm: 'pm_amex', brand: 'Amex', last4: '7007' };
  const q = CHECKOUT.monthlyQuote('afterschool', '3', '2026-10-13', '2026-10-13', NOW_OCT13); const name = family.player.first + ' ' + family.player.last;
  const was = (over) => Object.assign({ status: 'succeeded', amount: q.dueCents, amount_refunded: 0, created: NOW_OCT13, metadata: { player: name } }, over || {});
  const withCharges = (list) => { stripe.charges = { list: async () => ({ data: list }) }; };
  withCharges([was()]);
  await assert.rejects(() => CHECKOUT.payMonthlyOnFile(stripe, body, {}, card), (e) => e.code === 'duplicate' && /already charged/.test(e.message) && /Nothing was charged/.test(e.message));
  assert.equal(stripe._calls.some((c) => c.name === 'paymentIntents.create'), false, 'nothing is charged on the first try');
  withCharges([was({ amount: q.dueCents + 100 }), was({ amount_refunded: q.dueCents }), was({ metadata: { player: 'Another Child' } }), was({ created: NOW_OCT13 - 3 * 86400 })]);
  const ok = await CHECKOUT.payMonthlyOnFile(stripe, Object.assign({}, body, { idempotency: 'dup2' }), {}, card); assert.ok(ok.paid > 0);
  const st2 = fakeStripe({ prices: PRICES, products: PRODUCTS }); const c2 = await S.findOrCreateCustomer(st2, family.parent); st2.charges = { list: async () => ({ data: [was()] }) };
  const again = await CHECKOUT.payMonthlyOnFile(st2, Object.assign({}, body, { idempotency: 'dup3', again: true }), {}, { customer: c2.id, pm: 'pm_amex', brand: 'Amex', last4: '7007' }); assert.ok(again.paid > 0, 'the second confirmation goes through');
});

test('the test coach price is for the exact names "Coach Test" and "Test" only, and Olivia never states it', () => {
  const C = require('../lib/coachcal');
  assert.equal(C.centsOf(60, 'Coach Test'), 1000); assert.equal(C.centsOf(60, 'Test'), 1000, 'the app shows the test coach as "Test"');
  for (const n of ['Coach', 'Coach T.', 'Test C.', 'Tester', 'Mauri P.', 'Eric', 'Petr P.', 'Xavier']) assert.notEqual(C.centsOf(60, n), 1000, n);
  assert.equal(C.centsOf(60, 'Mauri P.'), 12000); assert.equal(C.centsOf(60, 'Kam T.'), 10000);
  assert.equal(JSON.stringify(require('../lib/brain')).includes('Coach Test'), false);
});

test('owners, Dec 18, 2026: no late fee, no automatic pause, no automatic release; only the notice that the payment did not go through', async () => {
  assert.equal(JOBS.LATE.late_fee_usd, 0);
  const inv = { id: 'in_nf', object: 'invoice', status: 'open', customer: 'cus_nf', amount_due: 98000, billing_reason: 'subscription_cycle', created: CAL.unixET('2027-02-01', 6, 0), parent: { subscription_details: { subscription: 'sub_nf', metadata: {} } }, metadata: {}, lines: { data: [] } };
  const stripe = fakeStripe({ customers: [{ id: 'cus_nf', email: 'nf@example.com', metadata: {} }], invoices: [inv], subscriptions: [{ id: 'sub_nf', status: 'past_due', customer: 'cus_nf', metadata: {}, items: { data: [] } }] });
  const r6 = await JOBS.applyLatePolicy(stripe, '2027-02-06');
  assert.equal(r6.lateFees.length, 0); assert.equal(r6.failed.length, 1); assert.equal(stripe._db.invoices.length, 1, 'no fee invoice is made');
  const r10 = await JOBS.applyLatePolicy(stripe, '2027-02-10');
  assert.equal(r10.lateFees.length, 0); assert.equal(r10.holds.length, 0, 'no automatic pause on the 10th');
  const r15 = await JOBS.applyLatePolicy(stripe, '2027-02-15');
  assert.equal(r15.cancelled.length, 0, 'no automatic release on the 15th'); assert.equal(r15.failed.length, 0, 'the notice went once');
  assert.equal(stripe._db.subscriptions[0].status, 'past_due'); assert.ok(!stripe._db.subscriptions[0].metadata.hold);
});

test('row 332: a promo code on a one-time purchase: the card on file is charged the lower amount and the use is counted; the payment page gets a one-use coupon', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS }); const used = [];
  const promo = { promo: { check: async (code, cents) => (String(code).toUpperCase() === 'TOUR20' ? { ok: true, code: 'TOUR20', words: '20% off', offCents: Math.round(cents * 0.2), payCents: cents - Math.round(cents * 0.2) } : { ok: false, message: 'That code is not known.' }), redeem: async (code, info) => { used.push([code, info.player]); } } };
  const cus = await S.findOrCreateCustomer(stripe, family.parent); const card = { customer: cus.id, pm: 'pm_amex', brand: 'Amex', last4: '7007' };
  const body = Object.assign({ kind: 'items', items: [{ lookup: 'afterschool_2027_dropin' }], idempotency: 'promo1', promo: 'tour20' }, family);
  const out = await CHECKOUT.payOneTimeOnFile(stripe, body, card, promo);
  const pi = stripe._calls.find((c) => c.name === 'paymentIntents.create').args.params;
  assert.equal(pi.amount, 10000); assert.equal(pi.metadata.promo, 'TOUR20'); assert.equal(pi.metadata.promo_off, '2500'); assert.equal(out.paid, 10000);
  assert.deepEqual(out.quote.lines.map((l) => l.cents), [12500, -2500]); assert.deepEqual(used, [['TOUR20', 'Ava Torres']]);
  const before = stripe._calls.filter((c) => c.name === 'paymentIntents.create').length;
  await assert.rejects(() => CHECKOUT.payOneTimeOnFile(stripe, Object.assign({}, body, { promo: 'NOPE', idempotency: 'promo2' }), card, promo), /not known\. Nothing was charged/);
  assert.equal(stripe._calls.filter((c) => c.name === 'paymentIntents.create').length, before, 'a bad code charges nothing');
  const s2 = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const o2 = await CHECKOUT.createOneTimeSession(s2, Object.assign({ kind: 'items', items: [{ lookup: 'afterschool_2027_dropin' }], promo: 'TOUR20' }, family), promo);
  const cp = s2._calls.find((c) => c.name === 'coupons.create').args; assert.equal(cp.amount_off, 2500); assert.equal(cp.max_redemptions, 1); assert.equal(cp.duration, 'once');
  const cs = s2._calls.find((c) => c.name === 'checkout.sessions.create').args.params; assert.equal(cs.discounts.length, 1); assert.equal(cs.metadata.promo, 'TOUR20'); assert.equal(o2.quote.dueCents, 10000);
});

test('owner, Dec 19: a promo code on a monthly plan. A one-time code comes off the first payment only; an ongoing code comes off every charge', async () => {
  const codes = { WEEK50: { kind: 'amount', value: 50, words: '$50 off', lasts: 'once' }, STAR20: { kind: 'percent', value: 20, words: '20% off', lasts: 'always' } }; const used = [];
  const promo = { promo: { check: async (code) => { const c = codes[String(code).toUpperCase()]; return c ? Object.assign({ ok: true, code: String(code).toUpperCase() }, c) : { ok: false, message: 'That code is not known.' }; }, redeem: async (code) => { used.push(code); } } };
  const base = Object.assign({ kind: 'monthly', program: 'afterschool', plan: '3', days: ['Mon', 'Wed', 'Fri'], start: '2026-10-13', _today: '2026-10-13', _now: NOW_OCT13 }, family);
  // one time: the start month is $50 lower, the plan has no discount
  const s1 = fakeStripe({ prices: PRICES, products: PRODUCTS }); const c1 = await S.findOrCreateCustomer(s1, family.parent); const card1 = { customer: c1.id, pm: 'pm_amex', brand: 'Amex', last4: '7007' };
  const o1 = await CHECKOUT.payMonthlyOnFile(s1, Object.assign({}, base, { promo: 'week50', idempotency: 'p1' }), promo, card1);
  const pi1 = s1._calls.find((c) => c.name === 'paymentIntents.create').args.params; assert.equal(pi1.amount, 60065 - 5000); assert.equal(pi1.metadata.promo, 'WEEK50'); assert.equal(pi1.metadata.promo_lasts, 'once');
  const sub1 = s1._calls.find((c) => c.name === 'subscriptions.create').args.params; assert.equal(sub1.discounts, undefined, 'used up on the first payment');
  assert.equal(o1.quote.promo.offCents, 5000); assert.deepEqual(used, ['WEEK50']);
  // ongoing: the start month is 20% lower and the plan carries the coupon for every charge
  const s2 = fakeStripe({ prices: PRICES, products: PRODUCTS }); const c2 = await S.findOrCreateCustomer(s2, family.parent); const card2 = { customer: c2.id, pm: 'pm_amex', brand: 'Amex', last4: '7007' };
  await CHECKOUT.payMonthlyOnFile(s2, Object.assign({}, base, { promo: 'STAR20', idempotency: 'p2' }), promo, card2);
  assert.equal(s2._calls.find((c) => c.name === 'paymentIntents.create').args.params.amount, Math.round(60065 * 0.8));
  const cp = s2._calls.find((c) => c.name === 'coupons.create').args; assert.equal(cp.percent_off, 20); assert.equal(cp.duration, 'forever'); assert.equal(cp.id, 'promo_star20_always_percent20');
  assert.deepEqual(s2._calls.find((c) => c.name === 'subscriptions.create').args.params.discounts, [{ coupon: 'promo_star20_always_percent20' }]);
  // the payment page: the start month is charged lower, and the plan made after the payment carries the ongoing coupon
  const s3 = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const o3 = await CHECKOUT.createMonthlySession(s3, Object.assign({}, base, { promo: 'STAR20' }), promo);
  const cs = s3._calls.find((c) => c.name === 'checkout.sessions.create').args.params; assert.equal(cs.line_items[0].price_data.unit_amount, Math.round(60065 * 0.8)); assert.equal(cs.metadata.promo_coupon, 'promo_star20_always_percent20'); assert.equal(o3.quote.promo.lasts, 'always');
  // a wrong code stops it before any charge
  const s4 = fakeStripe({ prices: PRICES, products: PRODUCTS }); const c4 = await S.findOrCreateCustomer(s4, family.parent);
  await assert.rejects(() => CHECKOUT.payMonthlyOnFile(s4, Object.assign({}, base, { promo: 'NOPE' }), promo, { customer: c4.id, pm: 'pm_amex', brand: 'Amex', last4: '7007' }), /not known\. Nothing was charged/);
  assert.equal(s4._calls.some((c) => c.name === 'paymentIntents.create'), false);
  // the record keeps how long a code lasts
  const PROMO = require('../lib/promo'); const { fakeDb } = require('./fake-db'); const db = fakeDb({});
  await PROMO.add(db, { owner: true, email: 'o@example.com' }, { code: 'star20', kind: 'percent', value: 20, expires: '2027-06-30', lasts: 'always' }, '2026-12-19');
  await PROMO.add(db, { owner: true, email: 'o@example.com' }, { code: 'week50', kind: 'amount', value: 50, expires: '2027-06-30' }, '2026-12-19');
  assert.equal((await PROMO.check(db, 'STAR20', '2026-12-19', null)).lasts, 'always'); assert.equal((await PROMO.check(db, 'WEEK50', '2026-12-19', null)).lasts, 'once');
});

test('a failed plan charge: the parent gets an e-mail and a bell line once, and no late fee or pause is named while there is none (Dec 19, 2026)', async () => {
  const w = JOBS.failedWords({ parent: 'Dana Example', player: 'Robin Example', program: 'Afterschool', month: 'February', cents: 98000, url: 'https://invoice.example/i/1' });
  assert.match(w.subject, /payment for Robin did not go through/); assert.match(w.text, /^Hello Dana,/); assert.match(w.text, /February payment for Robin's Afterschool \(\$980\) did not go through/);
  assert.match(w.text, /\/family#billing/); assert.match(w.text, /https:\/\/invoice\.example\/i\/1/); assert.match(w.text, /There is no late fee\./); assert.match(w.text, /call Admin at/);
  for (const s of [w.subject, w.text, w.title, w.body]) { assert.doesNotMatch(s, /\$50|paused|pause on|10th|—/); assert.doesNotMatch(s, /Where Champions/i); }
  assert.match(JOBS.failedWords({ cents: 90 }).text, /your player's program \(\$0\.90\)/);
  /* the nightly run tells the family once, by the e-mail on the Stripe customer */
  const fakeDb = require('./fake-db'); const db = (fakeDb.fakeDb || fakeDb)({});
  const inv = { id: 'in_fm', object: 'invoice', status: 'open', customer: 'cus_fm', amount_due: 98000, hosted_invoice_url: 'https://invoice.example/i/2', billing_reason: 'subscription_cycle', created: CAL.unixET('2027-02-01', 6, 0), parent: { subscription_details: { subscription: 'sub_fm', metadata: {} } }, metadata: { player: 'Robin Example' }, lines: { data: [] } };
  const stripe = fakeStripe({ customers: [{ id: 'cus_fm', email: 'dana@example.com', name: 'Dana Example', metadata: {} }], invoices: [inv], subscriptions: [{ id: 'sub_fm', status: 'past_due', customer: 'cus_fm', metadata: {}, items: { data: [] } }] });
  const told = []; const ctx = { db, tellFamily: async (email, m) => { told.push({ email, m }); } };
  const r1 = await JOBS.applyLatePolicy(stripe, '2027-02-01', null, ctx); assert.equal(r1.failed.length, 0); assert.equal(told.length, 0, 'not on the day of the charge');
  const r2 = await JOBS.applyLatePolicy(stripe, '2027-02-02', null, ctx); assert.equal(r2.failed.length, 1);
  assert.equal(told.length, 1); assert.equal(told[0].email, 'dana@example.com'); assert.match(told[0].m.text, /Robin's program \(\$980\)/); assert.match(told[0].m.body, /There is no late fee\./);
  await JOBS.applyLatePolicy(stripe, '2027-02-03', null, ctx); assert.equal(told.length, 1, 'told once');
  /* a mail server that is down does not stop the billing run */
  const inv2 = Object.assign({}, inv, { id: 'in_fm2', metadata: {} }); const st2 = fakeStripe({ customers: [{ id: 'cus_fm', email: 'dana@example.com', metadata: {} }], invoices: [inv2], subscriptions: [{ id: 'sub_fm', status: 'past_due', customer: 'cus_fm', metadata: {}, items: { data: [] } }] });
  const r3 = await JOBS.applyLatePolicy(st2, '2027-02-02', null, { db, tellFamily: async () => { throw new Error('mail down'); } }); assert.equal(r3.failed.length, 1); assert.equal(r3.errors.length, 0);
  /* the default teller: e-mail through the academy mailbox, and the line behind the bell */
  const MAIL = require('../lib/mail'); const letters = []; MAIL._useTransport(() => ({ sendMail: async (l) => { letters.push(l); } }));
  const db2 = (fakeDb.fakeDb || fakeDb)({ 'settings/mail': { user: 'box@example.com', pass: 'x' } });
  const out = await JOBS.tellFamilyOf(db2)('dana@example.com', w); MAIL._useTransport(null);
  assert.equal(out.mail, true); assert.equal(letters.length, 1); assert.equal(letters[0].to, 'dana@example.com'); assert.equal(out.bell, true);
});

test('the desk line and the family text about a failed charge name no $50 fee while the late fee is 0', async () => {
  const NOTIFY = require('../lib/notify'); const ROSTER = require('../lib/roster'); const fakeDb = require('./fake-db');
  const db = (fakeDb.fakeDb || fakeDb)({ 'settings/notify': { textsOn: true, justcallKey: 'k', justcallSecret: 's', slackDesk: 'https://hooks.example/desk' } });
  const sent = []; NOTIFY.forget(); NOTIFY._useFetch(async (url, opts) => { sent.push(String(opts.body)); return { ok: true, status: 200, text: async () => '', json: async () => ({}) }; });
  try { await ROSTER.tell(db, 'failed', null, { phone: '+15615550100', month: 'February', cents: 98000, player: 'Robin Example' }); } finally { NOTIFY._useFetch(null); NOTIFY.forget(); }
  assert.ok(sent.length >= 1, 'something was sent'); for (const b of sent) { assert.doesNotMatch(b, /\$50|late fee applies|hold on the/); }
  assert.ok(sent.some((b) => /didn't go through/.test(b)));
});

test('F-132 (Dec 21, 2026): a start day inside the winter break says why nothing is due today', () => {
  const CHECKOUT = require('../lib/checkout'); const plan = require('../lib/catalog').program('afterschool').plans[0].id; const now = Math.floor(Date.parse('2026-12-21T15:00:00Z') / 1000);
  const q = CHECKOUT.monthlyQuote('afterschool', plan, '2026-12-21', '2026-12-21', now);
  assert.equal(q.start, '2027-01-04'); assert.equal(q.dueCents, 0);
  assert.match(q.then, /^Dec 21 to Jan 1 is the Winter break, with no sessions: the first day is Jan 4, and nothing is due today\. /);
  const j = CHECKOUT.monthlyQuote('afterschool', plan, '2027-01-11', '2026-12-21', now); assert.doesNotMatch(j.then, /Winter break/);
});

/* Antonio, Dec 22, 2026: "There shouldn't be any packages for camps. Camps are just by day or by week. Packages are just for the academy." */
test('camps are sold by the day or by the week: no packages on sale, the days or weeks still to come, the price is per day or week picked', async () => {
  const D = (c, o, t) => CAT.campDays(c, o, t).map((d) => d.date);
  assert.deepEqual(D('wiu13', 'half', '2026-12-01'), ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']);   // Mon to Thu, never Dec 25
  assert.deepEqual(D('wiu13', 'full', '2026-12-23'), ['2026-12-23', '2026-12-28', '2026-12-29', '2026-12-30']);   // no full day on Dec 24 and 31, no day gone by
  assert.deepEqual(CAT.campDays('wiu10', 'week', '2026-12-01').map((d) => d.label), ['Dec 21–24', 'Dec 28–31']);
  assert.deepEqual(CAT.campDays('wiu10', 'week', '2026-12-22').map((d) => d.label), ['Dec 28–31'], 'a week that has started is not sold');
  assert.equal(CAT.campDays('wiu10', 'half3', '2026-12-01'), null);
  const pub = CAT.publicCatalog('2026-12-22', '2026-12-23');
  for (const c of pub.camps) for (const o of c.options) { assert.ok(['day', 'week'].includes(o.by) && o.days.length, c.name + ' ' + o.label); assert.ok(!/^\d/.test(o.label), 'no package on sale: ' + o.label); }
  assert.deepEqual(CAT.publicCatalog('2026-12-31', '2027-01-01').camps.filter((c) => /Winter/.test(c.name)), [], 'nothing left to pick: the camp leaves the list');
  // the payment page
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const buy = (campDays, lookup, qty) => CHECKOUT.createOneTimeSession(stripe, Object.assign({ kind: 'items', items: [{ lookup: lookup || 'wi26_u13_half_dropin', qty }], campDays, _today: '2026-12-22' }, family));
  await assert.rejects(buy(undefined), /Pick at least one camp day\. Nothing was charged\./);
  await assert.rejects(buy(['2026-12-21', '2026-12-28']), /not open any more/, 'a day gone by');
  await assert.rejects(buy(['2026-12-25']), /not open any more/, 'a closed day');
  await assert.rejects(buy(['2026-12-24'], 'wi26_u13_full_dropin'), /not open any more/, 'no full day on Dec 24');
  await assert.rejects(buy(['2026-12-28', '2026-12-29', '2026-12-30'], 'wi26_u13_half3'), /sold by the day or by the week now/, 'an old page cannot buy a package');
  await assert.rejects(buy(undefined, 'wi26_u13_week'), /Pick at least one camp week/);
  assert.equal(stripe._calls.some((c) => c.name === 'checkout.sessions.create'), false, 'nothing is opened until the days are right');
  await buy(['2026-12-30', '2026-12-28', '2026-12-28'], undefined, 7);                     // the days decide the quantity, not the page; the same day twice is one day
  const p = stripe._calls.find((c) => c.name === 'checkout.sessions.create').args.params;
  assert.deepEqual([p.line_items[0].price, p.line_items[0].quantity, p.metadata.camp_days, p.metadata.items], ['price_wi26_u13_half_dropin', 2, '2026-12-28,2026-12-30', 'wi26_u13_half_dropinx2']);
  assert.match(p.payment_intent_data.description, /× 2 · Ava Torres · Mon Dec 28, Wed Dec 30/);
  // the card on file
  const s2 = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const cus = await S.findOrCreateCustomer(s2, family.parent); const card = { customer: cus.id, pm: 'pm_amex', brand: 'Amex', last4: '7007' };
  const body = Object.assign({ kind: 'items', items: [{ lookup: 'su27_u10_week_full' }], idempotency: 'camp1', _today: '2026-12-22' }, family);
  await assert.rejects(() => CHECKOUT.payOneTimeOnFile(s2, body, card), /Pick at least one camp week/);
  assert.equal(s2._calls.some((c) => c.name === 'paymentIntents.create'), false, 'no charge without the weeks');
  await CHECKOUT.payOneTimeOnFile(s2, Object.assign({}, body, { campDays: ['2027-06-01', '2027-07-06'] }), card);
  const pi = s2._calls.find((c) => c.name === 'paymentIntents.create').args.params;
  assert.equal(pi.amount, 119000); assert.equal(pi.metadata.service_month, '2027-06', 'the month of the camp, not of the payment'); assert.match(pi.description, /Jun 1–4, Jul 6–9/);
  // what Stripe's page says under the camp name: no Jan 1 on a camp that ends Dec 31
  assert.ok(!/Winter camp[^\n]*Jan 1/.test(fs.readFileSync(path.join(__dirname, '../lib/catalog-sync.js'), 'utf8')));
  const page = fs.readFileSync(path.join(__dirname, '../../enroll/index.html'), 'utf8');
  assert.ok(/id="s-campdays"/.test(page) && /campDays:e\.campDays/.test(page) && /data-campdays-ok/.test(page));
});
test('Summer Camp 2027: ten weeks, closed Mon Jul 5, the prices Antonio confirmed, no 12 & Under full day', () => {
  const by = Object.fromEntries(CAT.CAMPS.filter((c) => /Summer Camp 2027/.test(c.name)).map((c) => [c.id, Object.fromEntries(c.options.map((o) => [o.id, o.price]))]));
  assert.deepEqual(by, { summ27_13: { half: 160, full: 230, week_half: 695, week_full: 1095 }, summ27_u13: { half: 165, week_half: 595 }, summ27_u10: { half: 100, full: 150, week_half: 395, week_full: 595 }, summ27_soccer: { half: 100, full: 150, week_half: 395, week_full: 595 } });
  const w = CAT.campDays('summ27_u10', 'week_full', '2027-01-01').map((x) => x.label);
  assert.equal(w.length, 10); assert.deepEqual([w[0], w[4], w[5], w[9]], ['Jun 1–4', 'Jun 28–Jul 2', 'Jul 6–9', 'Aug 2–6']);
  assert.ok(!CAT.campDays('summ27_u10', 'half', '2027-01-01').some((x) => x.date === '2027-07-05'));
  const ids = CAT.CAMPS.filter((c) => c.make).map((c) => c.id); assert.deepEqual([CAT.campFor('u10', ids, 7), CAT.campFor('as', ids, 11), CAT.campFor('as', ids, 15)], ['summ27_u10', 'summ27_u13', 'summ27_13']);
});
test('a new camp: hidden until Stripe has its prices; the owners\' sync creates only the missing ones and never touches a price that exists', async () => {
  S._campsReset(); const pub = CAT.publicCatalog('2026-12-22', '2026-12-23'); const summer = (c) => c.camps.filter((x) => /Summer/.test(x.name)).length;
  const wrong = { id: 'price_x', object: 'price', lookup_key: 'su27_u10_half', unit_amount: 9000, type: 'one_time', active: true, currency: 'usd', product: 'pw_camp_summ27_u10' };
  const stripe = fakeStripe({ prices: PRICES.filter((p) => !/^su27_/.test(p.lookup_key)).concat([wrong]), products: liveLikeProducts() });
  const a = await S.sellableCamps(() => stripe, pub, 1e6); assert.equal(summer(a), 0); assert.equal(a.camps.length, 3, 'the winter camps stay');
  const out = await SYNC.syncCatalog(stripe);
  assert.equal(out.done.prices.length, 13); assert.equal(stripe._calls.filter((c) => c.name === 'prices.create').length, 13); assert.ok(!stripe._calls.some((c) => c.name === 'prices.update')); assert.equal(wrong.unit_amount, 9000);
  assert.equal(stripe._db.products.pw_camp_summ27_u10.name, '10 & Under | Summer Camp 2027');
  assert.equal(out.after.prices.missing.length, 0); assert.deepEqual(out.after.prices.mismatched.map((m) => m.lookup), ['su27_u10_half'], 'a different price in Stripe is named, not changed');
  assert.equal(summer(await S.sellableCamps(() => stripe, pub, 1e6 + 1000)), 0, 'asked again at most once a minute');
  assert.equal(summer(await S.sellableCamps(() => stripe, pub, 1e6 + 61000)), 4);
  S._campsReset(); assert.equal((await S.sellableCamps(() => { throw new Error('no key'); }, pub, 5e6)).camps.length, 3, 'Stripe not answering hides only the new camp');
  S._campsReset();
});

test('F-154: today is on the camp day list until 9 AM Florida time, then the list starts tomorrow', () => {
  const CAL = require('../lib/calendar'); const CAT = require('../lib/catalog');
  assert.equal(CAL.firstCampDay(new Date('2026-12-22T13:59:00Z')), '2026-12-22');   // 8:59 AM
  assert.equal(CAL.firstCampDay(new Date('2026-12-22T14:00:00Z')), '2026-12-23');   // 9:00 AM
  assert.equal(CAL.firstCampDay(new Date('2026-12-23T04:30:00Z')), '2026-12-23');   // 11:30 PM on the 22nd
  const pick = CAT.publicCatalog('2026-12-22', '2026-12-23').camps.find((c) => c.id === 'wiu10').options.find((o) => o.id === 'half');
  assert.equal(pick.days[0].date, '2026-12-23');
});
