/* Tryouts, step by step (owners, Dec 21 and 22, 2026): lib/tryouts.js */
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('fs'); const path = require('path');
const { fakeDb } = require('./fake-db'); const T = require('../lib/tryouts'); const NOTIFY = require('../lib/notify');
const et = (x) => Date.parse(x + '-05:00'); const reset = () => { if (NOTIFY.forget) NOTIFY.forget(); if (NOTIFY._reset) NOTIFY._reset(); };
const STAFF = { 'settings/notify': { rosterKey: 'k'.repeat(32) }, 'staff/kam@x.test': { name: 'Kamryn Taub', coachAs: 'Kamryn', role: 'director', active: true, pages: ['coach-portal', 'tryouts'] }, 'staff/gon@x.test': { name: 'Gonzalo V', role: 'admin', active: true, pages: ['backend'] },
  'staff/kate@x.test': { name: 'Kate Coach', coachAs: 'Kate', role: 'coach', active: true, pages: ['coach-portal'] }, 'staff/out@x.test': { name: 'Out Side', role: 'coach', active: true, pages: ['marketing'] } };
const kam = { email: 'kam@x.test', name: 'Kamryn Taub' }, kate = { email: 'kate@x.test', name: 'Kate Coach' };
const row = (o) => Object.assign({ id: 501, parent: 'Maria Lopez', player: 'Sofia, 9 (10 & Under Tennis (U10))', date: '2027-01-05', at: new Date(et('2027-01-05T16:30:00')).toISOString(), when: 'x', timeSet: true, pipedrive: 'https://proworldacademy.pipedrive.com/deal/9', practicalMessage: 'Hi Maria', practicalSent: false, directorIntroDraft: 'I am [your name]', preparedAt: '2027-01-03T15:00:00Z' }, o);

test('the feed: a tryout appears by itself, moves with Pipedrive, and only leaves after two hours; what a person typed stays', async () => {
  reset(); const db = fakeDb(Object.assign({}, STAFF, { 'tryouts/hand': { name: 'Leo Marsh', date: '2027-01-06', status: 'planned', checks: {}, phone: '555', createdAt: et('2027-01-02T10:00:00') } })); const calls = []; let list = [row(), row({ id: 'd77', player: 'Leo', date: '2027-01-06', at: '', timeSet: false })];
  T._useFetch(async (url, o) => { calls.push({ url, o }); return { ok: true, status: 200, json: async () => ({ ok: true, tryouts: list }) }; }); const now = et('2027-01-03T10:00:00');
  assert.deepEqual(await T.sync(db, { now }), { feed: 2, added: 1, moved: 0, cancelled: 0, back: 0 }); assert.equal(calls[0].o.headers['X-Roster-Key'].length, 32); assert.ok(!/key=/.test(calls[0].url));
  const get = async (id) => (await db.doc('tryouts/' + id).get()).data(); let t = await get('pd_501');
  assert.deepEqual([t.name, t.age, t.program, t.group, t.date, t.time, t.parent, t.status], ['Sofia', 9, 'u10', 'u10', '2027-01-05', '16:30', 'Maria Lopez', 'planned']);
  const hand = await get('hand'); assert.equal(hand.pd.id, 'd77', 'the one typed by hand is the same child and day: not doubled'); assert.equal(hand.phone, '555');
  await db.doc('tryouts/pd_501').set({ coach: 'Kate', checks: { confirmed: { done: false }, dayconfirm: { done: true } } }, { merge: true }); list = [row({ date: '2027-01-07', at: new Date(et('2027-01-07T16:30:00')).toISOString(), practicalSent: true })];
  assert.equal((await T.sync(db, { now: now + 1 })).moved, 1); t = await get('pd_501'); assert.deepEqual([t.date, t.coach, t.checks.dayconfirm.done, t.checks.confirmed.by], ['2027-01-07', 'Kate', false, 'Olivia']);
  list = []; await T.sync(db, { now: now + 1000 }); assert.equal((await get('pd_501')).status, 'planned', 'one empty read cancels nothing'); assert.equal((await T.sync(db, { now: now + 3 * 3600000 })).cancelled, 2); assert.equal((await get('pd_501')).status, 'cancelled');
  list = [row({ date: '2027-01-07', at: new Date(et('2027-01-07T16:30:00')).toISOString() })]; assert.equal((await T.sync(db, { now: now + 4 * 3600000 })).back, 1);
});

test('who is told, once each: the director when it is set, the same-day gate, one reminder an hour after the session', async () => {
  reset(); const day = '2027-01-05'; const base = { status: 'planned', date: day, time: '16:30', group: 'u10', program: 'u10', parent: 'Maria', checks: {}, createdAt: et('2027-01-03T10:00:00'), bookedAt: et('2027-01-03T10:00:00') };
  const db = fakeDb(Object.assign({}, STAFF, { 'tryouts/a': Object.assign({ name: 'Sofia', coach: 'Kate' }, base), 'tryouts/b': Object.assign({}, base, { name: 'Max', bookedAt: et(day + 'T09:00:00'), createdAt: et(day + 'T09:00:00') }), 'tryouts/c': Object.assign({}, base, { name: 'No Group', group: '', date: '2027-01-09' }) }));
  const said = []; const deps = (x) => ({ now: et(day + 'T' + x), tell: async (e, text) => said.push([e, text]) });
  await T.sweep(db, deps('10:00:00')); assert.equal(said.length, 3); const k = said.filter((x) => x[0] === 'kam@x.test'); assert.equal(k.length, 2); assert.match(k[0][1], /New tryout: Sofia \(U10\), Jan 5 at 4:30 PM\. Parent: Maria\./); assert.match(k[1][1], /only runs with practical information sent, waiver signed, coach assigned/); assert.match(said.find((x) => x[0] === 'gon@x.test')[1], /No group yet/);
  await T.sweep(db, deps('10:10:00')); assert.equal(said.length, 3, 'once');
  await T.sweep(db, deps('16:10:00')); const g = said.slice(3); assert.deepEqual(g.map((x) => x[0]).sort(), ['gon@x.test', 'kam@x.test']); assert.ok(g.every((x) => /Max .*does not run today/.test(x[1]))); await T.sweep(db, deps('16:20:00')); assert.equal(said.length, 5);
  await T.sweep(db, deps('18:50:00')); assert.equal(said.length, 5, 'the session ends at 6:00, the reminder is at 7:00'); await T.sweep(db, deps('19:00:00')); const r = said.slice(5); assert.deepEqual(r.map((x) => x[0]).sort(), ['kam@x.test', 'kate@x.test']); assert.ok(r.every((x) => /^Do not forget to follow up on the try-out\. Sofia:/.test(x[1])), 'and nobody is chased for the one that did not run');
  await T.sweep(db, deps('19:10:00')); assert.equal(said.length, 7); assert.equal(T.endH({ group: 'as', time: '16:00' }), 18.5); assert.equal(T.endH({ group: 'u10', time: '09:00' }), 10.5);
});

test('the ticks: waiver needs the file, coach needs a name, a same-day tryout does not start with a box open; no-show and rain go to Gonzalo through Olivia; the three lines reach both', async () => {
  reset(); const day = '2027-01-05'; const now = et(day + 'T15:00:00'); const files = {}; const posts = []; let up = true; const said = [];
  const db = fakeDb(Object.assign({}, STAFF, { 'tryouts/aaa': { name: 'Sofia', status: 'planned', date: day, time: '16:30', group: 'u10', coach: '', checks: {}, bookedAt: now, createdAt: now, pd: { id: '501' } }, 'tryouts/bbb': { name: 'Rainy', status: 'planned', date: day, group: 'u10', checks: {}, bookedAt: 1, pd: { id: 'd9' } } }));
  T._useFetch(async (url, o) => { posts.push([o.method, o.body]); if (!up) throw new Error('down'); return { ok: true, status: 200, json: async () => ({ ok: true }) }; });
  const deps = { now, tell: async (e, x) => said.push([e, x]), file: (p) => ({ save: async (b) => { files[p] = b; }, download: async () => [files[p]] }) }; const act = (b, who) => T.act(db, who || kam, Object.assign({ id: 'aaa' }, b), deps); const code = (c) => (e) => e.code === c;
  await assert.rejects(act({ do: 'tick', step: 'intro' }, { email: 'out@x.test', name: 'O' }), code('access')); await assert.rejects(act({ do: 'tick', step: 'forms' }), code('waiver')); await assert.rejects(act({ do: 'tick', step: 'coach' }), code('coach')); await assert.rejects(act({ do: 'status', status: 'came' }), code('blocked')); await assert.rejects(act({ do: 'coachform', saw: 'x', program: 'u10' }, kate), code('blocked'));
  await assert.rejects(act({ do: 'waiver', type: 'text/html', data: 'x' }), code('type')); await act({ do: 'waiver', type: 'image/jpeg', data: Buffer.alloc(900, 7).toString('base64') }); assert.equal((await act({ do: 'waiver-open' })).type, 'image/jpeg');
  await act({ do: 'tick', step: 'confirmed' }); await db.doc('tryouts/aaa').set({ coach: 'Kate' }, { merge: true }); await act({ do: 'tick', step: 'coach' }); assert.equal(said[0][0], 'kate@x.test');
  const t = (await db.doc('tryouts/aaa').get()).data(); assert.equal(t.checks.confirmed.by, 'Kamryn Taub'); assert.equal(t.checks.confirmed.at, now); assert.equal(T.blocked(t), false); await act({ do: 'call', date: day, time: '15:30' });
  said.length = 0; await act({ do: 'coachform', saw: 'Good hands, listens.', program: 'u8', flag: '' }, kate); assert.deepEqual(said.map((x) => x[0]).sort(), ['gon@x.test', 'kam@x.test']); assert.match(said[1][1], /Recommended: U8/); const t2 = (await db.doc('tryouts/aaa').get()).data(); assert.deepEqual([t2.status, t2.checks.report.done, t2.joinGroup], ['came', true, 'u10']);
  up = false; assert.equal((await act({ id: 'bbb', do: 'status', status: 'rain' })).gonzalo, false); up = true; await T.sweep(db, Object.assign({}, deps, { now: now + 600000 })); const b = (await db.doc('tryouts/bbb').get()).data(); assert.equal(b.reschedule.ok, true); assert.deepEqual(JSON.parse(posts.at(-1)[1]), { id: 'd9', outcome: 'rain' }); const n = posts.length; await act({ id: 'bbb', do: 'status', status: 'no-show' }); assert.equal(posts.length, n, 'one task, once');
});

test('practical information per program, and the page', async () => {
  reset(); const db = fakeDb(Object.assign({}, STAFF)); const i0 = await T.act(db, kate, { do: 'info' }); assert.equal(i0.can, false); assert.match(i0.arrival, /tennis courts/); assert.ok(Object.values(i0.programs).every((x) => !x.ready)); await assert.rejects(T.act(db, kate, { do: 'info-save', program: 'u10', text: 'x' }), (e) => e.code === 'director');
  await T.act(db, kam, { do: 'info-save', program: 'u10', text: 'Mon to Fri', bring: 'Racket' }); const i = await T.act(db, kam, { do: 'info' }); assert.equal(i.programs.u10.ready, true); assert.equal(i.programs.u8.ready, false); await assert.rejects(T.act(db, kam, { do: 'info-save', program: 'u8', pdf: 'javascript:1' }), (e) => e.code === 'pdf');
  const h = fs.readFileSync(path.join(__dirname, '..', '..', 'portal', 'index.html'), 'utf8'); for (const s of T.STEPS) assert.ok(h.includes(`{ id: '${s}',`), s); for (const k of Object.keys(T.PROGRAMS)) assert.ok(h.includes(`${k}: ['${T.PROGRAMS[k].label}', '${T.PROGRAMS[k].group}']`), k);
  const idx = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8'); assert.ok(idx.includes('exports.tryoutsTick = onSchedule')); T._useFetch();
});
