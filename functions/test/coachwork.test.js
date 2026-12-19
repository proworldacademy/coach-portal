'use strict';
/* R-044: what each coach has done, for Admin. Invented people. */
const test = require('node:test'); const assert = require('node:assert/strict');
const { fakeDb } = require('./fake-db');
const CW = require('../lib/coachwork');

test('per coach: notes for four weeks, families reached this week, report cards; the coach with the most to do first', async () => {
  const db = fakeDb({
    'players/a': { name: 'Ana A', status: 'active', coach: 'Kim Coach' }, 'players/b': { name: 'Ben B', status: 'active', coach: 'Kim' }, 'players/c': { name: 'Cy C', status: 'active', coach: 'Lee' }, 'players/n': { name: 'No Coach', status: 'active', coach: '' }, 'players/z': { name: 'Zed', status: 'finished', coach: 'Lee' },
    'weekNotes/2026-12-14_a': { player: 'a', week: '2026-12-14', worked: 'x' }, 'weekNotes/2026-12-07_a': { player: 'a', week: '2026-12-07', worked: 'x' }, 'weekNotes/2026-12-07_b': { player: 'b', week: '2026-12-07', worked: 'x' }, 'weekNotes/2026-11-09_a': { player: 'a', week: '2026-11-09', worked: 'old' },
    'contacts/1': { playerId: 'a', week: '2026-12-14', done: true }, 'contacts/2': { playerId: 'c', week: '2026-12-14', done: true }, 'contacts/3': { playerId: 'b', week: '2026-12-14', done: false }, 'contacts/4': { playerId: 'b', week: '2026-12-07', done: true },
    'reportCards/2026-fall_c': { player: 'c', term: '2026-fall', status: 'released' }, 'reportCards/2026-fall_a': { player: 'a', term: '2026-fall', status: 'written' }
  });
  const v = await CW.view(db, '2026-12-16');
  assert.deepEqual(v.weeks, ['2026-12-14', '2026-12-07', '2026-11-30', '2026-11-23']); assert.equal(v.termLabel, 'Fall 2026'); assert.equal(v.noCoach, 1);
  const kim = v.coaches.find((c) => c.coach === 'Kim'), lee = v.coaches.find((c) => c.coach === 'Lee');
  assert.deepEqual([kim.players, kim.notes, kim.reached, kim.cards, kim.released, kim.notesDue, kim.reachDue], [2, [1, 2, 0, 0], 1, 1, 0, 1, 1]);
  assert.deepEqual([lee.players, lee.notes, lee.reached, lee.cards, lee.released], [1, [0, 0, 0, 0], 1, 1, 1]);
  assert.equal(v.coaches[0].coach, 'Kim'); assert.deepEqual(v.totals, { players: 3, notes: 1, reached: 2, cards: 2, released: 1, followUps: 0, waiting: 0 });
  assert.equal(v.notCounted.length, 1); assert.match(v.notCounted.join(' '), /average reply time/);   // R-041 is built (Dec 19): the follow-ups and the replies waiting are counted
  assert.equal(db._writes.length, 0, 'read only');
});
test('the Admin page has the button and the route is for Admin', () => {
  const fs = require('fs'); const path = require('path'); const root = path.join(__dirname, '..', '..');
  assert.match(fs.readFileSync(path.join(root, 'backend', 'index.html'), 'utf8'), /data-cw-open>Coaches' work<\/button>/);
  assert.match(fs.readFileSync(path.join(root, 'functions', 'index.js'), 'utf8'), /route === 'GET \/admin\/coachwork'\) \{ if \(!\(who\.owner \|\| who\.admin \|\| who\.director \|\| who\.role === 'desk'\)\) throw/);
});
