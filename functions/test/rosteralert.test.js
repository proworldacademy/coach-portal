/* R-016: a roster not marked 15 minutes after the start alerts the coaches of the session once, and the Admin page shows it. */
const test = require('node:test');
const assert = require('node:assert');
const { fakeDb } = require('./fake-db');
const AT = require('../lib/attend');

const DAY = '2026-12-16'; const KEY = '16-18-afterschool';
const at = (hm) => Date.parse(`${DAY}T${hm}:00-05:00`);   // Eastern, winter
const seed = () => ({
  'players/a': { name: 'Ana A', status: 'active', coach: 'Kim', enroll: { program: 'afterschool', plan: '3', days: ['mon', 'wed', 'fri'], time: '4:00 PM - 6:00 PM', start: '2026-11-01' } },
  'players/b': { name: 'Ben B', status: 'active', coach: 'Lee', enroll: { program: 'afterschool', plan: '3', days: ['mon', 'wed', 'fri'], time: '4:00 PM - 6:00 PM', start: '2026-11-01' } },
  'staff/kim@x.test': { name: 'Kim Coach', active: true, coachAs: 'Kim' },
  'settings/attendance': { alerts: true }
});
const deps = (log) => ({ tellCoach: async (name, text) => { log.push(['coach', name, text]); return { how: 'team' }; }, tellDesk: async (text) => { log.push(['desk', text]); } });
const owner = { email: 'o@x.test', name: 'Olive Owner', owner: true, admin: true, keys: [] };

test('nothing before 15 minutes; at 15 minutes each coach of the session is told once, and the desk once', async () => {
  const db = fakeDb(seed()); const log = [];
  assert.equal((await AT.sweep(db, at('16:10'), deps(log))).alerted.length, 0); assert.equal(log.length, 0);
  const out = await AT.sweep(db, at('16:15'), deps(log));
  assert.deepEqual(out.alerted.map((a) => a.key), [KEY]);
  assert.deepEqual(log.filter((l) => l[0] === 'coach').map((l) => l[1]).sort(), ['Kim', 'Lee']);
  assert.equal(log.filter((l) => l[0] === 'desk').length, 1);
  assert.ok(/Attendance is not marked yet: afterschool, 4:00 PM/.test(log[0][2]));
  await AT.sweep(db, at('16:20'), deps(log)); await AT.sweep(db, at('16:45'), deps(log));
  assert.equal(log.length, 3);                                   // never twice
  const view = await AT.marksOn(db, DAY);
  assert.deepEqual(view.alerts.map((a) => [a.session, a.from, a.coaches.sort().join('+')]), [['afterschool', '4:00 PM', 'Kim+Lee']]);
});

test('one mark is enough to keep it quiet, and clears the flag on the Admin page', async () => {
  const db = fakeDb(seed()); const log = [];
  await AT.mark(db, owner, { date: DAY, key: KEY, player: 'a', mark: 'present' }, { today: DAY });
  assert.equal((await AT.sweep(db, at('16:20'), deps(log))).alerted.length, 0); assert.equal(log.length, 0);
  const db2 = fakeDb(seed()); await AT.sweep(db2, at('16:20'), deps([]));
  assert.equal((await AT.marksOn(db2, DAY)).alerts.length, 1);
  await AT.mark(db2, owner, { date: DAY, key: KEY, player: 'b', mark: 'late' }, { today: DAY });
  assert.equal((await AT.marksOn(db2, DAY)).alerts.length, 0);
});

test('quiet when everybody is away, after a rain call, when the Admin page posted the list, and late in the day', async () => {
  const log = [];
  const away = fakeDb(Object.assign(seed(), { 'familyDays/1': { player: 'a', date: DAY, kind: 'away' }, 'familyDays/2': { player: 'b', date: DAY, kind: 'away' } }));
  assert.equal((await AT.sweep(away, at('16:20'), deps(log))).alerted.length, 0);
  const rain = fakeDb(Object.assign(seed(), { ['rainCalls/' + DAY + '_' + KEY]: { date: DAY, key: KEY, outcome: 'before', at: 1 } }));
  assert.equal((await AT.sweep(rain, at('16:20'), deps(log))).alerted.length, 0);
  const posted = fakeDb(Object.assign(seed(), { 'sheets/x': { date: DAY, posted: true, courts: { 1: [{ pid: 'a', present: true }] } } }));
  assert.equal((await AT.sweep(posted, at('16:20'), deps(log))).alerted.length, 0);
  assert.equal((await AT.sweep(fakeDb(seed()), at('19:30'), deps(log))).alerted.length, 0);
  assert.equal(log.length, 0);
});

test('a coach who cannot be reached does not stop the alert being written down', async () => {
  const db = fakeDb(seed()); const out = await AT.sweep(db, at('16:20'), { tellCoach: async () => { throw new Error('down'); }, tellDesk: async () => { throw new Error('down'); } });
  assert.equal(out.alerted.length, 1); assert.deepEqual(out.alerted[0].told, []);
  assert.equal((await AT.marksOn(db, DAY)).alerts.length, 1);
});

test('the phone buzz finds the coach by the name on the player record', async () => {
  const db = fakeDb(seed());
  assert.equal(await AT.staffEmailFor(db, 'Kim'), 'kim@x.test');
  assert.equal(await AT.staffEmailFor(db, 'Nobody'), '');
});

test('OFF until an owner switches it on: nothing is sent, and only an owner holds the switch', async () => {
  const d = seed(); delete d['settings/attendance']; const db = fakeDb(d); const log = [];
  const off = await AT.sweep(db, at('16:20'), deps(log));
  assert.equal(off.on, false); assert.equal(off.alerted.length, 0); assert.equal(log.length, 0);
  assert.equal((await AT.marksOn(db, DAY)).alertsOn, false);
  await assert.rejects(AT.setAlerts(db, { email: 'd@x.test', admin: true }, { on: true }), (e) => e.code === 'owner');
  assert.equal((await AT.setAlerts(db, owner, { on: true })).on, true);
  assert.equal((await AT.sweep(db, at('16:20'), deps(log))).alerted.length, 1);
  assert.equal((await AT.setAlerts(db, owner, { on: false })).on, false);
  assert.equal((await AT.marksOn(db, DAY)).alertsOn, false);
});
