/* The Admin page's month, counted by the engine (App Testing, Dec 17, 2026): "Attended this month" follows the coaches' phone marks
   like the Sessions view does, and a package reads "left of total" from the function the family's Home uses. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { fakeDb } = require('./fake-db');
const AV = require('../lib/adminview');
const ATTEND = require('../lib/attend');
const LEDGER = require('../lib/ledger');

const sheet = (date, entries, noshow) => ({ date, posted: true, courts: { 1: entries }, recon: { noshow: noshow || [] } });

test('a coach mark counts as a day on court; Late counts; Absent does not', () => {
  const coach = [{ date: '2026-12-14', player: 'a', mark: 'present' }, { date: '2026-12-15', player: 'a', mark: 'late' }, { date: '2026-12-16', player: 'a', mark: 'absent' }, { date: '2026-12-16', player: 'b', mark: 'absent' }];
  assert.deepEqual(AV.attendedOf([], coach, '2026-12'), { a: 2 });
});

test('a posted list wins over the coach mark of the same day, both ways, and a day is never counted twice', () => {
  const sheets = [sheet('2026-12-14', [{ pid: 'a', present: true }, { pid: 'b', present: false }], ['b']), sheet('2026-12-14', [{ pid: 'a', present: true }])];
  const coach = [{ date: '2026-12-14', player: 'a', mark: 'absent' }, { date: '2026-12-14', player: 'b', mark: 'present' }, { date: '2026-12-15', player: 'b', mark: 'present' }];
  assert.deepEqual(AV.attendedOf(sheets, coach, '2026-12'), { a: 1, b: 1 });
});

test('other months and unposted lists are left out', () => {
  const sheets = [{ date: '2026-12-10', posted: false, courts: { 1: [{ pid: 'a', present: true }] } }, sheet('2026-11-30', [{ pid: 'a', present: true }])];
  assert.deepEqual(AV.attendedOf(sheets, [{ date: '2026-11-30', player: 'a', mark: 'present' }], '2026-12'), {});
});

test('the count is the Attended number of the Sessions view for the same player and month', async () => {
  const db = fakeDb({
    'players/a': { name: 'Ana A', status: 'active', enroll: { program: 'afterschool', plan: '3', days: ['mon', 'wed', 'fri'], start: '2026-11-01' } },
    'coachMarks/1': { date: '2026-12-14', player: 'a', mark: 'present', key: 'k' },
    'coachMarks/2': { date: '2026-12-16', player: 'a', mark: 'late', key: 'k' },
    'coachMarks/3': { date: '2026-12-18', player: 'a', mark: 'absent', key: 'k' }
  });
  const mv = await AV.month(db, '2026-12', [], '2026-12-20');
  const led = await LEDGER.forPlayer(db, 'a', '2026-12', '2026-12-20');
  assert.equal(mv.attended.a, 2);
  assert.equal(led.totals.attended, mv.attended.a);
  assert.equal(db._writes.length, 0);
});

test('a package reads left of total, the same numbers the ledger and Home get', async () => {
  const at = Date.parse('2026-12-10T15:00:00Z');
  const db = fakeDb({
    'players/s': { name: 'Sam S', status: 'active', enroll: { kind: 'pack', program: 'afterschool' }, purchases: [{ kind: 'pack', sessions: 8, at }] },
    'familyDays/1': { player: 's', kind: 'book', date: '2027-01-04', sessions: ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08', '2027-01-11'] },
    'players/n': { name: 'No Pack', status: 'active' }
  });
  const mv = await AV.month(db, '2026-12', ['s', 'n', 'ghost', ''], '2026-12-17');
  assert.deepEqual(Object.keys(mv.packs), ['s']);
  assert.equal(mv.packs.s.left, 2); assert.equal(mv.packs.s.of, 8);
  const led = await LEDGER.forPlayer(db, 's', '2026-12', '2026-12-17');
  assert.equal(led.pack.left, mv.packs.s.left); assert.equal(led.pack.of, mv.packs.s.of);
});

test('a mark answers with who marked, so the roster can say "Marked by" at once', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'attend.js'), 'utf8');
  assert.ok(/words: MARKS\[m\], by: who\.name \|\| who\.email/.test(src));
  const portal = fs.readFileSync(path.join(__dirname, '..', '..', 'portal', 'index.html'), 'utf8');
  assert.ok(portal.includes("p.by = (o && o.by) || ''"));
  assert.ok(typeof ATTEND.mark === 'function');
});

test('the Admin page: a Sessions button for every player, the package line, and the engine count', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');
  assert.ok(html.includes('id="m-ledger">Sessions</button>'));
  assert.ok(html.includes("k.of+'-session pack · '+k.left+' of '+k.of+' left'"));
  assert.ok(html.includes('/api/admin/monthview?month='));
  assert.ok(html.includes('if(MV.attended&&MV.month===iso(TODAY).slice(0,7))return MV.attended[pid]||0'));
  /* App Testing, 9:37 PM: the list stayed stale after a reload. The load waits for the sign-in and the roster and asks again by itself. */
  assert.ok(html.includes("if(!ready){if(MV.tries<40&&!MV.timer)"));
  assert.ok(html.includes("if(p.packTotal>0)mvOne(pid,mvRedraw(app))"));
  assert.ok(html.includes('Marked by the coaches, not on a list above'));
});
