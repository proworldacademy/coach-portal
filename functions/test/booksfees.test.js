/* Books, step 2 (F-163, Dec 22, 2026): the real Stripe fee and the payout of each payment, read only. Invented names. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const F = require('../lib/booksfees');

function listOf(rows) { const p = Promise.resolve({ data: rows }); p[Symbol.asyncIterator] = async function* () { for (const r of rows) yield r; }; return p; }
const NOW = Date.UTC(2026, 11, 22, 17);
const sec = (d) => Math.floor(Date.UTC(2026, 11, d, 15) / 1000);
function fake(over) {
  const calls = [];
  const charge = { id: 'ch_1', object: 'charge', description: 'Court reservation · Court 2', payment_intent: 'pi_1', billing_details: { name: 'Daniel Marlowe', email: 'never@example.com', phone: '5550100' } };
  const lines = [
    { id: 'txn_1', type: 'charge', amount: 2000, fee: 88, net: 1912, created: sec(18), available_on: sec(20), source: charge },
    { id: 'txn_2', type: 'refund', amount: -2000, fee: 0, net: -2000, created: sec(19), available_on: sec(19), source: { id: 're_1', object: 'refund', charge } },
    { id: 'txn_3', type: 'charge', amount: 300, fee: 39, net: 261, created: sec(21), available_on: sec(23), source: { id: 'ch_3', object: 'charge', description: '=Tester', payment_intent: { id: 'pi_3' }, billing_details: { name: 'Sara Marlowe' } } },
    { id: 'txn_po', type: 'payout', amount: -1912, fee: 0, net: -1912, created: sec(20), source: 'po_1' },
  ];
  /* as Stripe answers without expand: the line names its payment, the payment is read on its own */
  const objs = lines.map((l) => l.source).filter((x) => x && typeof x === 'object'); const bare = lines.map((l) => Object.assign({}, l, { source: typeof l.source === 'object' ? l.source.id : l.source }));
  const stripe = {
    _calls: calls,
    balanceTransactions: { list: (p) => { calls.push(['bt', p]); if (p.expand || (over && over.deny)) throw Object.assign(new Error('The provided key does not have the required permissions for this endpoint: rk_live_abc needs rak_balance_read.'), { statusCode: 403, type: 'StripePermissionError' }); return listOf(p.payout ? bare.filter((l) => l.id === 'txn_1' || l.id === 'txn_po') : bare.map((l) => Object.assign({}, l))); } },
    charges: { list: (p) => { calls.push(['ch', p]); if (over && over.noNames) throw new Error('down'); return listOf(objs.filter((x) => x.object === 'charge')); } },
    refunds: { list: (p) => { calls.push(['re', p]); if (over && over.noNames) throw new Error('down'); return listOf(objs.filter((x) => x.object === 'refund')); } },
    payouts: { list: (p) => { calls.push(['po', p]); return listOf([{ id: 'po_1', amount: 1912, status: 'paid', arrival_date: sec(21) }, { id: 'po_bad', amount: 5, status: 'failed', arrival_date: sec(21) }]); } },
  };
  return stripe;
}

test('each payment carries its real fee, its net and the payout it left in', async () => {
  const s = fake(); const out = await F.read(s, { now: NOW, days: 60 });
  assert.strictEqual(out.ok, true); assert.strictEqual(out.count, 3);   // the payout line itself is not a row
  const a = out.rows.find((r) => r.id === 'txn_1');
  assert.deepStrictEqual([a.kind, a.name, a.amountCents, a.feeCents, a.netCents, a.payout, a.payoutDate, a.paymentIntent], ['Payment', 'Daniel Marlowe', 2000, 88, 1912, 'po_1', '2026-12-21', 'pi_1']);
  assert.strictEqual(out.feeCents, 127); assert.strictEqual(out.netCents, 173);
});
test('a refund is its own row with the name of the payment; a payment not paid out yet says so', async () => {
  const out = await F.read(fake(), { now: NOW });
  const r = out.rows.find((x) => x.id === 'txn_2'); assert.strictEqual(r.kind, 'Refund'); assert.strictEqual(r.name, 'Daniel Marlowe'); assert.strictEqual(r.amountCents, -2000); assert.strictEqual(r.reference, 're_1');
  const w = out.rows.find((x) => x.id === 'txn_3'); assert.strictEqual(w.payout, ''); assert.strictEqual(out.waitingCents, 261 - 2000);
  assert.ok(/"not paid out yet"/.test(F.csv(out)));
});
test('a failed payout is not counted and nothing but reads is asked of Stripe', async () => {
  const s = fake(); const out = await F.read(s, { now: NOW });
  assert.deepStrictEqual(out.payouts.map((p) => p.id), ['po_1']);
  assert.ok(s._calls.every((c) => ['bt', 'po', 'ch', 're'].includes(c[0])));
  assert.deepStrictEqual(Object.keys(s), ['_calls', 'balanceTransactions', 'charges', 'refunds', 'payouts']);   // the stand-in has no way to write
});
test('the sheet never carries an e-mail or a phone, and a formula-like cell is made plain text', async () => {
  const c = F.csv(await F.read(fake(), { now: NOW }));
  assert.ok(!/never@example\.com|5550100/.test(c));
  assert.ok(c.includes('"\'=Tester"'));
  assert.strictEqual(c.split('\r\n')[0], 'Date,Type,Name on the payment,What,Amount,Stripe fee,Net,Payout number,Payout bank date,Stripe reference,Payment number');
  assert.ok(c.includes('20.00,0.88,19.12,"po_1","2026-12-21"'));
});
test('a key without read access is said in plain words for an owner, not thrown', async () => {
  const out = await F.read(fake({ deny: true }), { now: NOW });
  assert.strictEqual(out.ok, false); assert.strictEqual(out.reason, 'access'); assert.ok(/owner/.test(out.message) && /Read on Balance and on Payouts/.test(out.message));
  assert.strictEqual(out.need, 'rak_balance_read'); assert.ok(!/rk_live/.test(JSON.stringify(out)), 'no part of the key is repeated');
});
test('the period is kept between 1 and 120 days', async () => {
  assert.strictEqual((await F.read(fake(), { now: NOW, days: 9999 })).days, 120);
  assert.strictEqual((await F.read(fake(), { now: NOW, days: -4 })).days, 1);
  assert.strictEqual((await F.read(fake(), { now: NOW })).days, 60);
});
test('the route is for owners and admins and Books has the button', () => {
  const idx = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  assert.ok(/route === 'GET \/admin\/books\/stripe'\) \{ if \(!\(who\.owner \|\| who\.admin\)\) throw/.test(idx));
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');
  assert.ok(html.includes('id="bk-fees"') && html.includes("/api/admin/books/stripe?days=60"));
});
test('the payment names cannot be read: the fees and payouts still come, the name is blank', async () => {
  const out = await F.read(fake({ noNames: true }), { now: NOW });
  assert.strictEqual(out.ok, true); assert.strictEqual(out.feeCents, 127); assert.strictEqual(out.rows.find((r) => r.id === 'txn_1').name, ''); assert.strictEqual(out.rows.find((r) => r.id === 'txn_1').reference, 'ch_1');
});
