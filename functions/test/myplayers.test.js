/* R-028 My players (Antonio, Dec 18, 2026): each coach sees, for their own players, plan, days, sessions left and the parent's
   phone. The unpaid flag is for Admin only: nothing about money leaves this route. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { fakeDb } = require('./fake-db');
const MP = require('../lib/myplayers');

const db = fakeDb({
  'players/a': { name: 'Ana A', status: 'active', coach: 'Kim', enroll: { program: 'afterschool', programName: 'After School', plan: '3', planLabel: '3 days a week', days: ['mon', 'wed', 'fri'], time: '4:00 PM - 6:00 PM', start: '2026-11-01', monthly: 650, price: 650 }, balance: 120, unpaid: true },
  'players/a/private/contact': { guardian: 'Pat A', phone: '+1 (561) 555-0101', email: 'pat@x.test', extra: [{ name: 'Gran', phone: '561-555-0102' }, { name: 'No number', phone: '' }] },
  'players/b': { name: 'Ben B', status: 'active', coach: 'Lee', coach2: 'Kim', purchases: [{ kind: 'pack', sessions: 8, at: Date.parse('2026-12-10T15:00:00Z'), amount: 400 }] },
  'players/c': { name: 'Cy C', status: 'active', coach: 'Lee' },
  'players/c/private/contact': { guardian: 'Chris C', phone: '5615550103' },
  'players/z': { name: 'Zed Z', status: 'finished', coach: 'Kim' },
  'staff/kim@x.test': { name: 'Kim Coach', active: true, coachAs: 'Kim' }
});
const kim = { email: 'kim@x.test', name: 'Kim Coach', keys: ['kim'] };
const opts = { today: '2026-12-16' };

test('a coach gets their own players only (first or second coach), not finished ones', async () => {
  const out = await MP.list(db, kim, opts);
  assert.deepEqual(out.players.map((p) => p.name), ['Ana A', 'Ben B']);
});

test('plan, days, sessions left and the parent to call', async () => {
  const [a, b] = (await MP.list(db, kim, opts)).players;
  assert.equal(a.program, 'Afterschool'); assert.equal(a.plan, '3 days a week'); assert.deepEqual(a.days, ['Mon', 'Wed', 'Fri']);
  assert.equal(typeof a.left, 'number');
  assert.equal(a.parent, 'Pat A'); assert.equal(a.phone, '+15615550101'); assert.deepEqual(a.more, [{ name: 'Gran', phone: '5615550102' }]);
  assert.equal(b.pack.of, 8); assert.equal(b.pack.left, 8); assert.equal(b.phone, '');
});

test('nothing about money, and no e-mail: the unpaid flag is for Admin, not for coaches', async () => {
  const out = await MP.list(db, kim, opts); const txt = JSON.stringify(out);
  for (const k of ['unpaid', 'balance', 'price', 'monthly', 'amount', 'due', 'paid', 'charge', 'invoice', 'email', 'x.test']) assert.ok(!txt.toLowerCase().includes(k), k);
  assert.deepEqual(Object.keys(out.players[0]).sort(), ['bySession', 'coach', 'coach2', 'days', 'id', 'left', 'more', 'name', 'pack', 'parent', 'phone', 'plan', 'program', 'time']);
});

test('another coach does not get the families of Kim; somebody with no players gets an empty list', async () => {
  const lee = (await MP.list(db, { email: 'lee@x.test', name: 'Lee Coach', keys: ['lee'] }, opts)).players;
  assert.deepEqual(lee.map((p) => p.name), ['Ben B', 'Cy C']); assert.ok(!JSON.stringify(lee).includes('Pat A'));
  assert.deepEqual((await MP.list(db, { email: 'n@x.test', name: 'New Coach', keys: ['nobody'] }, opts)).players, []);
  assert.deepEqual((await MP.list(db, { email: 'o@x.test', name: 'Olive Owner', owner: true, admin: true, keys: [] }, opts)).players, []);
  assert.equal(db._writes.length, 0);
});

test('the page: the section, the call link, and no money words in it', () => {
  const portal = fs.readFileSync(path.join(__dirname, '..', '..', 'portal', 'index.html'), 'utf8');
  const i = portal.indexOf('function mypSection'); const body = portal.slice(i, portal.indexOf('function contactChip', i));
  assert.ok(i > 0 && body.includes('<h2>My players</h2>') && body.includes('href="tel:'));
  assert.ok(!/unpaid|balance|owes|past due/i.test(body));
});
