/* R-013 step 1: the register of named discounts. Every line has a name, a value and an end date; only an owner approves or
   ends one; nothing is deleted; and nothing in the register touches Stripe. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { fakeDb } = require('./fake-db');
const D = require('../lib/discounts');

const desk = { email: 'd@x.test', name: 'Dee Desk', role: 'desk' };
const o1 = { email: 'o1@x.test', name: 'Owner One', owner: true, admin: true };
const o2 = { email: 'o2@x.test', name: 'Owner Two', owner: true, admin: true };
const coach = { email: 'c@x.test', name: 'Cal Coach' };
const TODAY = '2026-12-18';
const seed = () => fakeDb({ 'players/a': { name: 'Ana A', status: 'active' }, 'players/b': { name: 'Ben B', status: 'active' } });
const good = { player: 'a', name: 'Staff family', kind: 'percent', value: 50, ends: '2027-05-28' };

test('a line needs a name, a kind, a value and an end date that is not past', () => {
  assert.throws(() => D.readBody(Object.assign({}, good, { name: ' ' }), TODAY), (e) => e.code === 'name');
  assert.throws(() => D.readBody(Object.assign({}, good, { kind: 'free' }), TODAY), (e) => e.code === 'kind');
  assert.throws(() => D.readBody(Object.assign({}, good, { value: 0 }), TODAY), (e) => e.code === 'value');
  assert.throws(() => D.readBody(Object.assign({}, good, { value: 'abc' }), TODAY), (e) => e.code === 'value');
  assert.throws(() => D.readBody(Object.assign({}, good, { value: 120 }), TODAY), (e) => e.code === 'value');
  assert.throws(() => D.readBody(Object.assign({}, good, { ends: '' }), TODAY), (e) => e.code === 'ends');
  assert.throws(() => D.readBody(Object.assign({}, good, { ends: '2027-02-31' }), TODAY), (e) => e.code === 'ends');
  assert.throws(() => D.readBody(Object.assign({}, good, { ends: '2026-12-01' }), TODAY), (e) => e.code === 'ends');
  assert.deepEqual(D.readBody(good, TODAY), { name: 'Staff family', kind: 'percent', value: 50, ends: '2027-05-28', note: '' });
});

test('the words of a line', () => {
  assert.equal(D.wordsOf({ name: 'Staff family', kind: 'percent', value: 50 }), 'Staff family: 50% off');
  assert.equal(D.wordsOf({ name: 'Early family', kind: 'amount', value: 145 }), 'Early family: $145 off each month');
  assert.equal(D.wordsOf({ name: '2026 price kept', kind: 'price', value: 850 }), '2026 price kept: $850 a month');
  assert.equal(D.wordsOf({ name: 'x', kind: 'other', value: 1 }), '');
});

test('the desk writes it down and it waits; either owner approves; a coach cannot', async () => {
  const db = seed();
  const out = await D.add(db, desk, good, TODAY, 1);
  assert.equal(out.status, 'needs_approval'); assert.equal(out.words, 'Staff family: 50% off');
  await assert.rejects(D.decide(db, desk, { id: out.id }), (e) => e.code === 'owner');
  await assert.rejects(D.add(db, coach, good, TODAY), (e) => e.code === 'staff');
  await assert.rejects(D.add(db, desk, Object.assign({}, good, { player: 'nobody' }), TODAY), (e) => e.code === 'player');
  assert.equal((await D.decide(db, o2, { id: out.id }, 2)).status, 'approved');
  const d = db._docs.get('discounts/' + out.id);
  assert.equal(d.askedByName, 'Dee Desk'); assert.equal(d.decidedByName, 'Owner Two'); assert.equal(d.playerName, 'Ana A');
});

test('an owner who writes it approves it in the same step; an owner can decline', async () => {
  const db = seed();
  const a = await D.add(db, o1, good, TODAY, 1); assert.equal(a.status, 'approved');
  assert.equal(db._docs.get('discounts/' + a.id).decidedByName, 'Owner One');
  const b = await D.add(db, desk, Object.assign({}, good, { player: 'b' }), TODAY, 2);
  assert.equal((await D.decide(db, o1, { id: b.id, ok: false }, 3)).status, 'declined');
});

test('only an owner ends a line; it stays in the register with who and why; an ended line is not approved again', async () => {
  const db = seed(); const a = await D.add(db, o1, good, TODAY, 1);
  await assert.rejects(D.end(db, desk, { id: a.id }), (e) => e.code === 'owner');
  assert.equal((await D.end(db, o2, { id: a.id, note: 'moved to the list price' }, 5)).status, 'ended');
  const d = db._docs.get('discounts/' + a.id);
  assert.ok(d, 'the line is kept'); assert.equal(d.endedByName, 'Owner Two'); assert.equal(d.endedNote, 'moved to the list price'); assert.equal(d.name, 'Staff family');
  await assert.rejects(D.decide(db, o1, { id: a.id }), (e) => e.code === 'ended');
  await assert.rejects(D.end(db, o1, { id: 'nothing' }), (e) => e.code === 'discount');
  assert.ok(!db._writes.some((w) => w.delete), 'nothing is deleted');
});

test('where a line stands: waiting, running, ending soon, expired, ended', () => {
  assert.equal(D.stateOf({ status: 'needs_approval', ends: '2027-05-28' }, TODAY), 'waiting');
  assert.equal(D.stateOf({ status: 'approved', ends: '2027-05-28' }, TODAY), 'running');
  assert.equal(D.stateOf({ status: 'approved', ends: '2027-01-17' }, TODAY), 'ending_soon');
  assert.equal(D.stateOf({ status: 'approved', ends: '2027-01-18' }, TODAY), 'running');
  assert.equal(D.stateOf({ status: 'approved', ends: TODAY }, TODAY), 'ending_soon');
  assert.equal(D.stateOf({ status: 'approved', ends: '2026-12-17' }, TODAY), 'expired');
  assert.equal(D.stateOf({ status: 'ended', ends: '2027-05-28' }, TODAY), 'ended');
  assert.equal(D.stateOf({ status: 'declined', ends: '2027-05-28' }, TODAY), 'declined');
});

test('the register: waiting first, then the soonest end; counts; one player on request', async () => {
  const db = seed();
  await D.add(db, o1, Object.assign({}, good, { ends: '2027-05-28' }), TODAY, 1);
  await D.add(db, o1, { player: 'b', name: 'Early family', kind: 'amount', value: 145, ends: '2027-01-05' }, TODAY, 2);
  await D.add(db, desk, { player: 'b', name: '2026 price kept', kind: 'price', value: 850, ends: '2027-03-31' }, TODAY, 3);
  const out = await D.list(db, TODAY);
  assert.deepEqual(out.lines.map((x) => [x.name, x.words, x.state]), [
    ['Ben B', '2026 price kept: $850 a month', 'waiting'],
    ['Ben B', 'Early family: $145 off each month', 'ending_soon'],
    ['Ana A', 'Staff family: 50% off', 'running']]);
  assert.equal(out.lines[1].daysLeft, 18); assert.equal(out.lines[2].approvedBy, 'Owner One'); assert.equal(out.lines[0].approvedBy, '');
  assert.deepEqual([out.counts.waiting, out.counts.ending_soon, out.counts.running], [1, 1, 1]);
  assert.equal((await D.list(db, TODAY, 'a')).lines.length, 1);
});

test('the register is a record only: it never touches Stripe; the routes are closed to a coach', () => {
  const lib = fs.readFileSync(path.join(__dirname, '..', 'lib', 'discounts.js'), 'utf8');
  const code = lib.slice(lib.indexOf('*/'));
  for (const s of ['stripe.', 'coupons', 'subscriptions', 'invoices', 'paymentIntents']) assert.ok(!code.includes(s), s);
  const idx = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const at = idx.indexOf("route === 'GET /admin/discounts'"); assert.ok(at > 0);
  const block = idx.slice(at, at + 900);
  assert.ok(block.includes("if (!(who.owner || who.admin || who.billing || who.role === 'desk')) throw S.err(403"));
  for (const r of ['POST /admin/discounts/add', 'POST /admin/discounts/decide', 'POST /admin/discounts/end']) assert.ok(block.includes(r), r);
});

/* R-013 step 2: what a line would read on the invoice. A preview only: the test above still proves nothing touches Stripe. */
test('charges on the 1st that a discount covers: after today, on or before its last day', () => {
  assert.deepEqual(D.chargesLeft('2026-12-18', '2027-05-28'), { n: 5, first: '2027-01-01', last: '2027-05-01' });
  assert.deepEqual(D.chargesLeft('2026-12-18', '2027-01-01'), { n: 1, first: '2027-01-01', last: '2027-01-01' });
  assert.equal(D.chargesLeft('2026-12-18', '2026-12-31').n, 0);
  assert.equal(D.chargesLeft('2027-01-01', '2027-01-31').n, 0, 'the charge of today is already made');
  assert.equal(D.chargesLeft('2026-12-18', '2026-12-01').n, 0);
});

test('the invoice preview: percent, dollars off, a set price; and the cases that are not ready', () => {
  const pc = D.invoiceLine({ name: 'Staff family', kind: 'percent', value: 50, ends: '2027-05-28' }, 1200, TODAY);
  assert.equal(pc.ok, true); assert.equal(pc.off, 600); assert.equal(pc.pays, 600); assert.equal(pc.charges, 5);
  assert.equal(pc.text, 'Staff family, $600 off. Pays $600 a month instead of $1200, for 5 charges (Jan 1 to May 1).');
  const am = D.invoiceLine({ name: 'Early family', kind: 'amount', value: 145, ends: '2027-01-05' }, 995, TODAY);
  assert.equal(am.pays, 850); assert.match(am.text, /for 1 charge \(Jan 1\)\.$/);
  const pr = D.invoiceLine({ name: '2026 price kept', kind: 'price', value: 850, ends: '2027-03-31' }, 995, TODAY);
  assert.equal(pr.off, 145); assert.equal(pr.pays, 850); assert.equal(pr.charges, 3);
  const odd = D.invoiceLine({ name: 'Third', kind: 'percent', value: 33, ends: '2027-03-31' }, 995, TODAY);
  assert.equal(odd.off, 328.35); assert.equal(odd.pays, 666.65);
  assert.match(D.invoiceLine({ name: 'x', kind: 'price', value: 995, ends: '2027-03-31' }, 995, TODAY).text, /not below the plan's \$995 a month/);
  assert.match(D.invoiceLine({ name: 'x', kind: 'amount', value: 2000, ends: '2027-03-31' }, 995, TODAY).text, /Free, guest or tryout/);
  assert.match(D.invoiceLine({ name: 'x', kind: 'percent', value: 100, ends: '2027-03-31' }, 995, TODAY).text, /Free, guest or tryout/);
  assert.match(D.invoiceLine({ name: 'x', kind: 'percent', value: 10, ends: '2026-12-31' }, 995, TODAY).text, /No charge on the 1st is left/);
  assert.match(D.invoiceLine({ name: 'x', kind: 'percent', value: 10, ends: '2027-03-31' }, 0, TODAY).text, /No monthly plan in the app yet/);
  for (const x of [pc, am, pr, odd]) assert.ok(!/charged|will be/i.test(x.text), 'a preview never says a charge was changed');
});

test('the register shows the preview on waiting and running lines, from the price on the player\'s own plan', async () => {
  const db = fakeDb({ 'players/a': { name: 'Ana A', enroll: { subscription: 'sub_1', monthly: 1200 } }, 'players/b': { name: 'Ben B' }, 'players/c': { name: 'Cy C', enroll: { monthly: 995 } } });
  await D.add(db, o1, good, TODAY, 1);
  await D.add(db, desk, { player: 'b', name: 'Early family', kind: 'amount', value: 145, ends: '2027-03-31' }, TODAY, 2);
  const gone = await D.add(db, o1, { player: 'a', name: 'Old one', kind: 'percent', value: 10, ends: '2027-03-31' }, TODAY, 3);
  await D.end(db, o1, { id: gone.id }, 4);
  await D.add(db, o1, { player: 'c', name: 'Paid elsewhere', kind: 'percent', value: 10, ends: '2027-03-31' }, TODAY, 5);
  const by = {}; (await D.list(db, TODAY)).lines.forEach((x) => { by[x.discount] = x; });
  assert.equal(by['Staff family'].invoice.ok, true); assert.equal(by['Staff family'].invoice.pays, 600);
  assert.equal(by['Early family'].invoice.ok, false); assert.match(by['Early family'].invoice.text, /No monthly plan in the app yet/);
  assert.equal(by['Paid elsewhere'].invoice.ok, false, 'a price with no plan running in the app is not a plan');
  assert.equal(by['Old one'].invoice, null, 'an ended line has no preview');
});
