const test = require('node:test'); const assert = require('node:assert/strict');
const WP = require('../lib/walkpay'); const { fakeDb } = require('./fake-db');
const walk = (x) => Object.assign({ date: '2026-12-19', key: 'k', session: 'Afterschool', from: '4:00 PM', to: '6:15 PM', pid: 'p1', guest: false, name: 'Leo Sample', billing: 'dropin', status: 'to_bill' }, x || {});
const deps = (o) => { const log = { mail: [], text: [], made: [] }; return Object.assign({ log, inApp: async () => true,
  contact: async () => ({ email: 'Parent@Example.com', phone: '+15550100', name: 'Dana Sample', optIn: false, program: 'afterschool' }), card: async () => null,
  mail: async (m) => { log.mail.push(m); }, text: async (to, b) => { log.text.push([to, b]); return true; },
  makeSession: async (x) => { log.made.push(x); return { id: 'cs_test_1', url: 'https://stripe.example/pay' }; } }, o || {}); };

test('row 332: a drop-in walk-in with no card on file gets the link by e-mail at once; a text only with consent', async () => {
  const db = fakeDb({ 'coachWalkins/w1': walk() }); const d = deps();
  const out = await WP.prepare(db, 'w1', d);
  assert.equal(out.card, 'none'); assert.equal(out.cardWords, 'No card on file'); assert.equal(out.amount, 125); assert.deepEqual(out.sent, ['email']);
  assert.equal(d.log.mail.length, 1); assert.equal(d.log.mail[0].to, 'parent@example.com'); assert.match(d.log.mail[0].text, /Leo trained with us today \(Afterschool, 4:00 PM to 6:15 PM\)\. It was a drop-in session: \$125\./);
  assert.match(d.log.mail[0].text, /\/api\/pay\/walkin\?w=w1&k=[a-f0-9]{36}/); assert.equal(d.log.text.length, 0, 'no consent, no text');
  assert.doesNotMatch(JSON.stringify(out), /example\.com|5550100/, 'no contact detail leaves the file');
  await WP.prepare(db, 'w1', d); assert.equal(d.log.mail.length, 1, 'looked at again: not sent twice');
  await WP.prepare(db, 'w1', d, { again: true }); assert.equal(d.log.mail.length, 2, 'Admin can send it again');
  const db2 = fakeDb({ 'coachWalkins/w2': walk() }); const d2 = deps({ contact: async () => ({ email: 'a@example.com', phone: '+15550100', optIn: true, program: 'u10adv' }) });
  const o2 = await WP.prepare(db2, 'w2', d2); assert.deepEqual(o2.sent, ['email', 'text']); assert.equal(o2.amount, 85); assert.match(d2.log.text[0][1], /Reply STOP/);
});

test('row 332: a card on file gets the heads-up, not a link; a guest with no e-mail reads "not known" and still gets a link Admin can pass on; other billing is left alone', async () => {
  const db = fakeDb({ 'coachWalkins/w1': walk(), 'coachWalkins/g1': walk({ pid: 'guest-ann', guest: true, name: 'Ann Guest', session: '10U Advanced' }), 'coachWalkins/f1': walk({ billing: 'free', status: 'needs_approval' }), 'coachWalkins/x1': walk({ guest: true, session: 'Adult clinic' }) });
  const d = deps({ card: async () => ({ last4: '4242' }) }); const a = await WP.prepare(db, 'w1', d);
  assert.equal(a.card, 'on_file'); assert.deepEqual(a.sent, ['notice']); assert.equal(d.log.mail.length, 1); assert.match(d.log.mail[0].text, /as a drop-in: \$125\. Your card on file is charged this evening \(/); assert.match(d.log.mail[0].text, /needs the OK of your child's coach or a director first/); assert.doesNotMatch(d.log.mail[0].text, /pay\/walkin/, 'no payment link when a card is on file');
  await WP.prepare(db, 'w1', d); assert.equal(d.log.mail.length, 1, 'told once');
  const g = deps({ contact: async () => ({}) }); const b = await WP.prepare(db, 'g1', g);
  assert.equal(b.card, 'unknown'); assert.equal(b.amount, 85); assert.match(b.link, /w=g1&k=/); assert.equal(g.log.mail.length, 0);
  assert.equal((await WP.prepare(db, 'f1', deps())).skipped, 'not a drop-in');
  const x = await WP.prepare(db, 'x1', deps({ contact: async () => ({}) })); assert.equal(x.amount, null); assert.match(x.why, /Admin charges it/);
});

test('row 332: the link opens a Checkout under the family, a wrong key opens nothing, and a paid Checkout closes the walk-in', async () => {
  const db = fakeDb({ 'coachWalkins/w1': walk() }); const d = deps(); const out = await WP.prepare(db, 'w1', d); const k = /k=([a-f0-9]+)/.exec(out.link)[1];
  await assert.rejects(() => WP.open(db, 'w1', 'a'.repeat(36), d), /not valid/); await assert.rejects(() => WP.open(db, 'nope1', k, d), /not valid/);
  const o = await WP.open(db, 'w1', k, d); assert.equal(o.url, 'https://stripe.example/pay');
  assert.equal(d.log.made[0].email, 'parent@example.com'); assert.equal(d.log.made[0].lookup, 'afterschool_2027_dropin'); assert.equal(d.log.made[0].meta.walkin, 'w1');
  assert.equal((await WP.settle(db, { id: 'cs_test_1', payment_status: 'unpaid', metadata: { walkin: 'w1' } })).paid, false);
  assert.equal((await db.doc('coachWalkins/w1').get()).data().status, 'to_bill');
  assert.equal((await WP.settle(db, { id: 'cs_test_1', payment_status: 'paid', payment_intent: 'pi_1', metadata: { walkin: 'w1' } })).paid, true);
  const w = (await db.doc('coachWalkins/w1').get()).data(); assert.equal(w.status, 'billed'); assert.equal(w.pay.intent, 'pi_1'); assert.equal(w.card, 'on_file');
  assert.equal((await WP.open(db, 'w1', k, d)).paid, true, 'a second tap never opens a second payment');
  const after = await WP.look(db, 'w1', d); assert.equal(after.paid, true); assert.equal(after.link, '');
});

/* Promo codes at checkout (row 332): the one-time paths take the amount off; a code that does not work stops the payment. */
test('row 332: a promo code is checked before anything is charged', async () => {
  const CHECKOUT = require('../lib/checkout');
  const ok = { promo: { check: async (code, cents) => ({ ok: true, code: 'TOUR20', words: '20% off', offCents: Math.round(cents * 0.2), payCents: cents - Math.round(cents * 0.2) }) } };
  const r = await CHECKOUT.promoFor({ promo: 'tour20' }, ok, 15000); assert.equal(r.offCents, 3000); assert.equal(r.payCents, 12000);
  assert.equal(await CHECKOUT.promoFor({}, ok, 15000), null, 'no code typed: nothing changes');
  await assert.rejects(() => CHECKOUT.promoFor({ promo: 'OLD' }, { promo: { check: async () => ({ ok: false, message: 'That code is past its last day.' }) } }, 15000), /past its last day\. Nothing was charged/);
  await assert.rejects(() => CHECKOUT.promoFor({ promo: 'FREE' }, { promo: { check: async (c, cents) => ({ ok: true, code: 'FREE', words: '100% off', offCents: cents, payCents: 0 }) } }, 15000), /nothing is left to pay/);
  await assert.rejects(() => CHECKOUT.promoFor({ promo: 'X' }, {}, 15000), /cannot be used here/);
  const page = require('fs').readFileSync(require('path').join(__dirname, '../../enroll/index.html'), 'utf8');
  assert.match(page, /Promo code \(optional\)/); assert.match(page, /\/api\/promo\/check/); assert.match(page, /body\.promo=e\.promo\.code/);
});

test('owner, Dec 19: a drop-in walk-in with a card on file is charged that evening, once, and the parent is told; nothing else is charged', async () => {
  const today = '2026-12-19'; const card = { customer: 'cus_1', pm: 'pm_1', brand: 'Visa', last4: '4242' }; const charges = []; const told = []; const desk = [];
  const db = fakeDb({ 'coachWalkins/a': walk(), 'coachWalkins/pk': walk({ billing: 'package', status: 'to_take' }), 'coachWalkins/fr': walk({ billing: 'free', status: 'needs_approval' }), 'coachWalkins/sw': walk({ swap: true }),
    'coachWalkins/old': walk({ date: '2026-12-10' }), 'coachWalkins/untold': walk({ pay: { sent: [] } }), 'coachWalkins/tf': walk({ name: 'Leo Marlowe', pid: 'p9' }) });
  const d = deps({ card: async () => card, tell: async (e, m) => { told.push([e, m.title]); }, tellDesk: async (l) => { desk.push(l); },
    contact: async (w) => (w.pid === 'p9' ? { email: 'testfamily@proworldacademy.com', name: 'Daniel Marlowe', program: 'afterschool' } : { email: 'parent@example.com', name: 'Dana Sample', program: 'afterschool' }),
    charge: async (x) => { charges.push(x); return { id: 'pi_' + charges.length, status: 'succeeded', amount: x.test ? x.testCents : 12500 }; } });
  for (const id of ['a', 'sw', 'tf']) await WP.prepare(db, id, d);          // the coach added them today: the parents were told
  assert.match(d.log.mail[0].subject, /joined a session/);
  const out = await WP.chargeDue(db, d, today);
  assert.equal(out.charged, 2); assert.deepEqual(charges.map((c) => c.key).sort(), ['walkin_a', 'walkin_tf']); assert.equal(out.cents, 12500 + 100, 'the App Testing family pays the $1 test amount');
  const a = (await db.doc('coachWalkins/a').get()).data(); assert.equal(a.status, 'billed'); assert.equal(a.billedBy, 'auto charge'); assert.equal(a.pay.intent, 'pi_1');
  assert.match(d.log.mail[d.log.mail.length - 1].text + d.log.mail[d.log.mail.length - 2].text, /\$125 was charged to your Visa ending 4242 for Leo's drop-in session on Sat, Dec 19 \(Afterschool\)/);
  assert.ok(told.some((t) => t[1] === 'Drop-in session charged')); assert.equal(desk.length, 1);
  for (const id of ['pk', 'fr', 'sw', 'old', 'untold']) assert.notEqual((await db.doc('coachWalkins/' + id).get()).data().status, 'billed', id + ' is not charged');
  const again = await WP.chargeDue(db, d, today); assert.equal(again.charged, 0); assert.equal(charges.length, 2, 'a second run charges nothing');
  // a declined card: the walk-in stays to charge, the parent gets the payment link, and it is tried one more evening only
  const db2 = fakeDb({ 'coachWalkins/x': walk() }); const d2 = deps({ card: async () => card, charge: async () => { throw new Error('Your card was declined.'); } });
  await WP.prepare(db2, 'x', d2); const o2 = await WP.chargeDue(db2, d2, today); assert.equal(o2.failed, 1);
  const x = (await db2.doc('coachWalkins/x').get()).data(); assert.equal(x.status, 'to_bill'); assert.equal(x.pay.auto.tried, 1); assert.ok(x.pay.sent.includes('email')); assert.match(d2.log.mail[d2.log.mail.length - 1].text, /pay\/walkin\?w=x/);
  await WP.chargeDue(db2, d2, today); assert.equal((await WP.chargeDue(db2, d2, today)).failed, 0, 'not tried a third time');
});

test('a family not yet billed in the app (the owners\' switch is off) gets no link, no heads-up and no charge: Admin bills the drop-in by hand', async () => {
  const db = fakeDb({ 'coachWalkins/a': walk(), 'coachWalkins/b': walk() }); const charges = [];
  const off = deps({ inApp: async () => false, card: async () => ({ customer: 'cus_1', pm: 'pm_1' }), charge: async (x) => { charges.push(x); return { id: 'pi', status: 'succeeded', amount: 12500 }; } });
  const a = await WP.prepare(db, 'a', off); assert.equal(off.log.mail.length, 0); assert.deepEqual(a.sent, []); assert.equal(a.card, 'on_file'); assert.match(a.why, /not billed in the app yet/); assert.equal(a.inApp, false);
  const none = deps({ inApp: async () => false }); await WP.prepare(db, 'b', none); assert.equal(none.log.mail.length, 0, 'no card and the switch off: no payment link either');
  const out = await WP.chargeDue(db, off, '2026-12-19'); assert.equal(out.charged, 0); assert.equal(charges.length, 0);
});

test('a drop-in posted for an earlier day tells the parent which day it was, not "today"', async () => {
  const db = fakeDb({ 'coachWalkins/y': walk({ date: '2026-12-18' }) }); const d = deps({ card: async () => ({ customer: 'c', pm: 'p' }) });
  await WP.prepare(db, 'y', d, { today: '2026-12-19' }); assert.match(d.log.mail[0].text, /was added to the Fri, Dec 18 Afterschool session/); assert.doesNotMatch(d.log.mail[0].text, /today's/); assert.equal(d.log.mail[0].subject, 'ProWorld: Leo joined a session');
  const db2 = fakeDb({ 'coachWalkins/t': walk({ date: '2026-12-18' }) }); const d2 = deps({ card: async () => ({ customer: 'c', pm: 'p' }) });
  await WP.prepare(db2, 't', d2, { today: '2026-12-18' }); assert.match(d2.log.mail[0].text, /was added to today's Afterschool session/); assert.equal(d2.log.mail[0].subject, 'ProWorld: Leo joined a session today');
});
