'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('fs'); const path = require('path'); const T = require('../lib/terms'); const { TERMS } = require('../lib/checkout'); const { fakeDb } = require('./fake-db');
const who = { email: 'Pat@Example.test', name: 'Pat Example' };
test('everybody accepts once per version: date, name and players are kept; the first date stays', async () => {
  const db = fakeDb({}); assert.equal((await T.status(db, who.email)).ok, false);
  await assert.rejects(T.accept(db, who, { version: TERMS }, []), (e) => e.status === 400); await assert.rejects(T.accept(db, who, { agree: true, version: '2020-01-01' }, []), (e) => e.status === 409); await assert.rejects(T.accept(db, who, { agree: true, version: TERMS, name: 'Pat' }, []), (e) => e.status === 400); assert.equal(db._docs.size, 0);
  const o = await T.accept(db, who, { agree: true, version: TERMS, name: 'Pat Example' }, [{ id: 'leo-e' }], 1000); assert.deepEqual([o.ok, o.at, o.name], [true, 1000, 'Pat Example']); await T.accept(db, who, { agree: true, version: TERMS, name: 'Pat Example' }, [], 9000);
  const d = db._docs.get('agreements/pat@example.test'); assert.deepEqual([d.version, d.at, d.players, d.history.length], [TERMS, 1000, ['leo-e'], 1]);
});
test('a new version asks again and keeps the old acceptance in the history', async () => {
  const old = { version: '2026-01-01', at: 5, name: 'Pat Example', players: [] }; const db = fakeDb({ 'agreements/pat@example.test': Object.assign({ history: [old] }, old) });
  assert.equal((await T.status(db, who.email)).ok, false); await T.accept(db, who, { agree: true, version: TERMS, name: 'Pat Example' }, [], 1000); assert.deepEqual(db._docs.get('agreements/pat@example.test').history.map((h) => h.version), [TERMS, '2026-01-01']);
});
test('the page asks before anything opens, never an owner in the family\'s view', () => {
  const p = fs.readFileSync(path.join(__dirname, '../../family/index.html'), 'utf8'); assert.match(p, /if\(gated\(\)\)\{termsPage/); for (const f of ['fcOpen(){', 'ntOpen(){', 'wlMaybe(){']) assert.ok(p.includes('function ' + f + 'if(gated())return;'), f + ' waits for the agreement'); assert.match(p, /Read the full agreement/); assert.match(p, /TM=\{name:null,ok:false/);
});

test('the next person on the same phone does not see what the last one typed on the agreement', () => {
  const p = require('fs').readFileSync(require('path').join(__dirname, '../../family/index.html'), 'utf8');
  assert.ok(p.includes("me=null;formsClear();gate('in')"));
  assert.ok(p.includes("if(TMFOR!==me.email){formsClear();TMFOR=me.email}render()"));
});
