/* R-012: free, guest and tryout players are flagged, approved by an owner (either owner: Antonio, Dec 18, 2026), never billed for
   attendance, and still counted in attendance. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { fakeDb } = require('./fake-db');
const CP = require('../lib/comp');

const desk = { email: 'd@x.test', name: 'Dee Desk', role: 'desk' };
const o1 = { email: 'o1@x.test', name: 'Owner One', owner: true, admin: true };
const o2 = { email: 'o2@x.test', name: 'Owner Two', owner: true, admin: true };
const coach = { email: 'c@x.test', name: 'Cal Coach' };
const seed = () => fakeDb({ 'players/a': { name: 'Ana A', status: 'active' }, 'players/b': { name: 'Ben B', status: 'active' }, 'players/z': { name: 'Zed Z', status: 'finished', comp: { kind: 'free', status: 'approved' } } });

test('the desk asks; it waits for an owner; either owner approves', async () => {
  const db = seed();
  const out = await CP.set(db, desk, { player: 'a', kind: 'free', note: 'scholarship' }, 1);
  assert.equal(out.status, 'needs_approval');
  await assert.rejects(CP.decide(db, desk, { player: 'a' }), (e) => e.code === 'owner');
  assert.equal((await CP.decide(db, o2, { player: 'a' }, 2)).status, 'approved');
  const c = db._docs.get('players/a').comp;
  assert.equal(c.askedByName, 'Dee Desk'); assert.equal(c.decidedByName, 'Owner Two'); assert.equal(c.kind, 'free'); assert.equal(c.note, 'scholarship');
});

test('an owner who sets it approves it in the same step', async () => {
  const db = seed(); const out = await CP.set(db, o1, { player: 'b', kind: 'guest' }, 5);
  assert.equal(out.status, 'approved'); assert.equal(db._docs.get('players/b').comp.decidedByName, 'Owner One');
});

test('only free, guest or tryout; a coach cannot set it', async () => {
  const db = seed();
  await assert.rejects(CP.set(db, desk, { player: 'a', kind: 'discount' }), (e) => e.code === 'kind');
  await assert.rejects(CP.set(db, coach, { player: 'a', kind: 'free' }), (e) => e.code === 'staff');
  await assert.rejects(CP.set(db, desk, { player: 'nobody', kind: 'free' }), (e) => e.code === 'player');
});

test('an owner can decline; an approved flag comes off only by an owner; a waiting one by the desk', async () => {
  const db = seed();
  await CP.set(db, desk, { player: 'a', kind: 'tryout' }, 1);
  assert.equal((await CP.decide(db, o1, { player: 'a', ok: false }, 2)).status, 'declined');
  await CP.clear(db, desk, { player: 'a' }, 3); assert.equal(db._docs.get('players/a').comp, null);
  await CP.set(db, o1, { player: 'b', kind: 'free' }, 4);
  await assert.rejects(CP.clear(db, desk, { player: 'b' }), (e) => e.code === 'owner');
  await CP.clear(db, o2, { player: 'b' }, 5); assert.equal(db._docs.get('players/b').comp, null);
});

test('the list: who is flagged, the waiting ones first, finished players left out', async () => {
  const db = seed(); await CP.set(db, o1, { player: 'b', kind: 'guest' }, 1); await CP.set(db, desk, { player: 'a', kind: 'free' }, 2);
  const out = await CP.list(db);
  assert.equal(out.waiting, 1); assert.deepEqual(out.players.map((p) => [p.name, p.words, p.status]), [['Ana A', 'Free', 'needs_approval'], ['Ben B', 'Guest', 'approved']]);
});

test('the Admin page: the control in the player popup, the tag, and an approved player is not billed when a list is posted', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');
  for (const s of ['<li><span>Free / scholarship / guest / tryout</span>', "/api/admin/comp/set", "/api/admin/comp/decide", 'waiting for an owner', "if(compOk(p)){(recon.free=recon.free||[]).push(p.id);recon.ok++;continue}"]) assert.ok(html.includes(s), s);
  /* the free branch sits before any charge is added for that player */
  const post = html.slice(html.indexOf('function postSheet'), html.indexOf('function postSheet') + 1500);
  assert.ok(post.indexOf('if(compOk(p))') > 0 && post.indexOf('if(compOk(p))') < post.indexOf("if(p.plan==='flex')"));
});

test('Scholarship is its own mark beside Free; coaches see the label only once an owner approved it, next to the other labels, and never "unpaid"', async () => {
  const ATT = require('../lib/attend'); const CAL = require('../lib/calendar'); const CC = require('../lib/coachcal'); CC._reset(); const day = '2027-01-12';
  const kid = (name) => ({ name, status: 'active', group: 'as', coach: 'Quinn', enroll: { programName: 'Afterschool', time: '4:00 PM - 7:00 PM', days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] } });
  const db = fakeDb({ 'players/a': kid('Ana'), 'players/b': kid('Ben'), 'players/c': kid('Cleo'), 'players/d': Object.assign(kid('Dan'), { invoiceOpen: true }), 'familyDays/x': { date: day, player: 'a', kind: 'makeup' } });
  const own = { owner: true, email: 'o@x.com', name: 'Owner', role: 'owner', keys: [] }, desk = { admin: true, email: 'd@x.com', name: 'Desk', role: 'admin' };
  assert.equal((await CP.set(db, own, { player: 'a', kind: 'scholarship' })).words, 'Scholarship'); await CP.set(db, own, { player: 'b', kind: 'free' });
  assert.equal((await CP.set(db, desk, { player: 'c', kind: 'scholarship' })).status, 'needs_approval');
  const read = async () => { CC._reset(); const s = (await ATT.roster(db, own, { date: day })).sessions[0]; return Object.fromEntries(s.players.map((p) => [p.id, p.flags || []])); };
  let f = await read(); assert.deepEqual(f.a, ['SCHOLARSHIP']); assert.deepEqual(f.b, ['FREE']); assert.deepEqual(f.c, [], 'waiting for an owner: no label yet'); assert.deepEqual(f.d, []);
  await CP.decide(db, own, { player: 'c', ok: true }); f = await read(); assert.deepEqual(f.c, ['SCHOLARSHIP']);
  const pt = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'portal', 'index.html'), 'utf8'); assert.ok(pt.includes('(p.flags || []).map') && !/p\.flag\b/.test(pt) && !/UNPAID/.test(pt)); void CAL;
});
