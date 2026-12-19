'use strict';
/* Wave 1 of the rollout (Fix Log, Changelog rows 318, 327, 331, 332; Dec 19, 2026). */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { fakeDb } = require('./fake-db');
const C = require('../lib/coachcal');
const SMS = require('../lib/sms');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');

test('Admin Attendance opens on today, every time', () => {
  assert.match(html, /\nstate\.attDate=iso\(TODAY\);/);
  assert.ok(!html.includes('if(parse(state.attDate)<addDays(TODAY,-14))'));
});

test('Privates: a lesson later today is upcoming, not "given, not billed yet"; one that has started is given', async () => {
  const today = require('../lib/calendar').todayET(); const tomorrow = require('../lib/calendar').addDays(today, 1);
  const db = fakeDb({ 'familyPrivates/a': { player: 'p1', playerName: 'Leo Sample', coach: 'nico', kind: 'tennis', date: today, start: 9.5, dur: 60, court: '6', status: 'booked', cents: 12000 },
    'familyPrivates/b': { player: 'p1', playerName: 'Leo Sample', coach: 'nico', kind: 'tennis', date: tomorrow, start: 10, dur: 60, status: 'booked' },
    'familyPrivates/c': { player: 'p2', playerName: 'Gone Sample', coach: 'nico', kind: 'tennis', date: tomorrow, start: 11, dur: 60, status: 'canceled' } });
  try {
    C._clock(() => Date.parse('2027-02-20T11:20:00Z'));   // 6:20 AM in Florida: before the 9:30 lesson
    let l = await C.deskList(db);
    assert.equal(l.bill.length, 0, 'not given yet');
    assert.deepEqual(l.upcoming.map((x) => x.id), ['a', 'b'], 'both are upcoming, the canceled one is not');
    assert.equal(l.upcoming[0].court, '6');
    C._clock(() => Date.parse('2027-02-20T15:00:00Z'));   // 10:00 AM: the lesson has started
    l = await C.deskList(db);
    assert.deepEqual(l.bill.map((x) => x.id), ['a']);
    assert.deepEqual(l.upcoming.map((x) => x.id), ['b']);
  } finally { C._clock(null); }
  assert.ok(html.includes('FAMUP=(o.upcoming||[])') && html.includes('${agenda}${famUpHtml()}'));
});

test('Texts on the player card: one player is read, not the whole list', async () => {
  const db = fakeDb({ 'players/p1': { name: 'Leo Sample', status: 'active', group: 'as' }, 'players/p1/private/contact': { guardian: 'Pat Sample', phone: '(561) 555-0142' }, 'players/p1/private/sms': { optIn: true, at: 5, source: 'enroll' },
    'players/p2': { name: 'Other Sample', status: 'active' }, 'players/p9': { name: 'Old Sample', status: 'finished' } });
  const r = await SMS.recipient(db, 'p1');
  assert.equal(r.id, 'p1'); assert.equal(r.parent, 'Pat Sample'); assert.equal(r.optIn, true); assert.ok(r.phone);
  assert.equal(await SMS.recipient(db, 'p9'), null); assert.equal(await SMS.recipient(db, 'nobody'), null);
  const all = await SMS.recipients(db); assert.deepEqual(all.find((x) => x.id === 'p1'), r, 'the same line as on the whole list');
});

test("Today's exceptions: failed charges count unpaid invoices, and list unassigned > 48h and no card on file", () => {
  const fn = html.slice(html.indexOf('async function exceptionsModal('), html.indexOf('box.innerHTML=h;try{loadFamPv'));
  assert.ok(fn.includes("if(!LIVE){try{LIVE=await liveApi('/api/admin/overview')}catch(e){}}"));
  assert.ok(fn.includes('LIVE.openInvoices') && fn.includes("'Failed charges'"));
  assert.ok(fn.includes("'Unassigned for more than 48 hours'") && fn.includes('48*36e5'));
  assert.ok(fn.includes("'No card on file'") && !fn.includes('Not on this screen yet'));
});

test("Coaches' work has no report card column or total; the Players tab says Level B", () => {
  const fn = html.slice(html.indexOf('async function coachWorkModal('), html.indexOf('async function coachWorkModal(') + 4000);
  assert.ok(!/report card/i.test(fn.slice(0, fn.indexOf('notCounted') > 0 ? fn.indexOf('notCounted') : 3000)));
  assert.ok(html.includes("'Level '+p.level"));
});

test('Attendance, Add player: a search box and tap-a-name list, no 270-name menu; a guest takes the parent phone or e-mail', () => {
  const fn = html.slice(html.indexOf('function addMenu('), html.indexOf('function pickCourt('));
  assert.ok(fn.includes('id="apq"') && fn.includes('data-ap=') && !fn.includes('<select id="ap"'));
  assert.ok(fn.includes('id="agp"') && fn.includes('id="age"') && fn.includes('en.phone=ph') && fn.includes('en.email=em'));
});

test('A wrong-day player approved as a swap on the chip is posted as moved, never as a drop-in', () => {
  assert.ok(html.includes("else if(p.days.includes(dowName)||e.swap){recon.moved.push(p.id)}"));
  assert.ok(html.includes('id="m-swap"') && html.includes("if(en.swap)return 'SW';"));
});

test('To charge: Send payment link, Use pack and Waive sit next to Charge; none of them charges a card; texting keeps the opt-in rule', () => {
  for (const t of ['data-paylink=', 'data-usepack=', 'data-waive=']) assert.ok(html.includes(t), t);
  const fn = html.slice(html.indexOf("app.querySelectorAll('[data-paylink]')"), html.indexOf("app.querySelectorAll('[data-charge]')") > html.indexOf("app.querySelectorAll('[data-paylink]')") ? html.indexOf("app.querySelectorAll('[data-charge]')") : html.indexOf("app.querySelectorAll('[data-paylink]')") + 4000);
  assert.ok(!/chargeCard\(/.test(fn), 'no card is charged from these buttons');
  assert.ok(fn.includes("liveApi('/api/admin/text'") && fn.includes("'sms:'") && fn.includes("'mailto:'"));
  assert.ok(!/notify\('SMS',phoneFmt\(e\.phone\)/.test(html), 'a guest is never texted by the engine on posting');
});

test('Promo codes: an owner makes one; the check and the count of uses hold the last day and the limit', async () => {
  const P = require('../lib/promo'); const db = fakeDb({}); const owner = { owner: true, email: 'o@example.test', name: 'Olive Owner' }; const desk = { role: 'desk', email: 'd@example.test' };
  await assert.rejects(() => P.add(db, desk, { code: 'TOUR25', kind: 'percent', value: 25, expires: '2027-03-01' }, '2027-01-10'), /owner/i);
  await assert.rejects(() => P.add(db, owner, { code: 'AB', kind: 'percent', value: 25, expires: '2027-03-01' }, '2027-01-10'), /4 letters/);
  await assert.rejects(() => P.add(db, owner, { code: 'TOUR25', kind: 'percent', value: 120, expires: '2027-03-01' }, '2027-01-10'), /100/);
  await assert.rejects(() => P.add(db, owner, { code: 'TOUR25', kind: 'percent', value: 25, expires: '2027-01-01' }, '2027-01-10'), /past/);
  const a = await P.add(db, owner, { code: ' tour-25 ', kind: 'percent', value: 25, expires: '2027-03-01', maxUses: 1, note: 'Touring players' }, '2027-01-10');
  assert.equal(a.code.code, 'TOUR25'); assert.equal(a.code.words, '25% off'); assert.equal(a.code.state, 'running');
  await assert.rejects(() => P.add(db, owner, { code: 'TOUR25', kind: 'amount', value: 50, expires: '2027-03-01' }, '2027-01-10'), /exists/);
  let c = await P.check(db, 'tour25', '2027-01-10', 120000); assert.equal(c.ok, true); assert.equal(c.offCents, 30000); assert.equal(c.payCents, 90000);
  assert.equal((await P.check(db, 'NOPE', '2027-01-10')).ok, false);
  assert.equal((await P.check(db, 'TOUR25', '2027-03-02')).why, 'expired');
  await P.redeem(db, 'TOUR25', '2027-01-10', { player: 'p1', email: 'pat@example.test' });
  assert.equal((await P.check(db, 'TOUR25', '2027-01-11')).why, 'used_up');
  await assert.rejects(() => P.redeem(db, 'TOUR25', '2027-01-11', {}), /no longer/);
  await P.add(db, owner, { code: 'FLAT50', kind: 'amount', value: 50, expires: '2027-06-01' }, '2027-01-10');
  c = await P.check(db, 'FLAT50', '2027-01-10', 3000); assert.equal(c.offCents, 3000, 'never more than the price'); assert.equal(c.payCents, 0);
  await assert.rejects(() => P.end(db, desk, { code: 'FLAT50' }, '2027-01-10'), /owner/i);
  await P.end(db, owner, { code: 'FLAT50' }, '2027-01-10'); assert.equal((await P.check(db, 'FLAT50', '2027-01-10')).why, 'ended');
  const l = await P.list(db, '2027-01-11'); assert.equal(l.codes.length, 2); assert.equal(l.counts.running, 0); assert.equal(l.counts.used, 1);
  const idx = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8'); assert.ok(idx.includes("'POST /admin/promos/add'") && idx.includes("'POST /admin/promos/end'"));
  assert.ok(html.includes('id="pm-add"') && html.includes("liveApi('/api/admin/promos')"));
  assert.ok(!/stripe\.|chargeOnFile|createMonthlySession/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'promo.js'), 'utf8').replace("require('./stripe')", '')), 'the promo file never touches the payment account');
});

test('Messages: a Coach chats tab; reading stays with directors and owners; the list for the page is kept 45 seconds, sends read fresh', async () => {
  assert.ok(html.includes("['coachchats','Coach chats']") && html.includes('function drawCoachChats('));
  const fn = html.slice(html.indexOf('function drawCoachChats('), html.indexOf('/* ---- Compose ---- */'));
  assert.ok(fn.includes("liveApi('/api/coach/readable')") && fn.includes('/portal#/messages'));
  const db = fakeDb({ 'players/p1': { name: 'Leo Sample', status: 'active' } });
  const a = await SMS.recipientsForList(db); db._docs.set('players/p2', { name: 'New Sample', status: 'active' });
  assert.equal((await SMS.recipientsForList(db)).length, a.length, 'the kept copy');
  assert.equal((await SMS.recipients(db)).length, a.length + 1, 'a send reads fresh');
  SMS.listChanged(); assert.equal((await SMS.recipientsForList(db)).length, a.length + 1);
  const idx = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  assert.ok(/route === 'POST \/admin\/text'[\s\S]{0,700}SMS\.recipients\(ctx\.db\)/.test(idx), 'a single text still reads the consent fresh');
});

test("Who reads the coaches' chats: owners and directors always; an administrator unless an owner switched it off; the front desk only if an owner switched it on", async () => {
  const A = require('../lib/admin');
  assert.equal(A.mayReadChats('director', {}, 'd@x.test'), true); assert.equal(A.mayReadChats('owner', {}, 'o@x.test'), true);
  assert.equal(A.mayReadChats('admin', {}, 'a@x.test'), true); assert.equal(A.mayReadChats('admin', { 'a@x.test': false }, 'a@x.test'), false);
  assert.equal(A.mayReadChats('desk', {}, 'f@x.test'), false); assert.equal(A.mayReadChats('desk', { 'f@x.test': true }, 'F@x.test'), true);
  assert.equal(A.mayReadChats('coach', { 'c@x.test': true }, 'c@x.test'), false, 'never a coach');
  const db = fakeDb({ 'staff/a@x.test': { name: 'Ada Admin', role: 'admin', active: true }, 'staff/f@x.test': { name: 'Fay Desk', role: 'desk', active: true }, 'staff/c@x.test': { name: 'Cy Coach', role: 'coach', active: true, pages: ['coach-portal'] }, 'staff/d@x.test': { name: 'Di Director', role: 'director', active: true } });
  const owner = { owner: true, email: 'o@x.test' };
  await assert.rejects(() => A.setChatReader(db, { admin: true, director: true, email: 'a@x.test' }, { email: 'f@x.test', on: true }), /owner/i);
  await assert.rejects(() => A.setChatReader(db, Object.assign({ viewing: true }, owner), { email: 'f@x.test', on: true }), /owner/i);
  await assert.rejects(() => A.setChatReader(db, owner, { email: 'c@x.test', on: true }), /administrators and the front desk/);
  await A.setChatReader(db, owner, { email: 'f@x.test', on: true }); await A.setChatReader(db, owner, { email: 'a@x.test', on: false });
  const l = await A.chatReaderList(db, owner); assert.deepEqual(l.people.map((p) => p.email + ':' + p.on), ['a@x.test:false', 'f@x.test:true']);
  assert.deepEqual(await A.chatReaders(db), { 'f@x.test': true, 'a@x.test': false });
  const r = await A.readable(db, { email: 'f@x.test', canReadChats: true }); assert.deepEqual(r.coaches.map((c) => c.id), ['c@x.test'], 'coaches only: no director, admin or desk');
  assert.deepEqual(await A.readable(db, { email: 'a@x.test', canReadChats: false }), { can: false, coaches: [] });
  await assert.rejects(() => A.readAs({ director: true, canReadChats: false, email: 'a@x.test' }, 'c@x.test'), /switched on/);
  const portal = fs.readFileSync(path.join(__dirname, '..', '..', 'portal', 'index.html'), 'utf8');
  assert.ok(portal.includes('data-wact="chat-reader"') && portal.includes("api('chatreaders/set'") && portal.includes("WEB.isOwner && s.active === true && ['admin', 'desk'].includes(s.role)"));
});

test('Promo form says how long a code lasts; a court is $20 an hour for everybody on Admin (owner, Dec 19)', () => {
  assert.ok(html.includes('id="pm-lasts"') && html.includes("lasts:$('#pm-lasts').value"));
  assert.ok(html.includes('memberOff:0}') && !html.includes('enrolled families reserve at no charge') && !html.includes('no charge for enrolled families)</button>'));
});

test('To charge: Send payment link shows for every player and reads the family contact when pressed', () => {
  assert.ok(html.includes('${(p||c.phone||c.email)?`<button class="btn xs ghost" data-paylink='));
  const fn = html.slice(html.indexOf("app.querySelectorAll('[data-paylink]')"), html.indexOf("app.querySelectorAll('[data-usepack]')"));
  assert.ok(fn.includes('await loadContact(p.id)') && fn.includes('No phone or e-mail on file'));
});

test('A drop-in posted on the Admin attendance list writes the walk-in record the 8 PM run reads; reopening takes it back unless paid', async () => {
  const AT = require('../lib/attend'); const CALX = require('../lib/calendar'); const today = CALX.todayET();
  const db = fakeDb({ 'players/p1': { name: 'Leo Sample', status: 'active' } }); const desk = { role: 'desk', email: 'd@x.test', name: 'Dee Desk' };
  await assert.rejects(() => AT.deskWalkin(db, { role: 'coach', email: 'c@x.test' }, { date: today, key: 's1', player: 'p1' }), /Admin only/);
  await assert.rejects(() => AT.deskWalkin(db, desk, { date: '2020-01-01', key: 's1', player: 'p1' }), /on the day/);
  await assert.rejects(() => AT.deskWalkin(db, desk, { date: today, key: 's1', player: 'nobody' }), /not on the roster/);
  const a = await AT.deskWalkin(db, desk, { date: today, key: 's1', session: 'Afterschool', time: '4:00–7:00 PM', player: 'p1' });
  const w = db._docs.get('coachWalkins/' + a.id);
  assert.equal(w.billing, 'dropin'); assert.equal(w.status, 'to_bill'); assert.equal(w.desk, true); assert.equal(w.pid, 'p1'); assert.equal(w.guest, false); assert.equal(w.key, 'desk-s1'); assert.equal(w.name, 'Leo Sample');
  assert.equal((await AT.deskWalkin(db, desk, { date: today, key: 's1', player: 'p1' })).again, true, 'posted twice: one record');
  const g = await AT.deskWalkin(db, desk, { date: today, key: 's1', session: 'Afterschool', name: 'Walk In Kid', email: 'Pat@Example.test', phone: '(561) 555-0100' });
  const gw = db._docs.get('coachWalkins/' + g.id); assert.equal(gw.guest, true); assert.equal(gw.email, 'pat@example.test'); assert.equal(gw.phone, '5615550100');
  db._docs.set('coachWalkins/coach1', { date: today, key: 'desk-s1', billing: 'dropin', status: 'to_bill' });   // not a desk record: never touched
  db._docs.get('coachWalkins/' + g.id).pay = { state: 'paid' };
  const u = await AT.deskWalkout(db, desk, { date: today, key: 's1' });
  assert.deepEqual([u.removed, u.kept], [1, 1]); assert.ok(!db._docs.has('coachWalkins/' + a.id)); assert.ok(db._docs.has('coachWalkins/' + g.id)); assert.ok(db._docs.has('coachWalkins/coach1'));
  const idx = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  assert.ok(/route === 'POST \/admin\/attendance\/walkin'[\s\S]{0,500}WALKPAY\.prepare\(ctx\.db, w\.id/.test(idx) && idx.includes("if (!kept) await ATTEND.deskWalkout(ctx.db, who, { id: w.id });") && idx.includes('kept = d.inApp === true'));
  assert.ok(html.includes("deskWalkins(sheet,sess)};") && html.includes("deskWalkinsUndo(sheet,sess);rerender()"));
  assert.ok(html.includes("c.status='void';c.settled='walk-in record'"), 'a line the engine took leaves To charge, so nobody charges it twice');
});

test('Admin Courts: no "Enrolled family (no charge)" box', () => {
  assert.ok(!html.includes('<span>Enrolled family (no charge)</span>') && !html.includes('id="member"'));
});

test('The walk-in record of an Admin drop-in: kept for a family billed in the app (heads-up sent), not for anyone else', async () => {
  const AT = require('../lib/attend'); const W = require('../lib/walkpay'); const today = require('../lib/calendar').todayET();
  const db = fakeDb({ 'players/p1': { name: 'Leo Sample', status: 'active' } }); const desk = { role: 'desk', email: 'd@x.test' }; const mails = [];
  const deps = (inApp) => ({ contact: async () => ({ email: 'pat@example.test', name: 'Pat Sample', program: 'afterschool' }), card: async () => true, inApp: async () => inApp, mail: async (m) => { mails.push(m); }, tell: async () => {} });
  const a = await AT.deskWalkin(db, desk, { date: today, key: 's1', session: 'Afterschool', time: '4:00 PM', player: 'p1' });
  await W.prepare(db, a.id, deps(false)); assert.equal(db._docs.get('coachWalkins/' + a.id).inApp, false); assert.equal(mails.length, 0, 'not billed in the app: nothing is sent');
  await W.prepare(db, a.id, deps(true)); const w = db._docs.get('coachWalkins/' + a.id);
  assert.equal(w.inApp, true); assert.ok(w.pay.amount > 0);
  if (W.AUTO.auto_charge === true) { assert.ok(w.pay.sent.includes('notice')); assert.match(mails[0].text, /charged this evening/); }
});
