'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path');

/* Words on the parent's court and private sheets (Fix log F-70, F-46, F-47, Dec 17, 2026). */
const page = fs.readFileSync(path.join(__dirname, '..', '..', 'family', 'index.html'), 'utf8');

test('F-70: the court heading says "open at", never "free at" (a court costs $20 an hour)', () => {
  assert.equal((page.match(/<h3>Court · open at /g) || []).length, 2);
  assert.ok(!/<h3>[^<]*free at/i.test(page));
});

test('F-46: a waiting list of times or courts says what is loading', () => {
  assert.equal((page.match(/Loading times…/g) || []).length, 2);
  assert.equal((page.match(/Loading courts…/g) || []).length, 2);
});

test('F-47: the answer after canceling a court stays 8 seconds', () => {
  assert.equal((page.match(/COURTSAID=\{msg:courtMsg\(c\),t:Date\.now\(\)\};toast\(COURTSAID\.msg,false,8000\)/g) || []).length, 2);
  assert.ok(page.includes('${courtSaid()}'), 'and it stays written under Your courts for a minute');
  assert.ok(page.includes('function toast(msg,err,ms){'));
});

test('F-69: a court has a booking reference like a private, CT- and six characters, the same every time for one court', () => {
  const CC = require('../lib/coachcal'); const a = CC.refOf('rent_20261217_2_0800', 'CT');
  assert.match(a, /^CT-[2-9A-Z]{6}$/); assert.equal(a, CC.refOf('rent_20261217_2_0800', 'CT')); assert.notEqual(a, CC.refOf('rent_20261218_2_0800', 'CT'));
  assert.match(CC.refOf('x'), /^PV-/);
  assert.ok(page.includes("' · Booking ref '+esc(v.ref)"));
});
