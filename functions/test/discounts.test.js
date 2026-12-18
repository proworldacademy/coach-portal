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
