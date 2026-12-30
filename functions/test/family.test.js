'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const CAT = require('../lib/catalog');
const CHECKOUT = require('../lib/checkout');
const ROSTER = require('../lib/roster');
const NOTIFY = require('../lib/notify');
const FEED = require('../lib/feed');
const FAMILY = require('../lib/family');
const { fakeStripe } = require('./fake-stripe');
const { fakeDb } = require('./fake-db');

const PRICES = [];
for (const p of CAT.PROGRAMS) for (const pl of p.plans) PRICES.push({ id: 'price_' + pl.lookup, object: 'price', active: true, lookup_key: pl.lookup, type: 'recurring', recurring: { interval: 'month', interval_count: 1 }, unit_amount: pl.monthly * 100, product: p.product });
for (const [k, l] of Object.entries(CAT.oneTimeLines())) if (!l.byProduct) PRICES.push({ id: 'price_' + k, object: 'price', active: true, lookup_key: k, type: 'one_time', unit_amount: Math.round(l.price * 100), product: l.product });
const NOW_OCT13 = Date.UTC(2026, 9, 13, 14, 0, 0) / 1000;
const KEY = 'feed-key-that-is-long-enough-0123456789';
const SETTINGS = { 'settings/notify': { slackCoaches: 'https://hooks.slack.com/services/T/coaches', slackDesk: 'https://hooks.slack.com/services/T/desk', textsOn: false, rosterKey: KEY } };
const family = { player: { first: 'Ava', last: 'Torres', dob: '2014-05-02' }, parent: { name: 'Jane Torres', email: 'Jane.Torres@example.com', phone: '(561) 555-0101' }, agree: true, authorize: true };

function wire() { const sent = []; NOTIFY._useFetch(async (url, opts) => { sent.push({ url, body: JSON.parse(opts.body) }); return { ok: true, status: 200, text: async () => '' }; }); NOTIFY.forget(); FEED.forget(); return sent; }

/* a roster as the Monday sync and the front desk leave it: players with a parent under private/contact */
function seedRoster() {
  return Object.assign({
    'players/ft-liam-r': { name: 'Liam Rivera', shortName: 'Liam R.', group: 'ft', coach: 'Eric Samuelsson', status: 'active', source: 'monday', createdAt: 1 },
    'players/ft-liam-r/private/contact': { guardian: 'Maria Rivera', email: 'maria.rivera@example.com', phone: '5615550102', source: 'monday' },
    'players/as-mia-r': { name: 'Mia Rivera', shortName: 'Mia R.', group: 'as', coach: 'Kamryn Taub', status: 'active', source: 'coach', createdAt: 2 },
    'players/as-mia-r/private/contact': { guardian: 'Maria Rivera', email: 'maria.rivera@example.com', phone: '5615550102' },
    'players/u10-noah-k': { name: 'Noah Kim', group: 'u10', coach: '', status: 'away', source: 'monday' },
    'players/u10-noah-k/private/contact': { guardian: 'Dan Kim', email: 'dan.kim@example.com', phone: '' },
    'players/ft-old-p': { name: 'Old Player', group: 'ft', status: 'finished', source: 'monday' },
    'tryouts/t1': { name: 'Try Out', status: 'planned' }
  }, SETTINGS);
}

async function paidEnrollment(stripe, db, size) {
  await CHECKOUT.createMonthlySession(stripe, Object.assign({ kind: 'monthly', program: 'afterschool', plan: '3', days: ['Mon', 'Wed', 'Fri'], start: '2026-10-13', _today: '2026-10-13', _now: NOW_OCT13, idempotency: 'f1' }, family, size ? { player: Object.assign({}, family.player, { size }) } : {}));
  const session = stripe._db.sessions[stripe._db.sessions.length - 1];
  Object.assign(session, { status: 'complete', payment_status: 'paid', customer: stripe._db.customers[0], payment_intent: { id: 'pi_1', payment_method: 'pm_card_1' }, customer_details: { email: 'jane.torres@example.com' }, line_items: { data: [{ description: 'Afterschool start month', amount_total: 62400 }] } });
  const sub = await CHECKOUT.ensureEnrollment(stripe, session, () => {});
  const rec = await ROSTER.record(db, stripe, session, sub, { log: () => {}, mode: 'test' });
  return { session, sub, rec };
}

test('the roster feed: every player once with the parent attached, Monday-style status words, and rows the concierge can read', async () => {
  wire();
  const db = fakeDb(seedRoster());
  const stripe = fakeStripe({ prices: PRICES });
  await paidEnrollment(stripe, db);                      // Ava Torres, enrolled online, starting Oct 13
  const feed = await FEED.roster(db, { fresh: true });
  assert.equal(feed.source, 'proworld-backend');
  assert.equal(feed.counts.players, 5);                  // four seeded players + Ava; the try-out is not a family
  const byName = Object.fromEntries(feed.players.map((p) => [p.name, p]));
  assert.equal(byName['Liam Rivera'].parent.email, 'maria.rivera@example.com');
  assert.equal(byName['Liam Rivera'].statusWord, 'Active');
  assert.equal(byName['Noah Kim'].statusWord, 'Away');
  assert.equal(byName['Old Player'].statusWord, 'Finished');
  assert.equal(byName['Ava Torres'].parent.name, 'Jane Torres');
  assert.equal(byName['Ava Torres'].enroll.programName, 'Afterschool | Fall 2026');
  assert.deepEqual(byName['Ava Torres'].enroll.days, ['Mon', 'Wed', 'Fri']);
  const row = feed.rows.find((r) => r.name === 'Ava Torres');
  assert.equal(row.group, 'Active');
  assert.equal(row.columns.Phone, '(561) 555-0101');
  assert.equal(row.columns.Email, 'jane.torres@example.com');
  assert.equal(feed.counts.withEmail, 4);                 // Old Player has no contact on file
});

test('the roster feed refuses a missing or wrong key, and is off until an owner sets one', async () => {
  wire();
  const db = fakeDb(seedRoster());
  await assert.rejects(FEED.requireKey(db, { headers: {}, query: {} }), (e) => e.status === 401);
  await assert.rejects(FEED.requireKey(db, { headers: { 'x-roster-key': 'short' }, query: {} }), (e) => e.status === 401);
  await assert.rejects(FEED.requireKey(db, { headers: {}, query: { key: KEY } }), (e) => e.status === 401);   // never in the web address
  await FEED.requireKey(db, { headers: { 'x-roster-key': KEY }, query: {} });
  const off = fakeDb({ 'settings/notify': {} });
  await assert.rejects(FEED.requireKey(off, { headers: { 'x-roster-key': KEY }, query: {} }), (e) => e.status === 503);
  assert.ok(FEED.newKey().length >= FEED.MIN_KEY);
});

test('a parent signs in and sees exactly her players — by the e-mail on the roster and by her Stripe account', async () => {
  wire();
  const db = fakeDb(seedRoster());
  const stripe = fakeStripe({ prices: PRICES });
  await paidEnrollment(stripe, db);
  // Maria: two players on the roster from Monday and a coach, no Stripe yet
  const maria = await FAMILY.me(db, stripe, { email: 'maria.rivera@example.com', name: 'Maria Rivera' }, { today: '2026-10-13' });
  assert.deepEqual(maria.players.map((p) => p.name), ['Liam Rivera', 'Mia Rivera']);
  assert.equal(maria.players[0].coach, 'Eric');                       // first names only
  assert.equal(maria.players[0].groupLabel, 'Full Time');
  assert.equal(maria.players[0].enroll, null);                        // nothing through the engine yet
  assert.equal(maria.billing.customers.length, 0);
  assert.equal(maria.known, true);
  // Jane: enrolled online — found through the roster contact and through the Stripe customer
  const jane = await FAMILY.me(db, stripe, { email: 'jane.torres@example.com', name: '' }, { today: '2026-10-13' });
  assert.deepEqual(jane.players.map((p) => p.name), ['Ava Torres']);
  assert.equal(jane.players[0].enroll.programShort, 'Afterschool');
  assert.deepEqual(jane.players[0].enroll.days, ['Mon', 'Wed', 'Fri']);
  assert.equal(jane.billing.customers.length, 1);
  assert.equal(jane.billing.subscriptions.length, 1);
  assert.equal(jane.billing.subscriptions[0].plan, '3 Days per week');
  assert.equal(jane.name, 'Jane Torres');                             // from the Stripe customer when the sign-in has no name
  // a stranger sees nothing
  const nobody = await FAMILY.me(db, stripe, { email: 'nobody@example.com', name: 'No One' }, { today: '2026-10-13' });
  assert.equal(nobody.players.length, 0);
  assert.equal(nobody.known, false);
});

test('attendance comes from the posted lists only; reports only when final and marked sent', async () => {
  wire();
  const seed = seedRoster();
  seed['sheets/2026-10-05_s1'] = { date: '2026-10-05', sid: 's1', posted: '4:10 PM', courts: { 1: [{ pid: 'ft-liam-r', present: true }, { pid: 'as-mia-r', present: false }] }, recon: { noshow: ['as-mia-r'] } };
  seed['sheets/2026-10-07_s1'] = { date: '2026-10-07', sid: 's1', posted: null, courts: { 1: [{ pid: 'ft-liam-r', present: true }] } };     // not posted: nothing counts
  seed['sheets/2026-09-30_s1'] = { date: '2026-09-30', sid: 's1', posted: '4:00 PM', courts: { 1: [{ pid: 'ft-liam-r', present: true }] } }; // last month
  seed['assessments/a1'] = { playerId: 'ft-liam-r', type: 'quarterly_hp', status: 'final', sentToParents: true, period: 'Q4 2026', evalDate: '2026-10-10', coach: 'Eric Samuelsson' };
  seed['assessments/a1/body/values'] = { v: { sc_tennis: 7, sc_fitness: 6, sc_overall: 7, p_strengths: 'Great footwork.', tk_f1: 'Serve toss', tk_f2: 'Backhand depth', s_parents: 'Proud of Liam this quarter.', ft_10m: '1.9' } };
  seed['assessments/a2'] = { playerId: 'ft-liam-r', type: 'monthly', status: 'final', sentToParents: false, period: 'Oct 2026', evalDate: '2026-10-12' };
  seed['assessments/a3'] = { playerId: 'ft-liam-r', type: 'monthly', status: 'draft', sentToParents: true, period: 'Nov 2026', evalDate: '2026-11-01' };
  // the 3-month report (Nov 2026): the goals lead, then how to get there per pillar, then the coach's note
  seed['assessments/a4'] = { playerId: 'ft-liam-r', type: 'report3m', status: 'final', sentToParents: true, period: 'Q4 2026', evalDate: '2026-10-12', coach: 'Eric Samuelsson' };
  seed['assessments/a4/body/values'] = { v: { r_goals: 'Serve a full game without a double fault.', r_tennis: 'Toss higher, same rhythm every time.', r_fitness: 'Two mobility sessions a week.', r_mental: 'Reset between points.', r_comp: 'Two L5 tournaments before Christmas.', s_parents: 'A great start to the quarter.' } };
  const db = fakeDb(seed);
  const maria = await FAMILY.me(db, fakeStripe({ prices: PRICES }), { email: 'maria.rivera@example.com', name: 'Maria' }, { today: '2026-10-13' });
  const liam = maria.players.find((p) => p.name === 'Liam Rivera'); const mia = maria.players.find((p) => p.name === 'Mia Rivera');
  assert.equal(liam.attendance.month, 'Oct 2026');
  assert.equal(liam.attendance.present, 1);
  assert.equal(liam.attendance.missed, 0);
  assert.equal(mia.attendance.missed, 1);
  assert.equal(liam.reports.length, 2);
  const r3 = liam.reports.find((x) => x.type === 'report3m');
  assert.equal(r3.title, '3-Month Report');
  assert.deepEqual(r3.notes.map((n) => n.id), ['goals', 'tennis', 'fitness', 'mental', 'competition', 'parents']);
  assert.equal(r3.notes[0].label, 'The goals for the next 3 months'); assert.equal(r3.notes[0].text, 'Serve a full game without a double fault.');
  const r = liam.reports.find((x) => x.type === 'quarterly_hp');
  assert.equal(r.title, 'Quarterly Player Assessment');
  assert.equal(r.coach, 'Eric');
  assert.deepEqual(r.scores, { tennis: 7, fitness: 6, overall: 7 });
  assert.deepEqual(r.focus, ['Serve toss', 'Backhand depth']);
  assert.equal(r.notes.find((n) => n.id === 'parents').text, 'Proud of Liam this quarter.');
  assert.ok(!JSON.stringify(r).includes('1.9'));                      // raw test metrics stay with the coaches
});

test('a request to the front desk is filed under the family and posted to the desk channel; the family then sees it', async () => {
  const sent = wire();
  const db = fakeDb(seedRoster());
  const who = { email: 'maria.rivera@example.com', name: 'Maria Rivera' };
  const { players } = await FAMILY.findPlayers(db, null, who.email);
  const out = await FAMILY.request(db, who, { kind: 'court', player: 'ft-liam-r', text: 'Court for an hour on Saturday morning', when: 'Sat 9 AM', phone: '561-555-0102' }, players);
  assert.equal(out.kind, 'court');
  const desk = sent.filter((s) => s.url.endsWith('/desk'));
  assert.equal(desk.length, 1);
  assert.match(desk[0].body.text, /Family request — Court reservation\* — Liam Rivera/);
  await assert.rejects(FAMILY.request(db, who, { kind: 'message', text: '' }, players), (e) => e.code === 'text');
  const me = await FAMILY.me(db, null, who, { today: '2026-10-13' });
  assert.equal(me.requests.length, 1);
  assert.equal(me.requests[0].kindLabel, 'Court reservation');
  assert.equal(me.requests[0].state, 'open');
});

test('only a confirmed e-mail sign-in gets in', async () => {
  const verify = (claims) => async () => claims;
  const req = (t) => ({ headers: { authorization: 'Bearer ' + t } });
  const who = await FAMILY.requireFamily(req('ok'), { verify: verify({ uid: 'u1', email: 'Jane@Example.com', email_verified: true, name: 'Jane', firebase: { sign_in_provider: 'google.com' } }) });
  assert.equal(who.email, 'jane@example.com');
  await assert.rejects(FAMILY.requireFamily(req('x'), { verify: verify({ uid: 'u2', email: 'a@b.co', email_verified: false }) }), (e) => e.code === 'verified');
  await assert.rejects(FAMILY.requireFamily({ headers: {} }, { verify: verify({}) }), (e) => e.code === 'signin');
  await assert.rejects(FAMILY.requireFamily(req('bad'), { verify: async () => { throw new Error('expired'); } }), (e) => e.code === 'token');
});

/* ── the schedule and the messages of the client account (Nov 17, 2026) ── */
function seedClient() {
  const db = fakeDb(Object.assign(seedRoster(), {
    'staff/kam@example.com': { name: 'Kamryn Taub', role: 'coach', active: true, justcallNumber: '+15615550900' },
    'staff/lee@example.com': { name: 'Lee Coach', role: 'coach', active: true },
    'staff/dir@example.com': { name: 'Nico Director', role: 'director', coachAs: 'Nico', active: true },
    'staff/other@example.com': { name: 'Tonio Director', role: 'director', coachAs: 'Tonio', active: true }
  }));
  return db;
}
test('two weeks away go on the schedule as one day per training day; a make-up day needs a day missed; both can be undone', async () => {
  const sent = wire(); const db = seedClient();
  await db.doc('players/as-mia-r').set({ enroll: { program: 'afterschool', days: ['Tue', 'Thu'], subscription: 'sub_1' } }, { merge: true });
  const who = { email: 'maria.rivera@example.com', name: 'Maria Rivera' }; const today = '2026-11-17';
  const { players } = await FAMILY.findPlayers(db, null, who.email);
  await assert.rejects(() => FAMILY.days(db, who, { player: 'as-mia-r', action: 'makeup', date: '2026-11-18' }, players, { today }), /goes with a session canceled by/);
  const out = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'away', from: '2026-11-17', to: '2026-11-30' }, players, { today });
  assert.ok(out.dates.length >= 2 && out.dates.every((d) => ['Tue', 'Thu'].includes(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(d + 'T12:00:00Z').getUTCDay()])));
  assert.equal(out.dates[0], '2026-11-17');
  assert.ok(sent.some((x) => /desk/.test(x.url) && /Away/.test(JSON.stringify(x.body)) && /Mia Rivera/.test(JSON.stringify(x.body))));
  // the directors of the group hear it in the Locker Room: Afterschool is Nico and Kamryn, not Tonio
  const dm = (await db.collection('teamChats').get()).docs.map((d) => d.data()).filter((c) => c.bot && c.members.includes('dir@example.com'));
  assert.equal(dm.length, 1); assert.match(dm[0].last.text, /Mia Rivera.*cannot make it/);
  assert.equal((await db.collection('teamChats').get()).docs.some((d) => (d.data().members || []).includes('other@example.com')), false);
  assert.equal((await db.collection('teamChats').get()).docs.some((d) => (d.data().members || []).includes('kam@example.com')), true);
  let me = await FAMILY.me(db, null, who, { today }); let mia = me.players.find((p) => p.id === 'as-mia-r');
  assert.equal(mia.days.filter((d) => d.kind === 'away').length, out.dates.length);
  assert.deepEqual(out.late, []);                                                          // today's session too keeps its make-up (owners, Dec 20, 2026: cancel any time)
  assert.equal(mia.makeupsLeft, out.dates.length);
  await assert.rejects(() => FAMILY.days(db, who, { player: 'as-mia-r', action: 'makeup', date: '2026-12-03' }, players, { today }), /already trains/);
  await assert.rejects(() => FAMILY.days(db, who, { player: 'as-mia-r', action: 'makeup', date: '2026-12-05' }, players, { today }), /no session/);   // a Saturday
  // Nov 19: a day missed in November is made up in November; it does not roll into December
  await assert.rejects(() => FAMILY.days(db, who, { player: 'as-mia-r', action: 'makeup', date: '2026-12-02' }, players, { today }), /same month/);
  await FAMILY.days(db, who, { player: 'as-mia-r', action: 'makeup', date: '2026-11-18' }, players, { today });
  me = await FAMILY.me(db, null, who, { today }); mia = me.players.find((p) => p.id === 'as-mia-r');
  assert.equal(mia.days.filter((d) => d.kind === 'makeup').length, 1); assert.equal(mia.makeupsLeft, out.dates.length - 1);
  await FAMILY.days(db, who, { player: 'as-mia-r', action: 'back', date: '2026-11-17' }, players, { today });
  await FAMILY.days(db, who, { player: 'as-mia-r', action: 'nomakeup', date: '2026-11-18' }, players, { today });
  me = await FAMILY.me(db, null, who, { today }); mia = me.players.find((p) => p.id === 'as-mia-r');
  assert.equal(mia.days.some((d) => d.date === '2026-11-17'), false); assert.equal(mia.days.some((d) => d.kind === 'makeup'), false);
  await assert.rejects(() => FAMILY.days(db, who, { player: 'as-mia-r', action: 'away', date: '2026-11-10' }, players, { today }), /passed/);
  await assert.rejects(() => FAMILY.days(db, who, { player: 'u10-noah-k', action: 'away', date: '2026-11-19' }, players, { today }), /Which player/);   // another family's player
});
test('a message to a coach lands in that coach\'s chat and nobody else\'s; the answer shows to the parent; Admin is a request with no staff name', async () => {
  const sent = wire(); const db = seedClient(); const COACHTEXT = require('../lib/coachtext'); COACHTEXT._seats({});
  const who = { email: 'maria.rivera@example.com', name: 'Maria Rivera' };
  const { players } = await FAMILY.findPlayers(db, null, who.email);
  const me = await FAMILY.me(db, null, who, { today: '2026-11-17' });
  assert.deepEqual(me.players.find((p) => p.id === 'as-mia-r').coaches, [{ key: 'kamryn', name: 'Kamryn' }]);
  const out = await FAMILY.message(db, who, { player: 'as-mia-r', to: 'kamryn', text: 'Mia has a school trip on Thursday.' }, players);
  assert.equal(out.reached, 1);
  const kam = { email: 'kam@example.com', name: 'Kamryn Taub', keys: ['kamryn'], justcallNumber: '+15615550900' };
  const lee = { email: 'lee@example.com', name: 'Lee Coach', keys: ['lee'], director: true };
  const t = await COACHTEXT.thread(db, kam, 'as-mia-r', { markRead: false });
  assert.ok(t.lines.some((l) => l.dir === 'in' && /school trip/.test(l.body) && l.note === 'from the app'));
  const t2 = await COACHTEXT.thread(db, lee, 'as-mia-r', { markRead: false });
  assert.equal(t2.lines.some((l) => /school trip/.test(l.body)), false);
  // the coach answers by text from the portal: the parent reads it in the same chat
  await db.collection('smsLog').doc().set({ at: Date.now() + 5, by: 'kam@example.com', byName: 'Kamryn Taub', player: 'as-mia-r', phone: '+15615550102', body: 'Thank you, see her Tuesday.\n- Coach Kamryn, ProWorld Academy', status: 'sent', from: 'portal', line: '+15615550900' });
  const c = await FAMILY.chat(db, who, { player: 'as-mia-r', to: 'kamryn' }, players);
  assert.deepEqual(c.lines.map((l) => [l.dir, l.body]), [['me', 'Mia has a school trip on Thursday.'], ['them', 'Thank you, see her Tuesday.']]);
  assert.equal(c.lines[1].by, 'Coach Kamryn');
  // a coach with no sign-in: the front desk passes it on, and the parent still sees what she wrote
  const o2 = await FAMILY.message(db, who, { player: 'ft-liam-r', to: 'eric', text: 'Can Liam bring his own racket?' }, players);
  assert.equal(o2.passed, 1);
  assert.ok(sent.some((x) => /Message for Coach Eric/.test(JSON.stringify(x.body))));
  assert.equal((await FAMILY.chat(db, who, { player: 'ft-liam-r', to: 'eric' }, players)).lines[0].body, 'Can Liam bring his own racket?');
  await assert.rejects(() => FAMILY.message(db, who, { player: 'as-mia-r', to: 'eric', text: 'x' }, players), /Who is this for/);   // not her coach
  // Admin
  await FAMILY.message(db, who, { to: 'admin', text: 'Can we move the payment date?' }, players);
  const a = await FAMILY.chat(db, who, { to: 'admin' }, players);
  assert.equal(a.title, 'Admin'); assert.equal(a.lines[0].body, 'Can we move the payment date?');
  assert.ok(sent.some((x) => /Registration and billing/.test(JSON.stringify(x.body))));
});

test('a player brought over from Play by Point shows the calendar and a Renew card; a plan we do not sell online goes to Admin', async () => {
  wire(); const db = seedClient(); const who = { email: 'maria.rivera@example.com', name: 'Maria Rivera' };
  await db.doc('players/as-mia-r').set({ enroll: { programName: 'Afterschool | Fall 2026', programShort: 'Afterschool', days: ['Tue', 'Thu'], pbp: { plan: '2 Days per week | Monthly', bySession: false } } }, { merge: true });
  await db.doc('players/ft-liam-r').set({ enroll: { programName: 'Afterschool | Fall 2026', programShort: 'Afterschool', days: ['Wed'], pbp: { plan: '1 Day / week', bySession: false } } }, { merge: true });
  // billed in app is OFF by default (Dec 17, 2026): no Renew card until an owner turns the program, or the family, on
  const off = await FAMILY.me(db, null, who, { today: '2026-11-18' });
  assert.equal(off.players.find((p) => p.id === 'as-mia-r').renew, null);
  await db.doc('settings/billing').set({ inApp: { programs: {}, families: { 'maria.rivera@example.com': true } } }, { merge: true });
  assert.ok((await FAMILY.me(db, null, who, { today: '2026-11-18' })).players.find((p) => p.id === 'as-mia-r').renew, 'the family switch alone shows it');
  await db.doc('settings/billing').set({ inApp: { programs: { [FAMILY.programIdOf({ enroll: { programName: 'Afterschool | Fall 2026' } })]: true }, families: {} } });
  const me = await FAMILY.me(db, null, who, { today: '2026-11-18' });
  const mia = me.players.find((p) => p.id === 'as-mia-r'); const liam = me.players.find((p) => p.id === 'ft-liam-r');
  assert.deepEqual(mia.enroll.days, ['Tue', 'Thu']);
  assert.deepEqual([mia.renew.online, mia.renew.program, mia.renew.plan, mia.renew.start, mia.renew.month, mia.renew.days.join(',')], [true, 'afterschool', '2', '2026-12-01', 'December', 'Tue,Thu']);
  assert.equal(liam.renew.online, false);
  await db.doc('players/as-mia-r').set({ enroll: { subscription: 'sub_1' } }, { merge: true });
  assert.equal((await FAMILY.me(db, null, who, { today: '2026-11-18' })).players.find((p) => p.id === 'as-mia-r').renew, null);
});

test('a by-the-session player books sessions of a day; a monthly player cannot; a parent adds a number the coaches then see', async () => {
  const sent = wire(); const db = seedClient(); const who = { email: 'maria.rivera@example.com', name: 'Maria Rivera' }; const today = '2026-11-18';
  await db.doc('players/ft-liam-r').set({ enroll: { programName: 'Full Time Program | Fall 2026', pbp: { plan: '10 FLEX Sessions | Tennis Only', bySession: true } } }, { merge: true });
  await db.doc('players/as-mia-r').set({ enroll: { program: 'afterschool', days: ['Tue', 'Thu'], subscription: 'sub_1' } }, { merge: true });
  const { players } = await FAMILY.findPlayers(db, null, who.email);
  let me = await FAMILY.me(db, null, who, { today }); let liam = me.players.find((p) => p.id === 'ft-liam-r');
  assert.equal(liam.flex, true); assert.deepEqual(liam.sessions.map((x) => x.id), ['ft1', 'ft2', 'pm2', 'as']);
  assert.equal(me.players.find((p) => p.id === 'as-mia-r').flex, false);
  await FAMILY.days(db, who, { player: 'ft-liam-r', action: 'book', date: '2026-11-19', sessions: ['ft1', 'as', 'nope'] }, players, { today });
  liam = (await FAMILY.me(db, null, who, { today })).players.find((p) => p.id === 'ft-liam-r');
  assert.deepEqual(liam.days, [{ date: '2026-11-19', kind: 'book', sessions: ['ft1', 'as'] }]);
  assert.ok(sent.some((x) => /Session booked/.test(JSON.stringify(x.body)) && /7:45 AM/.test(JSON.stringify(x.body))));
  await FAMILY.days(db, who, { player: 'ft-liam-r', action: 'book', date: '2026-11-19', sessions: [] }, players, { today });
  assert.deepEqual((await FAMILY.me(db, null, who, { today })).players.find((p) => p.id === 'ft-liam-r').days, []);
  await assert.rejects(() => FAMILY.days(db, who, { player: 'as-mia-r', action: 'book', date: '2026-11-19', sessions: ['as'] }, players, { today }), /fixed training days/);
  await assert.rejects(() => FAMILY.days(db, who, { player: 'ft-liam-r', action: 'book', date: '2026-11-21', sessions: ['ft1'] }, players, { today }), /no session/);   // a Saturday
  // another number on the player's messages
  await assert.rejects(() => FAMILY.people(db, who, { player: 'as-mia-r', name: 'Dad', phone: '555' }, players), /mobile number/);
  const out = await FAMILY.people(db, who, { player: 'as-mia-r', name: 'Dad', phone: '(561) 555-0177' }, players);
  assert.deepEqual(out.people, [{ name: 'Dad', tail: '0177' }]);
  const nums = await require('../lib/coachtext').numbersOf(db, 'as-mia-r');
  assert.ok(nums.numbers.some((n) => n.phone === '+15615550177' && n.name === 'Dad'));
  assert.deepEqual((await FAMILY.me(db, null, who, { today })).players.find((p) => p.id === 'as-mia-r').people, [{ name: 'Dad', tail: '0177' }]);
  assert.deepEqual((await FAMILY.people(db, who, { player: 'as-mia-r', remove: '0177', name: 'Dad' }, players)).people, []);
  // the account (Nov 19): add a parent with an e-mail and a mobile; that e-mail signs in and sees the same players
  await assert.rejects(() => FAMILY.account(db, who, { action: 'add', name: 'Dad' }, players), /e-mail, a mobile/);
  const add = await FAMILY.account(db, who, { action: 'add', name: 'Dad Rivera', email: 'Dad.Rivera@Example.test', phone: '561 555 0188' }, players);
  assert.equal(add.addedEmail, true); assert.equal(add.addedPhone, true);
  const dad = { uid: 'd', email: 'dad.rivera@example.test', name: 'Dad Rivera' };
  assert.deepEqual((await FAMILY.findPlayers(db, null, dad.email)).players.map((p) => p.id).sort(), players.map((p) => p.id).sort());
  let acc = (await FAMILY.me(db, null, who, { today })).account;
  assert.deepEqual(acc.emails.map((e) => e.email + (e.main ? '*' : '')), [who.email + '*', 'dad.rivera@example.test']);
  assert.ok(acc.phones.some((x) => x.tail === '0188' && !x.fixed));
  await assert.rejects(() => FAMILY.account(db, who, { action: 'email-remove', email: who.email }, players), /signed in with/);
  await FAMILY.account(db, who, { action: 'email-main', email: 'dad.rivera@example.test' }, players);
  acc = (await FAMILY.me(db, null, who, { today })).account;
  assert.deepEqual(acc.emails.filter((e) => e.main).map((e) => e.email), ['dad.rivera@example.test']);
  assert.ok((await FAMILY.findPlayers(db, null, who.email)).players.length === players.length, 'the old main e-mail still signs in');
  await FAMILY.account(db, who, { action: 'email-main', email: who.email }, players);
  await FAMILY.account(db, who, { action: 'email-remove', email: 'dad.rivera@example.test' }, players);
  assert.equal((await FAMILY.findPlayers(db, null, dad.email)).players.length, 0, 'a removed e-mail no longer reaches the players');
  // the family keeps its own profile: a new name and a new number land on every player's contact
  await FAMILY.account(db, who, { action: 'name', name: 'Maria R. Lopez' }, players);
  await FAMILY.account(db, who, { action: 'phone-change', tail: '0188', phone: '(561) 555-0199' }, players);
  for (const p of players) { const c = (await db.doc(`players/${p.id}/private/contact`).get()).data(); assert.equal(c.guardian, 'Maria R. Lopez'); assert.ok(c.extra.some((x) => x.phone === '+15615550199')); }
  await assert.rejects(() => FAMILY.account(db, who, { action: 'phone-change', tail: '9999', phone: '5615550100' }, players), /not on this account/);
  await FAMILY.account(db, who, { action: 'phone-remove', tail: '0199' }, players);
  assert.ok(!(await FAMILY.me(db, null, who, { today })).account.phones.some((x) => x.tail === '0199'));
});

test('each coach and Admin can be reached from the family\'s own phone: the coach\'s academy number and e-mail, the academy line for Admin', async () => {
  wire(); const db = seedClient(); require('../lib/coachtext')._seats({});
  const me = await FAMILY.me(db, null, { email: 'maria.rivera@example.com', name: 'Maria Rivera' }, { today: '2026-11-18' });
  assert.deepEqual(me.ways.admin, { sms: '+15614030008', email: 'info@proworldacademy.com', whatsapp: '' });
  assert.deepEqual(me.ways.coaches.kamryn, { sms: '+15615550900', own: true, email: 'kam@example.com', whatsapp: '' });
  assert.equal(me.ways.coaches.eric.sms, '+15614030008'); assert.equal(me.ways.coaches.eric.own, false);   // no sign-in yet: the academy line
});

test('make-ups (owners, Dec 20, 2026): a session cancelled ANY time keeps its make-up, also after 6 PM the day before and on the day; a no-show earns none', async () => {
  const db = seedClient(); const today = '2026-11-30'; const who = { email: 'maria.rivera@example.com', name: 'Maria Rivera' };
  await db.doc('players/as-mia-r').set({ enroll: { program: 'afterschool', days: ['Mon', 'Wed', 'Fri'], subscription: 'sub_1' } }, { merge: true });
  const { players } = await FAMILY.findPlayers(db, null, who.email);
  const early = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'away', date: '2026-12-02' }, players, { today, hour: 9 });
  assert.deepEqual(early.late, []); assert.equal(early.cutoff, 'the start of the session');
  const eve = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'away', date: '2026-12-04' }, players, { today: '2026-12-03', hour: 17.9 }); assert.deepEqual(eve.late, []);
  const late = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'away', date: '2026-12-07' }, players, { today: '2026-12-06', hour: 18 }); assert.deepEqual(late.late, []);
  const same = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'away', date: '2026-12-09' }, players, { today: '2026-12-09', hour: 7 }); assert.deepEqual(same.late, []);
  const have = await FAMILY.daysOf(db, 'as-mia-r', today);
  assert.equal(FAMILY.makeupsLeft(have, 0, '2026-12'), 4, 'all four cancelled, whatever the hour: four make-ups');
  assert.equal(FAMILY.makeupsLeft(have, 3, '2026-12'), 4, 'sessions missed without canceling earn nothing');
});

test('private reference: short, steady for the same booking, different between bookings', () => {
  const C2 = require('../lib/coachcal'); const a = C2.refOf('kim_2026-12-17_1200'), b = C2.refOf('kim_2026-12-17_1300');
  assert.match(a, /^PV-[2-9A-HJKMNP-Z]{6}$/); assert.equal(a, C2.refOf('kim_2026-12-17_1200')); assert.notEqual(a, b);
  const seen = new Set(); for (let d = 1; d <= 28; d++) for (let h = 7; h <= 20; h++) seen.add(C2.refOf(`kim_2026-12-${String(d).padStart(2, '0')}_${h}00`)); assert.equal(seen.size, 28 * 14);
});

test('private price: each coach has the Play by Point rate; a coach not listed shows the default', () => {
  const C3 = require('../lib/coachcal');
  assert.equal(C3.priceOf(60, 'Mauricio Paiva'), '$120'); assert.equal(C3.priceOf(60, 'Kamryn Taub'), '$100'); assert.equal(C3.priceOf(60, 'Tara Malik'), '$110');
  assert.equal(C3.priceOf(60, 'Pierre-Etienne Dumas'), '$150'); assert.equal(C3.priceOf(60, 'Toño Fernandez'), '$150'); assert.equal(C3.priceOf(60, 'Nico Fernandez'), '$120');
  assert.equal(C3.priceOf(30, 'Mauricio Paiva'), '$60'); assert.equal(C3.priceOf(60, 'Someone New'), '$150');
  // the names as the live app shows them (seen Dec 16, 2026)
  for (const [n, v] of [['Mauri P.', '$120'], ['Nico F.', '$120'], ['Eric', '$120'], ['Kamryn T.', '$100'], ['ET D.', '$150'], ['Toño F.', '$150'], ['Lorenzo C.', '$150'], ['Quinnton V.', '$150'], ['Antonio', '$150'], ['Petr P.', '$150'], ['Robert', '$100'], ['Robert T.', '$100'], ['Tara', '$110'], ['Nico T.', '$150']]) assert.equal(C3.priceOf(60, n), v, n);
});

/* Antonio, Dec 16, 2026: five days a week is like school, a day missed is not made up. Invented players. */
test('a player who trains every day the program runs has no make-up day; a part-week player still has', () => {
  const full = { enroll: { program: 'tester', days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] } };
  const part = { enroll: { program: 'tester', days: ['Tue', 'Thu'] } };
  const bySession = { enroll: { program: 'tester', days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], pbp: { bySession: true } } };
  assert.equal(FAMILY.everyDay(full), true); assert.equal(FAMILY.everyDay(part), false);
  assert.equal(FAMILY.everyDay({ enroll: { program: 'tester' } }), false, 'no days on file: not decided here');
  assert.equal(FAMILY.everyDay(bySession), false, 'a player who books by the session is not on fixed days');
});

test('names a family reads (R-002, F-104): no term label; U4 (was Tots), U8 and U10 are offered; past camps are gone', () => {
  assert.equal(CAT.display('Afterschool | Fall 2026'), 'Afterschool');
  assert.equal(CAT.display('10 & Under Pathway | Fall 2026'), 'U8');
  assert.equal(CAT.display('10U Advanced'), 'U10'); assert.equal(CAT.display('U10 Pathway'), 'U8');
  assert.equal(CAT.display('4 & Under | Fall 2026'), 'U4'); assert.equal(CAT.display('Tots'), 'U4');
  assert.equal(CAT.display('Tester Program — staff test'), 'Tester Program — staff test');
  const pub = CAT.publicCatalog('2026-12-16'); const by = Object.fromEntries(pub.programs.map((p) => [p.id, p]));
  assert.equal(by.u10path.name, 'U8'); assert.equal(by.u10path.ages, 'Ages 5–8'); assert.equal(by.u10adv.name, 'U10'); assert.equal(by.u10adv.dropin.price, 85); assert.equal(by.tots.name, 'U4', 'Dec 18: Tots is back, named U4'); assert.equal(by.tots.ages, 'Ages 2–4'); assert.equal(by.tots.time, '4:30–5:15 PM'); assert.deepEqual(by.tots.plans.map((x) => x.monthly), [250, 330]); assert.equal(by.tots.dropin.price, 40); assert.ok(pub.programs.every((p) => !/tots/i.test(p.name + p.short + (p.blurb || ''))), 'the word Tots is not shown'); assert.equal(by.soccer, undefined, 'the old soccer plans are not offered');
  assert.equal(by.afterschool.dropin.price, 125);
  assert.ok(pub.programs.every((p) => !/Fall 2026/.test(p.name)));
  assert.ok(pub.camps.every((c) => !/Thanksgiving/.test(c.name)), 'the Thanksgiving camps are over');
  assert.equal(CAT.program('u10path').name, '10 & Under Pathway | Fall 2026', 'the Stripe and Play by Point name is untouched');
  assert.equal(by.u10path.plans[0].monthly, 375, 'prices are unchanged');
});

test('F-78 / R-018, after Dec 20, 2026: a cancel keeps its make-up from today on, at any hour; the 6 PM line is now the hour to BOOK a make-up by oneself', () => {
  const F = require('../lib/family');
  assert.equal(F.creditFrom('2026-12-16', 12), '2026-12-16'); assert.equal(F.creditFrom('2026-12-16', 18), '2026-12-16'); assert.equal(F.creditFrom('2026-12-31', 19), '2026-12-31');
  assert.equal(F.inTimeToBook('2026-12-17', '2026-12-16', 17.9), true); assert.equal(F.inTimeToBook('2026-12-17', '2026-12-16', 18), false); assert.equal(F.inTimeToBook('2026-12-16', '2026-12-16', 7), false); assert.equal(F.inTimeToBook('2026-12-18', '2026-12-16', 23), true);
  for (const h of [0, 17.9, 18, 23]) { const from = F.creditFrom('2026-12-16', h); for (const d of ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19']) assert.equal(F.inTimeToCancel(d, '2026-12-16', h), d >= from, `the question and the engine agree (${d} at ${h})`); }
});

test('customized program: the request to meet a coach is filed for Admin; a robot and a form with no way to reach the person are not', async () => {
  const db = fakeDb();
  const ok = await FAMILY.customRequest(db, { name: 'Dana Marlowe', email: 'Dana@Example.com', phone: '(561) 555-0142', player: 'Mia, 12', note: 'Two mornings a week.' });
  assert.equal(ok.ok, true); assert.ok(ok.id);
  const docs = (await db.collection('familyRequests').get()).docs.map((d) => d.data());
  assert.equal(docs.length, 1); assert.equal(docs[0].kind, 'custom'); assert.equal(docs[0].email, 'dana@example.com'); assert.equal(docs[0].source, 'enroll'); assert.equal(docs[0].state, 'open');
  assert.match(docs[0].text, /ITF Pro.*customized program.*director of the program.*Mia, 12.*Two mornings/);
  assert.equal(FAMILY.REQUEST_KINDS.custom, 'Customized program');
  await FAMILY.customRequest(db, { name: 'Bot', email: 'b@example.com', phone: '5615550000', website: 'http://spam' });
  assert.equal((await db.collection('familyRequests').get()).docs.length, 1, 'the hidden box was filled: nothing is filed');
  await assert.rejects(() => FAMILY.customRequest(db, { name: 'Dana', email: 'nope', phone: '5615550142' }), /e-mail/);
  await assert.rejects(() => FAMILY.customRequest(db, { name: 'Dana', email: 'd@example.com', phone: '12' }), /phone/);
});

/* F-100 (Dec 16, 2026): a signed-in parent opens the enrollment page; the page gets the family, not an empty form */
test('enrolling while signed in: the account holder, the children already on the account, and the sibling discount only when a plan is running', async () => {
  wire();
  const db = fakeDb(seedRoster());
  const stripe = fakeStripe({ prices: PRICES });
  await paidEnrollment(stripe, db);
  // Jane has a running monthly plan for Ava: the form gets her details, Ava with her date of birth, and 10% for the next child
  const jane = await FAMILY.enrollInfo(db, stripe, { email: 'jane.torres@example.com', name: '' }, { today: '2026-10-13', siblingPercent: 10 });
  assert.equal(jane.parent.name, 'Jane Torres');
  assert.equal(jane.parent.email.toLowerCase(), 'jane.torres@example.com');
  assert.deepEqual(jane.players.map((p) => [p.first, p.last, p.plan]), [['Ava', 'Torres', true]]);
  assert.equal(jane.players[0].dob, '2014-05-02');
  assert.deepEqual(jane.running, ['ava torres']);
  assert.equal(jane.sibling, 10);
  // the discount switched off by an owner: nothing is promised
  assert.equal((await FAMILY.enrollInfo(db, stripe, { email: 'jane.torres@example.com', name: '' }, { today: '2026-10-13', siblingPercent: 0 })).sibling, 0);
  // Maria: two children on the roster, no plan through the app yet, so no discount; a finished player is not offered
  const maria = await FAMILY.enrollInfo(db, stripe, { email: 'maria.rivera@example.com', name: 'Maria Rivera' }, { today: '2026-10-13', siblingPercent: 10 });
  assert.deepEqual(maria.players.map((p) => p.name), ['Liam Rivera', 'Mia Rivera']);
  assert.equal(maria.parent.name, 'Maria Rivera'); assert.equal(maria.parent.phone, '5615550102');
  assert.equal(maria.sibling, 0); assert.deepEqual(maria.running, []);
  // F-100: the parent's own profile name wins over the name on the card at Stripe (the test family showed the cardholder)
  const prof = await FAMILY.enrollInfo(db, stripe, { email: 'jane.torres@example.com', name: '' }, { today: '2026-10-13', siblingPercent: 10, profileName: 'Janet T. Torres' });
  assert.equal(prof.parent.name, 'Janet T. Torres');
  const signed = await FAMILY.enrollInfo(db, stripe, { email: 'jane.torres@example.com', name: 'Jane From Sign-in' }, { today: '2026-10-13', siblingPercent: 10 });
  assert.equal(signed.parent.name, 'Jane From Sign-in');
  // a stranger gets nothing of anybody's
  const nobody = await FAMILY.enrollInfo(db, stripe, { email: 'nobody@example.com', name: 'No One' }, { today: '2026-10-13', siblingPercent: 10 });
  assert.deepEqual(nobody.players, []); assert.equal(nobody.sibling, 0); assert.equal(nobody.parent.email, 'nobody@example.com');
});

test('camp banner (F-72): the camp that fits the child, or none when the age is not known', () => {
  const ids = ['wi13', 'wiu13', 'wiu10'];
  assert.equal(CAT.campFor('u10', ids), 'wiu10');
  assert.equal(CAT.campFor('as', ids, 11), 'wiu13');
  assert.equal(CAT.campFor('ft', ids, 15), 'wi13');
  assert.equal(CAT.campFor('as', ids, 8), 'wiu10');
  assert.equal(CAT.campFor('as', ids), '', 'no age on file: the banner opens the camp list');
  assert.equal(CAT.campFor('', ids, 0), '');
});

test('Not coming says what the family got, keeps the reason, tells the family; undoing a day whose credit was used asks first (brief 2A, Dec 17)', async () => {
  const sent = wire(); const db = seedClient();
  await db.doc('players/as-mia-r').set({ enroll: { program: 'afterschool', days: ['Tue', 'Thu'], time: '4:00–5:30 PM', subscription: 'sub_1' } }, { merge: true });
  const who = { email: 'maria.rivera@example.com', name: 'Maria Rivera' }; const today = '2026-12-01';
  const { players } = await FAMILY.findPlayers(db, null, who.email); const told = [];
  const opts = { today, tell: async (email, m) => told.push({ email, m }) };
  // in time: one credit, to use by the end of the month; the reason goes to the desk, the notice to the family
  const a = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'away', date: '2026-12-03', reason: 'sick', note: 'Fever since last night' }, players, opts);
  assert.deepEqual(a.credits, [{ month: '2026-12', n: 1, until: '2026-12-31' }]);
  assert.match(a.said, /Mia R\. won't be at Thu Dec 3, 4:00–5:30 PM\. 1 make-up added, use by Dec 31\./);
  assert.equal(told.length, 1); assert.equal(told[0].email, who.email); assert.match(told[0].m.push.body, /1 make-up added/); assert.match(told[0].m.text, /Coming after all/);
  assert.equal((await db.doc('familyDays/as-mia-r_2026-12-03').get()).data().reason, 'sick');
  assert.ok(sent.some((x) => /desk/.test(x.url) && /Reason: Sick/.test(JSON.stringify(x.body)) && /Fever since last night/.test(JSON.stringify(x.body))));
  // after 6 PM the day before: marked, and the make-up is kept all the same (owners, Dec 20, 2026)
  const late = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'away', date: '2026-12-01', reason: 'nonsense' }, players, opts);
  assert.equal(late.credits.length, 1); assert.doesNotMatch(late.said, /No make-up credit/);
  assert.equal((await db.doc('familyDays/as-mia-r_2026-12-01').get()).data().reason, undefined);
  // the credit is used on a free day; taking the away day back asks about the make-up first, then removes both
  await FAMILY.days(db, who, { player: 'as-mia-r', action: 'back', date: '2026-12-01' }, players, opts);   // the second day comes back, so one make-up is left and it gets used
  await FAMILY.days(db, who, { player: 'as-mia-r', action: 'makeup', date: '2026-12-09' }, players, opts);
  const ask = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'back', date: '2026-12-03' }, players, opts);
  assert.equal(ask.ok, false); assert.equal(ask.needs, 'makeup'); assert.deepEqual(ask.makeups, ['2026-12-09']);
  assert.equal((await db.doc('familyDays/as-mia-r_2026-12-03').get()).exists, true);
  const done = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'back', date: '2026-12-03', cancelMakeup: true }, players, opts);
  assert.equal(done.ok, true); assert.deepEqual(done.makeupsOff, ['2026-12-09']);
  assert.equal((await db.doc('familyDays/as-mia-r_2026-12-03').get()).exists, false); assert.equal((await db.doc('familyDays/as-mia-r_2026-12-09').get()).exists, false);
  // a player who trains every day the program runs: no credit, and the words say why
  await db.doc('players/as-mia-r').set({ enroll: { program: 'afterschool', days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], subscription: 'sub_1' } }, { merge: true });
  const pl2 = (await FAMILY.findPlayers(db, null, who.email)).players;
  const ev = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'away', date: '2026-12-10' }, pl2, opts);
  assert.deepEqual(ev.credits, []); assert.equal(ev.noMakeup, true); assert.match(ev.said, /trains every day the program runs, so there is no make-up/);
});

test('make-up picker (brief 2B, Dec 17): every open session to month end with the spots left; a full session and a too-late one are refused; a make-up canceled late uses its credit', async () => {
  wire(); const db = seedClient();
  await db.doc('players/as-mia-r').set({ enroll: { program: 'afterschool', days: ['Tue', 'Thu'], time: '4:00–5:30 PM', subscription: 'sub_1' } }, { merge: true });
  // two more Afterschool players who train Mondays, and room for two
  await db.doc('players/as-a').set({ name: 'Player A', group: 'as', status: 'active', enroll: { program: 'afterschool', days: ['Mon', 'Wed'] } });
  await db.doc('players/as-b').set({ name: 'Player B', group: 'as', status: 'active', enroll: { program: 'afterschool', days: ['Mon'] } });
  await db.doc('settings/capacity').set({ default: 2, groups: {} });
  const who = { email: 'maria.rivera@example.com', name: 'Maria Rivera' }; const today = '2026-12-01'; const opts = { today, hour: 9 };
  const { players } = await FAMILY.findPlayers(db, null, who.email);
  await FAMILY.days(db, who, { player: 'as-mia-r', action: 'away', date: '2026-12-03' }, players, opts);
  const o = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'options', month: '2026-12' }, players, opts);
  assert.equal(o.left, 1); assert.equal(o.until, '2026-12-31'); assert.equal(o.for, '2026-12-03'); assert.equal(o.capacity, 2);
  const by = Object.fromEntries(o.options.map((x) => [x.date, x]));
  assert.ok(!by['2026-12-08'] && !by['2026-12-03']);                              // her own Tuesday, and the day she gave up, are not offered
  assert.equal(by['2026-12-07'].full, true); assert.equal(by['2026-12-07'].spots, 0);          // Monday: A and B fill it
  assert.equal(by['2026-12-02'].spots, 1); assert.equal(by['2026-12-04'].spots, 2);            // Wednesday: A; Friday: nobody
  assert.equal(by['2026-12-04'].time, '4:00–5:30 PM'); assert.match(by['2026-12-04'].coach, /Kamryn/);
  assert.ok(!Object.keys(by).some((d) => d > '2026-12-18' && d < '2027-01-01' && !require('../lib/calendar').isTrainingDay(d)));
  await assert.rejects(() => FAMILY.days(db, who, { player: 'as-mia-r', action: 'makeup', date: '2026-12-07' }, players, opts), /That session is full/);
  const m = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'makeup', date: '2026-12-04' }, players, opts);
  assert.equal(m.for, '2026-12-03'); assert.equal((await db.doc('familyDays/as-mia-r_2026-12-04').get()).data().for, '2026-12-03');
  // canceling it: asked on Dec 1, it is in time and the credit comes back; asked on Dec 3 after 6 PM, the credit is used
  const ask = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'nomakeup', date: '2026-12-04', ask: true }, players, opts);
  assert.equal(ask.back, true); assert.equal((await db.doc('familyDays/as-mia-r_2026-12-04').get()).exists, true);
  const lateOpts = { today: '2026-12-03', hour: 19 };
  const gone = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'nomakeup', date: '2026-12-04' }, players, lateOpts);
  assert.equal(gone.back, true);   // taken off after 6 PM the day before: the make-up comes back all the same
  const after = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'options', month: '2026-12' }, players, lateOpts);
  assert.equal(after.left, 1);
  // today's session: open at 9 AM, closed inside two hours of the start
  await db.doc('familyDays/as-mia-r_2026-12-10').set({ player: 'as-mia-r', date: '2026-12-10', kind: 'away' });
  const p2 = (await FAMILY.findPlayers(db, null, who.email)).players;
  const am = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'options' }, p2, { today: '2026-12-09', hour: 9 });
  const pm = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'options' }, p2, { today: '2026-12-09', hour: 14.5 });
  assert.ok(am.options.some((x) => x.date === '2026-12-09')); assert.ok(!pm.options.some((x) => x.date === '2026-12-09'));
  await assert.rejects(() => FAMILY.days(db, who, { player: 'as-mia-r', action: 'makeup', date: '2026-12-09' }, p2, { today: '2026-12-09', hour: 14.5 }), /up to 2 hours before/);
});

test('credits the academy gives (brief 2C, 2D, Dec 17): a rain out gives a make-up session to everyone booked on 1 to 4 days a week and tells the families; an every-day player gets none (owners, Dec 20); Admin by hand; the 25th reminder; the make-up and undo notices', async () => {
  wire(); const db = seedClient(); const SCHED = require('../lib/schedule');
  await db.doc('players/as-mia-r').set({ enroll: { program: 'afterschool', programName: 'Afterschool', days: ['Tue', 'Thu'], time: '4:00 PM-5:30 PM', subscription: 'sub_1' } }, { merge: true });
  await db.doc('players/as-eve').set({ name: 'Eve Day', group: 'as', status: 'active', enroll: { program: 'afterschool', programName: 'Afterschool', days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], time: '4:00 PM-5:30 PM' } });
  await db.doc('players/as-eve/private/contact').set({ guardian: 'Pat Day', email: 'pat.day@example.com' });
  await db.doc('players/as-gone').set({ name: 'Gone Away', group: 'as', status: 'active', enroll: { program: 'afterschool', programName: 'Afterschool', days: ['Tue'], time: '4:00 PM-5:30 PM' } });
  const today = require('../lib/calendar').todayET(); const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(today + 'T12:00:00Z').getUTCDay()];
  // make today a training day for all three, whatever the weekday the tests run on
  for (const id of ['as-mia-r', 'as-gone']) await db.doc('players/' + id).set({ enroll: { days: [dow] } }, { merge: true });
  await db.doc(`familyDays/as-gone_${today}`).set({ player: 'as-gone', date: today, kind: 'away' });
  const told = []; const deps = { tellFamily: async (email, m) => told.push({ email, m }), tellDesk: async () => {} };
  const r = await SCHED.rainSessions(db, today); const ses = r.sessions.find((x) => x.n >= 2);
  if (dow !== 'Sun' && dow !== 'Sat' && !SCHED.dayOff(today)) {   // F-165: in a break or on a closed day there is no program session to call
    assert.ok(ses, 'a session with the players is on the schedule');
    await assert.rejects(() => SCHED.rainCall(db, { email: 'lee@example.test', name: 'Lee Coach' }, { key: ses.key, outcome: 'maybe' }, deps), /Say what happened/);
    const call = await SCHED.rainCall(db, { email: 'lee@example.test', name: 'Lee Coach' }, { key: ses.key, outcome: 'under' }, deps);
    assert.equal(call.credits, 1); assert.equal(call.everyDay, 1);                 // Mia only: Eve trains 5 days (owners, Dec 20: nothing to make up); the player marked away was not booked
    assert.ok(told.some((t) => /cut short\. Mia got 1 make-up session, use by /.test(t.m.push.body))); assert.ok(!told.some((t) => t.email === 'pat.day@example.com'));
    assert.ok(!told.some((t) => /credit/i.test(t.m.push.body + t.m.subject + t.m.text + t.m.push.title)), 'always "make-up", never "credit"');
    await assert.rejects(() => SCHED.rainCall(db, { email: 'lee@example.test' }, { key: ses.key, outcome: 'before' }, deps), /already has a rain call/);
    const after = await SCHED.rainSessions(db, today); assert.equal(after.sessions.find((x) => x.key === ses.key).called.credits, 1);
    await FAMILY.grantCredit(db, Object.assign({ id: 'as-eve' }, (await db.doc('players/as-eve').get()).data()), { source: 'admin', reason: 'A parent asked Admin after the rain', by: 'owner@example.com', key: 'rain' });   // a 5-day parent who still wants one asks Admin
    assert.equal((await FAMILY.creditsOf(db, 'as-eve')).length, 1); assert.equal((await FAMILY.creditsOf(db, 'as-gone')).length, 0);
    // the every-day player sees the credit, and the picker sends it to the desk (no free day of her own)
    const who2 = { email: 'pat.day@example.com', name: 'Pat Day' }; const pl2 = (await FAMILY.findPlayers(db, null, who2.email)).players;
    const o = await FAMILY.days(db, who2, { player: 'as-eve', action: 'options' }, pl2, { today, hour: 9 });
    assert.equal(o.left, 1); assert.equal(o.free, 0); assert.equal(o.noMakeup, false);
  }
  // Admin by hand: counts this month; the 25th reminder goes out once
  const who = { email: 'maria.rivera@example.com', name: 'Maria Rivera' };
  const mia = Object.assign({ id: 'as-mia-r' }, (await db.doc('players/as-mia-r').get()).data());
  const before = (await FAMILY.creditsOf(db, 'as-mia-r')).length;
  const g = await FAMILY.grantCredit(db, mia, { source: 'admin', reason: 'A week of illness', by: 'owner@example.com', key: 'k1' }); assert.equal(g.fresh, true);
  assert.equal((await FAMILY.creditsOf(db, 'as-mia-r')).length, before + 1);
  const sent = []; const rem = await FAMILY.creditReminders(db, today, async (email, m) => sent.push({ email, m }), { only: ['as-mia-r'], emailOf: () => who.email });
  assert.equal(rem.told.length, 1); assert.match(sent[0].m.push.body, /make-ups? to use by /);
  const again = await FAMILY.creditReminders(db, today, async (email, m) => sent.push({ email, m }), { only: ['as-mia-r'], emailOf: () => who.email }); assert.equal(again.told.length, 0);
});

test('packages (brief 2E, Dec 17): N of 10 left with the expiry 90 days out; a session booked is held, taken off in time it goes back, taken off late it is used; the family is told at 2 left and at 0; with none left a booking is refused', async () => {
  wire(); const db = seedClient(); const who = { email: 'maria.rivera@example.com', name: 'Maria Rivera' }; const today = '2026-11-18';
  const at = Date.parse('2026-11-02T15:00:00Z');
  await db.doc('players/ft-liam-r').set({ enroll: { kind: 'pack', program: 'fulltime' }, purchases: [{ at, kind: 'pack', sessions: 4, label: 'Full Time · 10 FLEX Sessions', program: 'fulltime' }] }, { merge: true });
  let { players } = await FAMILY.findPlayers(db, null, who.email);
  let me = await FAMILY.me(db, null, who, { today }); let liam = me.players.find((p) => p.id === 'ft-liam-r');
  assert.deepEqual([liam.pack.left, liam.pack.of, liam.pack.expires], [4, 4, '2027-01-31']);
  const told = []; const tell = async (email, m) => { told.push(m.push.title); };
  let out = await FAMILY.days(db, who, { player: 'ft-liam-r', action: 'book', date: '2026-11-19', sessions: ['ft1'] }, players, { today, tell });
  assert.equal(out.pack.left, 3); assert.equal(told.length, 0);
  out = await FAMILY.days(db, who, { player: 'ft-liam-r', action: 'book', date: '2026-12-01', sessions: ['ft1'] }, players, { today, tell });
  assert.equal(out.pack.left, 2); assert.match(told[0], /2 sessions left/);
  // taken off in time (Dec 1 is days away): the session goes back
  out = await FAMILY.days(db, who, { player: 'ft-liam-r', action: 'book', date: '2026-12-01', sessions: [] }, players, { today, tell });
  assert.equal(out.pack.left, 3);
  // taken off late (tomorrow, after 6 PM today): since Dec 20, 2026 it goes back to the package all the same
  out = await FAMILY.days(db, who, { player: 'ft-liam-r', action: 'book', date: '2026-11-19', sessions: [] }, players, { today, hour: 19, tell });
  assert.equal(out.used, undefined); assert.equal(out.pack.left, 4);
  out = await FAMILY.days(db, who, { player: 'ft-liam-r', action: 'book', date: '2026-11-19', sessions: ['ft1'] }, players, { today, tell }); assert.equal(out.pack.left, 3);
  out = await FAMILY.days(db, who, { player: 'ft-liam-r', action: 'book', date: '2026-12-02', sessions: ['ft1', 'ft2', 'as'] }, players, { today, tell });
  assert.equal(out.pack.left, 0); assert.match(told[told.length - 1], /used the last session/);
  await assert.rejects(() => FAMILY.days(db, who, { player: 'ft-liam-r', action: 'book', date: '2026-12-03', sessions: ['ft1'] }, players, { today, tell }), /no sessions left in the package/);
  // an expired package gives nothing
  me = await FAMILY.me(db, null, who, { today: '2027-02-10' }); assert.equal(me.players.find((p) => p.id === 'ft-liam-r').pack.left, 0);
});

test('Book my week (brief 2F, Dec 17): a by-the-session player books next week in one go until Sunday 6 PM; closed after; the Saturday reminder goes only to a family that has not booked', async () => {
  wire(); const db = seedClient(); const who = { email: 'maria.rivera@example.com', name: 'Maria Rivera' };
  await db.doc('players/ft-liam-r').set({ status: 'active', enroll: { programName: 'Full Time Program | Fall 2026', pbp: { plan: '10 FLEX Sessions | Tennis Only', bySession: true } } }, { merge: true });
  const { players } = await FAMILY.findPlayers(db, null, who.email);
  const today = '2026-12-03';                                                          // a Thursday: next week is Dec 7 to 12
  let me = await FAMILY.me(db, null, who, { today }); let liam = me.players.find((p) => p.id === 'ft-liam-r');
  assert.equal(liam.week.monday, '2026-12-07'); assert.equal(liam.week.open, true); assert.equal(liam.week.booked, 0); assert.ok(liam.week.days.includes('2026-12-07'));
  const told = []; const tell = async (email, m) => { told.push(email + ' ' + m.push.title); };
  let r = await FAMILY.weekReminders(db, '2026-12-05', tell, { emailOf: () => who.email });      // Saturday, nothing booked
  assert.equal(r.told.length, 1); assert.match(told[0], /Book Liam R\.'s sessions for next week/);
  r = await FAMILY.weekReminders(db, '2026-12-05', tell, { emailOf: () => who.email }); assert.equal(r.told.length, 0);   // once
  const out = await FAMILY.days(db, who, { player: 'ft-liam-r', action: 'week', picks: { '2026-12-07': ['ft1', 'as'], '2026-12-09': ['ft1'], '2026-12-13': ['ft1'], '2026-12-08': ['nope'] } }, players, { today });
  assert.equal(out.sessions, 3); assert.deepEqual(out.dates, ['2026-12-07', '2026-12-09']);
  assert.deepEqual(db._docs.get('familyDays/ft-liam-r_2026-12-07').sessions, ['ft1', 'as']);
  me = await FAMILY.me(db, null, who, { today }); assert.equal(me.players.find((p) => p.id === 'ft-liam-r').week.booked, 3);
  // booked again with one day dropped: that day comes off
  await FAMILY.days(db, who, { player: 'ft-liam-r', action: 'week', picks: { '2026-12-07': ['ft1'] } }, players, { today });
  assert.equal(db._docs.has('familyDays/ft-liam-r_2026-12-09'), false);
  await db.doc('familyCredits/_week_ft-liam-r_2026-12-07').delete();
  r = await FAMILY.weekReminders(db, '2026-12-05', tell, { emailOf: () => who.email }); assert.equal(r.told.length, 0);   // has booked: no reminder
  await assert.rejects(() => FAMILY.days(db, who, { player: 'ft-liam-r', action: 'week', picks: {} }, players, { today: '2026-12-06', hour: 18 }), /closed on Sunday at 6 PM/);
  await assert.rejects(() => FAMILY.days(db, who, { player: 'as-mia-r', action: 'week', picks: {} }, players, { today }), /fixed training days/);
});

test('the $1 Tester package: a player whose plan is a Tester package books the Tester session and the package counts down', async () => {
  wire(); const db = seedClient(); const who = { email: 'maria.rivera@example.com', name: 'Maria Rivera' }; const today = '2027-01-11';
  await db.doc('players/ft-liam-r').set({ group: '', enroll: { kind: 'pack', program: 'tester' }, purchases: [{ at: Date.parse('2027-01-08T15:00:00Z'), kind: 'pack', sessions: 4, label: 'Tester · Tester 4 sessions', program: 'tester' }] }, { merge: true });
  const { players } = await FAMILY.findPlayers(db, null, who.email);
  const me = await FAMILY.me(db, null, who, { today }); const liam = me.players.find((p) => p.id === 'ft-liam-r');
  assert.deepEqual(liam.sessions.map((x) => x.id), ['tst']); assert.equal(liam.pack.left, 4); assert.equal(liam.week.open, true);
  const out = await FAMILY.days(db, who, { player: 'ft-liam-r', action: 'book', date: '2027-01-12', sessions: ['tst'] }, players, { today });
  assert.equal(out.pack.left, 3);
});

test('F-38: a second parent is greeted by the name the family gave her, never by the cardholder of the main e-mail', async () => {
  wire();
  const db = fakeDb(seedRoster()); const stripe = fakeStripe({ prices: PRICES });
  await paidEnrollment(stripe, db);
  const jane = await FAMILY.me(db, stripe, { email: 'jane.torres@example.com', name: '' }, { today: '2026-10-13' });
  const ava = jane.players[0].id;
  // the family adds a second sign-in for the same child
  db._docs.set('familyLogins/sara@example.test', { players: [ava] });
  const c = db._docs.get(`players/${ava}/private/contact`) || {}; db._docs.set(`players/${ava}/private/contact`, Object.assign({}, c, { logins: [{ email: 'sara@example.test', name: 'Sara Torres' }] }));
  const sara = await FAMILY.me(db, stripe, { email: 'sara@example.test', name: '' }, { today: '2026-10-13' });
  assert.deepEqual(sara.players.map((p) => p.name), ['Ava Torres']);
  assert.equal(sara.name, 'Sara Torres');
  assert.ok(jane.billing.customers.length >= 1 && sara.name !== jane.billing.customers[0].name);
});

test('a package bought for a child who has a plan shows as extra sessions left (add-on, Dec 17)', async () => {
  const db = fakeDb({});
  const at = Date.parse('2026-12-17T15:00:00Z');
  const none = await FAMILY.packOf(db, { id: 'p1', enroll: { kind: 'monthly', program: 'tester' }, purchases: [] }, '2026-12-17'); assert.equal(none, null);
  const pk = await FAMILY.packOf(db, { id: 'p1', enroll: { kind: 'monthly', program: 'tester' }, purchases: [{ kind: 'pack', sessions: 4, at, program: 'tester' }] }, '2026-12-17');
  assert.equal(pk.left, 4); assert.equal(pk.of, 4); assert.equal(pk.addOn, true); assert.equal(pk.program, 'tester');
  const own = await FAMILY.packOf(db, { id: 'p2', enroll: { kind: 'pack', program: 'tester' }, purchases: [{ kind: 'pack', sessions: 4, at }] }, '2026-12-17'); assert.equal(own.addOn, false);
});

test('extra sessions for a child on a plan (owner, Dec 17): picked on a day she does not train, one session of the package each, no make-up credit touched; off in time goes back, off late is used', async () => {
  wire(); const db = seedClient(); const who = { email: 'maria.rivera@example.com', name: 'Maria Rivera' }; const today = '2026-11-18';
  const at = Date.parse('2026-11-02T15:00:00Z');
  await db.doc('players/as-mia-r').set({ enroll: { kind: 'monthly', program: 'afterschool', days: ['Tue', 'Thu'] }, purchases: [{ at, kind: 'pack', sessions: 2, label: 'Afterschool · 10 FLEX', program: 'afterschool' }] }, { merge: true });
  const { players } = await FAMILY.findPlayers(db, null, who.email); const mia = players.find((p) => p.id === 'as-mia-r');
  let me = await FAMILY.me(db, null, who, { today }); let m = me.players.find((p) => p.id === 'as-mia-r');
  assert.equal(m.pack.addOn, true); assert.equal(m.pack.left, 2); const creditsBefore = m.makeupsLeft;
  const trains = (m.enroll.days || []).map((d) => d.slice(0, 3).toLowerCase());
  const dates = []; for (let i = 12; i < 40 && dates.length < 4; i++) { const d = require('../lib/calendar').addDays(today, i); const w = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(d + 'T12:00:00Z').getUTCDay()]; if (['mon', 'tue', 'wed', 'thu', 'fri'].includes(w)) dates.push({ d, on: trains.includes(w) }); }
  const free = dates.filter((x) => !x.on).map((x) => x.d); const busy = dates.find((x) => x.on);
  const told = []; const tell = async (email, x) => { told.push(x.push.title); };
  if (busy) await assert.rejects(() => FAMILY.days(db, who, { player: 'as-mia-r', action: 'extra', date: busy.d }, players, { today, tell }), /already trains that day/);
  const out = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'extra', date: free[0] }, players, { today, tell });
  assert.equal(out.pack.left, 1); assert.match(told[0], /extra session booked/);
  assert.equal(db._docs.get('familyDays/as-mia-r_' + free[0]).pack, true);
  me = await FAMILY.me(db, null, who, { today }); m = me.players.find((p) => p.id === 'as-mia-r');
  assert.equal(m.pack.left, 1); assert.equal(m.makeupsLeft, creditsBefore, 'no make-up credit is used');
  assert.ok(m.days.some((x) => x.date === free[0] && x.kind === 'makeup' && x.pack === true));
  const ask = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'nomakeup', date: free[0], ask: true }, players, { today }); assert.equal(ask.pack, true); assert.equal(ask.back, true);
  const off = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'nomakeup', date: free[0] }, players, { today, tell }); assert.equal(off.back, true); assert.equal(off.pack, true);
  assert.equal((await FAMILY.packOf(db, Object.assign({}, mia, { purchases: [{ at, kind: 'pack', sessions: 2, program: 'afterschool' }] }), today)).left, 2, 'back in the package');
});

test('swap one session (brief 2G): the day is given up and the new one booked in one step, credits end where they started; a late day, a day she trains and another month are refused', async () => {
  wire(); const db = seedClient(); const who = { email: 'maria.rivera@example.com', name: 'Maria Rivera' }; const today = '2026-11-02';
  await db.doc('players/as-mia-r').set({ enroll: { kind: 'monthly', program: 'afterschool', days: ['Tue', 'Thu'] } }, { merge: true });
  const { players } = await FAMILY.findPlayers(db, null, who.email);
  let me = await FAMILY.me(db, null, who, { today }); const before = me.players.find((p) => p.id === 'as-mia-r').makeupsLeft;
  const told = []; const tell = async (email, x) => { told.push(x.push.title); };
  const ask = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'swap', from: '2026-11-05' }, players, { today });
  assert.equal(ask.ask, true); assert.ok(ask.options.some((o) => o.date === '2026-11-06')); assert.ok(!ask.options.some((o) => o.date === '2026-11-05' || o.date === '2026-11-10'), 'never a day she trains');
  assert.ok(ask.options.every((o) => o.date.slice(0, 7) === '2026-11'));
  await assert.rejects(() => FAMILY.days(db, who, { player: 'as-mia-r', action: 'swap', from: '2026-11-05', date: '2026-11-10' }, players, { today }), /Pick a session/);
  await assert.rejects(() => FAMILY.days(db, who, { player: 'as-mia-r', action: 'swap', from: '2026-11-05', date: '2026-12-02' }, players, { today }), /Pick a session/);
  await assert.rejects(() => FAMILY.days(db, who, { player: 'as-mia-r', action: 'swap', from: '2026-11-04', date: '2026-11-06' }, players, { today }), /no training to move/);
  /* since Dec 20, 2026 a session is given up at any hour, so a move after 6 PM is no longer refused for being late */
  const out = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'swap', from: '2026-11-05', date: '2026-11-06' }, players, { today, tell });
  assert.deepEqual(out.dates, ['2026-11-06']); assert.match(told[0], /session moved/);
  assert.equal(db._docs.get('familyDays/as-mia-r_2026-11-05').kind, 'away'); assert.equal(db._docs.get('familyDays/as-mia-r_2026-11-06').for, '2026-11-05');
  me = await FAMILY.me(db, null, who, { today }); const m = me.players.find((p) => p.id === 'as-mia-r');
  assert.equal(m.makeupsLeft, before, 'one credit earned, one used');
  assert.ok(m.days.some((x) => x.date === '2026-11-06' && x.kind === 'makeup'));
});

test('R-001 one count: what Home shows a parent (make-up credits, package sessions left) is the same number the Admin session ledger shows, through a credit, a make-up, a late cancel and a package day', async () => {
  const LEDGER = require('../lib/ledger');
  wire(); const db = seedClient(); const who = { email: 'maria.rivera@example.com', name: 'Maria Rivera' }; const today = '2026-11-02'; const M = '2026-11';
  const at = Date.parse('2026-11-01T15:00:00Z');
  await db.doc('players/as-mia-r').set({ enroll: { kind: 'monthly', program: 'afterschool', days: ['Tue', 'Thu'] }, purchases: [{ at, kind: 'pack', sessions: 4, label: 'Afterschool · 10 FLEX', program: 'afterschool' }] }, { merge: true });
  const { players } = await FAMILY.findPlayers(db, null, who.email);
  const both = async (label) => {
    const me = await FAMILY.me(db, null, who, { today }); const m = me.players.find((p) => p.id === 'as-mia-r');
    const l = await LEDGER.forPlayer(db, 'as-mia-r', M, today);
    assert.equal(m.makeupsLeft, l.totals.creditsLeft, label + ': make-up credits, Home vs ledger');
    assert.ok(l.pack, label + ': the ledger carries the package'); assert.equal(m.pack.left, l.pack.left, label + ': package sessions left, Home vs ledger'); assert.equal(m.pack.of, l.pack.of);
    return { home: m, ledger: l };
  };
  await both('start');
  await FAMILY.days(db, who, { player: 'as-mia-r', action: 'away', date: '2026-11-05' }, players, { today });            // in time: one credit
  let x = await both('after a day canceled in time'); assert.equal(x.home.makeupsLeft, 1);
  await FAMILY.days(db, who, { player: 'as-mia-r', action: 'makeup', date: '2026-11-06' }, players, { today });          // the credit is used
  x = await both('after the make-up is booked'); assert.equal(x.home.makeupsLeft, 0);
  await FAMILY.days(db, who, { player: 'as-mia-r', action: 'away', date: '2026-11-03' }, players, { today, hour: 20 });  // after 6 PM the day before: the make-up is kept (Dec 20, 2026)
  x = await both('after a late cancel'); assert.equal(x.home.makeupsLeft, 1);
  await FAMILY.days(db, who, { player: 'as-mia-r', action: 'extra', date: '2026-11-09' }, players, { today });           // one session of the package
  x = await both('after an extra session from the package'); assert.equal(x.home.pack.left, 3);
  /* the two cases App Testing found on the live app (Dec 17): a credit added by Admin, and a credit from a coach's rain call */
  await FAMILY.grantCredit(db, { id: 'as-mia-r', name: 'Mia Rivera' }, { date: '2026-11-10', source: 'admin', reason: 'test', key: 'k1' });
  x = await both('after a credit added by Admin'); assert.equal(x.home.makeupsLeft, 2);
  await FAMILY.grantCredit(db, { id: 'as-mia-r', name: 'Mia Rivera' }, { date: '2026-11-12', source: 'rain', reason: 'under half played' });
  x = await both('after a rain-call credit'); assert.equal(x.home.makeupsLeft, 3);
  /* a child who trains every program day: her own day away gives nothing on either side; a rain credit counts on both */
  await db.doc('players/as-mia-r').set({ enroll: { kind: 'monthly', program: 'afterschool', days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] } }, { merge: true });
  const all5 = (await FAMILY.findPlayers(db, null, who.email)).players;
  await FAMILY.days(db, who, { player: 'as-mia-r', action: 'away', date: '2026-11-17' }, all5, { today });
  x = await both('every-day child, after her own day away');
  /* the third case from the live app: a day canceled in time, then the plan's days change so that day is no longer a training day */
  await db.doc('players/as-mia-r').set({ enroll: { kind: 'monthly', program: 'afterschool', days: ['Tue', 'Thu'] } }, { merge: true });
  let two = (await FAMILY.findPlayers(db, null, who.email)).players;
  await FAMILY.days(db, who, { player: 'as-mia-r', action: 'away', date: '2026-11-19' }, two, { today });                 // a Thursday, canceled in time
  const before = (await both('Tue/Thu child, a Thursday canceled in time')).home.makeupsLeft;
  await db.doc('players/as-mia-r').set({ enroll: { kind: 'monthly', program: 'afterschool', days: ['Mon', 'Wed'] } }, { merge: true });
  x = await both('after the plan moved to Mon/Wed: the Thursday credit stays on both sides');
  assert.ok(x.home.makeupsLeft >= 1); assert.ok(x.ledger.lines.some((l) => l.date === '2026-11-19' && l.type === 'away' && l.credit === true));
  assert.ok(before >= 1);
});

test('R-015: a walk-in the coach added as a package session lowers the package count, once', async () => {
  const db = fakeDb({});
  const at = Date.parse('2026-12-17T15:00:00Z');
  const pl = { id: 'pw1', enroll: { kind: 'pack', program: 'tester' }, purchases: [{ kind: 'pack', sessions: 4, at }] };
  assert.equal((await FAMILY.packOf(db, pl, '2026-12-18')).left, 4);
  await db.doc('coachWalkins/w1').set({ date: '2026-12-18', pid: 'pw1', billing: 'package', status: 'to_take' });
  assert.equal((await FAMILY.packOf(db, pl, '2026-12-18')).left, 3, 'the walk-in takes one');
  await db.doc('coachWalkins/w2').set({ date: '2026-12-19', pid: 'pw1', billing: 'dropin', status: 'to_bill' });
  await db.doc('coachWalkins/w3').set({ date: '2026-12-19', pid: 'other', billing: 'package', status: 'to_take' });
  assert.equal((await FAMILY.packOf(db, pl, '2026-12-18')).left, 3, 'a drop-in or another player does not');
  await db.doc('familyDays/pw1_2026-12-18').set({ player: 'pw1', date: '2026-12-18', kind: 'makeup', pack: true });
  assert.equal((await FAMILY.packOf(db, pl, '2026-12-18')).left, 3, 'a day booked from the package and walked in is one session, not two');
  await db.doc('coachWalkins/w1').delete();
  assert.equal((await FAMILY.packOf(db, pl, '2026-12-18')).left, 3, 'the booking alone still counts');
});

test('speed: the parent look-up reads the roster once, answers at once from what it has, and refreshes for the next load', async () => {
  const FEED = require('../lib/feed'); const real = FEED.roster; let reads = 0; let list = [{ id: 'p1', parent: { email: 'Ana@Example.com' } }, { id: 'p2', parent: { email: 'ana@example.com' } }, { id: 'p3', parent: { email: '' } }];
  FEED.roster = async () => { reads++; return { players: list }; }; const settle = () => new Promise((r) => setImmediate(r));
  try {
    const db = fakeDb({}); FAMILY.forgetParents(); const t0 = 1e12;
    assert.deepEqual(await FAMILY.idsByParent(db, 'ana@example.com', t0), ['p1', 'p2']); assert.equal(reads, 1, 'a server with no map waits once');
    assert.deepEqual(await FAMILY.idsByParent(db, 'ana@example.com', t0 + 5 * 60000), ['p1', 'p2']); await settle(); assert.equal(reads, 1, 'kept ten minutes');
    assert.deepEqual(await FAMILY.idsByParent(db, 'new@example.com', t0 + 60000), []); await settle(); assert.equal(reads, 1, 'an unknown e-mail within two minutes: no re-read');
    list = list.concat([{ id: 'p9', parent: { email: 'new@example.com' } }]);
    assert.deepEqual(await FAMILY.idsByParent(db, 'new@example.com', t0 + 3 * 60000), [], 'answers at once from the map it has'); await settle(); assert.equal(reads, 2, 'and reads again meanwhile');
    assert.deepEqual(await FAMILY.idsByParent(db, 'new@example.com', t0 + 3 * 60000 + 1000), ['p9'], 'the next load has it'); await settle(); assert.equal(reads, 2);
    assert.deepEqual(await FAMILY.idsByParent(db, 'ana@example.com', t0 + 20 * 60000), ['p1', 'p2'], 'older than ten minutes: still answers at once'); await settle(); assert.equal(reads, 3, 'refreshed for the next load');
    await FAMILY.idsByParent(db, 'ana@example.com', t0 + 3 * 3600000); assert.equal(reads, 4, 'older than an hour: waits for a fresh one');
    FAMILY.forgetParents(); await FAMILY.idsByParent(db, 'ana@example.com', t0 + 3 * 3600000 + 1); assert.equal(reads, 5, 'a change on the roster forgets it');
  } finally { FEED.roster = real; FAMILY.forgetParents(); }
});

test('Book my week jumps over a closed week (Dec 19, 2026): on Dec 19 the week to book is Jan 4, not the winter break', () => {
  const F = require('../lib/family'); const p = { enroll: { program: 'afterschool', kind: 'pack' } };
  const w = F.weekFor(p, '2026-12-19', 9); assert.equal(w.monday, '2027-01-04'); assert.equal(w.open, true);
  assert.equal(F.weekFor(p, '2026-12-05', 9).monday, '2026-12-07', 'an ordinary week is still next week');
  assert.equal(F.weekFor(p, '2026-12-06', 19).open, false, 'and still closes on Sunday at 6 PM');
});

test('make-ups (owners, Dec 20, 2026): a family books one by itself until 6 PM the day before; after that it is a request the director decides, and the approval books it', async () => {
  const sent = wire(); const db = seedClient(); const who = { email: 'maria.rivera@example.com', name: 'Maria Rivera' };
  await db.doc('players/as-mia-r').set({ enroll: { program: 'afterschool', days: ['Tue', 'Thu'], subscription: 'sub_1' } }, { merge: true });
  const { players } = await FAMILY.findPlayers(db, null, who.email);
  await FAMILY.days(db, who, { player: 'as-mia-r', action: 'away', date: '2026-12-03' }, players, { today: '2026-11-30', hour: 9 });
  /* before 6 PM the day before: booked at once */
  const early = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'makeup', date: '2026-12-09' }, players, { today: '2026-12-08', hour: 17 });
  assert.deepEqual(early.dates, ['2026-12-09']); assert.equal(early.asked, undefined);
  await FAMILY.days(db, who, { player: 'as-mia-r', action: 'nomakeup', date: '2026-12-09' }, players, { today: '2026-12-08', hour: 17.5 });
  /* after 6 PM: not booked, a request on file, the desk and the director are told, asking twice makes one request */
  const late = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'makeup', date: '2026-12-09' }, players, { today: '2026-12-08', hour: 18 });
  assert.equal(late.asked, true); assert.deepEqual(late.dates, []);
  const day = (await db.doc('familyDays/as-mia-r_2026-12-09').get()); assert.ok(!day.exists || day.data().kind !== 'makeup', 'nothing is booked yet');
  const reqs = (await db.collection('familyRequests').get()).docs.map((d) => Object.assign({ id: d.id }, d.data())).filter((r) => r.kind === 'makeup');
  assert.equal(reqs.length, 1); assert.equal(reqs[0].when, '2026-12-09'); assert.equal(reqs[0].player, 'as-mia-r'); assert.equal(reqs[0].state, 'open'); assert.match(reqs[0].text, /after 6 PM the day before/);
  assert.equal(reqs[0].date, '2026-12-09'); assert.equal(reqs[0].late, true);   // the fields lib/makeupreq.js routes on: the director is told by the route
  const again = await FAMILY.days(db, who, { player: 'as-mia-r', action: 'makeup', date: '2026-12-09' }, players, { today: '2026-12-08', hour: 20 });
  assert.equal(again.id, late.id); assert.equal((await db.collection('familyRequests').get()).docs.filter((d) => d.data().kind === 'makeup').length, 1);
  /* the approval (the route passes approved: true): the same checks, and the day is booked */
  const ok = await FAMILY.days(db, { email: who.email, name: who.name }, { player: 'as-mia-r', action: 'makeup', date: '2026-12-09' }, players, { today: '2026-12-08', hour: 21, approved: true });
  assert.deepEqual(ok.dates, ['2026-12-09']); assert.equal((await db.doc('familyDays/as-mia-r_2026-12-09').get()).data().kind, 'makeup');
  const src = require('fs').readFileSync(require('path').join(__dirname, '../index.js'), 'utf8');
  assert.ok(src.includes("(r.kind === 'makeup' && who.director)"), 'a director may approve a make-up request'); assert.ok(src.includes("title: 'Make-up approved'"));
  assert.ok(src.includes("require('./lib/makeupreq').route(ctx.db, o.id, mkrDeps(ctx.db))"), 'an asked make-up goes to the director at once'); assert.ok(src.includes('out.booked = true'), 'a director\'s yes books the day');
});

test('a package about to run out: one reminder 30 days before and one 7 days before, only while sessions are left (owners, Dec 20, 2026)', async () => {
  const db = fakeDb(seedRoster()); const at = Date.parse('2026-10-01T15:00:00Z');                     // good until Dec 30, 2026
  await db.doc('players/ft-liam-r').set({ enroll: { kind: 'pack', program: 'tester' }, purchases: [{ at, kind: 'pack', sessions: 4, program: 'tester' }] }, { merge: true });
  const sent = []; const tell = async (email, m) => sent.push({ email, m }); const o = { only: ['ft-liam-r'], emailOf: () => 'parent@example.com' };
  assert.equal((await FAMILY.packReminders(db, '2026-11-20', tell, o)).told.length, 0, 'more than 30 days: quiet');
  const a = await FAMILY.packReminders(db, '2026-11-30', tell, o); assert.equal(a.told.length, 1); assert.equal(a.told[0].mark, 30);
  assert.match(sent[0].m.text, /has 4 sessions left in the package\. The package runs out on .*Dec 30/);
  assert.equal(sent[0].m.push.tag, 'pack-ft-liam-r');
  assert.equal((await FAMILY.packReminders(db, '2026-12-05', tell, o)).told.length, 0, 'not twice for the same mark');
  const b = await FAMILY.packReminders(db, '2026-12-23', tell, o); assert.equal(b.told.length, 1); assert.equal(b.told[0].mark, 7);
  assert.equal((await FAMILY.packReminders(db, '2026-12-24', tell, o)).told.length, 0);
  assert.equal((await FAMILY.packReminders(db, '2026-12-31', tell, o)).told.length, 0, 'run out: nothing to remind');
  assert.equal(sent.length, 2);
});

test('a Saturday is open for training in term and closed in a school break (Lorenzo, Dec 21, 2026)', () => {
  assert.equal(FAMILY.isOpenDay('2026-12-26'), false, 'Saturday in the winter break');
  assert.equal(FAMILY.isOpenDay('2027-01-09'), true, 'a Saturday in term');
  assert.equal(FAMILY.isOpenDay('2027-01-10'), false, 'Sunday');
  assert.equal(FAMILY.isOpenDay('2026-12-29'), false, 'a weekday in the break');
  assert.equal(FAMILY.isOpenDay('2027-01-05'), true, 'a weekday in term');
});

test('F-128 (Dec 21, 2026): the camp offered follows the age group', () => {
  const CAT = require('../lib/catalog'); const ids = ['wi13', 'wiu13', 'wiu10'];
  assert.equal(CAT.campFor('u10', ids, 0), 'wiu10'); assert.equal(CAT.campFor('', ids, 8), 'wiu10'); assert.equal(CAT.campFor('', ids, 11), 'wiu13'); assert.equal(CAT.campFor('', ids, 15), 'wi13'); assert.equal(CAT.campFor('', ids, 0), '');
});

test('who may open the real page of a family (Antonio, Dec 21, 2026): owners; an administrator only with the tick; never a coach', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'admin.js'), 'utf8');
  assert.match(src, /viewFamilies: rec\.owner === true \|\| \(role === 'admin' && pages\.includes\('view-families'\)\)/);
  const idx = require('fs').readFileSync(require('path').join(__dirname, '..', 'index.js'), 'utf8');
  assert.match(idx, /if \(o && \(o\.owner \|\| o\.viewFamilies === true\)\) \{/);
  assert.match(idx, /readOnly: !o\.owner/);
  const m = idx.match(/acting\.readOnly && req\.method !== 'GET' && !\/(.+?)\/\.test\(route\)/); assert.ok(m, 'the read-only rule is there');
  const re = new RegExp(m[1]);
  for (const ok of ['POST /family/court/slots', 'POST /family/court/list', 'POST /family/private/slots', 'POST /family/progress', 'POST /family/attendance']) assert.equal(re.test(ok), true, ok);
  for (const no of ['POST /family/days', 'POST /family/court/book', 'POST /family/private/book', 'POST /family/enroll/pay', 'POST /family/message', 'POST /family/chat', 'POST /family/notices/prefs', 'POST /family/profile', 'POST /family/card/backup/set', 'POST /family/request', 'POST /family/daychange', 'POST /family/person', 'POST /family/people', 'POST /family/ask']) assert.equal(re.test(no), false, no);
});

test('F-124: a family brought over from Play by Point reads the same program word as coaches and Admin (U8, U10, not 10 & Under)', async () => {
  wire(); const db = seedClient(); const who = { email: 'maria.rivera@example.com', name: 'Maria Rivera' };
  const read = async (enroll) => { await db.doc('players/as-mia-r').set({ enroll }, { merge: true }); return (await FAMILY.me(db, null, who, { today: '2026-12-22' })).players.find((p) => p.id === 'as-mia-r').enroll.programShort; };
  assert.equal(await read({ programName: '10 & Under Pathway | Fall 2026', programShort: '10 & Under', days: ['Tue'] }), 'U8');
  assert.equal(await read({ programName: '10 & Under Advanced | Fall 2026', programShort: '10 & Under', days: ['Tue'] }), 'U10');
  assert.equal(await read({ programName: 'Something of its own', programShort: 'Own', days: ['Tue'] }), 'Own');
  /* the Saturday morning time is found by the program word: U8 has to be one of them */
  assert.ok(require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'family', 'index.html'), 'utf8').includes('10u|u10|\\bu8\\b'));
});

test('a new family: the shirt size from the form reaches the player, a made-up size does not; Home says when the start date is not confirmed', async () => {
  const size = async (v) => { wire(); const db = fakeDb({}); const stripe = fakeStripe({ prices: PRICES });
    const r = await paidEnrollment(stripe, db, v); const pl = (await db.collection('players').get()).docs[0]; return { db, stripe, id: pl.id, enroll: pl.data().enroll, r }; };
  assert.equal((await size('ym')).enroll.size, 'YM'); assert.equal((await size('huge')).enroll.size, undefined); assert.equal((await size()).enroll.size, undefined);
  const x = await size('M'); const me = async () => (await FAMILY.me(x.db, x.stripe, { email: 'jane.torres@example.com', name: '' }, { today: '2026-10-13' })).players[0].startHeld;
  assert.equal(await me(), false); await x.db.doc('players/' + x.id).set({ startHeld: true }, { merge: true }); assert.equal(await me(), true);
});
