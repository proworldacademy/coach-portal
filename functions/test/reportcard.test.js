'use strict';
/* R-042, the end-of-semester report card: written by the coach, released to the parent by Admin. Invented people. */
const test = require('node:test'); const assert = require('node:assert/strict');
const { fakeDb } = require('./fake-db');
const RC = require('../lib/reportcard');

const seed = () => ({
  'players/a': { name: 'Ana A', status: 'active', coach: 'Kim', group: 'as' }, 'players/a/private/contact': { guardian: 'Pat A', phone: '5615550101', email: 'Pat@X.test' },
  'players/b': { name: 'Ben B', status: 'active', coach: 'Lee', group: 'as' }, 'players/n': { name: 'No Coach', status: 'active', coach: '' },
  'staff/kim@x.test': { name: 'Kim Coach', active: true, coachAs: 'Kim' }, 'staff/lee@x.test': { name: 'Lee Coach', active: true, coachAs: 'Lee' }
});
const kim = { email: 'kim@x.test', name: 'Kim Coach', keys: ['kim'] }; const desk = { email: 'd@x.test', name: 'Dana Desk', role: 'desk', keys: [] }; const owner = { email: 'o@x.test', owner: true, keys: [] };
const DAY = '2026-12-16'; const card = { player: 'a', scores: { technique: 4, tactics: 3, fitness: 5, attitude: 5 }, comment: 'A strong semester: the serve is now a weapon.', goal: 'Play two tournaments by March.' };

test('the term is the semester', () => { assert.deepEqual(RC.termOf('2026-12-16'), { id: '2026-fall', label: 'Fall 2026' }); assert.equal(RC.termOf('2027-01-04').id, '2027-spring'); assert.equal(RC.termOf('2027-05-31').id, '2027-spring'); assert.equal(RC.termOf('2027-07-01').id, '2027-summer'); assert.equal(RC.termOf('2027-08-10').id, '2027-fall'); });

test('the coach writes: four scores from 1 to 5, a comment and a goal; one card per player per term', async () => {
  const db = fakeDb(seed());
  let m = await RC.mine(db, kim, DAY); assert.deepEqual([m.term, m.players.map((p) => p.name), m.due], ['2026-fall', ['Ana A'], 1]);
  await assert.rejects(() => RC.save(db, kim, Object.assign({}, card, { scores: { technique: 4, tactics: 0, fitness: 5, attitude: 5 } }), DAY), /tactics a number from 1 to 5/);
  await assert.rejects(() => RC.save(db, kim, Object.assign({}, card, { comment: ' ' }), DAY), /one comment/); await assert.rejects(() => RC.save(db, kim, Object.assign({}, card, { goal: '' }), DAY), /one goal/);
  await assert.rejects(() => RC.save(db, kim, Object.assign({}, card, { player: 'b' }), DAY), /written by the player's coach/);
  const r = await RC.save(db, kim, card, DAY, 1000); assert.equal(r.card.status, 'written'); assert.deepEqual(r.card.scores, card.scores);
  await RC.save(db, kim, Object.assign({}, card, { goal: 'Three tournaments.' }), DAY, 2000); const d = db._docs.get('reportCards/2026-fall_a'); assert.equal(d.goal, 'Three tournaments.'); assert.equal(d.at, 1000);
  m = await RC.mine(db, kim, DAY); assert.equal(m.done, 1);
  assert.deepEqual(await RC.forPlayer(db, 'a'), [], 'the family sees nothing until Admin releases it');
});

test('Admin releases it: the family is told once, with the card; then the coach cannot change it until Admin takes it back', async () => {
  const db = fakeDb(seed()); const sent = []; const deps = { tellFamily: async (e, m) => sent.push([e, m]), now: 5000 };
  await RC.save(db, kim, card, DAY, 1000);
  await assert.rejects(() => RC.release(db, kim, { player: 'a' }, DAY, deps), /released by Admin/);
  await assert.rejects(() => RC.release(db, desk, { player: 'b' }, DAY, deps), /not written yet/);
  const r = await RC.release(db, desk, { player: 'a' }, DAY, deps); assert.deepEqual([r.card.status, r.told], ['released', true]);
  assert.equal(sent[0][0], 'pat@x.test'); assert.match(sent[0][1].title, /Ana's report card is ready/); assert.match(sent[0][1].text, /Technique 4 of 5 · Tactics 3 of 5 · Fitness 5 of 5 · Attitude 5 of 5/); assert.match(sent[0][1].text, /Goal: Play two tournaments/);
  assert.equal((await RC.release(db, desk, { player: 'a' }, DAY, deps)).already, true); assert.equal(sent.length, 1);
  assert.equal((await RC.forPlayer(db, 'a')).length, 1); assert.ok(!JSON.stringify(await RC.forPlayer(db, 'a')).includes('x.test'));
  await assert.rejects(() => RC.save(db, kim, card, DAY), /already with the family/);
  await RC.release(db, desk, { player: 'a', back: true }, DAY, deps); assert.deepEqual(await RC.forPlayer(db, 'a'), []); assert.equal((await RC.save(db, kim, card, DAY)).ok, true);
  await RC.release(db, owner, { player: 'a' }, DAY, deps); assert.equal(sent.length, 1, 'released again after a take-back: no second message');
});

test('Admin\'s view: who has written, what waits to be released; and the routes are wired, the release is in the activity log', async () => {
  const db = fakeDb(seed()); await RC.save(db, kim, card, DAY);
  const o = await RC.overview(db, DAY); assert.deepEqual([o.termLabel, o.players, o.written, o.noCoach, o.waiting.length, o.released.length], ['Fall 2026', 2, 1, 1, 1, 0]); assert.equal(o.coaches[0].coach, 'Lee');
  const fs = require('fs'); const path = require('path'); const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  /* the report card is off since Dec 18, 2026 (owner): the routes answer "off" before the old code is reached */
  assert.match(src, /if \(route === 'POST \/coach\/reportcards'\) return send\(res, 200, \{ off: true \}\);/); assert.match(src, /route === 'POST \/admin\/reportcard\/release'\) return send\(res, 410/);
  assert.ok(require('../lib/audit').WORDS['reportcard/release']);
});

test('the pages: the coach writes it on the My players row, the home counts the cards due, Admin releases with a second tap', () => {
  const fs = require('fs'); const path = require('path'); const root = path.join(__dirname, '..', '..');
  const portal = fs.readFileSync(path.join(root, 'portal', 'index.html'), 'utf8'); const admin = fs.readFileSync(path.join(root, 'backend', 'index.html'), 'utf8');
  assert.match(portal, /api\('reportcards\/save', \{ player: pid, scores: d\.scores, comment: d\.comment, goal: d\.goal \}\)/); assert.match(portal, /\$\{wknRow\(p\)\}\$\{rcdRow\(p\)\}/); assert.match(portal, /'Report cards to write'/);
  assert.doesNotMatch(admin, /data-rc-open>Report cards<\/button>/, 'the Admin button is gone (owner, Dec 18, 2026)');
  assert.equal(RC.openOn('2026-12-18'), true); assert.equal(RC.openOn('2026-11-14'), false); assert.equal(RC.openOn('2026-11-15'), true); assert.equal(RC.openOn('2027-02-10'), false); assert.equal(RC.openOn('2027-05-01'), true);
});
