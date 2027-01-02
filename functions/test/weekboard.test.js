'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const { fakeDb } = require('./fake-db'); const WB = require('../lib/weekboard'); const CAL = require('../lib/calendar');
const own = { owner: true, email: 'owner@x.com', name: 'Olive Owner', keys: [] };
const kid = (name, programName, time, days, more) => Object.assign({ name, status: 'active', enroll: { programName, time, days } }, more || {});
const ALL5 = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
function seed() { return { 'players/a': kid('Ana Rivers', 'Full Time', '7:45 AM - 9:45 AM', ALL5, { utr: 9.1 }), 'players/b': kid('Ana Rosen', 'Full Time', '9:30 AM - 11:30 AM', ALL5), 'players/c': kid('Cleo Umber', 'Afterschool', '4:00 PM - 7:00 PM', ['Tue']),
  'players/d': kid('Dan Vale', '10 & Under Advanced', '4:30 PM - 6:30 PM', ['Mon'], { coach: 'Quinn' }), 'players/e': kid('Eve West', 'Full Time', '7:45 AM - 9:45 AM', ALL5, { startHeld: true }), 'players/s': kid('Sol Kick', 'Soccer', '5:00 PM - 6:30 PM', ['Tue']), 'familyDays/x': { player: 'a', date: '2027-01-12', kind: 'away' } }; }
function at(t, day) { const real = CAL.todayET; CAL.todayET = () => day; require('../lib/coachcal')._reset(); t.after(() => { CAL.todayET = real; require('../lib/coachcal')._reset(); }); }

test('week board: sign-ups fill the week by themselves, held and soccer players are left out', async (t) => {
  at(t, '2027-01-12'); const r = await WB.get(fakeDb(seed()), own, {}); assert.equal(r.week, '2027-01-11');
  assert.deepEqual(r.days[0].in, { '7:45': ['a'], '9:30': ['b'], '2:00': [], '4:00': ['d'] }); assert.deepEqual(r.days[1].in['4:00'], ['c']); assert.deepEqual(r.days[1].off, ['a']); assert.deepEqual(r.days[6].in['7:45'], []);
  assert.deepEqual(r.roster.map((p) => p.id), ['a', 'b', 'c', 'd']); assert.deepEqual(r.roster.map((p) => p.short), ['Ana Ri', 'Ana Ro', 'Cleo U', 'Dan V']); assert.equal(r.roster[3].group, '10 & Under'); assert.equal(r.roster[2].group, 'After School'); assert.equal(r.roster[0].utr, 9.1);
});
test('week board: only what changed is saved, two people do not undo each other, bad input is dropped', async (t) => {
  at(t, '2027-01-12'); const db = fakeDb(seed()); const week = '2027-01-11';
  await WB.save(db, own, { week, group: { b: { gr: 'Girls ITF Pro', co: 'Quinn' }, 'g:Rosa': { gr: 'Girls ITF Pro', n: 'Rosa', co: 'Stranger' }, zzz: { gr: 'X' } }, p: { b: { st: 'part', a: 2, d: [{ s: ['9:30', '2:00', '11:11'] }, { m: '?', s: ['9:30'] }] } } });
  await WB.save(db, own, { week, y: { '0_9:30': { c: { 1: ['b', 'nobody', 'b'], 2: ['b', 'g:Rosa'], 99: ['a'] }, g: { 1: 0, 2: 7 }, s: [{ g: 'Full Time', k: ['Quinn', 'Stranger'] }], x: ['g:Rosa'] }, '9_9:30': {}, '0_5:00': {} } });
  const r = await WB.get(db, own, { week }); assert.deepEqual(Object.keys(r.group).sort(), ['b', 'g:Rosa']); assert.equal(r.group['g:Rosa'].g, true); assert.equal(r.group.b.co, 'Quinn'); assert.equal(r.group['g:Rosa'].co, undefined); assert.deepEqual(r.names.map((x) => x.n), ['Girls ITF Pro', 'Boys ITF Pro', 'Under 14', 'After School', '10 & Under']);
  assert.equal(r.p.b.st, 'part'); assert.deepEqual(r.p.b.d[0], { s: ['9:30', '2:00'], m: '' }); assert.deepEqual(r.p.b.d[1], { s: [], m: '?' }); assert.equal(r.p.b.d.length, 7);
  assert.deepEqual(Object.keys(r.y), ['0_9:30']); assert.deepEqual(r.y['0_9:30'].c, { 1: ['b'], 2: ['g:Rosa'] }); assert.deepEqual(r.y['0_9:30'].g, { 1: 0 }); assert.deepEqual(r.y['0_9:30'].s[0].k, ['Quinn']);
  assert.equal(r.days[0].start['7:45'], '7:45 AM'); assert.equal(r.rev, '1.2'); assert.equal((await WB.rev(db, own, { week })).rev, '1.2');
  await WB.save(db, own, { week, y: { '0_9:30': { c: { 1: ['b'] }, n: ['b', 'nobody'], w: ['a', 'b'], f: 1 } } }); const fin = (await WB.get(db, own, { week })).y['0_9:30']; assert.deepEqual(fin.n, ['b']); assert.deepEqual(fin.w, ['a'], 'who came without a court stays on the final list'); assert.equal(fin.f.by, 'Olive Owner');
  await WB.save(db, own, { week, y: { '0_9:30': null } }); assert.deepEqual((await WB.get(db, own, { week })).y, {}, 'undone: the session fills by itself again');
  await WB.save(db, own, { week, group: { b: { gr: 'Girls' } }, m: { Girls: { h: '9:30', c: ['Quinn', 'Nobody'], a: true, i: 0 }, 'Under 14': null } }); const gs = await WB.get(db, own, { week }); assert.deepEqual(gs.names.find((x) => x.n === 'Girls'), { n: 'Girls', h: '9:30', c: ['Quinn'], a: true }); assert.equal(gs.names.length, 5); assert.ok(!gs.names.some((x) => x.n === 'Under 14')); assert.equal(gs.group.b.gr, 'Girls');
  await WB.save(db, own, { week, group: { b: null } }); assert.equal((await WB.get(db, own, { week })).names.length, 5); assert.deepEqual(Object.keys((await WB.get(db, own, { week })).group), ['g:Rosa']);
  assert.ok(db._writes.every((w) => w.path.startsWith('weekBoards/')), 'nothing outside the week board is written');
  await WB.save(db, own, { week, p: { a: { st: 'done', d: [] } } }); await WB.save(db, own, { week, p: { a: null } }); assert.equal((await WB.get(db, own, { week })).p.a, undefined, 'back to the sign-ups');
  const next = await WB.get(db, own, { week: '2027-01-18' }); assert.deepEqual(next.p, {}, 'a new week starts empty'); assert.equal(next.last.b.st, 'part');
});
test('week board: for the coaches, a week starts on a Monday, old weeks are closed', async (t) => {
  at(t, '2027-01-12'); const db = fakeDb(seed()); const coach = { email: 'c@x.com', name: 'Coach', keys: [] };
  for (const f of [WB.get, WB.save, WB.rev]) { await assert.rejects(() => f(db, null, {}), /for the coaches/); await assert.doesNotReject(() => f(db, coach, {})); } await assert.rejects(() => WB.get(db, own, { week: '2027-01-12' }), /Monday/); await assert.rejects(() => WB.save(db, own, { week: '2026-12-07' }), /this week/);
});
test('week board: a save on an older copy is refused, a new group name reaches the other weeks', async (t) => {
  at(t, '2027-01-12'); const db = fakeDb(seed()); const week = '2027-01-11'; const one = await WB.save(db, own, { week, rev: '0.0', group: { 'g:A/B': { gr: 'Under 14' } } }); assert.equal(one.rev, '1.0');
  await assert.rejects(() => WB.save(db, own, { week, rev: '0.0', group: { b: { gr: 'Under 14' } } }), (e) => e.status === 409); assert.deepEqual(Object.keys((await WB.get(db, own, { week })).group), ['g:A/B']);
  await WB.save(db, own, { week: '2027-01-18', y: { '0_4:00': { c: { 1: ['b'] }, g: { 1: 0 }, s: [{ g: 'Under 14', k: [] }], t: 'Bring new balls' } } });
  await WB.save(db, own, { week, m: { 'Under 14': null, U14: { h: '4:00', c: [], a: true, i: 2 } }, rename: [{ from: 'Under 14', to: 'U14' }] }); const n = (await WB.get(db, own, { week: '2027-01-18' })); assert.equal(n.y['0_4:00'].s[0].g, 'U14'); assert.equal(n.y['0_4:00'].t, 'Bring new balls'); assert.equal(n.names[2].n, 'U14');
});

test('week board: away, type, second coach and a corrected name are kept; a year ahead can be planned; a week that is over keeps its groups', async (t) => {
  at(t, '2027-01-12'); const db = fakeDb(seed()); const G = { gr: 'Girls ITF Pro', k: 'f', n: 'Anna Rivers', aw: { f: '2027-01-11', t: '' } };
  await WB.save(db, own, { week: '2027-01-11', group: { a: G, c: { gr: 'After School' } }, p: { a: { st: 'no', d: [{ s: ['9:30'] }] } } });
  let r = await WB.get(db, own, { week: '2027-01-11' }); assert.deepEqual(r.group.a, G); assert.equal(r.p.a.st, 'no'); assert.equal(r.roster.find((p) => p.id === 'a').name, 'Anna Rivers'); assert.equal((await db.doc('players/a').get()).data().name, 'Ana Rivers');
  await WB.save(db, own, { week: '2027-04-12', p: { c: { st: 'done', d: [{ s: ['4:00'] }] } } }); await assert.rejects(WB.save(db, own, { week: '2028-03-06', p: {} }), { status: 400 });
  await WB.save(db, own, { week: '2027-01-11', group: { a: { gr: 'Girls ITF Pro', aw: { f: 'soon', t: 'x' }, k: 'zz', c2: 'Nobody' } } }); assert.deepEqual((await WB.get(db, own, {})).group.a, { gr: 'Girls ITF Pro' });
  CAL.todayET = () => '2027-01-26'; await WB.save(db, own, { week: '2027-01-25', group: { a: null } });
  assert.equal((await WB.get(db, own, { week: '2027-01-25' })).group.a, undefined); assert.equal((await WB.get(db, own, { week: '2027-01-11' })).group.a.gr, 'Girls ITF Pro'); assert.equal((await WB.get(db, own, { week: '2027-01-18' })).group.a.gr, 'Girls ITF Pro');
});

test('week board: blocked courts and pointers about a player are kept one by one, bad ones are dropped', async (t) => {
  at(t, '2027-01-12'); const db = fakeDb(seed()); const week = '2027-01-11';
  await WB.save(db, own, { week, b: { '0_9:30|S': { r: 'rent', n: 'John Smith' }, '0_9:30|3': { r: 'zz', n: '' }, '0_9:30|99': { r: 'fix' }, '9_9:30|1': { r: 'fix' } }, t: { a: 'Needs clay', nobody: 'x' }, group: { b: { gr: 'Girls ITF Pro', nt: 'Needs matches' } } });
  let r = await WB.get(db, own, { week }); assert.deepEqual(Object.keys(r.b).sort(), ['0_9:30|3', '0_9:30|S']); assert.equal(r.b['0_9:30|S'].n, 'John Smith'); assert.equal(r.b['0_9:30|3'].r, 'hold'); assert.deepEqual(r.t, { a: 'Needs clay' }); assert.equal(r.group.b.nt, 'Needs matches');
  await WB.save(db, own, { week, b: { '0_9:30|3': null }, t: { a: null } }); r = await WB.get(db, own, { week }); assert.deepEqual(Object.keys(r.b), ['0_9:30|S']); assert.deepEqual(r.t, {});
});

test('week board: who has the same note open, and what they have not finished', async (t) => {
  at(t, '2027-01-12'); const db = fakeDb(seed()); const week = '2027-01-11', two = { email: 'two@x.com', name: 'Tess Two' }; const say = (w, id, o) => WB.live(db, w, Object.assign({ week, slot: '0_9:30', id }, o));
  let r = await say(own, 'aaaaaa', { v: '1. Ana', w: true }); assert.deepEqual(r.l, []); assert.equal(r.rev, '0.0');
  r = await say(two, 'bbbbbb', {}); assert.deepEqual(r.l, [{ n: 'Olive', v: '1. Ana', w: true }]); r = await say(own, 'cccccc', {}); assert.equal(r.l.find((x) => x.n === 'Olive').me, true); assert.equal(r.l.length, 2);
  r = await say(two, 'bbbbbb', { slot: '0_2:00' }); assert.deepEqual(r.l, []); await say(own, 'cccccc', { off: true }); r = await say(own, 'aaaaaa', {}); assert.deepEqual(r.l, []);
  await say(two, 'bbbbbb', {}); const real = Date.now; Date.now = () => real() + 13000; try { assert.deepEqual((await say(own, 'aaaaaa', {})).l, []); } finally { Date.now = real; }
  assert.equal((await say(own, 'aaaaaa', { scr: 'dvh 800', dev: 'iPhone', look: true })).scr.iphone.s, 'dvh 800'); assert.equal((await say({ email: 'two@x.com', name: 'T' }, 'dddddd', { look: true })).scr, undefined);
  await assert.rejects(say(own, 'x', {})); await assert.rejects(say({}, 'aaaaaa', {})); await assert.rejects(say(own, 'aaaaaa', { slot: '9_1:00' }));
});
