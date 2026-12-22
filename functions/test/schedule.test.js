'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const SCH = require('../lib/schedule'); const C = require('../lib/coachcal'); const COURTS = require('../lib/courts');
const { fakeDb } = require('./fake-db');

/* Dec 22, 2026: the court tests below book "in two days" on the real clock, and from Dec 22 to Dec 30 that day is Dec 24, 25, 31 or
   Jan 1: closed or a half day, so four tests failed and no merge could publish that week. Every test here runs with no holiday on
   the list, except the test of the holiday rule itself (F-147), which reads the real list. */
const HOL = (() => { const R = require('../lib/calendar').RULES; return { R, closed: R.academy_closed, half: R.half_days }; })();
test.beforeEach((t) => { const real = /^F-147/.test(t.name); HOL.R.academy_closed = real ? HOL.closed : { dates: [] }; HOL.R.half_days = real ? HOL.half : { days: [] }; });

/* The rest of the one schedule (Nov 20, 2026). Invented people; a Monday far ahead. */
const DAY = '2027-03-01'; const NOW = Date.parse('2027-02-01T15:00:00Z');
const kid = (i, coach, time, prog, days) => ({ name: 'Kid ' + i, coach, status: 'active', enroll: { days: days || ['Mon'], programName: prog, pbp: { time } } });
const seed = () => { const o = {
  'backend/state': { blocks: [{ id: 'old', label: 'Afterschool', courts: ['1', '2'], dows: [1], start: 16, end: 18 }, { id: 't', label: 'Open', courts: ['8', '9', '10', '11', '12'], dows: [1], start: 8, end: 20, event: true }], bookings: [], privates: [] },
  'groups/after': { coaches: ['Nico', 'Lee'], directors: ['kam@example.test'] } };
  for (let i = 0; i < 6; i++) o['players/a' + i] = kid(i, 'Nico', '04:00 PM-06:00 PM', 'Afterschool');
  for (let i = 0; i < 8; i++) o['players/u' + i] = kid('u' + i, 'Lee', '04:30 PM-06:00 PM', '10 & Under');
  for (let i = 0; i < 12; i++) o['players/h' + i] = kid('h' + i, 'Ana', '07:45 AM-09:45 AM', 'High Performance');
  return o; };
const fresh = () => { C._clock(() => NOW); C._reset(); SCH._clock(() => NOW); return fakeDb(seed()); };
const coach = { email: 'nico@example.test', name: 'Nico Example', keys: ['nico'] };
const dir = { email: 'kam@example.test', name: 'Kam Example', keys: ['kam'], director: true };
const owner = { email: 'own@example.test', name: 'Olive Owner', keys: ['olive'], owner: true, admin: true, director: true };

test('who may touch whose calendar', async () => {
  const db = fresh();
  assert.deepEqual((await SCH.scope(db, coach)).keys, ['nico']);
  const dk = (await SCH.scope(db, dir)).keys; assert.ok(dk.includes('lee') && dk.includes('nico') && !dk.includes('ana'));
  assert.ok((await SCH.scope(db, owner)).keys.includes('ana'));
  const w = await SCH.week(db, coach, { coach: 'ana', from: DAY }); assert.equal(w.coach, 'nico'); assert.equal(w.coaches.length, 0);
  const wd = await SCH.week(db, dir, { coach: 'lee', from: DAY }); assert.equal(wd.coach, 'lee'); assert.equal(wd.canEdit, true);
  await assert.rejects(SCH.setHours(db, coach, { coach: 'ana', from: 8, to: 12 }), (e) => e.status === 403);
});

test('hours: a coach sets when families can book', async () => {
  const db = fresh(); await SCH.setHours(db, coach, { from: 9, to: 12, closed: ['Mon'] });
  const w = await SCH.week(db, coach, { from: DAY }); assert.deepEqual(w.hours, { from: 9, to: 12, closed: ['mon'] });
  assert.equal(w.days[0].open, 0); assert.equal(w.days[1].open, 5);       // Tuesday: 9 to 12, hour lessons on the half hour
});

test('a full day off goes through an owner', async () => {
  const db = fresh(); const told = [];
  await assert.rejects(SCH.setOff(db, coach, { date: DAY, start: 7, end: 19 }), (e) => e.code === 'fullday');
  await SCH.setOff(db, coach, { date: DAY, start: 12, end: 13 });
  const r = await SCH.askOff(db, coach, { from: '2027-03-02', to: '2027-03-03', note: 'Family' }, { tellOwners: async (t) => told.push(t) });
  assert.equal(r.status, 'pending'); assert.equal(told.length, 1);
  let w = await SCH.week(db, owner, { coach: 'nico', from: DAY }); assert.equal(w.requests.length, 1); assert.equal(w.pending.length, 1); assert.ok(w.days[1].open > 0);
  await assert.rejects(SCH.decideOff(db, dir, { id: r.id, ok: true }), (e) => e.status === 403);
  await SCH.decideOff(db, owner, { id: r.id, ok: true }, { tellCoach: async (n, t) => told.push(t) });
  w = await SCH.week(db, coach, { from: DAY }); assert.equal(w.days[1].open, 0); assert.equal(w.days[2].open, 0); assert.ok(w.days[3].open > 0); assert.equal(w.pending.length, 0);
  assert.match(told[1], /approved/);
});

test('a coach adds a private: own players only, a real court, no double booking', async () => {
  const db = fresh(); const said = [];
  const s = await SCH.coachSlots(db, coach, { date: DAY, start: 10 }); assert.ok(s.slots.some((x) => x.start === 10)); assert.ok(s.courts.some((c) => c.id === '5')); assert.ok(!s.courts.some((c) => c.id === '8'));
  await assert.rejects(SCH.coachBook(db, coach, { player: 'h0', date: DAY, start: 10, court: '5' }), (e) => e.status === 403);
  const b = await SCH.coachBook(db, coach, { player: 'a0', date: DAY, start: 10, court: '5' }, { tellDesk: async (t) => said.push(t) }); assert.equal(b.courtName, 'Court 5');
  await assert.rejects(SCH.coachBook(db, coach, { player: 'a1', date: DAY, start: 10.5, court: '6' }), (e) => e.status === 409);
  await assert.rejects(SCH.coachBook(db, dir, { coach: 'lee', player: 'u0', date: DAY, start: 10, court: '5' }), (e) => e.status === 409);
  const w = await SCH.week(db, coach, { from: DAY }); const it = w.days[0].items.find((x) => x.what === 'private'); assert.equal(it.origin, 'coach'); assert.equal(it.ack, true);
  await SCH.coachCancel(db, coach, { id: b.id }); assert.ok((await COURTS.free(db, DAY, 10, 60, 'tennis')).some((c) => c.id === '5'));
});

test('a family reserves a court: free courts only, one a day, cancel frees it', async () => {
  const db = fresh(); const fam = { email: 'maria@example.test', name: 'Maria Example', member: true };
  const today = require('../lib/calendar').todayET(); const d = require('../lib/calendar').addDays(today, 2);
  const s = await SCH.rentSlots(db, fam, { date: d }); assert.ok(s.slots.length > 0);
  const st = s.slots[s.slots.length - 1].start; const cs = (await SCH.rentSlots(db, fam, { date: d, start: st })).courts; assert.ok(cs.length > 0);
  const b = await SCH.rentBook(db, fam, { date: d, start: st, court: cs[0].id }, {});
  assert.ok(!(await SCH.rentSlots(db, fam, { date: d, start: st })).courts.some((c) => c.id === cs[0].id));
  await assert.rejects(SCH.rentBook(db, fam, { date: d, start: st, court: cs[1].id }, {}), (e) => e.code === 'limit');
  await assert.rejects(SCH.rentBook(db, { email: 'x@example.test', member: true }, { date: d, start: st, court: cs[0].id }, {}), (e) => e.status === 409);
  assert.equal((await SCH.rentList(db, fam)).list.length, 1);
  const mails = []; await SCH.rentCancel(db, fam, { id: b.id }, { tellFamily: async (to, m) => mails.push(m) }); assert.equal((await SCH.rentList(db, fam)).list.length, 0);
  assert.equal(mails.length, 1); assert.match(mails[0].subject, /^Court canceled: /); assert.match(mails[0].text, /Nothing was charged/);   // F-62: a free court canceled gets the e-mail too
  await assert.rejects(SCH.rentSlots(db, fam, { date: require('../lib/calendar').addDays(today, 30) }), (e) => e.status === 400);
});

test('the academy plan: two a court, four for 10 and under, one bank, around what is taken', async () => {
  const db = fresh(); const p = await SCH.plan(db, DAY);
  const hp = p.sessions.find((s) => s.label === 'High Performance'); assert.equal(hp.courts.length, 6);
  assert.ok(!hp.courts.some((c) => ['9', '10', '11', '12'].includes(c)));                      // the tournament keeps its courts from 8
  const as = p.sessions.find((s) => s.label === 'Afterschool'); assert.deepEqual(as.courts, ['5', '6', '7']);   // 6 players, the bank of three
  const u = p.sessions.find((s) => s.label === '10 and under'); assert.equal(u.courts.length, 2); assert.equal(u.perCourt, 4);
  assert.ok(!u.courts.some((c) => as.courts.includes(c)));
  await SCH.coachBook(db, coach, { player: 'a0', date: DAY, start: 13, court: '5' }, {});       // a private elsewhere in the day does not matter
  const out = await SCH.applyPlan(db, owner, { date: DAY }); assert.equal(out.days[0].sessions, 3);
  assert.ok(!(await COURTS.free(db, DAY, 16, 60, 'tennis')).some((c) => c.id === '5'));
  const w = await SCH.week(db, coach, { from: DAY }); assert.ok(w.days[0].plan.some((x) => /Afterschool/.test(x.label) && /Court 5/.test(x.courts)));
  const again = await SCH.applyPlan(db, owner, { date: DAY }); assert.equal(again.days[0].halfHours, out.days[0].halfHours);
  await assert.rejects(SCH.applyPlan(db, coach, { date: DAY }), (e) => e.status === 403);
});

test('rain: renters and privates are told, the same people hear the courts are ready', async () => {
  const db = fresh(); const CALm = require('../lib/calendar'); const today = CALm.todayET(new Date(NOW)); const n = C.nowET(NOW); const h = Math.ceil(n.h * 2) / 2 + 0.5;
  await db.doc('rentals/r1').set({ email: 'renter@example.test', name: 'Rita', date: today, start: h, dur: 60, court: '5', status: 'confirmed' });
  await db.doc('familyPrivates/p1').set({ email: 'maria@example.test', playerName: 'Kid', date: today, start: h, dur: 60, status: 'confirmed' });
  await db.doc('rentals/r2').set({ email: 'late@example.test', date: today, start: h + 6, dur: 60, court: '6', status: 'confirmed' });
  const sent = []; const deps = { tellFamily: async (e, m) => sent.push([e, m.subject]), tellStaff: async () => {} };
  const pre = await SCH.rain(db, owner, {}, deps); assert.equal(pre.rentals, 1); assert.equal(pre.privates, 1); assert.equal(sent.length, 0);
  await assert.rejects(SCH.rain(db, coach, { send: 'rain' }, deps), (e) => e.status === 403);
  const a = await SCH.rain(db, owner, { send: 'rain' }, deps); assert.equal(a.sent, 2); assert.ok(sent.every((x) => /Rain delay/.test(x[1])));
  const b = await SCH.rain(db, owner, { send: 'ready' }, deps); assert.equal(b.sent, 2); assert.match(sent[3][1], /ready/);
  await assert.rejects(SCH.rain(db, owner, { send: 'ready' }, deps), (e) => e.status === 400);
});

test('someone who is not an academy family pays by card: held while paying, theirs once paid, freed if not', async () => {
  const db = fresh(); const CALm = require('../lib/calendar'); const d = CALm.addDays(CALm.todayET(), 2); const out = { email: 'pat@example.test', name: 'Pat Example' }; const said = []; let paid = false;
  const deps = { checkout: async (o) => { said.push(o.cents); return { url: 'https://pay.example/' + o.id, id: 'cs_1' }; }, paid: async () => ({ paid, intent: 'pi_1' }), tellDesk: async (t) => said.push(t), tellFamily: async () => {} };
  await assert.rejects(SCH.rentBook(db, out, { date: d, start: 10, dur: 90, court: '5' }, {}), (e) => e.status === 503);
  const b = await SCH.rentBook(db, out, { date: d, start: 10, dur: 90, court: '5' }, deps); assert.equal(b.cents, 3000); assert.match(b.pay, /pay\.example/);
  assert.ok(!(await SCH.rentSlots(db, out, { date: d, start: 10, dur: 60 })).courts.some((c) => c.id === '5'));         // held while they pay
  assert.equal((await SCH.rentList(db, out)).list[0].pending, true);
  assert.equal((await SCH.rentConfirm(db, out, { id: b.id }, deps)).ok, false);                                          // not paid yet
  await assert.rejects(SCH.rentConfirm(db, { email: 'x@example.test' }, { id: b.id }, deps), (e) => e.status === 404);
  paid = true; const c = await SCH.rentConfirm(db, out, { id: b.id }, deps); assert.equal(c.status, 'confirmed'); assert.ok(said.some((t) => /Paid \$30\.00/.test(String(t))));
  assert.equal((await SCH.rentConfirm(db, out, { id: b.id }, deps)).status, 'confirmed');                                // asked twice: told once
  assert.equal(said.filter((t) => /Paid \$30\.00/.test(String(t))).length, 1);
  // one that is never paid goes back on the schedule
  const d2 = CALm.addDays(d, 1); paid = false; const b2 = await SCH.rentBook(db, out, { date: d2, start: 9, court: '6' }, deps);
  SCH._clock(() => NOW + 40 * 60000); assert.equal(await SCH.rentSweep(db), 1); SCH._clock(() => NOW);
  assert.ok((await SCH.rentSlots(db, out, { date: d2, start: 9, dur: 60 })).courts.some((c2) => c2.id === '6')); assert.ok(b2.id);
  // an academy family still reserves for free
  const fam = await SCH.rentBook(db, { email: 'maria@example.test', name: 'Maria', member: true }, { date: d, start: 12, court: '6' }, {}); assert.equal(fam.pay, undefined);
});

test('a profile without a child: sign up, add an adult, book with it', async () => {
  const CL = require('../lib/client'); const db = fresh();
  await assert.rejects(CL.signup(db, { email: 'pat@example.test', name: 'Pat Example', phone: '12' }, {}), (e) => e.code === 'phone');
  await CL.signup(db, { email: 'Pat@Example.test', name: 'Pat Example', phone: '561 555 0100' }, { isTeam: async () => false, onFile: async () => false });
  assert.equal((await CL.get(db, 'pat@example.test')).name, 'Pat Example');
  await CL.signup(db, { email: 'pat@example.test', name: 'Someone Else', phone: '561 555 0199' }, {}); assert.equal((await CL.get(db, 'pat@example.test')).name, 'Pat Example');   // never overwritten from outside
  const who = { email: 'pat@example.test', name: 'Pat Example' }; const a = await CL.addPerson(db, who, { name: 'Pat Example' });
  await assert.rejects(CL.addPerson(db, who, { name: 'pat example' }), (e) => e.status === 409);
  const people = CL.people(await CL.get(db, who.email)); assert.equal(people.length, 1); assert.equal(people[0].id, a.person.id);
  const s = await C.familySlots(db, who, { player: a.person.id, date: DAY, coach: 'nico' }, people); assert.ok(s.slots.length > 0);
  await CL.removePerson(db, who, { id: a.person.id }); assert.equal(CL.people(await CL.get(db, who.email)).length, 0);
});

test('a paid court canceled 24 hours ahead is refunded; later it is not', async () => {
  const db = fresh(); C._clock(null); SCH._clock(null); const CALm = require('../lib/calendar'); const n = C.nowET(Date.now()); const out = { email: 'pat@example.test', name: 'Pat Example' }; const refunds = []; const said = [];
  const deps = { checkout: async (o) => ({ url: 'https://pay.example/' + o.id, id: 'cs_1' }), paid: async () => ({ paid: true, intent: 'pi_9' }), refund: async (o) => { refunds.push(o); return { id: 're_1' }; }, tellDesk: async (t) => said.push(t), tellFamily: async (e, m) => said.push(m.text) };
  const far = CALm.addDays(n.date, 3); const a = await SCH.rentBook(db, out, { date: far, start: 10, court: '5' }, deps); await SCH.rentConfirm(db, out, { id: a.id }, deps);
  const c1 = await SCH.rentCancel(db, out, { id: a.id }, deps); assert.equal(c1.refunded, true); assert.deepEqual(refunds, [{ id: a.id, intent: 'pi_9', cents: 2000 }]); assert.ok(said.some((t) => /on its way back to your card/.test(t)));
  assert.ok((await SCH.rentSlots(db, out, { date: far, start: 10, dur: 60 })).courts.some((c) => c.id === '5'));
  // less than 24 hours away whatever the hour the tests run at: no refund, the admin team is told
  const today = n.h < 19; const soon = today ? n.date : CALm.addDays(n.date, 1); const st = today ? Math.max(7, Math.ceil(n.h) + 1) : 7; const b = await SCH.rentBook(db, out, { date: soon, start: st, court: '6' }, deps); await SCH.rentConfirm(db, out, { id: b.id }, deps);
  const c2 = await SCH.rentCancel(db, out, { id: b.id }, deps); assert.equal(c2.refunded, false); assert.equal(c2.late, true); assert.equal(refunds.length, 1); assert.ok(said.some((t) => /no refund, unless you decide otherwise/.test(t)));
  // the refund fails at the bank: the admin team is told to do it by hand
  const c = await SCH.rentBook(db, out, { date: CALm.addDays(n.date, 2), start: 10, court: '5' }, deps); await SCH.rentConfirm(db, out, { id: c.id }, deps);
  const c3 = await SCH.rentCancel(db, out, { id: c.id }, Object.assign({}, deps, { refund: async () => { throw new Error('down'); } })); assert.equal(c3.refunded, false); assert.ok(said.some((t) => /REFUND NEEDED/.test(t)));
  C._clock(() => NOW); SCH._clock(() => NOW);
});

test('a client profile keeps a picture and quiet nights', async () => {
  const CL = require('../lib/client'); const db = fresh(); const who = { email: 'pat@example.test', name: 'Pat Example' };
  const r = await CL.save(db, who, { name: 'Pat Example', phone: '561 555 0100', photo: 'data:image/jpeg;base64,AAAA', quiet: true }); assert.equal(r.quiet, true); assert.equal(r.photo, 'data:image/jpeg;base64,AAAA');
  await assert.rejects(CL.save(db, who, { photo: 'data:text/html;base64,AAAA' }), (e) => e.code === 'photo');
  const r2 = await CL.save(db, who, { phone: '561 555 0101' }); assert.equal(r2.photo, 'data:image/jpeg;base64,AAAA'); assert.equal(r2.quiet, true);     // saving the phone keeps the rest
});

test('the weekly review: what families asked, from the app and the website, with nothing made up', async () => {
  const B = require('../lib/brain'); B._reset(); const db = fresh(); const now = Date.now(); const add = (o) => db.collection('assistantLog').add(Object.assign({ a: '', action: '', took: 0 }, o));
  await add({ at: now - 1 * 864e5, q: 'How much is the after school program?', src: 'app' });
  await add({ at: now - 2 * 864e5, q: 'What does the winter camp cost?', src: 'app', action: 'camp' });
  await add({ at: now - 2 * 864e5, q: 'Can I get a refund for last month?', src: 'app', action: 'request' });
  await add({ at: now - 9 * 864e5, q: 'Is there a camp in summer?', src: 'app' });                                // the week before
  await B.note(db, { q: 'Do you rent courts on Sunday?', channel: 'whatsapp' }); await B.note(db, { q: 'hi' });   // too short: not kept
  await B.wonder(db, 'Do you have a pro shop?', 'web');
  const r = await B.review(db, Date.now() + 1000);
  assert.equal(r.total, 4); assert.equal(r.app, 3); assert.equal(r.web, 1); assert.equal(r.before, 1); assert.equal(r.toAdmin, 1); assert.equal(r.booked, 1);
  assert.equal(r.topics[0].topic, 'Prices and billing'); assert.equal(r.topics[0].n, 3); assert.ok(r.topics.some((t) => t.topic === 'Courts'));
  assert.equal(r.unanswered.length, 1); assert.match(B.headline(r), /4 questions .* 1 sent to Admin, 1 waiting/);
});

test('a client with a card on file pays with it, without the payment page; a refused card falls back to the page', async () => {
  const db = fresh(); C._clock(null); SCH._clock(null); const CALm = require('../lib/calendar'); const d = CALm.addDays(C.nowET(Date.now()).date, 2); const out = { email: 'pat@example.test', name: 'Pat Example' }; const said = []; const mail = []; let ok = true; let has = true; const charged = [];
  const deps = { checkout: async (o) => ({ url: 'https://pay.example/' + o.id, id: 'cs_1' }), paid: async () => ({ paid: true, intent: 'pi_page' }), refund: async (o) => { said.push('refund ' + o.intent); return { id: 're_1' }; },
    card: async () => (has ? { customer: 'cus_secret', pm: 'pm_secret', brand: 'Visa', last4: '4417' } : null), charge: async (o) => { charged.push(o.cents); return ok ? { ok: true, intent: 'pi_card' } : { ok: false }; }, tellDesk: async (t) => said.push(t), tellFamily: async (e, m) => mail.push(m.text) };
  // the sheet is told which card, and nothing more than the brand and the last four digits
  const l = await SCH.rentList(db, out, deps); assert.deepEqual(l.card, { brand: 'Visa', last4: '4417' }); assert.ok(!/cus_secret|pm_secret/.test(JSON.stringify(l)));
  assert.equal((await SCH.rentList(db, Object.assign({ member: true }, out), deps)).card, undefined);                    // an academy family pays nothing, so no card is shown
  // not chosen: the payment page, as before
  const p = await SCH.rentBook(db, out, { date: d, start: 9, court: '5' }, deps); assert.match(p.pay, /pay\.example/); assert.equal(charged.length, 0); await SCH.rentCancel(db, out, { id: p.id }, deps);
  // chosen: charged at once, confirmed, told once
  const b = await SCH.rentBook(db, out, { date: d, start: 10, dur: 90, court: '5', card: true }, deps); assert.equal(b.charged, true); assert.equal(b.pay, undefined); assert.deepEqual(charged, [3000]); assert.ok(!/cus_secret|pm_secret/.test(JSON.stringify(b)));
  const row = (await SCH.rentList(db, out, deps)).list[0]; assert.equal(row.pending, false); assert.equal(row.paid, 3000);
  assert.equal(said.filter((t) => /Paid \$30\.00 by card \(the card on file\)/.test(String(t))).length, 1); assert.match(mail[0], /Visa ending 4417/);
  assert.equal((await SCH.rentConfirm(db, out, { id: b.id }, deps)).status, 'confirmed'); assert.equal(said.filter((t) => /Paid \$30\.00/.test(String(t))).length, 1);
  // canceled 24 hours or more ahead: that same payment is refunded
  const c = await SCH.rentCancel(db, out, { id: b.id }, deps); assert.equal(c.refunded, true); assert.ok(said.includes('refund pi_card'));
  // the bank says no: the court stays held and the payment page opens
    ok = false; const f = await SCH.rentBook(db, out, { date: d, start: 12, court: '6', card: true }, deps); assert.match(f.pay, /pay\.example/); assert.equal(f.cardFailed, true); assert.equal((await SCH.rentList(db, out, deps)).list[0].pending, true);
  // no card on file any more: the page, and no charge is tried
  await SCH.rentCancel(db, out, { id: f.id }, deps); has = false; const n = charged.length; const g = await SCH.rentBook(db, out, { date: d, start: 14, court: '6', card: true }, deps); assert.match(g.pay, /pay\.example/); assert.equal(charged.length, n);
});

test('a refund the card processor refuses is written down and left to the admin team, never called refunded', async () => {
  const db = fresh(); C._clock(null); SCH._clock(null); const CALm = require('../lib/calendar'); const d = CALm.addDays(C.nowET(Date.now()).date, 2); const out = { email: 'pat@example.test', name: 'Pat Example' }; const said = []; const mail = [];
  const deps = { checkout: async (o) => ({ url: 'https://pay.example/' + o.id, id: 'cs_1' }), paid: async () => ({ paid: true, intent: 'pi_1' }), refund: async () => { const e = new Error('The provided key does not have the required permissions'); e.type = 'StripePermissionError'; throw e; }, tellDesk: async (t) => said.push(t), tellFamily: async (e, m) => mail.push(m.text) };
  const b = await SCH.rentBook(db, out, { date: d, start: 10, court: '5' }, deps); await SCH.rentConfirm(db, out, { id: b.id }, deps);
  const pending = (await SCH.rentList(db, out)).list; assert.equal(pending[0].until, 0, 'a paid court is not on hold');
  const c = await SCH.rentCancel(db, out, { id: b.id }, deps); assert.equal(c.paid, true); assert.equal(c.refunded, false);
  assert.ok(said.some((t) => /REFUND NEEDED: \$20\.00/.test(t))); assert.ok(mail.some((t) => /being handled by the admin team/.test(t)));
  assert.equal(db._docs.get('rentals/' + b.id).refundError, 'StripePermissionError');
  const b2 = await SCH.rentBook(db, out, { date: CALm.addDays(d, 1), start: 10, court: '5' }, deps); assert.ok((await SCH.rentList(db, out)).list[0].until > Date.now(), 'a court waiting for payment says until when it is held'); assert.ok(b2.pay);
});

test('court price: $20 an hour for everybody, an enrolled family too (owners, Dec 20, 2026); a court is bookable 3 days ahead; the old settings are not read', async () => {
  const db = fresh();
  assert.equal(SCH.RENT.enrolledFree, false);
  assert.equal(await SCH.rentFree(db, true, null), false);                                  // an enrolled family pays like anyone else
  assert.equal(await SCH.rentFree(db, false, null), false);
  assert.equal(await SCH.rentFree(db, false, { freeCourts: true }), false);                 // owners, Dec 20, 2026: a 'free courts' mark pays too
  await db.doc('settings/rental').set({ enrolledFree: true, aheadDays: 14, perDay: 5 });
  assert.equal(await SCH.rentFree(db, true, null), false);                                  // the old 'enrolled family, no charge' box does nothing
  assert.equal(SCH.RENT.aheadDays, 3);
  const out = { email: 'renter@example.com', name: 'R' }; const today = require('../lib/calendar').todayET();
  await assert.rejects(() => SCH.rentSlots(db, out, { date: require('../lib/calendar').addDays(today, 4), dur: 60 }), /up to 3 days ahead/);
});

test('court days on the family page: before the times load it offers the same 3 days ahead as the rule, so no later day shows and then goes away', () => {
  const fam = require('fs').readFileSync(require('path').join(__dirname, '../../family/index.html'), 'utf8');
  const first = fam.match(/Array\.from\(\{length:\(RT\.ahead\|\|(\d+)\)\+1\}/); const kept = fam.match(/aheadDays\|\|(\d+);/);
  assert.ok(first && kept, 'the day row and its fallback are where the test looks');
  assert.equal(Number(first[1]), SCH.RENT.aheadDays);
  assert.equal(Number(kept[1]), SCH.RENT.aheadDays);
});

test('F-101: the same court and hour reserved twice in a day gets its own payment request each time', async () => {
  const db = fresh(); const CALm = require('../lib/calendar'); const d = CALm.addDays(CALm.todayET(), 2); const out = { email: 'pat@example.test', name: 'Pat Example' }; const seen = [];
  const deps = { checkout: async (o) => { seen.push(o); return { url: 'https://pay.example/' + o.id, id: 'cs_' + seen.length }; }, paid: async () => ({ paid: false }), tellDesk: async () => {}, tellFamily: async () => {} };
  const a = await SCH.rentBook(db, out, { date: d, start: 7, dur: 60, court: '1' }, deps); await SCH.rentCancel(db, out, { id: a.id }, deps);
  SCH._clock(() => NOW + 60000);   // a minute later
  const b = await SCH.rentBook(db, out, { date: d, start: 7, dur: 60, court: '1' }, deps); SCH._clock(() => NOW); assert.equal(a.id, b.id, 'the same court and hour is the same booking id');
  assert.ok(seen[0].at && seen[1].at && seen[0].at !== seen[1].at, 'each hold carries its own time');
  assert.notEqual(SCH.rentKey.page(seen[0]), SCH.rentKey.page(seen[1])); assert.notEqual(SCH.rentKey.card(seen[0]), SCH.rentKey.card(seen[1]));
  assert.equal(SCH.rentKey.page(seen[0]), SCH.rentKey.page(Object.assign({}, seen[0])), 'a repeat of the very same request is still recognised');
  assert.notEqual(SCH.rentKey.refund({ id: a.id, intent: 'pi_1' }), SCH.rentKey.refund({ id: a.id, intent: 'pi_2' }), 'a second payment of the same slot can be refunded too');
  // when the payment page cannot be opened, the reason is kept for the owners and the court is free again
  const bad = Object.assign({}, deps, { checkout: async () => { const e = new Error('no'); e.type = 'StripeIdempotencyError'; throw e; } });
  await SCH.rentCancel(db, out, { id: b.id }, deps);
  await assert.rejects(SCH.rentBook(db, out, { date: d, start: 7, dur: 60, court: '1' }, bad), (e) => e.status === 502);
  assert.equal((await db.doc('rentals/' + a.id).get()).data().payError, 'StripeIdempotencyError');
  assert.ok((await SCH.rentSlots(db, out, { date: d, start: 7, dur: 60 })).courts.some((c) => c.id === '1'));
});

test('R-014 the coach roster on the phone: a coach sees the sessions with their own players, a director every session; Not coming stays on the list; one tap marks, changes and clears; another day and a session that is not theirs are refused', async () => {
  const ATT = require('../lib/attend'); const db = fresh();
  await db.doc(`familyDays/a1_${DAY}`).set({ player: 'a1', date: DAY, kind: 'away' });
  const mine = await ATT.roster(db, coach, { date: DAY });
  assert.equal(mine.level, 'coach'); assert.equal(mine.sessions.length, 1, 'only the session with Nico\'s players');
  const ses = mine.sessions[0]; assert.equal(ses.players.length, 6); assert.ok(ses.players.every((p) => p.mine));
  const gone = ses.players.find((p) => p.id === 'a1'); assert.equal(gone.away, true); assert.match(gone.note, /Not coming/); assert.equal(ses.expected, 5);
  const every = await ATT.roster(db, owner, { date: DAY }); assert.equal(every.sessions.length, 3);
  const opts = { today: DAY };
  const m = await ATT.mark(db, coach, { date: DAY, key: ses.key, player: 'a0', mark: 'present' }, opts); assert.equal(m.words, 'Present');
  await ATT.mark(db, coach, { date: DAY, key: ses.key, player: 'a0', mark: 'late' }, opts);
  await ATT.mark(db, coach, { date: DAY, key: ses.key, player: 'a2', mark: 'absent' }, opts);
  let again = await ATT.roster(db, coach, { date: DAY }); let s2 = again.sessions[0];
  assert.equal(s2.players.find((p) => p.id === 'a0').mark, 'late'); assert.equal(s2.players.find((p) => p.id === 'a2').mark, 'absent'); assert.equal(s2.marked, 2);
  assert.equal(s2.players.find((p) => p.id === 'a0').by, 'Nico Example');
  await ATT.mark(db, coach, { date: DAY, key: ses.key, player: 'a2', mark: '' }, opts);
  again = await ATT.roster(db, coach, { date: DAY }); assert.equal(again.sessions[0].marked, 1);
  const other = every.sessions.find((s) => s.key !== ses.key);
  await assert.rejects(() => ATT.mark(db, coach, { date: DAY, key: other.key, player: other.players[0].id, mark: 'present' }, opts), /not on your roster/);
  await assert.rejects(() => ATT.mark(db, coach, { date: DAY, key: ses.key, player: 'h0', mark: 'present' }, opts), /not on this session/);
  await assert.rejects(() => ATT.mark(db, coach, { date: DAY, key: ses.key, player: 'a0', mark: 'maybe' }, opts), /Present, Late or Absent/);
  await assert.rejects(() => ATT.mark(db, coach, { date: '2027-03-02', key: ses.key, player: 'a0', mark: 'present' }, opts), /on the day/);
  await assert.rejects(() => ATT.mark(db, coach, { date: '2027-02-22', key: ses.key, player: 'a0', mark: 'present' }, opts), /closed/);
});

test('F-147 (Dec 21, 2026): no court is rented on a closed day, and on a half day only until the day ends', () => {
  const CC = require('../lib/coachcal');
  assert.equal(CC.dayKind('2026-12-25').closed, true); assert.equal(CC.dayKind('2026-12-24').until, 13); assert.equal(CC.dayKind('2027-01-05').closed, false); assert.equal(CC.dayKind('2027-01-05').until, null);
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'schedule.js'), 'utf8');
  assert.match(src, /if \(dk\.closed\) return \{ date, dur, slots: \[\], note: 'The academy is closed that day\.'/);
  assert.match(src, /if \(dk\.until != null && h \+ dur \/ 60 > dk\.until \+ 1e-9\) continue;/);
  assert.match(src, /throw S\.err\(400, 'closed', 'The academy is closed that day\.'\)/);
  assert.match(src, /throw S\.err\(400, 'halfday'/);
});
