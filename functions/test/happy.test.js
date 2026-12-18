const test = require('node:test'); const assert = require('node:assert/strict');
const HAPPY = require('../lib/happy'); const { fakeDb } = require('./fake-db');
const fam = { email: 'Parent@Example.com', name: 'Dana Example' }; const kids = [{ id: 'p1', name: 'Kid One', program: 'Afterschool', coach: 'Alex' }, { id: 'p2', name: 'Kid Two', program: 'U10', coach: 'Alex' }];

test('R-051: the monthly check is shown from the 15th, to families who train, until they answer', async () => {
  const db = fakeDb({}); const now = Date.UTC(2026, 11, 18);
  assert.equal((await HAPPY.due(db, fam.email, '2026-12-14', true, now)).due, false, 'not before the 15th');
  assert.equal((await HAPPY.due(db, fam.email, '2026-12-18', false, now)).due, false, 'not without a child who trains');
  assert.equal((await HAPPY.due(db, fam.email, '2026-12-18', true, now)).due, true);
  await HAPPY.save(db, fam, '2026-12-18', { later: true }, kids, { now });
  assert.equal((await HAPPY.due(db, fam.email, '2026-12-19', true, now + 24 * 3600 * 1000)).due, false, 'Not now hides it for three days');
  assert.equal((await HAPPY.due(db, fam.email, '2026-12-22', true, now + 4 * 24 * 3600 * 1000)).due, true);
  await assert.rejects(() => HAPPY.save(db, fam, '2026-12-22', { score: 7 }, kids, {}), /1 to 5/);
  await HAPPY.save(db, fam, '2026-12-22', { score: 4 }, kids, {});
  assert.equal((await HAPPY.due(db, fam.email, '2026-12-23', true, now)).due, false, 'answered: not asked again this month');
  assert.equal((await HAPPY.due(db, fam.email, '2027-01-15', true, now)).due, true, 'asked again next month');
});

test('R-051: a low score reaches the front desk once, and again when a comment is added; the team gets averages', async () => {
  const db = fakeDb({}); const told = []; const deps = { tellDesk: async (t) => told.push(t) };
  await HAPPY.save(db, fam, '2026-12-18', { score: 2 }, kids, deps);
  await HAPPY.save(db, fam, '2026-12-18', { score: 2 }, kids, deps);
  assert.equal(told.length, 1); assert.match(told[0], /Dana Example answered the monthly check with 2 of 5 \(no comment\)/);
  await HAPPY.save(db, fam, '2026-12-18', { score: 2, note: 'Too many coach changes' }, kids, deps);
  assert.equal(told.length, 2); assert.match(told[1], /Too many coach changes/);
  await HAPPY.save(db, { email: 'two@example.com', name: 'Sam Example' }, '2026-12-18', { score: 5 }, [{ id: 'p3', name: 'Kid Three', program: 'U10', coach: 'Robin' }], deps);
  assert.equal(told.length, 2, 'a good score tells nobody');
  const out = await HAPPY.list(db, '2026-12-18', 6);
  assert.equal(out.rows.length, 2); assert.deepEqual(out.months, [{ month: '2026-12', answers: 2, average: 3.5, low: 1 }]);
  assert.deepEqual(out.coaches.find((c) => c.name === 'Alex'), { name: 'Alex', answers: 1, average: 2, low: 1 }, 'one family counts once per coach');
  assert.deepEqual(out.programs.find((c) => c.name === 'U10'), { name: 'U10', answers: 2, average: 3.5, low: 1 });
});
