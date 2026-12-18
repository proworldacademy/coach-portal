/* R-031 on the Admin page (asked by the Parents & Payments chat, Changelog row 234): the Refund button shows to owners and
   administrators only; a refund needs a reason, a check, and a second tap. The engine does the refund; the page never does. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'index.html'), 'utf8');
const fn = html.slice(html.indexOf('function refundModal'), html.indexOf('function actNote'));

test('the button is drawn only for owners and administrators, in both places', () => {
  assert.ok(html.includes("function rfMay(){return !!(window.PWCTX&&(window.PWCTX.owner||window.PWCTX.admin))}"));
  assert.equal(html.split('${rfMay()').length - 1, 2);
  assert.ok(html.includes("if(b&&rfMay())refundModal("));
});

test('the money moves only after a check (ask:true) and a second tap; a reason is required first', () => {
  const ask = fn.indexOf("reason:why,ask:true"); const real = fn.indexOf("cents:a.cents,reason:why})");
  assert.ok(ask > 0 && real > ask);
  assert.ok(fn.indexOf("if(why.length<3)") > 0 && fn.indexOf("if(why.length<3)") < ask);
  assert.ok(fn.includes('This cannot be undone.'));
  assert.equal(fn.split("liveApi('/api/admin/refund',").length - 1, 2);
});

test('the page talks to the engine only: no Stripe, no card data', () => {
  assert.ok(!/stripe\.|payment_intent|card number/i.test(fn));
});
