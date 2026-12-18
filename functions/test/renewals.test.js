const test = require('node:test'); const assert = require('node:assert/strict');
const R = require('../lib/renewals');
const sub = (o) => Object.assign({ id: 'sub_' + (o.player || 'x'), status: 'active', hold: false, paused: false, cancelAtPeriodEnd: false, test: false, program: 'Afterschool', plan: '2 Days per week', next: { date: '2027-01-01', cents: 69500 }, customer: { name: 'Ana Example', email: 'Ana@Example.com' } }, o);

test('R-022: the renewal list says what will be charged, what will not, and why', () => {
  const subs = [sub({ player: 'Leo Example' }), sub({ player: 'Mia Example', hold: true }), sub({ player: 'Sam Example', cancelAtPeriodEnd: true, next: null }),
    sub({ player: 'Zoe Example', status: 'past_due', customer: { name: 'Ben Example', email: 'ben@example.com' } }), sub({ player: 'Pau Example', paused: true }), sub({ player: 'Tester', test: true, next: { date: '2026-12-20', cents: 300 } }), sub({ player: 'Old', status: 'canceled' })];
  const reqs = [{ id: 'r1', email: 'ana@example.com', playerName: 'Leo Example', kind: 'pause', text: 'Away in January', state: 'open' }, { id: 'r2', email: 'ana@example.com', playerName: 'Leo Example', kind: 'cancel', state: 'done' }, { id: 'r3', email: 'ben@example.com', playerName: 'Zoe Example', kind: 'admin', state: 'open' }];
  const o = R.list(subs, reqs, '2026-12-18');
  assert.equal(o.rows.length, 5, 'no test plan, no canceled plan');
  const by = Object.fromEntries(o.rows.map((r) => [r.player.split(' ')[0], r]));
  assert.equal(by.Leo.state, 'charges'); assert.equal(by.Leo.cents, 69500); assert.equal(by.Leo.requests.length, 1); assert.equal(by.Leo.requests[0].kind, 'pause');
  assert.equal(by.Mia.state, 'hold'); assert.equal(by.Mia.cents, 0); assert.equal(by.Mia.would, 69500);
  assert.equal(by.Sam.state, 'ending'); assert.equal(by.Zoe.state, 'unpaid'); assert.equal(by.Zoe.requests.length, 0, 'a plain message to Admin is not a plan request'); assert.equal(by.Pau.state, 'paused');
  assert.deepEqual(o.counts, { charges: 1, waiting: 0, hold: 1, paused: 1, ending: 1, unpaid: 1, withRequest: 1 });
  const w = R.list([sub({ player: 'Leo Example', paused: true, renewalWait: '2027-01-01' }), sub({ player: 'Mia Example', renewalApproved: '2027-01-01' })], [], '2027-01-02');
  assert.equal(w.rows[0].state, 'waiting'); assert.equal(w.rows[0].late, true); assert.equal(w.rows[0].cents, 0); assert.equal(w.waitingTotal, 69500); assert.equal(w.rows[1].approved, true); assert.equal(w.rows[1].state, 'charges');
  assert.equal(o.total, 69500); assert.equal(o.totalText, '$695'); assert.deepEqual(o.next, { date: '2027-01-01', count: 1, cents: 69500 });
  assert.equal(R.list(subs, reqs, '2026-12-18', { tests: true }).rows.length, 6);
});

/* ---- the approval step ---- */
const { fakeDb } = require('./fake-db'); const CAL = require('../lib/calendar'); const CAT = require('../lib/catalog');
const realKey = CAT.PROGRAMS.find((p) => !p.hidden && p.plans && p.plans[0] && p.plans[0].lookup).plans[0].lookup;
const testKey = CAT.PROGRAMS.find((p) => p.hidden).plans[0].lookup;
function fakeStripe(subs, drafts) {
  const calls = []; const byId = Object.fromEntries(subs.map((s) => [s.id, s]));
  const iter = (arr) => ({ async *[Symbol.asyncIterator]() { for (const x of arr) yield x; } });
  return { calls, byId,
    subscriptions: { list: ({ status }) => iter(subs.filter((s) => s.status === status)), retrieve: async (id) => { if (!byId[id]) throw new Error('no such subscription'); return byId[id]; },
      update: async (id, patch) => { calls.push(['update', id, patch]); const s = byId[id]; if ('pause_collection' in patch) s.pause_collection = patch.pause_collection || null; s.metadata = Object.assign({}, s.metadata, patch.metadata || {}); return s; } },
    invoices: { list: ({ subscription, status }) => iter((drafts || []).filter((i) => i.subscription === subscription && i.status === status)),
      finalizeInvoice: async (id) => { calls.push(['finalize', id]); const i = (drafts || []).find((x) => x.id === id); i.status = 'open'; return i; },
      pay: async (id) => { calls.push(['pay', id]); const i = (drafts || []).find((x) => x.id === id); if (i.fail) throw new Error('card declined'); i.status = 'paid'; return { amount_paid: i.amount_due }; } } };
}
const mk = (id, o) => Object.assign({ id, status: 'active', metadata: { player: 'Leo Example' }, pause_collection: null, cancel_at_period_end: false, customer: { name: 'Ana Example', email: 'ana@example.com' },
  items: { data: [{ price: { lookup_key: realKey, unit_amount: 69500 }, current_period_end: CAL.unixET('2027-01-01', 5, 0) }] } }, o || {});
const admin = { email: 'admin@example.com', name: 'Admin' };

test('approval: switched off, nothing is touched', async () => {
  const db = fakeDb({}); const st = fakeStripe([mk('sub_a')]);
  const r = await R.tick(st, db, '2026-12-28'); assert.equal(r.checked, 0); assert.equal(st.calls.length, 0);
  await assert.rejects(() => R.approve(st, db, admin, { all: true }, '2026-12-28'), /switched off/);
});

test('approval: a plan on the list is kept from charging and waits; other plans are left alone', async () => {
  const db = fakeDb({ 'settings/renewals': { on: true } });
  const subs = [mk('sub_a'), mk('sub_far', { items: { data: [{ price: { lookup_key: realKey, unit_amount: 69500 }, current_period_end: CAL.unixET('2027-02-01', 5, 0) }] } }),
    mk('sub_hold', { metadata: { hold: 'true' } }), mk('sub_end', { cancel_at_period_end: true }), mk('sub_break', { pause_collection: { behavior: 'void' } }),
    mk('sub_test', { items: { data: [{ price: { lookup_key: testKey, unit_amount: 300 }, current_period_end: CAL.unixET('2026-12-29', 5, 0) }] } }), mk('sub_other', { items: { data: [{ price: { lookup_key: 'court_membership_x', unit_amount: 5000 }, current_period_end: CAL.unixET('2027-01-01', 5, 0) }] } })];
  const st = fakeStripe(subs);
  const r = await R.tick(st, db, '2026-12-28');
  assert.deepEqual(r.held, ['sub_a']); assert.equal(r.waiting.length, 1); assert.equal(r.waiting[0].date, '2027-01-01'); assert.equal(r.waiting[0].cents, 69500); assert.equal(r.waiting[0].late, false);
  assert.deepEqual(st.byId.sub_a.pause_collection, { behavior: 'keep_as_draft' }); assert.equal(st.byId.sub_a.metadata.renewal_wait, '2027-01-01');
  assert.equal(st.calls.length, 1, 'only the one plan was touched');
  assert.match(R.reminder(r), /1 renewal waits for approval \(\$695, charge date 2027-01-01\)/);
  const again = await R.tick(st, db, '2026-12-29'); assert.equal(again.held.length, 0); assert.equal(again.waiting.length, 1); assert.equal(st.calls.length, 1, 'the second morning changes nothing');
});

test('approval: approved before the date, the pause comes off and the plan charges by itself', async () => {
  const db = fakeDb({ 'settings/renewals': { on: true } }); const st = fakeStripe([mk('sub_a')]);
  await R.tick(st, db, '2026-12-28');
  const out = await R.approve(st, db, admin, { ids: ['sub_a'] }, '2026-12-29');
  assert.deepEqual(out.approved, [{ subscription: 'sub_a', date: '2027-01-01' }]); assert.equal(out.charged.length, 0, 'no draft yet: nothing is charged early');
  assert.equal(st.byId.sub_a.pause_collection, null); assert.equal(st.byId.sub_a.metadata.renewal_wait, ''); assert.equal(st.byId.sub_a.metadata.renewal_approved, '2027-01-01');
  assert.equal(db._docs.get('renewalApprovals/sub_a_2027-01-01').by, 'admin@example.com');
  const r = await R.tick(st, db, '2026-12-30'); assert.equal(r.waiting.length, 0); assert.equal(r.held.length, 0, 'an approved plan is not put back on wait');
});

test('approval: not approved by the date, not charged and reminded; approved late, charged at once', async () => {
  const db = fakeDb({ 'settings/renewals': { on: true } }); const sub = mk('sub_a'); const drafts = []; const st = fakeStripe([sub], drafts);
  await R.tick(st, db, '2026-12-28');
  sub.items.data[0].current_period_end = CAL.unixET('2027-02-01', 5, 0); drafts.push({ id: 'in_jan', subscription: 'sub_a', status: 'draft', amount_due: 69500 });   // the 1st came: Stripe made a draft and charged nothing
  const r = await R.tick(st, db, '2027-01-03'); assert.equal(r.waiting.length, 1); assert.equal(r.waiting[0].date, '2027-01-01'); assert.equal(r.waiting[0].late, true); assert.equal(drafts[0].status, 'draft');
  assert.match(R.reminder(r), /1 is past the charge date and NOT charged/);
  const out = await R.approve(st, db, admin, { all: true }, '2027-01-03');
  assert.deepEqual(out.approved, [{ subscription: 'sub_a', date: '2027-01-01' }]); assert.deepEqual(out.charged, [{ invoice: 'in_jan', cents: 69500 }]); assert.equal(drafts[0].status, 'paid'); assert.equal(sub.pause_collection, null);
});

test('approval: approved in the sheet but the morning job lets it go; a declined card leaves an open invoice', async () => {
  const db = fakeDb({ 'settings/renewals': { on: true } }); const sub = mk('sub_a'); const drafts = [{ id: 'in_jan', subscription: 'sub_a', status: 'draft', amount_due: 69500, fail: true }]; const st = fakeStripe([sub], drafts);
  await R.tick(st, db, '2026-12-28'); await db.doc('renewalApprovals/sub_a_2027-01-01').set({ by: 'x' });
  const r = await R.tick(st, db, '2027-01-02'); assert.deepEqual(r.released, ['sub_a']); assert.equal(r.failed.length, 1); assert.equal(drafts[0].status, 'open', 'the usual retries and late policy take an open invoice');
});

test('approval: the test plans can go through approval alone, without the families', async () => {
  const db = fakeDb({ 'settings/renewals': { tests: true } });
  const st = fakeStripe([mk('sub_real'), mk('sub_test', { items: { data: [{ price: { lookup_key: testKey, unit_amount: 300 }, current_period_end: CAL.unixET('2026-12-29', 5, 0) }] } })]);
  const r = await R.tick(st, db, '2026-12-28'); assert.deepEqual(r.held, ['sub_test']); assert.equal(st.byId.sub_real.pause_collection, null);
  const cfg = await R.setConfig(db, admin, { on: true }); assert.deepEqual(cfg, { on: true, tests: true, listDays: 7 });
});
