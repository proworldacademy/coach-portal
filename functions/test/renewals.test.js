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
  assert.deepEqual(o.counts, { charges: 1, hold: 1, paused: 1, ending: 1, unpaid: 1, withRequest: 1 });
  assert.equal(o.total, 69500); assert.equal(o.totalText, '$695'); assert.deepEqual(o.next, { date: '2027-01-01', count: 1, cents: 69500 });
  assert.equal(R.list(subs, reqs, '2026-12-18', { tests: true }).rows.length, 6);
});
