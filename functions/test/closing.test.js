'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const crypto = require('crypto');
const C = require('../lib/closing');
const { fakeDb } = require('./fake-db');

/* Pause my account and Delete my account (Antonio, Dec 30, 2026). Invented people; Stripe, the mail and the sign-ins are stand-ins. */
const NOW = Date.parse('2027-02-10T15:00:00Z'); const TODAY = '2027-02-10';
const who = { email: 'pat@example.test', name: 'Pat Example' };
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 40);
const list = (rows) => ({ data: rows, [Symbol.asyncIterator]: async function* () { for (const r of rows) yield r; } });
function stripeOf(o) {
  o = Object.assign({ customers: [{ id: 'cus_1', email: who.email }], subs: [], invoices: [], cards: [{ id: 'pm_1' }] }, o); const calls = [];
  return { calls,
    customers: { list: (p) => { if (o.down) throw new Error('down'); return list(o.customers.filter((c) => c.email === p.email)); }, retrieve: async (id) => o.customers.find((c) => c.id === id) || { id, email: '' }, update: async (id, p) => { calls.push(['customer', id, p]); return {}; } },
    subscriptions: { list: (p) => list(o.subs.filter((s) => s.customer === p.customer)), retrieve: async (id) => { const s = o.subs.find((x) => x.id === id); if (!s) throw Object.assign(new Error('No such subscription'), { code: 'resource_missing', statusCode: 404 }); return s; } },
    invoices: { list: (p) => list(o.invoices.filter((i) => i.customer === p.customer && i.status === p.status)) },
    paymentMethods: { list: () => list(o.cards), detach: async (id) => { calls.push(['detach', id]); return {}; } } };
}
const seed = (more) => Object.assign({
  'players/leo-example': { name: 'Leo Example', status: 'finished', source: 'enroll', enroll: { program: 'afterschool', subscription: 'sub_old' } },
  'players/mia-example': { name: 'Mia Example', status: 'away', source: 'enroll' },
  'players/leo-example/private/contact': { email: who.email, guardian: 'Pat Example', phone: '+15555550100', logins: [{ email: 'sam@example.test', name: 'Sam' }] },
  'players/leo-example/private/care': { notes: 'asthma' }, 'players/mia-example/private/contact': { email: who.email },
  'players/zed-other': { name: 'Zed Other', status: 'active' }, 'players/zed-other/private/contact': { email: 'zoe@example.test' },
  'clients/pat@example.test': { name: 'Pat Example', phone: '5555550100', photo: 'data:x', people: [{ id: 'c_pat', name: 'Pat Example' }] }
}, more);
const kids = (db) => ['leo-example', 'mia-example'].map((id) => Object.assign({ id }, db._docs.get('players/' + id))).filter((p) => p.name);
const deps = () => { const d = { mails: [], desk: [], files: [], logins: [], now: () => NOW, today: TODAY }; d.mail = async (m) => { d.mails.push(m); }; d.tellDesk = async (t) => { d.desk.push(t); }; d.deleteFile = async (p) => { d.files.push(p); }; d.removeLogin = async (e) => { d.logins.push(e); }; d.isTeam = async () => false; return d; };

test('nothing running, nothing owed: the account can be closed', async () => {
  const db = fakeDb(seed()); const r = await C.check(db, stripeOf(), who, kids(db), deps());
  assert.deepEqual(r.blocks, []); assert.deepEqual(r.own.map((p) => p.id), ['leo-example', 'mia-example']);
});

test('a running plan, an unpaid invoice, a written-off invoice, an owed private, a walk-in to bill and a desk charge each keep the account open', async () => {
  const sub = (s) => ({ subs: [Object.assign({ id: 'sub_1', customer: 'cus_1', status: 'active', metadata: { player: 'Leo Example' }, items: { data: [{ current_period_end: Date.parse('2027-03-01T05:00:00Z') / 1000 }] } }, s)] });
  const of = async (st, more) => { const db = fakeDb(seed(more)); return (await C.check(db, stripeOf(st), who, kids(db), deps())).blocks; };
  for (const status of ['active', 'trialing', 'past_due', 'unpaid', 'paused']) assert.equal((await of(sub({ status })))[0].k, 'plan', status);
  assert.deepEqual(await of(sub({ status: 'canceled' })), []);
  const ending = await of(sub({ cancel_at_period_end: true })); assert.equal(ending[0].k, 'plan'); assert.match(ending[0].words, /March 1/);
  for (const status of ['open', 'uncollectible']) { const b = await of({ invoices: [{ id: 'in_1', customer: 'cus_1', status, amount_due: 9000, amount_remaining: 4500, hosted_invoice_url: 'https://pay.example.test' }] }); assert.deepEqual([b[0].k, b[0].cents], ['balance', 4500], status); }
  assert.deepEqual(await of({ invoices: [{ id: 'in_1', customer: 'cus_1', status: 'open', amount_due: 0, amount_remaining: 0 }] }), []);
  assert.equal((await of({}, { 'familyPrivates/x': { player: 'leo-example', date: '2027-02-01', status: 'confirmed', bill: { state: 'owed', cents: 12000 } } }))[0].cents, 12000);
  assert.equal((await of({}, { 'familyPrivates/x': { player: 'leo-example', date: '2027-02-08', status: 'confirmed' } }))[0].k, 'balance', 'given and not billed yet');
  assert.deepEqual(await of({}, { 'familyPrivates/x': { player: 'leo-example', date: '2027-02-08', status: 'canceled' }, 'familyPrivates/y': { player: 'leo-example', date: '2027-02-08', status: 'confirmed', bill: { state: 'paid' } } }), []);
  assert.equal((await of({}, { 'familyPrivates/x': { player: 'c_pat', date: '2027-02-20', status: 'confirmed' } }))[0].k, 'booked', 'the parent\'s own private ahead');
  assert.equal((await of({}, { 'rentals/r': { email: who.email, date: '2027-02-20', status: 'confirmed' } }))[0].k, 'booked');
  assert.equal((await of({}, { 'coachWalkins/w': { pid: 'mia-example', billing: 'dropin', status: 'to_bill', pay: { amount: 60 } } }))[0].k, 'balance');
  assert.deepEqual(await of({}, { 'coachWalkins/w': { pid: 'mia-example', billing: 'dropin', status: 'billed', pay: { amount: 60, state: 'paid' } } }), []);
  assert.equal((await of({}, { 'backend/state': { charges: [{ pid: 'leo-example', status: 'due', amount: 25 }, { pid: 'zed-other', status: 'due', amount: 99 }] } }))[0].cents, 2500);
});

test('a plan under an old e-mail is still found, through the player and the ledger', async () => {
  const db = fakeDb(seed({ 'players/leo-example': { name: 'Leo Example', status: 'active', source: 'enroll', enroll: { subscription: 'sub_9' } } }));
  let r = await C.check(db, stripeOf({ customers: [], subs: [{ id: 'sub_9', customer: 'cus_old', status: 'active', metadata: {} }] }), who, kids(db), deps()); assert.equal(r.blocks[0].k, 'plan');
  const db2 = fakeDb(seed({ 'enrollments/cs_1': { player: 'mia-example', customer: 'cus_old' } }));
  r = await C.check(db2, stripeOf({ customers: [], invoices: [{ id: 'in_2', customer: 'cus_old', status: 'open', amount_due: 700, amount_remaining: 700 }] }), who, kids(db2), deps()); assert.equal(r.blocks[0].k, 'balance');
});

test('a child still training on a plan kept in Play by Point keeps the account open; one with a finished package does not', async () => {
  const db = fakeDb(seed({ 'players/leo-example': { name: 'Leo Example', status: 'active', source: 'Play by Point', enroll: { pbp: { plan: 'x' } } } }));
  assert.equal((await C.check(db, stripeOf(), who, kids(db), deps())).blocks[0].k, 'training');
  const db2 = fakeDb(seed({ 'players/leo-example': { name: 'Leo Example', status: 'active', source: 'enroll', enroll: { plan: 'pack10' } } }));
  assert.deepEqual((await C.check(db2, stripeOf(), who, kids(db2), deps())).blocks, []);
});

test('when Stripe does not answer nobody is let out: never "nothing owed" by accident', async () => {
  const db = fakeDb(seed()); await assert.rejects(C.check(db, stripeOf({ down: true }), who, kids(db), deps()), (e) => e.status === 503);
  await assert.rejects(C.check(db, null, who, kids(db), deps()), (e) => e.status === 503);
});

test('pause: closed at once, everything kept, five years on the clock; opened again as it was', async () => {
  const db = fakeDb(seed({ 'pushSubs/a': { email: who.email }, 'pushSubs/b': { email: 'zoe@example.test' }, 'weekNotes/n': { player: 'leo-example' } })); const d = deps();
  const out = await C.close(db, stripeOf(), who, { what: 'pause' }, kids(db), d); assert.equal(out.closed.state, 'paused');
  const rec = db._docs.get('accountClosings/pat@example.test'); assert.equal(rec.until, '2032-02-10');
  assert.equal(db._docs.get('players/mia-example').status, 'finished'); assert.ok(db._docs.has('weekNotes/n')); assert.ok(!db._docs.has('pushSubs/a')); assert.ok(db._docs.has('pushSubs/b'));
  assert.equal(d.mails[0].to, who.email); assert.match(d.mails[0].text, /2032/); assert.equal(d.desk.length, 1); assert.ok(!/@|555/.test(d.desk[0]), 'no contact details in the desk line');
  await C.reopen(db, who, d); assert.equal(db._docs.get('players/mia-example').status, 'away'); assert.equal(db._docs.get('players/leo-example').status, 'finished'); assert.ok(!db._docs.has('accountClosings/pat@example.test'));
});

test('delete needs the word, is refused while something is owed, and waits seven days', async () => {
  const db = fakeDb(seed()); const d = deps();
  await assert.rejects(C.close(db, stripeOf(), who, { what: 'delete' }, kids(db), d), (e) => e.status === 400);
  await assert.rejects(C.close(db, stripeOf(), who, { what: 'explode' }, kids(db), d), (e) => e.status === 400);
  await assert.rejects(C.close(db, stripeOf({ invoices: [{ id: 'i', customer: 'cus_1', status: 'open', amount_due: 100, amount_remaining: 100 }] }), who, { what: 'delete', confirm: 'DELETE' }, kids(db), d), (e) => e.status === 409);
  assert.ok(!db._docs.has('accountClosings/pat@example.test')); assert.equal(db._docs.get('players/mia-example').status, 'away');
  const out = await C.close(db, stripeOf(), who, { what: 'delete', confirm: ' delete ' }, kids(db), d); assert.deepEqual([out.closed.state, out.closed.on], ['deleting', '2027-02-17']);
  assert.deepEqual(d.mails.map((m) => m.to).sort(), ['pat@example.test', 'sam@example.test'], 'the other parent is told too');
  const t = await C.tick(db, stripeOf(), '2027-02-16', d); assert.equal(t.deleted, 0); assert.ok(db._docs.has('players/leo-example'));
});

test('a team login is never closed from here', async () => { const db = fakeDb(seed()); const d = deps(); d.isTeam = async () => true; await assert.rejects(C.close(db, stripeOf(), who, { what: 'pause' }, kids(db), d), (e) => e.status === 409); });

const full = () => seed({
  'familyDays/leo-example_2027-01-05': { player: 'leo-example', playerName: 'Leo Example' }, 'weekNotes/w_leo-example': { player: 'leo-example', name: 'Leo Example' }, 'weekNotes/w_zed-other': { player: 'zed-other', name: 'Zed Other' },
  'assessments/a1': { playerId: 'leo-example' }, 'assessments/a1/body/main': { text: 'private' }, 'videos/v1': { playerId: 'leo-example', path: 'clips/leo-example/x.mp4' }, 'videos/v2': { playerId: 'zed-other', path: 'clips/zed-other/y.mp4' }, 'videos/v3': { playerId: 'leo-example', path: 'clips/zed-other/y.mp4' },
  'goals/leo-example': { short: 'x' }, 'u10Checklist/leo-example': { name: 'Leo Example' }, 'coachThreads/leo-example': { playerId: 'leo-example' }, 'smsLog/s1': { player: 'leo-example', phone: '+15555550100', body: 'hi' }, 'familyRequests/q1': { email: who.email, player: 'mia-example' },
  'onboarding/leo-example': { player: 'leo-example', name: 'Leo Example', waiver: { path: 'waivers/k/1.pdf', at: 5 } }, 'tryouts/t1': { email: who.email, name: 'Leo Example', waiver: { path: 'waivers/k/0.pdf' } }, 'tryouts/t2': { email: 'zoe@example.test', name: 'Zed Other' },
  'familyPrefs/pat@example.test': {}, 'familyLogins/pat@example.test': { players: [] }, 'familyLogins/sam@example.test': { players: ['leo-example', 'zed-other'] }, 'happiness/h': { email: who.email }, 'pushState/pat@example.test': {},
  ['signinCodes/' + sha('pw:' + who.email)]: { hash: 'x' }, ['assistantMemory/' + sha('pw:' + who.email + '|leo-example')]: { items: [] }, ['assistantMemory/' + sha('pw:sam@example.test|leo-example')]: { items: [] },
  'familyNotices/p': { personal: true, to: [who.email], body: 'Leo' }, 'familyNotices/g': { to: [who.email, 'zoe@example.test'], body: 'Rain today' }, 'callLog/c1': { number: '+15555550100', players: [{ id: 'leo-example', name: 'Leo Example' }] },
  'sheets/2027-01-05_as': { posted: true, date: '2027-01-05', courts: { 1: [{ pid: 'leo-example', name: 'Leo Example', note: 'tired', status: 'present' }, { pid: 'zed-other', name: 'Zed Other', note: 'fine' }] } },
  'coachMarks/2027-01-05_as_leo-example': { player: 'leo-example', name: 'Leo Example', mark: 'present', date: '2027-01-05', by: 'coach@example.test' },
  'familyPrivates/fp': { player: 'leo-example', playerName: 'Leo Example', email: who.email, date: '2027-01-02', status: 'confirmed', bill: { state: 'paid', cents: 12000 }, key: 'kim' },
  'backend/state': { charges: [{ pid: 'leo-example', item: 'Private · Leo Example', status: 'paid', amount: 25 }, { pid: 'zed-other', item: 'x', status: 'due', amount: 9 }], ov: { 'leo-example': { note: 'x' }, 'zed-other': { note: 'y' } } },
  'coachInbox/coach@example.test': { read: { 'leo-example|k': 1, 'zed-other|k': 2 } },
  'enrollments/cs_1': { player: 'leo-example', playerName: 'Leo Example', paidCents: 69500, done: true, onboarding: true }, 'refundLog/r': { email: who.email, cents: 100 }, 'rentals/old': { email: who.email, date: '2027-01-01', status: 'confirmed', price: 2000 }
});

test('after seven days everything personal is gone, other families are untouched, and payment records and signed waivers stay', async () => {
  const db = fakeDb(full()); const d = deps(); const st = stripeOf();
  await C.close(db, st, who, { what: 'delete', confirm: 'DELETE' }, kids(db), d); d.mails.length = 0;
  const t = await C.tick(db, st, '2027-02-17', d); assert.equal(t.deleted, 1, JSON.stringify(t));
  const left = [...db._docs.entries()]; const has = (p) => db._docs.has(p);
  for (const p of ['players/leo-example', 'players/leo-example/private/care', 'players/leo-example/private/contact', 'players/mia-example', 'clients/pat@example.test', 'assessments/a1', 'assessments/a1/body/main', 'videos/v1', 'goals/leo-example', 'u10Checklist/leo-example', 'coachThreads/leo-example', 'smsLog/s1', 'familyRequests/q1', 'onboarding/leo-example', 'tryouts/t1', 'familyPrefs/pat@example.test', 'happiness/h', 'familyNotices/p', 'callLog/c1', 'accountClosings/pat@example.test']) assert.ok(!has(p), p + ' is gone');
  const KEPT = /^(enrollments|refundLog|rentals|signedWaivers)\//;
  for (const [path, v] of left) { if (KEPT.test(path)) continue; const s = path + JSON.stringify(v); assert.ok(!/leo-example|mia-example|Leo Example|Mia Example|pat@example\.test|5555550100|c_pat/.test(s), 'nothing personal left in ' + path + ': ' + s.slice(0, 200)); }
  for (const p of ['weekNotes/w_zed-other', 'videos/v2', 'tryouts/t2', 'enrollments/cs_1', 'refundLog/r', 'rentals/old']) assert.ok(has(p), p + ' stays');
  assert.deepEqual(db._docs.get('familyLogins/sam@example.test').players, ['zed-other']);
  const sheet = db._docs.get('sheets/2027-01-05_as').courts[1]; assert.equal(sheet.length, 2, 'the count of the session stays right'); assert.deepEqual(sheet[1], { pid: 'zed-other', name: 'Zed Other', note: 'fine' }); assert.equal(sheet[0].status, 'present');
  const fp = db._docs.get('familyPrivates/fp'); assert.deepEqual([fp.key, fp.bill.cents, fp.date], ['kim', 12000, '2027-01-02'], 'the coach is still paid for the lesson');
  assert.deepEqual(db._docs.get('familyNotices/g').to, ['zoe@example.test']); assert.deepEqual(Object.keys(db._docs.get('coachInbox/coach@example.test').read), ['zed-other|k']);
  assert.deepEqual(d.files, ['clips/leo-example/x.mp4'], 'only this child\'s own clip, never a path in another folder');
  assert.deepEqual(left.filter(([p]) => p.startsWith('signedWaivers/')).map(([, v]) => v.path).sort(), ['waivers/k/0.pdf', 'waivers/k/1.pdf']);
  assert.deepEqual(st.calls.filter((c) => c[0] === 'detach'), [['detach', 'pm_1']]); const cu = st.calls.find((c) => c[0] === 'customer')[2]; assert.deepEqual([cu.email, cu.phone], ['', '']);
  assert.deepEqual(d.logins, [who.email]); assert.deepEqual(d.mails.map((m) => m.to), [who.email]); assert.match(d.mails[0].subject, /deleted/);
});

test('a second parent who deletes only leaves the account: the child stays with the first parent', async () => {
  const sam = { email: 'sam@example.test', name: 'Sam' }; const db = fakeDb(full()); db._docs.get('familyLogins/sam@example.test').players = ['leo-example']; const d = deps(); const st = stripeOf();
  const c = await C.check(db, st, sam, [Object.assign({ id: 'leo-example' }, db._docs.get('players/leo-example'))], d); assert.equal(c.own.length, 0); assert.equal(c.shared.length, 1);
  await C.close(db, st, sam, { what: 'delete', confirm: 'DELETE' }, [Object.assign({ id: 'leo-example' }, db._docs.get('players/leo-example'))], d); await C.tick(db, st, '2027-02-17', d);
  assert.ok(db._docs.has('players/leo-example')); assert.ok(db._docs.has('weekNotes/w_leo-example')); assert.deepEqual(db._docs.get('players/leo-example/private/contact').logins, []); assert.ok(!db._docs.has('familyLogins/sam@example.test'));
  assert.equal(db._docs.get('players/leo-example/private/contact').email, who.email);
});

test('something owed again before the day: the deletion waits and the desk is told once', async () => {
  const db = fakeDb(seed()); const d = deps(); await C.close(db, stripeOf(), who, { what: 'delete', confirm: 'DELETE' }, kids(db), d); d.desk.length = 0;
  const owes = stripeOf({ invoices: [{ id: 'i', customer: 'cus_1', status: 'open', amount_due: 100, amount_remaining: 100 }] });
  assert.equal((await C.tick(db, owes, '2027-02-17', d)).held, 1); await C.tick(db, owes, '2027-02-18', d); assert.equal(d.desk.length, 1); assert.ok(db._docs.has('players/leo-example'));
  assert.equal((await C.tick(db, stripeOf(), '2027-02-19', d)).deleted, 1);
});

test('a deletion that broke half way is finished the next night, and cannot be reopened in between', async () => {
  const db = fakeDb(full()); const d = deps(); const st = stripeOf(); await C.close(db, st, who, { what: 'delete', confirm: 'DELETE' }, kids(db), d);
  const ok = d.removeLogin; d.removeLogin = async () => { throw new Error('busy'); };
  const t = await C.tick(db, st, '2027-02-17', d); assert.deepEqual([t.deleted, t.errors.length], [0, 1]); assert.equal(db._docs.get('accountClosings/pat@example.test').state, 'running');
  await assert.rejects(C.reopen(db, who, d), (e) => e.status === 409);
  d.removeLogin = ok; assert.equal((await C.tick(db, st, '2027-02-18', d)).deleted, 1); assert.ok(!db._docs.has('accountClosings/pat@example.test'));
});

test('a paused account is deleted when its five years are over, not a day before', async () => {
  const db = fakeDb(seed()); const d = deps(); await C.close(db, stripeOf(), who, { what: 'pause' }, kids(db), d);
  assert.equal((await C.tick(db, stripeOf(), '2032-02-09', d)).deleted, 0); assert.equal((await C.tick(db, stripeOf(), '2032-02-10', d)).deleted, 1);
});

test('the other parent pays with their own payment account: their card and e-mail stay', async () => {
  const db = fakeDb(seed({ 'enrollments/cs_2': { player: 'leo-example', customer: 'cus_sam', done: true } })); const d = deps(); const st = stripeOf({ customers: [{ id: 'cus_1', email: who.email }, { id: 'cus_sam', email: 'sam@example.test' }] });
  await C.close(db, st, who, { what: 'delete', confirm: 'DELETE' }, kids(db), d); assert.equal((await C.tick(db, st, '2027-02-17', d)).deleted, 1); assert.deepEqual(st.calls.filter((c) => c[0] === 'customer').map((c) => c[1]), ['cus_1']);
});

/* ── what the independent review found (Dec 30, 2026) ── */
const CLOSE = { what: 'delete', confirm: 'DELETE' }; const DAY = '2027-02-17';
const gone = (over) => Object.assign({ ids: new Map([['leo-example', 'removed-1']]), names: ['Leo Example', 'Pat Example'], email: 'ann@x.com' }, over);

test('a child who became the other parent\'s, or trains again, is never erased with the account', async () => {
  let db = fakeDb(full()); let d = deps(); const st = stripeOf(); await C.close(db, st, who, CLOSE, kids(db), d);
  Object.assign(db._docs.get('players/leo-example/private/contact'), { email: 'sam@example.test', logins: [{ email: who.email }] });
  assert.equal((await C.tick(db, st, DAY, d)).deleted, 1); assert.ok(db._docs.has('players/leo-example')); assert.ok(db._docs.has('weekNotes/w_leo-example')); assert.deepEqual(db._docs.get('players/leo-example/private/contact').logins, []); assert.ok(!db._docs.has('players/mia-example'));
  db = fakeDb(seed()); d = deps(); await C.close(db, st, who, CLOSE, kids(db), d); db._docs.get('players/leo-example').status = 'active'; d.mails.length = 0;
  assert.deepEqual((({ deleted, held }) => [deleted, held])(await C.tick(db, st, DAY, d)), [0, 1]); assert.ok(db._docs.has('players/leo-example')); assert.equal(d.mails.length, 1, 'the family is told why'); await C.tick(db, st, '2027-02-18', d); assert.equal(d.mails.length, 1, 'once');
  assert.match(C.shape(db._docs.get('accountClosings/pat@example.test')).held, /roster again/);
});

test('an address or a name that only looks alike belongs to somebody else', () => {
  assert.equal(C.nameless({ email: 'joann@x.com', a: 'joann@x.com', b: 'ann@x.com.br' }, gone()).hit, false);
  assert.equal(C.nameless({ by: 'ann@x.com', t: 'Write to ann@x.com.' }, gone()).out.t, 'Write to .');
  assert.equal(C.nameless({ player: 'zed', playerName: 'Leo Example', coach: 'Pat Example' }, gone()).hit, false, 'another child, or a coach, with the same name');
  const r = C.nameless({ player: 'leo-example', playerName: 'Leo Example', coach: 'Pat Example', by: 'Pat Example', items: [{ pid: 'zed', name: 'Leo Example' }] }, gone()).out;
  assert.deepEqual(r, { player: 'removed-1', playerName: 'Former player', coach: 'Pat Example', by: 'Former player', items: [{ pid: 'zed', name: 'Leo Example' }] });
  assert.deepEqual(C.nameless({ players: ['leo-example', 'zed'] }, gone()).out.players, ['removed-1', 'zed'], 'the head count stays');
});

test('team chats and the Admin log: address, number and a name nobody else has are taken out', () => {
  const out = C.scrubText({ text: 'Parent: Pat Example · (555) 555-0100 · ann@x.com · Leo Example', by: 'desk@x.com' }, { email: 'ann@x.com', phones: ['5555550100'], sole: ['Leo Example'] }).out;
  assert.equal(out.text, 'Parent: Pat Example ·  ·  · Former player'); assert.equal(out.by, 'desk@x.com');
});

test('more ways to owe: a late cancel, a private for the other parent\'s child, a draft invoice, a semester, an away child in Play by Point, no main e-mail', async () => {
  const of = async (more, st) => { const db = fakeDb(seed(more)); return (await C.check(db, stripeOf(st), who, kids(db), deps())).blocks; };
  assert.equal((await of({ 'familyPrivates/x': { player: 'leo-example', date: '2027-02-08', status: 'canceled', bill: { state: 'owed', cents: 9000 } } }))[0].cents, 9000);
  assert.equal((await of({ 'familyPrivates/x': { player: 'zed-other', email: who.email, date: '2027-02-08', status: 'confirmed', bill: { state: 'owed', cents: 9000 } } })).length, 1);
  assert.equal((await of({}, { invoices: [{ id: 'i', customer: 'cus_1', status: 'draft', amount_due: 500, amount_remaining: 500 }] })).length, 1);
  assert.equal((await of({ 'players/leo-example': { name: 'Leo Example', status: 'active', source: 'enroll', enroll: { kind: 'semester', endsOn: '2027-05-28' } } }))[0].k, 'training');
  assert.equal((await of({ 'players/leo-example': { name: 'Leo Example', status: 'away', source: 'Play by Point' } }))[0].k, 'training');
  assert.equal((await of({ 'players/leo-example/private/contact': { phone: '1' } }))[0].k, 'unclear');
});

test('a private paid at the desk: an owner marks it and the account can close', async () => {
  const db = fakeDb(seed({ 'familyPrivates/x_1': { player: 'leo-example', date: '2027-02-08', status: 'confirmed', bill: { state: 'owed', cents: 9000, why: 'done' } } }));
  const b = (await C.check(db, stripeOf(), who, kids(db), deps())).blocks; assert.equal(b[0].private, 'x_1'); await C.settlePrivate(db, 'x_1', 'owner@example.test');
  const bill = db._docs.get('familyPrivates/x_1').bill; assert.deepEqual([bill.state, bill.cents, bill.by, bill.why], ['paid', 9000, 'owner@example.test', 'done']); assert.deepEqual((await C.check(db, stripeOf(), who, kids(db), deps())).blocks, []);
  await assert.rejects(C.settlePrivate(db, 'a/b', 'o'), (e) => e.status === 400);
});

test('the lists the first version missed', async () => {
  const db = fakeDb(Object.assign(full(), {
    'smsLog/r1': { kind: 'reply', phone: '+15555550100', body: 'hello', players: ['leo-example'] }, 'smsLog/r2': { kind: 'reply', body: 'x', players: ['leo-example', 'zed-other'] },
    'switchRoster/s': { player: 'Leo Example', guardian: 'Pat Example', email: who.email, phone: '5555550100' }, 'customPlans/c': { player: 'Leo Example', email: who.email }, 'discounts/d': { player: 'leo-example', playerName: 'Leo Example', percent: 10 },
    'tryouts/pd_1': { name: 'Leo Example', parent: 'Pat Example', email: '' }, 'tryouts/pd_2': { name: 'Leo Example', parent: 'Someone Else', email: '' },
    'teamChats/desk': { last: { text: 'Leo Example enrolled' } }, 'teamChats/desk/messages/m': { by: 'bot', text: 'Leo Example · 555-555-0100 · pat@example.test' }, 'adminLog/l': { target: 'Leo Example', what: 'x' },
    'courtHolds/h': { ref: 'fp', player: 'Leo Example', by: 'pat@example.test', label: 'Kim · Leo Example' } }));
  db._docs.get('players/leo-example').legacyRate = true;
  const d = deps(); const st = stripeOf(); await C.close(db, st, who, CLOSE, kids(db), d); const t = await C.tick(db, st, DAY, d); assert.equal(t.deleted, 1, JSON.stringify(t)); const has = (p) => db._docs.has(p);
  for (const p of ['smsLog/r1', 'switchRoster/s', 'customPlans/c', 'tryouts/pd_1']) assert.ok(!has(p), p); assert.ok(has('tryouts/pd_2')); assert.deepEqual(db._docs.get('smsLog/r2').players, ['zed-other']);
  for (const p of ['discounts/d', 'teamChats/desk', 'teamChats/desk/messages/m', 'adminLog/l', 'courtHolds/h']) assert.ok(!/Leo Example|leo-example|pat@|555-0100/.test(JSON.stringify(db._docs.get(p))), p + JSON.stringify(db._docs.get(p)));
  assert.match(db._docs.get('enrollments/cs_1').player, /^removed-l-/, 'the id can go to a new child: the old payment does not follow it'); assert.match(db._docs.get('familyPrivates/fp').player, /^removed-l-/, 'the coach keeps the old price'); assert.equal(db._docs.get('enrollments/cs_1').paidCents, 69500);
});

test('someone who joined the team keeps the sign-in; a grandparent who paid once keeps the card', async () => {
  const db = fakeDb(seed({ 'enrollments/cs_3': { player: 'leo-example', customer: 'cus_gran', done: true } })); const d = deps(); const st = stripeOf({ customers: [{ id: 'cus_1', email: who.email }, { id: 'cus_gran', email: 'gran@example.test' }] });
  await C.close(db, st, who, CLOSE, kids(db), d); assert.match(d.desk[0], /Someone else has also paid/);
  d.isTeam = async () => true; assert.equal((await C.tick(db, st, DAY, d)).held, 1); assert.deepEqual(d.logins, []);
  d.isTeam = async () => false; assert.equal((await C.tick(db, st, DAY, d)).deleted, 1); assert.deepEqual(st.calls.filter((c) => c[0] === 'customer').map((c) => c[1]), ['cus_1']);
});

test('a reopening that fails changes nothing and can be tried again', async () => {
  const db = fakeDb(seed()); const d = deps(); await C.close(db, stripeOf(), who, { what: 'pause' }, kids(db), d); const run = db.runTransaction; db.runTransaction = async () => { throw new Error('busy'); };
  await assert.rejects(C.reopen(db, who, d)); assert.ok(db._docs.has('accountClosings/pat@example.test')); db.runTransaction = run; await C.reopen(db, who, d, 'owner@example.test'); assert.equal(db._docs.get('players/mia-example').status, 'away'); assert.match(d.desk[d.desk.length - 1], /by an owner/);
});

test('second review: the coach\'s price on a lesson marked paid, a child who moved is open again, names in batches and Admin lines', async () => {
  const L = { player: 'leo-example', date: '2027-02-08', status: 'confirmed', dur: 60, coach: 'Kim' }; let db = fakeDb(seed({ 'familyPrivates/x': L })); const price = require('../lib/coachcal').centsOf(60, 'Kim'); assert.ok(price > 0);
  assert.equal((await C.check(db, stripeOf(), who, kids(db), deps())).blocks[0].cents, price); await C.settlePrivate(db, 'x', 'o@example.test'); assert.equal(db._docs.get('familyPrivates/x').bill.cents, price, 'never zero: the coach is paid from it');
  db = fakeDb(seed({ 'smsBatches/b': { body: 'Hi Leo Example' }, 'payPeriods/p': { data: { unpaid: [{ player: 'Leo Example' }] } }, 'backend/state': { notifications: [{ subject: 'Leo Example', to: '555-555-0100' }], blocks: [{ label: 'Leo Example' }] } })); const d = deps(); await C.close(db, stripeOf(), who, CLOSE, kids(db), d);
  Object.assign(db._docs.get('players/mia-example/private/contact'), { email: 'sam@example.test' }); assert.equal((await C.tick(db, stripeOf(), DAY, d)).deleted, 1);
  assert.deepEqual([db._docs.get('players/mia-example').status, db._docs.get('players/mia-example').closedByFamily], ['away', false]);
  for (const p of ['smsBatches/b', 'payPeriods/p', 'backend/state']) assert.ok(!/Leo Example|555-0100/.test(JSON.stringify(db._docs.get(p))), p);
});

test('the marketing answer: a second parent who leaves takes the name off it, the answer stays; a waiting one goes', async () => {
  const sam = { email: 'sam@example.test', name: 'Sam' }; const db = fakeDb(seed({ 'players/leo-example/private/media': { answer: 'no', by: 'Sam', email: sam.email, at: 1, history: [{ answer: 'no', by: 'Sam', email: sam.email }, { answer: 'yes', by: 'Pat', email: who.email }] }, 'enrollMedia/cs_9': { answer: 'yes', email: sam.email }, 'familyLogins/sam@example.test': { players: ['leo-example'] } })); const d = deps();
  await C.close(db, stripeOf(), sam, CLOSE, [Object.assign({ id: 'leo-example' }, db._docs.get('players/leo-example'))], d); assert.equal((await C.tick(db, stripeOf(), DAY, d)).deleted, 1);
  const m = db._docs.get('players/leo-example/private/media'); assert.equal(m.answer, 'no'); assert.ok(!/sam/i.test(JSON.stringify(m))); assert.equal(m.history[1].by, 'Pat'); assert.ok(!db._docs.has('enrollMedia/cs_9'));
});

test('the accepted agreement is kept like a signed waiver, without the e-mail', async () => {
  const db = fakeDb(seed({ 'agreements/pat@example.test': { version: '2026-12-30', at: 7, name: 'Pat Example', history: [{ version: '2026-12-30', at: 7, name: 'Pat Example', players: ['leo-example'] }] }, 'agreements/sam@example.test': { version: '2026-12-30', players: ['leo-example', 'zed-other'], history: [{ version: '2026-12-30', players: ['leo-example'] }] } })); const d = deps(); await C.close(db, stripeOf(), who, CLOSE, kids(db), d); await C.tick(db, stripeOf(), DAY, d);
  assert.ok(!db._docs.has('agreements/pat@example.test')); const k = [...db._docs.entries()].filter(([p]) => p.startsWith('signedWaivers/')).map(([, v]) => v); assert.deepEqual([k.length, k[0].version, k[0].signedAt, k[0].history.length, /@|leo-example/.test(JSON.stringify(k))], [1, '2026-12-30', 7, 1, false]);
  assert.deepEqual(db._docs.get('agreements/sam@example.test'), { version: '2026-12-30', players: ['zed-other'], history: [{ version: '2026-12-30', players: [] }] }, 'the other parent keeps the acceptance, without the child');
});
