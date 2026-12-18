/* R-027: a coach change keeps its history (from, to, date, reason, who) and the family is told, ten minutes later, once,
   only when an owner switched that on, and never for a move that was undone. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { fakeDb } = require('./fake-db');
const CCG = require('../lib/coachchange');

const dir = { email: 'd@x.test', name: 'Dee Director', director: true };
const owner = { email: 'o@x.test', name: 'Olive Owner', owner: true, admin: true, director: true };
const coach = { email: 'c@x.test', name: 'Cal Coach' };
const T0 = Date.parse('2026-12-18T10:00:00-05:00'); const MIN = 60000;
const seed = (o) => fakeDb(Object.assign({ 'players/a': { name: 'Ana A', status: 'active', coach: 'Lee' }, 'players/a/private/contact': { guardian: 'Pat A', email: 'Pat@X.test', phone: '5615550101' } }, o || {}));

test('a move writes one line: who, when, from, to; "to" comes from the record, not from the page', async () => {
  const db = seed();
  const out = await CCG.log(db, dir, { player: 'a', from: 'Kim', to: 'Somebody Else' }, { now: T0 });
  assert.equal(out.from, 'Kim'); assert.equal(out.to, 'Lee');
  const { changes } = await CCG.recent(db, dir, {});
  assert.deepEqual(changes.map((c) => [c.name, c.from, c.to, c.by, c.at]), [['Ana A', 'Kim', 'Lee', 'Dee Director', T0]]);
  assert.deepEqual(Object.keys(changes[0]).sort(), ['at', 'by', 'from', 'id', 'name', 'player', 'reason', 'to', 'told']);
});

test('the next move starts from the last line; nothing is written when the coach did not change', async () => {
  const db = seed(); await CCG.log(db, dir, { player: 'a', from: 'Kim' }, { now: T0 });
  assert.equal((await CCG.log(db, dir, { player: 'a', from: 'Whoever' }, { now: T0 + MIN })).same, true);
  await db.doc('players/a').set({ coach: 'Nico' }, { merge: true });
  const out = await CCG.log(db, dir, { player: 'a', from: 'wrong' }, { now: T0 + 2 * MIN });
  assert.equal(out.from, 'Lee'); assert.equal(out.to, 'Nico');
  assert.equal((await CCG.recent(db, dir, { player: 'a' })).changes.length, 2);
});

test('a reason is added afterwards; coaches cannot write or read the history', async () => {
  const db = seed(); const { id } = await CCG.log(db, dir, { player: 'a', from: 'Kim' }, { now: T0 });
  await CCG.reason(db, dir, { id, reason: 'Moved up a level' });
  assert.equal((await CCG.recent(db, dir, {})).changes[0].reason, 'Moved up a level');
  await assert.rejects(CCG.log(db, coach, { player: 'a' }), (e) => e.code === 'director');
  await assert.rejects(CCG.recent(db, coach, {}), (e) => e.code === 'director');
  await assert.rejects(CCG.reason(db, coach, { id, reason: 'x' }), (e) => e.code === 'director');
});

test('telling the family is OFF until an owner switches it on; only an owner holds the switch', async () => {
  const db = seed(); const sent = []; const deps = { tellFamily: async (email, m) => sent.push([email, m.subject, m.text]) };
  await CCG.log(db, dir, { player: 'a', from: 'Kim' }, { now: T0 });
  const off = await CCG.sweep(db, T0 + 11 * MIN, deps);
  assert.equal(off.on, false); assert.equal(sent.length, 0);
  assert.equal((await CCG.recent(db, dir, {})).changes[0].told, 'off');
  await assert.rejects(CCG.setNotify(db, dir, { on: true }), (e) => e.code === 'owner');
  assert.equal((await CCG.setNotify(db, owner, { on: true })).on, true);
  await CCG.sweep(db, T0 + 20 * MIN, deps); assert.equal(sent.length, 0);   // the earlier line stays untold: it was decided while the switch was off
});

test('switched on: nothing before ten minutes, then the family is told once, in plain words, with no money and no phone', async () => {
  const db = seed({ 'settings/coachChange': { notify: true } }); const sent = []; const deps = { tellFamily: async (email, m) => sent.push([email, m.subject, m.text, m.push.body]) };
  await CCG.log(db, dir, { player: 'a', from: 'Kim' }, { now: T0 });
  await CCG.sweep(db, T0 + 9 * MIN, deps); assert.equal(sent.length, 0);
  const out = await CCG.sweep(db, T0 + 10 * MIN, deps);
  assert.equal(out.told, 1); assert.equal(sent[0][0], 'pat@x.test');
  assert.equal(sent[0][3], 'Ana now trains with Coach Lee (before: Coach Kim).');
  assert.ok(!/\$|561|unpaid|balance/i.test(sent[0][2]));
  await CCG.sweep(db, T0 + 30 * MIN, deps); assert.equal(sent.length, 1);
  assert.equal((await CCG.recent(db, dir, {})).changes[0].told, 'yes');
});

test('a move that was undone or changed again tells nobody about the old line', async () => {
  const db = seed({ 'settings/coachChange': { notify: true } }); const sent = []; const deps = { tellFamily: async (email, m) => sent.push(m.push.body) };
  await CCG.log(db, dir, { player: 'a', from: 'Kim' }, { now: T0 });            // Kim → Lee
  await db.doc('players/a').set({ coach: 'Kim' }, { merge: true });
  await CCG.log(db, dir, { player: 'a' }, { now: T0 + 2 * MIN });               // undone: Lee → Kim
  await CCG.sweep(db, T0 + 13 * MIN, deps);
  assert.deepEqual(sent, ['Ana now trains with Coach Kim (before: Coach Lee).']);
  const told = (await CCG.recent(db, dir, {})).changes.map((c) => c.told).sort();
  assert.deepEqual(told, ['superseded', 'yes']);
});

test('no parent e-mail on file: written down as such, nothing sent', async () => {
  const db = fakeDb({ 'players/b': { name: 'Ben B', coach: 'Lee' }, 'settings/coachChange': { notify: true } }); const sent = [];
  await CCG.log(db, dir, { player: 'b', from: '' }, { now: T0 });
  await CCG.sweep(db, T0 + 11 * MIN, { tellFamily: async () => sent.push(1) });
  assert.equal(sent.length, 0); assert.equal((await CCG.recent(db, dir, {})).changes[0].told, 'no_email');
});

test('the Coach Board: the history section, the reason box, the owner switch, and one count in the header', () => {
  const portal = fs.readFileSync(path.join(__dirname, '..', '..', 'portal', 'index.html'), 'utf8');
  for (const s of ['<h2>Coach changes</h2>', 'data-cc-why=', 'data-cc-notify=', "api('coachchange/log'", 'ccLog(p.id, before.coach, mv)']) assert.ok(portal.includes(s), s);
  /* App Testing, row 216: the header said "1 new, no coach yet" while Unassigned said "4 new and waiting more than 48 hours" */
  assert.ok(!portal.includes('new, no coach yet</span>'));
  assert.equal(portal.split('new and waiting more than 48 hours').length - 1, 2);
});
