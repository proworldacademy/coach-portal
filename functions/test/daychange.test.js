const test = require('node:test'); const assert = require('node:assert/strict');
const DC = require('../lib/daychange'); const CAT = require('../lib/catalog'); const { fakeDb } = require('./fake-db');
const prog = CAT.program('afterschool'); const T = DC.table(prog); const P2 = T.find((x) => x.days === 2), P3 = T.find((x) => x.days === 3);
function fakeStripe(sub) {
  const prices = {}; for (const pl of prog.plans) prices[pl.lookup] = { id: 'price_' + pl.id, lookup_key: pl.lookup, type: 'recurring', recurring: { interval: 'month', interval_count: 1 }, unit_amount: pl.monthly * 100, product: prog.product };
  const calls = [];
  return { calls, sub, prices: { list: async ({ lookup_keys }) => ({ data: lookup_keys.map((k) => prices[k]).filter(Boolean) }) },
    subscriptions: { retrieve: async () => sub, update: async (id, patch) => { calls.push(patch); if (patch.items) sub.items.data[0].price = { id: patch.items[0].price }; if (patch.metadata) Object.assign(sub.metadata, patch.metadata); return sub; } } };
}
const mkSub = () => ({ id: 'sub_1', status: 'active', metadata: { days: 'Mon,Wed', plan: P2.id }, items: { data: [{ id: 'si_1', price: { id: 'price_' + P2.id } }] } });
const kid = () => ({ id: 'p1', name: 'Kid One', group: 'as', enroll: { kind: 'monthly', program: 'afterschool', plan: P2.id, days: ['Mon', 'Wed'], subscription: 'sub_1', monthly: P2.monthly } });
const who = { email: 'parent@example.com' };

test('R-059: the sheet shows the days with room, the prices and the start on the next 1st', async () => {
  const db = fakeDb({ 'players/p1': kid(), 'players/p2': { group: 'as', status: 'active', enroll: { days: ['Tue'] } }, 'players/p3': { group: 'as', status: 'active', enroll: { days: ['Tue', 'Thu'] } } });
  const o = await DC.options(db, kid(), '2026-12-18', { capacityOf: async () => 2 });
  assert.equal(o.can, true); assert.equal(o.from, '2027-01-01'); assert.deepEqual(o.now, { days: ['Mon', 'Wed'], monthly: P2.monthly });
  assert.deepEqual(o.days.find((d) => d.day === 'Tue'), { day: 'Tue', mine: false, left: 0, full: true });
  assert.deepEqual(o.days.find((d) => d.day === 'Thu'), { day: 'Thu', mine: false, left: 1, full: false });
  assert.equal((await DC.options(db, { id: 'x', enroll: { kind: 'monthly', program: 'afterschool', plan: 'custom', subscription: 's' } }, '2026-12-18', {})).can, false, 'a custom plan keeps the request to Admin');
});

test('R-059: same number of days: no price change, the days wait for the 1st, then the daily job makes them the plan', async () => {
  const db = fakeDb({ 'players/p1': kid() }); const sub = mkSub(); const st = fakeStripe(sub); const told = [];
  const out = await DC.change(st, db, who, kid(), { days: ['thu', 'Tue'] }, '2026-12-18', { tellFamily: async (t, x) => told.push(x), tellDesk: async (x) => told.push(x) });
  assert.deepEqual(out, { ok: true, days: ['Tue', 'Thu'], monthly: P2.monthly, from: '2027-01-01', was: P2.monthly });
  assert.equal(st.calls.some((c) => c.items), false, 'the price is not touched'); assert.equal(sub.metadata.days, 'Mon,Wed'); assert.equal(sub.metadata.days_next, 'Tue,Thu');
  assert.match(told[0], /The price stays/); assert.equal(told.length, 2);
  assert.equal((await DC.tick(st, db, '2026-12-31', null)).done, 0, 'not before its day');
  assert.equal((await DC.tick(st, db, '2027-01-01', null)).done, 1);
  assert.equal(sub.metadata.days, 'Tue,Thu'); assert.equal(sub.metadata.days_next, '');
  assert.deepEqual((await db.doc('players/p1').get()).data().enroll.days, ['Tue', 'Thu']);
  assert.equal((await DC.tick(st, db, '2027-01-02', null)).done, 0, 'once');
});

test('R-059: more days: the price is swapped at once with no proration; a full day is refused; picking the old days takes it back', async () => {
  const db = fakeDb({ 'players/p1': kid(), 'players/p2': { group: 'as', status: 'active', enroll: { days: ['Fri'] } } }); const sub = mkSub(); const st = fakeStripe(sub);
  await assert.rejects(() => DC.change(st, db, who, kid(), { days: ['Mon', 'Wed', 'Fri'] }, '2026-12-18', { capacityOf: async () => 1 }), /Fri is full/);
  await assert.rejects(() => DC.change(st, db, who, kid(), { days: ['Mon', 'Wed'] }, '2026-12-18', {}), /already trains/);
  await assert.rejects(() => DC.change(st, db, who, kid(), { days: ['Mon', 'Tue', 'Wed', 'Thu'] }, '2026-12-18', {}), /no plan with 4 days/);
  assert.equal(st.calls.length, 0, 'a refusal changes nothing');
  const out = await DC.change(st, db, who, kid(), { days: ['Mon', 'Wed', 'Thu'] }, '2026-12-18', {});
  assert.equal(out.monthly, P3.monthly); assert.equal(out.was, P2.monthly);
  assert.deepEqual(st.calls[0], { items: [{ id: 'si_1', price: 'price_' + P3.id }], proration_behavior: 'none' });
  assert.equal(sub.metadata.plan, P2.id, 'the plan record waits for the 1st'); assert.equal(sub.metadata.plan_next, P3.id);
  const back = await DC.change(st, db, who, kid(), { days: ['Mon', 'Wed'] }, '2026-12-20', {});
  assert.equal(back.back, true); assert.equal(sub.items.data[0].price.id, 'price_' + P2.id); assert.equal(sub.metadata.days_next, '');
  assert.equal((await DC.tick(st, db, '2027-01-01', null)).done, 0, 'a change taken back never lands');
});

test('R-059: a plan that is past due, ending or on hold is not changed here', async () => {
  const db = fakeDb({ 'players/p1': kid() });
  for (const patch of [{ status: 'past_due' }, { cancel_at_period_end: true }, { metadata: { hold: '2027-01' } }]) { const sub = Object.assign(mkSub(), patch); const st = fakeStripe(sub); await assert.rejects(() => DC.change(st, db, who, kid(), { days: ['Tue', 'Thu'] }, '2026-12-18', {}), (e) => e.status === 409); assert.equal(st.calls.length, 0); }
});

/* Antonio, Dec 22, 2026: "if there's any change to the program, they go to the new prices"; a change taken back is no change */
const OLD = P2.monthly - 100;
const oldFamily = () => { const sub = mkSub(); sub.items.data[0].price = { id: 'price_old', lookup_key: null, metadata: { pw_plan: 'x' }, unit_amount: OLD * 100 }; const k = kid(); k.enroll.monthly = OLD; return { sub, k }; };
test('a family on an older price: more days go to the new price, the text names its own old price; taken back, it has its old price again', async () => {
  const { sub, k } = oldFamily(); const db = fakeDb({ 'players/p1': k }); const st = fakeStripe(sub); const told = [];
  assert.equal((await DC.options(db, k, '2026-12-22', {})).now.monthly, OLD, 'the sheet shows what the family pays now');
  const out = await DC.change(st, db, who, k, { days: ['Mon', 'Wed', 'Thu'] }, '2026-12-22', { tellFamily: async (t, x) => told.push(x) });
  assert.deepEqual([out.was, out.monthly], [OLD, P3.monthly]); assert.equal(sub.items.data[0].price.id, 'price_' + P3.id);
  assert.ok(told[0].includes(`from $${OLD} to $${P3.monthly} a month`));
  await DC.change(st, db, who, k, { days: ['Tue', 'Wed', 'Thu'] }, '2026-12-22', {});                     // a second change while the first waits keeps the first old price on record
  assert.equal((await DC.options(db, k, '2026-12-22', {})).now.monthly, OLD);
  const back = await DC.change(st, db, who, k, { days: ['Mon', 'Wed'] }, '2026-12-23', {});
  assert.deepEqual([back.back, back.monthly], [true, OLD]); assert.equal(sub.items.data[0].price.id, 'price_old');
});
test('a family on an older price: only the weekdays change, it still goes to the new price', async () => {
  const { sub, k } = oldFamily(); const db = fakeDb({ 'players/p1': k }); const st = fakeStripe(sub);
  const out = await DC.change(st, db, who, k, { days: ['Tue', 'Thu'] }, '2026-12-22', {});
  assert.deepEqual([out.was, out.monthly], [OLD, P2.monthly]); assert.equal(sub.items.data[0].price.id, 'price_' + P2.id);
  await DC.tick(st, db, '2027-01-01', null); assert.equal((await db.doc('players/p1').get()).data().enroll.monthly, P2.monthly);
});
test('the change cannot be saved: the family is back on its own older price', async () => {
  const { sub, k } = oldFamily(); const db = fakeDb({ 'players/p1': k }); const st = fakeStripe(sub); const up = st.subscriptions.update;
  st.subscriptions.update = async (id, patch) => { if (patch.metadata) throw new Error('down'); return up(id, patch); };
  await assert.rejects(() => DC.change(st, db, who, k, { days: ['Tue', 'Thu'] }, '2026-12-22', {}), /Nothing changed/);
  assert.equal(sub.items.data[0].price.id, 'price_old');
});
