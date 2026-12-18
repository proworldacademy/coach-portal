'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const path = require('path');
const P = require('../lib/placement'); const EX = require('../lib/exceptions');
const { fakeDb } = require('./fake-db');

/* R-024: one assigned coach, a group and a level for every player. Invented players. */
test('placement: the words for a player, and what is missing', () => {
  assert.deepEqual(P.of({ coach: 'Kamryn Taub', coach2: 'Kate Example', group: 'u10', tier: 'Orange' }), { coach: 'Kamryn Taub', coachFirst: 'Kamryn', helpers: ['Kate'], group: 'u10', groupLabel: '10 & Under', level: 'Orange', levelLabel: 'Orange ball', complete: true, missing: [] });
  assert.equal(P.of({ coach: 'Nico', group: 'as', tier: 'B' }).levelLabel, 'Level B');
  assert.deepEqual(P.of({ coach: '', group: 'ft', tier: '' }).missing, ['coach', 'level']);
  assert.deepEqual(P.of({ coach: 'Nico', group: '', tier: 'A' }).missing, ['group']);
  assert.deepEqual(P.of({ coach: 'Nico', group: 'u10', tier: 'B' }).missing, ['level'], 'an old letter on a 10 & Under is not a ball');
  assert.equal(P.of({ group: 'camp' }).complete, true, 'a camper needs no assigned coach or level');
  assert.deepEqual(P.of({ coach: 'Nico', group: 'tour' }).missing, [], 'Tour Team: a coach, no level');
  assert.deepEqual(P.levelsOf('u10'), ['Red', 'Orange', 'Green', 'Yellow']); assert.deepEqual(P.levelsOf('ft'), ['A', 'B', 'C']);
});
test('placement: the list of active players not fully placed, worst first; away and finished players are left out', () => {
  const g = P.gaps([{ id: 'a', name: 'Ada', group: 'ft', coach: '', tier: '' }, { id: 'b', name: 'Ben', group: 'as', coach: 'Nico', tier: 'B' }, { id: 'c', name: 'Cy', status: 'away' }, { id: 'd', name: 'Dee', group: 'as', coach: 'Nico', tier: '' }, { id: 'e', name: 'Eli', status: 'finished' }]);
  assert.deepEqual([g.active, g.complete, g.noCoach, g.noGroup, g.noLevel], [3, 1, 1, 0, 2]); assert.deepEqual(g.players.map((x) => x.id), ['a', 'd']); assert.deepEqual(g.players[1].missing, ['level']);
});
test('placement: the exceptions screen carries the list, and the pages show it', async () => {
  const db = fakeDb({ 'players/a': { name: 'Ada Example', group: 'ft', coach: '', tier: '', status: 'active' }, 'players/b': { name: 'Ben Example', group: 'as', coach: 'Nico', tier: 'B', status: 'active' } });
  const r = await EX.day(db, '2026-12-18', Date.parse('2026-12-18T15:00:00Z')); assert.equal(r.counts.unplaced, 1); assert.equal(r.unplaced.players[0].name, 'Ada Example'); assert.equal(r.unplaced.complete, 1);
  const admin = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8'); const portal = fs.readFileSync(path.join(__dirname, '..', '..', 'portal', 'index.html'), 'utf8');
  assert.match(admin, /No assigned coach, group or level/); assert.match(admin, /<li><span>Coach, group, level<\/span>/);
  assert.match(portal, /data-board-set="tier"[^`]*aria-label="Level of/); assert.match(portal, /'Level ' \+ b/); assert.ok(!/pick === 'u10' \? `<select class="bset" data-board-set="tier"/.test(portal), 'the level is set for every group, not only 10 & Under');
});
test('no late fee on the Admin page (owners, Dec 18, 2026)', () => {
  const admin = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');
  assert.ok(!/Run day-5 late-fee check now/.test(admin)); assert.ok(!/\$50 late fee/.test(admin)); assert.match(admin, /lateFee:0,/); assert.match(admin, /no late fee, no automatic hold, no automatic release/); assert.ok(!/Run day-10 pause check now/.test(admin)); assert.match(admin, /If a payment does not go through, we contact you\./);
});
test('the Coach Board says "Level B" when a level is saved, and "Orange ball" for a ball (App Testing, Dec 18, row 301)', () => {
  const portal = fs.readFileSync(path.join(__dirname, '..', '..', 'portal', 'index.html'), 'utf8');
  assert.match(portal, /k === 'tier' \? \(v \? \(BALLS\.includes\(v\) \? v \+ ' ball' : 'Level ' \+ v\) : 'no level'\)/); assert.ok(!/'Tier ' \+ p\.tier/.test(portal));
});
test('the Coach Portal says Level, not Tier, on the player page and in the edit form (App Testing, Dec 18, row 305)', () => {
  const portal = fs.readFileSync(path.join(__dirname, '..', '..', 'portal', 'index.html'), 'utf8');
  assert.ok(!/· Tier '/.test(portal)); assert.ok(!/<label for="[ae]p_tier">Tier<\/label>/.test(portal)); assert.match(portal, /<label for="ep_tier">Level<\/label>/);
});
