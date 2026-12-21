'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const N = require('../lib/notices');
const PUSH = require('../lib/push');
const SMS = require('../lib/sms');
const NOTIFY = require('../lib/notify');
const { fakeDb } = require('./fake-db');

/* Notifications for the parents (Nov 22, 2026). Invented families; the phones and JustCall are stand-ins. */
const SUB = (n) => ({ endpoint: 'https://push.example.test/send/' + n + '-abcdefghij', keys: { p256dh: 'BPc0'.repeat(20), auth: 'authauthauthauth' } });
const at = (s) => Date.parse(s);                                       // 2026-12-10T15:00Z = 10 am in Florida
const seed = () => ({
  'settings/notify': { justcallKey: 'k', justcallSecret: 's', justcallNumber: '+15614030008', textsOn: true },
  'players/as-ada': { name: 'Ada Example', group: 'as', status: 'active' },
  'players/as-ada/private/contact': { email: 'Pat@Example.test', guardian: 'Pat Example', logins: [{ email: 'sam@example.test', name: 'Sam Example' }] },
  'players/u10-bo': { name: 'Bo Sample', group: 'u10', status: 'active', purchases: [{ kind: 'camp', camp: 'wiu10' }] },
  'players/u10-bo/private/contact': { email: 'lee@example.test', guardian: 'Lee Sample', phone: '(561) 555-0102' },
  'players/u10-bo/private/sms': { optIn: true, at: 1, source: 'enroll', phone: '+15615550102' },
  'players/ft-cy': { name: 'Cy Trial', group: 'ft', status: 'active' },
  'players/ft-cy/private/contact': { email: 'kim@example.test', guardian: 'Kim Trial', phone: '(561) 555-0103' },
  'players/ft-cy/private/sms': { optIn: true, at: 1, source: 'enroll', phone: '+15615550103' },
  'players/old-dee': { name: 'Dee Gone', group: 'as', status: 'finished' },
  'players/old-dee/private/contact': { email: 'gone@example.test' }
});
const OWNER = { email: 'owner@example.test', name: 'Owner', owner: true, texting: true };
async function setup(now) {
  PUSH._reset(); NOTIFY.forget(); const db = fakeDb(seed()); N._clock(() => at(now));
  await PUSH.subscribe(db, { email: 'pat@example.test' }, { subscription: SUB(1) });
  const pushes = []; PUSH._useSender(async (sub, payload) => { pushes.push([sub.endpoint, JSON.parse(payload)]); });
  const texts = []; SMS._useFetch(async (url, o) => { const b = JSON.parse(o.body); texts.push(b); return { ok: true, status: 200, json: async () => ({ data: { id: 'jc_' + texts.length } }) }; });
  return { db, pushes, texts };
}
const fast = { textBudgetMs: 10000, textDelayMs: 0 };
const done = () => { PUSH._useSender(null); SMS._useFetch(null); N._clock(null); };

test('notices: the families are the live players\' parents, with every e-mail that signs in', async () => {
  const { db } = await setup('2026-12-01T15:00:00Z');
  const dir = await N.directory(db); assert.equal(dir.length, 3);
  const pat = dir.find((f) => f.key === 'pat@example.test'); assert.deepEqual(Array.from(pat.emails).sort(), ['pat@example.test', 'sam@example.test']);
  assert.equal((await N.count(db, { kind: 'news', group: '' })).families, 3);
  assert.deepEqual(await N.count(db, { kind: 'weather', group: 'u10', text: true }), { families: 1, app: 0, text: 1 });
  assert.deepEqual(await N.count(db, { kind: 'camp', group: 'nocamp', camp: 'wi13' }), { families: 2, app: 0, text: 0 }, 'the family that bought the camp is left out, a camp never goes by text, and a camp buzzes no phone unless the family switched camps on (owners, Dec 20, 2026)');
  done();
});

test('notices: weather goes to the phones now, a text to the families without the app, and it sits behind the bell', async () => {
  const { db, pushes, texts } = await setup('2026-12-01T15:00:00Z');
  const out = await N.create(db, OWNER, { kind: 'weather', title: 'Rain delay', body: 'We are watching the weather.', text: true }, fast);
  assert.deepEqual(out.stats, { families: 3, app: 1, phones: 1, text: 2 });
  assert.equal(pushes.length, 1); assert.equal(pushes[0][1].title, 'Rain delay'); assert.equal(pushes[0][1].url, '/family#notices');
  assert.deepEqual(texts.map((t) => t.contact_number).sort(), ['+15615550102', '+15615550103']); assert.match(texts[0].body, /^Rain delay\. We are watching the weather\./);
  const sam = await N.forFamily(db, 'Sam@example.test'); assert.equal(sam.unread, 1); assert.equal(sam.items[0].title, 'Rain delay');
  N._clock(() => at('2026-12-01T15:05:00Z')); await N.markRead(db, 'sam@example.test'); assert.equal((await N.forFamily(db, 'sam@example.test')).unread, 0);
  assert.equal((await N.forFamily(db, 'pat@example.test')).unread, 1, 'each parent has their own read mark');
  assert.equal((await N.forFamily(db, 'gone@example.test')).items.length, 0);
  done();
});

test('notices: a parent who switched a kind off does not get it; no texting permission, no text', async () => {
  const { db, pushes, texts } = await setup('2026-12-01T15:00:00Z');
  assert.deepEqual((await N.setPrefs(db, 'pat@example.test', { weather: false, junk: true })).prefs, { weather: false, events: false, camps: false, text: true, notes: true, rain: true, answers: true, pay: true, pack: true, coach: true, sched: false });
  await N.setPrefs(db, 'lee@example.test', { text: false });
  const out = await N.create(db, { email: 'dir@example.test', name: 'Director', director: true }, { kind: 'weather', title: 'Courts closed today', body: 'Sessions are off.', text: true }, fast);
  assert.equal(pushes.length, 0); assert.equal(texts.length, 0); assert.equal(out.stats.families, 3);
  assert.equal((await N.forFamily(db, 'pat@example.test')).items.length, 1, 'switched off: no phone notification, but it waits behind the bell (owners, Dec 20, 2026)'); assert.equal((await N.forFamily(db, 'sam@example.test')).items.length, 1);
  const out2 = await N.create(db, OWNER, { kind: 'weather', title: 'We are back on', body: 'Sessions are on.', text: true }, fast);
  assert.equal(out2.stats.text, 1); assert.deepEqual(texts.map((t) => t.contact_number), ['+15615550103'], 'the parent who said no texts is left alone');
  await assert.rejects(() => N.create(db, OWNER, { kind: 'news', title: '', body: 'x' }), /title/);
  await assert.rejects(() => N.create(db, OWNER, { kind: 'camp', group: 'nocamp', camp: 'nope', title: 'Camp', body: 'x' }), /camp/);
  done();
});

test('notices: one given a time waits for the clock, can be cancelled, and reminds the evening before', async () => {
  const { db, pushes } = await setup('2026-12-01T15:00:00Z');
  for (const e of ['pat@example.test', 'sam@example.test', 'lee@example.test', 'kim@example.test']) await N.setPrefs(db, e, { events: true });   // events buzz only where switched on (owners, Dec 20, 2026)
  const a = await N.create(db, OWNER, { kind: 'event', group: 'as', title: 'Mental session', body: 'Wednesday at 5 PM in the clubhouse.', date: '2026-12-09', sendAt: at('2026-12-02T15:00:00Z'), remind: true, post: true });
  const b = await N.create(db, OWNER, { kind: 'news', title: 'Later', body: 'x', sendAt: at('2026-12-03T15:00:00Z') });
  assert.ok(a.scheduled && b.scheduled); assert.equal(pushes.length, 0);
  assert.equal((await db.collection('familyNews').get()).docs.length, 1, 'the event also shows in Coming up');
  let l = await N.list(db, OWNER); assert.equal(l.scheduled.length, 2); assert.equal(l.sent.length, 0); assert.equal(l.texting, true);
  await N.cancel(db, OWNER, { id: b.id }); await assert.rejects(() => N.cancel(db, OWNER, { id: b.id }), /already/);
  assert.deepEqual(await N.tick(db), { sent: 0, reminders: 0, camps: 0, texts: 0 });
  N._clock(() => at('2026-12-02T15:01:00Z')); assert.equal((await N.tick(db)).sent, 1); assert.equal(pushes.length, 1);
  assert.equal((await N.tick(db)).sent, 0, 'once');
  l = await N.list(db, OWNER); assert.deepEqual(l.waitingReminders.map((x) => x.date), ['2026-12-09']);
  N._clock(() => at('2026-12-08T17:00:00Z')); assert.equal((await N.tick(db)).reminders, 0, 'noon is not the evening');
  N._clock(() => at('2026-12-08T23:10:00Z')); assert.equal((await N.tick(db)).reminders, 1);
  assert.equal(pushes.length, 2); assert.equal(pushes[1][1].title, 'Tomorrow: Mental session');
  assert.equal((await N.tick(db)).reminders, 0); assert.equal((await N.forFamily(db, 'pat@example.test')).items.length, 2);
  assert.equal((await N.forFamily(db, 'kim@example.test')).items.length, 0, 'Full Time was not in the group');
  done();
});

test('notices: a camp reminds by itself ten and three days before, only the families not signed up, unless switched off', async () => {
  const { db, pushes } = await setup('2026-12-11T15:00:00Z');                  // Winter Camp starts Dec 21
  for (const e of ['pat@example.test', 'sam@example.test', 'lee@example.test', 'kim@example.test']) await N.setPrefs(db, e, { camps: true });    // camps buzz only where switched on (owners, Dec 20, 2026)
  const t = await N.tick(db); assert.equal(t.camps, 1); assert.equal(pushes.length, 1);
  assert.match(pushes[0][1].title, /Winter Camp 2026 starts in 10 days/); assert.equal(pushes[0][1].url, '/enroll?camp=wi13');
  assert.equal((await N.tick(db)).camps, 0);
  assert.equal((await N.forFamily(db, 'lee@example.test')).items.length, 0, 'already signed up');
  assert.equal((await N.forFamily(db, 'kim@example.test')).items.length, 1);
  N._clock(() => at('2026-12-12T15:00:00Z')); assert.equal((await N.tick(db)).camps, 0);
  await N.saveSettings(db, OWNER, { campAuto: false });
  N._clock(() => at('2026-12-18T15:00:00Z')); assert.equal((await N.tick(db)).camps, 0);
  await N.saveSettings(db, OWNER, { campAuto: true }); assert.equal((await N.tick(db)).camps, 1);
  N._clock(() => at('2026-12-18T08:00:00Z')); const l = await N.list(db, OWNER); assert.equal(l.sent.filter((x) => x.auto).length, 2); assert.equal(l.sent[0].by, '');
  done();
});

test('events: one that repeats every other week shows its next day, takes sign-ups per day, and reminds the people on the list', async () => {
  const NEWS = require('../lib/news'); const { db, pushes } = await setup('2026-11-22T15:00:00Z'); NEWS._clock(() => at('2026-11-22T15:00:00Z'));
  const a = await NEWS.add(db, OWNER, { kind: 'event', title: 'Mental session', body: 'In the clubhouse.', date: '2026-11-25', repeat: 'biweekly', time: '5:00 PM', signup: true, quiet: true });
  assert.equal(NEWS.nextOf({ date: '2026-11-25', repeat: 'biweekly' }, '2026-11-26'), '2026-12-09'); assert.equal(NEWS.nextOf({ date: '2026-11-25', repeat: 'biweekly', end: '2026-12-01' }, '2026-11-26'), '');
  const P = [{ id: 'as-ada', name: 'Ada Example', group: 'as' }];
  let n = await NEWS.forFamily(db, ['as'], '2026-11-22', P); assert.deepEqual([n[0].date, n[0].repeatLabel, n[0].time, n[0].signup, n[0].signed], ['2026-11-25', 'Every other week', '5:00 PM', true, []]);
  await assert.rejects(() => NEWS.signup(db, { email: 'pat@example.test' }, { id: a.id, player: 'someone-else' }, P), /Which player/);
  assert.deepEqual(await NEWS.signup(db, { email: 'Pat@example.test' }, { id: a.id, player: 'as-ada' }, P), { ok: true, date: '2026-11-25', on: true, title: 'Mental session' });
  n = await NEWS.forFamily(db, ['as'], '2026-11-22', P); assert.deepEqual(n[0].signed, ['as-ada']);
  assert.deepEqual((await NEWS.list(db)).coming[0].going, ['Ada Example']);
  N._clock(() => at('2026-11-24T23:10:00Z')); const t = await N.tick(db); assert.equal(t.reminders, 1); assert.equal(pushes.length, 1); assert.equal(pushes[0][1].title, 'Tomorrow: Mental session');
  assert.equal((await N.tick(db)).reminders, 0, 'once'); assert.equal((await N.forFamily(db, 'kim@example.test')).items.length, 0, 'only the people on the list');
  n = await NEWS.forFamily(db, ['as'], '2026-11-26', P); assert.deepEqual([n[0].date, n[0].signed], ['2026-12-09', []], 'the next day starts with an empty list');
  await NEWS.signup(db, { email: 'pat@example.test' }, { id: a.id, player: 'as-ada', on: false }, P); NEWS._clock(null); done();
});

test('make-ups: a day away next month gives a make-up for next month, to place as soon as it is marked', () => {
  const F = require('../lib/family');
  const days = [{ date: '2026-12-03', kind: 'away' }];
  assert.deepEqual(F.makeupMonths(days, 0, '2026-11-22'), { '2026-11': { left: 0, until: '2026-11-30' }, '2026-12': { left: 1, until: '2026-12-31' } });
  assert.deepEqual(F.makeupMonths(days.concat([{ date: '2026-12-02', kind: 'makeup' }]), 1, '2026-11-22'), { '2026-11': { left: 0, until: '2026-11-30' } });   // Dec 15: a session missed without canceling earns no make-up
  assert.deepEqual(F.makeupMonths([{ date: '2027-01-05', kind: 'away' }], 0, '2026-12-20'), { '2026-12': { left: 0, until: '2026-12-31' }, '2027-01': { left: 1, until: '2027-01-31' } });
});

test('breaks: the family calendar gets the breaks ahead by name, with the camp that runs in them', () => {
  const b = require('../lib/family').breaksAhead('2026-11-23');
  assert.deepEqual(b[0], { from: '2026-11-23', to: '2026-11-27', label: 'Thanksgiving break', off: 'November', camp: { title: 'Thanksgiving Camp 2026', id: 'tg13' } });
  assert.equal(b[1].label, 'Winter break'); assert.equal(b[1].off, 'December'); assert.equal(require('../lib/family').breaksAhead('2026-11-28')[0].label, 'Winter break');
});

test('a notice for one family is kept behind the bell: only that family sees it, and Admin\'s list of broadcasts does not', async () => {
  const { fakeDb } = require('./fake-db'); const db = fakeDb({});
  N._clock(() => Date.parse('2026-12-17T18:00:00Z'));
  const id = await N.personal(db, 'Sam@Example.test', { title: 'Sam M. has 2 sessions left', body: 'Sam M. has 2 sessions left in the Tester package.', url: '/family' });
  assert.ok(id);
  const sam = await N.forFamily(db, 'sam@example.test'); assert.equal(sam.items.length, 1); assert.equal(sam.items[0].title, 'Sam M. has 2 sessions left'); assert.equal(sam.unread, 1);
  assert.equal((await N.forFamily(db, 'other@example.test')).items.length, 0);
  assert.equal((await N.list(db, { email: 'owner@example.test' })).sent.length, 0);
  assert.equal(await N.personal(db, 'sam@example.test', { title: '' }), null);
  N._clock();
});

test('what buzzes the phone of a parent (owners, Dec 20, 2026): on for rain, answers, payments, about to run out and the coach; schedule confirmations wait behind the bell; staff notices are not touched', async () => {
  const K = require('../lib/famkinds'); const fam = (tag) => K.kindOf({ url: '/family', tag });
  assert.equal(fam('rain-2026-12-20'), 'rain'); assert.equal(fam('makeup'), 'answers'); assert.equal(fam('request-abc'), 'answers'); assert.equal(fam('payment'), 'pay'); assert.equal(fam('walkin'), 'pay');
  assert.equal(fam('pack-p1'), 'pack'); assert.equal(fam('credit-p1'), 'pack'); assert.equal(fam('chat-p1'), 'coach'); assert.equal(fam('makeup-p1'), 'sched'); assert.equal(fam('private-x1'), 'sched'); assert.equal(fam('weeknote'), '');
  assert.equal(K.kindOf({ url: '/portal', tag: 'private-x1' }), '', 'a coach keeps every notification'); assert.equal(K.kindOf({ url: '/family', tag: 'call-1', ring: true }), '', 'a call always rings');
  assert.equal(K.wants({}, 'rain'), true); assert.equal(K.wants({}, 'sched'), false); assert.equal(K.wants({ sched: true }, 'sched'), true); assert.equal(K.wants({ pay: false }, 'pay'), false);
  const { fakeDb } = require('./fake-db'); const PUSH = require('../lib/push'); const db = fakeDb({ 'pushSubs/a': { email: 'pat@example.test', endpoint: 'https://push.example/a', keys: {} } });
  const held = await PUSH.send(db, ['pat@example.test'], { title: 'Make-up booked', body: 'x', url: '/family', tag: 'makeup-p1' }); assert.equal(held.sent, 0); assert.equal(held.held, 1);
});

test('welcome cards (owners, Dec 20, 2026): a family is new until it closes the cards, on any phone', async () => {
  const { fakeDb } = require('./fake-db'); const db = fakeDb({});
  assert.equal((await N.forFamily(db, 'new@example.test')).welcomed, false);
  await N.setPrefs(db, 'new@example.test', { welcomed: true });
  assert.equal((await N.forFamily(db, 'new@example.test')).welcomed, true);
});
