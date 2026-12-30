'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('fs'); const path = require('path'); const M = require('../lib/media'); const { fakeDb } = require('./fake-db');
const who = { name: 'Pat Example', email: 'Pat@Example.test' }; const read = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
test('a request not to be shown is kept with its date and who sent it; it can be taken back; the history stays', async () => {
  const db = fakeDb({}); assert.deepEqual(await M.forFamily(db, [{ id: 'leo-e' }]), { no: {} }); await M.save(db, 'leo-e', 'no', who, 1000);
  const d = db._docs.get('players/leo-e/private/media'); assert.deepEqual([d.answer, d.at, d.by, d.email, d.source], ['no', 1000, 'Pat Example', 'pat@example.test', 'family']); assert.deepEqual(await M.forFamily(db, [{ id: 'leo-e' }, { id: 'mia-e' }]), { no: { 'leo-e': true } });
  await M.save(db, 'leo-e', 'yes', { name: 'ProWorld Academy', email: 'o@x.test' }, 2000, 'owner'); assert.deepEqual(await M.forFamily(db, [{ id: 'leo-e' }]), { no: {} }); assert.deepEqual(db._docs.get('players/leo-e/private/media').history.map((h) => [h.answer, h.source]), [['yes', 'owner'], ['no', 'family']]);
  await assert.rejects(M.save(db, 'leo-e', 'perhaps', who), (e) => e.status === 400);
});
test('the agreement says it, the box a parent ticks names it, and the payment keeps which version was accepted', () => {
  const a = read('enroll/agreement.html'); assert.match(a, /name, photos and videos on our website/); assert.match(a, /Send us a request/); const v = /Rules version (\d{4}-\d\d-\d\d)/.exec(a)[1]; assert.ok(read('functions/lib/checkout.js').includes(`const TERMS = '${v}'`), 'the version on the page is the version on the payment');
  assert.match(read('enroll/index.html'), /the use of photos and videos in our marketing/); assert.ok(!/data-media/.test(read('enroll/index.html'))); assert.ok(read('enroll/index.html').includes(`terms:'${v}'`));
});
test('a "no" from the form of Dec 30 is never lost; a yes there needs nothing', async () => {
  const db = fakeDb({}); assert.equal(await M.stash(db, 'cs_1', 'yes', who), false); assert.equal(await M.stash(db, 'cs_1', '', who), false); await M.stash(db, 'cs_1', 'no', who, 1000); await M.claim(db, 'cs_1', 'leo-e');
  assert.deepEqual(await M.forFamily(db, [{ id: 'leo-e' }]), { no: { 'leo-e': true } }); assert.ok(!db._docs.has('enrollMedia/cs_1')); await M.stash(db, 'old', 'no', who, 1000); assert.equal(await M.sweep(db, 9 * 86400000), 1);
});
