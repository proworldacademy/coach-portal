const test = require('node:test'); const assert = require('node:assert/strict');
const RN = require('../lib/reportnotice'); const { fakeDb } = require('./fake-db');
const rep = (x) => Object.assign({ status: 'final', sentToParents: true, playerId: 'p1', coach: 'Alex Stone', type: 'quarterly' }, x || {});
const deps = (o) => { const told = []; return Object.assign({ told, contact: async (pid) => ({ email: pid === 'p3' ? '' : 'Parent@Example.com', name: 'Leo Sample' }), wants: async () => true, quietNow: async () => false, tell: async (e, m) => { told.push([e, m.title, m.body]); } }, o || {}); };

test('R-050: a report the coach sends tells the parent once; the first run only takes stock; quiet nights wait for the morning', async () => {
  const db = fakeDb({ 'assessments/old': rep(), 'assessments/draft': rep({ status: 'draft' }), 'assessments/kept': rep({ sentToParents: false }) }); const d = deps();
  const a = await RN.run(db, d, 1); assert.equal(a.first, true); assert.equal(a.known, 1); assert.equal(d.told.length, 0, 'old reports are not news');
  await db.doc('assessments/new1').set(rep()); await db.doc('assessments/nomail').set(rep({ playerId: 'p3' }));
  const b = await RN.run(db, d, 2); assert.equal(b.told, 1); assert.equal(b.nobody, 1);
  assert.deepEqual(d.told[0], ['parent@example.com', 'New report for Leo', "Coach Alex sent Leo's quarterly report. It is on Leo's page in the app."]);
  assert.equal((await RN.run(db, d, 3)).told, 0, 'never twice'); assert.equal(d.told.length, 1);
  await db.doc('assessments/night').set(rep());
  const q = deps({ quietNow: async () => true }); const c = await RN.run(db, q, 4); assert.equal(c.waiting, 1); assert.equal(q.told.length, 0);
  const m = deps(); const e = await RN.run(db, m, 5); assert.equal(e.told, 1, 'told at the first look after the quiet hours');
  await db.doc('assessments/off').set(rep()); const off = deps({ wants: async () => false }); const f = await RN.run(db, off, 6); assert.equal(f.off, 1); assert.equal(off.told.length, 0);
  assert.equal((await RN.run(db, deps(), 7)).told, 0, 'a parent who switched Coach notes off is not told later either');
});

test('R-050: a crowd of reports turning up at once tells nobody', async () => {
  const seed = { 'reportNotices/state': { told: {}, since: 1 } }; for (let i = 0; i < RN.CROWD + 1; i++) seed['assessments/x' + i] = rep();
  const db = fakeDb(seed); const d = deps(); const out = await RN.run(db, d, 9); assert.equal(out.crowd, RN.CROWD + 1); assert.equal(d.told.length, 0);
  assert.equal((await RN.run(db, d, 10)).told, 0);
});
