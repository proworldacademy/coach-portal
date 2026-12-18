/* R-029: the daily exceptions screen — what needs a person, for one day, in one answer. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { fakeDb } = require('./fake-db');
const EX = require('../lib/exceptions');

const DAY = '2026-12-16'; const KEY = '16-18-afterschool';
const NOW = Date.parse(DAY + 'T19:30:00-05:00');
const base = () => ({
  'players/a': { name: 'Ana Alvarez', status: 'active', coach: 'Kim', group: 'as', enroll: { program: 'afterschool', plan: '3', days: ['mon', 'wed', 'fri'], time: '4:00 PM - 6:00 PM', start: '2026-11-01' } },
  'players/n': { name: 'Nia Noplan', status: 'active', coach: 'Kim', group: 'as' },
  'players/f': { name: 'Finn Free', status: 'active', comp: { kind: 'free', status: 'approved' } },
  'players/w': { name: 'Wes Waiting', status: 'active', comp: { kind: 'guest', status: 'needs_approval', askedByName: 'Dee Desk', note: 'cousin' } },
  'players/k': { name: 'Kit Pack', status: 'active', purchases: [{ kind: 'pack', sessions: 4, at: 1 }] }
});

test('on court but not booked: the walk-ins of the day with how each is paid', async () => {
  const db = fakeDb(Object.assign(base(), { ['coachWalkins/' + DAY + '_' + KEY + '_g']: { date: DAY, key: KEY, session: 'afterschool', from: '4:00 PM', pid: 'guest-x', guest: true, name: 'New Kid', billing: 'dropin', status: 'to_bill', byName: 'Kim Coach' } }));
  const out = await EX.day(db, DAY, NOW);
  assert.deepEqual(out.notBooked.map((w) => [w.name, w.guest, w.words, w.status, w.by]), [['New Kid', true, 'Drop-in', 'to_bill', 'Kim Coach']]);
});

test('on court without a plan: marked present with no plan, no package and no approved flag; a walk-in is not listed twice', async () => {
  const mk = (pid, mark) => ({ ['coachMarks/' + DAY + '_' + KEY + '_' + pid]: { date: DAY, key: KEY, player: pid, mark } });
  const db = fakeDb(Object.assign(base(), mk('a', 'present'), mk('n', 'late'), mk('f', 'present'), mk('k', 'present'), mk('w', 'absent'), mk('guest-x', 'present'),
    { ['coachWalkins/' + DAY + '_' + KEY + '_g']: { date: DAY, key: KEY, pid: 'guest-x', guest: true, name: 'New Kid', billing: 'tryout', status: 'ok' } }));
  const out = await EX.day(db, DAY, NOW);
  assert.deepEqual(out.noPlan.map((p) => p.name), ['Nia Noplan']);
});

test('a posted Admin list wins over the coach mark when deciding who was on court', async () => {
  const db = fakeDb(Object.assign(base(), { ['coachMarks/' + DAY + '_' + KEY + '_n']: { date: DAY, key: KEY, player: 'n', mark: 'present' },
    'sheets/x': { date: DAY, posted: true, courts: { 1: [{ pid: 'n', present: false }] }, recon: { noshow: ['n'] } } }));
  assert.deepEqual((await EX.day(db, DAY, NOW)).noPlan, []);
});

test('rosters nobody marked: listed after the day, and for today only once the session is 20 minutes old', async () => {
  const db = fakeDb(base());
  assert.deepEqual((await EX.day(db, DAY, NOW)).unmarked.map((u) => [u.session, u.from, u.expected, u.coaches.join()]), [['afterschool', '4:00 PM', 1, 'Kim']]);
  assert.equal((await EX.day(db, DAY, Date.parse(DAY + 'T16:10:00-05:00'))).unmarked.length, 0);
  assert.equal((await EX.day(db, DAY, Date.parse(DAY + 'T16:25:00-05:00'))).unmarked.length, 1);
  const marked = fakeDb(Object.assign(base(), { ['coachMarks/' + DAY + '_' + KEY + '_a']: { date: DAY, key: KEY, player: 'a', mark: 'present' } }));
  assert.equal((await EX.day(marked, DAY, NOW)).unmarked.length, 0);
});

test('free players and free walk-ins waiting for an owner', async () => {
  const db = fakeDb(Object.assign(base(), { ['coachWalkins/' + DAY + '_' + KEY + '_fr']: { date: DAY, key: KEY, session: 'afterschool', from: '4:00 PM', pid: 'guest-y', guest: true, name: 'Free Friend', billing: 'free', status: 'needs_approval', byName: 'Kim Coach' } }));
  const out = await EX.day(db, DAY, NOW);
  assert.deepEqual(out.unapproved.map((u) => [u.kind, u.name, u.words]), [['player', 'Wes Waiting', 'Guest'], ['walkin', 'Free Friend', 'Free walk-in']]);
});

test('names that look like the same player', () => {
  const g = EX.duplicatesOf([{ id: '1', name: 'José Peña', status: 'active' }, { id: '2', name: 'Jose Pena', status: 'active' }, { id: '3', name: 'Mia R.', status: 'active' }, { id: '4', name: 'Mia Rivera', status: 'active' },
    { id: '5', name: 'Mia Stone', status: 'active' }, { id: '6', name: 'Jose Pena', status: 'finished' }, { id: '7', name: 'Leo Marlowe', status: 'active' }]);
  assert.deepEqual(g.map((x) => x.map((p) => p.id).sort().join('+')).sort(), ['1+2', '3+4']);
});

test('one answer: counts for each kind, no contact details, no amounts, nothing written', async () => {
  const db = fakeDb(Object.assign(base(), { 'players/a/private/contact': { guardian: 'Pat A', phone: '5615550101', email: 'pat@x.test' } }));
  const out = await EX.day(db, DAY, NOW);
  assert.deepEqual(Object.keys(out.counts).sort(), ['duplicates', 'noPlan', 'notBooked', 'unapproved', 'unmarked', 'unplaced']);
  const txt = JSON.stringify(out); for (const k of ['5615550101', 'pat@x.test', 'Pat A', 'amount', 'cents']) assert.ok(!txt.includes(k), k);
  assert.equal(db._writes.length, 0);
});

test('the Admin page: the button on Front desk and the eight headings', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');
  for (const s of ["data-ex-open>Today's exceptions</button>", 'On court but not booked', 'On court without a plan', 'Rosters nobody marked', 'Free players waiting for an owner', 'Names that look like the same player', 'Booked but not paid', 'Privates given and not billed', 'Failed charges']) assert.ok(html.includes(s), s);
});
