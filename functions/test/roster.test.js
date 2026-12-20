'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const CAL = require('../lib/calendar');
const CAT = require('../lib/catalog');
const CHECKOUT = require('../lib/checkout');
CHECKOUT._setClock(() => Date.UTC(2026, 9, 13, 14, 0, 0));   // the fixtures live on Oct 13, 2026 — the tests must not age with the real calendar
const JOBS = require('../lib/jobs');
const ROSTER = require('../lib/roster');
const NOTIFY = require('../lib/notify');
const { fakeStripe } = require('./fake-stripe');
const { fakeDb } = require('./fake-db');
const { frozen } = require('./frozen');

const PRICES = [];
for (const p of CAT.PROGRAMS) for (const pl of p.plans) { const c = CAT.cycleOf(pl); PRICES.push({ id: 'price_' + pl.lookup, object: 'price', active: true, lookup_key: pl.lookup, type: 'recurring', recurring: { interval: c.interval, interval_count: c.count }, unit_amount: pl.monthly * 100, product: p.product }); }
for (const [k, l] of Object.entries(CAT.oneTimeLines())) if (!l.byProduct) PRICES.push({ id: 'price_' + k, object: 'price', active: true, lookup_key: k, type: 'one_time', unit_amount: Math.round(l.price * 100), product: l.product });
const PRODUCTS = { prod_VSwrEVcItQBJ4t: { id: 'prod_VSwrEVcItQBJ4t', default_price: { id: 'price_sparring', type: 'one_time', unit_amount: 5000 } } };
const family = { player: { first: 'Ava', last: 'Torres', dob: '2014-05-02' }, parent: { name: 'Jane Torres', email: 'Jane.Torres@example.com', phone: '(561) 555-0101' }, agree: true, authorize: true };
const NOW_OCT13 = Date.UTC(2026, 9, 13, 14, 0, 0) / 1000;
const SETTINGS = { 'settings/notify': { slackCoaches: 'https://hooks.slack.com/services/T/coaches', slackDesk: 'https://hooks.slack.com/services/T/desk', justcallKey: 'k', justcallSecret: 's', justcallNumber: '+15614030008', textsOn: true } };

/* a network stand-in: every Slack post and every JustCall text is recorded */
function wire() {
  const sent = [];
  NOTIFY._useFetch(async (url, opts) => { sent.push({ url, body: JSON.parse(opts.body) }); return { ok: true, status: 200, text: async () => '' }; });
  NOTIFY.forget();
  return sent;
}
const slackTexts = (sent, which) => sent.filter((s) => s.url.endsWith('/' + which)).map((s) => s.body.text);
const texts = (sent) => sent.filter((s) => s.url.includes('justcall')).map((s) => s.body);

async function paidProgramSession(stripe, extra) {
  await CHECKOUT.createMonthlySession(stripe, Object.assign({ kind: 'monthly', program: 'afterschool', plan: '3', days: ['Mon', 'Wed', 'Fri'], start: '2026-10-13', _today: '2026-10-13', _now: NOW_OCT13, idempotency: 'r1' }, family, extra || {}));
  const session = stripe._db.sessions[stripe._db.sessions.length - 1];
  Object.assign(session, { status: 'complete', payment_status: 'paid', customer: stripe._db.customers[0], payment_intent: { id: 'pi_1', payment_method: 'pm_card_1' }, customer_details: { email: 'jane.torres@example.com' }, line_items: { data: [{ description: 'Afterschool start month', amount_total: 62400 }] } });
  return session;
}

test('a paid enrollment creates the player, the parent details, the note for Monday, the ledger — and tells the coaches, the desk and the family', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const db = fakeDb(SETTINGS);
  const sent = wire();
  const session = await paidProgramSession(stripe);
  const st = await frozen(Date.UTC(2026, 9, 13, 14, 0, 0), () => CHECKOUT.sessionStatus(stripe, session.id, null, { db, mode: 'test' }));   // filed "today" = Oct 13 in this story
  assert.equal(st.roster.player, 'as-ava-t'); assert.equal(st.roster.created, true);
  const p = db._docs.get('players/as-ava-t');
  assert.equal(p.name, 'Ava Torres'); assert.equal(p.shortName, 'Ava T.'); assert.equal(p.group, 'as'); assert.equal(p.status, 'active'); assert.equal(p.source, 'enroll'); assert.equal(p.coach, '');
  assert.equal(p.enroll.kind, 'monthly'); assert.equal(p.enroll.program, 'afterschool'); assert.deepEqual(p.enroll.days, ['Mon', 'Wed', 'Fri']); assert.equal(p.enroll.monthly, 980); assert.equal(p.enroll.start, '2026-10-13');
  assert.equal(p.enroll.subscription, stripe._db.subscriptions[0].id); assert.deepEqual(p.enroll.next, { date: '2026-11-01', cents: 74700 });   // November, less the Thanksgiving week assert.equal(p.enroll.hold, false);
  const c = db._docs.get('players/as-ava-t/private/contact');
  assert.deepEqual([c.guardian, c.email, c.phone, c.dob], ['Jane Torres', 'jane.torres@example.com', '(561) 555-0101', '2014-05-02']);
  const ob = [...db._docs.entries()].filter(([k]) => k.startsWith('outbox/')).map(([, v]) => v);
  assert.equal(ob.length, 1); assert.equal(ob[0].type, 'add'); assert.equal(ob[0].pid, 'as-ava-t'); assert.equal(ob[0].state, 'queued'); assert.equal(ob[0].first, 'Ava'); assert.equal(ob[0].last, 'Torres'); assert.equal(ob[0].group, 'as');
  assert.match(ob[0].note, /^Enrolled online on .*Afterschool · 3 Days per week · Mon\/Wed\/Fri, starts Tue Oct 13, paid \$600\.65\. Parent: Jane Torres, \(561\) 555-0101, jane\.torres@example\.com\.$/);
  assert.ok(ob[0].note.length <= 400);
  const led = db._docs.get('enrollments/' + session.id);
  assert.equal(led.player, 'as-ava-t'); assert.equal(led.kind, 'program'); assert.equal(led.paidCents, 60065); assert.equal(led.done, true); assert.deepEqual(led.told, { coaches: true, desk: true, family: true, mail: false });
  // the messages
  assert.deepEqual(slackTexts(sent, 'coaches'), ['New player: Ava Torres — Afterschool · 3 Days per week · Mon/Wed/Fri']);
  const coachBlock = sent.find((s) => s.url.endsWith('/coaches')).body.blocks[0].text.text;
  assert.match(coachBlock, /Group: Afterschool 4PM · no coach yet → assign one and run the first assessment/);
  assert.match(coachBlock, /portal#\/p\/as-ava-t\|Open Ava in the Coach Portal/);
  const deskBlock = sent.find((s) => s.url.endsWith('/desk')).body.blocks[0].text.text;
  assert.match(deskBlock, /Paid today \$600\.65 · next \$747 on Sun Nov 1 · \$980 a month/);
  assert.match(deskBlock, /Parent: Jane Torres · \(561\) 555-0101 · jane\.torres@example\.com/);
  assert.match(deskBlock, /goes to LEADS → New Requests/);
  const t = texts(sent);
  assert.equal(t.length, 1); assert.equal(t[0].contact_number, '+15615550101'); assert.equal(t[0].justcall_number, '+15614030008');
  assert.equal(t[0].body, 'ProWorld Academy: Ava is enrolled in Afterschool, 3 days per week (Mon, Wed, Fri), starting Tue Oct 13 at 4:00 PM. Paid today: $600.65. Next: $747 on Sun Nov 1, then $980 on the 1st of each month. Receipts and your card: see the email from Stripe. ' + NOTIFY.SIGN);
  // the thank-you page opened again and the nightly sweep: nothing is written or sent twice
  const before = db._writes.length; sent.length = 0;
  await CHECKOUT.sessionStatus(stripe, session.id, null, { db, mode: 'test' });
  const sweep = await JOBS.convertPaidEnrollments(stripe, '2026-10-14', null, { db, mode: 'test' });
  assert.equal(db._writes.length, before); assert.equal(sent.length, 0); assert.equal(sweep.recorded.length, 0);
});

test('the tester plan (every 3 days) files like a real enrollment — no group yet, and the desk line and the family text say "every 3 days", never "the 1st"', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const db = fakeDb(SETTINGS);
  const sent = wire();
  await CHECKOUT.createMonthlySession(stripe, Object.assign({ kind: 'monthly', program: 'tester', plan: '3d', days: [], start: '2026-10-22', _today: '2026-10-22', idempotency: 'rt' }, family, { player: { first: 'Roger', last: 'Tester', dob: '2015-01-01' } }));
  const session = stripe._db.sessions[stripe._db.sessions.length - 1];
  const price = PRICES.find((x) => x.lookup_key === 'tester_3day');
  const sub = { id: 'sub_tester', object: 'subscription', status: 'active', customer: stripe._db.customers[0].id, created: CAL.unixET('2026-10-22', 10, 0), cancel_at_period_end: false, metadata: Object.assign({}, session.metadata, { session: session.id }), items: { data: [{ id: 'si_t', price, current_period_end: CAL.unixET('2026-10-25', 10, 0) }] } };
  stripe._db.subscriptions.push(sub);
  Object.assign(session, { status: 'complete', payment_status: 'paid', mode: 'subscription', subscription: sub, customer: stripe._db.customers[0], customer_details: { email: 'jane.torres@example.com' }, amount_total: 300, line_items: { data: [{ description: 'Tester Program', amount_total: 300 }] } });
  const st = await CHECKOUT.sessionStatus(stripe, session.id, null, { db, mode: 'live' });
  assert.equal(st.roster.player, 'new-roger-t'); assert.equal(st.roster.created, true);
  assert.deepEqual(st.enrollment.next, { date: '2026-10-25', cents: 300 }); assert.equal(st.enrollment.cycle, 'every 3 days');
  const p = db._docs.get('players/new-roger-t');
  assert.equal(p.group, ''); assert.equal(p.enroll.program, 'tester'); assert.equal(p.enroll.monthly, 3); assert.deepEqual(p.enroll.next, { date: '2026-10-25', cents: 300 });
  const deskBlock = sent.find((s) => s.url.endsWith('/desk')).body.blocks[0].text.text;
  assert.match(deskBlock, /Paid today \$3 · next \$3 on Sun Oct 25 · \$3 every 3 days/);
  const t = texts(sent);
  assert.equal(t[0].body, 'ProWorld Academy: Roger is enrolled in Tester, every 3 days, starting Thu Oct 22 at 4:00 PM. Paid today: $3. Next: $3 on Sun Oct 25, then $3 every 3 days. Receipts and your card: see the email from Stripe. ' + NOTIFY.SIGN);
  assert.ok(!deskBlock.includes('1st') && !t[0].body.includes('1st'));
});

test('the same name already on the roster (from Monday) is reused — back to active, no duplicate, no second note for Monday', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const db = fakeDb(Object.assign({ 'players/as-ava-t': { name: 'Ava Torres', shortName: 'Ava T.', group: 'as', coach: 'Eric', status: 'finished', source: 'monday', mondayId: '123' } }, SETTINGS));
  const sent = wire();
  const session = await paidProgramSession(stripe);
  const rec = await ROSTER.record(db, stripe, session, await CHECKOUT.ensureEnrollment(stripe, session), { mode: 'test' });
  assert.equal(rec.player, 'as-ava-t'); assert.equal(rec.created, false);
  const p = db._docs.get('players/as-ava-t');
  assert.equal(p.status, 'active'); assert.equal(p.coach, 'Eric'); assert.equal(p.mondayId, '123'); assert.equal(p.source, 'monday'); assert.equal(p.enroll.kind, 'monthly');
  assert.equal([...db._docs.keys()].filter((k) => k.startsWith('outbox/')).length, 0);
  assert.equal([...db._docs.keys()].filter((k) => k.startsWith('players/') && !k.includes('/private/')).length, 1);
  assert.match(sent.find((s) => s.url.endsWith('/coaches')).body.blocks[0].text.text, /Coach Eric · back on the roster/);
  assert.match(sent.find((s) => s.url.endsWith('/desk')).body.blocks[0].text.text, /existing record \(Afterschool 4PM\) · Monday: already on the roster/);
});

test('one-time purchases: a camp makes a Camper, a pack a player in the program, a court alone nobody — and the ledger keeps all three', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const db = fakeDb(SETTINGS); const sent = wire();
  const buy = async (items, who, idem) => {
    await CHECKOUT.createOneTimeSession(stripe, Object.assign({}, family, { player: who, items, idempotency: idem }));
    const s = stripe._db.sessions[stripe._db.sessions.length - 1];
    Object.assign(s, { status: 'complete', payment_status: 'paid', customer: stripe._db.customers[0], payment_intent: { id: 'pi_' + idem, payment_method: 'pm_1' }, customer_details: { email: 'jane.torres@example.com' } });
    return ROSTER.record(db, stripe, s, null, { mode: 'test' });
  };
  const camp = await buy([{ lookup: 'tg26_u10_full3' }], { first: 'Leo', last: 'Torres', dob: '2018-01-01' }, 'c1');
  assert.equal(camp.player, 'camp-leo-t'); assert.equal(db._docs.get('players/camp-leo-t').group, 'camp'); assert.equal(db._docs.get('players/camp-leo-t').enroll.kind, 'camp');
  assert.equal(db._docs.get('players/camp-leo-t').purchases[0].label, 'U-10 | Thanksgiving Camp 2026 · 3 FULL DAYS');
  const pack = await buy([{ lookup: 'afterschool_2027_flex10' }], { first: 'Mia', last: 'Torres', dob: '2013-01-01' }, 'p1');
  assert.equal(pack.player, 'as-mia-t'); assert.equal(db._docs.get('players/as-mia-t').enroll.kind, 'pack'); assert.equal(db._docs.get('players/as-mia-t').purchases[0].sessions, 10);
  const court = await buy([{ lookup: 'court_clay_nonmember', qty: 2 }], { first: 'Dad', last: 'Torres', dob: '' }, 'k1');
  assert.equal(court.player, null); assert.equal(court.what, 'Court reservation · Clay court · Non Member × 2');
  assert.equal(Object.keys(Object.fromEntries([...db._docs].filter(([k]) => k.startsWith('players/') && !k.includes('/private/')))).length, 2);
  assert.equal([...db._docs.keys()].filter((k) => k.startsWith('enrollments/')).length, 3);
  assert.deepEqual(slackTexts(sent, 'coaches'), ['Camp sign-up: Leo Torres — U-10 | Thanksgiving Camp 2026 · 3 FULL DAYS', 'New: Mia Torres — Afterschool · 10 FLEX Sessions | Tennis Only']);
  assert.equal(slackTexts(sent, 'desk').length, 3);
  assert.match(texts(sent)[0].body, /^ProWorld Academy: thank you — U-10 \| Thanksgiving Camp 2026 · 3 FULL DAYS for Leo is confirmed \(\$450\)\. See you at camp\./);
});

test('a free soccer session becomes a try-out for the front desk, with the family told', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const db = fakeDb(SETTINGS); const sent = wire();
  const out = await CHECKOUT.createOneTimeSession(stripe, Object.assign({}, family, { player: { first: 'Noa', last: 'Torres', dob: '2019-03-03' }, items: [{ lookup: 'soccer_fall26_trial' }] }));
  assert.equal(out.id, null); assert.equal(out.trial.program, 'soccer');
  const rec = await ROSTER.recordTrial(db, out.trial, { mode: 'test' });
  const t = db._docs.get('tryouts/' + rec.tryout);
  assert.equal(t.name, 'Noa Torres'); assert.equal(t.parent, 'Jane Torres'); assert.equal(t.phone, '(561) 555-0101'); assert.equal(t.status, 'planned'); assert.match(t.source, /free soccer session/); assert.match(t.notes, /Tue\/Thu 5:00–6:30 PM and Sat 9:00–10:30 AM/);
  assert.ok(db._docs.get('enrollments/trial_' + rec.tryout));
  assert.deepEqual(slackTexts(sent, 'desk'), ['Free session requested: Noa Torres']);
  assert.match(texts(sent)[0].body, /Noa's free soccer session is reserved/);
});

test('the late policy and the staff hold reach the player record and the people: hold → off the list, paid → back on', async (t) => {
  /* the fee, the automatic pause and the automatic release are off since Dec 18, 2026; this test keeps their rules working for the day an owner turns it back on */
  JOBS.LATE.late_fee_usd = 50; JOBS.LATE.auto_hold = true; JOBS.LATE.auto_release = true; t.after(() => { JOBS.LATE.late_fee_usd = 0; JOBS.LATE.auto_hold = false; JOBS.LATE.auto_release = false; });
  const mk = (id, created, extra) => Object.assign({ id, object: 'invoice', status: 'open', customer: 'cus_x', amount_due: 98000, billing_reason: 'subscription_cycle', created: CAL.unixET(created, 6, 0), hosted_invoice_url: 'https://invoice.stripe.com/i/x', parent: { subscription_details: { subscription: 'sub_x' } }, metadata: { player: 'Ava Torres' }, lines: { data: [] } }, extra || {});
  const stripe = fakeStripe({ invoices: [mk('in_nov', '2026-11-01')], subscriptions: [{ id: 'sub_x', status: 'past_due', customer: 'cus_x', metadata: { player: 'Ava Torres' }, items: { data: [] } }], customers: [{ id: 'cus_x', email: 'jane.torres@example.com', name: 'Jane Torres', phone: '+15615550101' }] });
  const db = fakeDb(Object.assign({ 'players/as-ava-t': { name: 'Ava Torres', group: 'as', status: 'active', source: 'enroll', enroll: { kind: 'monthly', programShort: 'Afterschool', subscription: 'sub_x', status: 'active', hold: false } } }, SETTINGS));
  const sent = wire(); const ctx = { db, mode: 'test' };
  await JOBS.applyLatePolicy(stripe, '2026-11-02', null, ctx);
  assert.match(texts(sent)[0].body, /the November payment for Ava's Afterschool \(\$980\) didn't go through\. Pay or update the card here: https:\/\/invoice\.stripe\.com\/i\/x/);
  assert.equal(stripe._db.invoices[0].metadata.failed_notice, '2026-11-02');
  await JOBS.applyLatePolicy(stripe, '2026-11-03', null, ctx);
  assert.equal(texts(sent).length, 1, 'the failed-payment text goes once');
  await JOBS.applyLatePolicy(stripe, '2026-11-06', null, ctx);
  assert.match(texts(sent)[1].body, /a \$50 late fee was added/);
  await JOBS.applyLatePolicy(stripe, '2026-11-10', null, ctx);
  const p = db._docs.get('players/as-ava-t');
  assert.equal(p.enroll.hold, true); assert.equal(p.enroll.holdReason, 'unpaid'); assert.equal(p.enroll.holdInvoice, 'in_nov'); assert.equal(p.status, 'active');
  assert.deepEqual(slackTexts(sent, 'coaches'), ['Training paused: Ava Torres']);
  assert.match(texts(sent)[2].body, /training is paused from today/);
  // the family pays: the next morning the hold comes off
  stripe._db.invoices[0].status = 'paid';
  const r = await JOBS.releaseHolds(stripe, '2026-11-11', null, ctx);
  assert.equal(r.released.length, 1); assert.equal(stripe._db.subscriptions[0].metadata.hold, '');
  assert.equal(db._docs.get('players/as-ava-t').enroll.hold, false);
  assert.deepEqual(slackTexts(sent, 'coaches'), ['Training paused: Ava Torres', 'Back on the list: Ava Torres']);
  assert.match(texts(sent)[3].body, /training is back on/);
  // a cancellation on the 15th finishes an online-enrolled player
  stripe._db.invoices[0].status = 'open';
  await JOBS.applyLatePolicy(stripe, '2026-11-15', null, ctx);
  const q = db._docs.get('players/as-ava-t');
  assert.equal(q.enroll.status, 'canceled'); assert.equal(q.status, 'finished');
  assert.ok(slackTexts(sent, 'coaches').includes('Spot released: Ava Torres'));
  assert.match(texts(sent)[4].body, /spot in Afterschool was released today because November tuition is still unpaid/);
  // a staff hold says who, and does not text the family
  const r2 = await ROSTER.setPlan(db, 'sub_x', { hold: true, holdReason: 'staff', holdBy: 'desk@proworldacademy.com' });
  assert.equal(r2.data.enroll.hold, true);
  await ROSTER.tell(db, 'hold', r2, { reason: 'staff', by: 'Front desk', phone: '+15615550101' });
  assert.match(sent[sent.length - 1].body.blocks[0].text.text, /by the front desk \(Front desk\)/);
  assert.equal(texts(sent).length, 5, 'a staff hold does not text the family');
});

test('the nightly roster sync follows Stripe: cancelled plans finish the player, holds and month-end cancellations show on the record', async () => {
  const db = fakeDb({
    'players/as-ava-t': { name: 'Ava Torres', status: 'active', source: 'enroll', enroll: { subscription: 'sub_a', status: 'active', hold: false, endsOn: null, next: { date: '2026-11-01', cents: 74700 } } },
    'players/ft-bo-k': { name: 'Bo K', status: 'active', source: 'monday', enroll: { subscription: 'sub_b', status: 'active', hold: false, endsOn: null, next: null } },
    'players/u10-cy-l': { name: 'Cy L', status: 'active', source: 'enroll', enroll: { subscription: 'sub_c', status: 'active', hold: false, endsOn: null, next: null } }
  });
  const r = await ROSTER.syncSubscriptions(db, [
    { id: 'sub_a', status: 'active', hold: true, cancelAtPeriodEnd: false, next: { date: '2026-11-01', cents: 74700 } },
    { id: 'sub_b', status: 'canceled', hold: false, cancelAtPeriodEnd: false, next: null },
    { id: 'sub_c', status: 'active', hold: false, cancelAtPeriodEnd: true, next: { date: '2026-12-01', cents: 0 } }
  ]);
  assert.equal(r.checked, 3); assert.deepEqual(r.updated.sort(), ['as-ava-t', 'ft-bo-k', 'u10-cy-l']); assert.deepEqual(r.finished, []);
  assert.equal(db._docs.get('players/as-ava-t').enroll.hold, true);
  assert.equal(db._docs.get('players/ft-bo-k').status, 'active', 'a Monday player is never finished by the engine');
  assert.equal(db._docs.get('players/ft-bo-k').enroll.status, 'canceled');
  assert.equal(db._docs.get('players/u10-cy-l').enroll.endsOn, '2026-12-01');
  const again = await ROSTER.syncSubscriptions(db, [{ id: 'sub_c', status: 'canceled', hold: false, cancelAtPeriodEnd: false, next: null }]);
  assert.deepEqual(again.finished, ['u10-cy-l']); assert.equal(db._docs.get('players/u10-cy-l').status, 'finished');
});

test('messages: nothing goes out without settings, texts stay off until switched on, and every text carries the automatic signature', async () => {
  const sent = wire();
  const bare = fakeDb({});
  assert.equal(await NOTIFY.slack(bare, 'coaches', 'x'), false);
  assert.equal(await NOTIFY.text(bare, '5615550101', 'x'), false);
  NOTIFY.forget();
  const off = fakeDb({ 'settings/notify': { slackDesk: 'https://hooks.slack.com/services/T/desk', justcallKey: 'k', justcallSecret: 's', textsOn: false } });
  assert.equal(await NOTIFY.slack(off, 'coaches', 'to the desk when there is no coaches hook'), true);
  assert.equal(sent[0].url, 'https://hooks.slack.com/services/T/desk');
  assert.equal(await NOTIFY.text(off, '5615550101', 'x'), false, 'texts are off');
  assert.equal(await NOTIFY.slack(off, 'coaches', 'x', ['a']), true);
  NOTIFY.forget();
  const on = fakeDb(SETTINGS);
  assert.equal(await NOTIFY.text(on, '561-555-0101', 'Hello'), true);
  const t = texts(sent)[0];
  assert.equal(t.contact_number, '+15615550101'); assert.equal(t.body, 'Hello ' + NOTIFY.SIGN);
  assert.equal(NOTIFY.e164('+1 (561) 403-0008'), '+15614030008'); assert.equal(NOTIFY.e164('15614030008'), '+15614030008'); assert.equal(NOTIFY.e164(''), '');
  const bad = fakeDb({ 'settings/notify': { slackCoaches: 'https://evil.example/hook' } });
  NOTIFY.forget();
  assert.equal(await NOTIFY.slack(bad, 'coaches', 'x'), false, 'only Slack webhooks are posted to');
});

test('the soccer catalog matches the live schedule: Tuesday, Thursday and Saturday', () => {
  const s = CAT.program('soccer');
  assert.deepEqual(s.days, ['Tue', 'Thu', 'Sat']);
  assert.equal(s.plans.find((p) => p.id === '12').days, 3);
  assert.match(s.time, /Tue\/Thu 5:00–6:30 PM · Sat 9:00–10:30 AM/);
});

test('removing a record the engine filed: the player, the parent details, the ledger and the Monday queue go — never a Monday player, never a live plan', async () => {
  const REMOVE = require('../lib/remove');
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const db = fakeDb(SETTINGS); wire();
  const session = await paidProgramSession(stripe);
  await CHECKOUT.sessionStatus(stripe, session.id, null, { db, mode: 'test' });
  assert.ok(db._docs.has('players/as-ava-t') && db._docs.has('players/as-ava-t/private/contact') && db._docs.has('enrollments/' + session.id));
  assert.equal(db._docs.get('players/as-ava-t/private/sms').optIn, false, 'the form was not ticked: recorded as no');
  const queued = [...db._docs.keys()].filter((k) => k.startsWith('outbox/')); assert.equal(queued.length, 1);
  const sub = stripe._db.subscriptions[0];
  // the plan is live in this Stripe mode: a real family — refused until it is cancelled
  await assert.rejects(REMOVE.removeRecord(db, stripe, 'as-ava-t'), (e) => e.status === 409 && e.code === 'plan');
  sub.status = 'canceled';
  const out = await REMOVE.removeRecord(db, stripe, 'as-ava-t');
  assert.deepEqual(out, { player: 'as-ava-t', name: 'Ava Torres', private: 2, enrollments: 1, outbox: 1 });   // the contact card and the texting consent
  assert.ok(!db._docs.has('players/as-ava-t') && !db._docs.has('players/as-ava-t/private/contact') && !db._docs.has(queued[0]));
  const tomb = db._docs.get('enrollments/' + session.id);
  assert.equal(tomb.removed, true); assert.equal(tomb.done, true); assert.equal(tomb.player, null); assert.equal(tomb.playerName, ''); assert.equal(tomb.parentName, ''); assert.equal(tomb.session, session.id);
  assert.equal(db._docs.has('settings/notify'), true, 'nothing else is touched');
  // the nightly sweep meets the same paid checkout again: the tombstone says done — nothing is filed, nobody is told
  const sent = wire();
  const again = await ROSTER.record(db, stripe, session, sub, { mode: 'test' });
  assert.equal(again.fresh, false); assert.equal(again.removed, true);
  assert.ok(!db._docs.has('players/as-ava-t')); assert.equal(sent.length, 0, 'no Slack, no text');
  // and the sweep itself skips a cancelled plan's checkout outright
  stripe._db.sessions[stripe._db.sessions.length - 1].mode = 'subscription'; stripe._db.sessions[stripe._db.sessions.length - 1].subscription = sub;
  const swept = await JOBS.convertPaidEnrollments(stripe, '2026-10-21', null, { db, mode: 'test' });
  assert.equal(swept.recorded.length, 0); assert.ok(!db._docs.has('players/as-ava-t'));
  // a sandbox record while the engine runs live: Stripe does not know the plan, so there is nothing to check — it goes
  db._docs.set('players/as-bo-t', { name: 'Bo Tester', source: 'enroll', enroll: { subscription: 'sub_from_the_sandbox' } });
  assert.deepEqual(await REMOVE.removeRecord(db, stripe, 'as-bo-t'), { player: 'as-bo-t', name: 'Bo Tester', private: 0, enrollments: 0, outbox: 0 });
  // never a record from Monday or the Coach Portal, never a bad id
  db._docs.set('players/as-cy-m', { name: 'Cy Monday', source: 'monday' });
  await assert.rejects(REMOVE.removeRecord(db, stripe, 'as-cy-m'), (e) => e.status === 409 && e.code === 'source' && /Coach Portal/.test(e.message));
  assert.ok(db._docs.has('players/as-cy-m'));
  await assert.rejects(REMOVE.removeRecord(db, stripe, 'nobody'), (e) => e.status === 404);
  await assert.rejects(REMOVE.removeRecord(db, stripe, '../x'), (e) => e.status === 400);
});

test('F-107 Spring semester in one payment: days are asked, the whole price before Jan 4, days left after, sibling discount on the second child, and the player gets a plan with no monthly charge that ends May 28', async () => {
  const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
  const db = fakeDb(SETTINGS); wire();
  const who = { first: 'Mia', last: 'Torres', dob: '2018-01-01' };
  await assert.rejects(CHECKOUT.createOneTimeSession(stripe, Object.assign({}, family, { player: who, items: [{ lookup: 'u8_spring27_3d' }], days: ['Mon'], _today: '2026-12-17' })), /Pick 3 training days/);
  const out = await CHECKOUT.createOneTimeSession(stripe, Object.assign({}, family, { player: who, items: [{ lookup: 'u8_spring27_3d' }], days: ['Fri', 'Mon', 'Wed'], _today: '2026-12-17', idempotency: 's1' }));
  assert.equal(out.quote.dueCents, 219500); assert.match(out.quote.lines[0].label, /U8 · Spring semester · 3 days a week · Jan 4 – May 28, 2027/);
  const s = stripe._db.sessions[stripe._db.sessions.length - 1];
  assert.equal(s.metadata.days, 'Mon,Wed,Fri'); assert.equal(s.metadata.semester, 'spring27'); assert.equal(s.metadata.start, '2027-01-04'); assert.equal(s.discounts, undefined);
  Object.assign(s, { status: 'complete', payment_status: 'paid', amount_total: 219500, customer: stripe._db.customers[0], payment_intent: { id: 'pi_s1', payment_method: 'pm_1' }, customer_details: { email: 'jane.torres@example.com' } });
  const rec = await ROSTER.record(db, stripe, s, null, { mode: 'test' });
  const p = db._docs.get('players/' + rec.player);
  assert.equal(p.enroll.kind, 'semester'); assert.deepEqual(p.enroll.days, ['Mon', 'Wed', 'Fri']); assert.equal(p.enroll.endsOn, '2027-05-28'); assert.equal(p.enroll.subscription, null); assert.equal(p.enroll.plan, '3'); assert.equal(p.enroll.program, 'u10path');
  // joining late: Feb 1 leaves 117 of 145 days; with a sibling 10% comes off that
  const q = CHECKOUT.semesterQuote(317500, '2027-02-01', 10);
  assert.equal(q.left, 117); assert.equal(q.total, 145); assert.equal(q.proCents, Math.round(317500 * 117 / 145)); assert.equal(q.dueCents, Math.round(q.proCents * 0.9));
  const late = await CHECKOUT.createOneTimeSession(stripe, Object.assign({}, family, { player: { first: 'Leo', last: 'Torres', dob: '2015-01-01' }, items: [{ lookup: 'afterschool_spring27_5d' }], _today: '2027-02-01', idempotency: 's2' }));
  const s2 = stripe._db.sessions[stripe._db.sessions.length - 1];
  assert.equal(s2.metadata.days, 'Mon,Tue,Wed,Thu,Fri'); assert.equal(s2.metadata.start, '2027-02-01'); assert.equal(s2.discounts.length, 1);
  assert.equal(late.quote.dueCents, Math.round(689500 * 117 / 145)); assert.equal(stripe._db.coupons[stripe._db.coupons.length - 1].amount_off, 689500 - late.quote.dueCents);
  await assert.rejects(CHECKOUT.createOneTimeSession(stripe, Object.assign({}, family, { player: who, items: [{ lookup: 'u8_spring27_2d' }, { lookup: 'u10path_fall26_dropin' }], days: ['Mon', 'Wed'] })), /paid on its own/);
});

test('F-35: an enrollment sends the academy\'s own e-mail: child, program, days, first day, coach, next charge, how to cancel; no mailbox set up changes nothing', async () => {
  const MAIL = require('../lib/mail'); const out = [];
  MAIL._useTransport(() => ({ sendMail: async (m) => { out.push(m); } }));
  try {
    const stripe = fakeStripe({ prices: PRICES, products: PRODUCTS });
    const db = fakeDb(Object.assign({ 'players/as-ava-t': { name: 'Ava Torres', shortName: 'Ava T.', group: 'as', coach: 'Eric', status: 'active' }, 'settings/mail': { user: 'info@example.test', pass: 'x' } }, SETTINGS));
    wire();
    const session = await paidProgramSession(stripe);
    const rec = await ROSTER.record(db, stripe, session, await CHECKOUT.ensureEnrollment(stripe, session), { mode: 'test' });
    assert.equal(rec.told.mail, true); assert.equal(out.length, 1);
    const m = out[0]; assert.match(m.to, /jane\.torres@example\.com/i); assert.match(m.subject, /^ProWorld Academy: Ava is enrolled: Afterschool/);
    for (const re of [/Hello Jane,/, /Ava is enrolled at ProWorld Academy\./, /Program: Afterschool · /, /Days: /, /First day: /, /Coach: Coach Eric/, /Paid today: \$/, /Next charge: /, /To cancel: in your account, under Billing, any time before the 1st/, /Individually built\. Fully connected\./]) assert.match(m.text, re);
    assert.ok(!/undefined|null/.test(m.text));
    // no mailbox: the enrollment is filed all the same
    const db2 = fakeDb(Object.assign({}, SETTINGS)); const st2 = fakeStripe({ prices: PRICES, products: PRODUCTS }); const s2 = await paidProgramSession(st2);
    const rec2 = await ROSTER.record(db2, st2, s2, await CHECKOUT.ensureEnrollment(st2, s2), { mode: 'test' }); assert.equal(rec2.told.mail, false); assert.ok(rec2.player);
  } finally { MAIL._useTransport(null); }
});

test('F-24 emergency contact and note from the enrollment form: optional, kept under the payment id until the enrollment is recorded, then on the player\'s private details; nothing empty is kept', async () => {
  const CARE = require('../lib/care'); const { fakeDb } = require('./fake-db'); const db = fakeDb({});
  assert.equal(CARE.clean({ name: ' ', phone: '', notes: '' }), null);
  assert.equal(await CARE.stash(db, 'cs_test_1', { name: '', phone: '', notes: '' }), false);
  assert.equal(await CARE.stash(db, 'cs_test_1', { name: 'Ana Example', phone: '(561) 555-0100', notes: 'Peanut allergy.' }), true);
  assert.ok(db._docs.get('enrollCare/cs_test_1'));
  assert.equal(await CARE.claim(db, 'cs_other', 'p1'), false);
  assert.equal(await CARE.claim(db, 'cs_test_1', 'p1'), true);
  const kept = db._docs.get('players/p1/private/care'); assert.equal(kept.emergencyName, 'Ana Example'); assert.equal(kept.notes, 'Peanut allergy.'); assert.equal(kept.source, 'enrollment');
  assert.equal(db._docs.get('enrollCare/cs_test_1'), undefined, 'the waiting copy is removed');
});

test('F-24: a parent reads and changes the emergency contact and the note; an empty form clears it', async () => {
  const CARE = require('../lib/care'); const { fakeDb } = require('./fake-db'); const db = fakeDb({});
  assert.deepEqual(await CARE.read(db, 'p9'), { name: '', phone: '', notes: '' });
  await CARE.save(db, 'p9', { name: 'Ana Example', phone: '555 0100', notes: 'Peanut allergy.' });
  assert.deepEqual(await CARE.read(db, 'p9'), { name: 'Ana Example', phone: '555 0100', notes: 'Peanut allergy.' });
  assert.equal(db._docs.get('players/p9/private/care').source, 'family');
  await CARE.save(db, 'p9', {});
  assert.deepEqual(await CARE.read(db, 'p9'), { name: '', phone: '', notes: '' });
});

test('mail: the line to the mail server is kept between e-mails, and a stale one is replaced once', async () => {
  const MAIL = require('../lib/mail'); const { fakeDb } = require('./fake-db');
  const db = fakeDb({ 'settings/mail': { user: 'desk@example.com', pass: 'abcd efgh' } });
  let made = 0, sent = 0, failNext = false;
  MAIL._useTransport(() => { made++; return { sendMail: async () => { if (failNext) { failNext = false; throw new Error('stale'); } sent++; }, close() {} }; });
  await MAIL.send(db, { to: 'a@example.com', subject: 's', text: 't' }); await MAIL.send(db, { to: 'b@example.com', subject: 's', text: 't' });
  assert.equal(made, 1, 'one line for two e-mails'); assert.equal(sent, 2);
  failNext = true; await MAIL.send(db, { to: 'c@example.com', subject: 's', text: 't' });
  assert.equal(made, 2, 'a stale line is replaced'); assert.equal(sent, 3, 'and the e-mail still goes');
  MAIL._useTransport(() => ({ sendMail: async () => { throw new Error('down'); }, close() {} }));
  await assert.rejects(() => MAIL.send(db, { to: 'd@example.com', subject: 's', text: 't' }), /could not be sent/);
  MAIL._useTransport(null);
});
