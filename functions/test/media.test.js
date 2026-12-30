'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const M = require('../lib/media'); const { fakeDb } = require('./fake-db');
const who = { name: 'Pat Example', email: 'Pat@Example.test' };
test('no answer on the form keeps nothing; an answer waits for the payment and lands on the player with its date and who gave it', async () => {
  const db = fakeDb({}); for (const v of [undefined, null, '', 'maybe']) assert.equal(await M.stash(db, 'cs_1', v, who), false); assert.equal(db._docs.size, 0);
  await M.stash(db, 'cs_1', 'no', who, 1000); assert.equal(await M.claim(db, 'cs_1', 'leo-e', { created: true }), true);
  const d = db._docs.get('players/leo-e/private/media'); assert.deepEqual([d.answer, d.at, d.by, d.email, d.source], ['no', 1000, 'Pat Example', 'pat@example.test', 'enrollment']); assert.ok(!db._docs.has('enrollMedia/cs_1')); assert.equal(await M.claim(db, 'cs_1', 'leo-e'), false);
});
test('the parent changes the answer; the history keeps the old one; an old form never undoes it', async () => {
  const db = fakeDb({}); await M.save(db, 'leo-e', 'yes', who, 5000); await M.save(db, 'leo-e', 'no', who, 6000); await M.stash(db, 'cs_2', 'yes', who, 5500); await M.claim(db, 'cs_2', 'leo-e');
  const d = db._docs.get('players/leo-e/private/media'); assert.equal(d.answer, 'no'); assert.deepEqual(d.history.map((h) => h.answer), ['no', 'yes']); await assert.rejects(M.save(db, 'leo-e', 'perhaps', who), (e) => e.status === 400);
});
test('a family is asked once, and only for a child who still trains and has no answer', async () => {
  const db = fakeDb({}); const kids = [{ id: 'a', status: 'active' }, { id: 'b', status: 'finished' }];
  assert.deepEqual(await M.forFamily(db, who.email, kids), { answers: { a: '' }, ask: true }); await M.later(db, who.email); assert.equal((await M.forFamily(db, who.email, kids)).ask, false);
  const db2 = fakeDb({}); await M.save(db2, 'a', 'no', who); assert.deepEqual(await M.forFamily(db2, who.email, kids), { answers: { a: 'no' }, ask: false }); assert.equal((await M.forFamily(db2, who.email, [])).ask, false);
});
test('a yes from the form counts only for a child it created; for a child already here the app asks; a no always counts', async () => {
  const db = fakeDb({}); await M.stash(db, 'cs_3', 'yes', { name: 'X', email: 'pat@example.test' }, 2000); assert.equal(await M.claim(db, 'cs_3', 'leo-e', { created: false }), false); assert.ok(!db._docs.has('players/leo-e/private/media')); assert.ok(!db._docs.has('enrollMedia/cs_3'));
  await M.save(db, 'leo-e', 'no', who, 3000); await M.stash(db, 'cs_4', 'yes', who, 4000); await M.claim(db, 'cs_4', 'leo-e', { created: false }); assert.equal(db._docs.get('players/leo-e/private/media').answer, 'no', 'a typed e-mail proves nothing');
  await M.save(db, 'leo-e', 'yes', who, 5000); await M.stash(db, 'cs_5', 'no', who, 6000); await M.claim(db, 'cs_5', 'leo-e', { created: false }); assert.equal(db._docs.get('players/leo-e/private/media').answer, 'no');
  await M.stash(db, 'cs_6', 'yes', who, 7000); assert.equal(await M.claim(db, 'cs_6', 'new-e', { created: true }), true); assert.equal(db._docs.get('players/new-e/private/media').answer, 'yes');
});
test('a player who left keeps the row once answered, so a yes can be taken back; a waiting answer of an unpaid form goes after a week', async () => {
  const db = fakeDb({}); await M.save(db, 'b', 'yes', who); assert.deepEqual(await M.forFamily(db, who.email, [{ id: 'b', status: 'finished' }, { id: 'c', status: 'finished' }]), { answers: { b: 'yes' }, ask: false });
  await M.stash(db, 'old', 'yes', who, 1000); await M.stash(db, 'new', 'yes', who, 8 * 86400000); assert.equal(await M.sweep(db, 9 * 86400000), 1); assert.ok(db._docs.has('enrollMedia/new'));
});
