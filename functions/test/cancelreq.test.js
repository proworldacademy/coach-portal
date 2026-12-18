'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const path = require('path');
const CR = require('../lib/cancelreq');
const { fakeDb } = require('./fake-db');

/* Row 267 (Dec 18, 2026): approving a family's "Cancel the plan" request ends the plan itself. Invented people; Stripe is a stand-in. */
const unix = (iso) => Math.floor(new Date(iso + 'T05:00:00Z').getTime() / 1000);   // midnight in Florida, winter
const fakeStripe = (sub) => { const calls = []; return { calls, subscriptions: { retrieve: async (id) => { if (!sub || id !== sub.id) throw new Error('no such subscription'); return sub; }, update: async (id, patch) => { calls.push({ id, patch }); Object.assign(sub, { cancel_at_period_end: patch.cancel_at_period_end }); return sub; } } }; };
const monthly = (end) => ({ id: 'sub_1', status: 'active', cancel_at_period_end: false, items: { data: [{ current_period_end: unix(end), price: { recurring: { interval: 'month' } } }] }, metadata: {} });
const who = { email: 'desk@example.test', name: 'Dana Desk' };
const seed = () => ({ 'players/p1': { name: 'Ada Example', enroll: { subscription: 'sub_1' } }, 'players/p2': { name: 'Ben Example', enroll: {} } });
const req = (o) => Object.assign({ id: 'r1', kind: 'cancel', player: 'p1', playerName: 'Ada Example', when: 'Cancel before January 2027' }, o);

test('cancel request approved: the plan is set to end at the end of the month already paid, the record and the coaches follow', async () => {
  const st = fakeStripe(monthly('2027-01-01')); const told = []; const set = [];
  const out = await CR.endPlan(st, fakeDb(seed()), who, req(), { setPlan: async (id, patch) => { set.push({ id, patch }); return { id: 'p1' }; }, tell: async (p, sub, endsOn) => told.push(endsOn) });
  assert.equal(out.ended, true); assert.equal(out.endsOn, '2027-01-01');
  assert.deepEqual(st.calls, [{ id: 'sub_1', patch: { cancel_at_period_end: true, metadata: { cancel_by: 'desk@example.test' } } }], 'one change at Stripe: stop at period end. No charge, no refund, no cancel now');
  assert.deepEqual(set[0], { id: 'sub_1', patch: { endsOn: '2027-01-01', cancelledReason: 'family', cancelledBy: 'desk@example.test' } }); assert.deepEqual(told, ['2027-01-01']);
});

test('cancel request approved: a later last month asked is NOT ended early; a plan already ending or over is left alone', async () => {
  let st = fakeStripe(monthly('2027-01-01'));
  let out = await CR.endPlan(st, fakeDb(seed()), who, req({ when: 'Cancel before February 2027' }), {});
  assert.deepEqual([out.ended, out.why, out.asked], [false, 'later', '2027-02']); assert.equal(st.calls.length, 0, 'January is a month the family still wants');
  st = fakeStripe(Object.assign(monthly('2027-02-01'), {})); out = await CR.endPlan(st, fakeDb(seed()), who, req(), {}); assert.equal(out.ended, true, 'January was already paid: it ends when that month does'); assert.equal(out.endsOn, '2027-02-01');
  st = fakeStripe(Object.assign(monthly('2027-01-01'), { cancel_at_period_end: true })); out = await CR.endPlan(st, fakeDb(seed()), who, req(), {}); assert.deepEqual([out.ended, out.already, st.calls.length], [true, true, 0]);
  st = fakeStripe(Object.assign(monthly('2027-01-01'), { status: 'canceled' })); out = await CR.endPlan(st, fakeDb(seed()), who, req(), {}); assert.deepEqual([out.ended, out.already, st.calls.length], [true, true, 0]);
});

test('cancel request approved: a test plan billed every few days ends at its period end; no plan at Stripe says so; other requests are untouched', async () => {
  const s3 = monthly('2026-12-21'); s3.items.data[0].price.recurring.interval = 'day'; let st = fakeStripe(s3);
  let out = await CR.endPlan(st, fakeDb(seed()), who, req(), {}); assert.equal(out.ended, true); assert.equal(out.endsOn, '2026-12-21');
  st = fakeStripe(monthly('2027-01-01')); out = await CR.endPlan(st, fakeDb(seed()), who, req({ player: 'p2' }), {}); assert.deepEqual([out.ended, out.why], [false, 'noplan']);
  out = await CR.endPlan(st, fakeDb(seed()), who, req({ kind: 'pause' }), {}); assert.deepEqual([out.ended, out.why], [false, 'none']); assert.equal(st.calls.length, 0);
  out = await CR.endPlan(st, fakeDb(seed()), who, req({ when: '' }), {}); assert.equal(out.ended, true, 'no month named: the end of the time already paid');
  assert.equal(CR.askedMonth('Cancel before January 2027'), '2027-01'); assert.equal(CR.askedMonth('soon'), null);
});

test('cancel request approved: the engine ends the plan before it marks the request, and the Admin page says what happened', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8'); const i = src.indexOf("route === 'POST /admin/request/approve'"); const blk = src.slice(i, i + 4200);
  assert.ok(blk.indexOf('CR.endPlan(') > 0 && blk.indexOf('CR.endPlan(') < blk.indexOf("state: 'done'"), 'Stripe first, then the request');
  assert.match(blk, /planEnded: true/); assert.match(blk, /reason: 'family'/); assert.ok(!/subscriptions\.cancel\(|refunds\.|invoices\.pay|paymentIntents/.test(blk), 'nothing is charged, refunded or cancelled on the spot');
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');
  assert.match(html, /the plan now ends on/); assert.match(html, /the plan was NOT ended/); assert.match(html, /no plan in Stripe to end/);
});
