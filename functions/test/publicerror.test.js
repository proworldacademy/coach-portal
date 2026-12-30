/* Dec 29, 2026: a family never reads Stripe's own error text; Admin still does. */
'use strict';
const test = require('node:test'); const assert = require('node:assert'); const S = require('../lib/stripe');
const stripe = () => Object.assign(new Error('No such subscription: sub_123'), { type: 'StripeInvalidRequestError', code: 'resource_missing' });
test('a family and a visitor get a plain line instead of Stripe\'s words', () => {
  for (const p of ['/api/family/me', '/api/checkout', '', undefined]) { const o = S.publicError(stripe(), p); assert.equal(o.code, 'stripe'); assert.doesNotMatch(o.message, /sub_|No such/); assert.match(o.message, /front desk/); }
});
test('Admin keeps the detail', () => { assert.match(S.publicError(stripe(), '/api/admin/plan').message, /sub_123/); });
test('our own refusals go out as written', () => { const o = S.publicError(S.err(409, 'full', 'That day is full.'), '/api/family/days'); assert.deepEqual(o, { code: 'full', message: 'That day is full.' }); });
