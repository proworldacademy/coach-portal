/* The coaches' roster marks on the Admin attendance board (handover item 1, Dec 17, 2026).
   The engine hands the day's marks out read-only; the board shows them, outlines a difference, and only changes its own list. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { fakeDb } = require('./fake-db');
const ATTEND = require('../lib/attend');

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');
const fn = (name) => { const m = new RegExp('function ' + name + '\\(.*?\\n').exec(html); assert.ok(m, name + ' is on the page'); return m[0]; };
const { cmPick, cmDiffs, cmApply, cmCount } = new Function(fn('cmPick') + fn('cmDiffs') + fn('cmApply') + fn('cmCount') + 'return { cmPick, cmDiffs, cmApply, cmCount };')();

const seed = () => ({
  'coachMarks/a': { date: '2026-12-17', key: 'k1', session: 'After School', from: '4:00 PM', to: '7:00 PM', player: 'p1', playerName: 'Ana A', mark: 'absent', byName: 'Coach One', at: 2 },
  'coachMarks/b': { date: '2026-12-17', key: 'k1', session: 'After School', from: '4:00 PM', to: '7:00 PM', player: 'p2', playerName: 'Ben B', mark: 'late', byName: 'Coach One', at: 1 },
  'coachMarks/c': { date: '2026-12-16', key: 'k1', session: 'After School', from: '4:00 PM', to: '7:00 PM', player: 'p1', playerName: 'Ana A', mark: 'present', byName: 'Coach One', at: 3 },
  'coachMarks/d': { date: '2026-12-17', key: 'k1', player: 'p9', mark: 'nonsense', at: 4 }
});

test('the engine gives the marks of one day only, oldest first, names and marks and nothing else', async () => {
  const db = fakeDb(seed());
  const out = await ATTEND.marksOn(db, '2026-12-17');
  assert.equal(out.date, '2026-12-17');
  assert.deepEqual(out.marks.map((m) => [m.player, m.mark, m.words, m.by]), [['p2', 'late', 'Late', 'Coach One'], ['p1', 'absent', 'Absent', 'Coach One']]);
  assert.deepEqual(Object.keys(out.marks[0]).sort(), ['at', 'away', 'by', 'from', 'mark', 'name', 'player', 'session', 'to', 'words']);
});

test('reading the marks writes nothing', async () => {
  const db = fakeDb(seed());
  await ATTEND.marksOn(db, '2026-12-17'); await ATTEND.marksOn(db, 'not a date');
  assert.equal(db._writes.length, 0);
  assert.equal(db._docs.size, 4);
});

test('the board picks the mark of the same session, else the only mark of the day', () => {
  const list = [{ player: 'p1', mark: 'absent', from: '4:00 PM' }, { player: 'p1', mark: 'present', from: '7:45 AM' }, { player: 'p2', mark: 'late', from: '4:30 PM' }];
  assert.equal(cmPick(list, 'p1', '4:00 PM').mark, 'absent');
  assert.equal(cmPick(list, 'p1', '7:45 AM').mark, 'present');
  assert.equal(cmPick(list, 'p1', '2:00 PM'), null);          // two marks, neither in this session: do not guess
  assert.equal(cmPick(list, 'p2', '4:00 PM').mark, 'late');   // one mark that day
  assert.equal(cmPick(list, 'p3', '4:00 PM'), null);
});

test('a difference is found both ways; late counts as here; guests and unmarked players are left alone', () => {
  const sheet = { courts: { 1: [{ pid: 'p1', present: true }, { pid: 'p2', present: true }, { guest: true, name: 'G', present: true }], 2: [{ pid: 'p3', present: false }, { pid: 'p4', present: true }] } };
  const list = [{ player: 'p1', mark: 'absent', from: '4:00 PM', by: 'Coach One' }, { player: 'p2', mark: 'late', from: '4:00 PM' }, { player: 'p3', mark: 'present', from: '4:00 PM' }];
  assert.equal(cmCount(sheet, list, '4:00 PM'), 3);
  const d = cmDiffs(sheet, list, '4:00 PM');
  assert.deepEqual(d.map((x) => [x.pid, x.mark, x.present]), [['p1', 'absent', true], ['p3', 'present', false]]);
});

test('"Use the coaches\' marks" changes the list only, and only where a coach marked', () => {
  const sheet = { courts: { 1: [{ pid: 'p1', present: true }, { pid: 'p4', present: true }], 2: [{ pid: 'p3', present: false, away: true }] } };
  const list = [{ player: 'p1', mark: 'absent', from: '4:00 PM' }, { player: 'p3', mark: 'present', from: '4:00 PM' }];
  const frozen = JSON.stringify(list);
  assert.equal(cmApply(sheet, list, '4:00 PM'), 2);
  assert.equal(sheet.courts[1][0].present, false);
  assert.equal(sheet.courts[1][1].present, true);              // nobody marked p4: untouched
  assert.equal(sheet.courts[2][0].present, true);              // the court wins: the coach saw the child
  assert.equal(JSON.stringify(list), frozen);                  // the coaches' marks are never changed by the board
  assert.equal(cmDiffs(sheet, list, '4:00 PM').length, 0);
});

test('the page never writes coachMarks', () => {
  assert.ok(!/coachMarks['"`]?\)?\.(doc|add|set)|doc\(['"`]coachMarks/.test(html));
  assert.ok(html.includes("/api/admin/coachmarks?date="));
});
