'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');

/* R-013, the screen of the discounts register on Admin. The data behind it is functions/lib/discounts.js (its own tests). */
test('Admin, Discounts: a button on Front desk; write a line down; only an owner sees Approve, Decline and End', () => {
  assert.match(html, /data-dc-open>Discounts<\/button>/);
  const fn = html.slice(html.indexOf('async function discountsModal('), html.indexOf('/* Report cards (R-042)'));
  for (const p of ["'/api/admin/discounts'", "call('add',", "call('decide',", "call('end',"]) assert.ok(fn.includes(p), p);
  assert.match(fn, /owner&&d\.state==='waiting'/); assert.match(fn, /owner&&\['running','ending_soon','expired'\]\.includes\(d\.state\)/);
  assert.match(fn, /It does not change what a family is charged/); assert.match(fn, /Every discount has an end date/);
  assert.match(fn, /the register behind this screen is not published yet/, 'it says so plainly when the engine has no register yet');
});

test('Admin, Discounts: a line shows what it would read on the invoice, and says it is not on the charge yet', () => {
  const fn = html.slice(html.indexOf('async function discountsModal('), html.indexOf('/* Report cards (R-042)'));
  assert.match(fn, /d\.invoice&&d\.invoice\.text/); assert.match(fn, /Would read on the invoice: /); assert.match(fn, /Not ready for the invoice: /);
  assert.match(fn, /Not on the charge yet\./); assert.match(fn, /esc\(d\.invoice\.text\)/);
});
