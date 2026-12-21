/* R-015 walk-in on the coach's phone roster (Antonio, Dec 17, 2026: yes, with a billing choice).
   Found by search or typed as somebody new; package, drop-in, free (an owner approves) or tryout; on the list, marked Present.
   Nothing is charged by the engine here. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { fakeDb } = require('./fake-db');
const AT = require('../lib/attend');

const DAY = '2026-12-16'; const KEY = '16-18-afterschool'; const opts = { today: DAY };
const db = fakeDb({
  'players/a': { name: 'Ana A', status: 'active', coach: 'Kim', enroll: { program: 'afterschool', plan: '3', days: ['mon', 'wed', 'fri'], time: '4:00 PM - 6:00 PM', start: '2026-11-01' } },
  'players/b': { name: 'Ben Pack', status: 'active', coach: 'Kim', purchases: [{ kind: 'pack', sessions: 4, at: Date.parse('2026-12-10T15:00:00Z') }] },
  'players/c': { name: 'Cy Nopack', status: 'active' },
  'players/z': { name: 'Zed Finished', status: 'finished' }
});
const owner = { email: 'o@x.test', name: 'Olive Owner', owner: true, admin: true, keys: [] };
const desk = { email: 'd@x.test', name: 'Dee Desk', admin: true, keys: [] };
const list = async () => (await AT.roster(db, owner, { date: DAY })).sessions.find((s) => s.key === KEY).players;

test('search: two letters at least, active roster players only, names and no contact', async () => {
  assert.deepEqual((await AT.search(db, owner, { q: 'b' })).players, []);
  const r = (await AT.search(db, owner, { q: 'pack' })).players;
  assert.deepEqual(r.map((p) => p.name), ['Ben Pack', 'Cy Nopack']);
  assert.deepEqual(Object.keys(r[0]).sort(), ['group', 'id', 'name', 'pack']);
  assert.equal(r[0].pack, true); assert.equal(r[1].pack, false);
  assert.deepEqual((await AT.search(db, owner, { q: 'zed' })).players, []);
});

test('a billing choice is required, and only the four', async () => {
  await assert.rejects(AT.walkin(db, owner, { date: DAY, key: KEY, player: 'c' }, opts), (e) => e.code === 'billing');
  await assert.rejects(AT.walkin(db, owner, { date: DAY, key: KEY, player: 'c', billing: 'card' }, opts), (e) => e.code === 'billing');
});

test('drop-in: on the list, marked Present, written down "to bill", nothing charged', async () => {
  const out = await AT.walkin(db, owner, { date: DAY, key: KEY, player: 'c', billing: 'dropin' }, opts);
  assert.equal(out.status, 'to_bill');
  const row = (await list()).find((p) => p.id === 'c');
  assert.equal(row.mark, 'present'); assert.ok(/Walk-in · Drop-in/.test(row.note)); assert.equal(row.walkin, out.id);
  assert.ok(![...db._docs.keys()].some((k) => /^(charges|familyDays|enrollments|familyCredits)\//.test(k)));
});

test('the same player is not added twice, and a player already on the session is refused', async () => {
  await assert.rejects(AT.walkin(db, owner, { date: DAY, key: KEY, player: 'c', billing: 'tryout' }, opts), (e) => e.code === 'on_list');
  await assert.rejects(AT.walkin(db, owner, { date: DAY, key: KEY, player: 'a', billing: 'dropin' }, opts), (e) => e.code === 'on_list');
});

test('package: only with a session left; without one the coach is told to choose something else', async () => {
  const ok = await AT.walkin(db, owner, { date: DAY, key: KEY, player: 'b', billing: 'package' }, opts);
  assert.equal(ok.status, 'to_take');
  await AT.walkout(db, owner, { id: (await list()).find((p) => p.id === 'c').walkin }, opts);
  await assert.rejects(AT.walkin(db, owner, { date: DAY, key: KEY, player: 'c', billing: 'package' }, opts), (e) => e.code === 'no_package');
});

test('somebody new by name: drop-in, free or tryout, never a package', async () => {
  await assert.rejects(AT.walkin(db, owner, { date: DAY, key: KEY, name: 'New Kid', billing: 'package' }, opts), (e) => e.code === 'billing');
  const out = await AT.walkin(db, owner, { date: DAY, key: KEY, name: 'New Kid', billing: 'tryout' }, opts);
  assert.equal(out.status, 'ok'); assert.equal(out.player, 'guest-new-kid');
  assert.ok((await list()).some((p) => p.name === 'New Kid' && p.mark === 'present'));
});

test('free waits for an owner; only an owner decides', async () => {
  const out = await AT.walkin(db, owner, { date: DAY, key: KEY, name: 'Free Friend', billing: 'free' }, opts);
  assert.equal(out.status, 'needs_approval');
  assert.ok(/waiting for approval/.test((await list()).find((p) => p.name === 'Free Friend').note));
  await assert.rejects(AT.decide(db, desk, { id: out.id }), (e) => e.code === 'owner');
  assert.equal((await AT.decide(db, owner, { id: out.id })).status, 'approved');
  const tk = (await AT.marksOn(db, DAY)).walkins.find((w) => w.id === out.id);
  assert.equal(tk.status, 'approved'); assert.equal(tk.guest, true);
});

test('the desk writes down billed or taken; a billed walk-in is not taken off by the coach', async () => {
  const c = await AT.walkin(db, owner, { date: DAY, key: KEY, player: 'c', billing: 'dropin' }, opts);
  assert.equal((await AT.settle(db, desk, { id: c.id })).status, 'billed');
  await assert.rejects(AT.settle(db, desk, { id: c.id }), (e) => e.code === 'status');
  await assert.rejects(AT.walkout(db, owner, { id: c.id }, opts), (e) => e.code === 'billed');
  const b = (await list()).find((p) => p.id === 'b');
  assert.equal((await AT.settle(db, desk, { id: b.walkin })).status, 'taken');
});

test('taking a walk-in off removes the player and the mark', async () => {
  const id = (await list()).find((p) => p.name === 'New Kid').walkin;
  await AT.walkout(db, owner, { id }, opts);
  assert.ok(!(await list()).some((p) => p.name === 'New Kid'));
  assert.ok(!db._docs.has('coachMarks/' + id));
});

test('a walk-in is for today (or yesterday), not another day', async () => {
  await assert.rejects(AT.walkin(db, owner, { date: '2026-12-11', key: KEY, player: 'c', billing: 'dropin' }, opts), (e) => e.code === 'date');
});

test('the pages: the form on the roster and the list on the Admin attendance page', () => {
  const portal = fs.readFileSync(path.join(__dirname, '..', '..', 'portal', 'index.html'), 'utf8');
  for (const s of ['+ Add a walk-in', "api('roster/search'", "api('roster/walkin'", "api('roster/walkout'", "['guest', 'Guest'], ['tryout', 'Try-out'], ['client', 'Client']", 'kind: w.billing']) assert.ok(portal.includes(s), s);
  const admin = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');
  for (const s of ['Walk-ins added by the coaches', '/api/admin/walkin/decide', '/api/admin/walkin/settle', 'Nothing is charged from here']) assert.ok(admin.includes(s), s);
});

test('App Testing 9:41 PM: a walk-in who had said "Not coming" reads as a walk-in, not as away', async () => {
  const d2 = fakeDb({
    'players/a': { name: 'Ana A', status: 'active', coach: 'Kim', enroll: { program: 'afterschool', plan: '3', days: ['mon', 'wed', 'fri'], time: '4:00 PM - 6:00 PM', start: '2026-11-01' } },
    'players/b': { name: 'Ben Pack', status: 'active' }, 'players/c': { name: 'Cy Nopack', status: 'active' },
    'familyDays/1': { player: 'c', date: DAY, kind: 'away' }
  });
  const out = await AT.walkin(d2, owner, { date: DAY, key: KEY, player: 'c', billing: 'dropin' }, opts);
  assert.equal(out.by, 'Olive Owner');
  const row = (await AT.roster(d2, owner, { date: DAY })).sessions.find((x) => x.key === KEY).players.find((p) => p.id === 'c');
  assert.equal(row.away, false); assert.ok(/^Walk-in · Drop-in/.test(row.note)); assert.equal(row.mark, 'present');
});

test('App Testing 9:41 PM: the roster draws the walk-in at once, before it loads again', () => {
  const portal = fs.readFileSync(path.join(__dirname, '..', '..', 'portal', 'index.html'), 'utf8');
  assert.ok(portal.includes("x.players.push({ id: o.player, name: o.name || w.pick.name"));
});
