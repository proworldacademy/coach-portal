/* R-025: a new player with no coach after 48 hours is said to Admin once, in one morning message; R-026: the Coach Board is the
   one list (coach to players, Unassigned), filtered by program and level. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { fakeDb } = require('./fake-db');
const UN = require('../lib/unassigned');

const H = 3600000; const NOW = Date.parse('2026-12-16T09:05:00-05:00');
const P = (id, o) => Object.assign({ id, name: 'P ' + id, status: 'active', createdAt: NOW - 50 * H }, o);

test('due: no coach, added 48 hours ago or more, in the last 30 days, active, not said before', () => {
  const list = [P('a'), P('b', { coach: 'Kim' }), P('c', { createdAt: NOW - 47 * H }), P('d', { createdAt: NOW - 31 * 24 * H }), P('e', { status: 'away' }), P('f', { createdAt: 0 }), P('g'), P('h', { coach: '  ' })];
  assert.deepEqual(UN.due(list, new Set(['g']), NOW).map((p) => p.id).sort(), ['a', 'h']);
});

test('one message in the morning with the names, each player once, nothing before 9:00 and nothing twice a day', async () => {
  const db = fakeDb({ 'players/a': P('a', { name: 'Ana A', group: 'u10' }), 'players/b': P('b', { name: 'Ben B', coach: 'Kim' }), 'players/c': P('c', { name: 'Cy C', createdAt: NOW - 10 * H }) });
  const log = []; const deps = { tellDesk: async (lines) => { log.push(lines); } };
  assert.equal((await UN.sweep(db, Date.parse('2026-12-16T08:30:00-05:00'), deps)).sent, false);
  const out = await UN.sweep(db, NOW, deps);
  assert.equal(out.sent, true); assert.deepEqual(log, [['Ana A · u10']]);
  await UN.sweep(db, NOW + H, deps); assert.equal(log.length, 1);
  /* two mornings later Cy is past 48 hours and Ana is not said again */
  const next = await UN.sweep(db, NOW + 48 * H, deps);
  assert.deepEqual(next.players.map((p) => p.name), ['Cy C']); assert.equal(log.length, 2);
  assert.ok(![...db._docs.keys()].some((k) => /^players\//.test(k) && (db._docs.get(k).coachAlertAt)));   // the roster records are not written
});

test('a morning with nobody due sends nothing', async () => {
  const db = fakeDb({ 'players/z1': P('z1', { coach: 'Kim' }) }); const log = [];
  assert.equal((await UN.sweep(db, NOW, { tellDesk: async (l) => log.push(l) })).sent, false); assert.equal(log.length, 0);
});

test('the Coach Board: Unassigned, the 48-hour flag and the level filter', () => {
  const portal = fs.readFileSync(path.join(__dirname, '..', '..', 'portal', 'index.html'), 'utf8');
  for (const s of ['<h2>Unassigned</h2>', 'no coach for 48 hours+', 'data-board-t=', 'All levels', 'new and waiting more than 48 hours']) assert.ok(portal.includes(s), s);
});
